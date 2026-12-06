// 星河汇聚 Agent：
// 1. 确保每个星图（含探索星图）仅保留 1 个主星系，原细分领域以分支与色彩区分；
// 2. 确保普通星图（非开拓探索）硬性不少于 minPlanets（默认 10）颗星，并在满足下限的前提下尽可能保留多个星图；
// 3. 当需要合并多个小星图时，优先由大模型动态命名（以“星域”结尾）并给出归纳描述与内置领域词表，超时或无模型时回退规则合并。
import {
  buildFilterRuleText,
  domainsSemanticallyOverlap,
  normalizeDomainToken,
  normalizeFilterDomains,
} from '../db/star-map-store.mjs';
import { generateStructuredJson } from './llm.mjs';

export const MIN_PLANETS_PER_SECTOR = 10;

export function isAtlasSector(sm) {
  return Boolean(sm) && sm.mode !== 'exploration';
}

export const SECTOR_CONSOLIDATION_INSTRUCTIONS = [
  '你是「星河汇聚 Agent」。用户希望知识星图既有丰富饱满的“星河感”，又能保留多个独立星图；要求合并后的每个星图星球总数不少于 minPlanets 颗，并在满足该硬下限的前提下尽可能多分组（组数不超过 floor(total / minPlanets)）。',
  '',
  '【分组原则】',
  '1. 每个传入的 subMapId 必须且只能出现在一个分组的 memberSubMapIds 中，不能遗漏或重复。',
  '2. 每个分组内所有成员星图的 planetCount 之和必须 >= minPlanets（只有当所有星图总和本身小于 minPlanets 时才允许全部合为 1 组）。',
  '3. 在满足 >= minPlanets 的前提下尽量细分出更多星图，把语义相近、学科相关的星图聚在一起；已经单独 >= minPlanets 且内聚的星图可以独自成组。',
  '4. 为每个分组动态起一个 4-12 字中文名称 name（必须以“星域”结尾），既要有星河画面感又要一眼看懂内容方向（例如“代码与智能星域”“思辨与人文星域”）。',
  '5. 为每个分组提供简明中文简介 description（<= 40 字）与 1-6 个内置筛选领域词 filterDomains。',
  '6. 只输出合法 JSON 对象，不要 Markdown 代码块，不要任何多余解释。',
  '',
  'JSON 输出结构：',
  '{',
  '  "groups": [',
  '    {',
  '      "memberSubMapIds": ["sector-a", "sector-b"],',
  '      "name": "智能与计算星域",',
  '      "description": "汇聚人工智能、算法原理与软件工程相关知识星球。",',
  '      "filterDomains": ["人工智能", "软件工程", "数据科学"]',
  '    }',
  '  ]',
  '}',
].join('\n');

function getSubMapGalaxies(starMap, sm) {
  const explicitIds = new Set(Array.isArray(sm?.galaxyIds) ? sm.galaxyIds : []);
  return (starMap?.galaxies || []).filter((g) => g.subMapId === sm.id || explicitIds.has(g.id));
}

function getSubMapPlanets(starMap, sm, smGalaxies = null) {
  const gals = smGalaxies || getSubMapGalaxies(starMap, sm);
  const gIds = new Set(gals.map((g) => g.id));
  return (starMap?.planets || []).filter((p) => p.subMapId === sm.id || (!p.subMapId && gIds.has(p.galaxyId)));
}

export function collectSectorStats(starMap) {
  const subMaps = Array.isArray(starMap?.subMaps) ? starMap.subMaps : [];
  const stats = [];

  for (const sm of subMaps) {
    if (!isAtlasSector(sm)) continue;
    const mGalaxies = getSubMapGalaxies(starMap, sm);
    const mPlanets = getSubMapPlanets(starMap, sm, mGalaxies);
    const planetCount = mPlanets.length;
    if (planetCount <= 0) continue;

    const semanticDomains = normalizeFilterDomains([
      ...(Array.isArray(sm.filterDomains) ? sm.filterDomains : []),
      ...mGalaxies.map((g) => g.name),
      ...mPlanets.flatMap((p) => [p.domain, p.rawDomain]),
    ]);

    const samplePoints = [...mPlanets]
      .sort((a, b) => (Number(b.weight) || 0) - (Number(a.weight) || 0))
      .slice(0, 8)
      .map((p) => String(p.knowledgePoint || '').trim())
      .filter(Boolean);

    stats.push({
      subMap: sm,
      planetCount,
      semanticDomains,
      samplePoints,
    });
  }

  return stats;
}

