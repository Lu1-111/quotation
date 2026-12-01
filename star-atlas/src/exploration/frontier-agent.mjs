// 星球探索 · 开拓子模块（Frontier Agent）：
// 支持三种开拓发起路径：
// 1. [主动发起 - 热点知识话题] 调用知乎搜索工具挖掘近期有知识启发意义的热点话题（坚决排除八卦/娱乐/网文，支持「换一批」），
//    用户选中后以该话题下的代表性帖子作为源数据，开辟新的迷雾探索子星图并点亮第一颗种子星球；
// 2. [主动发起 - 自定义兴趣主题] 用户输入感兴趣的主题，调用知乎搜索工具查找代表性高互动知识帖作为源数据开启新星图；
// 3. [同步后系统触发] 每次数据采集同步后，若用户最新浏览中出现了不属于当前已有任一领域的新领域内容，
//    自动生成开拓建议，用户一键即可基于该记录进入全新迷雾星图开始开拓。
import { randomUUID } from 'node:crypto';
import { generateStructuredJson } from '../agents/llm.mjs';
import { canonicalizeDomainName, findSemanticMatchingGalaxy } from '../agents/star-writer-agent.mjs';

// 轮换知识前沿热点查询词池（配合「换一批」持续产出不同领域的启发式知识话题）
const HOT_TOPIC_SEED_BATCHES = [
  [
    { query: '具身智能 机器人 世界模型 进展', domain: '人工智能与机器人' },
    { query: '脑机接口 神经解码 最新突破', domain: '神经科学与生物工程' },
    { query: '可控核聚变 托卡马克 能源突破', domain: '物理学与能源' },
    { query: '博弈论 机制设计 现实案例', domain: '经济学与决策' },
  ],
  [
    { query: '量子计算 量子纠错 逻辑比特', domain: '量子物理与计算' },
    { query: '合成生物学 AI 蛋白质设计 AlphaFold', domain: '生物医学' },
    { query: '认知偏差 元认知 深度思考 方法论', domain: '认知心理学' },
    { query: '分布式系统 一致性算法 Raft 架构', domain: '计算机系统' },
  ],
  [
    { query: '复杂系统 涌现 混沌理论 科普', domain: '系统科学与数学' },
    { query: '固态电池 新能源材料 电化学原理', domain: '材料与能源工程' },
    { query: '行为金融学 风险决策 前景理论', domain: '行为经济学' },
    { query: '天体物理 韦伯望远镜 宇宙起源', domain: '天文学与宇宙学' },
  ],
  [
    { query: '密码学 零知识证明 隐私计算 原理', domain: '信息安全与数学' },
    { query: '基因编辑 CRISPR 碱基编辑 临床进展', domain: '分子生物学' },
    { query: '叙事学 游戏关卡设计 心流体验', domain: '设计与人文' },
    { query: '宏观经济 货币政策 周期规律 解析', domain: '宏观经济学' },
  ],
];

const NOISE_RE = /明星|八卦|出轨|离婚|综艺|热搜吃瓜|穿越|重生|爽文|网文|吐槽日常|带货|引流/;

const HOT_TOPIC_CURATE_INSTRUCTIONS = [
  '你是「星球探索 · 开拓热点策展 Agent」。你会收到一批通过知乎搜索工具获取的近期讨论帖子，任务是从中提炼 4 个「能够启发知识、拓宽认知边界」的热点知识话题。',
  '',
  '硬性要求：',
  '1. 坚决排除不具备知识启发意义的话题（如明星八卦、社会情绪宣泄、网文爽文、纯购物种草、无实质水贴）；',
  '2. 每个话题必须绑定候选中 1 篇最具有代表性、互动数据较好、知识含量最高的帖子作为源数据（representativeKey 必须严格等于候选中的 key）；',
  '3. 尽量覆盖不同学科/领域，激发用户开拓未知知识星图的兴趣；',
  '4. 只输出一个合法 JSON 对象，不要 Markdown 代码块或多余文字。',
  '',
  'JSON 结构：',
  '{',
  '  "topics": [',
  '    {',
  '      "title": "精炼的知识话题名（6-18字）",',
  '      "domain": "所属知识领域（2-10字）",',
  '      "inspirationNote": "一句话说明为什么这个话题有知识启发意义、能开拓什么认知视野（25-65字）",',
  '      "representativeKey": "候选中的 key"',
  '    }',
  '  ]',
  '}',
].join('\n');

