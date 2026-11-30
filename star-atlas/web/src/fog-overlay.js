// 「开拓」探索模式 · 深邃流动宇宙暗雾覆盖层（方案 A · 精准 3D 投影绑定）：
// - 严格契合原版 #07080f 深空与 #ffd27a 星光克制美学，彻底摒弃刺眼噪纹与硬边缘；
// - 采用低频柔和无脊 fBm 云团（非大理石/闪电脊纹）构建两层超深邃暗靛/墨黑星云，
//   叠加缓慢顺流微尘，营造静谧、厚重、深不见底的宇宙流动暗雾；
// - 采用 3 阶大跨度羽化（约 180–220px 渐隐过渡带）叠加云密度自然溶解，
//   将已点亮的全部星球与连线整体平滑托出，探索区内部清澈通透、外围深邃流动、边界无任何突兀感。

export function createFogOverlay(fogCanvas, getProjectedNodes, getSceneTime) {
  if (!fogCanvas || typeof getProjectedNodes !== 'function') {
    return { setEnabled() {}, setLitCount() {}, stop() {} };
  }

  const ctx = fogCanvas.getContext('2d');

  // 1. 预生成两张低频、极其绵柔的周期性无缝暗云纹理（绝不使用产生虫纹/大理石纹的 ridge 噪声）
  const texSize = 256;
  const softMistTex = createVelvetCloudTexture(texSize, {
    seed: 21847,
    basePeriod: 3,
    mode: 'velvet_indigo',
  });
  const deepAbyssTex = createVelvetCloudTexture(texSize, {
    seed: 73419,
    basePeriod: 2,
    mode: 'abyss_shadow',
  });

  // 2. 离屏迷雾层与超柔羽化遮罩层（0.5x 分辨率双线性上采样，让暗雾与边缘过渡如丝绒般无任何阶梯）
  const fogLayer = document.createElement('canvas');
  const fctx = fogLayer.getContext('2d');
  const maskLayer = document.createElement('canvas');
  const kctx = maskLayer.getContext('2d');

  // 3. 极稀疏缓移深空暗雾微尘（低存在感，帮助肉眼柔和感知暗雾流动方向与空间深度）
  const motes = Array.from({ length: 34 }, (_, i) => {
    const s = Math.sin(i * 127.1 + 311.7) * 43758.5453;
    const f1 = s - Math.floor(s);
    const s2 = Math.sin(i * 269.5 + 183.3) * 43758.5453;
    const f2 = s2 - Math.floor(s2);
    const s3 = Math.sin(i * 419.2 + 71.9) * 43758.5453;
    const f3 = s3 - Math.floor(s3);
    return {
      x: f1,
      y: f2,
      vx: 0.008 + f3 * 0.011,
      vy: 0.003 + (1 - f3) * 0.006,
      r: 0.8 + f3 * 1.4,
      alpha: 0.06 + f1 * 0.09,
      warm: i % 5 === 0,
      phase: f2 * Math.PI * 2,
    };
  });

  const RAYS = 56;
  let enabled = false;
  let litCount = 1;
  let rafId = 0;
  let width = 0;
  let height = 0;
  let layerW = 1;
  let layerH = 1;
  let dpr = 1;

  let hasSmoothState = false;
  let smoothCx = 0;
  let smoothCy = 0;
  let smoothVisibility = 0;
  const smoothRadii = new Float32Array(RAYS);
  const targetRadii = new Float32Array(RAYS);

  const wavePhase1 = 0.72;
  const wavePhase2 = 2.18;
  const wavePhase3 = 4.05;

  // ---------- 纯粹绵柔的低频无脊周期性 fBm 丝绒星云纹理（绝无硬线条、绝无大理石虫纹） ----------
  function createVelvetCloudTexture(size, { seed, basePeriod, mode }) {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const g = canvas.getContext('2d');
    const img = g.createImageData(size, size);
    const buf = img.data;

    const hash2 = (ix, iy, p, s) => {
      const x = ((ix % p) + p) % p;
      const y = ((iy % p) + p) % p;
      let h = (x * 374761393 + y * 668265263 + s * 1442695041) | 0;
      h = Math.imul(h ^ (h >>> 13), 1274126177);
      h ^= h >>> 16;
      return (h >>> 0) / 4294967295;
    };

    // 五次 Hermite 平滑曲线（C2 连续，杜绝任何块状感）
    const smoother = (t) => t * t * t * (t * (t * 6 - 15) + 10);

    const valueNoise = (u, v, period, s) => {
      const fx = u * period;
      const fy = v * period;
      const ix = Math.floor(fx);
      const iy = Math.floor(fy);
      const tx = smoother(fx - ix);
      const ty = smoother(fy - iy);

      const n00 = hash2(ix, iy, period, s);
      const n10 = hash2(ix + 1, iy, period, s);
      const n01 = hash2(ix, iy + 1, period, s);
      const n11 = hash2(ix + 1, iy + 1, period, s);

      const nx0 = n00 + (n10 - n00) * tx;
      const nx1 = n01 + (n11 - n01) * tx;
      return nx0 + (nx1 - nx0) * ty;
    };

    // 仅 3 阶低频叠加 + 轻微温和域偏移：呈现巨大、柔和、丝绒般的星云云团
    const softFbm = (u, v, p0, s) => {
      const o1 = valueNoise(u, v, p0, s) * 0.58;
      const o2 = valueNoise(u, v, p0 * 2, s + 71) * 0.28;
      const o3 = valueNoise(u, v, p0 * 4, s + 157) * 0.14;
      return o1 + o2 + o3;
    };

    for (let y = 0; y < size; y += 1) {
      const v = y / size;
      for (let x = 0; x < size; x += 1) {
        const u = x / size;
        const wx = (softFbm(u + 0.17, v + 0.31, basePeriod, seed + 13) - 0.5) * 0.16;
        const wy = (softFbm(u + 0.61, v + 0.23, basePeriod, seed + 37) - 0.5) * 0.16;
        const n = softFbm(u + wx, v + wy, basePeriod, seed + 89);

        // 柔和 S 形对比曲线，让云团平滑过渡，无尖锐边缘
        const c = smoother(Math.max(0, Math.min(1, (n - 0.26) / 0.54)));
        const idx = (y * size + x) * 4;

        if (mode === 'velvet_indigo') {
          // 极深克制的丝绒暗夜蓝灰云团（最高亮度极低，沉稳高级、绝不发灰发白）
          buf[idx] = Math.round(8 + c * 15);
          buf[idx + 1] = Math.round(11 + c * 21);
          buf[idx + 2] = Math.round(20 + c * 36);
          buf[idx + 3] = Math.round(c * 145);
        } else {
          // 最深邃的墨黑宇宙暗云（在暗夜蓝云团上方漂移，拉出无尽纵深暗谷）
          buf[idx] = 1;
          buf[idx + 1] = 2;
          buf[idx + 2] = 6;
          buf[idx + 3] = Math.round(c * 218);
        }
      }
    }

    g.putImageData(img, 0, 0);
    return canvas;
  }

  function resize() {
    lastFogFrame = null;
    const rect = fogCanvas.getBoundingClientRect();
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = Math.max(1, Math.floor(rect.width || window.innerWidth));
    height = Math.max(1, Math.floor(rect.height || window.innerHeight));
    fogCanvas.width = Math.floor(width * dpr);
    fogCanvas.height = Math.floor(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // 0.5x 分辨率离屏层：上采样后自动获得更宽广丝滑的羽化与暗雾质感
    layerW = Math.max(180, Math.floor(width * 0.5));
    layerH = Math.max(100, Math.floor(height * 0.5));
    fogLayer.width = layerW;
    fogLayer.height = layerH;
    maskLayer.width = layerW;
    maskLayer.height = layerH;
  }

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

  function computeExactConstellationEnvelope() {
    const raw = getProjectedNodes() || [];
    const valid = raw.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
    if (valid.length === 0) {
      return { visible: false, cx: width * 0.5, cy: height * 0.5 };
    }

    const hull = convexHull(valid);
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let sx = 0;
    let sy = 0;
    let scaleSum = 0;

    for (const p of hull) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
      sx += p.x;
      sy += p.y;
    }
    for (const p of valid) {
      scaleSum += Number.isFinite(p.scale) && p.scale > 0 ? p.scale : 1;
    }

    const cx = ((minX + maxX) * 0.5 + sx / hull.length) * 0.5;
    const cy = ((minY + maxY) * 0.5 + sy / hull.length) * 0.5;
    const avgScale = Math.max(0.35, Math.min(2.6, scaleSum / valid.length));

    const supportPts = [];
    if (hull.length === 1) {
      supportPts.push(hull[0]);
    } else if (hull.length === 2) {
      const [a, b] = hull;
      for (let s = 0; s <= 8; s += 1) {
        const t = s / 8;
        supportPts.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      }
    } else {
      for (let i = 0; i < hull.length; i += 1) {
        const a = hull[i];
        const b = hull[(i + 1) % hull.length];
        supportPts.push(a);
        const segLen = Math.hypot(b.x - a.x, b.y - a.y);
        const steps = Math.min(8, Math.max(1, Math.floor(segLen / 60)));
        for (let s = 1; s < steps; s += 1) {
          const t = s / steps;
          supportPts.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
        }
      }
    }

    const minDim = Math.min(width, height);
    const basePad = minDim * (0.15 + Math.min(7, Math.max(0, litCount - 1)) * 0.014);
    const pad = Math.max(minDim * 0.115, Math.min(minDim * 0.44, basePad * Math.pow(avgScale, 0.55)));
    const maxCap = Math.hypot(width, height) * 1.15;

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
      targetRadii[k] = Math.min(maxCap, maxT);
    }

    const tmp = new Float32Array(RAYS);
    for (let pass = 0; pass < 3; pass += 1) {
      for (let k = 0; k < RAYS; k += 1) {
        const prev = targetRadii[(k - 1 + RAYS) % RAYS];
        const curr = targetRadii[k];
        const next = targetRadii[(k + 1) % RAYS];
        tmp[k] = prev * 0.25 + curr * 0.5 + next * 0.25;
      }
      targetRadii.set(tmp);
    }

    return { visible: true, cx, cy };
  }

  function traceOrganicTerritoryPath(g, cx, cy, radii, scaleFactor, timeSec, scaleCanvas = 1) {
    const ptsX = new Float32Array(RAYS);
    const ptsY = new Float32Array(RAYS);

    for (let k = 0; k < RAYS; k += 1) {
      const theta = (k / RAYS) * Math.PI * 2;
      const wave =
        1 +
        0.09 * Math.sin(theta * 3 + wavePhase1 + timeSec * 0.14) +
        0.05 * Math.cos(theta * 5 - wavePhase2 - timeSec * 0.11) +
        0.028 * Math.sin(theta * 7 + wavePhase3 + timeSec * 0.08);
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

  function drawFlowingTileLayer(g, tex, tileW, tileH, ox, oy, alpha, composite = 'source-over') {
    g.save();
    g.globalCompositeOperation = composite;
    g.globalAlpha = alpha;
    const startX = (((ox % tileW) + tileW) % tileW) - tileW;
    const startY = (((oy % tileH) + tileH) % tileH) - tileH;
    for (let x = startX; x < layerW; x += tileW) {
      for (let y = startY; y < layerH; y += tileH) {
        g.drawImage(tex, x, y, tileW, tileH);
      }
    }
    g.restore();
  }

  let lastFogFrame = null;

  function frame(now) {
    if (!enabled) return;

    const env = computeExactConstellationEnvelope();
    const targetVis = env.visible ? 1 : 0;
    const tick = Math.floor((getSceneTime ? getSceneTime() : now * .001) * 20);
    const t = tick / 20;
    const settled = !env.visible || (hasSmoothState && Math.abs(env.cx - smoothCx) < .05 &&
      Math.abs(env.cy - smoothCy) < .05 && smoothRadii.every((r, i) => Math.abs(r - targetRadii[i]) < .05));
    if (settled && Math.abs(targetVis - smoothVisibility) < .001 && lastFogFrame?.tick === tick &&
        lastFogFrame.count === litCount && lastFogFrame.visible === env.visible) {
      rafId = requestAnimationFrame(frame);
      return;
    }
    lastFogFrame = { tick, count: litCount, visible: env.visible };

    if (env.visible) {
      if (!hasSmoothState) {
        smoothCx = env.cx;
        smoothCy = env.cy;
        smoothRadii.set(targetRadii);
        smoothVisibility = 1;
        hasSmoothState = true;
      } else {
        smoothCx += (env.cx - smoothCx) * 0.42;
        smoothCy += (env.cy - smoothCy) * 0.42;
        for (let k = 0; k < RAYS; k += 1) {
          smoothRadii[k] += (targetRadii[k] - smoothRadii[k]) * 0.28;
        }
      }
    }
    smoothVisibility += (targetVis - smoothVisibility) * 0.14;

    const sx = layerW / width;

    // 1. 三阶超宽丝绒羽化遮罩（总过渡带长达 ~180–220px，彻底消除突兀分界线！）
    kctx.clearRect(0, 0, layerW, layerH);
    if (smoothVisibility > 0.02) {
      kctx.save();
      // 外阶：极柔和宽幅预淡出（让迷雾从很远处就开始自然变薄）
      kctx.globalAlpha = 0.36 * smoothVisibility;
      kctx.filter = 'blur(68px)';
      kctx.fillStyle = '#000000';
      traceOrganicTerritoryPath(kctx, smoothCx, smoothCy, smoothRadii, 1.2, t, sx);
      kctx.fill();

      // 中阶：主柔化过渡带
      kctx.globalAlpha = 0.72 * smoothVisibility;
      kctx.filter = 'blur(44px)';
      traceOrganicTerritoryPath(kctx, smoothCx, smoothCy, smoothRadii, 1.0, t, sx);
      kctx.fill();

      // 内核：保证所有星球与连线所在区域 100% 清澈透明
      kctx.globalAlpha = 1.0 * smoothVisibility;
      kctx.filter = 'blur(24px)';
      traceOrganicTerritoryPath(kctx, smoothCx, smoothCy, smoothRadii, 0.8, t, sx);
      kctx.fill();
      kctx.restore();
    }

    // 2. 构建深邃、静谧、缓缓流动的丝绒暗雾层（颜色极深，拒绝发灰大理石纹）
    const fogOpacity = Math.max(0.76, 0.99 - Math.max(0, litCount - 1) * 0.028);
    fctx.globalCompositeOperation = 'source-over';
    fctx.clearRect(0, 0, layerW, layerH);

    // 2a. 极深墨夜底幕（#010205 -> #03050c，赋予沉静深渊感）
    const abyssGrad = fctx.createRadialGradient(
      layerW * 0.5,
      layerH * 0.5,
      layerW * 0.06,
      layerW * 0.5,
      layerH * 0.5,
      Math.hypot(layerW, layerH) * 0.58,
    );
    abyssGrad.addColorStop(0, `rgba(3, 5, 11, ${(fogOpacity * 0.95).toFixed(3)})`);
    abyssGrad.addColorStop(0.55, `rgba(2, 3, 8, ${(fogOpacity * 0.985).toFixed(3)})`);
    abyssGrad.addColorStop(1, `rgba(1, 1, 4, ${Math.min(0.995, fogOpacity + 0.02).toFixed(3)})`);
    fctx.fillStyle = abyssGrad;
    fctx.fillRect(0, 0, layerW, layerH);

    // 2b. 第一层（远景深流）：极大尺度的丝绒深靛暗云缓慢向右下方流动
    const tile1 = Math.max(460, Math.round(layerW * 0.95));
    drawFlowingTileLayer(
      fctx,
      softMistTex,
      tile1,
      tile1,
      t * 14 + Math.sin(t * 0.2) * 20,
      t * 7 + Math.cos(t * 0.16) * 14,
      0.88 * fogOpacity,
      'screen',
    );

    // 2c. 第二层（中景对流）：反向缓缓涌动的另一层丝绒暗云，两层交错呈现出呼吸流动的深海/深空云气
    const tile2 = Math.max(380, Math.round(layerW * 0.72));
    drawFlowingTileLayer(
      fctx,
      softMistTex,
      tile2,
      tile2,
      -t * 19 + Math.cos(t * 0.26) * 22,
      t * 10 + Math.sin(t * 0.22) * 16,
      0.62 * fogOpacity,
      'screen',
    );

    // 2d. 第三层（前景墨黑深渊暗云）：大块更深黑的暗云缓缓横移，制造“深不见底”的立体纵深感
    const tile3 = Math.max(420, Math.round(layerW * 0.82));
    drawFlowingTileLayer(
      fctx,
      deepAbyssTex,
      tile3,
      tile3,
      -t * 15 + Math.sin(t * 0.18) * 18,
      -t * 8 + Math.cos(t * 0.15) * 14,
      0.92 * fogOpacity,
      'source-over',
    );

    // 2e. 极淡深空顺流微尘（只在迷雾区域内可见，轻柔暗示宇宙暗流方向）
    fctx.save();
    for (let i = 0; i < motes.length; i += 1) {
      const m = motes[i];
      const mx = (((m.x + t * m.vx) % 1) + 1) % 1;
      const my = (((m.y + t * m.vy + Math.sin(t * 0.35 + m.phase) * 0.015) % 1) + 1) % 1;
      const pulse = 0.55 + 0.45 * Math.sin(t * 0.8 + m.phase);
      fctx.fillStyle = m.warm
        ? `rgba(255, 218, 152, ${(m.alpha * pulse).toFixed(3)})`
        : `rgba(148, 178, 224, ${(m.alpha * pulse).toFixed(3)})`;
      fctx.beginPath();
      fctx.arc(mx * layerW, my * layerH, m.r, 0, Math.PI * 2);
      fctx.fill();
    }
    fctx.restore();

    // 2f. 四周深渊暗角进一步压深
    const edgeVignette = fctx.createRadialGradient(
      layerW * 0.5,
      layerH * 0.5,
      Math.min(layerW, layerH) * 0.25,
      layerW * 0.5,
      layerH * 0.5,
      Math.hypot(layerW, layerH) * 0.56,
    );
    edgeVignette.addColorStop(0, 'rgba(0, 0, 0, 0)');
    edgeVignette.addColorStop(1, 'rgba(1, 1, 4, 0.72)');
    fctx.fillStyle = edgeVignette;
    fctx.fillRect(0, 0, layerW, layerH);

    // 2g. 用三阶超宽羽化有机形状平滑挖空探索到达区域（边缘自然如墨烟散去，绝无突兀边界）
    fctx.globalCompositeOperation = 'destination-out';
    fctx.drawImage(maskLayer, 0, 0);

    // 3. 合成到可见 #fogCanvas（保持探索区域内部纯净深空与原版星光，只给极克制的暖星辉衬底）
    ctx.clearRect(0, 0, width, height);

    if (smoothVisibility > 0.02) {
      let avgR = 0;
      for (let k = 0; k < RAYS; k += 1) avgR += smoothRadii[k];
      avgR /= RAYS;
      ctx.save();
      ctx.globalAlpha = smoothVisibility;
      ctx.filter = 'blur(42px)';
      traceOrganicTerritoryPath(ctx, smoothCx, smoothCy, smoothRadii, 0.92, t, 1);
      const subtleWarmth = ctx.createRadialGradient(
        smoothCx,
        smoothCy,
        avgR * 0.05,
        smoothCx,
        smoothCy,
        Math.max(150, avgR * 1.08),
      );
      subtleWarmth.addColorStop(0, 'rgba(255, 220, 160, 0.055)');
      subtleWarmth.addColorStop(0.6, 'rgba(110, 152, 224, 0.032)');
      subtleWarmth.addColorStop(1, 'rgba(7, 8, 15, 0)');
      ctx.fillStyle = subtleWarmth;
      ctx.fill();
      ctx.restore();
    }

    ctx.drawImage(fogLayer, 0, 0, width, height);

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
      smoothVisibility = 0;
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
