// 主窗口与标签页管理：壳页面（shell/index.html）画顶栏，业务标签用 WebContentsView 叠在其下。
// 为什么用 WebContentsView 而不是 iframe / 自定义协议：本机页面校验 Host / Origin / Sec-Fetch-Site
// 且 CSP frame-ancestors 'none'，必须以 http://127.0.0.1:<端口> 顶层导航加载。
// 为什么切换标签不销毁视图：页面里的 SSE、定时器不能断（agent/web.mjs 60 秒不轮询会取消同步），
// 视图创建一次后只做挂载 / 摘除；webPreferences.backgroundThrottling 按标签的 keepAlive 配置，
// 缺省保持后台不节流。
const { app, BrowserWindow, WebContentsView, desktopCapturer, screen, session, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

// managedOrigins(config) 是权限白名单的权威来源；manifest.cjs 尚未就绪时退化为不授权剪贴板。
let manifestManagedOrigins = null;
try { ({ managedOrigins: manifestManagedOrigins } = require('./manifest.cjs')); } catch {}

const BAR_HEIGHT_DEFAULT = 44;
const BAR_HEIGHT_MIN = 28;
const BAR_HEIGHT_MAX = 120;
const UI_PUSH_MS = 150; // UiState 广播节流，避免高频导航事件刷爆渲染进程
const WINDOW_STATE_SAVE_MS = 300; // 窗口几何状态防抖保存，避免拖动缩放高频落盘
const WINDOW_DEFAULT_WIDTH = 1280;
const WINDOW_DEFAULT_HEIGHT = 860;
const WINDOW_MIN_WIDTH = 960;
const WINDOW_MIN_HEIGHT = 640;
const WINDOW_BG_COLOR = '#070a14'; // 与星域主题一致的深色背景，消除 Windows 挂载白闪
const WINDOW_TITLE = '可知星域桌面客户端';
const TAB_STATUS_ID = 'status';
// 服务从不可用恢复到可用时，同一标签的自动刷新节流；避免监督器抖动导致 reload 循环。
const REFRESH_THROTTLE_MS = 2000;
// smoke 截图整体超时：desktopCapturer / capturePage 卡住时不能让 smoke 永远挂着。
const CAPTURE_TIMEOUT_MS = 15000;

// did-fail-load 的 -3 是 ERR_ABORTED：被我们 preventDefault 拦下 / 主动取消的导航不算加载失败
const ERR_ABORTED = -3;

// Promise 超时包装：超时后 reject，并保证正常完成时清掉计时器。
const withTimeout = async (promise, ms, message) => {
  let timer = null;
  try {
    return await Promise.race([
      promise,
      new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

module.exports.createMainWindow = function createMainWindow({ config, policy, paths, supervisor, logger, isPackaged, env }) {
  if (typeof policy?.classify !== 'function') throw new Error('导航策略（policy.classify）缺失，无法创建主窗口');

  const state = {
    win: null,
    barHeight: BAR_HEIGHT_DEFAULT,
    activeTabId: null,
    attached: null,            // 当前叠在壳页面之上的内容视图
    views: new Map(),          // tabId -> WebContentsView，创建后不销毁
    runtime: new Map(),        // tabId -> { status, message, loading, canGoBack, canGoForward }
    loadedOnce: new Set(),     // 已 loadURL 过的标签，切换回来不重复加载
    lastAvailability: new Map(), // tabId -> 上一次可用性（用于「不可用 → 可用」时自动刷新）
    lastRefreshAt: new Map(),  // tabId -> 上一次自动刷新的时间戳（节流）
    uiTimer: null,
    windowStateTimer: null,
    destroyed: false,
  };

  // ---- 标签清单：config.tabs + 末尾内置「状态」标签 ----
  // keepAlive：标签页是否禁止后台节流。workbench / collector 对应的服务端有「60 秒无轮询
  // 就取消同步」的逻辑，切到其它标签后页面定时器必须继续跑；因此缺省为 true
  // （backgroundThrottling: false，与改造前行为一致）。client.config.json 的 tab 项可显式写
  // "keepAlive": false 允许 Chromium 对后台标签做节流；没有该字段时按 true 处理。
  const serviceById = new Map((config.services || []).map((s) => [s.id, s]));
  const tabs = (config.tabs || []).map((t) => ({
    id: t.id, title: t.title, url: t.url, serviceId: t.service, builtIn: false,
    keepAlive: t.keepAlive !== false,
  }));
  tabs.push({ id: TAB_STATUS_ID, title: '状态', url: null, serviceId: null, builtIn: true, keepAlive: true });
  state.tabs = tabs;
  const currentTab = () => tabs.find((t) => t.id === state.activeTabId) || null;
  const tabVisible = (tab) => (tab.builtIn ? true : serviceById.get(tab.serviceId)?.enabled !== false);

  // ---- managed 来源集合：权限（剪贴板）白名单只认它 ----
  const managedOriginSet = new Set((() => {
    try { return typeof manifestManagedOrigins === 'function' ? manifestManagedOrigins(config) : []; } catch { return []; }
  })());
  const originAllowed = (url) => {
    if (typeof url !== 'string' || !url) return false;
    try { return managedOriginSet.has(new URL(url).origin); } catch { return false; }
  };

  // ---- UA 回退：去掉 Electron 与本应用名标记，避免知乎 OAuth 页面对内嵌浏览器做区分 ----
  // 版本段用 [^\s/]+ 而不是 [\d.]+：Electron 45.4.1 可能带 prerelease 后缀（如 45.4.1-beta.1）。
  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  try {
    app.userAgentFallback = app.userAgentFallback
      .replace(/\s*Electron\/[^\s/]+/gi, '')
      .replace(new RegExp(`\\s*${escapeRe(app.getName())}/[^\\s/]+`, 'gi'), '');
  } catch (error) { logger.warn(`清理 userAgentFallback 失败：${error?.message || error}`); }

  // ---- window.open 子窗口登记：退出 / 主窗口关闭时统一收掉，避免残留窗口阻止进程退出 ----
  const childWindows = new Set();
  const closeChildWindows = () => {
    for (const child of Array.from(childWindows)) {
      try { if (!child.isDestroyed()) child.close(); } catch (error) { logger.warn(`关闭子窗口失败：${error?.message || error}`); }
    }
    childWindows.clear();
  };
  const trackChildWindow = (child) => {
    if (!child || child.isDestroyed()) return;
    childWindows.add(child);
    child.once('closed', () => childWindows.delete(child));
  };

  // ---- 窗口几何状态持久化：记住尺寸、位置与最大化状态，并在外接屏拔出后自动夹回可见区域 ----
  const windowStateFile = paths?.dataDir ? path.join(paths.dataDir, 'window-state.json') : null;
  const loadWindowState = () => {
    const fallback = { width: WINDOW_DEFAULT_WIDTH, height: WINDOW_DEFAULT_HEIGHT, maximized: false };
    if (!windowStateFile) return fallback;
    try {
      const raw = JSON.parse(fs.readFileSync(windowStateFile, 'utf8'));
      const width = Number.isFinite(raw?.width) ? Math.max(WINDOW_MIN_WIDTH, Math.round(raw.width)) : WINDOW_DEFAULT_WIDTH;
      const height = Number.isFinite(raw?.height) ? Math.max(WINDOW_MIN_HEIGHT, Math.round(raw.height)) : WINDOW_DEFAULT_HEIGHT;
      const maximized = raw?.maximized === true;
      if (Number.isFinite(raw?.x) && Number.isFinite(raw?.y)) {
        const rect = { x: Math.round(raw.x), y: Math.round(raw.y), width, height };
        const area = screen.getDisplayMatching(rect)?.workArea || screen.getPrimaryDisplay()?.workArea;
        if (area) {
          const clampedW = Math.min(width, Math.max(WINDOW_MIN_WIDTH, area.width));
          const clampedH = Math.min(height, Math.max(WINDOW_MIN_HEIGHT, area.height));
          const minX = area.x;
          const maxX = Math.max(area.x, area.x + area.width - clampedW);
          const minY = area.y;
          const maxY = Math.max(area.y, area.y + area.height - clampedH);
          const x = Math.min(maxX, Math.max(minX, rect.x));
          const y = Math.min(maxY, Math.max(minY, rect.y));
          return { x, y, width: clampedW, height: clampedH, maximized };
        }
      }
      return { width, height, maximized };
    } catch {
      return fallback;
    }
  };
  let lastNormalBounds = null;
  const captureWindowBounds = () => {
    if (!win || win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return;
    if (!win.isMaximized()) {
      try { lastNormalBounds = win.getBounds(); } catch {}
    }
  };
  const saveWindowState = () => {
    if (!windowStateFile || !win || win.isDestroyed()) return;
    captureWindowBounds();
    const bounds = lastNormalBounds || (() => { try { return win.getBounds(); } catch { return null; } })();
    if (!bounds) return;
    const payload = {
      x: bounds.x,
      y: bounds.y,
      width: Math.max(WINDOW_MIN_WIDTH, bounds.width),
      height: Math.max(WINDOW_MIN_HEIGHT, bounds.height),
      maximized: win.isMaximized(),
    };
    try {
      fs.mkdirSync(path.dirname(windowStateFile), { recursive: true });
      fs.writeFileSync(windowStateFile, JSON.stringify(payload, null, 2), 'utf8');
    } catch (error) {
      logger.warn(`保存窗口状态失败：${error?.message || error}`);
    }
  };
  const scheduleSaveWindowState = () => {
    captureWindowBounds();
    if (!windowStateFile || state.destroyed) return;
    if (state.windowStateTimer) clearTimeout(state.windowStateTimer);
    state.windowStateTimer = setTimeout(() => {
      state.windowStateTimer = null;
      saveWindowState();
    }, WINDOW_STATE_SAVE_MS);
    state.windowStateTimer.unref?.();
  };

  // ---- 主窗口 ----
  const initialWindowState = loadWindowState();
  const windowIconPath = [
    path.join(paths.clientDir, 'build', 'icon.ico'),
    path.join(paths.clientDir, 'build', 'icon.png'),
  ].find((p) => fs.existsSync(p));
  const win = new BrowserWindow({
    ...(Number.isFinite(initialWindowState.x) && Number.isFinite(initialWindowState.y)
      ? { x: initialWindowState.x, y: initialWindowState.y }
      : {}),
    width: initialWindowState.width, height: initialWindowState.height,
    minWidth: WINDOW_MIN_WIDTH, minHeight: WINDOW_MIN_HEIGHT,
    show: false, // 等壳页面 ready-to-show 再显示，避免白屏闪烁
    autoHideMenuBar: true,
    backgroundColor: WINDOW_BG_COLOR, // 与星域主题一致的深色背景
    title: WINDOW_TITLE,
    ...(windowIconPath ? { icon: windowIconPath } : {}),
    webPreferences: {
      preload: path.join(paths.clientDir, 'src', 'preload.cjs'),
      contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false,
    },
  });
  state.win = win;
  captureWindowBounds();
  win.once('ready-to-show', () => {
    if (state.destroyed || win.isDestroyed()) return;
    if (initialWindowState.maximized) win.maximize();
    win.show();
  });

  // 主窗口关闭时先保存几何状态并收掉 window.open 子窗口：它们是真正的 BrowserWindow，会阻止 window-all-closed。
  win.on('close', () => { saveWindowState(); closeChildWindows(); });
  for (const event of ['resize', 'move', 'maximize', 'unmaximize']) win.on(event, scheduleSaveWindowState);
  win.on('closed', () => {
    state.win = null;
    closeChildWindows();
    // 主窗口已消失：立即收掉内容视图 WebContents 与各类监听，进程不会因残留 WebContents 卡住。
    try { destroy(); } catch (error) { logger.warn(`主窗口关闭清理失败：${error?.message || error}`); }
  });

  // 壳页面自身是固定 UI：禁止一切页面发起的导航与弹窗（loadFile 不算，不受影响）。
  win.webContents.on('will-frame-navigate', (details) => {
    if (details.isMainFrame) { details.preventDefault(); logger.warn(`壳页面导航被拦截：${details.url}`); }
  });
  win.webContents.on('will-redirect', (details) => { if (details.isMainFrame !== false) details.preventDefault(); });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  // 窗口级快捷键：F11 全屏切换、Ctrl+1..9 快速切换可见标签（在壳顶栏与业务页面均生效）。
  const handleWindowShortcut = (event, input) => {
    if (input.type !== 'keyDown' || input.isComposing || input.isAutoRepeat) return false;
    const key = String(input.key || '').toLowerCase();
    if (key === 'f11' && !input.control && !input.alt && !input.meta) {
      event.preventDefault();
      if (win && !win.isDestroyed()) win.setFullScreen(!win.isFullScreen());
      return true;
    }
    if (input.control && !input.alt && !input.meta && !input.shift && /^[1-9]$/.test(key)) {
      const visibleTabs = tabs.filter(tabVisible);
      const target = visibleTabs[Number(key) - 1];
      if (target) {
        event.preventDefault();
        selectTab(target.id);
        return true;
      }
    }
    return false;
  };
  win.webContents.on('before-input-event', (event, input) => { handleWindowShortcut(event, input); });
  void win.loadFile(path.join(paths.clientDir, 'shell', 'index.html')).catch((error) => {
    logger.error(`壳页面加载失败：${error?.message || error}`);
  });

  // ---- 布局：内容视图占顶栏以下整块，窗口尺寸 / 显示器指标变化时重排 ----
  const layout = () => {
    if (state.destroyed || !state.attached || !win || win.isDestroyed()) return;
    const [width, height] = win.getContentSize();
    state.attached.setBounds({ x: 0, y: state.barHeight, width, height: Math.max(height - state.barHeight, 0) });
  };
  for (const event of ['resize', 'resized', 'maximize', 'unmaximize', 'restore', 'enter-full-screen', 'leave-full-screen']) win.on(event, layout);
  // 外接屏拔插 / 缩放变化会改变内容尺寸；与 destroy() 中的 screen.off 成对清理。
  screen.on('display-metrics-changed', layout);

  // ---- 导航策略：给除壳页面外的所有 webContents（内容视图、window.open 子窗口）统一套上 ----
  // OAuth 的 303 跳转链（本机 /auth/zhihu/start → openapi.zhihu.com → 127.0.0.1:3000 → 127.0.0.1:3006）
  // 每一跳都是主框架导航，classify 为 in-app 时必须放行，登录 Cookie 才会落在本窗口的 Cookie 罐里。
  const routeNavigation = (details) => {
    if (details.defaultPrevented) return;
    const verdict = policy.classify(details.url);
    if (verdict === 'in-app') return;
    details.preventDefault();
    if (verdict === 'external') { void shell.openExternal(details.url).catch(() => {}); logger.info(`外链已交系统浏览器：${details.url}`); }
    else logger.warn(`已拒绝导航：${details.url}`);
  };
  // 子框架：managed 来源或 about:blank 放行，其余一律就地拦截；不为子框架弹系统浏览器。
  const subFrameAllowed = (url) => {
    if (url === 'about:blank') return true;
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'about:' && parsed.href === 'about:blank') return true;
    } catch { return false; }
    return policy.classify(url) === 'in-app';
  };
  const onFrameNavigation = (details) => {
    if (details.defaultPrevented) return;
    if (details.isMainFrame) { routeNavigation(details); return; }
    if (subFrameAllowed(details.url)) return;
    details.preventDefault();
    logger.warn(`已拒绝子框架导航：${details.url}`);
  };
  // d.ts 的 getType() 联合类型不含 'devtools'，但 Chromium 运行时可能给 DevTools 返回该值；
  // 保留防御性判断，避免把导航策略套到调试器自身的 webContents 上。
  const isDevToolsContents = (wc) => {
    try { return typeof wc.getType === 'function' && wc.getType() === 'devtools'; } catch { return false; }
  };
  const attachPolicy = (wc) => {
    if (!wc || wc.isDestroyed() || wc === state.win?.webContents) return;
    if (isDevToolsContents(wc)) return;
    wc.on('will-frame-navigate', onFrameNavigation);
    wc.on('will-redirect', onFrameNavigation);
    // 子窗口（如 /interaction 页）继承同样的沙箱配置，同样受导航策略约束
    wc.on('did-create-window', (_event, child) => { trackChildWindow(child); });
    wc.setWindowOpenHandler((details) => {
      const verdict = policy.classify(details.url);
      if (verdict === 'in-app') {
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            autoHideMenuBar: true,
            webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, devTools: !isPackaged },
          },
        };
      }
      if (verdict === 'external') { void shell.openExternal(details.url).catch(() => {}); logger.info(`弹窗外链已交系统浏览器：${details.url}`); }
      return { action: 'deny' };
    });
  };
  // 注意：先建主窗口、再注册本钩子，壳页面自己的 webContents 不会误套内容策略。
  const onWebContentsCreated = (_event, wc) => { try { attachPolicy(wc); } catch (error) { logger.warn(`导航策略挂接失败：${error?.message || error}`); } };
  app.on('web-contents-created', onWebContentsCreated);

  // ---- 权限与下载（defaultSession，全局一次）----
  // d.ts：setPermissionRequestHandler 的第 4 参（requestingUrl / isMainFrame）来自 PermissionRequest，
  // 没有 requestingOrigin 字段；来源只认显式 requestingUrl，不再回退到 wc.getURL()。
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback, details) => {
    // 只放行 managed 来源主框架的净化剪贴板写入（navigator.clipboard.writeText 导出 JSON 用），其余一律拒绝
    const allowed = permission === 'clipboard-sanitized-write'
      && details?.isMainFrame === true
      && originAllowed(details?.requestingUrl);
    callback(allowed);
  });
  // d.ts：第 4 参 PermissionCheckHandlerHandlerDetails 有 isMainFrame / requestingUrl（另有 securityOrigin）；
  // 第 3 参 requestingOrigin 是 Electron 明确给出的来源，可作为 requestingUrl 缺失时的补充。
  session.defaultSession.setPermissionCheckHandler((_wc, permission, requestingOrigin, details) => (
    permission === 'clipboard-sanitized-write'
    && details?.isMainFrame === true
    && (originAllowed(details?.requestingUrl) || originAllowed(requestingOrigin))
  ));
  // 下载：不 preventDefault 也不 setSavePath —— 按 d.ts 语义，此时 Electron 会弹原生「另存为」
  // 对话框（默认文件名 item.getFilename()，默认目录系统下载目录），用户取消即丢弃下载。
  session.defaultSession.on('will-download', (_event, item, wc) => {
    let from = '';
    try { from = new URL(wc?.getURL?.() || '').origin; } catch {}
    logger.info(`开始下载：${item.getFilename()}（来自 ${from || '未知来源'}）`);
  });

  // ---- 视图事件：导航状态 + 快捷键 ----
  const pushUi = (immediate = false) => {
    if (state.destroyed || !win || win.isDestroyed()) return;
    const flush = () => { try { if (!win.isDestroyed()) win.webContents.send('desktop:ui-state', getUiState()); } catch {} };
    if (immediate) { if (state.uiTimer) { clearTimeout(state.uiTimer); state.uiTimer = null; } flush(); return; }
    if (state.uiTimer) return;
    state.uiTimer = setTimeout(() => { state.uiTimer = null; flush(); }, UI_PUSH_MS);
  };

  // 导航历史查询：Electron 45 起 canGoBack/canGoForward 已弃用，优先走 navigationHistory，
  // 旧版本或异常时回退到旧 API，保证两种运行时都能用。
  const navState = (wc) => {
    try {
      const history = wc.navigationHistory;
      if (history && typeof history.canGoBack === 'function') {
        return { canGoBack: history.canGoBack(), canGoForward: history.canGoForward() };
      }
    } catch {}
    try { return { canGoBack: wc.canGoBack(), canGoForward: wc.canGoForward() }; } catch { return { canGoBack: false, canGoForward: false }; }
  };
  const goBack = (wc) => { try { wc.navigationHistory ? wc.navigationHistory.goBack() : wc.goBack(); } catch {} };
  const goForward = (wc) => { try { wc.navigationHistory ? wc.navigationHistory.goForward() : wc.goForward(); } catch {} };

  const wireView = (tab, view) => {
    const wc = view.webContents;
    const rt = { status: 'idle', message: null, loading: false, canGoBack: false, canGoForward: false };
    state.runtime.set(tab.id, rt);
    const touch = (patch) => { Object.assign(rt, patch); pushUi(); };
    // 出错时标记 error 并在该标签激活时立即摘除视图，让壳页面的错误层露出来（重试按钮在壳里）。
    const markError = (message) => {
      touch({ status: 'error', loading: false, message });
      if (state.activeTabId === tab.id) syncActiveTab();
    };

    wc.on('did-start-loading', () => touch({ loading: true, status: 'loading', message: null }));
    wc.on('did-stop-loading', () => touch({ loading: false, status: rt.status === 'error' ? 'error' : 'ready', ...navState(wc) }));
    wc.on('did-navigate', () => touch(navState(wc)));
    wc.on('did-navigate-in-page', (_event, _url, isMainFrame) => { if (isMainFrame) touch(navState(wc)); });
    wc.on('did-fail-load', (_event, errorCode, errorDescription, _url, isMainFrame) => {
      if (!isMainFrame || errorCode === ERR_ABORTED) return;
      markError(`加载失败：${errorDescription || '未知错误'}（错误码 ${errorCode}）`);
    });
    wc.on('render-process-gone', () => markError('页面进程异常退出，请点击「重试」或按 Ctrl+R 重载'));

    // 内容区快捷键：Electron 45 的 before-input-event 只有 (event, input)，preventDefault 即吞掉按键。
    // d.ts 的 Input 字段：type/key/code/isAutoRepeat/isComposing/shift/control/alt/meta/location/modifiers。
    wc.on('before-input-event', (event, input) => {
      if (handleWindowShortcut(event, input)) return;
      if (input.type !== 'keyDown') return;
      if (input.isComposing || input.isAutoRepeat) return; // 输入法组字与长按重复不触发快捷键
      const key = String(input.key || '').toLowerCase();
      // Ctrl+R 必须不夹带 Alt / Meta（Alt+Ctrl+R、Cmd+R 等不当作刷新）；F5 保持原行为。
      if ((input.control && !input.alt && !input.meta && key === 'r') || key === 'f5') {
        event.preventDefault(); wc.reload(); return;
      }
      // Alt+←/→：只有历史确实可后退 / 前进时才吞掉按键。d.ts 的 input.code 是 'ArrowLeft'
      // 这类 KeyboardEvent.code，大小写无意义，因此只比较标准化后的 input.key。
      if (input.alt && key === 'arrowleft') {
        if (navState(wc).canGoBack) { event.preventDefault(); goBack(wc); }
        return;
      }
      if (input.alt && key === 'arrowright') {
        if (navState(wc).canGoForward) { event.preventDefault(); goForward(wc); }
        return;
      }
      if (!isPackaged && input.control && input.shift && key === 'i') { event.preventDefault(); wc.openDevTools(); return; }
    });
  };

  const ensureView = (tab) => {
    let view = state.views.get(tab.id);
    if (view) return view;
    // 不挂 preload：业务页面就是普通网页，不需要 Node 桥。
    // backgroundThrottling 与 keepAlive 相反：keepAlive 时禁止后台节流（默认），否则交给 Chromium。
    view = new WebContentsView({
      webPreferences: {
        sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false,
        backgroundThrottling: !tab.keepAlive,
      },
    });
    // 与主窗口一致的深色背景：避免 Windows 挂载 WebContentsView 或首屏渲染前闪白。
    try { view.setBackgroundColor(WINDOW_BG_COLOR); } catch {}
    state.views.set(tab.id, view);
    wireView(tab, view);
    return view;
  };

  const attach = (view) => {
    if (state.attached === view) return;
    detach();
    win.contentView.addChildView(view); // 追加在末尾 = 渲染在壳页面之上
    state.attached = view;
    try { if (!view.webContents.isDestroyed()) view.webContents.focus(); } catch {}
  };
  const detach = () => {
    if (!state.attached) return;
    try { win.contentView.removeChildView(state.attached); } catch {}
    state.attached = null; // 只摘除不销毁，页面里的 SSE / 定时器保持运行
  };

  const loadTab = (tab, view) => {
    if (state.loadedOnce.has(tab.id)) return;
    state.loadedOnce.add(tab.id);
    void view.webContents.loadURL(tab.url).catch((error) => {
      // loadURL 失败（端口刚就绪但尚未响应等）不抛出：did-fail-load 会兜底更新状态
      const rt = state.runtime.get(tab.id);
      if (rt && rt.status !== 'error') {
        rt.status = 'error';
        rt.message = `加载失败：${error?.message || error}`;
        pushUi();
      }
      if (state.activeTabId === tab.id) syncActiveTab();
    });
  };

  // ---- 可用性：标签 url 的端口在快照里有 status==='ready'（client 或 external 都算）----
  const snapshot = () => { try { return supervisor.snapshot(); } catch { return null; } };
  const portMapOf = (snap) => {
    const map = new Map();
    for (const s of snap?.services || []) for (const p of s.ports || []) {
      const prev = map.get(p.port);
      if (!prev || prev.status !== 'ready') map.set(p.port, p);
    }
    return map;
  };
  const availability = (tab, snap) => {
    if (tab.builtIn) return { available: true, message: null };
    if (!tabVisible(tab)) return { available: false, message: '服务未启用' };
    const service = serviceById.get(tab.serviceId);
    if (!service) return { available: false, message: '服务未配置' };
    let port = NaN;
    try { port = Number(new URL(tab.url).port); } catch { return { available: false, message: '标签地址无效' }; }
    const entry = portMapOf(snap).get(port);
    if (entry && entry.status === 'ready' && (entry.owner === 'client' || entry.owner === 'external')) return { available: true, message: null };
    if (entry && entry.status === 'busy') return { available: false, message: `端口 ${port} 被其它程序占用` };
    // 服务状态只存在于快照里，用它解释「为什么不可用」
    const st = snap?.services?.find((s) => s.id === service.id)?.state;
    if (st === 'starting') return { available: false, message: '服务启动中…' };
    if (st === 'ready' || st === 'external') return { available: false, message: '服务已就绪，端口检测中…' };
    if (st === 'missing-deps') return { available: false, message: '依赖未安装，请在状态页安装依赖' };
    if (st === 'conflict') return { available: false, message: `端口 ${port} 冲突` };
    if (st === 'crashed' || st === 'failed') {
      const err = snap?.services?.find((s) => s.id === service.id)?.error;
      return { available: false, message: err ? `服务异常：${err}` : '服务异常' };
    }
    if (st === 'disabled') return { available: false, message: '服务未启用' };
    return { available: false, message: '服务未运行' };
  };

  // ---- UiState ----
  const getUiState = () => {
    const snap = snapshot();
    const out = tabs.map((tab) => {
      const rt = state.runtime.get(tab.id) || null;
      const view = state.views.get(tab.id) || null;
      const wc = view && !view.webContents.isDestroyed() ? view.webContents : null;
      let url = null;
      if (!tab.builtIn) { try { url = wc?.getURL?.() || tab.url || null; } catch { url = tab.url; } }
      if (tab.builtIn) {
        return { id: tab.id, title: tab.title, url: null, serviceId: null, builtIn: true, visible: true, available: true, status: 'ready', message: null, loading: false, canGoBack: false, canGoForward: false };
      }
      const { available, message } = availability(tab, snap);
      let status = 'idle';
      if (!available) status = 'waiting';
      else if (view) status = rt?.status || 'idle';
      const waitMessage = available ? null : message;
      const errorMessage = status === 'error' ? (rt?.message || '加载失败') : null;
      return {
        id: tab.id, title: tab.title, url, serviceId: tab.serviceId, builtIn: false,
        visible: tabVisible(tab), available, status,
        message: waitMessage || errorMessage,
        loading: available ? !!rt?.loading : false,
        canGoBack: !!rt?.canGoBack, canGoForward: !!rt?.canGoForward,
      };
    });
    return { activeTabId: state.activeTabId, tabs: out };
  };

  // ---- 激活标签的统一同步：可用就挂视图（首次则建并加载），不可用 / 出错就摘下（不销毁）----
  const syncActiveTab = () => {
    if (state.destroyed || !win || win.isDestroyed()) return;
    const tab = currentTab();
    if (!tab || tab.builtIn || !tabVisible(tab) || !availability(tab, snapshot()).available) { detach(); layout(); return; }
    const rt = state.runtime.get(tab.id);
    // 错误态不挂视图：壳页面的错误层必须可见（重试按钮在壳里）。
    if (rt && rt.status === 'error') { detach(); layout(); return; }
    let view = state.views.get(tab.id);
    if (!view) { view = ensureView(tab); loadTab(tab, view); }
    if (state.attached !== view) attach(view);
    layout();
  };

  const setTitle = () => {
    if (state.destroyed || !win || win.isDestroyed()) return;
    const tab = currentTab();
    win.setTitle(`${tab ? tab.title : '未选择'} · ${WINDOW_TITLE}`);
  };

  // ---- 服务恢复：标签从不可用 → 可用且已有视图时，自动把页面拉回新实例 ----
  const refreshViewIfRecovered = (tab, snap) => {
    if (tab.builtIn) return;
    const available = availability(tab, snap).available;
    const wasAvailable = state.lastAvailability.get(tab.id);
    state.lastAvailability.set(tab.id, available);
    // 只在「上一次明确不可用 → 现在可用」时触发；首次可用由 syncActiveTab 负责建视图加载。
    if (wasAvailable !== false || !available) return;
    const view = state.views.get(tab.id);
    if (!view || view.webContents.isDestroyed()) return;
    const rt = state.runtime.get(tab.id);
    if (rt?.loading) return; // 正在加载就不叠加第二次导航
    const lastAt = state.lastRefreshAt.get(tab.id) || 0;
    if (Date.now() - lastAt < REFRESH_THROTTLE_MS) return; // 与 did-stop-loading 之间避免抖动循环
    state.lastRefreshAt.set(tab.id, Date.now());
    const wc = view.webContents;
    let currentUrl = '';
    try { currentUrl = wc.getURL(); } catch {}
    if (!currentUrl || rt?.status === 'error') {
      // 之前失败在空文档 / 错误页：直接重新加载配置的地址
      if (rt) { rt.status = 'loading'; rt.message = null; rt.loading = false; }
      void wc.loadURL(tab.url).catch((error) => {
        const live = state.runtime.get(tab.id);
        if (live && live.status !== 'error') {
          live.status = 'error';
          live.message = `加载失败：${error?.message || error}`;
          pushUi();
        }
      });
    } else {
      wc.reload();
    }
  };

  // ---- 快照变化：重算可用性、恢复已崩溃的页面，再同步激活标签 ----
  const onSupervisorChange = () => {
    const snap = snapshot();
    for (const tab of tabs) refreshViewIfRecovered(tab, snap);
    syncActiveTab();
    pushUi();
  };
  if (typeof supervisor?.on === 'function') supervisor.on('change', onSupervisorChange);

  // ---- 对外接口 ----
  const selectTab = (id) => {
    const tab = tabs.find((t) => t.id === id);
    if (!tab || state.destroyed || !win || win.isDestroyed()) return false;
    state.activeTabId = tab.id;
    syncActiveTab();
    setTitle();
    pushUi(true);
    return true;
  };

  const navigate = (direction) => {
    const tab = currentTab();
    const view = tab ? state.views.get(tab.id) : null;
    if (!view) return false;
    const wc = view.webContents;
    if (wc.isDestroyed()) return false;
    if (direction === 'back' && navState(wc).canGoBack) { goBack(wc); return true; }
    if (direction === 'forward' && navState(wc).canGoForward) { goForward(wc); return true; }
    if (direction === 'reload') {
      const rt = state.runtime.get(tab.id);
      if (rt?.status === 'error') {
        // 先重置状态并重新挂载视图（错误态时视图已被摘除），再重载；
        // 若此前根本没取到 URL（loadURL 直接失败），用配置地址重新加载。
        rt.status = 'loading';
        rt.message = null;
        rt.loading = false;
        // 重新评估可用性并挂回视图（错误态已清除）；服务仍不可用时保持壳页面等待层。
        syncActiveTab();
        let currentUrl = '';
        try { currentUrl = wc.getURL(); } catch {}
        if (!currentUrl) {
          void wc.loadURL(tab.url).catch((error) => {
            if (rt.status !== 'error') { rt.status = 'error'; rt.message = `加载失败：${error?.message || error}`; pushUi(); }
          });
        } else {
          wc.reload();
        }
      } else {
        wc.reload();
      }
      pushUi(true);
      return true;
    }
    return false;
  };

  const setBarHeight = (height) => {
    if (typeof height !== 'number' || !Number.isFinite(height)) return false;
    const next = Math.round(Math.min(BAR_HEIGHT_MAX, Math.max(BAR_HEIGHT_MIN, height)));
    if (next === state.barHeight) return false;
    state.barHeight = next;
    layout();
    return true;
  };

  // smoke 截图：优先 desktopCapturer 找到本窗口的缩略图，拿不到退回 capturePage。
  // 匹配顺序：win.getMediaSourceId() → window: 前缀 + 窗口标题 → 当前激活视图内容区。
  const captureTo = async (pngPath) => {
    if (typeof pngPath !== 'string' || !pngPath) throw new Error('截图路径无效');
    const run = async () => {
      let png = null;
      let sourceNote = null;
      try {
        const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 1280, height: 860 } });
        let mediaId = '';
        try { mediaId = win.getMediaSourceId(); } catch {}
        let source = mediaId ? sources.find((s) => s.id === mediaId) : null;
        if (!source) {
          let title = '';
          try { title = win.getTitle(); } catch {}
          source = sources.find((s) => String(s.id).startsWith('window:') && s.name === title);
        }
        if (source?.thumbnail && !source.thumbnail.isEmpty()) {
          png = source.thumbnail.toPNG();
          sourceNote = '整窗缩略图';
        }
      } catch (error) {
        logger.warn(`desktopCapturer 截图失败，退回 capturePage：${error?.message || error}`);
      }
      if (!png) {
        // 兜底截当前激活标签页的内容区（不含壳顶栏，也不是整窗）。
        const wc = state.attached?.webContents;
        if (!wc || wc.isDestroyed()) throw new Error('没有可截图的内容视图（当前标签没有挂载业务页面）');
        const image = await wc.capturePage();
        if (image.isEmpty()) throw new Error('内容区截图为空');
        png = image.toPNG();
        sourceNote = '当前激活标签页内容区（不含壳顶栏）';
      }
      if (!png || png.length === 0) throw new Error('截图为空，未写入文件');
      fs.mkdirSync(path.dirname(pngPath), { recursive: true });
      fs.writeFileSync(pngPath, png);
      return sourceNote || '未知来源';
    };
    return withTimeout(run(), CAPTURE_TIMEOUT_MS, '截图超时（15 秒）');
  };

  // ---- 销毁：关内容视图 / 子窗口、摘事件监听，保证没有 WebContents 阻止进程退出 ----
  const destroy = () => {
    if (state.destroyed) return;
    state.destroyed = true;
    if (state.uiTimer) { clearTimeout(state.uiTimer); state.uiTimer = null; }
    if (state.windowStateTimer) { clearTimeout(state.windowStateTimer); state.windowStateTimer = null; }
    // 1) 关闭内容视图的 WebContents（不等待 beforeunload，避免页面拖住退出）
    for (const view of Array.from(state.views.values())) {
      try {
        const wc = view.webContents;
        if (wc && !wc.isDestroyed()) wc.close({ waitForBeforeUnload: false });
      } catch (error) { logger.warn(`关闭内容视图失败：${error?.message || error}`); }
    }
    state.views.clear();
    // 2) 关闭 window.open 出来的子窗口（它们也是 BrowserWindow，会阻止 window-all-closed）
    closeChildWindows();
    // 3) 与注册处成对清理监听器
    try { app.off('web-contents-created', onWebContentsCreated); } catch {}
    try { supervisor?.off?.('change', onSupervisorChange); } catch {}
    try { screen.off('display-metrics-changed', layout); } catch {}
    state.runtime.clear();
    state.lastAvailability.clear();
    state.lastRefreshAt.clear();
    state.attached = null;
    try { if (win && !win.isDestroyed()) win.destroy(); } catch {}
  };

  // ---- 初始激活：第一个可见业务标签，否则状态页；服务就绪前只显示壳的等待层 ----
  const first = tabs.find((t) => !t.builtIn && tabVisible(t)) || tabs[tabs.length - 1];
  state.activeTabId = first?.id || TAB_STATUS_ID;
  setTitle();
  pushUi(true);

  return { win, getUiState, selectTab, navigate, setBarHeight, captureTo, destroy };
};
