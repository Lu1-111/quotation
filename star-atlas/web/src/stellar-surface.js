// 多形态拟真动态恒星渲染器（6 种天体物理形态模型，统一延续经典暖金恒星光色）：
// 1. CLASSIC_SOLAR   经典主序星     —— 真实太阳光球 + 动态日珥 + 放射状丝缕日冕
// 2. BINARY_PAIR     密近双星系统   —— 主星与伴星绕质心三维公转 + 洛希瓣等离物质流桥
// 3. ACCRETION_DISK  星周吸积盘恒星 —— 像素级程序化湍流螺旋吸积盘（三维仿射投影，严格前后半盘遮挡）
// 4. BIPOLAR_JET     双极喷流恒星   —— 致密星周吸积环带 + 羽化柔边相对论双极等离子喷流与激波亮节
// 5. MAGNETIC_CORONA 偶极磁环恒星   —— SDO 风格多股纤细交织等离子磁拱环与色球耀斑足点
// 6. WIND_SHELL      恒星风壳层星   —— 沃尔夫-拉叶型像素级湍流多层偏心星风尘埃壳（JWST WR-140 质感）
const turn = Math.PI * 2;

export const STELLAR_MODELS = Object.freeze([
  {
    code: 'CLASSIC_SOLAR',
    label: '经典主序星',
    description: '标准光球沸腾对流、拱形日珥与柔和广域日冕。',
    coreScale: 1.0,
    haloScale: 1.0,
  },
  {
    code: 'BINARY_PAIR',
    label: '密近双星系统',
    description: '主星与较亮伴星沿三维倾角轨道互绕，并由洛希瓣等离物质流桥相连。',
    coreScale: 0.84,
    haloScale: 1.04,
  },
  {
    code: 'ACCRETION_DISK',
    label: '星周吸积盘恒星',
    description: '赤道面环绕多层三维倾斜星周吸积盘，可见螺旋湍流尘带、缝隙与亮热内缘。',
    coreScale: 0.92,
    haloScale: 1.02,
  },
  {
    code: 'BIPOLAR_JET',
    label: '双极喷流恒星',
    description: '自转轴两极向外喷射羽化准直相对论等离子双喷流，伴随螺旋磁束与激波亮节。',
    coreScale: 0.92,
    haloScale: 1.00,
  },
  {
    code: 'MAGNETIC_CORONA',
    label: '偶极磁环恒星',
    description: '强偶极磁场在高空构筑多组交织纤细等离子磁拱环与耀斑足点。',
    coreScale: 0.95,
    haloScale: 1.00,
  },
  {
    code: 'WIND_SHELL',
    label: '恒星风壳层星',
    description: '强恒星风向外吹塑出多层偏心湍流尘埃星风壳层与柔和放射气羽。',
    coreScale: 0.90,
    haloScale: 1.06,
  },
]);

function avalanche(seed) {
  let h = seed >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

export function getStarModelProfile(seed) {
  const idx = avalanche(seed) % STELLAR_MODELS.length;
  return STELLAR_MODELS[idx];
}

function seeded(seed) {
  let value = seed >>> 0;
  return () => {
    value = (Math.imul(value, 1664525) + 1013904223) >>> 0;
    return value / 4294967296;
  };
}

// 轻量确定性 2D 梯度/值噪声 + FBM（用于生成拟真吸积盘、星风壳层、喷流羽化纹理）
function hash2i(ix, iy, seed) {
  let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 2246822519)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function noise2d(x, y, seed) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash2i(ix, iy, seed);
  const b = hash2i(ix + 1, iy, seed);
  const c = hash2i(ix, iy + 1, seed);
  const d = hash2i(ix + 1, iy + 1, seed);
  return (a + (b - a) * ux) * (1 - uy) + (c + (d - c) * ux) * uy;
}

