const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { probePort } = require('../src/preflight.cjs');

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

// 无孤儿：宿主（模拟 Electron 主进程）被强杀后，服务因 Windows 上的 detached 脱离
// libuv 的 kill-on-close Job Object，并在百余毫秒内收到 IPC disconnect；watchdog 把
// disconnect 转成 SIGTERM，服务自己的处理器写 marker 后优雅退出。
// 因此「端口 3 秒内释放」与「marker 必须为 graceful」都是硬断言。
test('宿主被强杀后服务收到 disconnect 优雅退出：3 秒内端口释放且 marker 为 graceful', async () => {
  const port = await freePort();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-orphan-'));
  const marker = path.join(tmpDir, 'orphan.txt');
  const host = spawn(process.execPath, [
    path.join(__dirname, 'fixtures', 'supervisor-host.cjs'),
    '--port', String(port),
    '--marker', marker,
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  const chunks = [];
  host.stdout.on('data', (chunk) => chunks.push(chunk));
  host.stderr.on('data', (chunk) => chunks.push(chunk));
  const output = () => Buffer.concat(chunks).toString('utf8');
  try {
    await waitFor(async () => (output().includes(`READY ${port}`) ? true : null), { timeoutMs: 15000 });
    assert.equal(await probePort(port), true);
    host.kill(); // Windows 上等同 TerminateProcess，宿主没有任何清理机会
    await waitFor(async () => !(await probePort(port)), { timeoutMs: 3000 });
    // 端口释放时 marker 可能还差一个 close 回调的 tick，给 1 秒冗余但断言仍是硬的。
    await waitFor(async () => fs.existsSync(marker), { timeoutMs: 1000 });
    assert.equal(fs.readFileSync(marker, 'utf8'), 'graceful');
  } catch (error) {
    throw new Error(`${error.message}\n宿主输出：${output()}`);
  } finally {
    try { host.kill(); } catch { /* 已退出 */ }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
