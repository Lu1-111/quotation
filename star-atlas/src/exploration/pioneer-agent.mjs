// 「星球探索 · 拓星」阅读引导子模块（Pioneer Agent）：
// 在开启新星域（开拓）或跃迁至新帖时，不再直接丢给用户文章页，而是分四阶段引导学习并最终点亮星球：
// 1. [前置知识背景调查] 预先通读新帖正文，归纳学习所需前置知识并生成 2-3 个简洁背景调查问题；
// 2. [卫星扩展] 根据用户作答汇总前置储备，找出尚未掌握且影响理解的细分知识点，并行调用知乎搜索工具生成知识卫星；
// 3. [星球探索] 提供完整站内文章阅读页 + 侧栏「卫星检视」页签（点击任意卫星可随时展开小窗查阅）；
// 4. [星球开拓] 阅读完成后回到星球检视页，用户点击「开拓」正式写入数据库并点亮三维星图中的对应星球。
import { randomUUID } from 'node:crypto';
import { generateStructuredJson } from '../agents/llm.mjs';
import { contentUrl } from '../collector/history-data.mjs';

const PREREQ_AND_SURVEY_INSTRUCTIONS = [
  '你是「星球探索 · 拓星阅读引导 Agent」。你会收到一篇用户即将学习的知乎知识帖标题与正文内容。',
  '你的任务是：先提炼这颗新星球的核心知识点预览，然后归纳理解此文所必需的前置知识，并设计 2~3 个简洁友好的前置知识背景调查问题。',
  '',
  '硬性要求：',
  '1. prerequisites 提炼 3~4 条真正影响理解此文的前置概念（简洁专业，不要泛泛而谈）；',
  '2. surveyQuestions 严格控制在 2~3 个问题（2~3 个最佳，绝不超过 3 个），措辞自然亲切（如「您是否了解……的基本原理？」），每个问题绑定一条前置概念；',
  '3. biomeTheme 按领域从以下 5 种星球地貌中选最契合的一种：',
  '   - "golden_desert"（人工智能/数学/逻辑/算法）',
  '   - "indigo_ocean"（物理/宇宙/系统工程/计算机底层）',
  '   - "emerald_biosphere"（生物/医学/神经/认知/心理）',
  '   - "obsidian_magma"（能源/材料/硬核工程/金融博弈）',
  '   - "ice_nebula"（人文/语言/设计/哲学/社会科学）',
  '4. 只输出一个合法 JSON 对象，不要 Markdown 代码块或任何多余说明。',
  '',
  'JSON 结构：',
  '{',
  '  "planetPreview": {',
  '    "knowledgePoint": "4-18 字核心知识点主标题（非原帖标题）",',
  '    "domain": "所属中文知识领域大类（2-10字）",',
  '    "summary": "40-120 字核心知识摘要",',
  '    "biomeTheme": "golden_desert | indigo_ocean | emerald_biosphere | obsidian_magma | ice_nebula"',
  '  },',
  '  "prerequisites": [',
  '    { "id": "pre-1", "name": "前置概念名称（3-14字）", "reason": "为何需要它来理解本文（15-45字）" }',
  '  ],',
  '  "surveyQuestions": [',
  '    {',
  '      "id": "q-1",',
  '      "prerequisiteId": "pre-1",',
  '      "concept": "前置概念名称",',
  '      "question": "您是否了解……？（20-55字清晰问句）"',
  '    }',
  '  ]',
  '}',
].join('\n');

const SATELLITE_SYNTHESIS_INSTRUCTIONS = [
  '你是「星球探索 · 拓星卫星知识生成 Agent」。你会收到用户在前置知识背景调查中的作答情况，以及针对薄弱前置知识点从知乎搜索工具检索到的参考帖子。',
  '任务：',
  '1. 用 1-2 句话客观温暖地总结用户当前的前置知识储备（knowledgeAssessment）；',
  '2. 为每一颗待扩展的知识卫星生成清晰、易懂、结构化的前置导读内容，帮助用户快速扫清阅读主文章的障碍；',
  '3. 每颗卫星必须包含 name（卫星知识点名）、whyNeeded（为何影响主文理解）、coreExplanation（100-220字简明易懂的原理解说）、keyTakeaways（3条精炼要点数组）；',
  '4. 只输出一个合法 JSON 对象，不要 Markdown 代码块。',
  '',
  'JSON 结构：',
  '{',
  '  "knowledgeAssessment": "对用户前置知识储备的简明总结（25-80字）",',
  '  "satellites": [',
  '    {',
  '      "gapKey": "与输入中的 gapKey 严格对应",',
  '      "name": "细分知识点名称（4-16字）",',
  '      "whyNeeded": "它如何衔接主文章（18-50字）",',
  '      "coreExplanation": "100-220 字清晰讲解，结合搜索结果提炼原理与直觉类比",',
  '      "keyTakeaways": ["要点1", "要点2", "要点3"]}',
  '  ]',
  '}',
].join('\n');

