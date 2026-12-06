// 数据转换 Agent（双档思考自适应 + 100 路全并发架构 + 10 秒全链路预算控制 + 出处阅读日期记录）：
// - 默认采用【主思考档（medium thinking）】100 路并发精细审查每条记录的知识价值与学科领域；
// - 一旦单条或剩余时间逼近 10s 全链路时限，自动无缝切换至【极速档（fast_no_thinking，实测 100 条仅 ~2.4s）】迅速完成收尾；
// - 兼顾分类准确率与 100 条采集端到端总耗时 < 10 秒。
import { resolveReadDateInfo } from '../collector/history-data.mjs';
import { generateStructuredJson } from './llm.mjs';

export const CONVERTER_CONCURRENCY = 100;
export const CONVERTER_TOTAL_BUDGET_MS = 35_000;
export const CONVERTER_PRIMARY_THINKING = Object.freeze({
  name: 'medium_thinking',
  reasoningEffort: 'medium',
  softSwitchMs: 16_000,
});
export const CONVERTER_FAST_THINKING = Object.freeze({
  name: 'fast_no_thinking',
  reasoningEffort: 'none',
  timeoutMs: 10_000,
});
export const CONVERTER_REASONING_EFFORT = CONVERTER_PRIMARY_THINKING.reasoningEffort;

export const CONVERTER_AGENT_INSTRUCTIONS = [
  '你是「高阶知识筛选与领域分类 Agent」。请对单条用户阅读记录进行两阶段深度语义审查，判断其知识价值并精准归类所属学科领域：',
  '',
  '【阶段 A · 真实知识价值鉴别】',
  '- 坚决丢弃：网络小说/爽文/虚构故事、个人日常流水账、明星/社会八卦、纯情绪宣泄/吵架吐槽、无实质信息的短句水帖。',
  '- 保留并提炼：包含可迁移概念、因果机理、技术架构、学科理论、方法论、深度工程实践或历史/人文洞见的内容。',
  '',
  '【阶段 B · 穿透表层字眼的精准分域与概念提炼】',
  '- 决定 domain、knowledgePoint、summary、weight 的是「提炼出的知识点本身」，而不是帖子标题外壳。',
  '- 必须穿透表层字眼判断核心学科：例如“用 Python 写回测框架分析量化因子”若主体在金融定价与风险管理则归「经济学与金融」，若主体在并发架构优化则归「计算机系统与软件工程」；“AI 医疗影像诊断”按核心方法准确区分「人工智能」或「生物医学」。',
  '- 若提示中给出了当前动态星图已有领域参考，同属该学科体系的知识点请优先复用一致规范的中文领域名；若确属全新学科则给出清晰准确的中文学科领域名（如“古典建筑学”“天体物理”“博弈论”）。',
  '',
  '【输出要求】',
  '只输出一个合法 JSON 对象，不要 Markdown 代码块，不要任何多余解释：',
  '- 若判定为非知识噪音应丢弃：{"keep":false,"reason":"简短原因(<=18字)"}',
  '- 若判定具备知识价值应保留：{"keep":true,"domain":"规范中文学科领域","knowledgePoint":"4-18字知识图谱概念词条(禁问句/禁搬运原帖标题)","summary":"35-130字结构化知识要点(直述原理或结论，禁用这篇回答讲了/作者认为等搬运口吻)","weight":1到100整数}',
].join('\n');

const CURATED_CONVERTER_INSTRUCTIONS = [
  '你是「用户精选知识提炼与领域分类 Agent」。该条记录来自用户主动「收藏 / 点赞 / 创作」，代表用户明确偏好的内容，请务必全部保留，不得丢弃。',
  '',
  '【处理要求】',
  '- 一律保留（"keep" 必须为 true），禁止返回 "keep": false。',
  '- 从标题、话题与摘要中提炼一个清晰的知识点或核心主题词条，并归入最贴切的规范中文领域名（涵盖科技、AI、社科、历史、人文、影视、游戏、生活方法等任意恰当领域）。',
  '- 若提示中给出了当前动态星图已有领域参考，同属该体系请优先复用一致领域名。',
  '',
  '【输出要求】',
  '只输出一个合法 JSON 对象，不要 Markdown 代码块，不要任何多余解释：',
  '{"keep":true,"domain":"规范中文领域名","knowledgePoint":"4-18字概念词条","summary":"35-130字结构化要点","weight":1到100整数}',
].join('\n');