const SEED_DISTILL_INSTRUCTIONS = [
  '你是「星球探索 · 开拓种子星球提炼 Agent」。请根据给定的一篇（或多篇）代表性知乎帖子，提炼出开启这片新知识星图的「第一颗核心种子知识点」。',
  '',
  '要求：',
  '1. 决定星球属性的是从帖子中归纳出的核心知识点本身，而非帖子标题；',
  '2. knowledgePoint 简洁凝练（4-18 字），作为新星图第一颗星的主标题；',
  '3. summary 为 40-140 字结构化知识摘要，直述核心原理/机制/价值；',
  '4. subMapName 为这片新开拓星图起一个富有探索感的中文名（如「量子纠错 · 开拓星图」）；',
  '5. 只输出一个合法 JSON 对象，不要 Markdown 代码块或多余文字。',
  '',
  'JSON 结构：',
  '{',
  '  "subMapName": "新开拓星图名称",',
  '  "domain": "所属知识领域（中文大类）",',
  '  "knowledgePoint": "第一颗种子知识点名称",',
  '  "summary": "40-140 字核心知识摘要"',
  '}',
].join('\n');

function scorePost(item) {
  const votes = Math.max(0, Number(item.voteCount) || 0);
  const comments = Math.max(0, Number(item.commentCount) || 0);
  const rank = Number.isFinite(Number(item.rankingScore)) ? Number(item.rankingScore) * 2.5 : 0;
  const excerptBonus = Math.min(2, (item.excerpt?.length || 0) / 140);
  return Math.log1p(votes) * 1.6 + Math.log1p(comments) * 1.2 + rank + excerptBonus;
}

function isUsefulPost(item) {
  if (!item?.title || !item?.key) return false;
  if (NOISE_RE.test(`${item.title} ${item.excerpt || ''}`)) return false;
  return item.title.length >= 4;
}

