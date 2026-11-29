// 「开拓」探索模式整体不规则迷雾覆盖层（完全不修改原版 galaxy.js）：
// - 将当前探索子星图中的全部已点亮星球与连线视为一个整体（计算 2D 凸包 + 胶囊外扩），
//   生成一个平滑、不规则的有机探索疆域形状，内部完全驱散并赋予温和探索微光，
//   外部覆盖带有流动云纹层次的深空暗色迷雾。
// - 采用低通阻尼插值平滑追踪星座轮廓，彻底消除闪屏与跳动，随星球增多疆域自然向外延展。

export function createFogOverlay(fogCanvas, sourceCanvas) {
  if (!fogCanvas || !sourceCanvas) {
    return { setEnabled() {}, setLitCount() {}, stop() {} };
  }

  const ctx = fogCanvas.getContext('2d');

  // 1. 低分辨率星图采样画布（自动过滤 1px 孤立背景星尘，完整捕获所有星球与星链连线）
  const sampleW = 128;
  const sampleH = 72;
  const sampler = document.createElement('canvas');
  sampler.width = sampleW;
  sampler.height = sampleH;
  const sctx = sampler.getContext('2d', { willReadFrequently: true });

  // 2. 预渲染深空云雾纹理（双层错位缓移，让未探索区域呈现有层次的暗色星云迷雾而非死黑）
  const mistSize = 512;
  const mistCanvas = document.createElement('canvas');
  mistCanvas.width = mistSize;
  mistCanvas.height = mistSize;
  const mctx = mistCanvas.getContext('2d');
  buildCosmicMistTexture(mctx, mistSize);

  // 3. 离屏迷雾合成层（略降分辨率以实现丝滑 60fps 羽化边缘）
  const fogLayer = document.createElement('canvas');
  const fctx = fogLayer.getContext('2d');
  const maskLayer = document.createElement('canvas');
  const kctx = maskLayer.getContext('2d');

  const RAYS = 48;
  let enabled = false;
  let litCount = 1;
  let rafId = 0;
  let width = 0;
  let height = 0;
  let layerW = 1;
  let layerH = 1;
  let dpr = 1;
  let lastSampleAt = 0;
  let hasSmoothState = false;

  let smoothCx = 0;
  let smoothCy = 0;
  const smoothRadii = new Float32Array(RAYS);
  let targetCx = 0;
  let targetCy = 0;
  const targetRadii = new Float32Array(RAYS);

  // 为每张迷雾画布生成固定有机的多频边界波相位（柔和呼吸，不闪烁）
  const wavePhase1 = 0.72;
  const wavePhase2 = 2.18;
  const wavePhase3 = 4.05;

  function buildCosmicMistTexture(g, size) {
    g.clearRect(0, 0, size, size);
    let seed = 133791;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0xffffffff;
    };

    // 多层柔和深空暗云与微蓝灰星尘云絮（平铺边界包裹以保证无缝循环）
    for (let i = 0; i < 96; i += 1) {
      const x = rand() * size;
      const y = rand() * size;
      const r = 54 + rand() * 126;
      const isMistBank = i % 2 === 0;
      const color = isMistBank
        ? `rgba(48, 62, 96, ${(0.11 + rand() * 0.13).toFixed(3)})`
        : i % 5 === 0
          ? `rgba(74, 88, 126, ${(0.08 + rand() * 0.08).toFixed(3)})`
          : `rgba(3, 5, 11, ${(0.34 + rand() * 0.28).toFixed(3)})`;

      for (const ox of [-size, 0, size]) {
        for (const oy of [-size, 0, size]) {
          const px = x + ox;
          const py = y + oy;
          if (px + r < 0 || px - r > size || py + r < 0 || py - r > size) continue;
          const grad = g.createRadialGradient(px, py, r * 0.06, px, py, r);
          grad.addColorStop(0, color);
          grad.addColorStop(0.58, color.replace(/[\d.]+\)$/, '0.04)'));
          grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
          g.fillStyle = grad;
          g.beginPath();
          g.arc(px, py, r, 0, Math.PI * 2);
          g.fill();
        }
      }
    }
  }

  function resize() {
    const rect = fogCanvas.getBoundingClientRect();
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = Math.max(1, Math.floor(rect.width || window.innerWidth));
    height = Math.max(1, Math.floor(rect.height || window.innerHeight));
    fogCanvas.width = Math.floor(width * dpr);
    fogCanvas.height = Math.floor(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // 离屏迷雾层使用 0.6x 比例，既保证超顺滑性能又让模糊边界更加绵柔
    layerW = Math.max(160, Math.floor(width * 0.6));
    layerH = Math.max(90, Math.floor(height * 0.6));
    fogLayer.width = layerW;
    fogLayer.height = layerH;
    maskLayer.width = layerW;
    maskLayer.height = layerH;
  }

  // Andrew 单调链 2D 凸包
  function convexHull(points) {
    if (points.length <= 2) return points;
    const pts = points.slice().sort((a, b) => (a.x === b.x ? a.y - b.y : a.x - b.x));
    const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

    const lower = [];
    for (const p of pts) {
      while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
        lower.pop();
      }
      lower.push(p);
    }
    const upper = [];
    for (let i = pts.length - 1; i >= 0; i -= 1) {
      const p = pts[i];
      while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
        upper.pop();
      }
      upper.push(p);
    }
    lower.pop();
    upper.pop();
    return lower.concat(upper);
  }

  // 从原版星图画布采样整个已点亮星座（所有星球 + 较暗星球 + 星链连线），输出统一整体轮廓目标
  function updateTargetEnvelope() {
    if (!sourceCanvas.width || !sourceCanvas.height) {
      setFallbackTarget();
      return;
    }

    try {
      sctx.drawImage(sourceCanvas, 0, 0, sampleW, sampleH);
      const { data } = sctx.getImageData(0, 0, sampleW, sampleH);
      const lumGrid = new Float32Array(sampleW * sampleH);
      const chromaGrid = new Float32Array(sampleW * sampleH);

      for (let i = 0; i < sampleW * sampleH; i += 1) {
        const p = i * 4;
        const r = data[p];
        const g = data[p + 1];
        const b = data[p + 2];
        lumGrid[i] = r * 0.299 + g * 0.587 + b * 0.114;
        chromaGrid[i] = Math.max(r, g, b) - Math.min(r, g, b);
      }

      const detected = [];
      const scaleX = width / sampleW;
      const scaleY = height / sampleH;

      for (let y = 2; y < sampleH - 2; y += 1) {
        for (let x = 2; x < sampleW - 2; x += 1) {
          const idx = y * sampleW + x;
          const lum = lumGrid[idx];
          const chroma = chromaGrid[idx];
          // 捕获亮星核、暗星外晕、以及星链连线；剔除孤立 1px 背景星尘
          const strong = lum >= 46;
          const warmOrLinked = (lum >= 25 || (lum >= 18 && chroma >= 14));
          if (!strong && !warmOrLinked) continue;

          if (!strong) {
            // 需有至少 1 个邻域像素同样发光，过滤散落孤立星尘
            let neighbors = 0;
            if (lumGrid[idx - 1] >= 20) neighbors += 1;
            if (lumGrid[idx + 1] >= 20) neighbors += 1;
            if (lumGrid[idx - sampleW] >= 20) neighbors += 1;
            if (lumGrid[idx + sampleW] >= 20) neighbors += 1;
            if (neighbors < 1) continue;
          }
          detected.push({ x: (x + 0.5) * scaleX, y: (y + 0.5) * scaleY });
        }
      }

      if (detected.length === 0) {
        setFallbackTarget();
        return;
      }

      const hull = convexHull(detected);
      // 计算外接盒中心与凸包质心的均衡中心，保证 2 颗星 + 1 条连线时中心稳稳落在两者正中
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      let sx = 0;
      let sy = 0;
      for (const p of hull) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
        sx += p.x;
        sy += p.y;
      }
      const cx = ((minX + maxX) * 0.5 + sx / hull.length) * 0.5;
      const cy = ((minY + maxY) * 0.5 + sy / hull.length) * 0.5;
      targetCx = cx;
      targetCy = cy;

      // 在凸包顶点与每条凸包边上均匀采样支撑点（形成包裹整个星座和中间连线的无缝整体包络）
      const supportPts = [];
      for (let i = 0; i < hull.length; i += 1) {
        const a = hull[i];
        const b = hull[(i + 1) % hull.length];
        supportPts.push(a);
        const segLen = Math.hypot(b.x - a.x, b.y - a.y);
        const steps = Math.min(8, Math.max(1, Math.floor(segLen / 55)));
        for (let s = 1; s < steps; s += 1) {
          const t = s / steps;
          supportPts.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
        }
      }

      // 疆域外扩留白：基础半径随已点亮星球数缓慢扩张，保证整体被舒展地包住
      const minDim = Math.min(width, height);
      const pad = minDim * (0.165 + Math.min(7, Math.max(0, litCount - 1)) * 0.014);

      // 计算 48 个方向的 Minkowski 和（凸包 ⊕ 留白圆）精确边界距离
      for (let k = 0; k < RAYS; k += 1) {
        const angle = (k / RAYS) * Math.PI * 2;
        const ux = Math.cos(angle);
        const uy = Math.sin(angle);
        let maxT = pad;

        for (let i = 0; i < supportPts.length; i += 1) {
          const dx = supportPts[i].x - cx;
          const dy = supportPts[i].y - cy;
          const proj = dx * ux + dy * uy;
          const perp2 = dx * dx + dy * dy - proj * proj;
          if (perp2 < pad * pad) {
            const tExit = proj + Math.sqrt(Math.max(0, pad * pad - perp2));
            if (tExit > maxT) maxT = tExit;
          }
        }
        targetRadii[k] = Math.min(Math.max(width, height) * 0.92, maxT);
      }

      // 环形高斯平滑 48 方向半径，消除局部尖刺，使疆域过渡如星云般舒展自然
      const tmp = new Float32Array(RAYS);
      for (let pass = 0; pass < 2; pass += 1) {
        for (let k = 0; k < RAYS; k += 1) {
          const prev = targetRadii[(k - 1 + RAYS) % RAYS];
          const curr = targetRadii[k];
          const next = targetRadii[(k + 1) % RAYS];
          tmp[k] = prev * 0.25 + curr * 0.5 + next * 0.25;
        }
        targetRadii.set(tmp);
      }
    } catch {
      setFallbackTarget();
    }
  }

  function setFallbackTarget() {
    targetCx = width * 0.5;
    targetCy = height * 0.5;
    const base = Math.min(width, height) * (0.24 + Math.min(6, Math.max(0, litCount - 1)) * 0.02);
    for (let k = 0; k < RAYS; k += 1) {
      targetRadii[k] = base;
    }
  }

  // 根据 48 方向平滑半径 + 多频有机波浪，绘制一条闭合不规则柔和曲线路径
  function traceOrganicTerritoryPath(g, cx, cy, radii, scaleFactor, timeSec, scaleCanvas = 1) {
    const ptsX = new Float32Array(RAYS);
    const ptsY = new Float32Array(RAYS);

    for (let k = 0; k < RAYS; k += 1) {
      const theta = (k / RAYS) * Math.PI * 2;
      // 柔和不规则多频轮廓波（低速漫游，打造探索疆域海岸线感，绝不闪烁）
      const wave =
        1 +
        0.105 * Math.sin(theta * 3 + wavePhase1 + timeSec * 0.14) +
        0.062 * Math.cos(theta * 5 - wavePhase2 - timeSec * 0.11) +
        0.036 * Math.sin(theta * 7 + wavePhase3 + timeSec * 0.08);
      const r = radii[k] * scaleFactor * wave * scaleCanvas;
      ptsX[k] = cx * scaleCanvas + Math.cos(theta) * r;
      ptsY[k] = cy * scaleCanvas + Math.sin(theta) * r;
    }

    g.beginPath();
    const firstMidX = (ptsX[RAYS - 1] + ptsX[0]) * 0.5;
    const firstMidY = (ptsY[RAYS - 1] + ptsY[0]) * 0.5;
    g.moveTo(firstMidX, firstMidY);
    for (let k = 0; k < RAYS; k += 1) {
      const next = (k + 1) % RAYS;
      const midX = (ptsX[k] + ptsX[next]) * 0.5;
      const midY = (ptsY[k] + ptsY[next]) * 0.5;
      g.quadraticCurveTo(ptsX[k], ptsY[k], midX, midY);
    }
    g.closePath();
  }

  function frame(now) {
    if (!enabled) return;

    // 每 90ms 采样更新一次目标星座包络，60fps 下做极顺滑低通阻尼插值（零闪动）
    if (now - lastSampleAt >= 90) {
      lastSampleAt = now;
      updateTargetEnvelope();
      if (!hasSmoothState) {
        smoothCx = targetCx;
        smoothCy = targetCy;
        smoothRadii.set(targetRadii);
        hasSmoothState = true;
      }
    }

    const lerp = 0.09;
    smoothCx += (targetCx - smoothCx) * lerp;
    smoothCy += (targetCy - smoothCy) * lerp;
    let avgRadius = 0;
    for (let k = 0; k < RAYS; k += 1) {
      smoothRadii[k] += (targetRadii[k] - smoothRadii[k]) * lerp;
      avgRadius += smoothRadii[k];
    }
    avgRadius /= RAYS;

    const t = now * 0.001;
    const sx = layerW / width;

    // 1. 构建离屏深羽化遮罩（整体不规则区域内部 100% 透明清晰，边界如浓雾自然退散无生硬线条）
    kctx.clearRect(0, 0, layerW, layerH);
    kctx.save();
    kctx.filter = 'blur(34px)';
    kctx.fillStyle = '#000000';
    traceOrganicTerritoryPath(kctx, smoothCx, smoothCy, smoothRadii, 0.94, t, sx);
    kctx.fill();
    kctx.restore();

    // 2. 在离屏迷雾层铺设带双层漂移云纹的深空暗色迷雾（随点亮星球数增多逐步淡化退去）
    const fogOpacity = Math.max(0.56, 0.96 - Math.max(0, litCount - 1) * 0.045);
    fctx.globalCompositeOperation = 'source-over';
    fctx.clearRect(0, 0, layerW, layerH);
    fctx.fillStyle = `rgba(4, 6, 13, ${fogOpacity.toFixed(3)})`;
    fctx.fillRect(0, 0, layerW, layerH);

    // 叠加两层极缓漂移的宇宙迷雾云絮，让未探索区域呈现厚重神秘的暗色星云迷雾质感
    fctx.save();
    fctx.globalAlpha = Math.min(0.95, fogOpacity * 0.96);
    const drift1X = ((t * 6) % mistSize) - mistSize;
    const drift1Y = ((t * 3.5) % mistSize) - mistSize;
    for (let x = drift1X; x < layerW; x += mistSize) {
      for (let y = drift1Y; y < layerH; y += mistSize) {
        fctx.drawImage(mistCanvas, x, y);
      }
    }
    fctx.globalAlpha = Math.min(0.68, fogOpacity * 0.65);
    const drift2X = -((t * 4.5) % mistSize);
    const drift2Y = ((t * 2.5) % mistSize) - mistSize;
    for (let x = drift2X; x < layerW; x += mistSize) {
      for (let y = drift2Y; y < layerH; y += mistSize) {
        fctx.drawImage(mistCanvas, x, y);
      }
    }
    fctx.restore();

    // 用深度羽化后的不规则整体形状一次性挖空整个已探索区域（含全部星球与中间连线！）
    fctx.globalCompositeOperation = 'destination-out';
    fctx.drawImage(maskLayer, 0, 0);

    // 3. 最终合成到可见 #fogCanvas
    ctx.clearRect(0, 0, width, height);

    // 3a. 先在已探索不规则整体内部铺一层舒展的“探索抵达”星域辉光（让整体内部明亮通透、与外围浓雾形成鲜明对比）
    ctx.save();
    ctx.filter = 'blur(24px)';
    traceOrganicTerritoryPath(ctx, smoothCx, smoothCy, smoothRadii, 0.98, t, 1);
    const innerGlow = ctx.createRadialGradient(
      smoothCx,
      smoothCy,
      avgRadius * 0.05,
      smoothCx,
      smoothCy,
      Math.max(140, avgRadius * 1.18),
    );
    innerGlow.addColorStop(0, 'rgba(255, 222, 162, 0.14)');
    innerGlow.addColorStop(0.52, 'rgba(136, 184, 255, 0.095)');
    innerGlow.addColorStop(0.88, 'rgba(92, 134, 210, 0.045)');
    innerGlow.addColorStop(1, 'rgba(20, 28, 48, 0)');
    ctx.fillStyle = innerGlow;
    ctx.fill();
    ctx.restore();

    // 3b. 叠加外围带层次云纹的深空迷雾层（已探索区域内部完全清晰，边界自然过渡如退散星云）
    ctx.drawImage(fogLayer, 0, 0, width, height);

    // 3c. 沿不规则迷雾边缘点缀柔和散落的微光云团（取代生硬描边，营造雾气被星光推开的体积感）
    ctx.save();
    for (let k = 0; k < RAYS; k += 4) {
      const theta = (k / RAYS) * Math.PI * 2;
      const wave =
        1 +
        0.105 * Math.sin(theta * 3 + wavePhase1 + t * 0.14) +
        0.062 * Math.cos(theta * 5 - wavePhase2 - t * 0.11) +
        0.036 * Math.sin(theta * 7 + wavePhase3 + t * 0.08);
      const r = smoothRadii[k] * 0.98 * wave;
      const px = smoothCx + Math.cos(theta) * r;
      const py = smoothCy + Math.sin(theta) * r;
      const puffR = Math.max(44, avgRadius * 0.24);
      const puff = ctx.createRadialGradient(px, py, puffR * 0.1, px, py, puffR);
      puff.addColorStop(0, k % 8 === 0 ? 'rgba(255, 214, 142, 0.06)' : 'rgba(120, 168, 255, 0.055)');
      puff.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = puff;
      ctx.beginPath();
      ctx.arc(px, py, puffR, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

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
      hasSmoothState = false;
      lastSampleAt = 0;
      setFallbackTarget();
      smoothCx = targetCx;
      smoothCy = targetCy;
      smoothRadii.set(targetRadii);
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