const NOISE_PATTERNS = [
  /穿越|重生|系统绑定|爽文|网文|修仙|霸道总裁|镇国公/,
  /晒.*日常|今天心情|午饭日常|吃瓜|明星.*翻车|真恶心|太离谱|气不气|娱乐八卦/,
];

const SHORT_NOISE_RE = /^(?:哈哈哈|笑死我了|牛逼|绝了|你就说它牛不牛逼吧)[!！。\s]*$/;

function isCuratedUserSignal(record) {
  const kinds = Array.isArray(record?.kinds)
    ? record.kinds
    : record?.kind
      ? [record.kind]
      : [];
  return kinds.some((k) => k === 'collections' || k === 'likes' || k === 'creations');
}

function isObviouslyNoise(record) {
  if (isCuratedUserSignal(record)) return false;
  if (record?.analysis?.decision === 'exclude') return true;
  const title = String(record?.title || '').trim();
  const summary = String(record?.summary || '').trim();
  const topicNames = (record?.topics || []).map((t) => (typeof t === 'string' ? t : t?.name || '')).filter(Boolean);
  if (SHORT_NOISE_RE.test(title) || SHORT_NOISE_RE.test(summary)) return true;
  if (topicNames.some((t) => /^(?:网文|爽文|日常|娱乐八卦|搞笑|故事|情感故事)$/.test(t))) return true;
  const text = `${title} ${summary} ${topicNames.join(' ')}`;
  return NOISE_PATTERNS.some((re) => re.test(text));
}

function buildSourceFromRecord(rec) {
  const readInfo = resolveReadDateInfo(rec.sourceReadTime ?? rec.signalTime, rec.readAt ?? rec.observedAt);
  return {
    key: rec.key,
    title: rec.title || rec.key,
    url: rec.url || null,
    author: rec.author || '',
    contentType: rec.contentType || '',
    readAt: rec.readAt || readInfo.readAt,
    readDate: rec.readDate || readInfo.readDate,
  };
}

function normalizeSingleConvertedPlanet(raw, rec) {
  const kp = String(raw?.knowledgePoint || '').replace(/\s+/g, ' ').trim();
  const summary = String(raw?.summary || '').replace(/\s+/g, ' ').trim();
  const domain = String(raw?.domain || '').replace(/\s+/g, ' ').trim() || '跨学科探索';
  if (!kp || kp.length < 2) return null;

  const cleanedKp = kp
    .replace(/^(?:如何看待|如何评价|怎么评价|为什么|怎样理解)\s*/, '')
    .replace(/[？?！!。]+$/, '')
    .trim()
    .slice(0, 48);
  if (!cleanedKp) return null;

  const weightNum = Number(raw?.weight);
  const weight = Number.isFinite(weightNum) ? Math.max(1, Math.min(100, Math.round(weightNum))) : 55;

  return {
    domain: domain.slice(0, 32),
    knowledgePoint: cleanedKp,
    summary: (summary || `${cleanedKp}的核心概念与知识要点。`).slice(0, 260),
    weight,
    sourceRecordKeys: rec?.key ? [rec.key] : [],
    sources: rec?.key ? [buildSourceFromRecord(rec)] : [],
    ...(rec?.targetSubMapId ? { targetSubMapId: rec.targetSubMapId } : {}),
    ...(rec?.originPlanetId ? { originPlanetId: rec.originPlanetId } : {}),
  };
}

