// 精细化深空天幕：保留原版清晰丰沛的银河星带 + 4倍频精细域扭曲深空星云 + 16,800 颗针尖级锐利星海 + 纤细视差微尘流
const regions = [
  { longitude: .342, roll: .33, elevation: .16, tint: [.79, .90, 1.08] },
  { longitude: .636, roll: -.20, elevation: -.08, tint: [.94, .98, .92] },
  { longitude: .418, roll: .19, elevation: .22, tint: [1.08, .91, .76] },
];
const regionsById = new Map([
  ['submap-tech', regions[0]],
  ['submap-science', regions[1]],
  ['submap-humanities', regions[2]],
]);

function regionFor(mapId) {
  if (regionsById.has(mapId)) return regionsById.get(mapId);
  let hash = 0;
  for (const char of mapId) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) >>> 0;
  return regions[hash % regions.length];
}

const quadVertex = `
attribute vec2 position;
varying vec2 screen;
void main() {
  screen = position;
  gl_Position = vec4(position, 0., 1.);
}`;

// 原版清晰银河可见度 + 精细化微距滤波去粗糙块感 + 精细暗尘纹理细节增强
const skyFragment = `
precision highp float;
varying vec2 screen;
uniform sampler2D panorama;
uniform vec2 lens;
uniform vec4 view;
uniform mat3 skyFrame;
uniform vec3 tint;
uniform float longitude;

float hash31(vec3 p) {
  p = fract(p * vec3(443.8975, 397.2973, 491.1871));
  p += dot(p, p.yxz + 19.19);
  return fract((p.x + p.y) * p.z);
}

float noise3(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  vec3 u = f * f * (3. - 2. * f);
  float n000 = hash31(i + vec3(0., 0., 0.));
  float n100 = hash31(i + vec3(1., 0., 0.));
  float n010 = hash31(i + vec3(0., 1., 0.));
  float n110 = hash31(i + vec3(1., 1., 0.));
  float n001 = hash31(i + vec3(0., 0., 1.));
  float n101 = hash31(i + vec3(1., 0., 1.));
  float n011 = hash31(i + vec3(0., 1., 1.));
  float n111 = hash31(i + vec3(1., 1., 1.));
  float nx00 = mix(n000, n100, u.x);
  float nx10 = mix(n010, n110, u.x);
  float nx01 = mix(n001, n101, u.x);
  float nx11 = mix(n011, n111, u.x);
  return mix(mix(nx00, nx10, u.y), mix(nx01, nx11, u.y), u.z);
}

void main() {
  vec3 local = normalize(vec3(screen * lens, -1.));
  float y = local.y * view.z - local.z * view.w;
  float z = local.y * view.w + local.z * view.z;
  vec3 ray = vec3(local.x * view.x + z * view.y, y, -local.x * view.y + z * view.x);
  vec3 sky = vec3(dot(ray, skyFrame[0]), dot(ray, skyFrame[1]), dot(ray, skyFrame[2]));
  vec2 uv = vec2(longitude + atan(sky.x, sky.z) / 6.28318531,
                 .5 - asin(clamp(sky.y, -1., 1.)) / 3.14159265);

  // 轻柔双线性抗锯齿 + 轻微锐化保留银河细微云气层次，同时去除低分辨颗粒粗糙感
  vec2 texel = vec2(0.00042, 0.00084);
  vec3 center = texture2D(panorama, uv).rgb;
  vec3 avg = (
    texture2D(panorama, uv + vec2(texel.x, 0.)).rgb +
    texture2D(panorama, uv - vec2(texel.x, 0.)).rgb +
    texture2D(panorama, uv + vec2(0., texel.y)).rgb +
    texture2D(panorama, uv - vec2(0., texel.y)).rgb
  ) * 0.25;
  vec3 observed = mix(center, avg, 0.38);

  // 程序化高频微尘细丝，让放大后的银河边缘丝滑精细而非模糊色块
  float fine1 = noise3(sky * 14.0);
  float fine2 = noise3(sky * 31.0 + fine1 * 1.1);
  float microDetail = 0.86 + 0.26 * (fine1 * 0.6 + fine2 * 0.4);

  vec3 radiance = pow(max(vec3(0.), observed), vec3(1.14)) * tint * microDetail;
  vec3 baseSpace = vec3(.009, .015, .028);
  vec3 color = baseSpace + radiance * .78 / (1. + .82 * radiance);
  gl_FragColor = vec4(color, 1.);
}`;

