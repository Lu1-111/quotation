const canvas = document.getElementById('entryStars');
const scene = canvas.closest('.starport-login');
const context = canvas.getContext('2d');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

const stars = Array.from({ length: 195 }, (_, index) => ({
  x: Math.random(),
  y: Math.random(),
  depth: Math.random(),
  phase: Math.random() * Math.PI * 2,
  color: index % 5 === 0 ? '#ffd497' : index % 3 === 0 ? '#a5c9ff' : '#eaf3ff',
}));

let width = 0;
let height = 0;
let elapsed = 0;
let previousTime;
let frame = 0;

function draw() {
  context.clearRect(0, 0, width, height);
  for (const star of stars) {
    const x = ((star.x + elapsed * (0.0018 + star.depth * 0.005)) % 1) * width;
    const offset = (elapsed * (0.001 + star.depth * 0.003)) % 1;
    const y = ((star.y - offset + 1) % 1) * height;
    const opacity = (0.32 + 0.23 * Math.sin(elapsed * 1.3 + star.phase)) * (0.5 + star.depth);
    const size = 0.55 + star.depth * 1.6;
    context.fillStyle = star.color;
    context.globalAlpha = opacity;
    context.fillRect(x, y, size, size);
    if (star.depth > 0.94) {
      context.globalAlpha = opacity * 0.45;
      context.fillRect(x - size * 1.6, y + size * 0.36, size * 4.2, 0.6);
      context.fillRect(x + size * 0.36, y - size * 1.6, 0.6, size * 4.2);
    }
  }
  const trailTime = (elapsed + .8) % 9;
  if (trailTime < 1.8) {
    const x = width * (.22 + trailTime * .38);
    const y = height * (.28 + trailTime * .11);
    const tail = Math.min(width * .18, 180);
    const light = context.createLinearGradient(x - tail, y - tail * .34, x, y);
    light.addColorStop(0, '#8bbfff00');
    light.addColorStop(.78, '#87baffb3');
    light.addColorStop(1, '#ffe6bd');
    context.globalAlpha = Math.sin(trailTime * Math.PI / 1.8);
    context.strokeStyle = light;
    context.lineWidth = 1.4;
    context.beginPath();
    context.moveTo(x - tail, y - tail * .34);
    context.lineTo(x, y);
    context.stroke();
    context.fillStyle = '#fff1d6';
    context.fillRect(x - 1, y - 1, 2, 2);
  }
}

function animate(time) {
  elapsed += previousTime === undefined ? 0 : Math.min(time - previousTime, 48) / 1000;
  previousTime = time;
  draw();
  frame = requestAnimationFrame(animate);
}

function updateMotion() {
  cancelAnimationFrame(frame);
  previousTime = undefined;
  scene.toggleAttribute('data-paused', document.hidden);
  if (!scene.hidden && !document.hidden && !reducedMotion.matches && context) {
    frame = requestAnimationFrame(animate);
  }
}

if (context) {
  const observer = new ResizeObserver(() => {
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    const scale = Math.min(devicePixelRatio || 1, 1.75);
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    context.setTransform(scale, 0, 0, scale, 0, 0);
    if (width && height) draw();
  });
  observer.observe(canvas);
}

reducedMotion.addEventListener('change', updateMotion);
document.addEventListener('visibilitychange', updateMotion);
new MutationObserver(updateMotion).observe(scene, { attributes: true, attributeFilter: ['hidden'] });
updateMotion();
