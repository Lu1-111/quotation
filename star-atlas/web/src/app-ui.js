// Star Atlas 封面与星图控制器：
// - 封面进入分层渲染的知识星图，共用相机处理星体取景、选中和复位。
// - 数据桥接：将星图写入 Agent 生成的 star-map.json 按当前子星图（subMaps）映射为原版 galaxy.js 节点
// - 支持「星球探索」两大子模块：跃迁（Warp + 站内一体化阅读器）与开拓（Frontier 热点/自选/新领域触发 + 黑暗迷雾驱散 + 缩略图子星图切换器）
import { createAtlasOrbits } from './atlas-orbits.js?v=5';
import { createStellarRenderer, getStarSpectralProfile } from './stellar-surface.js?v=12';
import { createGalaxy, layoutAtlasPreview } from './galaxy.js?v=24';
import { createLiquidPlanet } from './planet-liquid.js';
import { createFogOverlay } from './fog-overlay.js?v=6';
import { cosmicTransition } from './cosmic-transition.js?v=2';
import { pickCosmicCopy } from './cosmic-copy.js?v=3';
import { createPioneerController } from './pioneer-ui.js?v=4';
import { createReaderChatStore, createReaderChatPanel } from './reader-chat.js?v=2';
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
    const spectral = getStarSpectralProfile(hashStarSeed(star.id || subMap?.id || star.name));
    cardCluster.textContent = `星域主星 · ${spectral.label} · ${star.domain || star.name}`;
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
        <p>目前还没有生成子星图。你可以先在数据工作台同步浏览数据，或直接点击右上角「+ 开拓新域星图」开启探索。</p>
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
  try {
    const updated = await cosmicTransition.run(
      {
        mode: isExplore ? 'frontier' : 'submap',
        ...pickCosmicCopy(isExplore ? 'frontier' : 'submap'),
        minDurationMs: 680,
      },
      async () => {
        const res = await api('/api/starmap/switch', {
          method: 'POST',
          body: { subMapId },
        });
        state.starMap = res;
        pushStarMapToOriginalGalaxy({ resetCamera: true });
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

function beginGalaxyReveal() {
  setPageInert(true);
  galaxy.setAttribute('aria-hidden', 'false');
  galaxy.classList.remove('closing');
  void galaxy.offsetWidth;
  galaxy.classList.add('on');
  pushStarMapToOriginalGalaxy();
  ensureGalaxy().start();
  galaxyBack.focus({ preventScroll: true });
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
    toast('当前账号已退出登录，请先前往观测航站登录账号后再进入专属星图');
  }
}

function requireAuthenticatedForGalaxy({ redirect = true } = {}) {
  if (state.authenticated) return true;
  if (location.hash === '#galaxy' || location.hash === '#frontier' || location.hash.startsWith('#pioneer-suggestion=')) {
    history.replaceState(null, '', '/');
  }
  toast('当前未登录账号，请先在观测航站登录知乎账号后再进入专属星图');
  if (redirect) {
    setTimeout(() => {
      cosmicTransition.navigate('/workbench', { mode: 'portal', ...pickCosmicCopy('portal') });
    }, 520);
  }
  return false;
}

async function openGalaxy({ skipBlackHole = false } = {}) {
  if (!requireAuthenticatedForGalaxy({ redirect: true })) return;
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
          mode: isExplore ? 'frontier' : 'warp',
          ...pickCosmicCopy(isExplore ? 'frontier' : 'warp'),
          minDurationMs: 760,
        },
        async () => {
          beginGalaxyReveal();
          await new Promise((r) => setTimeout(r, 120));
        },
      );
    } finally {
      bhActive = false;
    }
  } else {
    beginGalaxyReveal();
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

  await cosmicTransition.run(
    {
      mode: 'portal',
      ...pickCosmicCopy('portal'),
      forceDark: false,
      minDurationMs: 460,
    },
    async () => {
      if (galaxyScene) galaxyScene.stop();
      cleanupBlackHole();
      galaxy.classList.remove('on', 'closing');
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
  qrBox.innerHTML = '<p class="ks-empty">正在提取知乎实时扫码二维码（与数据工作台共用登录态）...</p>';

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

function bindEvents() {
  planet.addEventListener('click', () => openGalaxy());
  $('topWorkbenchBtn')?.addEventListener('click', () => {
    cosmicTransition.navigate('/workbench', { mode: 'portal', ...pickCosmicCopy('portal') });
  });
  $('galaxyConnectWorkbench')?.addEventListener('click', (e) => {
    e.preventDefault();
    cosmicTransition.navigate('/workbench', { mode: 'portal', ...pickCosmicCopy('portal') });
  });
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

async function bootstrap() {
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
    createLiquidPlanet(planet, planetCanvas, new URL('./assets/planet-second.webp', import.meta.url).href);
  }
  bindEvents();
  connectSse();
  const initialHash = location.hash;
  await refreshStarMap();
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
