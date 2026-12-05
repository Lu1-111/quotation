const { EventEmitter } = require('node:events');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { listEnabledServices, resolveServiceCommand, buildServiceEnv } = require('./manifest.cjs');
const { checkModuleDependencies, fetchHealth, probePort, HEALTH_PROBES } = require('./preflight.cjs');

const WIN32 = process.platform === 'win32';
const defaultLogger = { info: () => {}, warn: () => {}, error: () => {} };
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const quote = (part) => (/\s/.test(part) ? `"${part}"` : part);

// 日志合并窗口：服务可能高频刷日志，逐块 emit 会让 UI 事件风暴；120ms 合并一次足够流畅。
const LOG_FLUSH_MS = 120;
// 健康检查连续失败到这个次数才提示异常：偶发一次 GC 停顿不该惊动用户。
const HEALTH_FAIL_STREAK = 3;
const HEALTH_CHECK_INTERVAL_MS = 2000;
// Windows 兜底强杀后等待退出的时间。
const TASKKILL_WAIT_MS = 3000;
const FINAL_KILL_WAIT_MS = 1000;
// 外部实例（用户自己开的、本客户端只跟踪不接管）失效时的说明。
const EXTERNAL_DOWN_MESSAGE = '外部实例已不可用，请重启该服务或重启客户端以接管。';