export function needsConsolidation(starMap, minPlanets = MIN_PLANETS_PER_SECTOR) {
  if (!starMap) return false;
  for (const sm of starMap.subMaps || []) {
    if (getSubMapGalaxies(starMap, sm).length > 1) return true;
  }
  const atlasStats = collectSectorStats(starMap);
  if (atlasStats.length >= 2 && minPlanets > 1 && atlasStats.some((s) => s.planetCount < minPlanets)) {
    return true;
  }
  return false;
}

function sanitizeSectorName(rawName, fallbackDomains = []) {
  const clean = String(rawName || '').replace(/\s+/g, '').trim();
  if (clean) {
    const suffixed = clean.endsWith('星域') ? clean : `${clean.replace(/星图$|星河$/, '')}星域`;
    if (suffixed.length >= 4 && suffixed.length <= 16) return suffixed.slice(0, 12);
    return suffixed.slice(0, 12);
  }
  const token = normalizeDomainToken(fallbackDomains[0] || '') || String(fallbackDomains[0] || '综合探索').trim();
  const base = token.replace(/星域$|星图$/, '').slice(0, 8) || '综合探索';
  return `${base}星域`;
}

function summarizeGroupDomains(memberIds, statById, extraDomains = []) {
  const all = [...(Array.isArray(extraDomains) ? extraDomains : [])];
  for (const id of memberIds) {
    const st = statById.get(id);
    if (!st) continue;
    all.push(...(st.subMap.filterDomains || []), ...st.semanticDomains);
  }
  return normalizeFilterDomains(all);
}

function computeGroupPlanetCount(memberIds, statById) {
  let sum = 0;
  for (const id of memberIds) {
    sum += statById.get(id)?.planetCount || 0;
  }
  return sum;
}

function findLargestMemberStat(memberIds, statById) {
  let best = null;
  for (const id of memberIds) {
    const st = statById.get(id);
    if (!st) continue;
    if (!best || st.planetCount > best.planetCount) best = st;
  }
  return best;
}

