const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createSupervisor } = require('../src/supervisor.cjs');
const { probePort } = require('../src/preflight.cjs');

const fixtures = path.join(__dirname, 'fixtures');
const fakeRepo = path.join(fixtures, 'fake-repo');
const manifestRepo = path.join(fixtures, 'manifest-repo');
const watchdogPath = path.resolve(__dirname, '..', 'src', 'watchdog-preload.mjs');
const fakeServicePath = path.join(fakeRepo, 'fake', 'fake-service.mjs');

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const quiet = { info() {}, warn() {}, error() {} };

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function waitFor(check, { timeoutMs = 8000, step = 40 } = {}) {
  const started = Date.now();
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() - started > timeoutMs) throw new Error(`等待超时（${timeoutMs}ms）`);
    await delay(step);
  }
}

// 每个用例用随机端口 + 独立临时目录，互不串扰。
// secondaryPort：可选的次端口（验证主端口就绪后继续探测）；envDefaults：追加给假服务的环境变量。
function makeSupervisor({ port, secondaryPort = null, marker, script = 'start', repoRoot = fakeRepo, startupOverrides = {}, runtimeEnv = {}, extraServices = [], envDefaults = {}, clock }) {
  const ports = [port, ...(secondaryPort ? [secondaryPort] : [])];
  const fakeProbe = { path: '/health', match: (status, json) => status === 200 && json?.ok === true && json?.service === 'fake' };
  const healthProbes = { [port]: fakeProbe };
  if (secondaryPort) healthProbes[secondaryPort] = fakeProbe;
  const config = {
    services: [
      {
        id: 'fake', title: '假服务', module: 'fake', script,
        primaryPort: port, ports,
        envDefaults: {
          FAKE_PORT: String(port),
          ...(marker ? { FAKE_MARKER: marker } : {}),
          ...(secondaryPort ? { FAKE_SECONDARY_PORT: String(secondaryPort) } : {}),
          ...envDefaults,
        },
      },
      ...extraServices,
    ],
    startup: { healthTimeoutMs: 8000, pollMs: 60, graceMs: 4000, maxRestarts: 2, stableMs: 400, restartDelayMs: 250, ...startupOverrides },
    loopbackDefaults: true,
  };
  return createSupervisor({
    repoRoot,
    config,
    watchdogPath,
    runtime: { execPath: 'node', env: { WATCHDOG_FALLBACK_MS: '1200', ...runtimeEnv } },
    healthProbes,
    logger: quiet,
    ...(clock ? { clock } : {}),
  });
}

