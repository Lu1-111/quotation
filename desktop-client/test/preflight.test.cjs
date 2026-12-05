const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {
  HEALTH_PROBES, probePort, fetchHealth, classifyPort,
  checkSystemRuntime, checkModuleDependencies, inspectBrowser, installDependencies,
} = require('../src/preflight.cjs');

const fixtures = path.join(__dirname, 'fixtures');
const repo = path.join(fixtures, 'manifest-repo');
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// checkModuleDependencies 依赖模块里的 node_modules（会被 .gitignore 忽略），
// 复制模板后动态生成，避免换台机器 clone 后测试失败。
function makeModuleRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-preflight-repo-'));
  const target = path.join(dir, 'manifest-repo');
  fs.cpSync(repo, target, { recursive: true });
  const zodDir = path.join(target, 'star-atlas', 'node_modules', 'zod');
  fs.mkdirSync(zodDir, { recursive: true });
  fs.writeFileSync(path.join(zodDir, 'package.json'), JSON.stringify({ name: 'zod', version: '4.6.7' }));
  return { dir, target };
}

// 在随机端口起一个假服务，health 属性控制 /health 的返回体。
async function startFake({ health = { ok: true, service: 'fake' }, path: healthPath = '/health' } = {}) {
  const server = http.createServer((req, res) => {
    if (req.url === healthPath) {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(health));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, port: server.address().port, close: () => new Promise((resolve) => server.close(resolve)) };
}

test('HEALTH_PROBES 覆盖六个真实端口', () => {
  for (const port of [3210, 3006, 3005, 3300, 3002, 3009]) {
    assert.ok(HEALTH_PROBES[port], `缺少端口 ${port} 的探针`);
  }
});

test('probePort：监听返回 true，空闲返回 false', async () => {
  const fake = await startFake();
  // 不能假设 port + 1 空闲：先占一个随机端口再释放，用它当确定空闲的端口。
  const vacant = await startFake();
  await vacant.close();
  try {
    assert.equal(await probePort(fake.port), true);
    assert.equal(await probePort(vacant.port), false);
  } finally {
    await fake.close();
  }
});

test('fetchHealth：匹配探针 → ok；不匹配 → !ok；无探针 → 全 null', async () => {
  const fake = await startFake({ health: { ok: true, service: 'fake' } });
  const probe = { path: '/health', match: (status, json) => status === 200 && json?.ok === true && json?.service === 'fake' };
  try {
    const good = await fetchHealth(fake.port, { probe });
    assert.equal(good.ok, true);
    assert.equal(good.status, 200);
    assert.equal(good.json.service, 'fake');

    const bad = await fetchHealth(fake.port, {
      probe: { path: '/health', match: (status, json) => status === 200 && json?.service === '另一个服务' },
    });
    assert.equal(bad.ok, false);
    assert.equal(bad.status, 200);

    const none = await fetchHealth(fake.port);
    assert.deepEqual(none, { ok: false, status: null, json: null });
  } finally {
    await fake.close();
  }
});

test('classifyPort：free / ours / foreign 三种结果', async () => {
  const ours = await startFake({ health: { ok: true, service: 'fake' } });
  const foreign = await startFake({ health: { hello: 'world' } });
  const free = await startFake(); // 只用来占一个确定空闲的端口号
  await free.close();
  // classifyPort 按内置探针归因；随机端口临时注册假探针，结束后还原。
  const previous = HEALTH_PROBES[ours.port];
  HEALTH_PROBES[ours.port] = { path: '/health', match: (status, json) => status === 200 && json?.service === 'fake' };
  try {
    assert.equal(await classifyPort(free.port), 'free');
    assert.equal(await classifyPort(ours.port), 'ours');
    assert.equal(await classifyPort(foreign.port), 'foreign');
  } finally {
    if (previous) HEALTH_PROBES[ours.port] = previous;
    else delete HEALTH_PROBES[ours.port];
    await ours.close();
    await foreign.close();
  }
});

test('checkModuleDependencies：已装 / 缺失 / 目录不存在', () => {
  const { dir, target } = makeModuleRepo();
  try {
    const ok = checkModuleDependencies(target, 'star-atlas');
    assert.equal(ok.installed, true);
    assert.deepEqual(ok.dependencies, ['zod']);
    assert.deepEqual(ok.missing, []);

    const missing = checkModuleDependencies(target, 'missing-deps');
    assert.equal(missing.installed, false);
    assert.deepEqual(missing.missing, ['left-pad']);

    const noDeps = checkModuleDependencies(target, 'agent');
    assert.equal(noDeps.installed, true);
    assert.deepEqual(noDeps.dependencies, []);

    const absent = checkModuleDependencies(target, '不存在的模块');
    assert.equal(absent.installed, false);
    assert.match(absent.missing[0], /package.json/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('checkSystemRuntime：本机 node >= 24 且 npm 可用', async () => {
  const result = await checkSystemRuntime();
  assert.equal(result.found, true);
  assert.equal(result.ok, true);
  assert.ok(result.major >= 24, `major=${result.major}`);
  assert.match(result.version, /^v\d+/);
  assert.ok(result.npm, `npm=${result.npm}`);
});

test('inspectBrowser：真实仓库走模块自身逻辑；缺运行时给出中文错误', async () => {
  // desktop-client/test → desktop-client → quotation-main（此前多退一级，假阴性）。
  const realRoot = path.resolve(__dirname, '..', '..');
  const report = await inspectBrowser(realRoot, { timeoutMs: 20000 });
  assert.equal(report.checked, true);
  assert.equal(report.readyForLogin, report.selected !== null);
  // 真实仓库里运行时文件存在：允许检查超时，但绝不能落到「运行时缺失」分支。
  assert.notEqual(report.error?.code, 'BROWSER_RUNTIME_MISSING');
  if (report.error) assert.ok(report.error.message.length > 0);

  const missing = await inspectBrowser(repo, { timeoutMs: 5000 });
  assert.equal(missing.checked, true);
  assert.equal(missing.selected, null);
  assert.equal(missing.readyForLogin, false);
  assert.equal(missing.error.code, 'BROWSER_RUNTIME_MISSING');
  assert.match(missing.error.message, /浏览器|运行时/);
});

test('installDependencies：注入 runner 逐模块顺序执行且不联网', async () => {
  const calls = [];
  const logs = [];
  const runner = async (moduleDir, { onLog }) => {
    calls.push(moduleDir);
    onLog(`安装中：${moduleDir}`);
    await delay(10);
    return { ok: true, code: 0 };
  };
  const results = await installDependencies(repo, ['agent', 'star-atlas'], {
    onLog: (line, module) => logs.push([module, line]),
    runner,
  });
  assert.deepEqual(calls, [path.join(repo, 'agent'), path.join(repo, 'star-atlas')]);
  assert.deepEqual(results.map((r) => [r.module, r.ok, r.code]), [['agent', true, 0], ['star-atlas', true, 0]]);
  assert.ok(results[0].durationMs >= 0);
  // 实现会先输出一行 npm 命令头，随后是 runner 的输出行；runner 行必须带上模块名。
  assert.ok(logs.some(([module, line]) => module === 'agent' && line === `安装中：${path.join(repo, 'agent')}`));
});

test('installDependencies：中止后停止后续模块', async () => {
  const controller = new AbortController();
  const started = [];
  const runner = (moduleDir, { signal }) => new Promise((resolve) => {
    started.push(moduleDir);
    signal.addEventListener('abort', () => resolve({ ok: false, code: 'aborted' }));
  });
  const pending = installDependencies(repo, ['agent', 'star-atlas'], { signal: controller.signal, runner });
  await delay(20);
  controller.abort();
  const results = await pending;
  assert.deepEqual(results, [{ module: 'agent', ok: false, code: 'aborted', durationMs: results[0].durationMs }]);
  assert.equal(started.length, 1);
});

test('installDependencies：拒绝仓库根之外的模块路径', async () => {
  await assert.rejects(
    installDependencies(repo, ['../evil'], { runner: async () => ({ ok: true, code: 0 }) }),
    /仓库根之外/,
  );
});
