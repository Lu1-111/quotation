// 独立宿主进程：模拟"Electron 主进程被强杀"。它创建监督器、拉起假服务、打印 READY 后常驻，
// 供无孤儿测试用 child_process.spawn 启动后直接 kill，验证 detached 的服务收到 IPC disconnect
// 后走 watchdog 的优雅退出（写 marker 并释放端口）。
const path = require('node:path');
const { createSupervisor } = require('../../src/supervisor.cjs');

const argv = process.argv.slice(2);
const arg = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const port = Number(arg('--port'));
const marker = arg('--marker') ?? '';
const repoRoot = path.join(__dirname, 'fake-repo');

const config = {
  services: [{
    id: 'fake', title: '假服务', module: 'fake', script: 'start',
    primaryPort: port, ports: [port],
    envDefaults: { FAKE_PORT: String(port), ...(marker ? { FAKE_MARKER: marker } : {}) },
  }],
  startup: { healthTimeoutMs: 15000, pollMs: 60, graceMs: 4000, maxRestarts: 0, stableMs: 60000, restartDelayMs: 200 },
  loopbackDefaults: true,
};

const supervisor = createSupervisor({
  repoRoot,
  config,
  watchdogPath: path.resolve(__dirname, '..', '..', 'src', 'watchdog-preload.mjs'),
  runtime: { execPath: 'node', env: { WATCHDOG_FALLBACK_MS: '1200' } },
  healthProbes: { [port]: { path: '/health', match: (status, json) => status === 200 && json?.ok === true && json?.service === 'fake' } },
});

process.on('uncaughtException', (error) => {
  process.stderr.write(`宿主异常：${error?.stack ?? error}\n`);
  process.exit(1);
});

// start() 在进程拉起后即返回，就绪由监督器轮询异步决定；这里轮询快照等 ready。
supervisor.start()
  .then(() => new Promise((resolve, reject) => {
    const started = Date.now();
    const poll = setInterval(() => {
      const svc = supervisor.snapshot().services[0];
      if (svc.state === 'ready') { clearInterval(poll); resolve(); return; }
      if (['failed', 'conflict', 'missing-deps'].includes(svc.state)) {
        clearInterval(poll);
        reject(new Error(`假服务未就绪：${svc.state} ${svc.error ?? ''}`));
        return;
      }
      if (Date.now() - started > 20000) { clearInterval(poll); reject(new Error('等待就绪超时')); }
    }, 50);
  }))
  .then(() => {
    process.stdout.write(`READY ${port}\n`);
    // 常驻：事件循环里只要留一个活跃句柄即可，unref 反而会提前退出。
    setInterval(() => {}, 10_000);
  })
  .catch((error) => {
    process.stderr.write(`宿主启动失败：${error?.message ?? error}\n`);
    process.exit(1);
  });
