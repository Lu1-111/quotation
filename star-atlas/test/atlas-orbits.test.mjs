import test from 'node:test';
import assert from 'node:assert/strict';
import { createAtlasOrbits, layoutAtlasOrbits, MAX_SECTOR_ORBITS } from '../web/src/atlas-orbits.js';

const main = {id:'sun', isMainStar:true, reserveRadius:90, pos:{x:12, y:-8, z:5}};
const planet = (id, x, y, z, domain='工程') => ({
  id, sources:{domain}, pos:{x:main.pos.x+x, y:main.pos.y+y, z:main.pos.z+z},
});
const distance = (a,b) => Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);

test('主星固定、起点精确；轨道与帧顺序无关，近轨道更快且具备空间倾角', () => {
  const inner=planet('inner',120,0,0), outer=planet('outer',390,0,0);
  const sample=createAtlasOrbits([main,inner,outer],main,'submap-tech');
  const reversed=createAtlasOrbits([outer,inner,main],main,'submap-tech');
  const initial=structuredClone(inner.pos);
  const out={};
  assert.deepEqual(sample(inner,0,out),initial);
  assert.equal(sample(inner,3,out),out);
  assert.deepEqual(sample(main,1e4),main.pos);
  const atThree={...out};
  sample(outer,3.04,out);
  assert.deepEqual(sample(inner,3,out),atThree);
  assert.deepEqual(reversed(inner,3),atThree);
  assert.ok(Math.abs(atThree.y-initial.y)>1 && Math.abs(atThree.z-initial.z)>1);
  const innerAngular=distance(sample(inner,.1),inner.pos)/120;
  const outerAngular=distance(sample(outer,.1),outer.pos)/390;
  assert.ok(innerAngular>outerAngular*3);
  assert.ok(distance(atThree,createAtlasOrbits([main,inner,outer],main,'submap-humanities')(inner,3))>1);
  const other=planet('inner',120,0,0,'生物学');
  assert.ok(distance(atThree,createAtlasOrbits([main,other,outer],main,'submap-tech')(other,3))>1);
  assert.deepEqual(inner.pos,initial);
});

test('邻近轨道与交错倾角长时运行，仍保留球间净空及主星中心禁区', () => {
  const bodies=[
    planet('a',112,0,0), planet('b',110,24,5), planet('c',0,116,0),
    planet('d',0,-130,28), planet('e',190,-38,0), planet('f',46,61,220),
  ];
  const sample=createAtlasOrbits([main,...bodies],main,'submap-science',()=>8);
  for (let seconds=0; seconds<4000; seconds+=2.7) {
    const points=bodies.map(body=>sample(body,seconds));
    for (const [i,point] of points.entries()) {
      assert.ok(Math.abs(distance(point,main.pos)-distance(bodies[i].pos,main.pos))<1e-8);
      assert.ok(distance(point,main.pos)-8>=main.reserveRadius);
      for (let j=0;j<i;j++) assert.ok(distance(point,points[j])>=16);
    }
  }
});

test('探索星域单星缓慢漂浮，多星绕原始重心运动，不将知识星误当作主星', () => {
  const a=planet('a',16,3,0), b=planet('b',-8,60,-3), c=planet('c',118,-108,42);
  const drift=createAtlasOrbits([a],a,'exp');
  assert.deepEqual(drift(a,0),a.pos);
  assert.ok(distance(drift(a,5),a.pos)>.5);
  for(let t=1;t<=100;t++) assert.ok(distance(drift(a,t),a.pos)<10.1);
  const bodies=[a,b,c];
  const sample=createAtlasOrbits(bodies,a,'exp',()=>6);
  const centroid=points=>points.reduce((p,q)=>({x:p.x+q.x/3,y:p.y+q.y/3,z:p.z+q.z/3}),{x:0,y:0,z:0});
  const center=centroid(bodies.map(n=>n.pos));
  for(const t of [.1,7,21,1e4]) assert.ok(distance(centroid(bodies.map(n=>sample(n,t))),center)<1e-10);
  assert.ok(distance(sample(a,7),a.pos)>1);
});

test('成形星域保留原有内外顺序，行星分布于三维和谐倾斜轨道面族，周期按开普勒第三定律标定', () => {
  const sun = {...main, pos:{...main.pos}};
  const planets = Array.from({length:7}, (_,i)=>planet('p'+i,110+i*22,14,0));
  const nodes = [sun,...planets];
  const radius = layoutAtlasOrbits(nodes,'submap-tech');
  const spans = planets.map(n=>distance(n.pos,sun.pos)/radius);
  assert.equal(radius, sun.reserveRadius*.75);
  assert.ok(Math.abs(spans[0]-4.5)<1e-9);
  assert.ok(spans.at(-1)>9 && spans.at(-1)<11.5);
  let minNormalDot = 1;
  let minY = Infinity, maxY = -Infinity;
  for (let i=0; i<spans.length; i++) {
    if (i>0) {
      assert.ok(spans[i]>spans[i-1]);
      const n=planets[i].atlasOrbitNormal, previous=planets[i-1].atlasOrbitNormal;
      minNormalDot = Math.min(minNormalDot, Math.abs(n.x*previous.x+n.y*previous.y+n.z*previous.z));
    }
    const rel = { x: planets[i].pos.x-sun.pos.x, y: planets[i].pos.y-sun.pos.y, z: planets[i].pos.z-sun.pos.z };
    const n = planets[i].atlasOrbitNormal;
    assert.ok(Math.abs(rel.x*n.x + rel.y*n.y + rel.z*n.z) < 1e-6, '每颗行星必须精确位于自身三维倾斜轨道平面内');
    minY = Math.min(minY, rel.y);
    maxY = Math.max(maxY, rel.y);
  }
  assert.ok(minNormalDot < 0.88, `行星应分布于多个三维倾斜轨道面而非压扁在同一平面，实际最小法向点积 ${minNormalDot}`);
  assert.ok(maxY - minY > radius * 3.0, `行星应充分展开于三维上下空间，实际 Y 轴跨度 ${maxY - minY}`);
  const original = structuredClone(nodes);
  layoutAtlasOrbits(nodes,'submap-tech');
  assert.deepEqual(nodes,original);
  const sample=createAtlasOrbits(nodes,sun,'submap-tech',()=>radius*.055);
  const speed=n=>distance(sample(n,.05),n.pos)/(.05*distance(n.pos,sun.pos));
  const innerSpeed=speed(planets[0]), outerSpeed=speed(planets.at(-1));
  assert.ok(2*Math.PI/innerSpeed>166 && 2*Math.PI/innerSpeed<197);
  assert.ok(Math.abs(innerSpeed/outerSpeed-(spans.at(-1)/spans[0])**1.5)<1e-5);
  const seed = planet('lonely',128,20,-33), unchanged=structuredClone(seed);
  assert.equal(layoutAtlasOrbits([seed],'exploration'),0);
  assert.deepEqual(seed,unchanged);
});

