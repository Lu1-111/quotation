// 宇宙与星际探索主题转场动画引擎（仅作用于新增页面/模块，完全不触碰原版封面与 galaxy.js）
// 设计遵循原版 theme.css + cover.css 视觉语言：
// - 暗夜宇宙底色 #07080f、星光金 #ffd27a、象牙白 #ffe6b8、缓动 cubic-bezier(.22, 1, .36, 1)
// - 白天跨页转场遵循浅色新拟态微光星幕 #e9edf2 + #a97722，夜晚遵循深空液态玻璃星轨
// - 支持 4 种星际转场模式：
//   1. portal   : 跨页面（首页 <-> 工作台 <-> 星图）轨道虹膜过场，兼作页面加载缓冲
//   2. submap   : 子星图切换 · 星域坐标跃移（星盘同心轨道 + 温和星尘漂移）
//   3. warp     : 星球探索·跃迁 · 光速星轨通道（径向拉丝星光加速 + 异步加载衔接）
//   4. frontier : 星球探索·开拓 · 黑暗迷雾破境与第一颗种子星球点亮

const STORAGE_KEY = 'sa-cosmic-transition';
const REDUCE_MOTION = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };

function isDarkTheme() {
  return document.documentElement.dataset.theme === 'dark';
}

function createStarSeeds(count = 130) {
  const stars = [];
  for (let i = 0; i < count; i += 1) {
    const angle = Math.random() * Math.PI * 2;
    const dist = 0.04 + Math.pow(Math.random(), 1.35) * 0.96;
    stars.push({
      angle,
      dist,
      speed: 0.45 + Math.random() * 1.35,
      size: 0.7 + Math.random() * 1.9,
      warm: Math.random() < 0.36,
      alpha: 0.35 + Math.random() * 0.65,
      phase: Math.random() * Math.PI * 2,
    });
  }
  return stars;
}

function ensureOverlayDom() {
  let rootEl = document.getElementById('cosmicTransition');
  if (rootEl) return rootEl;

  rootEl = document.createElement('div');
  rootEl.id = 'cosmicTransition';
  rootEl.className = 'cosmic-transition';
  rootEl.setAttribute('aria-hidden', 'true');
  rootEl.hidden = true;
  rootEl.innerHTML = `
    <canvas class="cosmic-transition-canvas" id="cosmicTransitionCanvas"></canvas>
    <div class="cosmic-transition-center">
      <div class="cosmic-astrolabe" aria-hidden="true">
        <span class="cosmic-ring r1"></span>
        <span class="cosmic-ring r2"></span>
        <span class="cosmic-ring r3"></span>
        <span class="cosmic-core"></span>
      </div>
      <p class="cosmic-kicker" id="cosmicTransitionKicker">STAR ATLAS · TRANSIT</p>
      <h3 class="cosmic-title" id="cosmicTransitionTitle">正在跃迁至星域</h3>
      <p class="cosmic-sub" id="cosmicTransitionSub"></p>
    </div>
  `;
  document.body.appendChild(rootEl);
  return rootEl;
}

class CosmicTransitionDirector {
  constructor() {
    this.el = null;
    this.canvas = null;
    this.ctx = null;
    this.rafId = 0;
    this.active = false;
    this.mode = 'portal';
    this.lightSurface = false;
    this.stars = createStarSeeds(140);
    this.startAt = 0;
    this.width = 0;
    this.height = 0;
    this.dpr = 1;
    this.boundResize = () => this.resize();
  }

  mount() {
    if (this.el) return;
    this.el = ensureOverlayDom();
    this.canvas = this.el.querySelector('#cosmicTransitionCanvas');
    this.ctx = this.canvas.getContext('2d');
  }

  resize() {
    if (!this.canvas || !this.ctx) return;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = Math.max(1, window.innerWidth);
    this.height = Math.max(1, window.innerHeight);
    this.canvas.width = Math.floor(this.width * this.dpr);
    this.canvas.height = Math.floor(this.height * this.dpr);
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  }

  setCopy({ kicker, title, sub }) {
    this.mount();
    if (kicker != null) this.el.querySelector('#cosmicTransitionKicker').textContent = kicker;
    if (title != null) this.el.querySelector('#cosmicTransitionTitle').textContent = title;
    if (sub != null) this.el.querySelector('#cosmicTransitionSub').textContent = sub;
  }

