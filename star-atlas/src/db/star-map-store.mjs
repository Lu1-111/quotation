// 3D 星图持久化存储（支持多子星图 subMaps、主星预留禁区、迷雾完全驱散自动生成主星与同域星域折叠）：
// - 每个星域（subMap）预设一块中心主星禁区（mainStarZone），生成普通星球时不得落入禁区；
// - 已完成点亮的常规星图及迷雾驱散至 100% 的探索星图自动在主星区生成恒星（mainStar），汇总星域简介与已点亮星球；
// - 实时侦测属于同一大领域的两张已点亮星域，生成互斥的「星域折叠」建议（同一星域不同时处于多个折叠请求中）。
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { contentUrl } from '../collector/history-data.mjs';

export const STAR_MAP_SCHEMA_VERSION = 3;
export const DEFAULT_MAIN_STAR_ZONE = Object.freeze({
  center: Object.freeze({ x: 0, y: 0, z: 0 }),
  radius: 95,
});
// 迷雾探索子星图点亮达到该星球数时，判定迷雾 100% 完全驱散并诞生星域主星
export const FOG_CLEAR_PLANET_THRESHOLD = 8;

// 相近领域的亲缘分组定义（将联系密切的领域星系自动归入同一张子星图）
export const SUBMAP_AFFINITY_GROUPS = Object.freeze([
  {
    id: 'submap-tech',
    name: '智能与工程星域',
    description: '人工智能、软件工程、计算机系统与数理信息等技术与工程密切关联领域',
    keywords: ['人工智能', 'ai', '大模型', '软件工程', '软件开发', '计算机', '算法', '编程', '数学', '信息论', '数据', '安全', '网络', '机器人', '具身'],
  },
  {
    id: 'submap-science',
    name: '自然与生命星域',
    description: '物理学、生物医学、认知心理与自然科学探索领域',
    keywords: ['物理', '量子', '天文', '生物', '医学', '基因', '免疫', '心理', '认知', '脑科学', '脑机', '化学', '能源', '神经', '核聚变'],
  },
  {
    id: 'submap-humanities',
    name: '人文与创造星域',
    description: '游戏设计、产品、经济决策、语言学、历史与人文社会领域',
    keywords: ['游戏', '产品', '设计', '语言', '文学', '写作', '教育', '经济', '金融', '决策', '博弈', '历史', '哲学', '社会', '法学', '政治', '艺术'],
  },
]);

export function inferAffinitySubMap(domainName) {
  const norm = String(domainName || '').trim().toLowerCase();
  for (const group of SUBMAP_AFFINITY_GROUPS) {
    if (group.keywords.some((kw) => norm.includes(kw) || kw.includes(norm))) {
      return group;
    }
  }
  return {
    id: 'submap-general',
    name: '跨学科通识星域',
    description: '综合与跨领域知识星系',
  };
}

export function computeFogDispelPercent(litCount) {
  const n = Math.max(0, Number(litCount) || 0);
  if (n === 0) return 0;
  if (n >= FOG_CLEAR_PLANET_THRESHOLD) return 100;
  return Math.min(99, Math.round(14 + (n - 1) * 12));
}

function normalizeMainStarZone(zone) {
  const cx = Number(zone?.center?.x);
  const cy = Number(zone?.center?.y);
  const cz = Number(zone?.center?.z);
  const r = Number(zone?.radius);
  return {
    center: {
      x: Number.isFinite(cx) ? cx : DEFAULT_MAIN_STAR_ZONE.center.x,
      y: Number.isFinite(cy) ? cy : DEFAULT_MAIN_STAR_ZONE.center.y,
      z: Number.isFinite(cz) ? cz : DEFAULT_MAIN_STAR_ZONE.center.z,
    },
    radius: Number.isFinite(r) && r >= 60 ? r : DEFAULT_MAIN_STAR_ZONE.radius,
  };
}

