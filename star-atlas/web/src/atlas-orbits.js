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

// 只用于已生成主星的展示星域。输入为新布局的前端节点，不改写星球库坐标。
export function layoutAtlasOrbits(nodes, skyId) {
  const star = nodes.find(node => node.isMainStar);
  if (!star) return 0;
  const radius = Math.max(36, Math.min(96, (Number(star.reserveRadius) || 96) * .75));
  star.atlasWorldRadius = radius;
  const planets = nodes.filter(node => node !== star);
  const distance = node => Math.hypot(node.pos.x-star.pos.x,node.pos.y-star.pos.y,node.pos.z-star.pos.z);
  // 原有内外顺序和领域归属分别决定公转半径和轨道面。
  planets.sort((a,b) => distance(a)-distance(b) || String(a.id).localeCompare(String(b.id)));
  const inclination = .46 + .17 * seedFraction(skyId + '/opening');
  const roll = .14 + .12 * seedFraction(skyId + '/roll');
  const cr = Math.cos(roll), sr = Math.sin(roll);
  const inner = Math.max(4.5, (Number(star.reserveRadius) || 96)/radius + .5);
  const outer = Math.max(inner, Math.min(12.5, 5.2 + 2 * Math.log1p(planets.length)));
  // 首颗行星从轨道升交点附近展开，宽幅视窗可利用主星右侧的远景空间。
  const start = .16 * seedFraction(skyId + '/longitude');
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));
  for (const [i, node] of planets.entries()) {
    const domain = node.sources?.domain || node.domain || '';
    const key = skyId + '/' + domain;
    const tilt = inclination + (seedFraction(key + '/tilt')-.5)*.17
      + (seedFraction(key + '/' + node.id + '/tilt')-.5)*.07;
    const st = Math.sin(tilt), ct = Math.cos(tilt);
    const phase = start + goldenAngle*i + (seedFraction(key+'/'+node.id)-.5)*.48;
    const rank = i / Math.max(1, planets.length-1);
    const orbitRadius = radius * inner * (outer/inner)**rank;
    const across = orbitRadius*Math.cos(phase), along = orbitRadius*Math.sin(phase);
    node.pos = {
      x: star.pos.x + cr*across - sr*st*along,
      y: star.pos.y + sr*across + cr*st*along,
      z: star.pos.z - ct*along,
    };
    node.atlasOrbitNormal = {x:-sr*ct,y:cr*ct,z:st};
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
