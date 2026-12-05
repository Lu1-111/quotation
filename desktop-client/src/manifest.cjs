const fs = require('node:fs');
const path = require('node:path');
const { parseEnv } = require('node:util');

// 启动参数默认值：健康检查要容忍 agent 冷启动（首次要拉起采集台与星图）。
const STARTUP_DEFAULTS = { healthTimeoutMs: 90000, pollMs: 250, graceMs: 10000, maxRestarts: 3, stableMs: 30000, restartDelayMs: 1500 };

const isInt = (v) => Number.isInteger(v);
const isPort = (v) => isInt(v) && v >= 1 && v <= 65535;
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function invalid(message) { throw new Error(`客户端配置无效：${message}`); }

// module / installModules 只允许指向仓库根内部：配置一旦被改写，不能把任意系统路径当模块执行。
function ensureInsideRepo(repoRoot, target, what) {
  const root = path.resolve(repoRoot);
  const resolved = path.resolve(root, target);
  const rel = path.relative(root, resolved);
  if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) return resolved;
  invalid(`${what} 不能指向仓库根之外：${target}`);
}

// 深浅结合的合并：对象逐字段覆盖，数组与标量整体替换。local 配置只靠它表达差异。
function mergeValue(base, override) {
  if (isPlainObject(base) && isPlainObject(override)) {
    const out = { ...base };
    for (const [key, value] of Object.entries(override)) out[key] = mergeValue(base[key], value);
    return out;
  }
  return override;
}

// 按数组元素 id 合并：同 id 逐字段合并，local 新增的 id 追加到末尾。
function mergeById(baseList, localList, kind) {
  const out = baseList.map((item) => ({ ...item }));
  for (const local of localList) {
    if (!isPlainObject(local) || typeof local.id !== 'string' || !local.id) invalid(`${kind} 项缺少有效 id。`);
    const found = out.find((item) => item.id === local.id);
    if (found) Object.assign(found, mergeValue(found, local));
    else out.push({ ...local });
  }
  return out;
}

function validateService(service, index, repoRoot) {
  const where = `services[${index}]（${service?.id ?? '未命名'}）`;
  if (!isPlainObject(service)) invalid(`${where} 必须是对象。`);
  if (typeof service.id !== 'string' || !service.id) invalid(`${where} 缺少 id。`);
  if (typeof service.module !== 'string' || !service.module) invalid(`${where} 缺少 module（仓库内的模块目录名）。`);
  ensureInsideRepo(repoRoot, service.module, `${where} 的 module`);
  if (!isPort(service.primaryPort)) invalid(`${where} 的 primaryPort 必须是 1-65535 的整数。`);
  if (!Array.isArray(service.ports) || service.ports.length === 0 || !service.ports.every(isPort)) invalid(`${where} 的 ports 必须是 1-65535 的整数数组。`);
  if (!service.ports.includes(service.primaryPort)) invalid(`${where} 的 primaryPort 必须包含在 ports 里。`);
  const hasScript = typeof service.script === 'string' && service.script;
  const hasCommand = Array.isArray(service.command) && service.command.length > 0 && service.command.every((t) => typeof t === 'string');
  if (!hasScript && !hasCommand) invalid(`${where} 需要 script（npm script 名）或 command（命令数组）之一。`);
  if (service.enabled !== undefined && typeof service.enabled !== 'boolean') invalid(`${where} 的 enabled 必须是布尔值。`);
  if (service.required !== undefined && typeof service.required !== 'boolean') invalid(`${where} 的 required 必须是布尔值。`);
  if (service.envDefaults !== undefined) {
    if (!isPlainObject(service.envDefaults)) invalid(`${where} 的 envDefaults 必须是对象。`);
    for (const [key, value] of Object.entries(service.envDefaults)) {
      if (typeof value !== 'string') invalid(`${where} 的 envDefaults.${key} 必须是字符串。`);
    }
  }
  return { title: service.id, required: false, enabled: true, ...service };
}

// 内置标签页占用保留 id（见 windows.cjs 的状态页），配置不能再使用。
const RESERVED_TAB_IDS = new Set(['status']);

