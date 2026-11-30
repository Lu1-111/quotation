// 星带按视线投到无限远天球；只有少量前景星点使用镜头位移。
const regions = [
  { longitude: .342, roll: .33, elevation: .16, tint: [.77, .89, 1.08] },
  { longitude: .636, roll: -.20, elevation: -.08, tint: [.94, .98, .90] },
  { longitude: .418, roll: .19, elevation: .22, tint: [1.08, .90, .75] },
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

const skyFragment = `
precision highp float;
varying vec2 screen;
uniform sampler2D panorama;
uniform vec2 lens;
uniform vec4 view;
uniform mat3 skyFrame;
uniform vec3 tint;
uniform float longitude;

void main() {
  vec3 local = normalize(vec3(screen * lens, -1.));
  float y = local.y * view.z - local.z * view.w;
  float z = local.y * view.w + local.z * view.z;
  vec3 ray = vec3(local.x * view.x + z * view.y, y, -local.x * view.y + z * view.x);
  vec3 sky = vec3(dot(ray, skyFrame[0]), dot(ray, skyFrame[1]), dot(ray, skyFrame[2]));
  vec2 uv = vec2(longitude + atan(sky.x, sky.z) / 6.28318531,
                 .5 - asin(clamp(sky.y, -1., 1.)) / 3.14159265);
  vec3 observed = texture2D(panorama, uv).rgb;
  vec3 radiance = pow(observed, vec3(1.12)) * tint;
  vec3 color = vec3(.009, .015, .027) + radiance * .76 / (1. + .85*radiance);
  gl_FragColor = vec4(color, 1.);
}`;

const starVertex = `
attribute vec3 position;
attribute vec2 magnitude;
uniform vec3 eye;
uniform vec4 view;
uniform vec2 lens;
uniform float pixelRatio, seconds, phase;
varying float light, warmth;
void main() {
  vec3 d = position - eye;
  float x = d.x * view.x - d.z * view.y;
  float z = d.x * view.y + d.z * view.x;
  float y = d.y * view.z + z * view.w;
  float depth = d.y * view.w - z * view.z;
  gl_Position = vec4(x / lens.x, y / lens.y, 0., depth);
  gl_PointSize = clamp((1.25 + 4.8 * pow(magnitude.x, 13.)) * pixelRatio, 1., 10.);
  light = (.17 + .67 * pow(magnitude.x, 3.)) * smoothstep(.04, .32, depth);
  // 仅少数点光源有轻微不同步的亮度起伏，照片曝光保持固定。
  float variable = smoothstep(.78, .96, magnitude.y);
  light *= 1. + .20 * variable * sin(phase + 43. * magnitude.x + seconds * (.48 + magnitude.x));
  warmth = magnitude.y;
}`;

const starFragment = `
precision mediump float;
varying float light, warmth;
void main() {
  vec2 p = gl_PointCoord * 2. - 1.;
  float r = dot(p, p);
  float flux = exp(-r * 7.) + .12 * exp(-r * 2.);
  vec3 color = mix(vec3(.69,.79,1.), vec3(1.,.84,.68), warmth);
  gl_FragColor = vec4(color, flux * light);
}`;

// 每条中景微尘流由一簇轮廓不规则的粒子组成。粒子沿流线缓慢穿过视野，
// 在流线两端渐隐，跨周期或切换视角时都不会瞬间跳到另一端。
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
  float progress = fract(magnitude.x + seconds * (.041 + .028 * magnitude.y));
  float angle = (progress - .5) * .65;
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
  gl_PointSize = pixelRatio * clamp((3.0 + 3.6 * grain) / sqrt(max(.4, depth)), 2.0, 9.);
  float fade = smoothstep(.0, .15, progress) * (1. - smoothstep(.77, 1., progress));
  opacity = (.25 + .37 * grain) * fade * smoothstep(.16, .6, depth);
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
  float shape = exp(-along * along * 3.7 - across * across * 10.5);
  vec3 color = mix(vec3(.58, .65, .76), vec3(.92, .85, .68), grain) * tint;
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
    alpha: false, antialias: false, depth: false, powerPreference: 'low-power',
  });
  if (!gl) return null;

  let sky, stars, dust, corners, particles, dustParticles, panorama;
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
  const distantCount = 8600;
  const nearCount = 520;
  const streamCount = 260;
  const grainsPerStream = 8;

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
    const limit = Math.min(innerWidth < 650 ? 2048 : 4096, gl.getParameter(gl.MAX_TEXTURE_SIZE));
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
    stars = program(gl, starVertex, starFragment, ['view', 'lens', 'eye', 'pixelRatio', 'seconds', 'phase']);
    dust = program(gl, dustVertex, dustFragment,
      ['view', 'lens', 'eye', 'phaseRotation', 'skyFrame', 'pixelRatio', 'seconds', 'tint']);
    corners = buffer([-1, -1, 1, -1, -1, 1, 1, 1]);

    const cloud = [];
    let seed = 45121;
    const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
    for (let i = 0; i < distantCount + nearCount; i++) {
      const angle = random() * Math.PI * 2;
      const y = random() * 2 - 1;
      const horizontal = Math.sqrt(1 - y * y);
      const radius = i < distantCount ? 1 : 1.4 + random() * 2.5;
      cloud.push(radius * horizontal * Math.cos(angle), radius * y,
        radius * horizontal * Math.sin(angle), random(), random());
    }
    particles = buffer(cloud);
    const streams = [];
    for (let i = 0; i < streamCount; i++) {
      const heading = random() * Math.PI * 2;
      // 半数尘流贴近银道，两极视角也保留较疏的漂尘。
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

    // 图片解码期间直接显示星野；贴图恢复时沿用当前镜头。
    panorama = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, panorama);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, 1, 1, 0, gl.RGB, gl.UNSIGNED_BYTE, new Uint8Array(3));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.generateMipmap(gl.TEXTURE_2D);
    loadPanorama(panorama).catch(err => console.warn('银河天幕加载失败', err));
    dirty = true;
  }

  try { setup(); } catch (err) { console.warn('天幕使用二维备用渲染', err); return null; }
  canvas.addEventListener('webglcontextlost', event => {
    event.preventDefault();
    canvas.hidden = true;
  });
  canvas.addEventListener('webglcontextrestored', () => {
    try { setup(); } catch (err) { console.warn('天幕恢复失败', err); sky = null; }
  });

  return {
    draw(camera, origin, distance, w, h, focal, mapId, timeSeconds = 0) {
      if (!sky || gl.isContextLost()) return false;
      canvas.hidden = false;
      const pose = [camera.x, camera.y, camera.z, camera.yaw, camera.pitch,
        origin.x, origin.y, origin.z, distance, w, h, focal, mapId];
      // 静止的镜头以较低频率刷新尘流，拖动时逐帧重绘。动画时钟独立于镜头降采样。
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
            motionScale = smoothFrame > 38 ? .58 : smoothFrame > 24 ? .78 : 1;
            lastScaleChange = now;
          }
        }
        lastMove = now;
      }
      const budget = Math.min(devicePixelRatio || 1, w < 650 ? 1 : 1.4, 2200 / Math.max(w, h));
      const ratio = budget * (now - lastMove < 180 ? motionScale : 1);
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

      // 天幕和远星只取相机姿态，沿任意轴推进都保持原有角尺寸。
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

      view(stars);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
      if (lastRegionId !== mapId) {
        let seed = 2166136261;
        for (const char of mapId) seed = Math.imul(seed ^ char.charCodeAt(0), 16777619);
        regionPhase = (seed >>> 0) / 4294967296 * Math.PI * 2;
        lastRegionId = mapId;
      }
      gl.uniform1f(stars.seconds, seconds);
      gl.uniform1f(stars.phase, regionPhase);
      gl.uniform1f(stars.pixelRatio, ratio);
      gl.bindBuffer(gl.ARRAY_BUFFER, particles);
      gl.enableVertexAttribArray(1);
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
