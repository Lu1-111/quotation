// 相机沿本地 -Z 观察，节点的投影半径为 worldRadius * focal / depth。
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

export function stellarWorldRadius(nodes, main) {
  if (main.atlasWorldRadius > 0) return main.atlasWorldRadius;
  let extent = 0;
  let nearest = Infinity;
  for (const node of nodes) {
    if (node === main) continue;
    const separation = Math.hypot(node.pos.x-main.pos.x, node.pos.y-main.pos.y, node.pos.z-main.pos.z);
    if (separation > 0) {
      extent = Math.max(extent,separation);
      nearest = Math.min(nearest,separation);
    }
  }
  // 半径随当前知识星域的实际跨度变化；邻近的知识行星仍在恒星外。
  if (extent === 0) return 56;
  return Math.min(Math.max(24,extent*.29), nearest*.84);
}

// 指定目标在画面的像素位置，反解世界空间的相机位置。
// 这样可以保留当前朝向，同时为恒星轮廓与详情卡预留画幅。
function poseAt(point, yaw, pitch, depth, sx, sy, w, h, focal) {
  const right = (w*.5-sx)*depth/focal;
  const up = (sy-h*.5)*depth/focal;
  const cy=Math.cos(yaw), syaw=Math.sin(yaw), cp=Math.cos(pitch), sp=Math.sin(pitch);
  const back = up*sp+depth*cp;
  return {
    x: point.x+right*cy+back*syaw,
    y: point.y+up*cp-depth*sp,
    z: point.z-right*syaw+back*cy,
    yaw, pitch,
  };
}

export function atlasHomeCamera(nodes, main, w, h, focal) {
  const shortSide = Math.min(w,h);
  const sx = w*(w<h ? .43 : .40), sy = h*.53;
  const margin = Math.min(54,shortSide*.085);
  const radius = stellarWorldRadius(nodes,main);
  const targetDepth = radius*focal/(shortSide*.102);
  let bestScore = Infinity;
  let home;

  // 在小角度范围内挑选开场视点，优先减少行星与恒星光球的投影重叠。
  for (const [yaw,pitch] of [[0,0],[-.27,.12],[.27,-.12],[-.46,-.14],[.46,.14]]) {
    const cy=Math.cos(yaw), sn=Math.sin(yaw), cp=Math.cos(pitch), sp=Math.sin(pitch);
    let depth = Math.max(9+radius, targetDepth);
    const offsets = [];
    for (const node of nodes) {
      if (node === main) continue;
      const dx=node.pos.x-main.pos.x, dy=node.pos.y-main.pos.y, dz=node.pos.z-main.pos.z;
      const zx = dx*sn+dz*cy;
      const x = dx*cy-dz*sn, y = dy*cp+zx*sp, z = zx*cp-dy*sp;
      offsets.push([x,y,z]);
      // 对四条视口边界分别求使星体中心留在边界内的最小透视深度。
      depth = Math.max(depth, z+18,
        (-focal*x+(w*.5-margin)*z)/(sx-margin),
        ( focal*x+(w*.5-margin)*z)/(w-margin-sx),
        ( focal*y+(h*.5-margin)*z)/(sy-margin),
        (-focal*y+(h*.5-margin)*z)/(h-margin-sy));
    }
    const r = radius*focal/depth;
    let score = (depth/targetDepth-1)*5 + (Math.abs(yaw)+Math.abs(pitch))*.075;
    for (const [x,y,z] of offsets) {
      const px = (focal*x+(sx-w*.5)*z)/(depth-z);
      const py = (-focal*y+(sy-h*.5)*z)/(depth-z);
      const separation = Math.hypot(px,py);
      score += Math.max(0,1-separation/(r+12));
    }
    if (score < bestScore) {
      bestScore=score;
      home = poseAt(main.pos,yaw,pitch,depth,sx,sy,w,h,focal);
    }
  }
  return home;
}

export function atlasInspectCamera(node, camera, w, h, focal, worldRadius, starCenter, starRadius = 0) {
  const shortSide = Math.min(w,h);
  const sheet = w<=760 && !(h<=510 && w>=600);
  const stellar = Boolean(node.isMainStar);
  // 与 atlas.css 的底部详情卡、横屏窄侧栏及桌面侧栏断点对应。
  const cardWidth = w<=760 ? Math.min(310,w*.38) : clamp(w*.28,278,364);
  const gutter = clamp(w*.04,16,60);
  const freeWidth = sheet ? w : w-cardWidth-gutter-16;
  const radius = shortSide*(stellar ? (sheet ? .34 : .37) : .11);
  const depth = Math.max(9+worldRadius, worldRadius*focal/Math.max(1,radius));
  const sx = sheet
    ? w*(stellar ? .32 : .5)
    : Math.min(freeWidth*(stellar ? .47 : .55), freeWidth-radius);
  const sheetTop = h*.61-72;
  const sy = sheet
    ? (stellar ? Math.max(h*.14,Math.min(h*.34,sheetTop-radius-8)) : h*.35)
    : h*.50;
  const makePose = (yaw, pitch) => poseAt(node.pos,yaw,pitch,depth,sx,sy,w,h,focal);
  const preferred = makePose(camera.yaw,camera.pitch);
  if (stellar || !starCenter || !starRadius) return preferred;

  const outward = relative(node.pos, starCenter);
  const orbit = length(outward);
  if (!orbit) return preferred;
  // 在原视角与星球向外的径向视角之间，选择转角最小且整颗行星可见的机位。
  const sightRadius = starRadius + Math.min(worldRadius, Math.max(0, (orbit-starRadius)*.5));
  function visible(pose) {
    return length(relative(pose, starCenter)) >= starRadius+cameraClearance &&
      segmentClearance(pose, node.pos, starCenter) >= sightRadius;
  }
  if (visible(preferred)) return preferred;
  const radial = scale(outward, 1/orbit);
  const cp = Math.cos(camera.pitch);
  const back = {x: Math.sin(camera.yaw)*cp, y: -Math.sin(camera.pitch), z: Math.cos(camera.yaw)*cp};
  const arc = greatCircle(radial, back, camera.yaw);
  for (let i=1; i<=12; i++) {
    const view = arc(1-i/12);
    const yaw = camera.yaw + shortestAngle(Math.atan2(view.x, view.z)-camera.yaw);
    const pose = makePose(yaw, -Math.asin(clamp(view.y,-1,1)));
    if (visible(pose) || i===12) return pose;
  }
}