  drawFrame(now) {
    if (!this.active || !this.ctx) return;
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    const cx = w * 0.5;
    const cy = h * 0.5;
    const maxR = Math.hypot(cx, cy);
    const dt = Math.min(0.05, Math.max(0.01, (now - (this.lastFrame || now)) / 1000));
    this.lastFrame = now;
    const elapsed = (now - this.startAt) / 1000;

    ctx.clearRect(0, 0, w, h);

    if (this.lightSurface) {
      // 白天跨页转场：浅色新拟态星幕 + 柔和暖金星轨
      const bg = ctx.createRadialGradient(cx, cy, 12, cx, cy, maxR);
      bg.addColorStop(0, '#f3f6fa');
      bg.addColorStop(0.55, '#e9edf2');
      bg.addColorStop(1, '#dce3ec');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, w, h);

      // 细微暖金光晕与星点
      const halo = ctx.createRadialGradient(cx, cy, 8, cx, cy, Math.min(w, h) * 0.42);
      halo.addColorStop(0, 'rgba(217, 154, 43, 0.16)');
      halo.addColorStop(0.6, 'rgba(169, 119, 34, 0.05)');
      halo.addColorStop(1, 'rgba(233, 237, 242, 0)');
      ctx.fillStyle = halo;
      ctx.fillRect(0, 0, w, h);

      for (const s of this.stars) {
        s.dist += dt * s.speed * 0.28;
        if (s.dist > 1.08) {
          s.dist = 0.05 + Math.random() * 0.12;
          s.angle = Math.random() * Math.PI * 2;
        }
        const r = s.dist * maxR;
        const x = cx + Math.cos(s.angle) * r;
        const y = cy + Math.sin(s.angle) * r;
        const tail = Math.max(4, s.dist * 26);
        const tx = cx + Math.cos(s.angle) * Math.max(0, r - tail);
        const ty = cy + Math.sin(s.angle) * Math.max(0, r - tail);
        ctx.strokeStyle = s.warm
          ? `rgba(169, 119, 34, ${(s.alpha * 0.42).toFixed(3)})`
          : `rgba(88, 106, 134, ${(s.alpha * 0.25).toFixed(3)})`;
        ctx.lineWidth = s.size * 0.85;
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(x, y);
        ctx.stroke();
      }
      this.rafId = requestAnimationFrame((t) => this.drawFrame(t));
      return;
    }

    // 深空宇宙底幕（与原版 #07080f + #ffd27a 保持一致）
    const bg = ctx.createRadialGradient(cx, cy, 10, cx, cy, maxR);
    if (this.mode === 'frontier') {
      bg.addColorStop(0, '#101524');
      bg.addColorStop(0.5, '#070912');
      bg.addColorStop(1, '#030408');
    } else if (this.mode === 'warp') {
      bg.addColorStop(0, '#141a2d');
      bg.addColorStop(0.45, '#080b15');
      bg.addColorStop(1, '#04050a');
    } else {
      bg.addColorStop(0, '#111626');
      bg.addColorStop(0.55, '#07080f');
      bg.addColorStop(1, '#04050a');
    }
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // 中心星云暖金辉光（呼应 cover.css 夜晚暖光折射）
    const pulse = 0.88 + 0.12 * Math.sin(elapsed * 2.4);
    const nebulaR = Math.min(w, h) * (this.mode === 'frontier' ? 0.48 : 0.42) * pulse;
    const neb = ctx.createRadialGradient(cx, cy, 4, cx, cy, nebulaR);
    neb.addColorStop(0, this.mode === 'frontier' ? 'rgba(255, 210, 122, 0.24)' : 'rgba(255, 210, 122, 0.16)');
    neb.addColorStop(0.42, 'rgba(130, 175, 255, 0.08)');
    neb.addColorStop(1, 'rgba(7, 8, 15, 0)');
    ctx.fillStyle = neb;
    ctx.fillRect(0, 0, w, h);

    // 根据模式绘制不同的星际粒子动力学
    const speedFactor = this.mode === 'warp' ? 1.55 : this.mode === 'submap' ? 0.62 : this.mode === 'frontier' ? 0.34 : 0.48;
    const streakFactor = this.mode === 'warp' ? 88 : this.mode === 'submap' ? 28 : this.mode === 'frontier' ? 10 : 22;

    for (const s of this.stars) {
      if (this.mode === 'frontier') {
        // 开拓破境：星尘缓缓绕中心旋转并向外推开迷雾
        s.angle += dt * (0.12 + s.speed * 0.08);
        s.dist += dt * s.speed * speedFactor * 0.45;
      } else {
        s.dist += dt * s.speed * speedFactor * (0.35 + s.dist * 1.15);
      }

      if (s.dist > 1.12) {
        s.dist = 0.03 + Math.random() * 0.1;
        s.angle = Math.random() * Math.PI * 2;
      }

      const r = s.dist * maxR;
      const x = cx + Math.cos(s.angle) * r;
      const y = cy + Math.sin(s.angle) * r;
      const streak = Math.max(2, s.dist * streakFactor);
      const tx = cx + Math.cos(s.angle) * Math.max(0, r - streak);
      const ty = cy + Math.sin(s.angle) * Math.max(0, r - streak);
      const alpha = Math.min(0.95, s.alpha * (0.25 + s.dist * 0.95));

      ctx.strokeStyle = s.warm
        ? `rgba(255, 210, 122, ${alpha.toFixed(3)})`
        : `rgba(218, 232, 255, ${(alpha * 0.85).toFixed(3)})`;
      ctx.lineWidth = this.mode === 'warp' ? s.size * (0.8 + s.dist * 0.9) : s.size;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(x, y);
      ctx.stroke();
    }