function inferBiomeTheme(domainOrText = '') {
  const s = String(domainOrText).toLowerCase();
  if (/生物|医学|基因|神经|脑|心理|认知|生态/.test(s)) return 'emerald_biosphere';
  if (/物理|量子|天文|宇宙|系统|网络|架构|芯片|计算/.test(s)) return 'indigo_ocean';
  if (/能源|核聚变|电池|材料|经济|金融|博弈|商业/.test(s)) return 'obsidian_magma';
  if (/人文|历史|哲学|设计|语言|文学|游戏|社会|艺术/.test(s)) return 'ice_nebula';
  return 'golden_desert';
}

function fallbackExtractPrerequisites(title, bodyText, domainHint) {
  const cleanTitle = String(title || '新知识主题').replace(/\s*-\s*知乎$/, '').trim();
  const baseDomain = String(domainHint || '跨学科前沿').trim();

  // 从标题和正文前段提取 2~3 个有代表性的术语片段
  const text = `${cleanTitle} ${String(bodyText || '').slice(0, 600)}`;
  const candidates = [];
  const techMatches = text.match(/[A-Za-z][A-Za-z0-9\-+]{2,20}|[\u4e00-\u9fa5]{2,8}(?:模型|算法|机制|原理|架构|理论|定律|效应|系统|编码|网络|优化|方法)/g) || [];
  const seen = new Set();
  for (const m of techMatches) {
    const clean = m.trim();
    if (clean.length < 3 || seen.has(clean.toLowerCase())) continue;
    seen.add(clean.toLowerCase());
    candidates.push(clean);
    if (candidates.length >= 3) break;
  }

  if (candidates.length < 2) {
    candidates.push(`${baseDomain}基础概念`, `${cleanTitle.slice(0, 10)}核心机制`);
  }

  const prerequisites = candidates.slice(0, 3).map((name, idx) => ({
    id: `pre-${idx + 1}`,
    name: name.slice(0, 16),
    reason: `理解「${name.slice(0, 16)}」有助于更顺畅地把握本文的核心推演与结论。`,
  }));

  const surveyQuestions = prerequisites.slice(0, 3).map((p, idx) => ({
    id: `q-${idx + 1}`,
    prerequisiteId: p.id,
    concept: p.name,
    question: `您是否了解「${p.name}」的基本原理与常见应用场景？`,
  }));

  return {
    planetPreview: {
      knowledgePoint: cleanTitle.replace(/[？?！!]+$/, '').slice(0, 22) || '未知知识星球',
      domain: baseDomain,
      summary: (String(bodyText || '').slice(0, 140) || `围绕「${cleanTitle}」提炼的核心知识点。`).trim(),
      biomeTheme: inferBiomeTheme(`${baseDomain} ${cleanTitle}`),
    },
    prerequisites,
    surveyQuestions,
  };
}

const DEFAULT_SURVEY_OPTIONS = Object.freeze([
  { level: 'none', label: '不太了解 / 首次接触' },
  { level: 'partial', label: '听说过概念，不熟悉原理' },
  { level: 'solid', label: '已经比较熟悉' },
]);

