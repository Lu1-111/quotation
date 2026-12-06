/* Mind Galaxy —— 三维承重星图
   自研透视投影，不依赖 three.js。
   - 支持静态演示图与实时 `/v1` confirmedGraph 同版本动态更新（含空图安全态）
   - 先按信念区和依赖深度撒点，再做少量力导向松弛
   - WASD / 拖动转视角 / 点击节点并绑定 focusRef.nodeId
   - 手机端：单指拖动转视角，点击节点
*/

import { graph as staticGraph } from "./quotation-case.js";

import { createAtlasOrbits, layoutAtlasOrbits } from "./atlas-orbits.js?v=6";
import { createDeepSky } from "./deep-sky.js?v=7";
import { createStellarRenderer } from "./stellar-surface.js?v=15";
import { atlasFlightPose, atlasHomeCamera, atlasInspectCamera, atlasMovementPose, stellarWorldRadius } from "./atlas-framing.js";
import { createPlanetSurface, drawPlanetPhase, getPlanetAtmosphereTint, getPlanetRingSpec, prewarmPlanetSurface } from "./planet-surface.js?v=6";

const TAU = Math.PI * 2;
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");

/** 为画布文字叠加深色描边，防止在明亮星云与主星光晕上发虚难读 */
function fillOutlinedText(ctx, text, x, y, maxWidth) {
  ctx.save();
  ctx.shadowBlur = 0;
  ctx.lineJoin = "round";
  ctx.lineWidth = 3;
  ctx.strokeStyle = "rgba(3,6,14,.78)";
  if (maxWidth !== undefined) {
    ctx.strokeText(text, x, y, maxWidth);
  } else {
    ctx.strokeText(text, x, y);
  }
  ctx.restore();
  if (maxWidth !== undefined) {
    ctx.fillText(text, x, y, maxWidth);
  } else {
    ctx.fillText(text, x, y);
  }
}

const CLUSTERS = {
  1: { name: "推荐确实拓宽过我", color: [255, 210, 122] },
  2: { name: "选择权", color: [150, 190, 255] },
  3: { name: "怎样才算数", color: [170, 225, 205] },
  4: { name: "从别人那里听见", color: [255, 190, 160] },
};

const PUBLIC_RELATION_VISUALS = {
  claim: { slot: 1, label: "当前句子", color: [255, 210, 122], edgeColor: "rgba(255,210,122,.6)" },
  supports: { slot: 3, label: "支持依据", color: [148, 226, 190], edgeColor: "rgba(148,226,190,.62)" },
  refutes: { slot: 4, label: "反驳依据", color: [255, 146, 126], edgeColor: "rgba(255,146,126,.68)" },
  qualifies: { slot: 2, label: "限定依据", color: [150, 194, 255], edgeColor: "rgba(150,194,255,.65)" },
  unknown: { slot: 2, label: "待定依据", color: [200, 210, 228], edgeColor: "rgba(196,208,228,.45)" },
};

const CLUSTER_LABEL_MAP = {
  recommendation_interest: { slot: 1, label: "推荐与兴趣" },
  remote_work_efficiency: { slot: 2, label: "远程与协作" },
  model_deployment: { slot: 3, label: "模型与部署" },
  software_testing: { slot: 4, label: "测试与质量" },
  factory_shift_policy: { slot: 3, label: "排班与制度" },
  general_claim: { slot: 2, label: "通用主张" },
  default: { slot: 1, label: "已确认判断" },
};

/* 四个信念区在三维空间里的锚点 */
const CENTERS = {
  1: { x: -210, y: 120, z: 80 },
  2: { x: 230, y: 70, z: 160 },
  3: { x: 70, y: -170, z: -190 },
  4: { x: -230, y: -80, z: -170 },
};

const HOME = { x: 0, y: 30, z: 820, yaw: 0, pitch: -0.05 };
const FOV = (55 * Math.PI) / 180;
const NEAR = 8;

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashString(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function clamp(v, a, b) {
  return Math.min(b, Math.max(a, v));
}

function resolveClusterInfo(rawCluster) {
  if (typeof rawCluster === "number" && CLUSTERS[rawCluster]) {
    return { slot: rawCluster, label: CLUSTERS[rawCluster].name };
  }
  const key = String(rawCluster || "default");
  if (CLUSTER_LABEL_MAP[key]) {
    return CLUSTER_LABEL_MAP[key];
  }
  const slot = (hashString(key) % 4) + 1;
  const label = key.startsWith("topic_") ? key.slice(6) : key;
  return { slot, label };
}

function deriveDisplayName(node) {
  if (node.name && node.name !== node.id) {
    return node.name;
  }
  const raw = String(node.text || node.id || "")
    .replace(/^(?:本人经历（轮次\s*[^）]+）：|本人确认适用条件（轮次\s*[^）]+）：|阶段性限定结论（轮次\s*[^）]+）：|本人基础判断：|本人依据判断（轮次\s*[^）]+）：)/, "")
    .trim();
  if (!raw) return node.id;
  return raw.length > 14 ? `${raw.slice(0, 14)}…` : raw;
}

function normalizeGraphNodes(sourceNodes) {
  if (!Array.isArray(sourceNodes) || sourceNodes.length === 0) return [];
  return sourceNodes.map((raw) => {
    const info = resolveClusterInfo(raw.cluster);
    return {
      ...raw,
      id: String(raw.id),
      cluster: info.slot,
      clusterLabel: info.label,
      name: deriveDisplayName(raw),
      text: String(raw.text || ""),
      S: Number.isFinite(Number(raw.S)) ? Number(raw.S) : 0,
      d: Number.isFinite(Number(raw.d)) ? Number(raw.d) : 0,
      deps: Array.isArray(raw.deps) ? raw.deps.slice() : [],
      evidenceIds: Array.isArray(raw.evidenceIds) ? raw.evidenceIds.slice() : [],
    };
  });
}

/* ---------- 布局：簇内按依赖深度铺开，再做一次轻量松弛（兼容 0 节点空图与小图） ---------- */
function layout(sourceNodes) {
  const nodes = normalizeGraphNodes(sourceNodes);
  if (nodes.length === 0) {
    return { nodes: [], clusterCenters: {}, dependents: new Map() };
  }

  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    const c = n.center ?? (nodes.length <= 6
      ? { x: (i - (nodes.length - 1) / 2) * 140, y: (n.d || 0) * 110 - 40, z: (i % 2 === 0 ? 1 : -1) * 55 }
      : (CENTERS[n.cluster] || { x: 0, y: 0, z: 0 }));
    const rng = mulberry32(hashString(n.id));
    const angle = rng() * TAU;
    const depth = (n.d || 0) * 34 + rng() * 46 + 18;
    n.pos = {
      x: c.x + Math.cos(angle) * (nodes.length <= 6 ? 26 : depth),
      y: c.y + (rng() - 0.5) * (nodes.length <= 6 ? 32 : 90) + (n.d || 0) * 5,
      z: c.z + Math.sin(angle) * (nodes.length <= 6 ? 26 : depth),
    };
    n.vel = { x: 0, y: 0, z: 0 };
  }

  const index = new Map(nodes.map((n, i) => [n.id, i]));
  const iterations = nodes.length <= 2 ? 40 : 160;

  for (let iter = 0; iter < iterations; iter++) {
    const fx = new Float32Array(nodes.length);
    const fy = new Float32Array(nodes.length);
    const fz = new Float32Array(nodes.length);

    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        let dx = nodes[i].pos.x - nodes[j].pos.x;
        let dy = nodes[i].pos.y - nodes[j].pos.y;
        let dz = nodes[i].pos.z - nodes[j].pos.z;
        const d2 = dx * dx + dy * dy + dz * dz + 220;
        const f = 5600 / d2;
        const inv = 1 / Math.sqrt(d2);
        dx *= inv;
        dy *= inv;
        dz *= inv;
        fx[i] += dx * f;
        fy[i] += dy * f;
        fz[i] += dz * f;
        fx[j] -= dx * f;
        fy[j] -= dy * f;
        fz[j] -= dz * f;
      }
    }

    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      for (const dep of n.deps) {
        const j = index.get(dep);
        if (j == null) continue;
        let dx = nodes[j].pos.x - n.pos.x;
        let dy = nodes[j].pos.y - n.pos.y;
        let dz = nodes[j].pos.z - n.pos.z;
        const d = Math.hypot(dx, dy, dz) || 1;
        const f = (d - 92) * 0.012;
        dx /= d;
        dy /= d;
        dz /= d;
        fx[i] += dx * f;
        fy[i] += dy * f;
        fz[i] += dz * f;
        fx[j] -= dx * f;
        fy[j] -= dy * f;
        fz[j] -= dz * f;
      }
    }

    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      const c = n.center ?? CENTERS[n.cluster] ?? { x: 0, y: 0, z: 0 };
      if (n.center || nodes.length > 6) {
        fx[i] += (c.x - n.pos.x) * 0.0026;
        fy[i] += (c.y - n.pos.y) * 0.0026;
        fz[i] += (c.z - n.pos.z) * 0.0026;
      }
      fx[i] -= n.pos.x * 0.0004;
      fy[i] -= n.pos.y * 0.0004;
      fz[i] -= n.pos.z * 0.0004;
    }

    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      n.vel.x = (n.vel.x + fx[i]) * 0.82;
      n.vel.y = (n.vel.y + fy[i]) * 0.82;
      n.vel.z = (n.vel.z + fz[i]) * 0.82;
      n.pos.x += n.vel.x;
      n.pos.y += n.vel.y;
      n.pos.z += n.vel.z;
    }
  }

  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (const n of nodes) {
    cx += n.pos.x;
    cy += n.pos.y;
    cz += n.pos.z;
  }
  cx /= nodes.length;
  cy /= nodes.length;
  cz /= nodes.length;

  let maxR = 1;
  for (const n of nodes) {
    n.pos.x -= cx;
    n.pos.y -= cy;
    n.pos.z -= cz;
    maxR = Math.max(maxR, Math.hypot(n.pos.x, n.pos.y, n.pos.z));
  }

  const targetRadius = nodes.length === 1 ? 0 : Math.min(400, 120 + nodes.length * 24);
  const scale = maxR > 0 ? targetRadius / maxR : 1;
  for (const n of nodes) {
    n.pos.x *= scale;
    n.pos.y *= scale;
    n.pos.z *= scale;
    delete n.vel;
  }

  /* 预设主星（恒星）锚定于星域中心，并确保其余普通星球处于主星预留禁区之外 */
  const fixedStar = nodes.find((n) => n.isMainStar);
  if (fixedStar) {
    const reserveR = Math.max(76, Number(fixedStar.reserveRadius) || 96);
    fixedStar.pos.x = 0;
    fixedStar.pos.y = 0;
    fixedStar.pos.z = 0;
    for (const n of nodes) {
      if (n === fixedStar) continue;
      const dist = Math.hypot(n.pos.x, n.pos.y, n.pos.z);
      if (dist < reserveR) {
        let h = 13;
        for (let i = 0; i < n.id.length; i += 1) h = (h * 31 + n.id.charCodeAt(i)) >>> 0;
        const a = ((h % 360) * Math.PI) / 180;
        const dx = dist > 1 ? n.pos.x / dist : Math.cos(a);
        const dy = dist > 1 ? n.pos.y / dist : Math.sin(a * 1.7) * 0.35;
        const dz = dist > 1 ? n.pos.z / dist : Math.sin(a);
        const norm = Math.hypot(dx, dy, dz) || 1;
        n.pos.x = (dx / norm) * (reserveR + 22);
        n.pos.y = (dy / norm) * (reserveR + 22);
        n.pos.z = (dz / norm) * (reserveR + 22);
      }
    }
  }

  /* 绕主星均匀分布：按簇分扇区，簇内按半径均匀铺开；主星固定在中心 */
  if (!nodes.some((n) => n.center)) {
    let main = nodes[0];
    for (const n of nodes) {
      if (n.S > main.S) main = n;
    }

    const groups = new Map();
    for (const n of nodes) {
      if (n === main) continue;
      const key = n.domainIndex ?? n.cluster ?? 0;
      const arr = groups.get(key) || [];
      arr.push(n);
      groups.set(key, arr);
    }

    const entries = [...groups.entries()]
      .filter(([, arr]) => arr.length > 0)
      .map(([key, arr]) => {
        let sx = 0;
        let sz = 0;
        for (const n of arr) {
          sx += n.pos.x - main.pos.x;
          sz += n.pos.z - main.pos.z;
        }
        return {
          key,
          arr,
          theta: Math.atan2(sz, sx),
          items: arr
            .map((n) => ({
              n,
              r: Math.hypot(n.pos.x - main.pos.x, n.pos.z - main.pos.z),
            }))
            .sort((a, b) => a.r - b.r),
        };
      })
      .sort((a, b) => a.theta - b.theta);

    const total = entries.reduce((sum, g) => sum + g.arr.length, 0);
    if (total > 0) {
      let cursor = entries[0].theta;
      for (const g of entries) {
        const width = (g.arr.length / total) * TAU;
        g.items.forEach((it, i) => {
          const theta = cursor + ((i + 0.5) / g.items.length) * width;
          it.n.pos.x = main.pos.x + Math.cos(theta) * it.r;
          it.n.pos.z = main.pos.z + Math.sin(theta) * it.r;
        });
        cursor += width;
      }
    }

    /* 让所有其他星星的质心落在主星上，云团视觉居中 */
    let sx = 0;
    let sy = 0;
    let sz = 0;
    let count = 0;
    for (const n of nodes) {
      if (n === main) continue;
      sx += n.pos.x;
      sy += n.pos.y;
      sz += n.pos.z;
      count++;
    }
    if (count > 0) {
      const dx = main.pos.x - sx / count;
      const dy = main.pos.y - sy / count;
      const dz = main.pos.z - sz / count;
      for (const n of nodes) {
        if (n === main) continue;
        n.pos.x += dx;
        n.pos.y += dy;
        n.pos.z += dz;
      }
    }
  }

  const clusterCenters = {};
  for (const n of nodes) {
    const c = (clusterCenters[n.domainIndex ?? n.cluster] ||= { x: 0, y: 0, z: 0, count: 0, domain: n.domain });
    c.x += n.pos.x;
    c.y += n.pos.y;
    c.z += n.pos.z;
    c.count++;
  }
  for (const c of Object.values(clusterCenters)) {
    c.x /= c.count;
    c.y /= c.count;
    c.z /= c.count;
  }

  const dependents = new Map(nodes.map((n) => [n.id, []]));
  for (const n of nodes) {
    for (const dep of n.deps) {
      const list = dependents.get(dep);
      if (list) list.push(n);
    }
  }

  return { nodes, clusterCenters, dependents };
}

/* ---------- 辉光贴图 ---------- */
export function layoutAtlasPreview(sourceNodes, skyId) {
  const { nodes } = layout(sourceNodes);
  layoutAtlasOrbits(nodes, skyId);
  return nodes;
}

function makeGlow(color, size = 64) {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d");
  const grad = g.createRadialGradient(
    size / 2, size / 2, 0,
    size / 2, size / 2, size / 2
  );
  grad.addColorStop(0, `rgba(${color[0]},${color[1]},${color[2]},.95)`);
  grad.addColorStop(0.22, `rgba(${color[0]},${color[1]},${color[2]},.38)`);
  grad.addColorStop(0.6, `rgba(${color[0]},${color[1]},${color[2]},.08)`);
  grad.addColorStop(1, `rgba(${color[0]},${color[1]},${color[2]},0)`);
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  return c;
}

/* 紫粉色的连续旋涡光场；不包含独立星点或闭合的行星环。 */
function makeVortexCloud(size = 256) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const context = canvas.getContext("2d");
  const image = context.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (x + 0.5 - size / 2) / (size / 2);
      const dy = (y + 0.5 - size / 2) / (size / 2);
      const radius = Math.hypot(dx, dy);
      if (radius >= 1) continue;
      const angle = Math.atan2(dy, dx);
      const spiral = 2 * angle + 9.5 * Math.log(radius + 0.13);
      const arm = Math.pow(0.5 + 0.5 * Math.cos(spiral), 2.4);
      const filament = Math.pow(0.5 + 0.5 * Math.cos(spiral * 3 + radius * 16), 5);
      const blend = clamp((radius - 0.06) / 0.24, 0, 1);
      const angularBlend = blend * blend * (3 - 2 * blend);
      const grain = 0.72 + 0.16 * Math.sin(x * 0.23 + y * 0.11)
        + 0.12 * Math.sin(x * 0.57 - y * 0.31);
      const envelope = Math.pow(1 - radius, 1.05);
      const density = clamp(envelope * (
        0.22 + 0.67 * (0.5 + (arm - 0.5) * angularBlend)
        + 0.16 * (0.5 + (filament - 0.5) * angularBlend)
      ) * grain, 0, 1);
      const index = (y * size + x) * 4;
      image.data[index] = Math.round(124 + 96 * (1 - radius) + 20 * arm);
      image.data[index + 1] = Math.round(52 + 93 * (1 - radius) + 23 * arm);
      image.data[index + 2] = Math.round(220 + 28 * arm);
      image.data[index + 3] = Math.round(density * 205);
    }
  }
  context.putImageData(image, 0, 0);
  return canvas;
}

function blurSprite(source, radius) {
  const canvas = document.createElement("canvas");
  canvas.width = source.width;
  canvas.height = source.height;
  const context = canvas.getContext("2d");
  context.filter = `blur(${radius}px)`;
  context.drawImage(source, 0, 0);
  return canvas;
}

function makeStars(count) {
  const rng = mulberry32(20261122);
  const out = [];
  for (let i = 0; i < count; i++) {
    const r = 700 + rng() * 2400;
    const theta = rng() * TAU;
    const phi = Math.acos(2 * rng() - 1);
    out.push({
      x: r * Math.sin(phi) * Math.cos(theta),
      y: r * Math.cos(phi) * 0.62,
      z: r * Math.sin(phi) * Math.sin(theta),
      a: 0.12 + rng() * 0.5,
      s: rng() < 0.07 ? 1.8 : rng() < 0.4 ? 1.15 : 0.8,
      gold: rng() < 0.12,
      phase: rng() * TAU,
      speed: 0.54 + rng() * 1.86,
      sparkle: rng() < 0.03,
    });
  }
  return out;
}

function makeDust(count) {
  const rng = mulberry32(20261123);
  const out = [];
  for (let i = 0; i < count; i++) {
    const r = 60 + Math.pow(rng(), 0.7) * 760;
    const theta = rng() * TAU;
    out.push({
      x: Math.cos(theta) * r,
      y: (rng() - 0.5) * (70 + r * 0.12),
      z: Math.sin(theta) * r,
      a: 0.06 + rng() * 0.22,
      s: 0.6 + rng() * 0.9,
      gold: rng() < 0.2,
      phase: rng() * TAU,
      speed: 0.36 + rng() * 1.02,
    });
  }
  return out;
}

