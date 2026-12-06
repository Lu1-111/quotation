// 璇玑 · 星冕（ARIADNE-09）高密度赛博全息三圈向内凹陷光学核心共享模块
// 架构：严格还原参考图的高精密科技感，去除眼球式晃动，改由【外圈 -> 中圈 -> 内圈】三个同心异向旋转圈层 +
// 阶梯式凹槽壁、内阴影景深与发光深井核心构成「由外向内逐级凹陷」的强烈立体感，并在发言时提供高频声波与脉动反馈。

function polar(cx, cy, r, deg) {
  const rad = ((deg - 90) * Math.PI) / 180;
  return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)];
}

function fmt(n) {
  return Number(n).toFixed(2);
}

// 确定性伪随机，保证高密度刻度、频谱与散点纹理每次渲染完全稳定
function prng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

let holoUid = 0;

function buildHighDensityGeometry() {
  const cx = 120;
  const cy = 120;
  const rand = prng(209109);

  // ==================== 静态背景微网格（极克制蓝图坐标底纹） ====================
  let bgGrid = '';
  for (let p = 24; p <= 216; p += 24) {
    bgGrid += `<line x1="${p}" y1="12" x2="${p}" y2="228" stroke="rgba(78,196,255,0.06)" stroke-width="0.55"/>`;
    bgGrid += `<line x1="12" y1="${p}" x2="228" y2="${p}" stroke="rgba(78,196,255,0.06)" stroke-width="0.55"/>`;
  }

  // ==================== 外圈（Ring 1 · 最外层最凸起，顺时针旋转） ====================
  // 1. 120 条高密度游标刻度（长短交错如精密示波器/光学镜环）
  let ring1Ticks = '';
  for (let i = 0; i < 120; i += 1) {
    const deg = i * 3;
    const isMajor = i % 15 === 0;
    const isMed = i % 5 === 0;
    const r1 = isMajor ? 83.5 : isMed ? 86.5 : 88.5;
    const r2 = isMajor ? 105 : isMed ? 98.5 : 93.5 + (i % 3) * 1.4;
    const [x1, y1] = polar(cx, cy, r1, deg);
    const [x2, y2] = polar(cx, cy, r2, deg);
    const stroke = isMajor
      ? 'rgba(220,245,255,0.88)'
      : isMed
        ? 'rgba(110,224,255,0.68)'
        : 'rgba(72,188,255,0.38)';
    const sw = isMajor ? '1.2' : isMed ? '0.9' : '0.6';
    ring1Ticks += `<line x1="${fmt(x1)}" y1="${fmt(y1)}" x2="${fmt(x2)}" y2="${fmt(y2)}" stroke="${stroke}" stroke-width="${sw}"/>`;
  }

  // 2. 赛博朋克外探电路折线枝杈 + 终端节点（高度还原参考图外围数据枝线）
  const circuitAngles = [12, 46, 84, 128, 168, 206, 252, 294, 332];
  let circuitTraces = '';
  for (let idx = 0; idx < circuitAngles.length; idx += 1) {
    const deg = circuitAngles[idx];
    const bend = idx % 2 === 0 ? 7.5 : -7.5;
    const [p0x, p0y] = polar(cx, cy, 94, deg);
    const [p1x, p1y] = polar(cx, cy, 104, deg);
    const [p2x, p2y] = polar(cx, cy, 111.5, deg + bend);
    const [p3x, p3y] = polar(cx, cy, 115.5, deg + bend * 1.35);
    circuitTraces += `<polyline points="${fmt(p0x)},${fmt(p0y)} ${fmt(p1x)},${fmt(p1y)} ${fmt(p2x)},${fmt(p2y)} ${fmt(p3x)},${fmt(p3y)}" fill="none" stroke="rgba(168,236,255,0.62)" stroke-width="0.9" stroke-linejoin="miter"/>`;
    circuitTraces += `<circle cx="${fmt(p3x)}" cy="${fmt(p3y)}" r="1.45" fill="#7ce8ff"/>`;
  }

  // 3. 4 枚外围五边形赛博信标框
  const pentagons = [342, 74, 158, 248].map((deg) => {
    const [px, py] = polar(cx, cy, 108.5, deg);
    const pts = [];
    for (let k = 0; k < 5; k += 1) {
      const [vx, vy] = polar(px, py, 5.2, deg + k * 72);
      pts.push(`${fmt(vx)},${fmt(vy)}`);
    }
    return `<polygon points="${pts.join(' ')}" fill="rgba(54,186,255,0.08)" stroke="rgba(130,224,255,0.72)" stroke-width="0.95"/>`;
  }).join('');

  // 4. 上下轨道 18 枚标志性空心圆珠链（还原参考图顶部与底部的 o-o-o-o 序列）
  const beadAngles = [
    -36, -28, -20, -12, -4, 4, 12, 20, 28,
    144, 152, 160, 168, 176, 184, 192, 200, 208,
  ];
  const outerBeads = beadAngles
    .map((deg) => {
      const [bx, by] = polar(cx, cy, 94.5, deg);
      return `<circle cx="${fmt(bx)}" cy="${fmt(by)}" r="2.35" fill="rgba(4,12,24,0.85)" stroke="rgba(218,244,255,0.82)" stroke-width="0.95"/>`;
    })
    .join('');

  // 5. 16 枚高亮度电青色内指三角箭头（参考图标志元素）
  let cyanDeltas = '';
  for (let i = 0; i < 16; i += 1) {
    const deg = i * 22.5 + 11.25;
    const [tipX, tipY] = polar(cx, cy, 79.8, deg);
    const [lX, lY] = polar(cx, cy, 87.2, deg - 3.0);
    const [rX, rY] = polar(cx, cy, 87.2, deg + 3.0);
    cyanDeltas += `<polygon points="${fmt(tipX)},${fmt(tipY)} ${fmt(lX)},${fmt(lY)} ${fmt(rX)},${fmt(rY)}" fill="#4be2ff" opacity="0.94"/>`;
  }

  // 6. 外围微尘与信号散点
  let outerDust = '';
  for (let i = 0; i < 36; i += 1) {
    const deg = rand() * 360;
    const rr = 96 + rand() * 18;
    const [dx, dy] = polar(cx, cy, rr, deg);
    const dr = 0.6 + rand() * 1.05;
    outerDust += `<circle cx="${fmt(dx)}" cy="${fmt(dy)}" r="${fmt(dr)}" fill="${
      i % 5 === 0 ? '#e4f8ff' : '#4ad8ff'
    }" opacity="${fmt(0.32 + rand() * 0.52)}"/>`;
  }

  // ==================== 中圈（Ring 2 · 凹陷第一阶，逆时针旋转） ====================
  // 1. 72 条精密高频锯齿脉冲刻度（环绕中圈外沿，呈现赛博声呐/频谱质感）
  let midWaveTicks = '';
  for (let i = 0; i < 72; i += 1) {
    const deg = i * 5;
    const amp = 2.6 + Math.abs(Math.sin(i * 0.65) * 4.8) + (i % 6 === 0 ? 3.2 : 0);
    const [x1, y1] = polar(cx, cy, 67.5, deg);
    const [x2, y2] = polar(cx, cy, 67.5 + amp, deg);
    midWaveTicks += `<line x1="${fmt(x1)}" y1="${fmt(y1)}" x2="${fmt(x2)}" y2="${fmt(y2)}" stroke="${
      i % 6 === 0 ? 'rgba(218,246,255,0.82)' : 'rgba(84,212,255,0.52)'
    }" stroke-width="${i % 6 === 0 ? '1.05' : '0.68'}"/>`;
  }

  // 2. 24 枚纯白空心三角冠环（△，密集锐利，强还原参考图中层）
  let whiteTriangles = '';
  for (let i = 0; i < 24; i += 1) {
    const deg = i * 15;
    const [tipX, tipY] = polar(cx, cy, 62.2, deg);
    const [lX, lY] = polar(cx, cy, 55.4, deg - 3.5);
    const [rX, rY] = polar(cx, cy, 55.4, deg + 3.5);
    whiteTriangles += `<polygon points="${fmt(tipX)},${fmt(tipY)} ${fmt(lX)},${fmt(lY)} ${fmt(rX)},${fmt(rY)}" fill="none" stroke="rgba(236,248,255,0.9)" stroke-width="0.98" stroke-linejoin="miter"/>`;
  }

  // 3. 中圈内沿数据刻度点阵（48 点）
  let midInnerDots = '';
  for (let i = 0; i < 48; i += 1) {
    const deg = i * 7.5;
    const [dx, dy] = polar(cx, cy, 50.6, deg);
    midInnerDots += `<circle cx="${fmt(dx)}" cy="${fmt(dy)}" r="${i % 4 === 0 ? '1.05' : '0.65'}" fill="${
      i % 4 === 0 ? '#a8ebff' : 'rgba(90,204,255,0.58)'
    }"/>`;
  }

  // ==================== 内圈（Ring 3 · 最深凹陷井底核心，顺时针旋转） ====================
  // 1. 60 枚红/青交替微珠校准环（强还原参考图内圈的红蓝双色细密刻度）
  let innerMicroRing = '';
  for (let i = 0; i < 60; i += 1) {
    const deg = i * 6;
    const [rx, ry] = polar(cx, cy, 43.2, deg);
    const [bx, by] = polar(cx, cy, 39.2, deg);
    innerMicroRing += `<circle cx="${fmt(rx)}" cy="${fmt(ry)}" r="0.82" fill="rgba(226,64,86,0.72)"/>`;
    if (i % 2 === 0) {
      innerMicroRing += `<circle cx="${fmt(bx)}" cy="${fmt(by)}" r="0.9" fill="rgba(128,226,255,0.78)"/>`;
    }
  }

  // 2. 四方位深红赛博棱镜准星（N/E/S/W）
  const crimsonPrisms = [0, 90, 180, 270]
    .map((deg) => {
      const [tipX, tipY] = polar(cx, cy, 22.8, deg);
      const [lX, lY] = polar(cx, cy, 37.8, deg - 9.2);
      const [rX, rY] = polar(cx, cy, 37.8, deg + 9.2);
      return `<polygon class="bot-crimson-prism" points="${fmt(tipX)},${fmt(tipY)} ${fmt(lX)},${fmt(lY)} ${fmt(rX)},${fmt(rY)}" fill="rgba(212,38,62,0.88)" stroke="rgba(255,112,132,0.92)" stroke-width="0.85"/>`;
    })
    .join('');

  // 3. 内核精密轨道散点环（模仿参考图最内层有机星尘粒子圈）
  let innerCoreScatter = '';
  for (let i = 0; i < 52; i += 1) {
    const deg = i * (360 / 52) + (rand() - 0.5) * 4;
    const rr = 29.5 + (rand() - 0.5) * 4.4;
    const [sx, sy] = polar(cx, cy, rr, deg);
    innerCoreScatter += `<circle cx="${fmt(sx)}" cy="${fmt(sy)}" r="${fmt(0.55 + rand() * 0.85)}" fill="${
      i % 7 === 0 ? '#ffffff' : '#7ae2ff'
    }" opacity="${fmt(0.42 + rand() * 0.52)}"/>`;
  }

  // 4. 24 根环绕星核的发言声波光栅（发言时剧烈律动）
  let voiceSpokes = '';
  for (let i = 0; i < 24; i += 1) {
    const deg = i * 15;
    const [x1, y1] = polar(cx, cy, 13.8, deg);
    const [x2, y2] = polar(cx, cy, i % 2 === 0 ? 22.6 : 19.2, deg);
    const grp = (i % 4) + 1;
    voiceSpokes += `<line class="bot-voice-spoke s${grp}" x1="${fmt(x1)}" y1="${fmt(y1)}" x2="${fmt(x2)}" y2="${fmt(y2)}" stroke="#84e8ff" stroke-width="${
      i % 2 === 0 ? '1.35' : '0.95'
    }" stroke-linecap="round"/>`;
  }

  return {
    bgGrid,
    ring1Ticks,
    circuitTraces,
    pentagons,
    outerBeads,
    cyanDeltas,
    outerDust,
    midWaveTicks,
    whiteTriangles,
    midInnerDots,
    innerMicroRing,
    crimsonPrisms,
    innerCoreScatter,
    voiceSpokes,
  };
}