function validateTab(tab, index, serviceMap) {
  const where = `tabs[${index}]（${tab?.id ?? '未命名'}）`;
  if (!isPlainObject(tab)) invalid(`${where} 必须是对象。`);
  if (typeof tab.id !== 'string' || !tab.id) invalid(`${where} 缺少 id。`);
  if (RESERVED_TAB_IDS.has(tab.id)) invalid(`${where} 的 id「${tab.id}」是保留值，请换一个。`);
  if (typeof tab.url !== 'string' || !tab.url) invalid(`${where} 缺少 url。`);
  let url;
  try { url = new URL(tab.url); } catch { invalid(`${where} 的 url 不是合法的 http(s) 地址。`); }
  if (!['http:', 'https:'].includes(url.protocol)) invalid(`${where} 的 url 不是合法的 http(s) 地址。`);
  if (typeof tab.service !== 'string' || !tab.service) invalid(`${where} 缺少 service。`);
  const service = serviceMap.get(tab.service);
  if (!service) invalid(`${where} 的 service 指向不存在的服务「${tab.service}」。`);
  // 标签页端口必须是它所属服务的端口之一，否则标签页永远不会随服务就绪而可用。
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
  if (!service.ports.includes(port)) invalid(`${where} 的 url 端口 ${port} 不在服务「${tab.service}」的 ports 里。`);
  return { title: tab.id, ...tab };
}

function validateStartup(startup) {
  if (startup === undefined) return { ...STARTUP_DEFAULTS };
  if (!isPlainObject(startup)) invalid('startup 必须是对象。');
  const out = { ...STARTUP_DEFAULTS, ...startup };
  for (const [key, value] of Object.entries(out)) {
    // maxRestarts 允许 0（关闭崩溃自动重启）；其余时间参数必须是正整数。
    if (key === 'maxRestarts') {
      if (!isInt(value) || value < 0) invalid('startup.maxRestarts 必须是 >= 0 的整数。');
    } else if (!isInt(value) || value <= 0) invalid(`startup.${key} 必须是正整数。`);
  }
  return out;
}

// 读主配置，可选地用 local 配置（用户私有覆盖）按 id 合并，最后校验并补默认值。
// repoRoot 用于校验 module/installModules 不得越出仓库根；不传时按配置文件位置推断
// （client.config.json 位于 desktop-client 下，其上一级即仓库根）。
function loadClientConfig(configPath, localConfigPath, repoRoot) {
  const resolvedRepoRoot = path.resolve(repoRoot ?? path.join(path.dirname(path.resolve(configPath)), '..'));
  let raw;
  try { raw = fs.readFileSync(configPath, 'utf8'); } catch (error) { throw new Error(`无法读取客户端配置 ${configPath}：${error.message}`); }
  let config;
  try { config = JSON.parse(raw.replace(/^\uFEFF/, '')); } catch (error) { throw new Error(`客户端配置 JSON 解析失败（${configPath}）：${error.message}`); }
  if (!isPlainObject(config)) invalid('顶层必须是对象。');
  if (!Array.isArray(config.services) || config.services.length === 0) invalid('缺少 services 数组。');
  if (!Array.isArray(config.tabs)) invalid('缺少 tabs 数组。');

  if (localConfigPath && fs.existsSync(localConfigPath)) {
    let local;
    try { local = JSON.parse(fs.readFileSync(localConfigPath, 'utf8').replace(/^\uFEFF/, '')); } catch (error) { throw new Error(`本地覆盖配置 JSON 解析失败（${localConfigPath}）：${error.message}`); }
    if (!isPlainObject(local)) invalid('本地覆盖配置顶层必须是对象。');
    // 覆盖项必须用数组（按 id 合并）；对象形式无法表达 id 覆盖，明确报错而不是静默忽略。
    if (local.services !== undefined && !Array.isArray(local.services)) invalid('本地覆盖配置的 services 必须是数组（按 id 覆盖）。');
    if (local.tabs !== undefined && !Array.isArray(local.tabs)) invalid('本地覆盖配置的 tabs 必须是数组（按 id 覆盖）。');
    if (Array.isArray(local.services)) config.services = mergeById(config.services, local.services, 'services');
    if (Array.isArray(local.tabs)) config.tabs = mergeById(config.tabs, local.tabs, 'tabs');
    // services/tabs 之外的键（startup、loopbackDefaults、各 origin 列表等）直接覆盖。
    for (const [key, value] of Object.entries(local)) {
      if (key !== 'services' && key !== 'tabs') config[key] = mergeValue(config[key], value);
    }
  }

  config.services = config.services.map((service, index) => validateService(service, index, resolvedRepoRoot));
  const ids = config.services.map((s) => s.id);
  if (new Set(ids).size !== ids.length) invalid('services 存在重复 id。');
  // 已启用服务的端口集合两两不相交：同一端口归因给两个服务会让标签页可用性来回跳变。
  const usedPorts = new Map();
  for (const service of config.services) {
    if (service.enabled === false) continue;
    for (const port of service.ports) {
      if (usedPorts.has(port)) invalid(`已启用服务「${usedPorts.get(port)}」与「${service.id}」的端口 ${port} 重叠。`);
      usedPorts.set(port, service.id);
    }
  }
  const serviceMap = new Map(config.services.map((service) => [service.id, service]));
  config.tabs = config.tabs.map((tab, i) => validateTab(tab, i, serviceMap));
  const tabIds = config.tabs.map((tab) => tab.id);
  if (new Set(tabIds).size !== tabIds.length) invalid('tabs 存在重复 id。');
  config.startup = validateStartup(config.startup);
  config.loopbackDefaults = config.loopbackDefaults === undefined ? true : config.loopbackDefaults === true;
  for (const key of ['installModules', 'inAppExternalOrigins', 'extraManagedOrigins']) {
    if (config[key] === undefined) config[key] = [];
    if (!Array.isArray(config[key])) invalid(`${key} 必须是数组。`);
  }
  for (const module of config.installModules) {
    if (typeof module !== 'string' || !module) invalid('installModules 只能包含非空字符串。');
    ensureInsideRepo(resolvedRepoRoot, module, `installModules 项「${module}」`);
  }
  return config;
}