    // 开拓模式额外叠加扩散的星雾驱散波纹
    if (this.mode === 'frontier') {
      for (let i = 0; i < 3; i += 1) {
        const phase = (elapsed * 0.42 + i / 3) % 1;
        const rr = 38 + phase * Math.min(w, h) * 0.42;
        const a = (1 - phase) * 0.24;
        ctx.strokeStyle = `rgba(255, 210, 122, ${a.toFixed(3)})`;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(cx, cy, rr, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    this.rafId = requestAnimationFrame((t) => this.drawFrame(t));
  }

  show({
    mode = 'portal',
    kicker = 'STAR ATLAS · TRANSIT',
    title = '星际跃迁中',
    sub = '',
    forceDark = true,
  } = {}) {
    this.mount();
    this.mode = mode;
    this.lightSurface = !forceDark && !isDarkTheme();
    this.el.dataset.mode = mode;
    this.el.dataset.surface = this.lightSurface ? 'light' : 'dark';
    this.setCopy({ kicker, title, sub });

    this.el.hidden = false;
    this.el.classList.remove('leaving');
    // 强制重排以确保进入过渡动画生效
    void this.el.offsetWidth;
    this.el.classList.add('on');

    if (!this.active && !REDUCE_MOTION.matches) {
      this.active = true;
      this.startAt = performance.now();
      this.lastFrame = this.startAt;
      this.resize();
      window.addEventListener('resize', this.boundResize);
      this.rafId = requestAnimationFrame((t) => this.drawFrame(t));
    }
  }

  hide() {
    if (!this.el || this.el.hidden) return Promise.resolve();
    this.el.classList.remove('on');
    this.el.classList.add('leaving');
    const waitMs = REDUCE_MOTION.matches ? 40 : 420;
    return new Promise((resolve) => {
      setTimeout(() => {
        this.active = false;
        cancelAnimationFrame(this.rafId);
        window.removeEventListener('resize', this.boundResize);
        this.el.classList.remove('leaving');
        this.el.hidden = true;
        resolve();
      }, waitMs);
    });
  }

  // 在执行异步任务期间展示宇宙转场，取代枯燥加载页；保证最小平滑展示时长且异常安全退出
  async run(options, asyncTask) {
    const minDurationMs = REDUCE_MOTION.matches ? 60 : (options?.minDurationMs ?? 620);
    const started = performance.now();
    this.show(options);
    try {
      const result = await asyncTask({
        setStatus: (sub, title) => this.setCopy({ sub, ...(title ? { title } : {}) }),
      });
      const elapsed = performance.now() - started;
      if (elapsed < minDurationMs) {
        await new Promise((r) => setTimeout(r, minDurationMs - elapsed));
      }
      return result;
    } finally {
      await this.hide();
    }
  }

  // 跨页面导航（如 首页 <-> 工作台）：先播放离场转场并写入短时标记，目标页加载后平滑衔接揭幕
  navigate(url, { kicker = 'STAR ATLAS · ORBITAL TRANSFER', title = '切换航站中', sub = '' } = {}) {
    if (REDUCE_MOTION.matches) {
      location.href = url;
      return;
    }
    try {
      sessionStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          mode: 'portal',
          kicker,
          title,
          sub,
          forceDark: false,
          at: Date.now(),
        }),
      );
    } catch {
      // ignore storage errors
    }
    this.show({ mode: 'portal', kicker, title, sub, forceDark: false });
    setTimeout(() => {
      location.href = url;
    }, 340);
  }

  // 目标页启动时自动承接上一页的跨页转场并平滑揭幕，替代浏览器硬切白屏/加载感
  playArrivalIfPending() {
    let payload = null;
    try {
      const raw = sessionStorage.getItem(STORAGE_KEY);
      sessionStorage.removeItem(STORAGE_KEY);
      if (raw) payload = JSON.parse(raw);
    } catch {
      return;
    }
    if (!payload || Date.now() - Number(payload.at || 0) > 5000 || REDUCE_MOTION.matches) return;

    this.mount();
    this.mode = payload.mode || 'portal';
    this.lightSurface = !payload.forceDark && !isDarkTheme();
    this.el.dataset.mode = this.mode;
    this.el.dataset.surface = this.lightSurface ? 'light' : 'dark';
    this.setCopy({
      kicker: payload.kicker || 'STAR ATLAS · ARRIVAL',
      title: payload.title || '抵达星域',
      sub: payload.sub || '',
    });

    this.el.hidden = false;
    this.el.classList.add('on', 'instant');
    this.active = true;
    this.startAt = performance.now();
    this.lastFrame = this.startAt;
    this.resize();
    window.addEventListener('resize', this.boundResize);
    this.rafId = requestAnimationFrame((t) => this.drawFrame(t));

    // 待首帧绘制完成后优雅展开视野
    requestAnimationFrame(() => {
      setTimeout(() => {
        this.el.classList.remove('instant');
        this.hide();
      }, 240);
    });
  }
}

export const cosmicTransition = new CosmicTransitionDirector();
