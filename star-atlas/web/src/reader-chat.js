// 「璇玑 · 星冕 / ARIADNE-09」文章伴读侧栏核心控制器（双阅读器通用：拓星 STAGE 03 + 星图出处阅读器）：
// - 独立内存会话仓（按账号 + 文章隔离，LRU 保留最近 30 篇）
// - 三层星光字体呼吸引擎（L1 rAF 节奏滴灌 -> L2 已闭合/呼吸双区分离 -> L3 全量收光着陆 + Smart Follow）
// - 舰桥光学核心 SVG 控制台、神话档案抽屉、开放式天文手记对话流、星轨来源阵列与底部光束捕获输入舱
import * as cosmicCopy from './cosmic-copy.js?v=3';
import { escapeHtml, renderSafeMarkdown, sanitizeExternalUrl } from './reader-markdown.js?v=2';
import { streamSsePost } from './reader-stream.js?v=2';

const CHAT_ENDPOINT = '/api/exploration/reader/chat';
const MAX_STORE_SESSIONS = 30;
const MAX_HISTORY_SEND = 12;
const MAX_PROVENANCE_BODY_CHARS = 16_000;
const MAX_QUOTE_CHARS = 1_500;
const DRIP_INTERVAL_MS = 34;
const SMART_FOLLOW_THRESHOLD_PX = 52;
const SETTLE_DURATION_MS = 650;

const FALLBACK_COMPANION_PERSONA = {
  codeName: 'ARIADNE-09',
  name: '璇玑 · 星冕',
  fullName: 'ARIADNE-09 // 璇玑 · 星冕',
  role: '可知星域观测舱首席引航与文献解译官',
  loreTitle: '北冕金线 · 璇玑浑天仪',
  loreBody:
    '代号 ARIADNE-09 取意于北冕座阿里阿德涅的引路金线，中文名「璇玑」源自古天文浑天仪核心玉衡。她驻守于可知星域阅读观测舱，一边以逻辑金丝为你拆解晦涩长文中的论证迷宫，一边随双环星轨衔接你的前置卫星与深空联网信标。',
  greetings: [
    '星轨校准完毕。随时划选正文或向我发问，我将为你析出这篇文献的核心逻辑金线。',
    '光学核心已锁定本星文献。遇到晦涩概念、论证跳步或需要舱外对照时，随时唤我共读。',
    '观测舱伴读链路就绪。可先从下方快捷观测指令切入，或划选任意段落触发光束捕获。',
  ],
  status: {
    idle: [
      'STANDBY · 星环静候观测指令',
      'OPTICS LOCKED · 伴读核心待命中',
      'ORBIT SYNC · 已锚定当前星文坐标',
    ],
    thinking: [
      'SOLVING · 璇玑双环解算逻辑金线…',
      'CALIBRATING · 正在对齐正文与星环语境…',
    ],
    searching: [
      'DEEP SCAN · 展开深空天线检索外部信标…',
      'BEACON SWEEP · 正在跨越星域核验资料…',
    ],
    reading_sources: [
      'VERIFYING · 已捕获远方信标，正在交叉校验…',
    ],
    streaming: [
      'TX STREAM · 星光束流实时传讯中…',
      'DOWNLINK · 正在回传解译手记…',
    ],
    error: [
      'SIGNAL LOST · 通信信道遭遇扰动',
    ],
    offline: [
      'LOCAL MODE · 本星速查（未配模型）',
    ],
  },
};

const ACTION_LABELS = {
  explain: '✦ 释义破雾',
  deep: '◈ 深究脉络',
  verify: '🌐 联网查证',
  ask: '⌖ 光束捕获',
  satellite: '🛰 卫星锚定',
};

const WEB_SEARCH_MODES = [
  { id: 'auto', label: '自动', title: '由璇玑按问题需要自动决定是否联网查证' },
  { id: 'on', label: '强联', title: '强制结合外部联网资料补充延伸视角' },
  { id: 'off', label: '仅本星', title: '仅基于当前文章与前置卫星作答，不联网' },
];

const COMPANION_PERSONA = mergePersona(cosmicCopy?.COMPANION_PERSONA);

const STATE_TO_COSMIC_POOL = {
  idle: 'companionStandby',
  thinking: 'companionThink',
  searching: 'companionSearch',
  error: 'companionError',
};

function mergePersona(external) {
  if (!external || typeof external !== 'object') return FALLBACK_COMPANION_PERSONA;
  return {
    ...FALLBACK_COMPANION_PERSONA,
    ...external,
    codeName: external.callsign || external.codeName || FALLBACK_COMPANION_PERSONA.codeName,
    loreBody: external.lore || external.loreBody || FALLBACK_COMPANION_PERSONA.loreBody,
    status: {
      ...FALLBACK_COMPANION_PERSONA.status,
      ...(external.status && typeof external.status === 'object' ? external.status : {}),
    },
  };
}

function pickRandomItem(list, fallback = '') {
  if (typeof list === 'string' && list.trim()) return list.trim();
  if (!Array.isArray(list) || list.length === 0) return fallback;
  const item = list[Math.floor(Math.random() * list.length)];
  if (typeof item === 'string') return item;
  if (item && typeof item === 'object') return item.text || item.sub || item.title || item.label || fallback;
  return fallback;
}

function pickFromCosmicPool(category) {
  if (!category || typeof cosmicCopy?.pickCosmicCopy !== 'function') return null;
  try {
    const picked = cosmicCopy.pickCosmicCopy(category);
    // 防御 cosmic-copy 未知分类回退到 portal（含 kicker: 'NOOSPHERE · 渡航'）
    if (picked && typeof picked.text === 'string' && picked.text.trim()) {
      return picked.code ? `${picked.code} · ${picked.text}` : picked.text;
    }
  } catch {
    // ignore
  }
  return null;
}

function pickPersonaStatus(stateKey) {
  const cosmicLine = pickFromCosmicPool(STATE_TO_COSMIC_POOL[stateKey]);
  if (cosmicLine) return cosmicLine;
  const pool = COMPANION_PERSONA.status?.[stateKey] || FALLBACK_COMPANION_PERSONA.status[stateKey];
  return pickRandomItem(pool, FALLBACK_COMPANION_PERSONA.status.idle[0]);
}

function pickPersonaGreeting() {
  const cosmicLine = pickFromCosmicPool('companionGreeting');
  if (cosmicLine) return cosmicLine;
  return pickRandomItem(COMPANION_PERSONA.greetings, FALLBACK_COMPANION_PERSONA.greetings[0]);
}