export function createFrontierAgent({ searchTool, starMapStore, planetsDb, userDb, getModel, onSubMapCreated }) {
  // 缓存最近推荐的热点话题，便于用户点击某热点话题时直接拿到代表性源帖子
  const hotTopicCache = new Map();
  // 记录最近同步后发现的「全新领域」建议，供系统向用户发起开拓提示
  let pendingNewDomainSuggestions = [];

  function rememberHotTopics(topics) {
    for (const t of topics) {
      hotTopicCache.set(t.topicId, t);
    }
    if (hotTopicCache.size > 60) {
      const keys = [...hotTopicCache.keys()].slice(0, hotTopicCache.size - 40);
      for (const k of keys) hotTopicCache.delete(k);
    }
  }

  // [主动发起 · 路线 1] 获取近期有知识启发意义的热点话题（支持 batchIndex 换一批 + 排除已看过的主题）
  async function listHotTopics({ batchIndex = 0, excludeTitles = [], signal } = {}) {
    const idx = Math.abs(Number(batchIndex) || 0) % HOT_TOPIC_SEED_BATCHES.length;
    const seeds = HOT_TOPIC_SEED_BATCHES[idx];

    const runs = await Promise.all(
      seeds.map((s) =>
        searchTool
          .search(s.query, { limit: 5, signal })
          .then((res) => ({ ...res, seedDomain: s.domain }))
          .catch((err) => ({ items: [], seedDomain: s.domain, query: s.query, error: err?.message })),
      ),
    );

    const excludeSet = new Set((Array.isArray(excludeTitles) ? excludeTitles : []).map((t) => String(t).toLowerCase()));
    const pool = [];
    const seen = new Set();
    let firstError = null;

    for (const run of runs) {
      if (run.error && !firstError) firstError = run.error;
      const sorted = (run.items || []).filter(isUsefulPost).sort((a, b) => scorePost(b) - scorePost(a));
      for (const item of sorted.slice(0, 3)) {
        if (seen.has(item.key)) continue;
        seen.add(item.key);
        pool.push({ ...item, seedDomain: run.seedDomain });
      }
    }

    if (pool.length === 0) {
      throw Object.assign(
        new Error(firstError || '暂未能从知乎检索到热点知识话题，请确认已配置 ZHIHU_ACCESS_SECRET 或已登录知乎。'),
        { status: 502 },
      );
    }

    const byKey = new Map(pool.map((p) => [p.key, p]));
    const { model } = await getModel();
    let curated = [];

    if (model) {
      try {
        const lines = pool.map(
          (p, i) =>
            `${i + 1}. key=${p.key} | 领域参考=${p.seedDomain} | 赞同=${p.voteCount ?? '未知'} | 评论=${p.commentCount ?? '未知'}\n   标题：${p.title}\n   节选：${(p.excerpt || '').slice(0, 160)}`,
        );
        const json = await generateStructuredJson({
          model,
          instructions: HOT_TOPIC_CURATE_INSTRUCTIONS,
          prompt: `以下是通过知乎搜索工具获取的近期知识讨论候选（请排除非知识热点并选出 4 个最有启发性的话题）：\n\n${lines.join('\n')}`,
          temperature: 0.35,
          timeoutMs: 35_000,
          signal,
        });
        if (Array.isArray(json?.topics)) {
          for (const raw of json.topics) {
            const rep = byKey.get(String(raw?.representativeKey || ''));
            if (!rep) continue;
            const title = String(raw.title || '').trim();
            if (!title || excludeSet.has(title.toLowerCase())) continue;
            curated.push({
              topicId: `ht-${randomUUID().slice(0, 8)}`,
              title: title.slice(0, 28),
              domain: String(raw.domain || rep.seedDomain || '前沿探索').trim().slice(0, 20),
              inspirationNote: String(raw.inspirationNote || '帮助你系统建立该前沿方向的核心概念框架。').trim().slice(0, 90),
              representativePost: rep,
            });
            if (curated.length >= 4) break;
          }
        }
      } catch {
        // 模型失败时走确定性兜底
      }
    }

    // 不足 4 个时按种子领域各取最高分代表帖补齐
    if (curated.length < 4) {
      const usedKeys = new Set(curated.map((c) => c.representativePost.key));
      for (const p of pool) {
        if (usedKeys.has(p.key)) continue;
        usedKeys.add(p.key);
        const cleanTitle = p.title.replace(/\s*-\s*知乎$/, '').slice(0, 24);
        if (excludeSet.has(cleanTitle.toLowerCase())) continue;
        curated.push({
          topicId: `ht-${randomUUID().slice(0, 8)}`,
          title: cleanTitle,
          domain: p.seedDomain || '跨学科前沿',
          inspirationNote: `围绕「${p.seedDomain || cleanTitle}」从高互动代表帖切入，快速建立该领域的第一颗知识锚点。`,
          representativePost: p,
        });
        if (curated.length >= 4) break;
      }
    }

    rememberHotTopics(curated);
    return {
      batchIndex: idx,
      nextBatchIndex: (idx + 1) % HOT_TOPIC_SEED_BATCHES.length,
      topics: curated.map((t) => ({
        topicId: t.topicId,
        title: t.title,
        domain: t.domain,
        inspirationNote: t.inspirationNote,
        representative: {
          key: t.representativePost.key,
          title: t.representativePost.title,
          author: t.representativePost.author,
          voteCount: t.representativePost.voteCount,
          commentCount: t.representativePost.commentCount,
          url: t.representativePost.url,
          excerpt: (t.representativePost.excerpt || '').slice(0, 120),
        },
      })),
    };
  }

  // 根据源帖子提炼第一颗种子星球，创建全新迷雾探索子星图并立即落图
  async function launchExplorationFromSource({ mode, topicTitle, domainHint, sourcePost, sourceRecord = null, preDistilled = null }) {
    const post = sourcePost || {
      key: sourceRecord?.key || `custom:${Date.now()}`,
      contentId: sourceRecord?.contentId || String(Date.now()),
      contentType: sourceRecord?.contentType || 'article',
      title: sourceRecord?.title || topicTitle,
      excerpt: sourceRecord?.summary || '',
      url: sourceRecord?.url || null,
      author: sourceRecord?.author || '',
      voteCount: sourceRecord?.voteCount ?? null,
      commentCount: sourceRecord?.commentCount ?? null,
    };

    let distilled = preDistilled?.knowledgePoint
      ? {
          subMapName: String(preDistilled.subMapName || `${topicTitle || domainHint || '未知领域'} · 开拓星图`).trim().slice(0, 28),
          domain: canonicalizeDomainName(preDistilled.domain || domainHint || topicTitle || '未知探索'),
          knowledgePoint: String(preDistilled.knowledgePoint).trim().slice(0, 32),
          summary: String(preDistilled.summary || post.excerpt || '').trim().slice(0, 220),
        }
      : {
          subMapName: `${topicTitle || domainHint || '未知领域'} · 开拓星图`,
          domain: canonicalizeDomainName(domainHint || topicTitle || '未知探索'),
          knowledgePoint: String(topicTitle || post.title || '新领域起点')
            .replace(/\s*-\s*知乎$/, '')
            .replace(/[？?！!]+$/, '')
            .slice(0, 24),
          summary: (post.excerpt || `围绕「${topicTitle || post.title}」展开的开拓探索起点知识点。`).slice(0, 160),
        };

    if (!preDistilled?.knowledgePoint) {
      const { model } = await getModel();
      if (model) {
        try {
          const json = await generateStructuredJson({
            model,
            instructions: SEED_DISTILL_INSTRUCTIONS,
            prompt: [
              `【开拓主题】${topicTitle || domainHint || post.title}`,
              `【代表性帖子标题】${post.title}`,
              post.excerpt ? `【帖子摘要】${post.excerpt.slice(0, 360)}` : '',
              '',
              '请提炼出用于开启这片未知迷雾星图的第一颗核心种子知识点。',
            ]
              .filter(Boolean)
              .join('\n'),
            temperature: 0.25,
            timeoutMs: 35_000,
          });
          if (json?.knowledgePoint) {
            distilled = {
              subMapName: String(json.subMapName || distilled.subMapName).trim().slice(0, 28),
              domain: String(json.domain || distilled.domain).trim().slice(0, 24),
              knowledgePoint: String(json.knowledgePoint).trim().slice(0, 32),
              summary: String(json.summary || distilled.summary).trim().slice(0, 220),
            };
          }
        } catch {
          // 回退默认提炼
        }
      }
    }

    // 1. 创建全新「开拓」迷雾探索子星图（fogEnabled: true）
    const { subMap } = await starMapStore.createExplorationSubMap({
      name: distilled.subMapName,
      topic: topicTitle || distilled.knowledgePoint,
      domain: distilled.domain,
      description: `通过「${mode === 'hot_topic' ? '热点话题' : mode === 'custom_topic' ? '自选主题' : '新领域发现'}」开启的未知迷雾星图，初始仅点亮第一颗种子星球，持续跃迁可逐步驱散迷雾。`,
    });

    // 2. 将源帖子写入用户数据库（标记为已转换避免重复生成到主星图）
    const recordToSave = sourceRecord || {
      key: post.key,
      kind: 'history',
      kinds: ['history', 'frontier'],
      contentId: post.contentId,
      contentType: post.contentType,
      title: post.title,
      summary: (post.excerpt || distilled.summary).slice(0, 400),
      author: post.author || '',
      url: post.url || null,
      topics: [{ id: null, name: distilled.domain }],
      voteCount: post.voteCount ?? null,
      commentCount: post.commentCount ?? null,
      sourceReadTime: String(Math.floor(Date.now() / 1000)),
      observedAt: new Date().toISOString(),
      weight: 6.0,
      analysis: { policyVersion: 'knowledge-v1', method: 'frontier_seed', decision: 'keep', category: '开拓种子源数据' },
    };
    await userDb.upsertRecords([recordToSave]);
    await userDb.markConverted([recordToSave.key]);

    // 3. 将第一颗种子星球写入星球数据库（绑定 targetSubMapId = 新开拓星图），自动触发星图写入 Agent 落图
    const addRes = await planetsDb.addPlanets([
      {
        domain: distilled.domain,
        knowledgePoint: distilled.knowledgePoint,
        summary: distilled.summary,
        weight: 80,
        targetSubMapId: subMap.id,
        sourceRecordKeys: [recordToSave.key],
        sources: [
          {
            key: recordToSave.key,
            title: recordToSave.title || distilled.knowledgePoint,
            url: recordToSave.url || null,
            author: recordToSave.author || '',
            contentType: recordToSave.contentType || '',
          },
        ],
      },
    ]);

    const seedDbId = addRes.added[0]?.id || addRes.updated[0]?.id || null;
    if (onSubMapCreated) {
      await onSubMapCreated({ subMap, seedDbId, sourceRecord: recordToSave });
    }

    const latestMap = await starMapStore.read();
    const seedPlanet = latestMap.planets.find((p) => p.id === seedDbId || p.subMapId === subMap.id) || null;

    return {
      subMap: latestMap.subMaps.find((m) => m.id === subMap.id) || subMap,
      seedPlanet,
      sourcePost: {
        key: recordToSave.key,
        title: recordToSave.title,
        url: recordToSave.url,
        author: recordToSave.author,
      },
      starMap: latestMap,
    };
  }

  // [主动发起] 启动开拓：route='hot_topic'（按 topicId）或 route='custom_topic'（按用户自定义主题搜索）
  async function startProactive({ route, topicId, customTopic, signal } = {}) {
    if (route === 'hot_topic') {
      const cached = hotTopicCache.get(topicId);
      if (!cached) {
        throw Object.assign(new Error('该热点话题已过期，请刷新热点列表后重试。'), { status: 404 });
      }
      return launchExplorationFromSource({
        mode: 'hot_topic',
        topicTitle: cached.title,
        domainHint: cached.domain,
        sourcePost: cached.representativePost,
      });
    }

    if (route === 'custom_topic') {
      const query = String(customTopic || '').replace(/\s+/g, ' ').trim();
      if (query.length < 2) {
        throw Object.assign(new Error('请输入至少 2 个字的感兴趣主题。'), { status: 400 });
      }
      const res = await searchTool.search(`${query} 原理 科普`, { limit: 8, signal });
      let candidates = (res.items || []).filter(isUsefulPost).sort((a, b) => scorePost(b) - scorePost(a));
      if (candidates.length === 0) {
        const res2 = await searchTool.search(query, { limit: 8, signal });
        candidates = (res2.items || []).filter(isUsefulPost).sort((a, b) => scorePost(b) - scorePost(a));
      }
      if (candidates.length === 0) {
        throw Object.assign(new Error(`未能通过知乎搜索找到与「${query}」相关的知识帖子，请换个关键词重试。`), { status: 404 });
      }
      return launchExplorationFromSource({
        mode: 'custom_topic',
        topicTitle: query,
        domainHint: query,
        sourcePost: candidates[0],
      });
    }

    throw Object.assign(new Error('不支持的开拓发起类型，请指定 hot_topic 或 custom_topic。'), { status: 400 });
  }

  // [同步后系统检测] 对比同步前已有领域与同步后新产生的星球，识别“不属于目前已存在任一领域”的新内容作为开拓建议
  function recordNewDomainSuggestions({ existingGalaxiesBeforeSync = [], newlyCreatedPlanets = [], userRecords = [] }) {
    // 若同步前星图完全为空（首次建图），不把全部初始领域误报为“新出现领域”；后续同步出现全新领域时触发提示
    if (!Array.isArray(existingGalaxiesBeforeSync) || existingGalaxiesBeforeSync.length === 0) {
      return [];
    }
    const recByKey = new Map((userRecords || []).map((r) => [r.key, r]));
    const suggestions = [];
    const seenDomains = new Set();

    for (const p of newlyCreatedPlanets || []) {
      const existed = findSemanticMatchingGalaxy(existingGalaxiesBeforeSync, p.rawDomain || p.domain, p.knowledgePoint);
      if (existed) continue;
      const canon = canonicalizeDomainName(p.domain);
      if (seenDomains.has(canon)) continue;
      seenDomains.add(canon);

      const srcKey = p.sourceRecordKeys?.[0] || p.sources?.[0]?.key || null;
      const srcRec = srcKey ? recByKey.get(srcKey) : null;
      suggestions.push({
        suggestionId: `fs-${randomUUID().slice(0, 8)}`,
        domain: canon,
        knowledgePoint: p.knowledgePoint,
        summary: p.summary,
        planetId: p.id,
        sourceRecord: srcRec || {
          key: srcKey || `frontier:${p.id}`,
          contentId: p.id,
          contentType: p.sources?.[0]?.contentType || 'article',
          title: p.sources?.[0]?.title || p.knowledgePoint,
          summary: p.summary,
          author: p.sources?.[0]?.author || '',
          url: p.sources?.[0]?.url || null,
        },
        createdAt: new Date().toISOString(),
      });
    }

    if (suggestions.length > 0) {
      pendingNewDomainSuggestions = [...suggestions, ...pendingNewDomainSuggestions].slice(0, 6);
    }
    return suggestions;
  }

  async function startFromSuggestion(suggestionId) {
    const idx = pendingNewDomainSuggestions.findIndex((s) => s.suggestionId === suggestionId);
    if (idx < 0) {
      throw Object.assign(new Error('该新领域开拓建议已失效或已开启。'), { status: 404 });
    }
    const [sug] = pendingNewDomainSuggestions.splice(idx, 1);
    return launchExplorationFromSource({
      mode: 'sync_new_domain',
      topicTitle: sug.domain,
      domainHint: sug.domain,
      sourceRecord: sug.sourceRecord,
    });
  }

  function dismissSuggestion(suggestionId) {
    pendingNewDomainSuggestions = pendingNewDomainSuggestions.filter((s) => s.suggestionId !== suggestionId);
  }

  // 供「拓星」阅读引导模块先解析开拓源帖子（暂不写入星图，待第 4 阶段用户点击「开拓」时正式落图）
  async function resolveSourceForPioneer({ route, topicId, customTopic, suggestionId, signal } = {}) {
    if (route === 'suggestion' || suggestionId) {
      const sug = pendingNewDomainSuggestions.find((s) => s.suggestionId === suggestionId);
      if (!sug) {
        throw Object.assign(new Error('该新领域开拓建议已失效或已开启。'), { status: 404 });
      }
      return {
        mode: 'sync_new_domain',
        topicTitle: sug.domain,
        domainHint: sug.domain,
        sourcePost: {
          key: sug.sourceRecord?.key || `frontier:${sug.planetId}`,
          contentId: sug.sourceRecord?.contentId || '',
          contentType: sug.sourceRecord?.contentType || 'article',
          title: sug.sourceRecord?.title || sug.knowledgePoint,
          excerpt: sug.sourceRecord?.summary || sug.summary || '',
          url: sug.sourceRecord?.url || null,
          author: sug.sourceRecord?.author || '',
        },
        sourceRecord: sug.sourceRecord,
        suggestionId: sug.suggestionId,
      };
    }

    if (route === 'hot_topic') {
      const cached = hotTopicCache.get(topicId);
      if (!cached) {
        throw Object.assign(new Error('该热点话题已过期，请刷新热点列表后重试。'), { status: 404 });
      }
      return {
        mode: 'hot_topic',
        topicTitle: cached.title,
        domainHint: cached.domain,
        sourcePost: cached.representativePost,
        sourceRecord: null,
        suggestionId: null,
      };
    }

    if (route === 'custom_topic') {
      const query = String(customTopic || '').replace(/\s+/g, ' ').trim();
      if (query.length < 2) {
        throw Object.assign(new Error('请输入至少 2 个字的感兴趣主题。'), { status: 400 });
      }
      const res = await searchTool.search(`${query} 原理 科普`, { limit: 8, signal });
      let candidates = (res.items || []).filter(isUsefulPost).sort((a, b) => scorePost(b) - scorePost(a));
      if (candidates.length === 0) {
        const res2 = await searchTool.search(query, { limit: 8, signal });
        candidates = (res2.items || []).filter(isUsefulPost).sort((a, b) => scorePost(b) - scorePost(a));
      }
      if (candidates.length === 0) {
        throw Object.assign(new Error(`未能通过知乎搜索找到与「${query}」相关的知识帖子，请换个关键词重试。`), { status: 404 });
      }
      return {
        mode: 'custom_topic',
        topicTitle: query,
        domainHint: query,
        sourcePost: candidates[0],
        sourceRecord: null,
        suggestionId: null,
      };
    }

    throw Object.assign(new Error('不支持的开拓发起类型。'), { status: 400 });
  }

  async function commitExplorationFromPioneer({ mode, topicTitle, domainHint, sourcePost, sourceRecord, suggestionId, preDistilled }) {
    if (suggestionId) {
      dismissSuggestion(suggestionId);
    }
    return launchExplorationFromSource({
      mode,
      topicTitle,
      domainHint,
      sourcePost,
      sourceRecord,
      preDistilled,
    });
  }

  function clearSuggestions() {
    pendingNewDomainSuggestions.length = 0;
  }

  function clearAll() {
    pendingNewDomainSuggestions.length = 0;
    hotTopicCache.clear();
  }

  return {
    listHotTopics,
    startProactive,
    recordNewDomainSuggestions,
    startFromSuggestion,
    dismissSuggestion,
    clearSuggestions,
    clearAll,
    resolveSourceForPioneer,
    commitExplorationFromPioneer,
    getSuggestions: () => [...pendingNewDomainSuggestions],
  };
}
