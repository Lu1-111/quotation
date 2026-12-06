// 「拓星」可拖拽 3D 星球宇宙俯瞰检视与环绕卫星画布引擎（纯 Canvas 60fps 真实球面着色素描）：
// - 按星球主题与名称确定性生成 512×256 等距圆柱地表 + 独立云层纹理（5 套宇宙地貌配色）
// - 预计算球面法线查找表，每帧实时按鼠标拖拽的 yaw / pitch 做真三维球体旋转投影、凹凸明暗、昼夜晨昏线、
//   大气菲涅耳边缘辉光以及随探索阶段逐步点亮的星球能量脉络
// - 支持 3D 纵深排序的环绕知识卫星（背面遮挡、正面浮现、轨道线、悬浮高亮与点击打开卫星知识）

const BIOME_PALETTES = {
  golden_desert: {
    deep: [22, 18, 28],
    sea: [44, 34, 42],
    coast: [148, 108, 62],
    land: [212, 168, 96],
    peak: [248, 224, 174],
    atmo: [255, 210, 122],
    vein: [255, 222, 148],
  },
  indigo_ocean: {
    deep: [10, 18, 42],
    sea: [22, 42, 86],
    coast: [76, 118, 164],
    land: [152, 168, 186],
    peak: [232, 238, 248],
    atmo: [130, 182, 255],
    vein: [255, 214, 138],
  },
  emerald_biosphere: {
    deep: [10, 26, 36],
    sea: [20, 58, 72],
    coast: [62, 128, 112],
    land: [118, 164, 122],
    peak: [230, 238, 228],
    atmo: [122, 220, 192],
    vein: [255, 218, 144],
  },
  obsidian_magma: {
    deep: [14, 12, 20],
    sea: [30, 24, 34],
    coast: [72, 48, 42],
    land: [118, 76, 56],
    peak: [242, 186, 108],
    atmo: [255, 176, 98],
    vein: [255, 208, 118],
  },
  ice_nebula: {
    deep: [16, 24, 44],
    sea: [42, 58, 92],
    coast: [138, 158, 188],
    land: [198, 210, 226],
    peak: [244, 247, 252],
    atmo: [176, 208, 255],
    vein: [255, 224, 168],
  },
};

