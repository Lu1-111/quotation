// 独立数据工作台页面控制器（支持浏览器内知乎官方 OAuth 授权 + 工作台页面内扫码登录 + 实时多智能体管线）
import { cosmicTransition } from './cosmic-transition.js?v=6';
import { pickCosmicCopy } from './cosmic-copy.js?v=1';

const $ = (id) => document.getElementById(id);
const root = document.documentElement;
const toggle = $('themeToggle');
const toastEl = $('toast');

let toastTimer = null;
let qrPollTimer = null;
let state = { status: null, profile: null, planetsDb: { records: [] } };

function toast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('on'), 3500);
}

async function api(url, { method = 'GET', body } = {}) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `请求失败 (${res.status})`);
  return data;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ---------- 主题切换 ----------
function syncTheme() {
  const dark = root.dataset.theme === 'dark';
  toggle.setAttribute('aria-pressed', String(dark));
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', dark ? '#07080f' : '#e9edf2');
}
toggle.addEventListener('click', () => {
  const next = root.dataset.theme === 'dark' ? 'light' : 'dark';
  root.dataset.theme = next;
  try {
    localStorage.setItem('quotation-theme', next);
  } catch {
    // ignore
  }
  syncTheme();
});
syncTheme();

// ---------- 渲染状态 ----------
function renderStatus() {
  const s = state.status;
  if (!s) return;

  const isAuth = Boolean(s.authenticated);
  const activeAcc = s.activeAccount || null;

  const planetTotal = isAuth ? (s.counts?.starMapPlanets ?? 0) : 0;
  $('heroPlanetCount').textContent = String(planetTotal);
  $('tabPlanetCount').textContent = String(isAuth ? (s.counts?.planetsDbTotal ?? 0) : 0);

  // 当前独立账号数据库状态提示与星图入口门禁
  const accBadge = $('wbActiveAccountBadge');
  if (accBadge) {
    if (isAuth && activeAcc) {
      const modeTag = activeAcc.provider === 'demo' ? '演示独立库' : '账号独立库';
      accBadge.textContent = `当前${modeTag}：${activeAcc.nickname || activeAcc.key}（${activeAcc.key}）`;
      accBadge.className = 'wb-account-pill active';
    } else {
      accBadge.textContent = '当前账号数据库：未登录（退出后已锁定旧账号星图，各账号独立存储）';
      accBadge.className = 'wb-account-pill';
    }
  }
  for (const id of ['topStarMapLink', 'heroFrontierBtn', 'heroOpenMapBtn']) {
    const el = $(id);
    if (!el) continue;
    el.classList.toggle('is-locked', !isAuth);
    el.setAttribute('aria-disabled', String(!isAuth));
  }
  for (const id of ['btnRefreshProfile', 'btnRebuildMap', 'btnResetAll']) {
    const el = $(id);
    if (el) el.disabled = !isAuth;
  }
  const addSubmitBtn = $('addPlanetForm')?.querySelector('button[type="submit"]');
  if (addSubmitBtn) addSubmitBtn.disabled = !isAuth;

  // 1. 知乎官方 OAuth 状态
  const oauth = s.oauth || {};
  const oauthChip = $('oauthStatusChip');
  const btnOAuthLogin = $('btnOAuthLogin');
  const btnSyncOAuth = $('btnSyncOAuth');
  const btnOAuthLogout = $('btnOAuthLogout');
  const oauthNote = $('oauthAccountNote');

  if (!oauth.configured) {
    oauthChip.textContent = '未配置凭据';
    oauthChip.className = 'status-chip warn';
    btnOAuthLogin.setAttribute('aria-disabled', 'true');
    btnSyncOAuth.disabled = true;
    btnOAuthLogout.disabled = true;
    oauthNote.textContent = '未检测到 ZHIHU_OAUTH_APP_ID / ZHIHU_OAUTH_APP_KEY，请检查根目录 .env 配置。';
  } else if (oauth.authenticated) {
    oauthChip.textContent = `已授权 · ${oauth.account?.nickname || '知乎账号'}`;
    oauthChip.className = 'status-chip ok';
    btnOAuthLogin.textContent = '重新授权知乎账号';
    btnSyncOAuth.disabled = false;
    btnOAuthLogout.disabled = false;
    oauthNote.textContent = `当前官方授权身份：${oauth.account?.nickname || '知乎用户'}（${oauth.account?.accountId || ''}），回调地址：${oauth.redirectUri}`;
  } else {
    oauthChip.textContent = '就绪 · 可直接授权';
    oauthChip.className = 'status-chip';
    btnOAuthLogin.textContent = '在浏览器打开知乎官方授权';
    btnSyncOAuth.disabled = true;
    btnOAuthLogout.disabled = true;
    oauthNote.textContent = `官方授权回调已就绪（${oauth.redirectUri}）。点击按钮将前往知乎官方授权页并自动跳回本工作台。`;
  }

  // 2. 浏览历史扫码登录状态
  const col = s.collection || {};
  const qrChip = $('qrStatusChip');
  const btnCollectionLogout = $('btnCollectionLogout');
  const canCollectionLogout = Boolean(col.loggedIn || col.waitingLogin || col.hasSavedProfile || isAuth);
  if (btnCollectionLogout) {
    btnCollectionLogout.disabled = !canCollectionLogout;
  }
  if (col.loggedIn) {
    qrChip.textContent = `已登录 · ${col.account?.nickname || '知乎'}`;
    qrChip.className = 'status-chip ok';
    stopQrPoll();
    $('qrStage').innerHTML = `<p class="muted-note" style="color:#2f8f66">已登录知乎账号：<strong>${escapeHtml(
      col.account?.nickname || '已认证',
    )}</strong>，当前数据已隔离保存至该账号专属数据库；点击「退出登录」后将无法再访问本账号星图。</p>`;
  } else if (col.waitingLogin) {
    qrChip.textContent = '等待扫码确认...';
    qrChip.className = 'status-chip warn';
  } else if (isAuth && activeAcc?.provider === 'demo') {
    qrChip.textContent = '演示账号已激活';
    qrChip.className = 'status-chip ok';
    if (!qrPollTimer) {
      $('qrStage').innerHTML = '<p class="muted-note">当前处于演示账号独立数据库，可直接体验星图，或点击「退出登录」退出并扫码登录个人知乎账号。</p>';
    }
  } else if (col.hasSavedProfile) {
    qrChip.textContent = '已保存会话';
    qrChip.className = 'status-chip ok';
    if (!qrPollTimer) {
      $('qrStage').innerHTML = '<p class="muted-note">检测到本地已保存知乎登录会话，可直接同步浏览历史，或点击「退出登录」清除并切换账号。</p>';
    }
  } else {
    qrChip.textContent = '未登录';
    qrChip.className = 'status-chip';
    if (!qrPollTimer) {
      $('qrStage').innerHTML = '<p class="muted-note" id="qrHintText">当前未登录。点击上方「在页面内加载知乎二维码」扫码登录，系统将为每个账号自动分配独立本地数据库。</p>';
    }
  }

  // 3. 采集选项与统计
  $('optHistory').checked = Boolean(col.settings?.history);
  $('optLikes').checked = Boolean(col.settings?.likes);
  $('optCollections').checked = Boolean(col.settings?.collections);
  $('optFilter').checked = col.settings?.knowledgeFilter !== false;
  $('collectStatusChip').textContent = col.syncing ? `采集中 (${col.fetched})` : '就绪';
  $('statUserCount').textContent = `${isAuth ? (col.totalRecords ?? 0) : 0} 条`;

  if (isAuth && col.syncStats) {
    $('statDuration').textContent = `${(col.syncStats.durationMs / 1000).toFixed(2)}s`;
    $('statMode').textContent = col.syncStats.mode === 'initial' ? '初次采集' : '增量同步';
    $('statBudget').textContent = col.syncStats.withinBudget
      ? `达标 (≤${col.syncStats.budgetMs / 1000}s)`
      : `超出 (${col.syncStats.budgetMs / 1000}s)`;
  } else {
    $('statDuration').textContent = '—';
    $('statMode').textContent = '—';
    $('statBudget').textContent = '—';
  }

  // 4. 模型与全站 API 统一状态
  const llmChip = $('llmStatusChip');
  if (s.model?.ready) {
    llmChip.textContent = `全站 API 就绪 · ${s.model.modelName}`;
    llmChip.className = 'status-chip ok';
  } else {
    llmChip.textContent = '模型未配置（规则兜底）';
    llmChip.className = 'status-chip warn';
  }
  const managed = s.model?.managed === true;
  $('llmSettingsTab').textContent = managed ? '模型状态' : 'API 与模型统一设置';
  $('llmEditableConfig').hidden = managed;
  const managedStatus = $('llmManagedStatus');
  managedStatus.hidden = !managed;
  if (managed) {
    managedStatus.textContent = s.model.ready
      ? `当前模型：${s.model.modelName}，由服务端统一配置。`
      : '默认模型暂不可用，请联系维护者。';
  } else {
    if ($('inBaseUrl') && !$('inBaseUrl').value) $('inBaseUrl').value = s.model?.baseURL || '';
    if ($('inModelName') && !$('inModelName').value) $('inModelName').value = s.model?.modelName || '';
    if ($('apiKeyHint')) {
      $('apiKeyHint').textContent = s.model?.apiKeyConfigured
        ? '已保存密钥，留空则保持不变'
        : '尚未配置密钥，请填入 API Key';
    }
    if ($('zhihuSecretHint')) {
      $('zhihuSecretHint').textContent = s.model?.zhihuAccessSecretConfigured
        ? '已保存密钥，留空保持不变'
        : '未配置时自动使用已登录知乎会话检索';
    }
  }

  // 5. 四大 Agent 管线状态与日志
  const p = s.pipeline || {};
  const mapText = { idle: '待命', running: '运行中...', watching: '实时监听中', error: '异常' };
  const setPipe = (id, status) => {
    const el = $(id);
    el.textContent = mapText[status] || status || '待命';
    el.className = `pipe-state ${status === 'watching' ? 'active' : status}`;
  };
  setPipe('pipeCollect', p.collection?.status || 'idle');
  setPipe('pipeProfile', p.profile?.status || 'idle');
  setPipe('pipeConverter', p.converter?.status || 'idle');
  setPipe('pipeWriter', p.starWriter?.status || 'watching');

  if (Array.isArray(s.logs) && s.logs.length) {
    $('pipelineLogBox').innerHTML = s.logs
      .slice(0, 14)
      .map(
        (item) =>
          `<p class="log-entry"><strong>[${escapeHtml(item.actor)}]</strong>${escapeHtml(item.message)}</p>`,
      )
      .join('');
  }

  // 6. 同步后发现全新领域的「开拓」发起提示
  renderFrontierBanner(s.frontierSuggestions || []);
}

