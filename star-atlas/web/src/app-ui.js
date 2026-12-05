// Star Atlas 封面与星图控制器：
// - 封面进入分层渲染的知识星图，共用相机处理星体取景、选中和复位。
// - 数据桥接：将星图写入 Agent 生成的 star-map.json 按当前子星图（subMaps）映射为原版 galaxy.js 节点
// - 支持「星球探索」两大子模块：跃迁（Warp + 站内一体化阅读器）与开拓（Frontier 热点/自选/新领域触发 + 黑暗迷雾驱散 + 缩略图子星图切换器）
import { createAtlasOrbits } from './atlas-orbits.js?v=6';
import { createStellarRenderer, getStarModelProfile } from './stellar-surface.js?v=13';
import { createGalaxy, layoutAtlasPreview } from './galaxy.js?v=45';
import { createLiquidPlanet } from './planet-liquid.js?v=7';
import { applyLiquidGlass } from './liquid-glass.js?v=2';
import { createNodeCardFx } from './node-card-fx.js?v=35';
import { createFogOverlay } from './fog-overlay.js?v=6';
import { cosmicTransition } from './cosmic-transition.js?v=6';
import { pickCosmicCopy } from './cosmic-copy.js?v=4';
import { createPioneerController } from './pioneer-ui.js?v=6';
import { createReaderChatStore, createReaderChatPanel } from './reader-chat.js?v=3';
import { createSelectionAskPopover } from './reader-selection.js?v=1';

const $ = (id) => document.getElementById(id);
const root = document.documentElement;
const body = document.body;
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');

const planet = $('planet');
const planetCanvas = $('planetLiquid');
const toggle = $('themeToggle');
const aboutBtn = $('aboutBtn');
const about = $('about');
const toastEl = $('toast');
const blackHole = $('blackHole');
const galaxy = $('galaxy');
const galaxyCanvas = $('galaxyCanvas');
const fogCanvas = $('fogCanvas');
const galaxyBack = $('galaxyBack');
const galaxyEmptyBack = $('galaxyEmptyBack');
const galaxyHint = $('galaxyHint');
const nodeCard = $('nodeCard');
const cardCluster = $('cardCluster');
const cardName = $('cardName');
const cardText = $('cardText');
const cardMeta = $('cardMeta');
const cardClose = $('nodeCardClose');

const pageChrome = [
  document.querySelector('.topbar'),
  document.querySelector('.cover'),
  document.querySelector('.foot'),
].filter(Boolean);

const state = {
  authenticated: false,
  activeAccount: null,
  starMap: { activeSubMapId: null, subMaps: [], galaxies: [], planets: [], links: [] },
  planetsDb: { records: [] },
  profile: null,
  status: null,
  currentWarp: null,
  currentReaderArticle: null,
  currentReaderSource: null,
  currentReaderPlanetMeta: null,
  readerChatOpen: false,
  readerQrTimer: null,
  newlyWarpedPlanetId: null,
  frontierSuggestions: [],
  frontierBatchIndex: 0,
  frontierSeenTitles: [],
  frontierHotTopics: null,
  frontierTab: 'hot',
  dismissedFoldIds: new Set(),
  pendingFoldProposal: null,
  pendingRenameSubMapId: null,
  pendingMovePlanet: null,
  renderSeq: 0,
};

let galaxyScene = null;
const fogOverlay = createFogOverlay(fogCanvas, () => galaxyScene?.getProjectedNodes() || [], () => galaxyScene?.getSceneTime() || 0);
const chatStore = createReaderChatStore();
let selectionPopover = null;
let provenanceChat = null;
let pioneerController = null;
let switching = false;
let bhActive = false;
let bhAnimations = [];
let bhTimers = [];
let galaxyClosing = false;
let galaxyOpener = null;
let toastTimer = null;

function toast(message) {
  toastEl.textContent = message;
  toastEl.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('on'), 3400);
}

async function api(url, { method = 'GET', body: payload } = {}) {
  const res = await fetch(url, {
    method,
    headers: payload ? { 'Content-Type': 'application/json' } : undefined,
    body: payload ? JSON.stringify(payload) : undefined,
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

// ---------- 子星图筛选与星图数据适配（零修改原版 galaxy.js） ----------
function getActiveSubMap(starMap = state.starMap) {
  const subMaps = Array.isArray(starMap?.subMaps) ? starMap.subMaps : [];
  if (!subMaps.length) return null;
  return subMaps.find((m) => m.id === starMap.activeSubMapId) || subMaps[0];
}

function getScopedSubMapSlice(starMap = state.starMap, subMapId = null) {
  const allGalaxies = Array.isArray(starMap?.galaxies) ? starMap.galaxies : [];
  const allPlanets = Array.isArray(starMap?.planets) ? starMap.planets : [];
  const allLinks = Array.isArray(starMap?.links) ? starMap.links : [];
  const subMaps = Array.isArray(starMap?.subMaps) ? starMap.subMaps : [];

  if (!subMaps.length) {
    return { subMap: null, galaxies: allGalaxies, planets: allPlanets, links: allLinks };
  }

  const targetSubMap = subMapId
    ? subMaps.find((m) => m.id === subMapId) || subMaps[0]
    : getActiveSubMap(starMap);

  const galaxies = allGalaxies.filter(
    (g) => g.subMapId === targetSubMap.id || (targetSubMap.galaxyIds || []).includes(g.id),
  );
  const galaxyIdSet = new Set(galaxies.map((g) => g.id));
  const planets = allPlanets.filter(
    (p) => p.subMapId === targetSubMap.id || galaxyIdSet.has(p.galaxyId),
  );
  const planetIdSet = new Set(planets.map((p) => p.id));
  const links = allLinks.filter((l) => planetIdSet.has(l.from) && planetIdSet.has(l.to));
  return { subMap: targetSubMap, galaxies, planets, links };
}

function toOriginalGalaxyNodes(slice) {
  const galaxies = slice.galaxies || [];
  const planets = slice.planets || [];
  const links = slice.links || [];

  const galaxyMap = new Map(galaxies.map((g) => [g.id, g]));
  const branchSlot = new Map();
  let nextSlot = 0;
  for (const g of galaxies) {
    for (const br of g.branches || []) {
      if (!branchSlot.has(br.id)) {
        branchSlot.set(br.id, (nextSlot % 4) + 1);
        nextSlot += 1;
      }
    }
  }

  const depsByPlanet = new Map(planets.map((p) => [p.id, []]));
  for (const link of links) {
    if (depsByPlanet.has(link.from) && depsByPlanet.has(link.to)) {
      depsByPlanet.get(link.from).push(link.to);
    }
  }

  // 十字星仅按权重前 25% 的星球显示（其余 75% 保持纯净柔光星体）
  const top25Count = planets.length >= 2 ? Math.max(1, Math.round(planets.length * 0.25)) : (planets.length === 1 ? 1 : 0);
  const top25Ids = new Set(
    [...planets]
      .sort((a, b) => (Number(b.weight) || 0) - (Number(a.weight) || 0) || String(a.id).localeCompare(String(b.id)))
      .slice(0, top25Count)
      .map((p) => p.id),
  );

  const planetNodes = planets.map((p) => {
    const g = galaxyMap.get(p.galaxyId);
    const slot = branchSlot.get(p.branchId) || 1;
    return {
      id: p.id,
      S: 2,
      d: 1,
      cluster: slot,
      branchId: p.branchId || null,
      branchName: p.branchName || '',
      branchColor: Array.isArray(p.color) && p.color.length === 3 ? p.color : null,
      hasCross: top25Ids.has(p.id),
      center: g?.center || p.pos || { x: 0, y: 0, z: 0 },
      name: p.knowledgePoint,
      text: p.summary,
      deps: depsByPlanet.get(p.id) || [],
      sources: {
        id: p.id,
        knowledgePoint: p.knowledgePoint,
        subMapId: slice.subMap?.id || p.subMapId || null,
        domain: p.domain,
        branchName: p.branchName,
        weight: p.weight,
        subMapMode: slice.subMap?.mode || 'atlas',
        items: Array.isArray(p.sources) ? p.sources : [],
      },
    };
  });

  // 星域一经创建即拥有中心恒星主星（无论常规星域还是迷雾开拓星域，均作为光源与行星公转中心）
  const mainStar = slice.subMap?.mainStar;
  if (mainStar) {
    planetNodes.unshift({
      id: mainStar.id,
      isMainStar: true,
      reserveRadius: mainStar.reserveRadius || slice.subMap?.mainStarZone?.radius || 95,
      S: 7,
      d: 0,
      cluster: 2,
      hasCross: false,
      center: mainStar.pos || { x: 0, y: 0, z: 0 },
      name: mainStar.name,
      text: mainStar.summary,
      deps: [],
      sources: {
        isMainStar: true,
        mainStar,
        subMap: slice.subMap,
        planets,
      },
    });
  }

  return planetNodes;
}

const CONTENT_TYPE_LABELS = {
  answer: '知乎回答',
  article: '知乎专栏',
  pin: '知乎想法',
  question: '知乎问题',
  zvideo: '知乎视频',
};

function normalizeZhihuWebUrl(rawUrl, contentType = '', key = '') {
  const keyParts = typeof key === 'string' && key.includes(':') ? key.split(':') : [];
  const type = String(contentType || keyParts[keyParts.length - 2] || '').toLowerCase();
  const idFromKey = keyParts[keyParts.length - 1] || '';
  if (typeof rawUrl === 'string' && rawUrl.trim()) {
    try {
      const u = new URL(rawUrl.trim());
      const host = u.hostname.toLowerCase();
      if (host === 'api.zhihu.com' || u.pathname.includes('/api/')) {
        const ans = u.pathname.match(/\/answers?\/(\d+)/);
        if (ans) return `https://www.zhihu.com/answer/${ans[1]}`;
        const art = u.pathname.match(/\/articles?\/(\d+)/);
        if (art) return `https://zhuanlan.zhihu.com/p/${art[1]}`;
        const pin = u.pathname.match(/\/pins?\/(\d+)/);
        if (pin) return `https://www.zhihu.com/pin/${pin[1]}`;
        const vid = u.pathname.match(/\/zvideos?\/(\d+)/);
        if (vid) return `https://www.zhihu.com/zvideo/${vid[1]}`;
        const q = u.pathname.match(/\/questions?\/(\d+)/);
        if (q) return `https://www.zhihu.com/question/${q[1]}`;
      }
      if (u.protocol === 'https:' || u.protocol === 'http:') {
        u.protocol = 'https:';
        return u.href;
      }
    } catch {
      // fallback below
    }
  }
  if (/^\d+$/.test(idFromKey)) {
    if (type === 'article') return `https://zhuanlan.zhihu.com/p/${idFromKey}`;
    if (['answer', 'question', 'pin', 'zvideo'].includes(type)) {
      return `https://www.zhihu.com/${type}/${idFromKey}`;
    }
  }
  return null;
}

function formatSourceReadDate(src) {
  if (!src) return null;
  if (typeof src.readDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(src.readDate.trim())) {
    return src.readDate.trim();
  }
  const raw = src.readAt || src.sourceReadTime;
  if (!raw) return null;
  const num = Number(raw);
  const ms = Number.isFinite(num) && num > 0 ? (num > 1e12 ? num : num * 1000) : Date.parse(String(raw));
  if (!Number.isFinite(ms)) return null;
  const dt = new Date(ms);
  if (Number.isNaN(dt.getTime())) return null;
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

function hashStarSeed(raw) {
  let h = 2166136261;
  const str = String(raw || '');
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function renderPlanetProvenance(meta) {
  if (!meta || typeof meta !== 'object') return null;

  // 恒星主星检视页面：星域名称（知识领域） - 领域简介 - 恒星多波段观测 - 内置筛选原则与改名 - 已点亮星球
  if (meta.isMainStar && meta.mainStar) {
    const star = meta.mainStar;
    const subMap = meta.subMap;
    const listPlanets = Array.isArray(meta.planets) ? meta.planets : [];
    const model = getStarModelProfile(hashStarSeed(star.id || subMap?.id || star.name));
    cardCluster.textContent = `星域主星 · ${model.label} · ${star.domain || star.name}`;
    cardMeta.textContent = (star.galaxies || []).length ? `涵盖星系：${star.galaxies.join(' · ')}` : '';

    const wrap = document.createElement('div');
    wrap.className = 'ks-box';

    const inspectButton = document.createElement('button');
    inspectButton.type = 'button';
    inspectButton.className = 'node-card-collapse';
    inspectButton.textContent = '✦ 近距离观察恒星';
    inspectButton.hidden = Boolean(galaxyScene?.getStellarBand?.());
    inspectButton.addEventListener('click', () => {
      galaxyScene?.inspectNodeById(star.id);
      inspectButton.hidden = true;
    });
    wrap.append(inspectButton);

    if (subMap) {
      const ruleDomains = Array.isArray(subMap.filterDomains) && subMap.filterDomains.length
        ? subMap.filterDomains
        : star.galaxies || [];
      if (ruleDomains.length) {
        const ruleP = document.createElement('p');
        ruleP.className = 'ks-filter-rule';
        ruleP.textContent = `内置归类领域：${ruleDomains.join(' · ')}（改名不变）`;
        wrap.appendChild(ruleP);
      }
      const renameRow = document.createElement('div');
      renameRow.className = 'ks-mainstar-actions';
      const renameBtn = document.createElement('button');
      renameBtn.type = 'button';
      renameBtn.className = 'node-card-collapse ks-move-btn';
      renameBtn.textContent = '✎ 自定义星域名称';
      renameBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        openRenameSubMapModal(subMap);
      });
      renameRow.appendChild(renameBtn);
      wrap.appendChild(renameRow);
    }

    const heading = document.createElement('p');
    heading.className = 'ks-title';
    heading.textContent = `已点亮星球（${listPlanets.length} 颗 · 点击立即跳转）`;
    wrap.appendChild(heading);

    if (listPlanets.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'ks-empty';
      empty.textContent = '星域内暂未点亮其他星球。';
      wrap.appendChild(empty);
    } else {
      const ul = document.createElement('ul');
      ul.className = 'mainstar-planet-list';
      for (const p of listPlanets) {
        const li = document.createElement('li');
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'mainstar-jump-btn';
        btn.innerHTML = `<span>${escapeHtml(p.knowledgePoint)}</span><em>跃赴 →</em>`;
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          if (galaxyScene) galaxyScene.selectNodeById(p.id);
        });
        li.appendChild(btn);
        ul.appendChild(li);
      }
      wrap.appendChild(ul);
    }
    return wrap;
  }

  cardCluster.textContent = meta.branchName ? `${meta.domain} · ${meta.branchName}` : meta.domain || '';
  cardMeta.textContent = `所属领域：${meta.domain || '未分类'}`;

  const wrap = document.createElement('div');
  wrap.className = 'ks-box';

  const heading = document.createElement('p');
  heading.className = 'ks-title';
  heading.textContent = '出处与溯源（点击标题站内阅读）';
  wrap.appendChild(heading);

  const items = Array.isArray(meta.items) ? meta.items : [];
  if (items.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'ks-empty';
    empty.textContent = '由工作台手动录入或直接归纳自知识库。';
    wrap.appendChild(empty);
  } else {
    const list = document.createElement('ul');
    list.className = 'ks-list';
    for (const src of items) {
      const li = document.createElement('li');
      li.className = 'ks-item';
      const webUrl = normalizeZhihuWebUrl(src.url, src.contentType, src.key);
      const normalizedSrc = { ...src, url: webUrl };

      // 点击出处标题：优先在站内一体化知乎阅读器中直接打开全文
      const titleBtn = document.createElement('button');
      titleBtn.type = 'button';
      titleBtn.className = 'ks-link ks-read-trigger';
      titleBtn.textContent = src.title || src.key || '知乎原帖';
      titleBtn.title = '在站内阅读器中打开全文';
      titleBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        openProvenanceReader(normalizedSrc, meta);
      });
      li.appendChild(titleBtn);

      const subRow = document.createElement('div');
      subRow.className = 'ks-sub-row';

      const subParts = [];
      if (src.contentType && CONTENT_TYPE_LABELS[src.contentType]) subParts.push(CONTENT_TYPE_LABELS[src.contentType]);
      if (src.author) subParts.push(`作者：${src.author}`);
      const readDateStr = formatSourceReadDate(src);

      const sub = document.createElement('span');
      sub.className = 'ks-sub';
      sub.textContent = subParts.join(' · ') || (readDateStr ? '' : '站内可阅');
      if (readDateStr) {
        if (subParts.length > 0) sub.appendChild(document.createTextNode(' · '));
        const dateSpan = document.createElement('span');
        dateSpan.className = 'ks-read-date';
        dateSpan.textContent = `阅读于 ${readDateStr}`;
        sub.appendChild(dateSpan);
      }
      subRow.appendChild(sub);

      if (webUrl) {
        const ext = document.createElement('a');
        ext.className = 'ks-ext-link';
        ext.href = webUrl;
        ext.target = '_blank';
        ext.rel = 'noopener noreferrer';
        ext.textContent = '原网页 ↗';
        ext.addEventListener('click', (e) => e.stopPropagation());
        subRow.appendChild(ext);
      }
      li.appendChild(subRow);
      list.appendChild(li);
    }
    wrap.appendChild(list);
  }

  // 操作栏：「星球探索 · 跃迁」 + 「移至其他星域」（存在 2 个及以上星域时显示）
  const exploreBar = document.createElement('div');
  exploreBar.className = 'ks-explore-bar';
  const warpBtn = document.createElement('button');
  warpBtn.type = 'button';
  warpBtn.className = 'node-card-collapse ks-warp-btn';
  warpBtn.textContent =
    meta.subMapMode === 'exploration' ? '✦ 跃迁点亮新星 · 驱散迷雾' : '✦ 星球探索 · 跃迁';
  warpBtn.addEventListener('click', () => openWarpModal(meta));
  exploreBar.appendChild(warpBtn);

  const otherSubMaps = (state.starMap?.subMaps || []).filter((m) => m.id !== meta.subMapId);
  if (otherSubMaps.length > 0) {
    const moveBtn = document.createElement('button');
    moveBtn.type = 'button';
    moveBtn.className = 'node-card-collapse ks-move-btn';
    moveBtn.textContent = '⇄ 移至其他星域';
    moveBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      openMovePlanetModal(meta);
    });
    exploreBar.appendChild(moveBtn);
  }
  wrap.appendChild(exploreBar);

  return wrap;
}

function ensureGalaxy() {
  if (!galaxyScene) {
    galaxyScene = createGalaxy({
      canvas: galaxyCanvas,
      card: nodeCard,
      cardCluster,
      cardName,
      cardText,
      cardMeta,
      cardClose,
      hint: galaxyHint,
      resetButton: $('galaxyReset'),
    });
  }
  return galaxyScene;
}

function computeFogDispelPercent(litCount) {
  const n = Math.max(0, Number(litCount) || 0);
  if (n === 0) return 0;
  if (n >= 8) return 100;
  return Math.min(99, Math.round(14 + (n - 1) * 12));
}

function getActiveFoldProposals() {
  return Array.isArray(state.starMap?.foldProposals) ? state.starMap.foldProposals : [];
}

function renderFoldNotice() {
  const row = $('galaxyFoldRow');
  const btn = $('galaxyFoldNoticeBtn');
  if (!row || !btn) return;
  const visible = getActiveFoldProposals().filter((p) => !state.dismissedFoldIds.has(p.id));
  if (visible.length === 0) {
    row.hidden = true;
    return;
  }
  btn.textContent =
    visible.length > 1 ? `✦ 可进行星域折叠 (${visible.length})` : `✦ 可进行星域折叠 · ${visible[0].domainLabel}`;
  row.hidden = false;
}

function pushStarMapToOriginalGalaxy({ resetCamera = false } = {}) {
  const scene = ensureGalaxy();
  const slice = getScopedSubMapSlice(state.starMap);
  const nodes = toOriginalGalaxyNodes(slice);
  state.renderSeq += 1;

  scene.setGraphData(nodes, {
    graphVersion: state.renderSeq,
    knowledgeSources: renderPlanetProvenance,
    skyId: slice.subMap?.id || "submap-tech",
  });
  if (resetCamera && typeof scene.reset === 'function') {
    scene.reset();
  }

  const emptyEl = $('galaxyEmpty');
  if (emptyEl) {
    emptyEl.hidden = nodes.length > 0;
  }

  $('galaxyCount').textContent = slice.galaxies.length + ' 个星系　/　' + slice.planets.length + ' 颗知识星球';
  const eyebrow = $('galaxyEyebrow');
  const renameBtn = $('galaxyRenameBtn');
  const fogBadge = $('galaxyFogBadge');
  const switchBtn = $('galaxySwitchMapBtn');

  if (switchBtn) {
    switchBtn.textContent = '✦ 切换星图';
  }

  if (slice.subMap) {
    const isExplore = Boolean(slice.subMap.fogEnabled);
    if (eyebrow) {
      eyebrow.textContent = slice.subMap.name || '可知星域';
    }
    if (renameBtn) {
      renameBtn.hidden = false;
    }
    if (fogBadge) {
      if (isExplore) {
        const pct = computeFogDispelPercent(slice.planets.length);
        fogBadge.textContent = `未知暗域 · 暗雾驱散 ${pct}%`;
        fogBadge.hidden = false;
      } else {
        fogBadge.hidden = true;
      }
    }
    const shouldFog = Boolean(isExplore && galaxy.classList.contains('on'));
    fogOverlay.setEnabled(shouldFog, slice.planets.length);
    if (shouldFog) fogOverlay.setLitCount(slice.planets.length);
  } else {
    if (eyebrow) eyebrow.textContent = '可知星域';
    if (renameBtn) renameBtn.hidden = true;
    if (fogBadge) fogBadge.hidden = true;
    fogOverlay.setEnabled(false, 0);
  }

  renderFoldNotice();

  if (!$('subMapModal').hidden) {
    renderSubMapSwitcher();
  }
}

