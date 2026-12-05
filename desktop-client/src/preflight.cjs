const { spawn } = require('node:child_process');
const net = require('node:net');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

// 各端口探针的 match 按各服务真实返回形状判断（读源码逐一核对过）：
// - agent 3210 /api/status：okEnvelope 包裹，data 里必有 settings/collection（web.mjs 的 statusPayload）
// - 星图 3006 与兼容口 18775：apiOk 包裹，data.mode === 'workbench_debate'（workbench-starfield.mjs 的 /health）
// - 采集台 3005：{ ok, data.service === 'data-collection-service' }
// - 知识星图 3300：自身形状 { ok, status: 'healthy' }
// - 信息搜索 3002：无包裹，capabilities.keywordSearch === true
// - agent /v1 3009：apiOk 包裹，data.service === 'quotation-agent-backend'
const debateMatch = (status, json) => status === 200 && json?.ok === true && json?.data?.mode === 'workbench_debate';
const HEALTH_PROBES = {
  3210: { path: '/api/status', match: (status, json) => status === 200 && json?.ok === true && json?.data?.collection !== undefined },
  3006: { path: '/health', match: debateMatch },
  18775: { path: '/health', match: debateMatch },
  3005: { path: '/health', match: (status, json) => status === 200 && json?.ok === true && json?.data?.service === 'data-collection-service' },
  3300: { path: '/health', match: (status, json) => status === 200 && json?.ok === true && json?.status === 'healthy' },
  3002: { path: '/api/status', match: (status, json) => status === 200 && json?.capabilities?.keywordSearch === true },
  3009: { path: '/health', match: (status, json) => status === 200 && json?.ok === true && json?.data?.service === 'quotation-agent-backend' },
};

// 只判断「有没有进程在监听」：连接成功即 true，拒绝/超时即 false。
function probePort(port, { host = '127.0.0.1', timeoutMs = 600 } = {}) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    const done = (value) => { socket.destroy(); resolve(value); };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

// 请求探针路径并解析 JSON。没有注册探针的端口（例如按需启停的 OAuth 回调口）不做健康判断。
// probe 选项供监督器注入随机端口的假探针（单测），生产路径只用内置 HEALTH_PROBES。
function fetchHealth(port, { timeoutMs = 1500, probe } = {}) {
  const healthProbe = probe ?? HEALTH_PROBES[port];
  if (!healthProbe) return Promise.resolve({ ok: false, status: null, json: null });
  return new Promise((resolve) => {
    const request = http.get({ host: '127.0.0.1', port, path: healthProbe.path, timeout: timeoutMs, agent: false }, (response) => {
      const parts = [];
      let size = 0;
      response.on('data', (chunk) => {
        size += chunk.length;
        if (size <= 1024 * 1024) parts.push(chunk);
      });
      response.on('end', () => {
        let json = null;
        try { json = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { /* 非 JSON 返回体按不健康处理 */ }
        let ok = false;
        try { ok = response.statusCode === 200 && healthProbe.match(response.statusCode, json) === true; } catch { /* match 抛错视为不健康 */ }
        resolve({ ok, status: response.statusCode, json });
      });
    });
    request.on('timeout', () => request.destroy(new Error('健康检查超时。')));
    request.on('error', () => resolve({ ok: false, status: null, json: null }));
  });
}

// 端口占用归因：空闲 / 本项目服务（探针匹配）/ 其它程序。
async function classifyPort(port) {
  if (!(await probePort(port))) return 'free';
  const { ok } = await fetchHealth(port);
  return ok ? 'ours' : 'foreign';
}

// 异步执行一条命令并收集 stdout：不阻塞事件循环，超时直接 kill（npm 走 shell:true）。
function runVersionCommand(command, args = [], { shell = false, timeoutMs = 4000 } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      const options = { shell, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] };
      // shell 模式下把完整命令写进 command、不传 args，避免 Node 的 DEP0190 参数拼接告警。
      child = shell && args.length === 0 ? spawn(command, options) : spawn(command, args, options);
    } catch (error) {
      resolve({ ok: false, code: error?.code ?? null, stdout: '', error });
      return;
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* 进程可能已退出 */ }
      finish({ ok: false, code: 'ETIMEDOUT', stdout, error: new Error(`执行超时（${timeoutMs} 毫秒）`) });
    }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', (error) => finish({ ok: false, code: error?.code ?? null, stdout, error }));
    child.on('close', (code) => finish({
      ok: code === 0,
      code,
      stdout,
      error: code === 0 ? null : new Error(stderr.trim() || `退出码 ${code}`),
    }));
  });
}

