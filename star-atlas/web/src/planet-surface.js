// 多样化程序化天文行星渲染引擎（8 大行星类型）：
// 1. cratered      月岩陨坑岩质星（撞击盆地、辐射纹、玄武岩月海）
// 2. banded_gas    木星条带风暴气态巨星（纬向云带、剪切涡旋、大红斑风暴眼）
// 3. oceanic       碧海大陆生态星（深邃海洋、多色调大陆地貌、极地冰冠、漂移白云层与蓝调大气）
// 4. volcanic      黑曜熔岩火山星（暗曜玄武岩壳、炽热熔岩裂谷，夜半球亦透出暖红微光）
// 5. ice_europa    冰封裂隙冰卫星（苍白冰原、构造冰裂纹、冷青冰面高光）
// 6. desert_dune   赤漠峡谷沙丘星（赤褐红岩峡谷、风蚀沙海、极地干冰帽、暖尘薄霭）
// 7. ice_giant     深蓝风暴冰巨星（海王星式深青靛蓝甲烷大气、高空卷云丝带与暗斑气旋）
// 8. ringed_saturn 金霭星环巨星（香槟金丝滑云带，配合 galaxy.js 绘制卡西尼环缝三维行星环）
// 整颗星球的地形、法线、色层、自发光与云层仅生成一次，自转时沿经度高速采样，光源保持在观察空间。
const materialCache = new Map();
const geometryCache = new Map();
const tau = 2 * Math.PI;

export const PLANET_ARCHETYPES = Object.freeze([
  'oceanic',
  'banded_gas',
  'desert_dune',
  'ice_europa',
  'ringed_saturn',
  'volcanic',
  'ice_giant',
  'cratered',
]);

export function getPlanetArchetype(seed) {
  const idx = ((seed >>> 0) + ((seed >>> 7) & 7)) % PLANET_ARCHETYPES.length;
  return PLANET_ARCHETYPES[idx];
}

export function getPlanetRingSpec(seed) {
  const type = getPlanetArchetype(seed);
  if (type !== 'ringed_saturn' && !(type === 'ice_giant' && (seed & 3) === 0)) {
    return null;
  }
  const rng = generator(seed ^ 0x51a7b3d1);
  const isSaturn = type === 'ringed_saturn';
  return {
    type,
    inner: isSaturn ? 1.32 : 1.42,
    outer: isSaturn ? 2.28 : 1.92,
    gapCenter: isSaturn ? 1.84 : 1.68,
    gapHalf: isSaturn ? 0.065 : 0.04,
    tilt: (rng() - 0.5) * 0.72 + (rng() < 0.5 ? 0.18 : -0.18),
    pitch: 0.28 + rng() * 0.24,
    opacity: isSaturn ? 0.72 : 0.34,
    colorA: isSaturn ? [232, 206, 162] : [132, 198, 238],
    colorB: isSaturn ? [196, 166, 126] : [96, 152, 212],
  };
}

export function getPlanetAtmosphereTint(seed, branchColor = [200, 214, 238]) {
  const type = getPlanetArchetype(seed);
  const [br, bg, bb] = branchColor;
  const presets = {
    oceanic: [118, 186, 255],
    banded_gas: [238, 194, 146],
    desert_dune: [236, 154, 108],
    ice_europa: [164, 222, 248],
    ringed_saturn: [242, 210, 154],
    volcanic: [248, 126, 72],
    ice_giant: [104, 178, 252],
    cratered: [192, 204, 224],
  };
  const [pr, pg, pb] = presets[type] || presets.cratered;
  return [
    Math.round(pr * 0.68 + br * 0.32),
    Math.round(pg * 0.68 + bg * 0.32),
    Math.round(pb * 0.68 + bb * 0.32),
  ];
}

function generator(seed) {
  let value = seed >>> 0;
  return () => {
    value = (Math.imul(value, 1664525) + 1013904223) >>> 0;
    return value / 4294967296;
  };
}

function smooth(value) {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function mixNum(a, b, t) {
  return a + (b - a) * t;
}

function latticeNoise(random) {
  const table = Float32Array.from({ length: 4096 }, random);
  return (x, y, z) => {
    const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
    const a = smooth(x - ix), b = smooth(y - iy), c = smooth(z - iz);
    const origin = ix + iy * 73 + iz * 337;
    let result = 0;
    for (let plane = 0; plane < 2; plane++) {
      const layer = origin + plane * 337;
      const near = table[layer & 4095] * (1 - a) + table[(layer + 1) & 4095] * a;
      const far = table[(layer + 73) & 4095] * (1 - a) + table[(layer + 74) & 4095] * a;
      result += (near + (far - near) * b) * (plane ? c : 1 - c);
    }
    return result;
  };
}

function sphere(size) {
  if (geometryCache.has(size)) return geometryCache.get(size);
  const radius = size / 2 - 1;
  const axis = Float32Array.from({ length: size }, (_, x) => (x + .5 - size / 2) / radius);
  const depth = new Float32Array(size * size);
  const coverage = new Uint8Array(depth.length);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      const rr = axis[x] ** 2 + axis[y] ** 2;
      depth[i] = Math.sqrt(Math.max(0, 1 - rr));
      // 柔和的亚像素抗锯齿边缘，使球体轮廓与外部光晕更自然衔接
      coverage[i] = Math.round(255 * smooth((1 - Math.sqrt(rr)) * radius + .65));
    }
  }
  const result = { radius, axis, depth, coverage };
  geometryCache.set(size, result);
  return result;
}