// 精细化深空星云层（4 倍频域扭曲 fBM，纤细星云气丝与暗尘层次，绝不粗糙糊块）
const nebulaVertex = `
attribute vec3 position;
attribute vec2 magnitude;
uniform vec3 eye;
uniform vec4 view;
uniform vec2 lens, phaseRotation;
uniform mat3 skyFrame;
uniform float pixelRatio, seconds, maxPointSize;
varying float hueSeed, seedVal, fogAlpha;
varying vec2 drift;

vec3 cameraSpace(vec3 v) {
  float z = v.x * view.y + v.z * view.x;
  return vec3(v.x * view.x - v.z * view.y, v.y * view.z + z * view.w, -v.y * view.w + z * view.z);
}

void main() {
  float slowAngle = seconds * (0.004 + 0.0025 * magnitude.x) * (magnitude.y > 0.5 ? 1. : -1.);
  float c = cos(slowAngle) * phaseRotation.x - sin(slowAngle) * phaseRotation.y;
  float s = sin(slowAngle) * phaseRotation.x + cos(slowAngle) * phaseRotation.y;
  vec3 swirled = vec3(c * position.x - s * position.z, position.y, s * position.x + c * position.z);
  vec3 at = cameraSpace(skyFrame * swirled - eye);
  float depth = -at.z;
  gl_Position = vec4(at.xy / lens, 0., depth);
  float baseSize = (240. + 260. * magnitude.x) * pixelRatio / max(0.72, pow(max(0.2, depth), 0.70));
  gl_PointSize = clamp(baseSize, 42. * pixelRatio, maxPointSize);
  float nearFade = smoothstep(0.26, 1.0, depth);
  float farFade = 1. - smoothstep(4.5, 6.5, depth);
  fogAlpha = (0.24 + 0.18 * magnitude.x) * nearFade * farFade;
  seedVal = magnitude.x * 37.3 + magnitude.y * 19.7;
  hueSeed = magnitude.y;
  drift = vec2(seconds * (0.011 + 0.007 * magnitude.x), -seconds * 0.008);
}`;

const nebulaFragment = `
precision highp float;
uniform vec3 tint;
varying float hueSeed, seedVal, fogAlpha;
varying vec2 drift;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3. - 2. * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1., 0.));
  float c = hash21(i + vec2(0., 1.));
  float d = hash21(i + vec2(1., 1.));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float fbm(vec2 p) {
  float v = 0.;
  float amp = 0.52;
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 4; i++) {
    v += amp * vnoise(p);
    p = rot * p * 2.08 + vec2(1.7, 9.2);
    amp *= 0.5;
  }
  return v;
}

void main() {
  vec2 p = gl_PointCoord * 2. - 1.;
  float r2 = dot(p, p);
  if (r2 >= 1.) discard;
  float radial = pow(1. - r2, 2.0);

  // 4 倍频精细星云气丝 + 高频暗尘裂隙
  vec2 q = p * 2.75 + vec2(seedVal, seedVal * 0.63) + drift;
  float w1 = fbm(q);
  float w2 = fbm(q * 1.45 + vec2(w1 * 1.65 - 0.7, w1 * 1.35 - 0.5));
  float filaments = smoothstep(0.24, 0.86, w2);
  float fineVeins = smoothstep(0.56, 0.92, w2) * 0.55;
  float density = radial * (0.18 + 0.92 * filaments);

  vec3 indigo = vec3(0.11, 0.25, 0.58);
  vec3 violet = vec3(0.32, 0.16, 0.54);
  vec3 teal   = vec3(0.09, 0.36, 0.50);
  vec3 amber  = vec3(0.48, 0.30, 0.18);

  vec3 baseCol = hueSeed < 0.38
    ? mix(indigo, violet, hueSeed / 0.38)
    : hueSeed < 0.76
      ? mix(violet, teal, (hueSeed - 0.38) / 0.38)
      : mix(teal, amber, (hueSeed - 0.76) / 0.24);

  vec3 color = (baseCol * (0.65 + 0.65 * filaments) + vec3(0.10, 0.14, 0.22) * fineVeins) * tint;
  gl_FragColor = vec4(color, density * fogAlpha);
}`;