test('正常启动到 ready；stopService 走优雅路径（exitCode 0 + 标记文件）', async () => {
  const port = await freePort();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-sup-'));
  const marker = path.join(tmpDir, 'graceful.txt');
  const supervisor = makeSupervisor({ port, marker });
  const svc = () => supervisor.snapshot().services[0];
  try {
    await supervisor.startService('fake');
    await waitFor(async () => svc().state === 'ready');
    assert.ok(Number.isInteger(svc().pid) && svc().pid > 0);
    assert.equal(svc().ports[0].role, 'primary');
    assert.equal(svc().ports[0].status, 'ready');
    assert.equal(svc().ports[0].owner, 'client');
    assert.match(svc().command, /--import/);
    assert.match(svc().command, /watchdog-preload\.mjs/);
    assert.ok(svc().log.some((line) => line.startsWith('[stdout]')), '应保留子进程 stdout');
    await supervisor.stopService('fake');
    assert.equal(svc().state, 'stopped');
    assert.equal(svc().exitCode, 0);
    assert.equal(fs.readFileSync(marker, 'utf8'), 'graceful');
    await waitFor(async () => !(await probePort(port)));
  } finally {
    await supervisor.stopAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('没有信号处理器的服务在 watchdog 兜底时间内退出', async () => {
  const port = await freePort();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-sup-'));
  const marker = path.join(tmpDir, 'nohandler.txt');
  const supervisor = makeSupervisor({ port, marker, script: 'nohandler' });
  const svc = () => supervisor.snapshot().services[0];
  try {
    await supervisor.startService('fake');
    await waitFor(async () => svc().state === 'ready');
    await supervisor.stopService('fake');
    assert.equal(svc().state, 'stopped');
    assert.equal(svc().exitCode, 0);
    // 没写标记 = 没走优雅路径，是 watchdog 的兜底 exit(0)。
    assert.equal(fs.existsSync(marker), false);
    await waitFor(async () => !(await probePort(port)));
  } finally {
    await supervisor.stopAll();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('端口上已有本项目实例 → external，不拉起新进程，stopAll 后实例仍在', async () => {
  const port = await freePort();
  const standalone = spawn(process.execPath, [fakeServicePath, '--port', String(port)], { stdio: 'ignore' });
  await waitFor(async () => probePort(port));
  const supervisor = makeSupervisor({ port, marker: null });
  const svc = () => supervisor.snapshot().services[0];
  await supervisor.startService('fake');
  assert.equal(svc().state, 'external');
  assert.equal(svc().mode, 'external');
  assert.equal(svc().pid, null);
  assert.equal(svc().ports[0].owner, 'external');
  assert.equal(svc().ports[0].status, 'ready');
  await supervisor.stopAll();
  assert.equal(await probePort(port), true, 'external 实例不应被停掉');
  standalone.kill();
  await waitFor(async () => !(await probePort(port)), { timeoutMs: 3000 });
});

test('端口被无关程序占用 → conflict，不启动', async () => {
  const port = await freePort();
  const occupier = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ hello: 'world' }));
  });
  await new Promise((resolve) => occupier.listen(port, '127.0.0.1', resolve));
  const supervisor = makeSupervisor({ port, marker: null });
  const svc = () => supervisor.snapshot().services[0];
  await supervisor.startService('fake');
  assert.equal(svc().state, 'conflict');
  assert.ok(svc().error.includes(String(port)), `错误应包含端口：${svc().error}`);
  assert.equal(svc().pid, null);
  assert.equal(svc().ports[0].owner, 'foreign');
  await new Promise((resolve) => occupier.close(resolve));
});

test('服务启动后立刻退出 → failed，不自动重启', async () => {
  const port = await freePort();
  const supervisor = makeSupervisor({ port, marker: null, script: 'crash' });
  const svc = () => supervisor.snapshot().services[0];
  await supervisor.startService('fake');
  await waitFor(async () => svc().state === 'failed');
  assert.match(svc().error, /就绪前退出/);
  assert.equal(svc().exitCode, 3);
  await delay(500);
  assert.equal(svc().state, 'failed', 'failed 不应自动重启');
});

test('ready 后崩溃自动重启，达到上限后停止', async () => {
  const port = await freePort();
  // 注入固定时钟：两次崩溃都发生在「未满 stableMs」的时间窗内，不依赖真实耗时（避免慢机器抖动）。
  const fixedNow = Date.now();
  const supervisor = makeSupervisor({
    port, marker: null,
    startupOverrides: { maxRestarts: 1, restartDelayMs: 300, stableMs: 400 },
    clock: () => fixedNow,
  });
  const svc = () => supervisor.snapshot().services[0];
  try {
    await supervisor.startService('fake');
    await waitFor(async () => svc().state === 'ready');
    const pid1 = svc().pid;
    try { process.kill(pid1); } catch { /* 已退出 */ }
    await waitFor(async () => svc().state === 'crashed');
    assert.match(svc().error, /自动重启/);
    await waitFor(async () => svc().state === 'ready', { timeoutMs: 6000 });
    assert.notEqual(svc().pid, pid1);
    // 时钟未前进：仍小于 stableMs，重启预算已用完 → 停止自动重启。
    try { process.kill(svc().pid); } catch { /* 已退出 */ }
    await waitFor(async () => svc().state === 'crashed');
    assert.match(svc().error, /停止自动重启/);
    await delay(600);
    assert.equal(svc().state, 'crashed');
    assert.equal(svc().pid, null);
  } finally {
    await supervisor.stopAll();
  }
});

test('依赖未安装 → missing-deps；disabled 服务保持 disabled；快照带 installing/runtime', async () => {
  const port = await freePort();
  const supervisor = makeSupervisor({
    port, marker: null, repoRoot: manifestRepo,
    extraServices: [{ id: 'off', title: '关闭的服务', module: 'fake', script: 'start', primaryPort: port, ports: [port], enabled: false }],
  });
  const svc = () => supervisor.snapshot().services.find((s) => s.id === 'fake');
  // fake 模块在 manifestRepo 里不存在 → 模块目录缺失也归入 missing-deps。
  await supervisor.startService('fake');
  assert.equal(svc().state, 'missing-deps');
  assert.ok(svc().missing.length > 0);
  const off = supervisor.snapshot().services.find((s) => s.id === 'off');
  assert.equal(off.state, 'disabled');
  assert.equal(supervisor.snapshot().installing, null);
  supervisor.setInstallProgress({ active: true, current: 'agent', log: ['> npm ci'] });
  supervisor.setRuntimeInfo({ version: 'test' });
  assert.deepEqual(supervisor.snapshot().installing, { active: true, current: 'agent', log: ['> npm ci'] });
  assert.deepEqual(supervisor.snapshot().runtime, { version: 'test' });
  supervisor.setInstallProgress(null);
  assert.equal(supervisor.snapshot().installing, null);
});

test('主端口就绪后继续探测次端口：延迟监听 300ms 的次端口最终 ready/client', async () => {
  const port = await freePort();
  const secondaryPort = await freePort();
  const supervisor = makeSupervisor({
    port, secondaryPort, marker: null,
    envDefaults: { FAKE_SECONDARY_DELAY_MS: '300' },
    startupOverrides: { healthTimeoutMs: 6000 },
  });
  const svc = () => supervisor.snapshot().services[0];
  const secondary = () => svc().ports.find((p) => p.role === 'secondary');
  try {
    await supervisor.startService('fake');
    await waitFor(async () => svc().state === 'ready');
    assert.equal(svc().ports.find((p) => p.role === 'primary').status, 'ready');
    await waitFor(async () => secondary().status === 'ready' && secondary().owner === 'client', { timeoutMs: 5000 });
    assert.equal(svc().state, 'ready');
    assert.equal(svc().error, null);
    assert.equal(secondary().port, secondaryPort);
  } finally {
    await supervisor.stopAll();
  }
});

test('次端口超时未监听 → unknown 且服务仍 ready，error 有中文说明', async () => {
  const port = await freePort();
  const secondaryPort = await freePort();
  const supervisor = makeSupervisor({
    port, secondaryPort, marker: null,
    envDefaults: { FAKE_SECONDARY_NEVER: '1' },
    startupOverrides: { healthTimeoutMs: 1200, pollMs: 50 },
  });
  const svc = () => supervisor.snapshot().services[0];
  const secondary = () => svc().ports.find((p) => p.role === 'secondary');
  try {
    await supervisor.startService('fake');
    await waitFor(async () => svc().state === 'ready');
    await waitFor(async () => secondary().status === 'unknown' && String(svc().error ?? '').includes('未就绪'), { timeoutMs: 6000 });
    assert.equal(svc().state, 'ready', '主端口可用时不应把整个服务打成 failed');
    assert.equal(secondary().owner, null);
    assert.ok(svc().error.includes(String(secondaryPort)), `错误应包含端口：${svc().error}`);
    assert.match(svc().error, /请查看服务日志/);
    assert.ok(Number.isInteger(svc().pid) && svc().pid > 0);
  } finally {
    await supervisor.stopAll();
  }
});

test('主端口空闲但次端口已有本项目实例 → conflict（旧客户端残留）', async () => {
  const port = await freePort();
  const secondaryPort = await freePort();
  const standalone = spawn(process.execPath, [fakeServicePath, '--port', String(secondaryPort)], { stdio: 'ignore' });
  try {
    await waitFor(async () => probePort(secondaryPort), { timeoutMs: 8000 });
    const supervisor = makeSupervisor({ port, secondaryPort, marker: null });
    const svc = () => supervisor.snapshot().services[0];
    await supervisor.startService('fake');
    assert.equal(svc().state, 'conflict');
    assert.equal(svc().pid, null);
    assert.ok(svc().error.includes(String(secondaryPort)), `错误应包含次端口：${svc().error}`);
    assert.match(svc().error, /已有本项目实例|旧客户端/);
    await supervisor.stopAll();
  } finally {
    standalone.kill();
    await waitFor(async () => !(await probePort(secondaryPort)), { timeoutMs: 3000 }).catch(() => {});
  }
});

test('restart 定时器与手动 stopService 交错：stop 之后不得再自动拉起', async () => {
  const port = await freePort();
  const supervisor = makeSupervisor({
    port, marker: null,
    startupOverrides: { maxRestarts: 3, restartDelayMs: 700, stableMs: 30000 },
  });
  const svc = () => supervisor.snapshot().services[0];
  try {
    await supervisor.startService('fake');
    await waitFor(async () => svc().state === 'ready');
    const pid = svc().pid;
    try { process.kill(pid); } catch { /* 已退出 */ }
    await waitFor(async () => svc().state === 'crashed');
    await supervisor.stopService('fake');
    assert.equal(svc().state, 'stopped');
    const attempts = svc().attempts;
    // 等到超过 restartDelayMs：若 stop 没拦住自动重启，这里会看到新的 pid / attempts。
    await delay(1200);
    const after = svc();
    assert.equal(after.state, 'stopped');
    assert.equal(after.pid, null);
    assert.equal(after.attempts, attempts);
    assert.equal(await probePort(port), false);
  } finally {
    await supervisor.stopAll();
  }
});

test('external 服务主端口消失后 monitor 写 error，状态保持 external', async () => {
  const port = await freePort();
  const standalone = spawn(process.execPath, [fakeServicePath, '--port', String(port)], { stdio: 'ignore' });
  try {
    await waitFor(async () => probePort(port), { timeoutMs: 8000 });
    const supervisor = makeSupervisor({ port, marker: null });
    const svc = () => supervisor.snapshot().services[0];
    await supervisor.startService('fake');
    assert.equal(svc().state, 'external');
    standalone.kill();
    await waitFor(async () => !(await probePort(port)), { timeoutMs: 3000 });
    await waitFor(async () => String(svc().error ?? '').includes('外部实例已不可用'), { timeoutMs: 8000 });
    assert.equal(svc().state, 'external', '外部实例失效只写 error，状态仍保持 external');
    assert.equal(svc().mode, 'external');
    await supervisor.stopAll();
  } finally {
    standalone.kill();
  }
});