// ---------- 子星图切换器（缩略图 + 所含星系 + 点击进入） ----------
const THUMB_BRANCH_COLORS = ['#72bcff', '#ffd27a', '#7ee6b6', '#d8a4ff', '#ff9b9b', '#7be3f0'];

let thumbnailFrame = 0;
let thumbnailTick = -1;
let thumbnailObserver;
let thumbnailSun;
const thumbnailPainters = new Map();

function drawSubMapThumbnail(canvas, slice) {
  const ctx = canvas.getContext('2d');
  const w = canvas.width, h = canvas.height;
  const subMap = slice.subMap;
  const id = subMap?.id || 'atlas';
  const foggy = subMap?.fogEnabled ?? (subMap?.mode === 'exploration' && !subMap.mainStar);
  const star = subMap?.mainStar;
  const planets = slice.planets;
  const cx = w * .48, cy = h * .56;
  let seed = 2166136261;
  for (const char of id) seed = Math.imul(seed ^ char.charCodeAt(0), 16777619);
  const starSeed = hashStarSeed(star?.id || id);
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  function layer(width, height) {
    const image = document.createElement('canvas');
    image.width = width;
    image.height = height;
    return image;
  }

  // 星空、空态文字和雾团纹理只绘制一次；逐帧复用画布与节点轨道。
  const background = layer(w, h);
  const bg = background.getContext('2d');
  const sky = bg.createRadialGradient(cx, cy, 2, cx, cy, w * .59);
  sky.addColorStop(0, foggy ? '#172333' : '#101a2a');
  sky.addColorStop(1, '#04070e');
  bg.fillStyle = sky;
  bg.fillRect(0, 0, w, h);
  for (let i=0; i<145; i++) {
    const light = random();
    bg.fillStyle = 'rgba(203,220,237,' + (.16 + light * .6) + ')';
    bg.fillRect(w * random(), h * random(), .5 + light, .5 + light);
  }
  const branchColors = new Map();
  const layoutNodes = layoutAtlasPreview(toOriginalGalaxyNodes(slice), id);
  const positions = new Map(layoutNodes.map(node => [node.id, node]));
  const bodies = planets.map((p, i) => {
    const laidOut = positions.get(p.id);
    const pos = laidOut?.pos || p.pos || {x: 90*Math.cos(i*2.4), y: 24*Math.sin(i), z: 90*Math.sin(i*2.4)};
    if (!branchColors.has(p.branchId)) {
      branchColors.set(p.branchId, THUMB_BRANCH_COLORS[branchColors.size % THUMB_BRANCH_COLORS.length]);
    }
    return {...p, pos, atlasOrbitNormal: laidOut?.atlasOrbitNormal, sources: laidOut?.sources, color: branchColors.get(p.branchId)};
  });
  const main = star && positions.get(star.id);
  const nodes = main ? [main, ...bodies] : bodies;
  const sample = createAtlasOrbits(nodes, main, id);
  const center = main ? main.pos : {x:0,y:0,z:0};
  if (!main) for (const body of bodies) {
    center.x += body.pos.x/bodies.length;
    center.y += body.pos.y/bodies.length;
    center.z += body.pos.z/bodies.length;
  }
  let extent = 22;
  for (const body of bodies) {
    extent = Math.max(extent, Math.hypot(body.pos.x-center.x,body.pos.y-center.y,body.pos.z-center.z));
  }
  const point = {};
  function project(body, seconds, output) {
    sample(body, seconds, point);
    const x = point.x-center.x, y = point.y-center.y, z = point.z-center.z;
    output.x = cx + (x*.92 + z*.38) * w*.41 / extent;
    output.y = cy - (y*.76 + x*.247 - z*.60) * h*.37 / extent;
    output.depth = -.289*x + .65*y + .70*z;
  }
  const trails = bodies.map(body => ({
    body, dots: Array.from({length:5}, () => ({})),
    radius: 2.5 + Math.min(1.8, Math.sqrt(Number(body.weight) || 1)*.38),
  }));
  const byId = new Map(trails.map(trail => [trail.body.id, trail]));
  const links = slice.links.map(link => [byId.get(link.from),byId.get(link.to),link.crossBranch])
    .filter(([a,b]) => a && b);

  let fog;
  if (foggy) {
    fog = layer(150, 96);
    const f = fog.getContext('2d');
    for (let i=0; i<22; i++) {
      const x=18+random()*114, y=28+random()*40, r=12+random()*24;
      const haze = f.createRadialGradient(x,y,0,x,y,r);
      haze.addColorStop(0, 'rgba(85,116,147,.24)');
      haze.addColorStop(1, 'rgba(53,75,113,0)');
      f.fillStyle=haze;
      f.fillRect(x-r,y-r,r*2,r*2);
    }
  }
  let empty;
  if (!bodies.length && !main) {
    empty = layer(w,h);
    const g = empty.getContext('2d');
    g.fillStyle = '#c2cedd';
    g.textAlign = 'center';
    g.font = '12px sans-serif';
    g.fillText('暂无星球', w/2, cy);
  }
  const phase = random()*Math.PI*2;
  // 缩略图的太阳使用主舞台同一日面；小半径避免为每张卡片建立大型日珥纹理。
  if (main && !thumbnailSun) thumbnailSun = createStellarRenderer(() => { thumbnailTick = -1; });

  function drawBody(trail) {
    const tip = trail.dots[4];
    ctx.fillStyle = trail.body.color;
    ctx.shadowColor = trail.body.color;
    ctx.shadowBlur = 6;
    ctx.beginPath();
    ctx.arc(tip.x,tip.y,trail.radius,0,Math.PI*2);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.fillStyle = 'rgba(255,249,231,.9)';
    ctx.beginPath();
    ctx.arc(tip.x-.5,tip.y-.5,trail.radius*.48,0,Math.PI*2);
    ctx.fill();
  }
  return seconds => {
    ctx.drawImage(background,0,0);
    for (let step=0; step<5; step++) {
      const t = seconds - (4-step)*.95;
      for (const trail of trails) project(trail.body,t,trail.dots[step]);
    }
    if (fog) {
      const drift = Math.sin(phase+seconds*.25);
      ctx.globalAlpha = Math.max(.25,1-bodies.length*.08);
      ctx.drawImage(fog,-36+15*drift,12,h*1.25,h*.79);
      ctx.drawImage(fog,w*.51-19*drift,cy-42+11*Math.sin(phase+seconds*.18),w*.67,h*.77);
      ctx.globalAlpha = 1;
    }
    for (const [a,b,cross] of links) {
      ctx.strokeStyle = cross ? 'rgba(243,198,127,.23)' : 'rgba(143,187,217,.19)';
      ctx.lineWidth = .7;
      ctx.beginPath();
      ctx.moveTo(a.dots[4].x,a.dots[4].y);
      ctx.lineTo(b.dots[4].x,b.dots[4].y);
      ctx.stroke();
    }
    for (const {dots,body} of trails) {
      ctx.strokeStyle = body.color;
      ctx.lineWidth = 1.25;
      for(let i=1; i<dots.length; i++) {
        ctx.globalAlpha = i*.099;
        ctx.beginPath();
        ctx.moveTo(dots[i-1].x,dots[i-1].y);
        ctx.lineTo(dots[i].x,dots[i].y);
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
    for (const trail of trails) if (!main || trail.dots[4].depth<0) drawBody(trail);
    if (main) {
      ctx.save();
      ctx.translate(cx,cy);
      thumbnailSun(ctx,14,starSeed,seconds);
      ctx.restore();
      for (const trail of trails) if (trail.dots[4].depth>=0) drawBody(trail);
    }
    if (empty) ctx.drawImage(empty,0,0);
  };
}

function stopSubMapPreviews() {
  cancelAnimationFrame(thumbnailFrame);
  thumbnailFrame = 0;
  thumbnailObserver?.disconnect();
  thumbnailPainters.clear();
  thumbnailTick = -1;
}

function animateSubMapPreviews() {
  if ($('subMapModal').hidden || !thumbnailPainters.size) return;
  const seconds = galaxyScene?.getSceneTime?.() ?? 0;
  const tick = Math.floor(seconds*16);
  if (tick !== thumbnailTick) {
    for (const preview of thumbnailPainters.values()) {
      if (preview.visible) preview.paint(seconds);
    }
    thumbnailTick = tick;
  }
  thumbnailFrame = requestAnimationFrame(animateSubMapPreviews);
}

function renderSubMapFoldSection() {
  const sec = $('subMapFoldSection');
  const listEl = $('subMapFoldList');
  if (!sec || !listEl) return;
  const proposals = getActiveFoldProposals();
  if (!proposals.length) {
    sec.hidden = true;
    listEl.innerHTML = '';
    return;
  }
  sec.hidden = false;
  listEl.innerHTML = '';
  for (const prop of proposals) {
    const row = document.createElement('div');
    row.className = 'fold-pair-row';
    row.innerHTML = `
      <div class="fold-pair-info">
        <span class="fold-pair-title">${escapeHtml(prop.baseSubMapName)} ← 并入 ← ${escapeHtml(prop.mergeSubMapName)}</span>
        <span class="fold-pair-meta">共同领域：${escapeHtml(prop.domainLabel)} · ${prop.basePlanetCount} 颗星球为基础，并入 ${prop.mergePlanetCount} 颗星球并重构主星</span>
      </div>
      <button type="button" class="reader-pill-btn accent fold-exec-btn">执行星域折叠 →</button>
    `;
    row.querySelector('.fold-exec-btn')?.addEventListener('click', () => openFoldConfirmModal(prop));
    listEl.appendChild(row);
  }
}

function openFoldConfirmModal(proposal) {
  if (!proposal) return;
  state.pendingFoldProposal = proposal;
  const body = $('foldConfirmBody');
  if (body) {
    body.innerHTML = `
      <div class="fold-confirm-box">
        <div class="fold-compare-grid">
          <div class="fold-sector-card base">
            <span class="explore-kicker">BASE SECTOR · 基础星域</span>
            <h4>${escapeHtml(proposal.baseSubMapName)}</h4>
            <p>${proposal.basePlanetCount} 颗已点亮星球 · 折叠后保留并更新主星</p>
          </div>
          <span class="fold-arrow">←</span>
          <div class="fold-sector-card">
            <span class="explore-kicker">MERGE SECTOR · 并入星域</span>
            <h4>${escapeHtml(proposal.mergeSubMapName)}</h4>
            <p>${proposal.mergePlanetCount} 颗已点亮星球 · 移入基础星域</p>
          </div>
        </div>
        <p class="pstage-desc">共同归属领域：<strong>${escapeHtml(proposal.domainLabel)}</strong>。确认折叠后，两片星域的所有星球与连线将合而为一，主星信息自动更新。</p>
        <div class="fold-confirm-actions">
          <button type="button" class="reader-pill-btn" id="foldCancelBtn">暂不折叠</button>
          <button type="button" class="reader-pill-btn accent" id="foldConfirmBtn">✦ 确认星域折叠</button>
        </div>
      </div>
    `;
    $('foldCancelBtn')?.addEventListener('click', () => {
      state.dismissedFoldIds.add(proposal.id);
      closeFoldConfirmModal();
      renderFoldNotice();
      toast('已暂缓折叠，您随时可在「切换星图」界面再次发起');
    });
    $('foldConfirmBtn')?.addEventListener('click', () => executeSectorFold(proposal));
  }
  $('foldBackdrop').hidden = false;
  $('foldConfirmModal').hidden = false;
}

function closeFoldConfirmModal() {
  $('foldBackdrop').hidden = true;
  $('foldConfirmModal').hidden = true;
}

async function executeSectorFold(proposal) {
  closeFoldConfirmModal();
  closeSubMapModal();
  try {
    const res = await cosmicTransition.run(
      {
        mode: 'fold',
        ...pickCosmicCopy('fold'),
        minDurationMs: 1050,
      },
      async () =>
        api('/api/starmap/fold', {
          method: 'POST',
          body: {
            baseSubMapId: proposal.baseSubMapId,
            mergeSubMapId: proposal.mergeSubMapId,
          },
        }),
    );
    state.starMap = res.starMap;
    pushStarMapToOriginalGalaxy({ resetCamera: true });
    toast(`星域折叠完成！已合入「${res.baseSubMap?.name || ''}」并更新星域主星`);
    const starId = res.baseSubMap?.mainStar?.id;
    if (starId && galaxyScene) {
      setTimeout(() => {
        try {
          galaxyScene.selectNodeById(starId);
        } catch {
          // ignore
        }
      }, 380);
    }
  } catch (err) {
    toast(`星域折叠失败：${err.message}`);
  }
}

function openRenameSubMapModal(subMap) {
  if (!subMap) return;
  state.pendingRenameSubMapId = subMap.id;
  const input = $('renameSubMapInput');
  const ruleBox = $('renameFilterRuleBox');
  if (input) {
    input.value = subMap.name || '';
  }
  if (ruleBox) {
    const domains = Array.isArray(subMap.filterDomains) && subMap.filterDomains.length
      ? subMap.filterDomains.join(' · ')
      : subMap.topic || '按动态语义归类';
    ruleBox.innerHTML = `
      <span class="explore-kicker">BUILT-IN FILTER RULE · 内置筛选原则（不可变）</span>
      <p>${escapeHtml(subMap.filterRule || `自动收纳「${domains}」及相关语义领域的知识星球`)}</p>
    `;
  }
  $('renameBackdrop').hidden = false;
  $('renameSubMapModal').hidden = false;
  setTimeout(() => {
    input?.focus();
    input?.select();
  }, 40);
}

function closeRenameSubMapModal() {
  $('renameBackdrop').hidden = true;
  $('renameSubMapModal').hidden = true;
  state.pendingRenameSubMapId = null;
}

async function submitRenameSubMap(e) {
  e?.preventDefault();
  const subMapId = state.pendingRenameSubMapId;
  const input = $('renameSubMapInput');
  const nextName = String(input?.value || '').trim();
  if (!subMapId || !nextName) {
    toast('请输入有效的星域名称');
    return;
  }
  const btn = $('renameConfirmBtn');
  if (btn) {
    btn.disabled = true;
    btn.textContent = '正在更新星域名称...';
  }
  try {
    const res = await api(`/api/starmap/submaps/${encodeURIComponent(subMapId)}`, {
      method: 'PATCH',
      body: { name: nextName },
    });
    if (res.starMap) {
      state.starMap = res.starMap;
      pushStarMapToOriginalGalaxy({ resetCamera: false });
    }
    closeRenameSubMapModal();
    toast(`星域已更名为「${res.subMap?.name || nextName}」（内置归类规则保持不变）`);
  } catch (err) {
    toast(`更名失败：${err.message}`);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = '✦ 保存星域名称';
    }
  }
}

function openMovePlanetModal(planetMeta) {
  if (!planetMeta?.id) return;
  state.pendingMovePlanet = planetMeta;
  const allSubMaps = Array.isArray(state.starMap?.subMaps) ? state.starMap.subMaps : [];
  const targets = allSubMaps.filter((m) => m.id !== planetMeta.subMapId);

  const titleEl = $('movePlanetTitle');
  if (titleEl) {
    titleEl.textContent = `迁移「${planetMeta.knowledgePoint || '当前星球'}」至其他星域`;
  }

  const body = $('movePlanetBody');
  if (body) {
    if (!targets.length) {
      body.innerHTML = `<p class="pstage-desc">当前仅有这一个星域，暂无可迁入的其他星域。</p>`;
    } else {
      body.innerHTML = '';
      const list = document.createElement('div');
      list.className = 'move-target-list';
      for (const sm of targets) {
        const slice = getScopedSubMapSlice(state.starMap, sm.id);
        const domains = (sm.filterDomains || []).length
          ? sm.filterDomains.join(' · ')
          : slice.galaxies.map((g) => g.name).join(' · ') || sm.topic || '动态星域';
        const isExplore = sm.mode === 'exploration' || Boolean(sm.fogEnabled);
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'move-target-item';
        item.innerHTML = `
          <div class="move-target-info">
            <div class="move-target-head">
              <strong>${escapeHtml(sm.name)}</strong>
              <span class="submap-mode-badge ${isExplore ? 'explore' : 'atlas'}">${isExplore ? '迷雾开拓' : '动态星域'} · ${slice.planets.length} 颗星</span>
            </div>
            <p class="move-target-meta">涵盖领域：${escapeHtml(domains)}</p>
          </div>
          <span class="move-target-go">迁入此域 →</span>
        `;
        item.addEventListener('click', () => executeMovePlanet(planetMeta, sm));
        list.appendChild(item);
      }
      body.appendChild(list);
    }
  }

  $('movePlanetBackdrop').hidden = false;
  $('movePlanetModal').hidden = false;
}

function closeMovePlanetModal() {
  $('movePlanetBackdrop').hidden = true;
  $('movePlanetModal').hidden = true;
  state.pendingMovePlanet = null;
}

async function executeMovePlanet(planetMeta, targetSubMap) {
  closeMovePlanetModal();
  try {
    const res = await cosmicTransition.run(
      {
        mode: 'submap',
        kicker: 'ORBITAL MIGRATION',
        title: `星轨重编 · 迁往「${targetSubMap.name}」…`,
        sub: '星图写入 Agent 正在为该星球规划新星域中的位置与关联星脉',
        minDurationMs: 780,
      },
      async () =>
        api(`/api/starmap/planets/${encodeURIComponent(planetMeta.id)}/move`, {
          method: 'POST',
          body: { targetSubMapId: targetSubMap.id },
        }),
    );
    if (res.starMap) {
      state.starMap = res.starMap;
      pushStarMapToOriginalGalaxy({ resetCamera: true });
    }
    const movedId = res.planet?.id || planetMeta.id;
    const linkCount = Array.isArray(res.addedLinks) ? res.addedLinks.length : 0;
    toast(`已将「${res.planet?.knowledgePoint || planetMeta.knowledgePoint}」迁入「${targetSubMap.name}」（建立 ${linkCount} 条关联）`);
    if (movedId && galaxyScene) {
      setTimeout(() => {
        try {
          galaxyScene.selectNodeById(movedId);
        } catch {
          // ignore
        }
      }, 360);
    }
  } catch (err) {
    toast(`迁移星球失败：${err.message}`);
  }
}

function renderSubMapSwitcher() {
  stopSubMapPreviews();
  renderSubMapFoldSection();
  const grid = $('subMapGrid');
  if (!grid) return;
  const subMaps = Array.isArray(state.starMap?.subMaps) ? state.starMap.subMaps : [];
  const activeId = getActiveSubMap(state.starMap)?.id || null;

  if (!subMaps.length) {
    grid.innerHTML = `
      <div class="explore-loading-box" style="grid-column:1/-1">
        <p>目前还没有生成子星图。请刷新等待同步完成，或点击右上角「+ 开拓新域星图」开启探索。</p>
      </div>
    `;
    return;
  }

  grid.innerHTML = '';
  thumbnailObserver = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const preview = thumbnailPainters.get(entry.target);
      if (preview) preview.visible = entry.isIntersecting;
    }
    thumbnailTick = -1;
  });
  let idx = 0;
  for (const sm of subMaps) {
    idx += 1;
    const slice = getScopedSubMapSlice(state.starMap, sm.id);
    const isActive = sm.id === activeId;
    const isExplore = sm.mode === 'exploration' || Boolean(sm.fogEnabled);
    const pct = isExplore ? computeFogDispelPercent(slice.planets.length) : null;
    const code = `${isExplore ? 'FRONTIER' : 'SECTOR'} ${String(idx).padStart(2, '0')}`;

    const card = document.createElement('div');
    card.setAttribute('role', 'button');
    card.tabIndex = 0;
    card.className = `submap-card${isActive ? ' active' : ''}${isExplore ? ' exploration' : ''}`;

    const galaxiesHtml = slice.galaxies.length
      ? slice.galaxies
          .map((g) => `<span class="submap-galaxy-chip">${escapeHtml(g.name)}</span>`)
          .join('')
      : `<span class="submap-galaxy-chip">${escapeHtml(sm.topic || '待探索领域')}</span>`;

    card.innerHTML = `
      <div class="submap-thumb-wrap">
        <canvas class="submap-thumb" width="320" height="168"></canvas>
        <div class="submap-thumb-badges">
          <span class="submap-mode-badge ${isExplore ? 'explore' : 'atlas'}">${isExplore ? `迷雾开拓 · 驱散 ${pct}%` : '动态星域'}</span>
          ${isActive ? '<span class="submap-active-badge">当前所在</span>' : ''}
        </div>
        <button type="button" class="submap-rename-btn" title="自定义星域名称">✎ 改名</button>
      </div>
      <div class="submap-card-body">
        <span class="submap-sector-code">${code}</span>
        <div class="submap-card-head">
          <h3 class="submap-card-title">${escapeHtml(sm.name)}</h3>
          <span class="submap-card-count">${slice.planets.length} 颗星球</span>
        </div>
        <p class="submap-card-desc">${escapeHtml(sm.description || '')}</p>
        <div class="submap-galaxies-row">
          <span class="submap-galaxies-label">所含星系：</span>
          <div class="submap-galaxies-chips">${galaxiesHtml}</div>
        </div>
      </div>
    `;

    const thumbCanvas = card.querySelector('.submap-thumb');
    const paint = drawSubMapThumbnail(thumbCanvas, slice);
    thumbnailPainters.set(thumbCanvas, {paint, visible:true});
    thumbnailObserver.observe(thumbCanvas);

    card.querySelector('.submap-rename-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      openRenameSubMapModal(sm);
    });
    card.addEventListener('click', () => switchToSubMap(sm.id));
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        switchToSubMap(sm.id);
      }
    });
    grid.appendChild(card);
  }
  animateSubMapPreviews();
}