// 极锐利针尖级深空星海（16,800 颗按真实星等幂律与黑体光谱分布）
const starVertex = `
attribute vec3 position;
attribute vec2 magnitude;
uniform vec3 eye;
uniform vec4 view;
uniform vec2 lens;
uniform float pixelRatio, seconds, phase;
varying float light, warmth, sharpClass;
void main() {
  vec3 d = position - eye;
  float x = d.x * view.x - d.z * view.y;
  float z = d.x * view.y + d.z * view.x;
  float y = d.y * view.z + z * view.w;
  float depth = d.y * view.w - z * view.z;
  gl_Position = vec4(x / lens.x, y / lens.y, 0., depth);
  float bright = pow(magnitude.x, 15.);
  gl_PointSize = clamp((0.85 + 1.15 * pow(magnitude.x, 4.) + 4.4 * bright) * pixelRatio, 0.9, 7.5 * pixelRatio);
  light = (0.15 + 0.80 * pow(magnitude.x, 3.5)) * smoothstep(0.04, 0.30, depth);
  float variable = smoothstep(0.80, 0.97, magnitude.y);
  light *= 1. + 0.16 * variable * sin(phase + 43. * magnitude.x + seconds * (0.52 + magnitude.x));
  warmth = magnitude.y;
  sharpClass = bright;
}`;

const starFragment = `
precision mediump float;
varying float light, warmth, sharpClass;
void main() {
  vec2 p = gl_PointCoord * 2. - 1.;
  float r = dot(p, p);
  if (r >= 1.) discard;
  float core = exp(-r * 21.);
  float halo = (0.14 + 0.22 * sharpClass) * exp(-r * 4.5);
  float flux = core + halo;
  vec3 blueStar = vec3(0.66, 0.80, 1.00);
  vec3 whiteStar = vec3(0.95, 0.97, 1.00);
  vec3 goldStar = vec3(1.00, 0.86, 0.66);
  vec3 color = warmth < 0.55
    ? mix(blueStar, whiteStar, warmth / 0.55)
    : mix(whiteStar, goldStar, (warmth - 0.55) / 0.45);
  gl_FragColor = vec4(color, clamp(flux * light, 0., 1.));
}`;

// 纤细清透的中景星际微尘流
const dustVertex = `
attribute vec3 position;
attribute vec2 magnitude;
uniform vec3 eye;
uniform vec4 view;
uniform vec2 lens, phaseRotation;
uniform mat3 skyFrame;
uniform float pixelRatio, seconds;
varying vec2 streak;
varying float opacity, grain;

vec3 cameraSpace(vec3 v) {
  float z = v.x * view.y + v.z * view.x;
  return vec3(v.x * view.x - v.z * view.y, v.y * view.z + z * view.w, -v.y * view.w + z * view.z);
}

void main() {
  float progress = fract(magnitude.x + seconds * (.035 + .022 * magnitude.y));
  float angle = (progress - .5) * .60;
  float c = cos(angle) * phaseRotation.x - sin(angle) * phaseRotation.y;
  float s = sin(angle) * phaseRotation.x + cos(angle) * phaseRotation.y;
  vec3 path = vec3(c * position.x - s * position.z, position.y, s * position.x + c * position.z);
  vec3 tangent = vec3(-path.z, length(path.xz) * .13 * cos(path.x * 3.1), path.x);
  path.y += length(path.xz) * .035 * sin(path.x * 3.1);
  vec3 at = cameraSpace(skyFrame * path - eye);
  vec3 speed = cameraSpace(skyFrame * tangent);
  float depth = -at.z;
  gl_Position = vec4(at.xy / lens, 0., depth);
  vec2 projected = speed.xy * depth + at.xy * speed.z;
  streak = normalize(vec2(projected.x, -projected.y) + vec2(.00001, 0.));
  grain = magnitude.y;
  gl_PointSize = pixelRatio * clamp((1.5 + 2.1 * grain) / sqrt(max(.45, depth)), 1.2, 5.2);
  float fade = smoothstep(.0, .18, progress) * (1. - smoothstep(.75, 1., progress));
  opacity = (.17 + .24 * grain) * fade * smoothstep(.2, .65, depth);
}`;