export function enforceOutsideMainStarZone(pos, zone, seedText = '') {
  const z = normalizeMainStarZone(zone);
  const px = Number(pos?.x) || 0;
  const py = Number(pos?.y) || 0;
  const pz = Number(pos?.z) || 0;
  const dx = px - z.center.x;
  const dy = py - z.center.y;
  const dz = pz - z.center.z;
  const dist = Math.hypot(dx, dy, dz);
  const minAllowed = z.radius + 16;
  if (dist >= minAllowed) {
    return { x: Number(px.toFixed(2)), y: Number(py.toFixed(2)), z: Number(pz.toFixed(2)) };
  }

  let dirX = dx;
  let dirY = dy;
  let dirZ = dz;
  if (dist < 1e-3) {
    let h = 17;
    const s = String(seedText || 'planet');
    for (let i = 0; i < s.length; i += 1) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    const angle = ((h % 360) * Math.PI) / 180;
    dirX = Math.cos(angle);
    dirY = Math.sin(angle * 1.7) * 0.35;
    dirZ = Math.sin(angle);
  }
  const norm = Math.hypot(dirX, dirY, dirZ) || 1;
  return {
    x: Number((z.center.x + (dirX / norm) * minAllowed).toFixed(2)),
    y: Number((z.center.y + (dirY / norm) * minAllowed).toFixed(2)),
    z: Number((z.center.z + (dirZ / norm) * minAllowed).toFixed(2)),
  };
}

function buildMainStarForSubMap(subMap, subGalaxies, subPlanets) {
  // 处于未驱散迷雾态时暂不诞生主星；一旦点亮/迷雾完全驱散即生成恒星主星
  if (subMap.fogEnabled || subPlanets.length === 0) return null;

  // 统计主导领域与覆盖星系
  const domainCounts = new Map();
  for (const p of subPlanets) {
    const d = String(p.domain || '前沿探索').trim();
    domainCounts.set(d, (domainCounts.get(d) || 0) + 1);
  }
  const rankedDomains = [...domainCounts.entries()].sort((a, b) => b[1] - a[1]).map(([d]) => d);
  const primaryDomain = rankedDomains[0] || subGalaxies[0]?.name || subMap.topic || subMap.name;
  const galaxyNames = subGalaxies.map((g) => g.name).filter(Boolean);
  const samplePoints = [...subPlanets]
    .sort((a, b) => (Number(b.weight) || 0) - (Number(a.weight) || 0))
    .slice(0, 4)
    .map((p) => p.knowledgePoint)
    .filter(Boolean);

  const scopeDesc = galaxyNames.length
    ? `本星域凝聚了「${galaxyNames.join('、')}」等知识星系`
    : `本星域围绕「${primaryDomain}」展开探索`;
  const coreDesc = samplePoints.length
    ? `，已点亮 ${subPlanets.length} 颗知识星球，核心坐标涵盖「${samplePoints.join('」「')}」等脉络。`
    : `，已点亮 ${subPlanets.length} 颗知识星球。`;

  return {
    id: `STAR-${subMap.id}`,
    name: subMap.name,
    domain: primaryDomain,
    summary: `${scopeDesc}${coreDesc}`,
    galaxies: galaxyNames,
    pos: { ...subMap.mainStarZone.center },
    reserveRadius: subMap.mainStarZone.radius,
    planetIds: subPlanets.map((p) => p.id),
    updatedAt: new Date().toISOString(),
  };
}