// 系统运行时自检：并行检测 node/where/npm，避免串行等待拖慢启动速度。
async function checkSystemRuntime({ timeoutMs = 4000 } = {}) {
  const result = { found: false, path: null, version: null, major: 0, ok: false, npm: null, error: null };
  const [version, where, npm] = await Promise.all([
    runVersionCommand('node', ['--version'], { timeoutMs }),
    runVersionCommand(process.platform === 'win32' ? 'where' : 'which', ['node'], { timeoutMs }),
    runVersionCommand('npm --version', [], { shell: true, timeoutMs }),
  ]);
  if (!version.ok) {
    result.error = version.code === 'ENOENT' ? '未在 PATH 中找到 node，请安装 Node.js 24 或更高版本。' : `node --version 执行失败：${version.error?.message ?? `退出码 ${version.code}`}`;
    return result;
  }
  result.found = true;
  result.version = String(version.stdout ?? '').trim();
  result.major = Number(/^v?(\d+)/.exec(result.version)?.[1] ?? 0);
  result.ok = result.major >= 24;
  result.path = String(where.stdout ?? '').split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? 'node';
  result.npm = npm.ok ? String(npm.stdout ?? '').trim() : null;
  if (!result.ok) result.error = `检测到 Node ${result.version}，桌面客户端需要 Node 24 或更高版本。`;
  else if (!result.npm) result.error = 'npm --version 执行失败，安装依赖功能不可用（已装模块不受影响）。';
  return result;
}

// 依赖自检只看「模块目录下 node_modules/<包名> 是否存在」：
// 这些模块从不全局安装，也不做嵌套提升假设，目录存在即可用，比查询 npm 快几个数量级。
function checkModuleDependencies(repoRoot, module) {
  const moduleDir = path.resolve(repoRoot, module);
  const packageFile = path.join(moduleDir, 'package.json');
  let pkg = null;
  try { pkg = JSON.parse(fs.readFileSync(packageFile, 'utf8')); } catch { /* 走下方 missing 分支 */ }
  if (!pkg) return { module, installed: false, dependencies: [], missing: [`模块目录不存在或缺少 package.json：${moduleDir}`] };
  const dependencies = Object.keys(pkg.dependencies ?? {});
  const missing = dependencies.filter((name) => {
    const segments = name.startsWith('@') ? name.split('/') : [name];
    return !fs.existsSync(path.join(moduleDir, 'node_modules', ...segments));
  });
  return { module, installed: missing.length === 0, dependencies, missing };
}

