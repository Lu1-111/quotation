// 「开拓」探索模式黑暗迷雾覆盖层（完全不修改原版 galaxy.js）：
// 实时低成本采样原版 #galaxyCanvas 中被点亮星球的明亮星核屏幕坐标，
// 以暗色宇宙迷雾覆盖未知空间，并在每颗已点亮星球周围柔和驱散出清晰星域；
// 随着用户不断通过「跃迁」点亮更多星球，驱散光圈不断叠加扩展，迷雾逐步退去。

export function createFogOverlay(fogCanvas, sourceCanvas) {
  if (!fogCanvas || !sourceCanvas) {
    return { setEnabled() {}, setLitCount() {}, stop() {} };
  }

  const ctx = fogCanvas.getContext('2d');
  const sampleW = 160;
  const sampleH = 90;
  const sampler = document.createElement('canvas');
  sampler.width = sampleW;
  sampler.height = sampleH;
  const sctx = sampler.getContext('2d', { willReadFrequently: true });

  let enabled = false;
  let litCount = 1;
  let rafId = 0;
  let width = 0;
  let height = 0;
  let dpr = 1;
  let lastSampleAt = 0;
  let smoothedClearings = []; // [{ x, y, r }]

  function resize() {
    const rect = fogCanvas.getBoundingClientRect();
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = Math.max(1, Math.floor(rect.width || window.innerWidth));
    height = Math.max(1, Math.floor(rect.height || window.innerHeight));
    fogCanvas.width = Math.floor(width * dpr);
    fogCanvas.height = Math.floor(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  // 从原版星图画布中提取高亮星核聚簇坐标（忽略暗淡背景星尘）
  function detectBrightStarClearings() {
    if (!sourceCanvas.width || !sourceCanvas.height) return [];
    try {
      sctx.drawImage(sourceCanvas, 0, 0, sampleW, sampleH);
      const { data } = sctx.getImageData(0, 0, sampleW, sampleH);
      const pts = [];
      for (let y = 2; y < sampleH - 2; y += 1) {
        for (let x = 2; x < sampleW - 2; x += 1) {
          const i = (y * sampleW + x) * 4;
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          // 亮星核与强辉光区域亮度极高（远高于深空背景和微弱星尘）
          const lum = r * 0.299 + g * 0.587 + b * 0.114;
          if (lum >= 152) {
            pts.push({ x, y, lum });
          }
        }
      }
      if (pts.length === 0) {
        return [{ x: width * 0.5, y: height * 0.5 }];
      }

      // 简单空间聚类合并同一颗星的相邻亮像素
      pts.sort((a, b) => b.lum - a.lum);
      const clusters = [];
      for (const p of pts) {
        let merged = false;
        for (const c of clusters) {
          if (Math.hypot(p.x - c.x, p.y - c.y) <= 9) {
            c.sx += p.x * p.lum;
            c.sy += p.y * p.lum;
            c.w += p.lum;
            c.x = c.sx / c.w;
            c.y = c.sy / c.w;
            merged = true;
            break;
          }
        }
        if (!merged) {
          clusters.push({ x: p.x, y: p.y, sx: p.x * p.lum, sy: p.y * p.lum, w: p.lum });
          if (clusters.length >= 24) break;
        }
      }

      const scaleX = width / sampleW;
      const scaleY = height / sampleH;
      return clusters.map((c) => ({ x: c.x * scaleX, y: c.y * scaleY }));
    } catch {
      return [{ x: width * 0.5, y: height * 0.5 }];
    }
  }

  function frame(now) {
    if (!enabled) return;
    if (now - lastSampleAt >= 48) {
      lastSampleAt = now;
      const detected = detectBrightStarClearings();
      const baseRadius = Math.min(width, height) * (0.21 + Math.min(8, Math.max(0, litCount - 1)) * 0.022);
      smoothedClearings = detected.map((pt, idx) => {
        const prev = smoothedClearings[idx];
        return {
          x: prev ? prev.x + (pt.x - prev.x) * 0.35 : pt.x,
          y: prev ? prev.y + (pt.y - prev.y) * 0.35 : pt.y,
          r: baseRadius,
        };
      });
    }

    // 随已点亮星球数量增加，整体迷雾浓度逐步淡化（1 颗星 ~0.91，8 颗以上逐步散开）
    const fogOpacity = Math.max(0.28, 0.92 - Math.max(0, litCount - 1) * 0.075);
    const t = now * 0.00055;

    ctx.clearRect(0, 0, width, height);
    ctx.globalCompositeOperation = 'source-over';

    // 1. 铺设深邃黑暗迷雾底幕
    const veilGrad = ctx.createRadialGradient(
      width * (0.5 + Math.sin(t) * 0.06),
      height * (0.5 + Math.cos(t * 0.8) * 0.05),
      40,
      width * 0.5,
      height * 0.5,
      Math.max(width, height) * 0.85,
    );
    veilGrad.addColorStop(0, `rgba(6, 8, 16, ${(fogOpacity * 0.88).toFixed(3)})`);
    veilGrad.addColorStop(0.55, `rgba(4, 5, 11, ${(fogOpacity * 0.96).toFixed(3)})`);
    veilGrad.addColorStop(1, `rgba(2, 3, 7, ${Math.min(0.98, fogOpacity + 0.05).toFixed(3)})`);
    ctx.fillStyle = veilGrad;
    ctx.fillRect(0, 0, width, height);

    // 2. 在每颗点亮星球周围用柔和径向渐变驱散迷雾
    ctx.globalCompositeOperation = 'destination-out';
    for (let i = 0; i < smoothedClearings.length; i += 1) {
      const c = smoothedClearings[i];
      const breathe = 0.96 + 0.04 * Math.sin(t * 2.2 + i * 1.4);
      const rad = c.r * breathe;
      const hole = ctx.createRadialGradient(c.x, c.y, rad * 0.12, c.x, c.y, rad);
      hole.addColorStop(0.0, 'rgba(0,0,0,1)');
      hole.addColorStop(0.52, 'rgba(0,0,0,0.86)');
      hole.addColorStop(0.82, 'rgba(0,0,0,0.28)');
      hole.addColorStop(1.0, 'rgba(0,0,0,0)');
      ctx.fillStyle = hole;
      ctx.beginPath();
      ctx.arc(c.x, c.y, rad, 0, Math.PI * 2);
      ctx.fill();
    }

    // 3. 在迷雾边缘添一层极淡的星雾微光
    ctx.globalCompositeOperation = 'source-over';
    for (let i = 0; i < smoothedClearings.length; i += 1) {
      const c = smoothedClearings[i];
      const ring = ctx.createRadialGradient(c.x, c.y, c.r * 0.72, c.x, c.y, c.r * 1.06);
      ring.addColorStop(0, 'rgba(130, 175, 255, 0)');
      ring.addColorStop(0.65, 'rgba(130, 175, 255, 0.05)');
      ring.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = ring;
      ctx.beginPath();
      ctx.arc(c.x, c.y, c.r * 1.06, 0, Math.PI * 2);
      ctx.fill();
    }

    rafId = requestAnimationFrame(frame);
  }

  function onResize() {
    if (enabled) resize();
  }

  function setEnabled(nextEnabled, count = litCount) {
    litCount = Math.max(1, Number(count) || 1);
    const shouldRun = Boolean(nextEnabled);
    if (shouldRun === enabled) return;
    enabled = shouldRun;
    fogCanvas.hidden = !enabled;
    if (enabled) {
      resize();
      smoothedClearings = [];
      lastSampleAt = 0;
      window.addEventListener('resize', onResize);
      rafId = requestAnimationFrame(frame);
    } else {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', onResize);
      ctx.clearRect(0, 0, width, height);
    }
  }

  function setLitCount(count) {
    litCount = Math.max(1, Number(count) || 1);
  }

  function stop() {
    setEnabled(false);
  }

  return { setEnabled, setLitCount, stop };
}
