// 多光谱差分拟真动态恒星渲染器（6 大天体光谱类型）：
// - G_GOLD     G 型暖金主序星（太阳型：象牙白金 -> 温润琥珀金 -> 暖杏金日冕）
// - A_SAPPHIRE A 型蓝白亮星  （织女星型：冰晶纯白 -> 粉蓝星辉 -> 银蓝丝缕日冕）
// - K_AMBER    K 型琥珀巨星  （大角星型：奶油暖桃 -> 醇厚蜜珀 -> 柔橙杏金日冕）
// - B_AZURE    B 型湛蓝超巨星（参宿七型：霜白炽核 -> 苍穹蔚蓝 -> 湛蓝靛紫流线日冕）
// - M_CRIMSON  M 型绯红巨星  （参宿四型：柔粉暖白 -> 珊瑚暖橙 -> 绯铜柔晕与宏阔日珥）
// - F_IVORY    F 型珍珠白金星（南河三型：莹白珍珠 -> 淡香槟银 -> 柔银金广域星辉）
// 所有光谱类型的光球边缘、日冕、日珥与三层宽光晕均采用同色系柔光渐层，自然融合不刺眼。
const turn = Math.PI * 2;

export const STELLAR_SPECTRAL_CLASSES = Object.freeze([
  {
    code: 'G_GOLD',
    label: 'G 型暖金主序星',
    coreTint: [1.00, 0.98, 0.90],
    midTint: [1.00, 0.85, 0.54],
    edgeTint: [0.98, 0.60, 0.28],
    flareTint: [1.00, 0.78, 0.42],
    coronaInner: [1.00, 0.91, 0.70],
    coronaOuter: [0.99, 0.72, 0.38],
    promInner: [1.00, 0.88, 0.62],
    promOuter: [0.99, 0.66, 0.32],
    haloInner: [255, 232, 182],
    haloMid: [255, 206, 136],
    haloOuter: [232, 168, 108],
    haloFar: [164, 128, 118],
    lightRgb: [255, 218, 152],
    fogRgb: [255, 184, 102],
    granScale: 6.5,
    promScale: 1.0,
    coronaReach: 1.0,
    spinRate: 0.011,
  },
  {
    code: 'A_SAPPHIRE',
    label: 'A 型蓝白亮星',
    coreTint: [0.95, 0.98, 1.00],
    midTint: [0.68, 0.84, 0.99],
    edgeTint: [0.38, 0.60, 0.94],
    flareTint: [0.74, 0.88, 1.00],
    coronaInner: [0.80, 0.92, 1.00],
    coronaOuter: [0.46, 0.70, 0.98],
    promInner: [0.76, 0.90, 1.00],
    promOuter: [0.44, 0.68, 0.96],
    haloInner: [212, 234, 255],
    haloMid: [146, 194, 248],
    haloOuter: [104, 154, 230],
    haloFar: [92, 120, 194],
    lightRgb: [188, 222, 255],
    fogRgb: [126, 182, 248],
    granScale: 8.2,
    promScale: 0.86,
    coronaReach: 1.10,
    haloGain: 0.86,
    spinRate: 0.016,
  },
  {
    code: 'K_AMBER',
    label: 'K 型琥珀巨星',
    coreTint: [1.00, 0.94, 0.82],
    midTint: [1.00, 0.74, 0.42],
    edgeTint: [0.95, 0.48, 0.22],
    flareTint: [1.00, 0.68, 0.34],
    coronaInner: [1.00, 0.84, 0.58],
    coronaOuter: [0.97, 0.58, 0.28],
    promInner: [1.00, 0.80, 0.50],
    promOuter: [0.96, 0.52, 0.24],
    haloInner: [255, 220, 164],
    haloMid: [252, 180, 108],
    haloOuter: [226, 138, 86],
    haloFar: [164, 106, 98],
    lightRgb: [255, 194, 126],
    fogRgb: [248, 152, 86],
    granScale: 5.4,
    promScale: 1.12,
    coronaReach: 1.04,
    spinRate: 0.009,
  },
  {
    code: 'B_AZURE',
    label: 'B 型湛蓝超巨星',
    coreTint: [0.92, 0.97, 1.00],
    midTint: [0.58, 0.82, 1.00],
    edgeTint: [0.34, 0.54, 0.96],
    flareTint: [0.66, 0.86, 1.00],
    coronaInner: [0.76, 0.91, 1.00],
    coronaOuter: [0.42, 0.64, 0.98],
    promInner: [0.72, 0.88, 1.00],
    promOuter: [0.40, 0.60, 0.96],
    haloInner: [204, 232, 255],
    haloMid: [126, 184, 255],
    haloOuter: [86, 134, 236],
    haloFar: [92, 104, 198],
    lightRgb: [164, 210, 255],
    fogRgb: [104, 164, 252],
    granScale: 9.0,
    promScale: 1.08,
    coronaReach: 1.18,
    spinRate: 0.019,
  },
  {
    code: 'M_CRIMSON',
    label: 'M 型绯红巨星',
    coreTint: [1.00, 0.90, 0.80],
    midTint: [0.98, 0.62, 0.42],
    edgeTint: [0.86, 0.36, 0.24],
    flareTint: [0.99, 0.58, 0.38],
    coronaInner: [1.00, 0.76, 0.58],
    coronaOuter: [0.92, 0.46, 0.32],
    promInner: [1.00, 0.72, 0.52],
    promOuter: [0.90, 0.42, 0.28],
    haloInner: [255, 204, 166],
    haloMid: [242, 146, 106],
    haloOuter: [204, 106, 92],
    haloFar: [148, 88, 106],
    lightRgb: [252, 174, 134],
    fogRgb: [236, 126, 96],
    granScale: 4.4,
    promScale: 1.24,
    coronaReach: 1.08,
    spinRate: 0.008,
  },
  {
    code: 'F_IVORY',
    label: 'F 型珍珠白金星',
    coreTint: [0.98, 0.96, 0.90],
    midTint: [0.88, 0.82, 0.70],
    edgeTint: [0.64, 0.56, 0.48],
    flareTint: [0.94, 0.88, 0.74],
    coronaInner: [0.94, 0.90, 0.80],
    coronaOuter: [0.74, 0.68, 0.62],
    promInner: [0.92, 0.86, 0.74],
    promOuter: [0.72, 0.64, 0.56],
    haloInner: [236, 226, 204],
    haloMid: [204, 190, 164],
    haloOuter: [164, 154, 146],
    haloFar: [126, 132, 162],
    lightRgb: [238, 228, 208],
    fogRgb: [206, 194, 174],
    granScale: 7.4,
    promScale: 0.92,
    coronaReach: 1.04,
    haloGain: 0.78,
    spinRate: 0.013,
  },
]);