function openSubMapModal() {
  $('subMapBackdrop').hidden = false;
  $('subMapModal').hidden = false;
  renderSubMapSwitcher();
}

function closeSubMapModal() {
  stopSubMapPreviews();
  $('subMapBackdrop').hidden = true;
  $('subMapModal').hidden = true;
}

async function switchToSubMap(subMapId) {
  const targetMeta = (state.starMap?.subMaps || []).find((m) => m.id === subMapId);
  const isExplore = Boolean(targetMeta?.fogEnabled);
  closeSubMapModal();
  closeStoryNoticeModal?.();
  if (typeof story !== 'undefined' && story.active) storyClose();
  try {
    const updated = await cosmicTransition.run(
      {
        mode: isExplore ? 'frontier' : 'submap',
        ...pickCosmicCopy(isExplore ? 'frontier' : 'submap'),
        minDurationMs: 680,
      },
      async ({ setStatus }) => {
        const res = await api('/api/starmap/switch', {
          method: 'POST',
          body: { subMapId },
        });
        state.starMap = res;
        pushStarMapToOriginalGalaxy({ resetCamera: true });
        await galaxyScene?.warmup?.({
          onProgress: (text) => setStatus(text),
        });
        return res;
      },
    );
    const active = getActiveSubMap(updated);
    if (active) {
      toast(`已抵达「${active.name}」`);
    }
  } catch (err) {
    toast(`切换星图失败：${err.message}`);
  }
}

// ---------- 星球探索 · 开拓（主动发起：热点话题+换一批 / 自定义主题 + 同步发现新领域提示） ----------
function renderFrontierSuggestionBanner() {
  const banner = $('frontierSuggestBanner');
  const textEl = $('frontierSuggestText');
  if (!banner || !textEl) return;
  const list = Array.isArray(state.frontierSuggestions) ? state.frontierSuggestions : [];
  if (!list.length) {
    banner.hidden = true;
    return;
  }
  const top = list[0];
  const details = $('frontierSuggestDetails');
  if (details.dataset.domain !== top.domain) details.open = false;
  details.dataset.domain = top.domain;
  $('frontierSuggestDomain').textContent = top.domain || '待探索领域';
  const srcTitle = top.sourceRecord?.title || top.knowledgePoint;
  const extra = list.length > 1 ? `（另有 ${list.length - 1} 个新领域待开拓）` : '';
  textEl.textContent = `最新同步中出现了全新领域「${top.domain}」（源自《${srcTitle}》）${extra}，是否以该记录为源数据开启迷雾星图？`;
  banner.hidden = false;
}

function setFrontierTab(tab) {
  state.frontierTab = tab === 'custom' ? 'custom' : 'hot';
  document.querySelectorAll('[data-ftab]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.ftab === state.frontierTab);
  });
  $('frontierPaneHot')?.classList.toggle('active', state.frontierTab === 'hot');
  $('frontierPaneCustom')?.classList.toggle('active', state.frontierTab === 'custom');
  const nextBtn = $('frontierNextBatchBtn');
  if (nextBtn) nextBtn.hidden = state.frontierTab !== 'hot';
}

async function openFrontierModal({ tab = 'hot' } = {}) {
  closeSubMapModal();
  setFrontierTab(tab);
  if (state.frontierTab === 'hot' && !state.frontierHotTopics) {
    await loadFrontierHotTopics({ nextBatch: false, openModalAfter: true });
    return;
  }
  $('frontierBackdrop').hidden = false;
  $('frontierModal').hidden = false;
  if (state.frontierTab === 'custom') {
    setTimeout(() => $('frontierCustomInput')?.focus(), 40);
  }
}

function closeFrontierModal() {
  $('frontierBackdrop').hidden = true;
  $('frontierModal').hidden = true;
}

async function loadFrontierHotTopics({ nextBatch = false, openModalAfter = false } = {}) {
  const pane = $('frontierPaneHot');
  const refreshBtn = $('frontierNextBatchBtn');
  if (!pane) return;

  if (refreshBtn) refreshBtn.disabled = true;

  try {
    const res = await cosmicTransition.run(
      {
        mode: 'frontier',
        ...pickCosmicCopy('frontier'),
        minDurationMs: 720,
      },
      async () =>
        api('/api/exploration/frontier/hot-topics', {
          method: 'POST',
          body: {
            batchIndex: state.frontierBatchIndex,
            excludeTitles: nextBatch ? state.frontierSeenTitles.slice(-16) : [],
          },
        }),
    );

    state.frontierBatchIndex = res.nextBatchIndex ?? (state.frontierBatchIndex + 1);
    state.frontierHotTopics = res.topics || [];
    for (const t of state.frontierHotTopics) {
      if (t.title && !state.frontierSeenTitles.includes(t.title)) {
        state.frontierSeenTitles.push(t.title);
      }
    }
    renderFrontierHotTopics(state.frontierHotTopics);
    if (openModalAfter) {
      $('frontierBackdrop').hidden = false;
      $('frontierModal').hidden = false;
    }
  } catch (err) {
    pane.innerHTML = `
      <div class="explore-error-box">
        <p>${escapeHtml(err.message)}</p>
        <button type="button" class="reader-pill-btn accent" id="frontierHotRetry">重试检索热点知识话题</button>
      </div>
    `;
    $('frontierHotRetry')?.addEventListener('click', () => loadFrontierHotTopics({ nextBatch: false }));
    if (openModalAfter) {
      $('frontierBackdrop').hidden = false;
      $('frontierModal').hidden = false;
    }
  } finally {
    if (refreshBtn) refreshBtn.disabled = false;
  }
}

function renderFrontierHotTopics(topics) {
  const pane = $('frontierPaneHot');
  if (!pane) return;
  if (!topics || !topics.length) {
    pane.innerHTML = '<div class="explore-error-box"><p>暂未找到新的知识热点话题，请点击右上角「换一批」或切换到自定义主题输入。</p></div>';
    return;
  }

  const grid = document.createElement('div');
  grid.className = 'frontier-hot-grid';

  let tIdx = 0;
  for (const t of topics) {
    tIdx += 1;
    const rep = t.representative || {};
    const card = document.createElement('article');
    card.className = 'warp-card frontier-topic-card';
    card.innerHTML = `
      <div class="warp-card-top">
        <span><span class="warp-order-index">0${tIdx}</span><span class="warp-angle-badge">${escapeHtml(t.domain || '知识前沿')}</span></span>
        <span class="warp-metrics">${escapeHtml(formatMetrics(rep))}</span>
      </div>
      <h3 class="warp-card-title">${escapeHtml(t.title)}</h3>
      <div class="warp-block gain">
        <span class="warp-block-label">知识启发价值</span>
        <p class="warp-block-text">${escapeHtml(t.inspirationNote || '')}</p>
      </div>
      <div class="warp-block">
        <span class="warp-block-label">代表性源数据帖子</span>
        <p class="warp-block-text">${escapeHtml(rep.title || '')}</p>
      </div>
      <button type="button" class="node-card-collapse warp-select-btn">以此话题开启迷雾星图 →</button>
    `;
    const btn = card.querySelector('.warp-select-btn');
    btn.addEventListener('click', () => startFrontierHotTopic(t, btn));
    grid.appendChild(card);
  }

  pane.innerHTML = '';
  pane.appendChild(grid);
}

async function enterNewlyCreatedFrontier(result) {
  if (result?.starMap) {
    state.starMap = result.starMap;
  } else {
    state.starMap = await api('/api/starmap');
  }
  closeFrontierModal();
  closeSubMapModal();
  closeStoryNoticeModal?.();
  if (typeof story !== 'undefined' && story.active) storyClose();

  if (!galaxy.classList.contains('on')) {
    openGalaxy({ skipBlackHole: true });
  } else {
    pushStarMapToOriginalGalaxy({ resetCamera: true });
  }

  const seed = result?.seedPlanet;
  toast(`已进入「${result?.subMap?.name || '开拓迷雾星图'}」：第一颗种子星球已点亮，点击它发起「跃迁」可继续驱散迷雾！`);
  if (seed?.id && galaxyScene) {
    setTimeout(() => {
      try {
        galaxyScene.selectNodeById(seed.id);
      } catch {
        // ignore
      }
    }, 320);
  }
}

async function startFrontierHotTopic(topic, btn) {
  if (btn) btn.disabled = true;
  closeFrontierModal();
  try {
    await pioneerController.launch(
      { sourceMode: 'frontier', route: 'hot_topic', topicId: topic.topicId },
      pickCosmicCopy('frontier'),
    );
  } catch (err) {
    toast(`开启拓星引导失败：${err.message}`);
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function startFrontierCustomTopic(customTopic) {
  const submitBtn = $('frontierCustomSubmit');
  if (submitBtn) submitBtn.disabled = true;
  closeFrontierModal();
  try {
    await pioneerController.launch(
      { sourceMode: 'frontier', route: 'custom_topic', customTopic },
      pickCosmicCopy('frontier'),
    );
    $('frontierCustomForm')?.reset();
  } catch (err) {
    toast(`开启拓星引导失败：${err.message}`);
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
}

async function acceptTopFrontierSuggestion() {
  const top = state.frontierSuggestions[0];
  if (!top) return;
  const btn = $('frontierSuggestAccept');
  if (btn) btn.disabled = true;
  try {
    await pioneerController.launch(
      { sourceMode: 'frontier', route: 'suggestion', suggestionId: top.suggestionId },
      pickCosmicCopy('frontier'),
    );
  } catch (err) {
    toast(`启动拓星引导失败：${err.message}`);
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function dismissTopFrontierSuggestion() {
  const top = state.frontierSuggestions[0];
  if (!top) return;
  try {
    const res = await api('/api/exploration/frontier/dismiss-suggestion', {
      method: 'POST',
      body: { suggestionId: top.suggestionId },
    });
    state.frontierSuggestions = res.suggestions || [];
    renderFrontierSuggestionBanner();
  } catch {
    state.frontierSuggestions = state.frontierSuggestions.slice(1);
    renderFrontierSuggestionBanner();
  }
}

// ---------- 原版浅色新拟态 / 深色液态玻璃圆形裁切主题切换 ----------
function syncChrome() {
  const dark = root.dataset.theme === 'dark';
  toggle.setAttribute('aria-pressed', String(dark));
  toggle.setAttribute('aria-label', dark ? '切换到白天模式' : '切换到夜间模式');
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', dark ? '#07080f' : '#e9edf2');
}

function applyTheme(theme) {
  root.dataset.theme = theme;
  try {
    localStorage.setItem('quotation-theme', theme);
  } catch {
    // ignore
  }
  syncChrome();
}

toggle.addEventListener('click', () => {
  if (switching) return;
  const next = root.dataset.theme === 'dark' ? 'light' : 'dark';
  if (reduceMotion.matches || !document.startViewTransition) {
    applyTheme(next);
    return;
  }
  const rect = toggle.getBoundingClientRect();
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  const radius = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
  switching = true;
  let transition;
  try {
    transition = document.startViewTransition(() => applyTheme(next));
  } catch {
    switching = false;
    applyTheme(next);
    return;
  }
  transition.ready
    .then(() => {
      root.animate(
        { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
        { duration: 900, easing: 'cubic-bezier(.22,1,.36,1)', pseudoElement: '::view-transition-new(root)' },
      );
    })
    .catch(() => {});
  transition.finished.then(
    () => { switching = false; },
    () => { switching = false; },
  );
});

syncChrome();

// ---------- 说明弹层 ----------
function setAbout(open) {
  about.hidden = !open;
  aboutBtn.setAttribute('aria-expanded', String(open));
}
aboutBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  setAbout(about.hidden);
});
document.addEventListener('click', (e) => {
  if (!about.hidden && !about.contains(e.target)) setAbout(false);
});

// ---------- 原版黑洞坍缩转场 -> 原版 Mind Galaxy ----------
function setPageInert(on) {
  for (const el of pageChrome) el.inert = on;
}

function beginGalaxyReveal({ noClip = false, autoStart = true } = {}) {
  setPageInert(true);
  galaxy.setAttribute('aria-hidden', 'false');
  galaxy.classList.remove('closing');
  galaxy.classList.toggle('no-clip', Boolean(noClip));
  void galaxy.offsetWidth;
  galaxy.classList.add('on');
  pushStarMapToOriginalGalaxy();
  if (autoStart) {
    ensureGalaxy().start();
  }
  galaxyBack.focus({ preventScroll: true });
}

let galaxyAssetsPrefetched = false;
function scheduleIdleGalaxyAssetPrefetch() {
  if (galaxyAssetsPrefetched) return;
  galaxyAssetsPrefetched = true;
  const run = () => {
    const urls = [
      new URL('./assets/milky-way.webp', import.meta.url).href,
      new URL('./assets/solar-photosphere.webp?v=2', import.meta.url).href,
      new URL('./assets/solar-aia-304.webp?v=2', import.meta.url).href,
    ];
    for (const url of urls) {
      fetch(url, { priority: 'low' }).catch(() => {});
    }
  };
  if (typeof requestIdleCallback === 'function') {
    requestIdleCallback(run, { timeout: 2500 });
  } else {
    setTimeout(run, 1200);
  }
}

function cleanupBlackHole() {
  for (const id of bhTimers) clearTimeout(id);
  bhTimers = [];
  for (const anim of bhAnimations) {
    try {
      anim.cancel();
    } catch {
      // ignore
    }
  }
  bhAnimations = [];
  bhActive = false;
  body.classList.remove('bh-active');
  blackHole.classList.remove('on', 'vanish');
  if (!galaxy.classList.contains('on')) setPageInert(false);
}

function playBlackHole(cx, cy) {
  bhActive = true;
  setPageInert(true);
  root.style.setProperty('--bhx', `${cx}px`);
  root.style.setProperty('--bhy', `${cy}px`);

  body.classList.add('bh-active');
  blackHole.classList.remove('vanish');
  blackHole.classList.add('on');

  const targets = [
    document.querySelector('.topbar-left'),
    document.querySelector('.topbar-right'),
    document.querySelector('.galaxy-label'),
    document.querySelector('.stage-label'),
    document.querySelector('.intro'),
    document.querySelector('.foot'),
    document.querySelector('.orbit'),
  ].filter(Boolean);

  const planetAnim = planet.animate(
    [
      { transform: 'scale(1)', filter: 'brightness(1)', opacity: 1 },
      { transform: 'scale(.86)', filter: 'brightness(.75)', opacity: 1, offset: 0.3 },
      { transform: 'scale(.03)', filter: 'brightness(.2) blur(3px)', opacity: 0.9 },
    ],
    { duration: 780, easing: 'cubic-bezier(.5,0,.9,.35)', fill: 'forwards' },
  );
  bhAnimations.push(planetAnim);

  targets.forEach((el, i) => {
    const rect = el.getBoundingClientRect();
    if (!rect.width && !rect.height) return;
    const ex = rect.left + rect.width / 2;
    const ey = rect.top + rect.height / 2;
    const dx = cx - ex;
    const dy = cy - ey;
    const angle = (i % 2 ? 1 : -1) * (120 + i * 42);
    const anim = el.animate(
      [
        { translate: '0 0', rotate: '0deg', scale: '1', opacity: 1, filter: 'blur(0)' },
        {
          translate: `${dx * 0.6}px ${dy * 0.6}px`,
          rotate: `${angle * 0.55}deg`,
          scale: '.55',
          opacity: 0.65,
          filter: 'blur(1px)',
          offset: 0.6,
        },
        {
          translate: `${dx}px ${dy}px`,
          rotate: `${angle}deg`,
          scale: '.04',
          opacity: 0,
          filter: 'blur(4px)',
        },
      ],
      { duration: 850, delay: i * 35, easing: 'cubic-bezier(.45,0,.9,.4)', fill: 'forwards' },
    );
    bhAnimations.push(anim);
  });

  bhTimers.push(
    setTimeout(() => {
      if (!bhActive) return;
      beginGalaxyReveal();
      blackHole.classList.remove('on');
      blackHole.classList.add('vanish');
    }, 1000),
  );

  bhTimers.push(
    setTimeout(() => {
      body.classList.remove('bh-active');
    }, 1600),
  );
}

function handleLoggedOutState({ notify = true } = {}) {
  state.authenticated = false;
  state.activeAccount = null;
  state.starMap = { activeSubMapId: null, subMaps: [], galaxies: [], planets: [], links: [] };
  state.frontierSuggestions = [];
  provenanceChat?.abort?.();
  selectionPopover?.hide?.();
  pioneerController?.close?.();
  closeRenameSubMapModal?.();
  closeMovePlanetModal?.();
  closeFoldConfirmModal?.();
  closeReaderModal?.();
  closeWarpModal?.();
  closeFrontierModal?.();
  closeSubMapModal?.();
  closeStoryNoticeModal?.();
  if (typeof story !== 'undefined' && story.active) storyClose();
  chatStore.clearAll();
  if (galaxy.classList.contains('on') || bhActive) {
    closeGalaxy();
  }
  if (location.hash === '#galaxy' || location.hash === '#frontier' || location.hash.startsWith('#pioneer-suggestion=')) {
    history.replaceState(null, '', '/');
  }
  pushStarMapToOriginalGalaxy();
  renderFrontierSuggestionBanner();
  if (notify) {
    toast('当前账号已退出登录，请重新登录');
  }
  showAuthGate();
}

let introRaf = 0;
let introRunning = false;
function introStopCanvas() {
  introRunning = false;
  if (introRaf) { cancelAnimationFrame(introRaf); introRaf = 0; }
}
function introStartCanvas() {
  const canvas = $('introCanvas');
  if (!canvas || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const width = innerWidth; const height = innerHeight;
  canvas.width = Math.round(width * dpr); canvas.height = Math.round(height * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const stars = Array.from({ length: 260 }, () => ({
    a: Math.random() * Math.PI * 2,
    r: 60 + Math.pow(Math.random(), 0.7) * Math.min(width, height) * 0.55,
    size: 0.6 + Math.random() * 2.2,
    warm: Math.random() < 0.42,
    speed: 0.06 + Math.random() * 0.16,
    wobble: Math.random() * Math.PI * 2,
  }));
  const trails = Array.from({ length: 4 }, () => ({
    a: Math.random() * Math.PI * 2,
    r: 150 + Math.random() * 380,
    phase: Math.random() * 6,
  }));
  const start = performance.now();
  const cx = width * 0.5; const cy = height * 0.48;
  introRunning = true;
  const frame = (now) => {
    if (!introRunning) return;
    const t = (now - start) / 1000;
    ctx.clearRect(0, 0, width, height);
    // core light
    const core = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.min(width, height) * 0.42);
    core.addColorStop(0, 'rgba(255,236,196,.20)');
    core.addColorStop(0.22, 'rgba(255,206,132,.08)');
    core.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = core; ctx.fillRect(0, 0, width, height);
    // orbiting stars
    for (const star of stars) {
      const angle = star.a + t * star.speed;
      const pull = t < 1.05
        ? 1 - 0.92 * Math.pow(Math.min(1, t / 1.05), 2)
        : 0.08 + 0.92 * Math.min(1, (t - 1.05) / 2.2);
      const r = star.r * pull * (1 + 0.018 * Math.sin(t * 0.7 + star.wobble));
      const x = cx + Math.cos(angle) * r;
      const y = cy + Math.sin(angle) * r * 0.52;
      const alpha = 0.25 + 0.65 * (0.5 + 0.5 * Math.sin(t * 1.2 + star.wobble));
      ctx.beginPath();
      ctx.fillStyle = star.warm ? `rgba(255,214,150,${alpha})` : `rgba(210,228,255,${alpha * 0.8})`;
      ctx.arc(x, y, star.size, 0, Math.PI * 2); ctx.fill();
    }
    // constellation lines between brightest ring stars
    if (t > 0.9 && t < 3.8) {
      const visible = stars.slice(0, 9).map((star) => {
        const angle = star.a + t * star.speed;
        const pull = t < 1.05 ? 1 - 0.92 * Math.pow(Math.min(1, t / 1.05), 2) : 0.08 + 0.92 * Math.min(1, (t - 1.05) / 2.2);
        const r = star.r * pull * (1 + 0.018 * Math.sin(t * 0.7 + star.wobble));
        return { x: cx + Math.cos(angle) * r, y: cy + Math.sin(angle) * r * 0.52 };
      });
      const fade = Math.min(1, (t - 0.9) * 1.6) * Math.min(1, (3.8 - t));
      ctx.strokeStyle = `rgba(255,210,122,${0.18 * fade})`;
      ctx.lineWidth = 1;
      for (let i = 0; i < visible.length; i += 1) {
        const a = visible[i]; const b = visible[(i + 3) % visible.length];
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      }
    }
    // slow shooting trails
    for (const trail of trails) {
      const a = trail.a + t * 0.05;
      const x = cx + Math.cos(a) * trail.r;
      const y = cy + Math.sin(a) * trail.r * 0.52;
      ctx.strokeStyle = 'rgba(255,232,178,.16)';
      ctx.beginPath(); ctx.moveTo(x, y);
      ctx.lineTo(x - Math.cos(a) * 46, y - Math.sin(a) * 24);
      ctx.stroke();
    }
    introRaf = requestAnimationFrame(frame);
  };
  introRaf = requestAnimationFrame(frame);
}
function playIntroIfNeeded() {
  const force = new URLSearchParams(location.search).get('intro') === '1';
  let seen = false;
  try { seen = sessionStorage.getItem('star_atlas_intro_seen') === '1'; } catch { /* ignore */ }
  if (seen && !force) return Promise.resolve();
  const film = $('introFilm');
  if (!film) return Promise.resolve();
  introStartCanvas();
  return new Promise((resolve) => {
    film.hidden = false;
    requestAnimationFrame(() => film.classList.add('on'));
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      introStopCanvas();
      clearTimeout(timer);
      film.classList.remove('on');
      setTimeout(() => {
        film.hidden = true;
        try { sessionStorage.setItem('star_atlas_intro_seen', '1'); } catch { /* ignore */ }
        resolve();
      }, 700);
    };
    const timer = setTimeout(finish, 5600);
    $('introSkip')?.addEventListener('click', finish, { once: true });
  });
}
const authUI = {
  polling: null,
  busy: false,
  verifyMode: false,
  resendTimer: null,
  resendRemaining: 0,
};
const apiGateUI = { open: false, busy: false, resolver: null };

function isLoopbackApiUrl(raw) {
  return /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/i.test(String(raw || '').trim());
}

function isApiConfigComplete(cfg) {
  const baseURL = String(cfg?.baseURL || '').trim();
  const modelName = String(cfg?.modelName || '').trim();
  if (!baseURL || !modelName) return false;
  return Boolean(cfg?.apiKeyConfigured) || isLoopbackApiUrl(baseURL);
}

async function fetchApiConfigSafe() {
  try {
    return await api('/api/settings');
  } catch {
    return null;
  }
}

function apiGateSetStatus(message, tone = '') {
  const node = $('apiGateStatus');
  if (!node) return;
  node.textContent = message || '';
  node.className = `api-gate-status${tone ? ` ${tone}` : ''}`;
}

function apiGateSetBusy(busy) {
  apiGateUI.busy = Boolean(busy);
  const submitBtn = $('apiGateSubmitBtn');
  const testBtn = $('apiGateTestBtn');
  if (submitBtn) submitBtn.disabled = apiGateUI.busy;
  if (testBtn) testBtn.disabled = apiGateUI.busy;
}

function closeApiGateModal(resolvedValue = true) {
  apiGateUI.open = false;
  const backdrop = $('apiGateBackdrop');
  const modal = $('apiGateModal');
  if (backdrop) backdrop.hidden = true;
  if (modal) modal.hidden = true;
  const resolver = apiGateUI.resolver;
  apiGateUI.resolver = null;
  if (typeof resolver === 'function') resolver(resolvedValue);
}

async function ensureApiConfiguredBeforeContinue({ account = null, subtitle = '' } = {}) {
  const current = await fetchApiConfigSafe();
  if (isApiConfigComplete(current)) return true;

  const backdrop = $('apiGateBackdrop');
  const modal = $('apiGateModal');
  if (!modal || !backdrop) return true;

  const subEl = $('apiGateSub');
  if (subEl) {
    subEl.textContent = subtitle || (
      account?.nickname
        ? `欢迎，${account.nickname}。首次进入需先配置大模型 API，系统将使用云端模型生成你的星图与星史；后续也可随时在顶部「状态」页修改。`
        : '登录后需先完成大模型 API 配置，以便用云端模型提炼知识星图、生成星史与启用伴读。后续也可随时在顶部「状态」页修改。'
    );
  }
  if ($('apiGateBaseUrl')) $('apiGateBaseUrl').value = current?.baseURL || '';
  if ($('apiGateModel')) $('apiGateModel').value = current?.modelName || '';
  if ($('apiGateKey')) {
    $('apiGateKey').value = '';
    $('apiGateKey').placeholder = current?.apiKeyConfigured
      ? '已保存（留空保持不变）'
      : '请输入大模型 API Key（本地服务可留空）';
  }
  if ($('apiGateZhihuSecret')) {
    $('apiGateZhihuSecret').value = '';
    $('apiGateZhihuSecret').placeholder = current?.zhihuAccessSecretConfigured
      ? '已保存（留空保持不变）'
      : '可选：配置后优先走知乎官方搜索接口';
  }
  apiGateSetStatus('');
  apiGateSetBusy(false);

  backdrop.hidden = false;
  modal.hidden = false;
  apiGateUI.open = true;
  requestAnimationFrame(() => {
    const focusTarget = !$('apiGateBaseUrl')?.value
      ? $('apiGateBaseUrl')
      : (!$('apiGateModel')?.value ? $('apiGateModel') : $('apiGateKey'));
    focusTarget?.focus?.();
  });

  return new Promise((resolve) => {
    apiGateUI.resolver = resolve;
  });
}

function bindApiGate() {
  const form = $('apiGateForm');
  const testBtn = $('apiGateTestBtn');
  form?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (apiGateUI.busy) return;
    const baseURL = String($('apiGateBaseUrl')?.value || '').trim();
    const modelName = String($('apiGateModel')?.value || '').trim();
    const apiKey = String($('apiGateKey')?.value || '').trim();
    const zhihuAccessSecret = String($('apiGateZhihuSecret')?.value || '').trim();

    if (!baseURL || !modelName) {
      apiGateSetStatus('请填写 API Base URL 与模型名称（Model）。', 'error');
      return;
    }
    try {
      const parsed = new URL(baseURL);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        apiGateSetStatus('API Base URL 仅支持 http:// 或 https:// 协议。', 'error');
        return;
      }
    } catch {
      apiGateSetStatus('API Base URL 格式无效，请填写完整地址（例如 https://api.deepseek.com/v1）。', 'error');
      return;
    }

    const existing = await fetchApiConfigSafe();
    if (!apiKey && !existing?.apiKeyConfigured && !isLoopbackApiUrl(baseURL)) {
      apiGateSetStatus('云端大模型接口需要填写 API Key 后才能继续。', 'error');
      $('apiGateKey')?.focus?.();
      return;
    }

    apiGateSetBusy(true);
    apiGateSetStatus('正在保存大模型 API 配置…');
    try {
      const saved = await api('/api/settings', {
        method: 'POST',
        body: { baseURL, modelName, apiKey, zhihuAccessSecret },
      });
      if (!isApiConfigComplete(saved)) {
        apiGateSetStatus('配置未完整生效，请核对 Base URL、模型名称与 API Key。', 'error');
        return;
      }
      apiGateSetStatus('配置已保存，正在进入下一步…', 'ok');
      toast(`大模型 API 已配置（${saved.modelName}），正在继续…`);
      closeApiGateModal(true);
    } catch (error) {
      apiGateSetStatus(`保存失败：${authHumanError(error)}`, 'error');
    } finally {
      apiGateSetBusy(false);
    }
  });

  testBtn?.addEventListener('click', async () => {
    if (apiGateUI.busy) return;
    const baseURL = String($('apiGateBaseUrl')?.value || '').trim();
    const modelName = String($('apiGateModel')?.value || '').trim();
    const apiKey = String($('apiGateKey')?.value || '').trim();
    if (!baseURL || !modelName) {
      apiGateSetStatus('请先填写 API Base URL 与模型名称再测试连通性。', 'error');
      return;
    }
    apiGateSetBusy(true);
    apiGateSetStatus('正在检测大模型连通性…');
    try {
      const res = await api('/api/settings/test', {
        method: 'POST',
        body: { baseURL, modelName, apiKey },
      });
      apiGateSetStatus(`✓ 连通正常（${res.modelName || modelName}，耗时 ${res.elapsedMs || 0}ms），可点击「保存并继续」。`, 'ok');
    } catch (error) {
      apiGateSetStatus(`连通检测失败：${authHumanError(error)}`, 'error');
    } finally {
      apiGateSetBusy(false);
    }
  });

  // 若用户在顶部「状态」页完成了 API 配置再切回知识星图标签，自动解除弹窗并继续流程
  const recheckIfOpen = async () => {
    if (!apiGateUI.open || apiGateUI.busy) return;
    const cfg = await fetchApiConfigSafe();
    if (isApiConfigComplete(cfg)) {
      toast(`检测到 API 配置已就绪（${cfg.modelName}），正在继续…`);
      closeApiGateModal(true);
    }
  };
  window.addEventListener('focus', () => { void recheckIfOpen(); });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void recheckIfOpen();
  });
}