function makeGlobe(width, height) {
  const east = new Float32Array(width), front = new Float32Array(width);
  for (let u = 0; u < width; u++) {
    const longitude = u * tau / width;
    east[u] = Math.sin(longitude);
    front[u] = Math.cos(longitude);
  }
  const north = new Float32Array(height), parallel = new Float32Array(height);
  for (let v = 0; v < height; v++) {
    north[v] = 1 - (2 * v + 1) / height;
    parallel[v] = Math.sqrt(Math.max(0, 1 - north[v] ** 2));
  }
  return { width, height, east, front, north, parallel };
}

function excavateGlobe(globe, relief, cratTint, random, countMax = 148) {
  const { width, height, east, front, north, parallel } = globe;
  for (let i = 0; i < countMax; i++) {
    const cy = random() * 2 - 1, phi = random() * tau;
    const ring = Math.sqrt(1 - cy * cy);
    const cx = ring * Math.sin(phi), cz = ring * Math.cos(phi);
    const r = i < 6 ? .11 + random() * .11 : .012 + .09 * random() ** 3;
    const reach = 1.45 * r, exposure = .55 + .45 * random();
    const centerU = phi * width / tau;
    const reachU = ring <= reach ? width / 2 : Math.asin(Math.min(1, reach / ring)) * width / tau;
    const firstU = Math.floor(centerU - reachU), count = Math.min(width, Math.ceil(2 * reachU) + 2);
    const firstV = Math.max(0, Math.floor((1 - cy - reach) * height / 2));
    const endV = Math.min(height, Math.ceil((1 - cy + reach) * height / 2));
    for (let v = firstV; v < endV; v++) {
      const dy = north[v] - cy;
      for (let s = 0; s < count; s++) {
        const u = (firstU + s) & (width - 1);
        const dx = parallel[v] * east[u] - cx, dz = parallel[v] * front[u] - cz;
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz) / r;
        if (d > 1.45) continue;
        const rim = Math.exp(-((d - .90) ** 2) * 110);
        const bowl = 1 - smooth((d - .24) / .69);
        const peak = i < 6 ? .079 * Math.exp(-d * d * 65) : 0;
        const index = v * width + u;
        relief[index] += r * exposure * (.115 * rim - .28 * bowl + peak);
        cratTint[index] += exposure * (.12 * rim - .11 * bowl + .035 * (1 - smooth((d - .99) / .46)));
      }
    }
  }
}