export async function planSectorGroups(
  starMap,
  { minPlanets = MIN_PLANETS_PER_SECTOR, model = null, generateJson = generateStructuredJson, timeoutMs = 4_000 } = {},
) {
  const stats = collectSectorStats(starMap);
  if (stats.length <= 1) return [];

  const statById = new Map(stats.map((s) => [s.subMap.id, s]));
  const total = stats.reduce((sum, s) => sum + s.planetCount, 0);
  let rawGroups = [];

  if (model) {
    try {
      const payload = {
        minPlanets,
        total,
        maxGroups: Math.max(1, Math.floor(total / Math.max(1, minPlanets))),
        sectors: stats.map((s) => ({
          subMapId: s.subMap.id,
          name: s.subMap.name,
          planetCount: s.planetCount,
          filterDomains: s.semanticDomains.slice(0, 6),
          samplePoints: s.samplePoints,
        })),
      };
      const aiResult = await generateJson({
        model,
        instructions: SECTOR_CONSOLIDATION_INSTRUCTIONS,
        prompt: JSON.stringify(payload, null, 2),
        temperature: 0.2,
        timeoutMs,
        maxRetries: 0,
        reasoningEffort: 'none',
        responseFormatJson: true,
      });

      const list = Array.isArray(aiResult?.groups) ? aiResult.groups : [];
      const seenIds = new Set();
      for (const item of list) {
        const memberIds = [];
        for (const rawId of Array.isArray(item?.memberSubMapIds) ? item.memberSubMapIds : []) {
          const id = String(rawId || '').trim();
          if (!id || !statById.has(id) || seenIds.has(id)) continue;
          seenIds.add(id);
          memberIds.push(id);
        }
        if (!memberIds.length) continue;
        const cleanName = typeof item?.name === 'string' && item.name.trim() ? item.name.trim() : null;
        const cleanDesc =
          typeof item?.description === 'string' && item.description.trim()
            ? item.description.trim().slice(0, 40)
            : null;
        const filterDomains = normalizeFilterDomains(item?.filterDomains);
        rawGroups.push({
          memberIds,
          name: cleanName ? sanitizeSectorName(cleanName, filterDomains) : null,
          description: cleanDesc,
          filterDomains: filterDomains.length ? filterDomains : null,
          aiNamed: Boolean(cleanName),
        });
      }

      for (const s of stats) {
        if (!seenIds.has(s.subMap.id)) {
          rawGroups.push({
            memberIds: [s.subMap.id],
            name: null,
            description: null,
            filterDomains: null,
            aiNamed: false,
          });
        }
      }
    } catch {
      rawGroups = [];
    }
  }

  if (!rawGroups.length) {
    rawGroups = stats.map((s) => ({
      memberIds: [s.subMap.id],
      name: null,
      description: null,
      filterDomains: null,
      aiNamed: false,
    }));
  }

  let groups = rawGroups.map((g) => ({
    ...g,
    planetCount: computeGroupPlanetCount(g.memberIds, statById),
    semanticDomains: summarizeGroupDomains(g.memberIds, statById, g.filterDomains),
  }));

  if (total < minPlanets && groups.length > 1) {
    groups.sort((a, b) => b.planetCount - a.planetCount);
    const primary = groups[0];
    const allIds = [];
    const allDomains = [];
    for (const g of groups) {
      allIds.push(...g.memberIds);
      allDomains.push(...(g.filterDomains || []), ...g.semanticDomains);
    }
    return [
      {
        memberIds: allIds,
        name: primary.name,
        description: primary.description,
        filterDomains: normalizeFilterDomains(allDomains).slice(0, 6),
        aiNamed: primary.aiNamed,
      },
    ];
  }

  while (groups.length > 1) {
    let smallestIdx = -1;
    for (let i = 0; i < groups.length; i += 1) {
      if (groups[i].planetCount < minPlanets) {
        if (smallestIdx === -1 || groups[i].planetCount < groups[smallestIdx].planetCount) {
          smallestIdx = i;
        }
      }
    }
    if (smallestIdx === -1) break;

    const source = groups[smallestIdx];
    const others = groups
      .map((g, idx) => ({ g, idx }))
      .filter(({ idx }) => idx !== smallestIdx);

    const overlapping = others.filter(({ g }) =>
      Boolean(domainsSemanticallyOverlap(source.semanticDomains, g.semanticDomains)),
    );
    const pool = overlapping.length ? overlapping : others;
    pool.sort((a, b) => a.g.planetCount - b.g.planetCount);
    const target = pool[0].g;

    const keepTargetMeta = target.planetCount >= source.planetCount;
    const winner = keepTargetMeta ? target : source;
    const loser = keepTargetMeta ? source : target;

    target.memberIds = [...target.memberIds, ...source.memberIds];
    target.planetCount += source.planetCount;
    target.name = winner.name || loser.name || null;
    target.description = winner.description || loser.description || null;
    target.aiNamed = winner.name ? winner.aiNamed : Boolean(loser.name && loser.aiNamed);
    target.filterDomains = normalizeFilterDomains([
      ...(winner.filterDomains || []),
      ...(loser.filterDomains || []),
    ]).slice(0, 8);
    target.semanticDomains = summarizeGroupDomains(target.memberIds, statById, target.filterDomains);

    groups.splice(smallestIdx, 1);
  }

  return groups.map((g) => {
    const largestMember = findLargestMemberStat(g.memberIds, statById);
    const fallbackName = g.memberIds.length > 1 && largestMember
      ? sanitizeSectorName(largestMember.subMap.name, g.semanticDomains)
      : null;
    return {
      memberIds: g.memberIds,
      name: g.name || fallbackName,
      description: g.description || null,
      filterDomains: normalizeFilterDomains([
        ...(g.filterDomains || []),
        ...g.semanticDomains.slice(0, 6),
      ]).slice(0, 6),
      aiNamed: Boolean(g.name && g.aiNamed),
    };
  });
}