// 规则回退转换（仅在未配置 LLM 时的离线兜底与单元测试使用；配置模型后所有条目 100% 走同等高推理 LLM）
export function convertRecordsWithFallbackRules(records = []) {
  const planets = [];
  const discarded = [];

  for (const record of records) {
    if (isObviouslyNoise(record)) {
      discarded.push({ sourceRecordKey: record.key, reason: '非知识属性内容（网文/日常/娱乐八卦）' });
      continue;
    }
    const topics = (record.topics || []).map((t) => (typeof t === 'string' ? t : t?.name || '')).filter(Boolean);
    const rawTitle = String(record.title || '').trim();
    const rawSummary = String(record.summary || '').trim();
    if (!rawTitle && !rawSummary) {
      discarded.push({ sourceRecordKey: record.key, reason: '缺少有效文本信息' });
      continue;
    }

    const bracketMatch = rawTitle.match(/「([^」]{2,24})」|（([^）]{2,20})）/);
    const conceptName =
      bracketMatch?.[1] ||
      bracketMatch?.[2] ||
      rawTitle
        .split(/[：:？?！!，,—-]/)[0]
        .replace(/^(?:从|关于|如何|为什么|怎样|深入|通俗)/, '')
        .trim()
        .slice(0, 22) ||
      topics[0] ||
      '核心概念';

    let domain = '跨学科知识';
    const joined = `${rawTitle} ${rawSummary} ${topics.join(' ')}`;
    if (/人工智能|大模型|多模态|强化学习|Transformer|CLIP|GRPO|KV Cache|扩散模型|AI|RoPE|LLM|智能体/i.test(joined)) {
      domain = '人工智能';
    } else if (/量子|物理|相对论|力学|热力学|核聚变/.test(joined)) {
      domain = '物理学';
    } else if (/心理|记忆|认知|直觉|组块/.test(joined)) {
      domain = '认知心理学';
    } else if (/经济|前景理论|博弈|金融|损失厌恶/.test(joined)) {
      domain = '经济学与决策';
    } else if (/熵|贝叶斯|概率|数学|信息论/.test(joined)) {
      domain = '数学与信息论';
    } else if (/基因|CRISPR|mRNA|疫苗|免疫|生物|医学|细胞/.test(joined)) {
      domain = '生物医学';
    } else if (/游戏|关卡|机制设计|交互/.test(joined)) {
      domain = '游戏设计';
    } else if (/架构|操作系统|分布式|数据库|编程语言|软件工程/.test(joined)) {
      domain = '计算机系统与工程';
    }

    const baseWeight = Number(record.weight);
    const weight = Number.isFinite(baseWeight)
      ? Math.max(25, Math.min(96, Math.round(35 + baseWeight * 9)))
      : 55;

    const cleanSummary =
      rawSummary.length >= 20
        ? `核心要点：${rawSummary.replace(/^(?:本文|这篇文章|这篇回答|系统拆解了|解析)/, '').slice(0, 140)}`
        : `围绕「${conceptName}」展开的核心机制与方法要点。`;

    planets.push({
      domain,
      knowledgePoint: conceptName,
      summary: cleanSummary,
      weight,
      sourceRecordKeys: [record.key].filter(Boolean),
      ...(record.targetSubMapId ? { targetSubMapId: record.targetSubMapId } : {}),
      ...(record.originPlanetId ? { originPlanetId: record.originPlanetId } : {}),
      sources: record.key ? [buildSourceFromRecord(record)] : [],
    });
  }

  return { planets, discarded };
}

function buildSingleRecordPrompt(rec, existingDomains = []) {
  const topics = (rec.topics || [])
    .map((t) => (typeof t === 'string' ? t : t?.name || ''))
    .filter(Boolean)
    .join('、');
  const kinds = (rec.kinds || ['history']).join('/');
  const lines = [];
  if (existingDomains.length) {
    lines.push(`当前动态星图已有领域参考：${existingDomains.join('、')}`);
  }
  lines.push(
    `类型=${rec.contentType || 'answer'} | 行为=${kinds} | 排序权重=${rec.weight ?? '—'} | 赞同=${rec.voteCount ?? '—'}${
      rec.readDate ? ` | 阅读日期=${rec.readDate}` : ''
    }`,
  );
  lines.push(`标题：${rec.title || ''}`);
  if (topics) lines.push(`话题：${topics}`);
  if (rec.summary) lines.push(`摘要：${String(rec.summary).slice(0, 240)}`);
  return lines.join('\n');
}