/* 螺旋尘埃粒子：围绕大主星做盘状螺旋分布，3D 坐标，支持差速旋转 */
function makeSwirlDust(count) {
  const rng = mulberry32(20261129);
  const ARMS = 3;
  const out = [];
  for (let i = 0; i < count; i++) {
    const r = 55 + Math.pow(rng(), 0.7) * 585;
    const arm = Math.floor(rng() * ARMS);
    const armBase = (arm / ARMS) * TAU;
    const spread = (rng() - 0.5) * 0.55;
    const theta = armBase + spread + r * 0.006;
    out.push({
      r,
      theta,
      y: (rng() - 0.5) * (46 + r * 0.16),
      a: 0.2 + rng() * 0.5,
      s: rng() < 0.07 ? 1.7 : rng() < 0.5 ? 1.1 : 0.8,
      gold: rng() < 0.24,
      phase: rng() * TAU,
      speed: 1 - (r / 640) * 0.6,
      wobble: 8 + rng() * 26,
    });
  }
  return out;
}

/* 噪点散布：更大范围，稀疏散布在大主星周围 */
function makeHaloNoise(count) {
  const rng = mulberry32(20261130);
  const out = [];
  for (let i = 0; i < count; i++) {
    const r = 200 + rng() * 900;
    const theta = rng() * TAU;
    const phi = Math.acos(2 * rng() - 1);
    out.push({
      x: r * Math.sin(phi) * Math.cos(theta),
      y: r * Math.cos(phi) * 0.6,
      z: r * Math.sin(phi) * Math.sin(theta),
      a: 0.12 + rng() * 0.4,
      s: 0.85,
      gold: rng() < 0.18,
      phase: rng() * TAU,
      speed: 0.4 + rng() * 0.9,
    });
  }
  return out;
}

