import assert from 'node:assert/strict';
import test from 'node:test';
import {
  consolidateSectors,
  enforceSingleGalaxy,
} from '../src/agents/sector-consolidator.mjs';

function makeTestDeps() {
  return {
    ensureBranch(galaxy, branchName) {
      galaxy.branches = Array.isArray(galaxy.branches) ? galaxy.branches : [];
      const clean = String(branchName || '').trim() || `${galaxy.name}综合分支`;
      const existing = galaxy.branches.find((b) => b.name === clean);
      if (existing) return existing;
      const idx = galaxy.branches.length;
      const palette = [
        [114, 188, 255],
        [255, 198, 102],
        [120, 232, 186],
        [244, 132, 178],
      ];
      const br = {
        id: `${galaxy.id}-br-${idx + 1}`,
        name: clean,
        color: palette[idx % palette.length],
        sectorAngle: idx * 1.1,
      };
      galaxy.branches.push(br);
      return br;
    },
    positionPlanet(_galaxy, _branch, existingPeers, _weight, zone = { center: { x: 0, y: 0, z: 0 }, radius: 95 }) {
      const idx = existingPeers.length;
      const r = (zone?.radius || 95) + 42 + (idx % 8) * 30;
      const a = idx * 0.7;
      return {
        x: Number((Math.cos(a) * r).toFixed(2)),
        y: Number(((idx % 5) * 12).toFixed(2)),
        z: Number((Math.sin(a) * r).toFixed(2)),
        orbitIndex: idx % 8,
      };
    },
  };
}

function buildSectorFixture(counts, { explorationCounts = [] } = {}) {
  const starMap = {
    activeSubMapId: 'sector-1',
    subMaps: [],
    galaxies: [],
    planets: [],
    links: [],
  };

  let pSeq = 1;
  let gSeq = 1;

  const addSector = ({ id, name, domain, count, exploration = false, customName = false }) => {
    const galId = `gal-${gSeq++}`;
    starMap.subMaps.push({
      id,
      name,
      customName,
      description: `${name}简介`,
      filterDomains: [domain],
      filterRule: '',
      mode: exploration ? 'exploration' : 'atlas',
      mainStarZone: { center: { x: 0, y: 0, z: 0 }, radius: 95 },
      galaxyIds: [galId],
    });
    starMap.galaxies.push({
      id: galId,
      name: domain,
      aliases: [],
      subMapId: id,
      center: { x: 0, y: 0, z: 0 },
      branches: [{ id: `${galId}-br-1`, name: `${domain}基础`, color: [114, 188, 255], sectorAngle: 0 }],
    });
    for (let i = 0; i < count; i += 1) {
      const pid = `P-${pSeq++}`;
      starMap.planets.push({
        id: pid,
        planetDbId: pid,
        subMapId: id,
        galaxyId: galId,
        orbitIndex: i % 8,
        domain,
        rawDomain: domain,
        branchId: `${galId}-br-1`,
        branchName: `${domain}基础`,
        color: [114, 188, 255],
        knowledgePoint: `${domain}知识点${i + 1}`,
        summary: `${domain}摘要${i + 1}`,
        weight: 80 - (i % 20),
        pos: { x: 150 + i * 10, y: 0, z: 10 },
      });
    }
  };

  counts.forEach((spec, idx) => {
    const opts = typeof spec === 'number'
      ? { id: `sector-${idx + 1}`, name: `领域${idx + 1}星域`, domain: `领域${idx + 1}`, count: spec }
      : { id: `sector-${idx + 1}`, ...spec };
    addSector(opts);
  });

  explorationCounts.forEach((count, idx) => {
    addSector({
      id: `explore-${idx + 1}`,
      name: `探索星图${idx + 1}`,
      domain: `未知领域${idx + 1}`,
      count,
      exploration: true,
    });
  });

  if (starMap.planets.length >= 2) {
    starMap.links.push({
      from: starMap.planets[0].id,
      to: starMap.planets[starMap.planets.length - 1].id,
      reason: '跨域连线',
      strength: 0.7,
      crossBranch: true,
      crossGalaxy: true,
    });
  }

  return starMap;
}

