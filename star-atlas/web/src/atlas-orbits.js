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

// 遵循天文学提丢斯-波得对数轨道壳层与三维和谐倾斜轨道面族（浑天仪多平面共振结构）：
// - 打破单平面共面束缚，使星球优雅分布在主恒星周围的完整三维空间中（赤道黄道带 + 升/降倾斜共振面 + 高纬极光环）；
// - 对每颗行星在其所属轨道壳层上搜索三维空间最宽敞空位（兼顾三维最小净空、镜头正面分离度与上下半球视觉均衡）；
// - 严格满足开普勒第三定律（内快外慢 ω ∝ r^-1.5）与径向壳层不碰撞约束，且多次调用严格幂等。
export function layoutAtlasOrbits(nodes, skyId) {
  const star = nodes.find(node => node.isMainStar);
  if (!star) return 0;
  const radius = Math.max(36, Math.min(96, (Number(star.reserveRadius) || 96) * .75));
  star.atlasWorldRadius = radius;
  const planets = nodes.filter(node => node !== star);
  const distance = node => Math.hypot(node.pos.x - star.pos.x, node.pos.y - star.pos.y, node.pos.z - star.pos.z);
  // 保留原有内外径向排序，确保高权/内轨与外轨层次稳定
  planets.sort((a, b) => distance(a) - distance(b) || String(a.id).localeCompare(String(b.id)));

  const inner = Math.max(4.5, (Number(star.reserveRadius) || 96) / radius + .5);
  const outer = Math.max(inner, Math.min(12.5, 5.2 + 2 * Math.log1p(planets.length)));
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  const baseLon = TAU * seedFraction(skyId + '/ascending-node');

  // 四组和谐的三维倾斜天文轨道面族（按黄金角与 120° 交错升交点，既有空间立体感又保持和谐秩序）
  const familySpecs = [
    { incl: 0.28, nodeOffset: 0 },                   // ~16° 主黄道安定带
    { incl: 0.74, nodeOffset: (TAU / 3) },           // ~42° 升交倾斜共振轨道面
    { incl: 0.96, nodeOffset: (TAU * 2) / 3 },       // ~55° 降交倾斜共振轨道面
    { incl: 1.20, nodeOffset: TAU / 6 },             // ~69° 高纬极冠星环
  ];

  // 为每个知识分支/领域分配一致的基准轨道面，同时在单领域星域中按壳层韵律交错展开，避免塌缩为平面
  const groupIndexMap = new Map();
  for (const node of planets) {
    const groupKey = String(node.branchName || node.sources?.domain || node.domain || 'default');
    if (!groupIndexMap.has(groupKey)) groupIndexMap.set(groupKey, groupIndexMap.size);
  }
  const multiGroup = groupIndexMap.size > 1;
  const placed = [];

  for (const [i, node] of planets.entries()) {
    const domain = node.sources?.domain || node.domain || '';
    const groupKey = String(node.branchName || domain || 'default');
    const groupIdx = groupIndexMap.get(groupKey) || 0;
    const key = skyId + '/' + domain;

    // 轨道面族分配：多分支时同分支凝聚在相近倾角族，单分支时沿壳层韵律分布到 4 组倾斜轨道面
    const famIdx = multiGroup
      ? (groupIdx + Math.floor(i / Math.max(2, groupIndexMap.size))) % familySpecs.length
      : i % familySpecs.length;
    const spec = familySpecs[famIdx];

    // 加入微幅自然进动扰动（±4.5°），既保留天文轨道面秩序又避免机械僵硬
    const incl = spec.incl + (seedFraction(key + '/' + node.id + '/incl') - .5) * .16;
    const omega = baseLon + spec.nodeOffset + (seedFraction(key + '/node') - .5) * .28;

    const cosO = Math.cos(omega), sinO = Math.sin(omega);
    const cosI = Math.cos(incl), sinI = Math.sin(incl);
    // 轨道平面标准正交基：(uVec, vVec) 张成过主星心的倾斜轨道平面，normal = vVec × uVec 为严格单位法向量
    const uVec = { x: cosO, y: 0, z: sinO };
    const vVec = { x: -sinO * cosI, y: sinI, z: cosO * cosI };
    const normal = { x: sinO * sinI, y: cosI, z: -cosO * sinI };

    const rank = i / Math.max(1, planets.length - 1);
    const orbitRadius = radius * inner * (outer / inner) ** rank;

    // 在当前三维倾斜轨道圆上搜索 36 个候选相位，挑选最合适、最均衡的三维空位
    const idealPhase = (baseLon * 0.5 + goldenAngle * (i + 1) + (seedFraction(key + '/' + node.id + '/ph') - .5) * .35) % TAU;
    const upperCount = placed.filter(p => p.y >= star.pos.y).length;
    const lowerCount = placed.length - upperCount;
    const preferUpper = upperCount <= lowerCount ? 1 : -1;

    let bestPos = null;
    let bestScore = -Infinity;
    const candidates = 36;

    for (let c = 0; c < candidates; c++) {
      const phase = idealPhase + (c / candidates) * TAU;
      const cp = Math.cos(phase), sp = Math.sin(phase);
      const cand = {
        x: star.pos.x + orbitRadius * (cp * uVec.x + sp * vVec.x),
        y: star.pos.y + orbitRadius * (sp * vVec.y),
        z: star.pos.z + orbitRadius * (cp * uVec.z + sp * vVec.z),
      };

      let min3d = Infinity;
      let min2d = Infinity;
      for (const p of placed) {
        const dx = cand.x - p.x;
        const dy = cand.y - p.y;
        const dz = cand.z - p.z;
        const d3 = Math.hypot(dx, dy, dz);
        const d2 = Math.hypot(dx, dy);
        if (d3 < min3d) min3d = d3;
        if (d2 < min2d) min2d = d2;
      }

      const norm3d = Number.isFinite(min3d) ? Math.min(min3d / orbitRadius, 1.35) : 1.0;
      const norm2d = Number.isFinite(min2d) ? Math.min(min2d / orbitRadius, 1.15) : 0.9;
      // 柔和鼓励上下半球立体均衡，并避免全部挤在恒星正前后遮挡视线
      const relY = (cand.y - star.pos.y) / orbitRadius;
      const hemiScore = relY * preferUpper > 0 ? 0.14 * Math.min(1, Math.abs(relY) * 1.4) : 0;
      const silhouetteClear = Math.hypot(cand.x - star.pos.x, cand.y - star.pos.y) / orbitRadius;
      const lineOfSightBonus = silhouetteClear > 0.34 ? 0.10 : -0.18;
      // 轻柔贴合黄金角相位序列，使星体较少时也呈现优雅螺旋美感
      const phaseDiff = Math.abs(Math.atan2(Math.sin(phase - idealPhase), Math.cos(phase - idealPhase)));
      const goldenTie = 0.08 * (1 - phaseDiff / Math.PI);

      const score = norm3d * 1.30 + norm2d * 0.45 + hemiScore + lineOfSightBonus + goldenTie;
      if (score > bestScore) {
        bestScore = score;
        bestPos = cand;
      }
    }

    node.pos = bestPos;
    node.atlasOrbitNormal = normal;
    placed.push(bestPos);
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
  for (let i=0; i<members.length; i++) {
    const body = members[i];
    let spare = Infinity;
    for (const other of members) {
      if (other === body) continue;
      const gap = Math.hypot(body.offset.x-other.offset.x,body.offset.y-other.offset.y,body.offset.z-other.offset.z);
      spare = Math.min(spare, Math.max(0, gap-body.radius-other.radius));
    }
    // 共轨成员同步绕行；各自轴倾角的最大位移不超过相邻净空的 40%。
    // 两次旋转轴偏转 δ 后，与共同旋转轨迹的距离最多为 4r sin(δ/2)。
    const maxTilt = members.length===1 ? 0 : Math.min(.12, 2*Math.asin(Math.min(1, spare/(10*Math.max(1,body.distance)))));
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