export function getStarSpectralProfile(seed) {
  const s = seed >>> 0;
  const idx = (s + ((s >>> 9) & 7)) % STELLAR_SPECTRAL_CLASSES.length;
  return STELLAR_SPECTRAL_CLASSES[idx];
}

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

function rgba(rgb, a) {
  return `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${a})`;
}

function mixRgb(a, b, t) {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
  ];
}

function majesticHalo(context, time = 0, seed = 0, profile = STELLAR_SPECTRAL_CLASSES[0]) {
  // 按恒星光谱类型定制柔和、通透、无硬边的三层宽光晕（外延至 15.5R），与同光谱日冕/日珥丝滑衔接
  const pulse = 1 + 0.022 * Math.sin(time * 0.62 + (seed % 17));
  const pulse2 = 1 + 0.016 * Math.cos(time * 0.88 + (seed % 11));
  const { haloInner, haloMid, haloOuter, haloFar } = profile;
  const g = profile.haloGain ?? 1;
  const cMid1 = mixRgb(haloInner, haloMid, 0.55);
  const cMid2 = mixRgb(haloMid, haloOuter, 0.55);
  const cFar1 = mixRgb(haloOuter, haloFar, 0.58);
  const cDeep = mixRgb(haloFar, [92, 102, 146], 0.55);

  context.save();
  context.globalCompositeOperation = 'lighter';

  // 1. 外层广域柔光星际散射长尾（0.88R -> 15.5R）
  const epicOuter = 15.5 * pulse * profile.coronaReach;
  const epicGlow = context.createRadialGradient(0, 0, 0.88, 0, 0, epicOuter);
  epicGlow.addColorStop(0.00, rgba(haloInner, 0.27 * g));
  epicGlow.addColorStop(0.09, rgba(cMid1, 0.20 * g));
  epicGlow.addColorStop(0.20, rgba(haloMid, 0.13 * g));
  epicGlow.addColorStop(0.34, rgba(haloOuter, 0.072 * g));
  epicGlow.addColorStop(0.50, rgba(cFar1, 0.035 * g));
  epicGlow.addColorStop(0.68, rgba(haloFar, 0.015 * g));
  epicGlow.addColorStop(0.84, rgba(cDeep, 0.005 * g));
  epicGlow.addColorStop(1.00, rgba(cDeep, 0));
  context.fillStyle = epicGlow;
  context.fillRect(-epicOuter, -epicOuter, epicOuter * 2, epicOuter * 2);

  // 2. 中层温润广域光晕（0.94R -> 6.8R）
  const midWideOuter = 6.8 * pulse2;
  const midWideGlow = context.createRadialGradient(0, 0, 0.94, 0, 0, midWideOuter);
  midWideGlow.addColorStop(0.00, rgba(haloInner, 0.31 * g));
  midWideGlow.addColorStop(0.14, rgba(haloMid, 0.21 * g));
  midWideGlow.addColorStop(0.32, rgba(cMid2, 0.115 * g));
  midWideGlow.addColorStop(0.54, rgba(haloOuter, 0.048 * g));
  midWideGlow.addColorStop(0.78, rgba(haloFar, 0.015 * g));
  midWideGlow.addColorStop(1.00, rgba(haloFar, 0));
  context.fillStyle = midWideGlow;
  context.fillRect(-midWideOuter, -midWideOuter, midWideOuter * 2, midWideOuter * 2);

  // 3. 内层柔和日冕光雾（0.97R -> 3.0R，与日缘色球/日珥同色系无缝融合）
  const coronaOuter = 3.0 * (1 + 0.014 * Math.sin(time * 1.1));
  const coronaGlow = context.createRadialGradient(0, 0, 0.97, 0, 0, coronaOuter);
  coronaGlow.addColorStop(0.00, rgba(haloInner, 0.33 * g));
  coronaGlow.addColorStop(0.18, rgba(cMid1, 0.21 * g));
  coronaGlow.addColorStop(0.42, rgba(haloMid, 0.10 * g));
  coronaGlow.addColorStop(0.72, rgba(haloOuter, 0.030 * g));
  coronaGlow.addColorStop(1.00, rgba(haloOuter, 0));
  context.fillStyle = coronaGlow;
  context.fillRect(-coronaOuter, -coronaOuter, coronaOuter * 2, coronaOuter * 2);

  context.restore();
}