test('无模型汇聚：[1,1,2,3,5,20] 普通星图 + 2 颗探索星图 -> 普通星图均 >=10、单星系、探索星图保留', async () => {
  const starMap = buildSectorFixture([
    { name: '编程学习星域', domain: '编程学习', count: 1 },
    { name: '编程教育星域', domain: '编程教育', count: 1 },
    { name: '影视星域', domain: '影视', count: 2 },
    { name: '历史星域', domain: '历史', count: 3 },
    { name: '社会文化星域', domain: '社会文化', count: 5 },
    { name: '人工智能星域', domain: '人工智能', count: 20 },
  ], { explorationCounts: [2] });

  const totalNormalBefore = 1 + 1 + 2 + 3 + 5 + 20;
  const totalLinksBefore = starMap.links.length;
  const deps = makeTestDeps();

  const res = await consolidateSectors(starMap, { minPlanets: 10, model: null, deps });
  assert.equal(res.changed, true);

  const normalSectors = starMap.subMaps.filter((m) => m.mode !== 'exploration');
  const exploreSectors = starMap.subMaps.filter((m) => m.mode === 'exploration');

  assert.equal(exploreSectors.length, 1, '探索星图应保持独立不受下限影响');
  assert.equal(starMap.planets.filter((p) => p.subMapId === exploreSectors[0].id).length, 2);

  assert.ok(normalSectors.length >= 2, `32 颗星应汇聚为至少 2 个饱满星图，实际 ${normalSectors.length}`);
  let normalPlanetSum = 0;
  for (const sm of normalSectors) {
    const gList = starMap.galaxies.filter((g) => g.subMapId === sm.id);
    assert.equal(gList.length, 1, `星图 ${sm.name} 只能有 1 个星系`);
    const pList = starMap.planets.filter((p) => p.subMapId === sm.id);
    assert.ok(pList.length >= 10, `普通星图 ${sm.name} 星数应 >= 10，实际 ${pList.length}`);
    for (const p of pList) {
      assert.equal(p.galaxyId, gList[0].id, '星图内所有星球应归属该星图唯一星系');
    }
    normalPlanetSum += pList.length;
  }
  assert.equal(normalPlanetSum, totalNormalBefore, '汇聚前后普通星球总数应完全守恒');
  assert.equal(starMap.links.length, totalLinksBefore, '连线总数应保持不变');
});

test('总星数不足 10 颗（[2,3,1]）时全量并入 1 个星图且保持单星系', async () => {
  const starMap = buildSectorFixture([2, 3, 1]);
  const deps = makeTestDeps();

  const res = await consolidateSectors(starMap, { minPlanets: 10, model: null, deps });
  assert.equal(res.changed, true);
  assert.equal(starMap.subMaps.length, 1);
  assert.equal(starMap.galaxies.length, 1);
  assert.equal(starMap.planets.length, 6);
});

test('AI 动态命名生效、规则修正兜底 >=10 且保留用户 customName=true 命名', async () => {
  const starMap = buildSectorFixture([
    { id: 'sec-a', name: '我的AI基地', domain: '人工智能', count: 12, customName: true },
    { id: 'sec-b', name: '编程星域', domain: '编程开发', count: 5 },
    { id: 'sec-c', name: '数学星域', domain: '数学与信息论', count: 6 },
    { id: 'sec-d', name: '影视星域', domain: '影视', count: 4 },
    { id: 'sec-e', name: '历史星域', domain: '历史', count: 6 },
  ]);
  const deps = makeTestDeps();

  // 桩函数故意分出一个小于 10 颗的组 [sec-b] (5 颗) 和另一个小于 10 颗的组 [sec-d, sec-e] (10 颗)，测试规则修正循环
  const fakeGenerateJson = async () => ({
    groups: [
      {
        memberSubMapIds: ['sec-a', 'sec-c'],
        name: '智算与数理星域',
        description: '人工智能与数理推演交织的星河。',
        filterDomains: ['人工智能', '数学与信息论'],
      },
      {
        memberSubMapIds: ['sec-b'],
        name: '代码星域',
        description: '编程开发技术栈。',
        filterDomains: ['编程开发'],
      },
      {
        memberSubMapIds: ['sec-d', 'sec-e'],
        name: '人文光影星域',
        description: '跨越历史与影视叙事的人文星河。',
        filterDomains: ['影视', '历史'],
      },
    ],
  });

  const res = await consolidateSectors(starMap, {
    minPlanets: 10,
    model: { mock: true },
    generateJson: fakeGenerateJson,
    deps,
  });

  assert.equal(res.changed, true);
  assert.equal(res.aiNamed, true);
  for (const sm of starMap.subMaps) {
    const cnt = starMap.planets.filter((p) => p.subMapId === sm.id).length;
    assert.ok(cnt >= 10, `规则修正后星图 ${sm.name} 必须 >=10 颗星，实际 ${cnt}`);
  }
  const secA = starMap.subMaps.find((m) => m.id === 'sec-a');
  assert.equal(secA.name, '我的AI基地', 'customName=true 的用户自定义名称不得被 AI 覆盖');
  const secHuman = starMap.subMaps.find((m) => m.name === '人文光影星域');
  assert.ok(secHuman, '非自定义的组应应用 AI 动态命名「人文光影星域」');
});

