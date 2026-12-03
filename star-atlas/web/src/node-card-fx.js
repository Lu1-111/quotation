/* 星图节点卡：去掉背板，让星尘凝聚成文字
   - 打开时，四周的星尘飞向每一行文字所在的区域，落定后文字淡入
   - 文字出现后再让按钮的玻璃「长」出来（错开几十毫秒）
   - 关闭 / 切换节点时中断当前动画，不叠加
   - 尊重 prefers-reduced-motion：直接显示，不飞粒子 */

import { applyLiquidGlass } from './liquid-glass.js?v=2';

const LENS = {
  depth: 4,
  strength: 10,
  chromaticAberration: 0.4,
  blur: 0,
  saturate: 1.5,
  brightness: 1.22,
};

const FLY_MS = 1150; // 星尘汇聚时长
const TEXT_AT = 0.55; // 到这个进度开始淡入文字
const GROW_AT = 0.78; // 到这个进度按钮的玻璃开始铺开

export function createNodeCardFx(card) {
  if (!card) return null;

  const content = card.querySelector('.node-card-content');
  if (!content) return null;

  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const canFilter = 'filter' in CanvasRenderingContext2D.prototype;

  let canvas = null;
  let ctx = null;
  let raf = 0;
  let startedAt = 0;
  let particles = [];
  let revealed = false;
  let grown = false;
  let glide = null;
  let glideY = null;
  let glideGlass = null;
  let introRaf = 0;
  let sampledText = '';
  let dpr = 1;
  let sprites = null;

  function makeSprite(color) {
    const size = 32;
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const g = c.getContext('2d');
    const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    grad.addColorStop(0, color.replace('ALPHA', '1'));
    grad.addColorStop(0.3, color.replace('ALPHA', '.72'));
    grad.addColorStop(1, color.replace('ALPHA', '0'));
    g.fillStyle = grad;
    g.beginPath();
    g.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2);
    g.fill();
    return c;
  }

  function ensureSprites() {
    if (sprites) return;
    sprites = {
      warm: makeSprite('rgba(255, 214, 150, ALPHA)'),
      cool: makeSprite('rgba(180, 208, 255, ALPHA)'),
    };
  }

  function ensureCanvas() {
    if (canvas) return;
    canvas = document.createElement('canvas');
    canvas.className = 'node-card-particles';
    canvas.setAttribute('aria-hidden', 'true');
    card.appendChild(canvas);
    ctx = canvas.getContext('2d');
  }

  function sizeCanvas() {
    ensureCanvas();
    const w = card.clientWidth;
    const h = card.clientHeight;
    if (!w || !h) return false;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return true;
  }

  /* 不再自己断行：逐字读取浏览器排好的位置，把每个字画到离屏画布的同一坐标上，
     再在字形像素里取点。这样行数、换行位置永远和真实排版一致。 */
  function glyphPointsFor(el, cardRect) {
    const elRect = el.getBoundingClientRect();
    const w = Math.ceil(elRect.width);
    const h = Math.ceil(elRect.height);
    if (w < 8 || h < 8) return [];

    const cs = getComputedStyle(el);
    const off = document.createElement('canvas');
    off.width = w;
    off.height = h;
    const g = off.getContext('2d');
    g.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    if ('letterSpacing' in g) g.letterSpacing = cs.letterSpacing;
    g.textBaseline = 'middle';
    g.fillStyle = '#fff';

    let drawn = 0;
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const data = node.data;
      for (let i = 0; i < data.length; i++) {
        if (!data[i].trim()) continue;
        const range = document.createRange();
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        const rect = range.getClientRects()[0];
        if (!rect || rect.width < 0.5 || rect.height < 0.5) continue;
        g.fillText(data[i], rect.left - elRect.left, rect.top - elRect.top + rect.height / 2);
        drawn++;
      }
    }
    if (!drawn) return [];

    const data = g.getImageData(0, 0, w, h).data;
    const pts = [];
    const left = elRect.left - cardRect.left;
    const top = elRect.top - cardRect.top;
    for (let py = 0; py < h; py += 1) {
      for (let px = 0; px < w; px += 1) {
        if (data[(py * w + px) * 4 + 3] > 70 && Math.random() < 0.34) {
          pts.push({ x: left + px + Math.random(), y: top + py + Math.random() });
        }
      }
    }
    return pts;
  }

  function collectTargets() {
    if (!card.clientWidth || !card.clientHeight) return [];
    const cardRect = card.getBoundingClientRect();
    const points = [];
    const nodes = content.querySelectorAll(
      [
        '.node-card-cluster',
        '.node-card-name',
        '.node-card-text',
        '.node-card-meta',
        '.ks-title',
        '.ks-filter-rule',
        '.ks-empty',
        '.ks-read-date',
        '.mainstar-jump-btn',
        '.ks-box .node-card-collapse',
      ].join(',')
    );
    for (const el of nodes) {
      if (el.hidden || !el.textContent.trim()) continue;
      points.push(...glyphPointsFor(el, cardRect));
    }
    return points.slice(0, 2600);
  }

  function spawn(targets) {
    const w = card.clientWidth;
    const h = card.clientHeight;
    const spread = Math.max(w, h);
    particles = targets.map((t) => {
      const angle = Math.random() * Math.PI * 2;
      const dist = spread * (0.12 + Math.random() * 0.62);
      return {
        tx: t.x,
        ty: t.y,
        sx: w / 2 + Math.cos(angle) * dist,
        sy: h / 2 + Math.sin(angle) * dist * 0.75,
        delay: Math.random() * 0.22,
        size: 0.7 + Math.random() * 1.5,
        warm: Math.random() < 0.38,
      };
    });
  }

  const easeOut = (p) => 1 - Math.pow(1 - p, 3);
  const smooth = (a, b, v) => {
    const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };

  function frame(now) {
    const elapsed = now - startedAt;
    const p = Math.min(1, elapsed / FLY_MS);

    ctx.clearRect(0, 0, card.clientWidth, card.clientHeight);
    ctx.globalCompositeOperation = 'lighter';

    const fade = 1 - smooth(0.72, 1, p);

    ensureSprites();
    for (const q of particles) {
      const local = Math.min(1, Math.max(0, (p - q.delay) / (1 - q.delay)));
      const k = easeOut(Math.min(1, local / 0.78));
      const x = q.sx + (q.tx - q.sx) * k;
      const y = q.sy + (q.ty - q.sy) * k;
      const alpha = (0.3 + 0.7 * k) * fade;
      if (alpha <= 0.01) continue;

      const r = 0.7 + q.size * 0.45;
      const sprite = q.warm ? sprites.warm : sprites.cool;

      /* 朝来处拖一条短尾，读得出运动方向 */
      if (k > 0.02 && k < 0.98) {
        const bx = q.sx + (q.tx - q.sx) * Math.max(0, k - 0.12);
        const by = q.sy + (q.ty - q.sy) * Math.max(0, k - 0.12);
        ctx.globalAlpha = alpha * 0.28;
        ctx.drawImage(sprite, bx - r * 0.8, by - r * 0.8, r * 1.6, r * 1.6);
      }

      ctx.globalAlpha = alpha;
      ctx.drawImage(sprite, x - r, y - r, r * 2, r * 2);
    }

    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';

    if (!grown && p >= GROW_AT) {
      grown = true;
      card.classList.add('is-growing');
      const first = actionButtons()[0];
      if (first) placeGlide(first, true);
    }

    if (!revealed && p >= TEXT_AT) {
      revealed = true;
      /* 文字按 DOM 顺序轻微错开，跟粒子的落点节奏对齐 */
      Array.from(content.children).forEach((el, i) => {
        el.style.setProperty('--nc-d', `${Math.min(240, i * 40)}ms`);
      });
      /* 动态生成的列表也要一行一行亮起来 */
      content.querySelectorAll('.ks-box > *, .mainstar-planet-list > li').forEach((el, i) => {
        el.style.setProperty('--nc-d', `${Math.min(560, 260 + i * 45)}ms`);
      });
      card.classList.add('is-revealing');
      staggerButtons();
    }

    if (p >= 1) {
      finish();
      return;
    }
    raf = requestAnimationFrame(frame);
  }

  /* 复刻星图工具栏：一条玻璃跟着指针在四个操作之间滑动 */
  function ensureGlide() {
    if (glide) return;
    glide = document.createElement('span');
    glide.className = 'nc-glide';
    glide.setAttribute('aria-hidden', 'true');
    glideY = document.createElement('span');
    glideY.className = 'nc-glide-y';
    glideGlass = document.createElement('span');
    glideGlass.className = 'nc-glide-glass';
    glideY.appendChild(glideGlass);
    glide.appendChild(glideY);
    card.appendChild(glide);
  }

  const ACTION_SELECTOR = '.node-card-collapse, .mainstar-jump-btn';

  function actionButtons() {
    return Array.from(content.querySelectorAll(ACTION_SELECTOR)).filter((b) => !b.hidden);
  }

  function placeGlide(btn, intro = false) {
    if (!btn) return;
    ensureGlide();
    const cardRect = card.getBoundingClientRect();
    const r = btn.getBoundingClientRect();
    /* 比按钮略大一圈：折射带落在文字外，静止时字不会被折 */
    const bleedX = 6;
    const bleedY = 3;
    glide.style.borderRadius = getComputedStyle(btn).borderTopLeftRadius || '8px';
    glide.style.width = `${(r.width + bleedX * 2).toFixed(2)}px`;
    glide.style.height = `${(r.height + bleedY * 2).toFixed(2)}px`;
    glide.style.transform = `translate(${(r.left - cardRect.left - card.clientLeft - bleedX).toFixed(2)}px, ${(r.top - cardRect.top - card.clientTop - bleedY).toFixed(2)}px)`;
    glide.classList.add('is-on');

    applyLiquidGlass(glideGlass, LENS);

    if (intro) runIntro(btn, r, cardRect);
  }

  /* 铺开动画：宽度逐帧变化，位移图每帧按当前宽度重建，
     所以折射带是真的跟着玻璃一起长出来的 */
  function runIntro(btn, rect, cardRect) {
    cancelAnimationFrame(introRaf);
    glide.classList.remove('is-in');
    void glide.offsetWidth;
    glide.classList.add('is-in');
    const x0 = rect.left - cardRect.left - card.clientLeft;
    const y0 = rect.top - cardRect.top - card.clientTop;
    const TW = rect.width + 12;
    const TH = rect.height + 6;
    const start = performance.now();
    const dur = 1100;
    const ease = (t) => 1 - Math.pow(1 - t, 3);

    const step = (now) => {
      const t = Math.min(1, (now - start) / dur);
      const ty = Math.min(1, t / 0.3);
      const h = TH * (0.34 + 0.66 * ease(ty));
      const tx = Math.max(0, (t - 0.26) / 0.74);
      const w = 10 + (TW - 10) * ease(Math.min(1, tx));
      glide.style.width = `${w.toFixed(1)}px`;
      glide.style.height = `${h.toFixed(1)}px`;
      glide.style.transform =
        `translate(${(x0 + (TW - w) / 2).toFixed(1)}px, ${(y0 + (TH - h) / 2).toFixed(1)}px)`;
      applyLiquidGlass(glideGlass, LENS);
      if (t < 1) introRaf = requestAnimationFrame(step);
    };
    introRaf = requestAnimationFrame(step);
  }

  /* 清理上一版给每个按钮加的独立玻璃层 */
  function stripButtonGlass() {
    content.querySelectorAll('.node-card-collapse > .nc-glass, .node-card-close > .nc-glass').forEach((el) => el.remove());
  }

  function dressButtons() {
    stripButtonGlass();
    ensureGlide();
  }

  function bindGlideHover() {
    let lastAction = null;
    content.addEventListener('pointerover', (event) => {
      const btn = event.target.closest?.(ACTION_SELECTOR);
      if (!btn || btn.hidden) return;
      lastAction = btn;
      placeGlide(btn);
    });
    content.addEventListener('pointerleave', () => {
      const parked = lastAction || actionButtons()[0];
      if (parked && !parked.hidden) placeGlide(parked);
      else glide?.classList.remove('is-on');
    });
    /* 卡片内容可滚动，滚动后玻璃要跟着按钮走 */
    content.addEventListener('scroll', () => {
      if (lastAction && !lastAction.hidden) placeGlide(lastAction);
    }, { passive: true });
  }

  function staggerButtons() {
    const buttons = content.querySelectorAll('.node-card-collapse, .node-card-close');
    buttons.forEach((btn, i) => btn.style.setProperty('--nc-i', String(i)));
  }

  function finish() {
    cancelAnimationFrame(raf);
    dressButtons();
    raf = 0;
    card.classList.remove('is-materializing');
    ctx?.clearRect(0, 0, card.clientWidth, card.clientHeight);
  }

  function stop() {
    cancelAnimationFrame(raf);
    raf = 0;
    particles = [];
    revealed = false;
    card.classList.remove('is-materializing', 'is-revealing', 'is-growing');
    glide?.classList.remove('is-on', 'is-in');
    ctx?.clearRect(0, 0, card.clientWidth, card.clientHeight);
  }

  function cardsText() {
    return content.textContent.replace(/\s+/g, ' ').trim().slice(0, 240);
  }

  function play() {
    stop();
    grown = false;
    if (reduce.matches) return;
    if (!sizeCanvas()) return;

    /* 文字先隐藏，等粒子落定再淡入 */
    card.classList.add('is-materializing');
    dressButtons();

    sampledText = cardsText();
    const targets = collectTargets();
    if (targets.length === 0) {
      card.classList.remove('is-materializing');
      return;
    }
    spawn(targets);
    startedAt = performance.now();
    raf = requestAnimationFrame(frame);
  }

  let wasHidden = card.hidden;
  let replayTimer = 0;

  const hiddenObserver = new MutationObserver(() => {
    if (card.hidden === wasHidden) return;
    wasHidden = card.hidden;
    if (card.hidden) stop();
    else play();
  });
  hiddenObserver.observe(card, { attributes: true, attributeFilter: ['hidden'] });

  /* 卡片一直开着、只换了节点：内容变了就重播 */
  const contentObserver = new MutationObserver(() => {
    if (card.hidden) return;
    /* 只有文字真的换了才重播；打开时那次填充和已采样的内容一致，不会重来一遍 */
    if (cardsText() === sampledText) return;
    clearTimeout(replayTimer);
    replayTimer = setTimeout(() => play(), 90);
  });
  contentObserver.observe(content, {
    childList: true,
    subtree: true,
    characterData: true,
  });

  /* 用高度变量做垂直居中，替掉 .node-card 上的 transform——
     transform 会让卡片成为 backdrop root，里面的玻璃就取不到星图背景了 */
  const cardSizeObserver = new ResizeObserver(() => {
    card.style.setProperty('--nc-h', `${card.offsetHeight}px`);
  });
  cardSizeObserver.observe(card);

  bindGlideHover();

  if (!card.hidden) play();

  return {
    play,
    stop,
    destroy() {
      stop();
      hiddenObserver.disconnect();
      cardSizeObserver.disconnect();
      contentObserver.disconnect();
      clearTimeout(replayTimer);
      canvas?.remove();
      canvas = null;
      ctx = null;
    },
  };
}
