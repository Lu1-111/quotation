// 远地点计划 2091 · 首次登录初始兴趣引导控制脚本
// 完整链路：
// 1. 开场赛博朋克剧情（AI 星冕光学核心 + 逐句播放，点击或定时推进）
// 2. 后台并行预拉取 OAuth 收藏/创作档案（不提前生成星图）
// 3. 3 轮互不重复的 12 领域多选 + 自定义领域（后端调用搜索工具构建初始数据）
// 4. 启航尾声剧情 -> 全屏高速星际穿梭动画 -> 纯白闪光 -> 闪入星港加载页面（监听真实构图进度）-> 进入 3D 星图

import { buildBotCoreSvgHtml } from './bot-core-svg.js?v=4';
import { cosmicTransition } from './cosmic-transition.js?v=12';

const $ = (id) => document.getElementById(id);

const OPENING_SCRIPT = [
  {
    text: '神经桥接校验通过。欢迎接入「远地点计划」，领航员。',
    status: 'NEURAL LINK ONLINE · 身份验证通过',
  },
  {
    text: '我是你的领航 AI「星冕」——编号 ARIADNE-09。从今天起，我将陪你穿越这片无垠的认知深空。',
    status: 'ARIADNE-09 // 璇玑 · 星冕已唤醒',
  },
  {
    text: '2091 年，人类将分散在旧网络中的抽象知识，重构为了由星系、星域与行星构成的虚拟宇宙。',
    status: 'ARCHIVE YEAR 2091 · 认知宇宙简报',
  },
  {
    text: '在这里，每一颗尚未点亮的星球都承载着一段人类智慧；每一位开拓者，都能驾驶飞船驶向新的星轨，点亮属于自己的疆域。',
    status: 'PROJECT APOGEE · 探索协议说明',
  },
  {
    text: '但在主推进器点火之前，我需要先带你完成探索前的第一步——对你未来的探索意向进行初步调查。',
    status: 'PHASE 00 · 探索意向校准准备',
  },
  {
    text: '接下来我将通过三轮调查为你定位星图：第一轮选定宏观大类，第二轮按你的选择展开细分领域，第三轮则完全独立地为你呈现知乎当下最热门的多元热榜话题——每轮你都可以随时自由输入自定义方向。',
    status: 'SURVEY PROTOCOL · 三轮递进式校准',
  },
  {
    text: '准备就绪了吗，领航员？现在，让我们先展开第一轮宏观星域大类。',
    status: 'DEPLOYING MACRO SECTORS · 第 1 轮大类展开',
  },
];

const CLOSING_SCRIPT = [
  {
    text: '三轮初始星域坐标已全部锁定，你先前的知乎收藏档案也正在与选定星域完成引力汇聚。',
    status: 'GRAVITY MERGE · 总数据融合完成',
  },
  {
    text: '曲率核心充能完毕，飞船航向已对齐 2091 远地点标准星港基准线。',
    status: 'WARP DRIVE CHARGED · 航道已锁定',
  },
  {
    text: '前方星海正在展开，属于你的第一批知识恒星即将划破黑暗。',
    status: 'STARMAP IGNITION · 星图核心点火',
  },
  {
    text: '领航员，抓稳操纵杆——现在，正式开启探索千星！',
    status: 'DEPARTURE CLEARED · 探索千星启航',
  },
];

const ROUND_PROMPTS = {
  1: '第一轮 · 宏观大类（1/3）：请先勾选你最感兴趣的几个大方向（如科研、开发、经济、生活等），也可在下方输入自定义领域，下一轮我将据此为你精准细分。',
  2: '第二轮 · 定向细分（2/3）：已根据你第一轮的选择动态展开具体细分领域，请勾选你最想深入探索的子方向。',
  3: '第三轮 · 知乎热榜（3/3）：本轮完全独立于前两轮选择——星冕刚刚通过搜索工具扫描了知乎当下最多元、讨论度最高的热榜话题，看看有没有令你眼前一亮的跨界星域。',
};

const state = {
  obState: null,
  currentRound: 1,
  selectedIds: new Set(),
  customDomains: [],
  busy: false,
  finalizePromise: null,
  latestProgress: { pct: 6, sub: '正在融合三轮星域数据与收藏档案' },
  sse: null,
  progressListener: null,
  story: {
    active: false,
    lines: [],
    index: 0,
    typingTimer: 0,
    autoTimer: 0,
    autoRaf: 0,
    isTyping: false,
    fullText: '',
    onFinish: null,
  },
};

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function api(url, { method = 'GET', body = null } = {}) {
  const opts = {
    method,
    headers: { Accept: 'application/json' },
    credentials: 'same-origin',
  };
  if (body != null) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const resp = await fetch(url, opts);
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const err = new Error(data?.error || `请求失败 (${resp.status})`);
    err.status = resp.status;
    throw err;
  }
  return data;
}