test('同一星图内多星系被 enforceSingleGalaxy 收拢为单星系且原星系名转为分支名', () => {
  const starMap = {
    activeSubMapId: 'sec-1',
    subMaps: [
      {
        id: 'sec-1',
        name: '综合科技星域',
        filterDomains: ['人工智能', '物理学'],
        mainStarZone: { center: { x: 0, y: 0, z: 0 }, radius: 95 },
        galaxyIds: ['gal-1', 'gal-2'],
      },
    ],
    galaxies: [
      { id: 'gal-1', name: '人工智能', aliases: [], subMapId: 'sec-1', center: { x: 0, y: 0, z: 0 }, branches: [{ id: 'gal-1-br-1', name: '大模型', color: [114, 188, 255], sectorAngle: 0 }] },
      { id: 'gal-2', name: '量子物理', aliases: ['理论物理'], subMapId: 'sec-1', center: { x: 400, y: 0, z: 0 }, branches: [{ id: 'gal-2-br-1', name: '纠缠态', color: [255, 198, 102], sectorAngle: 0 }] },
    ],
    planets: [
      { id: 'P1', subMapId: 'sec-1', galaxyId: 'gal-1', domain: '人工智能', rawDomain: '人工智能', branchId: 'gal-1-br-1', branchName: '大模型', color: [114, 188, 255], weight: 80, pos: { x: 150, y: 0, z: 0 } },
      { id: 'P2', subMapId: 'sec-1', galaxyId: 'gal-1', domain: '人工智能', rawDomain: '人工智能', branchId: 'gal-1-br-1', branchName: '大模型', color: [114, 188, 255], weight: 75, pos: { x: 180, y: 10, z: 20 } },
      { id: 'P3', subMapId: 'sec-1', galaxyId: 'gal-2', domain: '量子物理', rawDomain: '量子物理', branchId: 'gal-2-br-1', branchName: '纠缠态', color: [255, 198, 102], weight: 70, pos: { x: 520, y: 0, z: 0 } },
    ],
    links: [
      { from: 'P1', to: 'P3', reason: '量子机器学习关联', strength: 0.75, crossBranch: true, crossGalaxy: true },
    ],
  };

  const deps = makeTestDeps();
  const stats = enforceSingleGalaxy(starMap, deps);

  assert.equal(stats.mergedGalaxies, 1);
  assert.equal(starMap.galaxies.length, 1);
  assert.equal(starMap.subMaps[0].galaxyIds.length, 1);
  assert.ok(starMap.galaxies[0].aliases.includes('量子物理'));
  assert.ok(starMap.galaxies[0].aliases.includes('理论物理'));

  const p3 = starMap.planets.find((p) => p.id === 'P3');
  assert.equal(p3.galaxyId, 'gal-1');
  assert.equal(p3.branchName, '量子物理', '被并入星系的星球应以原星系名为分支名');
  assert.equal(p3.rawDomain, '量子物理', 'rawDomain 应保持不变以支持新领域建议检测');
  assert.equal(starMap.links[0].crossGalaxy, false);
  assert.equal(starMap.links[0].crossBranch, true);
});
