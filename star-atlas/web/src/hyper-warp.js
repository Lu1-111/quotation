// 共享全屏高速星际穿梭过场（Canvas 径向星轨加速 -> 峰值纯白闪光 -> 闪入星港加载页面）
// 风格严格与星港档案（Starport Archive）保持一致：Michroma 字体、星辉金 #ffd27a、遥测青 #8ccaff、深空黑曜底色。

const STYLE_ID = 'saHyperWarpStyles';
const LAYER_ID = 'saHyperWarpLayer';
const FLASH_ID = 'saHyperWarpFlash';

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function ensureHyperWarpStyles() {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .sa-hw-layer {
      position: fixed;
      inset: 0;
      z-index: 24000;
      background: #03060f;
      opacity: 0;
      pointer-events: auto;
      transition: opacity 0.24s ease;
    }
    .sa-hw-layer.on {
      opacity: 1;
    }
    .sa-hw-canvas {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      display: block;
    }
    .sa-hw-hud {
      position: absolute;
      inset: 0;
      pointer-events: none;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      padding: 26px 32px;
    }
    .sa-hw-hud-top {
      display: flex;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
    }
    .sa-hw-tag {
      font-family: var(--font-display, 'Michroma', sans-serif);
      font-size: 10px;
      letter-spacing: 0.22em;
      color: rgba(255, 230, 184, 0.86);
      text-shadow: 0 0 12px rgba(255, 210, 122, 0.45);
      max-width: 46vw;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .sa-hw-center {
      margin: auto;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 10px;
      text-align: center;
    }
    .sa-hw-velocity {
      font-family: var(--font-display, 'Michroma', sans-serif);
      font-size: clamp(28px, 5vw, 48px);
      letter-spacing: 0.16em;
      color: #ffffff;
      text-shadow:
        0 0 22px rgba(140, 202, 255, 0.88),
        0 0 42px rgba(255, 210, 122, 0.58);
    }
    .sa-hw-caption {
      font-family: var(--font-default, 'Michroma', 'Noto Sans SC', sans-serif);
      font-size: 13px;
      font-weight: 300;
      letter-spacing: 0.24em;
      color: #ffe6b8;
      padding: 5px 14px;
      background: rgba(3, 6, 15, 0.64);
      border: 1px solid rgba(255, 210, 122, 0.36);
      text-shadow: 0 1px 12px rgba(3, 6, 15, 0.96);
    }
    .sa-hw-flash {
      position: fixed;
      inset: 0;
      z-index: 25000;
      background: radial-gradient(circle at center, #ffffff 0%, #f6f9ff 62%, #e8f1ff 100%);
      opacity: 0;
      pointer-events: none;
      transition: opacity 0.32s cubic-bezier(0.22, 1, 0.36, 1);
    }
    .sa-hw-flash.peak {
      opacity: 1;
    }
    .sa-hw-flash.fade {
      opacity: 0;
      transition-duration: 0.52s;
    }
    @media (max-width: 760px) {
      .sa-hw-hud {
        padding: 18px 16px;
      }
      .sa-hw-tag {
        font-size: 8.5px;
        max-width: 92vw;
      }
      .sa-hw-caption {
        font-size: 12px;
        letter-spacing: 0.16em;
      }
    }
  `;
  document.head.appendChild(style);
}

function ensureHyperWarpDom() {
  ensureHyperWarpStyles();
  let layer = document.getElementById(LAYER_ID);
  if (!layer) {
    layer = document.createElement('div');
    layer.id = LAYER_ID;
    layer.className = 'sa-hw-layer';
    layer.setAttribute('aria-hidden', 'true');
    layer.hidden = true;
    layer.innerHTML = `
      <canvas class="sa-hw-canvas" id="saHyperWarpCanvas"></canvas>
      <div class="sa-hw-hud">
        <div class="sa-hw-hud-top">
          <span class="sa-hw-tag" id="saHyperWarpTagLeft">HYPERDRIVE ENGAGED // WARP TRANSIT</span>
          <span class="sa-hw-tag" id="saHyperWarpTagRight">TARGET: UNKNOWN SECTOR</span>
        </div>
        <div class="sa-hw-center">
          <span class="sa-hw-velocity" id="saHyperWarpVelocity">0.00c</span>
          <span class="sa-hw-caption" id="saHyperWarpCaption">正在突破曲率航道 · 跃迁穿梭中</span>
        </div>
      </div>
    `;
    document.body.appendChild(layer);
  }
  let flash = document.getElementById(FLASH_ID);
  if (!flash) {
    flash = document.createElement('div');
    flash.id = FLASH_ID;
    flash.className = 'sa-hw-flash';
    flash.setAttribute('aria-hidden', 'true');
    flash.hidden = true;
    document.body.appendChild(flash);
  }
  return { layer, flash };
}

let activeWarpToken = 0;

/**
 * 播放高速星际穿梭动画并在峰值触发纯白闪光。
 * 返回 { revealLoadingScreen(), cleanup() }：
 * - 调用方在挂载星港加载页面后调用 revealLoadingScreen()，即可从纯白平滑闪入加载页面；
 * - 若中途出错调用 cleanup() 可立刻清理所有遮罩。
 */
export async function playHyperWarpPrelude({
  durationMs = 1550,
  kickerLeft = 'HYPERDRIVE ENGAGED // WARP TRANSIT',
  targetLabel = 'TARGET: UNKNOWN SECTOR',
  caption = '正在突破曲率航道 · 跃迁穿梭中',
} = {}) {
  const token = ++activeWarpToken;
  const reduceMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduceMotion) {
    return {
      revealLoadingScreen() {},
      cleanup() {},
    };
  }

  const { layer, flash } = ensureHyperWarpDom();
  const canvas = document.getElementById('saHyperWarpCanvas');
  const velEl = document.getElementById('saHyperWarpVelocity');
  const capEl = document.getElementById('saHyperWarpCaption');
  const leftEl = document.getElementById('saHyperWarpTagLeft');
  const rightEl = document.getElementById('saHyperWarpTagRight');

  if (leftEl) leftEl.textContent = String(kickerLeft || 'HYPERDRIVE ENGAGED // WARP TRANSIT');
  if (rightEl) rightEl.textContent = String(targetLabel || 'TARGET: UNKNOWN SECTOR');
  if (capEl) capEl.textContent = String(caption || '正在突破曲率航道 · 跃迁穿梭中');
  if (velEl) velEl.textContent = '0.00c';

  const cleanup = () => {
    layer.classList.remove('on');
    layer.hidden = true;
    flash.classList.remove('peak', 'fade');
    flash.hidden = true;
  };

  const ctx = canvas?.getContext('2d');
  if (!canvas || !ctx) {
    return { revealLoadingScreen: cleanup, cleanup };
  }

  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const width = window.innerWidth;
  const height = window.innerHeight;
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  const cx = width * 0.5;
  const cy = height * 0.5;
  const maxDist = Math.hypot(cx, cy) * 1.15;

  const streaks = Array.from({ length: 320 }, () => {
    const angle = Math.random() * Math.PI * 2;
    const depth = 0.08 + Math.random() * 0.92;
    const tonePick = Math.random();
    return {
      angle,
      dist: depth * maxDist,
      speed: 0.72 + Math.random() * 1.65,
      width: 0.8 + Math.random() * 1.8,
      color: tonePick < 0.34 ? 'gold' : tonePick < 0.72 ? 'cyan' : 'white',
    };
  });

  // 清除任何残留白闪状态
  flash.classList.remove('peak', 'fade');
  flash.hidden = true;

  layer.hidden = false;
  void layer.offsetWidth;
  layer.classList.add('on');

  await new Promise((resolve) => {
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
      if (done || token !== activeWarpToken) {
        finish();
        return;
      }
      if (startTs == null) {
        startTs = now;
        lastTs = now;
      }
      const elapsed = Math.max(0, now - startTs);
      const dt = Math.max(0.2, Math.min(48, Math.max(0, now - lastTs)) / 16.67);
      lastTs = now;
      const p = Math.max(0, Math.min(1, elapsed / Math.max(1, durationMs)));
      const accel = 1 + Math.pow(p, 2.25) * 46;

      try {
        if (velEl) {
          const warpSpeed = Math.pow(p, 2.0) * 12.8;
          velEl.textContent = `${warpSpeed.toFixed(2)}c`;
        }

        ctx.fillStyle = `rgba(3, 6, 15, ${(0.34 - p * 0.16).toFixed(3)})`;
        ctx.fillRect(0, 0, width, height);

        const coreRadius = Math.max(1, 56 + Math.pow(p, 2.6) * Math.max(width, height) * 0.74);
        const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, coreRadius);
        grad.addColorStop(0, `rgba(255, 255, 255, ${(0.18 + Math.pow(p, 2.3) * 0.82).toFixed(3)})`);
        grad.addColorStop(0.32, `rgba(210, 236, 255, ${(0.14 + Math.pow(p, 1.9) * 0.54).toFixed(3)})`);
        grad.addColorStop(0.68, `rgba(255, 210, 122, ${(0.08 + p * 0.18).toFixed(3)})`);
        grad.addColorStop(1, 'rgba(3, 6, 15, 0)');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, width, height);

        const shake = p > 0.45 ? (p - 0.45) * 3.6 : 0;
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
          const tailLen = Math.max(8, (s.dist - prevDist) * (1.5 + p * 3.3));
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

  if (token !== activeWarpToken) {
    cleanup();
    return { revealLoadingScreen() {}, cleanup };
  }

  // 峰值纯白闪光
  flash.hidden = false;
  flash.classList.remove('fade');
  void flash.offsetWidth;
  flash.classList.add('peak');
  await wait(330);

  // 在纯白遮罩下隐藏穿梭层，准备切入星港加载页面
  layer.classList.remove('on');
  layer.hidden = true;

  let revealed = false;
  const revealLoadingScreen = () => {
    if (revealed) return;
    revealed = true;
    requestAnimationFrame(() => {
      flash.classList.remove('peak');
      flash.classList.add('fade');
    });
    setTimeout(() => {
      if (token === activeWarpToken) {
        flash.hidden = true;
        flash.classList.remove('fade');
      }
    }, 560);
  };

  return { revealLoadingScreen, cleanup };
}