let toastTimer = 0;
function showToast(msg, duration = 2800) {
  const el = $('obToast');
  if (!el) return;
  clearTimeout(toastTimer);
  el.textContent = String(msg || '');
  el.hidden = false;
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, duration);
}

function setSyncPill(text, mode = 'pending') {
  const pill = $('obSyncPill');
  const label = $('obSyncPillText');
  if (pill) pill.dataset.state = mode;
  if (label) label.textContent = text;
}

function setStoryBotState(botState) {
  const stage = $('obStageStory');
  if (stage) stage.dataset.botState = botState;
}

function setSelectBotState(botState) {
  const stage = $('obStageSelect');
  if (stage) stage.dataset.botState = botState;
}

// ---------- 克制深空微尘背景画布 ----------
function startBgStarfield() {
  const canvas = $('obBgCanvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

  let width = 0;
  let height = 0;
  let stars = [];

  const resize = () => {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    stars = Array.from({ length: 110 }, () => ({
      x: Math.random() * width,
      y: Math.random() * height,
      r: 0.45 + Math.random() * 1.25,
      a: 0.12 + Math.random() * 0.42,
      vx: (Math.random() - 0.5) * 0.06,
      vy: -0.04 - Math.random() * 0.09,
      warm: Math.random() < 0.28,
      phase: Math.random() * Math.PI * 2,
    }));
  };

  resize();
  window.addEventListener('resize', resize);

  let t = 0;
  const draw = () => {
    t += 0.016;
    ctx.clearRect(0, 0, width, height);
    for (const s of stars) {
      if (!reduceMotion) {
        s.x = (s.x + s.vx + width) % width;
        s.y = (s.y + s.vy + height) % height;
      }
      const tw = 0.68 + 0.32 * Math.sin(t * 1.6 + s.phase);
      ctx.beginPath();
      ctx.fillStyle = s.warm
        ? `rgba(255, 210, 122, ${(s.a * tw).toFixed(3)})`
        : `rgba(220, 230, 245, ${(s.a * tw).toFixed(3)})`;
      ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
      ctx.fill();
    }
    if (!reduceMotion) requestAnimationFrame(draw);
  };
  draw();
}

// ---------- SSE 监听实时星图构图进度 ----------
function connectSseForProgress() {
  if (state.sse) return;
  try {
    const es = new EventSource('/api/events');
    es.addEventListener('sync.progress', (ev) => {
      try {
        const data = JSON.parse(ev.data);
        const pct = Number(data?.pct);
        const sub = data?.sub || '';
        if (Number.isFinite(pct)) {
          state.latestProgress = {
            pct: Math.max(state.latestProgress.pct, Math.min(98, pct)),
            sub: sub || state.latestProgress.sub,
          };
          state.progressListener?.(state.latestProgress.pct, state.latestProgress.sub);
        }
      } catch {
        // ignore
      }
    });
    state.sse = es;
  } catch {
    // ignore
  }
}

// ---------- 阶段切换 ----------
function showStage(name) {
  $('obStageStory').hidden = name !== 'story';
  $('obStageSelect').hidden = name !== 'select';
  $('obStageError').hidden = name !== 'error';
}

function showErrorStage({ title, desc, primaryLabel = '重试', onPrimary = null }) {
  showStage('error');
  $('obErrorTitle').textContent = title || '星港连接异常';
  $('obErrorDesc').textContent = desc || '请稍后重试。';
  const btn = $('obErrorPrimaryBtn');
  btn.textContent = primaryLabel;
  btn.onclick = () => {
    if (typeof onPrimary === 'function') onPrimary();
    else location.reload();
  };
}

// ---------- 逐句剧情播放器（点击或定时推进） ----------
function clearStoryTimers() {
  clearInterval(state.story.typingTimer);
  clearTimeout(state.story.autoTimer);
  cancelAnimationFrame(state.story.autoRaf);
  state.story.typingTimer = 0;
  state.story.autoTimer = 0;
  state.story.autoRaf = 0;
}

function startAutoAdvanceBar(durationMs, onComplete) {
  const fill = $('obAutoFill');
  const startTs = performance.now();
  const tick = (now) => {
    const ratio = Math.min(1, (now - startTs) / durationMs);
    if (fill) fill.style.width = `${(ratio * 100).toFixed(2)}%`;
    if (ratio < 1 && state.story.active) {
      state.story.autoRaf = requestAnimationFrame(tick);
    }
  };
  if (fill) fill.style.width = '0%';
  state.story.autoRaf = requestAnimationFrame(tick);
  state.story.autoTimer = setTimeout(() => {
    if (state.story.active) onComplete();
  }, durationMs);
}

function renderStoryLine(index) {
  clearStoryTimers();
  const lines = state.story.lines;
  if (index >= lines.length) {
    finishStory();
    return;
  }
  state.story.index = index;
  const line = lines[index];
  const fullText = String(line.text || '');
  state.story.fullText = fullText;
  state.story.isTyping = true;

  const textEl = $('obDialogueText');
  const seqEl = $('obDialogueSeq');
  const aiStatusEl = $('obStoryAiStatus');
  const fillEl = $('obAutoFill');
  const hintEl = $('obDialogueHint');

  if (seqEl) {
    seqEl.textContent = `${String(index + 1).padStart(2, '0')} / ${String(lines.length).padStart(2, '0')}`;
  }
  const blocksEl = $('obStoryBlocks');
  if (blocksEl) {
    blocksEl.innerHTML = lines
      .map((_, i) => `<span class="ob-story-block${i < index ? ' is-read' : i === index ? ' is-active' : ''}"></span>`)
      .join('');
  }
  if (aiStatusEl && line.status) {
    aiStatusEl.textContent = line.status;
  }
  if (fillEl) fillEl.style.width = '0%';
  if (hintEl) hintEl.textContent = '星冕正在播报 · 轻触立刻显示全文';

  setStoryBotState('streaming');

  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduceMotion) {
    textEl.textContent = fullText;
    textEl.classList.remove('is-typing');
    completeCurrentLineTyping();
    return;
  }

  let cursor = 0;
  textEl.textContent = '';
  textEl.classList.add('is-typing');
  state.story.typingTimer = setInterval(() => {
    cursor += 1;
    textEl.textContent = fullText.slice(0, cursor);
    if (cursor >= fullText.length) {
      clearInterval(state.story.typingTimer);
      state.story.typingTimer = 0;
      textEl.classList.remove('is-typing');
      completeCurrentLineTyping();
    }
  }, 34);
}

