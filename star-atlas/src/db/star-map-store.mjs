// 3D 星图持久化存储（支持多子星图 subMaps + 探索迷雾模式）：
// - 保持顶层 galaxies / planets / links 完整兼容；
// - 新增 subMaps（将联系密切的相近领域划分到同一张子星图，以及“开拓”生成的独立迷雾探索子星图）与 activeSubMapId。
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { contentUrl } from '../collector/history-data.mjs';

export const STAR_MAP_SCHEMA_VERSION = 2;

// 相近领域的亲缘分组定义（将联系密切的领域星系自动归入同一张子星图）
export const SUBMAP_AFFINITY_GROUPS = Object.freeze([
  {
    id: 'submap-tech',
    name: '智能与工程星域',
    description: '人工智能、软件工程、计算机系统与数理信息等技术与工程密切关联领域',
    keywords: ['人工智能', 'ai', '大模型', '软件工程', '软件开发', '计算机', '算法', '编程', '数学', '信息论', '数据', '安全', '网络'],
  },
  {
    id: 'submap-science',
    name: '自然与生命星域',
    description: '物理学、生物医学、认知心理与自然科学探索领域',
    keywords: ['物理', '量子', '天文', '生物', '医学', '基因', '免疫', '心理', '认知', '脑科学', '化学', '能源', '神经'],
  },
  {
    id: 'submap-humanities',
    name: '人文与创造星域',
    description: '游戏设计、产品、经济决策、语言学、历史与人文社会领域',
    keywords: ['游戏', '产品', '设计', '语言', '文学', '写作', '教育', '经济', '金融', '决策', '历史', '哲学', '社会', '法学', '政治', '艺术'],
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

export const STAR_MAP_FORMAT_DECLARATION = Object.freeze({
  database: 'star_map_store',
  title: '3D 知识星图结构存储（多子星图与探索迷雾版）',
  schemaVersion: STAR_MAP_SCHEMA_VERSION,
  description:
    '由星图写入 Agent 与星球探索模块维护。将联系密切的相近领域划分为同一张子星图（subMaps），并支持「开拓」模式创建带黑暗迷雾的独立探索子星图。',
  structure: {
    activeSubMapId: 'string | null，当前激活展示的子星图编号。',
    subMaps: '子星图数组：包含 id、name、description、mode（atlas | exploration）、fogEnabled、galaxyIds、seedPlanetId、topic。',
    galaxies: '领域星系数组，每个星系归属一个 subMapId，包含中心 3D 坐标 center、aliases 和 branches。',
    planets: '星图星球数组，每颗星球归属 galaxyId 与 subMapId，携带 knowledgePoint、summary、sources 与 3D 坐标 pos。',
    links: '星球间关联连线数组，包含 from、to、reason、strength、crossBranch。',
  },
});

export function createEmptyStarMap() {
  return {
    $formatDeclaration: STAR_MAP_FORMAT_DECLARATION,
    schemaVersion: STAR_MAP_SCHEMA_VERSION,
    updatedAt: null,
    activeSubMapId: null,
    subMaps: [],
    galaxies: [],
    planets: [],
    links: [],
  };
}

// 自动补齐与规范化 subMaps，确保旧版单图数据无缝升级为按亲缘领域划分的多子星图结构
export function normalizeSubMaps(data) {
  const galaxies = Array.isArray(data?.galaxies) ? data.galaxies : [];
  const planets = Array.isArray(data?.planets) ? data.planets : [];
  const links = Array.isArray(data?.links) ? data.links : [];
  const subMaps = Array.isArray(data?.subMaps) ? data.subMaps.map((m) => ({ ...m, galaxyIds: [...new Set(m.galaxyIds || [])] })) : [];

  const subMapById = new Map(subMaps.map((m) => [m.id, m]));

  for (const g of galaxies) {
    let targetId = g.subMapId && subMapById.has(g.subMapId) ? g.subMapId : null;
    if (!targetId) {
      // 检查是否已有 subMap 引用了该 galaxy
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
  const activeId =
    data?.activeSubMapId && activeSubMaps.some((m) => m.id === data.activeSubMapId)
      ? data.activeSubMapId
      : activeSubMaps[0]?.id || null;

  return {
    $formatDeclaration: STAR_MAP_FORMAT_DECLARATION,
    schemaVersion: STAR_MAP_SCHEMA_VERSION,
    updatedAt: data?.updatedAt || null,
    activeSubMapId: activeId,
    subMaps: activeSubMaps,
    galaxies,
    planets,
    links,
  };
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
        description: description || `围绕「${topic || domain}」开启的迷雾探索星图，通过跃迁持续点亮星球驱散迷雾。`,
        mode: 'exploration',
        fogEnabled: true,
        galaxyIds: [],
        seedPlanetId: null,
        topic: topic || domain || '',
        createdAt: now,
        updatedAt: now,
      };
      current.subMaps.push(subMap);
      current.activeSubMapId = subMap.id;
      current.updatedAt = now;
      await atomicWriteJson(filePath, current);
      return { subMap, starMap: current };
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
    clear,
  };
}
