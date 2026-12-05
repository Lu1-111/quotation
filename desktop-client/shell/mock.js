/* 可知星域桌面客户端 · 壳页面预览假桥
   仅当用浏览器直接打开 shell/index.html?mock=1 且没有 window.desktop 时生效，
   用同一份契约（Snapshot / UiState）模拟主进程。Electron 里真实桥存在时，本文件第一行就返回。

   预览数据贴近默认真实配置：只有 star-atlas（知识星图，3300）启用并运行；
   agent（调试：智能体工作台 · 正式星图）、search（调试：信息搜索）、agent-api
   （调试：智能体 /v1 接口）都是停用状态，因此标签栏默认只显示「知识星图」与「状态」。
   若干标题带「预览样例」的服务只为覆盖状态页的全部 10 种服务状态与 5 种端口状态，
   不参与任何真实逻辑；另有一条隐藏的 error 标签用于检查错误面板。
   安装依赖：首次自动模拟一次失败（3 秒后从 active 切到 null，服务仍缺依赖），
   再次点击「安装依赖」模拟成功，便于同时检查失败日志留存与成功提示。 */

(() => {
  'use strict';

  if (window.desktop) return; // Electron 真桥已由 preload 注入：假桥不安装
  const query = new URLSearchParams(location.search);
  if (query.get('mock') !== '1') return;

  document.documentElement.dataset.mockShell = '1';
  document.title = '可知星域 · 桌面客户端（预览）';

  const REPO = 'C:\\Users\\demo\\quotation-main';

  const iso = (msAgo) => new Date(Date.now() + msAgo).toISOString();
  const MIN = 60 * 1000;
  const HOUR = 60 * MIN;

  function stamp() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  }

  /* ---------------- 假数据 ---------------- */

  const mockApiConfig = {
    baseURL: '',
    modelName: '',
    apiKeyConfigured: false,
    zhihuAccessSecretConfigured: false,
    ready: false,
  };

  // 端口状态覆盖：ready（知识星图）、unknown（停用的调试服务）、pending（启动中 / 正在停止）、
  // busy（端口冲突）、free（已停止 / 启动失败 / 已崩溃）。
  const services = [
    {
      id: 'agent', title: '调试：智能体工作台 · 正式星图', module: 'agent', state: 'disabled', mode: 'managed',
      pid: null, exitCode: null, startedAt: null, readyAt: null,
      attempts: 0, restarts: 0, command: 'npm run serve:workbench:starfield',
      ports: [
        { port: 3210, role: 'primary', status: 'unknown', owner: null },
        { port: 3006, role: 'secondary', status: 'unknown', owner: null },
        { port: 18775, role: 'secondary', status: 'unknown', owner: null },
        { port: 3005, role: 'secondary', status: 'unknown', owner: null },
      ],
      missing: [], error: null, log: [],
    },
    {
      id: 'star-atlas', title: '知识星图', module: 'star-atlas', state: 'ready', mode: 'managed',
      pid: 48216, exitCode: null, startedAt: iso(-26 * MIN), readyAt: iso(-25 * MIN),
      attempts: 1, restarts: 0, command: 'npm start',
      ports: [{ port: 3300, role: 'primary', status: 'ready', owner: 'client' }],
      missing: [], error: null,
      log: [
        `[${stamp()}] > star-atlas@ start`,
        `[${stamp()}] 知识星图本地服务监听 http://127.0.0.1:3300/`,
      ],
    },
    {
      id: 'search', title: '调试：信息搜索', module: 'information-search', state: 'disabled', mode: 'managed',
      pid: null, exitCode: null, startedAt: null, readyAt: null,
      attempts: 0, restarts: 0, command: 'npm start',
      ports: [{ port: 3002, role: 'primary', status: 'unknown', owner: null }],
      missing: [], error: null, log: [],
    },
    {
      id: 'agent-api', title: '调试：智能体 /v1 接口', module: 'agent', state: 'disabled', mode: 'managed',
      pid: null, exitCode: null, startedAt: null, readyAt: null,
      attempts: 0, restarts: 0, command: 'npm run serve',
      ports: [{ port: 3009, role: 'primary', status: 'unknown', owner: null }],
      missing: [], error: null, log: [],
    },
    {
      id: 'preview-starting', title: '预览样例 · 启动中', module: 'preview', state: 'starting', mode: 'managed',
      pid: null, exitCode: null, startedAt: iso(-6 * 1000), readyAt: null,
      attempts: 1, restarts: 0, command: 'npm start',
      ports: [{ port: 3016, role: 'primary', status: 'pending', owner: 'client' }],
      missing: [], error: null,
      log: [`[${stamp()}] 正在等待 127.0.0.1:3016 就绪`],
    },
    {
      id: 'preview-deps', title: '预览样例 · 缺少依赖', module: 'preview', state: 'missing-deps', mode: 'managed',
      pid: null, exitCode: null, startedAt: null, readyAt: null,
      attempts: 0, restarts: 0, command: 'npm start',
      ports: [{ port: 3211, role: 'primary', status: 'free', owner: null }],
      missing: ['node_modules 缺失，需要先执行 npm ci'],
      error: 'node_modules 缺失，先安装依赖再启动。',
      log: [],
    },
    {
      id: 'preview-external', title: '预览样例 · 外部实例', module: 'preview', state: 'external', mode: 'external',
      pid: null, exitCode: null, startedAt: null, readyAt: null,
      attempts: 0, restarts: 0, command: 'npm start',
      ports: [{ port: 3010, role: 'primary', status: 'ready', owner: 'external' }],
      missing: [], error: null, log: [],
    },
    {
      id: 'preview-crashed', title: '预览样例 · 已崩溃', module: 'preview', state: 'crashed', mode: 'managed',
      pid: null, exitCode: 1, startedAt: null, readyAt: null,
      attempts: 2, restarts: 2, command: 'npm start',
      ports: [{ port: 3011, role: 'primary', status: 'free', owner: null }],
      missing: [], error: '进程异常退出（退出码 1），自动重启次数已用完。',
      log: [
        `[${stamp()}] 进程退出（退出码 1）`,
        `[${stamp()}] 已重启 2 次，未达到稳定运行，停止自动重启`,
      ],
    },
    {
      id: 'preview-failed', title: '预览样例 · 启动失败', module: 'preview', state: 'failed', mode: 'managed',
      pid: null, exitCode: 1, startedAt: null, readyAt: null,
      attempts: 1, restarts: 0, command: 'npm start',
      ports: [{ port: 3012, role: 'primary', status: 'free', owner: null }],
      missing: [], error: '启动失败：等待端口就绪超时。',
      log: [
        `[${stamp()}] 等待 127.0.0.1:3012 就绪超时（90 秒）`,
      ],
    },
    {
      id: 'preview-conflict', title: '预览样例 · 端口冲突', module: 'preview', state: 'conflict', mode: 'managed',
      pid: null, exitCode: null, startedAt: null, readyAt: null,
      attempts: 0, restarts: 0, command: 'npm start',
      ports: [{ port: 3015, role: 'primary', status: 'busy', owner: 'foreign' }],
      missing: [], error: '端口 3015 已被其它程序占用。',
      log: [
        `[${stamp()}] 预检 127.0.0.1:3015：连接成功，端口被占用`,
        `[${stamp()}] 占用者不是本项目的实例，已停止启动`,
      ],
    },
    {
      id: 'preview-stopped', title: '预览样例 · 已停止', module: 'preview', state: 'stopped', mode: 'managed',
      pid: null, exitCode: 0, startedAt: null, readyAt: null,
      attempts: 1, restarts: 0, command: 'npm start',
      ports: [{ port: 3013, role: 'primary', status: 'free', owner: null }],
      missing: [], error: null,
      log: [`[${stamp()}] 进程已退出`],
    },
    {
      id: 'preview-stopping', title: '预览样例 · 正在停止', module: 'preview', state: 'stopping', mode: 'managed',
      pid: null, exitCode: null, startedAt: iso(-20 * MIN), readyAt: iso(-19 * MIN),
      attempts: 1, restarts: 0, command: 'npm start',
      ports: [{ port: 3014, role: 'primary', status: 'pending', owner: 'client' }],
      missing: [], error: null,
      log: [`[${stamp()}] 收到停止指令，等待进程退出`],
    },
  ];

  const runtime = {
    node: {
      found: true,
      path: 'C:\\Program Files\\nodejs\\node.exe',
      version: 'v24.10.0',
      major: 24,
      ok: true,
      npm: '11.6.2',
      error: null,
    },
    browser: {
      checked: true,
      selected: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      error: null,
      readyForLogin: true,
    },
    packaged: false,
    repoRoot: REPO,
    dataDir: `${REPO}\\desktop-client\\.data`,
    appVersion: '0.1.0',
  };

  let installing = null;
  let installAttempts = 0;
  let installTimer = null;

  const blankTab = {
    url: null, serviceId: null, builtIn: false, visible: true, available: false,
    status: 'idle', message: null, loading: false, canGoBack: false, canGoForward: false,
  };

  // 默认只有知识星图一个业务标签可见；调试标签因所属服务停用而隐藏（waiting / 服务未启用）。
  // 另有一条隐藏的 error 标签，用于检查错误面板。
  const ui = {
    activeTabId: 'status',
    tabs: [
      { ...blankTab, id: 'starfield', title: '正式星图', url: 'http://127.0.0.1:3006/', serviceId: 'agent', visible: false, status: 'waiting', message: '服务未启用' },
      { ...blankTab, id: 'atlas', title: '知识星图', url: 'http://127.0.0.1:3300/', serviceId: 'star-atlas', available: true, status: 'ready' },
      { ...blankTab, id: 'workbench', title: '工作台', url: 'http://127.0.0.1:3210/', serviceId: 'agent', visible: false, status: 'waiting', message: '服务未启用' },
      { ...blankTab, id: 'collector', title: '采集台', url: 'http://127.0.0.1:3005/', serviceId: 'agent', visible: false, status: 'waiting', message: '服务未启用' },
      { ...blankTab, id: 'search', title: '信息搜索', url: 'http://127.0.0.1:3002/', serviceId: 'search', visible: false, status: 'waiting', message: '服务未启用' },
      { ...blankTab, id: 'preview-error', title: '预览样例 · 页面出错', url: 'http://127.0.0.1:3012/', serviceId: 'preview-failed', visible: false, available: true, status: 'error', message: '加载失败：预览样例的错误面板（错误码 -102）。' },
      { ...blankTab, id: 'status', title: '状态', builtIn: true, available: true, status: 'ready' },
    ],
  };

  /* ---------------- 假桥实现 ---------------- */

  const updateSubs = new Set();
  const uiSubs = new Set();
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const svc = (id) => services.find((s) => s.id === id) || null;
  const tabOf = (id) => ui.tabs.find((t) => t.id === id) || null;

  function snapshotNow() {
    return clone({ updatedAt: new Date().toISOString(), services, installing, runtime });
  }
  function uiNow() { return clone(ui); }
  function emit() { const s = snapshotNow(); for (const f of updateSubs) { try { f(s); } catch {} } }
  function emitUi() { const u = uiNow(); for (const f of uiSubs) { try { f(u); } catch {} } }

  // starting → ready 的收尾；端口仍被外部程序占用时回到冲突态，不假装成功
  function finishStart(id) {
    const s = svc(id);
    const t = tabOf(id);
    if (!s || s.state !== 'starting') return;
    const busy = s.ports.find((p) => p.status === 'busy' && p.owner === 'foreign');
    if (busy) {
      s.state = 'conflict';
      s.readyAt = null;
      s.error = `端口 ${busy.port} 已被其它程序占用。`;
      s.log.push(`[${stamp()}] 端口 ${busy.port} 仍被占用，服务未就绪`);
      emit(); emitUi();
      return;
    }
    s.state = 'ready';
    s.readyAt = new Date().toISOString();
    for (const p of s.ports) if (p.owner !== 'foreign') p.status = 'ready';
    s.log.push(`[${stamp()}] 服务就绪：${(s.ports.find((p) => p.role === 'primary') || {}).port || ''}`);
    if (t) { t.status = 'ready'; t.message = null; t.available = true; t.loading = false; }
    emit(); emitUi();
  }

  /* ---------------- 安装依赖：首次失败、再次成功 ---------------- */

  function runInstall(kind) {
    installAttempts += 1;
    const job = {
      active: true,
      current: 'preview（预览样例 · 缺少依赖）',
      log: [`[${stamp()}] 开始逐模块执行 npm ci …`],
    };
    installing = job;
    emit();
    const lines = kind === 'ok'
      ? [
        `[${stamp()}] > preview@ npm ci`,
        `[${stamp()}] added 214 packages in 12s`,
        `[${stamp()}] 依赖安装完成`,
      ]
      : [
        `[${stamp()}] > preview@ npm ci`,
        `[${stamp()}] npm error code ECONNREFUSED`,
        `[${stamp()}] npm error request to https://registry.npmjs.org/ failed, reason: connect ECONNREFUSED 127.0.0.1:7890`,
        `[${stamp()}] 代理不可用：请检查 HTTP_PROXY / HTTPS_PROXY / ALL_PROXY 环境变量`,
        `[${stamp()}] 依赖安装失败`,
      ];
    let i = 0;
    installTimer = setInterval(() => {
      if (installing !== job) { clearInterval(installTimer); installTimer = null; return; }
      job.log.push(lines[i]);
      i += 1;
      emit();
      if (i >= lines.length) {
        clearInterval(installTimer);
        installTimer = null;
        finishInstall(job, kind);
      }
    }, 600);
  }

  function finishInstall(job, kind) {
    if (installing !== job) return;
    installing = null;
    if (kind === 'ok') {
      const s = svc('preview-deps');
      if (s) {
        s.missing = [];
        s.error = null;
        s.state = 'starting';
        s.attempts += 1;
        s.startedAt = new Date().toISOString();
        s.log.push(`[${stamp()}] 依赖已安装，重新拉起服务`);
        for (const p of s.ports) if (p.owner !== 'foreign') p.status = 'pending';
        setTimeout(() => finishStart('preview-deps'), 3500);
      }
    }
    emit();
  }

  function cancelInstall() {
    if (!installing || !installing.active) return;
    if (installTimer) { clearInterval(installTimer); installTimer = null; }
    installing = null;
    emit();
  }

  const desktop = {
    platform: 'win32',
    appVersion: runtime.appVersion,

    getSnapshot: () => Promise.resolve(snapshotNow()),
    onUpdate(cb) { if (typeof cb === 'function') updateSubs.add(cb); return () => updateSubs.delete(cb); },

    getUiState: () => Promise.resolve(uiNow()),
    onUiState(cb) { if (typeof cb === 'function') uiSubs.add(cb); return () => uiSubs.delete(cb); },

    serviceAction(id, action) {
      const s = svc(id);
      if (!s) return Promise.resolve();
      if (action === 'start' || action === 'restart') {
        if (s.state === 'disabled') return Promise.resolve();
        s.state = 'starting';
        s.mode = 'managed';
        s.pid = null;
        s.exitCode = null;
        s.startedAt = new Date().toISOString();
        s.readyAt = null;
        s.attempts += 1;
        s.error = null;
        s.missing = [];
        for (const p of s.ports) if (p.owner !== 'foreign') p.status = 'pending';
        s.log.push(`[${stamp()}] 收到${action === 'restart' ? '重启' : '启动'}指令，拉起 ${s.command}`);
        const t = tabOf(id);
        if (t) { t.status = 'waiting'; t.message = '正在拉起服务进程…'; t.available = false; t.loading = false; }
        setTimeout(() => finishStart(id), 4000);
      } else if (action === 'stop') {
        s.state = 'stopping';
        s.log.push(`[${stamp()}] 收到停止指令，等待进程退出`);
        const t = tabOf(id);
        if (t) t.message = '正在停止服务…';
        setTimeout(() => {
          s.state = 'stopped';
          s.pid = null;
          s.startedAt = null;
          s.readyAt = null;
          for (const p of s.ports) if (p.owner !== 'foreign') p.status = 'free';
          s.log.push(`[${stamp()}] 进程已退出`);
          const t2 = tabOf(id);
          if (t2) { t2.status = 'waiting'; t2.message = '服务未运行，可在「状态」页启动。'; t2.available = false; t2.loading = false; }
          emit(); emitUi();
        }, 1500);
      }
      emit(); emitUi();
      return Promise.resolve();
    },

    installDependencies() {
      if (installing && installing.active) return Promise.resolve();
      runInstall(installAttempts === 0 ? 'fail' : 'ok');
      return Promise.resolve();
    },

    cancelInstallDependencies() {
      cancelInstall();
      return Promise.resolve();
    },

    openExternal(url) { try { console.debug('[mock] openExternal', url); } catch {} return Promise.resolve(); },
    openInBrowser(url) { try { console.debug('[mock] openInBrowser', url); } catch {} return Promise.resolve(); },
    openLogsDir() { try { console.debug('[mock] openLogsDir'); } catch {} return Promise.resolve(); },

    selectTab(id) {
      if (ui.tabs.some((t) => t.id === id)) {
        ui.activeTabId = id;
        emitUi();
      }
      return Promise.resolve();
    },

    inspectBrowser() {
      // 先把 checked 置 false 再在 900ms 后置 true，壳侧才能显示「检测中…」并等到新快照
      runtime.browser = { checked: false, selected: runtime.browser.selected, error: null, readyForLogin: false };
      emit();
      setTimeout(() => {
        runtime.browser = {
          checked: true,
          selected: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
          error: null,
          readyForLogin: true,
        };
        emit();
      }, 900);
      return Promise.resolve(clone(runtime.browser));
    },

    getApiConfig() {
      return Promise.resolve(clone(mockApiConfig));
    },
    saveApiConfig(payload = {}) {
      if (typeof payload.baseURL === 'string') mockApiConfig.baseURL = payload.baseURL.trim();
      if (typeof payload.modelName === 'string') mockApiConfig.modelName = payload.modelName.trim();
      if (typeof payload.apiKey === 'string' && payload.apiKey.trim()) mockApiConfig.apiKeyConfigured = true;
      if (typeof payload.zhihuAccessSecret === 'string' && payload.zhihuAccessSecret.trim()) mockApiConfig.zhihuAccessSecretConfigured = true;
      mockApiConfig.ready = Boolean(mockApiConfig.baseURL && mockApiConfig.modelName && mockApiConfig.apiKeyConfigured);
      return Promise.resolve(clone(mockApiConfig));
    },
    testApiConfig() {
      return Promise.resolve({ ok: true, modelName: mockApiConfig.modelName || 'mock-model', elapsedMs: 320, sample: '连通正常' });
    },

    navigate(direction) {
      try { console.debug('[mock] navigate', direction); } catch {}
      if (direction === 'reload') {
        const t = tabOf(ui.activeTabId);
        if (t && !t.builtIn) {
          t.status = 'loading';
          t.message = null;
          t.available = true;
          t.loading = true;
          emitUi();
          setTimeout(() => {
            if (t.status !== 'loading') return;
            if (t.id === 'preview-error') {
              t.status = 'error';
              t.message = '加载失败：预览样例的错误面板（错误码 -102）。';
            } else {
              t.status = 'ready';
              t.message = null;
            }
            t.loading = false;
            emitUi();
          }, 1200);
        }
      }
      return Promise.resolve();
    },
    setBarHeight(height) { try { console.debug('[mock] setBarHeight', height); } catch {} },
  };

  window.desktop = desktop;

  /* ---------------- 时间线：保持全状态可预览，并自动演示一次安装失败 ---------------- */

  // 3 秒后自动演示一次「安装失败」：active 维持 3 秒，然后切到 null，服务仍缺依赖。
  // 这样状态页会立即出现「上次安装日志」的失败提示，便于检查 C1 的日志留存。
  setTimeout(() => {
    if (!installing && installAttempts === 0) runInstall('fail');
  }, 3000);

  // 定期刷新 updatedAt，让状态页的「更新于」走起来
  setInterval(emit, 30000);

  emit();
  emitUi();
})();