function simplePhotosphere(context, profile = STELLAR_SPECTRAL_CLASSES[0]) {
  const glow = context.createRadialGradient(0, 0, 0, 0, 0, 1);
  const toCss = (v) => `rgb(${Math.round(v[0] * 255)},${Math.round(v[1] * 255)},${Math.round(v[2] * 255)})`;
  glow.addColorStop(0, toCss(profile.coreTint));
  glow.addColorStop(0.62, toCss(profile.midTint));
  glow.addColorStop(0.92, toCss(profile.edgeTint));
  glow.addColorStop(1, toCss(profile.coronaOuter));
  circle(context, 1);
  context.fillStyle = glow;
  context.fill();
}

// 多光谱差分拟真恒星着色器：
// - 通过光谱 uniform 精准驱动光球热色阶、沸腾米粒尺度、色球耀斑、动态拱形日珥与丝缕日冕
const realisticStarFragment = `
precision highp float;
varying vec2 position;
uniform mat3 toBody;
uniform sampler2D photoTex;
uniform sampler2D coronaTex;
uniform float pixel, exposure, time, hasCoronaTex, granScale, promScale;
uniform vec3 uCoreTint, uMidTint, uEdgeTint, uFlareTint, uCoronaInner, uCoronaOuter, uPromInner, uPromOuter;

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

    // 实时 3D 等离子体沸腾米粒组织与磁活动丝（尺度随光谱类型差分：红巨星宽厚沸腾，蓝超巨星细腻疾流）
    float flow1 = fbm3(p * granScale + vec3(time * 0.08, -time * 0.05, time * 0.06));
    float flow2 = fbm3(p * (granScale * 2.2) - vec3(time * 0.11, time * 0.07, -time * 0.09) + flow1 * 1.4);
    float granulation = (flow1 * 0.55 + flow2 * 0.45);
    float plasmaFilaments = smoothstep(0.56, 0.86, flow2) * (0.45 + 0.55 * chromo.r);

    // 提取真实光球亮度（含黑子细节）与色球活耀度
    float photoLum = dot(photo, vec3(0.32, 0.54, 0.14));
    float sunspotMask = smoothstep(0.42, 0.78, photoLum);
    float flareActivity = smoothstep(0.35, 0.88, chromo.r * 0.75 + chromo.g * 0.25);

    // 光谱物理临边昏暗（严格采用该光谱类型热色阶，与外围光晕无缝衔接）
    float limb = pow(max(0.001, mu), 0.56);
    vec3 thermal = mix(uEdgeTint, mix(uMidTint, uCoreTint, smoothstep(0.24, 0.92, limb)), smoothstep(0.0, 0.72, limb));

    float surfaceEnergy = (0.78 + 0.30 * granulation) * (0.50 + 0.50 * sunspotMask);
    discColor = thermal * surfaceEnergy * exposure * (0.76 + 0.34 * limb);

    // 融入柔和色球耀斑脉络与亮热等离子脊
    discColor += uFlareTint * flareActivity * (0.15 + 0.20 * (1. - limb));
    discColor += uCoreTint * plasmaFilaments * 0.13 * (0.4 + 0.6 * limb);

    // 日缘同光谱轻柔内光过渡边
    float chromoRim = pow(1. - mu, 3.2);
    discColor += mix(uEdgeTint, uCoronaInner, 0.45) * chromoRim * (0.24 + 0.22 * flow1);
    discColor = min(vec3(1.04), discColor);
  }

  // ===== 2. 同光谱动态日珥与丝缕状动态日冕 =====
  float height = max(0., r - 1.);
  float theta = atan(xy.y, xy.x);
  vec2 unitDir = xy / max(0.0001, r);

  vec2 rayCoord = vec2(cos(theta) * 2.8, sin(theta) * 2.8);
  float streamerNoise1 = fbm2(rayCoord * 1.45 + vec2(time * 0.09, -time * 0.06) + unitDir * height * 0.65);
  float streamerNoise2 = fbm2(rayCoord * 3.1 - vec2(time * 0.14, time * 0.08) + unitDir * height * 1.15);
  float rayStreaks = pow(clamp(streamerNoise1 * 0.62 + streamerNoise2 * 0.55, 0., 1.), 1.5);

  float coronaRadial = exp(-height * (2.85 - 1.05 * rayStreaks)) * smoothstep(2.24, 1.12, r);
  float coronaIntensity = (0.26 + 0.72 * rayStreaks) * coronaRadial;
  vec3 coronaColor = mix(uCoronaOuter, uCoronaInner, exp(-height * 2.2));

  // 多组轻盈动态拱形日珥（高度与活跃度按光谱类型差分）
  float promAccum = 0.;
  for (int k = 0; k < 5; k++) {
    float fk = float(k);
    float centerAng = fk * 1.256637 + 0.38 + sin(time * (0.045 + 0.012 * fk) + fk * 2.1) * 0.12;
    float dAng = atan(sin(theta - centerAng), cos(theta - centerAng));
    float span = 0.24 + 0.07 * sin(fk * 3.7);
    float archProfile = exp(-(dAng * dAng) / (span * span * 0.42));
    float archPeak = (0.12 + 0.09 * sin(time * (0.22 + 0.05 * fk) + fk * 1.9) * 0.5 + 0.08) * promScale * (0.65 + 0.55 * archProfile);
    float archBand = exp(-pow((height - archPeak * 0.58) / max(0.038, archPeak * 0.40), 2.0));
    float flareWisp = fbm2(vec2(dAng * 9.0 + fk * 3.1, height * 10. - time * (0.34 + 0.07 * fk)));
    float activity = 0.48 + 0.52 * sin(time * (0.18 + 0.06 * fk) + fk * 2.7);
    promAccum += archProfile * archBand * smoothstep(0.24, 0.84, flareWisp) * activity;
  }

  float spiculeNoise = fbm2(vec2(cos(theta) * 9.0, sin(theta) * 9.0) + vec2(time * 0.24, -time * 0.20));
  float spiculeHeight = (0.024 + 0.055 * spiculeNoise) * promScale;
  float spicules = exp(-height / spiculeHeight) * smoothstep(0.30, 0.84, spiculeNoise) * 0.48;

  float totalProm = clamp(promAccum * 0.82 + spicules, 0., 1.05) * smoothstep(1.58, 1.005, r);
  vec3 promColor = mix(uPromOuter, uPromInner, clamp(totalProm * 0.8 + exp(-height * 4.5) * 0.35, 0., 1.));

  vec3 outerEmission = coronaColor * coronaIntensity * 0.62 + promColor * totalProm * 0.64;
  float outerAlpha = clamp(coronaIntensity * 0.56 + totalProm * 0.58, 0., 0.92);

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
  for (const name of [
    'toBody', 'photoTex', 'coronaTex', 'pixel', 'exposure', 'time', 'hasCoronaTex',
    'granScale', 'promScale',
    'uCoreTint', 'uMidTint', 'uEdgeTint', 'uFlareTint',
    'uCoronaInner', 'uCoronaOuter', 'uPromInner', 'uPromOuter',
  ]) {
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

  return (photoImg, coronaImg, basis, radius, exposure, timeSeconds, profile) => {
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
    gl.uniform1f(uniforms.granScale, profile.granScale);
    gl.uniform1f(uniforms.promScale, profile.promScale);
    gl.uniform3fv(uniforms.uCoreTint, profile.coreTint);
    gl.uniform3fv(uniforms.uMidTint, profile.midTint);
    gl.uniform3fv(uniforms.uEdgeTint, profile.edgeTint);
    gl.uniform3fv(uniforms.uFlareTint, profile.flareTint);
    gl.uniform3fv(uniforms.uCoronaInner, profile.coronaInner);
    gl.uniform3fv(uniforms.uCoronaOuter, profile.coronaOuter);
    gl.uniform3fv(uniforms.uPromInner, profile.promInner);
    gl.uniform3fv(uniforms.uPromOuter, profile.promOuter);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return canvas;
  };
}

// 软件降级（无 WebGL 环境时按对应光谱色阶呈现）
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
  return (b, radius, exposure, profile) => {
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
    const { coreTint, edgeTint } = profile;
    for (let i = 0; i < size * size; i++) {
      const x = geometry[i * 3], y = geometry[i * 3 + 1], z = geometry[i * 3 + 2];
      if (z <= 0) continue;
      const px = b[0] * x + b[3] * y + b[6] * z;
      const py = b[1] * x + b[4] * y + b[7] * z;
      const pz = b[2] * x + b[5] * y + b[8] * z;
      const col = ((Math.atan2(px, pz) / turn + .5) * 1024 & 1023);
      const row = Math.min(511, Math.max(0, Math.floor((.5 - Math.asin(Math.max(-1, Math.min(1, py))) / Math.PI) * 512)));
      const sample = (row * 1024 + col) * 4;
      const lum = (pixels[sample] * 0.34 + pixels[sample + 1] * 0.52 + pixels[sample + 2] * 0.14);
      const limb = Math.pow(z, .55) * exposure;
      const out = i * 4;
      frame.data[out] = Math.min(255, lum * limb * (edgeTint[0] + (coreTint[0] - edgeTint[0]) * z));
      frame.data[out + 1] = Math.min(255, lum * limb * (edgeTint[1] + (coreTint[1] - edgeTint[1]) * z));
      frame.data[out + 2] = Math.min(255, lum * limb * (edgeTint[2] + (coreTint[2] - edgeTint[2]) * z));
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
    const profile = getStarSpectralProfile(seed);
    let star = cache.get(seed);
    if (!star) {
      const random = seeded(seed);
      star = { roll: (random() - .5) * 1.45 };
      if (cache.size >= 8) cache.delete(cache.keys().next().value);
      cache.set(seed, star);
    }
    const basis = viewingBasis(view, time * profile.spinRate, star.roll);
    context.save();
    context.scale(radius, radius);

    const angularRadius = view?.frameFraction ?? .09;
    const exposure = 1.04 - .16 * Math.min(1, Math.max(0, (angularRadius - .08) / .22));

    // 先铺设同光谱柔和多层广域星辉光晕，再在其上渲染动态日冕、日珥与炽热光球
    majesticHalo(context, time, seed, profile);

    if (photosphere.complete && photosphere.naturalWidth) {
      if (radius >= 12 && hardware === undefined) hardware = gpuSurface();
      const plate = hardware?.(photosphere, chromosphere, basis, radius, exposure, time, profile);
      if (plate) {
        context.drawImage(plate, -2.25, -2.25, 4.5, 4.5);
      } else {
        if (!software) software = cpuSurface(photosphere);
        context.drawImage(software(basis, radius, exposure, profile), -1, -1, 2, 2);
      }
    } else {
      simplePhotosphere(context, profile);
    }
    context.restore();
  };
}
