// 星图写入 Agent（实时监听星球数据库变动，全动态星域划分、语义归类星系与分支、跨星域智能迁移）：
// 核心职责：
// 1. 实时监听 planets-db.json 的变动（进程内事件 + fs.watch 文件变更），按序将新增条目写入星图；
// 2. 全动态星域划分：所有星域均为动态生成，Agent 依据各星域内置的筛选原则（filterDomains / filterRule，不因用户改名变化）决策归属或动态开辟新星域；
// 3. 语义判断知识领域与分支：严禁死板字面拆分同义领域，同分支星球颜色完全相同，不同分支星球颜色明显区分；
// 4. 关联连线与避让主星禁区：支持同分支与跨分支连线，星球 3D 坐标严格避开星域中心预留的主星禁区；
// 5. 跨星域迁移：用户选择将特定星球移至其他星域时，由 Agent 决定迁入后的星系、分支、3D 位置与关联连线。
import { EventEmitter } from 'node:events';
import { generateStructuredJson } from './llm.mjs';
import {
  MIN_PLANETS_PER_SECTOR,
  consolidateSectors,
  needsConsolidation,
} from './sector-consolidator.mjs';
import {
  DEFAULT_MAIN_STAR_ZONE,
  buildDynamicSubMapName,
  buildFilterRuleText,
  enforceOutsideMainStarZone,
  findMatchingSubMapByFilter,
  generateDynamicSubMapId,
  normalizeDomainToken,
  normalizeFilterDomains,
} from '../db/star-map-store.mjs';

// 12 组高对比、协调的星图分支 RGB 色板（确保不同分支色彩鲜明区分，同分支严格同色）
export const BRANCH_PALETTE = Object.freeze([
  [114, 188, 255], // 天穹蓝
  [255, 198, 102], // 琥珀金
  [120, 232, 186], // 极光青绿
  [244, 132, 178], // 星云玫粉
  [178, 148, 255], // 曜石紫
  [255, 148, 108], // 日珥珊瑚橙
  [92, 224, 238],  // 冰晶青
  [196, 236, 114], // 萤石嫩绿
  [255, 116, 132], // 红巨星绯红
  [136, 162, 255], // 靛青星辉
  [246, 214, 146], // 暖沙金
  [148, 226, 213], // 碧玉青
]);

// 常见同义领域词表（用于语义归并辅助校验与离线兜底，防止字面不同导致错误拆星系）
const SEMANTIC_DOMAIN_GROUPS = [
  ['人工智能', ['ai', 'aigc', 'llm', '大模型', '机器学习', '深度学习', '计算机与人工智能', '人工智能与深度学习', '神经网络', '自然语言处理', '计算机视觉', '多模态', '强化学习', '具身智能', '世界模型', 'agent']],
  ['物理学', ['物理', '量子力学', '量子物理', '理论物理', '天体物理', '经典力学', '自然科学与物理', '量子计算', '核聚变']],
  ['认知心理学', ['心理学', '心理', '认知科学', '认知心理', '脑科学', '行为心理学', '医学与心理']],
  ['经济学与决策', ['经济学', '行为经济学', '金融', '金融学', '博弈论', '微观经济学', '宏观经济学', '决策科学']],
  ['数学与信息论', ['数学', '信息论', '概率论', '统计学', '概率与统计', '应用数学']],
  ['生物医学', ['生物学', '分子生物学', '基因工程', '免疫学', '医学', '生命科学', '临床医学', '神经生物学', '基因编辑']],
  ['计算机系统与工程', ['计算机', '计算机科学', '操作系统', '分布式系统', '软件工程', '数据库', '编程语言']],
  ['人文与社会', ['历史', '哲学', '社会学', '文学', '法学', '政治学', '人文社科', '语言学']],
];

export const STAR_WRITER_INSTRUCTIONS = [
  '你是「星图写入 Agent」，负责将星球数据库中新增的知识点逐一写入 3D 知识星图中的最合理星域与位置，并维护动态星域、星系、分支、色彩一致性与知识点连线。',
  '',
  '【必须严格遵守的动态星域与领域位置决策规则】',
  '1. 全动态精准分域（准确分类优先 · 无星球数下限）：',
  '   - 星域（subMap）完全动态演化，没有任何固定预设大类，也没有单星域最低星球数下限！',
  '   - 每个已有星域都携带「内置筛选原则（filterDomains / filterRule）」。你必须依据 filterDomains / filterRule 判断新知识点是否应归入该星域，绝不能被用户自定义改名后的显示名（name）误导！',
  '   - 准确分类是第一原则：仅当知识点在真实学科/知识体系上确实与某个已有星域紧密同源时，才设 createNewSubMap=false 并归入该已有星域 subMapId（同时避免因微小同义词差异重复拆域）。',
  '   - 凡是明显属于不同独立学科大类的新知识点（例如「人工智能」「经济与金融」「生命与医学」「人文与历史」「游戏开发与设计」「影视与艺术」「生活美学」「物理与天文」等），哪怕本批只有 1~3 颗星球，也必须设 createNewSubMap=true 独立开辟对应星域，并动态命名 newSubMapName（4-12 字、以“星域”结尾）、给出 newSubMapDescription 和 newSubMapFilterDomains（1-4 个领域名）。严禁为了凑数量而把跨学科、不相关的星球硬塞进同一个星域！',
  '2. 单星系规则（每个星域只保留 1 个星系，细分方向只用 branchName 表达）：',
  '   - 每个星域只包含 1 个主星系，createNewGalaxy 恒设为 false！若目标星域已存在星系，直接填入该 galaxyId（禁止在同一个星域内额外创建第二个星系）；细分子方向全部通过 branchName（分支名称）来表达与配色。',
  '3. 分支划分（branchName）：',
  '   - 能契合已有分支的优先归入已有分支（同分支星球共享完全相同颜色）；新细分方向给出 2-10 字简洁分支名。',
  '4. 关联连线（links）：',
  '   - 优先从目标星域的已有星球中挑选存在真实知识关联的 1-3 颗建立连线并写明简短理由 reason。',
  '5. 只输出一个合法 JSON 对象，不要 Markdown 代码块，不要多余解释。',
  '',
  'JSON 输出结构：',
  '{',
  '  "placements": [',
  '    {',
  '      "planetDbId": "PL-0001",',
  '      "createNewSubMap": false,',
  '      "subMapId": "已有星域 id（createNewSubMap=false 时填写）",',
  '      "newSubMapName": "动态新星域名称（仅 createNewSubMap=true 时填写）",',
  '      "newSubMapDescription": "新星域简介（仅 createNewSubMap=true 时填写）",',
  '      "newSubMapFilterDomains": ["核心领域1", "相近领域2"],',
  '      "createNewGalaxy": false,',
  '      "galaxyId": "已有星系 id（createNewGalaxy=false 时填写）",',
  '      "newGalaxyName": "新星系规范名称（仅 createNewGalaxy=true 时填写）",',
  '      "branchName": "所属分支名（优先复用已有分支名）",',
  '      "links": [',
  '        { "targetPlanetId": "已有星球 id 或本批次中靠前的 planetDbId", "reason": "简短关联说明（10-28字）", "strength": 0.85 }',
  '      ]',
  '    }',
  '  ]',
  '}',
].join('\n');