function completeCurrentLineTyping() {
  state.story.isTyping = false;
  setStoryBotState('idle');
  const isLast = state.story.index >= state.story.lines.length - 1;
  const hintEl = $('obDialogueHint');
  if (hintEl) {
    hintEl.textContent = isLast
      ? '轻触或按空格进入下一阶段 · 即将自动推进'
      : '轻触或按空格继续下一句 · 自动推进中';
  }
  const autoMs = Math.max(3000, Math.min(5400, 1900 + state.story.fullText.length * 62));
  startAutoAdvanceBar(autoMs, () => {
    renderStoryLine(state.story.index + 1);
  });
}

function advanceStoryByInteraction() {
  if (!state.story.active) return;
  if (state.story.isTyping) {
    clearInterval(state.story.typingTimer);
    state.story.typingTimer = 0;
    const textEl = $('obDialogueText');
    textEl.textContent = state.story.fullText;
    textEl.classList.remove('is-typing');
    completeCurrentLineTyping();
    return;
  }
  renderStoryLine(state.story.index + 1);
}

function finishStory() {
  clearStoryTimers();
  const cb = state.story.onFinish;
  state.story.active = false;
  state.story.onFinish = null;
  setStoryBotState('idle');
  if (typeof cb === 'function') cb();
}

function playStory(lines, { skipLabel = '跳过剧情', onFinish }) {
  showStage('story');
  const skipBtn = $('obSkipStoryBtn');
  if (skipBtn) {
    skipBtn.innerHTML = `<span class="sp-corners" aria-hidden="true"><i></i><i></i><i></i><i></i></span><span class="sp-dot" aria-hidden="true"></span>${escapeHtml(skipLabel)}`;
  }
  state.story.active = true;
  state.story.lines = lines;
  state.story.index = 0;
  state.story.onFinish = onFinish;
  renderStoryLine(0);
}

// ---------- 三轮领域选择渲染 ----------
function updateRoundStepper(activeRound) {
  const steps = document.querySelectorAll('#obRoundStepper .ob-step');
  steps.forEach((el) => {
    const stepNum = Number(el.dataset.step);
    el.classList.toggle('active', stepNum === activeRound);
    el.classList.toggle('done', stepNum < activeRound);
  });
}