function prefersReducedMotionNow() {
  try {
    return Boolean(typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
  } catch {
    return false;
  }
}

/**
 * 内存级文章伴读会话存储（按账号 + 文章键隔离，LRU 保留最近 30 篇）
 */
export function createReaderChatStore() {
  /** @type {Map<string, { messages: Array<any>, webSearch: 'auto'|'on'|'off', draft: string, quote: any }>} */
  const sessions = new Map();

  function makeKey(accountKey, articleKey) {
    return `${accountKey || 'anon'}::${articleKey || 'default'}`;
  }

  function createEmptySession() {
    return {
      messages: [],
      webSearch: 'auto',
      draft: '',
      quote: null,
    };
  }

  function getSession(accountKey, articleKey) {
    const key = makeKey(accountKey, articleKey);
    if (sessions.has(key)) {
      const existing = sessions.get(key);
      // 刷新 LRU 热度顺序
      sessions.delete(key);
      sessions.set(key, existing);
      return existing;
    }
    const fresh = createEmptySession();
    sessions.set(key, fresh);
    while (sessions.size > MAX_STORE_SESSIONS) {
      const oldestKey = sessions.keys().next().value;
      sessions.delete(oldestKey);
    }
    return fresh;
  }

  function clearSession(accountKey, articleKey) {
    const key = makeKey(accountKey, articleKey);
    sessions.delete(key);
  }

  function clearAll() {
    sessions.clear();
  }

  return {
    getSession,
    clearSession,
    clearAll,
  };
}

/**
 * 计算自然语块切片长度（中文 2-5 字、英文不劈开单词、绝不劈断代理对，积压 >80 字自动加速）
 * @param {string} buffer
 * @returns {number}
 */
function pickNaturalChunkLength(buffer) {
  const len = buffer.length;
  if (len === 0) return 0;

  // 优先在紧邻的段落分隔 \n\n 处整段切出，及时触发 L2 闭合提交
  const paraIdx = buffer.indexOf('\n\n');
  if (paraIdx >= 0 && paraIdx <= 12) {
    return paraIdx + 2;
  }

  let minChars = 2;
  let maxChars = 5;
  if (len > 420) {
    minChars = 24;
    maxChars = 48;
  } else if (len > 180) {
    minChars = 10;
    maxChars = 22;
  } else if (len > 80) {
    minChars = 6;
    maxChars = 13;
  }

  if (len <= minChars) return len;

  let end = Math.min(len, maxChars);

  // 若在目标区间内遇到中文标点或空白，则顺势在自然停顿点切分
  const slice = buffer.slice(minChars, end);
  const punctOffset = slice.search(/[，。！？；：、\n\s]/);
  if (punctOffset >= 0) {
    end = minChars + punctOffset + 1;
  }

  // 英文单词边界保护：避免把连续拉丁字母/数字词腰斩
  const isWordChar = (ch) => /[A-Za-z0-9_'-]/.test(ch || '');
  if (end < len && isWordChar(buffer[end - 1]) && isWordChar(buffer[end])) {
    const limit = Math.min(len, end + 14);
    let probe = end;
    while (probe < limit && isWordChar(buffer[probe])) {
      probe += 1;
    }
    end = probe;
  }

  // UTF-16 代理对保护（防止 emoji 或扩展汉字乱码）
  if (end < len) {
    const code = buffer.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) {
      end = Math.min(len, end + 1);
    }
  }

  return Math.max(1, end);
}

/**
 * 判断一段文本截至末尾是否处于未闭合围栏代码块内
 * @param {string} text
 * @returns {boolean}
 */
function endsInsideCodeFence(text) {
  let inFence = false;
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  for (const line of lines) {
    if (/^[ \t]*```/.test(line)) {
      inFence = !inFence;
    }
  }
  return inFence;
}

/**
 * 在 liveText 中查找最后一个位于围栏代码块之外的 \n\n 段落切分点
 * @param {boolean} initialInFence
 * @param {string} liveText
 * @returns {number}
 */
function findSafeBlockSplitIndex(initialInFence, liveText) {
  const norm = liveText.replace(/\r\n/g, '\n');
  let inFence = initialInFence;
  let lastSafeEnd = -1;
  let cursor = 0;

  while (cursor < norm.length) {
    const nl = norm.indexOf('\n', cursor);
    const lineEnd = nl === -1 ? norm.length : nl;
    const line = norm.slice(cursor, lineEnd);

    if (/^[ \t]*```/.test(line)) {
      inFence = !inFence;
    } else if (!inFence && line.trim() === '' && cursor > 0) {
      // 遇到非代码块内的空行，且空行后存在或已闭合当前块
      const nextPos = nl === -1 ? norm.length : nl + 1;
      if (norm.slice(0, cursor).trim().length > 0) {
        lastSafeEnd = nextPos;
      }
    }

    if (nl === -1) break;
    cursor = nl + 1;
  }

  return lastSafeEnd;
}

/**
 * 三层星光字体呼吸引擎：
 * - L1：rAF 节奏滴灌（~34ms）+ 纯 inline .breath-chunk 显现后自动拆包回 TextNode & normalize()
 * - L2：committedEl（永不重绘）+ liveEl（低频呼吸 + 菱形星核光标）双区分离
 * - L3：end() 后全量安全 Markdown 渲染并经历 650ms 收光着陆（settling -> settled）
 * - Smart Follow：距底 <52px 才自动跟底，用户上滚时不抢滚动条并通知显现「↓ 回到传讯前沿」胶囊
 */
export function createBreathStreamRenderer({
  msgEl,
  committedEl,
  liveEl,
  scrollEl,
  renderMarkdown = renderSafeMarkdown,
  onFollowChange = null,
} = {}) {
  const reducedMotion = prefersReducedMotionNow();
  let pending = '';
  let committedText = '';
  let liveText = '';
  let currentSources = [];
  let rafId = 0;
  let lastDripAt = 0;
  let ended = false;
  let destroyed = false;
  let settleTimer = null;
  let autoFollow = true;
  const unwrapTimers = new Set();

  // 构建尾部菱形星核光标
  const caretEl = document.createElement('span');
  caretEl.className = 'breath-caret';
  caretEl.setAttribute('aria-hidden', 'true');

  if (msgEl) {
    msgEl.dataset.streamState = 'streaming';
  }
  if (liveEl) {
    liveEl.innerHTML = '';
    liveEl.classList.add('breath-live-block');
    if (!reducedMotion) {
      liveEl.appendChild(caretEl);
    }
  }

  function isNearBottom() {
    if (!scrollEl) return true;
    const distance = scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight;
    return distance < SMART_FOLLOW_THRESHOLD_PX;
  }

  function notifyFollow(pinned) {
    autoFollow = pinned;
    if (typeof onFollowChange === 'function') {
      onFollowChange(!pinned);
    }
  }

  function handleScroll() {
    if (destroyed || !scrollEl) return;
    const pinned = isNearBottom();
    if (pinned !== autoFollow) {
      notifyFollow(pinned);
    }
  }

  if (scrollEl) {
    scrollEl.addEventListener('scroll', handleScroll, { passive: true });
    autoFollow = isNearBottom();
  }

  function followIfPinned() {
    if (!scrollEl || !autoFollow || destroyed) return;
    scrollEl.scrollTop = scrollEl.scrollHeight;
  }

  function scrollToBottom(smooth = false) {
    if (!scrollEl || destroyed) return;
    notifyFollow(true);
    if (smooth && !reducedMotion && typeof scrollEl.scrollTo === 'function') {
      scrollEl.scrollTo({ top: scrollEl.scrollHeight, behavior: 'smooth' });
    } else {
      scrollEl.scrollTop = scrollEl.scrollHeight;
    }
  }

  function clearUnwrapTimers() {
    for (const id of unwrapTimers) {
      clearTimeout(id);
    }
    unwrapTimers.clear();
  }

  function unwrapChunkSpan(span) {
    if (!span || !liveEl || !span.isConnected || span.parentNode !== liveEl) return;
    const textNode = document.createTextNode(span.textContent || '');
    liveEl.replaceChild(textNode, span);
    liveEl.normalize();
  }

  function appendLiveChunk(chunkText) {
    if (!liveEl || !chunkText) return;
    const anchor = caretEl.parentNode === liveEl ? caretEl : null;

    if (reducedMotion) {
      const node = document.createTextNode(chunkText);
      liveEl.insertBefore(node, anchor);
      liveEl.normalize();
      return;
    }

    const span = document.createElement('span');
    span.className = 'breath-chunk';
    span.textContent = chunkText;
    liveEl.insertBefore(span, anchor);

    let done = false;
    let fallbackTimer = null;
    const finish = () => {
      if (done) return;
      done = true;
      if (fallbackTimer !== null) {
        clearTimeout(fallbackTimer);
        unwrapTimers.delete(fallbackTimer);
        fallbackTimer = null;
      }
      unwrapChunkSpan(span);
    };

    span.addEventListener('animationend', finish, { once: true });
    fallbackTimer = setTimeout(finish, 480);
    unwrapTimers.add(fallbackTimer);
  }

  function tryCommitClosedBlocks() {
    if (!committedEl || !liveEl || !liveText.includes('\n')) return;
    const inFenceAtStart = endsInsideCodeFence(committedText);
    const splitAt = findSafeBlockSplitIndex(inFenceAtStart, liveText);
    if (splitAt <= 0) return;

    const normalizedLive = liveText.replace(/\r\n/g, '\n');
    const closedPart = normalizedLive.slice(0, splitAt);
    const tailPart = normalizedLive.slice(splitAt);

    committedText += closedPart;
    liveText = tailPart;

    const segHtml = renderMarkdown(closedPart, { streaming: true, sources: currentSources });
    if (segHtml) {
      const segWrap = document.createElement('div');
      segWrap.className = 'rc-md-segment';
      segWrap.innerHTML = segHtml;
      committedEl.appendChild(segWrap);
    }

    // 清理旧的实时尾段，仅保留未闭合残余文本与光标
    clearUnwrapTimers();
    liveEl.innerHTML = '';
    if (tailPart) {
      liveEl.appendChild(document.createTextNode(tailPart));
    }
    if (!reducedMotion) {
      liveEl.appendChild(caretEl);
    }
  }

  function dripOnce() {
    if (!pending) return;
    const count = reducedMotion ? pending.length : pickNaturalChunkLength(pending);
    const chunk = pending.slice(0, count);
    pending = pending.slice(count);

    liveText += chunk;
    appendLiveChunk(chunk);
    tryCommitClosedBlocks();
    followIfPinned();
  }

  function tick(now) {
    rafId = 0;
    if (destroyed || ended) return;
    if (!pending) return;

    if (reducedMotion || now - lastDripAt >= DRIP_INTERVAL_MS) {
      lastDripAt = now;
      dripOnce();
    }

    if (pending) {
      rafId = requestAnimationFrame(tick);
    }
  }

  function scheduleLoop() {
    if (destroyed || ended || rafId) return;
    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(tick);
    } else {
      dripOnce();
    }
  }

  function push(deltaText) {
    if (destroyed || ended || !deltaText) return;
    pending += String(deltaText);
    if (reducedMotion) {
      dripOnce();
    } else {
      scheduleLoop();
    }
  }

  function setSources(sources) {
    if (Array.isArray(sources)) {
      currentSources = sources;
    }
  }

  function finishStream({ finalText = null, sources = null } = {}) {
    if (destroyed || ended) return;
    ended = true;

    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    clearUnwrapTimers();

    if (pending) {
      liveText += pending;
      pending = '';
    }

    const combined = `${committedText}${liveText}`;
    const resolvedText =
      typeof finalText === 'string' && finalText.length > 0 ? finalText : combined;
    const resolvedSources = Array.isArray(sources) ? sources : currentSources;

    if (committedEl) {
      committedEl.innerHTML = renderMarkdown(resolvedText, {
        streaming: false,
        sources: resolvedSources,
      });
    }
    if (liveEl) {
      liveEl.innerHTML = '';
      liveEl.classList.remove('breath-live-block');
    }

    if (msgEl) {
      if (reducedMotion) {
        msgEl.dataset.streamState = 'settled';
      } else {
        msgEl.dataset.streamState = 'settling';
        settleTimer = setTimeout(() => {
          settleTimer = null;
          if (!destroyed && msgEl) {
            msgEl.dataset.streamState = 'settled';
          }
        }, SETTLE_DURATION_MS);
      }
    }

    followIfPinned();
    if (scrollEl) {
      scrollEl.removeEventListener('scroll', handleScroll);
    }
  }

  function abort() {
    finishStream({});
  }

  function getText() {
    return `${committedText}${liveText}${pending}`;
  }

  function destroy() {
    destroyed = true;
    ended = true;
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (settleTimer !== null) {
      clearTimeout(settleTimer);
      settleTimer = null;
    }
    clearUnwrapTimers();
    if (scrollEl) {
      scrollEl.removeEventListener('scroll', handleScroll);
    }
  }

  return {
    push,
    setSources,
    end: finishStream,
    abort,
    getText,
    scrollToBottom,
    destroy,
  };
}

