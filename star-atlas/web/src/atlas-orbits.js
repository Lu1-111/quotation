import { stellarWorldRadius } from './atlas-framing.js';

const TAU = Math.PI * 2;
const dot = (a,b) => a.x*b.x + a.y*b.y + a.z*b.z;
const norm = v => Math.hypot(v.x,v.y,v.z);

function unit(v) {
  const n = norm(v);
  return { x:v.x/n, y:v.y/n, z:v.z/n };
}

function cross(a,b) {
  return { x:a.y*b.z-a.z*b.y, y:a.z*b.x-a.x*b.z, z:a.x*b.y-a.y*b.x };
}

function perpendicular(axis) {
  const guide = Math.abs(axis.y)<.9 ? {x:0,y:1,z:0} : {x:1,y:0,z:0};
  return unit(cross(axis,guide));
}

function seedFraction(key) {
  let h = 2166136261;
  for (const char of key) h = Math.imul(h ^ char.codePointAt(0),16777619);
  h ^= h >>> 16;
  h = Math.imul(h,0x45d9f3b);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function copyPoint(out,p) {
  out.x=p.x; out.y=p.y; out.z=p.z;
  return out;
}

export const MAX_SECTOR_ORBITS = 8;

// 恒星预设 8 条确定性三维天文轨道（零随机抖动；每条轨道拥有独立半径与和谐空间倾角/升交点，按 120°/60° 对称展开）
export const PRESET_ORBIT_SPECS = Object.freeze([
  { index: 0, radiusFactor: 4.50, inclination: 0.244, ascendingNode: 0.262 }, // 14°, 15°  核心主黄道内轨
  { index: 1, radiusFactor: 5.32, inclination: 0.559, ascendingNode: 2.356 }, // 32°, 135° 升交第一倾斜轨
  { index: 2, radiusFactor: 6.18, inclination: 0.803, ascendingNode: 4.451 }, // 46°, 255° 降交第二倾斜轨
  { index: 3, radiusFactor: 7.08, inclination: 0.384, ascendingNode: 1.309 }, // 22°, 75°  中轨副黄道面
  { index: 4, radiusFactor: 8.02, inclination: 0.977, ascendingNode: 3.403 }, // 56°, 195° 高倾角共振中轨
  { index: 5, radiusFactor: 9.00, inclination: 0.663, ascendingNode: 5.498 }, // 38°, 315° 交错中外轨
  { index: 6, radiusFactor: 10.02, inclination: 1.152, ascendingNode: 0.785 }, // 66°, 45°  高纬极光星环轨
  { index: 7, radiusFactor: 11.10, inclination: 0.873, ascendingNode: 2.880 }, // 50°, 165° 远疆外围天球轨
]);

function orbitBasisFromSpec(spec) {
  const cosO = Math.cos(spec.ascendingNode);
  const sinO = Math.sin(spec.ascendingNode);
  const cosI = Math.cos(spec.inclination);
  const sinI = Math.sin(spec.inclination);
  return {
    uVec: { x: cosO, y: 0, z: sinO },
    vVec: { x: -sinO * cosI, y: sinI, z: cosO * cosI },
    normal: { x: sinO * sinI, y: cosI, z: -cosO * sinI },
  };
}

function buildUndirectedAdj(planets) {
  const idSet = new Set(planets.map(n => n.id));
  const adj = new Map(planets.map(n => [n.id, new Set()]));
  for (const n of planets) {
    for (const dep of n.deps || []) {
      if (dep !== n.id && idSet.has(dep)) {
        adj.get(n.id).add(dep);
        adj.get(dep).add(n.id);
      }
    }
  }
  return adj;
}

function sharedTokenScore(a, b) {
  const sa = String(a || '').replace(/\s+/g, '');
  const sb = String(b || '').replace(/\s+/g, '');
  if (!sa || !sb) return 0;
  if (sa === sb) return 6;
  let hits = 0;
  for (let i = 0; i < sa.length - 1; i++) {
    const gram = sa.slice(i, i + 2);
    if (sb.includes(gram)) hits += 1;
  }
  return Math.min(4, hits);
}

// 将星域内所有行星按“细分领域相近 + 关联连线密切”聚类到至多 8 条预设轨道
function clusterPlanetsIntoOrbits(planets, adj, distanceOf) {
  if (planets.length === 0) return [];

  // 1. 先按显式细分领域（domain + branchName/branchId）建立初始簇
  const byGroup = new Map();
  for (const node of planets) {
    const domain = String(node.sources?.domain || node.domain || '').trim();
    const branch = String(node.sources?.branchName || node.branchName || node.branchId || '').trim();
    const key = branch ? `${domain}::${branch}` : domain ? `${domain}::__main__` : '__default__';
    if (!byGroup.has(key)) {
      byGroup.set(key, { key, domain, branch, members: [] });
    }
    byGroup.get(key).members.push(node);
  }

  let clusters = [...byGroup.values()];

  // 若全部行星属于同一未细分标签，则优先按直接连线连通分量分轨；若仍无连线且数量较多，按内外径向层次有序分为多条预设轨道
  if (clusters.length === 1 && planets.length > 1) {
    const visited = new Set();
    const comps = [];
    for (const node of planets) {
      if (visited.has(node.id)) continue;
      const queue = [node];
      const members = [];
      visited.add(node.id);
      while (queue.length) {
        const cur = queue.shift();
        members.push(cur);
        for (const nbId of adj.get(cur.id) || []) {
          if (visited.has(nbId)) continue;
          const nb = planets.find(p => p.id === nbId);
          if (nb) {
            visited.add(nb.id);
            queue.push(nb);
          }
        }
      }
      comps.push({
        key: `${clusters[0].key}#c${comps.length}`,
        domain: clusters[0].domain,
        branch: clusters[0].branch,
        members,
      });
    }

    const hasExplicitLinks = [...adj.values()].some(s => s.size > 0);
    if (hasExplicitLinks && comps.length > 1) {
      clusters = comps;
    } else if (!hasExplicitLinks && planets.length >= 2) {
      // 无细分标签且无连线（如未分组测试集合）：保持原有内外顺序，平滑分配至 2..8 条预设轨道
      const sorted = [...planets].sort((a, b) => distanceOf(a) - distanceOf(b) || String(a.id).localeCompare(String(b.id)));
      const trackCount = Math.min(MAX_SECTOR_ORBITS, sorted.length);
      clusters = Array.from({ length: trackCount }, (_, idx) => ({
        key: `${clusters[0].key}#t${idx}`,
        domain: clusters[0].domain,
        branch: clusters[0].branch,
        members: [],
      }));
      for (let i = 0; i < sorted.length; i++) {
        const bucket = Math.min(trackCount - 1, Math.floor((i * trackCount) / sorted.length));
        clusters[bucket].members.push(sorted[i]);
      }
      clusters = clusters.filter(c => c.members.length > 0);
    }
  }

  // 2. 若初始细分组超过 8 个，按“跨组连线数 -> 同领域 -> 细分领域语义相近 -> 优先合并小组”迭代合并至 <= 8 条轨道
  const countLinksBetween = (a, b) => {
    const bIds = new Set(b.members.map(n => n.id));
    let count = 0;
    for (const n of a.members) {
      for (const nb of adj.get(n.id) || []) {
        if (bIds.has(nb)) count += 1;
      }
    }
    return count;
  };

  while (clusters.length > MAX_SECTOR_ORBITS) {
    let bestI = 0;
    let bestJ = 1;
    let bestScore = -Infinity;
    for (let i = 0; i < clusters.length; i++) {
      for (let j = i + 1; j < clusters.length; j++) {
        const a = clusters[i];
        const b = clusters[j];
        const links = countLinksBetween(a, b);
        const sameDomain = a.domain && a.domain === b.domain ? 1 : 0;
        const textSim = sharedTokenScore(a.branch || a.domain, b.branch || b.domain);
        const sizeBalance = 6 / (a.members.length + b.members.length);
        const score = links * 100 + sameDomain * 28 + textSim * 5 + sizeBalance;
        if (score > bestScore) {
          bestScore = score;
          bestI = i;
          bestJ = j;
        }
      }
    }
    const primary = clusters[bestI];
    const secondary = clusters[bestJ];
    primary.members = [...primary.members, ...secondary.members];
    if (secondary.branch && secondary.branch !== primary.branch) {
      primary.branch = primary.branch ? `${primary.branch}/${secondary.branch}` : secondary.branch;
    }
    clusters.splice(bestJ, 1);
  }

  // 3. 确定性排序：优先按组内最高/平均权重降序（高权核心知识居内轨），若权重一致则按原有平均距星距离升序
  const avgWeight = c => c.members.reduce((s, n) => s + (Number(n.sources?.weight) || 0), 0) / c.members.length;
  const maxWeight = c => Math.max(...c.members.map(n => Number(n.sources?.weight) || 0));
  const avgDist = c => c.members.reduce((s, n) => s + distanceOf(n), 0) / c.members.length;

  clusters.sort((a, b) => {
    const wDiff = maxWeight(b) - maxWeight(a);
    if (Math.abs(wDiff) > 1e-6) return wDiff;
    const awDiff = avgWeight(b) - avgWeight(a);
    if (Math.abs(awDiff) > 1e-6) return awDiff;
    const dDiff = avgDist(a) - avgDist(b);
    if (Math.abs(dDiff) > 1e-6) return dDiff;
    return b.members.length - a.members.length || a.key.localeCompare(b.key);
  });

  return clusters;
}

// 将同一轨道上的行星按关联邻接链有序排列，使联系密切的行星在轨道上紧邻排布
function orderCoOrbitalMembers(members, adj) {
  const remaining = [...members].sort((a, b) => {
    const w = (Number(b.sources?.weight) || 0) - (Number(a.sources?.weight) || 0);
    if (Math.abs(w) > 1e-6) return w;
    return String(a.id).localeCompare(String(b.id));
  });
  const ordered = [];
  const memberIds = new Set(remaining.map(n => n.id));
  while (remaining.length > 0) {
    let pickIdx = 0;
    if (ordered.length > 0) {
      const prev = ordered[ordered.length - 1];
      const prevLinks = adj.get(prev.id);
      if (prevLinks && prevLinks.size > 0) {
        const linkedIdx = remaining.findIndex(n => prevLinks.has(n.id) && memberIds.has(n.id));
        if (linkedIdx >= 0) pickIdx = linkedIdx;
      }
    }
    ordered.push(remaining.splice(pickIdx, 1)[0]);
  }
  return ordered;
}

// 预设确定性多轨道定位算法（零随机）：
// - 为恒星预设至多 8 条角度与半径各异的三维天文轨道（PRESET_ORBIT_SPECS）；
// - 细分领域相近、语义连线密切的星球共处同一轨道，等距有序排布并同速开普勒公转；
// - 严格无碰撞、无共面扁平化、无杂乱随机性，且多次调用严格幂等。
export function layoutAtlasOrbits(nodes, skyId) {
  const star = nodes.find(node => node.isMainStar);
  if (!star) return 0;
  const radius = Math.max(36, Math.min(96, (Number(star.reserveRadius) || 96) * .75));
  star.atlasWorldRadius = radius;
  const planets = nodes.filter(node => node !== star);
  if (planets.length === 0) return radius;

  const distanceOf = node => Math.hypot(node.pos.x - star.pos.x, node.pos.y - star.pos.y, node.pos.z - star.pos.z);
  const adj = buildUndirectedAdj(planets);
  const clusters = clusterPlanetsIntoOrbits(planets, adj, distanceOf);

  const minInner = Math.max(4.5, (Number(star.reserveRadius) || 96) / radius + .5);
  const scaleOffset = Math.max(0, minInner - PRESET_ORBIT_SPECS[0].radiusFactor);

  for (let k = 0; k < clusters.length; k++) {
    const spec = PRESET_ORBIT_SPECS[k];
    const orbitRadius = radius * (spec.radiusFactor + scaleOffset);
    const { uVec, vVec, normal } = orbitBasisFromSpec(spec);
    const members = orderCoOrbitalMembers(clusters[k].members, adj);

    // 起始相位按轨道序号整齐错开，避免各轨道首颗行星排成机械一条直线
    const startPhase = members.length === 1
      ? (Math.PI / 6 + k * ((TAU * 2) / 5)) % TAU
      : (Math.PI / 8 + k * (Math.PI / 4)) % TAU;

    for (let j = 0; j < members.length; j++) {
      const node = members[j];
      const phase = startPhase + (j * TAU) / members.length;
      const cp = Math.cos(phase);
      const sp = Math.sin(phase);
      node.pos = {
        x: star.pos.x + orbitRadius * (cp * uVec.x + sp * vVec.x),
        y: star.pos.y + orbitRadius * (sp * vVec.y),
        z: star.pos.z + orbitRadius * (cp * uVec.z + sp * vVec.z),
      };
      node.atlasOrbitNormal = { ...normal };
      node.atlasOrbitIndex = k;
    }
  }
  return radius;
}

// 根据轨道平面和原始位置预先分解 Rodrigues 旋转，逐帧仅需一对 sin/cos。
function prepareShell(members, skyId, speedFactor, primaryRadius) {
  const representative = members[Math.floor(members.length/2)];
  const domain = representative.node.sources?.domain || representative.node.domain || '';
  const key = skyId + '/' + domain;
  const azimuth = TAU * seedFraction(key);
  const tilt = .22 + .34 * seedFraction(key+'/inclination');
  let axis = representative.node.atlasOrbitNormal || { x:Math.sin(tilt)*Math.cos(azimuth), y:Math.cos(tilt), z:Math.sin(tilt)*Math.sin(azimuth) };
  if (members.length === 1 && representative.distance > 0) {
    // 单独的壳层可以取穿过星心的轨道平面。
    const p = unit(representative.offset);
    const along = dot(axis,p);
    const normal = {x:axis.x-p.x*along, y:axis.y-p.y*along, z:axis.z-p.z*along};
    axis = norm(normal)<1e-7 ? perpendicular(p) : unit(normal);
  }
  const a = perpendicular(axis), b = cross(axis,a);
  // 以内圈 180 秒为展示基准，按开普勒第三定律放慢外圈。
  // 比例使用恒星半径，放大一个星域不会改变相同相对半径的周期。
  const speed = primaryRadius
    ? TAU/180 * speedFactor * (4.5*primaryRadius/Math.max(.1,representative.distance))**1.5
    : Math.min(.24, .068*speedFactor*(180/Math.max(45,representative.distance))**1.5);
  const sharedPresetTrack = members.length > 1 &&
    members.every(m => m.node.atlasOrbitNormal && Number.isInteger(m.node.atlasOrbitIndex) &&
      m.node.atlasOrbitIndex === representative.node.atlasOrbitIndex);
  for (let i=0; i<members.length; i++) {
    const body = members[i];
    let spare = Infinity;
    for (const other of members) {
      if (other === body) continue;
      const gap = Math.hypot(body.offset.x-other.offset.x,body.offset.y-other.offset.y,body.offset.z-other.offset.z);
      spare = Math.min(spare, Math.max(0, gap-body.radius-other.radius));
    }
    // 同一预设轨道的成员严格锁定在同一三维轨道平面上等速公转（零偏摆、零碰撞）；
    // 非预设壳层则沿用安全倾角微调。
    const maxTilt = (members.length===1 || sharedPresetTrack)
      ? 0
      : Math.min(.12, 2*Math.asin(Math.min(1, spare/(10*Math.max(1,body.distance)))));
    const phase = TAU*seedFraction(key+'/'+(body.node.sources?.domain || body.node.domain || '')+'/'+body.node.id);
    const ca = Math.cos(maxTilt), sa = Math.sin(maxTilt);
    const x = axis.x*ca + sa*(a.x*Math.cos(phase)+b.x*Math.sin(phase));
    const y = axis.y*ca + sa*(a.y*Math.cos(phase)+b.y*Math.sin(phase));
    const z = axis.z*ca + sa*(a.z*Math.cos(phase)+b.z*Math.sin(phase));
    const along = x*body.offset.x + y*body.offset.y + z*body.offset.z;
    body.arm = {x:body.offset.x-x*along, y:body.offset.y-y*along, z:body.offset.z-z*along};
    body.tangent = cross({x,y,z},body.offset);
    body.speed = speed;
  }
}

// 节点必须已完成布局。返回 sample(node, elapsedSeconds, out)，不改写 node.pos。
// radiusOf 可由渲染器传入，以使用与球面显示完全一致的实体半径。
export function createAtlasOrbits(nodes, star, skyId, radiusOf) {
  const primary = star?.isMainStar ? star : nodes.find(n=>n.isMainStar);
  const planets = nodes.filter(n=>!primary || n.id!==primary.id).sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
  const center = primary ? {...primary.pos} : {x:0,y:0,z:0};
  if (!primary) {
    for (const n of planets) {
      center.x += n.pos.x/planets.length;
      center.y += n.pos.y/planets.length;
      center.z += n.pos.z/planets.length;
    }
  }
  const starSize = primary && !radiusOf ? stellarWorldRadius(nodes,primary) : 0;
  const speedFactor = .94 + .12*seedFraction(skyId+'/speed');
  const records = planets.map(node => {
    const offset = {x:node.pos.x-center.x, y:node.pos.y-center.y, z:node.pos.z-center.z};
    // 没有指定半径时按渲染器最大规格预留间隔。
    const radius = radiusOf ? radiusOf(node) : starSize ? Math.max(1.5,starSize*.071) : 8.2;
    return {node, offset, distance:norm(offset), radius};
  });
  records.sort((a,b)=>(a.distance-a.radius)-(b.distance-b.radius));
  let shell=[], edge=-Infinity;
  for (const body of records) {
    // 径向区间分离的壳层即便有不同周期，任意时刻也保有球体间距。
    if (shell.length && body.distance-body.radius > edge+1) {
      prepareShell(shell,skyId,speedFactor,primary?.atlasWorldRadius);
      shell=[]; edge=-Infinity;
    }
    shell.push(body);
    edge=Math.max(edge,body.distance+body.radius);
  }
  if (shell.length) prepareShell(shell,skyId,speedFactor,primary?.atlasWorldRadius);
  const byId = new Map(records.map(b=>[b.node.id,b]));
  const shift = {x:0,y:0,z:0};
  let lastSeconds = NaN;
  function update(seconds) {
    let x=0,y=0,z=0;
    for (const body of records) {
      const angle=body.speed*seconds;
      const ca=Math.cos(angle)-1, sa=Math.sin(angle);
      body.dx=ca*body.arm.x+sa*body.tangent.x;
      body.dy=ca*body.arm.y+sa*body.tangent.y;
      body.dz=ca*body.arm.z+sa*body.tangent.z;
      x+=body.dx; y+=body.dy; z+=body.dz;
    }
    if (!primary && records.length>1) {
      // 无主星时平移整个系统以保持重心不漂移，所有星间距离保持一致。
      shift.x=x/records.length;
      shift.y=y/records.length;
      shift.z=z/records.length;
    }
    lastSeconds=seconds;
  }
  const phase = TAU*seedFraction(skyId+'/drift/'+(records[0]?.node.id || ''));
  return function sample(node, seconds, out={}) {
    const body = byId.get(node.id);
    if (!body || !seconds) return copyPoint(out,node.pos);
    if (!primary && records.length===1) {
      // 单颗种子星采用局部缓慢漂浮，起点与原坐标严格对齐。
      const angle=seconds*.22*speedFactor;
      out.x=node.pos.x+4*(Math.sin(phase+angle)-Math.sin(phase));
      out.y=node.pos.y+2*(Math.cos(phase+angle)-Math.cos(phase));
      out.z=node.pos.z+3*Math.sin(angle);
      return out;
    }
    if (seconds!==lastSeconds) update(seconds);
    out.x=node.pos.x+body.dx-shift.x;
    out.y=node.pos.y+body.dy-shift.y;
    out.z=node.pos.z+body.dz-shift.z;
    return out;
  };
}