function makeMaterial(seed, size) {
  const width = size === 224 ? 512 : size * 2;
  const height = size;
  const globe = makeGlobe(width, height);
  const { east, front, north, parallel } = globe;
  const count = width * height;
  const random = generator(seed);
  const noise = latticeNoise(random);
  const noise2 = latticeNoise(random);
  const archetype = getPlanetArchetype(seed);

  const isGasLike = archetype === 'banded_gas' || archetype === 'ringed_saturn' || archetype === 'ice_giant';
  const albedoR = new Float32Array(count);
  const albedoG = new Float32Array(count);
  const albedoB = new Float32Array(count);
  const emissiveR = archetype === 'volcanic' ? new Float32Array(count) : null;
  const emissiveG = archetype === 'volcanic' ? new Float32Array(count) : null;
  const emissiveB = archetype === 'volcanic' ? new Float32Array(count) : null;
  const specular = (archetype === 'oceanic' || archetype === 'ice_europa') ? new Float32Array(count) : null;
  const relief = isGasLike ? null : new Float32Array(count);
  const normalE = isGasLike ? null : new Float32Array(count);
  const normalN = isGasLike ? null : new Float32Array(count);
  const cratTint = (archetype === 'cratered' || archetype === 'desert_dune') ? new Float32Array(count) : null;

  const stormLon = (random() - .5) * .85;
  const stormLat = (random() - .5) * .72;
  const phase = random() * tau;
  const airScale = archetype === 'ringed_saturn' ? (10 + random() * 5) : (7.5 + random() * 5.5);
  const seaLevel = 0.48 + (random() - 0.5) * 0.07;

  // 各行星类型专属大气强度与大气色
  const atmoCfg = {
    oceanic: { strength: 0.95, tint: [108, 178, 255] },
    banded_gas: { strength: 0.62, tint: [232, 192, 146] },
    desert_dune: { strength: 0.56, tint: [235, 162, 118] },
    ice_europa: { strength: 0.52, tint: [168, 224, 248] },
    ringed_saturn: { strength: 0.68, tint: [242, 214, 164] },
    volcanic: { strength: 0.65, tint: [244, 116, 62] },
    ice_giant: { strength: 0.92, tint: [96, 176, 255] },
    cratered: { strength: 0.24, tint: [188, 200, 220] },
  }[archetype] || { strength: 0.45, tint: [196, 212, 236] };

  for (let v = 0; v < height; v++) {
    const ny = north[v], radial = parallel[v];
    const absLat = Math.abs(ny);
    for (let u = 0; u < width; u++) {
      const i = v * width + u;
      const nx = radial * east[u], nz = radial * front[u];
      const n1 = noise(nx * 2.8, ny * 2.8, nz * 2.8);
      const n2 = noise(nx * 8.4 + n1 * 1.8, ny * 8.4, nz * 8.4);
      const n3 = noise(nx * 26 + n2, ny * 26 + n1, nz * 26);
      const n4 = noise2(nx * 5.2, ny * 5.2, nz * 5.2);

      if (archetype === 'banded_gas' || archetype === 'ringed_saturn') {
        const eddyX = (nx - stormLon) * 6.5, eddyY = (ny - stormLat) * 16;
        const eddy = Math.sqrt(eddyX * eddyX + eddyY * eddyY);
        const visibleStorm = archetype === 'banded_gas' ? smooth(nz * 4) : 0;
        const wake = Math.exp(-eddy * eddy * .46) * visibleStorm;
        const curls = noise2(nx * 9 + 2 * n1, ny * 20 + 1.3 * n2, nz * 4.5);
        const lat = ny + .058 * (n1 - .5) + .024 * (curls - .5) + .06 * wake * eddyX;
        const bands = Math.sin(lat * airScale + phase) + .48 * Math.sin(lat * 25 + phase + .55 * n1);
        const belts = smooth((bands + .55) / 1.65);
        const streak = Math.sin(lat * 88 + curls * 3.2 + phase);
        const eye = (1 - smooth((eddy - .42) / .48)) * visibleStorm;

        if (archetype === 'ringed_saturn') {
          // 柔和香槟金 / 奶白 / 淡琥珀丝滑云带（土星质感）
          const polarDark = smooth((absLat - 0.72) / 0.28);
          const lum = 0.84 + 0.14 * (1 - belts) + 0.035 * streak + 0.04 * (curls - 0.5) - polarDark * 0.14;
          albedoR[i] = clamp01(mixNum(0.86, 0.99, 1 - belts) * lum);
          albedoG[i] = clamp01(mixNum(0.73, 0.91, 1 - belts) * lum);
          albedoB[i] = clamp01(mixNum(0.54, 0.74, 1 - belts) * lum + polarDark * 0.08);
        } else {
          // 木星条带 + 暖赭风暴眼
          const lum = 0.78 + 0.16 * (1 - belts) + 0.055 * streak + 0.07 * (curls - 0.5) + 0.03 * (n3 - 0.5);
          let r = mixNum(0.76, 0.96, 1 - belts) * lum;
          let g = mixNum(0.56, 0.86, 1 - belts) * lum;
          let b = mixNum(0.42, 0.73, 1 - belts) * lum;
          if (eye > 0.01) {
            r = mixNum(r, 0.88, eye * 0.78);
            g = mixNum(g, 0.44, eye * 0.78);
            b = mixNum(b, 0.30, eye * 0.78);
          }
          albedoR[i] = clamp01(r);
          albedoG[i] = clamp01(g);
          albedoB[i] = clamp01(b);
        }
      } else if (archetype === 'ice_giant') {
        // 海王星式深邃青靛甲烷云带 + 细丝高空卷云
        const curls = noise2(nx * 7 + n1 * 1.6, ny * 16 + n2 * 1.2, nz * 7);
        const lat = ny + 0.045 * (n1 - 0.5) + 0.02 * (curls - 0.5);
        const band = 0.5 + 0.5 * Math.sin(lat * 9.5 + phase + n4 * 0.8);
        const cirrus = smooth((noise2(nx * 14, ny * 32 + curls * 2.5, nz * 14) - 0.68) / 0.24);
        const spotD = Math.hypot((nx - stormLon) * 5.2, (ny - stormLat) * 11.5);
        const darkSpot = Math.exp(-spotD * spotD * 0.75) * smooth(nz * 4);
        let r = mixNum(0.24, 0.44, band) * (1 - darkSpot * 0.42);
        let g = mixNum(0.54, 0.78, band) * (1 - darkSpot * 0.35);
        let b = mixNum(0.84, 0.99, band) * (1 - darkSpot * 0.18);
        r = mixNum(r, 0.88, cirrus * 0.55);
        g = mixNum(g, 0.96, cirrus * 0.55);
        b = mixNum(b, 1.00, cirrus * 0.55);
        albedoR[i] = clamp01(r);
        albedoG[i] = clamp01(g);
        albedoB[i] = clamp01(b);
      } else if (archetype === 'oceanic') {
        // 碧海大陆生态星：深海 + 浅海 + 翡翠/暖沙大陆 + 雪峰 + 极地冰冠 + 漂移云层
        const elev = n1 * 0.62 + n2 * 0.28 + n3 * 0.10;
        const polarIce = smooth((absLat + (n2 - 0.5) * 0.14 - 0.78) / 0.11);
        const clouds = smooth((noise2(nx * 4.2 + n4 * 1.5, ny * 5.2, nz * 4.2 - n4) - 0.56) / 0.24);
        let r, g, b;
        if (elev < seaLevel) {
          const shallow = smooth((elev - (seaLevel - 0.11)) / 0.11);
          r = mixNum(0.08, 0.17, shallow);
          g = mixNum(0.26, 0.54, shallow);
          b = mixNum(0.56, 0.78, shallow);
          relief[i] = seaLevel * 0.022;
          specular[i] = (1 - clouds * 0.85) * (1 - polarIce) * 0.65;
        } else {
          const landH = clamp01((elev - seaLevel) / (1 - seaLevel));
          const arid = smooth((n4 - 0.44) / 0.34) * (1 - smooth((absLat - 0.42) / 0.28));
          const snowPeak = smooth((landH - 0.64) / 0.22);
          // 翠绿植被 <-> 暖沙高原 <-> 褐岩雪山
          r = mixNum(0.22, 0.68, arid);
          g = mixNum(0.52, 0.58, arid);
          b = mixNum(0.26, 0.34, arid);
          r = mixNum(r, 0.50, smooth((landH - 0.36) / 0.32) * 0.65);
          g = mixNum(g, 0.44, smooth((landH - 0.36) / 0.32) * 0.65);
          b = mixNum(b, 0.37, smooth((landH - 0.36) / 0.32) * 0.65);
          r = mixNum(r, 0.92, snowPeak);
          g = mixNum(g, 0.94, snowPeak);
          b = mixNum(b, 0.96, snowPeak);
          relief[i] = elev * 0.038 + n3 * 0.005;
          specular[i] = 0.04;
        }
        // 极地冰冠与洁白云带
        r = mixNum(r, 0.92, polarIce * 0.92);
        g = mixNum(g, 0.96, polarIce * 0.92);
        b = mixNum(b, 1.00, polarIce * 0.92);
        r = mixNum(r, 0.97, clouds * 0.76);
        g = mixNum(g, 0.98, clouds * 0.76);
        b = mixNum(b, 1.00, clouds * 0.76);
        albedoR[i] = clamp01(r);
        albedoG[i] = clamp01(g);
        albedoB[i] = clamp01(b);
      } else if (archetype === 'volcanic') {
        // 黑曜熔岩火山星：暗色玄武岩地壳 + 炽热岩浆裂隙网络（夜半球自发光）
        const crackField1 = Math.abs(noise2(nx * 5.8 + n1 * 1.4, ny * 5.8, nz * 5.8 + n2) - 0.5);
        const crackField2 = Math.abs(noise(nx * 11 + n4 * 1.6, ny * 11, nz * 11) - 0.5);
        const lava1 = 1 - smooth(crackField1 / 0.068);
        const lava2 = (1 - smooth(crackField2 / 0.048)) * 0.7;
        const caldera = smooth((n1 * 0.7 + n2 * 0.3 - 0.72) / 0.14);
        const lava = clamp01(Math.max(lava1, lava2, caldera * 0.85));
        const rock = 0.18 + 0.18 * n2 + 0.08 * n3;
        albedoR[i] = clamp01(rock * 1.15 + lava * 0.35);
        albedoG[i] = clamp01(rock * 0.92 + lava * 0.12);
        albedoB[i] = clamp01(rock * 0.88);
        relief[i] = (n1 * 0.032 + n2 * 0.012 + n3 * 0.004) * (1 - lava * 0.65);
        // 炽热熔岩自发光（裂谷中心亮黄橙，边缘炽红）
        emissiveR[i] = lava * (0.95 + 0.25 * lava);
        emissiveG[i] = lava * lava * 0.58;
        emissiveB[i] = lava * lava * lava * 0.16;
      } else if (archetype === 'ice_europa') {
        // 欧罗巴式冰封裂隙星：莹白淡青冰原 + 琥珀红褐构造冰裂纹
        const line1 = 1 - smooth(Math.abs(noise2(nx * 4.5 + n1 * 1.1, ny * 4.5, nz * 4.5) - 0.5) / 0.046);
        const line2 = 1 - smooth(Math.abs(noise(nx * 9.5 + n4 * 0.9, ny * 9.5 - n1, nz * 9.5) - 0.5) / 0.036);
        const fissure = clamp01(Math.max(line1 * 0.92, line2 * 0.72));
        const frost = 0.80 + 0.16 * n1 + 0.06 * n3;
        albedoR[i] = clamp01(mixNum(frost * 0.86, 0.68, fissure * 0.75));
        albedoG[i] = clamp01(mixNum(frost * 0.95, 0.52, fissure * 0.75));
        albedoB[i] = clamp01(mixNum(frost * 1.00, 0.44, fissure * 0.75));
        relief[i] = (n1 * 0.014 + n2 * 0.006) - fissure * 0.014;
        specular[i] = (1 - fissure * 0.8) * 0.42;
      } else if (archetype === 'desert_dune') {
        // 火星/沙丘赤漠星：赭红沙海、暗玄武岩峡谷、极地冰帽
        const canyon = smooth((0.46 - n1 * 0.7 - n2 * 0.3) / 0.22);
        const dunes = 0.5 + 0.5 * Math.sin((nx * 24 + ny * 18 + n2 * 4.5));
        const polarCap = smooth((absLat + (n2 - 0.5) * 0.1 - 0.83) / 0.09);
        let r = mixNum(0.84, 0.52, canyon) + (dunes - 0.5) * 0.06 + (n3 - 0.5) * 0.08;
        let g = mixNum(0.52, 0.30, canyon) + (dunes - 0.5) * 0.04 + (n3 - 0.5) * 0.05;
        let b = mixNum(0.34, 0.22, canyon) + (n3 - 0.5) * 0.04;
        r = mixNum(r, 0.94, polarCap * 0.86);
        g = mixNum(g, 0.92, polarCap * 0.86);
        b = mixNum(b, 0.90, polarCap * 0.86);
        albedoR[i] = clamp01(r);
        albedoG[i] = clamp01(g);
        albedoB[i] = clamp01(b);
        relief[i] = n1 * 0.032 + n2 * 0.010 - canyon * 0.016 + dunes * 0.0025;
      } else {
        // 经典月岩陨坑岩质星
        const ridge = 1 - Math.abs(n2 * 2 - 1);
        const mare = smooth((n1 + n2 * .17 - .49) * 4.5);
        const lum = .80 - .22 * mare + .10 * (n2 - .5) + .12 * (n3 - .5);
        albedoR[i] = clamp01(lum * 0.96);
        albedoG[i] = clamp01(lum * 0.95);
        albedoB[i] = clamp01(lum * 0.98);
        relief[i] = n1 * .028 + (ridge * .009 + n3 * .003) * (1 - .42 * mare);
      }
    }
  }

  if (!isGasLike) {
    if (cratTint) {
      excavateGlobe(globe, relief, cratTint, random, archetype === 'cratered' ? 156 : 54);
      for (let i = 0; i < count; i++) {
        const dt = cratTint[i];
        if (dt !== 0) {
          albedoR[i] = clamp01(albedoR[i] + dt * 0.72);
          albedoG[i] = clamp01(albedoG[i] + dt * 0.68);
          albedoB[i] = clamp01(albedoB[i] + dt * 0.66);
        }
      }
    }
    for (let v = 0; v < height; v++) {
      const row = v * width, higher = Math.max(0, v - 1) * width, lower = Math.min(height - 1, v + 1) * width;
      const eScale = width / (2 * tau * parallel[v]);
      const nScale = parallel[v] * height / 4;
      for (let u = 0; u < width; u++) {
        const i = row + u;
        normalE[i] = (relief[row + ((u + 1) & (width - 1))] - relief[row + ((u - 1) & (width - 1))]) * eScale;
        normalN[i] = (relief[higher + u] - relief[lower + u]) * nScale;
      }
    }
  }

  return {
    archetype,
    width,
    height,
    albedoR,
    albedoG,
    albedoB,
    emissiveR,
    emissiveG,
    emissiveB,
    specular,
    normalE,
    normalN,
    isGasLike,
    atmoCfg,
  };
}