// 探测本机可用的 Edge / Chrome 浏览器（供独立版 star-atlas 采集器使用）
function findLocalSystemBrowser() {
  const env = process.env;
  const candidates = process.platform === 'win32'
    ? [
        { channel: 'msedge', label: 'Microsoft Edge', path: path.join(env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe') },
        { channel: 'msedge', label: 'Microsoft Edge', path: path.join(env.ProgramFiles || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe') },
        { channel: 'chrome', label: 'Google Chrome', path: path.join(env.ProgramFiles || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe') },
        { channel: 'chrome', label: 'Google Chrome', path: path.join(env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe') },
        { channel: 'chrome', label: 'Google Chrome', path: path.join(env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe') },
      ]
    : process.platform === 'darwin'
      ? [
          { channel: 'chrome', label: 'Google Chrome', path: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' },
          { channel: 'msedge', label: 'Microsoft Edge', path: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge' },
        ]
      : [
          { channel: 'chrome', label: 'Google Chrome', path: '/usr/bin/google-chrome' },
          { channel: 'msedge', label: 'Microsoft Edge', path: '/usr/bin/microsoft-edge' },
          { channel: 'chromium', label: 'Chromium', path: '/usr/bin/chromium' },
        ];
  for (const item of candidates) {
    if (item.path && fs.existsSync(item.path)) return item;
  }
  return null;
}

// 浏览器环境检查：优先兼容旧版 data-collection-service，独立星图工程直接检查 star-atlas 内置采集器与本机 Edge/Chrome。
async function inspectBrowser(repoRoot, { timeoutMs = 20000 } = {}) {
  const unavailable = (code, message) => ({ checked: true, selected: null, error: { code, message }, readyForLogin: false });
  const legacyRuntimeFile = path.join(repoRoot, 'data-collection-service', 'local', 'lib', 'browser-runtime.mjs');
  const atlasCollectorFile = path.join(repoRoot, 'star-atlas', 'src', 'collector', 'collector.mjs');

  if (!fs.existsSync(legacyRuntimeFile)) {
    if (!fs.existsSync(atlasCollectorFile)) {
      return unavailable('BROWSER_RUNTIME_MISSING', '未找到采集模块的浏览器运行时，请先确认 star-atlas 依赖完整。');
    }
    const pwDir = path.join(repoRoot, 'star-atlas', 'node_modules', 'playwright-core');
    if (!fs.existsSync(pwDir)) {
      return unavailable('PLAYWRIGHT_MISSING', '未安装 star-atlas 的 playwright-core 依赖，请在状态页点击「安装依赖」。');
    }
    const found = findLocalSystemBrowser();
    if (!found) {
      return unavailable('BROWSER_NOT_FOUND', '未检测到本机 Microsoft Edge 或 Google Chrome，请安装其中之一以支持知乎扫码/采集登录。');
    }
    return {
      checked: true,
      selected: { channel: found.channel, label: found.label, executablePath: found.path },
      error: null,
      readyForLogin: true,
    };
  }

  let timerId = null;
  const timer = new Promise((resolve) => {
    timerId = setTimeout(() => resolve(unavailable('BROWSER_CHECK_TIMEOUT', `浏览器环境检查超过 ${Math.round(timeoutMs / 1000)} 秒未完成，已跳过；可稍后在诊断页重试。`)), timeoutMs);
  });
  const check = (async () => {
    try {
      const runtime = await import(pathToFileURL(legacyRuntimeFile).href);
      const report = await runtime.inspectEnvironment();
      return { checked: true, selected: report.browser?.selected ?? null, error: report.browser?.error ?? null, readyForLogin: report.readyForLogin === true };
    } catch (error) {
      return unavailable('BROWSER_RUNTIME_UNAVAILABLE', error?.message ?? '无法检查浏览器，请重新安装依赖并检查运行环境。');
    }
  })();
  try {
    return await Promise.race([check, timer]);
  } finally {
    if (timerId) clearTimeout(timerId);
  }
}

// 安装目录必须是仓库根内部的模块目录：installModules 来自可被本地配置覆盖的清单。
function ensureModuleDir(repoRoot, module) {
  const root = path.resolve(repoRoot);
  const moduleDir = path.resolve(root, module);
  const rel = path.relative(root, moduleDir);
  if (!(rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)))) {
    throw new Error(`安装模块「${module}」的路径不能指向仓库根之外。`);
  }
  return moduleDir;
}

// 逐模块顺序执行 npm ci。默认实现走真实 npm（shell:true 才能找到 npm.cmd）；
// runner 可注入，单测用它替换掉联网安装。
function installDependencies(repoRoot, modules, { onLog = () => {}, signal, runner } = {}) {
  const run = runner ?? defaultRunner;
  const results = [];
  return (async () => {
    for (const module of modules) {
      const startedAt = Date.now();
      const moduleDir = ensureModuleDir(repoRoot, module);
      const emit = (line) => onLog(String(line).replace(/\r?\n/g, ''), module);
      emit(`> npm ci --no-audit --no-fund（${moduleDir}）`);
      let outcome;
      try {
        outcome = await run(moduleDir, { onLog: emit, signal });
      } catch (error) {
        outcome = { ok: false, code: error?.code ?? 'runner-error', error };
      }
      if (signal?.aborted) outcome = { ok: false, code: 'aborted' };
      results.push({ module, ok: outcome.ok === true, code: outcome.code ?? null, durationMs: Date.now() - startedAt });
      if (signal?.aborted) break; // 中止后不再继续后续模块
    }
    return results;
  })();
}

async function defaultRunner(moduleDir, { onLog, signal }) {
  return new Promise((resolve) => {
    // shell:true 才能找到 Windows 的 npm.cmd；命令拼成完整串，避免 args+shell 的弃用告警。
    const child = spawn('npm ci --no-audit --no-fund', { cwd: moduleDir, shell: true, windowsHide: true });
    let code = null;
    const pipe = (stream) => {
      let buffered = '';
      stream.setEncoding('utf8');
      stream.on('data', (chunk) => {
        buffered += chunk;
        const lines = buffered.split(/\r?\n/);
        buffered = lines.pop() ?? '';
        for (const line of lines) if (line) onLog(line);
      });
      stream.on('end', () => { if (buffered) onLog(buffered); });
    };
    pipe(child.stdout);
    pipe(child.stderr);
    child.on('exit', (exitCode) => { code = exitCode; });
    child.on('error', (error) => resolve({ ok: false, code: error.code ?? 'spawn-error' }));
    const abort = () => {
      // Windows 上 npm.cmd 会再拉起 node 子进程，必须整棵进程树一起杀。
      if (process.platform === 'win32' && child.pid) spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true });
      else child.kill('SIGTERM');
    };
    signal?.addEventListener('abort', abort, { once: true });
    child.on('exit', () => signal?.removeEventListener('abort', abort));
    child.on('close', (exitCode) => resolve({ ok: exitCode === 0, code: exitCode ?? code }));
  });
}

module.exports = {
  HEALTH_PROBES,
  probePort,
  fetchHealth,
  classifyPort,
  checkSystemRuntime,
  checkModuleDependencies,
  inspectBrowser,
  installDependencies,
};
