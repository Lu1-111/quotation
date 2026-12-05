/* 可知星域桌面客户端 · 壳界面脚本
   职责：
   1) 渲染顶部标签栏（星点状态灯、导航按钮、「在浏览器中打开」）；
   2) 内容区承担两种形态：被业务页面盖住时的空白占位，以及内置「状态」页 / 等待 / 错误面板；
   3) 所有状态都来自 window.desktop 桥的 Snapshot 与 UiState，壳自己不做任何判断逻辑。
   无桥且无 ?mock=1 时（例如直接用浏览器打开），只显示「请在桌面客户端中打开」。 */

(() => {
  'use strict';

  const bridge = window.desktop || null;

  /* ---------------- 文案与样式映射 ---------------- */

  // 服务状态 → 中文徽标 / 徽标色 / 状态灯色
  const STATE_TEXT = {
    'disabled': '已停用',
    'stopped': '已停止',
    'missing-deps': '缺少依赖',
    'conflict': '端口冲突',
    'starting': '启动中',
    'ready': '运行中',
    'external': '外部实例',
    'crashed': '已崩溃',
    'failed': '启动失败',
    'stopping': '正在停止',
  };
  const STATE_BADGE = {
    'disabled': 'b-gray', 'stopped': 'b-gray', 'missing-deps': 'b-amber',
    'conflict': 'b-red', 'starting': 'b-blue', 'ready': 'b-green',
    'external': 'b-cyan', 'crashed': 'b-red', 'failed': 'b-red', 'stopping': 'b-blue',
  };
  const STATE_DOT = {
    'disabled': 'st-idle', 'stopped': 'st-idle', 'missing-deps': 'st-error',
    'conflict': 'st-error', 'starting': 'st-load', 'ready': 'st-ready',
    'external': 'st-ready', 'crashed': 'st-error', 'failed': 'st-error', 'stopping': 'st-load',
  };
  const PORT_TEXT = { free: '空闲', ready: '就绪', busy: '占用', pending: '等待', unknown: '未知' };
  const PORT_CHIP = { free: 'p-free', ready: 'p-ready', busy: 'p-busy', pending: 'p-pending', unknown: 'p-unknown' };
  const OWNER_TEXT = { client: '客户端拉起', external: '本项目外部实例', foreign: '其它程序' };
  // 标签可访问名称里追加的状态词：idle / ready 不加后缀
  const TAB_STATUS_TEXT = { loading: '加载中', waiting: '等待中', error: '出错' };

  // 这些状态出现在任一服务上时，「状态」标签的总体状态灯变红
  const BAD_STATES = ['crashed', 'failed', 'conflict', 'missing-deps'];

  /* ---------------- DOM 引用与全局状态 ---------------- */

  const els = {
    tabbar: document.getElementById('tabbar'),
    tabs: document.getElementById('tabs'),
    content: document.getElementById('content'),
    btnBack: document.getElementById('btnBack'),
    btnFwd: document.getElementById('btnFwd'),
    btnReload: document.getElementById('btnReload'),
    btnOpenBrowser: document.getElementById('btnOpenBrowser'),
    previewTag: document.getElementById('previewTag'),
  };

  let snapshot = null;   // 最新服务快照
  let ui = null;         // 最新标签页界面状态
  let currentMode = '';  // 内容区当前形态：status / blank / wait:<id>:<msg> / error:<id>:<msg> / nobridge
  let lastBarHeight = 0; // 上次上报的标签栏高度
  let snapshotSeq = 0;   // 快照序号：用于判断「点击之后是否来过新快照」
  let savedStatusScroll = 0; // 切走状态页时的滚动位置

  // 安装日志留存：active 期间累积，active → null 时留下最后 120 行，供失败后查看
  let installRun = null;      // { active, current, log } 最近一次安装的实时进度
  let installResult = null;   // { ok:null|true|false, canceled, current, log, at } 最近一次安装的结果
  let installCanceled = false;
  let installSettleTimer = null;
  let installFlashUntil = 0;
  let installFlashTimer = null;

  // 「重新检测」浏览器的等待状态
  let inspectPending = null;  // { seq, timer }

  const tabRefs = new Map();      // tabId -> { root, dot, titleEl }
  const cardRefs = new Map();     // 服务 id -> 卡片元素引用
  const expandedLogs = new Map(); // 服务 id -> 日志是否展开

  let statusRoot = null;   // 状态页根节点（构建一次，切回时复用）
  let statusRefs = null;   // 状态页各区块引用
  let envRefs = null;      // 运行环境卡片字段引用
  let apiRefs = null;      // 模型与 API 配置卡片字段引用
  let apiConfigLoaded = false;
  let apiConfigBusy = false;

  /* ---------------- 小工具 ---------------- */

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  // 静态图标（不含任何动态数据，CSP 安全）
  function svgIcon(markup, cls) {
    const holder = el('span');
    holder.innerHTML = markup;
    const node = holder.firstElementChild;
    if (cls) node.setAttribute('class', cls);
    return node;
  }
  const ICON_CHEV = '<svg class="icon chev" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5.5 6.5 6.5L9 18.5"/></svg>';
  const ICON_OPEN = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h6v6"/><path d="M20 4 11 13"/><path d="M19 13v6a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h6"/></svg>';

  function pad2(n) { return String(n).padStart(2, '0'); }

  function fmtClock(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  }

  // 「启动时间距今」：3 分钟 / 2 小时 05 分 / 3 天
  function fmtSince(iso) {
    if (!iso) return null;
    const t = Date.parse(iso);
    if (Number.isNaN(t)) return null;
    let sec = Math.max(0, Math.floor((Date.now() - t) / 1000));
    if (sec < 60) return `${sec} 秒`;
    const min = Math.floor(sec / 60);
    if (min < 60) return `${min} 分钟`;
    const hour = Math.floor(min / 60);
    if (hour < 24) return `${hour} 小时 ${pad2(min % 60)} 分`;
    return `${Math.floor(hour / 24)} 天`;
  }

  function baseName(p) {
    if (!p) return '';
    const s = String(p).replace(/[\\/]+$/, '');
    const i = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'));
    return i >= 0 ? s.slice(i + 1) : s;
  }

  function svcById(id) {
    if (!snapshot || !Array.isArray(snapshot.services)) return null;
    return snapshot.services.find((s) => s.id === id) || null;
  }

  function activeTab() {
    if (!ui || !Array.isArray(ui.tabs)) return null;
    return ui.tabs.find((t) => t.id === ui.activeTabId) || null;
  }

  function isBuiltIn(t) { return !!(t && (t.builtIn || t.id === 'status')); }

  function tabTitle(t) { return (t && (t.title || t.id)) || '未命名'; }

  function tabStatusWord(status) { return TAB_STATUS_TEXT[status] || ''; }

  function ignoreRejection(promise) {
    if (promise && typeof promise.catch === 'function') promise.catch(() => {});
  }

  /* ---------------- 标签栏 ---------------- */

  // 「状态」标签的总体状态灯：全绿 → 绿；有坏消息 → 红；否则琥珀呼吸
  function overallDotClass() {
    // 停用的服务不参与健康度判断，否则默认配置下「状态」标签永远不会亮绿
    const list = (snapshot && Array.isArray(snapshot.services) ? snapshot.services : [])
      .filter((s) => s.state !== 'disabled');
    if (list.length === 0) return 'st-wait';
    if (list.every((s) => s.state === 'ready' || s.state === 'external')) return 'st-ready';
    if (list.some((s) => BAD_STATES.includes(s.state))) return 'st-error';
    return 'st-warm';
  }

  function tabDotClass(t) {
    if (isBuiltIn(t)) return overallDotClass();
    switch (t.status) {
      case 'ready': return 'st-ready';
      case 'loading': return 'st-load';
      case 'error': return 'st-error';
      case 'waiting': return 'st-wait';
      default: return 'st-idle';
    }
  }

  function buildTab(t) {
    const root = el('button', 'tab');
    root.type = 'button';
    root.setAttribute('role', 'tab');
    root.id = `tab-${t.id}`;
    root.dataset.action = 'select-tab';
    root.dataset.tabId = t.id;
    root.setAttribute('aria-controls', 'content');
    const dot = el('span', 'dot st-idle');
    dot.setAttribute('aria-hidden', 'true');
    const titleEl = el('span', 'tab-title');
    root.append(dot, titleEl);
    root.tabIndex = -1;
    return { root, dot, titleEl };
  }

  // 按 UiState.tabs（visible）增量同步标签，保持顺序与激活态
  function renderTabs() {
    const list = (ui && Array.isArray(ui.tabs) ? ui.tabs : []).filter((t) => t.visible !== false);
    const seen = new Set();
    // 只在顺序真的变化时移动节点：无谓的 appendChild 会让键盘焦点落回 body
    let cursor = els.tabs.firstChild;
    for (const t of list) {
      seen.add(t.id);
      let r = tabRefs.get(t.id);
      if (!r) {
        r = buildTab(t);
        tabRefs.set(t.id, r);
      }
      if (cursor === r.root) {
        cursor = cursor.nextSibling;
      } else {
        els.tabs.insertBefore(r.root, cursor);
      }
      const active = !!ui && ui.activeTabId === t.id;
      const title = tabTitle(t);
      r.root.classList.toggle('on', active);
      r.root.setAttribute('aria-selected', active ? 'true' : 'false');
      r.root.tabIndex = active ? 0 : -1;
      r.dot.className = `dot ${tabDotClass(t)}`;
      r.titleEl.textContent = title;
      const word = tabStatusWord(t.status);
      r.root.setAttribute('aria-label', word ? `${title}（${word}）` : title);
      r.root.title = t.message || '';
    }
    for (const [id, r] of Array.from(tabRefs)) {
      if (!seen.has(id)) {
        r.root.remove();
        tabRefs.delete(id);
      }
    }
    const active = activeTab();
    els.content.setAttribute('aria-labelledby', active ? `tab-${active.id}` : 'tab-status');
  }

  // 标签栏键盘操作：左右移动并激活，Home / End 到首尾
  function wireTabsKeys() {
    els.tabs.addEventListener('keydown', (ev) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(ev.key)) return;
      const items = Array.from(els.tabs.querySelectorAll('.tab'));
      if (items.length === 0) return;
      const current = items.indexOf(document.activeElement);
      if (current < 0) return;
      let next = current;
      if (ev.key === 'ArrowLeft') next = (current - 1 + items.length) % items.length;
      else if (ev.key === 'ArrowRight') next = (current + 1) % items.length;
      else if (ev.key === 'Home') next = 0;
      else next = items.length - 1;
      ev.preventDefault();
      const btn = items[next];
      btn.focus();
      if (bridge && btn.dataset.tabId) ignoreRejection(bridge.selectTab(btn.dataset.tabId));
    });
  }

  function updateBar() {
    const t = activeTab();
    const builtin = !t || isBuiltIn(t);
    els.btnBack.disabled = builtin || !t.canGoBack;
    els.btnFwd.disabled = builtin || !t.canGoForward;
    els.btnReload.disabled = builtin || !!t.loading;
    els.btnOpenBrowser.hidden = !(t && !builtin && t.url);
  }

  // 把标签栏实际像素高度告诉主进程，主进程据此摆放内容视图。
  // 高度由 CSS 固定为 44px，不随内容变化，因此只在数值变化时上报。
  function reportBarHeight() {
    if (!bridge) return;
    const h = Math.round(els.tabbar.getBoundingClientRect().height);
    if (h > 0 && h !== lastBarHeight) {
      lastBarHeight = h;
      bridge.setBarHeight(h);
    }
  }

  /* ---------------- 内容区：等待 / 错误 / 空白 ---------------- */

  function buildWaitPanel(t) {
    const wrap = el('div', 'center-panel');
    wrap.appendChild(el('div', 'spinner'));
    wrap.appendChild(el('p', 'panel-title', `正在${t.serviceId ? '启动' : '加载'}「${tabTitle(t)}」…`));
    if (t.message) wrap.appendChild(el('p', 'panel-sub', t.message));
    return wrap;
  }

  function buildErrorPanel(t) {
    const wrap = el('div', 'center-panel');
    wrap.appendChild(svgIcon(
      '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7.4v5.4"/><circle cx="12" cy="16.6" r="1.1" fill="currentColor" stroke="none"/></svg>',
      'panel-icon'
    ));
    wrap.appendChild(el('p', 'panel-title', `「${tabTitle(t)}」没能打开`));
    wrap.appendChild(el('p', 'panel-sub', t.message || '页面加载失败。'));
    const btn = el('button', 'btn primary', '重试');
    btn.type = 'button';
    btn.dataset.action = 'retry-service';
    if (t.serviceId) {
      btn.dataset.svcId = t.serviceId;
    } else {
      btn.disabled = true;
      btn.title = '这个页面没有关联的本机服务';
    }
    wrap.appendChild(btn);
    return wrap;
  }

  // 内容区分发：内置状态页 / 等待 / 错误 / 空白占位
  function renderContent() {
    const t = activeTab();
    let mode;
    if (!t || isBuiltIn(t)) {
      mode = 'status';
    } else if (t.status === 'waiting') {
      mode = `wait:${t.id}:${t.message || ''}`;
    } else if (t.status === 'error') {
      mode = `error:${t.id}:${t.message || ''}`;
    } else {
      mode = 'blank';
    }

    // 切走状态页前记住滚动位置；切回时 replaceChildren 会归零，再恢复
    if (mode !== 'status' && currentMode === 'status') savedStatusScroll = els.content.scrollTop;

    if (mode === 'status') {
      ensureStatusPage();
      updateStatusPage();
      if (currentMode !== 'status') {
        const restore = savedStatusScroll;
        els.content.replaceChildren(statusRoot);
        currentMode = 'status';
        if (!apiConfigBusy) void loadApiConfig({ force: true, silent: true });
        if (restore > 0) {
          requestAnimationFrame(() => {
            if (currentMode === 'status') els.content.scrollTop = restore;
          });
        }
      }
    } else if (mode === 'blank') {
      // 业务页面已就绪 / 正在加载，内容区保持空白深色底，会被 WebContentsView 盖住
      if (currentMode !== 'blank') {
        els.content.replaceChildren();
        currentMode = 'blank';
      }
    } else if (mode !== currentMode) {
      els.content.replaceChildren(mode.startsWith('wait:') ? buildWaitPanel(t) : buildErrorPanel(t));
      currentMode = mode;
    }
    updateBar();
  }

  /* ---------------- 状态页 ---------------- */

  function ensureStatusPage() {
    if (statusRoot) return;

    const root = el('section', 'status-page');

    // 页头
    const head = el('header', 'sp-head');
    head.appendChild(el('h1', null, '运行状态'));
    const meta = el('p', 'sp-meta', '正在获取客户端状态…');
    head.appendChild(meta);

    // 依赖提示条（平时隐藏）；安装进度、上次安装日志与结果都在这条里
    const alert = el('div', 'alert warn');
    alert.hidden = true;
    alert.setAttribute('aria-live', 'polite');
    const alertText = el('p', 'alert-text');
    const alertBtn = el('button', 'btn primary');
    alertBtn.type = 'button';
    const alertLogBtn = el('button', 'log-toggle alert-log-toggle');
    alertLogBtn.type = 'button';
    alertLogBtn.dataset.action = 'toggle-install-log';
    alertLogBtn.setAttribute('aria-expanded', 'false');
    alertLogBtn.setAttribute('aria-controls', 'install-log');
    alertLogBtn.appendChild(svgIcon(ICON_CHEV));
    alertLogBtn.appendChild(el('span', null, '上次安装日志'));
    const alertResult = el('p', 'alert-result');
    alertResult.hidden = true;
    alertResult.setAttribute('aria-live', 'polite');
    const alertLog = el('pre', 'logpre scroll');
    alertLog.id = 'install-log';
    alertLog.hidden = true;
    alert.append(alertText, alertBtn, alertLogBtn, alertResult, alertLog);

    // 模型与 API 配置卡片（暂放于状态页，随时可修改并立即生效）
    const apiCard = el('section', 'panel api-card');
    const apiHead = el('div', 'env-head');
    apiHead.appendChild(el('h2', null, '模型与 API 配置'));
    const apiBadge = el('span', 'badge b-gray', '检测中');
    const apiActionsHead = el('div', 'env-actions');
    const btnApiReload = el('button', 'btn', '刷新配置');
    btnApiReload.type = 'button';
    btnApiReload.dataset.action = 'reload-api-config';
    apiActionsHead.appendChild(btnApiReload);
    apiHead.append(apiBadge, apiActionsHead);
    const apiNote = el('p', 'api-note', '保存后会立即写入本机用户数据目录并同步至「可知星域」全站 Agent（星图提炼、伴读解惑与星史编撰）。');
    const apiForm = el('form', 'api-form');
    apiForm.noValidate = true;

    const makeField = (id, labelText, placeholder, type = 'text', autocomplete = 'off') => {
      const wrap = el('label', 'api-field');
      wrap.htmlFor = id;
      wrap.appendChild(el('span', 'api-label', labelText));
      const input = el('input', 'api-input');
      input.id = id;
      input.type = type;
      input.placeholder = placeholder;
      input.autocomplete = autocomplete;
      input.spellcheck = false;
      wrap.appendChild(input);
      return { wrap, input };
    };
    const fBaseUrl = makeField('apiBaseUrl', 'API Base URL', '例如 https://api.deepseek.com/v1');
    const fModel = makeField('apiModelName', '模型名称（Model）', '例如 deepseek-chat');
    const fApiKey = makeField('apiKeyInput', 'API Key', '请输入模型 API Key', 'password', 'new-password');
    const fZhihuKey = makeField('apiZhihuSecret', '知乎搜索密钥（可选）', '可选：ZHIHU_ACCESS_SECRET', 'password', 'new-password');

    const apiGrid = el('div', 'api-grid');
    apiGrid.append(fBaseUrl.wrap, fModel.wrap, fApiKey.wrap, fZhihuKey.wrap);

    const apiFoot = el('div', 'api-foot');
    const btnApiSave = el('button', 'btn primary', '保存配置');
    btnApiSave.type = 'submit';
    const btnApiTest = el('button', 'btn quiet', '测试连通性');
    btnApiTest.type = 'button';
    btnApiTest.dataset.action = 'test-api-config';
    const apiFeedback = el('p', 'api-feedback');
    apiFeedback.setAttribute('aria-live', 'polite');
    apiFoot.append(btnApiSave, btnApiTest, apiFeedback);
    apiForm.append(apiGrid, apiFoot);
    apiCard.append(apiHead, apiNote, apiForm);

    // 运行环境卡片
    const env = el('section', 'panel env-card');
    const envHead = el('div', 'env-head');
    envHead.appendChild(el('h2', null, '运行环境'));
    const envActions = el('div', 'env-actions');
    const btnInspect = el('button', 'btn', '重新检测');
    btnInspect.type = 'button';
    btnInspect.dataset.action = 'inspect-browser';
    btnInspect.title = '重新检测本机可用的采集浏览器';
    const btnLogs = el('button', 'btn', '打开日志目录');
    btnLogs.type = 'button';
    btnLogs.dataset.action = 'open-logs';
    envActions.append(btnInspect, btnLogs);
    envHead.appendChild(envActions);
    const envPending = el('p', 'env-pending', '正在获取运行环境信息…');
    const envGrid = el('div', 'env-grid');
    envGrid.hidden = true;
    env.append(envHead, envPending, envGrid);

    // 服务列表
    const servicesTitle = el('h2', 'sp-section', '服务');
    // 默认行为说明：只有知识星图面向最终用户，其余停用服务是调试接口
    const servicesNote = el('p', 'sp-note', '默认只运行用户端页面（知识星图 3300）；其余停用服务是调试接口，可在 client.config.local.json 中开启。');
    const list = el('div', 'svc-list');

    root.append(head, alert, apiCard, env, servicesTitle, servicesNote, list);
    statusRoot = root;
    statusRefs = {
      meta, alert, alertText, alertBtn, alertLogBtn, alertResult, alertLog,
      envPending, envGrid, list, btnInspect,
      btnLogs,
      lastAlertLog: '',
      alertStick: true,
      alertLogOpen: false,
    };
    apiRefs = {
      badge: apiBadge,
      form: apiForm,
      baseUrl: fBaseUrl.input,
      modelName: fModel.input,
      apiKey: fApiKey.input,
      zhihuSecret: fZhihuKey.input,
      btnSave: btnApiSave,
      btnTest: btnApiTest,
      btnReload: btnApiReload,
      feedback: apiFeedback,
    };
    apiForm.addEventListener('submit', (ev) => {
      ev.preventDefault();
      void saveApiConfigFromForm();
    });
    envRefs = buildEnvItems(envGrid);

    // 安装日志贴底滚动：用户向上翻就不再打扰
    alertLog.addEventListener('scroll', () => {
      statusRefs.alertStick =
        alertLog.scrollTop + alertLog.clientHeight >= alertLog.scrollHeight - 24;
    });
  }

  function applyAlertLogState(open) {
    statusRefs.alertLog.hidden = !open;
    statusRefs.alertLogBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  function setAlertLogOpen(open) {
    if (!statusRefs) return;
    statusRefs.alertLogOpen = !!open;
    applyAlertLogState(open);
    if (open) statusRefs.alertLog.scrollTop = statusRefs.alertLog.scrollHeight;
  }

  function buildEnvItem(grid, label) {
    const item = el('div', 'env-item');
    item.appendChild(el('div', 'env-label', label));
    const value = el('div', 'env-value');
    item.appendChild(value);
    grid.appendChild(item);
    return value;
  }

  function buildEnvItems(grid) {
    // Node.js：版本 + 达标徽标 + 路径
    const nodeVal = buildEnvItem(grid, 'Node.js（需要 24 或更高）');
    const nodeVer = el('span', 'env-strong', '—');
    const nodeBadge = el('span', 'badge b-gray');
    const nodePath = el('span', 'env-path');
    nodeVal.append(nodeVer, nodeBadge, nodePath);

    // npm
    const npmVal = buildEnvItem(grid, 'npm');
    const npmVer = el('span', 'env-strong', '—');
    npmVal.appendChild(npmVer);

    // 采集浏览器：名称 + 登录就绪徽标 + 错误行
    const browserVal = buildEnvItem(grid, '采集浏览器');
    const browserName = el('span', 'env-strong', '未检测');
    const browserBadge = el('span', 'badge b-gray');
    browserVal.append(browserName, browserBadge);
    const browserErr = el('p', 'env-err');
    browserErr.hidden = true;
    browserVal.parentNode.appendChild(browserErr);

    // 仓库目录 / 数据目录
    const repoPath = buildEnvItem(grid, '仓库目录');
    repoPath.classList.add('env-path');
    const dataPath = buildEnvItem(grid, '数据目录');
    dataPath.classList.add('env-path');

    // 客户端版本
    const appVal = buildEnvItem(grid, '客户端');
    const appVer = el('span', 'env-strong', '—');
    const appBadge = el('span', 'badge b-gray');
    appVal.append(appVer, appBadge);

    return {
      nodeVer, nodeBadge, nodePath, npmVer,
      browserName, browserBadge, browserErr,
      repoPath, dataPath, appVer, appBadge,
    };
  }

  function setBadge(node, cls, text) {
    node.className = `badge ${cls}`;
    node.textContent = text;
  }

  // aria-live 区域只在文本变化时写入，避免每条快照都触发朗读
  function setLiveText(node, text) {
    if (node.textContent !== text) node.textContent = text;
  }

  function finishInspect() {
    if (inspectPending) {
      clearTimeout(inspectPending.timer);
      inspectPending = null;
    }
    statusRefs.btnInspect.disabled = false;
    statusRefs.btnInspect.removeAttribute('aria-busy');
    statusRefs.btnInspect.textContent = '重新检测';
  }

  // 点击后要等「点击之后」的新快照确认检测结果，或 8 秒超时兜底
  function maybeFinishInspect(rt) {
    if (!inspectPending || !rt) return;
    if (snapshotSeq > inspectPending.seq && rt.browser && rt.browser.checked === true) finishInspect();
  }

  function startInspect() {
    if (inspectPending) return;
    statusRefs.btnInspect.disabled = true;
    statusRefs.btnInspect.setAttribute('aria-busy', 'true');
    statusRefs.btnInspect.textContent = '检测中…';
    const timer = setTimeout(finishInspect, 8000);
    inspectPending = { seq: snapshotSeq, timer };
  }

  function updateEnv(rt) {
    if (!rt) {
      statusRefs.envPending.hidden = false;
      statusRefs.envGrid.hidden = true;
      statusRefs.btnLogs.disabled = true;
      return;
    }
    statusRefs.envPending.hidden = true;
    statusRefs.envGrid.hidden = false;

    const node = rt.node;
    if (node && node.found) {
      envRefs.nodeVer.textContent = node.version || '未知版本';
      setBadge(envRefs.nodeBadge, node.ok ? 'b-green' : 'b-red', node.ok ? '达标' : '版本过低');
      envRefs.nodePath.textContent = node.path || '';
      envRefs.nodePath.title = node.path || '';
    } else {
      envRefs.nodeVer.textContent = '未找到';
      setBadge(envRefs.nodeBadge, 'b-red', '未安装');
      envRefs.nodePath.textContent = (node && node.error) || '';
    }

    envRefs.npmVer.textContent = (node && node.npm) || '—';

    const browser = rt.browser;
    if (browser && browser.checked) {
      const sel = browser.selected;
      const name = typeof sel === 'object' && sel
        ? (sel.label || baseName(sel.executablePath || ''))
        : baseName(sel);
      envRefs.browserName.textContent = name || '未选择';
      if (browser.error) {
        setBadge(envRefs.browserBadge, 'b-red', '检测失败');
        envRefs.browserErr.textContent = browser.error.message || '';
        envRefs.browserErr.hidden = !browser.error.message;
      } else {
        setBadge(envRefs.browserBadge, browser.readyForLogin ? 'b-green' : 'b-amber',
          browser.readyForLogin ? '可登录' : '未就绪');
        envRefs.browserErr.hidden = true;
      }
    } else {
      envRefs.browserName.textContent = '未检测';
      setBadge(envRefs.browserBadge, 'b-gray', '未检测');
      envRefs.browserErr.hidden = true;
    }

    envRefs.repoPath.textContent = rt.repoRoot || '—';
    envRefs.repoPath.title = rt.repoRoot || '';
    envRefs.dataPath.textContent = rt.dataDir || '—';
    envRefs.dataPath.title = rt.dataDir || '';
    statusRefs.btnLogs.disabled = !rt.dataDir;

    envRefs.appVer.textContent = rt.appVersion || '—';
    setBadge(envRefs.appBadge, 'b-gray', rt.packaged ? '打包版' : '开发模式');
  }

  function hasMissingDeps() {
    return !!(snapshot && Array.isArray(snapshot.services)
      && snapshot.services.some((s) => s.state === 'missing-deps'));
  }

  // 安装进行中持续累积日志；active → null 时把最后 120 行留在壳里，供失败后查看。
  // 成功与否不依赖安装接口的返回值，而是看随后各服务是否还缺依赖。
  function noteInstallProgress(installing) {
    const active = !!(installing && installing.active);
    if (active) {
      installRun = {
        active: true,
        current: installing.current || null,
        log: Array.isArray(installing.log) ? installing.log.slice(-200) : [],
      };
      return;
    }
    if (!installRun || !installRun.active) return;
    installRun.active = false;
    installResult = {
      current: installRun.current,
      log: installRun.log.slice(-120),
      canceled: installCanceled,
      ok: null,
      at: Date.now(),
    };
    installCanceled = false;
    if (installSettleTimer) clearTimeout(installSettleTimer);
    installSettleTimer = setTimeout(() => {
      installSettleTimer = null;
      settleInstallResult();
      if (currentMode === 'status') updateStatusPage();
    }, 1600);
  }

  // 安装结束后主进程会自动拉起仍缺依赖的服务：给 1.6 秒观察窗口再判定
  function settleInstallResult() {
    const result = installResult;
    if (!result || result.ok !== null) return;
    if (result.canceled) {
      result.ok = false;
      return;
    }
    if (hasMissingDeps()) {
      if (Date.now() - result.at < 1500) return;
      result.ok = false;
      return;
    }
    result.ok = true;
    installFlashUntil = Date.now() + 2000;
    if (installFlashTimer) clearTimeout(installFlashTimer);
    installFlashTimer = setTimeout(() => {
      installFlashTimer = null;
      installFlashUntil = 0;
      installResult = null;
      if (currentMode === 'status') updateStatusPage();
    }, 2100);
  }

  function updateAlert(svcs, installing) {
    const missing = svcs.filter((s) => s.state === 'missing-deps');
    const active = !!(installing && installing.active);

    settleInstallResult();

    if (active) {
      statusRefs.alert.hidden = false;
      statusRefs.alert.className = 'alert info';
      setLiveText(statusRefs.alertText, installing.current
        ? `正在为「${installing.current}」安装依赖…`
        : '正在安装依赖…');
      statusRefs.alertBtn.hidden = false;
      statusRefs.alertBtn.textContent = '取消安装';
      statusRefs.alertBtn.className = 'btn';
      statusRefs.alertBtn.dataset.action = 'cancel-install';
      statusRefs.alertResult.hidden = true;
      statusRefs.alertLogBtn.hidden = true;
      statusRefs.alertLogOpen = false;

      const lines = Array.isArray(installing.log) ? installing.log.slice(-200) : [];
      const text = lines.join('\n');
      if (text !== statusRefs.lastAlertLog) {
        statusRefs.lastAlertLog = text;
        statusRefs.alertLog.textContent = text;
        if (statusRefs.alertStick) statusRefs.alertLog.scrollTop = statusRefs.alertLog.scrollHeight;
      }
      statusRefs.alertLog.hidden = lines.length === 0;
      return;
    }

    // 安装成功：显式提示 2 秒后消失（installResult 由 settleInstallResult 清理）
    if (installResult && installResult.ok === true && Date.now() < installFlashUntil) {
      statusRefs.alert.hidden = false;
      statusRefs.alert.className = 'alert info';
      setLiveText(statusRefs.alertText, '依赖已安装，正在启动服务…');
      statusRefs.alertBtn.hidden = true;
      statusRefs.alertResult.hidden = true;
      statusRefs.alertLogBtn.hidden = true;
      statusRefs.alertLog.hidden = true;
      statusRefs.lastAlertLog = '';
      return;
    }

    if (missing.length > 0) {
      const titles = missing.map((s) => tabTitle(s)).join('、');
      const hasLog = !!(installResult && installResult.log.length > 0);
      statusRefs.alert.hidden = false;
      statusRefs.alert.className = 'alert warn';
      setLiveText(statusRefs.alertText, hasLog
        ? `${titles} 仍缺少依赖，安装后才能启动。`
        : `${titles} 缺少依赖，安装后才能启动。`);
      statusRefs.alertBtn.hidden = false;
      statusRefs.alertBtn.textContent = '安装依赖';
      statusRefs.alertBtn.className = 'btn primary';
      statusRefs.alertBtn.dataset.action = 'install-deps';

      statusRefs.alertLogBtn.hidden = !hasLog;
      if (hasLog) {
        const canceled = installResult.canceled === true;
        let resultText = '安装已结束，正在确认结果…';
        let isError = false;
        if (canceled) resultText = '上次安装已取消，依赖仍未就绪。可以重新安装。';
        else if (installResult.ok === false) {
          resultText = '上次安装失败。请展开下方日志，并按 README「前置条件」里的代理说明检查网络与代理。';
          isError = true;
        }
        statusRefs.alertResult.hidden = false;
        statusRefs.alertResult.className = isError ? 'alert-result is-error' : 'alert-result';
        setLiveText(statusRefs.alertResult, resultText);

        const text = installResult.log.join('\n');
        if (text !== statusRefs.lastAlertLog) {
          statusRefs.lastAlertLog = text;
          statusRefs.alertLog.textContent = text;
        }
        applyAlertLogState(statusRefs.alertLogOpen);
      } else {
        statusRefs.alertResult.hidden = true;
        statusRefs.alertLogBtn.hidden = true;
        statusRefs.alertLog.hidden = true;
        statusRefs.lastAlertLog = '';
      }
      return;
    }

    statusRefs.alert.hidden = true;
    statusRefs.alertBtn.hidden = false;
    statusRefs.alertResult.hidden = true;
    statusRefs.alertLogBtn.hidden = true;
    statusRefs.alertLog.hidden = true;
    statusRefs.alertLogOpen = false;
    statusRefs.lastAlertLog = '';
  }

  function buildServiceCard(svc) {
    const root = el('article', 'svc panel');
    root.dataset.svcId = svc.id;

    const head = el('header', 'svc-head');
    const dot = el('span', 'dot st-idle');
    dot.setAttribute('aria-hidden', 'true');
    const title = el('h2');
    const module = el('span', 'svc-module');
    const badge = el('span', 'badge b-gray');
    head.append(dot, title, module, badge);

    const metaRow = el('div', 'svc-meta');
    const ports = el('span', 'svc-ports');
    const sub = el('span', 'svc-sub');
    metaRow.append(ports, sub);

    const err = el('p', 'svc-error');
    const note = el('p', 'svc-note');

    const logWrap = el('div', 'svc-log');
    const logHead = el('div', 'log-head');
    const logBtn = el('button', 'log-toggle');
    logBtn.type = 'button';
    logBtn.dataset.action = 'toggle-log';
    logBtn.dataset.svcId = svc.id;
    logBtn.setAttribute('aria-expanded', 'false');
    logBtn.appendChild(svgIcon(ICON_CHEV));
    logBtn.appendChild(el('span', null, '最近日志'));
    const logCount = el('span', 'log-count');
    logBtn.appendChild(logCount);
    const logCopy = el('button', 'log-copy', '复制');
    logCopy.type = 'button';
    logCopy.dataset.action = 'copy-log';
    logCopy.dataset.svcId = svc.id;
    logCopy.title = '复制当前显示的日志';
    logCopy.setAttribute('aria-label', `复制「${svc.title || svc.id}」的当前日志`);
    const logBody = el('pre', 'logpre');
    logBody.id = `svc-log-${svc.id}`;
    logBtn.setAttribute('aria-controls', logBody.id);
    const logCode = el('code');
    logBody.appendChild(logCode);
    logHead.append(logBtn, logCopy);
    logWrap.append(logHead, logBody);

    const foot = el('footer', 'svc-actions');
    const btns = el('div', 'svc-btns');
    const open = el('div', 'svc-open');
    foot.append(btns, open);

    root.append(head, metaRow, err, note, logWrap, foot);

    const refs = {
      root, dot, title, module, badge, ports, sub, err, note,
      logWrap, logBtn, logCopy, logCount, logBody, logCode, btns, open,
      btnSig: '', portsSig: '', openSig: '', stickLog: false,
    };

    // 日志贴底：展开或追加时，只要用户停在底部附近就继续跟随
    logBody.addEventListener('scroll', () => {
      refs.stickLog = logBody.scrollTop + logBody.clientHeight >= logBody.scrollHeight - 28;
    });

    return refs;
  }

  function rebuildPortChips(r, ports) {
    r.ports.replaceChildren();
    const list = Array.isArray(ports) ? ports : [];
    for (const p of list) {
      const chip = el('span', `chip ${PORT_CHIP[p.status] || 'p-unknown'}`);
      chip.appendChild(el('span', null, String(p.port)));
      if (p.role === 'primary') chip.appendChild(el('span', 'role', '主'));
      const owner = p.owner ? (OWNER_TEXT[p.owner] || p.owner) : '';
      chip.title = `${p.role === 'primary' ? '主端口' : '辅助端口'} · ${PORT_TEXT[p.status] || p.status}${owner ? ` · ${owner}` : ''}`;
      r.ports.appendChild(chip);
    }
    r.ports.hidden = list.length === 0;
  }

  // 端口徽标按 port|role|status|owner 做 diff：签名不变就不重建，避免每次快照闪动
  function updatePortChips(r, ports) {
    const list = Array.isArray(ports) ? ports : [];
    const sig = list.map((p) => `${p.port}|${p.role || ''}|${p.status || ''}|${p.owner || ''}`).join(',');
    if (sig === r.portsSig) return;
    r.portsSig = sig;
    rebuildPortChips(r, ports);
  }

  function updateCardSub(svc, r) {
    const parts = [];
    if (svc.pid != null) parts.push(`PID ${svc.pid}`);
    const since = fmtSince(svc.startedAt);
    if (since) parts.push(`已运行 ${since}`);
    if (svc.restarts > 0) parts.push(`重启 ${svc.restarts} 次`);
    if (svc.attempts > 1) parts.push(`第 ${svc.attempts} 次尝试`);
    if (svc.exitCode != null && ['crashed', 'failed', 'stopped'].includes(svc.state)) {
      parts.push(`退出码 ${svc.exitCode}`);
    }
    r.sub.textContent = parts.join(' · ');
  }

  function updateCardLog(svc, r) {
    const all = Array.isArray(svc.log) ? svc.log : [];
    const expanded = !!expandedLogs.get(svc.id);
    const lines = expanded ? all.slice(-200) : all.slice(-3);
    const text = lines.join('\n');
    if (r.logCode.textContent !== text) r.logCode.textContent = text;
    r.logCount.textContent = `${all.length} 行`;
    r.logBtn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    r.logBody.classList.toggle('scroll', expanded);
    r.logWrap.hidden = all.length === 0;
    if (expanded && r.stickLog) r.logBody.scrollTop = r.logBody.scrollHeight;
  }

  function rebuildCardButtons(svc, r) {
    r.btns.replaceChildren();
    const mk = (label, action, cls) => {
      const b = el('button', cls ? `btn ${cls}` : 'btn', label);
      b.type = 'button';
      b.dataset.action = action;
      b.dataset.svcId = svc.id;
      return b;
    };
    const st = svc.state;
    const managed = svc.mode === 'managed';
    if (['stopped', 'failed', 'crashed', 'conflict'].includes(st)) {
      r.btns.appendChild(mk('启动', 'svc-start', 'primary'));
    } else if ((st === 'starting' || st === 'ready') && managed) {
      r.btns.appendChild(mk('停止', 'svc-stop', ''));
      r.btns.appendChild(mk('重启', 'svc-restart', ''));
    } else if (st === 'stopping') {
      // 正在停止：保留按钮并置灰，卡片按钮行不跳动
      for (const [label, action] of [['停止', 'svc-stop'], ['重启', 'svc-restart']]) {
        const b = mk(label, action, '');
        b.disabled = true;
        b.title = '正在停止，请稍候';
        r.btns.appendChild(b);
      }
    }
    // external / disabled / missing-deps 不给操作：
    // 外部实例说明见 note，缺依赖走页面顶部的「安装依赖」
  }

  function updateCardOpen(svc, r) {
    const canOpen = svc.state === 'ready' || svc.state === 'external';
    const primary = (Array.isArray(svc.ports) ? svc.ports : []).find((p) => p.role === 'primary');
    const port = primary && primary.port ? primary.port : null;
    const sig = canOpen && port ? `${svc.state}|${port}` : 'none';
    if (sig === r.openSig) return; // 签名不变不重建
    r.openSig = sig;
    r.open.replaceChildren();
    if (sig === 'none') return;
    const b = el('button', 'btn', '在浏览器中打开');
    b.type = 'button';
    b.dataset.action = 'open-service';
    b.dataset.url = `http://127.0.0.1:${port}/`;
    b.appendChild(svgIcon(ICON_OPEN));
    r.open.appendChild(b);
  }

  function updateServiceCard(svc, r) {
    r.dot.className = `dot ${STATE_DOT[svc.state] || 'st-idle'}`;
    r.title.textContent = svc.title || svc.id;
    r.module.textContent = svc.module || '';
    setBadge(r.badge, STATE_BADGE[svc.state] || 'b-gray', STATE_TEXT[svc.state] || svc.state);

    updatePortChips(r, svc.ports);
    updateCardSub(svc, r);
    r.err.hidden = !svc.error;
    r.err.textContent = svc.error || '';

    let note = '';
    if (svc.state === 'external') note = '检测到已在运行的本项目实例，客户端退出后不会关闭它。';
    else if (svc.state === 'disabled') note = '已停用（调试接口）。需要时可在 client.config.local.json 中按 id 开启。';
    r.note.hidden = !note;
    r.note.textContent = note;

    updateCardLog(svc, r);

    const sig = `${svc.state}|${svc.mode}`;
    if (sig !== r.btnSig) {
      r.btnSig = sig;
      rebuildCardButtons(svc, r);
    }
    updateCardOpen(svc, r);
  }

  // 按快照顺序增量同步服务卡片（id 不同的才重建，避免日志滚动位置跳动）
  function syncServiceCards(svcs) {
    const wrap = statusRefs.list;
    const seen = new Set();
    let cursor = wrap.firstChild;
    for (const svc of svcs) {
      seen.add(svc.id);
      let r = cardRefs.get(svc.id);
      if (!r) {
        r = buildServiceCard(svc);
        cardRefs.set(svc.id, r);
      }
      // 顺序没变就不移动节点：每 150ms 的 appendChild 会打断卡片里的键盘焦点
      if (cursor === r.root) {
        cursor = cursor.nextSibling;
      } else {
        wrap.insertBefore(r.root, cursor);
      }
      updateServiceCard(svc, r);
    }
    for (const [id, r] of Array.from(cardRefs)) {
      if (!seen.has(id)) {
        r.root.remove();
        cardRefs.delete(id);
      }
    }
    wrap.hidden = svcs.length === 0;
  }

  function setApiFeedback(text, tone = '') {
    if (!apiRefs) return;
    apiRefs.feedback.textContent = text || '';
    apiRefs.feedback.className = `api-feedback${tone ? ` is-${tone}` : ''}`;
  }

  function setApiBusy(busy) {
    apiConfigBusy = !!busy;
    if (!apiRefs) return;
    apiRefs.btnSave.disabled = apiConfigBusy;
    apiRefs.btnTest.disabled = apiConfigBusy;
    apiRefs.btnReload.disabled = apiConfigBusy;
  }

  function applyApiConfigToForm(cfg, { preserveInputs = false } = {}) {
    if (!apiRefs || !cfg) return;
    setBadge(apiRefs.badge, cfg.ready ? 'b-green' : 'b-amber', cfg.ready ? '已就绪' : '未配置');
    if (!preserveInputs) {
      apiRefs.baseUrl.value = cfg.baseURL || '';
      apiRefs.modelName.value = cfg.modelName || '';
      apiRefs.apiKey.value = '';
      apiRefs.zhihuSecret.value = '';
    }
    apiRefs.apiKey.placeholder = cfg.apiKeyConfigured
      ? '已保存（留空保持不变，填写将覆盖）'
      : '请输入模型 API Key';
    apiRefs.zhihuSecret.placeholder = cfg.zhihuAccessSecretConfigured
      ? '已保存（留空保持不变，填写将覆盖）'
      : '可选：ZHIHU_ACCESS_SECRET';
  }

  async function loadApiConfig({ force = false, silent = false } = {}) {
    if (!apiRefs || !bridge || typeof bridge.getApiConfig !== 'function') return;
    if (apiConfigLoaded && !force) return;
    try {
      const cfg = await bridge.getApiConfig();
      apiConfigLoaded = true;
      applyApiConfigToForm(cfg, { preserveInputs: false });
      if (!silent) setApiFeedback(cfg.ready ? '当前大模型 API 已就绪。' : '尚未完成大模型 API 配置，填写后点击「保存配置」。', cfg.ready ? 'ok' : '');
    } catch (err) {
      if (!silent) setApiFeedback(`读取配置失败：${err?.message || err}`, 'error');
    }
  }

  async function saveApiConfigFromForm() {
    if (!apiRefs || !bridge || typeof bridge.saveApiConfig !== 'function' || apiConfigBusy) return;
    const baseURL = apiRefs.baseUrl.value.trim();
    const modelName = apiRefs.modelName.value.trim();
    const apiKey = apiRefs.apiKey.value.trim();
    const zhihuAccessSecret = apiRefs.zhihuSecret.value.trim();
    if (!baseURL || !modelName) {
      setApiFeedback('请填写 API Base URL 与模型名称（Model）。', 'error');
      return;
    }
    setApiBusy(true);
    setApiFeedback('正在保存配置…');
    try {
      const saved = await bridge.saveApiConfig({ baseURL, modelName, apiKey, zhihuAccessSecret });
      apiConfigLoaded = true;
      applyApiConfigToForm(saved, { preserveInputs: false });
      setApiFeedback(
        saved.ready
          ? `配置已保存并生效（${saved.modelName}）。`
          : '配置已保存，但云端接口仍需填写 API Key 才能启用。',
        saved.ready ? 'ok' : 'error',
      );
    } catch (err) {
      setApiFeedback(`保存失败：${err?.message || err}`, 'error');
    } finally {
      setApiBusy(false);
    }
  }

  async function testApiConfigFromForm() {
    if (!apiRefs || !bridge || typeof bridge.testApiConfig !== 'function' || apiConfigBusy) return;
    const baseURL = apiRefs.baseUrl.value.trim();
    const modelName = apiRefs.modelName.value.trim();
    const apiKey = apiRefs.apiKey.value.trim();
    if (!baseURL || !modelName) {
      setApiFeedback('请先填写 API Base URL 与模型名称再测试连通性。', 'error');
      return;
    }
    setApiBusy(true);
    setApiFeedback('正在检测大模型连通性…');
    try {
      const res = await bridge.testApiConfig({ baseURL, modelName, apiKey });
      setApiFeedback(`✓ 连通正常（${res.modelName || modelName}，耗时 ${res.elapsedMs || 0}ms）`, 'ok');
    } catch (err) {
      setApiFeedback(`连通检测失败：${err?.message || err}`, 'error');
    } finally {
      setApiBusy(false);
    }
  }

  function updateStatusPage() {
    if (!statusRoot) return;
    if (!apiConfigLoaded) void loadApiConfig({ silent: true });
    const s = snapshot;
    if (!s) {
      statusRefs.meta.textContent = '正在获取客户端状态…';
      statusRefs.alert.hidden = true;
      updateEnv(null);
      return;
    }
    const svcs = Array.isArray(s.services) ? s.services : [];
    const running = svcs.filter((x) => x.state === 'ready' || x.state === 'external').length;
    statusRefs.meta.textContent = `更新于 ${fmtClock(s.updatedAt)} · ${svcs.length} 个服务 · ${running} 个运行中`;
    updateAlert(svcs, s.installing);
    updateEnv(s.runtime);
    maybeFinishInspect(s.runtime);
    syncServiceCards(svcs);
  }

  /* ---------------- 无桥兜底 ---------------- */

  function showNoBridge() {
    document.body.classList.add('no-bridge');
    const wrap = el('div', 'center-panel');
    wrap.appendChild(svgIcon(
      '<svg class="nb-mark" viewBox="0 0 24 24" aria-hidden="true"><path class="nb-route" d="M4 17.5 9.5 9.5 14.5 13 20 5"/><circle class="nb-star" cx="4" cy="17.5" r="1.5"/><circle class="nb-star" cx="9.5" cy="9.5" r="1.9"/><circle class="nb-star" cx="14.5" cy="13" r="1.3"/><circle class="nb-star" cx="20" cy="5" r="1.7"/></svg>'
    ));
    wrap.appendChild(el('p', 'panel-title', '请在桌面客户端中打开'));
    wrap.appendChild(el('p', 'panel-sub',
      '这个页面是客户端的壳，需要 Electron 预加载桥（window.desktop）提供数据；想在浏览器里预览界面，可改用 shell/index.html?mock=1。'));
    els.content.replaceChildren(wrap);
    currentMode = 'nobridge';
  }

  /* ---------------- 事件 ---------------- */

  function wireBar() {
    els.btnBack.addEventListener('click', () => { if (bridge) bridge.navigate('back'); });
    els.btnFwd.addEventListener('click', () => { if (bridge) bridge.navigate('forward'); });
    els.btnReload.addEventListener('click', () => { if (bridge) bridge.navigate('reload'); });
    els.btnOpenBrowser.addEventListener('click', () => {
      const t = activeTab();
      if (bridge && t && t.url) ignoreRejection(bridge.openInBrowser(t.url));
    });
  }

  // 状态页元素全是动态生成，统一走事件委托
  function wireDelegation() {
    document.addEventListener('click', (ev) => {
      const target = ev.target.closest('[data-action]');
      if (!target || !bridge) return;
      const id = target.dataset.svcId;
      const url = target.dataset.url;
      switch (target.dataset.action) {
        case 'select-tab':
          ignoreRejection(bridge.selectTab(target.dataset.tabId));
          break;
        case 'toggle-log': {
          const next = !expandedLogs.get(id);
          expandedLogs.set(id, next);
          const r = cardRefs.get(id);
          const svc = id ? svcById(id) : null;
          if (r) {
            r.stickLog = next; // 展开时贴底，收起时不滚动
            if (svc) updateCardLog(svc, r);
          }
          break;
        }
        case 'copy-log': {
          const r = cardRefs.get(id);
          const text = r ? r.logCode.textContent : '';
          if (!text) break;
          try {
            const p = navigator.clipboard && navigator.clipboard.writeText(text);
            if (p && typeof p.catch === 'function') p.catch(() => {}); // 复制失败静默
          } catch { /* 无剪贴板权限时静默 */ }
          break;
        }
        case 'toggle-install-log':
          if (statusRefs) setAlertLogOpen(!statusRefs.alertLogOpen);
          break;
        case 'svc-start': ignoreRejection(bridge.serviceAction(id, 'start')); break;
        case 'svc-stop': ignoreRejection(bridge.serviceAction(id, 'stop')); break;
        case 'svc-restart': ignoreRejection(bridge.serviceAction(id, 'restart')); break;
        case 'retry-service':
          // 先重启服务，再让主进程重载视图；单次失败不影响另一步
          if (id) ignoreRejection(bridge.serviceAction(id, 'restart'));
          ignoreRejection(bridge.navigate('reload'));
          break;
        case 'install-deps':
          installResult = null;
          installFlashUntil = 0;
          if (installFlashTimer) { clearTimeout(installFlashTimer); installFlashTimer = null; }
          installCanceled = false;
          ignoreRejection(bridge.installDependencies());
          break;
        case 'cancel-install':
          installCanceled = true;
          ignoreRejection(bridge.cancelInstallDependencies());
          break;
        case 'inspect-browser':
          startInspect();
          ignoreRejection(bridge.inspectBrowser());
          break;
        case 'reload-api-config':
          void loadApiConfig({ force: true, silent: false });
          break;
        case 'test-api-config':
          void testApiConfigFromForm();
          break;
        case 'open-logs':
          if (typeof bridge.openLogsDir === 'function') ignoreRejection(bridge.openLogsDir());
          break;
        case 'open-service':
          if (url) ignoreRejection(bridge.openInBrowser(url));
          break;
        default:
          break;
      }
    });
  }

  /* ---------------- 启动 ---------------- */

  function tickSince() {
    // 「已运行 x 分钟」的兜底刷新（快照之间也会走针）
    if (currentMode !== 'status' || !snapshot || !Array.isArray(snapshot.services)) return;
    for (const svc of snapshot.services) {
      const r = cardRefs.get(svc.id);
      if (r) updateCardSub(svc, r);
    }
  }

  function init() {
    wireBar();
    wireDelegation();
    wireTabsKeys();

    // 预览模式（mock.js 已在前面执行并标注）
    if (document.documentElement.dataset.mockShell === '1') {
      document.body.classList.add('preview');
      if (els.previewTag) els.previewTag.hidden = false;
    }

    if (!bridge) {
      showNoBridge();
      return;
    }

    // 快照统一入口：先记录安装日志的留存，再渲染
    const applySnapshot = (s) => {
      snapshot = s;
      snapshotSeq += 1;
      noteInstallProgress(s && s.installing);
      renderTabs();
      renderContent();
    };
    const applyUi = (u) => {
      ui = u;
      renderTabs();
      renderContent();
    };

    // 订阅推送 + 拉一次初始值（顺序不定，两者都渲染，渲染本身是幂等的）
    bridge.onUpdate(applySnapshot);
    bridge.onUiState(applyUi);
    Promise.resolve(bridge.getSnapshot()).then(applySnapshot).catch(() => {});
    Promise.resolve(bridge.getUiState()).then(applyUi).catch(() => {});

    // 标签栏高度：加载后与窗口尺寸变化时上报（固定 44px，数值变化才发）
    reportBarHeight();
    requestAnimationFrame(reportBarHeight);
    window.addEventListener('resize', reportBarHeight);
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(reportBarHeight).catch(() => {});
    }

    window.setInterval(tickSince, 20000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