export const MOVE_PLANET_INSTRUCTIONS = [
  '你是「星图写入 Agent（星际迁星编排模式）」。用户已决定将一颗知识星球从原星域迁入目标星域，请你为它决定迁入后的合理归属星系、细分分支、相对位置锚点以及与目标星域内已有星球的关联连线。',
  '',
  '【编排原则】',
  '1. 优先归入目标星域中语义最契合的已有星系（galaxyId）；若目标星域中暂无契合星系，设 createNewGalaxy=true 并给出简洁规范的 newGalaxyName。',
  '2. 选择或创建一个贴切的分支名 branchName（2-10 字），使迁入星球能自然融入目标星域的知识脉络。',
  '3. 从「目标星域已有星球列表」中挑选 1-3 颗与迁入星球最存在实质知识关联（类比、前置、互补、跨域桥梁）的星球建立连线 links，并写出清晰简短的关联说明 reason（10-28 字）。若目标星域暂无星球或完全无关联，links 可为空数组。',
  '4. 可通过 anchorPlanetId 指定一颗目标星域中最亲近的星球（通常是 links 中最强的那颗），引擎将据此为迁入星球计算自然紧凑且避开主星禁区的 3D 坐标。',
  '5. 只输出一个合法 JSON 对象，不要 Markdown 代码块或任何解释。',
  '',
  'JSON 输出结构：',
  '{',
  '  "createNewGalaxy": false,',
  '  "galaxyId": "目标星域已有星系 id",',
  '  "newGalaxyName": "仅 createNewGalaxy=true 时填写",',
  '  "branchName": "所属分支名",',
  '  "anchorPlanetId": "目标星域中最亲近的星球 id 或 null",',
  '  "links": [',
  '    { "targetPlanetId": "目标星域已有星球 id", "reason": "简短关联说明", "strength": 0.82 }',
  '  ]',
  '}',
].join('\n');

export function canonicalizeDomainName(rawDomain) {
  const norm = String(rawDomain || '').trim().toLowerCase();
  if (!norm) return '跨学科探索';
  for (const [canonical, aliases] of SEMANTIC_DOMAIN_GROUPS) {
    if (canonical.toLowerCase() === norm || aliases.some((a) => norm === a || norm.includes(a) || a.includes(norm))) {
      return canonical;
    }
  }
  return String(rawDomain || '').trim();
}

export function findSemanticMatchingGalaxy(galaxies, rawDomain, knowledgePoint = '') {
  const targetCanonical = canonicalizeDomainName(rawDomain);
  const normRaw = String(rawDomain || '').trim().toLowerCase();
  const text = `${rawDomain || ''} ${knowledgePoint || ''}`.toLowerCase();

  for (const g of galaxies) {
    const gCanonical = canonicalizeDomainName(g.name);
    if (gCanonical === targetCanonical) return g;
    if (g.name.toLowerCase() === normRaw) return g;
    if ((g.aliases || []).some((alias) => alias.toLowerCase() === normRaw || canonicalizeDomainName(alias) === targetCanonical)) {
      return g;
    }
  }
  for (const [canonical, aliases] of SEMANTIC_DOMAIN_GROUPS) {
    if (aliases.some((a) => a.length >= 2 && text.includes(a))) {
      const hit = galaxies.find((g) => canonicalizeDomainName(g.name) === canonical);
      if (hit) return hit;
    }
  }
  return null;
}

export function computeVisualMetricsFromWeight(weight) {
  const w = Math.max(1, Math.min(100, Number(weight) || 50));
  return {
    weight: Math.round(w),
    sizeFactor: 1,
    brightness: 1,
  };
}

export function computeNextGalaxyCenter(existingCount) {
  if (existingCount === 0) return { x: 0, y: 0, z: 0 };
  const goldenAngle = 2.399963229728653;
  const ring = Math.ceil(existingCount / 6);
  const radius = 320 + (ring - 1) * 210 + (existingCount % 2) * 35;
  const theta = existingCount * goldenAngle;
  const elev = Math.sin(existingCount * 1.35) * 115;
  return {
    x: Number((Math.cos(theta) * radius).toFixed(2)),
    y: Number(elev.toFixed(2)),
    z: Number((Math.sin(theta) * radius).toFixed(2)),
  };
}

function pickDistinctBranchColor(galaxy, allGalaxies) {
  const usedInGalaxy = new Set((galaxy.branches || []).map((b) => JSON.stringify(b.color)));
  for (const color of BRANCH_PALETTE) {
    if (!usedInGalaxy.has(JSON.stringify(color))) return [...color];
  }
  const totalBranches = allGalaxies.reduce((sum, g) => sum + (g.branches?.length || 0), 0);
  return [...BRANCH_PALETTE[totalBranches % BRANCH_PALETTE.length]];
}

// 为星球计算位于其所属星系与分支扇区（或锚点星球邻域）内的无碰撞 3D 坐标（严格排除星域预留的主星禁区）
export const MAX_SECTOR_ORBITS = 8;

// 与前端 atlas-orbits.js 完全一致的 8 条预设三维轨道（确定性半径 + 和谐空间倾角/升交点）
export const PRESET_ORBIT_SPECS = Object.freeze([
  { index: 0, radiusOffset: 42, inclination: 0.244, ascendingNode: 0.262 },
  { index: 1, radiusOffset: 84, inclination: 0.559, ascendingNode: 2.356 },
  { index: 2, radiusOffset: 128, inclination: 0.803, ascendingNode: 4.451 },
  { index: 3, radiusOffset: 174, inclination: 0.384, ascendingNode: 1.309 },
  { index: 4, radiusOffset: 222, inclination: 0.977, ascendingNode: 3.403 },
  { index: 5, radiusOffset: 272, inclination: 0.663, ascendingNode: 5.498 },
  { index: 6, radiusOffset: 324, inclination: 1.152, ascendingNode: 0.785 },
  { index: 7, radiusOffset: 378, inclination: 0.873, ascendingNode: 2.880 },
]);

