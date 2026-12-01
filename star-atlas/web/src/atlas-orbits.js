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

// 将星域内所有行星随机分散到预设的至多 8 条三维天文轨道（不再按细分领域或关联连线强行归轨）：
// - 每颗星球按稳定随机哈希独立落入 0..7 号预设轨道，不依赖分支或连线关系；
// - 当单轨过于拥挤时自动溢流至较空轨道，保证三维空间疏密美观、层次错落，且多次调用严格幂等。
function assignPlanetsRandomlyToOrbits(planets, skyId) {
  const buckets = Array.from({ length: MAX_SECTOR_ORBITS }, (_, index) => ({
    index,
    members: [],
  }));
  if (planets.length === 0) return buckets;

  // 按每颗星球独立随机键排序，确保分轨结果完全不依赖输入顺序、领域分支或连线拓扑
  const ordered = [...planets].sort((a, b) => {
    const ka = seedFraction(`${skyId}/orbit-order/${a.id}`);
    const kb = seedFraction(`${skyId}/orbit-order/${b.id}`);
    return ka - kb || String(a.id).localeCompare(String(b.id));
  });

  const maxPerOrbit = Math.max(2, Math.ceil(planets.length / MAX_SECTOR_ORBITS) + 1);
  for (const node of ordered) {
    let pick = Math.floor(seedFraction(`${skyId}/random-orbit/${node.id}`) * MAX_SECTOR_ORBITS);
    if (pick < 0 || pick >= MAX_SECTOR_ORBITS) pick = 0;
    if (buckets[pick].members.length >= maxPerOrbit) {
      let bestIdx = pick;
      let minCount = Infinity;
      for (let step = 0; step < MAX_SECTOR_ORBITS; step++) {
        const candidate = (pick + step) % MAX_SECTOR_ORBITS;
        if (buckets[candidate].members.length < minCount) {
          minCount = buckets[candidate].members.length;
          bestIdx = candidate;
        }
      }
      pick = bestIdx;
    }
    buckets[pick].members.push(node);
  }

  return buckets.filter(b => b.members.length > 0);
}

// 预设多轨道随机分布定位算法：
// - 为恒星预设至多 8 条角度与半径各异的三维天文轨道（PRESET_ORBIT_SPECS）；
// - 星球不再按细分领域或关联连线强行归入同一轨道，而是随机均匀分散到不同倾角的三维预设轨道上；
// - 同轨星球等距排布并同速开普勒公转，严格无碰撞、无共面扁平化，且渲染幂等不跳变。
export function layoutAtlasOrbits(nodes, skyId) {
  const star = nodes.find(node => node.isMainStar);
  if (!star) return 0;
  const radius = Math.max(36, Math.min(96, (Number(star.reserveRadius) || 96) * .75));
  star.atlasWorldRadius = radius;
  const planets = nodes.filter(node => node !== star);
  if (planets.length === 0) return radius;

  const activeBuckets = assignPlanetsRandomlyToOrbits(planets, skyId);

  const minInner = Math.max(4.5, (Number(star.reserveRadius) || 96) / radius + .5);
  const scaleOffset = Math.max(0, minInner - PRESET_ORBIT_SPECS[0].radiusFactor);

  for (const bucket of activeBuckets) {
    const k = bucket.index;
    const spec = PRESET_ORBIT_SPECS[k];
    const orbitRadius = radius * (spec.radiusFactor + scaleOffset);
    const { uVec, vVec, normal } = orbitBasisFromSpec(spec);

    // 同轨内按随机相位顺序等距排布，避免关联星球机械扎堆
    const members = [...bucket.members].sort((a, b) => {
      const pa = seedFraction(`${skyId}/orbit-phase/${a.id}`);
      const pb = seedFraction(`${skyId}/orbit-phase/${b.id}`);
      return pa - pb || String(a.id).localeCompare(String(b.id));
    });

    const startPhase = TAU * seedFraction(`${skyId}/orbit-start/${k}`);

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