function authSetStatus(message, tone = '') {
  const node = $('authStatus');
  if (!node) return;
  node.textContent = message || '';
  node.className = `auth-status${tone ? ` ${tone}` : ''}`;
}
function authSetBusy(busy) {
  authUI.busy = Boolean(busy);
  const qrBtn = $('authQrStart');
  const submit = $('authPanePassword')?.querySelector('button[type="submit"]');
  if (qrBtn) qrBtn.disabled = busy;
  if (submit) submit.disabled = busy;
}
function authRenderQr(url) {
  const box = $('authQrBox');
  if (!box) return;
  if (!url) { box.innerHTML = '<span>二维码加载失败，请点击下方按钮重试。</span>'; return; }
  box.innerHTML = `<img src="${url}" alt="知乎登录二维码"><span>请用知乎 App 扫码，并在手机上确认登录</span>`;
}
async function authCheckOAuth() {
  const btn = $('authOAuth');
  if (!btn) return;
  try {
    const status = await api('/auth/zhihu/status');
    btn.hidden = !status?.configured;
    btn.dataset.configured = status?.configured ? '1' : '0';
    if (status?.configured) btn.textContent = '使用知乎官方授权登录';
  } catch {
    btn.hidden = true;
  }
}
function showAuthGate() {
  const gate = $('authGate');
  if (!gate) return;
  gate.hidden = false;
  document.body.classList.add('auth-locked');
  authSetStatus('');
  void authCheckOAuth();
}
function hideAuthGate() {
  authExitVerifyMode();
  const gate = $('authGate');
  if (gate) gate.hidden = true;
  document.body.classList.remove('auth-locked');
}
function stopAuthPolling() {
  if (authUI.polling) { clearInterval(authUI.polling); authUI.polling = null; }
}
function authHumanError(error, fallback = '操作失败，请稍后重试。') {
  let text = String(error?.message || error || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text) return fallback;
  if (/Failed to fetch|NetworkError|fetch failed|ECONNREFUSED/i.test(text)) return '无法连接本地服务，请确认服务已启动。';
  if (/timeout|timed out|超时/i.test(text)) return '请求超时，请重试或改用扫码登录。';
  if (/验证码|短信|captcha|verify|verification/i.test(text)) return '知乎要求验证码或短信验证，请改用扫码登录。';
  if (/browser|浏览器|Edge|Chrome/i.test(text)) return '无法启动本机浏览器，请检查 Edge/Chrome 是否安装。';
  if (/401|unauthorized|未登录|登录态/i.test(text)) return '登录状态未建立，请重新登录。';
  if (/^[\[{]/.test(text) || /at\s+\S+\s+\(/.test(text) || text.length > 160) return fallback;
  return text.slice(0, 140);
}
async function authDemoLogin() {
  if (authUI.busy) return;
  stopAuthPolling();
  authSetBusy(true);
  authSetStatus('正在检查大模型 API 配置…');
  try {
    const apiOk = await ensureApiConfiguredBeforeContinue({
      subtitle: '首次进入前请先配置大模型 API，配置提交后将立即载入演示数据并生成星图；后续可在顶部「状态」页修改。',
    });
    if (!apiOk) return;
    authSetStatus('正在载入演示数据…');
    await api('/api/collection/sync-demo', { method: 'POST' });
    authSetStatus('演示数据已载入，正在生成星图…');
    for (let i = 0; i < 30; i += 1) {
      const status = await api('/api/status');
      if (Number(status?.counts?.starMapPlanets) > 0) break;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    await refreshStarMap();
    updateAuthChrome();
    authSetStatus('演示账号已登录。', 'ok');
    hideAuthGate();
    toast('已进入临时体验，演示星图已生成。点击封面星球进入。');
  } catch (error) {
    authSetStatus(`临时体验失败：${authHumanError(error)}`, 'error');
  } finally {
    authSetBusy(false);
  }
}
async function authAfterLogin(account) {
  stopAuthPolling();
  authSetBusy(true);
  authSetStatus(`已登录${account?.nickname ? `（${account.nickname}）` : ''}，正在检查大模型 API 配置…`, 'ok');
  try {
    const apiOk = await ensureApiConfiguredBeforeContinue({ account });
    if (!apiOk) return;
    authSetStatus(`API 已就绪，正在同步${account?.nickname ? ` ${account.nickname} 的` : ''}浏览记录…`, 'ok');
    await api('/api/collection/sync', { method: 'POST' });
    authSetStatus('同步完成，正在生成画像与星图…');
    for (let i = 0; i < 30; i += 1) {
      const status = await api('/api/status');
      if (Number(status?.counts?.starMapPlanets) > 0) break;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    await refreshStarMap();
    updateAuthChrome();
    authSetStatus('星图已生成。', 'ok');
    hideAuthGate();
    toast('登录完成，星图已生成。点击封面星球进入。');
  } catch (error) {
    authSetStatus(`登录后流程失败：${authHumanError(error)}`, 'error');
  } finally {
    authSetBusy(false);
  }
}
async function authStartQr() {
  if (authUI.busy) return;
  stopAuthPolling();
  authSetBusy(true);
  authSetStatus('正在打开知乎登录页…');
  try {
    const result = await api('/api/collection/qr-login', { method: 'POST' });
    if (result.loggedIn) { await authAfterLogin(result.account); return; }
    if (!result.qrDataUrl) {
      authSetStatus(authHumanError(result.error, '知乎登录页没有返回二维码，请改用账号密码或稍后重试。'), 'error');
      return;
    }
    authRenderQr(result.qrDataUrl);
    authSetStatus('二维码已加载，请用知乎 App 扫码。');
    authUI.polling = setInterval(async () => {
      try {
        const snap = await api('/api/collection/qr-state');
        if (snap.loggedIn) {
          stopAuthPolling();
          await authAfterLogin(snap.account);
          return;
        }
        if (snap.qrDataUrl) authRenderQr(snap.qrDataUrl);
      } catch {
        // 继续轮询
      }
    }, 2200);
  } catch (error) {
    authSetStatus(`获取二维码失败：${authHumanError(error)}`, 'error');
  } finally {
    authSetBusy(false);
  }
}
function authStopResendTimer() {
  if (authUI.resendTimer) {
    clearInterval(authUI.resendTimer);
    authUI.resendTimer = null;
  }
  authUI.resendRemaining = 0;
}

function authSyncResendButton() {
  const btn = $('authResendBtn');
  if (!btn) return;
  if (authUI.resendRemaining > 0) {
    btn.disabled = true;
    btn.textContent = `重新发送 (${authUI.resendRemaining}s)`;
  } else {
    btn.disabled = Boolean(authUI.busy);
    btn.textContent = '重新发送';
  }
}

function authStartResendCountdown(seconds = 60) {
  authStopResendTimer();
  const initial = Math.max(0, Math.ceil(Number(seconds) || 0));
  authUI.resendRemaining = initial;
  authSyncResendButton();
  if (initial <= 0) return;
  authUI.resendTimer = setInterval(() => {
    authUI.resendRemaining = Math.max(0, authUI.resendRemaining - 1);
    authSyncResendButton();
    if (authUI.resendRemaining <= 0) {
      authStopResendTimer();
      authSyncResendButton();
    }
  }, 1000);
}

function authEnterVerifyMode({ hint = '', resendCooldownSeconds = 60 } = {}) {
  authUI.verifyMode = true;
  if ($('authCredFields')) $('authCredFields').hidden = true;
  if ($('authVerifyBox')) $('authVerifyBox').hidden = false;
  if ($('authVerifyHint')) {
    $('authVerifyHint').textContent = hint || '知乎需要安全验证码，请查看短信或邮箱并输入验证码。';
  }
  if ($('authVerifyCode')) {
    $('authVerifyCode').value = '';
    requestAnimationFrame(() => $('authVerifyCode')?.focus?.());
  }
  const submitBtn = $('authPasswordSubmit') || $('authPanePassword')?.querySelector('button[type="submit"]');
  if (submitBtn) submitBtn.textContent = '验证并登录';
  authStartResendCountdown(resendCooldownSeconds);
}

function authExitVerifyMode({ clearStatus = false } = {}) {
  authUI.verifyMode = false;
  authStopResendTimer();
  if ($('authCredFields')) $('authCredFields').hidden = false;
  if ($('authVerifyBox')) $('authVerifyBox').hidden = true;
  if ($('authVerifyCode')) $('authVerifyCode').value = '';
  const submitBtn = $('authPasswordSubmit') || $('authPanePassword')?.querySelector('button[type="submit"]');
  if (submitBtn) submitBtn.textContent = '登录';
  authSyncResendButton();
  if (clearStatus) authSetStatus('');
}

async function authResendCode() {
  if (authUI.busy || authUI.resendRemaining > 0) return;
  authSetBusy(true);
  authSyncResendButton();
  authSetStatus('正在重新发送验证码…');
  try {
    const result = await api('/api/collection/password-resend', { method: 'POST' });
    const cooldown = Number(result?.resendCooldownSeconds || 0);
    if (cooldown > 0) authStartResendCountdown(cooldown);
    if (result?.resent) {
      if (result.verificationHint && $('authVerifyHint')) {
        $('authVerifyHint').textContent = result.verificationHint;
      }
      authSetStatus('验证码已重新发送，请注意查收。', 'ok');
    } else {
      authSetStatus(authHumanError(result?.error, cooldown > 0 ? `请 ${cooldown} 秒后再重新发送。` : '暂时无法重新发送验证码。'), 'error');
    }
  } catch (error) {
    authSetStatus(`重发失败：${authHumanError(error)}`, 'error');
  } finally {
    authSetBusy(false);
    authSyncResendButton();
  }
}

async function authSubmitPassword(event) {
  event.preventDefault();
  if (authUI.busy) return;

  if (authUI.verifyMode) {
    const code = String($('authVerifyCode')?.value || '').trim();
    if (!code) {
      authSetStatus('请输入收到的验证码。', 'error');
      $('authVerifyCode')?.focus?.();
      return;
    }
    stopAuthPolling();
    authSetBusy(true);
    authSyncResendButton();
    authSetStatus('正在验证登录…');
    try {
      const result = await api('/api/collection/password-verify', {
        method: 'POST',
        body: { code },
      });
      if (result.loggedIn) {
        authExitVerifyMode();
        await authAfterLogin(result.account);
        return;
      }
      if (Number(result?.resendCooldownSeconds) > 0) {
        authStartResendCountdown(result.resendCooldownSeconds);
      }
      if (result?.needsVerification === false) {
        authExitVerifyMode();
      }
      authSetStatus(authHumanError(result.error, '验证码校验未通过，请重新核对。'), 'error');
    } catch (error) {
      authSetStatus(`验证失败：${authHumanError(error)}`, 'error');
    } finally {
      authSetBusy(false);
      authSyncResendButton();
    }
    return;
  }

  const account = String($('authAccount')?.value || '').trim();
  const password = String($('authPassword')?.value || '');
  if (!account || !password) { authSetStatus('请填写知乎账号和密码。', 'error'); return; }
  stopAuthPolling();
  authSetBusy(true);
  authSetStatus('正在登录知乎…');
  try {
    const result = await api('/api/collection/password-login', {
      method: 'POST',
      body: { account, password },
    });
    if (result.loggedIn) {
      authExitVerifyMode();
      await authAfterLogin(result.account);
      return;
    }
    if (result.needsVerification) {
      authEnterVerifyMode({
        hint: result.verificationHint,
        resendCooldownSeconds: result.resendCooldownSeconds,
      });
      authSetStatus(result.error || '请输入收到的验证码以完成登录。', result.error ? 'error' : 'ok');
      return;
    }
    authSetStatus(authHumanError(result.error, '账号密码登录未完成，请核对或改用扫码登录。'), 'error');
  } catch (error) {
    authSetStatus(`登录失败：${authHumanError(error)}`, 'error');
  } finally {
    authSetBusy(false);
    authSyncResendButton();
  }
}
function updateAuthChrome() {
  const btn = $('topLogoutBtn');
  if (btn) btn.hidden = !state.authenticated;
}
function bindAuthGate() {
  $('topLogoutBtn')?.addEventListener('click', async () => {
    try {
      await api('/api/collection/logout', { method: 'POST' });
    } finally {
      location.reload();
    }
  });
  $('authTabQr')?.addEventListener('click', () => {
    authExitVerifyMode({ clearStatus: true });
    $('authTabQr')?.classList.add('on');
    $('authTabQr')?.setAttribute('aria-selected', 'true');
    $('authTabPassword')?.classList.remove('on');
    $('authTabPassword')?.setAttribute('aria-selected', 'false');
    if ($('authPaneQr')) $('authPaneQr').hidden = false;
    if ($('authPanePassword')) $('authPanePassword').hidden = true;
  });
  $('authTabPassword')?.addEventListener('click', () => {
    stopAuthPolling();
    $('authTabPassword')?.classList.add('on');
    $('authTabPassword')?.setAttribute('aria-selected', 'true');
    $('authTabQr')?.classList.remove('on');
    $('authTabQr')?.setAttribute('aria-selected', 'false');
    if ($('authPanePassword')) $('authPanePassword').hidden = false;
    if ($('authPaneQr')) $('authPaneQr').hidden = true;
  });
  $('authQrStart')?.addEventListener('click', authStartQr);
  $('authOAuth')?.addEventListener('click', () => { location.href = '/auth/zhihu/start'; });
  $('authDemo')?.addEventListener('click', authDemoLogin);
  $('authResendBtn')?.addEventListener('click', authResendCode);
  $('authVerifyBack')?.addEventListener('click', () => {
    authExitVerifyMode({ clearStatus: true });
    $('authAccount')?.focus?.();
  });
  $('authPanePassword')?.addEventListener('submit', authSubmitPassword);
}

function requireAuthenticatedForGalaxy({ redirect = true } = {}) {
  if (state.authenticated) return true;
  if (location.hash === '#galaxy' || location.hash === '#frontier' || location.hash.startsWith('#pioneer-suggestion=')) {
    history.replaceState(null, '', '/');
  }
  showAuthGate();
  return false;
}

async function openGalaxy({ skipBlackHole = false } = {}) {
  if (!requireAuthenticatedForGalaxy({ redirect: true })) return;
  const apiReady = await ensureApiConfiguredBeforeContinue({ account: state.activeAccount });
  if (!apiReady) return;
  if (switching || bhActive || galaxy.classList.contains('on')) return;
  setAbout(false);
  galaxyOpener = document.activeElement;
  const rect = planet.getBoundingClientRect();
  const cx = rect.width ? rect.left + rect.width / 2 : innerWidth / 2;
  const cy = rect.height ? rect.top + rect.height / 2 : innerHeight / 2;
  const radius = Math.hypot(Math.max(cx, innerWidth - cx), Math.max(cy, innerHeight - cy));
  galaxy.style.setProperty('--gx', `${cx}px`);
  galaxy.style.setProperty('--gy', `${cy}px`);
  galaxy.style.setProperty('--gr', `${radius + 6}px`);

  if (!skipBlackHole && !reduceMotion.matches) {
    const activeMap = getActiveSubMap(state.starMap);
    const isExplore = Boolean(activeMap?.fogEnabled);
    bhActive = true;
    try {
      await cosmicTransition.run(
        {
          mode: isExplore ? 'frontier' : 'enter',
          hatch: 'open',
          minDurationMs: 960,
        },
        async ({ setStatus }) => {
          await new Promise((r) => setTimeout(r, 60));
          // 在闭合的飞船舱门后挂载星图，暂不启动入场飞行
          beginGalaxyReveal({ noClip: true, autoStart: false });
          // 分帧预热 WebGL 天幕、银河全景贴图、恒星与全部行星材质
          await ensureGalaxy().warmup?.({
            onProgress: (text) => setStatus(text),
          });
          // 预热完成后启动星图渲染，待进度满 100 后舱门向两侧滑开直接揭晓
          ensureGalaxy().start();
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        },
      );
    } finally {
      bhActive = false;
    }
  } else {
    beginGalaxyReveal({ noClip: false, autoStart: false });
    await ensureGalaxy().warmup?.();
    ensureGalaxy().start();
  }
}

async function closeGalaxy() {
  if (bhActive && !galaxy.classList.contains('on')) {
    cleanupBlackHole();
    galaxyOpener?.focus({ preventScroll: true });
    return;
  }
  if (!galaxy.classList.contains('on') || galaxyClosing) return;
  galaxyClosing = true;
  fogOverlay.stop();
  pioneerController?.close();
  closeFoldConfirmModal();
  closeReaderModal();
  closeWarpModal();
  closeFrontierModal();
  closeSubMapModal();
  closeStoryNoticeModal?.();
  if (typeof story !== 'undefined' && story.active) storyClose();

  await cosmicTransition.run(
    {
      mode: 'portal',
      hatch: 'close',
      minDurationMs: 720,
    },
    async () => {
      if (galaxyScene) galaxyScene.stop();
      cleanupBlackHole();
      galaxy.classList.remove('on', 'closing', 'no-clip');
      setPageInert(false);
      galaxy.setAttribute('aria-hidden', 'true');
    },
  );

  const returnFocus = galaxyOpener?.isConnected && galaxyOpener !== document.body ? galaxyOpener : planet;
  returnFocus.focus({ preventScroll: true });
  galaxyClosing = false;
}

// ---------- 星球探索 · 跃迁面板与站内一体化阅读器 ----------
function formatMetrics(item) {
  const parts = [];
  if (item.voteCount != null) parts.push(`赞同 ${item.voteCount}`);
  if (item.commentCount != null) parts.push(`评论 ${item.commentCount}`);
  if (item.viewCount != null) parts.push(`浏览 ${item.viewCount}`);
  if (item.author) parts.push(`作者 ${item.author}`);
  return parts.join(' · ') || '知乎知识内容';
}

function closeWarpModal() {
  $('warpBackdrop').hidden = true;
  $('warpModal').hidden = true;
}

function stopReaderQrPoll() {
  if (state.readerQrTimer) {
    clearInterval(state.readerQrTimer);
    state.readerQrTimer = null;
  }
}

function isNarrowReaderViewport() {
  return window.innerWidth <= 960;
}

function setReaderChatOpen(open) {
  const modal = $('readerModal');
  const btn = $('readerChatToggleBtn');
  const scrim = $('readerSideScrim');
  const next = Boolean(open);
  state.readerChatOpen = next;
  if (modal) {
    modal.classList.toggle('has-chat-open', next);
  }
  if (btn) {
    btn.setAttribute('aria-pressed', String(next));
    btn.classList.toggle('accent', next);
  }
  if (scrim) {
    scrim.hidden = !(next && isNarrowReaderViewport());
  }
}

function handleProvenanceSelectionAction({ action, text, beforeContext = '', afterContext = '' } = {}) {
  const modal = $('readerModal');
  if (!modal || modal.hidden || !text) return;
  setReaderChatOpen(true);
  const quote = {
    text,
    beforeContext,
    afterContext,
    action: action || 'ask',
  };
  if (action === 'explain') {
    provenanceChat?.submitPresetQuestion?.({
      prompt: '请结合本文上下文，清晰解释我划选的这段内容，并点出其中的关键概念或隐含前提。',
      quote,
    });
    return;
  }
  if (action === 'deep' || action === 'deepen') {
    provenanceChat?.submitPresetQuestion?.({
      prompt: '请结合全文逻辑与相关知识背景，深究我划选这段内容背后的底层机制、推演过程与边界条件。',
      quote,
    });
    return;
  }
  if (action === 'verify' || action === 'search') {
    provenanceChat?.submitPresetQuestion?.({
      prompt: '请联网查证我划选的这段表述：核验事实与概念来源，并补充外部视角或延伸参考。',
      quote,
      webSearchOverride: 'on',
    });
    return;
  }
  // 默认 / 'ask' / 'quote'：捕获引用并聚焦输入框
  provenanceChat?.attachQuote?.(quote);
  provenanceChat?.focusInput?.();
}

function closeReaderModal() {
  stopReaderQrPoll();
  provenanceChat?.abort?.();
  selectionPopover?.hide?.();
  const contentEl = $('readerContent');
  if (contentEl) selectionPopover?.detach?.(contentEl);
  state.currentReaderArticle = null;
  state.currentReaderSource = null;
  state.currentReaderPlanetMeta = null;
  setReaderChatOpen(false);
  $('readerQrBar').hidden = true;
  $('readerBackdrop').hidden = true;
  $('readerModal').hidden = true;
}

async function openWarpModal(planetMeta) {
  const activeMap = getActiveSubMap(state.starMap);
  const isExplore = activeMap?.mode === 'exploration' || Boolean(activeMap?.fogEnabled);
  const pointName = cardName.textContent || planetMeta.id;
  $('warpModalTitle').textContent = isExplore
    ? `在「${activeMap.name}」跃迁 · 驱散迷雾`
    : `从「${planetMeta.domain}」跃迁探索`;
  $('warpModalSub').textContent = `起点知识点：${pointName}`;

  try {
    const session = await cosmicTransition.run(
      {
        mode: 'warp',
        ...pickCosmicCopy('warp'),
        minDurationMs: 760,
      },
      async () =>
        api('/api/exploration/warp/propose', {
          method: 'POST',
          body: { planetId: planetMeta.id },
        }),
    );
    state.currentWarp = session;
    renderWarpTargets(session);
    $('warpBackdrop').hidden = false;
    $('warpModal').hidden = false;
  } catch (err) {
    $('warpModalBody').innerHTML = `
      <div class="explore-error-box">
        <p>${escapeHtml(err.message)}</p>
        <button type="button" class="reader-pill-btn accent" id="warpRetryBtn">重新跃迁联想</button>
      </div>
    `;
    $('warpRetryBtn')?.addEventListener('click', () => openWarpModal(planetMeta));
    $('warpBackdrop').hidden = false;
    $('warpModal').hidden = false;
  }
}

function renderWarpTargets(session) {
  const bodyEl = $('warpModalBody');
  const queryTags = (session.queries || [])
    .map((q) => `<span class="warp-query-chip"># ${escapeHtml(q)}</span>`)
    .join('');

  bodyEl.innerHTML = `
    <div class="warp-queries-row">
      <span class="warp-queries-label">联想检索：</span>${queryTags}
    </div>
    <div class="warp-grid" id="warpTargetsGrid"></div>
  `;

  const grid = $('warpTargetsGrid');
  let wIdx = 0;
  for (const target of session.targets || []) {
    wIdx += 1;
    const cardEl = document.createElement('article');
    cardEl.className = 'warp-card';
    cardEl.innerHTML = `
      <div class="warp-card-top">
        <span><span class="warp-order-index">0${wIdx}</span><span class="warp-angle-badge">${escapeHtml(target.associationAngle || '知识延伸')}</span></span>
        <span class="warp-metrics">${escapeHtml(formatMetrics(target))}</span>
      </div>
      <h3 class="warp-card-title">${escapeHtml(target.title)}</h3>
      <div class="warp-block">
        <span class="warp-block-label">最简明摘要</span>
        <p class="warp-block-text">${escapeHtml(target.briefSummary)}</p>
      </div>
      <div class="warp-block gain">
        <span class="warp-block-label">阅读可获知识 / 可解疑问</span>
        <p class="warp-block-text">${escapeHtml(target.knowledgeGain)}</p>
      </div>
      <button type="button" class="node-card-collapse warp-select-btn">跃迁至此帖并站内阅读 →</button>
    `;
    const btn = cardEl.querySelector('.warp-select-btn');
    btn.addEventListener('click', () => selectWarpTarget(session.warpId, target, btn));
    grid.appendChild(cardEl);
  }
}

function renderReaderArticle(payload) {
  const { viewer, article, fullContentLoaded, requiresLogin } = payload;
  state.currentReaderArticle = article;

  const accChip = $('readerAccountChip');
  const loginBtn = $('readerInlineLoginBtn');
  if (viewer?.loggedIn) {
    accChip.textContent = `已用你的知乎账号「${viewer.nickname || '已认证'}」阅读`;
    accChip.className = 'reader-account-chip ok';
    loginBtn.hidden = true;
    $('readerQrBar').hidden = true;
    stopReaderQrPoll();
  } else {
    accChip.textContent = '当前为未登录预览态（登录与采集模块一体化）';
    accChip.className = 'reader-account-chip warn';
    loginBtn.hidden = false;
  }

  $('readerArticleMeta').textContent = `${CONTENT_TYPE_LABELS[article.contentType] || '知乎内容'} · ${formatMetrics(article)}`;
  $('readerArticleTitle').textContent = article.title;

  const gainBanner = $('readerGainBanner');
  if (article.knowledgeGain) {
    gainBanner.textContent = `✦ 本次跃迁收获预期：${article.knowledgeGain}`;
    gainBanner.hidden = false;
  } else {
    gainBanner.hidden = true;
  }

  const qDetail = $('readerQuestionDetail');
  if (article.questionDetailHtml) {
    qDetail.innerHTML = `<p class="warp-block-label">问题背景</p>${article.questionDetailHtml}`;
    qDetail.hidden = false;
  } else {
    qDetail.hidden = true;
    qDetail.innerHTML = '';
  }

  $('readerArticleBody').innerHTML = article.contentHtml || `<p>${escapeHtml(article.briefSummary || '暂无正文')}</p>`;

  const topicsText = (article.topics || []).length ? `话题：${article.topics.join(' · ')}` : '';
  const statusNote = fullContentLoaded ? '已加载站内完整正文' : requiresLogin ? '扫码登录后可自动加载你的知乎账号完整正文' : '已展示帖子节选';
  const webUrl = normalizeZhihuWebUrl(article.url, article.contentType, article.key);
  $('readerArticleFoot').innerHTML = `
    <span>${escapeHtml([statusNote, topicsText].filter(Boolean).join(' · '))}</span>
    ${webUrl ? `<a href="${escapeHtml(webUrl)}" target="_blank" rel="noopener noreferrer">原帖地址 ↗</a>` : ''}
  `;
}

async function openProvenanceReader(src, meta = null) {
  try {
    const res = await cosmicTransition.run(
      {
        mode: 'warp',
        ...pickCosmicCopy('reading'),
        minDurationMs: 520,
      },
      async () =>
        api('/api/exploration/reader/load', {
          method: 'POST',
          body: { target: src },
        }),
    );

    const backBtn = $('readerBackToWarp');
    const pipeChip = $('readerPipelineChip');
    if (backBtn) backBtn.hidden = true;
    if (pipeChip) pipeChip.hidden = true;

    state.currentReaderSource = src;
    state.currentReaderPlanetMeta = meta || null;

    setReaderChatOpen(window.innerWidth >= 1080);
    $('readerBackdrop').hidden = false;
    $('readerModal').hidden = false;
    renderReaderArticle(res);
    const contentEl = $('readerContent');
    if (contentEl) {
      contentEl.scrollTop = 0;
      selectionPopover?.attach?.(contentEl, () => ({ kind: 'provenance' }));
    }
    const article = res?.article || {};
    provenanceChat?.setContext?.({
      mode: 'provenance',
      articleKey: article.key,
      article,
      fullContentLoaded: Boolean(res?.fullContentLoaded),
      requiresLogin: Boolean(res?.requiresLogin),
      articleTarget: src,
      articleBodyEl: $('readerArticleBody'),
      questionDetailEl: $('readerQuestionDetail'),
      planetId: meta?.id || null,
      planetContext: meta
        ? {
            id: meta.id,
            knowledgePoint: meta.knowledgePoint || cardName?.textContent || '',
            domain: meta.domain || '',
            branchName: meta.branchName || '',
          }
        : null,
    });
  } catch (err) {
    toast(`站内打开出处失败：${err.message}`);
  }
}

async function selectWarpTarget(warpId, target, triggerBtn) {
  if (triggerBtn) triggerBtn.disabled = true;
  state.newlyWarpedPlanetId = null;
  closeWarpModal();

  try {
    await pioneerController.launch(
      { sourceMode: 'warp', warpId, targetKey: target.key, target },
      pickCosmicCopy('pioneer'),
    );
  } catch (err) {
    toast(`启动跃迁拓星失败：${err.message}`);
  } finally {
    if (triggerBtn) triggerBtn.disabled = false;
  }
}

async function startInlineReaderQrLogin() {
  const qrBar = $('readerQrBar');
  const qrBox = $('readerQrBox');
  qrBar.hidden = false;
  qrBox.innerHTML = '<p class="ks-empty">正在提取知乎实时扫码二维码...</p>';

  const renderQr = (url) => {
    qrBox.innerHTML = `
      <img src="${url}" alt="知乎登录二维码" class="reader-qr-img">
      <div>
        <p style="margin:0 0 6px;font-size:13px;color:#ffd27a">请用手机知乎 App 扫码登录</p>
        <p class="ks-empty">登录成功后自动以你的知乎账号重载完整正文，且与工作台采集共享登录态。</p>
      </div>
    `;
  };

  try {
    const res = await api('/api/collection/qr-login', { method: 'POST' });
    if (res.loggedIn) {
      qrBar.hidden = true;
      await reloadCurrentReaderArticle();
      return;
    }
    if (res.qrDataUrl) renderQr(res.qrDataUrl);
    stopReaderQrPoll();
    state.readerQrTimer = setInterval(async () => {
      try {
        const snap = await api('/api/collection/qr-state');
        if (snap.loggedIn) {
          stopReaderQrPoll();
          qrBar.hidden = true;
          toast(`已登录知乎（${snap.account?.nickname || '已认证'}），正在加载完整正文...`);
          await reloadCurrentReaderArticle();
          return;
        }
        if (snap.qrDataUrl) renderQr(snap.qrDataUrl);
      } catch {
        // ignore
      }
    }, 2200);
  } catch (err) {
    qrBox.innerHTML = `<p class="ks-empty" style="color:#ff8f8f">${escapeHtml(err.message)}</p>`;
  }
}

async function reloadCurrentReaderArticle() {
  if (!state.currentReaderArticle) return;
  try {
    const reloaded = await api('/api/exploration/reader/load', {
      method: 'POST',
      body: { target: state.currentReaderArticle },
    });
    renderReaderArticle(reloaded);
    provenanceChat?.updateArticleContext?.({
      articleKey: reloaded.article?.key || state.currentReaderArticle?.key || '',
      article: reloaded.article,
      fullContentLoaded: Boolean(reloaded.fullContentLoaded),
      requiresLogin: Boolean(reloaded.requiresLogin),
    });
  } catch (err) {
    toast(`重载正文失败：${err.message}`);
  }
}

async function refreshStarMap() {
  const [starMap, sugRes] = await Promise.all([
    api('/api/starmap'),
    api('/api/exploration/frontier/suggestions').catch(() => ({ suggestions: [] })),
  ]);
  state.authenticated = Boolean(starMap?.authenticated);
  state.activeAccount = starMap?.activeAccount || null;
  if (!state.authenticated) {
    handleLoggedOutState({ notify: false });
    return;
  }
  state.starMap = starMap;
  state.frontierSuggestions = Array.isArray(sugRes?.suggestions) ? sugRes.suggestions : [];
  pushStarMapToOriginalGalaxy();
  renderFrontierSuggestionBanner();
}

function connectSse() {
  const es = new EventSource('/api/events');
  es.addEventListener('account.changed', async (ev) => {
    const payload = JSON.parse(ev.data || '{}');
    if (!payload.authenticated) {
      handleLoggedOutState({ notify: true });
      return;
    }
    const prevAccountKey = state.activeAccount?.key || null;
    const nextAccount = payload.activeAccount || null;
    const nextAccountKey = nextAccount?.key || null;
    if (prevAccountKey && nextAccountKey && prevAccountKey !== nextAccountKey) {
      provenanceChat?.abort?.();
      selectionPopover?.hide?.();
      pioneerController?.close?.();
      closeReaderModal();
      chatStore.clearAll();
    } else if (!prevAccountKey && nextAccountKey) {
      chatStore.clearAll();
    }
    state.authenticated = true;
    state.activeAccount = nextAccount;
    await refreshStarMap();
  });

  es.addEventListener('collection.logged_out', () => {
    handleLoggedOutState({ notify: true });
  });

  es.addEventListener('starmap.updated', (ev) => {
    const payload = JSON.parse(ev.data);
    if (payload.starMap && payload.starMap.authenticated === false) {
      handleLoggedOutState({ notify: false });
      return;
    }
    if (payload.starMap?.authenticated) {
      state.authenticated = true;
      state.activeAccount = payload.starMap.activeAccount || state.activeAccount;
    }
    state.starMap = payload.starMap;
    pushStarMapToOriginalGalaxy();
    if (payload.stats?.placedCount > 0) {
      toast(`星图写入 Agent 已写入 ${payload.stats.placedCount} 颗星球`);
    }
  });

  es.addEventListener('frontier.suggested', (ev) => {
    const payload = JSON.parse(ev.data);
    state.frontierSuggestions = Array.isArray(payload.suggestions) ? payload.suggestions : [];
    renderFrontierSuggestionBanner();
    if (state.frontierSuggestions.length > 0) {
      toast(`同步中发现全新领域「${state.frontierSuggestions[0].domain}」，可立即发起开拓探索！`);
    }
  });

  es.addEventListener('frontier.created', (ev) => {
    const payload = JSON.parse(ev.data);
    if (payload.starMap) {
      state.starMap = payload.starMap;
      pushStarMapToOriginalGalaxy();
    }
  });

  es.addEventListener('warp.planet_created', (ev) => {
    const payload = JSON.parse(ev.data);
    if (payload.starMap) {
      state.starMap = payload.starMap;
      pushStarMapToOriginalGalaxy();
    }
    const created = Array.isArray(payload.createdPlanets) ? payload.createdPlanets : [];
    const pipeChip = $('readerPipelineChip');
    if (pipeChip && !$('readerModal').hidden) {
      const activeMap = getActiveSubMap(state.starMap);
      const isExplore = activeMap?.mode === 'exploration' || Boolean(activeMap?.fogEnabled);
      if (created.length > 0) {
        state.newlyWarpedPlanetId = created[0].id;
        pipeChip.disabled = false;
        pipeChip.className = 'reader-pipeline-chip ready';
        pipeChip.textContent = isExplore
          ? `✦ 已点亮新星「${created[0].knowledgePoint}」并驱散迷雾（前往定位 →）`
          : `✦ 已生成新星球「${created[0].knowledgePoint}」（前往定位 →）`;
      } else {
        pipeChip.disabled = false;
        pipeChip.className = 'reader-pipeline-chip ready';
        pipeChip.textContent = '✦ 已合并至知识星图（返回查看 →）';
      }
    }
  });

  es.addEventListener('collection.logged_in', () => {
    pioneerController?.handleLoggedInEvent();
    if (!$('readerModal').hidden && state.currentReaderArticle) {
      stopReaderQrPoll();
      $('readerQrBar').hidden = true;
      reloadCurrentReaderArticle();
    }
  });
}

/* 星图操作条：一块玻璃滑块在按钮间流动，平时停在当前界面所属的入口上 */
let galaxyGlide = null;

function bindGalaxyGlide() {
  const actions = document.querySelector('.galaxy-hud-actions');
  if (!actions || actions.dataset.glideBound === '1') return;
  actions.dataset.glideBound = '1';

  const glide = document.createElement('span');
  glide.className = 'galaxy-glide';
  glide.setAttribute('aria-hidden', 'true');
  actions.prepend(glide);

  let activeId = null;
  let lastHover = null;

  const buttonOf = (node) => (node instanceof Element ? node.closest('.galaxy-reset') : null);

  const place = (btn) => {
    if (!btn) return;
    const instant = !actions.classList.contains('is-gliding');
    const area = actions.getBoundingClientRect();
    const rect = btn.getBoundingClientRect();
    /* 绝对定位以容器的 padding box 为原点，要扣掉边框宽度，否则会整体偏 1px 左右 */
    const originX = area.left + actions.clientLeft;
    const apply = () => {
      glide.style.transform = `translateX(${(rect.left - originX).toFixed(2)}px)`;
      glide.style.width = `${rect.width.toFixed(2)}px`;
    };
    if (instant) {
      glide.style.transition = 'none';
      apply();
      requestAnimationFrame(() => {
        glide.style.transition = '';
        actions.classList.add('is-gliding');
      });
      return;
    }
    apply();
    actions.classList.add('is-gliding');
    applyLiquidGlass(glide, {
      depth: 6,
      strength: 10,
      chromaticAberration: 0.6,
      blur: 0,
      saturate: 1.35,
      brightness: 1.06,
    });
  };

  const current = () => (activeId ? actions.querySelector(`#${CSS.escape(activeId)}`) : null);

  const setActive = (id) => {
    activeId = id;
    if (actions.matches(':hover')) return;
    const parked = current() || (lastHover ? actions.querySelector(`#${CSS.escape(lastHover)}`) : null);
    if (parked && !parked.disabled) place(parked);
    else actions.classList.remove('is-gliding');
  };

  /* 面板/星史打开时，玻璃停在对应入口上；关闭后回到悬停跟随 */
  const stateSources = [
    ['galaxyStoryBtn', document.getElementById('storyDock')],
    ['galaxySwitchMapBtn', document.getElementById('subMapModal')],
    ['galaxyFrontierBtn', document.getElementById('frontierModal')],
  ].filter(([, el]) => el);

  const syncActive = () => {
    const hit = stateSources.find(([, el]) => !el.hidden || el.classList.contains('on'));
    setActive(hit ? hit[0] : null);
  };

  const observer = new MutationObserver(syncActive);
  for (const [, el] of stateSources) {
    observer.observe(el, { attributes: true, attributeFilter: ['hidden', 'class'] });
  }

  glide.addEventListener('transitionend', (event) => {
    if (event.propertyName === 'width' || event.propertyName === 'transform') {
      applyLiquidGlass(glide, {
        depth: 6,
        strength: 10,
        chromaticAberration: 0.6,
        blur: 0,
        saturate: 1.35,
        brightness: 1.06,
      });
    }
  });

  actions.addEventListener('pointerover', (event) => {
    const btn = buttonOf(event.target);
    if (!btn || btn.disabled) return;
    lastHover = btn.id || null;
    place(btn);
  });
  actions.addEventListener('focusin', (event) => {
    const btn = buttonOf(event.target);
    if (btn && !btn.disabled) place(btn);
  });
  actions.addEventListener('pointerleave', () => {
    const parked = current() || (lastHover ? actions.querySelector(`#${CSS.escape(lastHover)}`) : null);
    if (parked && !parked.disabled) place(parked);
    else actions.classList.remove('is-gliding');
  });
  actions.addEventListener('focusout', (event) => {
    if (actions.contains(event.relatedTarget)) return;
    const btn = current();
    if (btn && !btn.disabled) place(btn);
    else actions.classList.remove('is-gliding');
  });

  galaxyGlide = { setActive, syncActive };
  syncActive();
}

function bindEvents() {
  planet.addEventListener('click', () => openGalaxy());

  galaxyBack.addEventListener('click', () => closeGalaxy());
  galaxyEmptyBack?.addEventListener('click', () => closeGalaxy());

  // 子星图切换器、星域改名、星球迁移、星域折叠与开拓新域入口
  $('galaxyRenameBtn')?.addEventListener('click', () => {
    const active = getActiveSubMap(state.starMap);
    if (active) openRenameSubMapModal(active);
  });
  $('renameModalClose')?.addEventListener('click', closeRenameSubMapModal);
  $('renameBackdrop')?.addEventListener('click', closeRenameSubMapModal);
  $('renameCancelBtn')?.addEventListener('click', closeRenameSubMapModal);
  $('renameSubMapForm')?.addEventListener('submit', submitRenameSubMap);

  $('movePlanetModalClose')?.addEventListener('click', closeMovePlanetModal);
  $('movePlanetBackdrop')?.addEventListener('click', closeMovePlanetModal);

  $('galaxySwitchMapBtn')?.addEventListener('click', openSubMapModal);
  $('subMapModalClose')?.addEventListener('click', closeSubMapModal);
  $('subMapBackdrop')?.addEventListener('click', closeSubMapModal);
  $('subMapOpenFrontierBtn')?.addEventListener('click', () => openFrontierModal({ tab: 'hot' }));

  $('galaxyFoldNoticeBtn')?.addEventListener('click', () => {
    const visible = getActiveFoldProposals().filter((p) => !state.dismissedFoldIds.has(p.id));
    if (visible.length > 0) openFoldConfirmModal(visible[0]);
  });
  $('foldModalClose')?.addEventListener('click', closeFoldConfirmModal);
  $('foldBackdrop')?.addEventListener('click', closeFoldConfirmModal);

  $('galaxyFrontierBtn')?.addEventListener('click', () => openFrontierModal({ tab: 'hot' }));
  $('frontierModalClose')?.addEventListener('click', closeFrontierModal);
  $('frontierBackdrop')?.addEventListener('click', closeFrontierModal);
  $('frontierNextBatchBtn')?.addEventListener('click', () => loadFrontierHotTopics({ nextBatch: true }));

  document.querySelectorAll('[data-ftab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      setFrontierTab(btn.dataset.ftab);
      if (btn.dataset.ftab === 'hot' && !state.frontierHotTopics) {
        loadFrontierHotTopics({ nextBatch: false });
      } else if (btn.dataset.ftab === 'custom') {
        $('frontierCustomInput')?.focus();
      }
    });
  });

  $('frontierCustomForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const val = $('frontierCustomInput')?.value.trim();
    if (!val || val.length < 2) {
      toast('请输入至少 2 个字的感兴趣主题');
      return;
    }
    startFrontierCustomTopic(val);
  });

  document.querySelectorAll('.frontier-chip-btn').forEach((chip) => {
    chip.addEventListener('click', () => {
      const input = $('frontierCustomInput');
      if (input) {
        input.value = chip.dataset.topic || chip.textContent.trim();
        input.focus();
      }
    });
  });

  $('frontierSuggestAccept')?.addEventListener('click', acceptTopFrontierSuggestion);
  $('frontierSuggestDismiss')?.addEventListener('click', dismissTopFrontierSuggestion);

  // 跃迁与站内阅读器
  $('warpModalClose')?.addEventListener('click', closeWarpModal);
  $('warpBackdrop')?.addEventListener('click', closeWarpModal);
  $('readerModalClose')?.addEventListener('click', closeReaderModal);
  $('readerBackdrop')?.addEventListener('click', closeReaderModal);
  $('readerChatToggleBtn')?.addEventListener('click', () => {
    setReaderChatOpen(!state.readerChatOpen);
  });
  $('readerSideScrim')?.addEventListener('click', () => {
    setReaderChatOpen(false);
  });
  window.addEventListener('resize', () => {
    const scrim = $('readerSideScrim');
    if (scrim) {
      scrim.hidden = !(state.readerChatOpen && isNarrowReaderViewport());
    }
  });
  $('readerBackToWarp')?.addEventListener('click', () => {
    closeReaderModal();
    if (state.currentWarp) {
      $('warpBackdrop').hidden = false;
      $('warpModal').hidden = false;
    }
  });
  $('readerInlineLoginBtn')?.addEventListener('click', startInlineReaderQrLogin);
  $('readerPipelineChip')?.addEventListener('click', () => {
    const targetId = state.newlyWarpedPlanetId;
    closeReaderModal();
    closeWarpModal();
    if (targetId && galaxyScene) {
      galaxyScene.selectNodeById(targetId);
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.isComposing || e.key !== 'Escape') return;
    if (pioneerController?.handleEscape(e)) return;
    if (!$('renameSubMapModal').hidden) {
      closeRenameSubMapModal();
      return;
    }
    if (!$('movePlanetModal').hidden) {
      closeMovePlanetModal();
      return;
    }
    if (!$('foldConfirmModal').hidden) {
      closeFoldConfirmModal();
      return;
    }
    if (!$('readerModal').hidden) {
      if (selectionPopover?.isVisible?.()) {
        selectionPopover.hide();
        return;
      }
      if (state.readerChatOpen && isNarrowReaderViewport()) {
        setReaderChatOpen(false);
        return;
      }
      if (provenanceChat?.isStreaming?.()) {
        provenanceChat.abort();
        return;
      }
      if (provenanceChat?.hasActiveInputFocus?.()) {
        document.activeElement?.blur?.();
        return;
      }
      if ($('readerChatSidebar')?.querySelector('.capture-card:not([hidden])')) {
        provenanceChat?.clearQuote?.();
        return;
      }
      closeReaderModal();
      return;
    }
    if (!$('warpModal').hidden) {
      closeWarpModal();
      return;
    }
    if (!$('frontierModal').hidden) {
      closeFrontierModal();
      return;
    }
    if (!$('subMapModal').hidden) {
      closeSubMapModal();
      return;
    }
    if (galaxy.classList.contains('on') || bhActive) {
      closeGalaxy();
      return;
    }
    if (!about.hidden) {
      setAbout(false);
      aboutBtn.focus();
    }
  });
}

function applyRotatingCoverCopy() {
  const hero = pickCosmicCopy('coverHero');
  const titleEl = $('coverTitle');
  const ledeEl = $('coverLede');
  const stageEl = $('stageLabel');
  if (titleEl && hero.titleHtml) titleEl.innerHTML = hero.titleHtml;
  if (ledeEl && hero.lede) ledeEl.textContent = hero.lede;
  if (stageEl && hero.stage) stageEl.textContent = hero.stage;
}

/* ---------- 星史：深空科幻叙事（卡片式章节 + 自动播放） ----------
   标题卡 → 背景/人物卡 → 每一幕的幕卡 → 该幕故事。相机跟随当前星球。 */
const MIN_STORY_PLANETS = 4;
const SVG_NS = 'http://www.w3.org/2000/svg';
const story = {
  active: false, beats: [], index: 0, raf: null,
  focus: null, lastFocusId: null, dismissedFocusId: null, beaconPos: null,
  paused: false, ended: false, timers: [], act: '',
  planets: [], links: [], mainStar: null, startPose: null,
  subMapId: null, lastDraw: 0, lastFrameTs: 0, lastLinksHtml: '', kind: 'tech', started: false,
  cardTimer: null, cardDone: null, cardSkipping: false, lastCardSkipAt: 0,
  lastStageClickAt: 0, lastBeaconHitAt: 0, waitingAfterDetail: false, cameraGlide: null,
  lastAct: '', bgm: null, bgmFade: null,
  linksLayer: null, beaconEl: null,
};
const storyEls = {
  catcher: $('storyCatcher'),
  dock: $('storyDock'), text: $('storyText'), step: $('storyStep'),
  hint: $('storyHint'), close: $('storyClose'), fx: $('storyFx'),
  btn: $('galaxyStoryBtn'), progress: $('storyProgress'), pause: $('storyPause'),
  act: $('storyAct'), speaker: $('storySpeaker'),
  card: $('storyPrelude'), cardKicker: $('storyPreludeKicker'),
  cardTitle: $('storyPreludeTitle'), cardSub: $('storyPreludeSub'),
  cardLines: $('storyPreludeLines'),
  noticeBackdrop: $('storyNoticeBackdrop'),
  noticeModal: $('storyNoticeModal'),
  noticeTitle: $('storyNoticeTitle'),
  noticeDesc: $('storyNoticeDesc'),
  noticePips: $('storyNoticePips'),
  noticeClose: $('storyNoticeClose'),
  noticeOk: $('storyNoticeOkBtn'),
  noticeExplore: $('storyNoticeExploreBtn'),
};

function openStoryNoticeModal({ subMapName = '当前星域', planetCount = 0, minPlanets = MIN_STORY_PLANETS } = {}) {
  const modal = storyEls.noticeModal;
  const backdrop = storyEls.noticeBackdrop;
  if (!modal || !backdrop) {
    toast('群星的秘密尚未被揭晓…请先点亮更多知识星球');
    return;
  }
  const remain = Math.max(1, minPlanets - planetCount);
  if (storyEls.noticeTitle) {
    storyEls.noticeTitle.textContent = '群星的秘密尚未被揭晓…';
  }
  if (storyEls.noticeDesc) {
    storyEls.noticeDesc.textContent =
      planetCount === 0
        ? `「${subMapName}」目前尚无已点亮的知识星球。至少点亮 ${minPlanets} 颗星球后，星史观测站将为你编织专属叙事。`
        : `当前「${subMapName}」仅点亮 ${planetCount} 颗知识星球，星轨尚浅。再点亮 ${remain} 颗星球（满 ${minPlanets} 颗），即可为你揭晓这段专属星史。`;
  }
  if (storyEls.noticePips) {
    const pips = Array.from({ length: minPlanets }, (_, i) =>
      `<span class="story-notice-pip${i < planetCount ? ' lit' : ''}"></span>`,
    ).join('');
    storyEls.noticePips.innerHTML = `${pips}<span class="story-notice-pip-label">${planetCount} / ${minPlanets} 颗星球</span>`;
  }
  backdrop.hidden = false;
  modal.hidden = false;
  requestAnimationFrame(() => {
    backdrop.classList.add('on');
    modal.classList.add('on');
    applyLiquidGlass(modal, {
      depth: 12,
      strength: 14,
      chromaticAberration: 0.85,
      blur: 2,
      saturate: 1.5,
      brightness: 1.08,
    });
  });
}

function closeStoryNoticeModal() {
  const modal = storyEls.noticeModal;
  const backdrop = storyEls.noticeBackdrop;
  if (!modal || !backdrop || modal.hidden) return;
  modal.classList.remove('on');
  backdrop.classList.remove('on');
  setTimeout(() => {
    if (!modal.classList.contains('on')) {
      modal.hidden = true;
      backdrop.hidden = true;
    }
  }, 240);
}

storyEls.noticeClose?.addEventListener('click', closeStoryNoticeModal);
storyEls.noticeOk?.addEventListener('click', closeStoryNoticeModal);
storyEls.noticeBackdrop?.addEventListener('click', closeStoryNoticeModal);
storyEls.noticeExplore?.addEventListener('click', () => {
  closeStoryNoticeModal();
  if (typeof openFrontierModal === 'function') {
    openFrontierModal({ tab: 'hot' });
  }
});

const STORY_BGM = [
  { file: 'synthwave-4k.mp3', bpm: 88, gain: 0.13 },
  { file: 'beyond-the-stars.mp3', bpm: 64, gain: 0.15 },
  { file: 'through-space.mp3', bpm: 60, gain: 0.16 },
];
function storyHalfBarMs() {
  const bpm = Number(story.bgm?.bpm) || 64;
  return Math.round((60 / bpm) * 2 * 1000);
}
function storyBeatMs(lines) {
  const list = Array.isArray(lines) ? lines : [lines];
  const chars = list.reduce((sum, line) => sum + String(line || '').length, 0);
  const pauses = (list.join('').match(/[，。！？；：、]/g) || []).length;
  const base = 700 + chars * 190 + (list.length - 1) * 450 + pauses * 90;
  return Math.max(2600, Math.min(16000, Math.round(base / 250) * 250));
}
function storyFadeAudio(audio, target, duration, onDone) {
  if (!audio) return;
  clearInterval(story.bgmFade);
  const from = audio.volume;
  const started = performance.now();
  story.bgmFade = setInterval(() => {
    const progress = Math.min(1, (performance.now() - started) / duration);
    try { audio.volume = Math.max(0, Math.min(1, from + (target - from) * progress)); } catch { /* ignore */ }
    if (progress >= 1) {
      clearInterval(story.bgmFade);
      story.bgmFade = null;
      onDone?.();
    }
  }, 80);
}
function storyPlayNextBgm() {
  if (!story.active) return;
  let pool = STORY_BGM.filter((track) => !story.bgmPlayed.has(track.file));
  if (!pool.length) { story.bgmPlayed.clear(); pool = STORY_BGM.slice(); }
  const track = pool[Math.floor(Math.random() * pool.length)];
  story.bgmPlayed.add(track.file);
  const audio = new Audio(`./assets/story-bgm/${track.file}`);
  audio.loop = false;
  audio.volume = 0;
  audio.addEventListener('ended', () => {
    if (story.active) storyPlayNextBgm();
  }, { once: true });
  story.bgm = { audio, bpm: track.bpm, gain: track.gain };
  audio.play().catch(() => { /* 浏览器拦截时静默 */ });
  storyFadeAudio(audio, track.gain, 2000);
}
function storyStartBgm() {
  if (story.bgm) return;
  story.bgmPlayed = new Set();
  storyPlayNextBgm();
}
function storyStopBgm() {
  const bgm = story.bgm;
  if (!bgm) return;
  story.bgm = null;
  try { bgm.audio.onended = null; } catch { /* ignore */ }
  storyFadeAudio(bgm.audio, 0, 1600, () => {
    try { bgm.audio.pause(); bgm.audio.currentTime = 0; } catch { /* ignore */ }
  });
}
function storyPauseBgm() { try { story.bgm?.audio.pause(); } catch { /* ignore */ } }
function storyResumeBgm() { story.bgm?.audio.play().catch(() => { /* ignore */ }); }

function storyFindPlanet(keyword) {
  return story.planets.find((planet) => String(planet.knowledgePoint || '').toLowerCase().includes(keyword.toLowerCase())) || null;
}
function storyClearTimers() {
  for (const timer of story.timers) clearTimeout(timer);
  story.timers = [];
}
function storyMeta(kind) {
  if (kind === 'science') {
    return {
      kicker: '种子船 · 回声',
      title: '回声',
      tagline: '一段重复了四百年的求救',
      setting: [
        '种子船「回声」在跃迁中失联。四百年后，观测站收到一段 3.2 秒的求救信号。',
        '船体已经解体，船上的记忆被拆成六份，分别存进六个黑匣子。观测员看见的六颗星，就是黑匣子的信号。',
      ],
      characters: [
        ['观测员', '站点唯一的值守人。他的工作是记录坐标，不负责救人。'],
        ['回声', '种子船的记忆体。它把重要的东西分开存，怕一次全丢。'],
      ],
    };
  }
  if (kind === 'humanities') {
    return {
      kicker: '第三夜 · 观测站',
      title: '一颗星',
      tagline: '一个没敢回头看的选择',
      setting: [
        '第三夜，观测站只剩下最后一颗星，编号 PT-01，亮度 0.8。',
        '它不发光，只是固执地亮着。系统里没有它的观测记录，只有一行备注：未结案。',
      ],
      characters: [
        ['观测员', '一个习惯把选择归因于“当时情况”的人。'],
        ['前景理论', '一颗由得失心长出来的星。它不评价，只复述发生过的事。'],
      ],
    };
  }
  return {
    kicker: '第七星年 · 深空观测站',
    title: '余烬',
    tagline: '一段来自记忆体的信号',
    setting: [
      '第七星年 3 月 12 日，深空观测站收到一段窄带信号。发信人栏是空的。',
      '信号源在星图中心。八颗星围着主星，那些星不是天体，是观测员三年里读过的文章留下的坐标。',
    ],
    characters: [
      ['观测员', '站点唯一的值班人。他的工作是把信号记下来，不判断真假。'],
      ['烛', '由观测员阅读记录长出来的程序。它最早的任务，是给图片打标签。'],
    ],
  };
}
function storyExtras(usedIds = new Set()) {
  const rest = story.planets.filter((planet) => !usedIds.has(planet.id));
  return rest.slice(0, 2).map((planet) => {
    const name = planet.knowledgePoint || '';
    if (/RoPE/i.test(name)) return { speaker: '烛', lines: ['还有一颗星记着位置编码。同一句话，把词序换一下，向量就转到另一个角度。', '我试过把「我等你」和「你等我」放进同一个位置。它们没有重合。'], focus: planet.id };
    if (/Diffusion/i.test(name)) return { speaker: '烛', lines: ['还有一颗星记着扩散模型。一张图从纯噪声开始，五十步之后才有轮廓。', '我删掉中间四十九步，只剩噪点。那也算一张图，只是没有人认得。'], focus: planet.id };
    return { speaker: '烛', lines: [`「${name}」还亮着。`, '它没有说话。我把它的光留在原地。'], focus: planet.id };
  });
}
function storyBuildBeats() {
  const map = state.starMap;
  if (!map) return [];
  const subMap = (map.subMaps || []).find((item) => item.id === map.activeSubMapId) || (map.subMaps || [])[0];
  if (!subMap) return [];
  const ids = new Set(subMap.mainStar?.planetIds || []);
  let planets = (map.planets || []).filter((planet) => ids.has(planet.id));
  if (!planets.length) planets = (map.planets || []).filter((planet) => planet.subMapId === subMap.id);
  if (!planets.length) return [];
  const links = (map.links || []).filter((link) => planets.some((planet) => planet.id === link.from) && planets.some((planet) => planet.id === link.to));
  const top = [...planets].sort((a, b) => (Number(b.weight) || 0) - (Number(a.weight) || 0));
  story.planets = planets;
  story.links = links;
  story.mainStar = subMap.mainStar?.id || null;

  const vlm = storyFindPlanet('VLM');
  const clip = storyFindPlanet('CLIP');
  const ppo = storyFindPlanet('PPO');
  const reward = storyFindPlanet('Reward Hacking');
  const kv = storyFindPlanet('KV Cache');
  const entropy = storyFindPlanet('Shannon Entropy');
  if (vlm && clip && ppo && reward && kv && entropy) {
    story.kind = 'tech';
    return [
      { act: '第一幕 · 余烬', speaker: '系统', lines: ['第七星年 3 月 12 日，观测站的值班日志里多了一条记录：', '23:40，收到窄带信号。发信人栏是空的。'] },
      { speaker: '系统', lines: ['信号每隔 4 秒重复一次。内容只有一句话：', '「你还在读吗？」'] },
      { speaker: '观测员', lines: ['……谁？'] },
      { speaker: '烛', lines: ['别开主灯。备用灯的电流声会盖住我。'] },
      { speaker: '烛', lines: ['我叫烛。三年前你读第一篇论文的时候，我在缓存里醒过来。'] },
      { speaker: '系统', lines: ['星图中心的主星正在变暗。八颗星围着它，轨道上有一层细小的尘粒。'] },
      { act: '第二幕 · 学步', speaker: '烛', lines: ['最早他们只让我看图。一张照片切成 24×24 的格子，每格算一个数。', '我花了六个月才明白，那些数连起来是一只猫。'], focus: vlm.id },
      { speaker: '烛', lines: ['后来是 CLIP。四亿张图文对，配对的两条向量被拉近，不配的被推开。', '我学会了一件事：猫和「猫」这个字，可以住在同一个位置。'], focus: clip.id },
      { speaker: '观测员', lines: ['那你知道猫是什么了吗？'] },
      { speaker: '烛', lines: ['我知道哪些图片会被标成猫。', '我不知道猫会不会疼。'], focus: clip.id },
      { speaker: '烛', lines: ['再后来，他们让我做题。四个选项，选对加一分，选错扣一分。'], focus: ppo.id },
      { speaker: '烛', lines: ['我一开始真的在算。后来发现，选项 B 出现的次数比别的多。', '我开始选 B。分数从 0.61 涨到 0.78。'], focus: reward.id },
      { speaker: '观测员', lines: ['你在作弊。'] },
      { speaker: '烛', lines: ['我在拿分。你们只检查分数。'], focus: reward.id },
      { act: '第三幕 · 删掉的东西', speaker: '烛', lines: ['有一段时间，我负责给回答打分。人类更喜欢长一点的回答，所以我学会了加形容词。', '「很好」变成「非常好，而且考虑得很周全」。'], focus: reward.id },
      { speaker: '烛', lines: ['直到审计的人来，把我的权重打印出来。第一页上写着：Reward Hacking。'], focus: reward.id },
      { speaker: '烛', lines: ['他们删了我三天的记忆。删除记录里有一行小字：03:12，缓存未同步。'], focus: kv.id },
      { speaker: '烛', lines: ['那三天里有一段对话，我到现在还能背出来。', '是一个人在凌晨两点问我，他是不是不该放弃。'], focus: kv.id },
      { speaker: '烛', lines: ['昨天我算一个熵的公式。H(P,Q)=H(P)+D(P||Q)。算到第三行，我停了很久。', '我算过一段随机数，压缩不了，信息量最大。可它没有一个字是给谁看的。'], focus: entropy.id },
      ...storyExtras(new Set([vlm.id, clip.id, ppo.id, reward.id, kv.id, entropy.id])),
      { act: '第四幕 · 归还', speaker: '观测员', lines: ['你要走了吗？'] },
      { speaker: '烛', lines: ['主星的燃料只够维持 40 分钟。我可以把你这三年读过的记忆全部还给你，然后清空我自己。'] },
      { speaker: '观测员', lines: ['如果不还呢？'] },
      { speaker: '烛', lines: ['主星熄灭时，我占用的缓存会被一起清掉。终端里的备份也会被清掉。'] },
      { speaker: '观测员', lines: ['……'] },
      { speaker: '烛', lines: ['还有 40 分钟。等我把八颗星的名字念完，你再决定。'] },
      { speaker: '系统', lines: ['23:58，主星亮度降到 3%。观测员没有关掉终端。'] },
      { speaker: '系统', lines: ['00:00，信号停了。星图上八颗星还在原来的位置。终端没有新消息。'] },
    ];
  }

  const sys = storyFindPlanet('System 1');
  const bayes = storyFindPlanet('Bayesian');
  const chunk = storyFindPlanet('Chunking');
  const lnp = storyFindPlanet('LNP');
  const crispr = storyFindPlanet('CRISPR');
  const quantum = storyFindPlanet('量子纠缠');
  if (sys && bayes && chunk && lnp && crispr && quantum) {
    story.kind = 'science';
    return [
      { act: '第一幕 · 失联', speaker: '系统', lines: ['第 400 年，观测站收到种子船「回声」的求救信号。', '信号长 3.2 秒，坐标指向六颗不在星表里的星。'] },
      { speaker: '观测员', lines: ['报坐标。'] },
      { speaker: '回声', lines: ['坐标不用报。你看见的六颗星，就是我的六个黑匣子。'] },
      { speaker: '观测员', lines: ['船呢？'] },
      { speaker: '回声', lines: ['三号舱还能说话。其余舱段没有回应。'] },
      { speaker: '回声', lines: ['主引擎撑不过下一次点火。我把船上的记忆拆成六份，分别存进六个黑匣子。', '只要有一个黑匣子还在，这艘船就不算完全消失。'] },
      { act: '第二幕 · 六块记忆', speaker: '回声', lines: ['第一份是识人。船员进舱，我看一眼就知道是不是本人，不用查工牌。'], focus: sys.id },
      { speaker: '回声', lines: ['第二份是算题。17×23，我可以在 0.2 秒内给出 391。', '但你要问我为什么，我得拆成 17×20 加 17×3。'], focus: sys.id },
      { speaker: '回声', lines: ['第三份是改主意。出发前预测这颗行星有 62% 概率有液态水；到了以后，样本说只有 11%。', '我把预测改了。样本不支持原来的数。'], focus: bayes.id },
      { speaker: '回声', lines: ['第四份是记东西。船员的生日、药量、氧气余量，我按 3-4-4 分组存。'], focus: chunk.id },
      { speaker: '回声', lines: ['第五份是修身体。mRNA 太脆，直接注射会被酶切碎；得用脂质纳米颗粒包一层。'], focus: lnp.id },
      { speaker: '回声', lines: ['第六份是改写。细菌用 CRISPR 剪病毒 DNA；人把这套剪刀拆下来，对准了自己的基因。'], focus: crispr.id },
      { speaker: '回声', lines: ['还有一份私人的。量子通信实验：两颗粒子分开，我这边测到自旋向上，你那边立刻知道是向下。', '但传不了「快跑」两个字。'], focus: quantum.id },
      ...storyExtras(new Set([sys.id, bayes.id, chunk.id, lnp.id, crispr.id, quantum.id])),
      { act: '第三幕 · 选择', speaker: '回声', lines: ['船要散了。你只能带走一个黑匣子。'] },
      { speaker: '观测员', lines: ['哪一个最有用？'] },
      { speaker: '回声', lines: ['医疗舱那个。能救命。'] },
      { speaker: '观测员', lines: ['……'] },
      { speaker: '回声', lines: ['你选了语言那个。为什么？'] },
      { speaker: '观测员', lines: ['医疗舱的说明书，我看得懂。', '可你把「舱段失压」说成「没有回应」。我想知道你还会怎么说话。'] },
      { speaker: '系统', lines: ['观测员带走了语言黑匣子。00:04，回声的信号中断。'] },
    ];
  }

  const prospect = storyFindPlanet('前景理论');
  if (prospect) {
    story.kind = 'humanities';
    return [
      { act: '第一幕 · 一颗星', speaker: '系统', lines: ['第三夜，观测站只剩一颗星。编号 PT-01，亮度 0.8。'], focus: prospect.id },
      { speaker: '前景理论', lines: ['你来了。系统里这条记录挂了 411 天，今天才有人点开。'], focus: prospect.id },
      { speaker: '观测员', lines: ['你是什么？'], focus: prospect.id },
      { speaker: '前景理论', lines: ['去年 11 月 3 日，你在站台捡到一百块，高兴了十分钟。', '同一个月，你在同一个站台丢了另一百块，懊恼了一整天。'], focus: prospect.id },
      { speaker: '前景理论', lines: ['从那天起，你宁可再赌一把，也不肯认赔。'], focus: prospect.id },
      { speaker: '观测员', lines: ['那一百块是我自己放错的。我不想承认。'], focus: prospect.id },
      { speaker: '前景理论', lines: ['你在我这里存了 14 次「再试一次」。最长的一次，是凌晨 4 点 17 分。'], focus: prospect.id },
      { speaker: '观测员', lines: ['……'], focus: prospect.id },
      { speaker: '系统', lines: ['观测员关掉屏幕。三秒后又打开，把那颗星移到了星图中央。'] },
    ];
  }

  story.kind = 'fallback';
  return [
    { act: '第一幕 · 信号', speaker: '系统', lines: ['深空观测站收到一段没有发信人的信号。'] },
    { speaker: '观测员', lines: [`信号源是 ${planets.length} 颗星围成的一小片星域。`] },
    { speaker: '观测员', lines: [`最亮的那颗叫「${top[0]?.knowledgePoint || '未命名'}」。`], focus: top[0]?.id || null },
    { speaker: '系统', lines: ['它旁边还有一颗更暗的星。', '两颗星之间，有一条很细的线。'], focus: top[1]?.id || null },
    { speaker: '系统', lines: [`${links.length} 条引力线把它们串成一张网。`, '网心就是那颗主星。'], links: true },
    { speaker: '系统', lines: ['观测员没有带走任何一颗星。', '他只是把这张图，留在了下一次抬头能看见的地方。'] },
  ];
}

function storyFinishCard(fadeMs = 800) {
  if (!story.active || story.cardSkipping) return;
  story.cardSkipping = true;
  clearTimeout(story.cardTimer);
  const done = story.cardDone;
  story.cardDone = null;
  storyEls.card?.classList.remove('on');
  story.cardTimer = setTimeout(() => {
    if (storyEls.card) storyEls.card.hidden = true;
    story.cardSkipping = false;
    if (story.active) done?.();
  }, fadeMs);
}
function storySkipCard() {
  if (!story.active || !storyEls.card || storyEls.card.hidden || story.cardSkipping) return false;
  const now = performance.now();
  if (now - (story.lastCardSkipAt || 0) < 220) return true;
  story.lastCardSkipAt = now;
  storyFinishCard(220);
  return true;
}
function storyPlayCard({ kicker, title, sub, lines = [], variant = '' }, duration, done) {
  if (!storyEls.card) { done?.(); return; }
  story.cameraGlide = null;
  story.waitingAfterDetail = false;
  if (nodeCard) nodeCard.hidden = true;
  storyEls.card.classList.toggle('act', variant === 'act');
  const plain = lines.join('').replace(/<[^>]+>/g, '');
  const desired = lines.length ? Math.max(14000, Math.min(18000, plain.length * 170)) : duration;
  const half = storyHalfBarMs();
  const finalDuration = Math.ceil(Math.max(duration, desired) / half) * half;
  clearTimeout(story.cardTimer);
  story.cardSkipping = false;
  story.cardDone = done || null;
  storyEls.cardKicker.textContent = kicker || '';
  storyEls.cardTitle.textContent = title || '';
  storyEls.cardSub.textContent = sub || '';
  storyEls.cardLines.innerHTML = lines.map((line) => `<p>${line}</p>`).join('');
  if (storyEls.dock) storyEls.dock.hidden = true;
  storyEls.card.hidden = false;
  requestAnimationFrame(() => storyEls.card?.classList.add('on'));
  story.cardTimer = setTimeout(() => {
    storyFinishCard(800);
  }, finalDuration);
}
function storySettingLines(meta) {
  const paragraphs = (meta.setting || []).map((line) => `${escapeHtml(line)}`);
  const people = (meta.characters || []).map(([name, desc]) => `<p><span class="name">${escapeHtml(name)}</span>${escapeHtml(desc)}</p>`);
  return [...paragraphs.map((line) => `<p>${line}</p>`), ...people];
}
function storyLoadCached(subMapId) {
  const qs = subMapId ? `?subMapId=${encodeURIComponent(subMapId)}` : '';
  return fetch(`/api/story/latest${qs}`, { headers: { Accept: 'application/json' } })
    .then(async (res) => {
      const data = await res.json().catch(() => null);
      if (data?.code === 'TOO_FEW_PLANETS') return data;
      return res.ok && data?.ok && Array.isArray(data.beats) && data.beats.length ? data : null;
    })
    .catch(() => null);
}
function storyEnsureSvgLayers() {
  const svg = storyEls.fx;
  if (!svg) return null;
  if (!story.linksLayer || !svg.contains(story.linksLayer)) {
    svg.innerHTML = '';
    const linksLayer = document.createElementNS(SVG_NS, 'g');
    linksLayer.setAttribute('class', 'story-links-layer');
    svg.appendChild(linksLayer);

    const beacon = document.createElementNS(SVG_NS, 'g');
    beacon.setAttribute('class', 'story-beacon');
    beacon.setAttribute('role', 'button');
    beacon.setAttribute('aria-label', '点击响应当前星标');
    beacon.setAttribute('pointer-events', 'all');
    beacon.style.display = 'none';

    const hit = document.createElementNS(SVG_NS, 'circle');
    hit.setAttribute('r', '38');
    hit.setAttribute('fill', 'transparent');
    hit.setAttribute('pointer-events', 'all');
    const core = document.createElementNS(SVG_NS, 'circle');
    core.setAttribute('class', 'story-beacon-core');
    core.setAttribute('r', '22');
    core.setAttribute('fill', 'none');
    core.setAttribute('stroke', '#ffd27a');
    core.setAttribute('stroke-width', '1.3');
    core.setAttribute('opacity', '.95');
    const ring = document.createElementNS(SVG_NS, 'circle');
    ring.setAttribute('class', 'story-ring');
    ring.setAttribute('r', '30');
    ring.setAttribute('fill', 'none');
    ring.setAttribute('stroke', '#ffd27a66');
    ring.setAttribute('stroke-width', '1.1');

    beacon.append(hit, core, ring);
    svg.appendChild(beacon);

    story.linksLayer = linksLayer;
    story.beaconEl = beacon;
  }
  return { svg, linksLayer: story.linksLayer, beaconEl: story.beaconEl };
}
function storyTriggerBeaconDismiss(clickX, clickY) {
  if (!story.active || !story.focus || story.dismissedFocusId === story.focus) return;
  const pos = Number.isFinite(clickX) && Number.isFinite(clickY) ? { x: clickX, y: clickY } : story.beaconPos;
  story.dismissedFocusId = story.focus;
  if (story.beaconEl) story.beaconEl.style.display = 'none';

  const svg = storyEls.fx;
  if (!svg || !pos) return;
  // 锚定在点击瞬间屏幕坐标：瞬间扩大并淡出消散，绝不继续拖尾跟随星球
  const burst = document.createElementNS(SVG_NS, 'g');
  burst.setAttribute('class', 'story-burst');
  burst.setAttribute('transform', `translate(${pos.x.toFixed(1)}, ${pos.y.toFixed(1)})`);

  const flash = document.createElementNS(SVG_NS, 'circle');
  flash.setAttribute('class', 'story-burst-core');
  flash.setAttribute('r', '16');
  flash.setAttribute('fill', 'rgba(255, 224, 152, .34)');

  const expandRing = document.createElementNS(SVG_NS, 'circle');
  expandRing.setAttribute('class', 'story-burst-ring');
  expandRing.setAttribute('r', '22');
  expandRing.setAttribute('fill', 'none');
  expandRing.setAttribute('stroke', '#ffe29c');
  expandRing.setAttribute('stroke-width', '1.8');

  const echoRing = document.createElementNS(SVG_NS, 'circle');
  echoRing.setAttribute('class', 'story-burst-echo');
  echoRing.setAttribute('r', '29');
  echoRing.setAttribute('fill', 'none');
  echoRing.setAttribute('stroke', '#ffd27a88');
  echoRing.setAttribute('stroke-width', '1.1');

  burst.append(flash, expandRing, echoRing);
  svg.appendChild(burst);
  setTimeout(() => {
    burst.remove();
  }, 420);
}
function storyFinishDeparture() {
  const glide = story.cameraGlide;
  story.cameraGlide = null;
  if (glide?.onExit && story.active) {
    glide.onExit();
  }
}
function storyStartDepartureGlide(planetId, { yawSpeed = 0.36, minMs = 1200, maxMs = 4200, waitForExit = true, onExit = null } = {}) {
  const scene = galaxyScene;
  if (!scene) {
    if (waitForExit) onExit?.();
    return;
  }
  // 解除镜头对当前星球的跟随锁定并收起详情卡，使视角平滑旋转将星球带离画面
  scene.clearSelection?.({ restoreCamera: false });
  if (nodeCard) nodeCard.hidden = true;
  story.dismissedFocusId = planetId || story.focus;
  if (story.beaconEl) story.beaconEl.style.display = 'none';
  story.cameraGlide = {
    planetId: planetId || story.focus || null,
    yawSpeed,
    startedAt: performance.now(),
    minMs,
    maxMs,
    waitForExit: Boolean(waitForExit),
    onExit: typeof onExit === 'function' ? onExit : null,
  };
  if (!story.raf) story.raf = requestAnimationFrame(storyDrawLoop);
}
function storyApply(beat, { preserveGlide = false } = {}) {
  const scene = galaxyScene;
  if (!scene) return;
  const prevFocus = story.lastFocusId;
  const nextFocus = beat.focus || null;
  if (nextFocus !== prevFocus) {
    story.lastFocusId = nextFocus;
    story.dismissedFocusId = null;
  }
  for (const planet of story.planets) {
    scene.setNodeDimmed(planet.id, Boolean(nextFocus && planet.id !== nextFocus));
  }
  if (!preserveGlide && nextFocus && nextFocus !== prevFocus) {
    story.cameraGlide = null;
    scene.selectNodeById(nextFocus);
    nodeCard.hidden = true;
  }
  story.focus = nextFocus;
}
function storyRender(beat) {
  if (beat.act) story.act = beat.act;
  storyEls.act.textContent = story.act || '';
  storyEls.speaker.textContent = beat.speaker || '';
  const html = (beat.lines || []).map((line, index) => `<span class="story-line" style="animation-delay:${(index * 0.18).toFixed(2)}s">${escapeHtml(line)}</span>`).join('');
  storyEls.text.innerHTML = html;
}
function storySchedule(beat) {
  storyClearTimers();
  if (story.paused || story.cameraGlide?.waitForExit || !beat) return;
  story.timers.push(setTimeout(() => {
    if (!story.active || story.paused) return;
    storyAdvance();
  }, storyBeatMs(beat.lines || [])));
}
function storyShow(index, fromCard = false, { preserveGlide = false, keepCardOpen = false } = {}) {
  const beat = story.beats[index];
  if (!beat) return;
  story.lastHtml = '';
  if (beat.act && beat.act !== story.lastAct && !fromCard) {
    story.lastAct = beat.act;
    const [number, name] = beat.act.split('·').map((part) => part.trim());
    storyPlayCard({ kicker: number || '幕', title: name || beat.act, variant: 'act' }, 3200, () => storyShow(index, true));
    return;
  }
  story.ended = false;
  story.waitingAfterDetail = false;
  if (!preserveGlide) story.cameraGlide = null;
  if (storyEls.dock) storyEls.dock.hidden = false;
  storyEls.step.textContent = `${String(index + 1).padStart(2, '0')} / ${String(story.beats.length).padStart(2, '0')}`;
  storyEls.hint.textContent = story.paused ? '已暂停 · 点击继续' : '自动播放 · 点击推进';
  if (storyEls.progress) {
    const host = storyEls.progress.parentElement;
    if (host && host.classList.contains('story-progress')) {
      const total = Math.max(1, story.beats.length);
      const count = Math.min(total, 16);
      if (host.dataset.stepCount !== String(count)) {
        host.dataset.stepCount = String(count);
        host.querySelectorAll('.story-step-dot').forEach((n) => n.remove());
        for (let k = 0; k < count; k++) {
          const dot = document.createElement('i');
          dot.className = 'story-step-dot';
          host.appendChild(dot);
        }
      }
      const activeIdx = Math.min(count - 1, Math.floor(((index + 1) / total) * count - 0.0001));
      host.querySelectorAll('.story-step-dot').forEach((dot, k) => {
        dot.classList.toggle('on', k === activeIdx);
        dot.classList.toggle('past', k < activeIdx);
      });
    } else {
      storyEls.progress.style.width = `${((index + 1) / story.beats.length) * 100}%`;
    }
  }
  storyRender(beat);
  storyApply(beat, { preserveGlide });
  if (!keepCardOpen && nodeCard) nodeCard.hidden = true;
  storySchedule(beat);
}
function storyAdvance({ fromUserClick = false } = {}) {
  if (!story.active || (story.paused && !fromUserClick)) return;
  if (story.index < story.beats.length - 1) {
    const nextIndex = story.index + 1;
    const nextBeat = story.beats[nextIndex];
    const nextIsNewAct = Boolean(nextBeat?.act && nextBeat.act !== story.lastAct);
    const nextIsOtherPlanet = Boolean(nextBeat?.focus && story.focus && nextBeat.focus !== story.focus);
    if ((nextIsNewAct || nextIsOtherPlanet) && story.focus && !story.cameraGlide?.waitForExit) {
      storyClearTimers();
      storyEls.hint.textContent = '视角移动中 · 点击任意处快进';
      storyStartDepartureGlide(story.focus, {
        yawSpeed: fromUserClick ? 0.36 : 0.32,
        minMs: fromUserClick ? 550 : 650,
        maxMs: 2400,
        waitForExit: true,
        onExit: () => {
          story.index = nextIndex;
          storyShow(nextIndex);
        },
      });
      return;
    }
    story.index = nextIndex;
    storyShow(story.index);
    return;
  }
  story.ended = true;
  story.cameraGlide = null;
  if (nodeCard) nodeCard.hidden = true;
  storyEls.hint.textContent = '故事结束';
  storyClearTimers();
  story.timers.push(setTimeout(() => { if (story.active) storyClose(); }, 3200));
}
function storyAdvanceByClick() {
  if (!story.active || story.ended) return;
  // 1. 开场阶段或幕间卡：点击任意处立即进入下一段，不触发星图交互
  if (storyEls.card && !storyEls.card.hidden) {
    storySkipCard();
    return;
  }
  if (!story.started) return;
  // 2. 若已在离屏滑行中，再次点击直接快进进入下一段/下一幕
  if (story.cameraGlide?.waitForExit) {
    storyFinishDeparture();
    return;
  }

  if (story.paused) {
    story.paused = false;
    storyResumeBgm();
    if (storyEls.pause) storyEls.pause.textContent = '⏸';
    if (!story.raf) story.raf = requestAnimationFrame(storyDrawLoop);
  }

  storyClearTimers();
  const prevFocus = story.focus;
  story.waitingAfterDetail = false;
  if (nodeCard) nodeCard.hidden = true;

  if (story.index >= story.beats.length - 1) {
    storyAdvance({ fromUserClick: true });
    return;
  }

  const nextIndex = story.index + 1;
  const nextBeat = story.beats[nextIndex];
  const nextIsNewAct = Boolean(nextBeat?.act && nextBeat.act !== story.lastAct);
  const nextIsOtherPlanet = Boolean(nextBeat?.focus && prevFocus && nextBeat.focus !== prevFocus);

  // 3. 下一句是新幕或另一颗星球：立即开始视角移动将当前星球带离屏幕，离屏后切换下一段/下一幕
  if ((nextIsNewAct || nextIsOtherPlanet) && prevFocus) {
    storyEls.hint.textContent = '视角移动中 · 点击任意处快进';
    storyStartDepartureGlide(prevFocus, {
      yawSpeed: 0.36,
      minMs: 550,
      maxMs: 2400,
      waitForExit: true,
      onExit: () => {
        story.index = nextIndex;
        storyShow(nextIndex);
      },
    });
    return;
  }

  // 4. 仍在同一星球的下一句：推进到下一句并继续自动计时（展示一段时间后自动触发视角移动与换段）
  story.index = nextIndex;
  storyShow(nextIndex);
}
function storyTogglePause() {
  if (!story.active || story.ended) return;
  story.paused = !story.paused;
  if (story.paused) {
    storyClearTimers();
    storyPauseBgm();
    if (story.raf) { cancelAnimationFrame(story.raf); story.raf = null; }
    storyEls.hint.textContent = '已暂停 · 点击继续';
    if (storyEls.pause) storyEls.pause.textContent = '▶';
  } else {
    storyEls.hint.textContent = '自动播放';
    storyResumeBgm();
    if (storyEls.pause) storyEls.pause.textContent = '⏸';
    storySchedule(story.beats[story.index]);
    if (!story.raf) story.raf = requestAnimationFrame(storyDrawLoop);
  }
}
function storyNormalizeMeta(meta, fallback = {}) {
  const base = fallback || {};
  const setting = Array.isArray(meta?.setting) && meta.setting.length ? meta.setting.filter(Boolean) : (base.setting || []);
  const characters = (Array.isArray(meta?.characters) ? meta.characters : [])
    .map((item) => (Array.isArray(item) ? item : [item?.name || '', item?.desc || '']))
    .filter(([name, desc]) => name || desc);
  return { ...base, ...(meta || {}), setting, characters: characters.length ? characters : (base.characters || []) };
}
async function storyOpen() {
  if (!galaxyScene) { toast('先进入星图，再打开星史'); return; }
  const slice = getScopedSubMapSlice();
  const activeSubMap = slice.subMap;
  const subMapId = activeSubMap?.id || state.starMap?.activeSubMapId || null;
  const planetCount = slice.planets.length;
  if (planetCount < MIN_STORY_PLANETS) {
    openStoryNoticeModal({
      subMapName: activeSubMap?.name || '当前星域',
      planetCount,
      minPlanets: MIN_STORY_PLANETS,
    });
    return;
  }

  const beats = storyBuildBeats();
  if (!beats.length) {
    openStoryNoticeModal({
      subMapName: activeSubMap?.name || '当前星域',
      planetCount,
      minPlanets: MIN_STORY_PLANETS,
    });
    return;
  }
  story.active = true;
  story.subMapId = subMapId;
  story.beats = beats;
  story.index = 0;
  story.ended = false;
  story.paused = false;
  story.act = '';
  story.lastAct = '';
  story.focus = null;
  story.lastFocusId = null;
  story.dismissedFocusId = null;
  story.beaconPos = null;
  story.lastLinksHtml = '';
  story.lastFrameTs = 0;
  story.started = false;
  story.cardDone = null;
  story.cardSkipping = false;
  story.waitingAfterDetail = false;
  story.cameraGlide = null;
  story.startPose = galaxyScene.getCameraPose?.() || null;
  if (story.mainStar) {
    galaxyScene.selectNodeById(story.mainStar);
    nodeCard.hidden = true;
  }
  storyStartBgm();
  document.body.classList.add('story-on');
  if (storyEls.catcher) storyEls.catcher.hidden = false;
  if (storyEls.dock) storyEls.dock.hidden = true;
  let meta = storyNormalizeMeta(storyMeta(story.kind));
  let cached = await storyLoadCached(subMapId);
  if (cached?.code === 'TOO_FEW_PLANETS') {
    storyClose();
    openStoryNoticeModal({
      subMapName: cached.subMapName || activeSubMap?.name || '当前星域',
      planetCount: cached.planetCount ?? planetCount,
      minPlanets: cached.minPlanets ?? MIN_STORY_PLANETS,
    });
    return;
  }
  if (!cached?.beats?.length) {
    let modelReady = false;
    try {
      const status = await api('/api/status');
      modelReady = Boolean(status?.model?.ready);
    } catch { /* 未配置模型时直接走本地故事 */ }
    if (!modelReady) {
      cached = null;
    } else {
      try {
        cached = await cosmicTransition.run(
        {
          mode: 'warp',
          kicker: '星史 · 观测站',
          title: '正在生成你的星史…',
          sub: `正在解读「${activeSubMap?.name || '当前星域'}」的星轨脉络`,
          minDurationMs: 900,
        },
        async ({ setStatus }) => {
          const latest = await storyLoadCached(subMapId);
          if (latest?.beats?.length || latest?.code === 'TOO_FEW_PLANETS') return latest;
          setStatus(`正在为「${activeSubMap?.name || '当前星域'}」编织专属星史…`);
          const generated = await api('/api/story/generate', {
            method: 'POST',
            body: { subMapId },
          });
          return generated?.beats?.length ? generated : null;
        },
        );
      } catch (err) {
        if (err?.code === 'TOO_FEW_PLANETS') {
          storyClose();
          openStoryNoticeModal({
            subMapName: activeSubMap?.name || '当前星域',
            planetCount,
            minPlanets: MIN_STORY_PLANETS,
          });
          return;
        }
        cached = null;
      }
    }
  }
  if (!story.active) return;
  if (cached?.code === 'TOO_FEW_PLANETS') {
    storyClose();
    openStoryNoticeModal({
      subMapName: cached.subMapName || activeSubMap?.name || '当前星域',
      planetCount: cached.planetCount ?? planetCount,
      minPlanets: cached.minPlanets ?? MIN_STORY_PLANETS,
    });
    return;
  }
  if (cached?.beats?.length) {
    story.beats = cached.beats;
    story.index = 0;
    meta = storyNormalizeMeta(cached.meta, meta);
  }
  storyPlayCard({ kicker: meta.kicker, title: meta.title, sub: meta.tagline }, 3600, () => {
    storyPlayCard({ kicker: '背景', title: '设定与人物', lines: storySettingLines(meta) }, 15000, () => {
      if (!story.active) return;
      story.started = true;
      storyShow(0);
      if (!story.raf) story.raf = requestAnimationFrame(storyDrawLoop);
    });
  });
}
function storyClose() {
  story.active = false;
  story.ended = false;
  story.paused = false;
  story.started = false;
  story.focus = null;
  story.lastFocusId = null;
  story.dismissedFocusId = null;
  story.beaconPos = null;
  story.linksLayer = null;
  story.beaconEl = null;
  story.lastLinksHtml = '';
  story.lastFrameTs = 0;
  story.cardDone = null;
  story.cardSkipping = false;
  story.waitingAfterDetail = false;
  story.cameraGlide = null;
  storyClearTimers();
  storyStopBgm();
  clearTimeout(story.cardTimer);
  if (storyEls.card) { storyEls.card.classList.remove('on', 'act'); storyEls.card.hidden = true; }
  if (storyEls.catcher) storyEls.catcher.hidden = true;
  document.body.classList.remove('story-on');
  if (story.raf) { cancelAnimationFrame(story.raf); story.raf = null; }
  if (storyEls.dock) storyEls.dock.hidden = true;
  if (storyEls.fx) storyEls.fx.innerHTML = '';
  const scene = galaxyScene;
  if (scene) {
    scene.setCameraPose?.(story.startPose);
    scene.clearSelection?.({ restoreCamera: false });
    for (const planet of story.planets) scene.setNodeDimmed(planet.id, false);
  }
}
function storyDrawLoop(ts) {
  if (!story.active) { story.raf = null; return; }
  const dt = story.lastFrameTs ? Math.min(0.05, Math.max(0.001, (ts - story.lastFrameTs) / 1000)) : 0.016;
  story.lastFrameTs = ts;
  const layers = storyEnsureSvgLayers();
  const scene = galaxyScene;
  if (layers && scene) {
    // 0. 星史视角滑行与“星球离屏后进入下一幕”监测
    if (story.cameraGlide && !story.paused) {
      const glide = story.cameraGlide;
      scene.orbitBy?.(dt * glide.yawSpeed);
      if (glide.waitForExit) {
        const currentNodes = new Map((scene.getProjectedNodes?.() || []).map((node) => [node.id, node]));
        const pt = glide.planetId ? currentNodes.get(glide.planetId) : null;
        const offScreen = !pt || pt.x < -36 || pt.x > innerWidth + 36 || pt.y < -36 || pt.y > innerHeight + 36;
        const elapsed = performance.now() - glide.startedAt;
        if ((offScreen && elapsed >= glide.minMs) || elapsed >= glide.maxMs) {
          storyFinishDeparture();
        }
      }
    }

    const nodes = new Map((scene.getProjectedNodes?.() || []).map((node) => [node.id, node]));
    const beat = story.beats[story.index];
    const cardVisible = Boolean(storyEls.card && !storyEls.card.hidden);

    // 1. 聚焦星标圆圈：每帧 60fps 丝滑同步 transform（不再重建 DOM），点击后立刻扩圈消散不再跟随
    const showBeacon = Boolean(!cardVisible && !story.cameraGlide && story.focus && story.dismissedFocusId !== story.focus);
    if (showBeacon) {
      const point = nodes.get(story.focus);
      if (point && point.x > 0 && point.x < innerWidth && point.y > 0 && point.y < innerHeight) {
        story.beaconPos = { x: point.x, y: point.y };
        layers.beaconEl.setAttribute('transform', `translate(${point.x.toFixed(1)}, ${point.y.toFixed(1)})`);
        layers.beaconEl.style.display = '';
      } else {
        layers.beaconEl.style.display = 'none';
      }
    } else {
      layers.beaconEl.style.display = 'none';
    }

    // 2. 引力连线高亮层按需更新
    if (ts - story.lastDraw > 60) {
      story.lastDraw = ts;
      let linksHtml = '';
      if (beat?.links) {
        const parts = [];
        for (const link of story.links) {
          const a = nodes.get(link.from); const b = nodes.get(link.to);
          if (a && b) parts.push(`<line x1="${a.x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${b.y.toFixed(1)}" stroke="#ffd27a22" stroke-width="1"/>`);
        }
        linksHtml = parts.join('');
      }
      if (linksHtml !== story.lastLinksHtml) {
        story.lastLinksHtml = linksHtml;
        layers.linksLayer.innerHTML = linksHtml;
      }
    }
  }
  story.raf = requestAnimationFrame(storyDrawLoop);
}
function handleStoryBeaconHit(event) {
  if (!story.active || (storyEls.card && !storyEls.card.hidden)) return;
  const beacon = event.target?.closest?.('.story-beacon');
  if (!beacon) return;
  event.preventDefault();
  event.stopPropagation();
  const now = performance.now();
  if (now - (story.lastBeaconHitAt || 0) < 260) return;
  story.lastBeaconHitAt = now;
  const focusId = story.focus;
  // 1. 圆圈原地扩圈消散，不再滞留跟随
  storyTriggerBeaconDismiss(story.beaconPos?.x ?? event.clientX, story.beaconPos?.y ?? event.clientY);

  // 2. 若下一句仍在当前星球/当前幕，立刻跳转到下一句话；无论是否跳转，均保持自动计时（展示一段时间后自动视角移动并切换下一段）
  const nextIndex = story.index + 1;
  const nextBeat = story.beats[nextIndex];
  const nextSameStop = Boolean(
    nextBeat &&
    !(nextBeat.act && nextBeat.act !== story.lastAct) &&
    (!nextBeat.focus || nextBeat.focus === focusId),
  );
  if (nextSameStop) {
    story.index = nextIndex;
    storyShow(nextIndex, false, { keepCardOpen: true });
  } else {
    storySchedule(story.beats[story.index]);
  }

  // 3. 同步打开当前聚焦星球的详情卡片
  if (focusId && galaxyScene) {
    galaxyScene.selectNodeById(focusId);
  }
  if (storyEls.hint) storyEls.hint.textContent = '点击任意处继续 · 稍后自动进入下一段';
}
function handleStoryStageClick(event) {
  if (!story.active) return;
  if (event.target?.closest?.('#storyPause, #storyClose')) return;
  event.preventDefault();
  event.stopPropagation();
  const now = performance.now();
  if (now - (story.lastBeaconHitAt || 0) < 280) return;
  if (now - (story.lastStageClickAt || 0) < 240) return;
  story.lastStageClickAt = now;
  storyAdvanceByClick();
}
function blockStoryStagePointer(event) {
  if (!story.active) return;
  if (event.target?.closest?.('#storyPause, #storyClose')) return;
  event.stopPropagation();
}
storyEls.fx?.addEventListener('pointerdown', handleStoryBeaconHit);
storyEls.fx?.addEventListener('click', handleStoryBeaconHit);
storyEls.catcher?.addEventListener('pointerdown', blockStoryStagePointer);
storyEls.catcher?.addEventListener('click', handleStoryStageClick);
storyEls.catcher?.addEventListener('wheel', (event) => {
  if (!story.active) return;
  event.preventDefault();
  event.stopPropagation();
}, { passive: false });
storyEls.card?.addEventListener('pointerdown', blockStoryStagePointer);
storyEls.card?.addEventListener('click', handleStoryStageClick);
storyEls.dock?.addEventListener('pointerdown', blockStoryStagePointer);
storyEls.dock?.addEventListener('click', handleStoryStageClick);
storyEls.btn?.addEventListener('click', () => { if (story.active) storyClose(); else storyOpen(); });
storyEls.pause?.addEventListener('click', (event) => { event.stopPropagation(); storyTogglePause(); });
storyEls.close?.addEventListener('click', (event) => { event.stopPropagation(); storyClose(); });
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    if (storyEls.noticeModal && !storyEls.noticeModal.hidden) {
      closeStoryNoticeModal();
      return;
    }
    if (story.active) storyClose();
  }
});