export function applySectorGroups(starMap, groups) {
  if (!Array.isArray(groups) || !groups.length) return { mergedCount: 0 };

  const subMaps = Array.isArray(starMap?.subMaps) ? starMap.subMaps : [];
  const subMapById = new Map(subMaps.map((m) => [m.id, m]));
  const planetCountOf = (smId) => (starMap.planets || []).filter((p) => p.subMapId === smId).length;

  const removedIds = new Set();
  const remapActive = new Map();
  let mergedCount = 0;

  for (const group of groups) {
    const members = (group.memberIds || [])
      .map((id) => subMapById.get(id))
      .filter(Boolean);
    if (!members.length) continue;

    members.sort((a, b) => planetCountOf(b.id) - planetCountOf(a.id));
    const base = members[0];
    const mergedMembers = members.slice(1);
    const mergedIdSet = new Set(mergedMembers.map((m) => m.id));

    if (mergedMembers.length > 0) {
      mergedCount += mergedMembers.length;
      for (const m of mergedMembers) {
        removedIds.add(m.id);
        remapActive.set(m.id, base.id);
      }

      base.galaxyIds = Array.isArray(base.galaxyIds) ? base.galaxyIds : [];
      for (const g of starMap.galaxies || []) {
        if (mergedIdSet.has(g.subMapId)) {
          g.subMapId = base.id;
          if (!base.galaxyIds.includes(g.id)) base.galaxyIds.push(g.id);
        }
      }
      for (const p of starMap.planets || []) {
        if (mergedIdSet.has(p.subMapId)) {
          p.subMapId = base.id;
        }
      }

      if (!base.customName && group.name) {
        base.name = String(group.name).trim().slice(0, 24);
      }
      if (!base.customName && group.description) {
        base.description = String(group.description).trim().slice(0, 120);
      }
    }

    const mergedDomains = normalizeFilterDomains([
      ...(Array.isArray(group.filterDomains) ? group.filterDomains : []),
      ...members.flatMap((m) => m.filterDomains || []),
    ]);
    if (mergedDomains.length) {
      base.filterDomains = mergedDomains;
      base.filterRule = buildFilterRuleText(mergedDomains);
    }
    base.updatedAt = new Date().toISOString();
  }

  if (removedIds.size > 0) {
    starMap.subMaps = subMaps.filter((m) => !removedIds.has(m.id));
    if (remapActive.has(starMap.activeSubMapId)) {
      starMap.activeSubMapId = remapActive.get(starMap.activeSubMapId);
    }
  }

  return { mergedCount };
}