function makeProjection(seed, size, material) {
  const geometry = sphere(size);
  const { axis, depth, coverage } = geometry;
  const random = generator(seed ^ 0x735ab1eb);
  const spinX = (random() - .5) * .61;
  const spinZ = .12 + random() * .24;
  const spinY = Math.sqrt(1 - spinX ** 2 - spinZ ** 2);
  const invXY = 1 / Math.hypot(spinX, spinY);
  const eastX = spinY * invXY, eastY = -spinX * invXY;
  const frontX = -spinX * spinZ * invXY, frontY = -spinY * spinZ * invXY, frontZ = 1 / invXY;
  const count = size * size;
  const longitude = new Float32Array(count), latitude = new Float32Array(count);
  const east = new Float32Array(count), front = new Float32Array(count);
  const row = new Int32Array(count), rowMix = new Float32Array(count);
  for (let y = 0; y < size; y++) {
    const ny = -axis[y];
    for (let x = 0; x < size; x++) {
      const i = y * size + x;
      if (!coverage[i]) continue;
      const nx = axis[x], nz = depth[i];
      const e = nx * eastX + ny * eastY, f = nx * frontX + ny * frontY + nz * frontZ;
      const invLength = 1 / Math.max(.0001, Math.hypot(e, f));
      east[i] = e * invLength;
      front[i] = f * invLength;
      latitude[i] = Math.max(-1, Math.min(1, nx * spinX + ny * spinY + nz * spinZ));
      longitude[i] = (Math.atan2(e, f) / tau + 1) * material.width;
      const v = Math.max(0, Math.min(material.height - 1.0001, (1 - latitude[i]) * material.height / 2 - .5));
      row[i] = Math.floor(v) * material.width;
      rowMix[i] = v - Math.floor(v);
    }
  }
  return { geometry, spinX, spinY, spinZ, eastX, eastY, frontX, frontY, frontZ, longitude, latitude, east, front, row, rowMix };
}