// 服务进程监督器：按 npm script 原样拉起各模块，管端口归因、优雅停服与崩溃重启。
// 所有状态变化都通过 change 事件发出完整快照，UI 只消费快照，不直接碰内部记录。
function createSupervisor({
  repoRoot,
  config,
  watchdogPath,
  runtime = { execPath: 'node', env: {} },
  logger = defaultLogger,
  logLines = 200,
  healthProbes = {},
  clock = Date.now,
} = {}) {
  const supervisor = new EventEmitter();
  // 探针 = 内置真实端点形状 ∪ 注入的假探针（单测随机端口）。
  const probes = { ...HEALTH_PROBES, ...healthProbes };
  // runtime.env 是叠加项（如 ELECTRON_RUN_AS_NODE），不是替换：子进程仍需要 PATH 等系统变量。
  const baseEnv = { ...process.env, ...runtime.env };
  const startup = config.startup;
  const services = new Map();
  let installProgress = null;
  let runtimeInfo = null;
  let shuttingDown = false;

  const now = () => new Date(clock()).toISOString();

  for (const def of config.services ?? []) {
    services.set(def.id, {
      def,
      state: def.enabled === false ? 'disabled' : 'stopped',
      mode: null,
      pid: null,
      exitCode: null,
      startedAt: null,
      readyAt: null,
      attempts: 0,
      restarts: 0,
      command: null,
      ports: (def.ports ?? []).map((port) => ({ port, role: port === def.primaryPort ? 'primary' : 'secondary', status: 'unknown', owner: null })),
      missing: [],
      error: null,
      log: [],
      child: null,
      stopping: false,
      queue: null,
      gen: 0,
      readySince: 0,
      readyFailures: 0,
      startedClock: 0,
      startupDeadline: 0,
      secondaryError: null,
      monitoring: false,
      stopSeq: 0,
      timers: {},
    });
  }

  const get = (id) => {
    const svc = services.get(id);
    if (!svc) throw new Error(`未知的服务 id：${id}`);
    return svc;
  };
  const emit = () => supervisor.emit('change', supervisor.snapshot());
  const clearTimer = (svc, key) => { if (svc.timers[key]) { clearTimeout(svc.timers[key]); clearInterval(svc.timers[key]); svc.timers[key] = null; } };
  const clearTimers = (svc) => { for (const key of Object.keys(svc.timers)) clearTimer(svc, key); };
  const portsSignature = (svc) => svc.ports.map((entry) => `${entry.port}:${entry.status}:${entry.owner ?? ''}`).join('|');

  // 日志只进缓冲区并合并 emit；快照始终能同步读到最新日志，状态迁移另行立即 emit。
  const log = (svc, line) => {
    for (const part of String(line).split(/\r?\n/)) {
      if (!part) continue;
      svc.log.push(part);
      if (svc.log.length > logLines) svc.log.splice(0, svc.log.length - logLines);
    }
    if (!svc.timers.log) {
      svc.timers.log = setTimeout(() => {
        svc.timers.log = null;
        emit();
      }, LOG_FLUSH_MS);
    }
  };
  const note = (svc, message) => log(svc, `[supervisor] ${message}`);

  const resetRunState = (svc) => {
    clearTimers(svc);
    svc.child = null;
    svc.pid = null;
    svc.exitCode = null;
    svc.startedAt = null;
    svc.readyAt = null;
    svc.mode = null;
    svc.error = null;
    svc.secondaryError = null;
    svc.monitoring = false;
    svc.readyFailures = 0;
    for (const port of svc.ports) { port.status = 'unknown'; port.owner = null; }
  };

  // 用探针给所有端口归因。ours = 别的进程在跑本项目同款服务；foreign = 被无关程序占用。
  async function classifyPorts(svc, { silent = false } = {}) {
    for (const entry of svc.ports) {
      const verdict = await classifyWithProbes(entry.port);
      if (verdict === 'free') { entry.status = 'free'; entry.owner = null; }
      else if (verdict === 'ours') { entry.status = 'ready'; entry.owner = 'external'; }
      else { entry.status = 'busy'; entry.owner = 'foreign'; }
    }
    if (!silent) emit();
  }

  const fetchPrimary = (svc) => {
    const primary = svc.ports.find((p) => p.role === 'primary');
    return fetchHealth(primary.port, { probe: probes[primary.port] });
  };

  // 端口归因必须用本监督器合并后的探针（含单测注入的假探针）；
  // preflight 的 classifyPort 只认内置 HEALTH_PROBES，识别不了随机端口上的本项目服务。
  async function classifyWithProbes(port) {
    if (!(await probePort(port))) return 'free';
    const { ok } = await fetchHealth(port, { probe: probes[port] });
    return ok ? 'ours' : 'foreign';
  }

  // 次端口迟迟未监听时的中文说明：尽量点出受影响的标签页，用户才知道该看哪里。
  function secondaryTimeoutMessage(svc, missing) {
    const ports = missing.map((entry) => entry.port);
    const titles = [];
    for (const port of ports) {
      for (const tab of config.tabs ?? []) {
        try {
          if (Number(new URL(tab.url).port) === port && tab.title && !titles.includes(tab.title)) titles.push(tab.title);
        } catch { /* 非法标签地址在配置校验时已拦下 */ }
      }
    }
    const subject = titles.length > 0 ? `「${titles.join('」「')}」` : '相关标签页';
    return `端口 ${ports.join('、')} 未就绪，${subject}可能不可用，请查看服务日志。`;
  }

  // 主端口就绪后继续轮询次端口：监听即视为 ready/client（端口 spawn 前已验证空闲，
  // 且进程是刚拉起的，不再做探针匹配，避免 18775 这类兼容口被误判）。
  // 到启动超时仍没监听的次端口标 unknown 并写 error，但不把整个服务打成 failed。
  function scheduleSecondaryWatch(svc) {
    clearTimer(svc, 'secondary');
    const pending = () => svc.ports.filter((entry) => entry.role !== 'primary' && entry.status !== 'ready');
    if (pending().length === 0) return;
    const deadline = svc.startupDeadline || clock() + startup.healthTimeoutMs;
    let inFlight = false;
    svc.timers.secondary = setInterval(async () => {
      if (svc.state !== 'ready' || !svc.child || inFlight) return;
      inFlight = true;
      const waiting = pending();
      const results = await Promise.all(waiting.map(async (entry) => ({ entry, listening: await probePort(entry.port) })));
      inFlight = false;
      if (svc.state !== 'ready' || !svc.child) return;
      let changed = false;
      for (const { entry, listening } of results) {
        if (listening && entry.status !== 'ready') { entry.status = 'ready'; entry.owner = 'client'; changed = true; }
      }
      if (changed) emit();
      if (pending().length === 0) {
        clearTimer(svc, 'secondary');
        if (svc.secondaryError && svc.error === svc.secondaryError) { svc.error = null; svc.secondaryError = null; emit(); }
        return;
      }
      if (clock() < deadline) return;
      const missing = pending();
      for (const entry of missing) { entry.status = 'unknown'; entry.owner = null; }
      const message = secondaryTimeoutMessage(svc, missing);
      svc.secondaryError = message;
      svc.error = message;
      clearTimer(svc, 'secondary');
      logger.warn(`服务 ${svc.def.id} ${message}`);
      emit();
    }, startup.pollMs);
  }

  // 周期复查所有端口：标签页可用性直接取决于端口 status，必须跟着服务实际监听状态走。
  async function refreshPortStatuses(svc) {
    const before = portsSignature(svc);
    const results = await Promise.all(svc.ports.map(async (entry) => ({ entry, listening: await probePort(entry.port) })));
    for (const { entry, listening } of results) {
      entry.status = listening ? 'ready' : 'unknown';
      entry.owner = listening ? 'client' : null;
    }
    return portsSignature(svc) !== before;
  }

  function startMonitor(svc) {
    clearTimer(svc, 'monitor');
    svc.timers.monitor = setInterval(async () => {
      if (svc.state !== 'ready' || !svc.child || svc.monitoring) return;
      svc.monitoring = true;
      try {
        const { ok } = await fetchPrimary(svc);
        if (svc.state !== 'ready' || !svc.child) return;
        let changed = await refreshPortStatuses(svc);
        if (svc.state !== 'ready') return;
        if (ok) {
          svc.readyFailures = 0;
          if (svc.error?.startsWith('健康检查连续')) { svc.error = null; changed = true; }
        } else {
          svc.readyFailures += 1;
          if (svc.readyFailures >= HEALTH_FAIL_STREAK && svc.child?.exitCode === null && svc.error !== degradedMessage(svc)) {
            svc.error = degradedMessage(svc);
            logger.warn(`服务 ${svc.def.id} ${svc.error}`);
            changed = true;
          }
        }
        // 启动期未就绪的次端口后来补上了：清掉那条告警。
        if (svc.secondaryError && svc.error === svc.secondaryError && svc.ports.every((entry) => entry.status === 'ready')) {
          svc.error = null;
          svc.secondaryError = null;
          changed = true;
        }
        if (changed) emit();
      } catch { /* 监控失败不改变服务状态，下一轮继续 */ } finally {
        svc.monitoring = false;
      }
    }, HEALTH_CHECK_INTERVAL_MS);
  }

  // external 服务：每 2 秒探测主端口并复查全部端口归属。外部实例消失时状态仍是 external，
  // 只写 error 提醒用户，不擅自接管或强杀别人的进程。
  function startExternalMonitor(svc) {
    clearTimer(svc, 'monitor');
    const primary = svc.ports.find((entry) => entry.role === 'primary');
    svc.timers.monitor = setInterval(async () => {
      if (svc.state !== 'external' || svc.mode !== 'external' || svc.monitoring) return;
      svc.monitoring = true;
      try {
        const alive = await probePort(primary.port);
        if (svc.state !== 'external') return;
        const before = `${portsSignature(svc)}|${svc.error ?? ''}`;
        await classifyPorts(svc, { silent: true });
        if (svc.state !== 'external') return;
        if (!alive) {
          if (svc.error !== EXTERNAL_DOWN_MESSAGE) logger.warn(`服务 ${svc.def.id} ${EXTERNAL_DOWN_MESSAGE}`);
          svc.error = EXTERNAL_DOWN_MESSAGE;
        } else if (svc.error === EXTERNAL_DOWN_MESSAGE) {
          svc.error = null;
        }
        if (`${portsSignature(svc)}|${svc.error ?? ''}` !== before) emit();
      } catch { /* 下一轮继续 */ } finally {
        svc.monitoring = false;
      }
    }, HEALTH_CHECK_INTERVAL_MS);
  }

  function markReady(svc) {
    clearTimer(svc, 'poll');
    clearTimer(svc, 'timeout');
    svc.state = 'ready';
    svc.readyAt = now();
    svc.readySince = clock();
    svc.readyFailures = 0;
    svc.error = null;
    svc.secondaryError = null;
    svc.exitCode = null;
    for (const entry of svc.ports) {
      if (entry.role === 'primary') { entry.status = 'ready'; entry.owner = 'client'; }
      else { entry.status = 'pending'; entry.owner = null; }
    }
    note(svc, `服务已在端口 ${svc.ports.find((p) => p.role === 'primary').port} 就绪。`);
    // 稳定运行 stableMs 后重置崩溃重启预算：偶发一次崩溃不该永久计入连续次数。
    clearTimer(svc, 'stable');
    svc.timers.stable = setTimeout(() => {
      if (svc.state === 'ready') svc.restarts = 0;
    }, startup.stableMs);
    // 就绪后低频复查 primary 与所有端口：服务"活着"但接口连续不通时要在状态页可见。
    startMonitor(svc);
    scheduleSecondaryWatch(svc);
    emit();
  }

  const degradedMessage = (svc) => `健康检查连续 ${HEALTH_FAIL_STREAK} 次未通过，进程仍在运行，请查看服务日志。`;

  function markFailed(svc, message) {
    clearTimers(svc);
    svc.state = 'failed';
    svc.error = message;
    svc.secondaryError = null;
    for (const entry of svc.ports) { entry.status = 'unknown'; entry.owner = null; }
    logger.error(`服务 ${svc.def.id} 启动失败：${message}`);
    emit();
  }

  // 就绪轮询：探针通过即 ready；inFlight 防止上一轮 1.5s 超时的请求堆积。
  function schedulePoll(svc) {
    let inFlight = false;
    clearTimer(svc, 'poll');
    svc.timers.poll = setInterval(async () => {
      if (svc.state !== 'starting' || inFlight) return;
      inFlight = true;
      const { ok } = await fetchPrimary(svc);
      inFlight = false;
      if (svc.state === 'starting' && ok) markReady(svc);
    }, startup.pollMs);
  }

  function scheduleHealthTimeout(svc) {
    clearTimer(svc, 'timeout');
    svc.timers.timeout = setTimeout(async () => {
      if (svc.state !== 'starting') return;
      markFailed(svc, `健康检查超时（${Math.round(startup.healthTimeoutMs / 1000)} 秒），进程仍未就绪。`);
      const child = svc.child;
      if (child) await gracefulKill(svc, child);
    }, startup.healthTimeoutMs);
  }

  function onExit(svc, child, gen, code) {
    if (svc.child !== child || gen !== svc.gen) return; // 旧子进程的迟到事件
    clearTimers(svc);
    svc.child = null;
    svc.pid = null;
    svc.exitCode = code;
    svc.monitoring = false;
    svc.secondaryError = null;
    for (const entry of svc.ports) { entry.status = 'unknown'; entry.owner = null; }
    if (svc.stopping) {
      svc.stopping = false;
      svc.state = 'stopped';
      svc.error = null;
      svc.mode = null;
      emit();
      return;
    }
    if (svc.state === 'starting') {
      svc.state = 'failed';
      svc.error = `进程在就绪前退出（退出码 ${code ?? '未知'}）。`;
      logger.error(`服务 ${svc.def.id} ${svc.error}`);
      emit();
      return;
    }
    if (svc.state === 'ready') {
      svc.state = 'crashed';
      const stable = clock() - svc.readySince >= startup.stableMs;
      if (stable) svc.restarts = 0;
      if (!shuttingDown && svc.restarts < startup.maxRestarts) {
        svc.restarts += 1;
        svc.error = `进程意外退出（退出码 ${code ?? '未知'}），${startup.restartDelayMs / 1000} 秒后自动重启（第 ${svc.restarts}/${startup.maxRestarts} 次）。`;
        note(svc, svc.error);
        clearTimer(svc, 'restart');
        // 记录发起重启时的停止序号：期间用户点过停止，就不再自动拉起。
        const restartSeq = svc.stopSeq;
        svc.timers.restart = setTimeout(() => {
          if (!shuttingDown && svc.state === 'crashed' && svc.stopSeq === restartSeq) {
            // 走 enqueue 串行队列，避免和用户手动 stop/start 交错。
            supervisor.startService(svc.def.id).catch(() => {});
          }
        }, startup.restartDelayMs);
      } else {
        svc.error = shuttingDown
          ? `进程已退出（退出码 ${code ?? '未知'}）。`
          : `进程意外退出（退出码 ${code ?? '未知'}），已连续崩溃 ${svc.restarts} 次，停止自动重启。`;
        note(svc, svc.error);
      }
      emit();
      return;
    }
    // failed（如健康检查超时后强杀）维持 failed；stopped/external 等状态不受影响。
    emit();
  }

  // 优雅停服：先走 IPC → 服务自己的 SIGTERM 处理器（会释放 operation.lock），
// 超时后 taskkill 整树强杀，最后 child.kill() 兜底。
  async function gracefulKill(svc, child) {
    clearTimers(svc);
    const exited = child.exitCode !== null || child.signalCode !== null
      ? Promise.resolve()
      : new Promise((resolve) => child.once('exit', resolve));
    try { if (child.connected) child.send({ type: 'stop' }); } catch { /* 通道已关，直接走强杀分支 */ }
    await Promise.race([exited, delay(startup.graceMs)]);
    if (await isSettled(exited)) return;
    if (WIN32 && child.pid) {
      try { spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true }); } catch { /* 兜底 kill 会接手 */ }
    } else {
      try { child.kill('SIGTERM'); } catch { /* 进程可能已退出 */ }
    }
    await Promise.race([exited, delay(TASKKILL_WAIT_MS)]);
    if (await isSettled(exited)) return;
    try { child.kill('SIGKILL'); } catch { /* 已退出 */ }
    await Promise.race([exited, delay(FINAL_KILL_WAIT_MS)]);
  }

  const isSettled = (promise) => Promise.race([promise.then(() => true, () => true), delay(0).then(() => false)]);

  async function startNow(id) {
    const svc = get(id);
    // 正在停止或整体退出中：不再启动（自动重启与手动操作交错时可能走到这里）。
    if (svc.state === 'stopping' || shuttingDown) return;
    if (svc.def.enabled === false) {
      resetRunState(svc);
      svc.state = 'disabled';
      svc.missing = [];
      emit();
      return;
    }
    if (svc.state === 'starting' || svc.state === 'ready') return; // 已在启动或运行中
    resetRunState(svc);
    svc.missing = [];
    svc.gen += 1;

    // 1. 依赖未装好就不拉起，状态页直接给出安装指引。
    const deps = checkModuleDependencies(repoRoot, svc.def.module);
    if (!deps.installed) {
      svc.missing = deps.missing;
      svc.state = 'missing-deps';
      svc.error = `缺少依赖：${deps.missing.join('、')}；请在客户端里执行「安装依赖」。`;
      emit();
      return;
    }

    // 2. 解析 npm script（原样还原命令行），失败按 failed 呈现。
    let command;
    try {
      command = resolveServiceCommand(svc.def, repoRoot);
    } catch (error) {
      svc.state = 'failed';
      svc.error = error.message;
      emit();
      return;
    }
    svc.command = [runtime.execPath, '--import', quote(watchdogPath), ...command.nodeOptions, quote(command.entry), ...command.entryArgs.map(quote)].join(' ');

    // 3. 端口归因：primary 已有本项目实例 → external 不再拉起；
    //    primary 空闲但次端口上有本项目实例（例如只带正式星图的旧客户端）→ conflict；
    //    任一端口被无关程序占用 → conflict。
    await classifyPorts(svc);
    const primary = svc.ports.find((p) => p.role === 'primary');
    if (primary.owner === 'external') {
      svc.state = 'external';
      svc.mode = 'external';
      svc.readyAt = now();
      svc.error = null;
      note(svc, `检测到端口 ${primary.port} 已有本项目的服务在运行，本客户端不再重复拉起。`);
      startExternalMonitor(svc);
      emit();
      return;
    }
    const strayOwn = svc.ports.find((entry) => entry.role !== 'primary' && entry.owner === 'external');
    if (primary.status === 'free' && strayOwn) {
      svc.state = 'conflict';
      svc.error = `端口 ${strayOwn.port} 已有本项目实例在运行，可能是未关闭的旧客户端；请先关闭它。`;
      emit();
      return;
    }
    const foreign = svc.ports.find((p) => p.owner === 'foreign');
    if (foreign) {
      svc.state = 'conflict';
      svc.error = `端口 ${foreign.port} 已被其它程序占用，无法启动「${svc.def.title}」。`;
      emit();
      return;
    }

    // 4. 拉起：--import 注入 watchdog；Windows 上 --import 必须用 file:// URL，裸路径会被当成 c: 协议。
    //    Windows 上额外 detached：脱离 libuv 的 kill-on-close Job Object，客户端崩溃/被强杀时
    //    服务仍能存活并收到 IPC disconnect，从而优雅退出（释放 operation.lock）；
    //    正常退出仍走 {type:'stop'}，不依赖 detached。
    const args = ['--import', pathToFileURL(watchdogPath).href, ...command.nodeOptions, command.entry, ...command.entryArgs];
    const env = buildServiceEnv(svc.def, command, { baseEnv }, { loopbackDefaults: config.loopbackDefaults !== false });
    let child;
    try {
      child = spawn(runtime.execPath, args, {
        cwd: command.cwd,
        env,
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        windowsHide: true,
        detached: WIN32,
      });
    } catch (error) {
      svc.state = 'failed';
      svc.error = `进程启动失败：${error.message}`;
      emit();
      return;
    }
    svc.child = child;
    svc.gen += 1;
    const gen = svc.gen;
    svc.pid = child.pid ?? null;
    svc.state = 'starting';
    svc.mode = 'managed';
    svc.attempts += 1;
    svc.exitCode = null;
    svc.startedAt = now();
    svc.startedClock = clock();
    svc.startupDeadline = svc.startedClock + startup.healthTimeoutMs;
    svc.readyAt = null;
    for (const entry of svc.ports) { entry.status = 'pending'; entry.owner = null; }
    note(svc, `已启动进程（pid ${svc.pid}）：${svc.command}`);
    const pipe = (stream, tag) => {
      let buffered = '';
      stream.setEncoding('utf8');
      stream.on('data', (chunk) => {
        buffered += chunk;
        const lines = buffered.split(/\r?\n/);
        buffered = lines.pop() ?? '';
        log(svc, lines.filter(Boolean).map((line) => `[${tag}] ${line}`).join('\n'));
      });
      stream.on('end', () => { if (buffered) log(svc, `[${tag}] ${buffered}`); });
    };
    pipe(child.stdout, 'stdout');
    pipe(child.stderr, 'stderr');
    child.on('error', (error) => {
      if (svc.child === child && svc.state === 'starting') markFailed(svc, `进程启动失败：${error.message}`);
    });
    child.on('exit', (code) => onExit(svc, child, gen, code));
    emit();
    schedulePoll(svc);
    scheduleHealthTimeout(svc);
  }

  // 同一服务的操作串行化，避免"启动进行中又点停止"造成的交错。
  const enqueue = (svc, operation) => {
    svc.queue = (svc.queue ?? Promise.resolve()).then(operation, operation);
    return svc.queue;
  };

  async function stopNow(id) {
    const svc = get(id);
    // external：不是本客户端拉起的，只解除跟踪，绝不能替用户停掉他们自己开的服务。
    if (svc.mode === 'external') {
      resetRunState(svc);
      svc.state = 'stopped';
      emit();
      return;
    }
    const child = svc.child;
    if (!child) {
      clearTimers(svc);
      if (svc.state !== 'disabled') { svc.state = 'stopped'; svc.mode = null; svc.error = null; }
      for (const entry of svc.ports) { entry.status = 'unknown'; entry.owner = null; }
      emit();
      return;
    }
    svc.stopping = true;
    svc.state = 'stopping';
    emit();
    await gracefulKill(svc, child); // 退出事件里置为 stopped
    svc.stopping = false;
  }

  // 启动也记录发起时的停止序号：若排队期间用户点了停止，这条启动请求作废，避免 stop 后又被拉起。
  supervisor.startService = (id) => {
    const svc = get(id);
    const seq = svc.stopSeq;
    return enqueue(svc, () => (svc.stopSeq === seq ? startNow(id) : undefined));
  };
  // 同步累加停止序号：让已经排队/已触发的自动重启知道「用户刚要求停止」。
  supervisor.stopService = (id) => {
    const svc = get(id);
    svc.stopSeq += 1;
    return enqueue(svc, () => stopNow(id));
  };
  supervisor.restartService = async (id) => {
    await supervisor.stopService(id);
    await supervisor.startService(id);
  };

  supervisor.start = async () => {
    // 按配置顺序串行启动：并行拉起会让端口归因互相误判。
    for (const service of listEnabledServices(config)) {
      await supervisor.startService(service.id);
    }
  };

  supervisor.stopAll = async () => {
    shuttingDown = true;
    // 先清掉所有定时器：崩溃重启、端口轮询、external 监控都不能在停机期间再动。
    for (const svc of services.values()) clearTimers(svc);
    // 逆序停：后启动的服务可能依赖先启动的（agent 依赖采集台）。
    const managed = [...services.values()].filter((svc) => svc.mode === 'managed' || svc.child).reverse();
    for (const svc of managed) {
      await supervisor.stopService(svc.def.id);
    }
    shuttingDown = false;
  };

  supervisor.snapshot = () => ({
    updatedAt: now(),
    services: [...services.values()].map((svc) => ({
      id: svc.def.id,
      title: svc.def.title,
      module: svc.def.module,
      state: svc.state,
      mode: svc.mode,
      pid: svc.pid,
      exitCode: svc.exitCode,
      startedAt: svc.startedAt,
      readyAt: svc.readyAt,
      attempts: svc.attempts,
      restarts: svc.restarts,
      command: svc.command,
      ports: svc.ports.map(({ port, role, status, owner }) => ({ port, role, status, owner })),
      missing: [...svc.missing],
      error: svc.error,
      log: [...svc.log],
    })),
    installing: installProgress,
    runtime: runtimeInfo,
  });

  supervisor.setInstallProgress = (info) => { installProgress = info; emit(); };
  supervisor.setRuntimeInfo = (info) => { runtimeInfo = info; emit(); };

  return supervisor;
}

module.exports = { createSupervisor };