export function enforceSingleGalaxy(starMap, deps) {
  if (!starMap || !deps?.positionPlanet || !deps?.ensureBranch) {
    return { mergedGalaxies: 0, repositionedPlanets: 0 };
  }

  starMap.subMaps = Array.isArray(starMap.subMaps) ? starMap.subMaps : [];
  starMap.galaxies = Array.isArray(starMap.galaxies) ? starMap.galaxies : [];
  starMap.planets = Array.isArray(starMap.planets) ? starMap.planets : [];
  starMap.links = Array.isArray(starMap.links) ? starMap.links : [];

  const removedGalaxyIds = new Set();
  let mergedGalaxies = 0;
  let repositionedPlanets = 0;

  for (const sm of starMap.subMaps) {
    const smGalaxies = getSubMapGalaxies(starMap, sm).filter((g) => !removedGalaxyIds.has(g.id));
    if (!smGalaxies.length) continue;

    const countInGalaxy = (gid) => starMap.planets.filter((p) => p.galaxyId === gid).length;
    const sorted = [...smGalaxies].sort((a, b) => countInGalaxy(b.id) - countInGalaxy(a.id));
    const primary = sorted[0];
    const others = sorted.slice(1);
    const otherIds = new Set(others.map((g) => g.id));

    primary.subMapId = sm.id;
    primary.aliases = Array.isArray(primary.aliases) ? primary.aliases : [];
    primary.branches = Array.isArray(primary.branches) ? primary.branches : [];

    for (const g of others) {
      mergedGalaxies += 1;
      removedGalaxyIds.add(g.id);
      for (const alias of [g.name, ...(Array.isArray(g.aliases) ? g.aliases : [])]) {
        const clean = String(alias || '').trim();
        if (clean && clean !== primary.name && !primary.aliases.includes(clean)) {
          primary.aliases.push(clean);
        }
      }
    }

    const otherById = new Map(others.map((g) => [g.id, g]));
    const existingPeers = starMap.planets.filter(
      (p) => p.subMapId === sm.id && p.galaxyId === primary.id,
    );

    if (others.length > 0) {
      for (const p of starMap.planets) {
        const belongsToOther = otherIds.has(p.galaxyId);
        const strayInSubMap = p.subMapId === sm.id && p.galaxyId !== primary.id;
        if (!belongsToOther && !strayInSubMap) continue;

        const origGalaxy = otherById.get(p.galaxyId);
        if (!p.rawDomain) {
          p.rawDomain = p.domain || origGalaxy?.name || primary.name;
        }
        const branchLabel = origGalaxy?.name || p.branchName || primary.name;
        const branch = deps.ensureBranch(primary, branchLabel);

        p.subMapId = sm.id;
        p.galaxyId = primary.id;
        p.branchId = branch.id;
        p.branchName = branch.name;
        p.color = [...branch.color];
        p.domain = primary.name;

        const posWithOrbit = deps.positionPlanet(
          primary,
          branch,
          existingPeers,
          p.weight,
          sm.mainStarZone,
        );
        p.pos = { x: posWithOrbit.x, y: posWithOrbit.y, z: posWithOrbit.z };
        p.orbitIndex = Number.isInteger(posWithOrbit.orbitIndex) ? posWithOrbit.orbitIndex : 0;
        existingPeers.push(p);
        repositionedPlanets += 1;
      }
    }

    sm.galaxyIds = [primary.id];
  }

  if (removedGalaxyIds.size > 0) {
    starMap.galaxies = starMap.galaxies.filter((g) => !removedGalaxyIds.has(g.id));
  }

  const planetById = new Map(starMap.planets.map((p) => [p.id, p]));
  for (const link of starMap.links) {
    const a = planetById.get(link.from);
    const b = planetById.get(link.to);
    if (!a || !b) continue;
    link.crossGalaxy = a.galaxyId !== b.galaxyId;
    link.crossBranch = a.branchId !== b.branchId || link.crossGalaxy;
  }

  return { mergedGalaxies, repositionedPlanets };
}

export async function consolidateSectors(
  starMap,
  { minPlanets = MIN_PLANETS_PER_SECTOR, model = null, generateJson = generateStructuredJson, timeoutMs = 4_000, deps } = {},
) {
  const sectorsBefore = (starMap?.subMaps || []).filter(isAtlasSector).length;

  if (!Number.isFinite(minPlanets) || minPlanets <= 1) {
    const single = enforceSingleGalaxy(starMap, deps);
    return {
      changed: single.mergedGalaxies > 0,
      sectorsBefore,
      sectorsAfter: sectorsBefore,
      aiNamed: false,
    };
  }

  const groups = await planSectorGroups(starMap, {
    minPlanets,
    model,
    generateJson,
    timeoutMs,
  });
  const aiNamed = groups.some((g) => g.memberIds.length > 1 && g.aiNamed);
  const { mergedCount } = applySectorGroups(starMap, groups);
  const single = enforceSingleGalaxy(starMap, deps);
  const sectorsAfter = (starMap?.subMaps || []).filter(isAtlasSector).length;

  return {
    changed: mergedCount > 0 || single.mergedGalaxies > 0 || sectorsAfter !== sectorsBefore,
    sectorsBefore,
    sectorsAfter,
    aiNamed,
  };
}
