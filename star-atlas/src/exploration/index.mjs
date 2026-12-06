// 「星球探索」功能模块总入口（模块化支持多个子模块：跃迁 warp + 开拓 frontier + 拓星阅读引导 pioneer + 侧栏伴读 reader_chat）
import { createFrontierAgent } from './frontier-agent.mjs';
import { createPioneerAgent } from './pioneer-agent.mjs';
import { createReaderChatAgent } from './reader-chat-agent.mjs';
import { createInAppReaderService } from './reader-service.mjs';
import { createWarpAgent } from './warp-agent.mjs';
import { createZhihuSearchTool } from './zhihu-search.mjs';

export function createPlanetExplorationModule({
  starMapStore,
  planetsDb,
  userDb,
  profileStore = null,
  collector,
  getModel,
  getAccessSecret,
  getActiveAccountKey = null,
  getActiveAccount = null,
  searchToolOverride = null,
  wikiFetchImpl = fetch,
  enableWikiFallback = true,
  onWarpPipelineTrigger,
  onFrontierSubMapCreated,
} = {}) {
  const searchTool =
    searchToolOverride ||
    createZhihuSearchTool({
      getAccessSecret,
      collector,
    });

  const warpAgent = createWarpAgent({
    starMapStore,
    planetsDb,
    searchTool,
    getModel,
  });

  const readerService = createInAppReaderService({ collector, getActiveAccountKey, getActiveAccount });

  const frontierAgent = createFrontierAgent({
    searchTool,
    starMapStore,
    planetsDb,
    userDb,
    getModel,
    onSubMapCreated: onFrontierSubMapCreated,
  });

  const pioneerAgent = createPioneerAgent({
    searchTool,
    readerService,
    warpAgent,
    frontierAgent,
    starMapStore,
    userDb,
    getModel,
    getActiveAccountKey,
    onWarpPipelineTrigger,
  });

  const readerChatAgent = createReaderChatAgent({
    getModel,
    searchTool,
    readerService,
    pioneerAgent,
    starMapStore,
    profileStore,
    getActiveAccountKey,
    wikiFetchImpl,
    enableWikiFallback,
  });

  async function proposeWarp({ planetId, signal } = {}) {
    return warpAgent.propose({ planetId, signal });
  }

  async function selectWarp({ warpId, targetKey, targetOverride = null, waitForPipeline = false } = {}) {
    let originPlanet = null;
    let target = targetOverride;

    if (warpId && targetKey) {
      const hit = warpAgent.getTarget(warpId, targetKey);
      if (hit) {
        originPlanet = hit.session.originPlanet;
        target = hit.target;
      }
    }
    if (!target || !target.title) {
      throw Object.assign(new Error('未找到对应的跃迁目标，请重新发起跃迁探索。'), { status: 404 });
    }

    // 1. 使用与采集模块一体化的知乎登录会话在站内拉取完整帖子内容
    const loaded = await readerService.loadPost(target);

    // 若起点星球位于「开拓」探索子星图内，则将新帖绑定到同一子星图与起点星球，跃迁后直接在同一探索星图内点亮新星球！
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

    // 2. 立刻将该帖子写入用户数据库（user-db.json）
    await userDb.upsertRecords([loaded.userDbRecord], {
      accountNickname: loaded.viewer.nickname || null,
    });

    // 3. 立刻启动一次完整的星图生成流程（画像 + 数据转换 -> 星球库 -> 星图写入 Agent -> 3D 星图）
    let pipelineResult = null;
    if (onWarpPipelineTrigger) {
      const pipelinePromise = onWarpPipelineTrigger({
        originPlanet,
        article: loaded.article,
        record: loaded.userDbRecord,
      });
      if (waitForPipeline) {
        pipelineResult = await pipelinePromise;
      } else {
        pipelinePromise.catch(() => {});
      }
    }

    return {
      originPlanet,
      viewer: loaded.viewer,
      fullContentLoaded: loaded.fullContentLoaded,
      requiresLogin: loaded.requiresLogin,
      article: loaded.article,
      pipelineTriggered: Boolean(onWarpPipelineTrigger),
      ...(pipelineResult ? { pipelineResult } : {}),
    };
  }

  async function reloadPost(target) {
    if (!target || (!target.contentId && !target.url)) {
      throw Object.assign(new Error('缺少帖子标识，无法重新加载。'), { status: 400 });
    }
    const loaded = await readerService.loadPost(target);
    return {
      viewer: loaded.viewer,
      fullContentLoaded: loaded.fullContentLoaded,
      requiresLogin: loaded.requiresLogin,
      article: loaded.article,
    };
  }

  return {
    subModules: ['warp', 'frontier', 'pioneer', 'reader_chat'],
    searchTool,
    proposeWarp,
    selectWarp,
    reloadPost,
    resetSessionState: () => {
      frontierAgent.clearAll?.();
      pioneerAgent.clearSessions?.();
      warpAgent.clearSessions?.();
      readerService.clearCache?.();
      readerChatAgent.clearState?.();
    },
    listHotTopics: (opts) => frontierAgent.listHotTopics(opts),
    startFrontier: (opts) => frontierAgent.startProactive(opts),
    recordNewDomainSuggestions: (opts) => frontierAgent.recordNewDomainSuggestions(opts),
    startFrontierFromSuggestion: (id) => frontierAgent.startFromSuggestion(id),
    dismissFrontierSuggestion: (id) => frontierAgent.dismissSuggestion(id),
    getFrontierSuggestions: () => frontierAgent.getSuggestions(),
    startPioneer: (opts) => pioneerAgent.startSession(opts),
    submitPioneerSurvey: (opts) => pioneerAgent.submitSurvey(opts),
    reloadPioneerArticle: (opts) => pioneerAgent.reloadSessionArticle(opts),
    completePioneer: (opts) => pioneerAgent.completeSession(opts),
    getPioneerSession: (id) => pioneerAgent.getSession(id),
    chatReader: (payload, opts) => readerChatAgent.runChat(payload, opts),
    formatReaderChatError: (err) => readerChatAgent.formatSafeError(err),
  };
}