function fbm2d(x, y, seed, octaves = 4) {
  let sum = 0;
  let amp = 0.52;
  let freq = 1;
  for (let i = 0; i < octaves; i++) {
    sum += amp * noise2d(x * freq, y * freq, seed + i * 97);
    freq *= 2.04;
    amp *= 0.5;
  }
  return sum;
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function loadPlate(name, notify) {
  const image = new Image();
  image.decoding = 'async';
  image.onload = () => notify?.();
  image.src = new URL('./assets/' + name + '.webp?v=2', import.meta.url).href;
  return image;
}

function circle(context, radius) {
  context.beginPath();
  context.arc(0, 0, radius, 0, turn);
}

function majesticHalo(context, time = 0, seed = 0, scaleMul = 1) {
  // 保持原版柔和、通透、无硬边的三层暖金光晕（外延至 15.5R），不刺眼不染黄全屏
  const pulse = (1 + 0.022 * Math.sin(time * 0.62 + (seed % 17))) * scaleMul;
  const pulse2 = (1 + 0.016 * Math.cos(time * 0.88 + (seed % 11))) * scaleMul;
  context.save();
  context.globalCompositeOperation = 'lighter';

  const epicOuter = 15.5 * pulse;
  const epicGlow = context.createRadialGradient(0, 0, 0.88, 0, 0, epicOuter);
  epicGlow.addColorStop(0.00, 'rgba(255,224,168,0.28)');
  epicGlow.addColorStop(0.09, 'rgba(255,210,144,0.21)');
  epicGlow.addColorStop(0.20, 'rgba(248,190,122,0.135)');
  epicGlow.addColorStop(0.34, 'rgba(232,168,108,0.075)');
  epicGlow.addColorStop(0.50, 'rgba(202,146,104,0.036)');
  epicGlow.addColorStop(0.68, 'rgba(164,128,118,0.015)');
  epicGlow.addColorStop(0.84, 'rgba(128,118,142,0.005)');
  epicGlow.addColorStop(1.00, 'rgba(92,102,140,0)');
  context.fillStyle = epicGlow;
  context.fillRect(-epicOuter, -epicOuter, epicOuter * 2, epicOuter * 2);

  const midWideOuter = 6.8 * pulse2;
  const midWideGlow = context.createRadialGradient(0, 0, 0.94, 0, 0, midWideOuter);
  midWideGlow.addColorStop(0.00, 'rgba(255,226,166,0.32)');
  midWideGlow.addColorStop(0.14, 'rgba(255,206,136,0.22)');
  midWideGlow.addColorStop(0.32, 'rgba(248,180,108,0.12)');
  midWideGlow.addColorStop(0.54, 'rgba(226,152,92,0.05)');
  midWideGlow.addColorStop(0.78, 'rgba(188,128,88,0.016)');
  midWideGlow.addColorStop(1.00, 'rgba(148,108,86,0)');
  context.fillStyle = midWideGlow;
  context.fillRect(-midWideOuter, -midWideOuter, midWideOuter * 2, midWideOuter * 2);

  const coronaOuter = 3.0 * (1 + 0.014 * Math.sin(time * 1.1)) * scaleMul;
  const coronaGlow = context.createRadialGradient(0, 0, 0.97, 0, 0, coronaOuter);
  coronaGlow.addColorStop(0.00, 'rgba(255,232,182,0.34)');
  coronaGlow.addColorStop(0.18, 'rgba(255,212,144,0.22)');
  coronaGlow.addColorStop(0.42, 'rgba(248,184,112,0.105)');
  coronaGlow.addColorStop(0.72, 'rgba(224,152,88,0.032)');
  coronaGlow.addColorStop(1.00, 'rgba(192,126,76,0)');
  context.fillStyle = coronaGlow;
  context.fillRect(-coronaOuter, -coronaOuter, coronaOuter * 2, coronaOuter * 2);

  context.restore();
}

function simplePhotosphere(context) {
  const glow = context.createRadialGradient(0, 0, 0, 0, 0, 1);
  glow.addColorStop(0, '#fff9df');
  glow.addColorStop(0.58, '#ffe094');
  glow.addColorStop(0.86, '#f6a141');
  glow.addColorStop(0.97, '#d9581a');
  glow.addColorStop(1, '#9e2808');
  circle(context, 1);
  context.fillStyle = glow;
  context.fill();
}

// =========================================================================
// 像素级程序化天体结构纹理生成器（吸积盘 / 双极喷流 / 沃尔夫-拉叶星风壳）
// =========================================================================

// 1. 拟真湍流螺旋星周吸积盘纹理（无矢量硬边、无端点圆帽，含尘埃暗缝、亮热内缘与柔和外沿渐隐）
function fillAccretionDiskRows(data, size, seed, compact, startY, endY) {
  const half = size * 0.5;
  const innerR = compact ? 0.44 : 0.31;
  const outerR = 0.98;
  const arms = compact ? 2 : 3;

  for (let py = startY; py < endY; py++) {
    const dy = (py + 0.5 - half) / half;
    for (let px = 0; px < size; px++) {
      const dx = (px + 0.5 - half) / half;
      const r = Math.hypot(dx, dy);
      if (r < innerR - 0.04 || r > outerR) continue;

      const u = clamp01((r - innerR) / (outerR - innerR));
      const theta = Math.atan2(dy, dx);

      // 柔和内外包络（内缘炽热微锐、外缘如烟雾般完全羽化）
      const innerFade = smoothstep(innerR - 0.035, innerR + 0.045, r);
      const outerFade = Math.pow(1 - u, 1.55) * smoothstep(outerR, outerR - 0.16, r);
      const radialEnv = innerFade * outerFade;
      if (radialEnv <= 0.002) continue;

      // 极坐标螺旋扭曲 + 连续周期 FBM 湍流尘带（无接缝）
      const spiralPhase = theta * arms + Math.log(r + 0.08) * (compact ? 7.5 : 10.5);
      const spiralWave = 0.5 + 0.5 * Math.sin(spiralPhase);
      const fineStreaks = 0.5 + 0.5 * Math.sin(theta * (arms * 3) + r * 34.0 + Math.cos(theta * 2) * 1.4);

      // 环形坐标映射保证角度 0/2π 绝对无缝
      const sx = Math.cos(theta + r * 4.8) * (1.8 + r * 3.8);
      const sy = Math.sin(theta + r * 4.8) * (1.8 + r * 3.8);
      const turb = fbm2d(sx + 4.3, sy + 7.1, seed, 4);
      const fineGrain = fbm2d(Math.cos(theta) * 5.2 + r * 16.0, Math.sin(theta) * 5.2 + r * 16.0, seed + 311, 3);

      // 多条同心原行星尘埃暗缝（HL Tauri 风格微细环纹）
      let rings = 0.72 + 0.28 * Math.sin(u * 38.0 + turb * 3.2);
      if (!compact) {
        const gap1 = 1 - 0.58 * Math.exp(-Math.pow((u - 0.34) / 0.048, 2));
        const gap2 = 1 - 0.48 * Math.exp(-Math.pow((u - 0.63) / 0.042, 2));
        rings *= gap1 * gap2;
      }

      // 炽热内缘吸积截断光环
      const hotRim = Math.exp(-Math.pow((u - 0.045) / 0.055, 2)) * (0.75 + 0.45 * turb);

      const density = radialEnv * (
        0.38 * rings
        + 0.36 * Math.pow(spiralWave, 1.35) * (0.55 + 0.65 * turb)
        + 0.16 * fineStreaks * fineGrain
        + 0.55 * hotRim
      );

      // 温度色阶（内缘象牙白金 -> 中段暖香槟琥珀 -> 外缘温柔古铜金）
      const heat = clamp01(Math.pow(1 - u, 1.35) * 0.78 + hotRim * 0.45 + spiralWave * 0.14);
      const red = Math.min(255, Math.round(215 + 40 * heat));
      const green = Math.min(255, Math.round(138 + 106 * Math.pow(heat, 0.85)));
      const blue = Math.min(255, Math.round(86 + 132 * Math.pow(heat, 1.45)));
      const alpha = clamp01(density * (compact ? 0.76 : 0.84));

      const idx = (py * size + px) * 4;
      data[idx] = red;
      data[idx + 1] = green;
      data[idx + 2] = blue;
      data[idx + 3] = Math.round(alpha * 255);
    }
  }
}

function createAccretionDiskTexture(seed, compact = false) {
  const size = compact ? 256 : 384;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(size, size);
  fillAccretionDiskRows(img.data, size, seed, compact, 0, size);
  ctx.putImageData(img, 0, 0);
  return canvas;
}

async function createAccretionDiskTextureAsync(seed, compact = false) {
  const size = compact ? 256 : 384;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(size, size);
  let sliceStart = performance.now();
  const step = 24;
  for (let y = 0; y < size; y += step) {
    fillAccretionDiskRows(img.data, size, seed, compact, y, Math.min(size, y + step));
    if (y + step < size && performance.now() - sliceStart >= 10) {
      await new Promise((r) => requestAnimationFrame(r));
      sliceStart = performance.now();
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

// 2. 拟真羽化双极喷流羽束纹理（横向高斯柔边 + 内部螺旋激波丝缕，彻底消除生硬三角形边）
let sharedJetPlumeTex = null;
function getJetPlumeTexture() {
  if (sharedJetPlumeTex) return sharedJetPlumeTex;
  const w = 128;
  const h = 320;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(w, h);
  const data = img.data;

  for (let py = 0; py < h; py++) {
    // v = 0 为极区根部，v = 1 为远端消散尖端
    const v = py / (h - 1);
    const lenFade = smoothstep(0.0, 0.07, v) * Math.pow(1 - v, 1.45) * smoothstep(1.0, 0.82, v);
    if (lenFade <= 0.002) continue;

    // 喷流沿轴线微微张开，横向采用双层高斯柔化（明亮准直核心 + 柔散星风外鞘）
    const coreSigma = 0.075 + 0.105 * Math.pow(v, 0.85);
    const sheathSigma = 0.19 + 0.28 * Math.pow(v, 0.9);

    for (let px = 0; px < w; px++) {
      const u = ((px + 0.5) / w) * 2 - 1; // [-1, 1]
      const au = Math.abs(u);
      const core = Math.exp(-(au * au) / (2 * coreSigma * coreSigma));
      const sheath = Math.exp(-(au * au) / (2 * sheathSigma * sheathSigma));
      if (sheath < 0.005) continue;

      // 纵向丝缕湍流与微妙磁箍缩波动
      const wisp = fbm2d(u * 4.2 + 2.1, v * 11.5, 4421, 3);
      const pinch = 0.84 + 0.16 * Math.sin(v * 22.0 + wisp * 2.4);
      const intensity = lenFade * pinch * (core * 0.78 + sheath * (0.26 + 0.24 * wisp));

      const heat = clamp01(core * 0.72 + (1 - v) * 0.36);
      const red = Math.min(255, Math.round(226 + 29 * heat));
      const green = Math.min(255, Math.round(166 + 80 * heat));
      const blue = Math.min(255, Math.round(108 + 118 * Math.pow(heat, 1.35)));
      const alpha = clamp01(intensity * 0.88);

      const idx = (py * w + px) * 4;
      data[idx] = red;
      data[idx + 1] = green;
      data[idx + 2] = blue;
      data[idx + 3] = Math.round(alpha * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  sharedJetPlumeTex = canvas;
  return canvas;
}

// 3. 拟真沃尔夫-拉叶恒星风多层偏心尘埃壳纹理（JWST WR-140 风格柔和嵌套弓形星云壳，零线条硬圈）
function fillWindShellRows(data, size, seed, startY, endY) {
  const half = size * 0.5;
  // 三层略微偏心与椭率的柔和星风激波壳
  const shells = [
    { cx: 0.04, cy: -0.02, rx: 0.40, ry: 0.37, thick: 0.052, peak: 0.72, bias: 0.20 },
    { cx: 0.08, cy: -0.04, rx: 0.62, ry: 0.56, thick: 0.068, peak: 0.50, bias: 0.38 },
    { cx: 0.12, cy: -0.06, rx: 0.84, ry: 0.77, thick: 0.084, peak: 0.30, bias: 0.52 },
  ];

  for (let py = startY; py < endY; py++) {
    const ny = (py + 0.5 - half) / half;
    for (let px = 0; px < size; px++) {
      const nx = (px + 0.5 - half) / half;
      const distCenter = Math.hypot(nx, ny);
      if (distCenter > 0.99 || distCenter < 0.18) continue;

      const ang = Math.atan2(ny, nx);
      const turb1 = fbm2d(nx * 3.8 + 5.2, ny * 3.8 + 1.7, seed, 4);
      const turb2 = fbm2d(nx * 9.2 - 3.1, ny * 9.2 + 4.4, seed + 509, 3);
      // 迎风弓形侧更亮、背风尾侧自然飘散淡出
      const bowFactor = 0.42 + 0.58 * Math.pow(0.5 + 0.5 * Math.cos(ang - 2.65), 1.25);

      let accum = 0;
      let innerWarmth = 0;
      for (let s = 0; s < shells.length; s++) {
        const sh = shells[s];
        const ex = (nx - sh.cx) / sh.rx;
        const ey = (ny - sh.cy) / sh.ry;
        const er = Math.hypot(ex, ey) + (turb1 - 0.5) * 0.11 + (turb2 - 0.5) * 0.045;
        // 壳层内侧平缓柔和、外沿形成真实星风压缩亮脊，再丝滑淡出
        const dr = er - 1.0;
        const width = dr < 0 ? sh.thick * 2.1 : sh.thick * 0.95;
        const ridge = Math.exp(-(dr * dr) / (2 * width * width));
        const shellBow = (1 - sh.bias) + sh.bias * bowFactor;
        const contribution = ridge * sh.peak * shellBow * (0.58 + 0.68 * turb2);
        accum += contribution;
        innerWarmth += contribution * (1 - s * 0.28);
      }

      // 柔和的放射状星风丝缕雾气，串联各层星风壳
      const rayNoise = fbm2d(Math.cos(ang) * 4.5 + distCenter * 2.2, Math.sin(ang) * 4.5 + distCenter * 2.2, seed + 887, 3);
      const radialMist = smoothstep(0.22, 0.36, distCenter) * Math.pow(1 - distCenter, 1.4) * smoothstep(0.32, 0.85, rayNoise) * 0.22;

      const edgeFade = smoothstep(0.99, 0.84, distCenter) * smoothstep(0.18, 0.29, distCenter);
      const density = (accum + radialMist) * edgeFade;
      if (density <= 0.004) continue;

      const heat = clamp01(innerWarmth / Math.max(0.01, accum + 0.15) * 0.68 + (1 - distCenter) * 0.35);
      const red = Math.min(255, Math.round(212 + 43 * heat));
      const green = Math.min(255, Math.round(142 + 96 * heat));
      const blue = Math.min(255, Math.round(98 + 106 * Math.pow(heat, 1.35)));
      const alpha = clamp01(density * 0.68);

      const idx = (py * size + px) * 4;
      data[idx] = red;
      data[idx + 1] = green;
      data[idx + 2] = blue;
      data[idx + 3] = Math.round(alpha * 255);
    }
  }
}

function createWindShellTexture(seed) {
  const size = 384;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(size, size);
  fillWindShellRows(img.data, size, seed, 0, size);
  ctx.putImageData(img, 0, 0);
  return canvas;
}

async function createWindShellTextureAsync(seed) {
  const size = 384;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(size, size);
  let sliceStart = performance.now();
  const step = 24;
  for (let y = 0; y < size; y += step) {
    fillWindShellRows(img.data, size, seed, y, Math.min(size, y + step));
    if (y + step < size && performance.now() - sliceStart >= 10) {
      await new Promise((r) => requestAnimationFrame(r));
      sliceStart = performance.now();
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

// =========================================================================
// 三维恒星结构投影器（随主视角真实三维旋转，严格区分前/后景以实现光球遮挡）
// =========================================================================
function buildCameraAxes(view) {
  let fx = view?.x || 0, fy = view?.y || 0, fz = view?.z ?? 1;
  const distance = Math.hypot(fx, fy, fz);
  if (distance > 0) { fx /= distance; fy /= distance; fz /= distance; } else { fz = 1; }
  const yaw = view?.yaw ?? Math.atan2(fx, fz);
  const horizontalX = Math.cos(yaw), horizontalZ = -Math.sin(yaw);
  const offset = horizontalX * fx + horizontalZ * fz;
  let rx = horizontalX - fx * offset, ry = -fy * offset, rz = horizontalZ - fz * offset;
  let length = Math.hypot(rx, ry, rz);
  if (length < 1e-5) { rx = 0; ry = fz; rz = -fy; length = Math.hypot(ry, rz) || 1; }
  rx /= length; ry /= length; rz /= length;
  const ux = fy * rz - fz * ry;
  const uy = fz * rx - fx * rz;
  const uz = fx * ry - fy * rx;
  return { rx, ry, rz, ux, uy, uz, fx, fy, fz };
}

function makeProjector(view, tiltX, tiltZ) {
  const ax = buildCameraAxes(view);
  const cx = Math.cos(tiltX), sx = Math.sin(tiltX);
  const cz = Math.cos(tiltZ), sz = Math.sin(tiltZ);
  return function projectLocal(lx, ly, lz) {
    const y1 = ly * cx - lz * sx;
    const z1 = ly * sx + lz * cx;
    const wx = lx * cz - y1 * sz;
    const wy = lx * sz + y1 * cz;
    const wz = z1;
    return {
      x: wx * ax.rx + wy * ax.ry + wz * ax.rz,
      y: -(wx * ax.ux + wy * ax.uy + wz * ax.uz),
      z: wx * ax.fx + wy * ax.fy + wz * ax.fz,
    };
  };
}

// ---------- 模型 2：星周吸积盘恒星（ACCRETION_DISK） ----------
function drawAccretionDiskHalf(context, project, diskTex, time, star, frontPass, outerExtent = 3.55, opacity = 0.94) {
  const ex = project(1, 0, 0);
  const ez = project(0, 0, 1);
  // 若赤道盘几乎完全垂直于屏幕（侧视），给出极薄底盘厚度避免退化为零面积
  const det = Math.abs(ex.x * ez.y - ex.y * ez.x);
  if (det < 0.015) return;

  context.save();
  context.globalCompositeOperation = 'lighter';
  context.globalAlpha = opacity;
  context.transform(ex.x, ex.y, ez.x, ez.y, 0, 0);

  // 在盘平面本地坐标系中按精确的 sz = u*ex.z + v*ez.z = 0 线裁剪前后半盘：
  // 零矢量笔触、零圆帽接缝，实现星体对后半盘的完美球面遮挡与前半盘凌星！
  const splitAngle = Math.atan2(ez.z, ex.z);
  const clipR = outerExtent * 1.15;
  context.rotate(splitAngle);
  context.beginPath();
  if (frontPass) {
    context.rect(0, -clipR, clipR, clipR * 2);
  } else {
    context.rect(-clipR, -clipR, clipR, clipR * 2);
  }
  context.clip();
  context.rotate(-splitAngle);

  // 吸积盘围绕主星缓慢旋转（主层 + 反向微差动薄纱层增强流体层次感）
  const spin = time * 0.14 * star.spinDir + star.phaseOffset;
  context.rotate(spin);
  context.drawImage(diskTex, -outerExtent, -outerExtent, outerExtent * 2, outerExtent * 2);

  context.globalAlpha = opacity * 0.38;
  context.rotate(-spin * 0.45 + 1.3);
  context.drawImage(diskTex, -outerExtent * 0.92, -outerExtent * 0.92, outerExtent * 1.84, outerExtent * 1.84);

  context.restore();
}

// ---------- 模型 3：双极喷流恒星（BIPOLAR_JET） ----------
function drawBipolarJetHalf(context, project, collarTex, time, star, frontPass) {
  // 1. 紧凑型像素级发光赤道吸积环带（柔和不抢主体光球细节）
  drawAccretionDiskHalf(context, project, collarTex, time * 1.25, star, frontPass, 2.25, 0.46);

  // 2. 南北极羽化准直双极等离子喷流（使用高斯羽化纹理，彻底告别生硬三角边框）
  const jetTex = getJetPlumeTexture();
  const jetLen = 4.95;

  context.save();
  context.globalCompositeOperation = 'lighter';

  for (const pole of [1, -1]) {
    const midP = project(0, pole * 1.45, 0);
    const isFrontJet = midP.z >= 0;
    if (isFrontJet !== frontPass) continue;

    const baseP = project(0, pole * 0.88, 0);
    const tipP = project(0, pole * jetLen, 0);
    const dx = tipP.x - baseP.x;
    const dy = tipP.y - baseP.y;
    const projLen = Math.hypot(dx, dy);
    if (projLen < 0.12) continue;

    const angle = Math.atan2(dy, dx) - Math.PI * 0.5;
    const plumeW = 1.48;

    context.save();
    context.translate(baseP.x, baseP.y);
    context.rotate(angle);
    // 主羽化喷流束
    context.globalAlpha = 0.88;
    context.drawImage(jetTex, -plumeW * 0.5, 0, plumeW, projLen);
    // 柔散外层星风辉光
    context.globalAlpha = 0.36;
    context.drawImage(jetTex, -plumeW * 0.85, -0.05, plumeW * 1.7, projLen * 1.06);
    context.restore();

    // 柔和螺旋磁束微丝（仅作为喷流内部若隐若现的流动亮纹，不突兀）
    const samples = 28;
    const grad = context.createLinearGradient(baseP.x, baseP.y, tipP.x, tipP.y);
    grad.addColorStop(0.00, 'rgba(255,244,212,0.42)');
    grad.addColorStop(0.32, 'rgba(255,222,158,0.22)');
    grad.addColorStop(0.75, 'rgba(235,180,118,0.06)');
    grad.addColorStop(1.00, 'rgba(210,156,110,0)');

    context.lineCap = 'round';
    for (let strand = 0; strand < 2; strand++) {
      context.beginPath();
      for (let i = 0; i <= samples; i++) {
        const u = i / samples;
        const h = 0.96 + (jetLen - 0.96) * u;
        const coilR = 0.05 + 0.16 * u;
        const ang = u * 8.5 - time * 1.35 + strand * Math.PI + (pole > 0 ? 0 : 1.3);
        const p = project(Math.cos(ang) * coilR, pole * h, Math.sin(ang) * coilR);
        if (i === 0) context.moveTo(p.x, p.y);
        else context.lineTo(p.x, p.y);
      }
      context.strokeStyle = grad;
      context.lineWidth = 0.026;
      context.stroke();
    }

    // 沿喷流外冲并柔和消散的激波云团
    for (let k = 0; k < 3; k++) {
      const phase = ((time * 0.20 + k / 3 + (pole > 0 ? 0 : 0.5) + star.phaseOffset) % 1 + 1) % 1;
      const h = 1.16 + phase * (jetLen - 1.55);
      const kp = project(0, pole * h, 0);
      const env = Math.sin(phase * Math.PI);
      const kr = 0.14 + 0.20 * phase;
      const kg = context.createRadialGradient(kp.x, kp.y, 0, kp.x, kp.y, kr);
      kg.addColorStop(0, `rgba(255,248,224,${(0.46 * env).toFixed(3)})`);
      kg.addColorStop(0.45, `rgba(255,212,142,${(0.18 * env).toFixed(3)})`);
      kg.addColorStop(1, 'rgba(235,172,108,0)');
      context.fillStyle = kg;
      context.beginPath();
      context.arc(kp.x, kp.y, kr, 0, turn);
      context.fill();
    }
  }

  context.restore();
}

// ---------- 模型 4：偶极磁环恒星（MAGNETIC_CORONA / SDO 纤细等离子磁拱束） ----------
function drawMagneticCoronaHalf(context, project, time, star, frontPass, radiusPx) {
  const steps = radiusPx < 22 ? 22 : 40;
  const drift = time * 0.075 * star.spinDir;

  // 非对称自然分布的 7 组活耀区磁拱（大小、倾角、方位各不相同，呈现真实太阳活动区磁环质感）
  const arches = [
    { lon: 0.00, L: 2.28, latShift: 0.08, twist: 0.22, strands: 3 },
    { lon: 0.92, L: 1.72, latShift: -0.14, twist: -0.18, strands: 2 },
    { lon: 1.88, L: 2.52, latShift: 0.04, twist: 0.26, strands: 3 },
    { lon: 2.75, L: 1.85, latShift: 0.16, twist: -0.14, strands: 2 },
    { lon: 3.68, L: 2.38, latShift: -0.06, twist: 0.20, strands: 3 },
    { lon: 4.58, L: 1.66, latShift: 0.12, twist: -0.22, strands: 2 },
    { lon: 5.42, L: 2.12, latShift: -0.10, twist: 0.16, strands: 3 },
  ];

  context.save();
  context.globalCompositeOperation = 'lighter';
  context.lineCap = 'round';
  context.lineJoin = 'round';

  for (let k = 0; k < arches.length; k++) {
    const arch = arches[k];
    const baseLon = arch.lon + drift + star.phaseOffset;
    const breathe = 1 + 0.045 * Math.sin(time * 0.52 + k * 1.9);
    const L = arch.L * breathe;
    const latLimit = Math.acos(Math.min(0.95, Math.sqrt(0.95 / L)));
    const activity = 0.68 + 0.32 * Math.sin(time * 0.62 + k * 2.3);

    for (let s = 0; s < arch.strands; s++) {
      const sOff = (s - (arch.strands - 1) * 0.5);
      const sL = L * (1 + sOff * 0.075);
      const sLon = baseLon + sOff * 0.085;
      const pts = [];

      for (let i = 0; i <= steps; i++) {
        const u = i / steps;
        const lat = -latLimit + u * (latLimit * 2) + arch.latShift * Math.sin(u * Math.PI);
        const cl = Math.cos(lat);
        const wobble = 1 + 0.025 * Math.sin(u * Math.PI * 3 + time * 0.9 + k + s);
        const r = sL * cl * cl * wobble;
        const a = sLon + Math.sin(lat * 2) * arch.twist;
        pts.push({
          ...project(r * cl * Math.cos(a), r * Math.sin(lat), r * cl * Math.sin(a)),
          u,
        });
      }

      // 分段逐微段渐变绘制：足点最亮、顶弧轻盈飘逸、跨越 z=0 处柔和淡化，杜绝生硬断口或电子轨道感
      for (let i = 0; i < pts.length - 1; i++) {
        const p0 = pts[i];
        const p1 = pts[i + 1];
        const midZ = (p0.z + p1.z) * 0.5;
        if (frontPass ? midZ < 0 : midZ >= 0) continue;

        const midU = (p0.u + p1.u) * 0.5;
        // 磁环足点炽热明亮，高空拱顶转为纤细柔和的等离子弧光
        const footBoost = 0.52 + 0.48 * Math.pow(Math.abs(midU * 2 - 1), 1.4);
        const zSoft = clamp01(Math.abs(midZ) / 0.16);
        const strandWeight = sOff === 0 ? 1.0 : 0.56;
        const baseA = activity * footBoost * (0.28 + 0.72 * zSoft) * strandWeight;

        // 外层朦胧等离光雾（仅主丝绘制，营造热气体感）
        if (sOff === 0) {
          context.beginPath();
          context.moveTo(p0.x, p0.y);
          context.lineTo(p1.x, p1.y);
          context.strokeStyle = `rgba(248,184,108,${(0.14 * baseA).toFixed(3)})`;
          context.lineWidth = 0.145 * (0.7 + 0.4 * footBoost);
          context.stroke();
        }

        // 纤细等离子主丝（细腻灵动，如 NASA SDO 171Å 太阳磁环实拍）
        context.beginPath();
        context.moveTo(p0.x, p0.y);
        context.lineTo(p1.x, p1.y);
        context.strokeStyle = `rgba(255,232,178,${(0.36 * baseA).toFixed(3)})`;
        context.lineWidth = (sOff === 0 ? 0.036 : 0.022) * (0.75 + 0.35 * footBoost);
        context.stroke();
      }

      // 主磁丝上流动的等离子耀斑亮滴 + 足点微耀斑
      if (sOff === 0) {
        const pulseU = ((time * (0.18 + 0.03 * (k % 3)) + k * 0.37) % 1 + 1) % 1;
        const pIdx = Math.min(pts.length - 1, Math.floor(pulseU * (pts.length - 1)));
        const pt = pts[pIdx];
        if (frontPass ? pt.z >= 0 : pt.z < 0) {
          const env = Math.sin(pulseU * Math.PI);
          const pr = 0.11;
          const pg = context.createRadialGradient(pt.x, pt.y, 0, pt.x, pt.y, pr);
          pg.addColorStop(0, `rgba(255,250,232,${(0.56 * env * activity).toFixed(3)})`);
          pg.addColorStop(0.45, `rgba(255,214,144,${(0.20 * env * activity).toFixed(3)})`);
          pg.addColorStop(1, 'rgba(240,176,108,0)');
          context.fillStyle = pg;
          context.beginPath();
          context.arc(pt.x, pt.y, pr, 0, turn);
          context.fill();
        }
      }
    }
  }

  context.restore();
}

// ---------- 模型 5：恒星风壳层星（WIND_SHELL / JWST WR-140 多层偏心星风尘埃壳） ----------
function drawWindShellLayer(context, shellTex, time, star, frontPass) {
  const outerExtent = 3.55;
  const breath = 1 + 0.028 * Math.sin(time * 0.42 + star.phaseOffset);
  const rot = star.tiltZ * 1.15 + time * 0.024 * star.spinDir;

  context.save();
  context.globalCompositeOperation = 'lighter';
  context.rotate(rot);

  if (!frontPass) {
    // 后景主体多层偏心星风尘埃壳（柔和通透、缓慢呼吸膨胀）
    context.globalAlpha = 0.62;
    const s1 = outerExtent * breath;
    context.drawImage(shellTex, -s1, -s1, s1 * 2, s1 * 2);

    // 叠加一层反相微偏的远景弥散外风壳，营造丰富景深
    context.globalAlpha = 0.24;
    context.rotate(0.55 - time * 0.015 * star.spinDir);
    const s2 = outerExtent * 1.18 * (1 + 0.02 * Math.cos(time * 0.33));
    context.drawImage(shellTex, -s2, -s2, s2 * 2, s2 * 2);
  } else {
    // 极轻盈的前景星风薄纱（让中心光球如包裹在立体星风气泡之中）
    context.globalAlpha = 0.11;
    context.rotate(-0.18);
    const s3 = outerExtent * 0.96 * breath;
    context.drawImage(shellTex, -s3, -s3, s3 * 2, s3 * 2);
  }

  context.restore();
}

// ---------- 模型 6：密近双星系统（BINARY_PAIR）辅助计算与羽化洛希瓣物质桥 ----------
function getBinaryGeometry(project, time, star) {
  const angle = star.phaseOffset + time * 0.24 * star.spinDir;
  const sep = 2.08;
  const primR = 0.84;
  const compR = 0.44;
  const primOffset = -sep * 0.22;
  const compOffset = sep * 0.78;
  const ca = Math.cos(angle), sa = Math.sin(angle);
  const prim = project(ca * primOffset, 0, sa * primOffset);
  const comp = project(ca * compOffset, 0, sa * compOffset);
  const midX = ca * (sep * 0.28) - sa * 0.36 * star.spinDir;
  const midZ = sa * (sep * 0.28) + ca * 0.36 * star.spinDir;
  const ctrl = project(midX, 0.08 * Math.sin(angle * 2), midZ);
  return { prim, comp, ctrl, primR, compR, angle };
}

function drawBinaryBridge(context, geom, time) {
  const { prim, comp, ctrl } = geom;
  context.save();
  context.globalCompositeOperation = 'lighter';
  context.lineCap = 'round';

  // 两端柔和淡入双星日冕、中段洛希瓣拉格朗日点炽亮
  const wideGrad = context.createLinearGradient(prim.x, prim.y, comp.x, comp.y);
  wideGrad.addColorStop(0.00, 'rgba(255,204,132,0.02)');
  wideGrad.addColorStop(0.22, 'rgba(255,210,142,0.22)');
  wideGrad.addColorStop(0.52, 'rgba(255,228,172,0.28)');
  wideGrad.addColorStop(0.80, 'rgba(255,214,148,0.20)');
  wideGrad.addColorStop(1.00, 'rgba(255,204,132,0.02)');

  const coreGrad = context.createLinearGradient(prim.x, prim.y, comp.x, comp.y);
  coreGrad.addColorStop(0.00, 'rgba(255,236,186,0.05)');
  coreGrad.addColorStop(0.24, 'rgba(255,238,196,0.44)');
  coreGrad.addColorStop(0.50, 'rgba(255,248,224,0.58)');
  coreGrad.addColorStop(0.78, 'rgba(255,238,196,0.42)');
  coreGrad.addColorStop(1.00, 'rgba(255,236,186,0.05)');

  context.beginPath();
  context.moveTo(prim.x, prim.y);
  context.quadraticCurveTo(ctrl.x, ctrl.y, comp.x, comp.y);
  context.strokeStyle = wideGrad;
  context.lineWidth = 0.28;
  context.stroke();

  context.beginPath();
  context.moveTo(prim.x, prim.y);
  context.quadraticCurveTo(ctrl.x, ctrl.y, comp.x, comp.y);
  context.strokeStyle = coreGrad;
  context.lineWidth = 0.08;
  context.stroke();

  // 沿物质流桥从主星流向伴星的发光等离子团
  for (let k = 0; k < 4; k++) {
    const u = ((time * 0.34 + k * 0.25) % 1 + 1) % 1;
    const inv = 1 - u;
    const bx = inv * inv * prim.x + 2 * inv * u * ctrl.x + u * u * comp.x;
    const by = inv * inv * prim.y + 2 * inv * u * ctrl.y + u * u * comp.y;
    const env = Math.sin(u * Math.PI);
    const br = 0.11;
    const bg = context.createRadialGradient(bx, by, 0, bx, by, br);
    bg.addColorStop(0, `rgba(255,250,232,${(0.55 * env).toFixed(3)})`);
    bg.addColorStop(0.5, `rgba(255,216,148,${(0.22 * env).toFixed(3)})`);
    bg.addColorStop(1, 'rgba(240,178,108,0)');
    context.fillStyle = bg;
    context.beginPath();
    context.arc(bx, by, br, 0, turn);
    context.fill();
  }

  context.restore();
}

function drawCompanionStar(context, pos, compR, plate, time) {
  context.save();
  context.translate(pos.x, pos.y);
  context.scale(compR, compR);

  context.save();
  context.globalCompositeOperation = 'lighter';
  const rHalo = 3.2;
  const g = context.createRadialGradient(0, 0, 0.85, 0, 0, rHalo);
  g.addColorStop(0.00, 'rgba(255,244,214,0.44)');
  g.addColorStop(0.24, 'rgba(255,222,162,0.22)');
  g.addColorStop(0.60, 'rgba(240,180,116,0.065)');
  g.addColorStop(1.00, 'rgba(200,142,96,0)');
  context.fillStyle = g;
  context.fillRect(-rHalo, -rHalo, rHalo * 2, rHalo * 2);
  context.restore();

  if (plate) {
    context.rotate(2.1 + time * 0.03);
    context.drawImage(plate, -2.25, -2.25, 4.5, 4.5);
  } else {
    simplePhotosphere(context);
  }

  context.restore();
}

// 最拟真统一恒星着色器（保持原版暖金太阳光球质感）：
const realisticStarFragment = `
precision highp float;
varying vec2 position;
uniform mat3 toBody;
uniform sampler2D photoTex;
uniform sampler2D coronaTex;
uniform float pixel, exposure, time, hasCoronaTex;

float hash31(vec3 p) {
  p = fract(p * vec3(443.8975, 397.2973, 491.1871));
  p += dot(p, p.yxz + 19.19);
  return fract((p.x + p.y) * p.z);
}

float noise3(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  vec3 u = f * f * (3. - 2. * f);
  return mix(
    mix(
      mix(hash31(i + vec3(0.,0.,0.)), hash31(i + vec3(1.,0.,0.)), u.x),
      mix(hash31(i + vec3(0.,1.,0.)), hash31(i + vec3(1.,1.,0.)), u.x),
      u.y
    ),
    mix(
      mix(hash31(i + vec3(0.,0.,1.)), hash31(i + vec3(1.,0.,1.)), u.x),
      mix(hash31(i + vec3(0.,1.,1.)), hash31(i + vec3(1.,1.,1.)), u.x),
      u.y
    ),
    u.z
  );
}

float fbm3(vec3 p) {
  float v = 0.;
  float a = 0.52;
  for (int i = 0; i < 4; i++) {
    v += a * noise3(p);
    p = p * 2.08 + vec3(1.3, -2.1, 0.9);
    a *= 0.5;
  }
  return v;
}

float hash21(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.5);
  return fract(p.x * p.y);
}

float noise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3. - 2. * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1., 0.)), u.x),
    mix(hash21(i + vec2(0., 1.)), hash21(i + vec2(1., 1.)), u.x),
    u.y
  );
}

float fbm2(vec2 p) {
  float v = 0.;
  float a = 0.54;
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 4; i++) {
    v += a * noise2(p);
    p = rot * p * 2.05 + vec2(2.3, 1.7);
    a *= 0.5;
  }
  return v;
}

void main() {
  vec2 xy = position * 2.25;
  float r = length(xy);
  if (r > 2.24) { gl_FragColor = vec4(0.); return; }

  float coverage = smoothstep(-pixel * 0.85, pixel * 0.85, 1. - r);

  // ===== 1. 动态光球与色球层（球面 r <= 1） =====
  vec3 discColor = vec3(0.);
  if (coverage > 0.001) {
    vec2 clampedXY = r > 0.9995 ? xy / r * 0.9995 : xy;
    float mu = sqrt(max(0., 1. - dot(clampedXY, clampedXY)));
    vec3 p = normalize(toBody * vec3(clampedXY, mu));
    vec2 uv = vec2(.5 + atan(p.x, p.z) / 6.28318530718, .5 - asin(clamp(p.y, -1., 1.)) / 3.14159265359);

    vec3 photo = texture2D(photoTex, uv).rgb;
    vec3 chromo = hasCoronaTex > 0.5 ? texture2D(coronaTex, uv).rgb : photo;

    float flow1 = fbm3(p * 6.5 + vec3(time * 0.08, -time * 0.05, time * 0.06));
    float flow2 = fbm3(p * 14.5 - vec3(time * 0.11, time * 0.07, -time * 0.09) + flow1 * 1.4);
    float granulation = (flow1 * 0.55 + flow2 * 0.45);
    float plasmaFilaments = smoothstep(0.56, 0.86, flow2) * (0.45 + 0.55 * chromo.r);

    float photoLum = dot(photo, vec3(0.32, 0.54, 0.14));
    float sunspotMask = smoothstep(0.42, 0.78, photoLum);
    float flareActivity = smoothstep(0.35, 0.88, chromo.r * 0.75 + chromo.g * 0.25);

    float limb = pow(max(0.001, mu), 0.56);
    vec3 coreTint = vec3(1.00, 0.98, 0.90);
    vec3 midTint  = vec3(1.00, 0.85, 0.54);
    vec3 edgeTint = vec3(0.98, 0.60, 0.28);
    vec3 thermal = mix(edgeTint, mix(midTint, coreTint, smoothstep(0.24, 0.92, limb)), smoothstep(0.0, 0.72, limb));

    float surfaceEnergy = (0.78 + 0.30 * granulation) * (0.50 + 0.50 * sunspotMask);
    discColor = thermal * surfaceEnergy * exposure * (0.76 + 0.34 * limb);

    discColor += vec3(1.00, 0.76, 0.38) * flareActivity * (0.16 + 0.22 * (1. - limb));
    discColor += vec3(1.00, 0.95, 0.80) * plasmaFilaments * 0.14 * (0.4 + 0.6 * limb);

    float chromoRim = pow(1. - mu, 3.2);
    discColor += vec3(1.00, 0.68, 0.34) * chromoRim * (0.24 + 0.22 * flow1);
    discColor = min(vec3(1.04), discColor);
  }

  // ===== 2. 动态日珥（Prominences）与丝缕状动态日冕（Coronal Streamers） =====
  float height = max(0., r - 1.);
  float theta = atan(xy.y, xy.x);
  vec2 unitDir = xy / max(0.0001, r);

  vec2 rayCoord = vec2(cos(theta) * 2.8, sin(theta) * 2.8);
  float streamerNoise1 = fbm2(rayCoord * 1.45 + vec2(time * 0.09, -time * 0.06) + unitDir * height * 0.65);
  float streamerNoise2 = fbm2(rayCoord * 3.1 - vec2(time * 0.14, time * 0.08) + unitDir * height * 1.15);
  float rayStreaks = pow(clamp(streamerNoise1 * 0.62 + streamerNoise2 * 0.55, 0., 1.), 1.5);

  float coronaRadial = exp(-height * (2.85 - 1.05 * rayStreaks)) * smoothstep(2.24, 1.12, r);
  float coronaIntensity = (0.26 + 0.72 * rayStreaks) * coronaRadial;
  vec3 coronaColor = mix(vec3(0.99, 0.72, 0.38), vec3(1.00, 0.91, 0.70), exp(-height * 2.2));

  float promAccum = 0.;
  for (int k = 0; k < 5; k++) {
    float fk = float(k);
    float centerAng = fk * 1.256637 + 0.38 + sin(time * (0.045 + 0.012 * fk) + fk * 2.1) * 0.12;
    float dAng = atan(sin(theta - centerAng), cos(theta - centerAng));
    float span = 0.24 + 0.07 * sin(fk * 3.7);
    float archProfile = exp(-(dAng * dAng) / (span * span * 0.42));
    float archPeak = (0.12 + 0.09 * sin(time * (0.22 + 0.05 * fk) + fk * 1.9) * 0.5 + 0.08) * (0.65 + 0.55 * archProfile);
    float archBand = exp(-pow((height - archPeak * 0.58) / max(0.038, archPeak * 0.40), 2.0));
    float flareWisp = fbm2(vec2(dAng * 9.0 + fk * 3.1, height * 10. - time * (0.34 + 0.07 * fk)));
    float activity = 0.48 + 0.52 * sin(time * (0.18 + 0.06 * fk) + fk * 2.7);
    promAccum += archProfile * archBand * smoothstep(0.24, 0.84, flareWisp) * activity;
  }

  float spiculeNoise = fbm2(vec2(cos(theta) * 9.0, sin(theta) * 9.0) + vec2(time * 0.24, -time * 0.20));
  float spiculeHeight = 0.024 + 0.055 * spiculeNoise;
  float spicules = exp(-height / spiculeHeight) * smoothstep(0.30, 0.84, spiculeNoise) * 0.48;

  float totalProm = clamp(promAccum * 0.82 + spicules, 0., 1.05) * smoothstep(1.56, 1.005, r);
  vec3 promColor = mix(vec3(0.99, 0.66, 0.32), vec3(1.00, 0.88, 0.62), clamp(totalProm * 0.8 + exp(-height * 4.5) * 0.35, 0., 1.));

  vec3 outerEmission = coronaColor * coronaIntensity * 0.62 + promColor * totalProm * 0.66;
  float outerAlpha = clamp(coronaIntensity * 0.56 + totalProm * 0.60, 0., 0.92);

  vec4 outerVec = vec4(outerEmission, outerAlpha);
  vec4 discVec = vec4(discColor, 1.);
  gl_FragColor = mix(outerVec, discVec, coverage);
}`;

function gpuSurface() {
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl', {
    alpha: true,
    depth: false,
    stencil: false,
    antialias: false,
    premultipliedAlpha: true,
    preserveDrawingBuffer: true,
  });
  if (!gl) return null;
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, 'attribute vec2 corner;varying vec2 position;void main(){position=corner;gl_Position=vec4(corner,0.,1.);}'],
    [gl.FRAGMENT_SHADER, realisticStarFragment],
  ]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      console.warn('恒星着色器编译失败:', gl.getShaderInfoLog(shader));
      gl.deleteShader(shader);
      return null;
    }
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  const uniforms = {};
  for (const name of ['toBody', 'photoTex', 'coronaTex', 'pixel', 'exposure', 'time', 'hasCoronaTex']) {
    uniforms[name] = gl.getUniformLocation(program, name);
  }
  const quad = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const slot = gl.getAttribLocation(program, 'corner');
  gl.enableVertexAttribArray(slot);
  gl.vertexAttribPointer(slot, 2, gl.FLOAT, false, 0, 0);

  const textures = new Map();
  function bindTextureUnit(unit, img) {
    gl.activeTexture(gl.TEXTURE0 + unit);
    if (!textures.has(img)) {
      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      textures.set(img, texture);
    } else {
      gl.bindTexture(gl.TEXTURE_2D, textures.get(img));
    }
  }
  gl.uniform1i(uniforms.photoTex, 0);
  gl.uniform1i(uniforms.coronaTex, 1);

  return (photoImg, coronaImg, basis, radius, exposure, timeSeconds) => {
    if (gl.isContextLost()) return null;
    bindTextureUnit(0, photoImg);
    const hasCorona = Boolean(coronaImg && coronaImg.complete && coronaImg.naturalWidth);
    bindTextureUnit(1, hasCorona ? coronaImg : photoImg);

    const size = radius < 42 ? 192 : radius < 96 ? 384 : radius < 190 ? 640 : 1024;
    if (canvas.width !== size || canvas.height !== size) canvas.width = canvas.height = size;
    gl.viewport(0, 0, size, size);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniformMatrix3fv(uniforms.toBody, false, basis);
    gl.uniform1f(uniforms.pixel, 4.5 / size);
    gl.uniform1f(uniforms.exposure, exposure);
    gl.uniform1f(uniforms.time, timeSeconds);
    gl.uniform1f(uniforms.hasCoronaTex, hasCorona ? 1 : 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return canvas;
  };
}

function cpuSurface(face) {
  const source = document.createElement('canvas');
  source.width = 1024;
  source.height = 512;
  const g = source.getContext('2d', { willReadFrequently: true });
  g.drawImage(face, 0, 0, source.width, source.height);
  const pixels = g.getImageData(0, 0, source.width, source.height).data;
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  let frame, geometry;
  return (b, radius, exposure) => {
    const size = radius < 24 ? 64 : radius < 70 ? 128 : 256;
    if (canvas.width !== size || !frame) {
      canvas.width = canvas.height = size;
      frame = context.createImageData(size, size);
      geometry = new Float32Array(size * size * 3);
      for (let i = 0; i < size * size; i++) {
        const x = 2 * (i % size + .5) / size - 1;
        const y = 1 - 2 * (Math.floor(i / size) + .5) / size;
        geometry.set([x, y, Math.sqrt(Math.max(0, 1 - x * x - y * y))], i * 3);
      }
    }
    for (let i = 0; i < size * size; i++) {
      const x = geometry[i * 3], y = geometry[i * 3 + 1], z = geometry[i * 3 + 2];
      if (z <= 0) continue;
      const px = b[0] * x + b[3] * y + b[6] * z;
      const py = b[1] * x + b[4] * y + b[7] * z;
      const pz = b[2] * x + b[5] * y + b[8] * z;
      const col = Math.max(0, Math.min(1023, Math.floor((.5 + Math.atan2(px, pz) / turn) * 1024)));
      const row = Math.max(0, Math.min(511, Math.floor((.5 - Math.asin(Math.max(-1, Math.min(1, py))) / Math.PI) * 512)));
      const sample = (row * 1024 + col) * 4, out = i * 4;
      const limb = exposure * (.58 + .42 * z ** .64);
      frame.data[out] = Math.min(255, pixels[sample] * limb * 1.06);
      frame.data[out + 1] = Math.min(255, pixels[sample + 1] * limb * (.72 + .28 * z));
      frame.data[out + 2] = Math.min(255, pixels[sample + 2] * limb * (.35 + .55 * z * z));
      frame.data[out + 3] = Math.min(255, z * z * size * 90);
    }
    context.putImageData(frame, 0, 0);
    return canvas;
  };
}

function viewingBasis(view, spin, roll) {
  const ax = buildCameraAxes(view);
  const basis = new Float32Array([ax.rx, ax.ry, ax.rz, ax.ux, ax.uy, ax.uz, ax.fx, ax.fy, ax.fz]);
  const cs = Math.cos(spin), ss = Math.sin(spin), cr = Math.cos(roll), sr = Math.sin(roll);
  for (let i = 0; i < 9; i += 3) {
    const u = basis[i] * cr + basis[i + 1] * sr, v = -basis[i] * sr + basis[i + 1] * cr;
    basis[i] = u * cs - basis[i + 2] * ss; basis[i + 1] = v; basis[i + 2] = u * ss + basis[i + 2] * cs;
  }
  return basis;
}

export function createStellarRenderer(invalidateFrame) {
  const photosphere = loadPlate('solar-photosphere', invalidateFrame);
  const chromosphere = loadPlate('solar-aia-304', invalidateFrame);
  const cache = new Map();
  let hardware;
  let software;

  function ensureStarRecord(seed) {
    let star = cache.get(seed);
    if (!star) {
      const random = seeded(seed);
      const model = getStarModelProfile(seed);
      const tiltSign = random() > 0.5 ? 1 : -1;
      star = {
        model,
        roll: (random() - .5) * 1.45,
        tiltX: (0.38 + random() * 0.24) * tiltSign,
        tiltZ: (random() - 0.5) * 0.52,
        phaseOffset: random() * turn,
        spinDir: random() > 0.5 ? 1 : -1,
        diskTex: null,
        collarTex: null,
        shellTex: null,
      };
      if (cache.size >= 16) cache.delete(cache.keys().next().value);
      cache.set(seed, star);
    }
    return star;
  }

  function draw(context, radius, seed, timeSeconds, view) {
    if (!(radius > 0)) return;
    const time = Number.isFinite(timeSeconds) ? timeSeconds : 0;
    const star = ensureStarRecord(seed);

    const { model } = star;
    const basis = viewingBasis(view, time * 0.011 * star.spinDir, star.roll);
    const project = makeProjector(view, star.tiltX, star.tiltZ);
    const angularRadius = view?.frameFraction ?? .09;
    const exposure = 1.04 - .16 * Math.min(1, Math.max(0, (angularRadius - .08) / .22));

    let plate = null;
    let cpuPlate = null;
    if (photosphere.complete && photosphere.naturalWidth) {
      if (radius >= 12 && hardware === undefined) hardware = gpuSurface();
      plate = hardware?.(photosphere, chromosphere, basis, radius, exposure, time) || null;
      if (!plate) {
        if (!software) software = cpuSurface(photosphere);
        cpuPlate = software(basis, radius, exposure);
      }
    }

    function drawPrimaryDisc(offsetX = 0, offsetY = 0, scale = model.coreScale) {
      context.save();
      if (offsetX || offsetY) context.translate(offsetX, offsetY);
      if (scale !== 1) context.scale(scale, scale);
      if (plate) {
        context.drawImage(plate, -2.25, -2.25, 4.5, 4.5);
      } else if (cpuPlate) {
        context.drawImage(cpuPlate, -1, -1, 2, 2);
      } else {
        simplePhotosphere(context);
      }
      context.restore();
    }

    context.save();
    context.scale(radius, radius);

    // 1. 铺设原版柔和三层暖金广域光晕
    majesticHalo(context, time, seed, model.haloScale);

    // 2. 按不同恒星形态模型，严格分「后景结构 -> 不透明光球 -> 前景结构」渲染真实三维遮挡
    if (model.code === 'BINARY_PAIR') {
      const geom = getBinaryGeometry(project, time, star);
      const compBehind = geom.comp.z < geom.prim.z;
      if (compBehind) {
        drawCompanionStar(context, geom.comp, geom.compR, plate, time);
        drawBinaryBridge(context, geom, time);
        drawPrimaryDisc(geom.prim.x, geom.prim.y, geom.primR);
      } else {
        drawPrimaryDisc(geom.prim.x, geom.prim.y, geom.primR);
        drawBinaryBridge(context, geom, time);
        drawCompanionStar(context, geom.comp, geom.compR, plate, time);
      }
    } else if (model.code === 'ACCRETION_DISK') {
      if (!star.diskTex) star.diskTex = createAccretionDiskTexture(seed, false);
      drawAccretionDiskHalf(context, project, star.diskTex, time, star, false, 3.65, 0.94);
      drawPrimaryDisc();
      drawAccretionDiskHalf(context, project, star.diskTex, time, star, true, 3.65, 0.94);
    } else if (model.code === 'BIPOLAR_JET') {
      if (!star.collarTex) star.collarTex = createAccretionDiskTexture(seed ^ 0x51a7, true);
      drawBipolarJetHalf(context, project, star.collarTex, time, star, false);
      drawPrimaryDisc();
      drawBipolarJetHalf(context, project, star.collarTex, time, star, true);
    } else if (model.code === 'MAGNETIC_CORONA') {
      drawMagneticCoronaHalf(context, project, time, star, false, radius);
      drawPrimaryDisc();
      drawMagneticCoronaHalf(context, project, time, star, true, radius);
    } else if (model.code === 'WIND_SHELL') {
      if (!star.shellTex) star.shellTex = createWindShellTexture(seed);
      drawWindShellLayer(context, star.shellTex, time, star, false);
      drawPrimaryDisc();
      drawWindShellLayer(context, star.shellTex, time, star, true);
    } else {
      drawPrimaryDisc();
    }

    context.restore();
  }

  draw.warmup = async function warmup(seed, { timeoutMs = 2400 } = {}) {
    const waitImg = (img) => new Promise((resolve) => {
      if (img.complete && img.naturalWidth) { resolve(); return; }
      const done = () => resolve();
      img.addEventListener('load', done, { once: true });
      img.addEventListener('error', done, { once: true });
      setTimeout(done, timeoutMs);
    });
    await Promise.all([waitImg(photosphere), waitImg(chromosphere)]);
    // 1. 单独一帧编译恒星 WebGL 着色器并上传光球/色球贴图
    await new Promise((r) => requestAnimationFrame(r));
    if (photosphere.complete && photosphere.naturalWidth) {
      if (hardware === undefined) hardware = gpuSurface();
      if (hardware) {
        const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1];
        hardware(photosphere, chromosphere, identity, 48, 1.0, 0);
      } else if (!software) {
        software = cpuSurface(photosphere);
      }
    }
    // 2. 分帧异步预生成当前主星模型对应的程序化盘/壳纹理
    if (seed !== undefined && seed !== null) {
      await new Promise((r) => requestAnimationFrame(r));
      const star = ensureStarRecord(seed);
      if (star.model.code === 'ACCRETION_DISK' && !star.diskTex) {
        star.diskTex = await createAccretionDiskTextureAsync(seed, false);
      } else if (star.model.code === 'BIPOLAR_JET' && !star.collarTex) {
        star.collarTex = await createAccretionDiskTextureAsync(seed ^ 0x51a7, true);
      } else if (star.model.code === 'WIND_SHELL' && !star.shellTex) {
        star.shellTex = await createWindShellTextureAsync(seed);
      }
    }
  };

  return draw;
}