const dustFragment = `
precision mediump float;
uniform vec3 tint;
varying vec2 streak;
varying float opacity, grain;
void main() {
  vec2 p = gl_PointCoord * 2. - 1.;
  float along = dot(p, streak);
  float across = dot(p, vec2(-streak.y, streak.x));
  float shape = exp(-along * along * 5.2 - across * across * 16.0);
  vec3 color = mix(vec3(.60, .68, .82), vec3(.94, .87, .72), grain) * tint;
  gl_FragColor = vec4(color, opacity * shape);
}`;

function program(gl, vertex, fragment, uniforms) {
  const compiled = [];
  const id = gl.createProgram();
  try {
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
      const shader = gl.createShader(type);
      compiled.push(shader);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
      gl.attachShader(id, shader);
    }
    gl.bindAttribLocation(id, 0, 'position');
    gl.bindAttribLocation(id, 1, 'magnitude');
    gl.linkProgram(id);
    if (!gl.getProgramParameter(id, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(id));
    return { id, ...Object.fromEntries(uniforms.map(k => [k, gl.getUniformLocation(id, k)])) };
  } catch (err) {
    gl.deleteProgram(id);
    throw err;
  } finally {
    compiled.forEach(shader => gl.deleteShader(shader));
  }
}

export function createDeepSky(canvas) {
  if (!canvas) return null;
  const gl = canvas.getContext('webgl', {
    alpha: false, antialias: false, depth: false, powerPreference: 'high-performance',
  });
  if (!gl) return null;

  let sky, nebula, stars, dust, corners, nebulaParticles, particles, dustParticles, panorama;
  let dirty = true;
  let lastView = [];
  let lastMove = -Infinity;
  let motionScale = 1;
  let smoothFrame = 16;
  let lastScaleChange = 0;
  let lastRatio = 0;
  let lastTick = -1;
  let lastRegionId;
  let regionPhase = 0;
  const nebulaCount = 68;
  const distantCount = 16000;
  const nearCount = 800;
  const streamCount = 240;
  const grainsPerStream = 7;

  function buffer(data) {
    const id = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, id);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
    return id;
  }

  async function loadPanorama(texture) {
    const res = await fetch(new URL('./assets/milky-way.webp', import.meta.url));
    if (!res.ok) throw Error(String(res.status));
    const blob = await res.blob();
    if (texture !== panorama || gl.isContextLost()) return;
    // 在常规分辨率屏幕使用 2048x1024 避免 4K 纹理首帧上传阻塞半秒，4K 屏仍保留 4096
    const viewportPx = Math.max(innerWidth || 1280, innerHeight || 720) * Math.min(devicePixelRatio || 1, 2);
    const desired = viewportPx > 2600 ? 4096 : 2048;
    const limit = Math.min(desired, gl.getParameter(gl.MAX_TEXTURE_SIZE));
    const bitmap = await createImageBitmap(blob, limit < 4096
      ? { resizeWidth: limit, resizeHeight: limit / 2, resizeQuality: 'high' }
      : {});
    try {
      if (texture !== panorama || gl.isContextLost()) return;
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, bitmap);
      gl.generateMipmap(gl.TEXTURE_2D);
      dirty = true;
    } finally {
      bitmap.close();
    }
  }

  function setup() {
    sky = program(gl, quadVertex, skyFragment, ['view', 'lens', 'tint', 'skyFrame', 'panorama', 'longitude']);
    nebula = program(gl, nebulaVertex, nebulaFragment,
      ['view', 'lens', 'eye', 'phaseRotation', 'skyFrame', 'pixelRatio', 'seconds', 'maxPointSize', 'tint']);
    stars = program(gl, starVertex, starFragment, ['view', 'lens', 'eye', 'pixelRatio', 'seconds', 'phase']);
    dust = program(gl, dustVertex, dustFragment,
      ['view', 'lens', 'eye', 'phaseRotation', 'skyFrame', 'pixelRatio', 'seconds', 'tint']);
    corners = buffer([-1, -1, 1, -1, -1, 1, 1, 1]);

    const cloud = [];
    let seed = 45121;
    const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);

    const nebulae = [];
    for (let i = 0; i < nebulaCount; i++) {
      const theta = random() * Math.PI * 2;
      const inBand = i < Math.floor(nebulaCount * 0.68);
      const phi = inBand ? (random() - 0.5) * 0.58 : Math.asin(2 * random() - 1) * 0.78;
      const r = 1.3 + random() * 2.3;
      const horiz = r * Math.cos(phi);
      nebulae.push(horiz * Math.sin(theta), r * Math.sin(phi), horiz * Math.cos(theta), random(), random());
    }
    nebulaParticles = buffer(nebulae);

    for (let i = 0; i < distantCount + nearCount; i++) {
      const angle = random() * Math.PI * 2;
      let y;
      if (i < distantCount && i % 5 < 2) {
        const g = (random() + random() + random() - 1.5) * 0.34;
        y = Math.max(-0.98, Math.min(0.98, g));
      } else {
        y = random() * 2 - 1;
      }
      const horizontal = Math.sqrt(1 - y * y);
      const radius = i < distantCount ? 1 : 1.35 + random() * 2.6;
      cloud.push(radius * horizontal * Math.cos(angle), radius * y,
        radius * horizontal * Math.sin(angle), random(), random());
    }
    particles = buffer(cloud);

    const streams = [];
    for (let i = 0; i < streamCount; i++) {
      const heading = random() * Math.PI * 2;
      const latitude = i % 2 ? Math.asin(2 * random() - 1) : (random() - .5) * .52;
      const range = 1.1 + random() * 2.8;
      for (let j = 0; j < grainsPerStream; j++) {
        const theta = heading + (random() - .5) * .34;
        const phi = latitude + (random() - .5) * .11;
        const r = range * (.94 + .12 * random());
        const radius = r * Math.cos(phi);
        streams.push(radius * Math.sin(theta), r * Math.sin(phi), radius * Math.cos(theta), random(), random());
      }
    }
    dustParticles = buffer(streams);

    panorama = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, panorama);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, 1, 1, 0, gl.RGB, gl.UNSIGNED_BYTE, new Uint8Array(3));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.generateMipmap(gl.TEXTURE_2D);
    panoramaReady = loadPanorama(panorama).catch(err => console.warn('银河天幕加载失败', err));
    dirty = true;
  }

  let panoramaReady = Promise.resolve();
  try { setup(); } catch (err) { console.warn('天幕使用二维备用渲染', err); return null; }
  canvas.addEventListener('webglcontextlost', event => {
    event.preventDefault();
    canvas.hidden = true;
  });
  canvas.addEventListener('webglcontextrestored', () => {
    try { setup(); } catch (err) { console.warn('天幕恢复失败', err); sky = null; }
  });

  return {
    whenReady(timeoutMs = 2500) {
      return Promise.race([
        panoramaReady,
        new Promise((resolve) => setTimeout(resolve, timeoutMs)),
      ]);
    },
    draw(camera, origin, distance, w, h, focal, mapId, timeSeconds = 0) {
      if (!sky || gl.isContextLost()) return false;
      canvas.hidden = false;
      const pose = [camera.x, camera.y, camera.z, camera.yaw, camera.pitch,
        origin.x, origin.y, origin.z, distance, w, h, focal, mapId];
      const compact = w < 650;
      const cadence = compact ? 20 : 30;
      const tick = Math.floor(Math.max(0, timeSeconds) * cadence);
      const seconds = tick / cadence;
      const now = performance.now();
      const moved = !pose.every((value, i) => lastView[i] === value);
      if (moved) {
        const dt = now - lastMove;
        if (dt < 240) {
          smoothFrame = smoothFrame * .75 + dt * .25;
          if (now - lastScaleChange > 600) {
            motionScale = smoothFrame > 46 ? .82 : 1;
            lastScaleChange = now;
          }
        }
        lastMove = now;
      }
      const budget = Math.min(devicePixelRatio || 1, compact ? 1.5 : 2, 3200 / Math.max(w, h));
      const ratio = budget * (now - lastMove < 160 ? motionScale : 1);
      if (!dirty && !moved && ratio === lastRatio && tick === lastTick) return true;
      lastTick = tick;
      lastRatio = ratio;
      lastView = pose;
      dirty = false;

      const width = Math.max(1, Math.round(w * ratio));
      const height = Math.max(1, Math.round(h * ratio));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      gl.viewport(0, 0, width, height);
      function view(p) {
        gl.useProgram(p.id);
        gl.uniform4f(p.view, Math.cos(camera.yaw), Math.sin(camera.yaw), Math.cos(camera.pitch), Math.sin(camera.pitch));
        gl.uniform2f(p.lens, w / (2 * focal), h / (2 * focal));
      }

      view(sky);
      gl.disable(gl.BLEND);
      gl.bindBuffer(gl.ARRAY_BUFFER, corners);
      gl.enableVertexAttribArray(0);
      gl.disableVertexAttribArray(1);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      const region = regionFor(mapId);
      const c = Math.cos(region.roll), s = Math.sin(region.roll);
      const ce = Math.cos(region.elevation), se = Math.sin(region.elevation);
      const skyFrame = [c, s, 0, -s*ce, c*ce, se, -s*se, c*se, -ce];
      gl.uniformMatrix3fv(sky.skyFrame, false, skyFrame);
      gl.uniform1f(sky.longitude, region.longitude);
      gl.uniform3fv(sky.tint, region.tint);
      gl.bindTexture(gl.TEXTURE_2D, panorama);
      gl.uniform1i(sky.panorama, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      if (lastRegionId !== mapId) {
        let seed = 2166136261;
        for (const char of mapId) seed = Math.imul(seed ^ char.charCodeAt(0), 16777619);
        regionPhase = (seed >>> 0) / 4294967296 * Math.PI * 2;
        lastRegionId = mapId;
      }

      // 远景精细星云云丝层
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
      view(nebula);
      gl.uniform1f(nebula.pixelRatio, ratio);
      gl.uniform1f(nebula.seconds, seconds);
      gl.uniform1f(nebula.maxPointSize, (compact ? 260 : 460) * ratio);
      gl.uniform2f(nebula.phaseRotation, Math.cos(regionPhase), Math.sin(regionPhase));
      gl.uniformMatrix3fv(nebula.skyFrame, false, skyFrame);
      gl.uniform3fv(nebula.tint, region.tint);
      const nebulaParallax = .13 / Math.max(1, distance);
      gl.uniform3f(nebula.eye, (camera.x - origin.x) * nebulaParallax,
        (camera.y - origin.y) * nebulaParallax, (camera.z - origin.z) * nebulaParallax);
      gl.bindBuffer(gl.ARRAY_BUFFER, nebulaParticles);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 20, 0);
      gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 20, 12);
      gl.drawArrays(gl.POINTS, 0, compact ? Math.floor(nebulaCount * 0.72) : nebulaCount);

      view(stars);
      gl.uniform1f(stars.seconds, seconds);
      gl.uniform1f(stars.phase, regionPhase);
      gl.uniform1f(stars.pixelRatio, ratio);
      gl.bindBuffer(gl.ARRAY_BUFFER, particles);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 20, 0);
      gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 20, 12);
      gl.uniform3f(stars.eye, 0, 0, 0);
      gl.drawArrays(gl.POINTS, 0, distantCount);
      const parallax = .09 / Math.max(1, distance);
      gl.uniform3f(stars.eye, (camera.x-origin.x)*parallax, (camera.y-origin.y)*parallax, (camera.z-origin.z)*parallax);
      gl.drawArrays(gl.POINTS, distantCount, nearCount);

      view(dust);
      gl.uniform1f(dust.pixelRatio, ratio);
      gl.uniform1f(dust.seconds, seconds);
      gl.uniform2f(dust.phaseRotation, Math.cos(regionPhase), Math.sin(regionPhase));
      gl.uniformMatrix3fv(dust.skyFrame, false, skyFrame);
      gl.uniform3fv(dust.tint, region.tint);
      const dustParallax = .21 / Math.max(1, distance);
      gl.uniform3f(dust.eye, (camera.x-origin.x)*dustParallax,
        (camera.y-origin.y)*dustParallax, (camera.z-origin.z)*dustParallax);
      gl.bindBuffer(gl.ARRAY_BUFFER, dustParticles);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 20, 0);
      gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 20, 12);
      const streams = compact ? Math.floor(streamCount * .55) : streamCount;
      gl.drawArrays(gl.POINTS, 0, streams * grainsPerStream);
      return true;
    },
  };
}