const irradianceCurves = new Map();
function sunlightCurve(angularSin) {
  const bin = Math.round(Math.max(0, Math.min(.95, angularSin)) * 64);
  if (irradianceCurves.has(bin)) return irradianceCurves.get(bin);
  const radius = bin / 64;
  const curve = new Float32Array(1025);
  for (let i = 0; i < curve.length; i++) {
    const mu = i / 512 - 1;
    const width = radius * Math.sqrt(Math.max(0, 1 - mu * mu));
    if (mu >= width || width < 1e-7) curve[i] = Math.max(0, mu);
    else if (mu > -width) {
      const x = mu / width, y = Math.sqrt(1 - x * x);
      curve[i] = (mu * (Math.acos(-x) + x * y) + width * (2 / 3) * y * y * y) / Math.PI;
    }
  }
  irradianceCurves.set(bin, curve);
  return curve;
}

function curveValue(curve, mu) {
  return curve[Math.max(0, Math.min(1024, Math.round((mu + 1) * 512)))];
}

// 亚像素至小圆盘相位渲染（同样携带柔和边缘大气辉光，平滑衔接外部光晕）
const phaseDiscs = new Map();
export function drawPlanetPhase(context, radius, angle, color, lightDepth, irradiance = 1, starAngularSin = 0) {
  if (!(radius > 0)) return;
  const depthBin = Math.round(Math.max(-1, Math.min(1, lightDepth)) * 40);
  const exposureBin = Math.round(Math.max(0, Math.min(4, irradiance)) * 20);
  const starBin = Math.round(Math.max(0, Math.min(.95, starAngularSin)) * 16);
  const key = [color.join(','), depthBin, exposureBin, starBin].join('/');
  let disc = phaseDiscs.get(key);
  if (!disc) {
    const size = 24, geometry = sphere(size), cosine = depthBin / 40;
    const side = Math.sqrt(1 - cosine * cosine);
    const curve = sunlightCurve(starBin / 16);
    disc = document.createElement('canvas');
    disc.width = disc.height = size;
    const g = disc.getContext('2d'), frame = g.createImageData(size, size);
    const tint = color.map(c => 119 + .36 * c);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const i = y * size + x;
      if (!geometry.coverage[i]) continue;
      const mu = geometry.axis[x] * side + geometry.depth[i] * cosine;
      const flux = curveValue(curve, mu) * exposureBin / 20;
      const reflected = Math.sqrt(flux / (1 + .25 * flux)) * .84;
      const fresnel = Math.pow(1 - geometry.depth[i], 2.6) * (0.16 + 0.45 * Math.sqrt(Math.min(1, flux * 2.2)));
      for (let c = 0; c < 3; c++) {
        frame.data[4 * i + c] = Math.min(255, 5 + c + reflected * tint[c] + fresnel * (color[c] * 0.55 + 64));
      }
      frame.data[4 * i + 3] = geometry.coverage[i];
    }
    g.putImageData(frame, 0, 0);
    if (phaseDiscs.size >= 192) phaseDiscs.delete(phaseDiscs.keys().next().value);
    phaseDiscs.set(key, disc);
  }
  context.save();
  context.rotate(-angle);
  context.drawImage(disc, -radius, -radius, 2 * radius, 2 * radius);
  context.restore();
}