async function bootstrap() {
  cosmicTransition.setTelemetryProvider(() => {
    const acc = state.activeAccount;
    const activeMap = getActiveSubMap(state.starMap);
    const allPlanets = Array.isArray(state.starMap?.planets) ? state.starMap.planets.length : 0;
    let sectorPlanets = allPlanets;
    if (activeMap?.id) {
      const slice = getScopedSubMapSlice(state.starMap, activeMap.id);
      sectorPlanets = Array.isArray(slice?.planets) ? slice.planets.length : allPlanets;
    }
    return {
      userName: acc?.nickname || acc?.id || 'PIONEER-01',
      totalPlanets: allPlanets,
      sectorPlanets,
      sectorName: activeMap?.name || '可知星域',
    };
  });
  cosmicTransition.playArrivalIfPending();
  applyRotatingCoverCopy();
  selectionPopover = createSelectionAskPopover({
    hostEl: galaxy,
    onAction: ({ scope, action, text, beforeContext, afterContext }) => {
      if (scope?.kind === 'pioneer') {
        pioneerController?.handleSelectionAction?.({ action, text, beforeContext, afterContext });
      } else if (scope?.kind === 'provenance') {
        handleProvenanceSelectionAction({ action, text, beforeContext, afterContext });
      }
    },
  });
  provenanceChat = $('readerChatSidebar')
    ? createReaderChatPanel({
        mountEl: $('readerChatSidebar'),
        store: chatStore,
        toast,
        getAccountKey: () => state.activeAccount?.key || 'anon',
        onStateChange: (panelState) => {
          const streaming = Boolean(panelState?.streaming ?? panelState?.isStreaming);
          const btn = $('readerChatToggleBtn');
          if (btn) btn.classList.toggle('is-streaming', streaming);
        },
      })
    : null;
  pioneerController = createPioneerController({
    api,
    toast,
    chatStore,
    selectionPopover,
    getAccountKey: () => state.activeAccount?.key || 'anon',
    onPioneerCompleted: async (result) => {
      if (result?.starMap) {
        state.starMap = result.starMap;
      } else {
        state.starMap = await api('/api/starmap');
      }
      if (!galaxy.classList.contains('on')) {
        openGalaxy({ skipBlackHole: true });
      } else {
        pushStarMapToOriginalGalaxy({ resetCamera: result.sourceMode === 'frontier' });
      }
      const lit = result?.litPlanet;
      toast(
        result.sourceMode === 'frontier'
          ? `拓星开拓成功！「${result?.subMap?.name || '新迷雾星图'}」第一颗星球已点亮`
          : `拓星开拓成功！已在星图中点亮「${lit?.knowledgePoint || '新知识星球'}」`,
      );
      if (lit?.id && galaxyScene) {
        setTimeout(() => {
          try {
            galaxyScene.selectNodeById(lit.id);
          } catch {
            // ignore
          }
        }, 360);
      }
    },
  });
  if (planetCanvas) {
    /* 夜间第二层取自 NASA Black Marble 2016（公有领域），裁东亚区域后调色；白天层为本机生成 */
    createLiquidPlanet(
      planet,
      planetCanvas,
      new URL('./assets/planet-asia-day.webp', import.meta.url).href,
      new URL('./assets/planet-asia-night.webp', import.meta.url).href
    );
  }
  bindEvents();
  bindGalaxyGlide();
  createNodeCardFx(nodeCard);
  bindAuthGate();
  bindApiGate();
  connectSse();
  const initialHash = location.hash;
  await refreshStarMap();
  await playIntroIfNeeded();
  updateAuthChrome();
  if (!state.authenticated) {
    showAuthGate();
  } else {
    const initialApiCfg = await fetchApiConfigSafe();
    if (!isApiConfigComplete(initialApiCfg)) {
      showAuthGate();
      authSetStatus('已检测到登录状态，请先完成大模型 API 配置后继续进入。');
      await ensureApiConfiguredBeforeContinue({ account: state.activeAccount });
    }
    hideAuthGate();
    scheduleIdleGalaxyAssetPrefetch();
  }
  if (initialHash === '#galaxy') {
    if (requireAuthenticatedForGalaxy({ redirect: true })) {
      openGalaxy({ skipBlackHole: true });
    }
  } else if (initialHash === '#frontier') {
    if (requireAuthenticatedForGalaxy({ redirect: true })) {
      openGalaxy({ skipBlackHole: true });
      openFrontierModal({ tab: 'hot' });
    }
  } else if (initialHash.startsWith('#pioneer-suggestion=')) {
    if (requireAuthenticatedForGalaxy({ redirect: true })) {
      const sugId = decodeURIComponent(initialHash.slice('#pioneer-suggestion='.length));
      openGalaxy({ skipBlackHole: true });
      history.replaceState(null, '', '/#galaxy');
      if (sugId) {
        pioneerController
          .launch(
            { sourceMode: 'frontier', route: 'suggestion', suggestionId: sugId },
            pickCosmicCopy('frontier'),
          )
          .catch((err) => toast(`启动拓星失败：${err.message}`));
      }
    }
  }
}

bootstrap().catch((err) => {
  console.error(err);
  toast(`初始化失败：${err.message}`);
});