function updateSelectionSummary() {
  const presetCount = state.selectedIds.size;
  const customCount = state.customDomains.length;
  const total = presetCount + customCount;
  const parts = [];
  if (presetCount > 0) parts.push(`预设星域 ${presetCount} 个`);
  if (customCount > 0) parts.push(`自定义检索 ${customCount} 个`);
  $('obSelectionSummary').textContent = total > 0
    ? `本轮已锁定 ${total} 个方向（${parts.join(' + ')}）`
    : '请至少选择 1 个候选星域或输入自定义领域';
  const btnLabel = $('obRoundSubmitLabel');
  if (btnLabel && !state.busy) {
    btnLabel.textContent = state.currentRound >= 3
      ? '锁定最终轮并汇聚全部数据启航 →'
      : `锁定第 ${state.currentRound} 轮并构建初始数据 →`;
  }
}

function renderCustomChips() {
  const wrap = $('obCustomChips');
  if (!wrap) return;
  if (!state.customDomains.length) {
    wrap.hidden = true;
    wrap.innerHTML = '';
    return;
  }
  wrap.hidden = false;
  wrap.innerHTML = state.customDomains
    .map(
      (topic, idx) => `
      <span class="ob-custom-chip">
        <span>✦ ${escapeHtml(topic)}</span>
        <button type="button" data-remove-custom="${idx}" aria-label="移除 ${escapeHtml(topic)}">×</button>
      </span>
    `,
    )
    .join('');
}

function addCustomDomainFromInput() {
  const input = $('obCustomInput');
  const raw = String(input?.value || '').trim().replace(/\s+/g, ' ');
  if (!raw) return;
  const clean = raw.slice(0, 32);
  if (state.customDomains.some((d) => d.toLowerCase() === clean.toLowerCase())) {
    showToast(`「${clean}」已在待检索列表中`);
    input.value = '';
    return;
  }
  if (state.customDomains.length >= 6) {
    showToast('单轮最多添加 6 个自定义探索领域');
    return;
  }
  state.customDomains.push(clean);
  input.value = '';
  renderCustomChips();
  updateSelectionSummary();
  $('obSelectionFeedback').textContent = `已登记自定义领域「${clean}」，提交本轮时星冕将调用知乎搜索工具构建数据`;
}