/* ---------- 主入口 ---------- */
export function createGalaxy({
  canvas,
  card,
  cardCluster,
  cardName,
  cardText,
  cardMeta,
  cardClose,
  hint,
  onBindFocusNode = null,
  onLocateEvidence = null,
}) {
  const ctx = canvas.getContext("2d");
  let nodes = [];
  let publicEdges = [];
  let clusterCenters = {};
  let dependents = new Map();
  let mainIds = new Set();
  let neighbors = new Map();
  let connectedMains = new Map();
  let nodeById = new Map();
  let isLiveMode = false;
  let isPublicMode = false;
  let knowledgeSources = null;
  const pointSources = document.getElementById("knowledgeSources");
  let currentGraphVersion = 0;
  let boundFocusNodeId = null;
  let evidenceMap = new Map();

  const collapsedMains = new Map();
  const absorbedStars = new Map();
  const rewindingMains = new Map();
  const returningStars = new Map();

  const collapseButton = document.getElementById("nodeCardCollapse");
  const rewindButton = document.getElementById("nodeCardRewind");
  const focusButton = document.getElementById("nodeCardFocus");
  const locateCitationButton = document.getElementById("nodeCardLocateCitation");
  const cardNodeIdEl = document.getElementById("cardNodeId");
  const cardEvidenceEl = document.getElementById("cardEvidence");
  const galaxyUserEl = document.getElementById("galaxyUser");
  const galaxyEmptyEl = document.getElementById("galaxyEmpty");
  const resetButton = document.getElementById("galaxyReset");

  const COLLAPSE_MS = 1150;
  const LINK_REVEAL_MS = 700;
  const collapseDuration = () => (reduceMotion.matches ? 1 : COLLAPSE_MS);

  /* 按颜色排序，绘制时 fillStyle 每帧只切换一两次 */
  const byGold = (a, b) => (a.gold ? 1 : 0) - (b.gold ? 1 : 0);
  const stars = makeStars(1300).sort(byGold);
  const dust = makeDust(340).sort(byGold);
  const swirlDust = makeSwirlDust(3600).sort(byGold);
  const haloNoise = makeHaloNoise(2400).sort(byGold);
  let vortexSprites = null;
  function getVortexSprites() {
    if (!vortexSprites) {
      const vortexCloud = makeVortexCloud();
      vortexSprites = {
        soft: blurSprite(vortexCloud, 4),
        haze: blurSprite(vortexCloud, 9),
      };
    }
    return vortexSprites;
  }
  const sprites = {
    1: makeGlow(CLUSTERS[1].color),
    2: makeGlow(CLUSTERS[2].color),
    3: makeGlow(CLUSTERS[3].color),
    4: makeGlow(CLUSTERS[4].color),
    supports: makeGlow(PUBLIC_RELATION_VISUALS.supports.color),
    refutes: makeGlow(PUBLIC_RELATION_VISUALS.refutes.color),
    qualifies: makeGlow(PUBLIC_RELATION_VISUALS.qualifies.color),
    unknown: makeGlow(PUBLIC_RELATION_VISUALS.unknown.color),
    white: makeGlow([232, 238, 248]),
    gold: makeGlow([255, 210, 122]),
  };
  const coreSprite = makeGlow([255, 255, 255], 32);

  const camera = { ...HOME };
  let sky;
  let skyId = "";
  let skyOrigin = { x: 0, y: 0, z: 0 };
  let skyDistance = HOME.z;
  let inspectionOrigin = null;
  let starInspected = false;
  let stellarBand = 'white';
  let primaryRadius = 0;
  let atlasHome = null;
  let stellarRenderer;
  let sampleOrbit = null;
  let sceneTime = 0;
  let motionEnabled = !reduceMotion.matches;
  let motionOverride = false;
  const motionButton = document.getElementById("galaxyMotion");
  function updateMotionButton() {
    if (motionButton) motionButton.textContent = motionEnabled ? "暂停动态" : "播放动态";
  }
  updateMotionButton();
  motionButton?.addEventListener("click", () => {
    motionOverride = true;
    motionEnabled = !motionEnabled;
    updateMotionButton();
  });
  reduceMotion.addEventListener("change", () => {
    if (!motionOverride) motionEnabled = !reduceMotion.matches;
    updateMotionButton();
  });
  document.addEventListener("visibilitychange", () => {
    last = performance.now();
    if (document.hidden) {
      keys.clear();
      touchPoints.clear();
      pinchDistance = 0;
      stopCameraMotion();
    }
  });
  const keys = new Set();
  const velocity = { x: 0, y: 0, z: 0 };
  const touchPoints = new Map();
  let pinchDistance = 0;
  let zoomRemaining = 0;

  function stopCameraMotion() {
    velocity.x = velocity.y = velocity.z = 0;
    zoomRemaining = 0;
  }

  function interruptFlight() {
    if (!cameraReturn) return;
    cameraReturn = null;
    if (resetButton) {
      resetButton.disabled = false;
      resetButton.textContent = "↺ 复位星图";
    }
  }
  let W = 0;
  let H = 0;
  let focal = 1;
  let running = false;
  let raf = 0;
  let last = 0;
  let selected = null;
  let hovered = null;
  let hoverPoint = null;
  let projected = [];
  let lastOverlay = null;
  let dragging = false;
  let pointerId = null;
  let downX = 0;
  let downY = 0;
  let downAt = 0;
  let downNode = null;
  let moved = 0;
  let hintTimer = 0;
  let cameraReturn = null;
  let orbitAngle = 0;
  let mainStarId = null;
  let selectedAt = 0;

  // 真正的 3D 空间体积星云雾（与恒星光照系统联动，按深度 z 排序，覆盖全三维星球域并在最外缘柔滑淡出）
  let volumeFogSprites = null;
  let volumeFogWarmSprite = null;
  let volumeFogField = [];
  let volumeFogFadeStart = 600;
  let volumeFogOuterRadius = 1200;

  function makeNebulaCloudSprite(r, g, b, seedNum, intensityScale = 1) {
    const size = 256;
    const c = document.createElement("canvas");
    c.width = c.height = size;
    const g2 = c.getContext("2d");
    const rng = mulberry32(seedNum);
    const half = size / 2;

    for (let k = 0; k < 20; k++) {
      const ang = rng() * TAU;
      const dist = (rng() ** 0.82) * half * 0.46;
      const cx = half + Math.cos(ang) * dist;
      const cy = half + Math.sin(ang) * dist;
      const rad = half * (0.30 + rng() * 0.36);
      const alpha = (0.14 + rng() * 0.14) * intensityScale;
      const grad = g2.createRadialGradient(cx, cy, 0, cx, cy, rad);
      grad.addColorStop(0, `rgba(${r},${g},${b},${alpha.toFixed(3)})`);
      grad.addColorStop(0.38, `rgba(${Math.round(r * 0.9)},${Math.round(g * 0.92)},${Math.round(b * 0.96)},${(alpha * 0.56).toFixed(3)})`);
      grad.addColorStop(0.74, `rgba(${Math.round(r * 0.7)},${Math.round(g * 0.74)},${Math.round(b * 0.88)},${(alpha * 0.18).toFixed(3)})`);
      grad.addColorStop(1, `rgba(${r},${g},${b},0)`);
      g2.fillStyle = grad;
      g2.beginPath();
      g2.arc(cx, cy, rad, 0, TAU);
      g2.fill();
    }
    g2.globalCompositeOperation = "destination-in";
    const mask = g2.createRadialGradient(half, half, half * 0.14, half, half, half);
    mask.addColorStop(0, "rgba(0,0,0,1)");
    mask.addColorStop(0.62, "rgba(0,0,0,0.74)");
    mask.addColorStop(1, "rgba(0,0,0,0)");
    g2.fillStyle = mask;
    g2.fillRect(0, 0, size, size);
    g2.globalCompositeOperation = "source-over";
    return c;
  }

  function getVolumeFogSprites() {
    if (volumeFogSprites) return volumeFogSprites;
    const palettes = [
      [62, 124, 238],  // 深空靛蓝星云
      [138, 76, 218],  // 神秘曜石紫星云
      [44, 166, 198],  // 幽邃极光青云
      [96, 148, 228],  // 星际银蓝薄雾
      [172, 92, 194],  // 深空紫绯星云
    ];
    volumeFogSprites = palettes.map(([r, g, b], idx) =>
      makeNebulaCloudSprite(r, g, b, 91031 + idx * 7919, 1.05),
    );
    volumeFogWarmSprite = makeNebulaCloudSprite(255, 184, 102, 77319, 1.18);
    return volumeFogSprites;
  }

  function buildVolumetricFogField() {
    volumeFogField = [];
    if (!skyId) return;
    const spritesList = getVolumeFogSprites();
    const rng = mulberry32(hashString(`vol-fog:${skyId}`));
    const unitR = Math.max(48, primaryRadius || 68);

    // 动态测量当前星域所有三维倾斜轨道行星的最大空间半径，确保星云完整包覆全域并略大于最外层星球
    let maxPlanetDist = unitR * 10.2;
    for (const n of nodes) {
      if (n.isMainStar) continue;
      const p = n.orbitPos || n.pos;
      if (!p) continue;
      const d = Math.hypot(p.x - skyOrigin.x, p.y - skyOrigin.y, p.z - skyOrigin.z);
      if (d > maxPlanetDist) maxPlanetDist = d;
    }

    const innerR = unitR * 1.9;
    const outerR = Math.max(maxPlanetDist * 1.54, unitR * 17.0);
    // 在最外层行星轨道范围（0.95 × maxPlanetDist）以内维持完整饱满的体积雾，
    // 越过最外层星球后在 [0.95× -> 1.54× maxPlanetDist] 宽过渡带内丝滑淡入深空背景
    volumeFogFadeStart = maxPlanetDist * 0.95;
    volumeFogOuterRadius = outerR;

    const total = 118;
    const coreCount = 60;
    const spanScale = clamp(maxPlanetDist / (unitR * 10.5), 0.98, 1.95);

    for (let i = 0; i < total; i++) {
      const isOuterRim = i >= coreCount;
      const arm = i % 3;

      // 球坐标全三维空间分布：内中层包覆全部高倾角行星，外缘过渡壳延伸至 1.54 × 最远行星半径并柔和消散
      let radialDist;
      if (!isOuterRim) {
        const u = rng() ** 0.75;
        radialDist = innerR + u * (maxPlanetDist * 1.12 - innerR);
      } else {
        const u = rng() ** 0.82;
        radialDist = maxPlanetDist * 0.94 + u * (outerR - maxPlanetDist * 0.94);
      }

      // 覆盖上下南北半球（高倾角轨道达 66°，sinPhi 取 [-0.96, +0.96] 避免南北两极出现星云空洞）
      const rawLat = (rng() * 2 - 1);
      const sinPhi = Math.sign(rawLat) * Math.pow(Math.abs(rawLat), isOuterRim ? 0.86 : 1.04) * 0.96;
      const cosPhi = Math.sqrt(Math.max(0.05, 1 - sinPhi * sinPhi));

      const horizDist = radialDist * cosPhi;
      const elev = radialDist * sinPhi;
      const baseTheta = (arm * TAU) / 3 + (radialDist / unitR) * 0.16 + (rng() - 0.5) * 1.95;

      // 外缘云团尺寸略大且柔和铺展，在外边界过渡带与银河背景自然融合
      const sizeBase = isOuterRim ? (3.8 + rng() * 4.4) : (2.7 + rng() * 3.8);
      const alphaBase = isOuterRim ? (0.054 + rng() * 0.042) : (0.056 + rng() * 0.044);

      volumeFogField.push({
        spriteIdx: Math.floor(rng() * spritesList.length),
        dist: horizDist,
        baseTheta,
        elev,
        orbitSpeed: (0.0018 + rng() * 0.0034) * (rng() < 0.5 ? 1 : -1),
        worldRadius: unitR * sizeBase * spanScale,
        baseAlpha: alphaBase,
        roll: rng() * TAU,
        rollSpeed: (rng() - 0.5) * 0.016,
        stretch: 1.08 + rng() * 0.46,
        phase: rng() * TAU,
      });
    }
  }

  function isAtAtlasHome() {
    return atlasHome && Math.hypot(camera.x - atlasHome.x, camera.y - atlasHome.y, camera.z - atlasHome.z) < .01
      && Math.cos(camera.yaw - atlasHome.yaw) > .999999 && Math.abs(camera.pitch - atlasHome.pitch) < .001;
  }

  function rebuildGraphState(sourceNodes, options = {}) {
    const frameUpdatedMap = running && skyId && skyId === options.skyId && !cameraReturn &&
      (isAtAtlasHome() || nodes.length === 0);
    const previousRadius = selected && worldRadius(selected);
    isLiveMode = Boolean(options.live);
    isPublicMode = Boolean(options.publicMode);
    knowledgeSources = options.knowledgeSources ?? null;
    const nextSky = options.skyId || "";
    if (nextSky !== skyId) {
      inspectionOrigin = null;
      clearSelection();
      orbitAngle = 0;
    }
    skyId = nextSky;
    publicEdges = Array.isArray(options.edges) ? options.edges.slice() : [];
    currentGraphVersion = Number.isInteger(options.graphVersion) ? options.graphVersion : 0;
    boundFocusNodeId = options.boundFocusNodeId ?? null;
    evidenceMap = new Map(
      (Array.isArray(options.evidenceIndex) ? options.evidenceIndex : []).map((ev) => [
        ev.id || ev.evidenceId,
        ev,
      ]),
    );

    projected = [];
    const laidOut = layout(sourceNodes);
    nodes = laidOut.nodes;
    if (skyId) layoutAtlasOrbits(nodes, skyId);
    for (const n of nodes) n.orbitPos = { ...n.pos };
    clusterCenters = laidOut.clusterCenters;
    dependents = laidOut.dependents;
    calibrateSky();
    if (frameUpdatedMap && atlasHome) Object.assign(camera, atlasHome);

    const mainThreshold = isPublicMode ? 999 : (isLiveMode ? 1 : 5);
    mainIds = new Set(nodes.filter((n) => n.S >= mainThreshold).map((n) => n.id));
    neighbors = new Map(nodes.map((n) => [n.id, new Set()]));
    for (const n of nodes) {
      for (const dep of n.deps) {
        neighbors.get(n.id)?.add(dep);
        neighbors.get(dep)?.add(n.id);
      }
    }
    for (const edge of publicEdges) {
      if (edge.from && edge.to) {
        neighbors.get(edge.from)?.add(edge.to);
        neighbors.get(edge.to)?.add(edge.from);
      }
    }
    connectedMains = new Map(nodes.map((n) => [
      n.id,
      [...(neighbors.get(n.id) || [])].filter((id) => mainIds.has(id)),
    ]));
    nodeById = new Map(nodes.map((n) => [n.id, n]));

    collapsedMains.clear();
    absorbedStars.clear();
    rewindingMains.clear();
    returningStars.clear();

    for (const n of nodes) {
      const rng = mulberry32(hashString(n.id) ^ 0x9e3779b9);
      n.tw = { phase: rng() * TAU, speed: 0.84 + rng() * 1.56 };
    }

    if (galaxyUserEl) {
      if (knowledgeSources) {
        galaxyUserEl.textContent = `你的知识星图 · ${nodes.length} 个知识点 · v${currentGraphVersion}`;
      } else if (isPublicMode) {
        const evidenceCount = nodes.filter((n) => n.kind !== "claim").length;
        galaxyUserEl.textContent = evidenceCount > 0
          ? `本次讨论 · ${evidenceCount} 条依据`
          : "本次讨论 · 正在等待依据";
      } else if (isLiveMode) {
        galaxyUserEl.textContent = `合成演示模式 · ${nodes.length} 条已确认节点 · v${currentGraphVersion}`;
      } else {
        galaxyUserEl.textContent = `林行 · ${nodes.length} 条判断`;
      }
    }
    if (galaxyEmptyEl) {
      galaxyEmptyEl.hidden = !(isLiveMode && nodes.length === 0);
      galaxyEmptyEl.dataset.graphVersion = String(currentGraphVersion);
      const emptyTitleEl = galaxyEmptyEl.querySelector(".galaxy-empty-title");
      const emptyDescEl = galaxyEmptyEl.querySelector(".galaxy-empty-desc");
      if (knowledgeSources) {
        emptyTitleEl.textContent = "你的星图正等第一颗星";
        emptyDescEl.textContent = "更新工作台画像，或走完一场交锋，能核对的知识会留在这里。";
      } else if (emptyTitleEl) {
        emptyTitleEl.textContent = isPublicMode
          ? "这里还在等你的一句话"
          : `当前已确认图为空（v${currentGraphVersion}）`;
      }
      if (emptyDescEl && !knowledgeSources) {
        emptyDescEl.textContent = isPublicMode
          ? "回到对话里写下一句想说的话，找到的依据和关系就会慢慢点亮这片星图。"
          : "返回工作台输入句子并补充本人亲身事实后，已确认节点和支撑连线将实时呈现在星图中。";
      }
    }

    if (selected) {
      const refreshedSelected = nodeById.get(selected.id) || null;
      if (refreshedSelected) {
        const p = selected.orbitPos, q = refreshedSelected.orbitPos;
        if (skyId && (Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z) > .01 ||
            Math.abs(worldRadius(refreshedSelected) - previousRadius) > .01)) {
          inspectionOrigin = atlasHome && { ...atlasHome };
          inspect(refreshedSelected);
        }
        selectNode(refreshedSelected);
      } else clearSelection();
    }
  }

  // 默认先载入静态星图；一旦接入 /v1 实况会话，cover.js 会调用 setGraphData 同步同版图
  if (document.body.dataset.hostMode !== "workbench_debate") rebuildGraphState(staticGraph, { live: false, graphVersion: 0 });

  const ease = (p) => p * p * (3 - 2 * p);
  const progressSince = (start, now) => clamp((now - start) / collapseDuration(), 0, 1);
  const isMainCollapsed = (id) => collapsedMains.has(id) && !rewindingMains.has(id);

  /* 以「两星连线」为一条直径方向、尽量正对镜头的平面 */
  function makeAbsorbPlane(from, targetPos) {
    const dx = from.x - targetPos.x;
    const dy = from.y - targetPos.y;
    const dz = from.z - targetPos.z;
    const d = Math.hypot(dx, dy, dz);
    if (d < 1e-3) return null;

    const ux = dx / d;
    const uy = dy / d;
    const uz = dz / d;

    const mx = (from.x + targetPos.x) / 2;
    const my = (from.y + targetPos.y) / 2;
    const mz = (from.z + targetPos.z) / 2;

    /* 把相机方向投影到垂直于连线的平面内，让螺旋尽量正对观众 */
    let vx = camera.x - mx;
    let vy = camera.y - my;
    let vz = camera.z - mz;
    const dot = vx * ux + vy * uy + vz * uz;
    vx -= ux * dot;
    vy -= uy * dot;
    vz -= uz * dot;
    let vlen = Math.hypot(vx, vy, vz);
    if (vlen < 1e-4) {
      vx = -uy;
      vy = ux;
      vz = 0;
      vlen = Math.hypot(vx, vy, vz);
      if (vlen < 1e-4) {
        vx = 1;
        vy = 0;
        vz = 0;
        vlen = 1;
      }
    }
    vx /= vlen;
    vy /= vlen;
    vz /= vlen;

    return { d, ux, uy, uz, vx, vy, vz };
  }

  function absorbedPositionAt(n, absorption, progress) {
    const target = nodeById.get(absorption.target);
    if (!target) return n.pos;
    const from = absorption.from || n.pos;
    const k = ease(progress);
    const plane = absorption.plane;

    /* 兜底：没有平面信息时保留旧的锥形螺旋 */
    if (!plane) {
      const dx = from.x - target.pos.x;
      const dy = from.y - target.pos.y;
      const dz = from.z - target.pos.z;
      const angle = k * Math.PI * 1.7;
      const cs = Math.cos(angle);
      const sn = Math.sin(angle);
      return {
        x: target.pos.x + (dx * cs - dy * sn) * (1 - k),
        y: target.pos.y + (dx * sn + dy * cs) * (1 - k),
        z: target.pos.z + dz * (1 - k),
      };
    }

    /* 平面螺旋：半径从 d 收缩到 0，绕 1.45 圈 */
    const r = plane.d * Math.pow(1 - k, 1.15);
    const theta = k * TAU * 1.45;
    const cs = Math.cos(theta);
    const sn = Math.sin(theta);
    return {
      x: target.pos.x + (plane.ux * cs + plane.vx * sn) * r,
      y: target.pos.y + (plane.uy * cs + plane.vy * sn) * r,
      z: target.pos.z + (plane.uz * cs + plane.vz * sn) * r,
    };
  }

  function absorbedPosition(n, absorption, now) {
    return absorbedPositionAt(n, absorption, progressSince(absorption.start, now));
  }

  function returningPosition(n, returning, now) {
    const k = ease(progressSince(returning.start, now));
    const position = absorbedPositionAt(
      n, returning.absorption, returning.sourceProgress * (1 - k)
    );
    const origin = returning.absorption.from || n.pos;
    return {
      x: position.x + (n.pos.x - origin.x) * k,
      y: position.y + (n.pos.y - origin.y) * k,
      z: position.z + (n.pos.z - origin.z) * k,
    };
  }

  function collapseMain() {
    if (!selected || !mainIds.has(selected.id) || collapsedMains.has(selected.id) || cameraReturn) return;
    const now = performance.now();
    const center = selected;
    collapsedMains.set(center.id, now);
    for (const n of nodes) {
      if (mainIds.has(n.id) || absorbedStars.has(n.id)) continue;
      const mains = connectedMains.get(n.id) || [];
      if (mains.length && mains.includes(center.id) && mains.every(isMainCollapsed)) {
        const returning = returningStars.get(n.id);
        const from = returning ? returningPosition(n, returning, now) : n.pos;
        returningStars.delete(n.id);
        absorbedStars.set(n.id, {
          start: now,
          target: center.id,
          from,
          plane: makeAbsorbPlane(from, center.pos),
        });
      }
    }
    selectNode(center);
  }

  function rewindMains(ids, now) {
    const eligible = new Set(ids.filter((id) => collapsedMains.has(id) && !rewindingMains.has(id)));
    for (const id of eligible) {
      rewindingMains.set(id, {
        start: now,
        fromProgress: progressSince(collapsedMains.get(id), now),
      });
    }
    for (const n of nodes) {
      const absorption = absorbedStars.get(n.id);
      const cMains = connectedMains.get(n.id) || [];
      if (!absorption || !cMains.some((id) => eligible.has(id))) continue;
      if (!cMains.some((id) => !isMainCollapsed(id))) continue;
      const absorbedProgress = progressSince(absorption.start, now);
      returningStars.set(n.id, {
        start: now,
        absorption,
        sourceProgress: absorbedProgress,
        fromAlpha: 1 - absorbedProgress,
        fromScale: 1 - absorbedProgress * 0.9,
      });
      absorbedStars.delete(n.id);
    }
  }

  function rewindMain() {
    if (!selected || !collapsedMains.has(selected.id) || rewindingMains.has(selected.id) || cameraReturn) return;
    const center = selected;
    rewindMains([center.id], performance.now());
    selectNode(center);
  }

  /* 屏幕投影 */
  let viewCy = 1;
  let viewSy = 0;
  let viewCp = 1;
  let viewSp = 0;

  function updateViewCache() {
    viewCy = Math.cos(camera.yaw);
    viewSy = Math.sin(camera.yaw);
    viewCp = Math.cos(camera.pitch);
    viewSp = Math.sin(camera.pitch);
  }

  /* 粒子循环里复用同一份投影结果，避免每帧产生上千个临时对象 */
  const scratch = { x: 0, y: 0, z: 0, scale: 0 };

  function projectInto(x, y, z, out) {
    const dx = x - camera.x;
    const dy = y - camera.y;
    const dz = z - camera.z;
    const x1 = dx * viewCy - dz * viewSy;
    const z1 = dx * viewSy + dz * viewCy;
    const y2 = dy * viewCp + z1 * viewSp;
    const z2 = -dy * viewSp + z1 * viewCp;
    if (z2 > -NEAR) return null;
    const inv = focal / -z2;
    out.x = W / 2 + x1 * inv;
    out.y = H / 2 - y2 * inv;
    out.z = z2;
    out.scale = inv;
    return out;
  }

  function project(x, y, z) {
    return projectInto(x, y, z, { x: 0, y: 0, z: 0, scale: 0 });
  }

  function resize() {
    lastOverlay = null;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = canvas.clientWidth || window.innerWidth;
    H = canvas.clientHeight || window.innerHeight;
    canvas.width = Math.max(1, Math.round(W * dpr));
    canvas.height = Math.max(1, Math.round(H * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    focal = H / 2 / Math.tan(FOV / 2);
    calibrateSky();
  }

  function depthAlpha(z, base) {
    return clamp(base * (700 / Math.max(200, -z)), 0.04, base);
  }

  function isRelated(n, focus) {
    if (!focus) return false;
    return (
      n.id === focus.id ||
      n.deps.includes(focus.id) ||
      focus.deps.includes(n.id)
    );
  }

  function drawBackground() {
    const grad = ctx.createRadialGradient(
      W / 2, H / 2, 0,
      W / 2, H / 2, Math.max(W, H) * 0.78
    );
    grad.addColorStop(0, "#0a0d16");
    grad.addColorStop(0.55, "#07080f");
    grad.addColorStop(1, "#04050a");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);
  }

  /* 尘埃与噪点：作为 3D 粒子绕大主星（承重 S 最大）旋转 */
  function drawAmbientDust(t = 0) {
    if (nodes.length === 0) return;

    let mainStar = null;
    for (const n of nodes) {
      if (!mainStar || n.S > mainStar.S) mainStar = n;
    }
    if (!mainStar || !mainStar.pos) return;

    const cx = mainStar.pos.x;
    const cy = mainStar.pos.y;
    const cz = mainStar.pos.z;

    ctx.globalCompositeOperation = "lighter";

    /* 螺旋尘埃盘：绕大主星 Y 轴差速旋转 */
    let style = "";
    for (const p of swirlDust) {
      const a = p.theta + t * 0.06 * p.speed;
      const lx = p.r * Math.cos(a);
      const lz = p.r * Math.sin(a);
      const ly = p.y + Math.sin(t * 0.22 + p.phase) * p.wobble;
      const sp = projectInto(cx + lx, cy + ly, cz + lz, scratch);
      if (!sp) continue;
      const tw = 0.55 + 0.45 * Math.sin(t * 0.6 + p.phase);
      ctx.globalAlpha = p.a * tw * clamp(sp.scale * 1.1, 0.25, 1);
      const color = p.gold ? "rgba(255,214,138,1)" : "rgba(150,176,214,1)";
      if (color !== style) {
        ctx.fillStyle = color;
        style = color;
      }
      ctx.fillRect(sp.x, sp.y, p.s, p.s);
    }

    /* 噪点散布：更大范围，整体缓慢绕大主星旋转 */
    const slow = t * 0.02;
    const cosS = Math.cos(slow);
    const sinS = Math.sin(slow);
    style = "";
    for (const p of haloNoise) {
      const rx = p.x * cosS - p.z * sinS;
      const rz = p.x * sinS + p.z * cosS;
      const sp = projectInto(cx + rx, cy + p.y, cz + rz, scratch);
      if (!sp) continue;
      const tw = 0.5 + 0.5 * Math.sin(t * p.speed + p.phase);
      ctx.globalAlpha = p.a * tw * clamp(sp.scale, 0.25, 1);
      const color = p.gold ? "rgba(255,214,138,1)" : "rgba(168,188,220,1)";
      if (color !== style) {
        ctx.fillStyle = color;
        style = color;
      }
      ctx.fillRect(sp.x, sp.y, p.s, p.s);
    }

    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
  }

  function drawNebula(t = 0) {
    ctx.globalCompositeOperation = "lighter";
    const breath = 0.5 + 0.5 * Math.sin(t * 1.2);
    const scaleBreath = 0.5 + 0.5 * Math.sin(t * 0.8);
    const scaleB = 0.988 + 0.024 * scaleBreath;

    for (const [cid, c] of Object.entries(clusterCenters)) {
      const p = project(c.x * scaleB, c.y * scaleB, c.z * scaleB);
      if (!p) continue;
      const color = CLUSTERS[(Number(cid) - 1) % 4 + 1]?.color || [255, 210, 122];
      const local = 0.5 + 0.5 * Math.sin(t * 0.6 + Number(cid) * 1.7);
      const k = 0.56 + 0.44 * (0.6 * local + 0.4 * breath);
      const r = clamp(300 * p.scale, 60, H * 0.9) * (0.94 + 0.06 * breath);
      const grad = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r);
      grad.addColorStop(0, `rgba(${color[0]},${color[1]},${color[2]},${(0.085 * k).toFixed(3)})`);
      grad.addColorStop(0.45, `rgba(${color[0]},${color[1]},${color[2]},${(0.03 * k).toFixed(3)})`);
      grad.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, TAU);
      ctx.fill();
      if (knowledgeSources && c.domain) {
        ctx.font = '12px "PingFang SC","Microsoft YaHei",sans-serif';
        ctx.textAlign = "center";
        ctx.fillStyle = `rgba(${color.join(",")},.72)`;
        fillOutlinedText(ctx, c.domain, p.x, p.y - 22, 120);
      }
    }

    const core = project(0, 0, 0);
    if (core) {
      const coreK = 0.44 + 0.56 * breath;
      const r = clamp(340 * core.scale, 60, H) * (0.92 + 0.08 * breath);
      const grad = ctx.createRadialGradient(core.x, core.y, 0, core.x, core.y, r);
      grad.addColorStop(0, `rgba(210,225,255,${(0.05 * coreK).toFixed(3)})`);
      grad.addColorStop(0.5, `rgba(160,190,230,${(0.018 * coreK).toFixed(3)})`);
      grad.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(core.x, core.y, r, 0, TAU);
      ctx.fill();
    }
    ctx.globalCompositeOperation = "source-over";
  }

  function drawStars(t = 0) {
    ctx.globalCompositeOperation = "lighter";
    const rot = t * 0.036;
    const rc = Math.cos(rot);
    const rs = Math.sin(rot);

    let style = "";
    for (const d of dust) {
      const p = projectInto(d.x * rc - d.z * rs, d.y, d.x * rs + d.z * rc, scratch);
      if (!p) continue;
      const tw = 0.56 + 0.44 * Math.sin(t * d.speed + d.phase);
      ctx.globalAlpha = d.a * tw * clamp(p.scale * 1.2, 0.25, 1);
      const color = d.gold ? "rgba(255,210,122,1)" : "rgba(198,214,240,1)";
      if (color !== style) {
        ctx.fillStyle = color;
        style = color;
      }
      ctx.fillRect(p.x, p.y, d.s, d.s);
    }

    style = "";
    for (const star of stars) {
      const p = skyId
        ? projectInto(camera.x + star.x, camera.y + star.y, camera.z + star.z, scratch)
        : projectInto(star.x, star.y, star.z, scratch);
      if (!p) continue;
      const s = Math.sin(t * star.speed + star.phase);
      const tw = skyId ? .88 + .12 * s : Math.max(0, .4 + .6 * s);
      ctx.globalAlpha = star.a * tw * clamp(p.scale * 1.4, 0.25, 1);
      const color = star.gold ? "rgba(255,210,122,1)" : "rgba(226,236,255,1)";
      if (color !== style) {
        ctx.fillStyle = color;
        style = color;
      }
      ctx.fillRect(p.x, p.y, star.s, star.s);

      if (star.sparkle && s > 0.76) {
        const a = ((s - 0.76) / 0.24) * 0.55;
        const len = 3 + star.s * 3;
        ctx.globalAlpha = 1;
        ctx.strokeStyle = `rgba(255,240,214,${a.toFixed(3)})`;
        ctx.lineWidth = 0.7;
        ctx.beginPath();
        ctx.moveTo(p.x - len, p.y);
        ctx.lineTo(p.x + len, p.y);
        ctx.moveTo(p.x, p.y - len);
        ctx.lineTo(p.x, p.y + len);
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
  }

  function drawVortex(item, n, t, emergence) {
    const prominence = n === selected ? 52 : n === hovered ? 36 : 27;
    const radius = prominence * clamp(item.scale, 0.7, 1.2) * (0.25 + 0.75 * ease(emergence));
    const phase = n.tw.phase;
    ctx.save();
    ctx.translate(item.x, item.y);

    const halo = ctx.createRadialGradient(0, 0, radius * 0.1, 0, 0, radius * 1.55);
    halo.addColorStop(0, `rgba(244,145,255,${(0.18 * emergence).toFixed(3)})`);
    halo.addColorStop(0.5, `rgba(103,57,210,${(0.13 * emergence).toFixed(3)})`);
    halo.addColorStop(1, "rgba(64,38,149,0)");
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(0, 0, radius * 1.55, 0, TAU);
    ctx.fill();

    const { soft: vortexSoft, haze: vortexHaze } = getVortexSprites();
    ctx.globalCompositeOperation = "screen";
    ctx.globalAlpha = 0.98 * emergence;
    ctx.save();
    ctx.rotate(phase + t * 0.22);
    ctx.drawImage(vortexSoft, -radius, -radius, radius * 2, radius * 2);
    ctx.restore();
    ctx.globalAlpha = 0.33 * emergence;
    ctx.save();
    ctx.rotate(-phase * 0.4 - t * 0.12);
    ctx.drawImage(vortexHaze, -radius * 0.82, -radius * 0.82, radius * 1.64, radius * 1.64);
    ctx.restore();

    ctx.globalAlpha = emergence;
    ctx.globalCompositeOperation = "screen";
    const center = ctx.createRadialGradient(0, 0, 0, 0, 0, radius * 0.62);
    center.addColorStop(0, "rgba(206,133,247,.58)");
    center.addColorStop(0.32, "rgba(187,105,241,.39)");
    center.addColorStop(0.72, "rgba(119,64,207,.13)");
    center.addColorStop(1, "rgba(119,64,207,0)");
    ctx.fillStyle = center;
    ctx.beginPath();
    ctx.arc(0, 0, radius * 0.62, 0, TAU);
    ctx.fill();
    const light = ctx.createRadialGradient(-radius * 0.05, radius * 0.13, 0, 0, 0, radius * 0.43);
    light.addColorStop(0, "rgba(255,236,255,.76)");
    light.addColorStop(0.23, "rgba(250,181,246,.58)");
    light.addColorStop(0.65, "rgba(191,105,232,.22)");
    light.addColorStop(1, "rgba(157,85,232,0)");
    ctx.fillStyle = light;
    ctx.beginPath();
    ctx.arc(0, 0, radius * 0.43, 0, TAU);
    ctx.fill();
    ctx.restore();
    return radius;
  }

  function linkedNodes(n) {
    if (skyId && n?.isMainStar) return nodes.filter(node => node.id !== n.id).map(node => node.id);
    return [...(neighbors.get(n?.id) || [])];
  }

  function drawScene(t = 0) {
    const now = performance.now();
    updateViewCache();
    const hasSky = skyId && sky?.draw(camera, skyOrigin, skyDistance, W, H, focal, skyId, t);
    if (skyId) {
      // 相机和指针变化即时绘制，静止视角按场景时钟更新。
      const revealing = selected && now < selectedAt + LINK_REVEAL_MS + Math.min(linkedNodes(selected).length * 25, 650);
      const animating = cameraReturn || revealing || collapsedMains.size || returningStars.size;
      const state = [hasSky, Math.floor(t * 30), camera.x, camera.y, camera.z, camera.yaw, camera.pitch, nodes, selected, hovered, boundFocusNodeId, starInspected, stellarBand];
      if (!animating && lastOverlay && state.every((value, i) => value === lastOverlay[i])) return;
      lastOverlay = animating ? null : state;
    }
    if (hasSky) {
      ctx.clearRect(0, 0, W, H);
    } else {
      drawBackground();
      if (!skyId) {
        drawAmbientDust(t);
        drawNebula(t);
      }
      drawStars(t);
    }

    if (nodes.length === 0) {
      projected = [];
      return;
    }

    const breath = 0.5 + 0.5 * Math.sin(t * 1.2);
    const scaleBreath = 0.5 + 0.5 * Math.sin(t * 0.8);
    const breathScale = skyId ? 1 : 0.988 + 0.024 * scaleBreath;

    /* 大主星 = 优先取星域恒星（isMainStar），否则取承重 S 最大的节点 */
    let mainStar = nodes.find((n) => n.isMainStar) || null;
    if (!mainStar) {
      for (const n of nodes) {
        if (!mainStar || n.S > mainStar.S) mainStar = n;
      }
    }
    mainStarId = mainStar ? mainStar.id : null;
    const orbitCos = Math.cos(orbitAngle);
    const orbitSin = Math.sin(orbitAngle);
    const omx = mainStar ? mainStar.pos.x : 0;
    const omz = mainStar ? mainStar.pos.z : 0;

    projected = [];
    for (const [id, state] of rewindingMains) {
      if (progressSince(state.start, now) < 1) continue;
      rewindingMains.delete(id);
      collapsedMains.delete(id);
      if (selected?.id === id) selectNode(selected);
    }
    for (const [id, returning] of returningStars) {
      if (progressSince(returning.start, now) >= 1) returningStars.delete(id);
    }
    for (const n of nodes) {
      const absorption = absorbedStars.get(n.id);
      const absorbProgress = absorption ? progressSince(absorption.start, now) : 0;
      if (absorption && absorbProgress >= 1) continue;
      const collapseStart = collapsedMains.get(n.id);
      const rewindState = rewindingMains.get(n.id);
      const collapseProgress = rewindState != null
        ? rewindState.fromProgress * (1 - progressSince(rewindState.start, now))
        : collapseStart == null ? 0 : progressSince(collapseStart, now);
      const returning = returningStars.get(n.id);
      const returnProgress = returning ? progressSince(returning.start, now) : 1;
      const returnVisibility = returning
        ? returning.fromAlpha + (1 - returning.fromAlpha) * returnProgress : 1;
      const returnScale = returning
        ? returning.fromScale + (1 - returning.fromScale) * returnProgress : 1;
      const { x, y, z } = absorption
        ? absorbedPosition(n, absorption, now)
        : returning ? returningPosition(n, returning, now) : skyId ? n.orbitPos : n.pos;
      /* 全部节点（含坍缩、吸收、回溯）绕大主星公转；大主星是旋转中心 */
      let wx = x;
      let wy = y;
      let wz = z;
      if (!skyId && mainStar && n.id !== mainStar.id) {
        const dx = x - omx;
        const dz = z - omz;
        wx = omx + dx * orbitCos - dz * orbitSin;
        wz = omz + dx * orbitSin + dz * orbitCos;
      }
      const p = project(wx * breathScale, wy * breathScale, wz * breathScale);
      if (p) {
        projected.push({
          n,
          bodyRadius: skyId ? projectedRadius(n, p.scale) : 0,
          ...p,
          world: { x: wx, y: wy, z: wz },
          absorption,
          absorbProgress,
          returning,
          returnVisibility,
          returnScale,
          collapseProgress,
        });
      }
    }

    projected.sort((a, b) => a.z - b.z);
    if (!dragging && !cameraReturn && hoverPoint) {
      hovered = pick(hoverPoint.x, hoverPoint.y);
      canvas.style.cursor = hovered ? "pointer" : "grab";
    }
    const focus = selected || hovered;
    // 模拟接近强光时的克制曝光压暗，保留动态日冕与远方深空星云层次。
    const exposureSun = skyId && projected.find(item => item.n.isMainStar);
    if (exposureSun) {
      const exposure = clamp((exposureSun.bodyRadius / Math.min(W, H) - .105) * 1.9, 0, .56);
      if (exposure > 0) {
        ctx.globalCompositeOperation = "source-over";
        ctx.fillStyle = `rgba(2, 4, 8, ${exposure})`;
        ctx.fillRect(0, 0, W, H);
      }
    }

    /* 选中后，直接相连的邻居被逐个点亮，先明后暗 */
    let linkLitAt = null;
    if (selected && !isPublicMode) {
      linkLitAt = new Map();
      const nbrs = linkedNodes(selected);
      nbrs.forEach((nbrId, idx) => {
        linkLitAt.set(nbrId, selectedAt + Math.min(idx * 25, 650) + LINK_REVEAL_MS);
      });
    }

    /* 宇宙星链渲染辅助：以 3D 空间贝塞尔曲线绘制自然星云光丝；恒星连线呈由日冕向外螺旋辐射的柔光流线 */
    function buildCosmicCurvePoints(fromItem, toItem, isStarLink) {
      const a = fromItem.world;
      const b = toItem.world;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dz = b.z - a.z;
      const dist = Math.hypot(dx, dy, dz);
      if (!(dist > 1e-3)) return null;

      const ux = dx / dist;
      const uy = dy / dist;
      const uz = dz / dist;

      // 计算与连线垂直的轨道切向（水平面切向 + 轻微三维拱起），避免星链僵直或挤在同一平面
      let tx = -uz;
      let ty = 0;
      let tz = ux;
      let tLen = Math.hypot(tx, tz);
      if (tLen < 0.08) {
        tx = 1;
        ty = 0;
        tz = 0;
        tLen = 1;
      }
      tx /= tLen;
      tz /= tLen;

      // 正交竖直副法线，用于在 3D 空间柔和拱起曲线
      let bx = uy * tz - uz * ty;
      let by = uz * tx - ux * tz;
      let bz = ux * ty - uy * tx;
      const bLen = Math.hypot(bx, by, bz) || 1;
      bx /= bLen;
      by /= bLen;
      bz /= bLen;

      const seedKey = fromItem.n.id < toItem.n.id
        ? `${fromItem.n.id}:${toItem.n.id}`
        : `${toItem.n.id}:${fromItem.n.id}`;
      const seed = hashString(seedKey);
      const fracA = ((seed & 0xff) / 255) - 0.5;
      const fracB = (((seed >>> 8) & 0xff) / 255) - 0.5;

      let p0, c1, c2, p3;
      if (isStarLink) {
        // 恒星 -> 行星：模拟恒星帕克螺旋（Parker spiral）向外辐射的优雅曲线
        const starItem = fromItem.n.isMainStar ? fromItem : toItem;
        const planetItem = fromItem.n.isMainStar ? toItem : fromItem;
        const sw = starItem.world;
        const pw = planetItem.world;
        const sdx = pw.x - sw.x;
        const sdy = pw.y - sw.y;
        const sdz = pw.z - sw.z;
        const sDist = Math.hypot(sdx, sdy, sdz) || 1;
        const sux = sdx / sDist;
        const suy = sdy / sDist;
        const suz = sdz / sDist;

        // 统一朝公转方向柔和旋卷，形成协调的恒星向外辐射流线
        let stx = -suz;
        let stz = sux;
        const stLen = Math.hypot(stx, stz) || 1;
        stx /= stLen;
        stz /= stLen;

        const starR = worldRadius(starItem.n) || primaryRadius || 48;
        const startOffset = Math.min(sDist * 0.28, starR * 1.04);
        const curveAmp = clamp(sDist * (0.20 + Math.abs(fracA) * 0.14), starR * 0.55, sDist * 0.36);
        const liftAmp = sDist * (0.06 + fracB * 0.10);

        p0 = {
          x: sw.x + sux * startOffset,
          y: sw.y + suy * startOffset,
          z: sw.z + suz * startOffset,
        };
        // 近恒星处顺径向切出，中段柔和弯曲辐射向外，末端轻盈切入行星
        c1 = {
          x: sw.x + sdx * 0.34 + stx * curveAmp * 0.92 + bx * liftAmp * 0.6,
          y: sw.y + sdy * 0.34 + by * liftAmp * 0.95,
          z: sw.z + sdz * 0.34 + stz * curveAmp * 0.92 + bz * liftAmp * 0.6,
        };
        c2 = {
          x: sw.x + sdx * 0.72 + stx * curveAmp * 0.52 + bx * liftAmp * 0.4,
          y: sw.y + sdy * 0.72 + by * liftAmp * 0.55,
          z: sw.z + sdz * 0.72 + stz * curveAmp * 0.52 + bz * liftAmp * 0.4,
        };
        p3 = { x: pw.x, y: pw.y, z: pw.z };
        // 若起点为行星，反转顺序以保持能量流向从选中天体出发
        if (!fromItem.n.isMainStar) {
          [p0, c1, c2, p3] = [p3, c2, c1, p0];
        }
      } else {
        // 行星 <-> 行星：沿远离恒星的自然引力弧柔和弯曲，与深空背景浑然一体
        const midX = (a.x + b.x) * 0.5;
        const midY = (a.y + b.y) * 0.5;
        const midZ = (a.z + b.z) * 0.5;
        let ox = midX - skyOrigin.x;
        let oy = midY - skyOrigin.y;
        let oz = midZ - skyOrigin.z;
        // 去掉沿连线方向的分量，保留纯径向向外弧度
        const dot = ox * ux + oy * uy + oz * uz;
        ox -= dot * ux;
        oy -= dot * uy;
        oz -= dot * uz;
        const oLen = Math.hypot(ox, oy, oz);
        if (oLen > 1e-3) {
          ox /= oLen;
          oy /= oLen;
          oz /= oLen;
        } else {
          ox = tx;
          oy = 0.25;
          oz = tz;
        }
        const bow = dist * (0.16 + Math.abs(fracA) * 0.12);
        const sideLift = dist * fracB * 0.14;
        p0 = { x: a.x, y: a.y, z: a.z };
        c1 = {
          x: a.x + dx * 0.32 + ox * bow * 0.85 + bx * sideLift,
          y: a.y + dy * 0.32 + oy * bow * 0.85 + by * sideLift,
          z: a.z + dz * 0.32 + oz * bow * 0.85 + bz * sideLift,
        };
        c2 = {
          x: a.x + dx * 0.68 + ox * bow * 0.85 + bx * sideLift,
          y: a.y + dy * 0.68 + oy * bow * 0.85 + by * sideLift,
          z: a.z + dz * 0.68 + oz * bow * 0.85 + bz * sideLift,
        };
        p3 = { x: b.x, y: b.y, z: b.z };
      }

      const steps = 22;
      const pts = [];
      for (let s = 0; s <= steps; s++) {
        const u = s / steps;
        const inv = 1 - u;
        const inv2 = inv * inv;
        const u2 = u * u;
        const wx = inv2 * inv * p0.x + 3 * inv2 * u * c1.x + 3 * inv * u2 * c2.x + u2 * u * p3.x;
        const wy = inv2 * inv * p0.y + 3 * inv2 * u * c1.y + 3 * inv * u2 * c2.y + u2 * u * p3.y;
        const wz = inv2 * inv * p0.z + 3 * inv2 * u * c1.z + 3 * inv * u2 * c2.z + u2 * u * p3.z;
        const pr = projectInto(wx * breathScale, wy * breathScale, wz * breathScale, {});
        if (!pr) continue;
        pts.push({ x: pr.x, y: pr.y, u });
      }
      return pts.length >= 2 ? { pts, seed } : null;
    }

    function traceSmoothCurve(pts) {
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length - 1; i++) {
        const mx = (pts[i].x + pts[i + 1].x) * 0.5;
        const my = (pts[i].y + pts[i + 1].y) * 0.5;
        ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
      }
      const lastPt = pts[pts.length - 1];
      ctx.lineTo(lastPt.x, lastPt.y);
    }

    function nodeLinkRgb(node) {
      if (node.isMainStar) return [255, 218, 152];
      if (Array.isArray(node.branchColor) && node.branchColor.length === 3) return node.branchColor;
      return CLUSTERS[node.cluster]?.color || [196, 214, 245];
    }

    /* 选中知识星球时，渲染该星球所处的真实三维预设公转轨道线（含近平面精确裁剪，近景与全景皆平滑无畸变） */
    function drawSelectedPlanetOrbit(selNode, selItem) {
      if (!skyId || !selNode || selNode.isMainStar || !selItem) return;
      if (selItem.absorption || selItem.returning || collapsedMains.has(selNode.id)) return;
      const cx = skyOrigin.x;
      const cy = skyOrigin.y;
      const cz = skyOrigin.z;
      const rx = selItem.world.x - cx;
      const ry = selItem.world.y - cy;
      const rz = selItem.world.z - cz;
      const orbitR = Math.hypot(rx, ry, rz);
      if (!(orbitR > 1)) return;

      // 单位径向基 e1（指向当前行星位置）与精确三维轨道法向 n
      const e1x = rx / orbitR;
      const e1y = ry / orbitR;
      const e1z = rz / orbitR;
      let nx = selNode.atlasOrbitNormal?.x ?? 0;
      let ny = selNode.atlasOrbitNormal?.y ?? 1;
      let nz = selNode.atlasOrbitNormal?.z ?? 0;
      // 去除沿 e1 的微小残差并归一化，保证 e1 ⊥ n ⊥ e2
      const dotNE = nx * e1x + ny * e1y + nz * e1z;
      nx -= dotNE * e1x;
      ny -= dotNE * e1y;
      nz -= dotNE * e1z;
      let nLen = Math.hypot(nx, ny, nz);
      if (nLen < 1e-5) {
        const gx = Math.abs(e1y) < 0.9 ? 0 : 1;
        const gy = Math.abs(e1y) < 0.9 ? 1 : 0;
        nx = e1y * 0 - e1z * gy;
        ny = e1z * gx - e1x * 0;
        nz = e1x * gy - e1y * gx;
        nLen = Math.hypot(nx, ny, nz) || 1;
      }
      nx /= nLen;
      ny /= nLen;
      nz /= nLen;

      // e2 = n × e1（严格沿开普勒公转切向）
      const e2x = ny * e1z - nz * e1y;
      const e2y = nz * e1x - nx * e1z;
      const e2z = nx * e1y - ny * e1x;

      const fadeIn = clamp((now - selectedAt) / 480, 0, 1);
      if (fadeIn <= 0.005) return;

      const [br, bg, bb] = nodeLinkRgb(selNode);
      // 柔和融合行星分支色与暖象牙星光金，贴合宇宙背景与体积雾
      const or = Math.round(br * 0.56 + 255 * 0.44);
      const og = Math.round(bg * 0.56 + 224 * 0.44);
      const ob = Math.round(bb * 0.56 + 172 * 0.44);

      const segments = 144;
      const camPts = new Array(segments + 1);
      for (let i = 0; i <= segments; i++) {
        const theta = (i / segments) * TAU;
        const ct = Math.cos(theta);
        const st = Math.sin(theta);
        const wx = (cx + orbitR * (ct * e1x + st * e2x)) * breathScale;
        const wy = (cy + orbitR * (ct * e1y + st * e2y)) * breathScale;
        const wz = (cz + orbitR * (ct * e1z + st * e2z)) * breathScale;
        const dx = wx - camera.x;
        const dy = wy - camera.y;
        const dz = wz - camera.z;
        const x1 = dx * viewCy - dz * viewSy;
        const z1 = dx * viewSy + dz * viewCy;
        const y2 = dy * viewCp + z1 * viewSp;
        const z2 = -dy * viewSp + z1 * viewCp;
        camPts[i] = { x: x1, y: y2, z: z2, theta };
      }

      const clipZ = -NEAR - 0.5;
      const toScreen = (pt) => {
        const inv = focal / -pt.z;
        return { x: W / 2 + pt.x * inv, y: H / 2 - pt.y * inv, z: pt.z };
      };

      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      ctx.lineCap = "round";

      for (let i = 0; i < segments; i++) {
        let a = camPts[i];
        let b = camPts[i + 1];
        const aIn = a.z < clipZ;
        const bIn = b.z < clipZ;
        if (!aIn && !bIn) continue;

        if (!aIn) {
          const frac = (clipZ - a.z) / (b.z - a.z);
          a = { x: a.x + (b.x - a.x) * frac, y: a.y + (b.y - a.y) * frac, z: clipZ, theta: a.theta };
        } else if (!bIn) {
          const frac = (clipZ - a.z) / (b.z - a.z);
          b = { x: a.x + (b.x - a.x) * frac, y: a.y + (b.y - a.y) * frac, z: clipZ, theta: b.theta };
        }

        const sa = toScreen(a);
        const sb = toScreen(b);
        if (
          (sa.x < -80 && sb.x < -80) ||
          (sa.x > W + 80 && sb.x > W + 80) ||
          (sa.y < -80 && sb.y < -80) ||
          (sa.y > H + 80 && sb.y > H + 80)
        ) {
          continue;
        }

        // 沿轨道形成优雅亮度层次：选中行星附近清晰明亮，远端柔和消隐入深空
        const midTheta = (a.theta + b.theta) * 0.5;
        const proximity = 0.5 + 0.5 * Math.cos(midTheta); // 行星处为 1，对侧为 0
        const trailLift = Math.sin(midTheta) < 0 ? 0.14 * Math.pow(proximity, 1.4) : 0; // 行星尾迹略增柔辉
        const segDepth = depthAlpha((a.z + b.z) * 0.5, 1);
        const energy = (0.30 + 0.70 * Math.pow(proximity, 1.35) + trailLift) * segDepth * fadeIn;

        // 外层极柔轨道辉雾
        ctx.strokeStyle = `rgba(${or},${og},${ob},${(0.16 * energy).toFixed(3)})`;
        ctx.lineWidth = 3.4;
        ctx.beginPath();
        ctx.moveTo(sa.x, sa.y);
        ctx.lineTo(sb.x, sb.y);
        ctx.stroke();

        // 内层纤细清晰的星轨主线
        ctx.strokeStyle = `rgba(${Math.min(255, or + 22)},${Math.min(255, og + 20)},${Math.min(255, ob + 18)},${(0.54 * energy).toFixed(3)})`;
        ctx.lineWidth = 1.05;
        ctx.beginPath();
        ctx.moveTo(sa.x, sa.y);
        ctx.lineTo(sb.x, sb.y);
        ctx.stroke();
      }
      ctx.restore();
    }

    /* 连线：默认不显示；公开模式保留柔和弧线，选中节点时呈现融入星空的自然曲线、恒星向外辐射流线与行星公转轨道线 */
    ctx.globalCompositeOperation = "lighter";
    if (selected && !isPublicMode) {
      const selOrbitItem = projected.find((q) => q.n.id === selected.id);
      if (selOrbitItem && !selected.isMainStar) {
        drawSelectedPlanetOrbit(selected, selOrbitItem);
      }
    }
    if (isPublicMode && publicEdges.length > 0) {
      const projById = new Map(projected.map((item) => [item.n.id, item]));
      for (const edge of publicEdges) {
        const fromItem = projById.get(edge.from);
        const toItem = projById.get(edge.to);
        if (!fromItem || !toItem) continue;
        const vis = PUBLIC_RELATION_VISUALS[edge.relation] || PUBLIC_RELATION_VISUALS.unknown;
        const highlighted = focus && (focus.id === edge.from || focus.id === edge.to);
        const curve = buildCosmicCurvePoints(fromItem, toItem, false);
        ctx.strokeStyle = highlighted ? "rgba(255,218,156,.58)" : vis.edgeColor;
        ctx.lineWidth = highlighted ? 1.45 : 0.95;
        if (curve) {
          traceSmoothCurve(curve.pts);
        } else {
          ctx.beginPath();
          ctx.moveTo(fromItem.x, fromItem.y);
          ctx.lineTo(toItem.x, toItem.y);
        }
        ctx.stroke();
      }
    } else if (selected) {
      const selItem = projected.find((q) => q.n.id === selected.id);
      if (selItem && !selItem.absorption && !selItem.returning && !collapsedMains.has(selected.id)) {
        const nbrs = linkedNodes(selected);
        nbrs.forEach((nbrId, idx) => {
          const target = projected.find((q) => q.n.id === nbrId);
          if (!target || target.absorption || target.returning) return;

          const progress = clamp(
            (now - selectedAt - Math.min(idx * 25, 650)) / LINK_REVEAL_MS,
            0,
            1
          );
          if (progress <= 0) return;

          const isStarLink = Boolean(selItem.n.isMainStar || target.n.isMainStar);
          const curve = buildCosmicCurvePoints(selItem, target, isStarLink);
          if (!curve) return;
          const { pts, seed } = curve;
          const pStart = pts[0];
          const pEnd = pts[pts.length - 1];

          /* 纵深与柔和淡入：融合背景星云，绝不生硬抢戏 */
          const angularRadius = selItem.bodyRadius / Math.min(W, H);
          const mapOpacity = skyId && selected.isMainStar ? 1 - .92 * clamp((angularRadius - .11) / .20, 0, 1) : 1;
          const depthK = depthAlpha(Math.min(selItem.z, target.z), 1) * mapOpacity * progress;
          if (depthK < 0.01) return;

          const [r0, g0, b0] = nodeLinkRgb(selItem.n);
          const [r1, g1, b1] = nodeLinkRgb(target.n);
          // 中段轻混星云微蓝/暖象牙，自然贴合深空背景
          const rm = Math.round(r0 * 0.44 + r1 * 0.36 + 216 * 0.20);
          const gm = Math.round(g0 * 0.44 + g1 * 0.36 + 214 * 0.20);
          const bm = Math.round(b0 * 0.42 + b1 * 0.38 + 236 * 0.20);

          ctx.lineCap = "round";
          ctx.lineJoin = "round";

          /* 第 1 层：极柔星云弥散雾带（把星链温柔融进深空与体积雾） */
          const mistGrad = ctx.createLinearGradient(pStart.x, pStart.y, pEnd.x, pEnd.y);
          const mistA = (isStarLink ? 0.14 : 0.12) * depthK;
          mistGrad.addColorStop(0, `rgba(${r0},${g0},${b0},0)`);
          mistGrad.addColorStop(0.14, `rgba(${r0},${g0},${b0},${mistA.toFixed(3)})`);
          mistGrad.addColorStop(0.55, `rgba(${rm},${gm},${bm},${(mistA * 0.65).toFixed(3)})`);
          mistGrad.addColorStop(0.88, `rgba(${r1},${g1},${b1},${(mistA * 0.42).toFixed(3)})`);
          mistGrad.addColorStop(1, `rgba(${r1},${g1},${b1},0)`);
          ctx.strokeStyle = mistGrad;
          ctx.lineWidth = isStarLink ? 5.6 : 4.6;
          traceSmoothCurve(pts);
          ctx.stroke();

          /* 第 2 层：轻盈纤细的主星丝曲线（两端自然消融，无机械接缝） */
          const silkGrad = ctx.createLinearGradient(pStart.x, pStart.y, pEnd.x, pEnd.y);
          const silkA = (isStarLink ? 0.34 : 0.38) * depthK;
          silkGrad.addColorStop(0, `rgba(${r0},${g0},${b0},${(isStarLink ? silkA * 0.15 : 0).toFixed(3)})`);
          silkGrad.addColorStop(0.16, `rgba(${r0},${g0},${b0},${silkA.toFixed(3)})`);
          silkGrad.addColorStop(0.55, `rgba(${rm},${gm},${bm},${(silkA * 0.56).toFixed(3)})`);
          silkGrad.addColorStop(0.86, `rgba(${r1},${g1},${b1},${(silkA * 0.46).toFixed(3)})`);
          silkGrad.addColorStop(1, `rgba(${r1},${g1},${b1},0)`);
          ctx.strokeStyle = silkGrad;
          ctx.lineWidth = isStarLink ? 1.35 : 1.25;
          traceSmoothCurve(pts);
          ctx.stroke();

          /* 第 3 层：极细微亮星尘芯 + 沿曲线向外缓缓流淌的微光脉冲粒子 */
          const coreGrad = ctx.createLinearGradient(pStart.x, pStart.y, pEnd.x, pEnd.y);
          const coreA = (isStarLink ? 0.24 : 0.26) * depthK;
          coreGrad.addColorStop(0, `rgba(255,244,218,0)`);
          coreGrad.addColorStop(0.18, `rgba(255,244,218,${coreA.toFixed(3)})`);
          coreGrad.addColorStop(0.62, `rgba(${rm},${gm},${bm},${(coreA * 0.42).toFixed(3)})`);
          coreGrad.addColorStop(1, `rgba(${r1},${g1},${b1},0)`);
          ctx.strokeStyle = coreGrad;
          ctx.lineWidth = 0.65;
          traceSmoothCurve(pts);
          ctx.stroke();

          // 沿辐射曲线缓行的一缕微光星尘，凸显由恒星/选中星向外流淌的有机能量感
          const phaseOffset = ((seed >>> 16) & 255) / 255;
          const speed = isStarLink ? 0.14 : 0.18;
          const moteCount = isStarLink ? 2 : 1;
          for (let m = 0; m < moteCount; m++) {
            const uFlow = (t * speed + phaseOffset + m / moteCount) % 1;
            const fIdx = uFlow * (pts.length - 1);
            const i0 = Math.floor(fIdx);
            const i1 = Math.min(pts.length - 1, i0 + 1);
            const frac = fIdx - i0;
            const mx = pts[i0].x + (pts[i1].x - pts[i0].x) * frac;
            const my = pts[i0].y + (pts[i1].y - pts[i0].y) * frac;
            const env = Math.sin(uFlow * Math.PI);
            const mAlpha = (isStarLink ? 0.42 : 0.36) * env * depthK;
            if (mAlpha > 0.02) {
              const mr = isStarLink ? 3.2 : 2.6;
              const mg = ctx.createRadialGradient(mx, my, 0, mx, my, mr);
              mg.addColorStop(0, `rgba(255,246,220,${mAlpha.toFixed(3)})`);
              mg.addColorStop(0.45, `rgba(${rm},${gm},${bm},${(mAlpha * 0.45).toFixed(3)})`);
              mg.addColorStop(1, `rgba(${rm},${gm},${bm},0)`);
              ctx.fillStyle = mg;
              ctx.beginPath();
              ctx.arc(mx, my, mr, 0, TAU);
              ctx.fill();
            }
          }
        });
      }
    }
    ctx.globalCompositeOperation = "source-over";

    /* 节点与 3D 体积星云雾：统一按相机真实深度 z 从远到近排序渲染 */
    const visibleSun = skyId ? projected.find(item => item.n.isMainStar) : null;
    const focusProj = selected ? projected.find(item => item.n.id === selected.id) : null;

    if (skyId && volumeFogField.length > 0) {
      const fogSprites = getVolumeFogSprites();
      const renderItems = [];
      for (const item of projected) {
        renderItems.push({ kind: "node", z: item.z, item });
      }
      const ox = skyOrigin.x, oy = skyOrigin.y, oz = skyOrigin.z;
      const starR = Math.max(48, primaryRadius || 68);
      for (const vol of volumeFogField) {
        const th = vol.baseTheta + t * vol.orbitSpeed;
        const wx = ox + Math.cos(th) * vol.dist;
        const wy = oy + vol.elev + Math.sin(t * 0.12 + vol.phase) * 16;
        const wz = oz + Math.sin(th) * vol.dist;
        const p = projectInto(wx, wy, wz, {});
        const distZ = p ? -p.z : 0;
        if (!p || distZ < 95) continue;
        const screenR = clamp(vol.worldRadius * p.scale, 46, Math.max(W, H) * 0.68);
        if (p.x < -screenR || p.x > W + screenR || p.y < -screenR || p.y > H + screenR) continue;

        // 与恒星光照系统耦合：计算体积雾距离恒星的衰减照度 + 相对视线的米氏前向散射
        const sdx = wx - ox, sdy = wy - oy, sdz = wz - oz;
        const distToStar = Math.hypot(sdx, sdy, sdz) || 1;
        const vdx = camera.x - wx, vdy = camera.y - wy, vdz = camera.z - wz;
        const distToCam = Math.hypot(vdx, vdy, vdz) || 1;
        // 恒星位于云团后方时产生更强的前向散射（Mie forward scatter）
        const cosScatter = -(sdx * vdx + sdy * vdy + sdz * vdz) / (distToStar * distToCam);
        const forwardScatter = 0.55 + 0.65 * Math.pow(clamp((cosScatter + 1) * 0.5, 0, 1), 2.2);
        const starIllum = clamp(Math.pow((6.0 * starR) / distToStar, 1.28) * forwardScatter, 0.08, 1.22);

        // 最外边缘空间淡出：包覆全部行星后，在 [volumeFogFadeStart -> volumeFogOuterRadius] 丝滑渐隐入深空背景
        const edgeSpan = Math.max(1, volumeFogOuterRadius - volumeFogFadeStart);
        const edgeT = clamp((distToStar - volumeFogFadeStart) / edgeSpan, 0, 1);
        const edgeSmooth = edgeT * edgeT * (3 - 2 * edgeT);
        const outerEdgeFade = Math.pow(1 - edgeSmooth, 1.35);
        if (outerEdgeFade < 0.015) continue;

        // 近镜头柔滑淡出，穿越体积雾时绝不糊屏或遮挡视线；远景淡出随星云全域半径自适应延伸
        const nearFade = clamp((distZ - 115) / 360, 0, 1);
        const farStart = Math.max(5400, volumeFogOuterRadius * 3.4);
        const farFade = 1 - clamp((distZ - farStart) / 3800, 0, 1);
        let focusClear = 1;
        if (focusProj && p.z > focusProj.z) {
          const dFocus = Math.hypot(p.x - focusProj.x, p.y - focusProj.y);
          focusClear = clamp(dFocus / (screenR * 0.82), 0.14, 1);
        }
        const breathK = 0.90 + 0.10 * Math.sin(t * 0.35 + vol.phase);
        const envFactor = nearFade * farFade * outerEdgeFade * focusClear * breathK;
        const coolAlpha = vol.baseAlpha * (0.64 + 0.44 * starIllum) * envFactor;
        const warmAlpha = vol.baseAlpha * Math.min(1.08, starIllum * 0.86) * envFactor;
        if (coolAlpha + warmAlpha < 0.008) continue;
        renderItems.push({
          kind: "fog",
          z: p.z,
          x: p.x,
          y: p.y,
          screenR,
          coolAlpha,
          warmAlpha,
          roll: vol.roll + t * vol.rollSpeed,
          stretch: vol.stretch,
          sprite: fogSprites[vol.spriteIdx],
        });
      }
      // 相机空间 z 为负值（越远越负、越近越接近 0），升序即严格从远到近绘制：
      // 恒星后方的行星先画并被恒星不透明光球完整遮挡，恒星前方的行星后画呈真实凌日
      renderItems.sort((a, b) => a.z - b.z);

      for (const entry of renderItems) {
        if (entry.kind === "fog") {
          ctx.save();
          ctx.globalCompositeOperation = "lighter";
          ctx.translate(entry.x, entry.y);
          ctx.rotate(entry.roll);
          ctx.scale(entry.stretch, 1);
          if (entry.coolAlpha > 0.008) {
            ctx.globalAlpha = entry.coolAlpha;
            ctx.drawImage(entry.sprite, -entry.screenR, -entry.screenR, entry.screenR * 2, entry.screenR * 2);
          }
          // 靠近恒星或受恒星前向照耀的体积雾自然泛出炽暖金散射光层
          if (volumeFogWarmSprite && entry.warmAlpha > 0.015) {
            ctx.globalAlpha = entry.warmAlpha;
            ctx.drawImage(volumeFogWarmSprite, -entry.screenR * 0.9, -entry.screenR * 0.9, entry.screenR * 1.8, entry.screenR * 1.8);
          }
          ctx.restore();
          continue;
        }
        const item = entry.item;
        const n = item.n;
        if (collapsedMains.has(n.id)) {
          if (item.collapseProgress < 0.25) {
            const shrink = 1 - item.collapseProgress / 0.25;
            const size = (16 + n.S * 0.7) * shrink;
            ctx.globalCompositeOperation = "lighter";
            ctx.globalAlpha = 0.55 + 0.45 * shrink;
            ctx.drawImage(sprites[n.cluster] || sprites.gold, item.x - size, item.y - size, size * 2, size * 2);
            ctx.globalAlpha = 1;
            ctx.globalCompositeOperation = "source-over";
            continue;
          }
          const emergence = clamp((item.collapseProgress - 0.25) / 0.45, 0, 1);
          const r = drawVortex(item, n, t, emergence);
          if (n === selected) {
            ctx.fillStyle = "rgba(230,186,255,.92)";
            ctx.font = '11px "PingFang SC","Microsoft YaHei",sans-serif';
            ctx.textAlign = "center";
            fillOutlinedText(ctx, `${n.name} · 已坍缩`, item.x, item.y + r + 14);
          }
          continue;
        }
        drawAtlasNode(item, focus, t, visibleSun);
      }
      ctx.globalAlpha = 1;
      return;
    }

    for (const item of projected) {
      const n = item.n;
      if (collapsedMains.has(n.id)) {
        if (item.collapseProgress < 0.25) {
          const shrink = 1 - item.collapseProgress / 0.25;
          const size = (16 + n.S * 0.7) * shrink;
          ctx.globalCompositeOperation = "lighter";
          ctx.globalAlpha = 0.55 + 0.45 * shrink;
          ctx.drawImage(sprites[n.cluster] || sprites.gold, item.x - size, item.y - size, size * 2, size * 2);
          ctx.globalAlpha = 1;
          ctx.globalCompositeOperation = "source-over";
          continue;
        }
        const emergence = clamp((item.collapseProgress - 0.25) / 0.45, 0, 1);
        const r = drawVortex(item, n, t, emergence);
        if (n === selected) {
          ctx.fillStyle = "rgba(230,186,255,.92)";
          ctx.font = '11px "PingFang SC","Microsoft YaHei",sans-serif';
          ctx.textAlign = "center";
          fillOutlinedText(ctx, `${n.name} · 已坍缩`, item.x, item.y + r + 14);
        }
        continue;
      }

      if (skyId) {
        drawAtlasNode(item, focus, t, visibleSun);
        continue;
      }
      const pubVis = isPublicMode
        ? (n.kind === "claim" ? PUBLIC_RELATION_VISUALS.claim : (PUBLIC_RELATION_VISUALS[n.relation] || PUBLIC_RELATION_VISUALS.unknown))
        : null;
      const color = pubVis ? pubVis.color : (CLUSTERS[n.cluster]?.color || [232, 238, 248]);
      const base = (isPublicMode
        ? (n.kind === "claim" ? 9.5 : 6.2)
        : (isLiveMode ? 4.5 + n.S * 1.4 : 2.2 + n.S * 0.5)) * item.scale
        * (1 - item.absorbProgress * 0.9) * item.returnScale;
      const r = clamp(base, isLiveMode ? 4.5 : 1.5, 16);
      const glowR = clamp(r * 6.2, 20, 170);
      const dim = focus && !isRelated(n, focus) && !(isPublicMode && neighbors.get(n.id)?.has(focus.id)) ? 0.35 : 1;
      const alpha = depthAlpha(item.z, 0.95) * dim * (1 - item.absorbProgress) * item.returnVisibility;
      const local = n.tw ? 0.5 + 0.5 * Math.sin(t * n.tw.speed + n.tw.phase) : 0.5;
      const steady = n === selected || n === hovered || n.id === boundFocusNodeId;
      const pulse = steady ? 1 : (n.S >= 10 || isLiveMode ? 0.54 + 0.46 * local : 0.68 + 0.32 * local);
      let linkGlow = 0;
      if (linkLitAt && linkLitAt.has(n.id)) {
        const sinceLit = now - linkLitAt.get(n.id);
        if (sinceLit >= 0) linkGlow = Math.exp(-sinceLit / 900);
      }
      const glowA = alpha * pulse * (0.88 + 0.12 * breath) * (1 + linkGlow * 1.6);
      const glowSize = glowR * (0.92 + 0.08 * local) * (1 + linkGlow * 0.25);

      ctx.globalCompositeOperation = "lighter";
      ctx.globalAlpha = glowA;
      const sprite = isPublicMode
        ? (n.kind === "claim" ? sprites.gold : (sprites[n.relation] || sprites.unknown))
        : (n.isMainStar || (knowledgeSources && n.kind === "verified") ? sprites.gold : sprites[n.cluster] || sprites.white);
      ctx.drawImage(sprite, item.x - glowSize, item.y - glowSize, glowSize * 2, glowSize * 2);

      // 十字星芒：若节点显式指定 hasCross（按权重前 25%），严格按 hasCross 渲染；恒星主星单独绘制日冕光芒
      const shouldDrawCross = n.isMainStar
        ? false
        : n.hasCross !== undefined
          ? Boolean(n.hasCross)
          : ((isPublicMode && n.kind === "claim") || (!isPublicMode && (n.S >= 10 || (isLiveMode && n.S >= 1))));
      if (shouldDrawCross) {
        ctx.strokeStyle = `rgba(255,210,122,${(0.4 * alpha * pulse).toFixed(3)})`;
        ctx.lineWidth = 0.85;
        ctx.beginPath();
        ctx.moveTo(item.x - r * 2.6, item.y);
        ctx.lineTo(item.x + r * 2.6, item.y);
        ctx.moveTo(item.x, item.y - r * 2.6);
        ctx.lineTo(item.x, item.y + r * 2.6);
        ctx.stroke();
      }

      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = 1;

      /* 中心高光：恒星主星采用炽白金日核与多层日冕射线，普通星球沿用柔光核 */
      if (n.isMainStar) {
        const sunR = Math.max(8, r * 1.45);
        ctx.globalCompositeOperation = "lighter";
        // 外层宽日冕辉光
        ctx.globalAlpha = alpha * (0.68 + 0.16 * breath);
        const coronaR = glowSize * 2.1;
        ctx.drawImage(sprites.gold, item.x - coronaR, item.y - coronaR, coronaR * 2, coronaR * 2);

        // 恒星日芒（主十字长芒 + 缓缓旋动的斜向副芒）
        ctx.save();
        ctx.translate(item.x, item.y);
        const rayLong = sunR * (3.8 + 0.4 * breath);
        const rayShort = sunR * (2.35 + 0.25 * breath);
        ctx.strokeStyle = `rgba(255,232,178,${(0.55 * alpha).toFixed(3)})`;
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.moveTo(-rayLong, 0);
        ctx.lineTo(rayLong, 0);
        ctx.moveTo(0, -rayLong);
        ctx.lineTo(0, rayLong);
        ctx.stroke();

        ctx.rotate(t * 0.08 + Math.PI / 4);
        ctx.strokeStyle = `rgba(255,210,122,${(0.32 * alpha).toFixed(3)})`;
        ctx.lineWidth = 0.9;
        ctx.beginPath();
        ctx.moveTo(-rayShort, 0);
        ctx.lineTo(rayShort, 0);
        ctx.moveTo(0, -rayShort);
        ctx.lineTo(0, rayShort);
        ctx.stroke();
        ctx.restore();

        // 恒星光球本体（中心炽白 -> 亮金 -> 暖琥珀边缘）
        ctx.globalCompositeOperation = "source-over";
        ctx.globalAlpha = alpha;
        const sunGrad = ctx.createRadialGradient(item.x, item.y, sunR * 0.1, item.x, item.y, sunR * 1.35);
        sunGrad.addColorStop(0, "rgba(255, 252, 240, 1)");
        sunGrad.addColorStop(0.42, "rgba(255, 224, 152, 0.96)");
        sunGrad.addColorStop(0.75, "rgba(236, 168, 62, 0.45)");
        sunGrad.addColorStop(1, "rgba(236, 168, 62, 0)");
        ctx.fillStyle = sunGrad;
        ctx.beginPath();
        ctx.arc(item.x, item.y, sunR * 1.35, 0, TAU);
        ctx.fill();
        ctx.globalAlpha = 1;
      } else {
        const coreR = Math.max(2.4, r * 0.95);
        ctx.globalAlpha = alpha * (steady ? 1 : 0.86 + 0.14 * local);
        ctx.drawImage(coreSprite, item.x - coreR, item.y - coreR, coreR * 2, coreR * 2);
        ctx.globalAlpha = 1;

        /* 非预设主星模式下的原版大主星额外辉光保留 */
        if (n.id === mainStarId) {
          ctx.globalCompositeOperation = "lighter";
          ctx.globalAlpha = alpha * (0.5 + 0.12 * breath);
          const mainR = glowSize * 1.7;
          ctx.drawImage(sprites.gold, item.x - mainR, item.y - mainR, mainR * 2, mainR * 2);
          ctx.globalAlpha = 1;
          ctx.globalCompositeOperation = "source-over";
        }
      }

      if (steady) {
        ctx.strokeStyle = n.id === boundFocusNodeId
          ? "rgba(255,210,122,.95)"
          : `rgba(${color[0]},${color[1]},${color[2]},.85)`;
        ctx.lineWidth = n.id === boundFocusNodeId ? 1.8 : 1.2;
        ctx.beginPath();
        ctx.arc(item.x, item.y, r + 5, 0, TAU);
        ctx.stroke();
      }

      /* 文字默认隐藏，只有选中节点时显示 */
      const showLabel = !item.absorption && !item.returning && n === selected;
      if (showLabel) {
        ctx.font = '11px "PingFang SC","Microsoft YaHei",sans-serif';
        ctx.textAlign = "center";
        ctx.fillStyle = "rgba(255,210,122,.95)";
        const labelText = isPublicMode
          ? (n.author ? `${n.author} · ${n.relationLabel || "依据"}` : n.name)
          : (isLiveMode && !knowledgeSources ? `${n.name} (${n.id})` : n.name);
        const label = knowledgeSources && labelText.length > 14 ? labelText.slice(0, 14) + "…" : labelText;
        fillOutlinedText(ctx, label, item.x, item.y + r + 14);
      }
    }
    ctx.globalAlpha = 1;
  }

  function worldRadius(n) {
    if (n.isMainStar) return primaryRadius;
    const weight = clamp(Number(n.sources?.weight) || 1, 1, 10);
    // 同一星域内保持体积关系；无主星时仍可独立观测行星。
    return primaryRadius ? Math.max(1.5, primaryRadius * (.032 + .012 * Math.sqrt(weight))) : 5 + Math.sqrt(weight);
  }

  function projectedRadius(n, scale) {
    const r = worldRadius(n) * scale;
    return n.isMainStar ? r : clamp(r, 1.9, Math.max(122, Math.min(W, H) * .4));
  }

  function planetLight(item, sun = null) {
    // 严格以当前星域中心恒星的实时世界坐标作为唯一主光源，实时计算受光面与晨昏线
    const sourcePos = sun?.world || skyOrigin;
    const dx = sourcePos.x - item.world.x, dy = sourcePos.y - item.world.y, dz = sourcePos.z - item.world.z;
    const distance = Math.hypot(dx, dy, dz) || 1;
    const vx = camera.x - item.world.x, vy = camera.y - item.world.y, vz = camera.z - item.world.z;
    const viewLength = Math.hypot(vx, vy, vz) || 1;
    const v = { x: vx / viewLength, y: vy / viewLength, z: vz / viewLength };
    const cameraRight = { x: viewCy, y: 0, z: -viewSy };
    const projection = cameraRight.x * v.x + cameraRight.z * v.z;
    const rx = cameraRight.x - projection * v.x, ry = -projection * v.y, rz = cameraRight.z - projection * v.z;
    const rightLength = Math.hypot(rx, ry, rz) || 1;
    const r = { x: rx / rightLength, y: ry / rightLength, z: rz / rightLength };
    const u = { x: v.y * r.z - v.z * r.y, y: v.z * r.x - v.x * r.z, z: v.x * r.y - v.y * r.x };
    const depth = (dx * v.x + dy * v.y + dz * v.z) / distance;
    const angle = Math.atan2(dx * u.x + dy * u.y + dz * u.z, dx * r.x + dy * r.y + dz * r.z);
    const starR = primaryRadius || (sun?.n?.atlasWorldRadius) || 48;
    return {
      depth, angle,
      angularSize: clamp(starR / distance, 0, .95),
      irradiance: clamp((6.2 * starR / distance) ** 2, .42, 1.38),
    };
  }

  function surfaceFor(item, radius, color, time, light) {
    const { depth, angularSize, irradiance } = light;
    const seed = hashString(item.n.id);
    // 所有星域的所有行星（无论全景还是近景）一经生成均持续自转，自转角速度与相位各具特色
    const spinDirection = (seed & 1) ? 1 : -1;
    const speed = (0.11 + (seed % 53) * 0.0022) * spinDirection;
    const initialPhase = ((seed >>> 6) % 360) * Math.PI / 180;
    const resolution = radius < 28 ? 64 : radius < 56 ? 128 : 224;
    const fps = radius >= 28 ? 16 : 8;
    const rotation = initialPhase + (Math.floor(time * fps) / fps) * speed;
    const lightQuant = radius >= 28 ? 128 : 36;
    const lightAngle = Math.round(light.angle * lightQuant) / lightQuant;
    const lightDepth = Math.round(clamp(depth, -1, 1) * lightQuant) / lightQuant;
    return createPlanetSurface(seed, lightAngle, color, lightDepth, resolution, rotation, irradiance, angularSize);
  }

  function drawPlanetRingHalf(ringSpec, radius, alpha, light, half) {
    if (!ringSpec || radius < 3.6) return;
    const startA = half === "back" ? Math.PI : 0;
    const endA = half === "back" ? TAU : Math.PI;
    const [rA, gA, bA] = ringSpec.colorA;
    const [rB, gB, bB] = ringSpec.colorB;
    const litScale = clamp(0.55 + 0.45 * light.irradiance, 0.45, 1.15);
    const baseOp = ringSpec.opacity * alpha * litScale;
    const bands = [
      { rMid: (ringSpec.inner + ringSpec.gapCenter - ringSpec.gapHalf) * 0.5, width: (ringSpec.gapCenter - ringSpec.gapHalf - ringSpec.inner), op: 0.72, rgb: [rA, gA, bA] },
      { rMid: (ringSpec.gapCenter + ringSpec.gapHalf + ringSpec.outer) * 0.5, width: (ringSpec.outer - (ringSpec.gapCenter + ringSpec.gapHalf)), op: 0.48, rgb: [rB, gB, bB] },
    ];
    ctx.save();
    ctx.rotate(ringSpec.tilt);
    ctx.scale(1, ringSpec.pitch);
    ctx.lineCap = "butt";
    for (const band of bands) {
      if (!(band.width > 0.02)) continue;
      const lineW = Math.max(0.8, band.width * radius);
      const rad = band.rMid * radius;
      // 柔和外环微晕
      ctx.strokeStyle = `rgba(${band.rgb[0]},${band.rgb[1]},${band.rgb[2]},${(baseOp * band.op * 0.36).toFixed(3)})`;
      ctx.lineWidth = lineW * 1.45;
      ctx.beginPath();
      ctx.arc(0, 0, rad, startA, endA);
      ctx.stroke();
      // 主星环尘埃带
      ctx.strokeStyle = `rgba(${band.rgb[0]},${band.rgb[1]},${band.rgb[2]},${(baseOp * band.op).toFixed(3)})`;
      ctx.lineWidth = lineW;
      ctx.beginPath();
      ctx.arc(0, 0, rad, startA, endA);
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawAtlasNode(item, focus, time, sun) {
    const n = item.n;
    const color = (Array.isArray(n.branchColor) && n.branchColor.length === 3)
      ? n.branchColor
      : (CLUSTERS[n.cluster]?.color || [213, 223, 237]);
    const radius = item.bodyRadius;
    const margin = n.isMainStar ? radius * 17 : radius * 3.2 + 48;
    if (item.x < -margin || item.x > W + margin || item.y < -margin || item.y > H + margin) return;
    const inspecting = n === selected;
    const highlight = inspecting || n === hovered;
    ctx.save();
    ctx.translate(item.x, item.y);
    const alpha = (focus && !focus.isMainStar && !n.isMainStar && !highlight && !neighbors.get(focus.id)?.has(n.id) ? .65 : 1)
      * item.returnVisibility * (1 - item.absorbProgress) * (n.dimmed ? .08 : 1);
    if (n.isMainStar) {
      stellarRenderer ||= createStellarRenderer(() => { lastOverlay = null; });
      ctx.globalAlpha = alpha;
      stellarRenderer(ctx, radius, hashString(n.id), time, {
        x: camera.x - item.world.x,
        y: camera.y - item.world.y,
        z: camera.z - item.world.z,
        yaw: camera.yaw,
        frameFraction: radius / Math.min(W, H),
      });
    } else {
      const seed = hashString(n.id);
      const transit = sun && item.z > sun.z &&
        Math.hypot(item.x - sun.x, item.y - sun.y) < sun.bodyRadius + radius;
      if (transit) {
        ctx.fillStyle = "#0b0c11";
        ctx.beginPath();
        ctx.arc(0, 0, radius, 0, TAU);
        ctx.fill();
      }

      const light = planetLight(item, sun);
      const atmoTint = getPlanetAtmosphereTint(seed, color);
      const ringSpec = getPlanetRingSpec(seed);
      const [ar, ag, ab] = atmoTint;
      const litFactor = clamp(0.42 + 0.58 * light.irradiance, 0.32, 1.12);
      const lx = Math.cos(light.angle) * radius * 0.28;
      const ly = -Math.sin(light.angle) * radius * 0.28;

      // 1. 极柔和外层大气散射光晕（6 段高斯式平滑衰减，彻底消除球体与光晕之间的生硬阶梯感）
      if (!transit) {
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        const hazeR = clamp(radius * 3.8, 16, 155);
        const mr = Math.round(ar * 0.70 + 255 * 0.30);
        const mg = Math.round(ag * 0.70 + 220 * 0.30);
        const mb = Math.round(ab * 0.74 + 178 * 0.26);
        const hazeAlpha = alpha * (0.095 + 0.065 * litFactor) * clamp(1 - (radius - 24) / 88, 0.42, 1);
        const haze = ctx.createRadialGradient(lx * 0.65, ly * 0.65, radius * 0.68, lx * 0.22, ly * 0.22, hazeR);
        haze.addColorStop(0.00, `rgba(${mr},${mg},${mb},${(hazeAlpha * 0.92).toFixed(3)})`);
        haze.addColorStop(0.18, `rgba(${mr},${mg},${mb},${(hazeAlpha * 0.74).toFixed(3)})`);
        haze.addColorStop(0.38, `rgba(${ar},${ag},${ab},${(hazeAlpha * 0.44).toFixed(3)})`);
        haze.addColorStop(0.60, `rgba(${ar},${ag},${ab},${(hazeAlpha * 0.19).toFixed(3)})`);
        haze.addColorStop(0.82, `rgba(${Math.round(ar * 0.75)},${Math.round(ag * 0.80)},${Math.round(ab * 0.94)},${(hazeAlpha * 0.05).toFixed(3)})`);
        haze.addColorStop(1.00, `rgba(${ar},${ag},${ab},0)`);
        ctx.fillStyle = haze;
        ctx.beginPath();
        ctx.arc(lx * 0.22, ly * 0.22, hazeR, 0, TAU);
        ctx.fill();
        ctx.restore();
      }

      // 2. 若为星环巨星，先绘制行星后半侧星环（被行星本体自然遮挡）
      if (ringSpec && !transit) {
        drawPlanetRingHalf(ringSpec, radius, alpha, light, "back");
      }

      // 3. 绘制多样化受恒星光照的写实行星本体
      ctx.globalAlpha = alpha;
      if (radius <= 5.2) {
        drawPlanetPhase(ctx, radius, light.angle, atmoTint, light.depth, light.irradiance, light.angularSize);
      } else {
        ctx.drawImage(surfaceFor(item, radius, color, time, light), -radius, -radius, radius * 2, radius * 2);
      }

      // 4. 跨越行星边缘（0.82R -> 1.00R -> 1.48R）的半透明大气层柔光桥接，让球面边缘与外部光晕无缝融为一体
      if (!transit && radius > 3.2) {
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        const bridgeOuter = radius * 1.48;
        const bridgeAlpha = alpha * (0.11 + 0.08 * litFactor) * clamp(1 - (radius - 42) / 110, 0.45, 1);
        const bridge = ctx.createRadialGradient(lx * 0.42, ly * 0.42, radius * 0.78, 0, 0, bridgeOuter);
        bridge.addColorStop(0.00, `rgba(${ar},${ag},${ab},0)`);
        bridge.addColorStop(0.28, `rgba(${ar},${ag},${ab},${(bridgeAlpha * 0.65).toFixed(3)})`);
        bridge.addColorStop(0.46, `rgba(${Math.min(255, ar + 18)},${Math.min(255, ag + 16)},${Math.min(255, ab + 14)},${bridgeAlpha.toFixed(3)})`);
        bridge.addColorStop(0.70, `rgba(${ar},${ag},${ab},${(bridgeAlpha * 0.34).toFixed(3)})`);
        bridge.addColorStop(1.00, `rgba(${ar},${ag},${ab},0)`);
        ctx.fillStyle = bridge;
        ctx.beginPath();
        ctx.arc(0, 0, bridgeOuter, 0, TAU);
        ctx.fill();
        ctx.restore();
      }

      // 5. 若为星环巨星，再绘制行星前半侧星环（从行星赤道前方优雅掠过）
      if (ringSpec && !transit) {
        drawPlanetRingHalf(ringSpec, radius, alpha, light, "front");
      }
    }
    if (highlight && !(n.isMainStar && inspecting)) {
      ctx.globalAlpha = 1;
      const ring = radius + (inspecting ? 8 : 4);
      ctx.strokeStyle = "rgba(222,204,165,.72)";
      ctx.lineWidth = 1;
      for (let i = 0; i < 4; i++) {
        const start = i * Math.PI / 2 + .3;
        ctx.beginPath();
        ctx.arc(0, 0, ring, start, start + .27);
        ctx.stroke();
      }
      ctx.font = "12px system-ui,sans-serif";
      ctx.textAlign = "center";
      ctx.shadowColor = "#03060c";
      ctx.shadowBlur = 5;
      ctx.fillStyle = "#eee5d5";
      const name = Array.from(n.name);
      fillOutlinedText(ctx, name.slice(0, 18).join("") + (name.length > 18 ? "…" : ""), 0, ring + 18);
    }
    ctx.restore();
  }

  function calibrateSky() {
    atlasHome = null;
    primaryRadius = 0;
    sampleOrbit = null;
    if (!skyId || !H) return;
    const main = mainStarNode();
    skyOrigin = main?.pos || { x: 0, y: 0, z: 0 };
    primaryRadius = main?.isMainStar ? stellarWorldRadius(nodes, main) : 0;
    sampleOrbit = createAtlasOrbits(nodes, main, skyId, worldRadius);
    for (const n of nodes) sampleOrbit(n, sceneTime, n.orbitPos);
    buildVolumetricFogField();
    if (main) frameCurrentOrbits(main);
    const home = atlasHome || HOME;
    skyDistance = Math.max(1, Math.hypot(home.x - skyOrigin.x, home.y - skyOrigin.y, home.z - skyOrigin.z));
  }

  function frameCurrentOrbits(main) {
    const bodies = nodes.map(n => ({ id: n.id, pos: n.orbitPos, atlasWorldRadius: n.atlasWorldRadius }));
    atlasHome = atlasHomeCamera(bodies, bodies.find(n => n.id === main.id), W, H, focal);
  }

  // 取景位置留出详情卡空间，移动端把选中的星球安排在上半屏。
  function inspect(n) {
    if (!running || !skyId) return;
    stopCameraMotion();
    if (!inspectionOrigin) inspectionOrigin = { ...camera };
    starInspected = Boolean(n.isMainStar);
    const to = atlasInspectCamera({ ...n, pos: n.orbitPos }, camera, W, H, focal, worldRadius(n), skyOrigin, primaryRadius);
    cameraReturn = { start: performance.now(), duration: reduceMotion.matches ? 1 : 950, from: { ...camera }, to, tracking: n.id };
  }

  /* ---------- 相机 ---------- */
  function distanceToBodies() {
    let nearest = Infinity;
    for (const node of nodes) {
      const p = node.orbitPos || node.pos;
      const distance = Math.hypot(camera.x - p.x, camera.y - p.y, camera.z - p.z) - worldRadius(node);
      nearest = Math.min(nearest, Math.max(0, distance));
    }
    return Number.isFinite(nearest) ? nearest : skyDistance;
  }

  function moveCamera(next) {
    let safe = atlasMovementPose(camera, next, skyOrigin, primaryRadius);
    if (skyId) {
      for (const node of nodes) {
        if (node.isMainStar) continue;
        safe = atlasMovementPose(camera, safe, node.orbitPos, worldRadius(node));
      }
    }
    const blocked = Math.hypot(safe.x - next.x, safe.y - next.y, safe.z - next.z) > .01;
    Object.assign(camera, safe);
    if (blocked) stopCameraMotion();
  }

  function queueZoom(amount) {
    if (!running || !skyId || !Number.isFinite(amount)) return;
    interruptFlight();
    const distance = clamp(distanceToBodies(), 20, skyDistance);
    zoomRemaining = clamp(zoomRemaining + amount * distance, -distance * 2, distance * 2);
  }

  function updateCamera(dt) {
    let f = 0;
    let r = 0;
    let u = 0;
    if (keys.has("w") || keys.has("arrowup")) f += 1;
    if (keys.has("s") || keys.has("arrowdown")) f -= 1;
    if (keys.has("d") || keys.has("arrowright")) r += 1;
    if (keys.has("a") || keys.has("arrowleft")) r -= 1;
    if (keys.has("space")) u += 1;
    if (keys.has("shift")) u -= 1;

    const cp = Math.cos(camera.pitch);
    const sp = Math.sin(camera.pitch);
    const cy = Math.cos(camera.yaw);
    const sy = Math.sin(camera.yaw);
    const forward = { x: -sy * cp, y: sp, z: -cy * cp };
    const inputLength = Math.hypot(f, r, u) || 1;
    const speed = skyId ? clamp(distanceToBodies() * .65, 28, 460) : 320;
    const blend = !skyId || reduceMotion.matches ? 1 : 1 - Math.exp(-dt * (f || r || u ? 5 : 4));
    const target = {
      x: (forward.x * f + cy * r) * speed / inputLength,
      y: (forward.y * f + u) * speed / inputLength,
      z: (forward.z * f - sy * r) * speed / inputLength,
    };
    velocity.x += (target.x - velocity.x) * blend;
    velocity.y += (target.y - velocity.y) * blend;
    velocity.z += (target.z - velocity.z) * blend;
    if (Math.hypot(velocity.x, velocity.y, velocity.z) < .01 && !f && !r && !u) {
      velocity.x = velocity.y = velocity.z = 0;
    }

    const zoom = zoomRemaining * (reduceMotion.matches ? 1 : 1 - Math.exp(-dt * 9));
    zoomRemaining -= zoom;
    const targetPosition = selected?.orbitPos;
    const zoomVector = targetPosition ? {
      x: targetPosition.x - camera.x,
      y: targetPosition.y - camera.y,
      z: targetPosition.z - camera.z,
    } : forward;
    const zoomLength = Math.hypot(zoomVector.x, zoomVector.y, zoomVector.z) || 1;
    if (Math.abs(zoomRemaining) < .01) zoomRemaining = 0;
    if (!velocity.x && !velocity.y && !velocity.z && !zoom) return;
    const limit = skyId ? Math.max(2000, skyDistance * 1.6) : 2000;
    const heightLimit = skyId ? limit : 1200;
    const next = {
      x: clamp(camera.x + velocity.x * dt + zoomVector.x / zoomLength * zoom, -limit, limit),
      y: clamp(camera.y + velocity.y * dt + zoomVector.y / zoomLength * zoom, -heightLimit, heightLimit),
      z: clamp(camera.z + velocity.z * dt + zoomVector.z / zoomLength * zoom, -limit, limit),
    };
    moveCamera(next);
  }

  function advanceOrbits(seconds) {
    sceneTime += seconds;
    if (!sampleOrbit) return;
    // 检视时镜头与行星同速平移，飞行中的目标点也随公转更新。
    const tracked = selected && (!cameraReturn || cameraReturn.tracking === selected.id);
    const previous = tracked && { ...selected.orbitPos };
    for (const n of nodes) sampleOrbit(n, sceneTime, n.orbitPos);
    if (!tracked) return;
    const target = cameraReturn ? cameraReturn.to : camera;
    const next = {
      x: target.x + (selected.orbitPos.x - previous.x),
      y: target.y + (selected.orbitPos.y - previous.y),
      z: target.z + (selected.orbitPos.z - previous.z),
    };
    Object.assign(target, atlasMovementPose(target, next, skyOrigin, primaryRadius));
  }

  function frame(now) {
    if (!running) return;
    const elapsed = Math.max(0, (now - last) / 1000);
    const dt = Math.min(.05, elapsed);
    last = now;
    if (motionEnabled && !document.hidden) advanceOrbits(elapsed);
    if (cameraReturn) {
      const p = clamp((now - cameraReturn.start) / cameraReturn.duration, 0, 1);
      const k = cameraReturn.easing === "out"
        ? 1 - Math.pow(1 - p, 3)
        : ease(p);
      Object.assign(camera, atlasFlightPose(cameraReturn.from, cameraReturn.to, k, skyOrigin, primaryRadius));
      if (p >= 1) {
        cameraReturn = null;
        if (resetButton) {
          resetButton.disabled = false;
          resetButton.textContent = "↺ 复位星图";
        }
        keys.clear();
      }
    } else {
      updateCamera(dt);
    }

    /* 用户按 WASD / 方向键 / Space / Shift 移动时，暂停公转；松开后从当前角度继续 */
    const orbiting =
      !keys.has("w") && !keys.has("a") && !keys.has("s") && !keys.has("d") &&
      !keys.has("arrowup") && !keys.has("arrowdown") && !keys.has("arrowleft") && !keys.has("arrowright") &&
      !keys.has("space") && !keys.has("shift");
    if (orbiting && !skyId && motionEnabled) {
      orbitAngle += dt * 0.05;
    }

    drawScene(sceneTime);
    raf = requestAnimationFrame(frame);
  }

  /* ---------- 节点卡片 ---------- */
  function showStarOverview(n) {
    stopCameraMotion();
    inspectionOrigin = null;
    starInspected = false;
    frameCurrentOrbits(n);
    const target = { ...atlasHome };
    if (W <= 760 && !(H <= 510 && W >= 600)) {
      const dx = n.orbitPos.x - target.x, dy = n.orbitPos.y - target.y, dz = n.orbitPos.z - target.z;
      const depth = dy * Math.sin(target.pitch) - (dx * Math.sin(target.yaw) + dz * Math.cos(target.yaw)) * Math.cos(target.pitch);
      const offset = H * .19 * depth / focal;
      target.x -= Math.sin(target.yaw) * Math.sin(target.pitch) * offset;
      target.y -= Math.cos(target.pitch) * offset;
      target.z -= Math.cos(target.yaw) * Math.sin(target.pitch) * offset;
      inspectionOrigin = { ...atlasHome };
    }
    if (!isAtAtlasHome() || inspectionOrigin) {
      cameraReturn = { start: performance.now(), duration: reduceMotion.matches ? 1 : 700,
        from: { ...camera }, to: target };
    }
  }

  function selectNode(n) {
    if (selected?.id !== n.id) {
      if (skyId && n.isMainStar) showStarOverview(n);
      else inspect(n);
    }
    selected = n;
    selectedAt = performance.now();
    card.hidden = false;
    if (pointSources) { pointSources.hidden = true; pointSources.replaceChildren(); }
    if (knowledgeSources) {
      cardCluster.textContent = n.domain;
      cardName.textContent = n.name;
      cardText.textContent = n.text;
      cardMeta.textContent = n.kind === "verified" ? "交锋中核验过" : "从工作台阅读画像点亮";
      for (const button of [focusButton, collapseButton, rewindButton, locateCitationButton, cardNodeIdEl, cardEvidenceEl]) {
        if (button) button.hidden = true;
      }
      const refs = knowledgeSources(n.sources);
      if (refs && pointSources) { pointSources.append(refs); pointSources.hidden = false; }
      return;
    }

    if (isPublicMode) {
      const evId = n.evidenceId || n.evidenceIds?.[0] || null;
      const ev = evId ? evidenceMap.get(evId) : null;
      cardCluster.textContent = n.kind === "claim"
        ? "当前讨论的句子"
        : `公开依据 · ${n.relationLabel || "待定"}`;
      if (cardNodeIdEl) {
        cardNodeIdEl.textContent = "";
        cardNodeIdEl.hidden = true;
      }
      cardName.textContent = n.kind === "claim"
        ? "你的这句话"
        : (n.author || ev?.author || n.name || "公开作者");
      cardText.textContent = `「${n.text || ev?.excerpt || n.name}」`;
      cardMeta.textContent = n.kind === "claim"
        ? "点击周围的星点，看看每条依据和它的关系"
        : `原作者：${n.author || ev?.author || "公开作者"} · 关系：${n.relationLabel || "待定"}`;

      if (cardEvidenceEl) {
        const snippet = ev?.title || n.label || "";
        if (n.kind !== "claim" && snippet) {
          cardEvidenceEl.textContent = `出处标题：${snippet}`;
          cardEvidenceEl.hidden = false;
        } else {
          cardEvidenceEl.textContent = "";
          cardEvidenceEl.hidden = true;
        }
      }

      if (focusButton) focusButton.hidden = true;
      if (collapseButton) collapseButton.hidden = true;
      if (rewindButton) rewindButton.hidden = true;
      if (locateCitationButton) {
        locateCitationButton.hidden = !(n.kind !== "claim" && evId && typeof onLocateEvidence === "function");
        locateCitationButton.dataset.evidenceId = evId || "";
        locateCitationButton.dataset.nodeId = n.id;
      }
      if (n.kind !== "claim" && evId && typeof onLocateEvidence === "function") {
        onLocateEvidence(evId, n.id, { fromCanvasClick: true });
      }
      return;
    }

    if (locateCitationButton) locateCitationButton.hidden = true;

    cardCluster.textContent = isLiveMode
      ? `议题分区 · ${n.clusterLabel} · v${currentGraphVersion}`
      : `信念区 ${n.cluster} · ${CLUSTERS[n.cluster]?.name || ""}`;
    if (cardNodeIdEl) {
      cardNodeIdEl.textContent = `节点 ID：${n.id}`;
      cardNodeIdEl.hidden = !isLiveMode;
    }
    cardName.textContent = n.name;
    cardText.textContent = `「${n.text}」`;
    cardMeta.textContent =
      `${mainIds.has(n.id) ? "主星 · " : ""}承重 ${n.S} · 依赖 ${n.deps.length} 条 · 支撑 ${(dependents.get(n.id) || []).length} 条`;
    if (rewindingMains.has(n.id)) cardMeta.textContent += " · 正在回溯";
    else if (collapsedMains.has(n.id)) cardMeta.textContent += " · 已坍缩为黑洞";

    if (cardEvidenceEl) {
      if (isLiveMode && n.evidenceIds.length > 0) {
        const labels = n.evidenceIds.map((eid) => {
          const ev = evidenceMap.get(eid);
          return ev ? `${eid}（${ev.author || "self"}）` : eid;
        });
        cardEvidenceEl.textContent = `关联证据：${labels.join("、")}`;
        cardEvidenceEl.hidden = false;
      } else {
        cardEvidenceEl.textContent = "";
        cardEvidenceEl.hidden = true;
      }
    }

    if (focusButton) {
      focusButton.hidden = !isLiveMode;
      const isBound = boundFocusNodeId === n.id;
      focusButton.textContent = isBound ? "已绑定为焦点 · 点击取消" : "以此节点为焦点";
      focusButton.dataset.nodeId = n.id;
    }

    if (collapseButton) collapseButton.hidden = !mainIds.has(n.id) || collapsedMains.has(n.id);
    if (rewindButton) rewindButton.hidden = !collapsedMains.has(n.id) || rewindingMains.has(n.id);
  }

  function clearSelection(options = null) {
    const restoreCamera = options?.restoreCamera !== false;
    if (document.body.classList.contains('story-on') && restoreCamera) {
      if (card) card.hidden = true;
      return;
    }
    if (restoreCamera) {
      stopCameraMotion();
      if (inspectionOrigin && running) {
        cameraReturn = { start: performance.now(), duration: reduceMotion.matches ? 1 : 700,
          from: { ...camera }, to: inspectionOrigin };
      }
    }
    inspectionOrigin = null;
    starInspected = false;
    selected = null;
    hovered = null;
    selectedAt = 0;
    if (card) card.hidden = true;
    if (collapseButton) collapseButton.hidden = true;
    if (rewindButton) rewindButton.hidden = true;
    if (focusButton) focusButton.hidden = true;
    if (locateCitationButton) locateCitationButton.hidden = true;
  }

  function pick(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    let best = null;
    let bestD = Infinity;
    // 从前向后检查实体遮挡。盘面后的行星仍可通过主星列表访问。
    for (let i = projected.length - 1; i >= 0; i--) {
      const item = projected[i];
      if (item.absorption || item.returning) continue;
      const d = Math.hypot(item.x - x, item.y - y);
      const solid = skyId && !collapsedMains.has(item.n.id) ? item.bodyRadius : 0;
      if (solid && d <= solid) return best || item.n;
      const hitRadius = solid ? Math.max(18, solid + 3) : collapsedMains.has(item.n.id)
        ? (item.n === selected ? 35 : 25)
        : Math.max(18, clamp((2.2 + item.n.S * .5) * item.scale, 1.5, 16) + 12);
      if (d < hitRadius && d < bestD) {
        best = item.n;
        bestD = d;
      }
    }
    return best;
  }

  /* ---------- 交互 ---------- */
  function onPointerDown(e) {
    if (!running || e.button !== 0) return;
    interruptFlight();
    if (e.pointerType === "touch") {
      touchPoints.set(e.pointerId, { x: e.clientX, y: e.clientY });
      canvas.setPointerCapture(e.pointerId);
      if (touchPoints.size === 2) {
        const [a, b] = touchPoints.values();
        pinchDistance = Math.hypot(a.x - b.x, a.y - b.y);
        moved = 999;
        return;
      }
      if (touchPoints.size > 2) return;
    }
    dragging = true;
    pointerId = e.pointerId;
    downX = e.clientX;
    downY = e.clientY;
    downAt = performance.now();
    downNode = pick(e.clientX, e.clientY);
    moved = 0;
    canvas.setPointerCapture(e.pointerId);
    canvas.style.cursor = "grabbing";
  }

  function onPointerMove(e) {
    if (!running || cameraReturn) return;
    if (touchPoints.has(e.pointerId)) {
      touchPoints.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touchPoints.size >= 2) {
        const [a, b] = touchPoints.values();
        const distance = Math.hypot(a.x - b.x, a.y - b.y);
        if (pinchDistance > 0 && distance > 0) queueZoom(clamp(Math.log(distance / pinchDistance) * .45, -.12, .12));
        pinchDistance = distance;
        return;
      }
    }
    if (dragging && e.pointerId === pointerId) {
      const dx = e.clientX - downX;
      const dy = e.clientY - downY;
      if (dx || dy) {
        const pivot = skyId && selected?.orbitPos;
        const oldYaw = camera.yaw, oldPitch = camera.pitch;
        camera.yaw -= dx * .0032;
        camera.pitch = clamp(camera.pitch - dy * .0028, -1.4, 1.4);
        if (pivot) {
          // 保存焦点在镜头坐标中的位置；环绕中也保留为详情卡留出的画幅。
          const px = camera.x - pivot.x, py = camera.y - pivot.y, pz = camera.z - pivot.z;
          const x = px * Math.cos(oldYaw) - pz * Math.sin(oldYaw);
          const z = px * Math.sin(oldYaw) + pz * Math.cos(oldYaw);
          const y = py * Math.cos(oldPitch) + z * Math.sin(oldPitch);
          const depth = z * Math.cos(oldPitch) - py * Math.sin(oldPitch);
          const rotated = y * Math.sin(camera.pitch) + depth * Math.cos(camera.pitch);
          const next = {
            x: pivot.x + x * Math.cos(camera.yaw) + rotated * Math.sin(camera.yaw),
            y: pivot.y + y * Math.cos(camera.pitch) - depth * Math.sin(camera.pitch),
            z: pivot.z - x * Math.sin(camera.yaw) + rotated * Math.cos(camera.yaw),
          };
          Object.assign(camera, atlasMovementPose(camera, next, skyOrigin, primaryRadius));
        }
        downX = e.clientX;
        downY = e.clientY;
        moved += Math.abs(dx) + Math.abs(dy);
      }
      return;
    }
    hoverPoint = e.pointerType === "touch" ? null : { x: e.clientX, y: e.clientY };
    hovered = pick(e.clientX, e.clientY);
    canvas.style.cursor = hovered ? "pointer" : "grab";
  }

  function onPointerUp(e) {
    if (!running) return;
    if (touchPoints.has(e.pointerId)) {
      const wasPinching = touchPoints.size >= 2;
      touchPoints.delete(e.pointerId);
      if (wasPinching) {
        pinchDistance = 0;
        moved = 999;
        if (touchPoints.size) {
          const [id, point] = touchPoints.entries().next().value;
          pointerId = id;
          downX = point.x;
          downY = point.y;
          dragging = true;
        } else {
          pointerId = null;
          dragging = false;
        }
        return;
      }
    }
    if (e.pointerId !== pointerId) return;
    const wasDragging = dragging;
    dragging = false;
    pointerId = null;
    try {
      canvas.releasePointerCapture(e.pointerId);
    } catch {
      // 忽略
    }

    if (e.type !== "pointercancel" && wasDragging && moved < 6 && performance.now() - downAt < 500) {
      const n = downNode && nodeById.get(downNode.id);
      if (n) selectNode(n);
      else clearSelection();
    }
    canvas.style.cursor = hovered ? "pointer" : "grab";
  }

  function onWheel(e) {
    if (!running || !skyId) return;
    if (document.body.classList.contains('story-on')) return;
    e.preventDefault();
    const pixels = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? H : 1);
    queueZoom(-clamp(pixels / 500, -.5, .5));
  }

  function onPointerLeave() {
    hoverPoint = null;
    if (!dragging) {
      hovered = null;
      canvas.style.cursor = "grab";
    }
  }

  function isTyping(e) {
    const t = e.target;
    return Boolean(t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable));
  }

  function hasBlockingOverlay() {
    return Boolean(
      document.body.classList.contains('story-on') ||
      document.querySelector('#pioneerView:not([hidden]), #readerModal:not([hidden]), .explore-modal:not([hidden]), #storyNoticeModal:not([hidden])')
    );
  }

  function onKeyDown(e) {
    if (!running || hasBlockingOverlay() || isTyping(e)) return;
    if (e.target.closest?.("details, [role=dialog]:not(.galaxy), .node-card")) return;
    if (e.code === "Space" && e.target.closest?.("button, a, summary")) return;
    if (e.code === "Space" || e.key === " ") {
      interruptFlight();
      keys.add("space");
      e.preventDefault();
      return;
    }
    const k = e.key.toLowerCase();
    if (
      k === "w" || k === "a" || k === "s" || k === "d" ||
      k === "arrowup" || k === "arrowdown" || k === "arrowleft" || k === "arrowright" ||
      k === "shift"
    ) {
      interruptFlight();
      keys.add(k);
      if (k.startsWith("arrow")) e.preventDefault();
    }
  }

  function onKeyUp(e) {
    if (e.code === "Space" || e.key === " ") {
      keys.delete("space");
      return;
    }
    keys.delete(e.key.toLowerCase());
  }

  function onKeyDownCapture(e) {
    if (!running || hasBlockingOverlay() || isTyping(e)) return;
    if (e.key === "Escape" && selected) {
      clearSelection();
      e.stopPropagation();
    }
  }

  function onResize() {
    const wasHome = isAtAtlasHome();
    resize();
    if (!running || !atlasHome) return;
    if (selected?.isMainStar && !starInspected) {
      showStarOverview(selected);
    } else if (selected) {
      inspectionOrigin = { ...atlasHome };
      inspect(selected);
    } else if (wasHome || cameraReturn) {
      Object.assign(camera, atlasHome);
      cameraReturn = null;
      if (resetButton) {
        resetButton.disabled = false;
        resetButton.textContent = "↺ 复位星图";
      }
    }
  }

  function onBlur() {
    keys.clear();
    touchPoints.clear();
    pinchDistance = 0;
    stopCameraMotion();
    dragging = false;
    pointerId = null;
  }

  /* ---------- 生命周期 ---------- */
  function mainStarNode() {
    const star = nodes.find(n => n.isMainStar);
    if (star) return star;
    let main = null;
    for (const n of nodes) {
      if (!main || n.S > main.S) main = n;
    }
    return main;
  }

  /* 以主星为中心，算刚好装下所有星星的镜头距离 */
  function getHome() {
    if (atlasHome) return { ...atlasHome };
    const main = mainStarNode();
    if (!main) return { ...HOME };

    let R = 1;
    for (const n of nodes) {
      R = Math.max(
        R,
        Math.hypot(
          n.pos.x - main.pos.x,
          n.pos.y - main.pos.y,
          n.pos.z - main.pos.z
        )
      );
    }

    const vHalf = FOV / 2;
    const hHalf = Math.atan(Math.tan(vHalf) * (W / Math.max(1, H)));
    const minHalf = Math.min(vHalf, hHalf);
    const fit = W / Math.max(1, H) < 1 ? 1.12 : 1.16;
    const z = clamp((R / Math.tan(minHalf)) * fit, 220, 4200);

    return {
      x: main.pos.x,
      y: main.pos.y,
      z: main.pos.z + z,
      yaw: 0,
      pitch: 0,
    };
  }

  function start() {
    if (running) return;
    running = true;
    if (sky === undefined && skyId) sky = createDeepSky(document.getElementById("deepSky"));
    resize();

    const home = getHome();
    const main = mainStarNode();

    if (main && !reduceMotion.matches) {
      // 从沿用同一光轴的近处轻缓拉开，避免环绕视角在入场时突然翻转。
      const from = skyId ? {
        ...home,
        x: main.pos.x + (home.x - main.pos.x) * .78,
        y: main.pos.y + (home.y - main.pos.y) * .78,
        z: main.pos.z + (home.z - main.pos.z) * .78,
      } : { x: main.pos.x, y: main.pos.y, z: main.pos.z + 130, yaw: 0, pitch: 0 };
      Object.assign(camera, from);
      cameraReturn = {
        start: performance.now(),
        duration: skyId ? 1950 : 2600,
        easing: "out",
        from: { ...from },
        to: { ...home },
      };
      if (resetButton) {
        resetButton.disabled = true;
        resetButton.textContent = "镜头推进中…";
      }
    } else {
      Object.assign(camera, home);
      cameraReturn = null;
      if (resetButton) {
        resetButton.disabled = false;
        resetButton.textContent = "↺ 复位星图";
      }
    }

    clearSelection({ restoreCamera: false });
    keys.clear();
    hinted(false);
    last = performance.now();
    raf = requestAnimationFrame(frame);
    clearTimeout(hintTimer);
    hintTimer = setTimeout(() => hinted(true), 9000);
  }

  function stop() {
    stopCameraMotion();
    touchPoints.clear();
    pinchDistance = 0;
    running = false;
    cancelAnimationFrame(raf);
    keys.clear();
    dragging = false;
    pointerId = null;
    clearSelection({ restoreCamera: false });
    clearTimeout(hintTimer);
    hinted(false);
  }

  function hinted(dim) {
    if (!hint) return;
    hint.classList.toggle("dim", dim);
  }

  function reset() {
    stopCameraMotion();
    if (cameraReturn && !skyId) return;
    inspectionOrigin = null;
    const now = performance.now();
    rewindMains([...collapsedMains.keys()], now);
    if (skyId && nodes.length) frameCurrentOrbits(mainStarNode());
    const home = getHome();
    const yaw = (((home.yaw - camera.yaw + Math.PI) % TAU) + TAU) % TAU - Math.PI;
    cameraReturn = {
      start: now + (reduceMotion.matches ? 0 : 200),
      duration: reduceMotion.matches ? 1 : COLLAPSE_MS * 1.35,
      from: { ...camera },
      to: { ...home, yaw: camera.yaw + yaw },
    };
    if (resetButton) {
      resetButton.disabled = true;
      resetButton.textContent = skyId ? "复位中…" : "↶ 时间回溯中";
    }
    keys.clear();
    hovered = null;
    clearSelection();
  }

  function selectNodeById(id) {
    const target = nodeById.get(id);
    if (target) {
      selectNode(target);
      return true;
    }
    return false;
  }

  function setNodeDimmed(id, dimmed = true) {
    const node = nodeById.get(id);
    if (node) node.dimmed = Boolean(dimmed);
  }

  // 围绕当前主视角星球做一个小角度转头，看向关联星球，但主星不离开画面。
  function orbitTowardNodeById(id, maxAngle = 0.5) {
    const target = nodeById.get(id);
    const anchor = selected;
    if (!target || !anchor) return false;
    const pivot = anchor.orbitPos || skyOrigin;
    const tp = target.orbitPos || target.pos;
    const toAngle = Math.atan2(tp.x - pivot.x, tp.z - pivot.z);
    const camAngle = Math.atan2(camera.x - pivot.x, camera.z - pivot.z);
    let delta = Math.atan2(Math.sin(toAngle - camAngle), Math.cos(toAngle - camAngle));
    delta = Math.max(-maxAngle, Math.min(maxAngle, delta));
    if (Math.abs(delta) < 0.01) return false;
    const oldYaw = camera.yaw;
    const oldPitch = camera.pitch;
    camera.yaw += delta;
    const px = camera.x - pivot.x, py = camera.y - pivot.y, pz = camera.z - pivot.z;
    const x = px * Math.cos(oldYaw) - pz * Math.sin(oldYaw);
    const z = px * Math.sin(oldYaw) + pz * Math.cos(oldYaw);
    const y = py * Math.cos(oldPitch) + z * Math.sin(oldPitch);
    const depth = z * Math.cos(oldPitch) - py * Math.sin(oldPitch);
    const rotated = y * Math.sin(camera.pitch) + depth * Math.cos(camera.pitch);
    const to = {
      ...camera,
      x: pivot.x + x * Math.cos(camera.yaw) + rotated * Math.sin(camera.yaw),
      y: pivot.y + y * Math.cos(camera.pitch) - depth * Math.sin(camera.pitch),
      z: pivot.z - x * Math.sin(camera.yaw) + rotated * Math.cos(camera.yaw),
    };
    cameraReturn = { start: performance.now(), duration: reduceMotion.matches ? 1 : 1200, from: { ...camera }, to, tracking: null };
    return true;
  }

  // 让镜头绕主星缓慢自转（星史用），主星始终在画面中心。
  function orbitBy(deltaYaw) {
    if (!deltaYaw) return;
    const pivot = skyOrigin;
    const oldYaw = camera.yaw;
    const oldPitch = camera.pitch;
    camera.yaw += deltaYaw;
    const px = camera.x - pivot.x, py = camera.y - pivot.y, pz = camera.z - pivot.z;
    const x = px * Math.cos(oldYaw) - pz * Math.sin(oldYaw);
    const z = px * Math.sin(oldYaw) + pz * Math.cos(oldYaw);
    const y = py * Math.cos(oldPitch) + z * Math.sin(oldPitch);
    const depth = z * Math.cos(oldPitch) - py * Math.sin(oldPitch);
    const rotated = y * Math.sin(camera.pitch) + depth * Math.cos(camera.pitch);
    camera.x = pivot.x + x * Math.cos(camera.yaw) + rotated * Math.sin(camera.yaw);
    camera.y = pivot.y + y * Math.cos(camera.pitch) - depth * Math.sin(camera.pitch);
    camera.z = pivot.z - x * Math.sin(camera.yaw) + rotated * Math.cos(camera.yaw);
  }

  function setCameraPose(pose) {
    if (!pose) return;
    Object.assign(camera, pose);
    cameraReturn = null;
  }

  function getCameraPose() {
    return { ...camera };
  }

  function flyToPose(pose, duration = 900) {
    if (!pose) return;
    cameraReturn = { start: performance.now(), duration: reduceMotion.matches ? 1 : duration, from: { ...camera }, to: { ...pose }, tracking: null };
  }

  function setGraphData(liveNodes, options = {}) {
    rebuildGraphState(liveNodes, { live: true, publicMode: false, ...options });
  }

  function setKnowledgeMap(map, sourceDetails) {
    // 同一领域的星点围绕同一中心，每个领域独立定位，四种既有星云颜色循环使用。
    const domains = map.domains.filter((domain) => domain.points.length);
    const nodes = domains.flatMap((domain, index) => {
      const angle = index * Math.PI * (3 - Math.sqrt(5));
      const y = 1 - 2 * (index + 0.5) / domains.length;
      const radius = Math.sqrt(1 - y * y) * 240;
      const center = { x: radius * Math.cos(angle), y: 210 * y, z: radius * Math.sin(angle) };
      return domain.points.map((point) => ({
        ...point, name: point.title, text: point.description || "", domain: domain.name,
        cluster: (index % 4) + 1, domainIndex: index + 1, center,
      }));
    });
    rebuildGraphState(nodes, { live: true, knowledgeSources: sourceDetails, graphVersion: map.version });
  }

  function setPublicGraphData(publicAnalysis, options = {}) {
    const rawNodes = Array.isArray(publicAnalysis?.nodes) ? publicAnalysis.nodes : [];
    const rawEdges = Array.isArray(publicAnalysis?.edges) ? publicAnalysis.edges : [];
    const claimNode = rawNodes.find((n) => n.kind === "claim") || null;
    const mappedNodes = rawNodes.map((n) => {
      const vis = n.kind === "claim"
        ? PUBLIC_RELATION_VISUALS.claim
        : (PUBLIC_RELATION_VISUALS[n.relation] || PUBLIC_RELATION_VISUALS.unknown);
      const deps = [];
      if (n.kind !== "claim" && claimNode && n.id !== claimNode.id) {
        deps.push(claimNode.id);
      }
      return {
        ...n,
        id: n.id,
        cluster: vis.slot,
        name: n.label || n.name || n.text || n.id,
        text: n.text || n.label || n.id,
        S: n.kind === "claim" ? 6 : 2,
        d: n.kind === "claim" ? 0 : 1,
        deps,
        evidenceIds: Array.isArray(n.evidenceIds)
          ? n.evidenceIds
          : (n.evidenceId ? [n.evidenceId] : []),
      };
    });
    rebuildGraphState(mappedNodes, {
      live: true,
      publicMode: true,
      edges: rawEdges,
      graphVersion: publicAnalysis?.graphVersion ?? options.graphVersion ?? 0,
      evidenceIndex: options.evidenceIndex ?? [],
      boundFocusNodeId: options.highlightedNodeId ?? null,
    });
  }

  locateCitationButton?.addEventListener("click", () => {
    const evId = locateCitationButton.dataset.evidenceId;
    const nodeId = locateCitationButton.dataset.nodeId;
    if (evId && typeof onLocateEvidence === "function") {
      onLocateEvidence(evId, nodeId, { closeGalaxy: true });
    }
  });

  focusButton?.addEventListener("click", () => {
    if (!selected || typeof onBindFocusNode !== "function") return;
    const nextId = boundFocusNodeId === selected.id ? null : selected.id;
    boundFocusNodeId = nextId;
    onBindFocusNode(nextId);
    selectNode(selected);
  });

  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointercancel", onPointerUp);
  canvas.addEventListener("pointerleave", onPointerLeave);
  canvas.addEventListener("wheel", onWheel, { passive: false });
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);
  window.addEventListener("keydown", onKeyDownCapture, true);
  window.addEventListener("resize", onResize);
  window.addEventListener("blur", onBlur);
  cardClose.addEventListener("click", clearSelection);
  collapseButton?.addEventListener("click", collapseMain);
  rewindButton?.addEventListener("click", rewindMain);
  resetButton?.addEventListener("click", reset);

  if (new URLSearchParams(location.search).has("debug")) {
    window.__galaxy = {
      get nodes() { return nodes; },
      get mainIds() { return mainIds; },
      get connectedMains() { return connectedMains; },
      collapsedMains,
      absorbedStars,
      rewindingMains,
      returningStars,
      collapseMain,
      rewindMain,
      reset,
      selectNode,
      selectNodeById,
      setGraphData,
      camera,
      get cameraReturn() { return cameraReturn; },
      project,
      absorbedPositionAt,
      makeAbsorbPlane,
      get projected() { return projected; },
    };
  }

  const yieldFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()));

  // 分帧异步预热：在星际转场幕布后逐帧完成 WebGL 着色器编译、银河天幕上传、恒星纹理及所有行星程序化材质缓存，
  // 彻底消除首次进入星图时的长帧卡顿与纹理弹窗，优先保证入场 60fps 丝滑流畅。
  async function warmup({ onProgress } = {}) {
    if (!skyId) return;
    onProgress?.('正在点亮深空银河天幕…');
    resize();
    if (sky === undefined) {
      sky = createDeepSky(document.getElementById("deepSky"));
    }
    await yieldFrame();

    if (!volumeFogSprites) {
      getVolumeFogSprites();
      if (nodes.length) buildVolumetricFogField();
      await yieldFrame();
    }

    const main = mainStarNode();
    onProgress?.('正在凝塑恒星日冕与光球…');
    stellarRenderer ||= createStellarRenderer(() => { lastOverlay = null; });
    if (typeof stellarRenderer.warmup === 'function') {
      await stellarRenderer.warmup(main ? hashString(main.id) : null);
    }
    await yieldFrame();

    // 等待银河全景贴图完成解码、上传与 Mipmap 生成，避免入场中途 GPU 卡顿
    if (typeof sky?.whenReady === 'function') {
      await sky.whenReady(2600);
    }
    await yieldFrame();

    // 按每帧 ~12ms 时间片分批预热所有星球程序化地貌材质（先预热 64px 全景，再为高权重星球预热 128px）
    const planets = nodes
      .filter((n) => !n.isMainStar)
      .sort((a, b) => (b.S || 0) - (a.S || 0));
    if (planets.length) {
      onProgress?.(`正在凝塑 ${planets.length} 颗知识星球地貌…`);
      let sliceStart = performance.now();
      for (const n of planets) {
        const seed = hashString(n.id);
        const built = prewarmPlanetSurface(seed, 64);
        if (built && performance.now() - sliceStart >= 12) {
          await yieldFrame();
          sliceStart = performance.now();
        }
      }
      await yieldFrame();
      sliceStart = performance.now();
      for (const n of planets.slice(0, 8)) {
        const seed = hashString(n.id);
        const built = prewarmPlanetSurface(seed, 128);
        if (built && performance.now() - sliceStart >= 12) {
          await yieldFrame();
          sliceStart = performance.now();
        }
      }
      await yieldFrame();
    }

    // 在转场幕布遮罩下静默预渲染一帧，提前触发 GPU 纹理上传与渲染热路径 JIT
    onProgress?.('正在校准三维星轨与镜头…');
    const home = getHome();
    if (main && !reduceMotion.matches) {
      Object.assign(camera, {
        ...home,
        x: main.pos.x + (home.x - main.pos.x) * .78,
        y: main.pos.y + (home.y - main.pos.y) * .78,
        z: main.pos.z + (home.z - main.pos.z) * .78,
      });
    } else {
      Object.assign(camera, home);
    }
    lastOverlay = null;
    drawScene(sceneTime);
    await yieldFrame();
  }

  return {
    start,
    stop,
    reset,
    warmup,
    setGraphData,
    setPublicGraphData,
    setKnowledgeMap,
    selectNodeById,
    orbitTowardNodeById,
    orbitBy,
    setCameraPose,
    getCameraPose,
    flyToPose,
    setNodeDimmed,
    clearSelection,
    inspectNodeById: (id, band = 'white') => {
      const node = nodeById.get(id);
      if (!node) return;
      stellarBand = band;
      if (!node.isMainStar || !starInspected || selected !== node) inspect(node);
    },
    getStellarBand: () => starInspected && selected?.isMainStar ? stellarBand : null,
    getSceneTime: () => sceneTime,
    getNodes: () => nodes.slice(),
    getProjectedNodes: () => projected.map((item) => ({ id: item.n.id, x: item.x, y: item.y, z: item.z, scale: item.scale })),
  };
}