function hashSeed(text) {
  let h = 2166136261;
  const s = String(text || 'planet');
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function lerp3(a, b, t) {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

// 生成周期性 512×256 等距圆柱地表高度、颜色与云层贴图（经度无缝衔接）
function buildPlanetaryTextures(seedNum, biomeTheme) {
  const tw = 384;
  const th = 192;
  const palette = BIOME_PALETTES[biomeTheme] || BIOME_PALETTES.golden_desert;

  const surfaceRgb = new Uint8ClampedArray(tw * th * 3);
  const bumpMap = new Float32Array(tw * th);
  const cloudMap = new Float32Array(tw * th);
  const veinMap = new Float32Array(tw * th);

  const hash3 = (ix, iy, iz, s) => {
    let h = (ix * 374761393 + iy * 668265263 + iz * 2147483647 + s * 1442695041) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967295;
  };
  const smooth = (t) => t * t * (3 - 2 * t);

  const noise3 = (x, y, z, s) => {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const iz = Math.floor(z);
    const fx = smooth(x - ix);
    const fy = smooth(y - iy);
    const fz = smooth(z - iz);

    const n000 = hash3(ix, iy, iz, s);
    const n100 = hash3(ix + 1, iy, iz, s);
    const n010 = hash3(ix, iy + 1, iz, s);
    const n110 = hash3(ix + 1, iy + 1, iz, s);
    const n001 = hash3(ix, iy, iz + 1, s);
    const n101 = hash3(ix + 1, iy, iz + 1, s);
    const n011 = hash3(ix, iy + 1, iz + 1, s);
    const n111 = hash3(ix + 1, iy + 1, iz + 1, s);

    const nx00 = n000 + (n100 - n000) * fx;
    const nx10 = n010 + (n110 - n010) * fx;
    const nx01 = n001 + (n101 - n001) * fx;
    const nx11 = n011 + (n111 - n011) * fx;
    const nxy0 = nx00 + (nx10 - nx00) * fy;
    const nxy1 = nx01 + (nx11 - nx01) * fy;
    return nxy0 + (nxy1 - nxy0) * fz;
  };

  // 真三维球面坐标采样 fBm：天然保证经度与南北极完全无接缝、无极点畸变！
  const fbm3 = (x, y, z, s, octaves = 4) => {
    let sum = 0;
    let amp = 0.52;
    let norm = 0;
    let freq = 1;
    for (let o = 0; o < octaves; o += 1) {
      sum += noise3(x * freq, y * freq, z * freq, s + o * 59) * amp;
      norm += amp;
      amp *= 0.5;
      freq *= 2.08;
    }
    return sum / norm;
  };

  const s1 = seedNum & 0xffff;
  const s2 = ((seedNum >>> 8) ^ 0x5a3c) & 0xffff;

  for (let py = 0; py < th; py += 1) {
    const phi = ((py + 0.5) / th) * Math.PI;
    const sinP = Math.sin(phi);
    const cosP = Math.cos(phi);
    const polar = Math.pow(Math.abs(cosP), 4.6);

    for (let px = 0; px < tw; px += 1) {
      const theta = ((px + 0.5) / tw) * Math.PI * 2;
      const sx = sinP * Math.cos(theta);
      const sy = cosP;
      const sz = sinP * Math.sin(theta);

      // 地貌海拔（带轻度域扭曲形成真实大陆与山脉走势）
      const warp = (fbm3(sx * 1.9 + 2.1, sy * 1.9 - 1.3, sz * 1.9 + 0.7, s1, 3) - 0.5) * 0.6;
      const elev = fbm3(sx * 2.4 + warp, sy * 2.4 + warp * 0.7, sz * 2.4 - warp, s1 + 17, 4);
      const ridge = 1 - Math.abs(fbm3(sx * 4.2, sy * 4.2, sz * 4.2, s2, 3) * 2 - 1);
      const h = Math.max(0, Math.min(1, elev * 0.8 + ridge * 0.2));

      let col;
      if (h < 0.42) {
        col = lerp3(palette.deep, palette.sea, h / 0.42);
      } else if (h < 0.53) {
        col = lerp3(palette.sea, palette.coast, (h - 0.42) / 0.11);
      } else if (h < 0.72) {
        col = lerp3(palette.coast, palette.land, (h - 0.53) / 0.19);
      } else {
        col = lerp3(palette.land, palette.peak, Math.min(1, (h - 0.72) / 0.24));
      }

      // 极地冰冠/微光霜层
      if (polar > 0.12) {
        col = lerp3(col, [238, 243, 250], Math.min(0.76, (polar - 0.12) * 1.15));
      }

      const idx = py * tw + px;
      surfaceRgb[idx * 3] = Math.round(col[0]);
      surfaceRgb[idx * 3 + 1] = Math.round(col[1]);
      surfaceRgb[idx * 3 + 2] = Math.round(col[2]);
      bumpMap[idx] = h;

      // 独立大气云带（略沿纬线拉长）
      const cRaw = fbm3(sx * 2.8, sy * 4.6, sz * 2.8, s2 + 99, 3);
      cloudMap[idx] = Math.max(0, Math.min(1, (cRaw - 0.54) / 0.34));

      // 星球觉醒能量脉络（在开拓阶段逐步亮起）
      const vRaw = Math.pow(ridge, 5.2) * (h > 0.46 ? 1 : 0.2);
      veinMap[idx] = vRaw;
    }
  }

  return { tw, th, surfaceRgb, bumpMap, cloudMap, veinMap, palette };
}

// 6 版自然卫星地貌配色差分（月岩陨坑、欧罗巴冰裂、硫磺火山、琥珀雾月、黑曜晶矿、翠海冰原）
const MOON_BIOMES = [
  {
    name: 'lunar_basalt',
    deep: [44, 46, 52],
    sea: [76, 80, 88],
    coast: [128, 132, 140],
    land: [178, 182, 188],
    peak: [228, 232, 238],
    atmo: [204, 214, 232],
    vein: [235, 240, 248],
    craterBoost: 1.0,
    cloudAmt: 0.0,
  },
  {
    name: 'europa_ice',
    deep: [48, 72, 102],
    sea: [98, 132, 168],
    coast: [164, 194, 220],
    land: [212, 228, 242],
    peak: [244, 250, 255],
    atmo: [148, 206, 255],
    vein: [218, 166, 118],
    craterBoost: 0.35,
    cloudAmt: 0.14,
  },
  {
    name: 'io_sulfur',
    deep: [42, 30, 22],
    sea: [96, 68, 34],
    coast: [168, 128, 56],
    land: [224, 188, 96],
    peak: [252, 234, 162],
    atmo: [255, 204, 108],
    vein: [255, 136, 68],
    craterBoost: 0.72,
    cloudAmt: 0.05,
  },
  {
    name: 'titan_amber',
    deep: [52, 36, 24],
    sea: [108, 76, 44],
    coast: [176, 132, 76],
    land: [218, 174, 108],
    peak: [246, 218, 166],
    atmo: [255, 198, 116],
    vein: [255, 222, 152],
    craterBoost: 0.18,
    cloudAmt: 0.52,
  },
  {
    name: 'obsidian_crystal',
    deep: [18, 20, 30],
    sea: [36, 40, 56],
    coast: [74, 82, 106],
    land: [118, 126, 152],
    peak: [198, 210, 232],
    atmo: [146, 184, 255],
    vein: [255, 212, 128],
    craterBoost: 0.88,
    cloudAmt: 0.0,
  },
  {
    name: 'jade_glacier',
    deep: [16, 44, 54],
    sea: [36, 86, 98],
    coast: [92, 152, 146],
    land: [158, 202, 188],
    peak: [232, 244, 240],
    atmo: [130, 228, 198],
    vein: [194, 248, 226],
    craterBoost: 0.42,
    cloudAmt: 0.24,
  },
];

// 生成自然卫星缩小版球面纹理（96×48 等距圆柱 + 真实环形山陨石坑凹凸）
function buildMoonTextures(seedNum, biome) {
  const tw = 96;
  const th = 48;
  const surfaceRgb = new Uint8ClampedArray(tw * th * 3);
  const bumpMap = new Float32Array(tw * th);
  const veinMap = new Float32Array(tw * th);

  const hash3 = (ix, iy, iz, s) => {
    let h = (ix * 374761393 + iy * 668265263 + iz * 2147483647 + s * 1442695041) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967295;
  };
  const smooth = (t) => t * t * (3 - 2 * t);
  const noise3 = (x, y, z, s) => {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const iz = Math.floor(z);
    const fx = smooth(x - ix);
    const fy = smooth(y - iy);
    const fz = smooth(z - iz);
    const n000 = hash3(ix, iy, iz, s);
    const n100 = hash3(ix + 1, iy, iz, s);
    const n010 = hash3(ix, iy + 1, iz, s);
    const n110 = hash3(ix + 1, iy + 1, iz, s);
    const n001 = hash3(ix, iy, iz + 1, s);
    const n101 = hash3(ix + 1, iy, iz + 1, s);
    const n011 = hash3(ix, iy + 1, iz + 1, s);
    const n111 = hash3(ix + 1, iy + 1, iz + 1, s);
    const nx00 = n000 + (n100 - n000) * fx;
    const nx10 = n010 + (n110 - n010) * fx;
    const nx01 = n001 + (n101 - n001) * fx;
    const nx11 = n011 + (n111 - n011) * fx;
    return nx00 + (nx10 - nx00) * fy + (nx01 + (nx11 - nx01) * fy - (nx00 + (nx10 - nx00) * fy)) * fz;
  };
  const fbm3 = (x, y, z, s) => {
    let sum = 0;
    let amp = 0.54;
    let norm = 0;
    let freq = 1;
    for (let o = 0; o < 3; o += 1) {
      sum += noise3(x * freq, y * freq, z * freq, s + o * 47) * amp;
      norm += amp;
      amp *= 0.5;
      freq *= 2.1;
    }
    return sum / norm;
  };

  // 确定性生成 9 个自然环形山陨石坑中心
  const craters = [];
  for (let c = 0; c < 9; c += 1) {
    const a1 = hash3(c, seedNum & 255, 11, 7) * Math.PI * 2;
    const u1 = hash3(c, (seedNum >>> 8) & 255, 29, 13) * 2 - 1;
    const sr = Math.sqrt(Math.max(0, 1 - u1 * u1));
    craters.push({
      x: sr * Math.cos(a1),
      y: u1,
      z: sr * Math.sin(a1),
      rad: 0.22 + hash3(c, seedNum & 127, 53, 19) * 0.28,
    });
  }

  const s1 = seedNum & 0xffff;
  const s2 = ((seedNum >>> 8) ^ 0x3b71) & 0xffff;

  for (let py = 0; py < th; py += 1) {
    const phi = ((py + 0.5) / th) * Math.PI;
    const sinP = Math.sin(phi);
    const cosP = Math.cos(phi);
    const polar = Math.pow(Math.abs(cosP), 4.4);

    for (let px = 0; px < tw; px += 1) {
      const theta = ((px + 0.5) / tw) * Math.PI * 2;
      const sx = sinP * Math.cos(theta);
      const sy = cosP;
      const sz = sinP * Math.sin(theta);

      const elev = fbm3(sx * 2.6, sy * 2.6, sz * 2.6, s1);
      const ridge = 1 - Math.abs(fbm3(sx * 4.8, sy * 4.8, sz * 4.8, s2) * 2 - 1);

      // 陨石坑凹陷 + 坑缘隆起
      let craterDelta = 0;
      if (biome.craterBoost > 0) {
        for (let c = 0; c < craters.length; c += 1) {
          const cr = craters[c];
          const dot = sx * cr.x + sy * cr.y + sz * cr.z;
          const dist = Math.sqrt(Math.max(0, 2 - 2 * dot));
          if (dist < cr.rad) {
            const q = dist / cr.rad;
            if (q < 0.72) {
              craterDelta -= (1 - (q / 0.72) ** 2) * 0.28 * biome.craterBoost;
            } else {
              const rim = 1 - Math.abs((q - 0.86) / 0.14);
              craterDelta += Math.max(0, rim) * 0.16 * biome.craterBoost;
            }
          }
        }
      }

      const h = Math.max(0, Math.min(1, elev * 0.78 + ridge * 0.22 + craterDelta));
      let col;
      if (h < 0.36) col = lerp3(biome.deep, biome.sea, h / 0.36);
      else if (h < 0.52) col = lerp3(biome.sea, biome.coast, (h - 0.36) / 0.16);
      else if (h < 0.76) col = lerp3(biome.coast, biome.land, (h - 0.52) / 0.24);
      else col = lerp3(biome.land, biome.peak, Math.min(1, (h - 0.76) / 0.24));

      if (biome.cloudAmt > 0) {
        const cl = Math.max(0, (fbm3(sx * 2.2, sy * 4.2, sz * 2.2, s2 + 77) - 0.46) / 0.42) * biome.cloudAmt;
        col = lerp3(col, biome.peak, Math.min(0.65, cl));
      }
      if (polar > 0.22 && (biome.name === 'jade_glacier' || biome.name === 'europa_ice')) {
        col = lerp3(col, [242, 248, 255], Math.min(0.7, (polar - 0.22) * 1.2));
      }

      const idx = py * tw + px;
      surfaceRgb[idx * 3] = Math.round(col[0]);
      surfaceRgb[idx * 3 + 1] = Math.round(col[1]);
      surfaceRgb[idx * 3 + 2] = Math.round(col[2]);
      bumpMap[idx] = h;
      veinMap[idx] = Math.pow(ridge, 6.2);
    }
  }

  return { tw, th, surfaceRgb, bumpMap, veinMap, biome };
}

export function createPioneerPlanetViewer(canvas, { onSelectSatellite } = {}) {
  if (!canvas) {
    return {
      configure() {},
      setSatellites() {},
      setStage() {},
      start() {},
      stop() {},
      triggerIgnition() {},
    };
  }

  const ctx = canvas.getContext('2d');

  // 离屏球体实时渲染缓冲（256×256 预计算单位球面法线表 -> 60fps 零卡顿）
  const sphereSize = 256;
  const sphereHalf = sphereSize / 2;
  const sphereR = sphereHalf - 2;
  const sphereCanvas = document.createElement('canvas');
  sphereCanvas.width = sphereSize;
  sphereCanvas.height = sphereSize;
  const sctx = sphereCanvas.getContext('2d');
  const sphereImg = sctx.createImageData(sphereSize, sphereSize);

  // 预计算球面像素索引与单位法线
  const diskPixels = [];
  for (let y = 0; y < sphereSize; y += 1) {
    const ny = (y + 0.5 - sphereHalf) / sphereR;
    for (let x = 0; x < sphereSize; x += 1) {
      const nx = (x + 0.5 - sphereHalf) / sphereR;
      const r2 = nx * nx + ny * ny;
      if (r2 <= 1) {
        const nz = Math.sqrt(1 - r2);
        // 边缘抗锯齿权重
        const edgeAA = Math.min(1, (1 - Math.sqrt(r2)) * sphereR * 0.9);
        diskPixels.push({ pIdx: (y * sphereSize + x) * 4, nx, ny, nz, edgeAA });
      }
    }
  }

  // 远景宇宙背景星点
  const bgStars = Array.from({ length: 135 }, (_, i) => {
    const s1 = Math.sin(i * 127.1 + 19.3) * 43758.5453;
    const s2 = Math.sin(i * 269.5 + 73.1) * 43758.5453;
    const s3 = Math.sin(i * 419.2 + 5.7) * 43758.5453;
    return {
      x: s1 - Math.floor(s1),
      y: s2 - Math.floor(s2),
      r: 0.45 + (s3 - Math.floor(s3)) * 1.45,
      a: 0.18 + (s3 - Math.floor(s3)) * 0.62,
      warm: i % 5 === 0,
      phase: (s1 - Math.floor(s1)) * Math.PI * 2,
    };
  });

  let tex = buildPlanetaryTextures(hashSeed('default'), 'golden_desert');
  let planetVariantOffset = 0;
  let satellites = [];
  let stage = 'survey'; // survey | satellites | reading | pioneer

  // 缩小版 3D 自然卫星离屏渲染缓冲（56×56 实时球面着色素描 + 6 版自然地貌差分缓存）
  const moonSize = 56;
  const moonHalf = moonSize / 2;
  const moonR = moonHalf - 2;
  const moonCanvas = document.createElement('canvas');
  moonCanvas.width = moonSize;
  moonCanvas.height = moonSize;
  const mctx = moonCanvas.getContext('2d');
  const moonImg = mctx.createImageData(moonSize, moonSize);
  const moonDiskPixels = [];
  for (let y = 0; y < moonSize; y += 1) {
    const ny = (y + 0.5 - moonHalf) / moonR;
    for (let x = 0; x < moonSize; x += 1) {
      const nx = (x + 0.5 - moonHalf) / moonR;
      const r2 = nx * nx + ny * ny;
      if (r2 <= 1) {
        const nz = Math.sqrt(1 - r2);
        const edgeAA = Math.min(1, (1 - Math.sqrt(r2)) * moonR * 0.92);
        moonDiskPixels.push({ pIdx: (y * moonSize + x) * 4, nx, ny, nz, edgeAA });
      }
    }
  }
  const moonTexCache = new Map();
  function getMoonTexture(sat, variantIdx) {
    const cacheKey = `${sat?.id || sat?.name || 'moon'}_${variantIdx}`;
    if (!moonTexCache.has(cacheKey)) {
      const biome = MOON_BIOMES[variantIdx % MOON_BIOMES.length];
      moonTexCache.set(cacheKey, buildMoonTextures(hashSeed(`${cacheKey}_seed`), biome));
    }
    return moonTexCache.get(cacheKey);
  }

  function renderMoonPixels(moonTex, moonYaw, moonPitch, isRead, isHovered) {
    const buf = moonImg.data;
    buf.fill(0);
    const { tw, th, surfaceRgb, bumpMap, veinMap, biome } = moonTex;
    const cy = Math.cos(moonYaw);
    const sy = Math.sin(moonYaw);
    const cp = Math.cos(moonPitch);
    const sp = Math.sin(moonPitch);

    // 与主星球严格保持一致的侧前上方恒星光照方向，保证昼夜晨昏线透视统一
    const lx = -0.58;
    const ly = -0.44;
    const lz = 0.685;

    const atmo = isRead ? [126, 230, 182] : biome.atmo;
    const vein = biome.vein;
    const rimBoost = isHovered ? 0.68 : 0.42;

    for (let i = 0; i < moonDiskPixels.length; i += 1) {
      const dp = moonDiskPixels[i];
      const { pIdx, nx, ny, nz, edgeAA } = dp;

      const py = ny * cp - nz * sp;
      const pz1 = ny * sp + nz * cp;
      const rx = nx * cy + pz1 * sy;
      const ry = py;
      const rz = -nx * sy + pz1 * cy;

      const u = (Math.atan2(rx, rz) / (Math.PI * 2) + 1) % 1;
      const v = Math.acos(Math.max(-1, Math.min(1, ry))) / Math.PI;
      const tx = Math.min(tw - 1, Math.floor(u * tw));
      const ty = Math.min(th - 1, Math.floor(v * th));
      const tIdx = ty * tw + tx;

      const txNext = (tx + 1) % tw;
      const bumpSlope = (bumpMap[ty * tw + txNext] - bumpMap[tIdx]) * 1.9;
      const ndotl = nx * lx + ny * ly + nz * lz + bumpSlope * 0.42;
      const diffuse = Math.max(0, ndotl);
      const light = 0.16 + diffuse * (isHovered ? 1.06 : 0.94);
      const fresnel = Math.pow(1 - nz, 2.7) * rimBoost;
      const veinGlow = veinMap[tIdx] * (biome.name === 'io_sulfur' || biome.name === 'obsidian_crystal' ? 0.34 : 0.12);

      const sr = surfaceRgb[tIdx * 3];
      const sg = surfaceRgb[tIdx * 3 + 1];
      const sb = surfaceRgb[tIdx * 3 + 2];

      buf[pIdx] = Math.min(255, Math.max(0, Math.round(sr * light + veinGlow * vein[0] + fresnel * atmo[0])));
      buf[pIdx + 1] = Math.min(255, Math.max(0, Math.round(sg * light + veinGlow * vein[1] + fresnel * atmo[1])));
      buf[pIdx + 2] = Math.min(255, Math.max(0, Math.round(sb * light + veinGlow * vein[2] + fresnel * atmo[2])));
      buf[pIdx + 3] = Math.round(edgeAA * 255);
    }
    mctx.putImageData(moonImg, 0, 0);
  }
  let running = false;
  let rafId = 0;
  let width = 0;
  let height = 0;
  let dpr = 1;

  // 俯瞰宇宙视角默认俯角（用户可任意鼠标拖拽 360° 水平旋转 + 上下俯仰检视全貌）
  let yaw = 0.45;
  let pitch = 0.44;
  let velYaw = 0;
  let velPitch = 0;
  let zoom = 1;
  let targetZoom = 1;
  let illumination = 0.38; // 随阶段提升：survey 0.42 -> satellites 0.65 -> pioneer 1.0
  let targetIllumination = 0.42;
  let ignitionFlash = 0;

  let dragging = false;
  let movedDist = 0;
  let lastX = 0;
  let lastY = 0;
  let hoveredSatId = null;
  let projectedSats = []; // [{ sat, x, y, z, r }]

  function resize() {
    const rect = canvas.getBoundingClientRect();
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = Math.max(240, Math.floor(rect.width || window.innerWidth * 0.56));
    height = Math.max(240, Math.floor(rect.height || window.innerHeight));
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function renderSpherePixels(timeSec) {
    const buf = sphereImg.data;
    const { tw, th, surfaceRgb, bumpMap, cloudMap, veinMap, palette } = tex;

    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);

    // 宇宙恒星侧前上方打光方向（清晰呈现地形起伏与晨昏线）
    const lx = -0.58;
    const ly = -0.44;
    const lz = 0.685;

    const cloudShift = (timeSec * 0.012) % 1;
    const awake = illumination;
    const flashBoost = ignitionFlash;
    const atmoR = palette.atmo[0];
    const atmoG = palette.atmo[1];
    const atmoB = palette.atmo[2];
    const veinR = palette.vein[0];
    const veinG = palette.vein[1];
    const veinB = palette.vein[2];

    for (let i = 0; i < diskPixels.length; i += 1) {
      const dp = diskPixels[i];
      const { pIdx, nx, ny, nz, edgeAA } = dp;

      // 绕 X 轴俯仰 + 绕 Y 轴水平旋转，将屏幕法线转入星球局部 3D 坐标
      const py = ny * cp - nz * sp;
      const pz1 = ny * sp + nz * cp;
      const rx = nx * cy + pz1 * sy;
      const ry = py;
      const rz = -nx * sy + pz1 * cy;

      const u = (Math.atan2(rx, rz) / (Math.PI * 2) + 1) % 1;
      const v = Math.acos(Math.max(-1, Math.min(1, ry))) / Math.PI;

      const tx = Math.min(tw - 1, Math.floor(u * tw));
      const ty = Math.min(th - 1, Math.floor(v * th));
      const tIdx = ty * tw + tx;

      // 简易法线凹凸微扰，让山脉与盆地有立体光影
      const txNext = (tx + 1) % tw;
      const bumpSlope = (bumpMap[ty * tw + txNext] - bumpMap[tIdx]) * 1.4;

      const ndotl = nx * lx + ny * ly + nz * lz + bumpSlope * 0.35;
      const diffuse = Math.max(0, ndotl);
      const ambient = 0.14 + awake * 0.16;
      const light = ambient + diffuse * (0.78 + awake * 0.24);

      // 海洋微弱高光
      const isSea = bumpMap[tIdx] < 0.45;
      const spec = isSea ? Math.pow(Math.max(0, ndotl), 18) * 0.32 : 0;

      // 云层缓慢绕行漂移
      const cu = (u + cloudShift) % 1;
      const ctxIdx = ty * tw + Math.min(tw - 1, Math.floor(cu * tw));
      const cloud = cloudMap[ctxIdx] * (0.48 + awake * 0.22);

      // 觉醒能量脉络（克制点缀，保持写实地貌质感并在开拓阶段柔和亮起）
      const vein = veinMap[tIdx] * (0.04 + awake * 0.28 + flashBoost * 0.85);

      // 菲涅耳大气边缘散射
      const fresnel = Math.pow(1 - nz, 3.0) * (0.45 + awake * 0.35 + flashBoost * 0.5);

      const sr = surfaceRgb[tIdx * 3];
      const sg = surfaceRgb[tIdx * 3 + 1];
      const sb = surfaceRgb[tIdx * 3 + 2];

      let r = sr * light + (242 - sr) * cloud * (0.4 + diffuse * 0.65) + spec * 220 + vein * veinR * 0.9 + fresnel * atmoR;
      let g = sg * light + (245 - sg) * cloud * (0.4 + diffuse * 0.65) + spec * 230 + vein * veinG * 0.8 + fresnel * atmoG;
      let b = sb * light + (252 - sb) * cloud * (0.4 + diffuse * 0.65) + spec * 255 + vein * veinB * 0.55 + fresnel * atmoB;

      // 未完全开拓前赋予一丝冷峻神秘感，开拓就绪后全面透亮
      const dimMul = 0.76 + awake * 0.28 + flashBoost * 0.35;
      buf[pIdx] = Math.min(255, Math.max(0, Math.round(r * dimMul)));
      buf[pIdx + 1] = Math.min(255, Math.max(0, Math.round(g * dimMul)));
      buf[pIdx + 2] = Math.min(255, Math.max(0, Math.round(b * dimMul)));
      buf[pIdx + 3] = Math.round(edgeAA * 255);
    }

    sctx.putImageData(sphereImg, 0, 0);
  }

  function computeSatellite3D(sat, idx, total, planetRadius, cx, cy, timeSec) {
    const orbitR = planetRadius * (1.36 + idx * 0.22);
    // 俯视视角（tiltX > 0）：屏幕 Y 轴向下、Z 轴指向观察者，故前弧 (+lz) 位于画面下方 (y > 0, z > 0)，
    // 后弧 (-lz) 位于画面上方 (y < 0, z < 0) 并在主星球背面被真实遮挡！
    const tiltX = Math.max(-1.05, Math.min(1.05, 0.34 + (idx % 2 === 0 ? 0.09 : -0.11) + pitch * 0.36));
    const tiltZ = -0.18 + idx * 0.14;
    const speed = 0.24 - idx * 0.032;
    const baseAngle = (idx / Math.max(1, total)) * Math.PI * 2 + 0.55;
    const angle = baseAngle + timeSec * speed + yaw * 0.35;

    // 轨道平面局部坐标（+lz 为面向镜头前方，-lz 为星球背后远端）
    const lx = Math.cos(angle) * orbitR;
    const lz = Math.sin(angle) * orbitR;

    // 施加轨道倾角 X（修正透视符号：前弧向下 +y，后弧向上 -y）与倾角 Z
    const y1 = lz * Math.sin(tiltX);
    const z1 = lz * Math.cos(tiltX);
    const x2 = lx * Math.cos(tiltZ) - y1 * Math.sin(tiltZ);
    const y2 = lx * Math.sin(tiltZ) + y1 * Math.cos(tiltZ);

    const persp = 1 + (z1 / (orbitR * 3.4)) * 0.26;
    const variantIdx = (idx + planetVariantOffset) % MOON_BIOMES.length;
    const baseMoonR = (15.5 + (variantIdx % 3) * 2.2) * (sat.id === hoveredSatId ? 1.18 : 1);
    const sx = cx + x2;
    const sy = cy + y2;
    const occludedByPlanet = z1 < 0 && Math.hypot(sx - cx, sy - cy) < planetRadius * 0.94;
    return {
      sat,
      idx,
      variantIdx,
      x: sx,
      y: sy,
      z: z1,
      r: baseMoonR * persp,
      orbitR,
      tiltX,
      tiltZ,
      occludedByPlanet,
    };
  }

  function drawOrbitEllipse(cx, cy, orbitR, tiltX, tiltZ, isBack) {
    ctx.save();
    ctx.beginPath();
    const steps = 72;
    let started = false;
    for (let i = 0; i <= steps; i += 1) {
      const a = (i / steps) * Math.PI * 2;
      const lx = Math.cos(a) * orbitR;
      const lz = Math.sin(a) * orbitR;
      const y1 = lz * Math.sin(tiltX);
      const z1 = lz * Math.cos(tiltX);
      const x2 = lx * Math.cos(tiltZ) - y1 * Math.sin(tiltZ);
      const y2 = lx * Math.sin(tiltZ) + y1 * Math.cos(tiltZ);

      const belongs = isBack ? z1 <= 0 : z1 >= 0;
      if (belongs) {
        if (!started) {
          ctx.moveTo(cx + x2, cy + y2);
          started = true;
        } else {
          ctx.lineTo(cx + x2, cy + y2);
        }
      } else {
        started = false;
      }
    }
    ctx.strokeStyle = isBack ? 'rgba(255, 210, 122, 0.13)' : 'rgba(255, 210, 122, 0.30)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();
  }

  function drawSatelliteDot(item, timeSec) {
    const { sat, idx, variantIdx, x, y, r, z, occludedByPlanet } = item;
    const isHovered = sat.id === hoveredSatId && !occludedByPlanet;
    const isRead = Boolean(sat.read);
    const isBack = z < 0;
    const pulse = 0.9 + 0.1 * Math.sin(timeSec * 2.6 + (sat.orbitIndex || idx || 0) * 1.7);
    const moonTex = getMoonTexture(sat, variantIdx);
    const atmo = isRead ? [126, 230, 182] : moonTex.biome.atmo;

    // 1. 自然卫星柔和大气边缘微晕
    const haloR = r * (isHovered ? 2.15 : 1.65) * pulse;
    const halo = ctx.createRadialGradient(x, y, r * 0.45, x, y, haloR);
    halo.addColorStop(0, `rgba(${atmo[0]}, ${atmo[1]}, ${atmo[2]}, ${(isHovered ? 0.38 : 0.22).toFixed(3)})`);
    halo.addColorStop(0.55, `rgba(${atmo[0]}, ${atmo[1]}, ${atmo[2]}, 0.06)`);
    halo.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(x, y, haloR, 0, Math.PI * 2);
    ctx.fill();

    // 2. 实时渲染缩小版 3D 自转自然卫星（6 版地貌差分 + 真实陨坑光照与晨昏线）
    const moonYaw = timeSec * (0.22 + idx * 0.05) + yaw * 0.55 + idx * 1.3;
    const moonPitch = pitch * 0.45 + (idx % 2 === 0 ? 0.18 : -0.14);
    renderMoonPixels(moonTex, moonYaw, moonPitch, isRead, isHovered);
    ctx.save();
    ctx.globalAlpha = isBack && !isHovered ? 0.9 : 1;
    ctx.drawImage(moonCanvas, x - r, y - r, r * 2, r * 2);
    ctx.restore();

    // 3. 悬停锁定：星港档案 0px 四角 L 标观测框
    if (isHovered) {
      const boxHalf = r + 6;
      const arm = 6;
      ctx.save();
      ctx.strokeStyle = isRead ? '#7ee6b6' : '#ffd27a';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(x - boxHalf, y - boxHalf + arm);
      ctx.lineTo(x - boxHalf, y - boxHalf);
      ctx.lineTo(x - boxHalf + arm, y - boxHalf);
      ctx.moveTo(x + boxHalf - arm, y - boxHalf);
      ctx.lineTo(x + boxHalf, y - boxHalf);
      ctx.lineTo(x + boxHalf, y - boxHalf + arm);
      ctx.moveTo(x - boxHalf, y + boxHalf - arm);
      ctx.lineTo(x - boxHalf, y + boxHalf);
      ctx.lineTo(x - boxHalf + arm, y + boxHalf);
      ctx.moveTo(x + boxHalf - arm, y + boxHalf);
      ctx.lineTo(x + boxHalf, y + boxHalf);
      ctx.lineTo(x + boxHalf, y + boxHalf - arm);
      ctx.stroke();
      ctx.restore();
    }

    // 4. 若卫星本体正被主星球完全遮挡于背面，则同步隐藏标签，避免出现穿模浮字
    if (occludedByPlanet) return;

    // 5. 星港档案直角遥测标签（0px 直角 + 4px 实心状态方点 + Michroma & 思源黑体细体）
    const label = String(sat.name || '知识卫星').slice(0, 14);
    ctx.save();
    ctx.font = '300 11px "Michroma", "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif';
    const textW = ctx.measureText(label).width;
    const tagW = textW + 26;
    const tagH = 22;
    const px = Math.max(12, Math.min(width - tagW - 12, x - tagW / 2));
    const py = y + r + 8;

    ctx.fillStyle = isHovered ? 'rgba(6, 8, 14, 0.94)' : 'rgba(5, 7, 13, 0.84)';
    ctx.strokeStyle = isHovered
      ? (isRead ? 'rgba(126, 230, 182, 0.85)' : 'rgba(255, 210, 122, 0.85)')
      : isRead
        ? 'rgba(126, 230, 182, 0.42)'
        : 'rgba(255, 255, 255, 0.22)';
    ctx.lineWidth = 1;
    ctx.fillRect(px, py, tagW, tagH);
    ctx.strokeRect(px + 0.5, py + 0.5, tagW - 1, tagH - 1);

    ctx.fillStyle = isRead ? '#7ee6b6' : (isHovered ? '#ffd27a' : 'rgba(255, 210, 122, 0.78)');
    ctx.fillRect(px + 7, py + tagH / 2 - 2, 4, 4);

    ctx.fillStyle = isRead ? '#bff7dc' : (isHovered ? '#fff2d4' : '#e8ecf4');
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, px + 16, py + tagH / 2 + 0.5);
    ctx.restore();
  }

  function frame(now) {
    if (!running) return;
    const t = now * 0.001;

    // 惯性滑行 + 无人拖拽时极其轻缓的宇宙自转
    if (!dragging) {
      yaw += velYaw + 0.0022;
      pitch = Math.max(-1.18, Math.min(1.18, pitch + velPitch));
      velYaw *= 0.92;
      velPitch *= 0.92;
    }
    zoom += (targetZoom - zoom) * 0.14;
    illumination += (targetIllumination - illumination) * 0.06;
    if (ignitionFlash > 0.005) ignitionFlash *= 0.93;

    // 1. 深空背景与轻微视差星尘
    ctx.clearRect(0, 0, width, height);
    const cx = width * 0.5;
    const cy = height * 0.5;
    const bg = ctx.createRadialGradient(cx, cy, 20, cx, cy, Math.hypot(width, height) * 0.65);
    bg.addColorStop(0, '#101526');
    bg.addColorStop(0.55, '#07080f');
    bg.addColorStop(1, '#030408');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    const parallaxX = ((yaw * 38) % width + width) % width;
    const parallaxY = pitch * 42;
    for (let i = 0; i < bgStars.length; i += 1) {
      const s = bgStars[i];
      const sx = (s.x * width - parallaxX + width) % width;
      const sy = ((s.y * height - parallaxY) % height + height) % height;
      const twk = 0.65 + 0.35 * Math.sin(t * 1.4 + s.phase);
      ctx.fillStyle = s.warm
        ? `rgba(255, 222, 162, ${(s.a * twk).toFixed(3)})`
        : `rgba(218, 232, 255, ${(s.a * twk).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(sx, sy, s.r, 0, Math.PI * 2);
      ctx.fill();
    }

    const baseR = Math.min(width, height) * 0.255 * zoom;
    const atmo = tex.palette.atmo;

    // 2. 星球大气外晕与俯瞰天文赤道刻度环（呼应封面 .orbit）
    const glowR = baseR * (1.42 + illumination * 0.18 + ignitionFlash * 0.45);
    const outerGlow = ctx.createRadialGradient(cx, cy, baseR * 0.72, cx, cy, glowR);
    outerGlow.addColorStop(0, `rgba(${atmo[0]}, ${atmo[1]}, ${atmo[2]}, ${(0.22 + illumination * 0.16 + ignitionFlash * 0.35).toFixed(3)})`);
    outerGlow.addColorStop(0.55, `rgba(${atmo[0]}, ${atmo[1]}, ${atmo[2]}, ${(0.06 + illumination * 0.05).toFixed(3)})`);
    outerGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = outerGlow;
    ctx.beginPath();
    ctx.arc(cx, cy, glowR, 0, Math.PI * 2);
    ctx.fill();

    // 装饰性天文主轨道环（背面半弧）
    drawOrbitEllipse(cx, cy, baseR * 1.32, Math.max(-1.05, Math.min(1.05, 0.36 + pitch * 0.36)), -0.18, true);

    // 3. 计算全部自然卫星的 3D 坐标并按深度从远到近排序：先绘制位于星球背后的轨道与自然卫星
    projectedSats = satellites.map((sat, idx) => computeSatellite3D(sat, idx, satellites.length, baseR, cx, cy, t));
    const backSats = projectedSats.filter((item) => item.z < 0).sort((a, b) => a.z - b.z);
    const frontSats = projectedSats.filter((item) => item.z >= 0).sort((a, b) => a.z - b.z);
    for (const item of projectedSats) {
      drawOrbitEllipse(cx, cy, item.orbitR, item.tiltX, item.tiltZ, true);
    }
    for (const item of backSats) {
      drawSatelliteDot(item, t);
    }

    // 4. 实时像素着色绘制真 3D 旋转星球全貌（自然遮挡一切位于星球背面的卫星与轨道弧）
    renderSpherePixels(t);
    ctx.drawImage(sphereCanvas, cx - baseR, cy - baseR, baseR * 2, baseR * 2);

    // 5. 绘制星球前方的轨道弧与前景自然卫星
    drawOrbitEllipse(cx, cy, baseR * 1.32, Math.max(-1.05, Math.min(1.05, 0.36 + pitch * 0.36)), -0.18, false);
    for (const item of projectedSats) {
      drawOrbitEllipse(cx, cy, item.orbitR, item.tiltX, item.tiltZ, false);
    }
    for (const item of frontSats) {
      drawSatelliteDot(item, t);
    }

    rafId = requestAnimationFrame(frame);
  }

  function hitTestSatellite(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    // 优先命中前景卫星
    const sorted = [...projectedSats].sort((a, b) => b.z - a.z);
    for (const item of sorted) {
      if (item.occludedByPlanet) continue;
      const d = Math.hypot(x - item.x, y - item.y);
      const inLabel = Math.abs(x - item.x) <= 68 && y >= item.y + item.r && y <= item.y + item.r + 34;
      if (d <= Math.max(28, item.r + 10) || inLabel) {
        return item.sat;
      }
    }
    return null;
  }

  function onPointerDown(e) {
    if (!running || e.button !== 0) return;
    dragging = true;
    movedDist = 0;
    lastX = e.clientX;
    lastY = e.clientY;
    velYaw = 0;
    velPitch = 0;
    canvas.setPointerCapture?.(e.pointerId);
    canvas.style.cursor = 'grabbing';
  }

  function onPointerMove(e) {
    if (!running) return;
    if (dragging) {
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;
      movedDist += Math.abs(dx) + Math.abs(dy);
      yaw -= dx * 0.0085;
      pitch = Math.max(-1.18, Math.min(1.18, pitch + dy * 0.0075));
      velYaw = -dx * 0.0042;
      velPitch = dy * 0.0038;
      return;
    }
    const hit = hitTestSatellite(e.clientX, e.clientY);
    hoveredSatId = hit?.id || null;
    canvas.style.cursor = hit ? 'pointer' : 'grab';
  }

  function onPointerUp(e) {
    if (!running) return;
    const wasDrag = dragging;
    dragging = false;
    try {
      canvas.releasePointerCapture?.(e.pointerId);
    } catch {
      // ignore
    }
    if (wasDrag && movedDist < 7) {
      const hit = hitTestSatellite(e.clientX, e.clientY);
      if (hit && typeof onSelectSatellite === 'function') {
        onSelectSatellite(hit);
      }
    }
    const over = hitTestSatellite(e.clientX, e.clientY);
    hoveredSatId = over?.id || null;
    canvas.style.cursor = over ? 'pointer' : 'grab';
  }

  function onWheel(e) {
    if (!running) return;
    e.preventDefault();
    targetZoom = Math.max(0.76, Math.min(1.42, targetZoom - e.deltaY * 0.0007));
  }

  function onResize() {
    if (running) resize();
  }

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerUp);
  canvas.addEventListener('wheel', onWheel, { passive: false });

  function configure({ seedKey, biomeTheme = 'golden_desert' } = {}) {
    const seed = hashSeed(seedKey || 'planet');
    tex = buildPlanetaryTextures(seed, biomeTheme);
    planetVariantOffset = seed % MOON_BIOMES.length;
    moonTexCache.clear();
    yaw = 0.45;
    pitch = 0.44;
    velYaw = 0;
    velPitch = 0;
    zoom = 1;
    targetZoom = 1;
    ignitionFlash = 0;
  }

  function setSatellites(list) {
    satellites = Array.isArray(list) ? list : [];
  }

  function setStage(nextStage) {
    stage = nextStage;
    if (nextStage === 'survey') targetIllumination = 0.42;
    else if (nextStage === 'satellites') targetIllumination = 0.68;
    else if (nextStage === 'pioneer') targetIllumination = 1.0;
  }

  function triggerIgnition() {
    ignitionFlash = 1.0;
    targetIllumination = 1.2;
  }

  function start() {
    if (running) {
      resize();
      return;
    }
    running = true;
    resize();
    window.addEventListener('resize', onResize);
    rafId = requestAnimationFrame(frame);
  }

  function stop() {
    running = false;
    cancelAnimationFrame(rafId);
    window.removeEventListener('resize', onResize);
  }

  return {
    configure,
    setSatellites,
    setStage,
    triggerIgnition,
    start,
    stop,
  };
}