function renderRoundSelection(obState) {
  state.obState = obState;
  state.currentRound = Math.min(3, Math.max(1, Number(obState?.currentRound) || 1));
  state.selectedIds.clear();
  state.customDomains = [];
  state.busy = false;

  showStage('select');
  setSelectBotState('idle');
  updateRoundStepper(state.currentRound);

  $('obRoundKicker').textContent = `SURVEY ROUND 0${state.currentRound} / 03`;
  const subtagEl = $('obRoundSubtag');
  const roundMeta = obState?.roundMeta || {};
  if (subtagEl) {
    if (state.currentRound === 1) {
      subtagEl.textContent = '宏观广域 · 12 大类';
    } else if (state.currentRound === 2) {
      const basis = Array.isArray(roundMeta.round2Basis) && roundMeta.round2Basis.length
        ? roundMeta.round2Basis.slice(0, 3).join(' / ')
        : '第 1 轮已选方向';
      subtagEl.textContent = `源自「${basis}」动态细分`;
    } else {
      const scanned = Number(roundMeta.round3SearchPostsCount) || 0;
      subtagEl.textContent = scanned > 0
        ? `知乎实时搜索 · 已探测 ${scanned} 条热议帖`
        : '知乎热门高讨论度星域';
    }
  }
  if (state.currentRound === 2 && Array.isArray(roundMeta.round2Basis) && roundMeta.round2Basis.length) {
    const basisStr = roundMeta.round2Basis.slice(0, 4).join('、');
    $('obSelectPrompt').textContent = `第二轮 · 定向细分（2/3）：已围绕你第一轮选定的「${basisStr}」展开 12 个具体细分领域，请勾选你想深入探索的方向。`;
  } else {
    $('obSelectPrompt').textContent = ROUND_PROMPTS[state.currentRound] || ROUND_PROMPTS[1];
  }
  $('obSelectionFeedback').textContent = '';

  const grid = $('obDomainGrid');
  const domains = Array.isArray(obState?.roundDomains) ? obState.roundDomains : [];
  grid.innerHTML = domains
    .map(
      (d, idx) => `
      <button type="button" class="ob-domain-card" data-domain-id="${escapeHtml(d.id)}" aria-pressed="false">
        <span class="sp-corners" aria-hidden="true"><i></i><i></i><i></i><i></i></span>
        <span class="sp-dot" aria-hidden="true"></span>
        <span class="ob-domain-index">${String(idx + 1).padStart(2, '0')}</span>
        <span class="ob-domain-name">${escapeHtml(d.name)}</span>
      </button>
    `,
    )
    .join('');

  renderCustomChips();
  updateSelectionSummary();
  $('obRoundSubmitBtn').disabled = false;
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

async function submitCurrentRound() {
  if (state.busy) return;
  // 若输入框内有尚未点击添加的文本，自动纳入本轮自定义领域
  const pendingCustom = String($('obCustomInput')?.value || '').trim();
  if (pendingCustom) {
    addCustomDomainFromInput();
  }

  const selectedDomainIds = [...state.selectedIds];
  const customDomains = [...state.customDomains];
  if (!selectedDomainIds.length && !customDomains.length) {
    showToast('请至少勾选 1 个候选知识领域，或在下方输入自定义领域');
    return;
  }

  state.busy = true;
  const submitBtn = $('obRoundSubmitBtn');
  const submitLabel = $('obRoundSubmitLabel');
  const feedbackEl = $('obSelectionFeedback');
  submitBtn.disabled = true;
  const willSearchZhihuHot = state.currentRound === 2;
  const willBranchSubDomains = state.currentRound === 1;
  setSelectBotState(customDomains.length > 0 || willSearchZhihuHot ? 'searching' : 'thinking');
  submitLabel.textContent = willSearchZhihuHot
    ? '正在调用知乎搜索探测当下热议领域…'
    : willBranchSubDomains
      ? '正在根据大类展开第 2 轮细分星域…'
      : customDomains.length > 0
        ? `星冕正在搜索并构建第 ${state.currentRound} 轮数据…`
        : `正在构建第 ${state.currentRound} 轮初始星域数据…`;
  feedbackEl.textContent = willSearchZhihuHot
    ? '星冕正在实时调用知乎搜索工具扫描高讨论度热门板块，马上呈现第 3 轮热议星域…'
    : customDomains.length > 0
      ? `正在调用知乎搜索工具检索「${customDomains.join('、')}」并写入初始数据…`
      : willBranchSubDomains
        ? `正在记录第 1 轮大类选择并为你动态展开对应细分领域…`
        : `正在为已选 ${selectedDomainIds.length} 个知识星域生成初始数据…`;

  try {
    const res = await api('/api/onboarding/round', {
      method: 'POST',
      body: {
        round: state.currentRound,
        selectedDomainIds,
        customDomains,
      },
    });
    const builtCount = res?.builtCount ?? 0;
    const searchedCount = res?.customSearchCount ?? 0;
    showToast(
      customDomains.length > 0
        ? `第 ${state.currentRound} 轮已构建 ${builtCount} 条初始数据（含搜索检索 ${searchedCount} 条）`
        : `第 ${state.currentRound} 轮已锁定，构建 ${builtCount} 条初始星域数据`,
    );

    if (res?.allRoundsDone) {
      startFinalizeAndClosingSequence();
    } else {
      const nextState = {
        ...(state.obState || {}),
        currentRound: res?.nextRound || state.currentRound + 1,
        roundDomains: Array.isArray(res?.nextDomains) ? res.nextDomains : [],
        roundMeta: res?.roundMeta || state.obState?.roundMeta || {},
      };
      renderRoundSelection(nextState);
    }
  } catch (err) {
    state.busy = false;
    submitBtn.disabled = false;
    setSelectBotState('error');
    feedbackEl.textContent = err?.message || '本轮数据构建失败，请重试。';
    updateSelectionSummary();
    showToast(err?.message || '提交失败，请重试');
  }
}

// ---------- 终章：并行构图 + 尾声剧情 -> 高速穿梭动画 -> 纯白闪光 -> 闪入星港加载 -> 进入星图 ----------
function startFinalizeAndClosingSequence() {
  connectSseForProgress();
  state.latestProgress = { pct: 8, sub: '正在融合三轮初始数据与知乎收藏档案' };
  // 尾声剧情开始时即刻在后台启动总数据整合与星图生成
  state.finalizePromise = api('/api/onboarding/finalize', { method: 'POST' });
  // 防止未提前 catch 触发 unhandledrejection
  state.finalizePromise.catch(() => {});

  playStory(CLOSING_SCRIPT, {
    skipLabel: '立即启航 →',
    onFinish: () => {
      runHyperWarpThenEnterAtlas();
    },
  });
}

function playHyperWarpAnimation(durationMs = 2350) {
  const layer = $('obWarpLayer');
  const canvas = $('obWarpCanvas');
  const velEl = $('obWarpVelocity');
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!layer || !canvas || reduceMotion) {
    return wait(300);
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) return wait(300);

  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const width = window.innerWidth;
  const height = window.innerHeight;
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const cx = width * 0.5;
  const cy = height * 0.5;
  const maxDist = Math.hypot(cx, cy) * 1.15;

  const streaks = Array.from({ length: 340 }, () => {
    const angle = Math.random() * Math.PI * 2;
    const depth = 0.08 + Math.random() * 0.92;
    const tonePick = Math.random();
    return {
      angle,
      dist: depth * maxDist,
      speed: 0.65 + Math.random() * 1.6,
      width: 0.8 + Math.random() * 1.8,
      color: tonePick < 0.34 ? 'gold' : tonePick < 0.72 ? 'cyan' : 'white',
    };
  });

  layer.hidden = false;
  void layer.offsetWidth;
  layer.classList.add('on');

  return new Promise((resolve) => {
    let startTs = null;
    let lastTs = null;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(safetyTimer);
      resolve();
    };
    const safetyTimer = setTimeout(finish, Math.max(400, durationMs) + 450);

    const frame = (now) => {
      if (done) return;
      if (startTs == null) {
        startTs = now;
        lastTs = now;
      }
      const elapsed = Math.max(0, now - startTs);
      const dt = Math.max(0.2, Math.min(48, Math.max(0, now - lastTs)) / 16.67);
      lastTs = now;
      const p = Math.max(0, Math.min(1, elapsed / Math.max(1, durationMs)));
      // 指数曲率加速曲线
      const accel = 1 + Math.pow(p, 2.35) * 44;

      try {
        if (velEl) {
          const warpSpeed = Math.pow(p, 2.1) * 12.8;
          velEl.textContent = `${warpSpeed.toFixed(2)}c`;
        }

        // 拖尾微残影
        ctx.fillStyle = `rgba(3, 6, 15, ${(0.34 - p * 0.16).toFixed(3)})`;
        ctx.fillRect(0, 0, width, height);

        // 中心曲率核心强光（随进度扩张至准备闪白）
        const coreRadius = Math.max(1, 60 + Math.pow(p, 2.8) * Math.max(width, height) * 0.72);
        const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, coreRadius);
        grad.addColorStop(0, `rgba(255, 255, 255, ${(0.18 + Math.pow(p, 2.4) * 0.82).toFixed(3)})`);
        grad.addColorStop(0.32, `rgba(210, 236, 255, ${(0.14 + Math.pow(p, 2) * 0.52).toFixed(3)})`);
        grad.addColorStop(0.68, `rgba(255, 210, 122, ${(0.08 + p * 0.18).toFixed(3)})`);
        grad.addColorStop(1, 'rgba(3, 6, 15, 0)');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, width, height);

        // 高速穿梭星轨光束
        const shake = p > 0.45 ? (p - 0.45) * 3.5 : 0;
        const sx = cx + (Math.random() - 0.5) * shake;
        const sy = cy + (Math.random() - 0.5) * shake;

        for (const s of streaks) {
          const prevDist = s.dist;
          s.dist += s.speed * accel * (1.2 + s.dist * 0.018) * dt;
          if (s.dist > maxDist) {
            s.dist = 8 + Math.random() * 44;
            s.angle = Math.random() * Math.PI * 2;
            continue;
          }
          const tailLen = Math.max(8, (s.dist - prevDist) * (1.5 + p * 3.2));
          const x1 = sx + Math.cos(s.angle) * Math.max(4, s.dist - tailLen);
          const y1 = sy + Math.sin(s.angle) * Math.max(4, s.dist - tailLen);
          const x2 = sx + Math.cos(s.angle) * s.dist;
          const y2 = sy + Math.sin(s.angle) * s.dist;
          const alpha = Math.min(1, 0.28 + (s.dist / maxDist) * 0.75 + p * 0.25);

          ctx.beginPath();
          ctx.lineWidth = s.width * (0.7 + (s.dist / maxDist) * 1.45);
          ctx.lineCap = 'round';
          if (s.color === 'gold') {
            ctx.strokeStyle = `rgba(255, 218, 146, ${alpha.toFixed(3)})`;
          } else if (s.color === 'cyan') {
            ctx.strokeStyle = `rgba(150, 212, 255, ${alpha.toFixed(3)})`;
          } else {
            ctx.strokeStyle = `rgba(255, 255, 255, ${alpha.toFixed(3)})`;
          }
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
        }
      } catch {
        finish();
        return;
      }

      if (p < 1) {
        requestAnimationFrame(frame);
      } else {
        finish();
      }
    };

    requestAnimationFrame(frame);
  });
}