function renderFrontierBanner(suggestions) {
  const banner = $('wbFrontierBanner');
  if (!banner) return;
  const list = Array.isArray(suggestions) ? suggestions : [];
  if (!list.length) {
    banner.hidden = true;
    return;
  }
  const top = list[0];
  const srcTitle = top.sourceRecord?.title || top.knowledgePoint;
  $('wbFrontierTitle').textContent = `同步发现全新领域「${top.domain}」— 可发起迷雾开拓`;
  $('wbFrontierDesc').textContent = `最新浏览记录《${srcTitle}》不属于你现有的任一领域星系${
    list.length > 1 ? `（另有 ${list.length - 1} 个新领域待探索）` : ''
  }。点击右侧按钮即可以该记录为源数据开启专属黑暗迷雾星图，点亮第一颗种子星球并通过跃迁逐步驱散迷雾。`;
  banner.dataset.suggestionId = top.suggestionId;
  banner.hidden = false;
}

function renderProfile() {
  const box = $('profileContent');
  if (!state.status?.authenticated) {
    box.innerHTML = '<p class="muted-note">当前未登录账号。请先登录知乎账号并同步数据，系统会为每个账号建立独立本地数据库。</p>';
    return;
  }
  const p = state.profile;
  if (!p) {
    box.innerHTML = '<p class="muted-note">当前账号尚未生成画像。完成一次采集后画像 Agent 会自动生成并保存。</p>';
    return;
  }
  const domainsHtml = (p.domains || [])
    .map((d) => {
      const pct = d.share == null ? 0 : Math.round(d.share * 100);
      return `<div><div class="domain-bar-head"><span>${escapeHtml(d.name)}</span><strong>${pct}%</strong></div><div class="domain-bar-track"><div class="domain-bar-fill" style="width:${pct}%"></div></div></div>`;
    })
    .join('');
  const topicsHtml = (p.topics || []).map((t) => `<span class="topic-tag">${escapeHtml(t)}</span>`).join('');
  box.innerHTML = `
    <p class="profile-summary">${escapeHtml(p.summary || '')}</p>
    <div class="domain-bar-list">${domainsHtml}</div>
    <div class="tag-wrap">${topicsHtml}</div>
    <p class="muted-note" style="margin-top:10px">更新于 ${new Date(p.generatedAt).toLocaleString()} · 驱动：${escapeHtml(p.model || 'local')}</p>
  `;
}

