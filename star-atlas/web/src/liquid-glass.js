/* Liquid Glass：可随元素尺寸生成的折射滤镜
   做法移植自 nikdelvin/liquid-glass（MIT License, Copyright (c) 2025 Nikita Stadnik）：
   https://github.com/nikdelvin/liquid-glass
   - 位移贴图用「中性灰底 + 四边模糊渐变 + 内缩中性圆角块」拼出来，
     中心保持 128 中性，所以内容不会整体扭曲，只有边缘一圈像镜片一样折弯背景
   - 滤镜整条以 data URI 形式交给 backdrop-filter，因此可以按元素实际宽高实时生成
   - 不支持 backdrop-filter: url() 的浏览器（Safari / Firefox）退化为磨砂玻璃 */

export function supportsBackdropUrl() {
  const el = document.createElement("div");
  el.style.cssText = "backdrop-filter: url(#t)";
  return (
    el.style.backdropFilter === "url(#t)" ||
    el.style.backdropFilter === 'url("#t")'
  );
}

function displacementMap({ height, width, radius, depth }) {
  const svg = `<svg height="${height}" width="${width}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg">
    <style>
      .mix { mix-blend-mode: screen; }
    </style>
    <defs>
      <linearGradient id="Y" x1="0" x2="0" y1="${Math.ceil((radius / height) * 15)}%" y2="${Math.floor(100 - (radius / height) * 15)}%">
        <stop offset="0%" stop-color="#0F0" />
        <stop offset="100%" stop-color="#000" />
      </linearGradient>
      <linearGradient id="X" x1="${Math.ceil((radius / width) * 15)}%" x2="${Math.floor(100 - (radius / width) * 15)}%" y1="0" y2="0">
        <stop offset="0%" stop-color="#F00" />
        <stop offset="100%" stop-color="#000" />
      </linearGradient>
    </defs>

    <rect x="0" y="0" height="${height}" width="${width}" fill="#808080" />
    <g filter="blur(2px)">
      <rect x="0" y="0" height="${height}" width="${width}" fill="#000080" />
      <rect x="0" y="0" height="${height}" width="${width}" fill="url(#Y)" class="mix" />
      <rect x="0" y="0" height="${height}" width="${width}" fill="url(#X)" class="mix" />
      <rect x="${depth}" y="${depth}" height="${height - 2 * depth}" width="${width - 2 * depth}"
            fill="#808080" rx="${radius}" ry="${radius}" filter="blur(${depth}px)" />
    </g>
  </svg>`;
  return "data:image/svg+xml;utf8," + encodeURIComponent(svg);
}

function displacementFilter({
  height,
  width,
  radius,
  depth,
  strength = 100,
  chromaticAberration = 0,
}) {
  const svg = `<svg height="${height}" width="${width}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <filter id="displace" color-interpolation-filters="sRGB">
        <feImage x="0" y="0" height="${height}" width="${width}"
                 href="${displacementMap({ height, width, radius, depth })}" result="displacementMap" />
        <feDisplacementMap in="SourceGraphic" in2="displacementMap"
                           scale="${strength + chromaticAberration * 2}"
                           xChannelSelector="R" yChannelSelector="G" />
        <feColorMatrix type="matrix" values="1 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1 0" result="displacedR" />
        <feDisplacementMap in="SourceGraphic" in2="displacementMap"
                           scale="${strength + chromaticAberration}"
                           xChannelSelector="R" yChannelSelector="G" />
        <feColorMatrix type="matrix" values="0 0 0 0 0 0 1 0 0 0 0 0 0 0 0 0 0 0 1 0" result="displacedG" />
        <feDisplacementMap in="SourceGraphic" in2="displacementMap"
                           scale="${strength}" xChannelSelector="R" yChannelSelector="G" />
        <feColorMatrix type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 1 0 0 0 0 0 1 0" result="displacedB" />
        <feBlend in="displacedR" in2="displacedG" mode="screen" />
        <feBlend in2="displacedB" mode="screen" />
      </filter>
    </defs>
  </svg>`;
  return "data:image/svg+xml;utf8," + encodeURIComponent(svg) + "#displace";
}

/* 按元素当前尺寸刷新折射；blur 建议 0–2，越大越糊 */
export function applyLiquidGlass(el, options = {}) {
  if (!el) return;
  const {
    depth = 10,
    strength = 100,
    chromaticAberration = 0,
    blur = 0,
    saturate = 1.5,
    brightness = 1.1,
  } = options;

  /* 用布局尺寸而不是 rect：滑块/按钮在做 scale 动画时 rect 会被缩放 */
  const width = Math.round(el.offsetWidth);
  const height = Math.round(el.offsetHeight);
  if (!width || !height) return;

  const radius = parseFloat(getComputedStyle(el).borderTopLeftRadius) || height / 2;

  if (supportsBackdropUrl()) {
    const filter = displacementFilter({
      height,
      width,
      radius,
      depth,
      strength,
      chromaticAberration,
    });
    el.style.backdropFilter = `blur(${blur / 2}px) url('${filter}') blur(${blur}px) brightness(${brightness}) saturate(${saturate})`;
  } else {
    el.style.backdropFilter = `blur(${Math.max(4, Math.round(width / 10))}px) saturate(180%)`;
  }
}