async function runHyperWarpThenEnterAtlas() {
  const warpLayer = $('obWarpLayer');
  const whiteFlash = $('obWhiteFlash');
  const toastEl = $('obToast');
  if (toastEl) toastEl.hidden = true;

  // 1. 兴趣选择与尾声剧情播完后，进入星图加载页之前播放高速星际穿梭动画
  await playHyperWarpAnimation(2350);

  // 2. 画面变白（峰值纯白闪光过渡）
  if (whiteFlash) {
    whiteFlash.hidden = false;
    whiteFlash.classList.remove('fade');
    void whiteFlash.offsetWidth;
    whiteFlash.classList.add('peak');
  }
  await wait(430);

  // 3. 在纯白遮罩下隐藏穿梭层与引导舞台，平滑闪入星港档案加载页面
  if (warpLayer) {
    warpLayer.classList.remove('on');
    warpLayer.hidden = true;
  }
  $('obStageStory').hidden = true;
  $('obStageSelect').hidden = true;

  const pilotName = state.obState?.activeAccount?.nickname || 'PIONEER-01';
  let resolvedPlanetsCount = 0;
  cosmicTransition.setTelemetryProvider(() => ({
    userName: pilotName,
    totalPlanets: Math.max(1, resolvedPlanetsCount),
    sectorPlanets: Math.max(1, resolvedPlanetsCount),
    sectorName: '远地点 · 初始星域',
  }));

  try {
    let finalizeResult = null;
    await cosmicTransition.run(
      {
        mode: 'sync',
        hatch: 'open',
        manualProgress: true,
        minDurationMs: 1300,
      },
      async ({ setProgress }) => {
        setProgress(Math.max(12, state.latestProgress.pct), state.latestProgress.sub);
        state.progressListener = (pct, sub) => setProgress(pct, sub);

        // 从纯白闪入星港加载页面
        if (whiteFlash) {
          requestAnimationFrame(() => {
            whiteFlash.classList.remove('peak');
            whiteFlash.classList.add('fade');
          });
          setTimeout(() => {
            whiteFlash.hidden = true;
            whiteFlash.classList.remove('fade');
          }, 640);
        }

        // 平滑推进保底进度，防止网络等待期间数值长时间静止
        const smoothTimer = setInterval(() => {
          if (state.latestProgress.pct < 88) {
            state.latestProgress.pct = Math.min(88, state.latestProgress.pct + 2);
            setProgress(state.latestProgress.pct, state.latestProgress.sub);
          }
        }, 480);

        try {
          finalizeResult = await state.finalizePromise;
        } finally {
          clearInterval(smoothTimer);
          state.progressListener = null;
        }

        resolvedPlanetsCount = finalizeResult?.summary?.planetsCount || 0;
        cosmicTransition.applyTelemetry(null, false);
        setProgress(98, `已点亮 ${resolvedPlanetsCount} 颗初始知识星球，正在开启观测舱门`);
        await wait(240);
      },
    );

    // 4. 加载完成，直接进入 3D 星图
    if (state.sse) {
      try { state.sse.close(); } catch { /* ignore */ }
    }
    location.replace('/#galaxy');
  } catch (err) {
    if (whiteFlash) {
      whiteFlash.hidden = true;
      whiteFlash.classList.remove('peak', 'fade');
    }
    showErrorStage({
      title: '初始星图构建遇到中断',
      desc: err?.message || '星域数据整合时出现临时错误，你的三轮选择已保存，点击下方按钮即可直接重试生成星图。',
      primaryLabel: '重新生成初始星图',
      onPrimary: () => {
        state.finalizePromise = api('/api/onboarding/finalize', { method: 'POST' });
        state.finalizePromise.catch(() => {});
        runHyperWarpThenEnterAtlas();
      },
    });
  }
}