function renderPlanets() {
  const box = $('planetsListBox');
  if (!state.status?.authenticated) {
    box.innerHTML = '<p class="muted-note">当前未登录账号，无法查看其他账号的星球数据。</p>';
    return;
  }
  const records = state.planetsDb?.records || [];
  if (!records.length) {
    box.innerHTML = '<p class="muted-note">当前账号的星球数据库暂无记录。</p>';
    return;
  }
  box.innerHTML = '';
  for (const rec of [...records].reverse()) {
    const row = document.createElement('div');
    row.className = 'planet-row';
    const sourcesHtml = (rec.sources || []).length
      ? `<p class="planet-row-source">出处：${rec.sources
          .map((s) =>
            s.url
              ? `<a href="${escapeHtml(s.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(s.title || s.key)}</a>`
              : escapeHtml(s.title || s.key),
          )
          .join('；')}</p>`
      : '';
    row.innerHTML = `
      <div class="planet-row-top">
        <span class="planet-row-id">${escapeHtml(rec.id)} · ${escapeHtml(rec.domain)}</span>
        <span class="status-chip ${rec.status === 'placed' ? 'ok' : 'warn'}">权重 ${rec.weight} · ${rec.status === 'placed' ? '已入星图' : '待写入'}</span>
      </div>
      <div class="planet-row-title">${escapeHtml(rec.knowledgePoint)}</div>
      <p class="planet-row-summary">${escapeHtml(rec.summary)}</p>
      ${sourcesHtml}
    `;
    box.appendChild(row);
  }
}

async function refreshAll() {
  const [status, profileRes, planetsDb] = await Promise.all([
    api('/api/status'),
    api('/api/profile'),
    api('/api/planets'),
  ]);
  state.status = status;
  state.profile = profileRes.profile;
  state.planetsDb = planetsDb;
  renderStatus();
  renderProfile();
  renderPlanets();
}

// ---------- 页面内知乎二维码扫码轮询 ----------
function stopQrPoll() {
  if (qrPollTimer) {
    clearInterval(qrPollTimer);
    qrPollTimer = null;
  }
}

function renderQrImage(qrDataUrl) {
  const stage = $('qrStage');
  if (!qrDataUrl) return;
  stage.innerHTML = `
    <img src="${qrDataUrl}" alt="知乎登录二维码">
    <p class="muted-note">请使用手机知乎 App 扫码并在手机上点击确认登录（二维码自动刷新中）</p>
  `;
}

async function startInPageQrLogin() {
  const btn = $('btnStartQr');
  btn.disabled = true;
  $('qrStage').innerHTML = '<p class="muted-note">正在连接知乎登录页提取实时二维码，请稍候 2-3 秒...</p>';
  try {
    const res = await api('/api/collection/qr-login', { method: 'POST' });
    if (res.loggedIn) {
      toast(`已检测到知乎登录态（${res.account?.nickname || '已认证'}）`);
      await refreshAll();
      return;
    }
    if (res.qrDataUrl) {
      renderQrImage(res.qrDataUrl);
    } else {
      $('qrStage').innerHTML = '<p class="muted-note">未能直接截取二维码，正在重试或可尝试点击右侧按钮。</p>';
    }
    stopQrPoll();
    qrPollTimer = setInterval(async () => {
      try {
        const snap = await api('/api/collection/qr-state');
        if (snap.loggedIn) {
          stopQrPoll();
          toast(`知乎扫码登录成功（${snap.account?.nickname || '已认证'}）！`);
          await refreshAll();
          return;
        }
        if (snap.qrDataUrl) renderQrImage(snap.qrDataUrl);
      } catch {
        // ignore transient poll error
      }
    }, 2200);
    await refreshAll();
  } catch (err) {
    $('qrStage').innerHTML = `<p class="muted-note" style="color:var(--danger)">${escapeHtml(err.message)}</p>`;
    toast(err.message);
  } finally {
    btn.disabled = false;
  }
}

// ---------- SSE ----------
function connectSse() {
  const es = new EventSource('/api/events');
  es.addEventListener('collection.logged_in', async (ev) => {
    const acc = JSON.parse(ev.data);
    stopQrPoll();
    toast(`知乎登录成功（${acc?.nickname || '已认证'}），现在可以点击同步生成星图`);
    await refreshAll();
  });
  es.addEventListener('collection.logged_out', async () => {
    stopQrPoll();
    await refreshAll();
  });
  es.addEventListener('account.changed', async () => {
    await refreshAll();
  });
  es.addEventListener('oauth.authenticated', async (ev) => {
    const acc = JSON.parse(ev.data);
    toast(`知乎官方授权登录成功（${acc?.nickname || '已认证'}）`);
    await refreshAll();
  });
  es.addEventListener('starmap.updated', async (ev) => {
    const payload = JSON.parse(ev.data);
    if (payload.stats?.placedCount > 0) {
      toast(`星图写入 Agent 已实时落位 ${payload.stats.placedCount} 颗新星球！`);
    }
    await refreshAll();
  });
  es.addEventListener('profile.updated', async () => {
    await refreshAll();
  });
  es.addEventListener('pipeline.log', async () => {
    const s = await api('/api/status');
    state.status = s;
    renderStatus();
  });
  es.addEventListener('frontier.suggested', (ev) => {
    const payload = JSON.parse(ev.data);
    renderFrontierBanner(payload.suggestions || []);
    if (payload.suggestions?.length) {
      toast(`发现全新知识领域「${payload.suggestions[0].domain}」，可在顶部发起迷雾开拓！`);
    }
  });
}

// ---------- 事件绑定 ----------
function bindEvents() {
  // 未登录时拦截所有进入 3D 星图与开拓入口，防止访问原账号星图
  for (const id of ['topStarMapLink', 'heroFrontierBtn', 'heroOpenMapBtn']) {
    $(id)?.addEventListener('click', (e) => {
      if (!state.status?.authenticated) {
        e.preventDefault();
        toast('当前未登录账号，请先登录知乎账号（或点击演示数据体验）后再进入专属星图');
      }
    });
  }

  document.querySelectorAll('[data-wtab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.wtab;
      document.querySelectorAll('[data-wtab]').forEach((b) => b.classList.toggle('active', b.dataset.wtab === target));
      document.querySelectorAll('[data-wpane]').forEach((p) => p.classList.toggle('active', p.dataset.wpane === target));
    });
  });

  $('btnStartQr').addEventListener('click', startInPageQrLogin);
  $('btnOpenDesktopWin').addEventListener('click', async () => {
    try {
      await api('/api/collection/login', { method: 'POST' });
      toast('已请求打开独立 Edge 窗口（若通过 start.cmd 启动将在前台弹出）');
      await refreshAll();
    } catch (err) {
      toast(err.message);
    }
  });

  $('btnCollectionLogout')?.addEventListener('click', async () => {
    const btn = $('btnCollectionLogout');
    btn.disabled = true;
    try {
      stopQrPoll();
      await api('/api/collection/logout', { method: 'POST' });
      toast('已退出知乎登录并清除本地浏览器登录态');
      await refreshAll();
    } catch (err) {
      toast(err.message);
      await refreshAll();
    }
  });

  $('btnOAuthLogout').addEventListener('click', async () => {
    try {
      await api('/auth/zhihu/logout', { method: 'POST' });
      toast('已退出官方 OAuth 授权登录');
      await refreshAll();
    } catch (err) {
      toast(err.message);
    }
  });

  $('btnSyncOAuth').addEventListener('click', async () => {
    const btn = $('btnSyncOAuth');
    btn.disabled = true;
    try {
      await cosmicTransition.run(
        {
          mode: 'submap',
          ...pickCosmicCopy('sync'),
          minDurationMs: 760,
        },
        async () => {
          await api('/api/collection/sync-oauth', { method: 'POST' });
          await refreshAll();
        },
      );
      toast('同步与星图构建完成！点击右上角「直接看 3D 星图」查看');
    } catch (err) {
      toast(err.message);
    } finally {
      btn.disabled = false;
    }
  });

  const saveOpts = async () => {
    try {
      await api('/api/collection/settings', {
        method: 'POST',
        body: {
          history: $('optHistory').checked,
          likes: $('optLikes').checked,
          collections: $('optCollections').checked,
          knowledgeFilter: $('optFilter').checked,
        },
      });
    } catch (err) {
      toast(err.message);
    }
  };
  ['optHistory', 'optLikes', 'optCollections', 'optFilter'].forEach((id) => $(id).addEventListener('change', saveOpts));

  $('btnSyncReal').addEventListener('click', async () => {
    const btn = $('btnSyncReal');
    btn.disabled = true;
    try {
      await cosmicTransition.run(
        {
          mode: 'submap',
          ...pickCosmicCopy('sync'),
          minDurationMs: 820,
        },
        async () => {
          await api('/api/collection/sync', { method: 'POST' });
          await refreshAll();
        },
      );
      toast('全部完成！点击「进入 3D 星图」探索你的知识星系');
    } catch (err) {
      toast(err.message);
    } finally {
      btn.disabled = false;
    }
  });

  $('btnSyncDemo').addEventListener('click', async () => {
    const btn = $('btnSyncDemo');
    btn.disabled = true;
    try {
      await cosmicTransition.run(
        {
          mode: 'submap',
          ...pickCosmicCopy('sync'),
          minDurationMs: 760,
        },
        async () => {
          await api('/api/collection/sync-demo', { method: 'POST' });
          await refreshAll();
        },
      );
    } catch (err) {
      toast(err.message);
    } finally {
      btn.disabled = false;
    }
  });

  $('btnRefreshProfile').addEventListener('click', async () => {
    try {
      await cosmicTransition.run(
        {
          mode: 'portal',
          ...pickCosmicCopy('sync'),
          forceDark: false,
          minDurationMs: 680,
        },
        async () => {
          await api('/api/profile/refresh', { method: 'POST' });
          await refreshAll();
        },
      );
    } catch (err) {
      toast(err.message);
    }
  });

  $('addPlanetForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/planets', {
        method: 'POST',
        body: {
          domain: $('inDomain').value.trim(),
          weight: Number($('inWeight').value),
          knowledgePoint: $('inKnowledgePoint').value.trim(),
          summary: $('inSummary').value.trim(),
        },
      });
      $('addPlanetForm').reset();
      $('inWeight').value = '82';
      await refreshAll();
    } catch (err) {
      toast(err.message);
    }
  });

  $('btnRebuildMap').addEventListener('click', async () => {
    try {
      await cosmicTransition.run(
        {
          mode: 'submap',
          ...pickCosmicCopy('submap'),
          minDurationMs: 740,
        },
        async () => {
          await api('/api/starmap/rebuild', { method: 'POST' });
          await refreshAll();
        },
      );
    } catch (err) {
      toast(err.message);
    }
  });

  $('btnResetAll').addEventListener('click', async () => {
    await api('/api/reset', { method: 'POST' });
    toast('已清空所有本地数据');
    await refreshAll();
  });

  $('llmSettingsForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const saved = await api('/api/settings', {
        method: 'POST',
        body: {
          baseURL: $('inBaseUrl').value.trim(),
          modelName: $('inModelName').value.trim(),
          apiKey: $('inApiKey').value.trim(),
          zhihuAccessSecret: $('inZhihuAccessSecret')?.value?.trim() || '',
        },
      });
      $('inBaseUrl').value = saved?.baseURL || $('inBaseUrl').value.trim();
      $('inModelName').value = saved?.modelName || $('inModelName').value.trim();
      $('inApiKey').value = '';
      if ($('inZhihuAccessSecret')) $('inZhihuAccessSecret').value = '';
      await refreshAll();
      toast('全站 API 与模型配置已保存并立即生效');
    } catch (err) {
      toast(err.message);
    }
  });

  $('btnTestLlmApi')?.addEventListener('click', async () => {
    const btn = $('btnTestLlmApi');
    const out = $('llmTestResult');
    if (btn) {
      btn.disabled = true;
      btn.textContent = '正在测试连通性...';
    }
    if (out) {
      out.hidden = false;
      out.style.color = '';
      out.textContent = '正在使用当前表单/已保存配置请求大模型接口...';
    }
    try {
      const res = await api('/api/settings/test', {
        method: 'POST',
        body: {
          baseURL: $('inBaseUrl').value.trim(),
          modelName: $('inModelName').value.trim(),
          apiKey: $('inApiKey').value.trim(),
        },
      });
      if (out) {
        out.style.color = 'var(--ok, #4ade80)';
        out.textContent = `✓ 连通正常（${res.modelName} @ ${res.baseURL}，耗时 ${res.elapsedMs}ms，返回：「${res.sample || 'OK'}」）`;
      }
      toast('API 连通性检测通过');
    } catch (err) {
      if (out) {
        out.style.color = 'var(--danger, #ff8f8f)';
        out.textContent = `✗ 连通失败：${err.message}`;
      }
      toast(`连通测试失败：${err.message}`);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = '测试 API 连通性';
      }
    }
  });

  // 跨页链接启用情境宇宙转场
  document.querySelectorAll('a[href="/"], a[href="/#galaxy"], a[href="/#frontier"]').forEach((link) => {
    link.addEventListener('click', (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      const href = link.getAttribute('href');
      if (href === '/#frontier') {
        cosmicTransition.navigate(href, { mode: 'frontier', ...pickCosmicCopy('frontier') });
      } else if (href === '/#galaxy') {
        cosmicTransition.navigate(href, { mode: 'warp', ...pickCosmicCopy('warp') });
      } else {
        cosmicTransition.navigate(href, { mode: 'portal', ...pickCosmicCopy('portal') });
      }
    });
  });

  $('btnAcceptWbFrontier')?.addEventListener('click', async () => {
    const banner = $('wbFrontierBanner');
    const suggestionId = banner?.dataset?.suggestionId;
    if (!suggestionId) return;
    cosmicTransition.navigate(`/#pioneer-suggestion=${encodeURIComponent(suggestionId)}`, {
      mode: 'frontier',
      ...pickCosmicCopy('frontier'),
    });
  });

  $('btnDismissWbFrontier')?.addEventListener('click', async () => {
    const banner = $('wbFrontierBanner');
    const suggestionId = banner?.dataset?.suggestionId;
    if (!suggestionId) return;
    try {
      const res = await api('/api/exploration/frontier/dismiss-suggestion', {
        method: 'POST',
        body: { suggestionId },
      });
      renderFrontierBanner(res.suggestions || []);
    } catch (err) {
      toast(err.message);
    }
  });
}

// 检查 OAuth 回调提示参数
const qs = new URLSearchParams(location.search);
if (qs.get('oauth') === 'ok') {
  toast('知乎官方 OAuth 授权登录成功！');
  history.replaceState(null, '', '/workbench');
} else if (qs.get('oauth_error')) {
  const map = {
    cancelled: '你取消了知乎授权，随时可再次点击登录。',
    expired: '本次授权已过期，请重新点击知乎官方授权。',
    not_configured: '未配置知乎 OAuth 凭据。',
    provider_error: '知乎官方授权验证失败，请稍后重试。',
  };
  toast(map[qs.get('oauth_error')] || '知乎授权未完成，请重试。');
  history.replaceState(null, '', '/workbench');
}

cosmicTransition.playArrivalIfPending();
bindEvents();
connectSse();
refreshAll()
  .then(() => {
    // 若后端已处于等待扫码状态，打开工作台即自动拉取并展示实时二维码
    if (state.status?.collection?.waitingLogin && !state.status?.collection?.loggedIn) {
      startInPageQrLogin();
    }
  })
  .catch((err) => toast(err.message));
