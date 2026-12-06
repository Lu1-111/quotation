// 星港档案 / STARPORT ARCHIVE — 纯净进度环、舱门状态栏与飞船观测舱门转场引擎
// 1. 无流动星星背景，保留预设方案 A 的 168px 细环 + 环头星点 + Michroma 纯数字进度 (0 -> 100)
// 2. 上下两扇飞船装甲舱门内嵌 4 组「星港档案」风格遥测状态栏（开拓者姓名 / 权限等级 / 星域坐标 / 气密授权）：
//    - 进度加载中 (0 -> 99)：状态栏呈电子自检闪烁态
//    - 进度转满 100 时      ：状态栏停止闪烁并保持稳定常亮 (.hud-stabilized)，随后中央进度条渐暗 (.loader-dim)
//    - 舱门运动时           ：以沉稳慢速 (1.28s) 打开或合拢关闭，状态栏随舱门一同移出/淡出消失

import { playHyperWarpPrelude } from './hyper-warp.js?v=3';

const STORAGE_KEY = 'sa-cosmic-transition';
const REDUCE_MOTION = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
const RING_R = 66;
const RING_C = 2 * Math.PI * RING_R;

const STAGE_COPY = {
  enter: [
    ['点燃渲染核心', 'IGNITING RENDER CORE'],
    ['核验开拓者权限', 'VERIFYING CLEARANCE'],
    ['校准星图坐标', 'CALIBRATING STAR CHART'],
    ['编织星系轨道', 'WEAVING ORBITS'],
    ['点亮知识恒星', 'LIGHTING KNOWLEDGE STARS'],
  ],
  close: [
    ['收拢星轨坐标', 'RETRACTING ORBITAL LOCK'],
    ['封存观测日志', 'ARCHIVING TELEMETRY'],
    ['核验气密闭锁', 'CHECKING HATCH SEAL'],
  ],
  warp: [
    ['扫描关联引力场', 'SCANNING GRAVITY LINKS'],
    ['计算跃迁航道', 'PLOTTING HYPERLANE'],
    ['锁定目标坐标', 'LOCKING TARGET SECTOR'],
  ],
  frontier: [
    ['探测未知边疆', 'PROBING NEW FRONTIER'],
    ['检索高维信标', 'INDEXING ZHIHU BEACONS'],
    ['构筑初始星域', 'SEEDING NEW SECTOR'],
  ],
  sync: [
    ['接收知乎信标', 'RECEIVING ZHIHU BEACONS'],
    ['提炼知识星核', 'DISTILLING KNOWLEDGE CORES'],
    ['编织星域轨道', 'WEAVING SECTOR ORBITS'],
    ['汇聚星河', 'CONVERGING STAR RIVERS'],
  ],
  default: [
    ['同步星港档案', 'SYNCING STARPORT ARCHIVE'],
    ['校准深空阵列', 'ALIGNING DEEP-SKY ARRAY'],
    ['准备就绪', 'SYSTEMS READY'],
  ],
};