export function createPioneerAgent({
  searchTool,
  readerService,
  warpAgent,
  frontierAgent,
  starMapStore,
  userDb,
  getModel,
  getActiveAccountKey = null,
  onWarpPipelineTrigger,
}) {
  const sessions = new Map();

  function currentAccountKey() {
    if (typeof getActiveAccountKey !== 'function') return null;
    return getActiveAccountKey() || null;
  }

  function resolveOwnedSession(sessionId, expectedAccountKey = undefined) {
    const session = sessions.get(sessionId);
    if (!session) return null;
    const owner = expectedAccountKey !== undefined ? expectedAccountKey : currentAccountKey();
    if (session.accountKey && owner && session.accountKey !== owner) {
      return null;
    }
    return session;
  }

  function pruneSessions() {
    if (sessions.size <= 36) return;
    const keys = [...sessions.keys()].slice(0, sessions.size - 24);
    for (const k of keys) sessions.delete(k);
  }

  function serializeSession(s) {
    return {
      sessionId: s.sessionId,
      sourceMode: s.sourceMode,
      stage: s.stage,
      originPlanet: s.originPlanet || null,
      frontierMeta: s.frontierMeta
        ? {
            mode: s.frontierMeta.mode,
            topicTitle: s.frontierMeta.topicTitle,
            domainHint: s.frontierMeta.domainHint,
          }
        : null,
      planetPreview: s.planetPreview,
      prerequisites: s.prerequisites,
      surveyQuestions: s.surveyQuestions,
      surveyAnswers: s.surveyAnswers || [],
      knowledgeAssessment: s.knowledgeAssessment || '',
      satellites: s.satellites || [],
      viewer: s.loaded.viewer,
      fullContentLoaded: s.loaded.fullContentLoaded,
      requiresLogin: s.loaded.requiresLogin,
      article: s.loaded.article,
      completed: Boolean(s.completedResult),
    };
  }

  // 开启一次「拓星」会话（支持从「跃迁」或「开拓新星域」进入）
  async function startSession({
    sourceMode = 'warp',
    warpId,
    targetKey,
    targetOverride = null,
    route,
    topicId,
    customTopic,
    suggestionId,
    signal,
  } = {}) {
    let originPlanet = null;
    let frontierMeta = null;
    let targetPost = null;

    if (sourceMode === 'warp') {
      targetPost = targetOverride;
      if (warpId && targetKey) {
        const hit = warpAgent.getTarget(warpId, targetKey);
        if (hit) {
          originPlanet = hit.session.originPlanet;
          targetPost = hit.target;
        }
      }
      if (!targetPost || !targetPost.title) {
        throw Object.assign(new Error('未找到对应的跃迁目标，请重新发起跃迁。'), { status: 404 });
      }
    } else if (sourceMode === 'frontier') {
      frontierMeta = await frontierAgent.resolveSourceForPioneer({
        route,
        topicId,
        customTopic,
        suggestionId,
        signal,
      });
      targetPost = frontierMeta.sourcePost;
    } else {
      throw Object.assign(new Error('不支持的拓星来源类型。'), { status: 400 });
    }

    // 1. 以一体化知乎账号拉取文章正文（前置知识 Agent 需先阅读文章）
    const loaded = await readerService.loadPost(targetPost);
    const articleTitle = loaded.article.title || targetPost.title || '新知识星球';
    const articleBody = loaded.userDbRecord.summary || targetPost.excerpt || targetPost.briefSummary || '';
    const fullPlainBody = String(loaded.article.contentHtml || '')
      .replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const textForAgent = (fullPlainBody.length > articleBody.length ? fullPlainBody : articleBody).slice(0, 2800);
    const domainHint = frontierMeta?.domainHint || originPlanet?.domain || loaded.article.topics?.[0] || '前沿知识';

    // 2. 单次结构化大模型调用同时产出：星球预览 + 前置知识列表 + 2~3 个背景调查问题（显著缩短等待耗时）
    let extracted = fallbackExtractPrerequisites(articleTitle, textForAgent, domainHint);
    const { model } = await getModel();
    if (model) {
      try {
        const json = await generateStructuredJson({
          model,
          instructions: PREREQ_AND_SURVEY_INSTRUCTIONS,
          prompt: [
            `【文章标题】${articleTitle}`,
            domainHint ? `【参考领域】${domainHint}` : '',
            loaded.article.topics?.length ? `【知乎话题】${loaded.article.topics.join('、')}` : '',
            `【文章内容节选】\n${textForAgent || articleTitle}`,
            '',
            '请归纳学习本文所需的前置知识，并设计 2~3 个前置知识背景调查问题。',
          ]
            .filter(Boolean)
            .join('\n'),
          temperature: 0.28,
          timeoutMs: 32_000,
          signal,
        });

        if (json?.planetPreview?.knowledgePoint && Array.isArray(json?.surveyQuestions) && json.surveyQuestions.length >= 2) {
          const prereqs = (Array.isArray(json.prerequisites) ? json.prerequisites : [])
            .slice(0, 4)
            .map((p, idx) => ({
              id: String(p?.id || `pre-${idx + 1}`),
              name: String(p?.name || '').trim().slice(0, 18),
              reason: String(p?.reason || '').trim().slice(0, 80),
            }))
            .filter((p) => p.name);

          const questions = json.surveyQuestions
            .slice(0, 3)
            .map((q, idx) => ({
              id: String(q?.id || `q-${idx + 1}`),
              prerequisiteId: String(q?.prerequisiteId || prereqs[idx]?.id || `pre-${idx + 1}`),
              concept: String(q?.concept || prereqs[idx]?.name || `前置概念 ${idx + 1}`).trim().slice(0, 18),
              question: String(q?.question || '').trim().slice(0, 80),
            }))
            .filter((q) => q.question);

          if (questions.length >= 2) {
            const validBiomes = new Set(['golden_desert', 'indigo_ocean', 'emerald_biosphere', 'obsidian_magma', 'ice_nebula']);
            extracted = {
              planetPreview: {
                knowledgePoint: String(json.planetPreview.knowledgePoint).trim().slice(0, 28),
                domain: String(json.planetPreview.domain || domainHint).trim().slice(0, 20),
                summary: String(json.planetPreview.summary || extracted.planetPreview.summary).trim().slice(0, 180),
                biomeTheme: validBiomes.has(json.planetPreview.biomeTheme)
                  ? json.planetPreview.biomeTheme
                  : inferBiomeTheme(json.planetPreview.domain || domainHint),
              },
              prerequisites: prereqs.length ? prereqs : extracted.prerequisites,
              surveyQuestions: questions,
            };
          }
        }
      } catch {
        // 模型异常时回退本地确定性提炼
      }
    }

    const sessionId = `pn-${randomUUID().slice(0, 10)}`;
    const session = {
      sessionId,
      accountKey: currentAccountKey(),
      sourceMode,
      stage: 'survey',
      originPlanet,
      frontierMeta,
      targetPost,
      loaded,
      planetPreview: extracted.planetPreview,
      prerequisites: extracted.prerequisites,
      surveyQuestions: extracted.surveyQuestions.map((q) => ({
        ...q,
        options: DEFAULT_SURVEY_OPTIONS,
      })),
      surveyAnswers: [],
      knowledgeAssessment: '',
      satellites: [],
      completedResult: null,
      createdAt: new Date().toISOString(),
    };

    sessions.set(sessionId, session);
    pruneSessions();
    return serializeSession(session);
  }

  // 阶段 1 -> 阶段 2：提交前置知识背景调查 -> 总结储备 + 并行调用知乎搜索生成知识卫星
  async function submitSurvey({ sessionId, answers = [], signal } = {}) {
    const session = resolveOwnedSession(sessionId);
    if (!session) {
      throw Object.assign(new Error('拓星会话已过期或不存在，请重新开启。'), { status: 404 });
    }

    const answerByQ = new Map(
      (Array.isArray(answers) ? answers : []).map((a) => [String(a.questionId || ''), String(a.level || 'partial')]),
    );

    const normalizedAnswers = session.surveyQuestions.map((q) => {
      const level = answerByQ.get(q.id) || 'partial';
      return { questionId: q.id, concept: q.concept, question: q.question, level };
    });
    session.surveyAnswers = normalizedAnswers;

    // 筛选出用户「不太了解」或「仅听说过不熟悉原理」的知识点，优先把完全不了解的排在前面
    const rankedGaps = normalizedAnswers
      .filter((a) => a.level !== 'solid')
      .sort((a, b) => (a.level === 'none' ? -1 : 1) - (b.level === 'none' ? -1 : 1));

    const allMastered = rankedGaps.length === 0;
    const gapTargets = allMastered
      ? [
          {
            gapKey: 'gap-ref-1',
            concept: session.surveyQuestions[0]?.concept || session.planetPreview.knowledgePoint,
            level: 'solid',
            optional: true,
          },
        ]
      : rankedGaps.slice(0, 3).map((g, idx) => ({
          gapKey: `gap-${idx + 1}`,
          concept: g.concept,
          level: g.level,
          optional: false,
        }));

    // 并行调用知乎搜索工具检索每颗知识卫星的高质量资料（显著减少总耗时）
    const searchResults = await Promise.all(
      gapTargets.map(async (gap) => {
        try {
          const res = await searchTool.search(`${gap.concept} 原理 科普`, { limit: 4, signal });
          const items = (res?.items || [])
            .filter((it) => it?.title)
            .slice(0, 3)
            .map((it) => ({
              key: it.key,
              title: it.title,
              author: it.author || '',
              excerpt: (it.excerpt || '').slice(0, 240),
              voteCount: it.voteCount ?? null,
              url: contentUrl(it.url, it.contentType, it.contentId) || it.url || null,
            }));
          return { ...gap, refs: items };
        } catch {
          return { ...gap, refs: [] };
        }
      }),
    );

    // 默认兜底汇总与卫星内容
    let knowledgeAssessment = allMastered
      ? `您对「${session.planetPreview.domain}」相关前置知识已有扎实储备，已额外挂载 1 颗快速速查卫星供随时对照。`
      : `已识别出 ${gapTargets.length} 项影响理解本文的关键前置缺口（${gapTargets.map((g) => g.concept).join('、')}），已为您生成对应知识卫星环绕星球。`;

    let synthesizedSatellites = searchResults.map((item, idx) => {
      const topRef = item.refs[0];
      const fallbackExplain = topRef?.excerpt
        ? `${topRef.excerpt}（围绕「${item.concept}」提炼，帮助您在阅读主星球文章前建立直觉基础。）`
        : `「${item.concept}」是理解「${session.planetPreview.knowledgePoint}」的重要基础概念。建议先把握它的核心定义、解决的问题以及与其他模块的衔接关系。`;
      return {
        id: `sat-${idx + 1}`,
        gapKey: item.gapKey,
        name: item.concept,
        level: item.level,
        optional: item.optional,
        whyNeeded: item.optional
          ? `作为「${session.planetPreview.knowledgePoint}」的速查对照卫星，阅读时可随时点开回顾。`
          : `理解「${item.concept}」能帮助您顺利读懂「${session.planetPreview.knowledgePoint}」的核心推导。`,
        coreExplanation: fallbackExplain,
        keyTakeaways: [
          `核心定义：明确「${item.concept}」要解决的关键问题`,
          `衔接关系：观察它在主文「${session.planetPreview.knowledgePoint}」中扮演的角色`,
          topRef ? `参考视角：可延伸阅读《${topRef.title.slice(0, 26)}》` : `阅读建议：结合主文案例加深直观印象`,
        ],
        sources: item.refs.map((r) => ({
          key: r.key,
          title: r.title,
          author: r.author,
          voteCount: r.voteCount,
          url: r.url,
        })),
        orbitIndex: idx,
        read: false,
      };
    });

    // 单次批量 LLM 调用为全部卫星生成结构化精讲（无需串行 N 次调用！）
    const { model } = await getModel();
    if (model) {
      try {
        const surveyLines = normalizedAnswers.map(
          (a, i) => `${i + 1}. ${a.concept}（${a.question}）-> 用户自评：${a.level === 'none' ? '不太了解' : a.level === 'partial' ? '听说过但不熟原理' : '已熟悉'}`,
        );
        const refBlocks = searchResults.map((item) => {
          const refText = item.refs.length
            ? item.refs.map((r, j) => `   [${j + 1}] 《${r.title}》（赞同 ${r.voteCount ?? '未知'}）：${r.excerpt}`).join('\n')
            : '   （暂无搜索摘要，请基于扎实学科知识给出清晰科普）';
          return `gapKey=${item.gapKey} | 卫星概念=${item.concept}\n${refText}`;
        });

        const json = await generateStructuredJson({
          model,
          instructions: SATELLITE_SYNTHESIS_INSTRUCTIONS,
          prompt: [
            `【目标主星球】${session.planetPreview.knowledgePoint}（所属领域：${session.planetPreview.domain}）`,
            `【主文章标题】${session.loaded.article.title}`,
            '',
            '【用户前置调查作答】',
            surveyLines.join('\n'),
            '',
            '【各待扩展知识卫星的知乎检索参考】',
            refBlocks.join('\n\n'),
          ].join('\n'),
          temperature: 0.3,
          timeoutMs: 36_000,
          signal,
        });

        if (json?.knowledgeAssessment) {
          knowledgeAssessment = String(json.knowledgeAssessment).trim().slice(0, 120);
        }
        if (Array.isArray(json?.satellites) && json.satellites.length > 0) {
          const byGap = new Map(json.satellites.map((s) => [String(s?.gapKey || ''), s]));
          synthesizedSatellites = synthesizedSatellites.map((baseSat, idx) => {
            const aiSat = byGap.get(baseSat.gapKey) || json.satellites[idx];
            if (!aiSat) return baseSat;
            const takeaways = Array.isArray(aiSat.keyTakeaways)
              ? aiSat.keyTakeaways.map((t) => String(t || '').trim()).filter(Boolean).slice(0, 4)
              : baseSat.keyTakeaways;
            return {
              ...baseSat,
              name: String(aiSat.name || baseSat.name).trim().slice(0, 20),
              whyNeeded: String(aiSat.whyNeeded || baseSat.whyNeeded).trim().slice(0, 90),
              coreExplanation: String(aiSat.coreExplanation || baseSat.coreExplanation).trim().slice(0, 320),
              keyTakeaways: takeaways.length ? takeaways : baseSat.keyTakeaways,
            };
          });
        }
      } catch {
        // 模型失败时平滑使用检索兜底内容
      }
    }

    session.knowledgeAssessment = knowledgeAssessment;
    session.satellites = synthesizedSatellites;
    session.stage = 'satellites';

    return {
      sessionId: session.sessionId,
      stage: session.stage,
      knowledgeAssessment: session.knowledgeAssessment,
      satellites: session.satellites,
    };
  }

  // 在阶段 3 阅读页内完成扫码登录后，重新以用户知乎账号拉取完整正文
  async function reloadSessionArticle({ sessionId } = {}) {
    const session = resolveOwnedSession(sessionId);
    if (!session) {
      throw Object.assign(new Error('拓星会话已过期或不存在。'), { status: 404 });
    }
    const reloaded = await readerService.loadPost(session.targetPost);
    session.loaded = reloaded;
    return {
      sessionId: session.sessionId,
      viewer: reloaded.viewer,
      fullContentLoaded: reloaded.fullContentLoaded,
      requiresLogin: reloaded.requiresLogin,
      article: reloaded.article,
    };
  }

  // 阶段 4：星球开拓 -> 正式写入数据库并点亮三维星图中的对应星球
  async function completeSession({ sessionId } = {}) {
    const session = resolveOwnedSession(sessionId);
    if (!session) {
      throw Object.assign(new Error('拓星会话已过期或不存在，请重新开启。'), { status: 404 });
    }
    if (session.completedResult) {
      return session.completedResult;
    }

    if (session.sourceMode === 'frontier') {
      const committed = await frontierAgent.commitExplorationFromPioneer({
        ...session.frontierMeta,
        preDistilled: {
          subMapName: `${session.frontierMeta?.topicTitle || session.planetPreview.domain} · 开拓星图`,
          domain: session.planetPreview.domain,
          knowledgePoint: session.planetPreview.knowledgePoint,
          summary: session.planetPreview.summary,
        },
      });
      session.stage = 'completed';
      session.completedResult = {
        ok: true,
        sourceMode: 'frontier',
        subMap: committed.subMap,
        litPlanet: committed.seedPlanet,
        starMap: committed.starMap,
      };
      return session.completedResult;
    }

    // sourceMode === 'warp'
    const { originPlanet, loaded } = session;
    if (originPlanet?.id) {
      const sm = await starMapStore.read();
      const originNode = sm.planets.find((p) => p.id === originPlanet.id);
      const originSubMap = (sm.subMaps || []).find((m) => m.id === originNode?.subMapId);
      if (originSubMap?.mode === 'exploration') {
        loaded.userDbRecord.targetSubMapId = originSubMap.id;
        loaded.userDbRecord.originPlanetId = originPlanet.id;
      } else if (originNode?.id) {
        loaded.userDbRecord.originPlanetId = originNode.id;
      }
    }

    await userDb.upsertRecords([loaded.userDbRecord], {
      accountNickname: loaded.viewer.nickname || null,
    });

    let pipelineResult = null;
    if (onWarpPipelineTrigger) {
      pipelineResult = await onWarpPipelineTrigger({
        originPlanet,
        article: loaded.article,
        record: loaded.userDbRecord,
      });
    }

    const latestMap = await starMapStore.read();
    const litPlanet =
      pipelineResult?.createdPlanets?.[0] ||
      latestMap.planets.find((p) => (p.sources || []).some((s) => s.key === loaded.article.key)) ||
      null;

    session.stage = 'completed';
    session.completedResult = {
      ok: true,
      sourceMode: 'warp',
      litPlanet,
      createdPlanets: pipelineResult?.createdPlanets || (litPlanet ? [litPlanet] : []),
      starMap: latestMap,
    };
    return session.completedResult;
  }

  function clearSessions() {
    sessions.clear();
  }

  return {
    startSession,
    submitSurvey,
    reloadSessionArticle,
    completeSession,
    clearSessions,
    getRawSession: (id, expectedAccountKey) => resolveOwnedSession(id, expectedAccountKey),
    getSession: (id) => {
      const s = resolveOwnedSession(id);
      return s ? serializeSession(s) : null;
    },
  };
}