let botCoreSvgUid = 0;

/**
 * 构建 56×56 璇玑光学核心纯矢量 SVG（含刻度星冕环、-13° 北冕倾斜环与伴星点、雷达双弧、琥珀/星海蓝双瞳核与 5 根微声纹光栅）
 * 使用实例唯一渐变 ID，避免双阅读器并行挂载且其一 hidden 时 SVG url(#id) 解析失效
 */
function buildBotCoreSvgHtml() {
  const uid = ++botCoreSvgUid;
  const amberId = `rcPupilAmber_${uid}`;
  const blueId = `rcPupilBlue_${uid}`;
  const lensId = `rcLensBg_${uid}`;
  return `
    <svg class="bot-core-svg" viewBox="0 0 56 56" width="56" height="56" aria-hidden="true" focusable="false">
      <defs>
        <radialGradient id="${amberId}" cx="45%" cy="42%" r="58%">
          <stop offset="0%" stop-color="#fff4d2"/>
          <stop offset="52%" stop-color="#ffd27a"/>
          <stop offset="100%" stop-color="#a86e18" stop-opacity="0.2"/>
        </radialGradient>
        <radialGradient id="${blueId}" cx="50%" cy="48%" r="55%">
          <stop offset="0%" stop-color="#e3f3ff"/>
          <stop offset="56%" stop-color="#8ccaff"/>
          <stop offset="100%" stop-color="#2a6ca8" stop-opacity="0.22"/>
        </radialGradient>
        <radialGradient id="${lensId}" cx="50%" cy="42%" r="56%">
          <stop offset="0%" stop-color="#19233a"/>
          <stop offset="100%" stop-color="#070b14"/>
        </radialGradient>
      </defs>

      <!-- 雷达扩散波纹（检索态激活） -->
      <circle class="bot-radar-wave w1" cx="28" cy="28" r="15" fill="none"/>
      <circle class="bot-radar-wave w2" cx="28" cy="28" r="15" fill="none"/>

      <!-- 外刻度星冕环 -->
      <g class="bot-ring-outer">
        <circle cx="28" cy="28" r="24.5" fill="none" stroke="rgba(255,210,122,0.34)" stroke-width="0.9" stroke-dasharray="2.4 3.4"/>
        <circle cx="28" cy="28" r="21.5" fill="none" stroke="rgba(140,202,255,0.2)" stroke-width="0.7"/>
        <path d="M28 2.2v3M28 50.8v3M2.2 28h3M50.8 28h3" stroke="rgba(255,230,184,0.58)" stroke-width="1" stroke-linecap="round"/>
      </g>

      <!-- -13deg 北冕倾斜环与伴行光点 -->
      <g class="bot-ring-corona" transform="rotate(-13 28 28)">
        <ellipse cx="28" cy="28" rx="23.5" ry="9.2" fill="none" stroke="rgba(255,210,122,0.44)" stroke-width="0.95"/>
        <circle class="bot-orbit-dot" cx="51.2" cy="28" r="2.1" fill="#ffe6b8"/>
      </g>

      <!-- 雷达扫频双弧 -->
      <g class="bot-radar-arcs">
        <path class="bot-radar-arc-a" d="M 14 14 A 19.8 19.8 0 0 1 42 14" fill="none" stroke="#8ccaff" stroke-width="1.35" stroke-linecap="round"/>
        <path class="bot-radar-arc-b" d="M 42 42 A 19.8 19.8 0 0 1 14 42" fill="none" stroke="#ffd27a" stroke-width="1.15" stroke-linecap="round"/>
      </g>

      <!-- 光学镜筒与双瞳核 -->
      <circle cx="28" cy="28" r="13.5" fill="url(#${lensId})" stroke="rgba(255,255,255,0.18)" stroke-width="1"/>
      <circle cx="28" cy="28" r="10.4" fill="none" stroke="rgba(255,210,122,0.32)" stroke-width="0.75" stroke-dasharray="5 3"/>

      <g class="bot-pupil-group">
        <circle class="bot-pupil-amber" cx="28" cy="28" r="7.2" fill="url(#${amberId})"/>
        <circle class="bot-pupil-blue" cx="28" cy="28" r="4.1" fill="url(#${blueId})"/>
        <circle class="bot-pupil-core" cx="28" cy="28" r="2.0" fill="#fff9ea"/>
        <circle class="bot-pupil-glint" cx="25.6" cy="25.5" r="1.1" fill="#ffffff" opacity="0.9"/>
      </g>

      <!-- 5 根微声纹光栅 -->
      <g class="bot-voice-bars" aria-hidden="true">
        <rect class="bot-vbar b1" x="20.5" y="43.5" width="2" height="4" rx="1"/>
        <rect class="bot-vbar b2" x="23.8" y="42.5" width="2" height="5" rx="1"/>
        <rect class="bot-vbar b3" x="27.1" y="41.5" width="2" height="6" rx="1"/>
        <rect class="bot-vbar b4" x="30.4" y="42.5" width="2" height="5" rx="1"/>
        <rect class="bot-vbar b5" x="33.7" y="43.5" width="2" height="4" rx="1"/>
      </g>
    </svg>
  `;
}

function copyTextToClipboard(text) {
  const value = String(text ?? '');
  if (!value) return Promise.resolve(false);
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    return navigator.clipboard
      .writeText(value)
      .then(() => true)
      .catch(() => fallbackCopyText(value));
  }
  return Promise.resolve(fallbackCopyText(value));
}

