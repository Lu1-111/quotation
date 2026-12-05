// Electron 主进程入口：解析参数 → 准备目录与日志 → 单实例 → 建监督器与主窗口 → 注册 IPC →
// 后台拉起本机服务 → 退出时逆序优雅停服。业务模块的代码、.env、端口一律不动，
// 监督器按各模块现有 npm script 原样拉起，本文件只做「胶水」。
const { app, dialog, ipcMain, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const { resolvePaths } = require('./paths.cjs');
const { loadClientConfig, managedOrigins } = require('./manifest.cjs');
const { checkSystemRuntime, inspectBrowser, installDependencies } = require('./preflight.cjs');
const { createSupervisor } = require('./supervisor.cjs');
const { createNavigationPolicy } = require('./navigation-policy.cjs');
const { createMainWindow } = require('./windows.cjs');
const {
  resolveSecretsDir,
  serviceOriginFromConfig,
  getApiConfig,
  saveApiConfig,
  testApiConfig,
} = require('./api-config.cjs');

// ---- 命令行参数（smoke 用于无交互验证）----
// 同时支持 `--flag=value` 与 `--flag value`：后者只在下一个参数不以 `--` 开头时取值，
// 布尔开关（如 --smoke）没有值或后面紧跟另一个开关时保持 true。
const parseArgv = (argv) => {
  const options = {};
  for (let i = 0; i < argv.length; i += 1) {
    const item = String(argv[i]);
    const match = /^--([a-z][a-z0-9-]*)(?:=(.*))?$/.exec(item);
    if (!match) continue;
    const key = match[1];
    if (match[2] !== undefined) { options[key] = match[2]; continue; }
    const next = argv[i + 1];
    if (next !== undefined && !String(next).startsWith('--')) { options[key] = String(next); i += 1; }
    else options[key] = true;
  }
  return options;
};
const options = parseArgv(process.argv.slice(1));
const smoke = options.smoke === true || options.smoke === 'true';
const smokeTimeoutMs = Number(options.timeout) > 0 ? Number(options.timeout) : 120000;
const smokeTab = typeof options.tab === 'string' && options.tab ? options.tab : null;
const capturePath = typeof options.capture === 'string' && options.capture ? options.capture : null;
const reportPath = typeof options.report === 'string' && options.report ? options.report : null;

// ---- smoke 全局硬超时：在最早阶段兜底，任何等待路径卡死时都能以非零码退出 ----
let smokeHardTimer = null;
const clearSmokeTimer = () => {
  if (smokeHardTimer) { clearTimeout(smokeHardTimer); smokeHardTimer = null; }
};
if (smoke) {
  smokeHardTimer = setTimeout(() => {
    console.error(`[smoke] 全局超时（${smokeTimeoutMs + 30000}ms），强制退出`);
    app.exit(1);
  }, smokeTimeoutMs + 30000);
  // 不单独因为这个兜底计时器拖住进程；smoke 正常结束时会显式清除。
  smokeHardTimer.unref?.();
}

// ---- 路径与数据目录：必须在 ready 之前把 userData 指到客户端数据目录，----
// 本机页面的 localStorage / 知乎 OAuth Cookie 才会落在这里而不是 Electron 默认档案。
// 注意：单实例锁按 userData 目录区分，因此 setPath 必须早于 requestSingleInstanceLock。
const paths = resolvePaths({
  isPackaged: app.isPackaged,
  resourcesPath: process.resourcesPath,
  appDataPath: app.getPath('appData'),
});
fs.mkdirSync(paths.dataDir, { recursive: true });
fs.mkdirSync(paths.logDir, { recursive: true });
app.setPath('userData', paths.dataDir);
app.setAppUserModelId('dev.quotation.desktop');

// ---- 日志器：console + 文件（追加；超过约 2MB 轮转为 .1）----
const logFile = path.join(paths.logDir, 'desktop-client.log');
const toText = (value) => {
  if (typeof value === 'string') return value;
  try { return JSON.stringify(value) ?? String(value); } catch { return String(value); }
};
const writeLog = (level, args) => {
  const line = `[${new Date().toISOString()}] [${level}] ${args.map(toText).join(' ')}`;
  if (level === 'error') console.error(line); else if (level === 'warn') console.warn(line); else console.log(line);
  try {
    if (fs.existsSync(logFile) && fs.statSync(logFile).size > 2 * 1024 * 1024) {
      fs.renameSync(logFile, `${logFile}.1`); // 只留一代，够排查最近一次会话
    }
    fs.appendFileSync(logFile, `${line}\n`);
  } catch {}
};
const logger = {
  info: (...args) => writeLog('info', args),
  warn: (...args) => writeLog('warn', args),
  error: (...args) => writeLog('error', args),
};

// ---- 版本号：壳页面经 DESKTOP_APP_VERSION 读取 ----
try {
  const pkg = require(path.join(paths.clientDir, 'package.json'));
  process.env.DESKTOP_APP_VERSION = String(pkg?.version || '0.0.0');
} catch { process.env.DESKTOP_APP_VERSION = '0.0.0'; }

// ---- 启动主体：单实例锁失败时绝不进入（用函数包住，配合显式分支阻止后续初始化）----
const start = () => {
  const state = { config: null, policy: null, supervisor: null, windows: null, quitting: false, runtimeInfo: {}, installJob: null };
  let mainWindow = null;

  app.on('second-instance', () => { if (mainWindow && !mainWindow.isDestroyed()) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.focus(); } });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', (event) => {
    // 退出流程只进入一次：之后任何再次触发的 quit（包括 app.exit 前后）都不得取消或重入。
    if (state.quitting) { event.preventDefault(); return; }
    event.preventDefault();
    state.quitting = true;
    // 停服期间先隐藏窗口，避免窗口已经消失很久、进程却还在后台收尾。
    try { if (mainWindow && !mainWindow.isDestroyed() && typeof mainWindow.hide === 'function') mainWindow.hide(); } catch {}
    const hardExit = setTimeout(() => {
      logger.error('停止服务超时（20 秒），强制退出');
      app.exit(1);
    }, 20000);
    // 先销毁窗口与内容视图：页面里的 SSE / 轮询会立刻断开，服务端 server.close() 才能
    // 及时完成；否则 agent 的正式星图会等看门狗的 10 秒兜底才退出。
    try { state.windows?.destroy(); } catch (error) { logger.warn(`窗口清理失败：${error?.message || error}`); }
    // 这个计时器必须保持引用：它唯一的作用就是在 stopAll 卡死时强制退出。
    // 正常完成时在下面的 then 里清除。
    // Promise.resolve().then 同时兜住 stopAll 的同步抛错与异步 rejection。
    void Promise.resolve()
      .then(() => state.supervisor?.stopAll())
      .catch((error) => logger.error(`停止服务失败：${error?.message || error}`))
      .then(() => {
        clearTimeout(hardExit);
        app.exit(0);
      });
  });

  const fail = (error) => {
    const message = String(error?.message || error);
    logger.error(`启动失败：${message}`);
    clearSmokeTimer();
    if (smoke) { app.exit(1); return; }
    dialog.showErrorBox('可知星域桌面客户端启动失败', message);
    app.exit(1);
  };

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const isEnabled = (id) => state.config?.services?.find((s) => s.id === id)?.enabled !== false;
  // 稳定态：这些状态不会再自己变化，smoke 可以据此判定
  const SMOKE_STABLE = new Set(['ready', 'external', 'failed', 'crashed', 'missing-deps', 'conflict']);

  // ---- 快照广播（节流约 150ms）：『desktop:update』只推快照，UiState 由 windows 自行推送 ----
  let updateTimer = null;
  const broadcastSnapshot = () => {
    const wc = mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null;
    if (!wc || updateTimer) return;
    updateTimer = setTimeout(() => {
      updateTimer = null;
      try { if (!wc.isDestroyed()) wc.send('desktop:update', state.supervisor.snapshot()); } catch {}
    }, 150);
  };

  // runtime 契约：壳页面读 rt.node / rt.browser / rt.packaged / rt.repoRoot / rt.dataDir / rt.appVersion。
  // 每次更新后立即写入监督器，状态页才能通过快照读到。
  const syncRuntimeInfo = () => {
    try { state.supervisor?.setRuntimeInfo({ ...state.runtimeInfo }); } catch (error) { logger.warn(`写入运行环境信息失败：${error?.message || error}`); }
  };

  // ---- IPC：所有来自渲染进程的调用都要求 e.sender 是主窗口（壳页面）的 webContents ----
  const assertSender = (event) => {
    const wc = mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null;
    if (!wc || !event || event.sender !== wc) throw new Error('拒绝未授权的调用方');
    // electron.d.ts：IpcMainEvent / IpcMainInvokeEvent 的 senderFrame 为 WebFrameMain | null，
    // WebContents.mainFrame 为主框架；两者必须是同一帧，避免内容视图或子框架伪造壳页面 IPC。
    // （mainFrame 取不到时退回仅校验 sender，并在下方注释说明；senderFrame 在帧导航/销毁后
    // 可能为 null，此时同样无法通过严格校验。）
    let mainFrame = null;
    try { mainFrame = wc.mainFrame; } catch {}
    // 不比较对象身份：同一帧在不同调用里可能是不同的包装对象，用 processId + routingId 判等。
    if (mainFrame && event.senderFrame) {
      const sender = event.senderFrame;
      const sameFrame = sender === mainFrame
        || (sender.processId === mainFrame.processId && sender.routingId === mainFrame.routingId);
      if (!sameFrame) throw new Error('拒绝未授权的调用方');
    }
  };
  const requireString = (value, name) => {
    if (typeof value !== 'string' || !value) throw new Error(`参数 ${name} 必须是非空字符串`);
    return value;
  };
  // policy 可能没有 isManaged：退化为用 managedOrigins 集合判断
  const isManagedUrl = (url) => {
    try { return state.managedOriginSet?.has(new URL(url).origin) || false; } catch { return false; }
  };
  const managedAllowed = (url) => (typeof state.policy?.isManaged === 'function' ? state.policy.isManaged(url) : isManagedUrl(url));

  const registerIpc = () => {
    const handleSafely = (channel, fn) => {
      ipcMain.handle(channel, async (event, ...rest) => { assertSender(event); return fn(event, ...rest); });
    };
    ipcMain.handle('desktop:snapshot', (event) => { assertSender(event); return state.supervisor.snapshot(); });
    ipcMain.handle('desktop:ui-state', (event) => { assertSender(event); return state.windows.getUiState(); });

    handleSafely('desktop:service-action', async (_event, id, action) => {
      requireString(id, 'id');
      const methods = { start: 'startService', stop: 'stopService', restart: 'restartService' };
      // 用 Object.hasOwn 而不是真值判断：避免传入 'constructor' / '__proto__' 这类原型链键。
      if (typeof action !== 'string' || !Object.hasOwn(methods, action)) throw new Error(`不支持的服务操作：${toText(action)}`);
      await state.supervisor[methods[action]](id);
      return true;
    });

    // 依赖安装：同一时间只允许一个任务；过程经 setInstallProgress 反映进快照
    handleSafely('desktop:install-deps', async () => {
      if (state.installJob) throw new Error('已有依赖安装任务在进行中');
      const controller = new AbortController();
      state.installJob = { controller };
      const logLines = [];
      supervisorInstallProgress(true, null, logLines);
      try {
        const results = await installDependencies(paths.repoRoot, state.config.installModules || [], {
          signal: controller.signal,
          onLog: (line, module) => {
            logLines.push(`[${module || 'install'}] ${toText(line)}`);
            if (logLines.length > 200) logLines.splice(0, logLines.length - 200); // 只留最近 200 行
            supervisorInstallProgress(true, module || null, logLines);
          },
        });
        return results;
      } finally {
        state.installJob = null;
        supervisorInstallProgress(null);
        // 装完自动重启缺依赖的服务（结果失败也无妨，startService 会把状态如实写回快照）
        const snap = state.supervisor.snapshot();
        for (const service of snap.services || []) {
          if (service.state === 'missing-deps' && isEnabled(service.id)) {
            void state.supervisor.startService(service.id).catch(() => {});
          }
        }
      }
    });
    handleSafely('desktop:install-deps-cancel', async () => {
      if (!state.installJob) return false;
      state.installJob.controller.abort();
      return true;
    });

    handleSafely('desktop:open-external', (_event, url) => {
      requireString(url, 'url');
      let parsed; try { parsed = new URL(url); } catch { throw new Error('链接格式无效'); }
      if (!/^https?:$/.test(parsed.protocol)) throw new Error('仅允许 http(s) 链接');
      if (state.policy.classify(url) !== 'external') return false; // in-app / deny 一律不放出去
      void shell.openExternal(url).catch((error) => logger.warn(`打开外链失败：${error?.message || error}`));
      return true;
    });
    handleSafely('desktop:open-in-browser', (_event, url) => {
      requireString(url, 'url');
      let parsed; try { parsed = new URL(url); } catch { return false; }
      // 带凭据的地址会把用户名密码暴露给系统浏览器与目标站点，直接拒绝。
      if (!/^https?:$/.test(parsed.protocol) || parsed.username || parsed.password) return false;
      if (!managedAllowed(url)) return false;
      void shell.openExternal(url).catch((error) => logger.warn(`在系统浏览器打开失败：${error?.message || error}`));
      return true;
    });
    // 日志目录固定是 paths.logDir：不接受渲染进程传路径，避免被诱导打开任意文件/目录。
    handleSafely('desktop:open-logs-dir', async () => {
      const message = await shell.openPath(paths.logDir);
      if (typeof message === 'string' && message) throw new Error(`打开日志目录失败：${message}`);
      return true;
    });
    handleSafely('desktop:select-tab', (_event, id) => {
      requireString(id, 'id');
      return state.windows.selectTab(id);
    });
    handleSafely('desktop:inspect-browser', async () => {
      const result = await inspectBrowser(paths.repoRoot);
      state.runtimeInfo.browser = result;
      syncRuntimeInfo();
      return result;
    });
    const apiConfigOpts = () => ({
      serviceUrl: serviceOriginFromConfig(state.config),
      secretsDir: resolveSecretsDir({ paths, isPackaged: app.isPackaged, env: process.env }),
      env: process.env,
    });
    handleSafely('desktop:get-api-config', async () => getApiConfig(apiConfigOpts()));
    handleSafely('desktop:save-api-config', async (_event, payload) => {
      const saved = await saveApiConfig(payload, apiConfigOpts());
      logger.info(`已通过桌面状态页更新 API 配置（model=${saved.modelName || '未设置'}，ready=${saved.ready}）`);
      return saved;
    });
    handleSafely('desktop:test-api-config', async (_event, payload) => testApiConfig(payload, apiConfigOpts()));

    // ipcMain.on 的回调抛错不会传回渲染进程，吞掉即可
    ipcMain.on('desktop:navigate', (event, direction) => {
      try {
        assertSender(event);
        if (direction === 'back' || direction === 'forward' || direction === 'reload') state.windows.navigate(direction);
      } catch {}
    });
    ipcMain.on('desktop:bar-height', (event, height) => {
      try { assertSender(event); if (typeof height === 'number' && Number.isFinite(height)) state.windows.setBarHeight(height); } catch {}
    });
  };
  const supervisorInstallProgress = (active, current, log) => {
    try {
      state.supervisor.setInstallProgress(active === null ? null : { active, current, log: [...log] });
    } catch (error) { logger.warn(`写入安装进度失败：${error?.message || error}`); }
  };

  // ---- smoke 模式：等服务稳定 → 切标签等首屏 → 截图 → 写报告 → 停服退出 ----
  async function runSmoke() {
    const startedAt = Date.now();
    let error = null;
    let captured = false;
    let captureKind = null;
    try {
      // 1) 等所有 enabled 服务进入稳定状态，或到达上限
      while (Date.now() - startedAt < smokeTimeoutMs) {
        const snap = state.supervisor.snapshot();
        const enabled = (snap.services || []).filter((s) => isEnabled(s.id));
        if (enabled.length > 0 && enabled.every((s) => SMOKE_STABLE.has(s.state))) break;
        await sleep(300);
      }
      // 2) 切到指定标签，等 did-finish-load（以 UiState 里 ready/error 为准）再留 1500ms 首屏渲染
      if (smokeTab) {
        state.windows.selectTab(smokeTab);
        const deadline = Date.now() + Math.max(smokeTimeoutMs - (Date.now() - startedAt), 5000);
        while (Date.now() < deadline) {
          const ui = state.windows.getUiState();
          const tab = (ui.tabs || []).find((t) => t.id === smokeTab);
          if (tab && (tab.status === 'ready' || tab.status === 'error')) break;
          await sleep(200);
        }
        await sleep(1500);
      }
      // 3) 截图（窗口此时应已可见，合成器才能取到画面）
      if (capturePath) {
        captureKind = await state.windows.captureTo(capturePath);
        captured = true;
        logger.info(`截图已写入 ${capturePath}（来源：${captureKind}）`);
      }
    } catch (e) {
      error = String(e?.message || e);
      logger.error(`smoke 检查失败：${error}`);
    }
    // 4) 报告与退出码
    const snapshot = state.supervisor.snapshot();
    const uiState = state.windows.getUiState();
    if (reportPath) {
      try {
        fs.mkdirSync(path.dirname(reportPath), { recursive: true });
        fs.writeFileSync(reportPath, JSON.stringify({ snapshot, uiState, captured, captureKind, error }, null, 2));
      } catch (e) { logger.error(`写 smoke 报告失败：${e?.message || e}`); }
    }
    const enabled = (snapshot.services || []).filter((s) => isEnabled(s.id));
    const allReady = enabled.length > 0 && enabled.every((s) => s.state === 'ready' || s.state === 'external');
    const tabReady = !smokeTab || (uiState.tabs || []).some((t) => t.id === smokeTab && t.status === 'ready');
    const captureOk = !capturePath || captured === true;
    const code = allReady && error === null && tabReady && captureOk ? 0 : 1;
    logger.info(`smoke 结束：退出码 ${code}（${enabled.map((s) => `${s.id}=${s.state}`).join(' ') || '无 enabled 服务'}）`);
    clearSmokeTimer();
    await Promise.resolve().then(() => state.supervisor.stopAll()).catch(() => {});
    app.exit(code);
  }

  // ---- ready 之后的主流程 ----
  async function bootstrap() {
    // 壳页面 runtime 契约的初始值：系统/浏览器检查结果稍后按 node / browser 字段补进来。
    state.runtimeInfo = {
      repoRoot: paths.repoRoot,
      dataDir: paths.dataDir,
      appVersion: process.env.DESKTOP_APP_VERSION || '0.0.0',
      packaged: app.isPackaged,
    };
    try {
      state.config = loadClientConfig(paths.configPath, paths.localConfigPath, paths.repoRoot);
    } catch (error) {
      fail(new Error(`配置读取失败：${error?.message || error}`)); return;
    }
    const managedList = managedOrigins(state.config);
    state.managedOriginSet = new Set(managedList);
    state.policy = createNavigationPolicy({ managedOrigins: managedList, inAppExternalOrigins: state.config.inAppExternalOrigins || [] });
    // 打包态把 star-atlas 运行数据与密钥持久化到用户数据目录，升级或只读安装目录均不丢数据
    const packagedDataEnv = app.isPackaged
      ? {
          ELECTRON_RUN_AS_NODE: '1',
          ...(process.env.STAR_ATLAS_DATA_DIR ? {} : { STAR_ATLAS_DATA_DIR: path.join(paths.dataDir, 'star-atlas-data') }),
          ...(process.env.STAR_ATLAS_SECRETS_DIR ? {} : { STAR_ATLAS_SECRETS_DIR: path.join(paths.dataDir, 'star-atlas-secrets') }),
        }
      : {};
    state.supervisor = createSupervisor({
      repoRoot: paths.repoRoot,
      config: state.config,
      watchdogPath: paths.watchdogPath,
      // 打包态用 Electron 自带的 ElectronRunAsNode 跑 npm script；开发态直接用系统 node
      runtime: app.isPackaged
        ? { execPath: process.execPath, env: packagedDataEnv }
        : { execPath: 'node', env: {} },
      logger,
    });
    // 先写入运行环境信息再建窗口：壳页面第一次拿到的快照就带 runtime。
    syncRuntimeInfo();
    state.windows = createMainWindow({ config: state.config, policy: state.policy, paths, supervisor: state.supervisor, logger, isPackaged: app.isPackaged, env: process.env });
    mainWindow = state.windows.win;
    registerIpc();

    state.supervisor.on('change', (snapshot) => {
      try {
        logger.info(`服务状态：${(snapshot?.services || []).map((s) => `${s.id}=${s.state}`).join(' ') || '无'}`);
      } catch {}
      broadcastSnapshot();
    });

    // 并行后台链路：立即拉起服务，同时并行做 Node 与浏览器环境自检，不再串行阻塞首屏就绪。
    void (async () => {
      const runtimeCheckTask = checkSystemRuntime()
        .then((system) => {
          state.runtimeInfo.node = system;
          syncRuntimeInfo();
          if (!system?.ok && !app.isPackaged) {
            logger.warn(`系统 Node 运行时不满足要求（当前 ${system?.version || '未知'}），服务可能无法启动`);
          }
        })
        .catch((error) => logger.error(`系统运行时检查失败：${error?.message || error}`));

      const browserCheckTask = inspectBrowser(paths.repoRoot)
        .then((browser) => {
          state.runtimeInfo.browser = browser;
          syncRuntimeInfo();
        })
        .catch((error) => logger.error(`采集浏览器检查失败：${error?.message || error}`));

      const supervisorStartTask = state.supervisor.start()
        .catch((error) => logger.error(`监督器启动失败：${error?.message || error}`));

      await supervisorStartTask;
      if (smoke) {
        await Promise.allSettled([runtimeCheckTask, browserCheckTask]);
        void runSmoke();
      }
    })();
  }

  app.whenReady().then(async () => {
    try { await bootstrap(); } catch (error) { fail(error); }
  }).catch(fail);
};

// ---- 单实例锁：避免两个客户端同时管同一批端口与数据目录 ----
// 锁按 userData 区分，所以上面的 app.setPath('userData') 必须先执行。
// 用 IIFE + 显式 return 保证锁失败时绝不会继续初始化监督器 / 窗口 / IPC。
(() => {
  if (!app.requestSingleInstanceLock()) {
    // smoke 下锁失败视为异常（很可能有旧实例污染验证结果），用非零码提示；
    // 正常启动按“已有实例”语义静默退出 0。
    if (smoke) app.exit(1); else app.exit(0);
    return;
  }
  start();
})();