test('预设轨道定位：单领域轨道数严格不超过 8 条，细分领域相近与强关联星球位于同一预设轨道并等速共轨', () => {
  const sun = { ...main, pos: { ...main.pos } };
  // 构造 11 个不同细分分支共 14 颗星球（超过 8 个分支，其中 br-link-a 与 br-link-b 强关联）
  const makeNode = (id, branchName, weight, deps = []) => ({
    id,
    deps,
    branchName,
    sources: { domain: '人工智能', branchName, weight },
    pos: { x: sun.pos.x + 140, y: sun.pos.y, z: sun.pos.z },
  });
  const planets = [
    makeNode('p1', '大模型推理', 95, ['p2']),
    makeNode('p2', '大模型推理', 90, ['p1']),
    makeNode('p3', '多模态学习', 88, ['p4']),
    makeNode('p4', '多模态学习', 85, ['p3']),
    makeNode('p5', '强化学习', 82),
    makeNode('p6', '世界模型', 80),
    makeNode('p7', '具身智能', 78),
    makeNode('p8', '对齐安全', 76),
    makeNode('p9', '稀疏架构', 74),
    makeNode('p10', '合成数据', 72),
    makeNode('p11', '检索增强', 70, ['p12']),
    makeNode('p12', '向量索引', 68, ['p11']),
    makeNode('p13', '编译优化', 65),
    makeNode('p14', '算子融合', 64, ['p13']),
  ];
  const nodes = [sun, ...planets];
  const radius = layoutAtlasOrbits(nodes, 'submap-ai');

  // 1. 轨道总数必须 <= 8
  const usedOrbits = new Set(planets.map((p) => p.atlasOrbitIndex));
  assert.ok(usedOrbits.size <= MAX_SECTOR_ORBITS, `单领域轨道数不得超过 ${MAX_SECTOR_ORBITS}，实际 ${usedOrbits.size}`);
  assert.equal(MAX_SECTOR_ORBITS, 8);

  // 2. 同细分领域星球（p1 & p2，p3 & p4）必须严格共轨（同轨道索引、同半径、同三维轨道法向量）
  assert.equal(planets[0].atlasOrbitIndex, planets[1].atlasOrbitIndex, '同细分领域星球应位于同一预设轨道');
  assert.ok(Math.abs(distance(planets[0].pos, sun.pos) - distance(planets[1].pos, sun.pos)) < 1e-6);
  assert.deepEqual(planets[0].atlasOrbitNormal, planets[1].atlasOrbitNormal);
  assert.equal(planets[2].atlasOrbitIndex, planets[3].atlasOrbitIndex, '同细分领域星球应位于同一预设轨道');

  // 3. 超过 8 组折叠合并时，存在直接连线的关联分支（检索增强 <-> 向量索引、编译优化 <-> 算子融合）应合并到同一轨道
  const p11 = planets.find((p) => p.id === 'p11');
  const p12 = planets.find((p) => p.id === 'p12');
  const p13 = planets.find((p) => p.id === 'p13');
  const p14 = planets.find((p) => p.id === 'p14');
  assert.equal(p11.atlasOrbitIndex, p12.atlasOrbitIndex, '强关联的细分组在压缩至 8 轨时应共轨');
  assert.equal(p13.atlasOrbitIndex, p14.atlasOrbitIndex, '强关联的细分组在压缩至 8 轨时应共轨');

  // 4. 共轨星球长时开普勒运行期间始终保持恒定弦距、不偏离共同轨道平面且零碰撞
  const sample = createAtlasOrbits(nodes, sun, 'submap-ai', () => radius * 0.055);
  const initialPairDist = distance(planets[0].pos, planets[1].pos);
  for (const t of [10, 120, 999, 3600]) {
    const a = sample(planets[0], t);
    const b = sample(planets[1], t);
    assert.ok(Math.abs(distance(a, b) - initialPairDist) < 1e-6, '共轨星球应以相同角速度稳定共轨');
    const relA = { x: a.x - sun.pos.x, y: a.y - sun.pos.y, z: a.z - sun.pos.z };
    const n = planets[0].atlasOrbitNormal;
    assert.ok(Math.abs(relA.x * n.x + relA.y * n.y + relA.z * n.z) < 1e-6, '运行期间始终保持在预设三维轨道平面内');
  }

  // 5. 确定性与幂等性校验
  const snapshot = structuredClone(nodes);
  layoutAtlasOrbits(nodes, 'submap-ai');
  assert.deepEqual(nodes, snapshot);
});