function fallbackCopyText(value) {
  try {
    const ta = document.createElement('textarea');
    ta.value = value;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function createId(prefix = 'msg') {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function normalizeQuoteInput(raw) {
  if (!raw) return null;
  if (typeof raw === 'string') {
    const text = raw.replace(/\s+/g, ' ').trim().slice(0, MAX_QUOTE_CHARS);
    return text ? { text, beforeContext: '', afterContext: '', action: 'ask', label: ACTION_LABELS.ask } : null;
  }
  if (typeof raw === 'object') {
    const text = String(raw.text || '').replace(/\s+/g, ' ').trim().slice(0, MAX_QUOTE_CHARS);
    if (!text) return null;
    const action = String(raw.action || 'ask');
    return {
      text,
      beforeContext: String(raw.beforeContext || '').slice(0, 80),
      afterContext: String(raw.afterContext || '').slice(0, 80),
      action,
      label: String(raw.label || ACTION_LABELS[action] || ACTION_LABELS.ask),
    };
  }
  return null;
}

/**
 * 构建星轨来源阵列（严格净化外链 URL，支持点击正文 [W1] 角标展开并高亮）
 * @param {Array<any>} sources
 * @param {string | null} notice
 */
function buildOrbitSourcesEl(sources, notice = null) {
  const list = Array.isArray(sources) ? sources : [];
  if (list.length === 0 && !notice) return null;

  const details = document.createElement('details');
  details.className = 'orbit-sources';

  const summary = document.createElement('summary');
  summary.className = 'orbit-sources-head';

  const titleSpan = document.createElement('span');
  titleSpan.className = 'orbit-sources-title';
  titleSpan.textContent =
    list.length > 0
      ? `✦ 星轨来源阵列 · ${list.length} 条外部信标`
      : '✦ 星轨检索遥测';

  const metaSpan = document.createElement('span');
  metaSpan.className = 'orbit-sources-chevron';
  metaSpan.textContent = list.length > 0 ? '展开查阅' : '状态';

  summary.append(titleSpan, metaSpan);
  details.appendChild(summary);

  const body = document.createElement('div');
  body.className = 'orbit-sources-list';

  if (notice) {
    const noteEl = document.createElement('p');
    noteEl.className = 'orbit-sources-notice';
    noteEl.textContent = notice;
    body.appendChild(noteEl);
  }

  for (let i = 0; i < list.length; i += 1) {
    const src = list[i];
    if (!src || typeof src !== 'object') continue;
    const refId = String(src.refId || `W${i + 1}`).toUpperCase();
    const isWiki = src.sourceType === 'wiki';

    const card = document.createElement('article');
    card.className = 'orbit-source-card';
    card.dataset.ref = refId;

    const topRow = document.createElement('div');
    topRow.className = 'orbit-source-top';

    const refBadge = document.createElement('span');
    refBadge.className = 'orbit-source-ref';
    refBadge.textContent = `[${refId}]`;

    const originBadge = document.createElement('span');
    originBadge.className = `orbit-source-origin${isWiki ? ' is-wiki' : ' is-zhihu'}`;
    originBadge.textContent = isWiki ? '百科' : '知乎';

    topRow.append(refBadge, originBadge);

    const safeUrl = sanitizeExternalUrl(src.url);
    if (safeUrl) {
      const link = document.createElement('a');
      link.className = 'orbit-source-link';
      link.href = safeUrl;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = `${src.title || '参考信标'} ↗`;
      topRow.appendChild(link);
    } else {
      const titleNode = document.createElement('span');
      titleNode.className = 'orbit-source-link is-plain';
      titleNode.textContent = src.title || '参考信标';
      topRow.appendChild(titleNode);
    }

    card.appendChild(topRow);

    const metricsParts = [];
    if (src.author) metricsParts.push(String(src.author));
    if (src.voteCount != null && Number.isFinite(Number(src.voteCount))) {
      metricsParts.push(`赞同 ${src.voteCount}`);
    }
    if (metricsParts.length > 0) {
      const metaLine = document.createElement('p');
      metaLine.className = 'orbit-source-meta';
      metaLine.textContent = metricsParts.join(' · ');
      card.appendChild(metaLine);
    }

    if (src.excerpt) {
      const excerptEl = document.createElement('p');
      excerptEl.className = 'orbit-source-excerpt';
      excerptEl.textContent = String(src.excerpt);
      card.appendChild(excerptEl);
    }

    body.appendChild(card);
  }

  details.appendChild(body);
  return details;
}

/**
 * 创建「璇玑 · 星冕 / ARIADNE-09」舰桥伴读侧栏控制台
 * @param {{
 *   mountEl: HTMLElement,
 *   store?: ReturnType<typeof createReaderChatStore>,
 *   toast?: (msg: string) => void,
 *   getAccountKey?: () => string,
 *   onStateChange?: (state: { botState: string, streaming: boolean, hasMessages: boolean, articleKey: string }) => void
 * }} [options]
 */
export function createReaderChatPanel({
  mountEl,
  store = createReaderChatStore(),
  toast = () => {},
  getAccountKey = () => 'anon',
  onStateChange = null,
} = {}) {
  if (!mountEl) {
    throw new Error('createReaderChatPanel 需要有效的 mountEl 挂载容器。');
  }

  let context = {
    mode: 'provenance',
    pioneerSessionId: null,
    articleKey: 'default',
    articleTarget: null,
    article: null,
    planetId: null,
    planetContext: null,
    satellites: [],
    readSatelliteIds: [],
    focusSatelliteId: null,
    fullContentLoaded: true,
    articleBodyEl: null,
    questionDetailEl: null,
    getArticlePlainText: null,
  };

  let botState = 'idle';
  let streaming = false;
  let activeTurn = null;
  let activeRequestSeq = 0;
  let destroyed = false;
  let loreOpen = false;

  // 渲染舰桥主壳 DOM
  mountEl.innerHTML = `
    <div class="rc-bridge-shell" data-bot-state="idle">
      <span class="rc-hud-corner tl" aria-hidden="true"></span>
      <span class="rc-hud-corner tr" aria-hidden="true"></span>
      <span class="rc-hud-corner bl" aria-hidden="true"></span>
      <span class="rc-hud-corner br" aria-hidden="true"></span>
      <span class="rc-astro-ruler" aria-hidden="true"></span>

      <header class="rc-bridge-head">
        <div class="bot-core-wrap" aria-hidden="true">
          ${buildBotCoreSvgHtml()}
        </div>
        <div class="rc-bridge-id">
          <div class="rc-nameplate">
            <span class="rc-nameplate-code">${escapeHtml(COMPANION_PERSONA.codeName || 'ARIADNE-09')}</span>
            <span class="rc-nameplate-sep" aria-hidden="true">//</span>
            <span class="rc-nameplate-cn">${escapeHtml(COMPANION_PERSONA.name || '璇玑 · 星冕')}</span>
          </div>
          <div class="rc-telemetry-row">
            <span class="rc-status-dot" aria-hidden="true"></span>
            <span class="rc-status-text"></span>
          </div>
        </div>
        <div class="rc-head-actions">
          <button type="button" class="rc-head-btn" data-role="lore-toggle" aria-expanded="false" title="展开舰载档案与语境遥测">✦ 舰载档案</button>
          <button type="button" class="rc-head-btn" data-role="reset-chat" title="清空当前文章对话记录">↺ 重置对话</button>
        </div>
      </header>

      <section class="rc-lore-drawer" hidden aria-label="璇玑舰载档案与上下文遥测">
        <div class="rc-lore-story">
          <span class="rc-lore-kicker">SHIPBOARD ARCHIVE · ${escapeHtml(COMPANION_PERSONA.loreTitle || '北冕金线 · 璇玑浑天仪')}</span>
          <p class="rc-lore-text">${escapeHtml(COMPANION_PERSONA.loreBody || FALLBACK_COMPANION_PERSONA.loreBody)}</p>
        </div>
        <div class="rc-telemetry-chips" data-role="telemetry-chips"></div>
      </section>

      <div class="rc-messages-wrap">
        <div class="rc-messages" role="log" aria-live="polite" aria-label="璇玑伴读航行日志"></div>
        <button type="button" class="rc-jump-latest" hidden>↓ 回到传讯前沿</button>
      </div>

      <footer class="rc-composer-dock">
        <div class="capture-card" hidden>
          <div class="capture-card-main">
            <span class="capture-badge">⌖ 光束捕获</span>
            <p class="capture-text"></p>
          </div>
          <button type="button" class="capture-clear-btn" aria-label="清除引用摘录" title="清除引用摘录">×</button>
        </div>

        <div class="rc-input-wrap">
          <textarea class="rc-input" rows="1" maxlength="2000" placeholder="向璇玑发问，或划选正文光束捕获追问…（Enter 发送，Shift+Enter 换行）" aria-label="向璇玑提问"></textarea>
        </div>

        <div class="rc-composer-bar">
          <div class="rc-web-toggle" role="radiogroup" aria-label="联网搜索模式">
            ${WEB_SEARCH_MODES.map(
              (m) =>
                `<button type="button" class="rc-web-opt${m.id === 'auto' ? ' is-active' : ''}" role="radio" aria-checked="${m.id === 'auto' ? 'true' : 'false'}" data-web-mode="${m.id}" title="${escapeHtml(m.title)}">${escapeHtml(m.label)}</button>`,
            ).join('')}
          </div>
          <button type="button" class="rc-send-btn">发送 ✦</button>
        </div>
      </footer>
    </div>
  `;

  const shellEl = mountEl.querySelector('.rc-bridge-shell');
  const statusTextEl = mountEl.querySelector('.rc-status-text');
  const loreToggleBtn = mountEl.querySelector('[data-role="lore-toggle"]');
  const resetBtn = mountEl.querySelector('[data-role="reset-chat"]');
  const loreDrawerEl = mountEl.querySelector('.rc-lore-drawer');
  const telemetryChipsEl = mountEl.querySelector('[data-role="telemetry-chips"]');
  const messagesEl = mountEl.querySelector('.rc-messages');
  const jumpLatestBtn = mountEl.querySelector('.rc-jump-latest');
  const captureCardEl = mountEl.querySelector('.capture-card');
  const captureBadgeEl = mountEl.querySelector('.capture-badge');
  const captureTextEl = mountEl.querySelector('.capture-text');
  const captureClearBtn = mountEl.querySelector('.capture-clear-btn');
  const inputEl = mountEl.querySelector('.rc-input');
  const webToggleEl = mountEl.querySelector('.rc-web-toggle');
  const sendBtn = mountEl.querySelector('.rc-send-btn');

  function resolveAccountKey() {
    try {
      return String((typeof getAccountKey === 'function' ? getAccountKey() : 'anon') || 'anon');
    } catch {
      return 'anon';
    }
  }

  function resolveArticleKey(ctx = context) {
    return String(ctx?.articleKey || ctx?.article?.key || ctx?.pioneerSessionId || 'default');
  }

  function currentSession() {
    return store.getSession(resolveAccountKey(), resolveArticleKey());
  }

  function emitStateChange() {
    if (typeof onStateChange === 'function') {
      const sess = currentSession();
      onStateChange({
        botState,
        streaming,
        hasMessages: Array.isArray(sess.messages) && sess.messages.length > 0,
        articleKey: resolveArticleKey(),
      });
    }
  }

  function setBotState(nextState, customStatusText = null) {
    botState = nextState || 'idle';
    if (shellEl) {
      shellEl.dataset.botState = botState;
    }
    if (statusTextEl) {
      statusTextEl.textContent = customStatusText || pickPersonaStatus(botState);
    }
    emitStateChange();
  }

  function syncSendButtonUI() {
    if (!sendBtn) return;
    if (streaming) {
      sendBtn.classList.add('is-abort');
      sendBtn.textContent = '■ 中止传输';
      sendBtn.setAttribute('aria-label', '中止当前传输');
    } else {
      sendBtn.classList.remove('is-abort');
      sendBtn.textContent = '发送 ✦';
      sendBtn.setAttribute('aria-label', '发送提问');
    }
  }

  function syncWebSearchUI(mode) {
    const active = ['auto', 'on', 'off'].includes(mode) ? mode : 'auto';
    if (!webToggleEl) return;
    webToggleEl.dataset.activeMode = active;
    webToggleEl.querySelectorAll('.rc-web-opt').forEach((btn) => {
      const isMatch = btn.dataset.webMode === active;
      btn.classList.toggle('is-active', isMatch);
      btn.setAttribute('aria-checked', isMatch ? 'true' : 'false');
    });
  }

  function autoResizeInput() {
    if (!inputEl) return;
    inputEl.style.height = 'auto';
    const nextH = Math.min(128, Math.max(38, inputEl.scrollHeight));
    inputEl.style.height = `${nextH}px`;
  }

  function syncQuoteUI() {
    const sess = currentSession();
    const quote = sess.quote;
    if (!captureCardEl || !captureTextEl || !captureBadgeEl) return;
    if (!quote || !quote.text) {
      captureCardEl.hidden = true;
      captureTextEl.textContent = '';
      return;
    }
    captureBadgeEl.textContent = quote.label || ACTION_LABELS[quote.action] || ACTION_LABELS.ask;
    captureTextEl.textContent = quote.text;
    captureTextEl.title = quote.text;
    captureCardEl.hidden = false;
  }

  function renderTelemetry() {
    if (!telemetryChipsEl) return;
    telemetryChipsEl.innerHTML = '';

    const chips = [];
    const modeLabel = context.mode === 'pioneer' ? '拓星 STAGE 03' : '星图出处重读';
    chips.push({ key: '模式', val: modeLabel, tone: 'amber' });

    const articleTitle = String(context.article?.title || '').trim();
    if (articleTitle) {
      chips.push({
        key: '已锚定文献',
        val: articleTitle.length > 26 ? `${articleTitle.slice(0, 26)}…` : articleTitle,
      });
    }

    const planetName = context.planetContext?.knowledgePoint || '';
    const domainName = context.planetContext?.domain || '';
    if (planetName || domainName) {
      chips.push({
        key: '星球领域',
        val: [domainName, planetName].filter(Boolean).join(' · '),
        tone: 'blue',
      });
    }

    const sats = Array.isArray(context.satellites) ? context.satellites : [];
    if (sats.length > 0) {
      const readSet = new Set(Array.isArray(context.readSatelliteIds) ? context.readSatelliteIds : []);
      const readCount = sats.filter((s) => s?.read || readSet.has(s?.id)).length;
      chips.push({
        key: '知识卫星',
        val: `已载入 ${sats.length} 颗（${readCount} 已阅）`,
        tone: readCount === sats.length ? 'mint' : 'amber',
      });
    }

    if (context.fullContentLoaded === false) {
      chips.push({ key: '正文态', val: '未登录节选预览', tone: 'warn' });
    }

    for (const item of chips) {
      const chip = document.createElement('span');
      chip.className = `rc-tele-chip${item.tone ? ` is-${item.tone}` : ''}`;
      const kSpan = document.createElement('em');
      kSpan.textContent = item.key;
      const vSpan = document.createElement('strong');
      vSpan.textContent = item.val;
      chip.append(kSpan, vSpan);
      telemetryChipsEl.appendChild(chip);
    }
  }

  function buildQuickPresets() {
    const presets = [
      {
        label: '3 句话提炼核心结论',
        prompt: '请用 3 句话提炼这篇文章最核心的结论与关键依据。',
      },
      {
        label: '梳理本文论证脉络',
        prompt: '请按层次梳理这篇文章的论证脉络、关键论据以及作者隐含的前提假设。',
      },
      {
        label: '结合我的前置盲区解惑',
        prompt: '请结合我可能存在的前置知识盲区，用直觉类比把这篇文章最难理解的核心机理讲透。',
      },
      {
        label: '🌐 联网补充延伸视角',
        prompt: '请结合外部联网资料，为本文核心观点补充延伸视角、反方讨论或近期进展。',
        webSearchOverride: 'on',
      },
    ];

    const sats = Array.isArray(context.satellites) ? context.satellites : [];
    const readSet = new Set(Array.isArray(context.readSatelliteIds) ? context.readSatelliteIds : []);
    const firstUnread = sats.find((s) => s && !s.read && !readSet.has(s.id));
    if (firstUnread?.name) {
      const shortName = firstUnread.name.length > 14 ? `${firstUnread.name.slice(0, 14)}…` : firstUnread.name;
      presets.push({
        label: `🛰 结合「${shortName}」解读正文`,
        prompt: `我还未阅读前置卫星「${firstUnread.name}」，请先用通俗方式补齐它的核心直觉，再说明它如何衔接到本文论述中。`,
        focusSatelliteId: firstUnread.id,
      });
    }

    return presets;
  }

  function renderEmptyBrief() {
    const wrap = document.createElement('section');
    wrap.className = 'rc-empty-brief';

    for (const pos of ['tl', 'tr', 'bl', 'br']) {
      const corner = document.createElement('span');
      corner.className = `rc-brief-corner ${pos}`;
      corner.setAttribute('aria-hidden', 'true');
      wrap.appendChild(corner);
    }

    const kicker = document.createElement('p');
    kicker.className = 'rc-brief-kicker';
    kicker.textContent = 'BRIDGE BRIEFING // 舰桥初遇简报';

    const greeting = document.createElement('p');
    greeting.className = 'rc-brief-greeting';
    greeting.textContent = pickPersonaGreeting();

    wrap.append(kicker, greeting);

    const articleTitle = String(context.article?.title || '').trim();
    if (articleTitle) {
      const anchorNote = document.createElement('p');
      anchorNote.className = 'rc-brief-anchor';
      anchorNote.textContent = `当前锚定：《${articleTitle.length > 34 ? `${articleTitle.slice(0, 34)}…` : articleTitle}》`;
      wrap.appendChild(anchorNote);
    }

    const grid = document.createElement('div');
    grid.className = 'rc-preset-grid';

    for (const item of buildQuickPresets()) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `rc-preset-chip${item.webSearchOverride === 'on' ? ' is-web' : ''}${item.focusSatelliteId ? ' is-sat' : ''}`;
      btn.textContent = item.label;
      btn.addEventListener('click', () => {
        submitPresetQuestion({
          prompt: item.prompt,
          webSearchOverride: item.webSearchOverride,
          focusSatelliteId: item.focusSatelliteId,
        });
      });
      grid.appendChild(btn);
    }

    wrap.appendChild(grid);
    return wrap;
  }

  function createUserMessageEl(msg) {
    const item = document.createElement('article');
    item.className = 'rc-msg is-user';
    item.dataset.msgId = msg.id || '';

    if (msg.quote?.text) {
      const quoteBox = document.createElement('div');
      quoteBox.className = 'rc-msg-quote';
      const qLabel = document.createElement('span');
      qLabel.className = 'rc-msg-quote-label';
      qLabel.textContent = msg.quote.label || ACTION_LABELS[msg.quote.action] || ACTION_LABELS.ask;
      const qText = document.createElement('p');
      qText.className = 'rc-msg-quote-text';
      qText.textContent = msg.quote.text;
      quoteBox.append(qLabel, qText);
      item.appendChild(quoteBox);
    }

    const textEl = document.createElement('p');
    textEl.className = 'rc-msg-user-text';
    textEl.textContent = String(msg.content || '');
    item.appendChild(textEl);

    return item;
  }

  function createAssistantMessageEl(msg, { isLive = false } = {}) {
    const item = document.createElement('article');
    item.className = 'rc-msg is-assistant';
    item.dataset.msgId = msg.id || '';
    item.dataset.streamState = isLive ? 'streaming' : 'settled';

    const rail = document.createElement('span');
    rail.className = 'rc-msg-rail';
    rail.setAttribute('aria-hidden', 'true');

    const inner = document.createElement('div');
    inner.className = 'rc-msg-inner';

    // 顶部徽标 + 复制按钮
    const head = document.createElement('div');
    head.className = 'rc-msg-head';

    const badgeWrap = document.createElement('div');
    badgeWrap.className = 'rc-msg-badge-wrap';

    const badge = document.createElement('span');
    badge.className = 'rc-msg-badge';
    badge.textContent = `✦ ${COMPANION_PERSONA.codeName || 'ARIADNE-09'}`;
    badgeWrap.appendChild(badge);

    const modeTag = document.createElement('span');
    modeTag.className = 'rc-msg-mode-tag';
    if (msg.replyMode === 'fallback_rules') {
      modeTag.textContent = '本星速查';
      modeTag.hidden = false;
    } else if (msg.aborted) {
      modeTag.textContent = '已中止';
      modeTag.hidden = false;
    } else {
      modeTag.hidden = true;
    }
    badgeWrap.appendChild(modeTag);

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'rc-copy-btn';
    copyBtn.textContent = '复制';
    copyBtn.setAttribute('aria-label', '复制此条回复');
    copyBtn.addEventListener('click', async () => {
      const ok = await copyTextToClipboard(msg.content || '');
      if (ok) {
        copyBtn.textContent = '✓ 已复制';
        copyBtn.classList.add('is-copied');
        toast?.('已复制璇玑回复');
        setTimeout(() => {
          copyBtn.textContent = '复制';
          copyBtn.classList.remove('is-copied');
        }, 1600);
      }
    });

    head.append(badgeWrap, copyBtn);

    // 实时检索/推理脉冲状态条
    const liveStatusEl = document.createElement('div');
    liveStatusEl.className = 'rc-live-status';
    liveStatusEl.hidden = !isLive;
    liveStatusEl.innerHTML = `<span class="rc-live-pulse" aria-hidden="true"></span><span class="rc-live-label"></span>`;

    // 三层星光呼吸正文区
    const body = document.createElement('div');
    body.className = 'rc-msg-body';

    const committedEl = document.createElement('div');
    committedEl.className = 'rc-md-committed';

    const liveEl = document.createElement('div');
    liveEl.className = 'rc-md-live';

    if (!isLive && msg.content) {
      committedEl.innerHTML = renderSafeMarkdown(msg.content, {
        streaming: false,
        sources: msg.sources || [],
      });
    }

    body.append(committedEl, liveEl);

    // 错误提示槽
    const errorSlot = document.createElement('div');
    errorSlot.className = 'rc-msg-error';
    errorSlot.hidden = !msg.error;
    if (msg.error) {
      renderErrorSlot(errorSlot, msg.error, msg.retryMeta);
    }

    // 来源阵列槽
    const sourcesSlot = document.createElement('div');
    sourcesSlot.className = 'rc-sources-slot';
    if (!isLive && ((msg.sources && msg.sources.length > 0) || msg.sourceNotice)) {
      const sourcesNode = buildOrbitSourcesEl(msg.sources, msg.sourceNotice);
      if (sourcesNode) sourcesSlot.appendChild(sourcesNode);
    }

    inner.append(head, liveStatusEl, body, errorSlot, sourcesSlot);
    item.append(rail, inner);

    return {
      el: item,
      modeTag,
      liveStatusEl,
      liveLabelEl: liveStatusEl.querySelector('.rc-live-label'),
      committedEl,
      liveEl,
      errorSlot,
      sourcesSlot,
    };
  }

  function renderErrorSlot(errorSlot, errorMessage, retryMeta = null) {
    if (!errorSlot) return;
    errorSlot.innerHTML = '';
    errorSlot.hidden = false;

    const p = document.createElement('p');
    p.className = 'rc-msg-error-text';
    p.textContent = String(errorMessage || '信号连接失败，请稍后重试。');
    errorSlot.appendChild(p);

    if (retryMeta?.prompt) {
      const retryBtn = document.createElement('button');
      retryBtn.type = 'button';
      retryBtn.className = 'rc-retry-btn';
      retryBtn.textContent = '↻ 重试本次传讯';
      retryBtn.addEventListener('click', () => {
        if (streaming) return;
        retryLastErrorTurn(retryMeta);
      });
      errorSlot.appendChild(retryBtn);
    }
  }

  function renderAllMessages({ scrollToEnd = true } = {}) {
    if (!messagesEl) return;
    const sess = currentSession();
    messagesEl.innerHTML = '';

    if (!sess.messages || sess.messages.length === 0) {
      messagesEl.appendChild(renderEmptyBrief());
      if (jumpLatestBtn) jumpLatestBtn.hidden = true;
      return;
    }

    for (const msg of sess.messages) {
      if (msg.role === 'user') {
        messagesEl.appendChild(createUserMessageEl(msg));
      } else {
        const built = createAssistantMessageEl(msg, { isLive: false });
        messagesEl.appendChild(built.el);
      }
    }

    if (scrollToEnd) {
      messagesEl.scrollTop = messagesEl.scrollHeight;
      if (jumpLatestBtn) jumpLatestBtn.hidden = true;
    }
  }

  /**
   * 为 provenance 出处模式提取兜底正文纯文本（<= 16000 字）
   */
  function extractProvenanceFallbackText() {
    if (context.mode === 'pioneer') return { contentText: '', questionDetailText: '' };

    let contentText = '';
    if (typeof context.getArticlePlainText === 'function') {
      try {
        contentText = String(context.getArticlePlainText() || '');
      } catch {
        contentText = '';
      }
    }
    if (!contentText && context.article?.contentText) {
      contentText = String(context.article.contentText);
    }
    if (!contentText) {
      const bodyEl = context.articleBodyEl || document.getElementById('readerArticleBody');
      if (bodyEl) {
        contentText = String(bodyEl.innerText || bodyEl.textContent || '');
      }
    }

    let questionDetailText = '';
    if (context.article?.questionDetailText) {
      questionDetailText = String(context.article.questionDetailText);
    } else {
      const qEl = context.questionDetailEl || document.getElementById('readerQuestionDetail');
      if (qEl && !qEl.hidden) {
        questionDetailText = String(qEl.innerText || qEl.textContent || '');
      }
    }

    return {
      contentText: contentText.trim().slice(0, MAX_PROVENANCE_BODY_CHARS),
      questionDetailText: questionDetailText.trim().slice(0, 1200),
    };
  }

  /**
   * 组装 POST /api/exploration/reader/chat 请求体
   */
  function buildChatRequestBody({ historyMessages, quote, webSearch, focusSatelliteId }) {
    const mode = context.mode === 'pioneer' && context.pioneerSessionId ? 'pioneer' : 'provenance';
    const articleKey = resolveArticleKey();
    const rawArt = context.article && typeof context.article === 'object' ? context.article : null;

    const articleCompact = rawArt
      ? {
          key: String(rawArt.key || articleKey || ''),
          title: String(rawArt.title || '').slice(0, 200),
          author: String(rawArt.author || '').slice(0, 80),
          contentType: String(rawArt.contentType || 'answer'),
          url: sanitizeExternalUrl(rawArt.url) || null,
          topics: Array.isArray(rawArt.topics) ? rawArt.topics.slice(0, 8) : [],
          briefSummary: String(rawArt.briefSummary || '').slice(0, 600),
        }
      : null;

    if (mode !== 'pioneer' && articleCompact) {
      const fallback = extractProvenanceFallbackText();
      if (fallback.contentText) articleCompact.contentText = fallback.contentText;
      if (fallback.questionDetailText) articleCompact.questionDetailText = fallback.questionDetailText;
    }

    const rawSats = Array.isArray(context.satellites) ? context.satellites.slice(0, 5) : [];
    const readIdsSet = new Set(
      Array.isArray(context.readSatelliteIds) ? context.readSatelliteIds.map(String) : [],
    );
    const compactSatellites = rawSats.map((s) => {
      if (s?.read && s?.id) readIdsSet.add(String(s.id));
      return {
        id: String(s?.id || ''),
        name: String(s?.name || '').slice(0, 60),
        whyNeeded: String(s?.whyNeeded || '').slice(0, 160),
        coreExplanation: String(s?.coreExplanation || '').slice(0, 420),
        keyTakeaways: Array.isArray(s?.keyTakeaways) ? s.keyTakeaways.slice(0, 3) : [],
        read: Boolean(s?.read || (s?.id && readIdsSet.has(String(s.id)))),
      };
    });

    const sanitizedHistory = historyMessages
      .filter((m) => (m.role === 'user' || m.role === 'assistant') && String(m.content || '').trim())
      .slice(-MAX_HISTORY_SEND)
      .map((m) => ({
        role: m.role,
        content: String(m.content).trim(),
      }));

    const selectionPayload = quote?.text
      ? {
          text: String(quote.text).slice(0, MAX_QUOTE_CHARS),
          beforeContext: String(quote.beforeContext || '').slice(0, 80),
          afterContext: String(quote.afterContext || '').slice(0, 80),
          action: String(quote.action || 'ask'),
        }
      : null;

    const pc = context.planetContext && typeof context.planetContext === 'object'
      ? {
          id: context.planetContext.id || context.planetId || null,
          knowledgePoint: String(context.planetContext.knowledgePoint || '').slice(0, 80),
          domain: String(context.planetContext.domain || '').slice(0, 40),
          branchName: String(context.planetContext.branchName || '').slice(0, 40),
          summary: String(context.planetContext.summary || '').slice(0, 260),
          subMapName: String(context.planetContext.subMapName || '').slice(0, 50),
        }
      : null;

    return {
      mode,
      pioneerSessionId: mode === 'pioneer' ? String(context.pioneerSessionId) : null,
      articleKey,
      articleTarget: context.articleTarget || null,
      article: articleCompact,
      planetId: context.planetId || pc?.id || null,
      planetContext: pc,
      focusSatelliteId: focusSatelliteId || context.focusSatelliteId || null,
      readSatelliteIds: [...readIdsSet].slice(0, 10),
      satellites: compactSatellites,
      selection: selectionPayload,
      messages: sanitizedHistory,
      webSearch: ['auto', 'on', 'off'].includes(webSearch) ? webSearch : 'auto',
      stream: true,
    };
  }

  function retryLastErrorTurn(retryMeta) {
    const sess = currentSession();
    // 移去末尾失败的 assistant 占位与同轮 user 消息，避免重试产生重复轮次
    if (sess.messages.length >= 2) {
      const lastA = sess.messages[sess.messages.length - 1];
      const lastU = sess.messages[sess.messages.length - 2];
      if (lastA?.role === 'assistant' && lastA.error && lastU?.role === 'user') {
        sess.messages.splice(sess.messages.length - 2, 2);
      }
    }
    sendQuestion({
      prompt: retryMeta.prompt,
      quote: retryMeta.quote || null,
      webSearchOverride: retryMeta.webSearchOverride || null,
      focusSatelliteId: retryMeta.focusSatelliteId || null,
    });
  }

  async function sendQuestion({
    prompt,
    quote = null,
    webSearchOverride = null,
    focusSatelliteId = null,
  } = {}) {
    if (destroyed) return;
    const cleanPrompt = String(prompt ?? '').trim();
    if (!cleanPrompt) return;

    if (streaming) {
      abort();
    }

    const sess = currentSession();
    const activeQuote = quote !== null ? normalizeQuoteInput(quote) : sess.quote;
    const effectiveWebSearch = ['auto', 'on', 'off'].includes(webSearchOverride)
      ? webSearchOverride
      : sess.webSearch || 'auto';

    // 清空草稿与一次性挂载引用
    sess.draft = '';
    sess.quote = null;
    if (inputEl) {
      inputEl.value = '';
      autoResizeInput();
    }
    syncQuoteUI();

    const userMsg = {
      id: createId('u'),
      role: 'user',
      content: cleanPrompt,
      quote: activeQuote,
      createdAt: Date.now(),
    };
    const assistantMsg = {
      id: createId('a'),
      role: 'assistant',
      content: '',
      sources: [],
      sourceNotice: null,
      replyMode: 'llm',
      error: null,
      aborted: false,
      retryMeta: {
        prompt: cleanPrompt,
        quote: activeQuote,
        webSearchOverride,
        focusSatelliteId,
      },
      createdAt: Date.now(),
    };

    // 若原本处于空态，清掉空态简报卡再追加消息
    const emptyEl = messagesEl?.querySelector('.rc-empty-brief');
    if (emptyEl) emptyEl.remove();

    sess.messages.push(userMsg);
    const historyForRequest = sess.messages.slice();
    sess.messages.push(assistantMsg);

    const userDom = createUserMessageEl(userMsg);
    const assistantDom = createAssistantMessageEl(assistantMsg, { isLive: true });
    messagesEl?.append(userDom, assistantDom.el);
    if (messagesEl) {
      messagesEl.scrollTop = messagesEl.scrollHeight;
    }
    if (jumpLatestBtn) jumpLatestBtn.hidden = true;

    const reqSeq = ++activeRequestSeq;
    const controller = new AbortController();
    streaming = true;
    syncSendButtonUI();
    setBotState('thinking');

    if (assistantDom.liveLabelEl) {
      assistantDom.liveLabelEl.textContent = pickPersonaStatus('thinking');
    }

    const breathRenderer = createBreathStreamRenderer({
      msgEl: assistantDom.el,
      committedEl: assistantDom.committedEl,
      liveEl: assistantDom.liveEl,
      scrollEl: messagesEl,
      renderMarkdown: renderSafeMarkdown,
      onFollowChange: (shouldShowJump) => {
        if (jumpLatestBtn && reqSeq === activeRequestSeq) {
          jumpLatestBtn.hidden = !shouldShowJump;
        }
      },
    });

    const mergedSources = [];
    const seenSourceKeys = new Set();
    let offlineMode = false;
    let firstDeltaSeen = false;

    const appendSources = (items, notice = null) => {
      if (notice) assistantMsg.sourceNotice = notice;
      if (Array.isArray(items)) {
        for (const it of items) {
          if (!it || typeof it !== 'object') continue;
          const dedupeKey = it.url || it.key || `${it.refId}:${it.title}`;
          if (seenSourceKeys.has(dedupeKey)) continue;
          seenSourceKeys.add(dedupeKey);
          mergedSources.push(it);
        }
      }
      assistantMsg.sources = mergedSources.slice();
      breathRenderer.setSources(assistantMsg.sources);
    };

    const renderSourcesIntoSlot = () => {
      assistantDom.sourcesSlot.innerHTML = '';
      const node = buildOrbitSourcesEl(assistantMsg.sources, assistantMsg.sourceNotice);
      if (node) assistantDom.sourcesSlot.appendChild(node);
    };

    activeTurn = {
      reqSeq,
      controller,
      breathRenderer,
      assistantMsg,
      assistantDom,
      renderSourcesIntoSlot,
    };

    const payload = buildChatRequestBody({
      historyMessages: historyForRequest,
      quote: activeQuote,
      webSearch: effectiveWebSearch,
      focusSatelliteId,
    });

    try {
      await streamSsePost(CHAT_ENDPOINT, {
        body: payload,
        signal: controller.signal,
        onEvent: (eventName, data) => {
          if (destroyed || reqSeq !== activeRequestSeq) return;

          if (eventName === 'meta') {
            if (data?.modelReady === false) {
              offlineMode = true;
              setBotState('offline');
            }
            return;
          }

          if (eventName === 'status') {
            const phase = String(data?.phase || 'thinking');
            const label = String(data?.label || '').trim();
            if (assistantDom.liveStatusEl) {
              assistantDom.liveStatusEl.hidden = false;
              assistantDom.liveStatusEl.dataset.phase = phase;
            }
            if (assistantDom.liveLabelEl && label) {
              assistantDom.liveLabelEl.textContent = label;
            }
            if (phase === 'searching') {
              setBotState('searching', label || null);
            } else if (phase === 'answering') {
              setBotState(offlineMode ? 'offline' : 'streaming', label || null);
            } else if (phase === 'reading_sources') {
              setBotState('thinking', label || pickPersonaStatus('reading_sources'));
            } else {
              setBotState('thinking', label || null);
            }
            return;
          }

          if (eventName === 'sources') {
            appendSources(data?.items || [], data?.notice || null);
            renderSourcesIntoSlot();
            return;
          }

          if (eventName === 'delta') {
            const text = String(data?.text ?? '');
            if (!text) return;
            if (!firstDeltaSeen) {
              firstDeltaSeen = true;
              setBotState(offlineMode ? 'offline' : 'streaming');
              if (assistantDom.liveStatusEl) {
                assistantDom.liveStatusEl.hidden = true;
              }
            }
            assistantMsg.content += text;
            breathRenderer.push(text);
            return;
          }

          if (eventName === 'done') {
            if (Array.isArray(data?.sources) && data.sources.length > 0) {
              appendSources(data.sources, null);
            }
            const finalText = String(data?.text ?? data?.reply ?? assistantMsg.content ?? '');
            assistantMsg.content = finalText;
            if (data?.mode === 'fallback_rules' || data?.code === 'MODEL_NOT_CONFIGURED') {
              assistantMsg.replyMode = 'fallback_rules';
              offlineMode = true;
              assistantDom.modeTag.textContent = '本星速查';
              assistantDom.modeTag.hidden = false;
            }
            if (assistantDom.liveStatusEl) {
              assistantDom.liveStatusEl.hidden = true;
            }
            breathRenderer.end({ finalText, sources: assistantMsg.sources });
            renderSourcesIntoSlot();
            return;
          }

          if (eventName === 'error') {
            const msgText =
              data?.error || data?.message || '远端传讯中断，请稍后重试。';
            throw Object.assign(new Error(msgText), { code: data?.code || 'SSE_ERROR' });
          }
        },
      });

      if (destroyed || reqSeq !== activeRequestSeq) return;

      // 兜底：若流正常结束但未收到 done 事件，仍需完成收光着陆
      const collectedText = assistantMsg.content || breathRenderer.getText();
      assistantMsg.content = collectedText;
      if (assistantDom.liveStatusEl) assistantDom.liveStatusEl.hidden = true;
      breathRenderer.end({ finalText: collectedText, sources: assistantMsg.sources });
      renderSourcesIntoSlot();

      streaming = false;
      activeTurn = null;
      syncSendButtonUI();
      setBotState(offlineMode ? 'offline' : 'idle');
    } catch (err) {
      if (destroyed || reqSeq !== activeRequestSeq) return;

      const isAbort = err?.name === 'AbortError' || controller.signal.aborted;
      streaming = false;
      activeTurn = null;
      syncSendButtonUI();
      if (assistantDom.liveStatusEl) assistantDom.liveStatusEl.hidden = true;

      if (isAbort) {
        const partial = assistantMsg.content || breathRenderer.getText();
        assistantMsg.content = partial;
        assistantMsg.aborted = true;
        breathRenderer.end({
          finalText: partial || '（本次光束传讯已由航行者中止）',
          sources: assistantMsg.sources,
        });
        assistantDom.modeTag.textContent = '已中止';
        assistantDom.modeTag.hidden = false;
        renderSourcesIntoSlot();
        setBotState('idle', 'STANDBY · 已中止上一次传输');
        return;
      }

      // 异常失败：保留已输出的半段内容并渲染可重试错误卡
      const partial = assistantMsg.content || breathRenderer.getText();
      assistantMsg.content = partial;
      assistantMsg.error = err?.message || '传讯链路异常，请检查网络或大模型配置后重试。';
      breathRenderer.end({ finalText: partial, sources: assistantMsg.sources });
      renderSourcesIntoSlot();
      renderErrorSlot(assistantDom.errorSlot, assistantMsg.error, assistantMsg.retryMeta);
      setBotState('error', `SIGNAL LOST · ${assistantMsg.error.slice(0, 32)}`);
    }
  }

  function handleSendOrAbort() {
    if (streaming) {
      abort();
      return;
    }
    const text = String(inputEl?.value || '').trim();
    if (!text) {
      focusInput();
      return;
    }
    sendQuestion({ prompt: text });
  }

  // 事件委托：点击正文 [W1] / [S1] 引用角标 -> 展开并高亮对应星轨来源卡
  function onMessagesClick(e) {
    const citeBtn = e.target?.closest?.('.rc-cite-badge[data-ref]');
    if (!citeBtn) return;
    const ref = String(citeBtn.dataset.ref || '').toUpperCase();
    if (!ref) return;

    const msgEl = citeBtn.closest('.rc-msg.is-assistant');
    const sourcesDetails = msgEl?.querySelector('.orbit-sources');
    const targetCard = sourcesDetails?.querySelector(`.orbit-source-card[data-ref="${ref}"]`);

    if (sourcesDetails && targetCard) {
      sourcesDetails.open = true;
      targetCard.scrollIntoView({ behavior: prefersReducedMotionNow() ? 'auto' : 'smooth', block: 'nearest' });
      targetCard.classList.remove('is-highlighted');
      void targetCard.offsetWidth;
      targetCard.classList.add('is-highlighted');
      setTimeout(() => {
        targetCard.classList.remove('is-highlighted');
      }, 1900);
      return;
    }

    if (ref.startsWith('S')) {
      toast?.(`对应前置知识卫星 [${ref}]，可在侧栏卫星列表中查阅完整导读`);
    }
  }

  // 绑定交互监听
  function onLoreToggleClick() {
    loreOpen = !loreOpen;
    if (loreDrawerEl) loreDrawerEl.hidden = !loreOpen;
    if (loreToggleBtn) {
      loreToggleBtn.setAttribute('aria-expanded', loreOpen ? 'true' : 'false');
      loreToggleBtn.classList.toggle('is-active', loreOpen);
    }
  }

  function onResetClick() {
    clearCurrentSession();
    toast?.('已重置当前文章的伴读对话');
  }

  function onCaptureClearClick() {
    clearQuote();
  }

  function onInputChange() {
    autoResizeInput();
    const sess = currentSession();
    sess.draft = inputEl.value;
  }

  function onInputKeyDown(e) {
    // 严防中文输入法选词回车误触发发送
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSendOrAbort();
    }
  }

  function onWebToggleClick(e) {
    const btn = e.target?.closest?.('.rc-web-opt[data-web-mode]');
    if (!btn) return;
    const nextMode = btn.dataset.webMode;
    if (!['auto', 'on', 'off'].includes(nextMode)) return;
    const sess = currentSession();
    sess.webSearch = nextMode;
    syncWebSearchUI(nextMode);
  }

  function onJumpLatestClick() {
    if (activeTurn?.breathRenderer) {
      activeTurn.breathRenderer.scrollToBottom(true);
    } else if (messagesEl) {
      messagesEl.scrollTo({
        top: messagesEl.scrollHeight,
        behavior: prefersReducedMotionNow() ? 'auto' : 'smooth',
      });
    }
    if (jumpLatestBtn) jumpLatestBtn.hidden = true;
  }

  loreToggleBtn?.addEventListener('click', onLoreToggleClick);
  resetBtn?.addEventListener('click', onResetClick);
  captureClearBtn?.addEventListener('click', onCaptureClearClick);
  inputEl?.addEventListener('input', onInputChange);
  inputEl?.addEventListener('keydown', onInputKeyDown);
  webToggleEl?.addEventListener('click', onWebToggleClick);
  sendBtn?.addEventListener('click', handleSendOrAbort);
  messagesEl?.addEventListener('click', onMessagesClick);
  jumpLatestBtn?.addEventListener('click', onJumpLatestClick);

  // 初始化默认状态
  setBotState('idle');
  syncSendButtonUI();
  renderTelemetry();
  renderAllMessages({ scrollToEnd: false });

  // ================= 公共 API =================

  function setContext(nextCtx = {}) {
    if (destroyed) return;
    const prevKey = `${resolveAccountKey()}::${resolveArticleKey(context)}`;
    const merged = {
      mode: nextCtx.mode === 'pioneer' || nextCtx.pioneerSessionId ? 'pioneer' : 'provenance',
      pioneerSessionId: nextCtx.pioneerSessionId || null,
      articleKey: nextCtx.articleKey || nextCtx.article?.key || nextCtx.pioneerSessionId || 'default',
      articleTarget: nextCtx.articleTarget || null,
      article: nextCtx.article || null,
      planetId: nextCtx.planetId || nextCtx.planetContext?.id || null,
      planetContext: nextCtx.planetContext || null,
      satellites: Array.isArray(nextCtx.satellites) ? nextCtx.satellites : [],
      readSatelliteIds: Array.isArray(nextCtx.readSatelliteIds) ? nextCtx.readSatelliteIds : [],
      focusSatelliteId: nextCtx.focusSatelliteId || null,
      fullContentLoaded: nextCtx.fullContentLoaded !== false,
      articleBodyEl: nextCtx.articleBodyEl || null,
      questionDetailEl: nextCtx.questionDetailEl || null,
      getArticlePlainText: nextCtx.getArticlePlainText || null,
    };

    const nextKey = `${resolveAccountKey()}::${resolveArticleKey(merged)}`;
    if (prevKey !== nextKey && streaming) {
      abortInternal({ silent: true });
    }

    context = merged;
    const sess = currentSession();
    syncWebSearchUI(sess.webSearch);
    if (inputEl) {
      inputEl.value = sess.draft || '';
      autoResizeInput();
    }
    syncQuoteUI();
    renderTelemetry();
    if (!streaming || prevKey !== nextKey) {
      renderAllMessages({ scrollToEnd: true });
      if (!streaming) setBotState('idle');
    }
  }

  function updateArticleContext(patch = {}) {
    if (destroyed || !patch || typeof patch !== 'object') return;
    context = {
      ...context,
      ...patch,
      article: patch.article ? { ...(context.article || {}), ...patch.article } : context.article,
      planetContext: patch.planetContext
        ? { ...(context.planetContext || {}), ...patch.planetContext }
        : context.planetContext,
    };
    renderTelemetry();
    // 若仍在空态，同步更新快捷胶囊（例如已阅卫星状态变化）
    const sess = currentSession();
    if (!sess.messages || sess.messages.length === 0) {
      renderAllMessages({ scrollToEnd: false });
    }
  }

  function attachQuote(q) {
    if (destroyed) return;
    const normalized = normalizeQuoteInput(q);
    if (!normalized) return;
    const sess = currentSession();
    sess.quote = normalized;
    syncQuoteUI();
    focusInput();
  }

  function submitPresetQuestion({ prompt, quote = null, webSearchOverride = null, focusSatelliteId = null } = {}) {
    if (destroyed) return;
    const normalizedQuote = quote ? normalizeQuoteInput(quote) : null;
    if (normalizedQuote) {
      const sess = currentSession();
      sess.quote = normalizedQuote;
      syncQuoteUI();
    }
    sendQuestion({
      prompt,
      quote: normalizedQuote,
      webSearchOverride,
      focusSatelliteId,
    });
  }

  function abortInternal({ silent = false } = {}) {
    if (!streaming && !activeTurn) return;
    activeRequestSeq += 1;
    const turn = activeTurn;
    activeTurn = null;
    streaming = false;

    if (turn?.controller) {
      try {
        turn.controller.abort();
      } catch {
        // ignore
      }
    }

    if (turn && !silent) {
      const partial = turn.assistantMsg.content || turn.breathRenderer.getText();
      turn.assistantMsg.content = partial;
      turn.assistantMsg.aborted = true;
      if (turn.assistantDom.liveStatusEl) turn.assistantDom.liveStatusEl.hidden = true;
      turn.breathRenderer.end({
        finalText: partial || '（本次光束传讯已由航行者中止）',
        sources: turn.assistantMsg.sources,
      });
      if (turn.assistantDom.modeTag) {
        turn.assistantDom.modeTag.textContent = '已中止';
        turn.assistantDom.modeTag.hidden = false;
      }
      turn.renderSourcesIntoSlot();
      syncSendButtonUI();
      setBotState('idle', 'STANDBY · 已中止上一次传输');
      return;
    }

    if (turn?.breathRenderer) {
      turn.breathRenderer.destroy();
    }
    syncSendButtonUI();
    if (!silent) {
      setBotState('idle');
    }
  }

  function abort() {
    abortInternal({ silent: false });
  }

  function isStreaming() {
    return streaming;
  }

  function hasActiveInputFocus() {
    const active = document.activeElement;
    if (!active || !mountEl.contains(active)) return false;
    return (
      active.tagName === 'TEXTAREA' ||
      active.tagName === 'INPUT' ||
      active.isContentEditable === true
    );
  }

  function clearQuote() {
    if (destroyed) return;
    const sess = currentSession();
    sess.quote = null;
    syncQuoteUI();
  }

  function focusInput() {
    if (destroyed || !inputEl) return;
    try {
      inputEl.focus({ preventScroll: true });
    } catch {
      inputEl.focus();
    }
  }

  function clearCurrentSession() {
    if (destroyed) return;
    if (streaming) abortInternal({ silent: true });
    store.clearSession(resolveAccountKey(), resolveArticleKey());
    const sess = currentSession();
    syncWebSearchUI(sess.webSearch);
    if (inputEl) {
      inputEl.value = '';
      autoResizeInput();
    }
    syncQuoteUI();
    renderAllMessages({ scrollToEnd: false });
    setBotState('idle');
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    abortInternal({ silent: true });

    loreToggleBtn?.removeEventListener('click', onLoreToggleClick);
    resetBtn?.removeEventListener('click', onResetClick);
    captureClearBtn?.removeEventListener('click', onCaptureClearClick);
    inputEl?.removeEventListener('input', onInputChange);
    inputEl?.removeEventListener('keydown', onInputKeyDown);
    webToggleEl?.removeEventListener('click', onWebToggleClick);
    sendBtn?.removeEventListener('click', handleSendOrAbort);
    messagesEl?.removeEventListener('click', onMessagesClick);
    jumpLatestBtn?.removeEventListener('click', onJumpLatestClick);

    mountEl.innerHTML = '';
  }

  return {
    setContext,
    updateArticleContext,
    attachQuote,
    submitPresetQuestion,
    abort,
    isStreaming,
    hasActiveInputFocus,
    clearQuote,
    focusInput,
    clearCurrentSession,
    destroy,
  };
}