function computeClearance(totalPlanets = 0) {
  const n = Math.max(0, Number(totalPlanets) || 0);
  if (n >= 30) return 'LV.04 · ARCHITECT 构筑师';
  if (n >= 12) return 'LV.03 · CARTOGRAPHER 测绘官';
  if (n >= 4) return 'LV.02 · PATHFINDER 寻路者';
  return 'LV.01 · OBSERVER 观测员';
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
    <div class="sp-hatch-backdrop" aria-hidden="true"></div>

    <div class="sp-hatch sp-hatch--top" aria-hidden="true">
      <div class="sp-hud-row sp-hud-row--top">
        <div class="sp-hud-box" data-hud-slot="pilot">
          <span class="sp-hud-dot"></span>
          <div class="sp-hud-meta">
            <span class="sp-hud-key">PILOT // 开拓者身份</span>
            <strong class="sp-hud-val" id="spHudPilot">PIONEER-01</strong>
          </div>
        </div>
        <div class="sp-hud-box sp-hud-box--gold" data-hud-slot="clearance">
          <span class="sp-hud-dot"></span>
          <div class="sp-hud-meta">
            <span class="sp-hud-key">CLEARANCE // 权限等级</span>
            <strong class="sp-hud-val" id="spHudClearance">LV.01 · OBSERVER 观测员</strong>
          </div>
        </div>
      </div>
      <div class="sp-hatch-edge">
        <span class="sp-hatch-code">BAY-01 // OBSERVATION SHUTTER</span>
        <span class="sp-hatch-code">NOOSPHERE // ARCHIVE</span>
      </div>
    </div>

    <div class="sp-hatch sp-hatch--bottom" aria-hidden="true">
      <div class="sp-hatch-edge">
        <span class="sp-hatch-code">PRESSURE LOCK // NOMINAL</span>
        <span class="sp-hatch-code">SECTOR GATE // 00</span>
      </div>
      <div class="sp-hud-row sp-hud-row--bottom">
        <div class="sp-hud-box" data-hud-slot="sector">
          <span class="sp-hud-dot"></span>
          <div class="sp-hud-meta">
            <span class="sp-hud-key">SECTOR // 星域坐标</span>
            <strong class="sp-hud-val" id="spHudSector">可知星域 · 01 STARS</strong>
          </div>
        </div>
        <div class="sp-hud-box" data-hud-slot="airlock">
          <span class="sp-hud-dot"></span>
          <div class="sp-hud-meta">
            <span class="sp-hud-key">AIRLOCK // 舱门授权</span>
            <strong class="sp-hud-val" id="spHudAirlock">VERIFYING · 授权校验中</strong>
          </div>
        </div>
      </div>
    </div>

    <div class="sp-seam-flash" aria-hidden="true"></div>
    <div class="sp-stage-corners" aria-hidden="true"><i></i><i></i><i></i><i></i></div>

    <div class="cosmic-transition-center" id="cosmicTransitionCenter">
      <div class="starport-loader-ring" aria-hidden="true">
        <svg viewBox="0 0 168 168">
          <circle class="starport-ring-track" cx="84" cy="84" r="${RING_R}"/>
          <circle class="starport-ring-fill" cx="84" cy="84" r="${RING_R}"
                  stroke-dasharray="${RING_C}"
                  stroke-dashoffset="${RING_C}"
                  transform="rotate(-90 84 84)"/>
          <circle class="starport-ring-star" r="2.6" cx="84" cy="18"/>
        </svg>
        <div class="starport-loader-num" id="cosmicLoaderNum">0</div>
      </div>
      <div class="sp-loader-status">
        <span class="sp-status-zh" id="cosmicTransitionTitle">校准星图坐标</span>
        <span class="sp-status-en" id="cosmicTransitionKicker">CALIBRATING STAR CHART</span>
        <span class="sp-status-sub" id="cosmicTransitionSub" hidden></span>
      </div>
    </div>
  `;
  document.body.appendChild(rootEl);
  return rootEl;
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class CosmicTransitionDirector {
  constructor() {
    this.el = null;
    this.ringEl = null;
    this.starEl = null;
    this.numEl = null;
    this.titleEl = null;
    this.kickerEl = null;
    this.subEl = null;
    this.pilotEl = null;
    this.clearanceEl = null;
    this.sectorEl = null;
    this.airlockEl = null;
    this.progress = 0;
    this.rafId = 0;
    this._animateResolve = null;
    this.rampTimer = 0;
    this.hatch = 'open';
    this.stageSteps = STAGE_COPY.default;
    this.customCopyLocked = false;
    this.telemetryProvider = null;
  }

  setTelemetryProvider(fn) {
    if (typeof fn === 'function') this.telemetryProvider = fn;
  }

  mount() {
    if (this.el) return;
    this.el = ensureOverlayDom();
    this.ringEl = this.el.querySelector('.starport-ring-fill');
    this.starEl = this.el.querySelector('.starport-ring-star');
    this.numEl = this.el.querySelector('#cosmicLoaderNum');
    this.titleEl = this.el.querySelector('#cosmicTransitionTitle');
    this.kickerEl = this.el.querySelector('#cosmicTransitionKicker');
    this.subEl = this.el.querySelector('#cosmicTransitionSub');
    this.pilotEl = this.el.querySelector('#spHudPilot');
    this.clearanceEl = this.el.querySelector('#spHudClearance');
    this.sectorEl = this.el.querySelector('#spHudSector');
    this.airlockEl = this.el.querySelector('#spHudAirlock');
  }

  applyTelemetry(override = null, locked = false) {
    this.mount();
    let info = {};
    try {
      if (this.telemetryProvider) info = this.telemetryProvider() || {};
    } catch {
      // ignore
    }
    if (override && typeof override === 'object') {
      info = { ...info, ...override };
    }
    const userName = String(info.userName || 'PIONEER-01').trim() || 'PIONEER-01';
    const totalPlanets = Number(info.totalPlanets ?? info.sectorPlanets ?? 0) || 0;
    const sectorPlanets = Number(info.sectorPlanets ?? totalPlanets) || 0;
    const sectorName = String(info.sectorName || '可知星域').trim() || '可知星域';
    const clearance = info.clearance || computeClearance(totalPlanets);
    const starCountStr = `${String(sectorPlanets).padStart(2, '0')} STARS`;

    if (this.pilotEl) this.pilotEl.textContent = userName;
    if (this.clearanceEl) this.clearanceEl.textContent = clearance;
    if (this.sectorEl) this.sectorEl.textContent = `${sectorName} · ${starCountStr}`;
    if (this.airlockEl) {
      if (locked) {
        this.airlockEl.textContent = this.hatch === 'close'
          ? 'LOCKED · 气密闭锁确认'
          : 'GRANTED · 准予开启舱门';
      } else {
        this.airlockEl.textContent = this.hatch === 'close'
          ? 'SEALING · 气密核验中'
          : 'VERIFYING · 授权校验中';
      }
    }
  }

  setCopy({ kicker, title, sub } = {}) {
    this.mount();
    if (title != null && this.titleEl) this.titleEl.textContent = String(title).replace(/[…\.]+$/u, '');
    if (kicker != null && this.kickerEl) this.kickerEl.textContent = kicker;
    if (sub != null && this.subEl) {
      this.subEl.textContent = sub;
      this.subEl.hidden = !sub;
    }
  }

  renderProgress(pct) {
    this.mount();
    const clamped = Math.max(0, Math.min(100, pct));
    this.progress = clamped;
    if (this.ringEl) {
      this.ringEl.style.strokeDashoffset = String(RING_C * (1 - clamped / 100));
    }
    if (this.starEl) {
      const ang = (clamped / 100) * Math.PI * 2 - Math.PI / 2;
      this.starEl.setAttribute('cx', (84 + RING_R * Math.cos(ang)).toFixed(2));
      this.starEl.setAttribute('cy', (84 + RING_R * Math.sin(ang)).toFixed(2));
    }
    if (this.numEl) {
      this.numEl.textContent = String(Math.round(clamped));
    }
    if (!this.customCopyLocked && this.stageSteps?.length) {
      const idx = Math.min(
        this.stageSteps.length - 1,
        Math.floor((clamped / 100) * this.stageSteps.length),
      );
      const [zh, en] = this.stageSteps[idx];
      if (this.titleEl) this.titleEl.textContent = zh;
      if (this.kickerEl) this.kickerEl.textContent = en;
    }
  }

  cancelAnimation() {
    cancelAnimationFrame(this.rafId);
    this.rafId = 0;
    const prevResolve = this._animateResolve;
    this._animateResolve = null;
    if (typeof prevResolve === 'function') prevResolve();
  }

  animateTo(target, durationMs = 260) {
    this.cancelAnimation();
    const from = this.progress;
    const start = performance.now();
    return new Promise((resolve) => {
      this._animateResolve = resolve;
      const tick = (now) => {
        const k = durationMs <= 0 ? 1 : Math.min(1, (now - start) / durationMs);
        const eased = 1 - Math.pow(1 - k, 2.2);
        this.renderProgress(from + (target - from) * eased);
        if (k < 1) {
          this.rafId = requestAnimationFrame(tick);
        } else {
          this.rafId = 0;
          if (this._animateResolve === resolve) {
            this._animateResolve = null;
          }
          resolve();
        }
      };
      this.rafId = requestAnimationFrame(tick);
    });
  }

  startRamp() {
    clearInterval(this.rampTimer);
    this.renderProgress(0);
    let current = 0;
    this.rampTimer = setInterval(() => {
      if (current >= 90) return;
      const step = current < 45 ? 10 : current < 75 ? 5.5 : 2.2;
      current = Math.min(90, current + step);
      this.animateTo(current, 115);
    }, 115);
  }

  reportProgress(pct, sub = null) {
    clearInterval(this.rampTimer);
    const target = Math.max(this.progress, Math.min(99, Number(pct) || 0));
    this.animateTo(target, 320);
    if (sub != null) {
      this.setCopy({ sub });
    }
  }

  show({
    mode = 'portal',
    hatch = 'open',
    kicker,
    title,
    sub = '',
    telemetry = null,
    manualProgress = false,
  } = {}) {
    this.mount();
    clearInterval(this.rampTimer);
    this.cancelAnimation();

    this.hatch = hatch === 'close' ? 'close' : 'open';
    const copyKey = this.hatch === 'close'
      ? 'close'
      : mode === 'enter'
        ? 'enter'
        : STAGE_COPY[mode]
          ? mode
          : 'default';
    this.stageSteps = STAGE_COPY[copyKey];
    this.customCopyLocked = false;
    this._currentTelemetry = telemetry;

    this.el.dataset.mode = mode;
    this.el.dataset.hatch = this.hatch;
    this.el.classList.remove(
      'on',
      'leaving',
      'hud-stabilized',
      'loader-dim',
      'hatch-opening',
      'hatch-closing',
      'hatch-sealed',
      'fade-out',
    );
    this.el.hidden = false;

    this.applyTelemetry(telemetry, false);

    const [firstZh, firstEn] = this.stageSteps[0];
    this.setCopy({
      title: firstZh,
      kicker: firstEn,
      sub: '',
    });
    if (title && copyKey === 'default') {
      this.customCopyLocked = true;
      this.setCopy({ title, kicker: kicker || firstEn, sub });
    }

    if (manualProgress) {
      this.renderProgress(0);
    } else {
      this.startRamp();
    }
    void this.el.offsetWidth;
    this.el.classList.add('on');
  }

  async hide({ onSealed } = {}) {
    if (!this.el || this.el.hidden) return;
    clearInterval(this.rampTimer);

    if (REDUCE_MOTION.matches) {
      this.cancelAnimation();
      if (typeof onSealed === 'function') await onSealed();
      this.el.className = 'cosmic-transition';
      this.el.hidden = true;
      return;
    }

    // 1. 冲刺填满进度条至 100
    const fillDur = Math.max(180, (100 - this.progress) * 5.6);
    await this.animateTo(100, fillDur);

    // 2. 进度转满 100：舱门状态栏立刻停止闪烁并保持稳定常亮！
    this.applyTelemetry(this._currentTelemetry, true);
    this.el.classList.add('hud-stabilized');
    this.customCopyLocked = true;
    if (this.hatch === 'close') {
      this.setCopy({ title: '舱门闭锁', kicker: 'HATCH SEALING' });
    } else {
      this.setCopy({ title: '权限核验通过', kicker: 'OPENING OBSERVATION HATCH' });
    }
    await wait(380);

    // 3. 中央进度条平滑渐暗消失（此时舱门上的状态栏保持稳定常亮）
    this.el.classList.add('loader-dim');
    await wait(320);

    if (this.hatch === 'close') {
      // 返回时：上下两扇飞船舱门带着稳定状态栏以 1.24s 慢速向中央合拢锁死
      this.el.classList.add('hatch-closing');
      await wait(1240);
      this.el.classList.add('hatch-sealed');
      if (typeof onSealed === 'function') {
        await onSealed();
      }
      await wait(180);
      this.el.classList.add('fade-out');
      await wait(340);
    } else {
      // 进入星图时：上下两扇飞船舱门以 1.28s 慢速向两侧滑开，状态栏随舱门打开一同移出并消失
      this.el.classList.add('hatch-opening');
      await wait(1300);
    }

    this.el.className = 'cosmic-transition';
    this.el.hidden = true;
  }

  async run(options, asyncTask) {
    const hatch = options?.hatch === 'close' ? 'close' : 'open';
    const minDurationMs = REDUCE_MOTION.matches ? 60 : (options?.minDurationMs ?? 960);
    const useHyperWarp = Boolean(options?.hyperWarp) && hatch === 'open' && !REDUCE_MOTION.matches;
    const runParallelWithPrelude = useHyperWarp && options?.hyperWarpParallel !== false;

    const callbacks = {
      setStatus: (sub) => {
        if (sub && this.titleEl) {
          this.customCopyLocked = true;
          this.titleEl.textContent = String(sub).replace(/[…\.]+$/u, '');
        }
      },
      setProgress: (pct, sub) => this.reportProgress(pct, sub),
    };

    let prelude = null;
    let parallelTaskPromise = null;
    if (useHyperWarp) {
      if (runParallelWithPrelude) {
        // 纯网络请求任务在高速穿梭启动瞬间并行出发，零额外等待损耗
        parallelTaskPromise = Promise.resolve().then(() => asyncTask(callbacks));
        parallelTaskPromise.catch(() => {});
      }
      prelude = await playHyperWarpPrelude({
        durationMs: options?.hyperWarpDurationMs ?? 1550,
        kickerLeft: options?.hyperWarpKicker || 'HYPERDRIVE ENGAGED // WARP TRANSIT',
        targetLabel: options?.hyperWarpTarget || 'TARGET: UNKNOWN SECTOR',
        caption: options?.hyperWarpCaption || '正在突破曲率航道 · 跃迁穿梭中',
      });
    }

    const started = performance.now();
    this.show({ ...options, hatch, manualProgress: Boolean(options?.manualProgress) });
    if (prelude) {
      prelude.revealLoadingScreen();
    }

    if (hatch === 'close') {
      const elapsed = performance.now() - started;
      if (elapsed < minDurationMs) {
        await wait(minDurationMs - elapsed);
      }
      let result;
      await this.hide({
        onSealed: async () => {
          result = await asyncTask({
            setStatus: () => {},
            setProgress: () => {},
          });
        },
      });
      return result;
    }

    try {
      const result = parallelTaskPromise
        ? await parallelTaskPromise
        : await asyncTask(callbacks);
      const elapsed = performance.now() - started;
      if (elapsed < minDurationMs) {
        await wait(minDurationMs - elapsed);
      }
      await this.hide();
      return result;
    } catch (err) {
      prelude?.cleanup?.();
      clearInterval(this.rampTimer);
      this.cancelAnimation();
      if (this.el) {
        this.el.className = 'cosmic-transition';
        this.el.hidden = true;
      }
      throw err;
    }
  }

  navigate(url, { mode = 'portal', kicker = 'NOOSPHERE', title = '同步星港档案', sub = '' } = {}) {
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
          at: Date.now(),
        }),
      );
    } catch {
      // ignore
    }
    this.show({ mode, hatch: 'close', kicker, title, sub });
    setTimeout(() => {
      location.href = url;
    }, 480);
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
    this.hatch = 'open';
    this.el.dataset.mode = payload.mode || 'portal';
    this.el.dataset.hatch = 'open';
    this.el.className = 'cosmic-transition on';
    this.el.hidden = false;
    this.applyTelemetry(null, true);
    this.renderProgress(100);
    this.customCopyLocked = true;
    this.setCopy({ title: '抵达星港', kicker: 'OPENING HATCH' });
    requestAnimationFrame(() => {
      this.hide();
    });
  }
}

export const cosmicTransition = new CosmicTransitionDirector();
