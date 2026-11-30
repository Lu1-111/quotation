// 整颗星球的地形、经纬切线法线和云带仅生成一次。自转时沿经度采样，光源保持在观察空间。
const materialCache = new Map();
const geometryCache = new Map();
const tau = 2 * Math.PI;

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
      coverage[i] = 255 * smooth((1 - Math.sqrt(rr)) * radius + .5);
    }
  }
  const result = { radius, axis, depth, coverage };
  geometryCache.set(size, result);
  return result;
}

// 纹理横轴为经度，纵轴为纬度的正弦，跨越首尾列时接回同一条经线。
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

function excavateGlobe(globe, relief, tone, random) {
  const { width, height, east, front, north, parallel } = globe;
  for (let i = 0; i < 164; i++) {
    const cy = random() * 2 - 1, phi = random() * tau;
    const ring = Math.sqrt(1 - cy * cy);
    const cx = ring * Math.sin(phi), cz = ring * Math.cos(phi);
    const r = i < 7 ? .11 + random() * .12 : .012 + .095 * random() ** 3;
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
        const peak = i < 7 ? .079 * Math.exp(-d * d * 65) : 0;
        const index = v * width + u;
        relief[index] += r * exposure * (.115 * rim - .28 * bowl + peak);
        tone[index] += exposure * (.11 * rim - .11 * bowl + .035 * (1 - smooth((d - .99) / .46)));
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
  const random = generator(seed), noise = latticeNoise(random);
  const gas = seed % 3 === 0;
  const tone = new Float32Array(count), deposits = new Float32Array(count);
  const relief = gas ? null : new Float32Array(count);
  const normalE = gas ? null : new Float32Array(count);
  const normalN = gas ? null : new Float32Array(count);
  const stormLon = (random() - .5) * .85, stormLat = (random() - .5) * .9;
  const phase = random() * tau, airScale = 8 + random() * 5;
  for (let v = 0; v < height; v++) {
    const ny = north[v], radial = parallel[v];
    for (let u = 0; u < width; u++) {
      const i = v * width + u, nx = radial * east[u], nz = radial * front[u];
      const basins = noise(nx * 3, ny * 3, nz * 3);
      const hills = noise(nx * 12 + basins * 2, ny * 12, nz * 12);
      const grains = noise(nx * 53, ny * 53 + hills, nz * 53);
      if (gas) {
        const eddyX = (nx - stormLon) * 6.8, eddyY = (ny - stormLat) * 17;
        const eddy = Math.sqrt(eddyX * eddyX + eddyY * eddyY);
        const visibleStorm = smooth(nz * 4);
        const wake = Math.exp(-eddy * eddy * .46) * visibleStorm;
        const curls = noise(nx * 9 + 2 * basins, ny * 21 + 1.3 * hills, nz * 4);
        const lat = ny + .063 * (basins - .5) + .027 * (curls - .5) + .065 * wake * eddyX;
        const bands = Math.sin(lat * airScale + phase) + .55 * Math.sin(lat * 27 + phase + .55 * basins);
        const belts = smooth((bands + .55) / 1.65);
        const streak = Math.sin(lat * 93 + curls * 3.5 + phase);
        const eye = (1 - smooth((eddy - .46) / .52)) * visibleStorm;
        const wall = Math.exp(-((eddy - .88) ** 2) * 28) * visibleStorm;
        tone[i] = .77 + .17 * (1 - belts) + .068 * streak + .09 * (curls - .5) + .045 * (grains - .5)
          - eye * (.15 + .085 * Math.cos(eddy * 14 + curls * 1.7)) + wall * .07;
        deposits[i] = Math.min(1, belts * .83 + wake * .65);
      } else {
        const ridge = 1 - Math.abs(hills * 2 - 1);
        const mare = smooth((basins + hills * .17 - .49) * 4.5);
        relief[i] = basins * .028 + (ridge * .008 + grains * .0025) * (1-.43*mare);
        tone[i] = .81 - .18 * mare + .10 * (hills-.5) + .12 * (grains-.5);
        deposits[i] = mare;
      }
    }
  }
  if (!gas) {
    excavateGlobe(globe, relief, tone, random);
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
  return { width, height, tone, deposits, normalE, normalN, gas };
}

// 把观察者看到的半球变换到每颗星球自己的自转轴；整个旋转过程中这份逆投影保持有效。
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

// 对均匀发光的圆形恒星求半影区的平均入射光，表面没有直接光照时返回零。
// 曲线只按光源的视半径构建，像素着色查表，避免在每条法线上重复积分。
const irradianceCurves = new Map();
function sunlightCurve(angularSin) {
  const bin = Math.round(Math.max(0, Math.min(.95, angularSin)) * 64);
  if (irradianceCurves.has(bin)) return irradianceCurves.get(bin);
  const radius = bin / 64;
  const curve = new Float32Array(1025);
  for (let i=0; i<curve.length; i++) {
    const mu = i/512-1;
    const width = radius * Math.sqrt(Math.max(0,1-mu*mu));
    if (mu >= width || width < 1e-7) curve[i] = Math.max(0,mu);
    else if (mu > -width) {
      const x = mu/width, y = Math.sqrt(1-x*x);
      curve[i] = (mu * (Math.acos(-x)+x*y) + width*(2/3)*y*y*y) / Math.PI;
    }
  }
  irradianceCurves.set(bin,curve);
  return curve;
}

function curveValue(curve, mu) {
  return curve[Math.max(0, Math.min(1024, Math.round((mu+1)*512)))];
}

// 亚像素至小圆盘也显示朝向主星的相位，让暗面能够遮住后面的恒星和星野。
const phaseDiscs = new Map();
export function drawPlanetPhase(context, radius, angle, color, lightDepth, irradiance=1, starAngularSin=0) {
  if (!(radius>0)) return;
  const depthBin = Math.round(Math.max(-1,Math.min(1,lightDepth))*40);
  const exposureBin = Math.round(Math.max(0,Math.min(4,irradiance))*20);
  const starBin = Math.round(Math.max(0,Math.min(.95,starAngularSin))*16);
  const key = [color.join(','), depthBin, exposureBin, starBin].join('/');
  let disc = phaseDiscs.get(key);
  if (!disc) {
    const size=24, geometry=sphere(size), cosine=depthBin/40;
    const side=Math.sqrt(1-cosine*cosine);
    const curve=sunlightCurve(starBin/16);
    disc=document.createElement('canvas');
    disc.width=disc.height=size;
    const g=disc.getContext('2d'), frame=g.createImageData(size,size);
    const tint=color.map(c=>119+.36*c);
    for(let y=0; y<size; y++) for(let x=0; x<size; x++) {
      const i=y*size+x;
      if (!geometry.coverage[i]) continue;
      const mu=geometry.axis[x]*side+geometry.depth[i]*cosine;
      const flux=curveValue(curve,mu)*exposureBin/20;
      const reflected=Math.sqrt(flux/(1+.25*flux))*.82;
      for(let c=0; c<3; c++) frame.data[4*i+c]=3+c+reflected*tint[c];
      frame.data[4*i+3]=geometry.coverage[i];
    }
    g.putImageData(frame,0,0);
    if (phaseDiscs.size>=192) phaseDiscs.delete(phaseDiscs.keys().next().value);
    phaseDiscs.set(key,disc);
  }
  context.save();
  context.rotate(-angle);
  context.drawImage(disc,-radius,-radius,2*radius,2*radius);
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
  const sky = material.gas ? .019 : .014;
  const scale = new Float32Array(count), litGas = new Float32Array(count), atmosphere = new Float32Array(count);
  let lastAngle, lastDepth, lastTurn, lastColor, lastExposure, lastAngularSin;

  // 晨昏线由观察空间里的主恒星方向决定。地形可以越过它，恒星方向变化时才重算。
  function light(angle, lz, exposure, angularSin) {
    const curve = sunlightCurve(angularSin);
    const length = Math.sqrt(1 - lz * lz);
    const lx = Math.cos(angle) * length, ly = Math.sin(angle) * length;
    const northLight = lx * view.spinX + ly * view.spinY + lz * view.spinZ;
    const eastLight = lx * view.eastX + ly * view.eastY;
    const frontLight = lx * view.frontX + ly * view.frontY + lz * view.frontZ;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const i = y * size + x;
        if (!coverage[i]) continue;
        const mu = axis[x] * lx - axis[y] * ly + depth[i] * lz;
        incidence[i] = mu;
        const flux = curveValue(curve,mu);
        // 微地形可接到晨昏线附近的少量光，行星本体仍遮挡低于地平线的恒星。
        scale[i] = smooth((mu + angularSin + .034) / (angularSin + .064));
        if (material.gas) {
          const diffuse = flux * exposure;
          litGas[i] = sky + Math.sqrt(diffuse / (1 + .25*diffuse));
          // 晨昏圈的散射沿受照一侧变亮。逆光时只留下薄弧，夜半球不发光。
          atmosphere[i] = (1-depth[i])**5 * Math.sqrt(Math.min(1,diffuse*2.6));
        } else {
          lightE[i] = view.front[i] * eastLight - view.east[i] * frontLight;
          lightN[i] = (northLight - view.latitude[i] * mu) / Math.sqrt(Math.max(.00001, 1 - view.latitude[i] ** 2));
        }
      }
    }
  }

  function draw(angle, color, lz, radians, exposure, angularSin) {
    const curve = sunlightCurve(angularSin);
    const { width, tone, deposits, normalE, normalN, gas } = material;
    const mask = width - 1;
    const turnStep = Math.round((radians % tau) * width * 16 / tau) / 16;
    const colorKey = color[0] * 65536 + color[1] * 256 + color[2];
    const changedLight = angle !== lastAngle || lz !== lastDepth || exposure !== lastExposure || angularSin !== lastAngularSin;
    if (!changedLight && turnStep === lastTurn && colorKey === lastColor) return canvas;
    if (changedLight) light(angle, lz, exposure, angularSin);
    const frost = seed % 5 === 1;
    const base = color.map((c, k) => gas ? 143 + .44 * c : 133 + .40 * c - (frost ? 0 : k * 6));
    const mineral = gas ? [-.06, -.16, -.24] : [.016, -.014, -.043];
    const buffer = frame.data;
    for (let i = 0; i < count; i++) {
      if (!coverage[i]) continue;
      const u = view.longitude[i] - turnStep;
      const floor = Math.floor(u), mix = u - floor, offset = floor & mask;
      const a = view.row[i] + offset, b = view.row[i] + ((offset + 1) & mask);
      const c = a + width, d = b + width;
      const fy = view.rowMix[i], wA = (1 - mix) * (1 - fy), wB = mix * (1 - fy), wC = (1 - mix) * fy, wD = mix * fy;
      const albedo = tone[a] * wA + tone[b] * wB + tone[c] * wC + tone[d] * wD;
      const deposit = deposits[a] * wA + deposits[b] * wB + deposits[c] * wC + deposits[d] * wD;
      let radiance = litGas[i];
      if (!gas) {
        const e = normalE[a] * wA + normalE[b] * wB + normalE[c] * wC + normalE[d] * wD;
        const n = normalN[a] * wA + normalN[b] * wB + normalN[c] * wC + normalN[d] * wD;
        const local = (incidence[i] - e * lightE[i] - n * lightN[i]) / Math.sqrt(1 + e * e + n * n);
        const mu = curveValue(curve,local);
        // 粗糙岩屑混合漫反射与回向散射，迎光高地和陨坑壁保留起伏。
        const bounce = .82 * mu + .18 * mu / Math.max(.13,mu+depth[i]);
        const diffuse = Math.max(0,bounce) * scale[i] * exposure;
        radiance = sky + Math.sqrt(diffuse / (1 + .25*diffuse));
      }
      const value = albedo * radiance, edge = atmosphere[i], o = i * 4;
      buffer[o] = base[0] * value * (1 + mineral[0] * deposit) + edge * 21 + sky * 2;
      buffer[o + 1] = base[1] * value * (1 + mineral[1] * deposit) + edge * 32 + sky * 3;
      buffer[o + 2] = base[2] * value * (1 + mineral[2] * deposit) + edge * 43 + sky * 4;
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

// lightDepth 是“星球到光源”与“星球到观察者”之间的方向余弦；
// irradiance 为线性相对辐照度，starAngularSin 为光源半径与星心间距之比。
export function createPlanetSurface(seed, lightAngle, color, lightDepth = .31, resolution = 224, rotationRadians, irradiance = 1, starAngularSin = 0) {
  const size = resolution <= 64 ? 64 : resolution <= 128 ? 128 : 224;
  const key = seed + '/' + size;
  let renderer = materialCache.get(key);
  if (!renderer) {
    renderer = makeRenderer(seed, size);
    if (materialCache.size >= 12) materialCache.delete(materialCache.keys().next().value);
  } else {
    materialCache.delete(key);
  }
  materialCache.set(key, renderer);
  const exposure = Math.round(Math.max(0,Math.min(4,irradiance))*128)/128;
  const angularSin = Math.round(Math.max(0,Math.min(.95,starAngularSin))*64)/64;
  const canvas = renderer(lightAngle, color, Math.max(-1, Math.min(1, lightDepth)), rotationRadians ?? 0, exposure, angularSin);
  if (rotationRadians !== undefined) return canvas;
  // 旧调用方按照明角缓存快照。显式传入自转角时返回可复用的动态画布。
  const snapshot = document.createElement('canvas');
  snapshot.width = snapshot.height = size;
  snapshot.getContext('2d').drawImage(canvas, 0, 0);
  return snapshot;
}
