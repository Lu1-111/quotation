// 3D 星图持久化存储（全动态星域划分、内置筛选原则、自定义星域名称、恒星主星与星域折叠）：
// - 所有星域（subMaps）均为动态生成，无固定硬编码大桶；每个星域内置不变的筛选原则（filterDomains / filterRule）；
// - 支持用户自定义星域显示名称（customName），改名不影响该星域内置的领域筛选原则；
// - 每个星域预设中心主星禁区（mainStarZone），普通星球不得落入禁区；
// - 已完成点亮的星图及迷雾驱散至 100% 的探索星图自动在主星区生成恒星（mainStar）；
// - 实时侦测属于同一大领域的两张已点亮星域，生成互斥的「星域折叠」建议（同一星域不同时处于多个折叠请求中）。
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { contentUrl } from '../collector/history-data.mjs';

export const STAR_MAP_SCHEMA_VERSION = 4;
export const DEFAULT_MAIN_STAR_ZONE = Object.freeze({
  center: Object.freeze({ x: 0, y: 0, z: 0 }),
  radius: 95,
});
// 迷雾探索子星图点亮达到该星球数时，判定迷雾 100% 完全驱散并诞生星域主星
export const FOG_CLEAR_PLANET_THRESHOLD = 8;

// 仅用于语义等价归一的同义词提示（绝不限定星域种类或固定分区，任意新领域均可自由诞生新星域）
const DOMAIN_SYNONYM_CLUSTERS = [
  ['人工智能', ['ai', 'aigc', 'llm', '大模型', '机器学习', '深度学习', '神经网络', '自然语言处理', '计算机视觉', '多模态', '强化学习', '具身智能', '世界模型', 'agent', '智能体']],
  ['计算机系统与软件工程', ['计算机', '计算机科学', '软件工程', '软件开发', '操作系统', '分布式系统', '数据库', '编程语言', '后端', '前端', '系统架构', '网络安全']],
  ['物理学', ['物理', '量子力学', '量子物理', '量子计算', '理论物理', '天体物理', '经典力学', '核聚变', '热力学']],
  ['数学与信息论', ['数学', '信息论', '概率论', '统计学', '概率与统计', '应用数学', '线性代数']],
  ['生物医学', ['生物', '生物学', '分子生物学', '基因工程', '基因编辑', '免疫学', '医学', '生命科学', '临床医学', '神经科学', '脑科学', '合成生物学']],
  ['认知心理学', ['心理学', '心理', '认知科学', '认知心理', '行为心理学', '元认知']],
  ['经济学与商业决策', ['经济学', '经济', '行为经济学', '金融', '金融学', '博弈论', '决策科学', '创业与商业', '商业', '个人理财']],
  ['游戏与产品设计', ['游戏设计', '游戏', '产品设计', '交互设计', '视觉设计', '工业设计']],
  ['人文与社会科学', ['人文与社会', '历史', '哲学', '社会学', '文学', '法学', '政治学', '语言学', '教育学', '艺术', '学术出版']],
];

export function normalizeDomainToken(domainName) {
  const raw = String(domainName || '').replace(/\s+/g, ' ').trim();
  if (!raw) return '';
  const lower = raw.toLowerCase();
  for (const [canonical, aliases] of DOMAIN_SYNONYM_CLUSTERS) {
    if (canonical.toLowerCase() === lower) return canonical;
    if (aliases.some((a) => a === lower || (a.length >= 2 && (lower.includes(a) || a.includes(lower))))) {
      return canonical;
    }
  }
  return raw;
}