function makeRenderer(seed, size) {
  const material = makeMaterial(seed, size);
  const view = makeProjection(seed, size, material);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const context = canvas.getContext('2d');
  const frame = context.createImageData(size, size);
  const { axis, depth, coverage } = view.geometry;
  const count = size * size;
  const incidence = new Float32Array(count), lightE = new Float32Array(count), lightN = new Float32Array(count);
  const sky = material.isGasLike ? .024 : .018;
  const scale = new Float32Array(count), litGas = new Float32Array(count);
  const atmosphere = new Float32Array(count);
  const specLight = material.specular ? new Float32Array(count) : null;
  let lastAngle, lastDepth, lastTurn, lastColor, lastExposure, lastAngularSin;

  function light(angle, lz, exposure, angularSin) {
    const curve = sunlightCurve(angularSin);
    const length = Math.sqrt(1 - lz * lz);
    const lx = Math.cos(angle) * length, ly = Math.sin(angle) * length;
    const northLight = lx * view.spinX + ly * view.spinY + lz * view.spinZ;
    const eastLight = lx * view.eastX + ly * view.eastY;
    const frontLight = lx * view.frontX + ly * view.frontY + lz * view.frontZ;

    // 观察空间半程向量（用于海洋/冰面高光）
    const hx0 = lx, hy0 = ly, hz0 = lz + 1;
    const hLen = Math.hypot(hx0, hy0, hz0) || 1;
    const hx = hx0 / hLen, hy = hy0 / hLen, hz = hz0 / hLen;

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const i = y * size + x;
        if (!coverage[i]) continue;
        const mu = axis[x] * lx - axis[y] * ly + depth[i] * lz;
        incidence[i] = mu;
        const flux = curveValue(curve, mu);
        scale[i] = smooth((mu + angularSin + .036) / (angularSin + .068));
        const diffuse = flux * exposure;
        if (material.isGasLike) {
          litGas[i] = sky + Math.sqrt(diffuse / (1 + .25 * diffuse));
        } else {
          lightE[i] = view.front[i] * eastLight - view.east[i] * frontLight;
          lightN[i] = (northLight - view.latitude[i] * mu) / Math.sqrt(Math.max(.00001, 1 - view.latitude[i] ** 2));
        }
        // 所有行星均拥有柔和的边缘大气菲涅耳散射，让球体轮廓平滑融进外部柔光晕而非生硬截断
        const rim = Math.pow(1 - depth[i], 3.1);
        const litRim = Math.sqrt(Math.min(1, diffuse * 2.5));
        atmosphere[i] = rim * (0.14 + 0.86 * litRim) * material.atmoCfg.strength;
        if (specLight) {
          const ndh = Math.max(0, axis[x] * hx - axis[y] * hy + depth[i] * hz);
          specLight[i] = Math.pow(ndh, 24) * scale[i] * Math.min(1.2, diffuse * 1.4);
        }
      }
    }
  }

  function draw(angle, color, lz, radians, exposure, angularSin) {
    const curve = sunlightCurve(angularSin);
    const {
      width,
      albedoR,
      albedoG,
      albedoB,
      emissiveR,
      emissiveG,
      emissiveB,
      specular,
      normalE,
      normalN,
      isGasLike,
      atmoCfg,
    } = material;
    const mask = width - 1;
    const turnStep = Math.round((radians % tau) * width * 16 / tau) / 16;
    const colorKey = color[0] * 65536 + color[1] * 256 + color[2];
    const changedLight = angle !== lastAngle || lz !== lastDepth || exposure !== lastExposure || angularSin !== lastAngularSin;
    if (!changedLight && turnStep === lastTurn && colorKey === lastColor) return canvas;
    if (changedLight) light(angle, lz, exposure, angularSin);

    // 保留各星系分支色轻微谐调（22%），同时让 8 大行星原生天体色彩清晰可辨
    const tintR = 0.78 + (color[0] / 255) * 0.24;
    const tintG = 0.78 + (color[1] / 255) * 0.24;
    const tintB = 0.78 + (color[2] / 255) * 0.24;
    const atmoR = atmoCfg.tint[0] * 0.72 + color[0] * 0.28;
    const atmoG = atmoCfg.tint[1] * 0.72 + color[1] * 0.28;
    const atmoB = atmoCfg.tint[2] * 0.72 + color[2] * 0.28;

    const buffer = frame.data;
    for (let i = 0; i < count; i++) {
      if (!coverage[i]) continue;
      const u = view.longitude[i] - turnStep;
      const floor = Math.floor(u), mix = u - floor, offset = floor & mask;
      const a = view.row[i] + offset, b = view.row[i] + ((offset + 1) & mask);
      const c = a + width, d = b + width;
      const fy = view.rowMix[i], wA = (1 - mix) * (1 - fy), wB = mix * (1 - fy), wC = (1 - mix) * fy, wD = mix * fy;

      const ar = albedoR[a] * wA + albedoR[b] * wB + albedoR[c] * wC + albedoR[d] * wD;
      const ag = albedoG[a] * wA + albedoG[b] * wB + albedoG[c] * wC + albedoG[d] * wD;
      const ab = albedoB[a] * wA + albedoB[b] * wB + albedoB[c] * wC + albedoB[d] * wD;

      let radiance = litGas[i];
      if (!isGasLike) {
        const e = normalE[a] * wA + normalE[b] * wB + normalE[c] * wC + normalE[d] * wD;
        const n = normalN[a] * wA + normalN[b] * wB + normalN[c] * wC + normalN[d] * wD;
        const local = (incidence[i] - e * lightE[i] - n * lightN[i]) / Math.sqrt(1 + e * e + n * n);
        const mu = curveValue(curve, local);
        const bounce = .82 * mu + .18 * mu / Math.max(.13, mu + depth[i]);
        const diffuse = Math.max(0, bounce) * scale[i] * exposure;
        radiance = sky + Math.sqrt(diffuse / (1 + .25 * diffuse));
      }

      const spec = specular ? (specular[a] * wA + specular[b] * wB + specular[c] * wC + specular[d] * wD) * specLight[i] : 0;
      const emR = emissiveR ? (emissiveR[a] * wA + emissiveR[b] * wB + emissiveR[c] * wC + emissiveR[d] * wD) : 0;
      const emG = emissiveG ? (emissiveG[a] * wA + emissiveG[b] * wB + emissiveG[c] * wC + emissiveG[d] * wD) : 0;
      const emB = emissiveB ? (emissiveB[a] * wA + emissiveB[b] * wB + emissiveB[c] * wC + emissiveB[d] * wD) : 0;
      const edge = atmosphere[i];

      const o = i * 4;
      buffer[o] = Math.min(255, ar * tintR * radiance * 238 + emR * 235 + spec * 165 + edge * atmoR * 0.42 + sky * 2);
      buffer[o + 1] = Math.min(255, ag * tintG * radiance * 238 + emG * 215 + spec * 172 + edge * atmoG * 0.44 + sky * 3);
      buffer[o + 2] = Math.min(255, ab * tintB * radiance * 238 + emB * 190 + spec * 185 + edge * atmoB * 0.48 + sky * 4);
      buffer[o + 3] = coverage[i];
    }
    context.putImageData(frame, 0, 0);
    lastExposure = exposure;
    lastAngularSin = angularSin;
    lastAngle = angle;
    lastDepth = lz;
    lastTurn = turnStep;
    lastColor = colorKey;
    return canvas;
  }
  return draw;
}

