// 多情境宇宙星际转场引擎（依据具体跳转含义自动呈现对应的宇宙视觉情境，并取代枯燥加载等待）：
// - warp     : 光速星轨隧道（径向高速拉丝星光 + 马赫金环，用于「跃迁」与跃迁目标扫描）
// - frontier : 未知暗雾破境（旋转深空暗云向外散开 + 孤星初燃扩散波纹，用于「开拓新星域」）
// - pioneer  : 星体轨道扫描（旋转经纬球面全息线框 + 双弧雷达扫频，用于进入「拓星」星球检视与卫星铸造）
// - submap   : 星门星盘跃移（多层反向旋转天文星盘环 + 柔和星尘漂移，用于「切换子星图」）
// - fold     : 双星域引力折叠（两团星系螺旋相互吸引、渐近合流并爆发温暖金辉，用于「星域折叠」）
// - ignite   : 恒星/新星点亮（四方金色星尘向中心坍缩凝聚随后绽放超新星晨曦，用于阶段4「星球开拓」与恒星苏醒）
// - portal   : 静谧星港渡航（适配白天浅色新拟态微光星幕 / 夜晚深空液态玻璃星轨，用于跨页往返）

const STORAGE_KEY = 'sa-cosmic-transition';
const REDUCE_MOTION = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };

function isDarkTheme() {
  return document.documentElement.dataset.theme === 'dark';
}