export function normalizeFilterDomains(rawList = [], fallbackDomains = []) {
  const seen = new Set();
  const out = [];
  for (const item of [...(Array.isArray(rawList) ? rawList : []), ...(Array.isArray(fallbackDomains) ? fallbackDomains : [])]) {
    const clean = String(item || '').replace(/\s+/g, ' ').trim().slice(0, 32);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out.slice(0, 12);
}

export function buildFilterRuleText(filterDomains = []) {
  if (!filterDomains.length) return '按知识语义动态接纳相近领域星球';
  return `内置归类原则：自动收纳「${filterDomains.join('、')}」及相关语义领域的知识星球（改名不影响此规则）`;
}

export function domainsSemanticallyOverlap(domainsA = [], domainsB = []) {
  const normA = new Set(domainsA.map((d) => normalizeDomainToken(d).toLowerCase()).filter(Boolean));
  const normB = new Set(domainsB.map((d) => normalizeDomainToken(d).toLowerCase()).filter(Boolean));
  for (const a of normA) {
    if (normB.has(a)) return a;
    for (const b of normB) {
      if (a.length >= 2 && b.length >= 2 && (a.includes(b) || b.includes(a))) {
        return a.length <= b.length ? a : b;
      }
    }
  }
  return null;
}

export function findMatchingSubMapByFilter(subMaps = [], domainName = '', { includeExploration = false } = {}) {
  const targetNorm = normalizeDomainToken(domainName);
  const rawClean = String(domainName || '').trim();
  if (!targetNorm && !rawClean) return null;

  const candidates = subMaps.filter((m) => includeExploration || (!m.fogEnabled && m.mode !== 'exploration'));
  const targetTokens = [targetNorm, rawClean].filter(Boolean);

  for (const sm of candidates) {
    const scope = normalizeFilterDomains(sm.filterDomains, [sm.topic]);
    if (domainsSemanticallyOverlap(scope, targetTokens)) {
      return sm;
    }
  }
  return null;
}

export function generateDynamicSubMapId(seedName, existingIds = new Set()) {
  const hash = createHash('sha1').update(String(seedName || Date.now())).digest('hex').slice(0, 8);
  let id = `sector-${hash}`;
  let idx = 2;
  while (existingIds.has(id)) {
    id = `sector-${hash}-${idx++}`;
  }
  return id;
}

export function buildDynamicSubMapName(domainName) {
  const clean = String(domainName || '').replace(/星域$|星图$/, '').trim();
  if (!clean) return '新知星域';
  return `${clean}星域`;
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
  // 星域一经创建即在中心主星区生成恒星（无论常规星域还是迷雾开拓星域，均以恒星作为光照与公转中心）
  const domainCounts = new Map();
  for (const p of subPlanets) {
    const d = String(p.domain || '前沿探索').trim();
    domainCounts.set(d, (domainCounts.get(d) || 0) + 1);
  }
  const rankedDomains = [...domainCounts.entries()].sort((a, b) => b[1] - a[1]).map(([d]) => d);
  const primaryDomain = rankedDomains[0] || subMap.filterDomains?.[0] || subGalaxies[0]?.name || subMap.topic || subMap.name;
  const galaxyNames = subGalaxies.map((g) => g.name).filter(Boolean);
  const samplePoints = [...subPlanets]
    .sort((a, b) => (Number(b.weight) || 0) - (Number(a.weight) || 0))
    .slice(0, 4)
    .map((p) => p.knowledgePoint)
    .filter(Boolean);

  const scopeDesc = galaxyNames.length
    ? `本星域凝聚了「${galaxyNames.join('、')}」等知识星系`
    : `本星域围绕「${primaryDomain}」展开探索`;
  let coreDesc;
  if (subPlanets.length === 0) {
    coreDesc = '，星域恒星已于中心点亮，静候第一颗知识星球入轨。';
  } else if (subMap.fogEnabled) {
    const pct = computeFogDispelPercent(subPlanets.length);
    coreDesc = samplePoints.length
      ? `，当前已点亮 ${subPlanets.length} 颗知识星球（暗雾驱散 ${pct}%），核心坐标涵盖「${samplePoints.join('」「')}」等脉络。`
      : `，当前已点亮 ${subPlanets.length} 颗知识星球（暗雾驱散 ${pct}%）。`;
  } else {
    coreDesc = samplePoints.length
      ? `，已点亮 ${subPlanets.length} 颗知识星球，核心坐标涵盖「${samplePoints.join('」「')}」等脉络。`
      : `，已点亮 ${subPlanets.length} 颗知识星球。`;
  }

  return {
    id: `STAR-${subMap.id}`,
    name: subMap.name,
    domain: primaryDomain,
    filterDomains: [...(subMap.filterDomains || [])],
    filterRule: subMap.filterRule || buildFilterRuleText(subMap.filterDomains || []),
    summary: `${scopeDesc}${coreDesc}`,
    galaxies: galaxyNames,
    pos: { ...subMap.mainStarZone.center },
    reserveRadius: subMap.mainStarZone.radius,
    planetIds: subPlanets.map((p) => p.id),
    updatedAt: new Date().toISOString(),
  };
}

// 侦测所有可进行「星域折叠」的已点亮同域星域对（基于内置筛选领域与星系语义重叠，不受用户自定义名称影响，严格互斥）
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
      const semanticDomains = normalizeFilterDomains([
        ...(Array.isArray(m.filterDomains) ? m.filterDomains : []),
        ...mGalaxies.map((g) => g.name),
        ...mPlanets.map((p) => p.domain),
        m.mainStar?.domain || '',
      ]);
      return {
        subMap: m,
        planetCount: mPlanets.length,
        semanticDomains,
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

      const overlap = domainsSemanticallyOverlap(base.semanticDomains, candidate.semanticDomains);
      if (overlap) {
        const displayDomain =
          base.semanticDomains.find((d) => normalizeDomainToken(d).toLowerCase() === overlap) ||
          normalizeDomainToken(overlap) ||
          overlap;
        usedSubMapIds.add(base.subMap.id);
        usedSubMapIds.add(candidate.subMap.id);
        proposals.push({
          id: `fold-${base.subMap.id}__${candidate.subMap.id}`,
          domainLabel: displayDomain,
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
  title: '3D 知识星图结构存储（全动态星域、自定义名称、恒星主星与星域折叠版）',
  schemaVersion: STAR_MAP_SCHEMA_VERSION,
  description:
    '由星图写入 Agent 与星球探索模块动态维护。所有星域按知识语义动态创建与演进，每个星域拥有内置不变的筛选原则（filterDomains / filterRule）与可自定义的显示名称（name）。',
  structure: {
    activeSubMapId: 'string | null，当前激活展示的子星图编号。',
    subMaps: '动态星域数组：包含 id、name、customName、description、filterDomains、filterRule、mode、fogEnabled、mainStarZone、mainStar、galaxyIds。',
    foldProposals: '当前可执行的互斥星域折叠建议数组（同一星域不同时处于多个折叠请求中）。',
    galaxies: '领域星系数组，每个星系归属一个 subMapId。',
    planets: '星图星球数组，均位于所属星域 mainStarZone 之外，支持 Agent 驱动的跨星域迁移。',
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

// 自动补齐与规范化动态 subMaps、内置筛选原则、主星禁区、迷雾驱散升级恒星主星及折叠侦测
export function normalizeSubMaps(data) {
  const galaxies = Array.isArray(data?.galaxies) ? data.galaxies : [];
  const planets = Array.isArray(data?.planets) ? data.planets : [];
  const links = Array.isArray(data?.links) ? data.links : [];
  const subMaps = Array.isArray(data?.subMaps)
    ? data.subMaps.map((m) => {
        const filterDomains = normalizeFilterDomains(m.filterDomains, []);
        return {
          ...m,
          customName: Boolean(m.customName),
          filterDomains,
          filterRule: m.filterRule || buildFilterRuleText(filterDomains),
          galaxyIds: [...new Set(m.galaxyIds || [])],
          mainStarZone: normalizeMainStarZone(m.mainStarZone),
        };
      })
    : [];

  const subMapById = new Map(subMaps.map((m) => [m.id, m]));
  const existingIds = new Set(subMaps.map((m) => m.id));

  for (const g of galaxies) {
    let targetId = g.subMapId && subMapById.has(g.subMapId) ? g.subMapId : null;
    if (!targetId) {
      const owner = subMaps.find((m) => (m.galaxyIds || []).includes(g.id));
      if (owner) {
        targetId = owner.id;
      } else {
        // 完全动态：优先按内置 filterDomains 匹配已有非探索星域，否则按该星系领域动态创建新星域
        const matched = findMatchingSubMapByFilter(subMaps, g.name, { includeExploration: false });
        if (matched) {
          targetId = matched.id;
        } else {
          const canonical = normalizeDomainToken(g.name) || g.name || '新知领域';
          const newId = generateDynamicSubMapId(canonical, existingIds);
          existingIds.add(newId);
          const filterDomains = normalizeFilterDomains([canonical, g.name]);
          const created = {
            id: newId,
            name: buildDynamicSubMapName(canonical),
            customName: false,
            description: `围绕「${canonical}」及其关联知识脉络动态凝聚而成的知识星域。`,
            filterDomains,
            filterRule: buildFilterRuleText(filterDomains),
            mode: 'atlas',
            fogEnabled: false,
            fogCleared: true,
            mainStarZone: normalizeMainStarZone(DEFAULT_MAIN_STAR_ZONE),
            mainStar: null,
            galaxyIds: [],
            seedPlanetId: null,
            topic: canonical,
            createdAt: g.createdAt || new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          };
          subMaps.push(created);
          subMapById.set(created.id, created);
          targetId = created.id;
        }
      }
    }
    g.subMapId = targetId;
    const sm = subMapById.get(targetId);
    if (sm && !sm.galaxyIds.includes(g.id)) {
      sm.galaxyIds.push(g.id);
    }
  }

  const galaxyById = new Map(galaxies.map((g) => [g.id, g]));

  // 确保每张星域都拥有明确且持久的内置筛选原则 filterDomains（历史旧星域自动从现有星系初始化，一旦初始化后改名也不变动）
  for (const sm of subMaps) {
    if (!Array.isArray(sm.filterDomains) || sm.filterDomains.length === 0) {
      const smGalaxies = galaxies.filter((g) => g.subMapId === sm.id || (sm.galaxyIds || []).includes(g.id));
      const inferred = normalizeFilterDomains(
        [...smGalaxies.map((g) => normalizeDomainToken(g.name) || g.name), sm.topic || ''].filter(Boolean),
      );
      sm.filterDomains = inferred;
      sm.filterRule = buildFilterRuleText(inferred);
    } else if (!sm.filterRule) {
      sm.filterRule = buildFilterRuleText(sm.filterDomains);
    }
  }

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

  // 清理非探索模式下完全空无星系且无星球的残留空子图（保留探索模式子星图）
  const activeSubMaps = subMaps.filter(
    (m) =>
      m.mode === 'exploration' ||
      m.galaxyIds.some((gid) => galaxyById.has(gid)) ||
      planets.some((p) => p.subMapId === m.id),
  );

  // 同步清理已无星球的空星系引用，检查迷雾是否已完全驱散并同步构建每张已点亮星图的主星（恒星）
  for (const sm of activeSubMaps) {
    sm.galaxyIds = (sm.galaxyIds || []).filter((gid) => galaxyById.has(gid) && galaxyById.get(gid).subMapId === sm.id);
    const smGalaxies = galaxies.filter((g) => g.subMapId === sm.id || sm.galaxyIds.includes(g.id));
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

  // 用户自定义星域显示名称（内置筛选原则 filterDomains / filterRule 保持原封不动）
  async function renameSubMap(subMapId, newName) {
    return enqueue(async () => {
      const cleanName = String(newName || '').replace(/\s+/g, ' ').trim();
      if (!cleanName || cleanName.length > 24) {
        throw Object.assign(new Error('星域名称长度需在 1–24 个字符之间。'), { status: 400 });
      }
      const current = await read();
      const target = current.subMaps.find((m) => m.id === subMapId);
      if (!target) {
        throw Object.assign(new Error(`未找到编号为 ${subMapId} 的星域。`), { status: 404 });
      }
      const previousName = target.name;
      target.name = cleanName;
      target.customName = true;
      // 严禁改动 target.filterDomains 与 target.filterRule，保持内置筛选原则不变
      target.updatedAt = new Date().toISOString();
      current.updatedAt = target.updatedAt;

      const normalized = normalizeSubMaps(current);
      await atomicWriteJson(filePath, normalized);
      return {
        ok: true,
        previousName,
        subMap: normalized.subMaps.find((m) => m.id === subMapId),
        starMap: normalized,
      };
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
      const filterDomains = normalizeFilterDomains([normalizeDomainToken(domain || topic), domain, topic].filter(Boolean));
      const subMap = {
        id: subMapId,
        name: name || `${topic || domain || '未知域'} · 开拓星图`,
        customName: false,
        description: description || `围绕「${topic || domain}」开启的未知星域，点亮足够星辰即可驱散暗雾并诞生主星。`,
        filterDomains,
        filterRule: buildFilterRuleText(filterDomains),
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

  // 星域折叠：将两个同大领域且均已点亮（非迷雾状态）的星域合二为一（星球多者为基础，星球少者并入，合并筛选领域并更新主星信息）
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

      // 合并内置筛选原则领域集合，保留基础星域自定义名称
      base.filterDomains = normalizeFilterDomains([...(base.filterDomains || []), ...(merged.filterDomains || [])]);
      base.filterRule = buildFilterRuleText(base.filterDomains);

      const baseGalaxies = current.galaxies.filter((g) => g.subMapId === base.id);
      const mergedGalaxies = current.galaxies.filter((g) => g.subMapId === merged.id);
      const galaxyRemap = new Map();

      for (const mg of mergedGalaxies) {
        const sameName = baseGalaxies.find(
          (bg) => String(bg.name || '').trim().toLowerCase() === String(mg.name || '').trim().toLowerCase(),
        );
        if (sameName) {
          galaxyRemap.set(mg.id, sameName.id);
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

      if (galaxyRemap.size > 0) {
        current.galaxies = current.galaxies.filter((g) => !galaxyRemap.has(g.id));
      }

      const basePlanets = current.planets.filter((p) => p.subMapId === base.id);
      for (const p of current.planets) {
        if (p.subMapId !== merged.id && !galaxyRemap.has(p.galaxyId)) continue;
        p.subMapId = base.id;
        if (galaxyRemap.has(p.galaxyId)) {
          p.galaxyId = galaxyRemap.get(p.galaxyId);
        }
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
    renameSubMap,
    createExplorationSubMap,
    foldSubMaps,
    clear,
  };
}