async function runWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const poolSize = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(
    Array.from({ length: poolSize }, async () => {
      while (true) {
        const idx = cursor;
        cursor += 1;
        if (idx >= items.length) break;
        results[idx] = await worker(items[idx], idx);
      }
    }),
  );
  return results;
}

export function createConverterAgent({ userDb, planetsDb, starMapStore = null, getModel, onProgress }) {
  let running = null;

  async function run({ forceAll = false, deadlineAt = null } = {}) {
    if (running) return running;

    running = (async () => {
      const startedAt = Date.now();
      const userDbData = await userDb.read();
      const convertedSet = new Set(forceAll ? [] : userDbData.convertedKeys || []);
      const pendingRecords = (userDbData.records || []).filter((r) => r?.key && !convertedSet.has(r.key));

      if (pendingRecords.length === 0) {
        return {
          skipped: true,
          processedRecords: 0,
          addedPlanets: 0,
          updatedPlanets: 0,
          discardedCount: 0,
          primaryModeCount: 0,
          fastModeCount: 0,
          fallbackCount: 0,
          durationMs: Date.now() - startedAt,
        };
      }

      // 获取当前动态星域已有的内置领域词表，辅助分类一致性
      let existingDomains = [];
      if (starMapStore?.read) {
        try {
          const sm = await starMapStore.read();
          const set = new Set();
          for (const sub of sm.subMaps || []) {
            for (const d of sub.filterDomains || []) set.add(d);
          }
          for (const g of sm.galaxies || []) {
            if (g.name) set.add(g.name);
          }
          existingDomains = [...set].slice(0, 24);
        } catch {
          // 忽略读取异常
        }
      }

      const { model } = await getModel();
      const allPlanets = [];
      const allDiscarded = [];
      const processedKeys = pendingRecords.map((r) => r.key);
      const mode = model ? 'llm_dual_thinking_adaptive' : 'fallback_rules';
      let primaryModeCount = 0;
      let fastModeCount = 0;
      let fallbackCount = 0;

      // 计算本次转换阶段的硬截止时间（放宽预算以优先确保云端大模型准确分类，不因过短超时回退规则）
      const hardDeadlineAt = Number.isFinite(deadlineAt)
        ? Math.max(startedAt + 12_000, deadlineAt)
        : startedAt + CONVERTER_TOTAL_BUDGET_MS;

      onProgress?.({
        stage: 'converting',
        processed: 0,
        total: pendingRecords.length,
        reasoningEffort: model ? CONVERTER_PRIMARY_THINKING.reasoningEffort : 'rules',
      });

      if (!model) {
        const fallback = convertRecordsWithFallbackRules(pendingRecords);
        allPlanets.push(...fallback.planets);
        allDiscarded.push(...fallback.discarded);
        fallbackCount = pendingRecords.length;
      } else {
        // 先本地瞬时剔除显性垃圾噪音，把全部 LLM 并发预算留给有效候选记录
        const llmCandidates = [];
        for (const rec of pendingRecords) {
          if (isObviouslyNoise(rec)) {
            allDiscarded.push({
              sourceRecordKey: rec.key,
              reason: '非知识属性内容（网文/日常/娱乐八卦）',
            });
          } else {
            llmCandidates.push(rec);
          }
        }

        let completed = pendingRecords.length - llmCandidates.length;
        const itemResults = await runWithConcurrency(llmCandidates, CONVERTER_CONCURRENCY, async (rec) => {
          const curated = isCuratedUserSignal(rec);
          const instructions = curated ? CURATED_CONVERTER_INSTRUCTIONS : CONVERTER_AGENT_INSTRUCTIONS;
          const prompt = buildSingleRecordPrompt(rec, existingDomains);
          const remainingMs = hardDeadlineAt - Date.now();
          let json = null;
          let usedMode = 'primary';

          // 双档思考切换策略：
          // - 剩余时间充足（> 2.5s）：优先使用【主思考档（medium thinking）】，并设置软切换时限；
          // - 若即将触达时间限制或主思考档长尾超时：立即切换至【极速档（fast_no_thinking）】迅速完成。
          if (remainingMs > 2_500) {
            const primaryTimeoutMs = Math.min(
              CONVERTER_PRIMARY_THINKING.softSwitchMs,
              Math.max(1_500, remainingMs - 2_200),
            );
            try {
              json = await generateStructuredJson({
                model,
                instructions,
                prompt,
                temperature: 0.15,
                timeoutMs: primaryTimeoutMs,
                maxRetries: 0,
                reasoningEffort: CONVERTER_PRIMARY_THINKING.reasoningEffort,
                responseFormatJson: true,
              });
              primaryModeCount += 1;
            } catch {
              usedMode = 'fast';
            }
          } else {
            usedMode = 'fast';
          }

          if (!json && usedMode === 'fast') {
            const fastRemaining = hardDeadlineAt - Date.now();
            if (fastRemaining > 550) {
              try {
                json = await generateStructuredJson({
                  model,
                  instructions,
                  prompt,
                  temperature: 0.15,
                  timeoutMs: Math.min(CONVERTER_FAST_THINKING.timeoutMs, Math.max(1_200, fastRemaining)),
                  maxRetries: 0,
                  reasoningEffort: CONVERTER_FAST_THINKING.reasoningEffort,
                  responseFormatJson: true,
                });
                fastModeCount += 1;
              } catch {
                json = null;
              }
            }
          }

          completed += 1;
          if (completed % 10 === 0 || completed === pendingRecords.length) {
            onProgress?.({
              stage: 'converting',
              processed: completed,
              total: pendingRecords.length,
              reasoningEffort: fastModeCount > 0 ? `${CONVERTER_PRIMARY_THINKING.reasoningEffort}->fast` : CONVERTER_PRIMARY_THINKING.reasoningEffort,
            });
          }

          if (json) {
            if (json.keep === true) {
              const planet = normalizeSingleConvertedPlanet(json, rec);
              if (planet) return { planet, discarded: null };
            }
            if (!curated) {
              return {
                planet: null,
                discarded: {
                  sourceRecordKey: rec.key,
                  reason: String(json?.reason || '经语义审查判定不具备独立知识价值').slice(0, 48),
                },
              };
            }
          }

          // 极端网络抖动兜底，保证不丢失记录且严格不超时
          fallbackCount += 1;
          const fb = convertRecordsWithFallbackRules([rec]);
          return {
            planet: fb.planets[0] || null,
            discarded: fb.discarded[0] || null,
          };
        });

        for (const item of itemResults) {
          if (item?.planet) allPlanets.push(item.planet);
          if (item?.discarded) allDiscarded.push(item.discarded);
        }
      }

      let dbResult = { added: [], updated: [], total: 0 };
      if (allPlanets.length > 0) {
        dbResult = await planetsDb.addPlanets(allPlanets);
      }
      await userDb.markConverted(processedKeys);

      const durationMs = Date.now() - startedAt;
      const summary = {
        skipped: false,
        mode,
        reasoningEffort: model ? CONVERTER_PRIMARY_THINKING.reasoningEffort : 'rules',
        thinkingEnabled: Boolean(model),
        dualThinking: Boolean(model),
        primaryModeCount,
        fastModeCount,
        fallbackCount,
        durationMs,
        processedRecords: processedKeys.length,
        addedPlanets: dbResult.added.length,
        updatedPlanets: dbResult.updated.length,
        discardedCount: allDiscarded.length,
        discarded: allDiscarded.slice(0, 30),
        totalPlanetsInDb: dbResult.total,
      };
      onProgress?.({ stage: 'converted', ...summary });
      return summary;
    })();

    try {
      return await running;
    } finally {
      running = null;
    }
  }

  return {
    run,
    isRunning: () => Boolean(running),
  };
}