// 对应星图的 8 单位近裁面，并留出插值容差。
const cameraClearance = 10;
const relative = (a,b) => ({x:a.x-b.x, y:a.y-b.y, z:a.z-b.z});
const scale = (v,s) => ({x:v.x*s, y:v.y*s, z:v.z*s});
const dot = (a,b) => a.x*b.x + a.y*b.y + a.z*b.z;
const length = v => Math.hypot(v.x,v.y,v.z);
const shortestAngle = angle => Math.atan2(Math.sin(angle), Math.cos(angle));

function segmentClearance(from, to, center) {
  const a = relative(from,center);
  const d = relative(to,from);
  const t = clamp(-dot(a,d)/(dot(d,d) || 1),0,1);
  return Math.hypot(a.x+t*d.x, a.y+t*d.y, a.z+t*d.z);
}

// 即便起点、终点位于恒星正对的两侧，也能确定连续的绕行平面。
function greatCircle(start, end, yaw) {
  const cosine = clamp(dot(start,end),-1,1);
  const angle = Math.acos(cosine);
  let tangent = relative(end, scale(start,cosine));
  if (length(tangent)<1e-7) {
    let guide = {x:Math.cos(yaw),y:0,z:-Math.sin(yaw)};
    if (Math.abs(dot(guide,start))>.95) guide = {x:0,y:1,z:0};
    tangent = relative(guide, scale(start,dot(guide,start)));
  }
  tangent = scale(tangent,1/length(tangent));
  return t => {
    const c=Math.cos(angle*t), s=Math.sin(angle*t);
    return {x:c*start.x+s*tangent.x, y:c*start.y+s*tangent.y, z:c*start.z+s*tangent.z};
  };
}

// k 使用外部的镜头缓动进度。无障碍时直飞，直线切入恒星时沿球面绕行。
export function atlasFlightPose(from, to, k, center, starRadius) {
  const pose = {
    x: from.x+(to.x-from.x)*k, y: from.y+(to.y-from.y)*k, z: from.z+(to.z-from.z)*k,
    yaw: from.yaw+shortestAngle(to.yaw-from.yaw)*k, pitch: from.pitch+(to.pitch-from.pitch)*k,
  };
  if (!starRadius || segmentClearance(from,to,center)>=starRadius+cameraClearance) return pose;
  const a=relative(from,center), b=relative(to,center);
  const ra=length(a), rb=length(b);
  if (!ra || !rb) return atlasMovementPose(from,pose,center,starRadius);
  const normal = greatCircle(scale(a,1/ra),scale(b,1/rb),from.yaw)(k);
  const r = Math.max(starRadius+cameraClearance,ra+(rb-ra)*k);
  return {...pose, x:center.x+normal.x*r, y:center.y+normal.y*r, z:center.z+normal.z*r};
}

// WASD 与拖动环绕使用扫掠线段；撞到光球时保留剩余切向位移。
export function atlasMovementPose(from, to, center, starRadius) {
  if (!starRadius) return to;
  const r = starRadius+cameraClearance;
  const a = relative(from,center), d=relative(to,from);
  const oldDistance = length(a);
  if (oldDistance < r-1e-6) {
    // 星域数据更新可能增大半径，使上一帧的机位已经处于新的近裁禁区。
    const radial = relative(to,center);
    const newDistance = length(radial);
    if (newDistance >= r) return to;
    const normal = newDistance ? scale(radial,1/newDistance) : {x:0,y:0,z:1};
    return {...to, x:center.x+normal.x*r, y:center.y+normal.y*r, z:center.z+normal.z*r};
  }
  const speedSq=dot(d,d), inward=dot(a,d);
  if (!speedSq || inward>=0 || segmentClearance(from,to,center)>=r) return to;
  const determinant = Math.max(0, inward*inward-speedSq*(dot(a,a)-r*r));
  const t = clamp((-inward-Math.sqrt(determinant))/speedSq,0,1);
  const normal = scale({x:a.x+t*d.x, y:a.y+t*d.y, z:a.z+t*d.z},1/r);
  const correction = Math.min(0, dot(d,normal)*(1-t));
  return {...to, x:to.x-normal.x*correction, y:to.y-normal.y*correction, z:to.z-normal.z*correction};
}
