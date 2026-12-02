// 统一应用内核与 HTTP/SSE 服务端：
// 将 数据采集 -> 用户数据库 -> [画像 Agent + 数据转换 Agent] -> 星球数据库（实时监听）-> 星图写入 Agent -> 3D 星图前端 完整串联。
import { createServer } from 'node:http';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createConverterAgent } from './agents/converter-agent.mjs';
import {
  createLlmConfigStore,
  createModelClient,
  extractJsonObject,
  formatSafeLlmErrorMessage,
  generateChatText,
  normalizeBaseURL,
} from './agents/llm.mjs';
import { createProfileAgent } from './agents/profile-agent.mjs';
import { createStarWriterAgent } from './agents/star-writer-agent.mjs';
import { lintStory } from './agents/story-style.mjs';
import { createZhihuOAuthService } from './auth/zhihu-oauth.mjs';
import { createCollectorService } from './collector/collector.mjs';
import { createPlanetExplorationModule } from './exploration/index.mjs';
import { createAccountDatabaseManager } from './db/account-manager.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
});

async function readJsonBody(req, maxBytes = 1_000_000) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) throw Object.assign(new Error('请求体过大。'), { status: 413 });
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw Object.assign(new Error('请求体不是合法的 JSON。'), { status: 400 });
  }
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