// 侦测所有可进行「星域折叠」的已点亮同域星域对（严格保证同一星域不会同时出现在多个折叠请求中）
export function computeFoldProposals(starMap) {
  const subMaps = Array.isArray(starMap?.subMaps) ? starMap.subMaps : [];
  const galaxies = Array.isArray(starMap?.galaxies) ? starMap.galaxies : [];
  const planets = Array.isArray(starMap?.planets) ? starMap.planets : [];

  const eligible = subMaps
    .filter((m) => !m.fogEnabled)
    .map((m) => {
      const mGalaxies = galaxies.filter((g) => g.subMapId === m.id || (m.galaxyIds || []).includes(g.id));
      const gIdSet = new Set(mGalaxies.map((g) => g.id));
      const mPlanets = planets.filter((p) => p.subMapId === m.id || gIdSet.has(p.galaxyId));
      const domainSet = new Set(
        [
          ...mGalaxies.map((g) => String(g.name || '').trim()),
          ...mPlanets.map((p) => String(p.domain || '').trim()),
          m.mainStar?.domain || '',
        ].filter(Boolean),
      );
      const primaryDomain = m.mainStar?.domain || mGalaxies[0]?.name || mPlanets[0]?.domain || m.topic || m.name;
      const affinity = inferAffinitySubMap(primaryDomain);
      return {
        subMap: m,
        planetCount: mPlanets.length,
        primaryDomain,
        affinityId: affinity.id,
        affinityName: affinity.name,
        domainSet,
      };
    })
    .filter((entry) => entry.planetCount > 0);

  // 按星球数降序排列，保证作为基础的星域优先选星球更多的星域
  eligible.sort((a, b) => b.planetCount - a.planetCount || String(a.subMap.createdAt || '').localeCompare(String(b.subMap.createdAt || '')));

  const usedSubMapIds = new Set();
  const proposals = [];

  for (let i = 0; i < eligible.length; i += 1) {
    const base = eligible[i];
    if (usedSubMapIds.has(base.subMap.id)) continue;

    for (let j = i + 1; j < eligible.length; j += 1) {
      const candidate = eligible[j];
      if (usedSubMapIds.has(candidate.subMap.id)) continue;

      // 判定同大领域：共享任一细分野星系名，或同属同一个非通识亲缘大星域（如智能与工程 / 自然与生命 / 人文与创造）
      let sharedDomain = null;
      for (const d of base.domainSet) {
        if (candidate.domainSet.has(d)) {
          sharedDomain = d;
          break;
        }
      }
      const sameAffinity =
        base.affinityId === candidate.affinityId && base.affinityId !== 'submap-general';

      if (sharedDomain || sameAffinity) {
        usedSubMapIds.add(base.subMap.id);
        usedSubMapIds.add(candidate.subMap.id);
        proposals.push({
          id: `fold-${base.subMap.id}__${candidate.subMap.id}`,
          domainLabel: sharedDomain || base.affinityName,
          baseSubMapId: base.subMap.id,
          baseSubMapName: base.subMap.name,
          basePlanetCount: base.planetCount,
          mergeSubMapId: candidate.subMap.id,
          mergeSubMapName: candidate.subMap.name,
          mergePlanetCount: candidate.planetCount,
        });
        break;
      }
    }
  }

  return proposals;
}

export const STAR_MAP_FORMAT_DECLARATION = Object.freeze({
  database: 'star_map_store',
  title: '3D 知识星图结构存储（多子星图、恒星主星与星域折叠版）',
  schemaVersion: STAR_MAP_SCHEMA_VERSION,
  description:
    '由星图写入 Agent 与星球探索模块维护。每个星域预留主星禁区，已点亮或迷雾完全驱散后自动生成恒星主星，并实时侦测同大领域已点亮星域的星域折叠建议。',
  structure: {
    activeSubMapId: 'string | null，当前激活展示的子星图编号。',
    subMaps: '子星图数组：包含 id、name、description、mode、fogEnabled、mainStarZone、mainStar、galaxyIds。',
    foldProposals: '当前可执行的互斥星域折叠建议数组（同一星域不同时处于多个折叠请求中）。',
    galaxies: '领域星系数组，每个星系归属一个 subMapId。',
    planets: '星图星球数组，均位于所属星域 mainStarZone 之外。',
    links: '星球间关联连线数组。',
  },
});

export function createEmptyStarMap() {
  return {
    $formatDeclaration: STAR_MAP_FORMAT_DECLARATION,
    schemaVersion: STAR_MAP_SCHEMA_VERSION,
    updatedAt: null,
    activeSubMapId: null,
    subMaps: [],
    foldProposals: [],
    galaxies: [],
    planets: [],
    links: [],
  };
}

