// 单一最拟真动态恒星渲染器：
// 融合真实太阳光球（黑子/米粒组织）+ 实时流动等离子对流 + 动态拱形日珥 + 放射状丝缕日冕 + 壮丽多层广域光晕。
const turn = Math.PI * 2;

function seeded(seed) {
  let value = seed >>> 0;
  return () => {
    value = (Math.imul(value, 1664525) + 1013904223) >>> 0;
    return value / 4294967296;
  };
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

function majesticHalo(context, time = 0, seed = 0) {
  // 柔和、通透、无硬边的三层暖金光晕（外延至 15.5R），与动态日冕/日珥同色系丝滑过渡，不刺眼不染黄全屏
  const pulse = 1 + 0.022 * Math.sin(time * 0.62 + (seed % 17));
  const pulse2 = 1 + 0.016 * Math.cos(time * 0.88 + (seed % 11));
  context.save();
  context.globalCompositeOperation = 'lighter';

  // 1. 外层广域柔暖星际散射长尾（0.88R -> 15.5R，全程丝滑衰减）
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

  // 2. 中层温润香槟金广域光晕（0.94R -> 6.8R）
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

  // 3. 内层柔和日冕光雾（0.97R -> 3.0R，与日缘色球/日珥同色系无缝融合）
  const coronaOuter = 3.0 * (1 + 0.014 * Math.sin(time * 1.1));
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

// 最拟真统一恒星着色器：
// - 画幅外延至 2.25R，同时承载光球表面、色球耀斑、动态拱形日珥（Prominences）与动态丝缕日冕（Coronal Streamers）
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

    // 实时 3D 等离子体沸腾米粒组织与磁活动丝（随时间缓缓涌动）
    float flow1 = fbm3(p * 6.5 + vec3(time * 0.08, -time * 0.05, time * 0.06));
    float flow2 = fbm3(p * 14.5 - vec3(time * 0.11, time * 0.07, -time * 0.09) + flow1 * 1.4);
    float granulation = (flow1 * 0.55 + flow2 * 0.45);
    float plasmaFilaments = smoothstep(0.56, 0.86, flow2) * (0.45 + 0.55 * chromo.r);

    // 提取真实光球亮度（含太阳黑子细节）与色球活耀度
    float photoLum = dot(photo, vec3(0.32, 0.54, 0.14));
    float sunspotMask = smoothstep(0.42, 0.78, photoLum);
    float flareActivity = smoothstep(0.35, 0.88, chromo.r * 0.75 + chromo.g * 0.25);

    // 物理临边昏暗（中心柔暖白金 -> 中圈温润琥珀金 -> 日缘柔和暖杏金，与外围光晕无缝衔接）
    float limb = pow(max(0.001, mu), 0.56);
    vec3 coreTint = vec3(1.00, 0.98, 0.90);
    vec3 midTint  = vec3(1.00, 0.85, 0.54);
    vec3 edgeTint = vec3(0.98, 0.60, 0.28);
    vec3 thermal = mix(edgeTint, mix(midTint, coreTint, smoothstep(0.24, 0.92, limb)), smoothstep(0.0, 0.72, limb));

    float surfaceEnergy = (0.78 + 0.30 * granulation) * (0.50 + 0.50 * sunspotMask);
    discColor = thermal * surfaceEnergy * exposure * (0.76 + 0.34 * limb);

    // 融入柔和色球耀斑脉络与亮热等离子脊
    discColor += vec3(1.00, 0.76, 0.38) * flareActivity * (0.16 + 0.22 * (1. - limb));
    discColor += vec3(1.00, 0.95, 0.80) * plasmaFilaments * 0.14 * (0.4 + 0.6 * limb);

    // 日缘轻柔暖金内光过渡边，避免生硬深红描边
    float chromoRim = pow(1. - mu, 3.2);
    discColor += vec3(1.00, 0.68, 0.34) * chromoRim * (0.24 + 0.22 * flow1);
    discColor = min(vec3(1.04), discColor);
  }

  // ===== 2. 动态日珥（Prominences / Plasma Arches）与丝缕状动态日冕（Coronal Streamers） =====
  // 色调严格与光晕的柔暖金 / 香槟琥珀色系对齐，自然融于日冕之中，绝不生硬突兀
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

  // 多组轻盈动态拱形日珥（柔和暖杏金 -> 亮象牙金，丝滑融于日冕光晕）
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

  // 贴近日缘的细腻金辉色球微焰（Spicules）
  float spiculeNoise = fbm2(vec2(cos(theta) * 9.0, sin(theta) * 9.0) + vec2(time * 0.24, -time * 0.20));
  float spiculeHeight = 0.024 + 0.055 * spiculeNoise;
  float spicules = exp(-height / spiculeHeight) * smoothstep(0.30, 0.84, spiculeNoise) * 0.48;

  float totalProm = clamp(promAccum * 0.82 + spicules, 0., 1.05) * smoothstep(1.56, 1.005, r);
  vec3 promColor = mix(vec3(0.99, 0.66, 0.32), vec3(1.00, 0.88, 0.62), clamp(totalProm * 0.8 + exp(-height * 4.5) * 0.35, 0., 1.));

  vec3 outerEmission = coronaColor * coronaIntensity * 0.62 + promColor * totalProm * 0.66;
  float outerAlpha = clamp(coronaIntensity * 0.56 + totalProm * 0.60, 0., 0.92);

  // 光球与外层日冕/日珥平滑混合（边缘柔和过渡无接缝）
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

// 软件降级（无 WebGL 环境时仍呈现温暖炽热球体与自转）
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
  let x = view?.x || 0, y = view?.y || 0, z = view?.z ?? 1;
  const distance = Math.hypot(x, y, z);
  if (distance > 0) { x /= distance; y /= distance; z /= distance; } else { z = 1; }
  const yaw = view?.yaw ?? Math.atan2(x, z);
  const horizontalX = Math.cos(yaw), horizontalZ = -Math.sin(yaw);
  const offset = horizontalX * x + horizontalZ * z;
  let rx = horizontalX - x * offset, ry = -y * offset, rz = horizontalZ - z * offset;
  let length = Math.hypot(rx, ry, rz);
  if (length < 1e-5) { rx = 0; ry = z; rz = -y; length = Math.hypot(ry, rz) || 1; }
  rx /= length; ry /= length; rz /= length;
  const basis = new Float32Array([rx, ry, rz, y * rz - z * ry, z * rx - x * rz, x * ry - y * rx, x, y, z]);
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

  return function draw(context, radius, seed, timeSeconds, view) {
    if (!(radius > 0)) return;
    const time = Number.isFinite(timeSeconds) ? timeSeconds : 0;
    let star = cache.get(seed);
    if (!star) {
      const random = seeded(seed);
      star = { roll: (random() - .5) * 1.45 };
      if (cache.size >= 4) cache.delete(cache.keys().next().value);
      cache.set(seed, star);
    }
    const basis = viewingBasis(view, time * 0.011, star.roll);
    context.save();
    context.scale(radius, radius);

    const angularRadius = view?.frameFraction ?? .09;
    const exposure = 1.04 - .16 * Math.min(1, Math.max(0, (angularRadius - .08) / .22));

    // 先铺设壮丽多层光学星辉光晕，再在其上渲染动态日冕、日珥与炽热光球
    majesticHalo(context, time, seed);

    if (photosphere.complete && photosphere.naturalWidth) {
      if (radius >= 12 && hardware === undefined) hardware = gpuSurface();
      const plate = hardware?.(photosphere, chromosphere, basis, radius, exposure, time);
      if (plate) {
        context.drawImage(plate, -2.25, -2.25, 4.5, 4.5);
      } else {
        if (!software) software = cpuSurface(photosphere);
        context.drawImage(software(basis, radius, exposure), -1, -1, 2, 2);
      }
    } else {
      simplePhotosphere(context);
    }
    context.restore();
  };
}
