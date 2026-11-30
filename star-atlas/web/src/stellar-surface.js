// 白光与 304 Å 观测共用球面坐标、自转和镜头朝向。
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

function halo(context, ultraviolet) {
  // 广角曝光的镜头散射，长尾平滑衰减。窄带观测使用较短的光晕。
  const outer = ultraviolet ? 1.65 : 3.1;
  const glow = context.createRadialGradient(0, 0, .97, 0, 0, outer);
  const rgb = ultraviolet ? '255,106,34' : '255,217,159';
  for (const [offset, opacity] of [[0,.84],[.025,.51],[.08,.30],[.21,.14],[.45,.052],[.74,.015],[1,0]]) {
    glow.addColorStop(offset, `rgba(${rgb},${opacity * (ultraviolet ? .52 : 1)})`);
  }
  context.fillStyle = glow;
  context.fillRect(-outer, -outer, outer * 2, outer * 2);
}

function simplePhotosphere(context) {
  const glow = context.createRadialGradient(0, 0, 0, 0, 0, 1);
  glow.addColorStop(0, '#fff6ce');
  glow.addColorStop(.74, '#ffe3a0');
  glow.addColorStop(.94, '#fcca71');
  glow.addColorStop(1, '#efa650');
  circle(context, 1);
  context.fillStyle = glow;
  context.fill();
}

// 经纬表面固定在物体坐标中。自转和视角变化使用同一个球面，日斑不会随镜头漂移。
const surfaceFragment = `
precision highp float;
varying vec2 position;
uniform mat3 toBody;
uniform sampler2D face;
uniform float pixel, exposure;
uniform bool ultraviolet;

void main() {
  vec2 xy = position * 1.34;
  float r = length(xy);
  if (r > 1.14) { gl_FragColor = vec4(0.); return; }
  float mu = sqrt(max(0., 1. - dot(xy, xy)));
  vec3 p = normalize(toBody * vec3(xy, mu));
  vec2 uv = vec2(.5 + atan(p.x, p.z) / 6.28318530718, .5 - asin(clamp(p.y, -1., 1.)) / 3.14159265359);
  vec3 surface = texture2D(face, uv).rgb;
  float height = max(0., r - 1.);
  float coverage = smoothstep(-pixel * .75, pixel * .75, 1. - r);
  // 白光的临边昏暗不适用于来自更高大气层的 304 Å 辐射。
  vec3 emission = ultraviolet ? surface
    : min(vec3(1.), surface * exposure * vec3(1., 1.016, 1.024) * (.64 + .36 * pow(mu, .72)));
  float glow = ultraviolet ? (.05 + .56 * surface.g * surface.g) * exp(-height / (.005 + .014 * surface.g))
    : .20 * exp(-height * 32.);
  vec3 tint = ultraviolet ? surface : vec3(1., .86, .65);
  gl_FragColor = mix(vec4(tint * glow, glow), vec4(emission, 1.), coverage);
}`;

function gpuSurface() {
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl', { alpha:true, depth:false, stencil:false, antialias:false, premultipliedAlpha:true, preserveDrawingBuffer:true });
  if (!gl) return null;
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER,
    'attribute vec2 corner;varying vec2 position;void main(){position=corner;gl_Position=vec4(corner,0.,1.);}'
  ], [gl.FRAGMENT_SHADER, surfaceFragment]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) { gl.deleteShader(shader); return null; }
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  const uniforms = {};
  for (const name of ['toBody', 'face', 'pixel', 'ultraviolet', 'exposure']) uniforms[name] = gl.getUniformLocation(program, name);
  const quad = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const slot = gl.getAttribLocation(program, 'corner');
  gl.enableVertexAttribArray(slot);
  gl.vertexAttribPointer(slot, 2, gl.FLOAT, false, 0, 0);
  const textures = new Map();
  gl.uniform1i(uniforms.face, 0);
  return (face, basis, radius, ultraviolet, exposure) => {
    if (gl.isContextLost()) return null;
    if (!textures.has(face)) {
      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, face);
      textures.set(face, texture);
    } else gl.bindTexture(gl.TEXTURE_2D, textures.get(face));
    const size = radius < 50 ? 128 : radius < 105 ? 288 : radius < 205 ? 576 : 1024;
    if (canvas.width !== size || canvas.height !== size) canvas.width = canvas.height = size;
    gl.viewport(0, 0, size, size);
    gl.uniformMatrix3fv(uniforms.toBody, false, basis);
    gl.uniform1f(uniforms.pixel, 2.68 / size);
    gl.uniform1i(uniforms.ultraviolet, ultraviolet);
    gl.uniform1f(uniforms.exposure, exposure);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return canvas;
  };
}

// 软件渲染按球面法线重采样。使用较小画幅，保留转向、临边昏暗和自转。
function cpuSurface(face, ultraviolet) {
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
    const size = radius < 20 ? 48 : radius < 60 ? 112 : radius < 160 ? 224 : 416;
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
      const limb = ultraviolet ? 1 : exposure * (.64 + .36 * z ** .72);
      frame.data[out] = pixels[sample] * limb;
      frame.data[out + 1] = pixels[sample + 1] * limb * (ultraviolet ? 1 : 1.016);
      frame.data[out + 2] = pixels[sample + 2] * limb * (ultraviolet ? 1 : 1.024);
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
  const whiteLight = loadPlate('solar-photosphere', invalidateFrame);
  let narrowband;
  const cache = new Map();
  let hardware;
  const software = new Map();
  return function draw(context, radius, seed, timeSeconds, view, observeUltraviolet = false) {
    if (!(radius > 0)) return;
    const time = Number.isFinite(timeSeconds) ? timeSeconds : 0;
    let star = cache.get(seed);
    if (!star) {
      const random = seeded(seed);
      star = { roll: (random() - .5) * 1.45 };
      if (cache.size >= 4)cache.delete(cache.keys().next().value);
      cache.set(seed, star);
    }
    const basis = viewingBasis(view, time * .009, star.roll);
    context.save();
    context.scale(radius, radius);
    if (observeUltraviolet) narrowband ||= loadPlate('solar-aia-304', invalidateFrame);
    const ultraviolet = Boolean(observeUltraviolet && narrowband.complete && narrowband.naturalWidth);
    const face = ultraviolet ? narrowband : whiteLight;
    const angularRadius = view?.frameFraction ?? .09;
    const exposure = 1.21 - .16 * Math.min(1, Math.max(0, (angularRadius - .10) / .23));
    halo(context, ultraviolet);
    if (face.complete && face.naturalWidth) {
      if (radius >= 20 && hardware === undefined)hardware = gpuSurface();
      const plate = hardware?.(face, basis, radius, ultraviolet, exposure);
      if (plate)context.drawImage(plate, -1.34, -1.34, 2.68, 2.68);
      else {
        if (!software.has(face)) software.set(face, cpuSurface(face, ultraviolet));
        context.drawImage(software.get(face)(basis, radius, exposure), -1, -1, 2, 2);
      }
    } else simplePhotosphere(context);
    context.restore();
  };
}