export async function createStarAtlasApp({
  dataDir = path.join(PROJECT_ROOT, 'data'),
  secretsDir = path.join(PROJECT_ROOT, '.data'),
  webDir = path.join(PROJECT_ROOT, 'web'),
  browserChannel = process.env.COLLECTOR_BROWSER || 'auto',
  getModelOverride = null,
  gatewayFactory = null,
  searchToolOverride = null,
  wikiFetchImpl = fetch,
  enableWikiFallback = true,
  autoWatch = true,
} = {}) {
  const accountManager = createAccountDatabaseManager({ dataDir });
  await accountManager.initialize();
  const { userDb, planetsDb, starMapStore, profileStore } = accountManager;
  const llmConfigStore = createLlmConfigStore(secretsDir);
  await llmConfigStore.initialize();
  const storyCacheDir = path.join(dataDir, 'story-cache');
  const storyCacheKey = () => accountManager.getActiveAccount()?.key || 'guest';
  const storyCachePath = () => path.join(storyCacheDir, `${storyCacheKey()}.json`);
  async function readStoryCache() {
    try {
      return JSON.parse(await readFile(storyCachePath(), 'utf8'));
    } catch {
      return null;
    }
  }
  async function saveStoryCache(payload) {
    await mkdir(storyCacheDir, { recursive: true });
    await writeFile(storyCachePath(), JSON.stringify({ ...payload, cachedAt: new Date().toISOString() }, null, 2), 'utf8');
  }
  function buildStoryBehaviorBrief(userData, profile) {
    const records = Array.isArray(userData?.records) ? userData.records : [];
    const times = records
      .map((record) => record.readAt || record.observedAt || record.sourceReadTime)
      .map((value) => new Date(value))
      .filter((date) => !Number.isNaN(date.getTime()));
    const hours = new Array(24).fill(0);
    const days = new Set();
    for (const date of times) {
      hours[date.getHours()] += 1;
      days.add(date.toISOString().slice(0, 10));
    }
    const total = times.length || 1;
    const share = (indices) => Math.round(indices.reduce((sum, hour) => sum + hours[hour], 0) / total * 100);
    const topHours = hours.map((count, hour) => [hour, count]).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([hour]) => `${hour}:00`);
    const domains = (profile?.domains || []).slice(0, 4).map((item) => item.name).filter(Boolean);
    const topics = (profile?.topics || []).slice(0, 6);
    const shifts = (profile?.shifts || []).map((item) => item.summary || item.title || '').filter(Boolean).slice(0, 2);
    const parts = [];
    if (records.length) parts.push(`共 ${records.length} 条阅读记录，分布在 ${days.size} 天`);
    if (times.length) {
      parts.push(`夜间22-2点占 ${share([22, 23, 0, 1])}%，傍晚18-22点占 ${share([18, 19, 20, 21])}%，上午6-12点占 ${share([6, 7, 8, 9, 10, 11])}%`);
      parts.push(`最常出现的小时：${topHours.join('、')}`);
      parts.push(`平均每个活跃日 ${(records.length / Math.max(1, days.size)).toFixed(1)} 条`);
    }
    if (domains.length) parts.push(`常看的领域：${domains.join('、')}`);
    if (topics.length) parts.push(`高频主题：${topics.join('、')}`);
    if (profile?.summary) parts.push(`已有画像摘要：${String(profile.summary).slice(0, 260)}`);
    if (shifts.length) parts.push(`兴趣变化：${shifts.join('；')}`);
    if (parts.length < 2) parts.push('记录较少，不要编造具体作息，用通用但克制的细节');
    return parts.join('；');
  }

  const zhihuOAuth = createZhihuOAuthService();

  function ensureAuthenticatedAccount() {
    if (!accountManager.isAuthenticated()) {
      throw Object.assign(new Error('当前未登录账号，请先在数据工作台登录知乎账号后再访问个人知识星图。'), {
        status: 401,
        code: 'AUTH_REQUIRED',
      });
    }
  }

  // 为已有星球记录自动回填结构化出处（title / url / author / readDate），确保存量星球也能展示出处溯源与阅读日期
  async function syncBackfilledSources() {
    const [uData, pData, sMap] = await Promise.all([userDb.read(), planetsDb.read(), starMapStore.read()]);
    const recByKey = new Map((uData.records || []).map((r) => [r.key, r]));
    const updatedPlanets = await planetsDb.backfillSources(recByKey);
    const planetById = new Map((updatedPlanets.records || []).map((p) => [p.id, p]));
    let mapChanged = false;
    for (const sp of sMap.planets || []) {
      const dbRec = planetById.get(sp.planetDbId || sp.id);
      if (!dbRec?.sources?.length) continue;
      const missingSources = !Array.isArray(sp.sources) || sp.sources.length === 0;
      const missingReadDate =
        !missingSources &&
        sp.sources.some((s) => !s?.readDate) &&
        dbRec.sources.some((s) => Boolean(s?.readDate));
      if (missingSources || missingReadDate) {
        sp.sources = dbRec.sources;
        mapChanged = true;
      }
    }
    if (mapChanged) {
      await starMapStore.save(sMap);
    }
  }
  await syncBackfilledSources().catch(() => {});

  const sseClients = new Set();
  const MAX_CONCURRENT_CHATS_PER_ACCOUNT = 2;
  const activeChatStreams = new Set();
  const pipelineLog = [];

  function countActiveChats(accountKey) {
    let count = 0;
    for (const entry of activeChatStreams) {
      if (entry.accountKey === accountKey) count += 1;
    }
    return count;
  }

  function abortActiveChatStreams(accountKey = null) {
    for (const entry of [...activeChatStreams]) {
      if (accountKey && entry.accountKey !== accountKey) continue;
      try {
        if (!entry.controller.signal.aborted) {
          entry.controller.abort(new DOMException('会话状态已变更，伴读流已中止', 'AbortError'));
        }
      } catch {
        // ignore
      }
      if (entry.res && entry.res.headersSent && !entry.res.writableEnded) {
        try {
          entry.res.end();
        } catch {
          // ignore
        }
      }
      activeChatStreams.delete(entry);
    }
  }

  const pipelineState = {
    collection: { status: 'idle', stage: null, fetched: 0, lastStats: null, error: null },
    profile: { status: 'idle', lastUpdatedAt: null, error: null },
    converter: { status: 'idle', lastStats: null, error: null },
    starWriter: { status: 'watching', lastStats: null, error: null },
  };

  function pushLog(actor, message, detail = null) {
    const entry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      at: new Date().toISOString(),
      actor,
      message,
      detail,
    };
    pipelineLog.unshift(entry);
    if (pipelineLog.length > 40) pipelineLog.length = 40;
    broadcast('pipeline.log', entry);
  }

  function broadcast(event, data) {
    const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of sseClients) {
      try {
        res.write(frame);
      } catch {
        sseClients.delete(res);
      }
    }
  }

  const getModel = getModelOverride || (() => llmConfigStore.getModel());

  const profileAgent = createProfileAgent({ userDb, profileStore, getModel });

  const converterAgent = createConverterAgent({
    userDb,
    planetsDb,
    starMapStore,
    getModel,
    onProgress(info) {
      pipelineState.converter.status = info.stage === 'converted' ? 'idle' : 'running';
      broadcast('converter.progress', info);
    },
  });

  const starWriterAgent = createStarWriterAgent({
    planetsDb,
    starMapStore,
    getModel,
    onStarMapUpdated({ stats, newlyPlacedPlanets, starMap }) {
      pipelineState.starWriter.status = 'watching';
      pipelineState.starWriter.lastStats = stats;
      pipelineState.starWriter.error = null;
      pushLog(
        '星图写入 Agent',
        `已写入 ${stats.placedCount} 颗星球（新开星系 ${stats.newGalaxies} 个，新建连线 ${stats.addedLinks} 条）`,
        stats,
      );
      broadcast('starmap.updated', {
        stats,
        newlyPlacedIds: newlyPlacedPlanets.map((p) => p.id),
        starMap: {
          ...starMap,
          authenticated: accountManager.isAuthenticated(),
          activeAccount: accountManager.getActiveAccount(),
        },
      });
    },
  });

  starWriterAgent.events.on('error', (err) => {
    pipelineState.starWriter.status = 'error';
    pipelineState.starWriter.error = err?.message || '星图写入失败';
    pushLog('星图写入 Agent', `写入失败：${pipelineState.starWriter.error}`);
    broadcast('pipeline.error', { actor: 'starWriter', message: pipelineState.starWriter.error });
  });

  planetsDb.events.on('change', ({ reason, data }) => {
    if (reason === 'planets_added' || reason === 'external_file_change' || reason === 'planets_reset_pending') {
      pipelineState.starWriter.status = 'running';
      broadcast('planets.changed', {
        reason,
        total: data.records.length,
        pending: data.records.filter((r) => r.status !== 'placed').length,
      });
    }
  });

  async function runPostCollectionPipeline({ syncStats }) {
    const pipelineStartedAt = Number.isFinite(syncStats?.startedAt)
      ? syncStats.startedAt
      : Date.now() - (syncStats?.fetchDurationMs || syncStats?.durationMs || 0);
    const totalBudgetMs = Number.isFinite(syncStats?.budgetMs) ? syncStats.budgetMs : 10_000;
    const hardDeadlineAt = pipelineStartedAt + Math.max(4_000, totalBudgetMs - 450);
    const converterDeadlineAt = hardDeadlineAt - 1_750;

    pipelineState.collection.status = 'idle';
    pipelineState.collection.lastStats = syncStats;
    pipelineState.collection.error = null;
    pushLog(
      '数据采集',
      `抓取完成（${syncStats.mode === 'initial' ? '初次采集' : '增量同步'}，共 ${syncStats.fetchedCount} 条，抓取耗时 ${(
        (syncStats.fetchDurationMs ?? syncStats.durationMs) / 1000
      ).toFixed(2)}s），正在进行双档思考分类与星图构建...`,
      syncStats,
    );
    broadcast('collection.completed', syncStats);

    // 记录同步前的已有领域星系与星球，用于同步后检测是否出现全新领域以触发「开拓」提示
    const beforeMap = await starMapStore.read();
    const existingGalaxiesBeforeSync = (beforeMap.galaxies || []).map((g) => ({
      id: g.id,
      name: g.name,
      aliases: [...(g.aliases || [])],
    }));
    const beforePlanetIds = new Set((beforeMap.planets || []).map((p) => p.id));

    // 画像 Agent 与双档数据转换 Agent 并行触发；若画像尚未完成但已接近 10s 预算，则转后台完成并通过 SSE 推送，绝不拖慢主链路
    const profileTask = (async () => {
      pipelineState.profile.status = 'running';
      pipelineState.profile.error = null;
      broadcast('pipeline.state', pipelineState);
      pushLog('画像 Agent', '开始读取用户数据库并生成知识与偏好画像...');
      try {
        const res = await profileAgent.run({ force: true });
        pipelineState.profile.status = 'idle';
        pipelineState.profile.lastUpdatedAt = res.profile?.generatedAt || new Date().toISOString();
        pushLog('画像 Agent', `用户画像已更新（覆盖 ${res.profile?.coverage?.records ?? 0} 条记录）`);
        broadcast('profile.updated', res.profile);
        return res;
      } catch (err) {
        pipelineState.profile.status = 'error';
        pipelineState.profile.error = err?.message || '画像更新失败';
        pushLog('画像 Agent', `更新失败（已保留旧画像）：${pipelineState.profile.error}`);
        broadcast('pipeline.error', { actor: 'profile', message: pipelineState.profile.error });
        return null;
      }
    })();

    const convertStartedAt = Date.now();
    starWriterAgent.setPipelineDeadline?.(hardDeadlineAt);
    const converterTask = (async () => {
      pipelineState.converter.status = 'running';
      pipelineState.converter.error = null;
      broadcast('pipeline.state', pipelineState);
      pushLog('数据转换 Agent', '启动双档思考并行审查（主思考档 + 时限自适应极速档）...');
      try {
        const res = await converterAgent.run({ deadlineAt: converterDeadlineAt });
        pipelineState.converter.status = 'idle';
        pipelineState.converter.lastStats = res;
        if (!res.skipped) {
          const modeNote =
            res.fastModeCount > 0
              ? `（主思考 ${res.primaryModeCount} 条 + 极速收尾 ${res.fastModeCount} 条）`
              : res.primaryModeCount > 0
                ? `（主思考 ${res.primaryModeCount} 条）`
                : '';
          pushLog(
            '数据转换 Agent',
            `处理 ${res.processedRecords} 条记录${modeNote}：提炼 ${res.addedPlanets} 颗新星球（合并 ${res.updatedPlanets} 颗，过滤 ${res.discardedCount} 条，耗时 ${(
              res.durationMs / 1000
            ).toFixed(2)}s）`,
            res,
          );
        } else {
          pushLog('数据转换 Agent', '没有待转换的新增用户记录');
        }
        broadcast('converter.completed', res);
        return res;
      } catch (err) {
        pipelineState.converter.status = 'error';
        pipelineState.converter.error = err?.message || '数据转换失败';
        pushLog('数据转换 Agent', `转换失败：${pipelineState.converter.error}`);
        broadcast('pipeline.error', { actor: 'converter', message: pipelineState.converter.error });
        return null;
      }
    })();

    const convertRes = await converterTask;
    const convertDurationMs = convertRes?.durationMs ?? Date.now() - convertStartedAt;

    // 紧接并行运行星图写入 Agent（受剩余总预算约束）
    const writeStartedAt = Date.now();
    try {
      await starWriterAgent.processPending({ deadlineAt: hardDeadlineAt });
    } finally {
      starWriterAgent.setPipelineDeadline?.(null);
    }
    const writeDurationMs = Date.now() - writeStartedAt;

    // 若剩余时间充裕则等待画像完成，否则允许画像在后台继续完成并由 SSE 刷新
    const profileWaitMs = Math.max(0, hardDeadlineAt - Date.now());
    if (profileWaitMs > 200) {
      await Promise.race([profileTask, new Promise((resolve) => setTimeout(resolve, profileWaitMs))]);
    }

    // 检测本次同步是否出现了不属于既有领域的全新内容，若出现则自动生成「开拓」探索建议并推送前端
    const [afterMap, latestUserDb] = await Promise.all([starMapStore.read(), userDb.read()]);
    const newlyCreatedPlanets = (afterMap.planets || []).filter((p) => !beforePlanetIds.has(p.id));
    const newSuggestions = exploration.recordNewDomainSuggestions({
      existingGalaxiesBeforeSync,
      newlyCreatedPlanets,
      userRecords: latestUserDb.records || [],
    });
    if (newSuggestions.length > 0) {
      pushLog(
        '星球探索·开拓',
        `同步中发现全新领域「${newSuggestions.map((s) => s.domain).join('、')}」，已推送开拓探索建议`,
      );
      broadcast('frontier.suggested', { suggestions: exploration.getFrontierSuggestions() });
    }

    // 汇总真实端到端总耗时（抓取 + 双档分类 + 星图写入），确保前端显示与实际体验完全一致
    const totalDurationMs = Date.now() - pipelineStartedAt;
    const finalStats = {
      ...syncStats,
      durationMs: totalDurationMs,
      fetchDurationMs: syncStats.fetchDurationMs ?? syncStats.durationMs,
      convertDurationMs,
      writeDurationMs,
      budgetMs: totalBudgetMs,
      withinBudget: totalDurationMs <= totalBudgetMs,
      thinkingStats: convertRes
        ? {
            primaryModeCount: convertRes.primaryModeCount || 0,
            fastModeCount: convertRes.fastModeCount || 0,
            fallbackCount: convertRes.fallbackCount || 0,
          }
        : null,
      completedAt: new Date().toISOString(),
    };
    pipelineState.collection.lastStats = finalStats;
    pushLog(
      '全链路完成',
      `端到端总耗时 ${(totalDurationMs / 1000).toFixed(2)}s（抓取 ${(
        (finalStats.fetchDurationMs || 0) / 1000
      ).toFixed(2)}s + 分类 ${(convertDurationMs / 1000).toFixed(2)}s + 落图 ${(writeDurationMs / 1000).toFixed(2)}s）`,
      finalStats,
    );

    broadcast('pipeline.state', pipelineState);
    // 数据同步完成后，在后台为该账号自动生成一版星史（需要已配置 AI API）
    llmConfigStore.getConfig()
      .then((cfg) => {
        if (!cfg.ready) return;
        const port = process.env.PORT || 3300;
        fetch(`http://127.0.0.1:${port}/api/story/generate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ auto: true }),
        }).catch(() => {});
      })
      .catch(() => {});
    return finalStats;
  }

  const collector = createCollectorService({
    userDb,
    dataDir,
    channel: browserChannel,
    gatewayFactory,
    getDetailCachePath: () => accountManager.getDetailCachePath(),
    async onAccountResolved(accountInfo) {
      await activateAccount(accountInfo);
    },
    onProgress(info) {
      pipelineState.collection.status = info.stage === 'completed' ? 'idle' : 'running';
      pipelineState.collection.stage = info.stage;
      pipelineState.collection.fetched = info.fetched;
      broadcast('collection.progress', info);
    },
    onLoginState(info) {
      if (info.state === 'logged_in') {
        pushLog('数据采集', `已检测到知乎登录成功（账号：${info.account?.nickname || '已认证'}），现在可以点击同步`);
        broadcast('collection.logged_in', info.account);
      } else if (info.state === 'logged_out') {
        broadcast('collection.logged_out', { at: new Date().toISOString() });
      }
    },
    onSyncComplete: async ({ syncStats }) => {
      // 返回真实端到端总耗时（抓取 + 双档分类 + 并行落图），供采集服务回写准确统计
      return runPostCollectionPipeline({ syncStats });
    },
  });

  async function activateAccount(accountInfo) {
    const res = await accountManager.switchAccount(accountInfo);
    if (res.switched) {
      abortActiveChatStreams(res.previousKey || null);
      exploration.resetSessionState?.();
      await syncBackfilledSources().catch(() => {});
      const latestMap = await starMapStore.read();
      pushLog(
        '账号空间',
        `已切换至「${res.account.nickname}」独立本地数据库（${res.account.key}）`,
      );
      broadcast('account.changed', {
        authenticated: true,
        activeAccount: res.account,
      });
      broadcast('starmap.updated', {
        stats: null,
        newlyPlacedIds: [],
        starMap: { ...latestMap, authenticated: true, activeAccount: res.account },
      });
      broadcast('profile.updated', await profileStore.read());
    }
    return res;
  }

  async function deactivateAccount(reason = 'logout') {
    const prev = await accountManager.clearActiveAccount();
    abortActiveChatStreams();
    exploration.resetSessionState?.();
    pipelineState.collection.lastStats = null;
    pipelineState.converter.lastStats = null;
    pipelineState.starWriter.lastStats = null;
    const emptyMap = await starMapStore.read();
    broadcast('account.changed', {
      authenticated: false,
      activeAccount: null,
      previousAccount: prev ? { key: prev.key, nickname: prev.nickname } : null,
      reason,
    });
    broadcast('starmap.updated', {
      stats: null,
      newlyPlacedIds: [],
      starMap: { ...emptyMap, authenticated: false, activeAccount: null },
    });
    broadcast('profile.updated', null);
    broadcast('frontier.suggested', { suggestions: [] });
    return prev;
  }

  // 「星球探索」功能模块（跃迁 warp + 开拓 frontier + 拓星 pioneer + 侧栏伴读 reader_chat）
  const exploration = createPlanetExplorationModule({
    starMapStore,
    planetsDb,
    userDb,
    profileStore,
    collector,
    getModel,
    getAccessSecret: () => llmConfigStore.getZhihuAccessSecretSync(),
    getActiveAccountKey: () => accountManager.getActiveAccount()?.key || null,
    searchToolOverride,
    wikiFetchImpl,
    enableWikiFallback,
    onFrontierSubMapCreated: async ({ subMap }) => {
      await starWriterAgent.processPending();
      const updated = await starMapStore.read();
      const mapPayload = {
        ...updated,
        authenticated: accountManager.isAuthenticated(),
        activeAccount: accountManager.getActiveAccount(),
      };
      pushLog('星球探索·开拓', `已开辟新迷雾星图「${subMap.name}」，第一颗种子星球已点亮`);
      broadcast('starmap.updated', { stats: null, newlyPlacedIds: [], starMap: mapPayload });
      broadcast('frontier.created', { subMap, starMap: mapPayload });
    },
    onWarpPipelineTrigger: async ({ originPlanet, article }) => {
      pushLog('星球探索·跃迁', `已将「${article.title}」写入用户数据库，立即启动新星球生成流程...`);
      broadcast('warp.pipeline_started', { title: article.title, key: article.key, originPlanetId: originPlanet?.id || null });

      const beforeIds = new Set((await starMapStore.read()).planets.map((p) => p.id));

      // 立刻运行画像更新 + 数据转换 -> 写入星球库 -> 星图写入 Agent 实时落图
      const profilePromise = profileAgent
        .run({ force: true })
        .then((res) => {
          if (res?.profile) broadcast('profile.updated', res.profile);
          return res;
        })
        .catch(() => null);

      const convertResult = await converterAgent.run();
      const writerResult = await starWriterAgent.processPending();
      await profilePromise;

      const afterMap = await starMapStore.read();
      const createdPlanets = afterMap.planets.filter((p) => !beforeIds.has(p.id));
      pushLog(
        '星球探索·跃迁',
        createdPlanets.length > 0
          ? `跃迁帖子已转化为 ${createdPlanets.length} 颗新星球：${createdPlanets.map((p) => p.knowledgePoint).join('、')}`
          : '跃迁帖子已完成转化并合并至已有相关知识星球',
      );
      broadcast('warp.planet_created', {
        articleTitle: article.title,
        articleKey: article.key,
        createdPlanets: createdPlanets.map((p) => ({
          id: p.id,
          domain: p.domain,
          branchName: p.branchName,
          knowledgePoint: p.knowledgePoint,
        })),
        starMap: {
          ...afterMap,
          authenticated: accountManager.isAuthenticated(),
          activeAccount: accountManager.getActiveAccount(),
        },
      });
      return { convertResult, writerResult, createdPlanets };
    },
  });

  if (autoWatch) {
    starWriterAgent.startWatching();
  }

  async function buildStatusPayload(req = null) {
    const [modelConfig, collectionState, starMap, planetsData, profile] = await Promise.all([
      llmConfigStore.getPublicConfig(),
      collector.getState(),
      starMapStore.read(),
      planetsDb.read(),
      profileStore.read(),
    ]);
    const oauthSess = req ? zhihuOAuth.getSession(req) : zhihuOAuth.getLatestSession();
    const authenticated = accountManager.isAuthenticated();
    const activeAccount = accountManager.getActiveAccount();
    return {
      ok: true,
      authenticated,
      activeAccount,
      accounts: accountManager.listAccounts(),
      model: modelConfig,
      oauth: {
        configured: zhihuOAuth.configured,
        redirectUri: zhihuOAuth.redirectUri,
        callbackBridge: zhihuOAuth.callbackOrigin,
        authenticated: Boolean(oauthSess),
        account: oauthSess ? { accountId: oauthSess.accountId, nickname: oauthSess.nickname } : null,
      },
      collection: collectionState,
      pipeline: pipelineState,
      logs: pipelineLog.slice(0, 20),
      counts: {
        userRecords: authenticated ? collectionState.totalRecords : 0,
        planetsDbTotal: authenticated ? planetsData.records.length : 0,
        planetsDbPending: authenticated ? planetsData.records.filter((r) => r.status !== 'placed').length : 0,
        starMapSubMaps: authenticated ? (starMap.subMaps || []).length : 0,
        starMapGalaxies: authenticated ? starMap.galaxies.length : 0,
        starMapPlanets: authenticated ? starMap.planets.length : 0,
        starMapLinks: authenticated ? starMap.links.length : 0,
        hasProfile: authenticated && Boolean(profile),
      },
      frontierSuggestions: authenticated ? exploration.getFrontierSuggestions() : [],
    };
  }

  async function serveStatic(reqPath, res) {
    const cleanPath = reqPath === '/' ? '/index.html' : reqPath;
    const normalized = path.normalize(cleanPath).replace(/^(\.\.[/\\])+/, '');
    const fullPath = path.resolve(webDir, `.${path.sep}${normalized}`);
    if (!fullPath.startsWith(path.resolve(webDir))) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    try {
      const info = await stat(fullPath);
      if (!info.isFile()) throw Object.assign(new Error('Not a file'), { code: 'ENOENT' });
      const content = await readFile(fullPath);
      const ext = path.extname(fullPath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=60',
      });
      res.end(content);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
    }
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const pathname = url.pathname;

    try {
      const origin = `http://${req.headers.host || '127.0.0.1:3300'}`;

      if (req.method === 'GET' && pathname === '/health') {
        return sendJson(res, 200, {
          ok: true,
          status: 'healthy',
          version: '1.0.0',
          uptimeSeconds: Math.round(process.uptime()),
        });
      }

      if (pathname === '/workbench' || pathname === '/workbench.html') {
        res.writeHead(302, { Location: '/' });
        res.end();
        return;
      }

      if (req.method === 'GET' && pathname === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
      }

      // ===== 知乎官方 OAuth 浏览器授权路由 =====
      if (req.method === 'GET' && pathname === '/auth/zhihu/status') {
        const sess = zhihuOAuth.getSession(req);
        return sendJson(res, 200, {
          configured: zhihuOAuth.configured,
          authenticated: Boolean(sess),
          account: sess ? { accountId: sess.accountId, nickname: sess.nickname } : null,
          redirectUri: zhihuOAuth.redirectUri,
          callbackBridge: zhihuOAuth.callbackOrigin,
          loginUrl: '/auth/zhihu/start',
        });
      }

      if (pathname === '/auth/zhihu/start' && ['GET', 'POST'].includes(req.method)) {
        const returnPath = '/';
        return zhihuOAuth.handleStart(req, res, origin, returnPath);
      }

      if (req.method === 'GET' && pathname === '/auth/zhihu/callback') {
        return await zhihuOAuth.handleCallback(req, res, url, origin, async (sess) => {
          await activateAccount({ id: sess.accountId, nickname: sess.nickname, provider: 'oauth' });
          pushLog('知乎 OAuth', `官方授权登录成功（${sess.nickname} / ${sess.accountId}）`);
          broadcast('oauth.authenticated', { accountId: sess.accountId, nickname: sess.nickname });
        });
      }

      if (req.method === 'GET' && pathname === '/auth/zhihu/finish') {
        return await zhihuOAuth.handleFinish(req, res, url, async (sess) => {
          await activateAccount({ id: sess.accountId, nickname: sess.nickname, provider: 'oauth' });
          pushLog('知乎 OAuth', `官方授权登录成功（${sess.nickname} / ${sess.accountId}）`);
          broadcast('oauth.authenticated', { accountId: sess.accountId, nickname: sess.nickname });
        });
      }

      if (req.method === 'POST' && pathname === '/auth/zhihu/logout') {
        const cur = accountManager.getActiveAccount();
        if (cur?.provider === 'oauth' || !collector.getGateway()?.active) {
          await deactivateAccount('oauth_logout');
        }
        pushLog('知乎 OAuth', '已退出官方授权登录会话');
        return zhihuOAuth.handleLogout(req, res);
      }

      if (req.method === 'GET' && pathname === '/api/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        res.write(`event: connected\ndata: ${JSON.stringify({ at: new Date().toISOString() })}\n\n`);
        sseClients.add(res);
        req.on('close', () => sseClients.delete(res));
        return;
      }

      if (req.method === 'GET' && pathname === '/api/status') {
        return sendJson(res, 200, await buildStatusPayload(req));
      }

      if (req.method === 'GET' && pathname === '/api/settings') {
        return sendJson(res, 200, await llmConfigStore.getPublicConfig());
      }

      if (req.method === 'POST' && pathname === '/api/settings') {
        const body = await readJsonBody(req);
        const saved = await llmConfigStore.saveConfig(body);
        pushLog('系统设置', `已统一更新全站 API 与模型配置（${saved.modelName || '未指定模型'}）`);
        return sendJson(res, 200, saved);
      }

      if (req.method === 'POST' && pathname === '/api/settings/test') {
        const body = await readJsonBody(req);
        const savedCfg = await llmConfigStore.getConfig();
        const testBaseURL = normalizeBaseURL(body?.baseURL || savedCfg.baseURL || '');
        const testModelName = String(body?.modelName || savedCfg.modelName || '').trim();
        const testApiKey = String(body?.apiKey || savedCfg.apiKey || '').trim();
        if (!testBaseURL || !testModelName) {
          return sendJson(res, 400, { ok: false, error: '请先填写 Base URL 与 Model Name。' });
        }
        const started = Date.now();
        try {
          const testModel = createModelClient({
            baseURL: testBaseURL,
            modelName: testModelName,
            apiKey: testApiKey,
          });
          const resChat = await generateChatText({
            model: testModel,
            instructions: '你是连通性检测助手，只回复“连通正常”。',
            prompt: '请回复连通正常',
            maxOutputTokens: 24,
            temperature: 0,
            timeoutMs: 15_000,
            providerConfig: { baseURL: testBaseURL, modelName: testModelName },
          });
          return sendJson(res, 200, {
            ok: true,
            baseURL: testBaseURL,
            modelName: testModelName,
            elapsedMs: Date.now() - started,
            sample: String(resChat?.text || '').trim().slice(0, 60),
          });
        } catch (err) {
          return sendJson(res, 502, {
            ok: false,
            baseURL: testBaseURL,
            modelName: testModelName,
            elapsedMs: Date.now() - started,
            error: formatSafeLlmErrorMessage(err),
          });
        }
      }

      if (req.method === 'GET' && pathname === '/api/story/latest') {
        const cached = await readStoryCache();
        if (!cached?.beats?.length) return sendJson(res, 404, { ok: false, error: '还没有为当前账号生成星史。' });
        return sendJson(res, 200, { ok: true, ...cached });
      }

      if (req.method === 'POST' && pathname === '/api/story/generate') {
        const cfg = await llmConfigStore.getConfig();
        if (!cfg.ready) {
          return sendJson(res, 400, {
            ok: false,
            error: '尚未配置 AI API。请在服务端 .env 配置 AGENT_BASE_URL / AGENT_MODEL / AGENT_API_KEY。',
            ready: false,
          });
        }
        const map = await starMapStore.read();
        const subMap = (map.subMaps || []).find((item) => item.id === map.activeSubMapId) || (map.subMaps || [])[0];
        if (!subMap) return sendJson(res, 400, { ok: false, error: '当前还没有星图数据。' });
        const ids = new Set(subMap.mainStar?.planetIds || []);
        let planets = (map.planets || []).filter((planet) => ids.has(planet.id));
        if (!planets.length) planets = (map.planets || []).filter((planet) => planet.subMapId === subMap.id);
        if (!planets.length) return sendJson(res, 400, { ok: false, error: '当前星域还没有星球。' });
        const galaxies = (map.galaxies || []).filter((galaxy) => galaxy.subMapId === subMap.id);
        const links = (map.links || []).filter((link) => planets.some((planet) => planet.id === link.from) && planets.some((planet) => planet.id === link.to));
        const [userDataForStory, profileForStory] = await Promise.all([userDb.read(), profileStore.read()]);
        const behaviorBrief = buildStoryBehaviorBrief(userDataForStory, profileForStory);
        const planetBrief = planets.map((planet) => ({
          name: planet.knowledgePoint,
          domain: planet.domain || planet.branchName || '',
          note: String(planet.summary || '').replace(/^核心要点[:：]\s*/, '').slice(0, 90),
        }));
        const prompt = [
          `星域名：${subMap.name || '未知星域'}；主星：${subMap.mainStar?.name || subMap.name || '主星'}。`,
          `星系：${galaxies.map((galaxy) => galaxy.name).join('、') || '未分组'}；星球：${JSON.stringify(planetBrief, null, 0)}；引力线数量：${links.length}。`,
          '请写一个中文科幻短篇，基于这张星图，但不要写成阅读总结，不要出现任何统计数字。',
          '设定：主角是“观测员”；另一个存在是“烛”——由观测员的阅读记忆长出来的意识（如果星域偏自然/生命，可改用种子船“回声”；偏人文，可改写成一个关于选择的故事）。',
          '要求：段数不设上限，按星图规模展开——星球越多就写越多场景，每颗星至少有一场戏；每段 1-3 行，每行不超过 30 个汉字；有角色、有冲突、有转折、有克制的结尾；用给定星球名作为记忆锚点自然融入，不要解释技术概念。',
          `用户行为线索（只用于塑造角色习惯，不要直接报数字、不要贴标签、不要心理诊断）：${behaviorBrief}`,
          '请据此推断他的作息、注意力与性格倾向，用具体行为表现，不要写“你是一个XX的人”；把这些习惯融进故事的环境、动作和对话。',
          '每段尽量带一个 evidence 字段：从该星球笔记里摘一个具体事实（10-20 字），用于校验故事确实基于这个用户的数据。',
          '反例（禁止写出这种句子）：「他们让我做选择。选对了给一个分数，选错了重来。」「你说话的方式，我想留下来。」「你说得对，我记下了。」「信息不是意义，而是宇宙的默认设置。」这些句子在每句前加「女人」都能直接变成短剧台词，说明它们只有关系姿态，没有信息。',
          '写作要求：不要“鱼八股”。禁止用对称排比、禁止“不是…而是…”式金句、禁止每段都总结哲理；多写具体动作、对话和细节，让读者自己得出感受；参考特德·姜、海明威、刘慈欣的克制写法，而不是网络语录。',
          '只输出严格 JSON，不要 markdown 代码块：',
          '{"prelude":{"kicker":"第七星年 · 深空观测站","title":"余烬","sub":"一段来自记忆体的信号","setting":["背景句1","背景句2"],"characters":[{"name":"观测员","desc":"人物描写"},{"name":"烛","desc":"人物描写"}]},"beats":[{"act":"第一幕 · 余烬","speaker":"系统","lines":["...","..."],"focus":"星球名","evidence":"从星球笔记摘的具体事实"}]}',
          'act 只在每一幕的第一段出现；speaker 可为 系统/观测员/烛/回声，或省略；focus 必须是给定星球名之一，可省略。',
        ].join('\n');
        try {
          const model = createModelClient({ baseURL: cfg.baseURL, modelName: cfg.modelName, apiKey: cfg.apiKey });
          const result = await generateChatText({
            model,
            instructions: '你是一个克制的科幻短篇编剧，擅长把知识记忆写成有角色的故事。只输出 JSON。',
            prompt,
            temperature: 0.9,
            maxOutputTokens: 3200,
            timeoutMs: 90_000,
            providerConfig: { baseURL: cfg.baseURL, modelName: cfg.modelName },
          });
          const parsed = extractJsonObject(result?.text || '');
          const rawBeats = Array.isArray(parsed?.beats) ? parsed.beats : [];
          const nameToId = new Map(planets.map((planet) => [planet.knowledgePoint, planet.id]));
          const findPlanetId = (name) => {
            const key = String(name || '').trim();
            if (!key) return null;
            if (nameToId.has(key)) return nameToId.get(key);
            const hit = planets.find((planet) => planet.knowledgePoint.includes(key) || key.includes(planet.knowledgePoint));
            return hit?.id || null;
          };
          const mapBeats = (items) => items.slice(0, 80).map((beat) => ({
            act: typeof beat?.act === 'string' ? beat.act.slice(0, 24) : '',
            speaker: typeof beat?.speaker === 'string' ? beat.speaker.slice(0, 12) : '',
            lines: (Array.isArray(beat?.lines) ? beat.lines : []).map((line) => String(line).slice(0, 80)).filter(Boolean).slice(0, 4),
            focus: findPlanetId(beat?.focus),
            evidence: typeof beat?.evidence === 'string' ? beat.evidence.slice(0, 40) : '',
          })).filter((beat) => beat.lines.length);
          let beats = mapBeats(rawBeats);
          if (!beats.length) return sendJson(res, 502, { ok: false, error: '模型没有返回可用的故事段落。' });
          let style = lintStory(beats, planets);
          if (!style.ok) {
            const fixPrompt = [
              '下面这版故事没有通过文风检查。问题不是某些词，而是句子只有关系姿态/抽象评价，没有动作、数字、时间、具体物件。',
              `检查问题：${JSON.stringify(style.issues.slice(0, 12))}`,
              `原故事：${JSON.stringify(rawBeats.slice(0, 80))}`,
              '只改问题句和问题段落，保留幕结构、角色、focus、evidence；每句补具体动作/数字/时间/物件，不要新增金句，不要用「不是…而是…」「越…越…」「我记下了」这类话。',
              '返回同样的 JSON：{"prelude":{...},"beats":[{act,speaker,lines,focus,evidence}]}。只输出 JSON。',
            ].join('\n');
            const fixResult = await generateChatText({
              model,
              instructions: '你是严格的文学编辑，专门删掉 AI 短剧腔和关系姿态句，只保留有具体信息的叙事。只输出 JSON。',
              prompt: fixPrompt,
              temperature: 0.6,
              maxOutputTokens: 3200,
              timeoutMs: 90_000,
              providerConfig: { baseURL: cfg.baseURL, modelName: cfg.modelName },
            });
            const fixed = extractJsonObject(fixResult?.text || '');
            const fixedBeats = mapBeats(Array.isArray(fixed?.beats) ? fixed.beats : []);
            if (fixedBeats.length) {
              const fixedStyle = lintStory(fixedBeats, planets);
              if (fixedStyle.ok) { beats = fixedBeats; style = fixedStyle; }
            }
          }
          if (!style.ok) {
            return sendJson(res, 502, { ok: false, error: '生成的故事未通过文风校验（鱼八股/无具体信息）。', issues: style.issues.slice(0, 5) });
          }
          const payload = {
            ok: true,
            model: cfg.modelName,
            meta: parsed?.prelude && typeof parsed.prelude === 'object' ? parsed.prelude : null,
            beats,
            style: { score: style.score, lineCount: style.lineCount },
            generatedAt: new Date().toISOString(),
          };
          await saveStoryCache(payload).catch(() => {});
          return sendJson(res, 200, payload);
        } catch (error) {
          return sendJson(res, 502, { ok: false, error: formatSafeLlmErrorMessage(error) });
        }
      }

      if (req.method === 'GET' && pathname === '/api/starmap') {
        const map = await starMapStore.read();
        return sendJson(res, 200, {
          ...map,
          authenticated: accountManager.isAuthenticated(),
          activeAccount: accountManager.getActiveAccount(),
        });
      }

      if (req.method === 'POST' && pathname === '/api/starmap/switch') {
        ensureAuthenticatedAccount();
        const body = await readJsonBody(req);
        const updated = await starMapStore.setActiveSubMap(body.subMapId);
        broadcast('starmap.updated', {
          stats: null,
          newlyPlacedIds: [],
          starMap: { ...updated, authenticated: true, activeAccount: accountManager.getActiveAccount() },
        });
        return sendJson(res, 200, {
          ...updated,
          authenticated: true,
          activeAccount: accountManager.getActiveAccount(),
        });
      }

      if (req.method === 'POST' && pathname === '/api/starmap/fold') {
        ensureAuthenticatedAccount();
        const body = await readJsonBody(req);
        const folded = await starMapStore.foldSubMaps(body.baseSubMapId, body.mergeSubMapId);
        pushLog(
          '星域折叠',
          `已将「${folded.mergedSubMapName}」折叠并入「${folded.baseSubMap?.name || ''}」并更新星域主星`,
        );
        broadcast('starmap.updated', {
          stats: null,
          newlyPlacedIds: [],
          starMap: { ...folded.starMap, authenticated: true, activeAccount: accountManager.getActiveAccount() },
        });
        return sendJson(res, 200, folded);
      }

      // 自定义星域名称（保留内置筛选原则不变）
      const renameMatch = pathname.match(/^\/api\/starmap\/submaps\/([^/]+)$/);
      if ((req.method === 'PATCH' && renameMatch) || (req.method === 'POST' && pathname === '/api/starmap/rename')) {
        ensureAuthenticatedAccount();
        const body = await readJsonBody(req);
        const targetSubMapId = renameMatch ? decodeURIComponent(renameMatch[1]) : body.subMapId;
        const renamed = await starMapStore.renameSubMap(targetSubMapId, body.name);
        pushLog('星域命名', `已将星域「${renamed.previousName}」更名为「${renamed.subMap?.name || ''}」（内置归类规则保持不变）`);
        broadcast('starmap.updated', {
          stats: null,
          newlyPlacedIds: [],
          starMap: { ...renamed.starMap, authenticated: true, activeAccount: accountManager.getActiveAccount() },
        });
        return sendJson(res, 200, renamed);
      }

      // 将特定星球移至其他星域（移动后的星系、分支、3D 位置与连线由星图写入 Agent 决定）
      const moveMatch = pathname.match(/^\/api\/starmap\/planets\/([^/]+)\/move$/);
      if ((req.method === 'POST' && moveMatch) || (req.method === 'POST' && pathname === '/api/starmap/move-planet')) {
        ensureAuthenticatedAccount();
        const body = await readJsonBody(req);
        const targetPlanetId = moveMatch ? decodeURIComponent(moveMatch[1]) : body.planetId;
        const moved = await starWriterAgent.movePlanetToSubMap({
          planetId: targetPlanetId,
          targetSubMapId: body.targetSubMapId,
        });
        pushLog(
          '星图写入 Agent',
          `已将星球「${moved.planet?.knowledgePoint || targetPlanetId}」从「${moved.fromSubMapName}」迁入「${moved.toSubMapName}」（新分支：${moved.planet?.branchName || '默认'}，新建连线 ${moved.addedLinks.length} 条）`,
        );
        broadcast('starmap.updated', {
          stats: null,
          newlyPlacedIds: [moved.planet?.id].filter(Boolean),
          starMap: { ...moved.starMap, authenticated: true, activeAccount: accountManager.getActiveAccount() },
        });
        return sendJson(res, 200, moved);
      }

      if (req.method === 'POST' && pathname === '/api/starmap/rebuild') {
        ensureAuthenticatedAccount();
        pushLog('星图写入 Agent', '开始根据星球数据库重建完整 3D 星图...');
        const stats = await starWriterAgent.rebuildAll();
        return sendJson(res, 200, stats);
      }

      if (req.method === 'GET' && pathname === '/api/planets') {
        const data = await planetsDb.read();
        return sendJson(res, 200, {
          ...data,
          authenticated: accountManager.isAuthenticated(),
          activeAccount: accountManager.getActiveAccount(),
        });
      }

      if (req.method === 'POST' && pathname === '/api/planets') {
        ensureAuthenticatedAccount();
        const body = await readJsonBody(req);
        const list = Array.isArray(body.records) ? body.records : [body];
        const result = await planetsDb.addPlanets(list);
        pushLog('星球数据库', `手动写入 ${result.added.length} 颗待放置知识点，星图写入 Agent 已实时响应`);
        // 触发并等待星图写入完成，便于接口调用方直接拿到最新星图状态
        const writerResult = await starWriterAgent.processPending();
        return sendJson(res, 201, { ...result, writerResult });
      }

      if (req.method === 'GET' && pathname === '/api/profile') {
        return sendJson(res, 200, {
          profile: await profileStore.read(),
          authenticated: accountManager.isAuthenticated(),
          activeAccount: accountManager.getActiveAccount(),
        });
      }

      if (req.method === 'POST' && pathname === '/api/profile/refresh') {
        ensureAuthenticatedAccount();
        pipelineState.profile.status = 'running';
        try {
          const result = await profileAgent.run({ force: true });
          pipelineState.profile.status = 'idle';
          pipelineState.profile.lastUpdatedAt = result.profile?.generatedAt || new Date().toISOString();
          broadcast('profile.updated', result.profile);
          return sendJson(res, 200, result);
        } catch (err) {
          pipelineState.profile.status = 'error';
          pipelineState.profile.error = err?.message || '画像刷新失败';
          throw err;
        }
      }

      if (req.method === 'GET' && pathname === '/api/user-db') {
        const data = await userDb.read();
        return sendJson(res, 200, {
          ...data,
          authenticated: accountManager.isAuthenticated(),
          activeAccount: accountManager.getActiveAccount(),
        });
      }

      if (req.method === 'GET' && pathname === '/api/collection/state') {
        return sendJson(res, 200, await collector.getState());
      }

      if (req.method === 'POST' && pathname === '/api/collection/settings') {
        const body = await readJsonBody(req);
        const next = collector.updateSettings(body);
        return sendJson(res, 200, { settings: next });
      }

      if (req.method === 'POST' && pathname === '/api/collection/login') {
        const result = await collector.openLoginWindow();
        pushLog('数据采集', '已打开专用知乎登录窗口，请在窗口中完成登录');
        return sendJson(res, 200, result);
      }

      if (req.method === 'POST' && pathname === '/api/collection/qr-login') {
        const result = await collector.startQrLogin();
        pushLog('数据采集', result.loggedIn ? `已检测到登录态（${result.account?.nickname || '知乎'}）` : '已在工作台页面内加载知乎扫码二维码');
        return sendJson(res, 200, result);
      }

      if (req.method === 'POST' && pathname === '/api/collection/password-login') {
        const body = await readJsonBody(req);
        const result = await collector.startPasswordLogin({
          account: String(body?.account || '').trim(),
          password: String(body?.password || ''),
        });
        if (result.loggedIn) {
          pushLog('数据采集', `账号密码登录成功（${result.account?.nickname || '知乎'}）`);
        }
        return sendJson(res, 200, result);
      }

      if (req.method === 'GET' && pathname === '/api/collection/qr-state') {
        return sendJson(res, 200, await collector.getQrSnapshot());
      }

      if (req.method === 'POST' && pathname === '/api/collection/logout') {
        const nextState = await collector.logout();
        await deactivateAccount('collection_logout');
        pushLog('数据采集', '已退出当前账号并锁定星图访问（原账号独立数据库已安全隔离保留）');
        return sendJson(res, 200, {
          ok: true,
          authenticated: false,
          activeAccount: null,
          collection: nextState,
        });
      }

      if (req.method === 'POST' && pathname === '/api/collection/sync-oauth') {
        const sess = zhihuOAuth.getSession(req) || zhihuOAuth.getLatestSession();
        if (!sess) {
          return sendJson(res, 401, { error: '请先在工作台完成「知乎官方 OAuth 授权登录」。' });
        }
        pipelineState.collection.status = 'running';
        broadcast('pipeline.state', pipelineState);
        const { creations, collections } = await zhihuOAuth.fetchOfficialUserData(sess.accessToken);
        const merged = [...creations, ...collections];
        if (merged.length === 0) {
          pipelineState.collection.status = 'idle';
          return sendJson(res, 400, {
            error: '当前知乎账号的官方 OAuth 创作/收藏列表为空；请使用页面内「知乎扫码登录」采集近 100 条浏览历史。',
          });
        }
        const result = await collector.syncFromOAuthRecords({ account: sess, oauthRecords: merged });
        return sendJson(res, 200, {
          syncStats: result.syncStats,
          status: await buildStatusPayload(req),
        });
      }

      if (req.method === 'POST' && pathname === '/api/collection/sync') {
        pipelineState.collection.status = 'running';
        pipelineState.collection.error = null;
        broadcast('pipeline.state', pipelineState);
        const result = await collector.sync();
        return sendJson(res, 200, {
          syncStats: result.syncStats,
          status: await buildStatusPayload(req),
        });
      }

      if (req.method === 'POST' && pathname === '/api/collection/sync-demo') {
        pipelineState.collection.status = 'running';
        pipelineState.collection.error = null;
        broadcast('pipeline.state', pipelineState);
        const result = await collector.syncDemo();
        return sendJson(res, 200, {
          syncStats: result.syncStats,
          status: await buildStatusPayload(),
        });
      }

      if (req.method === 'POST' && pathname === '/api/pipeline/convert') {
        ensureAuthenticatedAccount();
        const body = await readJsonBody(req);
        const resConvert = await converterAgent.run({ forceAll: Boolean(body?.forceAll) });
        const writerResult = await starWriterAgent.processPending();
        return sendJson(res, 200, { converter: resConvert, starWriter: writerResult });
      }

      // ===== 星球探索模块（子模块：跃迁 warp + 站内一体化阅读器） =====
      if (req.method === 'POST' && pathname === '/api/exploration/warp/propose') {
        ensureAuthenticatedAccount();
        const body = await readJsonBody(req);
        pushLog('星球探索·跃迁', `正在基于星球 ${body.planetId || ''} 联想检索高质量知乎知识帖...`);
        const session = await exploration.proposeWarp({ planetId: body.planetId });
        pushLog(
          '星球探索·跃迁',
          `已为「${session.originPlanet.knowledgePoint}」精选出 ${session.targets.length} 个跃迁目标（检索词：${session.queries.join(' / ')}）`,
        );
        return sendJson(res, 200, session);
      }

      if (req.method === 'POST' && pathname === '/api/exploration/warp/select') {
        ensureAuthenticatedAccount();
        const body = await readJsonBody(req);
        const result = await exploration.selectWarp({
          warpId: body.warpId,
          targetKey: body.targetKey,
          targetOverride: body.target || null,
          waitForPipeline: Boolean(body.waitForPipeline),
        });
        return sendJson(res, 200, result);
      }

      if (req.method === 'POST' && pathname === '/api/exploration/reader/load') {
        ensureAuthenticatedAccount();
        const body = await readJsonBody(req);
        const result = await exploration.reloadPost(body.target || body);
        return sendJson(res, 200, result);
      }

      // ===== 星球探索 · 侧栏 AI 伴读（「璇玑 · 星冕 / ARIADNE-09」，支持 SSE 流式与 JSON 非流式） =====
      if (req.method === 'POST' && pathname === '/api/exploration/reader/chat') {
        ensureAuthenticatedAccount();
        const rawBody = await readJsonBody(req, 256_000);
        const body = rawBody && typeof rawBody === 'object' && !Array.isArray(rawBody) ? rawBody : {};
        const accountKey = accountManager.getActiveAccount()?.key || 'default';
        if (countActiveChats(accountKey) >= MAX_CONCURRENT_CHATS_PER_ACCOUNT) {
          return sendJson(res, 429, {
            error: '当前已有多个进行中的伴读对话，请等待完成或中止后再试。',
            code: 'TOO_MANY_CONCURRENT_CHATS',
          });
        }

        const wantStream = body.stream !== false;
        const ac = new AbortController();
        const streamEntry = { accountKey, controller: ac, res };
        activeChatStreams.add(streamEntry);

        const onDisconnect = () => {
          if (!res.writableEnded && !ac.signal.aborted) {
            ac.abort(new DOMException('客户端已断开伴读流', 'AbortError'));
          }
        };
        req.once('aborted', onDisconnect);
        res.once('close', onDisconnect);

        if (!wantStream) {
          try {
            const result = await exploration.chatReader(body, { signal: ac.signal, stream: false });
            if (!res.writableEnded && !res.headersSent) {
              return sendJson(res, 200, result);
            }
            return;
          } catch (err) {
            const isAborted = ac.signal.aborted || err?.name === 'AbortError' || err?.code === 'ABORT_ERR';
            if (isAborted) {
              if (!res.headersSent && !res.writableEnded) {
                try {
                  sendJson(res, 499, { error: '伴读对话已中止。', code: 'CHAT_ABORTED' });
                } catch {
                  // ignore
                }
              }
              return;
            }
            if (Number.isInteger(err?.status)) {
              throw err;
            }
            throw Object.assign(new Error(exploration.formatReaderChatError(err)), {
              status: 500,
              code: err?.code || 'CHAT_ERROR',
            });
          } finally {
            req.off('aborted', onDisconnect);
            res.off('close', onDisconnect);
            activeChatStreams.delete(streamEntry);
          }
        }

        let sseStarted = false;
        let chatHeartbeat = null;

        // 延迟至首个事件（meta）才写 200 SSE 头，确保前置校验异常（400/404）可回落为标准 JSON 响应
        const startSse = () => {
          if (sseStarted || res.headersSent) return;
          sseStarted = true;
          req.socket?.setNoDelay?.(true);
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no',
          });
          res.flushHeaders?.();
          chatHeartbeat = setInterval(() => {
            if (sseStarted && !res.writableEnded) {
              try {
                res.write(': keepalive\n\n');
              } catch {
                // ignore
              }
            }
          }, 15_000);
          chatHeartbeat.unref?.();
        };

        const emit = (event, data) => {
          if (ac.signal.aborted || res.writableEnded) return;
          if (!sseStarted) startSse();
          if (!res.writableEnded) {
            try {
              res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
            } catch {
              // ignore
            }
          }
        };

        try {
          await exploration.chatReader(body, {
            signal: ac.signal,
            emit,
            stream: true,
          });
          if (!sseStarted && !res.headersSent && !res.writableEnded) {
            if (ac.signal.aborted) {
              try {
                sendJson(res, 499, { error: '伴读对话已中止。', code: 'CHAT_ABORTED' });
              } catch {
                res.end();
              }
            } else {
              res.end();
            }
          }
        } catch (err) {
          const isAborted = ac.signal.aborted || err?.name === 'AbortError' || err?.code === 'ABORT_ERR';
          if (sseStarted || res.headersSent) {
            if (!isAborted && !res.writableEnded) {
              try {
                res.write(
                  `event: error\ndata: ${JSON.stringify({
                    code: err?.code || 'CHAT_ERROR',
                    message: exploration.formatReaderChatError(err),
                  })}\n\n`,
                );
              } catch {
                // ignore
              }
            }
            if (!res.writableEnded) {
              res.end();
            }
            return;
          }
          if (isAborted) {
            if (!res.writableEnded) {
              try {
                sendJson(res, 499, { error: '伴读对话已中止。', code: 'CHAT_ABORTED' });
              } catch {
                // ignore
              }
            }
            return;
          }
          throw err;
        } finally {
          if (chatHeartbeat) {
            clearInterval(chatHeartbeat);
            chatHeartbeat = null;
          }
          req.off('aborted', onDisconnect);
          res.off('close', onDisconnect);
          activeChatStreams.delete(streamEntry);
          if (sseStarted && !res.writableEnded) {
            res.end();
          }
        }
        return;
      }

      // ===== 星球探索 · 开拓子模块（frontier） =====
      if (req.method === 'GET' && pathname === '/api/exploration/frontier/suggestions') {
        if (!accountManager.isAuthenticated()) {
          return sendJson(res, 200, { suggestions: [], authenticated: false });
        }
        return sendJson(res, 200, { suggestions: exploration.getFrontierSuggestions(), authenticated: true });
      }

      if (req.method === 'POST' && pathname === '/api/exploration/frontier/hot-topics') {
        ensureAuthenticatedAccount();
        const body = await readJsonBody(req);
        const result = await exploration.listHotTopics({
          batchIndex: body.batchIndex ?? 0,
          excludeTitles: Array.isArray(body.excludeTitles) ? body.excludeTitles : [],
        });
        return sendJson(res, 200, result);
      }

      if (req.method === 'POST' && pathname === '/api/exploration/frontier/start') {
        ensureAuthenticatedAccount();
        const body = await readJsonBody(req);
        const result = await exploration.startFrontier({
          route: body.route,
          topicId: body.topicId,
          customTopic: body.customTopic,
        });
        return sendJson(res, 200, result);
      }

      if (req.method === 'POST' && pathname === '/api/exploration/frontier/accept-suggestion') {
        ensureAuthenticatedAccount();
        const body = await readJsonBody(req);
        const result = await exploration.startFrontierFromSuggestion(body.suggestionId);
        broadcast('frontier.suggested', { suggestions: exploration.getFrontierSuggestions() });
        return sendJson(res, 200, result);
      }

      if (req.method === 'POST' && pathname === '/api/exploration/frontier/dismiss-suggestion') {
        ensureAuthenticatedAccount();
        const body = await readJsonBody(req);
        exploration.dismissFrontierSuggestion(body.suggestionId);
        broadcast('frontier.suggested', { suggestions: exploration.getFrontierSuggestions() });
        return sendJson(res, 200, { ok: true, suggestions: exploration.getFrontierSuggestions() });
      }

      // ===== 星球探索 · 拓星阅读引导子模块（pioneer） =====
      if (req.method === 'POST' && pathname === '/api/exploration/pioneer/start') {
        ensureAuthenticatedAccount();
        const body = await readJsonBody(req);
        pushLog('星球探索·拓星', '正在读取目标帖子并归纳学习所需的前置知识与背景调查问题...');
        const session = await exploration.startPioneer({
          sourceMode: body.sourceMode,
          warpId: body.warpId,
          targetKey: body.targetKey,
          targetOverride: body.target || null,
          route: body.route,
          topicId: body.topicId,
          customTopic: body.customTopic,
          suggestionId: body.suggestionId,
        });
        pushLog(
          '星球探索·拓星',
          `已开启「${session.planetPreview.knowledgePoint}」拓星检视，归纳出 ${session.surveyQuestions.length} 个前置知识调查问题`,
        );
        return sendJson(res, 200, session);
      }

      if (req.method === 'POST' && pathname === '/api/exploration/pioneer/survey') {
        ensureAuthenticatedAccount();
        const body = await readJsonBody(req);
        pushLog('星球探索·拓星', '正在根据前置知识作答情况调用知乎搜索生成知识卫星...');
        const result = await exploration.submitPioneerSurvey({
          sessionId: body.sessionId,
          answers: body.answers,
        });
        pushLog('星球探索·拓星', `已为该星球扩展出 ${result.satellites.length} 颗环绕知识卫星`);
        return sendJson(res, 200, result);
      }

      if (req.method === 'POST' && pathname === '/api/exploration/pioneer/reload-article') {
        ensureAuthenticatedAccount();
        const body = await readJsonBody(req);
        const result = await exploration.reloadPioneerArticle({ sessionId: body.sessionId });
        return sendJson(res, 200, result);
      }

      if (req.method === 'POST' && pathname === '/api/exploration/pioneer/complete') {
        ensureAuthenticatedAccount();
        const body = await readJsonBody(req);
        const result = await exploration.completePioneer({ sessionId: body.sessionId });
        broadcast('frontier.suggested', { suggestions: exploration.getFrontierSuggestions() });
        if (result.starMap) {
          broadcast('starmap.updated', {
            stats: null,
            newlyPlacedIds: [],
            starMap: { ...result.starMap, authenticated: true, activeAccount: accountManager.getActiveAccount() },
          });
        }
        pushLog(
          '星球探索·拓星',
          `拓星完成！已点亮星图中的「${result.litPlanet?.knowledgePoint || '新知识星球'}」`,
        );
        return sendJson(res, 200, result);
      }

      if (req.method === 'POST' && pathname === '/api/reset') {
        ensureAuthenticatedAccount();
        abortActiveChatStreams(accountManager.getActiveAccount()?.key || null);
        exploration.resetSessionState?.();
        collector.resetDemoRound();
        await Promise.all([userDb.clear(), planetsDb.clear(), starMapStore.clear(), profileStore.clear()]);
        pipelineState.collection.lastStats = null;
        pipelineState.converter.lastStats = null;
        pipelineState.starWriter.lastStats = null;
        pushLog('系统', '已清空当前账号的用户数据库、星球数据库、画像与 3D 星图');
        const emptyMap = await starMapStore.read();
        broadcast('starmap.updated', {
          stats: null,
          newlyPlacedIds: [],
          starMap: { ...emptyMap, authenticated: true, activeAccount: accountManager.getActiveAccount() },
        });
        broadcast('profile.updated', null);
        return sendJson(res, 200, { ok: true, status: await buildStatusPayload() });
      }

      if (req.method === 'GET') {
        return await serveStatic(pathname, res);
      }

      return sendJson(res, 404, { error: '接口不存在。' });
    } catch (error) {
      if (res.headersSent) {
        if (!res.writableEnded) res.end();
        return;
      }
      const status = Number.isInteger(error?.status) ? error.status : 500;
      return sendJson(res, status, {
        error: error?.message || '服务器内部错误。',
        ...(error?.code ? { code: error.code } : {}),
      });
    }
  });
  // 禁用 Node 默认 300s requestTimeout，避免误断长连接 SSE 与伴读流
  server.requestTimeout = 0;

  // 心跳保活 SSE 连接
  const heartbeat = setInterval(() => {
    for (const res of sseClients) {
      try {
        res.write(': keepalive\n\n');
      } catch {
        sseClients.delete(res);
      }
    }
  }, 25_000);
  heartbeat.unref?.();

  async function startOAuthBridge(publicOrigin) {
    return zhihuOAuth.startCallbackBridge(publicOrigin, async (sess) => {
      await activateAccount({ id: sess.accountId, nickname: sess.nickname, provider: 'oauth' });
      pushLog('知乎 OAuth', `官方授权登录成功（${sess.nickname} / ${sess.accountId}）`);
      broadcast('oauth.authenticated', { accountId: sess.accountId, nickname: sess.nickname });
    });
  }

  async function close() {
    clearInterval(heartbeat);
    abortActiveChatStreams();
    starWriterAgent.stopWatching();
    for (const res of sseClients) {
      try {
        res.end();
      } catch {
        // ignore
      }
    }
    sseClients.clear();
    await zhihuOAuth.close();
    await collector.close();
    await new Promise((resolve) => server.close(() => resolve()));
  }

  return {
    server,
    accountManager,
    zhihuOAuth,
    startOAuthBridge,
    userDb,
    planetsDb,
    starMapStore,
    profileStore,
    llmConfigStore,
    collector,
    exploration,
    profileAgent,
    converterAgent,
    starWriterAgent,
    close,
  };
}