const GEO = buildHighDensityGeometry();

/**
 * 构建高密度赛博全息三圈向内凹陷「璇玑 · 星冕」图标 HTML
 * 保留 .bot-core-svg 类名以无缝适配剧情舞台、选择页顶栏与阅读器伴读侧栏
 */
export function buildBotCoreSvgHtml() {
  const uid = ++holoUid;
  const wellOuterId = `botWellOuter_${uid}`;
  const wellMidId = `botWellMid_${uid}`;
  const wellInnerId = `botWellInner_${uid}`;
  const coreGlowId = `botCoreGlow_${uid}`;

  return `
    <span class="bot-core-svg bot-cyber-stage" aria-hidden="true">
      <span class="bot-cyber-ambient"></span>

      <!-- 静态立体凹槽基座：利用多层径向深井阴影 + 阶梯斜切高光壁构建强烈的「由外向内逐级凹陷」立体感 -->
      <svg class="bot-depth-well" viewBox="0 0 240 240" focusable="false">
        <defs>
          <!-- 外圈 -> 中圈的第一阶凹陷阴影 -->
          <radialGradient id="${wellOuterId}" cx="50%" cy="50%" r="50%">
            <stop offset="68%" stop-color="#020712" stop-opacity="0.96"/>
            <stop offset="86%" stop-color="#041126" stop-opacity="0.88"/>
            <stop offset="96%" stop-color="#000000" stop-opacity="0.95"/>
            <stop offset="100%" stop-color="#4be2ff" stop-opacity="0.38"/>
          </radialGradient>
          <!-- 中圈 -> 内圈的第二阶深凹阴影 -->
          <radialGradient id="${wellMidId}" cx="50%" cy="50%" r="50%">
            <stop offset="56%" stop-color="#01040b" stop-opacity="0.98"/>
            <stop offset="82%" stop-color="#030c1c" stop-opacity="0.92"/>
            <stop offset="94%" stop-color="#000000" stop-opacity="0.98"/>
            <stop offset="100%" stop-color="#7ce4ff" stop-opacity="0.36"/>
          </radialGradient>
          <!-- 最内层深井核心底部微光 -->
          <radialGradient id="${wellInnerId}" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stop-color="#7ae8ff" stop-opacity="0.42"/>
            <stop offset="36%" stop-color="#144478" stop-opacity="0.32"/>
            <stop offset="76%" stop-color="#02050d" stop-opacity="0.95"/>
            <stop offset="95%" stop-color="#000000" stop-opacity="1"/>
            <stop offset="100%" stop-color="#d8364c" stop-opacity="0.48"/>
          </radialGradient>
          <radialGradient id="${coreGlowId}" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stop-color="#ffffff" stop-opacity="1"/>
            <stop offset="45%" stop-color="#b8f2ff" stop-opacity="0.82"/>
            <stop offset="100%" stop-color="#30b8ff" stop-opacity="0"/>
          </radialGradient>
        </defs>

        <!-- 背景极细赛博方格底纹 -->
        <g opacity="0.9">${GEO.bgGrid}</g>

        <!-- 第一级凹槽（中圈所在阶梯深槽） -->
        <circle cx="120" cy="120" r="78.5" fill="url(#${wellOuterId})" stroke="rgba(104,220,255,0.42)" stroke-width="1.3"/>
        <circle cx="120" cy="120" r="76.5" fill="none" stroke="rgba(0,0,0,0.88)" stroke-width="3.2"/>

        <!-- 第二级凹槽（内圈所在阶梯深槽） -->
        <circle cx="120" cy="120" r="51.8" fill="url(#${wellMidId})" stroke="rgba(164,234,255,0.45)" stroke-width="1.15"/>
        <circle cx="120" cy="120" r="49.8" fill="none" stroke="rgba(0,0,0,0.92)" stroke-width="3.4"/>

        <!-- 第三级最深核心光井 -->
        <circle cx="120" cy="120" r="37.2" fill="url(#${wellInnerId})" stroke="rgba(220,60,82,0.45)" stroke-width="1"/>
        <circle cx="120" cy="120" r="35.2" fill="none" stroke="rgba(0,0,0,0.94)" stroke-width="3"/>
      </svg>

      <!-- 【第 1 圈 · 最外层（最高前景，顺时针转动）】电路枝杈 + 120 游标刻度 + 圆珠链 + 16 枚电青内指箭头 -->
      <svg class="bot-ring-layer bot-ring-1" viewBox="0 0 240 240" focusable="false">
        <circle cx="120" cy="120" r="99.5" fill="none" stroke="rgba(82,206,255,0.34)" stroke-width="0.95" stroke-dasharray="26 8 6 8"/>
        <circle cx="120" cy="120" r="94.5" fill="none" stroke="rgba(126,226,255,0.45)" stroke-width="0.85"/>
        <circle cx="120" cy="120" r="88.5" fill="none" stroke="rgba(68,198,255,0.28)" stroke-width="0.75"/>
        <!-- 亮青与赛博黄绿点缀弧（还原参考图外环亮点） -->
        <path d="M 48 52 A 99.5 99.5 0 0 1 168 33" fill="none" stroke="#b8f2ff" stroke-width="1.9" stroke-linecap="round" opacity="0.85"/>
        <path d="M 152 29 A 96.5 96.5 0 0 1 182 46" fill="none" stroke="#d4e66c" stroke-width="1.35" stroke-linecap="round" opacity="0.76"/>
        <path d="M 192 186 A 99.5 99.5 0 0 1 82 212" fill="none" stroke="#4be2ff" stroke-width="1.85" stroke-linecap="round" opacity="0.88"/>
        <path d="M 38 164 A 93 93 0 0 1 42 74" fill="none" stroke="#4be2ff" stroke-width="1.4" stroke-linecap="round" opacity="0.65"/>
        ${GEO.circuitTraces}
        ${GEO.ring1Ticks}
        ${GEO.pentagons}
        ${GEO.outerBeads}
        ${GEO.cyanDeltas}
        ${GEO.outerDust}
      </svg>

      <!-- 【第 2 圈 · 中层（向内凹陷第一阶，逆时针转动）】72 高频频谱齿 + 24 纯白空心三角冠环 + 48 点阵 -->
      <svg class="bot-ring-layer bot-ring-2" viewBox="0 0 240 240" focusable="false">
        <circle cx="120" cy="120" r="67.5" fill="none" stroke="rgba(96,216,255,0.48)" stroke-width="1.05"/>
        <circle cx="120" cy="120" r="65.2" fill="none" stroke="rgba(218,244,255,0.24)" stroke-width="0.7" stroke-dasharray="14 6 3 6"/>
        <path d="M 74 70 A 68 68 0 0 1 174 78" fill="none" stroke="#7ce8ff" stroke-width="1.75" stroke-linecap="round" opacity="0.82"/>
        <path d="M 164 170 A 68 68 0 0 1 68 164" fill="none" stroke="#4be2ff" stroke-width="1.5" stroke-linecap="round" opacity="0.76"/>
        ${GEO.midWaveTicks}
        ${GEO.whiteTriangles}
        ${GEO.midInnerDots}
      </svg>

      <!-- 【第 3 圈 · 内层（最深凹陷核心，顺时针转动）】红青双微珠环 + 四方位深红棱镜 + 星尘散点环 + 精密十字线 -->
      <svg class="bot-ring-layer bot-ring-3" viewBox="0 0 240 240" focusable="false">
        <circle cx="120" cy="120" r="45.2" fill="none" stroke="rgba(216,54,76,0.52)" stroke-width="0.95" stroke-dasharray="3 3"/>
        <circle cx="120" cy="120" r="37.8" fill="none" stroke="rgba(128,224,255,0.58)" stroke-width="1.15"/>
        <circle cx="120" cy="120" r="28.5" fill="none" stroke="rgba(196,240,255,0.42)" stroke-width="0.9" stroke-dasharray="18 9"/>
        <line x1="88" y1="120" x2="152" y2="120" stroke="rgba(140,224,255,0.34)" stroke-width="0.75"/>
        <line x1="120" y1="88" x2="120" y2="152" stroke="rgba(140,224,255,0.34)" stroke-width="0.75"/>
        <circle cx="105" cy="108" r="2.2" fill="#e6f8ff" opacity="0.9"/>
        <circle cx="136" cy="106" r="1.7" fill="#7ce8ff" opacity="0.86"/>
        ${GEO.innerMicroRing}
        ${GEO.crimsonPrisms}
        ${GEO.innerCoreScatter}
      </svg>

      <!-- 【深井能源核心与发言反馈层】纯白核心 + 24 根径向声波光栅 + 双层脉冲波纹 -->
      <svg class="bot-core-layer" viewBox="0 0 240 240" focusable="false">
        <circle class="bot-voice-wave w1" cx="120" cy="120" r="16" fill="none" stroke="#6ee8ff" stroke-width="1.8"/>
        <circle class="bot-voice-wave w2" cx="120" cy="120" r="16" fill="none" stroke="#ffffff" stroke-width="1.3"/>
        <g class="bot-voice-ring">${GEO.voiceSpokes}</g>
        <circle class="bot-core-halo" cx="120" cy="120" r="17.5" fill="url(#${coreGlowId})"/>
        <circle cx="120" cy="120" r="12.2" fill="rgba(4,16,32,0.72)" stroke="rgba(186,240,255,0.88)" stroke-width="1.1"/>
        <circle class="bot-core-nucleus" cx="120" cy="120" r="7.4" fill="#ffffff"/>
        <circle cx="120" cy="120" r="3.2" fill="#d4f6ff"/>
      </svg>
    </span>
  `;
}