function createStarSeeds(count = 150) {
  const stars = [];
  for (let i = 0; i < count; i += 1) {
    const angle = Math.random() * Math.PI * 2;
    const dist = 0.04 + Math.pow(Math.random(), 1.3) * 0.96;
    stars.push({
      angle,
      dist,
      speed: 0.45 + Math.random() * 1.35,
      size: 0.7 + Math.random() * 1.9,
      warm: Math.random() < 0.38,
      alpha: 0.35 + Math.random() * 0.65,
      phase: Math.random() * Math.PI * 2,
      arm: i % 2,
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
      <p class="cosmic-kicker" id="cosmicTransitionKicker">NOOSPHERE</p>
      <h3 class="cosmic-title" id="cosmicTransitionTitle">跃迁诸界…</h3>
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
    this.stars = createStarSeeds(150);
    this.startAt = 0;
    this.lastFrame = 0;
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

  drawLightPortal(ctx, w, h, cx, cy, maxR, dt) {
    const bg = ctx.createRadialGradient(cx, cy, 12, cx, cy, maxR);
    bg.addColorStop(0, '#f3f6fa');
    bg.addColorStop(0.55, '#e9edf2');
    bg.addColorStop(1, '#dce3ec');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    const halo = ctx.createRadialGradient(cx, cy, 8, cx, cy, Math.min(w, h) * 0.42);
    halo.addColorStop(0, 'rgba(217, 154, 43, 0.16)');
    halo.addColorStop(0.6, 'rgba(169, 119, 34, 0.05)');
    halo.addColorStop(1, 'rgba(233, 237, 242, 0)');
    ctx.fillStyle = halo;
    ctx.fillRect(0, 0, w, h);

    for (const s of this.stars) {
      s.dist += dt * s.speed * 0.25;
      if (s.dist > 1.08) {
        s.dist = 0.05 + Math.random() * 0.12;
        s.angle = Math.random() * Math.PI * 2;
      }
      const r = s.dist * maxR;
      const x = cx + Math.cos(s.angle) * r;
      const y = cy + Math.sin(s.angle) * r;
      const tail = Math.max(4, s.dist * 24);
      const tx = cx + Math.cos(s.angle) * Math.max(0, r - tail);
      const ty = cy + Math.sin(s.angle) * Math.max(0, r - tail);
      ctx.strokeStyle = s.warm
        ? `rgba(169, 119, 34, ${(s.alpha * 0.4).toFixed(3)})`
        : `rgba(88, 106, 134, ${(s.alpha * 0.24).toFixed(3)})`;
      ctx.lineWidth = s.size * 0.85;
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(x, y);
      ctx.stroke();
    }
  }

  // 情境 1：双星域引力折叠（两座螺旋星系彼此环绕贴近并在中心合流）
  drawFoldScenario(ctx, w, h, cx, cy, elapsed) {
    const minD = Math.min(w, h);
    const cycle = Math.min(1, elapsed / 1.35);
    const ease = 1 - Math.pow(1 - cycle, 3);
    const sep = minD * 0.24 * (1 - ease * 0.82);
    const rot = elapsed * 1.45;

    const g1x = cx + Math.cos(rot) * sep;
    const g1y = cy + Math.sin(rot) * sep * 0.56;
    const g2x = cx - Math.cos(rot) * sep;
    const g2y = cy - Math.sin(rot) * sep * 0.56;

    // 两个星系的引力晕与交汇金辉
    for (const [gx, gy, col] of [
      [g1x, g1y, 'rgba(255, 210, 122, 0.28)'],
      [g2x, g2y, 'rgba(130, 186, 255, 0.26)'],
    ]) {
      const gr = minD * (0.22 + ease * 0.08);
      const grad = ctx.createRadialGradient(gx, gy, 2, gx, gy, gr);
      grad.addColorStop(0, col);
      grad.addColorStop(0.55, col.replace(/[\d.]+\)$/, '0.07)'));
      grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(gx, gy, gr, 0, Math.PI * 2);
      ctx.fill();
    }

    // 环绕双星系的螺旋星群逐渐汇入中心
    for (const s of this.stars) {
      const originX = s.arm === 0 ? g1x : g2x;
      const originY = s.arm === 0 ? g1y : g2y;
      const localR = (0.06 + s.dist * 0.34) * minD * (1 - ease * 0.25);
      const a = s.angle + elapsed * (0.9 + s.speed * 0.65) + s.dist * 2.4;
      const px = originX + Math.cos(a) * localR;
      const py = originY + Math.sin(a) * localR * 0.62;

      ctx.fillStyle = s.arm === 0
        ? `rgba(255, 224, 162, ${(s.alpha * 0.88).toFixed(3)})`
        : `rgba(176, 214, 255, ${(s.alpha * 0.82).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(px, py, s.size * 0.9, 0, Math.PI * 2);
      ctx.fill();
    }

    // 引力潮汐连接桥与坍缩光环
    ctx.strokeStyle = `rgba(255, 218, 148, ${(0.22 + ease * 0.32).toFixed(3)})`;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.ellipse(cx, cy, Math.max(24, sep * 1.35 + 48), Math.max(14, (sep * 1.35 + 48) * 0.44), rot * 0.35, 0, Math.PI * 2);
    ctx.stroke();
  }

  // 情境 2：拓星轨道测绘（经纬全息星球线框 + 双弧雷达扫频）
  drawPioneerScenario(ctx, w, h, cx, cy, elapsed) {
    const r = Math.min(w, h) * 0.26;
    ctx.save();
    ctx.translate(cx, cy);

    // 淡星背景微移
    for (const s of this.stars) {
      const rr = (0.28 + s.dist * 0.68) * Math.hypot(cx, cy);
      const a = s.angle + elapsed * 0.04 * s.speed;
      ctx.fillStyle = s.warm
        ? `rgba(255, 218, 152, ${(s.alpha * 0.5).toFixed(3)})`
        : `rgba(204, 222, 252, ${(s.alpha * 0.42).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(Math.cos(a) * rr, Math.sin(a) * rr, s.size * 0.75, 0, Math.PI * 2);
      ctx.fill();
    }

    // 旋转经线椭圆网格
    ctx.strokeStyle = 'rgba(255, 210, 122, 0.14)';
    ctx.lineWidth = 1;
    for (let i = 0; i < 5; i += 1) {
      const phase = ((elapsed * 0.32 + i / 5) % 1) * Math.PI;
      const rx = Math.max(2, Math.abs(Math.cos(phase)) * r);
      ctx.beginPath();
      ctx.ellipse(0, 0, rx, r, -0.22, 0, Math.PI * 2);
      ctx.stroke();
    }
    // 纬线环
    for (const k of [-0.55, 0, 0.55]) {
      const wy = k * r;
      const wr = Math.sqrt(Math.max(0, r * r - wy * wy));
      ctx.beginPath();
      ctx.ellipse(0, wy, wr, wr * 0.24, 0, 0, Math.PI * 2);
      ctx.stroke();
    }

    // 雷达扫频光弧
    const scanA = elapsed * 1.9;
    ctx.strokeStyle = 'rgba(255, 224, 162, 0.52)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(0, 0, r * 1.18, scanA, scanA + 0.85);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(130, 186, 255, 0.38)';
    ctx.beginPath();
    ctx.arc(0, 0, r * 1.32, -scanA * 0.8, -scanA * 0.8 + 0.65);
    ctx.stroke();
    ctx.restore();
  }

  // 情境 3：新星/恒星点亮（四方星尘向中心聚拢并绽放金色晨曦）
  drawIgniteScenario(ctx, w, h, cx, cy, maxR, elapsed, dt) {
    const pulse = 0.82 + 0.18 * Math.sin(elapsed * 4.2);
    const bloomR = Math.min(w, h) * (0.28 + Math.min(0.24, elapsed * 0.18)) * pulse;
    const bloom = ctx.createRadialGradient(cx, cy, 4, cx, cy, bloomR);
    bloom.addColorStop(0, 'rgba(255, 248, 224, 0.36)');
    bloom.addColorStop(0.32, 'rgba(255, 210, 122, 0.24)');
    bloom.addColorStop(0.7, 'rgba(217, 154, 43, 0.07)');
    bloom.addColorStop(1, 'rgba(7, 8, 15, 0)');
    ctx.fillStyle = bloom;
    ctx.fillRect(0, 0, w, h);

    // 星尘向中心汇聚点亮星核
    for (const s of this.stars) {
      s.dist -= dt * s.speed * 0.52;
      if (s.dist < 0.03) {
        s.dist = 0.82 + Math.random() * 0.25;
        s.angle = Math.random() * Math.PI * 2;
      }
      const r = s.dist * maxR * 0.85;
      const x = cx + Math.cos(s.angle) * r;
      const y = cy + Math.sin(s.angle) * r;
      const tx = cx + Math.cos(s.angle) * (r + 18 * s.dist);
      const ty = cy + Math.sin(s.angle) * (r + 18 * s.dist);
      ctx.strokeStyle = s.warm
        ? `rgba(255, 224, 162, ${(s.alpha * 0.85).toFixed(3)})`
        : `rgba(255, 240, 210, ${(s.alpha * 0.52).toFixed(3)})`;
      ctx.lineWidth = s.size * 0.9;
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(x, y);
      ctx.stroke();
    }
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
      this.drawLightPortal(ctx, w, h, cx, cy, maxR, dt);
      this.rafId = requestAnimationFrame((t) => this.drawFrame(t));
      return;
    }

    // 深空宇宙底幕
    const bg = ctx.createRadialGradient(cx, cy, 10, cx, cy, maxR);
    if (this.mode === 'frontier') {
      bg.addColorStop(0, '#0e1424');
      bg.addColorStop(0.55, '#060811');
      bg.addColorStop(1, '#020307');
    } else if (this.mode === 'ignite') {
      bg.addColorStop(0, '#191418');
      bg.addColorStop(0.5, '#080912');
      bg.addColorStop(1, '#030408');
    } else {
      bg.addColorStop(0, '#111628');
      bg.addColorStop(0.52, '#07080f');
      bg.addColorStop(1, '#030408');
    }
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    if (this.mode === 'fold') {
      this.drawFoldScenario(ctx, w, h, cx, cy, elapsed);
      this.rafId = requestAnimationFrame((t) => this.drawFrame(t));
      return;
    }
    if (this.mode === 'pioneer') {
      this.drawPioneerScenario(ctx, w, h, cx, cy, elapsed);
      this.rafId = requestAnimationFrame((t) => this.drawFrame(t));
      return;
    }
    if (this.mode === 'ignite') {
      this.drawIgniteScenario(ctx, w, h, cx, cy, maxR, elapsed, dt);
      this.rafId = requestAnimationFrame((t) => this.drawFrame(t));
      return;
    }

    // warp / frontier / submap / dark-portal
    const pulse = 0.88 + 0.12 * Math.sin(elapsed * 2.4);
    const nebulaR = Math.min(w, h) * (this.mode === 'frontier' ? 0.46 : 0.4) * pulse;
    const neb = ctx.createRadialGradient(cx, cy, 4, cx, cy, nebulaR);
    neb.addColorStop(0, this.mode === 'frontier' ? 'rgba(255, 210, 122, 0.22)' : 'rgba(255, 210, 122, 0.15)');
    neb.addColorStop(0.45, 'rgba(126, 172, 245, 0.08)');
    neb.addColorStop(1, 'rgba(7, 8, 15, 0)');
    ctx.fillStyle = neb;
    ctx.fillRect(0, 0, w, h);

    const speedFactor = this.mode === 'warp' ? 1.75 : this.mode === 'submap' ? 0.58 : this.mode === 'frontier' ? 0.3 : 0.46;
    const streakFactor = this.mode === 'warp' ? 102 : this.mode === 'submap' ? 26 : this.mode === 'frontier' ? 9 : 20;

    for (const s of this.stars) {
      if (this.mode === 'frontier') {
        s.angle += dt * (0.14 + s.speed * 0.09);
        s.dist += dt * s.speed * speedFactor * 0.42;
      } else {
        s.dist += dt * s.speed * speedFactor * (0.35 + s.dist * 1.2);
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
      ctx.lineWidth = this.mode === 'warp' ? s.size * (0.85 + s.dist * 0.95) : s.size;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(x, y);
      ctx.stroke();
    }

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
    } else if (this.mode === 'submap') {
      // 星门双环缓慢折跃
      ctx.save();
      ctx.translate(cx, cy);
      for (let i = 0; i < 2; i += 1) {
        const rr = Math.min(w, h) * (0.22 + i * 0.11);
        ctx.rotate((i === 0 ? 1 : -1) * elapsed * 0.28);
        ctx.strokeStyle = i === 0 ? 'rgba(255, 210, 122, 0.22)' : 'rgba(132, 186, 255, 0.18)';
        ctx.setLineDash([12, 18]);
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.arc(0, 0, rr, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }

    this.rafId = requestAnimationFrame((t) => this.drawFrame(t));
  }

  show({
    mode = 'portal',
    kicker = 'NOOSPHERE',
    title = '跃迁诸界…',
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

  navigate(url, { mode = 'portal', kicker = 'NOOSPHERE', title = '往返星港…', sub = '' } = {}) {
    if (REDUCE_MOTION.matches) {
      location.href = url;
      return;
    }
    try {
      sessionStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          mode,
          kicker,
          title,
          sub,
          forceDark: mode !== 'portal',
          at: Date.now(),
        }),
      );
    } catch {
      // ignore
    }
    this.show({ mode, kicker, title, sub, forceDark: mode !== 'portal' });
    setTimeout(() => {
      location.href = url;
    }, 340);
  }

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
      kicker: payload.kicker || 'NOOSPHERE',
      title: payload.title || '抵达星域…',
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

    requestAnimationFrame(() => {
      setTimeout(() => {
        this.el.classList.remove('instant');
        this.hide();
      }, 240);
    });
  }
}

export const cosmicTransition = new CosmicTransitionDirector();
