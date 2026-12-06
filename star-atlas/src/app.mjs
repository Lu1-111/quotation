// 统一应用内核与 HTTP/SSE 服务端：
// 将 数据采集 -> 用户数据库 -> [画像 Agent + 数据转换 Agent] -> 星球数据库（实时监听）-> 星图写入 Agent -> 3D 星图前端 完整串联。
import { createServer } from 'node:http';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { createConverterAgent } from './agents/converter-agent.mjs';
import {
  createLlmConfigStore,
  createModelClient,
  formatSafeLlmErrorMessage,
  generateChatText,
  normalizeBaseURL,
} from './agents/llm.mjs';
import { createProfileAgent } from './agents/profile-agent.mjs';
import { createOnboardingAgent } from './agents/onboarding-agent.mjs';
import { createStarWriterAgent } from './agents/star-writer-agent.mjs';
import {
  MIN_STORY_PLANETS,
  computeSubMapStoryFingerprint,
  generateStoryWithTeam,
  resolveSubMapSlice,
} from './agents/star-story-team.mjs';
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
  autoPrewarmStories = autoWatch,
  oauthLoopbackOrigin = null,
  // 取消单星域最小星球数下限（默认 0），优先保证按真实学科准确分域；如显式设置环境变量仍支持自定义
  minPlanetsPerSector = process.env.STAR_ATLAS_MIN_SECTOR_PLANETS != null
    ? Number(process.env.STAR_ATLAS_MIN_SECTOR_PLANETS)
    : 0,
} = {}) {
  const accountManager = createAccountDatabaseManager({ dataDir });
  await accountManager.initialize();
  const { userDb, planetsDb, starMapStore, profileStore } = accountManager;
  const llmConfigStore = createLlmConfigStore(secretsDir);
  await llmConfigStore.initialize();
  const storyCacheDir = path.join(dataDir, 'story-cache');
  const sanitizeCacheSeg = (raw, fallback = 'default') => {
    const clean = String(raw || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80);
    return clean || fallback;
  };
  const storyCacheKey = () => sanitizeCacheSeg(accountManager.getActiveAccount()?.key || 'guest', 'guest');
  const storyAccountDir = (acctKey = storyCacheKey()) => path.join(storyCacheDir, sanitizeCacheSeg(acctKey, 'guest'));
  const storyCachePathFor = (subMapId, acctKey = storyCacheKey()) =>
    path.join(storyAccountDir(acctKey), `${sanitizeCacheSeg(subMapId, 'default')}.json`);

  async function readStoryCache(subMapId, acctKey = storyCacheKey()) {
    if (!subMapId) return null;
    try {
      return JSON.parse(await readFile(storyCachePathFor(subMapId, acctKey), 'utf8'));
    } catch {
      return null;
    }
  }
  async function saveStoryCache(subMapId, payload, acctKey = storyCacheKey()) {
    if (!subMapId) return;
    const target = storyCachePathFor(subMapId, acctKey);
    await mkdir(path.dirname(target), { recursive: true });
    const tmp = `${target}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    await writeFile(tmp, JSON.stringify({ ...payload, subMapId, cachedAt: new Date().toISOString() }, null, 2), 'utf8');
    await rename(tmp, target);
  }
  async function deleteStoryCache(subMapId, acctKey = storyCacheKey()) {
    if (!subMapId) return;
    await rm(storyCachePathFor(subMapId, acctKey), { force: true }).catch(() => {});
  }
  async function clearAccountStoryCache(acctKey = storyCacheKey()) {
    await rm(storyAccountDir(acctKey), { recursive: true, force: true }).catch(() => {});
  }

  let appClosed = false;
  const inFlightStoryJobs = new Map();
  const pendingStoryTimers = new Map();
  const failedStoryCooldown = new Map();
  const bgStoryQueue = [];
  let activeBgStoryWorkers = 0;
  const MAX_BG_STORY_CONCURRENCY = 2;
  const BG_STORY_FAILURE_COOLDOWN_MS = 3 * 60 * 1000;

  function clearStoryFailureCooldown(acctKey = null, subMapId = null) {
    if (!acctKey && !subMapId) {
      failedStoryCooldown.clear();
      return;
    }
    for (const key of failedStoryCooldown.keys()) {
      const [kAcct, kSub] = key.split('::');
      if ((!acctKey || kAcct === acctKey) && (!subMapId || kSub === subMapId)) {
        failedStoryCooldown.delete(key);
      }
    }
  }

  function isInStoryFailureCooldown(acctKey, subMapId, fingerprint) {
    const key = `${acctKey}::${subMapId}::${fingerprint}`;
    const until = failedStoryCooldown.get(key);
    if (!until) return false;
    if (Date.now() >= until) {
      failedStoryCooldown.delete(key);
      return false;
    }
    return true;
  }

  function cancelPendingBackgroundStoryTasks(targetAcctKey = null) {
    for (const [timerKey, timer] of pendingStoryTimers.entries()) {
      if (!targetAcctKey || timerKey.startsWith(`${targetAcctKey}::`)) {
        clearTimeout(timer);
        pendingStoryTimers.delete(timerKey);
      }
    }
    for (let i = bgStoryQueue.length - 1; i >= 0; i -= 1) {
      if (!targetAcctKey || bgStoryQueue[i].acctKey === targetAcctKey) {
        bgStoryQueue.splice(i, 1);
      }
    }
  }

  async function generateAndCacheStoryForSubMap(targetSubMapId = null, { force = false, background = false } = {}) {
    if (appClosed) return null;
    const acctKey = storyCacheKey();
    const map = await starMapStore.read();
    const slice = resolveSubMapSlice(map, targetSubMapId);
    if (!slice.subMap) {
      if (background) return null;
      throw Object.assign(new Error('当前还没有星图数据。'), { status: 400, code: 'NO_STARMAP' });
    }
    const subMapId = slice.subMap.id;
    const subMapName = slice.subMap.name || '';
    const planetCount = slice.planets.length;

    if (planetCount < MIN_STORY_PLANETS) {
      await deleteStoryCache(subMapId, acctKey);
      if (background) return { ok: false, skipped: true, code: 'TOO_FEW_PLANETS', subMapId, planetCount };
      throw Object.assign(
        new Error(`群星的秘密尚未被揭晓……当前「${subMapName || '该星域'}」仅点亮 ${planetCount} 颗知识星球，至少需要点亮 ${MIN_STORY_PLANETS} 颗星球才能编织专属星史。`),
        {
          status: 400,
          code: 'TOO_FEW_PLANETS',
          minPlanets: MIN_STORY_PLANETS,
          planetCount,
          subMapId,
          subMapName,
        },
      );
    }

    const fingerprint = computeSubMapStoryFingerprint(map, subMapId);
    if (!force) {
      const cached = await readStoryCache(subMapId, acctKey);
      if (cached?.beats?.length && cached.subMapFingerprint === fingerprint) {
        return { ok: true, ...cached, fromCache: true };
      }
      if (background && isInStoryFailureCooldown(acctKey, subMapId, fingerprint)) {
        return null;
      }
    }

    const jobKey = `${acctKey}::${subMapId}`;
    const existing = inFlightStoryJobs.get(jobKey);
    if (existing && (!force || existing.fingerprint === fingerprint)) {
      return existing.promise;
    }

    const { model, modelName, config: modelCfg } = await getModel();
    if (!model) {
      if (background) return null;
      throw Object.assign(new Error('尚未配置 AI API。请先配置大模型 Base URL、Model Name 与 API Key。'), {
        status: 400,
        code: 'MODEL_NOT_CONFIGURED',
        ready: false,
      });
    }

    const runPromise = (async () => {
      const [userDataForStory, profileForStory] = await Promise.all([userDb.read(), profileStore.read()]);
      const team = await generateStoryWithTeam({
        map,
        subMapId,
        userData: userDataForStory,
        profile: profileForStory,
        generate: async ({ instructions, prompt, temperature, timeoutMs }) => {
          const result = await generateChatText({
            model,
            instructions,
            prompt,
            temperature,
            maxOutputTokens: 3200,
            timeoutMs: Math.min(Number(timeoutMs) || 90_000, 120_000),
            providerConfig: modelCfg || null,
          });
          return String(result?.text || '');
        },
      });
      if (!team.style.ok) {
        throw Object.assign(new Error('星史团队产出的故事未通过文风校验（鱼八股/缺少具体信息）。'), {
          status: 502,
          code: 'STORY_STYLE_REJECTED',
          issues: team.style.issues?.slice(0, 5) || [],
          team: team.team,
        });
      }
      const payload = {
        ok: true,
        subMapId,
        subMapName,
        subMapFingerprint: fingerprint,
        planetCount,
        model: modelName || modelCfg?.modelName || null,
        meta: team.meta || null,
        beats: team.beats,
        style: { score: team.style.score, lineCount: team.style.lineCount },
        team: team.team,
        generatedAt: new Date().toISOString(),
      };
      if (!appClosed && storyCacheKey() === acctKey) {
        clearStoryFailureCooldown(acctKey, subMapId);
        await saveStoryCache(subMapId, payload, acctKey).catch(() => {});
        broadcast('story.updated', {
          subMapId,
          subMapName,
          subMapFingerprint: fingerprint,
          generatedAt: payload.generatedAt,
        });
      }
      return payload;
    })();

    const entry = { fingerprint, promise: runPromise };
    inFlightStoryJobs.set(jobKey, entry);
    try {
      return await runPromise;
    } catch (err) {
      if (background) {
        failedStoryCooldown.set(`${acctKey}::${subMapId}::${fingerprint}`, Date.now() + BG_STORY_FAILURE_COOLDOWN_MS);
      }
      throw err;
    } finally {
      if (inFlightStoryJobs.get(jobKey) === entry) {
        inFlightStoryJobs.delete(jobKey);
      }
    }
  }

  function pumpBgStoryQueue() {
    while (!appClosed && activeBgStoryWorkers < MAX_BG_STORY_CONCURRENCY && bgStoryQueue.length > 0) {
      const task = bgStoryQueue.shift();
      if (task.acctKey && task.acctKey !== storyCacheKey()) continue;
      activeBgStoryWorkers += 1;
      generateAndCacheStoryForSubMap(task.subMapId, { force: task.force, background: true })
        .then((res) => {
          if (res?.ok && !res.fromCache && !task.silent) {
            pushLog('星史团队', `已在后台更新「${res.subMapName || task.subMapId}」专属星史（${task.reason || '星图变动'}）`);
          }
        })
        .catch(() => {})
        .finally(() => {
          activeBgStoryWorkers = Math.max(0, activeBgStoryWorkers - 1);
          pumpBgStoryQueue();
        });
    }
  }

  function scheduleBackgroundStoryRegen(
    subMapIds,
    { force = false, reason = 'starmap_updated', delayMs = 350, priority = 'normal', silent = false } = {},
  ) {
    if (appClosed || !accountManager.isAuthenticated()) return;
    const acctKey = storyCacheKey();
    const uniqueIds = [...new Set((Array.isArray(subMapIds) ? subMapIds : [subMapIds]).filter(Boolean).map(String))];
    for (const subMapId of uniqueIds) {
      const timerKey = `${acctKey}::${subMapId}`;
      const prev = pendingStoryTimers.get(timerKey);
      if (prev) clearTimeout(prev);
      const timer = setTimeout(() => {
        pendingStoryTimers.delete(timerKey);
        if (appClosed || storyCacheKey() !== acctKey) return;
        const queuedIdx = bgStoryQueue.findIndex((q) => q.acctKey === acctKey && q.subMapId === subMapId);
        if (queuedIdx >= 0) {
          const existingTask = bgStoryQueue[queuedIdx];
          existingTask.force = existingTask.force || force;
          if (priority === 'high' && queuedIdx > 0) {
            bgStoryQueue.splice(queuedIdx, 1);
            bgStoryQueue.unshift(existingTask);
          }
          pumpBgStoryQueue();
          return;
        }
        const task = { acctKey, subMapId, force, reason, silent };
        if (priority === 'high') {
          bgStoryQueue.unshift(task);
        } else {
          bgStoryQueue.push(task);
        }
        pumpBgStoryQueue();
      }, Math.max(0, delayMs));
      timer.unref?.();
      pendingStoryTimers.set(timerKey, timer);
    }
  }

  let prewarmInFlight = null;
  async function prewarmMissingStories({ prioritySubMapId = null, reason = 'silent_prewarm', includeAll = true } = {}) {
    if (appClosed || !autoPrewarmStories || !accountManager.isAuthenticated()) return { scheduled: [] };
    if (prewarmInFlight && includeAll && !prioritySubMapId) return prewarmInFlight;

    const run = (async () => {
      const acctKey = storyCacheKey();
      const map = await starMapStore.read();
      const subMaps = Array.isArray(map?.subMaps) ? map.subMaps : [];
      if (!subMaps.length) return { scheduled: [] };

      const targetPriorityId = prioritySubMapId || map.activeSubMapId || subMaps[0]?.id || null;
      const candidates = includeAll
        ? subMaps
        : subMaps.filter((s) => s.id === targetPriorityId);

      const missing = [];
      for (const subMap of candidates) {
        const slice = resolveSubMapSlice(map, subMap.id);
        if (!slice.subMap || slice.planets.length < MIN_STORY_PLANETS) continue;
        const fp = computeSubMapStoryFingerprint(map, subMap.id);
        const jobKey = `${acctKey}::${subMap.id}`;
        if (inFlightStoryJobs.has(jobKey)) continue;
        if (isInStoryFailureCooldown(acctKey, subMap.id, fp)) continue;
        const cached = await readStoryCache(subMap.id, acctKey);
        if (cached?.beats?.length && cached.subMapFingerprint === fp) continue;
        missing.push({
          subMapId: subMap.id,
          planetCount: slice.planets.length,
          isPriority: subMap.id === targetPriorityId,
        });
      }

      if (!missing.length) return { scheduled: [] };

      // 只有在确实存在缺失或过期星史的子星图时，才检测模型配置并排入隐身后台队列
      const { model } = await getModel();
      if (!model) return { scheduled: [] };

      missing.sort((a, b) => {
        if (a.isPriority !== b.isPriority) return a.isPriority ? -1 : 1;
        return b.planetCount - a.planetCount;
      });

      const scheduled = [];
      for (const item of missing) {
        scheduleBackgroundStoryRegen([item.subMapId], {
          force: false,
          reason,
          delayMs: item.isPriority ? 30 : 750,
          priority: item.isPriority ? 'high' : 'normal',
          silent: true,
        });
        scheduled.push(item.subMapId);
      }
      return { scheduled };
    })();

    if (includeAll && !prioritySubMapId) {
      prewarmInFlight = run;
      run.finally(() => {
        if (prewarmInFlight === run) prewarmInFlight = null;
      });
    }
    return run;
  }
  const zhihuOAuth = createZhihuOAuthService({
    loopbackOrigin: oauthLoopbackOrigin,
    getAccessSecret: llmConfigStore.getZhihuAccessSecretSync,
    sessionFilePath: path.join(secretsDir, 'oauth-sessions.json'),
  });
  const multiUserOAuth = Boolean(zhihuOAuth.configured && !oauthLoopbackOrigin);
  const oauthHost = zhihuOAuth.publicOrigin && new URL(zhihuOAuth.publicOrigin).host;
  const oauthLoginHost = zhihuOAuth.loginOrigin && new URL(zhihuOAuth.loginOrigin).host;

  async function onOAuthAuthenticated(session) {
    if (multiUserOAuth) {
      await accountManager.ensureAccountStores({ id: session.accountId, nickname: session.nickname, provider: 'oauth' });
      pushLog('知乎 OAuth', '知乎官方授权登录成功');
      return;
    }
    await activateAccount({ id: session.accountId, nickname: session.nickname, provider: 'oauth' });
    pushLog('知乎 OAuth', '知乎官方授权登录成功');
    broadcast('oauth.authenticated', { accountId: session.accountId, nickname: session.nickname });
  }

  function handleOAuthCallback(req, res, url) {
    return zhihuOAuth.handleCallback(req, res, url, onOAuthAuthenticated);
  }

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

  const sseClients = new Map(); // res -> accountKey | null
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

  const runningSyncAccounts = new Set();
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
    const targetKey = multiUserOAuth ? accountManager.getActiveAccount()?.key || null : null;
    if (multiUserOAuth && !targetKey) return;
    for (const [res, clientKey] of sseClients.entries()) {
      if (multiUserOAuth && clientKey !== targetKey) continue;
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
      const processed = Number(info?.processed) || 0;
      const total = Math.max(1, Number(info?.total) || 1);
      const pct = 25 + Math.round((24 * processed) / total);
      broadcast('sync.progress', {
        phase: 'convert',
        pct,
        sub: `已提炼 ${processed}/${total} 条`,
      });
    },
  });

  const starWriterAgent = createStarWriterAgent({
    planetsDb,
    starMapStore,
    getModel,
    minPlanetsPerSector,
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
      // 星图变动后，自动在后台为涉及的子星图（>= 4 颗星）重新生成独立星史缓存
      const touchedIds = new Set(newlyPlacedPlanets.map((p) => p.subMapId).filter(Boolean));
      if (stats?.rebuilt || touchedIds.size === 0) {
        for (const sm of starMap?.subMaps || []) {
          if (sm?.id) touchedIds.add(sm.id);
        }
      }
      scheduleBackgroundStoryRegen([...touchedIds], { reason: stats?.rebuilt ? 'starmap_rebuilt' : 'starmap_updated' });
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
    const totalBudgetMs = Number.isFinite(syncStats?.budgetMs) ? Math.max(45_000, syncStats.budgetMs) : 60_000;
    const hardDeadlineAt = pipelineStartedAt + Math.max(30_000, totalBudgetMs - 1_000);
    const converterDeadlineAt = hardDeadlineAt - 22_000;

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
    broadcast('sync.progress', {
      phase: 'write',
      pct: 50,
      sub: `正在为 ${syncStats.fetchedCount} 颗知识星规划星域与轨道`,
    });
    try {
      await starWriterAgent.processPending({ deadlineAt: hardDeadlineAt });
    } finally {
      starWriterAgent.setPipelineDeadline?.(null);
    }
    broadcast('sync.progress', {
      phase: 'converge',
      pct: 76,
      sub: '星河汇聚完成，正在点亮星图',
    });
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
    // 数据同步完成后，按子星图在后台自动检测并重新生成受影响的专属星史（直接进程内调用，避免硬编码端口）
    starMapStore
      .read()
      .then((latestMap) => {
        const subIds = (latestMap?.subMaps || []).map((sm) => sm.id).filter(Boolean);
        scheduleBackgroundStoryRegen(subIds, { reason: 'collection_completed' });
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
      if (multiUserOAuth) {
        await accountManager.ensureAccountStores(accountInfo);
        return;
      }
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
      cancelPendingBackgroundStoryTasks(res.previousKey || null);
      if (autoPrewarmStories) {
        prewarmMissingStories({ prioritySubMapId: latestMap?.activeSubMapId || null, reason: 'account_activated' }).catch(() => {});
      }
      starWriterAgent.consolidateExisting().catch(() => {});
    }
    return res;
  }

  async function deactivateAccount(reason = 'logout') {
    const prev = await accountManager.clearActiveAccount();
    cancelPendingBackgroundStoryTasks(prev?.key || null);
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
    getActiveAccount: () => accountManager.getActiveAccount(),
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
      pushLog('星球探索·开拓', `已开辟新探索星图「${subMap.name}」，第一颗种子星球已点亮`);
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

  const onboardingAgent = createOnboardingAgent({
    accountManager,
    starMapStore,
    searchTool: exploration.searchTool,
    getModel,
    pushLog,
  });
  const onboardingPrefetchInFlight = new Map();

  async function fetchOAuthMergedBundle(session, { onProgress = null } = {}) {
    const fetchStart = Date.now();
    const { creations, collections, followees, summary } = await zhihuOAuth.fetchOfficialUserData(
      session.accessToken,
      { onProgress },
    );
    const fetchDurationMs = Date.now() - fetchStart;
    pushLog(
      '知乎 OAuth',
      `官方接口拉取完成（创作 ${creations.length} 条、收藏 ${collections.length} 条、关注 ${followees.length} 人）`,
    );
    const merged = [...creations, ...collections];
    if (!merged.length && Array.isArray(followees) && followees.length > 0) {
      for (let i = 0; i < Math.min(followees.length, 15); i += 1) {
        const f = followees[i];
        const name = String(f?.fullname || f?.name || '').trim();
        if (!name) continue;
        const fid = String(f?.urlToken || f?.id || i).trim();
        const headline = String(f?.headline || '').trim();
        merged.push({
          key: `pin:followee_${fid}`,
          contentId: `followee_${fid}`,
          contentType: 'pin',
          kinds: ['collections'],
          title: headline ? `关注知乎创作者「${name}」：${headline}` : `关注知乎创作者「${name}」`,
          summary: headline || `知乎关注创作者 ${name}，代表用户持续关注的知识领域。`,
          author: name,
          url: f?.url || null,
          topics: [{ id: null, name: '知乎关注领域' }],
          voteCount: null,
          commentCount: null,
          sourceReadTime: null,
        });
      }
    }
    return { creations, collections, followees, summary, merged, fetchDurationMs };
  }

  async function runOnboardingOAuthPrefetch(req, { force = false } = {}) {
    ensureAuthenticatedAccount();
    const account = accountManager.getActiveAccount();
    const session = zhihuOAuth.getSession(req);
    if (!session || account?.provider !== 'oauth' || account.id !== session.accountId) {
      return { ok: true, prefetched: false, reason: 'not_oauth' };
    }
    if (!zhihuOAuth.syncAvailable) {
      return { ok: true, prefetched: false, reason: 'sync_unavailable' };
    }
    const existing = await onboardingAgent.readState();
    if (!force && existing.oauthCache?.fetched) {
      return {
        ok: true,
        prefetched: true,
        cached: true,
        summary: existing.oauthCache.summary || null,
        recordCount: existing.oauthCache.records?.length || 0,
      };
    }
    if (onboardingPrefetchInFlight.has(account.key)) {
      return onboardingPrefetchInFlight.get(account.key);
    }
    const task = (async () => {
      try {
        const bundle = await fetchOAuthMergedBundle(session);
        await onboardingAgent.saveOAuthPrefetch({
          records: bundle.merged,
          followees: bundle.followees,
          summary: bundle.summary,
          fetchDurationMs: bundle.fetchDurationMs,
        });
        return {
          ok: true,
          prefetched: true,
          cached: false,
          summary: bundle.summary,
          recordCount: bundle.merged.length,
        };
      } catch (err) {
        pushLog('远地点计划·引导', `预拉取知乎官方收藏失败（将在完成后仅基于已选星域构图）：${err?.message || '未知错误'}`);
        return {
          ok: false,
          prefetched: false,
          error: err?.message || '预拉取知乎收藏失败',
        };
      } finally {
        onboardingPrefetchInFlight.delete(account.key);
      }
    })();
    onboardingPrefetchInFlight.set(account.key, task);
    return task;
  }

  if (autoWatch) {
    starWriterAgent.startWatching();
  }
  if (autoPrewarmStories && accountManager.isAuthenticated()) {
    const startupPrewarmTimer = setTimeout(() => {
      prewarmMissingStories({ reason: 'startup_prewarm' }).catch(() => {});
    }, 120);
    startupPrewarmTimer.unref?.();
  }

  async function buildStatusPayload(req = null) {
    const [modelConfig, collectionState, starMap, planetsData, profile] = await Promise.all([
      llmConfigStore.getPublicConfig(),
      collector.getState(),
      starMapStore.read(),
      planetsDb.read(),
      profileStore.read(),
    ]);
    const oauthSess = req ? zhihuOAuth.getSession(req) : null;
    const authenticated = accountManager.isAuthenticated();
    const activeAccount = accountManager.getActiveAccount();
    return {
      ok: true,
      authenticated,
      activeAccount,
      accounts: accountManager.listAccounts(),
      model: modelConfig,
      oauth: {
        configured: zhihuOAuth.configured && req?.headers.host === oauthLoginHost,
        redirectUri: zhihuOAuth.redirectUri,
        syncAvailable: zhihuOAuth.syncAvailable,
        authenticated: Boolean(oauthSess),
        stateVerified: oauthSess?.stateVerified ?? null,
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

const COMPRESSIBLE_EXTS = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg']);
const staticGzipCache = new Map();

  async function serveStatic(reqPath, res, req = null) {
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
      const ext = path.extname(fullPath).toLowerCase();
      const cacheControl = ext === '.html' ? 'no-cache' : 'public, max-age=3600';
      const acceptsGzip = /\bgzip\b/i.test(String(req?.headers?.['accept-encoding'] || ''));
      if (acceptsGzip && COMPRESSIBLE_EXTS.has(ext)) {
        const cacheKey = `${fullPath}:${info.mtimeMs}:${info.size}`;
        let compressed = staticGzipCache.get(cacheKey);
        if (!compressed) {
          compressed = gzipSync(await readFile(fullPath));
          if (staticGzipCache.size > 128) staticGzipCache.clear();
          staticGzipCache.set(cacheKey, compressed);
        }
        res.writeHead(200, {
          'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          'Content-Encoding': 'gzip',
          Vary: 'Accept-Encoding',
          'Cache-Control': cacheControl,
        });
        res.end(compressed);
        return;
      }
      const content = await readFile(fullPath);
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': cacheControl,
      });
      res.end(content);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
    }
  }

  async function handleRequest(req, res, { host, origin, url, pathname }) {
    try {
      if (req.method === 'GET' && pathname === '/health') {
        return sendJson(res, 200, {
          ok: true,
          status: 'healthy',
          version: '1.0.0',
          uptimeSeconds: Math.round(process.uptime()),
        });
      }

      if (req.method === 'GET' && (pathname === '/workbench' || pathname === '/workbench/' || pathname === '/workbench.html')) {
        res.writeHead(302, { Location: `/${url.search || ''}`, 'Cache-Control': 'no-store' });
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
          configured: zhihuOAuth.configured && host === oauthLoginHost,
          authenticated: Boolean(sess),
          stateVerified: sess?.stateVerified ?? null,
          account: sess ? { accountId: sess.accountId, nickname: sess.nickname } : null,
          redirectUri: zhihuOAuth.redirectUri,
          syncAvailable: zhihuOAuth.syncAvailable,
          loginUrl: '/auth/zhihu/start',
        });
      }

      if (pathname === '/auth/zhihu/start' && ['GET', 'POST'].includes(req.method)) {
        return zhihuOAuth.handleStart(req, res, origin);
      }

      if (req.method === 'GET' && pathname === '/auth/zhihu/callback') {
        if (oauthLoopbackOrigin) return sendJson(res, 404, { error: '页面不存在。' });
        return await handleOAuthCallback(req, res, url);
      }

      if (req.method === 'GET' && pathname === '/auth/zhihu/finish') {
        return await zhihuOAuth.handleFinish(req, res, url, onOAuthAuthenticated);
      }

      if (req.method === 'POST' && pathname === '/auth/zhihu/logout') {
        const session = zhihuOAuth.getSession(req);
        if (!multiUserOAuth) {
          const account = accountManager.getActiveAccount();
          if (account?.provider === 'oauth' && (!session || account.id === session.accountId)) {
            await deactivateAccount('oauth_logout');
          }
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
        sseClients.set(res, accountManager.getActiveAccount()?.key || null);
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
        clearStoryFailureCooldown();
        if (saved?.ready && autoPrewarmStories) {
          prewarmMissingStories({ reason: 'settings_updated' }).catch(() => {});
        }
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
        const requestedSubMapId = url.searchParams.get('subMapId') || null;
        const map = await starMapStore.read();
        const slice = resolveSubMapSlice(map, requestedSubMapId);
        if (!slice.subMap) {
          return sendJson(res, 404, { ok: false, code: 'NO_STARMAP', error: '当前还没有星图数据。' });
        }
        const subMapId = slice.subMap.id;
        const planetCount = slice.planets.length;
        if (planetCount < MIN_STORY_PLANETS) {
          return sendJson(res, 400, {
            ok: false,
            code: 'TOO_FEW_PLANETS',
            minPlanets: MIN_STORY_PLANETS,
            planetCount,
            subMapId,
            subMapName: slice.subMap.name || '',
            error: `群星的秘密尚未被揭晓……当前「${slice.subMap.name || '该星域'}」仅点亮 ${planetCount} 颗知识星球，至少需要点亮 ${MIN_STORY_PLANETS} 颗星球才能编织专属星史。`,
          });
        }
        const currentFingerprint = computeSubMapStoryFingerprint(map, subMapId);
        const cached = await readStoryCache(subMapId);
        if (!cached?.beats?.length || cached.subMapFingerprint !== currentFingerprint) {
          const jobKey = `${storyCacheKey()}::${subMapId}`;
          let generating = inFlightStoryJobs.has(jobKey);
          if (!generating && autoPrewarmStories && accountManager.isAuthenticated()) {
            const { model } = await getModel();
            if (model) {
              scheduleBackgroundStoryRegen([subMapId], {
                force: false,
                reason: 'latest_cache_miss',
                delayMs: 20,
                priority: 'high',
                silent: true,
              });
              generating = true;
            }
          }
          return sendJson(res, 404, {
            ok: false,
            code: cached ? 'STORY_STALE' : 'STORY_NOT_FOUND',
            stale: Boolean(cached),
            generating,
            subMapId,
            planetCount,
            error: cached ? '星图已更新，正在后台重新生成专属星史。' : '正在后台为当前子星图静默生成专属星史。',
          });
        }
        return sendJson(res, 200, { ok: true, ...cached });
      }

      if (req.method === 'POST' && pathname === '/api/story/generate') {
        const body = await readJsonBody(req);
        try {
          const payload = await generateAndCacheStoryForSubMap(body?.subMapId || null, {
            force: Boolean(body?.force),
            background: false,
          });
          return sendJson(res, 200, payload);
        } catch (error) {
          const status = Number.isInteger(error?.status) ? error.status : 502;
          return sendJson(res, status, {
            ok: false,
            code: error?.code || 'STORY_GENERATE_ERROR',
            ...(error?.minPlanets != null ? { minPlanets: error.minPlanets } : {}),
            ...(error?.planetCount != null ? { planetCount: error.planetCount } : {}),
            ...(error?.subMapId ? { subMapId: error.subMapId } : {}),
            ...(error?.subMapName ? { subMapName: error.subMapName } : {}),
            ...(error?.issues ? { issues: error.issues } : {}),
            ...(error?.team ? { team: error.team } : {}),
            ...(error?.ready === false ? { ready: false } : {}),
            error: status === 502 && !error?.code ? formatSafeLlmErrorMessage(error) : (error?.message || formatSafeLlmErrorMessage(error)),
          });
        }
      }

      if (req.method === 'GET' && pathname === '/api/starmap') {
        const map = await starMapStore.read();
        const authenticated = accountManager.isAuthenticated();
        if (authenticated && autoPrewarmStories) {
          prewarmMissingStories({ prioritySubMapId: map?.activeSubMapId || null, reason: 'starmap_loaded' }).catch(() => {});
        }
        return sendJson(res, 200, {
          ...map,
          authenticated,
          activeAccount: accountManager.getActiveAccount(),
        });
      }

      if (req.method === 'POST' && pathname === '/api/starmap/switch') {
        ensureAuthenticatedAccount();
        const body = await readJsonBody(req);
        const updated = await starMapStore.setActiveSubMap(body.subMapId);
        if (autoPrewarmStories) {
          prewarmMissingStories({
            prioritySubMapId: updated?.activeSubMapId || body.subMapId,
            includeAll: false,
            reason: 'submap_switched',
          }).catch(() => {});
        }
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
        // 清理被合并子星图的废弃星史缓存，并在后台立刻重新生成合流后子星图的专属星史
        await deleteStoryCache(body.mergeSubMapId);
        scheduleBackgroundStoryRegen([folded.baseSubMap?.id || body.baseSubMapId], {
          force: true,
          reason: 'submap_folded',
          delayMs: 50,
        });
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
        scheduleBackgroundStoryRegen([targetSubMapId], { force: true, reason: 'submap_renamed' });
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
        scheduleBackgroundStoryRegen([moved.fromSubMapId, moved.toSubMapId || body.targetSubMapId], {
          force: true,
          reason: 'planet_moved',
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

      if (req.method === 'POST' && pathname === '/api/collection/password-verify') {
        const body = await readJsonBody(req);
        const result = await collector.submitPasswordVerification({
          code: String(body?.code || '').trim(),
        });
        if (result.loggedIn) {
          pushLog('数据采集', `账密验证码登录成功（${result.account?.nickname || '知乎'}）`);
        }
        return sendJson(res, 200, result);
      }

      if (req.method === 'POST' && pathname === '/api/collection/password-resend') {
        const result = await collector.resendPasswordVerification();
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
        const session = zhihuOAuth.getSession(req);
        const account = accountManager.getActiveAccount();
        if (!session || account?.provider !== 'oauth' || account.id !== session.accountId) {
          return sendJson(res, 401, { error: '请先在工作台授权当前知乎账号。' });
        }
        if (!zhihuOAuth.syncAvailable) {
          return sendJson(res, 503, { error: '尚未配置知乎开放平台 Access Secret。' });
        }
        if (multiUserOAuth ? runningSyncAccounts.has(account.key) : pipelineState.collection.status === 'running') {
          return sendJson(res, 409, { error: '正在同步，请稍候。' });
        }
        runningSyncAccounts.add(account.key);
        pipelineState.collection.status = 'running';
        pipelineState.collection.error = null;
        broadcast('pipeline.state', pipelineState);
        try {
          const bundle = await fetchOAuthMergedBundle(session, {
            onProgress(info) {
              const expected = Math.max(1, Number(info?.expected) || 1);
              const done = Math.max(0, Number(info?.done) || 0);
              const pct = 2 + Math.round(22 * Math.min(1, done / expected));
              broadcast('sync.progress', {
                phase: 'fetch',
                pct,
                sub: `已接收收藏 ${info?.collections ?? 0} 条 · 收藏夹 ${info?.favlistsDone ?? 0}/${info?.favlistsTotal ?? 0}`,
              });
            },
          });
          const { followees, summary, merged, fetchDurationMs } = bundle;
          if (accountManager.getActiveAccount()?.key !== account.key || zhihuOAuth.getSession(req) !== session) {
            return sendJson(res, 409, { error: '知乎账号已切换，请重新同步。' });
          }
          if (!merged.length) {
            return sendJson(res, 200, { empty: true, summary });
          }
          const result = await collector.syncFromOAuthRecords({
            account: session,
            oauthRecords: merged,
            followees,
            fetchDurationMs,
          });
          return sendJson(res, 200, { syncStats: result.syncStats, summary });
        } catch (err) {
          pipelineState.collection.error = err?.message || '同步失败';
          throw err;
        } finally {
          runningSyncAccounts.delete(account.key);
          if (!multiUserOAuth || runningSyncAccounts.size === 0) {
            pipelineState.collection.status = 'idle';
          }
          broadcast('pipeline.state', pipelineState);
        }
      }

      // ===== 首次登录初始兴趣引导（远地点计划 2091） =====
      if (req.method === 'GET' && pathname === '/api/onboarding/state') {
        ensureAuthenticatedAccount();
        const payload = await onboardingAgent.getPublicState();
        const oauthSess = zhihuOAuth.getSession(req);
        return sendJson(res, 200, {
          ...payload,
          activeAccount: accountManager.getActiveAccount(),
          oauthSyncAvailable: Boolean(oauthSess && zhihuOAuth.syncAvailable),
        });
      }

      if (req.method === 'POST' && pathname === '/api/onboarding/prefetch-oauth') {
        ensureAuthenticatedAccount();
        const body = await readJsonBody(req);
        const result = await runOnboardingOAuthPrefetch(req, { force: Boolean(body?.force) });
        return sendJson(res, 200, result);
      }

      if (req.method === 'POST' && pathname === '/api/onboarding/round') {
        ensureAuthenticatedAccount();
        const body = await readJsonBody(req);
        const result = await onboardingAgent.submitRound({
          round: body?.round,
          selectedDomainIds: Array.isArray(body?.selectedDomainIds) ? body.selectedDomainIds : [],
          customDomains: Array.isArray(body?.customDomains) ? body.customDomains : [],
        });
        return sendJson(res, 200, result);
      }

      if (req.method === 'POST' && pathname === '/api/onboarding/finalize') {
        ensureAuthenticatedAccount();
        const account = accountManager.getActiveAccount();
        const session = zhihuOAuth.getSession(req);
        if (multiUserOAuth ? runningSyncAccounts.has(account.key) : pipelineState.collection.status === 'running') {
          return sendJson(res, 409, { error: '正在生成初始星图，请稍候。' });
        }
        runningSyncAccounts.add(account.key);
        pipelineState.collection.status = 'running';
        pipelineState.collection.error = null;
        broadcast('pipeline.state', pipelineState);
        try {
          broadcast('sync.progress', {
            phase: 'fetch',
            pct: 4,
            sub: '正在汇总三轮星域数据与知乎收藏档案',
          });
          if (onboardingPrefetchInFlight.has(account.key)) {
            await onboardingPrefetchInFlight.get(account.key).catch(() => null);
          } else if (session && account?.provider === 'oauth' && account.id === session.accountId && zhihuOAuth.syncAvailable) {
            const st = await onboardingAgent.readState();
            if (!st.oauthCache?.fetched) {
              await runOnboardingOAuthPrefetch(req).catch(() => null);
            }
          }

          const mergedPack = await onboardingAgent.collectMergedRecordsForFinalize();
          if (!mergedPack.mergedRecords.length) {
            return sendJson(res, 400, { error: '请至少完成一轮兴趣领域选择后再生成星图。' });
          }

          pushLog(
            '远地点计划·构图',
            `已整合知乎收藏/创作 ${mergedPack.oauthCount} 条 + 三轮兴趣初始数据 ${mergedPack.onboardingRecordCount} 条（共 ${mergedPack.mergedRecords.length} 条），开始构建初始星图...`,
          );
          broadcast('sync.progress', {
            phase: 'fetch',
            pct: 18,
            sub: `已汇聚 ${mergedPack.mergedRecords.length} 条初始知识信标，正在编织星域`,
          });

          // 初始引导构图前先清理旧星图残留（如重放 ?reset=1 时），避免新旧星球叠加超标
          await Promise.all([
            userDb.clear(),
            planetsDb.clear(),
            starMapStore.clear(),
            profileStore.clear(),
            clearAccountStoryCache(),
          ]);

          const targetAccount = session && account?.provider === 'oauth' && account.id === session.accountId
            ? { ...session, provider: 'oauth' }
            : account;
          const result = await collector.syncFromOAuthRecords({
            account: targetAccount,
            oauthRecords: mergedPack.mergedRecords,
            followees: mergedPack.followees,
            fetchDurationMs: mergedPack.fetchDurationMs,
          });
          await onboardingAgent.markCompleted();
          const finalMap = await starMapStore.read();
          return sendJson(res, 200, {
            ok: true,
            syncStats: result.syncStats,
            summary: {
              oauthCount: mergedPack.oauthCount,
              onboardingRecordCount: mergedPack.onboardingRecordCount,
              totalMergedCount: mergedPack.mergedRecords.length,
              oauthSummary: mergedPack.oauthSummary,
              planetsCount: finalMap.planets?.length || 0,
              galaxiesCount: finalMap.galaxies?.length || 0,
            },
          });
        } catch (err) {
          pipelineState.collection.error = err?.message || '初始星图构建失败';
          throw err;
        } finally {
          runningSyncAccounts.delete(account.key);
          if (!multiUserOAuth || runningSyncAccounts.size === 0) {
            pipelineState.collection.status = 'idle';
          }
          broadcast('pipeline.state', pipelineState);
        }
      }

      if (req.method === 'POST' && pathname === '/api/onboarding/reset') {
        ensureAuthenticatedAccount();
        await onboardingAgent.resetState();
        return sendJson(res, 200, {
          ok: true,
          state: await onboardingAgent.getPublicState(),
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
        await Promise.all([
          userDb.clear(),
          planetsDb.clear(),
          starMapStore.clear(),
          profileStore.clear(),
          onboardingAgent.resetState(),
          clearAccountStoryCache(),
        ]);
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

      if (req.method === 'GET' && (pathname === '/onboarding' || pathname === '/onboarding/')) {
        return await serveStatic('/onboarding.html', res, req);
      }

      if (req.method === 'GET') {
        return await serveStatic(pathname, res, req);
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
  }

  const server = createServer(async (req, res) => {
    try {
      const host = req.headers.host || '127.0.0.1:3300';
      const origin = host === oauthHost ? zhihuOAuth.publicOrigin : `http://${host}`;
      const url = new URL(req.url || '/', origin);
      const pathname = url.pathname;
      if (multiUserOAuth) {
        const needsAccountScope = pathname.startsWith('/api/') || pathname.startsWith('/auth/');
        const oauthSess = needsAccountScope ? zhihuOAuth.getSession(req) : null;
        const scopeCtx = oauthSess
          ? await accountManager.ensureAccountStores({
              id: oauthSess.accountId,
              nickname: oauthSess.nickname,
              provider: 'oauth',
            })
          : null;
        return await accountManager.runWithAccount(scopeCtx, () => handleRequest(req, res, { host, origin, url, pathname }));
      }
      return await handleRequest(req, res, { host, origin, url, pathname });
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
    for (const res of sseClients.keys()) {
      try {
        res.write(': keepalive\n\n');
      } catch {
        sseClients.delete(res);
      }
    }
  }, 25_000);
  heartbeat.unref?.();

  async function close() {
    appClosed = true;
    for (const timer of pendingStoryTimers.values()) {
      clearTimeout(timer);
    }
    pendingStoryTimers.clear();
    bgStoryQueue.length = 0;
    clearInterval(heartbeat);
    abortActiveChatStreams();
    starWriterAgent.stopWatching();
    for (const res of sseClients.keys()) {
      try {
        res.end();
      } catch {
        // ignore
      }
    }
    sseClients.clear();
    await collector.close();
    await new Promise((resolve) => server.close(() => resolve()));
  }

  return {
    server,
    accountManager,
    zhihuOAuth,
    handleOAuthCallback,
    userDb,
    planetsDb,
    starMapStore,
    profileStore,
    llmConfigStore,
    collector,
    exploration,
    onboardingAgent,
    profileAgent,
    converterAgent,
    starWriterAgent,
    prewarmMissingStories,
    close,
  };
}