// ---------- 后台静默预拉取 OAuth 收藏/创作数据 ----------
async function triggerOAuthPrefetchInBackground() {
  if (!state.obState?.oauthSyncAvailable) {
    setSyncPill('初始星域校准模式 · 已就绪', 'ready');
    return;
  }
  if (state.obState?.oauthPrefetched) {
    const count = state.obState.oauthRecordCount || 0;
    setSyncPill(`知乎收藏档案已就绪 · ${count} 条`, 'ready');
    return;
  }
  setSyncPill('后台同步知乎收藏档案中…', 'pending');
  try {
    const res = await api('/api/onboarding/prefetch-oauth', { method: 'POST' });
    if (res?.prefetched) {
      const count = res.recordCount ?? 0;
      setSyncPill(`知乎收藏档案已就绪 · ${count} 条`, 'ready');
    } else {
      setSyncPill('初始星域校准模式 · 已就绪', 'ready');
    }
  } catch {
    setSyncPill('将以选定星域构筑初始星图', 'ready');
  }
}

// ---------- 事件绑定 ----------
function bindEvents() {
  const dialogueBox = $('obDialogueBox');
  dialogueBox?.addEventListener('click', (ev) => {
    if (ev.target.closest('#obSkipStoryBtn')) return;
    advanceStoryByInteraction();
  });

  $('obSkipStoryBtn')?.addEventListener('click', (ev) => {
    ev.stopPropagation();
    finishStory();
  });

  window.addEventListener('keydown', (ev) => {
    if (!state.story.active) return;
    if (ev.key === ' ' || ev.key === 'Enter' || ev.key === 'ArrowRight') {
      ev.preventDefault();
      advanceStoryByInteraction();
    }
  });

  $('obDomainGrid')?.addEventListener('click', (ev) => {
    if (state.busy) return;
    const card = ev.target.closest('.ob-domain-card');
    if (!card) return;
    const id = card.dataset.domainId;
    if (!id) return;
    if (state.selectedIds.has(id)) {
      state.selectedIds.delete(id);
      card.classList.remove('is-selected');
      card.setAttribute('aria-pressed', 'false');
    } else {
      state.selectedIds.add(id);
      card.classList.add('is-selected');
      card.setAttribute('aria-pressed', 'true');
    }
    updateSelectionSummary();
  });

  $('obCustomAddBtn')?.addEventListener('click', () => {
    if (!state.busy) addCustomDomainFromInput();
  });

  $('obCustomInput')?.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      if (!state.busy) addCustomDomainFromInput();
    }
  });

  $('obCustomChips')?.addEventListener('click', (ev) => {
    if (state.busy) return;
    const btn = ev.target.closest('[data-remove-custom]');
    if (!btn) return;
    const idx = Number(btn.dataset.removeCustom);
    if (Number.isInteger(idx) && idx >= 0 && idx < state.customDomains.length) {
      state.customDomains.splice(idx, 1);
      renderCustomChips();
      updateSelectionSummary();
    }
  });

  $('obRoundSubmitBtn')?.addEventListener('click', () => {
    submitCurrentRound();
  });
}