// 自动补齐与规范化 subMaps、主星禁区、迷雾驱散升级恒星主星及折叠侦测
export function normalizeSubMaps(data) {
  const galaxies = Array.isArray(data?.galaxies) ? data.galaxies : [];
  const planets = Array.isArray(data?.planets) ? data.planets : [];
  const links = Array.isArray(data?.links) ? data.links : [];
  const subMaps = Array.isArray(data?.subMaps)
    ? data.subMaps.map((m) => ({
        ...m,
        galaxyIds: [...new Set(m.galaxyIds || [])],
        mainStarZone: normalizeMainStarZone(m.mainStarZone),
      }))
    : [];

  const subMapById = new Map(subMaps.map((m) => [m.id, m]));

  for (const g of galaxies) {
    let targetId = g.subMapId && subMapById.has(g.subMapId) ? g.subMapId : null;
    if (!targetId) {
      const owner = subMaps.find((m) => (m.galaxyIds || []).includes(g.id));
      if (owner) {
        targetId = owner.id;
      } else {
        const aff = inferAffinitySubMap(g.name);
        if (!subMapById.has(aff.id)) {
          const created = {
            id: aff.id,
            name: aff.name,
            description: aff.description,
            mode: 'atlas',
            fogEnabled: false,
            fogCleared: true,
            mainStarZone: normalizeMainStarZone(DEFAULT_MAIN_STAR_ZONE),
            mainStar: null,
            galaxyIds: [],
            seedPlanetId: null,
            topic: null,
            createdAt: g.createdAt || new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          };
          subMaps.push(created);
          subMapById.set(created.id, created);
        }
        targetId = aff.id;
      }
    }
    g.subMapId = targetId;
    const sm = subMapById.get(targetId);
    if (sm && !sm.galaxyIds.includes(g.id)) {
      sm.galaxyIds.push(g.id);
    }
  }

  const galaxyById = new Map(galaxies.map((g) => [g.id, g]));
  for (const p of planets) {
    if (!p.subMapId || !subMapById.has(p.subMapId)) {
      p.subMapId = galaxyById.get(p.galaxyId)?.subMapId || subMaps[0]?.id || null;
    }
    const sm = subMapById.get(p.subMapId);
    if (sm?.mainStarZone) {
      p.pos = enforceOutsideMainStarZone(p.pos, sm.mainStarZone, p.id || p.knowledgePoint);
    }
    if (Array.isArray(p.sources)) {
      p.sources = p.sources.map((src) => {
        if (!src || typeof src !== 'object') return src;
        const keyParts = typeof src.key === 'string' && src.key.includes(':') ? src.key.split(':') : [];
        const fallbackType = src.contentType || keyParts[keyParts.length - 2] || '';
        const fallbackId = keyParts[keyParts.length - 1] || '';
        const normalizedUrl = contentUrl(src.url, fallbackType, fallbackId) || src.url || null;
        return normalizedUrl === src.url ? src : { ...src, url: normalizedUrl };
      });
    }
  }

  // 清理非探索模式下空无星系的残留空子图（保留探索模式子星图）
  const activeSubMaps = subMaps.filter((m) => m.mode === 'exploration' || m.galaxyIds.some((gid) => galaxyById.has(gid)));

  // 检查迷雾是否已完全驱散（>= FOG_CLEAR_PLANET_THRESHOLD 颗星）并同步构建每张已点亮星图的主星（恒星）
  for (const sm of activeSubMaps) {
    const smGalaxies = galaxies.filter((g) => g.subMapId === sm.id || (sm.galaxyIds || []).includes(g.id));
    const smGidSet = new Set(smGalaxies.map((g) => g.id));
    const smPlanets = planets.filter((p) => p.subMapId === sm.id || smGidSet.has(p.galaxyId));

    if (sm.fogEnabled && smPlanets.length >= FOG_CLEAR_PLANET_THRESHOLD) {
      sm.fogEnabled = false;
      sm.fogCleared = true;
      sm.mode = 'atlas';
    }
    if (!sm.fogEnabled) {
      sm.fogCleared = true;
    }
    sm.mainStar = buildMainStarForSubMap(sm, smGalaxies, smPlanets);
  }

  const activeId =
    data?.activeSubMapId && activeSubMaps.some((m) => m.id === data.activeSubMapId)
      ? data.activeSubMapId
      : activeSubMaps[0]?.id || null;

  const result = {
    $formatDeclaration: STAR_MAP_FORMAT_DECLARATION,
    schemaVersion: STAR_MAP_SCHEMA_VERSION,
    updatedAt: data?.updatedAt || null,
    activeSubMapId: activeId,
    subMaps: activeSubMaps,
    foldProposals: [],
    galaxies,
    planets,
    links,
  };
  result.foldProposals = computeFoldProposals(result);
  return result;
}

