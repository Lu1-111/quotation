/**
 * 自适应文字/背景反差控制器：
 * 周期性采样前景 2D 星图画布（#galaxyCanvas）在指定 UI 区域背后的像素亮度，
 * 通过 CSS 自定义属性（--ac-card / --ac-hud / --ac-bottom）及亮底标记类
 * 动态增强遮罩压暗与文字阴影。当背景较暗时变量保持 0，完全不改变原有视觉效果。
 */

function clamp(v, min, max) {
  return v < min ? min : (v > max ? max : v);
}

/**
 * @param {object} options
 * @param {HTMLElement|null} options.root
 * @param {HTMLCanvasElement|null} options.canvas
 * @param {Array<{
 *   key: string,
 *   el?: HTMLElement|null,
 *   getEl?: () => HTMLElement|null,
 *   fallbackEl?: HTMLElement|null,
 *   fallbackRect?: () => { left: number, top: number, width: number, height: number } | null,
 *   varName: string,
 *   brightClass: string,
 *   threshold?: number
 * }>} options.regions
 * @param {number} [options.intervalMs=400]
 */
export function createAdaptiveContrast({ root, canvas, regions = [], intervalMs = 400 } = {}) {
  const values = Object.create(null);
  const formattedValues = Object.create(null);
  for (const r of regions) {
    values[r.key] = 0;
    formattedValues[r.key] = null;
  }

  if (!root || !canvas || !regions.length) {
    const noop = () => ({ ...values });
    return { stop() {}, sampleNow: noop, values };
  }

  const offscreen = document.createElement('canvas');
  offscreen.width = 16;
  offscreen.height = 16;
  const offCtx = offscreen.getContext('2d', { willReadFrequently: true });
  const lumScratch = new Float32Array(256);

  function applyRegion(region, value) {
    const clamped = clamp(Number.isFinite(value) ? value : 0, 0, 1);
    values[region.key] = clamped;
    const formatted = clamped.toFixed(3);
    if (formattedValues[region.key] !== formatted) {
      formattedValues[region.key] = formatted;
      root.style.setProperty(region.varName, formatted);
    }
    const brightThreshold = region.threshold ?? 0.5;
    const shouldBeBright = clamped > brightThreshold;
    if (root.classList.contains(region.brightClass) !== shouldBeBright) {
      root.classList.toggle(region.brightClass, shouldBeBright);
    }
  }

  function resetAll() {
    for (const region of regions) {
      applyRegion(region, 0);
    }
  }

  function resolveRegionRect(region) {
    const primary = typeof region.getEl === 'function' ? region.getEl() : region.el;
    if (primary && !primary.hidden) {
      const rect = primary.getBoundingClientRect();
      if (rect.width > 2 && rect.height > 2) return rect;
    }
    if (region.fallbackEl && !region.fallbackEl.hidden) {
      const rect = region.fallbackEl.getBoundingClientRect();
      if (rect.width > 2 && rect.height > 2) return rect;
    }
    if (typeof region.fallbackRect === 'function') {
      return region.fallbackRect();
    }
    return null;
  }

  function sampleRectLuminance(rect) {
    if (!offCtx || !rect || rect.width <= 0 || rect.height <= 0) return null;
    const canvasRect = canvas.getBoundingClientRect();
    if (!canvasRect || canvasRect.width <= 0 || canvasRect.height <= 0) return null;
    if (!canvas.width || !canvas.height) return null;

    const scaleX = canvas.width / canvasRect.width;
    const scaleY = canvas.height / canvasRect.height;

    const rawSx = (rect.left - canvasRect.left) * scaleX;
    const rawSy = (rect.top - canvasRect.top) * scaleY;
    const rawSw = rect.width * scaleX;
    const rawSh = rect.height * scaleY;

    const sx = clamp(Math.floor(rawSx), 0, canvas.width - 1);
    const sy = clamp(Math.floor(rawSy), 0, canvas.height - 1);
    const ex = clamp(Math.ceil(rawSx + rawSw), sx + 1, canvas.width);
    const ey = clamp(Math.ceil(rawSy + rawSh), sy + 1, canvas.height);
    const sw = ex - sx;
    const sh = ey - sy;
    if (sw <= 0 || sh <= 0) return null;

    offCtx.globalCompositeOperation = 'source-over';
    offCtx.fillStyle = '#03060e';
    offCtx.fillRect(0, 0, 16, 16);
    offCtx.drawImage(canvas, sx, sy, sw, sh, 0, 0, 16, 16);

    const data = offCtx.getImageData(0, 0, 16, 16).data;
    let sum = 0;
    const count = 256;
    for (let i = 0, p = 0; i < count; i++, p += 4) {
      const lum =
        0.2126 * (data[p] / 255) +
        0.7152 * (data[p + 1] / 255) +
        0.0722 * (data[p + 2] / 255);
      lumScratch[i] = lum;
      sum += lum;
    }
    lumScratch.sort();
    const mean = sum / count;
    const p90 = lumScratch[Math.floor(count * 0.9)];
    const combined = 0.6 * p90 + 0.4 * mean;
    return clamp((combined - 0.28) / 0.42, 0, 1);
  }

  function sampleOnce(instant = false) {
    if (document.hidden || !root.classList.contains('on')) {
      return { ...values };
    }
    try {
      for (const region of regions) {
        const rect = resolveRegionRect(region);
        const target = rect ? sampleRectLuminance(rect) : 0;
        const raw = target === null ? 0 : target;
        const prev = values[region.key] || 0;
        const next = instant || prev === 0 ? raw : prev + (raw - prev) * 0.35;
        applyRegion(region, next < 0.005 ? 0 : next);
      }
    } catch {
      resetAll();
    }
    return { ...values };
  }

  const timerId = window.setInterval(() => {
    sampleOnce(false);
  }, intervalMs);

  function stop() {
    window.clearInterval(timerId);
    resetAll();
  }

  const controller = {
    stop,
    sampleNow: (instant = true) => sampleOnce(instant),
    values,
  };

  if (typeof window !== 'undefined') {
    window.__starAtlasContrast = {
      sampleNow: () => sampleOnce(true),
      get values() {
        return { ...values };
      },
    };
  }

  return controller;
}