function listEnabledServices(config) {
  return (config?.services ?? []).filter((s) => s.enabled !== false);
}

// ---- npm script 解析 -------------------------------------------------------

// npm script 里的 shell 元字符无法原样还原成进程参数，遇到就放弃解析、回退到 service.command。
const SHELL_META = /[&|;<>`$\r\n]/;

// 只支持单双引号包裹的简单分词，够覆盖 npm script 的常见写法。
function tokenize(input) {
  const tokens = [];
  let current = '';
  let quote = null;
  for (const ch of input) {
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (/\s/.test(ch)) {
      if (current) { tokens.push(current); current = ''; }
    } else current += ch;
  }
  if (quote) return null; // 引号未闭合：不可解析
  if (current) tokens.push(current);
  return tokens;
}

// 从 node 选项里抽出 --env-file（含 -if-exists 变体）指向的文件，按模块目录解析为绝对路径。
function envFilesFromNodeOptions(nodeOptions, moduleDir) {
  const files = [];
  const fileFlags = ['--env-file', '--env-file-if-exists'];
  for (let i = 0; i < nodeOptions.length; i++) {
    const token = nodeOptions[i];
    const eq = fileFlags.map((f) => `${f}=`).find((f) => token.startsWith(f));
    if (eq) files.push(path.resolve(moduleDir, token.slice(eq.length)));
    else if (fileFlags.includes(token) && i + 1 < nodeOptions.length) files.push(path.resolve(moduleDir, nodeOptions[++i]));
  }
  return files;
}

function modulePackage(repoRoot, module) {
  const moduleDir = path.resolve(repoRoot, module);
  const packageFile = path.join(moduleDir, 'package.json');
  let pkg = null;
  try { pkg = JSON.parse(fs.readFileSync(packageFile, 'utf8')); } catch { /* 模块或 package.json 缺失时按未解析处理 */ }
  return { moduleDir, packageFile, pkg };
}

// 把「node <选项…> <入口> <参数…」形态的 npm script 原样还原成可直接 spawn 的参数。
// nodeOptions：入口前的 node 选项；entry：入口绝对路径；entryArgs：入口后的参数。
function resolveServiceCommand(service, repoRoot) {
  if (typeof service?.module !== 'string' || !service.module) throw new Error(`服务「${service?.id ?? '未命名'}」缺少 module。`);
  ensureInsideRepo(repoRoot, service.module, `服务「${service.id}」的 module`);
  const { moduleDir, pkg } = modulePackage(repoRoot, service.module);
  if (!pkg) throw new Error(`无法解析服务「${service.id}」：模块目录 ${moduleDir} 不存在或缺少 package.json。`);

  const rawScript = pkg.scripts?.[service.script];
  const parsed = typeof rawScript === 'string' && !SHELL_META.test(rawScript) ? parseNodeScript(rawScript) : null;
  if (parsed) {
    const entry = path.resolve(moduleDir, parsed.entry);
    if (!fs.existsSync(entry)) throw new Error(`服务「${service.id}」的入口文件不存在：${entry}（来自 npm script「${service.script}」）。`);
    return {
      moduleDir,
      cwd: moduleDir,
      script: service.script,
      source: 'npm-script',
      nodeOptions: parsed.nodeOptions,
      entry,
      entryArgs: parsed.entryArgs,
      envFiles: envFilesFromNodeOptions(parsed.nodeOptions, moduleDir),
    };
  }
  // script 缺失、含 shell 元字符或不是纯 node 形态 → 回退到配置里的 command 数组。
  const command = service.command;
  if (!Array.isArray(command) || command.length === 0) {
    throw new Error(typeof rawScript === 'string'
      ? `服务「${service.id}」的 npm script「${rawScript}」不是可解析的「node <入口>」形态，且未提供 command 回退。`
      : `服务「${service.id}」在 ${service.module}/package.json 中没有脚本「${service.script}」，也未提供 command 回退。`);
  }
  const entry = path.resolve(moduleDir, command[0]);
  if (!fs.existsSync(entry)) throw new Error(`服务「${service.id}」的入口文件不存在：${entry}（来自 command 回退）。`);
  return {
    moduleDir,
    cwd: moduleDir,
    script: service.script ?? null,
    source: 'config-command',
    nodeOptions: [],
    entry,
    entryArgs: command.slice(1),
    envFiles: [],
  };
}

function parseNodeScript(rawScript) {
  const tokens = tokenize(rawScript);
  if (!tokens || tokens.length < 2) return null;
  // Windows 上 npm script 允许写 node.exe；统一按入口执行器识别。
  if (!/^node(\.exe)?$/i.test(tokens[0])) return null;
  const nodeOptions = [];
  let i = 1;
  while (i < tokens.length && tokens[i].startsWith('-')) nodeOptions.push(tokens[i++]);
  if (i >= tokens.length) return null; // 只有选项没有入口
  return { nodeOptions, entry: tokens[i], entryArgs: tokens.slice(i + 1) };
}

// 拼子进程环境变量。默认值只在「用户完全没配置」时补：
// baseEnv（含 Electron 注入项）没有该键，且 cwd 下实际存在的 .env 文件也没提供，才写 envDefaults。
// 这是为了 star-atlas 这类代码默认监听 0.0.0.0 的模块：用户没表态时收紧到 127.0.0.1，表态了就原样沿用。
// 注意 .env 里写成空字符串的键视为「未表态」：star-atlas 的 `process.env.STAR_ATLAS_HOST || '0.0.0.0'`
// 会把空值当未设置，从而监听全部网卡，所以空字符串必须仍然注入默认值。
function buildServiceEnv(service, command, { baseEnv = process.env, applyDefaults = true } = {}, { loopbackDefaults = true } = {}) {
  const env = { ...baseEnv };
  const defaults = service?.envDefaults ?? {};
  const apply = applyDefaults && loopbackDefaults !== false && Object.keys(defaults).length > 0;
  if (!apply) return env;
  const fileEnv = {};
  for (const file of command.envFiles ?? []) {
    if (!fs.existsSync(file)) continue;
    try { Object.assign(fileEnv, parseEnv(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))); } catch { /* 坏 .env 不阻塞启动 */ }
  }
  const fileHasValue = (key) => key in fileEnv && fileEnv[key] !== '';
  for (const [key, value] of Object.entries(defaults)) {
    if (!(key in env) && !fileHasValue(key)) env[key] = value;
  }
  return env;
}

// 汇总客户端要接管导航的 origin：所属服务已启用的标签页地址 ∪ 已启用服务的回环端口 ∪ 额外白名单。
function managedOrigins(config) {
  const origins = new Set();
  const add = (url) => { try { origins.add(new URL(url).origin); } catch { /* 非法地址在配置校验时已拦下 */ } };
  const servicesById = new Map((config?.services ?? []).map((service) => [service.id, service]));
  for (const tab of config?.tabs ?? []) {
    // 与服务停用即隐藏标签（windows.cjs 的 tabVisible）保持一致：停用服务的标签不会展示，地址也就不该被接管。
    if (servicesById.get(tab.service)?.enabled === false) continue;
    add(tab.url);
  }
  for (const service of listEnabledServices(config)) {
    for (const port of service.ports ?? []) origins.add(`http://127.0.0.1:${port}`);
  }
  for (const extra of config?.extraManagedOrigins ?? []) add(extra);
  return [...origins];
}

module.exports = {
  loadClientConfig,
  listEnabledServices,
  resolveServiceCommand,
  buildServiceEnv,
  managedOrigins,
};