async function atomicWriteJson(filePath, data) {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  await rename(tmpPath, filePath);
}

export function createStarMapStore(filePath) {
  let writeChain = Promise.resolve();

  function enqueue(fn) {
    const task = writeChain.then(fn, fn);
    writeChain = task.catch(() => {});
    return task;
  }

  async function read() {
    try {
      const raw = await readFile(filePath, 'utf8');
      return normalizeSubMaps(JSON.parse(raw));
    } catch (error) {
      if (error?.code === 'ENOENT') return createEmptyStarMap();
      throw error;
    }
  }

  async function save(data) {
    return enqueue(async () => {
      const normalized = normalizeSubMaps({
        ...data,
        updatedAt: new Date().toISOString(),
      });
      await atomicWriteJson(filePath, normalized);
      return normalized;
    });
  }

  async function setActiveSubMap(subMapId) {
    return enqueue(async () => {
      const current = await read();
      if (!current.subMaps.some((m) => m.id === subMapId)) {
        throw Object.assign(new Error(`未找到编号为 ${subMapId} 的子星图。`), { status: 404 });
      }
      current.activeSubMapId = subMapId;
      current.updatedAt = new Date().toISOString();
      await atomicWriteJson(filePath, current);
      return current;
    });
  }

  async function createExplorationSubMap({ id, name, description, topic, domain }) {
    return enqueue(async () => {
      const current = await read();
      const now = new Date().toISOString();
      const subMapId = id || `explore-${Date.now().toString(36)}`;
      const existing = current.subMaps.find((m) => m.id === subMapId);
      if (existing) {
        current.activeSubMapId = existing.id;
        await atomicWriteJson(filePath, current);
        return { subMap: existing, starMap: current };
      }
      const subMap = {
        id: subMapId,
        name: name || `${topic || domain || '未知域'} · 开拓星图`,
        description: description || `围绕「${topic || domain}」开启的未知星域，点亮足够星辰即可驱散暗雾并诞生主星。`,
        mode: 'exploration',
        fogEnabled: true,
        fogCleared: false,
        mainStarZone: normalizeMainStarZone(DEFAULT_MAIN_STAR_ZONE),
        mainStar: null,
        galaxyIds: [],
        seedPlanetId: null,
        topic: topic || domain || '',
        createdAt: now,
        updatedAt: now,
      };
      current.subMaps.push(subMap);
      current.activeSubMapId = subMap.id;
      current.updatedAt = now;
      const normalized = normalizeSubMaps(current);
      await atomicWriteJson(filePath, normalized);
      return { subMap: normalized.subMaps.find((m) => m.id === subMap.id) || subMap, starMap: normalized };
    });
  }

  // 星域折叠：将两个同大领域且均已点亮（非迷雾状态）的星域合二为一（星球多者为基础，星球少者并入，并更新主星信息）
  async function foldSubMaps(idA, idB) {
    return enqueue(async () => {
      const current = await read();
      const mapA = current.subMaps.find((m) => m.id === idA);
      const mapB = current.subMaps.find((m) => m.id === idB);
      if (!mapA || !mapB || mapA.id === mapB.id) {
        throw Object.assign(new Error('未找到可折叠的两个有效星域。'), { status: 404 });
      }
      if (mapA.fogEnabled || mapB.fogEnabled) {
        throw Object.assign(new Error('处于迷雾开拓状态的星域需先完全驱散迷雾，方可进行星域折叠。'), { status: 400 });
      }

      const countOf = (sm) => {
        const gIds = new Set(current.galaxies.filter((g) => g.subMapId === sm.id).map((g) => g.id));
        return current.planets.filter((p) => p.subMapId === sm.id || gIds.has(p.galaxyId)).length;
      };

      const countA = countOf(mapA);
      const countB = countOf(mapB);
      const base = countA >= countB ? mapA : mapB;
      const merged = countA >= countB ? mapB : mapA;

      const baseGalaxies = current.galaxies.filter((g) => g.subMapId === base.id);
      const mergedGalaxies = current.galaxies.filter((g) => g.subMapId === merged.id);
      const galaxyRemap = new Map(); // oldGalaxyId -> targetGalaxyId

      for (const mg of mergedGalaxies) {
        const sameName = baseGalaxies.find(
          (bg) => String(bg.name || '').trim().toLowerCase() === String(mg.name || '').trim().toLowerCase(),
        );
        if (sameName) {
          galaxyRemap.set(mg.id, sameName.id);
          // 合并分支定义
          for (const br of mg.branches || []) {
            if (!(sameName.branches || []).some((b) => b.id === br.id)) {
              sameName.branches = sameName.branches || [];
              sameName.branches.push(br);
            }
          }
          for (const alias of mg.aliases || []) {
            if (!(sameName.aliases || []).includes(alias)) {
              sameName.aliases = sameName.aliases || [];
              sameName.aliases.push(alias);
            }
          }
        } else {
          mg.subMapId = base.id;
          if (!base.galaxyIds.includes(mg.id)) base.galaxyIds.push(mg.id);
          baseGalaxies.push(mg);
        }
      }

      // 移除已被同名合并的旧星系对象
      if (galaxyRemap.size > 0) {
        current.galaxies = current.galaxies.filter((g) => !galaxyRemap.has(g.id));
      }

      // 迁移被折叠星域中的所有星球至基础星域，并确保落在基础星域主星禁区外且不重叠
      const basePlanets = current.planets.filter((p) => p.subMapId === base.id);
      for (const p of current.planets) {
        if (p.subMapId !== merged.id && !galaxyRemap.has(p.galaxyId)) continue;
        p.subMapId = base.id;
        if (galaxyRemap.has(p.galaxyId)) {
          p.galaxyId = galaxyRemap.get(p.galaxyId);
        }
        // 避免与基础星域已有星球坐标重合，并严格避开主星禁区
        let candidate = enforceOutsideMainStarZone(p.pos, base.mainStarZone, p.id);
        for (let step = 0; step < 12; step += 1) {
          const tooClose = basePlanets.some(
            (bp) => Math.hypot(bp.pos.x - candidate.x, bp.pos.y - candidate.y, bp.pos.z - candidate.z) < 28,
          );
          if (!tooClose) break;
          const a = ((step + 1) * 53 * Math.PI) / 180;
          const r = base.mainStarZone.radius + 52 + step * 18;
          candidate = {
            x: Number((base.mainStarZone.center.x + Math.cos(a) * r).toFixed(2)),
            y: Number((base.mainStarZone.center.y + Math.sin(a * 1.4) * 34).toFixed(2)),
            z: Number((base.mainStarZone.center.z + Math.sin(a) * r).toFixed(2)),
          };
        }
        p.pos = candidate;
        basePlanets.push(p);
      }

      // 移除被折叠的旧星域，切换至合并后的基础星域，并通过 normalizeSubMaps 重算主星摘要与剩余折叠建议
      current.subMaps = current.subMaps.filter((m) => m.id !== merged.id);
      current.activeSubMapId = base.id;
      current.updatedAt = new Date().toISOString();

      const normalized = normalizeSubMaps(current);
      await atomicWriteJson(filePath, normalized);

      return {
        ok: true,
        baseSubMap: normalized.subMaps.find((m) => m.id === base.id),
        mergedSubMapId: merged.id,
        mergedSubMapName: merged.name,
        starMap: normalized,
      };
    });
  }

  async function clear() {
    return save(createEmptyStarMap());
  }

  async function ensureInitialized() {
    return enqueue(async () => {
      try {
        await readFile(filePath, 'utf8');
      } catch (error) {
        if (error?.code === 'ENOENT') {
          await atomicWriteJson(filePath, createEmptyStarMap());
        } else {
          throw error;
        }
      }
      return read();
    });
  }

  return {
    filePath,
    ensureInitialized,
    read,
    save,
    setActiveSubMap,
    createExplorationSubMap,
    foldSubMaps,
    clear,
  };
}