// ---------- 启动入口 ----------
async function bootstrap() {
  startBgStarfield();

  // 挂载阅读器同款 AI「璇玑 · 星冕」纯矢量光学核心 SVG
  const storyAvatar = $('obStoryAvatar');
  const selectAvatar = $('obSelectAvatar');
  if (storyAvatar) storyAvatar.innerHTML = buildBotCoreSvgHtml();
  if (selectAvatar) selectAvatar.innerHTML = buildBotCoreSvgHtml();

  bindEvents();

  const params = new URLSearchParams(location.search);
  const wantsReset = params.get('reset') === '1';

  try {
    if (wantsReset) {
      await api('/api/onboarding/reset', { method: 'POST' });
      history.replaceState(null, '', '/onboarding');
    }

    const obState = await api('/api/onboarding/state');
    state.obState = obState;

    const nickname = obState?.activeAccount?.nickname || '领航员';
    const pilotBadge = $('obPilotBadge');
    const pilotNameEl = $('obPilotName');
    if (pilotBadge && pilotNameEl) {
      pilotNameEl.textContent = nickname;
      pilotBadge.hidden = false;
    }

    // 若账号已完成引导且已有星图（且未带 ?reset=1），直接进入 3D 星图
    if (!wantsReset && !obState?.needsOnboarding) {
      location.replace('/#galaxy');
      return;
    }

    // 后台静默预拉取 OAuth 收藏/创作数据（不触发星图生成）
    triggerOAuthPrefetchInBackground();

    // 若已填完三轮但尚未构图（例如刷新断点恢复），直接进入启航尾声
    if (obState.allRoundsDone) {
      startFinalizeAndClosingSequence();
      return;
    }

    // 若中途刷新且已完成前几轮，直接回到对应轮次；全新首次进入则先播放 2091 开场剧情
    if ((obState.roundsSummary || []).length > 0 && !wantsReset) {
      renderRoundSelection(obState);
    } else {
      playStory(OPENING_SCRIPT, {
        skipLabel: '跳过开场 →',
        onFinish: () => {
          renderRoundSelection(state.obState);
        },
      });
    }
  } catch (err) {
    if (err?.status === 401) {
      showErrorStage({
        title: '尚未验证领航员身份',
        desc: '请先在星港首页完成知乎账号登录，再进入远地点计划初始星域校准。',
        primaryLabel: '前往登录',
        onPrimary: () => location.replace('/'),
      });
      return;
    }
    showErrorStage({
      title: '无法初始化星域校准链路',
      desc: err?.message || '星港服务暂时不可达，请刷新页面重试。',
      primaryLabel: '重新连接',
      onPrimary: () => location.reload(),
    });
  }
}

bootstrap();