export function prewarmPlanetSurface(seed, resolution = 64) {
  const size = resolution <= 64 ? 64 : resolution <= 128 ? 128 : 224;
  const key = seed + '/' + size;
  if (materialCache.has(key)) return false;
  const renderer = makeRenderer(seed, size);
  if (materialCache.size >= 96) materialCache.delete(materialCache.keys().next().value);
  materialCache.set(key, renderer);
  return true;
}

export function createPlanetSurface(seed, lightAngle, color, lightDepth = .31, resolution = 224, rotationRadians, irradiance = 1, starAngularSin = 0) {
  const size = resolution <= 64 ? 64 : resolution <= 128 ? 128 : 224;
  const key = seed + '/' + size;
  let renderer = materialCache.get(key);
  if (!renderer) {
    renderer = makeRenderer(seed, size);
    if (materialCache.size >= 96) materialCache.delete(materialCache.keys().next().value);
  } else {
    materialCache.delete(key);
  }
  materialCache.set(key, renderer);
  const exposure = Math.round(Math.max(0, Math.min(4, irradiance)) * 128) / 128;
  const angularSin = Math.round(Math.max(0, Math.min(.95, starAngularSin)) * 64) / 64;
  const canvas = renderer(lightAngle, color, Math.max(-1, Math.min(1, lightDepth)), rotationRadians ?? 0, exposure, angularSin);
  if (rotationRadians !== undefined) return canvas;
  const snapshot = document.createElement('canvas');
  snapshot.width = snapshot.height = size;
  snapshot.getContext('2d').drawImage(canvas, 0, 0);
  return snapshot;
}