function resolvePresetOrbitIndex(_galaxy, _branch, existingPlanets) {
  // 随机分散至预设的 8 条三维轨道中，不再按关联锚点或同分支强行归入同一轨道
  const usedCounts = new Map();
  for (const p of existingPlanets) {
    if (Number.isInteger(p.orbitIndex)) {
      usedCounts.set(p.orbitIndex, (usedCounts.get(p.orbitIndex) || 0) + 1);
    }
  }
  const pick = Math.floor(Math.random() * MAX_SECTOR_ORBITS);
  const maxPerOrbit = Math.max(2, Math.ceil((existingPlanets.length + 1) / MAX_SECTOR_ORBITS) + 1);
  if ((usedCounts.get(pick) || 0) < maxPerOrbit) {
    return pick;
  }
  const candidates = Array.from({ length: MAX_SECTOR_ORBITS }, (_, i) => (pick + i) % MAX_SECTOR_ORBITS);
  return candidates.sort((a, b) => (usedCounts.get(a) || 0) - (usedCounts.get(b) || 0))[0];
}

function computePlanetPosition(
  galaxy,
  branch,
  existingPlanets,
  weight,
  mainStarZone = DEFAULT_MAIN_STAR_ZONE,
  anchorPlanet = null,
) {
  const zone = mainStarZone || DEFAULT_MAIN_STAR_ZONE;
  const cx = Number(zone.center?.x) || 0;
  const cy = Number(zone.center?.y) || 0;
  const cz = Number(zone.center?.z) || 0;
  const minZoneDist = (Number(zone.radius) || 95) + 18;

  const orbitIdx = resolvePresetOrbitIndex(galaxy, branch, existingPlanets, anchorPlanet);
  const spec = PRESET_ORBIT_SPECS[orbitIdx];
  const orbitRadius = minZoneDist + spec.radiusOffset;

  const cosO = Math.cos(spec.ascendingNode);
  const sinO = Math.sin(spec.ascendingNode);
  const cosI = Math.cos(spec.inclination);
  const sinI = Math.sin(spec.inclination);
  const ux = cosO;
  const uz = sinO;
  const vx = -sinO * cosI;
  const vy = sinI;
  const vz = cosO * cosI;

  // 在当前预设轨道圆上找与同轨已有星球角间距最大的相位（无随机性、永不重叠）
  const sameOrbitPeers = existingPlanets.filter((p) => p.orbitIndex === orbitIdx);
  const peerAngles = sameOrbitPeers.map((p) => {
    const rx = (p.pos?.x ?? 0) - cx;
    const ry = (p.pos?.y ?? 0) - cy;
    const rz = (p.pos?.z ?? 0) - cz;
    const pu = rx * ux + rz * uz;
    const pv = rx * vx + ry * vy + rz * vz;
    return Math.atan2(pv, pu);
  });

  let chosenPhase = (Math.PI / 8 + orbitIdx * (Math.PI / 4)) % (Math.PI * 2);
  if (peerAngles.length > 0) {
    const sorted = peerAngles
      .map((a) => ((a % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2))
      .sort((a, b) => a - b);
    let bestGap = -1;
    for (let i = 0; i < sorted.length; i += 1) {
      const a = sorted[i];
      const b = i + 1 < sorted.length ? sorted[i + 1] : sorted[0] + Math.PI * 2;
      const gap = b - a;
      if (gap > bestGap) {
        bestGap = gap;
        chosenPhase = (a + gap * 0.5) % (Math.PI * 2);
      }
    }
  }

  const cp = Math.cos(chosenPhase);
  const sp = Math.sin(chosenPhase);
  const pos = enforceOutsideMainStarZone(
    {
      x: Number((cx + orbitRadius * (cp * ux + sp * vx)).toFixed(2)),
      y: Number((cy + orbitRadius * (sp * vy)).toFixed(2)),
      z: Number((cz + orbitRadius * (cp * uz + sp * vz)).toFixed(2)),
    },
    zone,
    `${galaxy.id}:${branch.id}:orbit-${orbitIdx}`,
  );
  pos.orbitIndex = orbitIdx;
  return pos;
}

function inferBranchFallback(galaxyName, entry) {
  const text = `${entry.domain} ${entry.knowledgePoint} ${entry.summary}`.toLowerCase();
  if (canonicalizeDomainName(galaxyName) === '人工智能') {
    if (/多模态|视觉|图像|clip|vlm|扩散|diffusion|projector/.test(text)) return '多模态与生成';
    if (/强化学习|rlhf|grpo|ppo|奖励|对齐|策略/.test(text)) return '强化学习与对齐';
    if (/推理|kv cache|attention|rope|位置编码|架构|显存|部署/.test(text)) return '大模型架构与推理';
    return '通用智能基础';
  }
  if (canonicalizeDomainName(galaxyName) === '生物医学') {
    if (/基因|crispr|dna|编辑/.test(text)) return '基因与分子编辑';
    if (/疫苗|免疫|mrna|lnp/.test(text)) return '免疫与核酸递送';
    return '生命科学基础';
  }
  if (canonicalizeDomainName(galaxyName) === '认知心理学') {
    if (/记忆|组块|学习/.test(text)) return '记忆与学习机制';
    return '认知与判断偏差';
  }
  if (canonicalizeDomainName(galaxyName) === '经济学与决策') {
    return '行为经济与风险决策';
  }
  if (canonicalizeDomainName(galaxyName) === '数学与信息论') {
    return /熵|信息论/.test(text) ? '信息论基础' : '概率与贝叶斯推断';
  }
  if (canonicalizeDomainName(galaxyName) === '物理学') {
    return /量子/.test(text) ? '量子力学基础' : '基础物理原理';
  }
  return `${galaxyName}核心分支`;
}

function inferLinksFallback(entry, existingPlanets, { allowCrossDomainFallback = false } = {}) {
  const text = `${entry.knowledgePoint} ${entry.summary}`.toLowerCase();
  const scored = [];
  const crossKeywords = [
    ['kl', '散度', '熵'],
    ['概率', '贝叶斯', '决策', '偏差', '前景理论'],
    ['注意力', '投影', '多模态', '扩散', 'clip'],
    ['记忆', '认知', '双系统', '决策'],
    ['rna', '基因', '免疫', '疫苗'],
    ['模型', '算法', '架构', '系统', '优化'],
    ['设计', '机制', '交互', '体验', '策略'],
  ];

  for (const peer of existingPlanets) {
    if (peer.id === entry.id) continue;
    const peerText = `${peer.knowledgePoint} ${peer.summary}`.toLowerCase();
    let score = 0;
    let reason = '';

    if (canonicalizeDomainName(peer.domain) === canonicalizeDomainName(entry.domain)) {
      score += 0.45;
      reason = `同属「${peer.domain}」领域的相关知识节点`;
    }
    for (const group of crossKeywords) {
      const aHit = group.some((kw) => text.includes(kw));
      const bHit = group.some((kw) => peerText.includes(kw));
      if (aHit && bHit) {
        score += 0.55;
        reason =
          canonicalizeDomainName(peer.domain) === canonicalizeDomainName(entry.domain)
            ? `共享核心机制与概念脉络（${group.find((kw) => text.includes(kw))}）`
            : `跨分支/跨领域理论关联（${group.find((kw) => text.includes(kw))}）`;
        break;
      }
    }

    if (score >= 0.45) {
      scored.push({ targetPlanetId: peer.id, reason, strength: Math.min(0.95, score) });
    }
  }

  // 跨星域手动迁入时，若目标星域暂无关键词命中但存在星球，连接权重最高的 1 颗核心星球建立跨域桥梁
  if (scored.length === 0 && allowCrossDomainFallback && existingPlanets.length > 0) {
    const hub = [...existingPlanets]
      .filter((p) => p.id !== entry.id)
      .sort((a, b) => (Number(b.weight) || 0) - (Number(a.weight) || 0))[0];
    if (hub) {
      scored.push({
        targetPlanetId: hub.id,
        reason: `跨星域迁入与「${hub.knowledgePoint}」建立跨域知识桥梁`,
        strength: 0.62,
      });
    }
  }

  return scored.sort((a, b) => b.strength - a.strength).slice(0, 2);
}

function buildWriterPrompt(starMap, pendingBatch) {
  const atlasSubMaps = (starMap.subMaps || [])
    .filter((m) => m.mode !== 'exploration')
    .map((m) => ({
      subMapId: m.id,
      displayName: m.name,
      planetCount: (starMap.planets || []).filter((p) => p.subMapId === m.id).length,
      filterDomains: m.filterDomains || [],
      filterRule: m.filterRule || '',
      galaxies: (starMap.galaxies || []).filter((g) => g.subMapId === m.id).map((g) => ({
        galaxyId: g.id,
        name: g.name,
        branches: (g.branches || []).map((b) => b.name),
      })),
    }));

  const existingPlanets = starMap.planets.slice(-80).map((p) => ({
    id: p.id,
    subMapId: p.subMapId,
    galaxyId: p.galaxyId,
    domain: p.domain,
    branchName: p.branchName,
    knowledgePoint: p.knowledgePoint,
    summary: p.summary.slice(0, 80),
  }));

  const incoming = pendingBatch.map((e) => ({
    planetDbId: e.id,
    domain: e.domain,
    knowledgePoint: e.knowledgePoint,
    summary: e.summary,
    weight: e.weight,
  }));

  return [
    '【当前已有动态星域（请严格依据 filterDomains / filterRule 判断归属，勿受用户自定义 displayName 影响）】',
    atlasSubMaps.length ? JSON.stringify(atlasSubMaps, null, 2) : '（当前尚无星域，请按知识点领域动态创建合适的新星域）',
    '',
    '【当前星图已有星球（可用于建立同分支或跨分支连线）】',
    existingPlanets.length ? JSON.stringify(existingPlanets, null, 2) : '（尚无已有星球）',
    '',
    `【星球数据库新增待写入条目（共 ${incoming.length} 条）】`,
    JSON.stringify(incoming, null, 2),
    '',
    '请为以上每条待写入条目决策动态星域归属（归入已有星域或动态新建星域）、归属星系、分支与关联连线。',
  ].join('\n');
}

function buildMovePlanetPrompt(planet, targetSubMap, targetGalaxies, targetPlanets) {
  return [
    '【待迁入的星球】',
    JSON.stringify(
      {
        id: planet.id,
        domain: planet.domain,
        branchName: planet.branchName,
        knowledgePoint: planet.knowledgePoint,
        summary: planet.summary,
        weight: planet.weight,
      },
      null,
      2,
    ),
    '',
    '【目标星域信息】',
    JSON.stringify(
      {
        subMapId: targetSubMap.id,
        name: targetSubMap.name,
        description: targetSubMap.description,
        filterDomains: targetSubMap.filterDomains || [],
        galaxies: targetGalaxies.map((g) => ({
          galaxyId: g.id,
          name: g.name,
          branches: (g.branches || []).map((b) => b.name),
        })),
      },
      null,
      2,
    ),
    '',
    '【目标星域已有星球（用于挑选最合理的锚点与关联连线）】',
    targetPlanets.length
      ? JSON.stringify(
          targetPlanets.slice(-50).map((p) => ({
            id: p.id,
            galaxyId: p.galaxyId,
            domain: p.domain,
            branchName: p.branchName,
            knowledgePoint: p.knowledgePoint,
            summary: String(p.summary || '').slice(0, 90),
          })),
          null,
          2,
        )
      : '（目标星域尚无其他星球）',
    '',
    '请决定该星球迁入目标星域后的星系、分支、位置锚点与关联连线。',
  ].join('\n');
}

export function createStarWriterAgent({
  planetsDb,
  starMapStore,
  getModel,
  onStarMapUpdated,
  minPlanetsPerSector = 0,
}) {
  const events = new EventEmitter();
  let queue = Promise.resolve();
  let activeDeadlineAt = null;
  let processing = false;
  let watching = false;
  let lastRunStats = null;

  // 全动态星域归属或创建（无任何硬编码固定星域桶）
  function ensureDynamicSubMap(starMap, { explicitSubMapId, decisionSubMapId, createNewSubMap, newSubMapName, newSubMapDescription, newSubMapFilterDomains, domainName }) {
    starMap.subMaps = Array.isArray(starMap.subMaps) ? starMap.subMaps : [];

    // 1. 显式指定目标星域（例如开拓探索星图）
    if (explicitSubMapId) {
      const explicit = starMap.subMaps.find((m) => m.id === explicitSubMapId);
      if (explicit) return explicit;
    }

    const atlasSubMaps = starMap.subMaps.filter((m) => m.mode !== 'exploration');

    // 2. Agent 明确指定归入某已有非探索星域
    if (!createNewSubMap && decisionSubMapId) {
      const byId = atlasSubMaps.find((m) => m.id === decisionSubMapId);
      if (byId) return byId;
    }

    // 3. 按内置筛选原则（filterDomains）语义匹配已有非探索星域（防止重复开辟同领域星域）
    const matched = findMatchingSubMapByFilter(atlasSubMaps, domainName, { includeExploration: false });
    if (matched) return matched;

    // 4. 动态开辟一个全新的星域（完全由当前知识点领域衍生，无固定模板）
    const canonical = normalizeDomainToken(domainName) || String(domainName || '新知领域').trim();
    const filterDomains = normalizeFilterDomains(
      Array.isArray(newSubMapFilterDomains) && newSubMapFilterDomains.length ? newSubMapFilterDomains : [canonical, domainName],
    );
    const existingIds = new Set(starMap.subMaps.map((m) => m.id));
    const newId = generateDynamicSubMapId(newSubMapName || canonical, existingIds);
    const now = new Date().toISOString();
    const created = {
      id: newId,
      name: String(newSubMapName || '').trim().slice(0, 24) || buildDynamicSubMapName(canonical),
      customName: false,
      description:
        String(newSubMapDescription || '').trim().slice(0, 120) ||
        `围绕「${filterDomains.join('、') || canonical}」动态凝聚而成的知识星域。`,
      filterDomains,
      filterRule: buildFilterRuleText(filterDomains),
      mode: 'atlas',
      mainStarZone: {
        center: { ...DEFAULT_MAIN_STAR_ZONE.center },
        radius: DEFAULT_MAIN_STAR_ZONE.radius,
      },
      mainStar: null,
      galaxyIds: [],
      seedPlanetId: null,
      topic: canonical,
      createdAt: now,
      updatedAt: now,
    };
    starMap.subMaps.push(created);
    return created;
  }

  function ensureGalaxy(starMap, { createNewGalaxy, galaxyId, newGalaxyName, rawDomain, knowledgePoint, ownerSubMap }) {
    const targetSubMapId = ownerSubMap?.id || null;
    const scopedGalaxies = targetSubMapId
      ? starMap.galaxies.filter((g) => g.subMapId === targetSubMapId)
      : starMap.galaxies;

    // 0. 单星系铁律：每个星域只保留 1 个星系，细分领域由分支承载
    if (ownerSubMap && scopedGalaxies.length >= 1) {
      const primary = scopedGalaxies[0];
      primary.aliases = Array.isArray(primary.aliases) ? primary.aliases : [];
      for (const alias of [rawDomain, newGalaxyName]) {
        const clean = String(alias || '').trim();
        if (clean && !primary.aliases.includes(clean) && primary.name !== clean) {
          primary.aliases.push(clean);
        }
      }
      return { galaxy: primary, created: false };
    }

    // 1. 优先按显式 galaxyId 查找（需落在同一星域内）
    if (!createNewGalaxy && galaxyId) {
      const byId = scopedGalaxies.find((g) => g.id === galaxyId);
      if (byId) {
        if (rawDomain && !byId.aliases.includes(rawDomain) && byId.name !== rawDomain) {
          byId.aliases.push(rawDomain);
        }
        return { galaxy: byId, created: false };
      }
    }

    // 2. 语义防重复兜底
    const semanticMatch = findSemanticMatchingGalaxy(scopedGalaxies, newGalaxyName || rawDomain, knowledgePoint);
    if (semanticMatch) {
      if (rawDomain && !semanticMatch.aliases.includes(rawDomain) && semanticMatch.name !== rawDomain) {
        semanticMatch.aliases.push(rawDomain);
      }
      return { galaxy: semanticMatch, created: false };
    }

    // 3. 在目标星域内开辟新星系
    const canonicalName = canonicalizeDomainName(newGalaxyName || rawDomain);
    const existingGalIds = new Set(starMap.galaxies.map((g) => g.id));
    let nextNum = starMap.galaxies.length + 1;
    while (existingGalIds.has(`gal-${nextNum}`)) nextNum += 1;
    const id = `gal-${nextNum}`;
    const galaxy = {
      id,
      name: canonicalName,
      aliases: rawDomain && rawDomain !== canonicalName ? [rawDomain] : [],
      subMapId: targetSubMapId,
      center: computeNextGalaxyCenter(scopedGalaxies.length),
      branches: [],
      createdAt: new Date().toISOString(),
    };
    starMap.galaxies.push(galaxy);
    if (ownerSubMap && !ownerSubMap.galaxyIds.includes(galaxy.id)) {
      ownerSubMap.galaxyIds.push(galaxy.id);
      ownerSubMap.updatedAt = new Date().toISOString();
    }
    return { galaxy, created: true };
  }

  function ensureBranch(starMap, galaxy, branchName) {
    const cleanName = String(branchName || '').trim().slice(0, 24) || `${galaxy.name}综合分支`;
    const existing = galaxy.branches.find(
      (b) => b.name.toLowerCase() === cleanName.toLowerCase() || b.name.includes(cleanName) || cleanName.includes(b.name),
    );
    if (existing) return existing;

    const branchIndex = galaxy.branches.length;
    const branch = {
      id: `${galaxy.id}-br-${branchIndex + 1}`,
      name: cleanName,
      color: pickDistinctBranchColor(galaxy, starMap.galaxies),
      sectorAngle: Number(((branchIndex * 2.3999632) % (Math.PI * 2)).toFixed(4)),
    };
    galaxy.branches.push(branch);
    return branch;
  }

  function applyPlacementToStarMap(starMap, entry, decision) {
    const alreadyExists = starMap.planets.find((p) => p.planetDbId === entry.id);
    if (alreadyExists) {
      const metrics = computeVisualMetricsFromWeight(entry.weight);
      alreadyExists.weight = metrics.weight;
      alreadyExists.sizeFactor = metrics.sizeFactor;
      alreadyExists.brightness = metrics.brightness;
      alreadyExists.summary = entry.summary;
      if (Array.isArray(entry.sources) && entry.sources.length) {
        alreadyExists.sources = entry.sources;
      }
      return { planet: alreadyExists, createdGalaxy: false, addedLinks: [] };
    }

    const ownerSubMap = ensureDynamicSubMap(starMap, {
      explicitSubMapId: entry.targetSubMapId || null,
      decisionSubMapId: decision?.subMapId || null,
      createNewSubMap: Boolean(decision?.createNewSubMap),
      newSubMapName: decision?.newSubMapName,
      newSubMapDescription: decision?.newSubMapDescription,
      newSubMapFilterDomains: decision?.newSubMapFilterDomains,
      domainName: decision?.newGalaxyName || entry.domain,
    });

    const { galaxy, created: createdGalaxy } = ensureGalaxy(starMap, {
      createNewGalaxy: Boolean(decision?.createNewGalaxy),
      galaxyId: decision?.galaxyId,
      newGalaxyName: decision?.newGalaxyName,
      rawDomain: entry.domain,
      knowledgePoint: entry.knowledgePoint,
      ownerSubMap,
    });

    const branch = ensureBranch(
      starMap,
      galaxy,
      decision?.branchName || inferBranchFallback(galaxy.name, entry),
    );

    const metrics = computeVisualMetricsFromWeight(entry.weight);
    const scopedPeers = starMap.planets.filter((p) => p.subMapId === ownerSubMap.id);
    const posWithOrbit = computePlanetPosition(galaxy, branch, scopedPeers, metrics.weight, ownerSubMap.mainStarZone);
    const orbitIndex = Number.isInteger(posWithOrbit.orbitIndex) ? posWithOrbit.orbitIndex : 0;
    const pos = { x: posWithOrbit.x, y: posWithOrbit.y, z: posWithOrbit.z };

    const planet = {
      id: entry.id,
      planetDbId: entry.id,
      galaxyId: galaxy.id,
      subMapId: ownerSubMap.id,
      orbitIndex,
      domain: galaxy.name,
      rawDomain: entry.domain,
      branchId: branch.id,
      branchName: branch.name,
      color: [...branch.color],
      knowledgePoint: entry.knowledgePoint,
      summary: entry.summary,
      weight: metrics.weight,
      sizeFactor: metrics.sizeFactor,
      brightness: metrics.brightness,
      pos,
      sourceRecordKeys: entry.sourceRecordKeys || [],
      sources: Array.isArray(entry.sources) ? entry.sources : [],
      placedAt: new Date().toISOString(),
    };
    starMap.planets.push(planet);

    if (entry.targetSubMapId && ownerSubMap && !ownerSubMap.seedPlanetId) {
      ownerSubMap.seedPlanetId = planet.id;
    }

    const addedLinks = [];
    const candidateLinks = [...(Array.isArray(decision?.links) ? decision.links : [])];
    if (entry.originPlanetId && !candidateLinks.some((l) => l?.targetPlanetId === entry.originPlanetId)) {
      candidateLinks.unshift({
        targetPlanetId: entry.originPlanetId,
        reason: '通过跃迁探索解锁的关联知识点',
        strength: 0.9,
      });
    }
    for (const rawLink of candidateLinks.slice(0, 4)) {
      const targetId = String(rawLink?.targetPlanetId || '').trim();
      if (!targetId || targetId === planet.id) continue;
      const target = starMap.planets.find((p) => p.id === targetId || p.planetDbId === targetId);
      if (!target) continue;

      const duplicate = starMap.links.some(
        (l) => (l.from === planet.id && l.to === target.id) || (l.from === target.id && l.to === planet.id),
      );
      if (duplicate) continue;

      const crossBranch = planet.branchId !== target.branchId || planet.galaxyId !== target.galaxyId;
      const crossGalaxy = planet.galaxyId !== target.galaxyId;
      const link = {
        from: planet.id,
        to: target.id,
        reason: String(rawLink?.reason || '知识点关联').trim().slice(0, 60),
        strength: Number(Math.max(0.3, Math.min(1, Number(rawLink?.strength) || 0.75)).toFixed(2)),
        crossBranch,
        crossGalaxy,
      };
      starMap.links.push(link);
      addedLinks.push(link);
    }

    return { planet, createdGalaxy, addedLinks };
  }

  // 用户手动将特定星球移至其他星域，由 Agent 决策迁入后的星系、分支、3D 位置与关联连线
  async function movePlanetToSubMap({ planetId, targetSubMapId }) {
    const task = queue.then(async () => {
      processing = true;
      try {
        const starMap = await starMapStore.read();
        const planet = (starMap.planets || []).find((p) => p.id === planetId || p.planetDbId === planetId);
        if (!planet) {
          throw Object.assign(new Error(`未找到编号为 ${planetId} 的星球。`), { status: 404 });
        }
        const targetSubMap = (starMap.subMaps || []).find((m) => m.id === targetSubMapId);
        if (!targetSubMap) {
          throw Object.assign(new Error(`未找到目标星域 ${targetSubMapId}。`), { status: 404 });
        }
        if (planet.subMapId === targetSubMap.id) {
          throw Object.assign(new Error('该星球已经位于目标星域中，无需迁移。'), { status: 400 });
        }

        const fromSubMapId = planet.subMapId;
        const fromSubMap = (starMap.subMaps || []).find((m) => m.id === fromSubMapId);
        const targetGalaxies = (starMap.galaxies || []).filter(
          (g) => g.subMapId === targetSubMap.id || (targetSubMap.galaxyIds || []).includes(g.id),
        );
        const targetGalaxyIdSet = new Set(targetGalaxies.map((g) => g.id));
        const targetPlanets = (starMap.planets || []).filter(
          (p) => p.id !== planet.id && (p.subMapId === targetSubMap.id || targetGalaxyIdSet.has(p.galaxyId)),
        );

        const { model } = await getModel();
        let mode = 'fallback_rules';
        let decision = null;

        if (model) {
          try {
            decision = await generateStructuredJson({
              model,
              instructions: MOVE_PLANET_INSTRUCTIONS,
              prompt: buildMovePlanetPrompt(planet, targetSubMap, targetGalaxies, targetPlanets),
              temperature: 0.2,
              timeoutMs: 12_000,
              maxRetries: 1,
            });
            mode = 'llm';
          } catch {
            decision = null;
          }
        }

        if (!decision) {
          const matchGal = findSemanticMatchingGalaxy(targetGalaxies, planet.domain, planet.knowledgePoint) || targetGalaxies[0] || null;
          const fallbackLinks = inferLinksFallback(planet, targetPlanets, { allowCrossDomainFallback: true });
          decision = {
            createNewGalaxy: !matchGal,
            galaxyId: matchGal?.id || null,
            newGalaxyName: matchGal ? null : canonicalizeDomainName(planet.domain),
            branchName: inferBranchFallback(matchGal?.name || planet.domain, planet),
            anchorPlanetId: fallbackLinks[0]?.targetPlanetId || null,
            links: fallbackLinks,
          };
        }

        // 1. 移除星球在原星域内的旧连线
        starMap.links = (starMap.links || []).filter((l) => l.from !== planet.id && l.to !== planet.id);

        // 2. 在目标星域内确定或创建星系与分支
        const { galaxy: targetGalaxy } = ensureGalaxy(starMap, {
          createNewGalaxy: Boolean(decision.createNewGalaxy),
          galaxyId: decision.galaxyId,
          newGalaxyName: decision.newGalaxyName,
          rawDomain: planet.rawDomain || planet.domain,
          knowledgePoint: planet.knowledgePoint,
          ownerSubMap: targetSubMap,
        });
        const targetBranch = ensureBranch(
          starMap,
          targetGalaxy,
          decision.branchName || inferBranchFallback(targetGalaxy.name, planet),
        );

        // 3. 计算迁入后的 3D 坐标（参考 Agent 指定的锚点星球，且严格避开目标星域主星禁区与已有星球碰撞）
        const anchorPlanet = decision.anchorPlanetId
          ? targetPlanets.find((p) => p.id === decision.anchorPlanetId) || null
          : null;
        const newPosWithOrbit = computePlanetPosition(
          targetGalaxy,
          targetBranch,
          targetPlanets,
          planet.weight || 55,
          targetSubMap.mainStarZone,
          anchorPlanet,
        );
        const newPos = { x: newPosWithOrbit.x, y: newPosWithOrbit.y, z: newPosWithOrbit.z };

        const oldGalaxyId = planet.galaxyId;
        planet.subMapId = targetSubMap.id;
        planet.galaxyId = targetGalaxy.id;
        planet.domain = targetGalaxy.name;
        planet.branchId = targetBranch.id;
        planet.branchName = targetBranch.name;
        planet.color = [...targetBranch.color];
        planet.orbitIndex = Number.isInteger(newPosWithOrbit.orbitIndex) ? newPosWithOrbit.orbitIndex : 0;
        planet.pos = newPos;
        planet.movedAt = new Date().toISOString();

        // 若原星系已不再包含任何星球，清理空星系避免残留
        if (oldGalaxyId && oldGalaxyId !== targetGalaxy.id) {
          const remainingInOldGalaxy = starMap.planets.some((p) => p.galaxyId === oldGalaxyId);
          if (!remainingInOldGalaxy) {
            starMap.galaxies = starMap.galaxies.filter((g) => g.id !== oldGalaxyId);
            if (fromSubMap) {
              fromSubMap.galaxyIds = (fromSubMap.galaxyIds || []).filter((gid) => gid !== oldGalaxyId);
            }
          }
        }

        // 4. 写入 Agent 决策的新连线（限定连接至目标星域内的已有星球）
        const addedLinks = [];
        const targetPlanetMap = new Map(targetPlanets.map((p) => [p.id, p]));
        const rawLinks = Array.isArray(decision.links) ? decision.links : [];
        for (const rawLink of rawLinks.slice(0, 3)) {
          const tid = String(rawLink?.targetPlanetId || '').trim();
          const peer = targetPlanetMap.get(tid);
          if (!peer || peer.id === planet.id) continue;
          const dup = starMap.links.some(
            (l) => (l.from === planet.id && l.to === peer.id) || (l.from === peer.id && l.to === planet.id),
          );
          if (dup) continue;
          const link = {
            from: planet.id,
            to: peer.id,
            reason: String(rawLink?.reason || '跨星域迁移关联').trim().slice(0, 60),
            strength: Number(Math.max(0.35, Math.min(1, Number(rawLink?.strength) || 0.76)).toFixed(2)),
            crossBranch: planet.branchId !== peer.branchId || planet.galaxyId !== peer.galaxyId,
            crossGalaxy: planet.galaxyId !== peer.galaxyId,
          };
          starMap.links.push(link);
          addedLinks.push(link);
        }

        starMap.activeSubMapId = targetSubMap.id;
        const savedMap = await starMapStore.save(starMap);
        const updatedPlanet = savedMap.planets.find((p) => p.id === planet.id) || planet;

        const moveResult = {
          ok: true,
          mode,
          planet: updatedPlanet,
          fromSubMapId,
          fromSubMapName: fromSubMap?.name || '',
          toSubMapId: targetSubMap.id,
          toSubMapName: targetSubMap.name,
          addedLinks,
          starMap: savedMap,
        };
        events.emit('moved', moveResult);
        return moveResult;
      } finally {
        processing = false;
      }
    });
    queue = task.catch(() => {});
    return task;
  }

  async function processPendingInternal({ deadlineAt = null } = {}) {
    const pending = await planetsDb.getPending();
    if (pending.length === 0) {
      const currentMap = await starMapStore.read();
      return {
        placedCount: 0,
        newGalaxies: 0,
        addedLinks: 0,
        totalGalaxies: currentMap.galaxies.length,
        totalPlanets: currentMap.planets.length,
        totalLinks: currentMap.links.length,
        starMap: currentMap,
      };
    }

    processing = true;
    try {
      const starMap = await starMapStore.read();
      const { model } = await getModel();
      const mode = model ? 'llm_fast_parallel' : 'fallback_rules';
      const batchSize = 30;
      let placedCount = 0;
      let newGalaxies = 0;
      let addedLinks = 0;
      const placedIds = [];
      const newlyPlacedPlanets = [];

      // 按 30 颗/批整体请求云端大模型做全局一致的精准分域与连线，给予充足思考与生成时间（最多 20s/批）
      const batches = [];
      for (let i = 0; i < pending.length; i += batchSize) {
        batches.push(pending.slice(i, i + batchSize));
      }

      const placementsById = new Map();
      const effectiveDeadline = Number.isFinite(deadlineAt) ? deadlineAt : activeDeadlineAt;
      const remainingForWriter = Number.isFinite(effectiveDeadline) ? effectiveDeadline - Date.now() : 22_000;
      if (model && remainingForWriter > 1_500) {
        const batchTimeoutMs = Math.min(20_000, Math.max(6_000, remainingForWriter - 500));
        await Promise.all(
          batches.map(async (batch) => {
            try {
              const json = await generateStructuredJson({
                model,
                instructions: STAR_WRITER_INSTRUCTIONS,
                prompt: buildWriterPrompt(starMap, batch),
                temperature: 0.15,
                timeoutMs: batchTimeoutMs,
                maxRetries: 0,
                reasoningEffort: 'none',
                responseFormatJson: true,
              });
              const list = Array.isArray(json?.placements) ? json.placements : [];
              for (const item of list) {
                if (item?.planetDbId) placementsById.set(String(item.planetDbId), item);
              }
            } catch {
              // 极端网络超时时自动由语义规则接管落位
            }
          }),
        );
      }

      for (const entry of pending) {
        let decision = placementsById.get(entry.id);
        if (!decision) {
          const matchedSub = findMatchingSubMapByFilter(starMap.subMaps || [], entry.domain, { includeExploration: false });
          const scopedGals = matchedSub
            ? starMap.galaxies.filter((g) => g.subMapId === matchedSub.id)
            : [];
          const match = findSemanticMatchingGalaxy(scopedGals, entry.domain, entry.knowledgePoint);
          const targetDomain = match ? match.name : canonicalizeDomainName(entry.domain);
          const peerPlanets = matchedSub
            ? starMap.planets.filter((p) => p.subMapId === matchedSub.id)
            : [];
          decision = {
            planetDbId: entry.id,
            createNewSubMap: !matchedSub,
            subMapId: matchedSub?.id || null,
            newSubMapName: matchedSub ? null : buildDynamicSubMapName(targetDomain),
            newSubMapFilterDomains: [targetDomain],
            createNewGalaxy: !match,
            galaxyId: match?.id || null,
            newGalaxyName: match ? null : targetDomain,
            branchName: inferBranchFallback(targetDomain, entry),
            links: inferLinksFallback(entry, peerPlanets),
          };
        }

        const { planet, createdGalaxy, addedLinks: links } = applyPlacementToStarMap(starMap, entry, decision);
        placedIds.push(entry.id);
        newlyPlacedPlanets.push(planet);
        placedCount += 1;
        if (createdGalaxy) newGalaxies += 1;
        addedLinks += links.length;
      }

      const deps = {
        positionPlanet: computePlanetPosition,
        ensureBranch: (galaxy, name) => ensureBranch(starMap, galaxy, name),
      };
      const remainingForConsolidation = Number.isFinite(effectiveDeadline) ? effectiveDeadline - Date.now() : 4_000;
      const consolidation = await consolidateSectors(starMap, {
        minPlanets: minPlanetsPerSector,
        model,
        timeoutMs: Math.min(6_000, Math.max(2_500, remainingForConsolidation)),
        deps,
      });

      const savedMap = await starMapStore.save(starMap);
      await planetsDb.markPlaced(placedIds);

      lastRunStats = {
        mode,
        placedCount,
        newGalaxies,
        addedLinks,
        consolidation,
        totalGalaxies: savedMap.galaxies.length,
        totalPlanets: savedMap.planets.length,
        totalLinks: savedMap.links.length,
        updatedAt: savedMap.updatedAt,
      };

      events.emit('placed', { stats: lastRunStats, newlyPlacedPlanets, starMap: savedMap });
      onStarMapUpdated?.({ stats: lastRunStats, newlyPlacedPlanets, starMap: savedMap });

      return { ...lastRunStats, starMap: savedMap };
    } finally {
      processing = false;
    }
  }

  function processPending(options = {}) {
    const task = queue.then(
      () => processPendingInternal(options),
      () => processPendingInternal(options),
    );
    queue = task.catch(() => {});
    return task;
  }

  async function rebuildAll() {
    await starMapStore.clear();
    await planetsDb.resetAllPending();
    return processPending();
  }

  const handleDbChange = ({ reason }) => {
    if (reason === 'planets_placed' || reason === 'planets_sources_backfilled' || reason === 'init') return;
    processPending().catch((err) => {
      events.emit('error', err);
    });
  };

  function startWatching() {
    if (watching) return;
    watching = true;
    planetsDb.events.on('change', handleDbChange);
    planetsDb.startWatching();
    processPending().catch((err) => {
      events.emit('error', err);
    });
  }

  function stopWatching() {
    if (!watching) return;
    watching = false;
    planetsDb.events.off('change', handleDbChange);
    planetsDb.stopWatching();
  }

  function consolidateExisting() {
    const task = queue.then(async () => {
      const starMap = await starMapStore.read();
      if (!needsConsolidation(starMap, minPlanetsPerSector)) {
        return { changed: false, starMap };
      }
      const { model } = await getModel();
      const deps = {
        positionPlanet: computePlanetPosition,
        ensureBranch: (galaxy, name) => ensureBranch(starMap, galaxy, name),
      };
      const consolidation = await consolidateSectors(starMap, {
        minPlanets: minPlanetsPerSector,
        model,
        timeoutMs: 8_000,
        deps,
      });
      if (!consolidation.changed) {
        return { ...consolidation, starMap };
      }
      const saved = await starMapStore.save(starMap);
      const stats = {
        mode: model ? 'llm_consolidation' : 'rules_consolidation',
        placedCount: 0,
        newGalaxies: 0,
        addedLinks: 0,
        consolidation,
        totalGalaxies: saved.galaxies.length,
        totalPlanets: saved.planets.length,
        totalLinks: saved.links.length,
        updatedAt: saved.updatedAt,
      };
      lastRunStats = stats;
      events.emit('placed', { stats, newlyPlacedPlanets: [], starMap: saved });
      onStarMapUpdated?.({ stats, newlyPlacedPlanets: [], starMap: saved });
      return { ...consolidation, starMap: saved };
    });
    queue = task.catch(() => {});
    return task;
  }

  return {
    events,
    startWatching,
    stopWatching,
    processPending,
    consolidateExisting,
    setPipelineDeadline(ts) {
      activeDeadlineAt = Number.isFinite(ts) ? ts : null;
    },
    movePlanetToSubMap,
    rebuildAll,
    isProcessing: () => processing,
    getLastStats: () => lastRunStats,
  };
}
