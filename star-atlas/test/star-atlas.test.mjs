import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createStarAtlasApp } from '../src/app.mjs';
import { collectSelectedData } from '../src/collector/zhihu-sources.mjs';
import { contentUrl, createDetailCache } from '../src/collector/history-data.mjs';
import { HISTORY_LIMIT, PART_LIMIT } from '../src/collector/record-ranking.mjs';
import { createPlanetsDatabase, PLANETS_DB_FORMAT_DECLARATION } from '../src/db/planets-db.mjs';
import { createStarMapStore } from '../src/db/star-map-store.mjs';
import { createUserDatabase, USER_DB_FORMAT_DECLARATION } from '../src/db/user-db.mjs';
import { computeVisualMetricsFromWeight, createStarWriterAgent } from '../src/agents/star-writer-agent.mjs';
import { convertRecordsWithFallbackRules } from '../src/agents/converter-agent.mjs';

async function withTempDir(fn) {
  const dir = await mkdtemp(path.join(tmpdir(), 'star-atlas-test-'));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('用户数据库与星球数据库均包含前置格式声明且支持原子读写与自增编号', async () => {
  await withTempDir(async (dir) => {
    const userDb = createUserDatabase(path.join(dir, 'user-db.json'));
    const planetsDb = createPlanetsDatabase(path.join(dir, 'planets-db.json'));

    await userDb.ensureInitialized();
    await planetsDb.ensureInitialized();

    const rawUser = JSON.parse(await readFile(userDb.filePath, 'utf8'));
    assert.equal(rawUser.$formatDeclaration.database, USER_DB_FORMAT_DECLARATION.database);
    assert.equal(Object.keys(rawUser)[0], '$formatDeclaration', '格式声明应位于用户数据库最前置字段');
    assert.equal(rawUser.schemaVersion, 3);

    const rawPlanets = JSON.parse(await readFile(planetsDb.filePath, 'utf8'));
    assert.equal(rawPlanets.$formatDeclaration.database, PLANETS_DB_FORMAT_DECLARATION.database);
    assert.equal(Object.keys(rawPlanets)[0], '$formatDeclaration', '格式声明应位于星球数据库最前置字段');

    const { added } = await planetsDb.addPlanets([
      {
        domain: '人工智能',
        knowledgePoint: 'GRPO 组内相对策略优化',
        summary: '通过组内相对奖励归一化替代 Critic 价值网络以降低显存开销。',
        weight: 88,
      },
      {
        domain: '物理学',
        knowledgePoint: '量子无通信定理',
        summary: '约化密度矩阵不受远端测量基选择影响，因果律在量子纠缠下依然严格成立。',
        weight: 76,
      },
    ]);

    assert.equal(added.length, 2);
    assert.equal(added[0].id, 'PL-0001');
    assert.equal(added[1].id, 'PL-0002');
    assert.equal(added[0].status, 'pending');
  });
});

test('采集并发加速基准：模拟 50 条初次采集显著低于 15 秒，增量同步显著低于 10 秒', async () => {
  await withTempDir(async (dir) => {
    const now = Math.floor(Date.now() / 1000);
    const items50 = Array.from({ length: 50 }, (_, idx) => ({
      data: {
        header: { title: `知识点测试文章 ${idx + 1}` },
        content: { summary: `关于计算机系统与算法优化的深度解析 ${idx + 1}`, author_name: '作者' },
        extra: { content_token: String(1000 + idx), content_type: 'answer', read_time: now - idx * 60 },
      },
    }));

    let detailRequests = 0;
    const mockGateway = {
      async request(urlPath) {
        if (urlPath.includes('read_history')) {
          return { data: items50, paging: { is_end: true } };
        }
        // 模拟每次详情网络耗时 100ms（原串行 1000ms+100ms 需 55 秒，并发 6 路仅需 ~1.5 秒）
        detailRequests += 1;
        await new Promise((r) => setTimeout(r, 100));
        const id = urlPath.split('/').pop().split('?')[0];
        return {
          id,
          voteup_count: 120,
          comment_count: 18,
          excerpt: `关于系统优化的详细摘要 ${id}`,
          question: { title: `知识点测试文章 ${id}`, topics: [{ id: 'ai', name: '人工智能' }] },
        };
      },
    };

    const cache = createDetailCache(path.join(dir, 'detail-cache.json'));
    const t0 = Date.now();
    const initial = await collectSelectedData(
      mockGateway,
      { id: 'u1', slug: 'u1' },
      { history: true, likes: false, collections: false, knowledgeFilter: true, fetchFullText: false },
      { cache, concurrency: 6, batchPauseMs: 50, enrichBudgetMs: 8000 },
    );
    const initialMs = Date.now() - t0;

    assert.equal(initial.items.length, 50);
    assert.equal(initial.mode, 'initial');
    assert.ok(initialMs < 15_000, `初次 50 条采集应 <= 15s，实际 ${initialMs}ms`);
    assert.ok(detailRequests > 0);

    // 增量同步（全部命中已有记录，应极速完成且不再重复请求详情）
    const prevDetailCalls = detailRequests;
    const t1 = Date.now();
    const incremental = await collectSelectedData(
      mockGateway,
      { id: 'u1', slug: 'u1' },
      { history: true, likes: false, collections: false, knowledgeFilter: true, fetchFullText: false },
      { cache, previous: { records: initial.items }, concurrency: 6, batchPauseMs: 50, enrichBudgetMs: 4000 },
    );
    const incMs = Date.now() - t1;

    assert.equal(incremental.mode, 'incremental');
    assert.equal(incremental.items.length, 50);
    assert.equal(detailRequests, prevDetailCalls, '增量同步应复用已有记录不发多余详情请求');
    assert.ok(incMs < 10_000, `增量同步应 <= 10s，实际 ${incMs}ms`);
  });
});

test('数据转换规则：严格过滤网文与日常噪音并提炼知识点', () => {
  const sampleRecords = [
    {
      key: 'answer:1',
      title: '从 PPO 到 GRPO：DeepSeek-R1 为什么能用组内相对优势替代 Critic 网络？',
      summary: '对比 Actor-Critic 与 GRPO 组内归一化奖励估计，说明 KL 散度约束如何防止策略坍缩。',
      topics: [{ name: '强化学习' }, { name: 'AI' }],
      weight: 5.4,
    },
    {
      key: 'answer:2',
      title: '穿越回古代带着无限超市系统，第一天怎么震惊皇帝？',
      summary: '我穿越过去刚绑定系统就掏出一瓶冰镇可乐，皇帝当场封我为镇国公。',
      topics: [{ name: '网文' }, { name: '爽文' }],
      weight: 4.1,
    },
    {
      key: 'pin:3',
      title: '晒一下今天的午饭日常，楼下黄焖鸡真香',
      summary: '今天心情不错，吃完午饭去喝了杯冰美式。',
      topics: [{ name: '日常' }],
      weight: 2.0,
    },
  ];

  const { planets, discarded } = convertRecordsWithFallbackRules(sampleRecords);
  assert.equal(planets.length, 1);
  assert.equal(discarded.length, 2);
  assert.equal(planets[0].domain, '人工智能');
  assert.ok(!planets[0].knowledgePoint.includes('？'), '提炼知识点不应直接照搬疑问句帖子标题');
});

test('星图写入 Agent：语义领域归并（AI=人工智能）、动态新开星系、分支同色异色、跨分支连线与权重单调视觉映射', async () => {
  await withTempDir(async (dir) => {
    const planetsDb = createPlanetsDatabase(path.join(dir, 'planets-db.json'));
    const starMapStore = createStarMapStore(path.join(dir, 'star-map.json'));
    await planetsDb.ensureInitialized();
    await starMapStore.ensureInitialized();

    const writer = createStarWriterAgent({
      planetsDb,
      starMapStore,
      getModel: async () => ({ model: null, modelName: null }),
    });
    writer.startWatching();

    // 1. 写入两条同属人工智能（但一条标“人工智能”，一条标“AI”！）且属于不同分支的知识点 + 一条同分支知识点
    await planetsDb.addPlanets([
      {
        domain: '人工智能',
        knowledgePoint: '视觉语言投影对齐',
        summary: '通过投影层与高分辨率切片将图像 Token 对齐到语言模型隐空间。',
        weight: 92,
      },
      {
        domain: 'AI',
        knowledgePoint: 'CLIP 图文对比学习',
        summary: '使用对称 InfoNCE 损失构造多模态图文共享嵌入空间。',
        weight: 60,
      },
      {
        domain: 'AI',
        knowledgePoint: 'GRPO 组内相对策略优化',
        summary: '在强化学习中用组内相对奖励归一化替代 Critic 价值网络并引入 KL 散度约束。',
        weight: 86,
      },
    ]);
    await writer.processPending();

    let map = await starMapStore.read();
    // 语义归并校验：虽然领域字段一个是“人工智能”、两个是“AI”，但只能有 1 个星系！
    assert.equal(map.galaxies.length, 1, '语义相同的“人工智能”与“AI”必须归入同一个星系');
    assert.equal(map.planets.length, 3);

    const vlm = map.planets.find((p) => p.knowledgePoint === '视觉语言投影对齐');
    const clip = map.planets.find((p) => p.knowledgePoint === 'CLIP 图文对比学习');
    const grpo = map.planets.find((p) => p.knowledgePoint === 'GRPO 组内相对策略优化');

    // 同分支同色校验
    assert.equal(vlm.branchId, clip.branchId, '两条多模态知识点应归入同一分支');
    assert.deepEqual(vlm.color, clip.color, '同分支星球颜色必须完全一致');

    // 不同分支异色校验
    assert.notEqual(vlm.branchId, grpo.branchId, '多模态与强化学习应划分为不同分支');
    assert.notDeepEqual(vlm.color, grpo.color, '不同分支星球颜色必须不同');

    // 当前暂取消大小和亮度区分：所有星球 sizeFactor 与 brightness 保持统一（weight 仍如实保留）
    assert.equal(vlm.sizeFactor, 1, '当前暂取消大小区分，所有星球 sizeFactor 统一为 1');
    assert.equal(clip.sizeFactor, 1);
    assert.equal(vlm.brightness, 1, '当前暂取消亮度区分，所有星球 brightness 统一为 1');
    assert.equal(clip.brightness, 1);
    const lowM = computeVisualMetricsFromWeight(20);
    const highM = computeVisualMetricsFromWeight(95);
    assert.equal(lowM.sizeFactor, highM.sizeFactor);
    assert.equal(lowM.brightness, highM.brightness);

    // 2. 写入一个全新领域（数学与信息论，且与 GRPO 共享 KL 散度概念）-> 应开辟第 2 个星系并产生跨分支连线
    await planetsDb.addPlanets([
      {
        domain: '数学与信息论',
        knowledgePoint: '香农信息熵与 KL 散度',
        summary: '刻画信息不确定度与概率分布差异的相对熵 KL 散度，是交叉熵与策略约束的核心。',
        weight: 84,
      },
    ]);
    await writer.processPending();

    map = await starMapStore.read();
    assert.equal(map.galaxies.length, 2, '明显属于尚不存在的新领域时应开辟新星系');
    const crossLinks = map.links.filter((l) => l.crossBranch);
    assert.ok(crossLinks.length >= 1, '应支持不同分支/领域间确有关联的知识点连线');

    // 3. 再次写入同属新领域（但字面写“概率论”）-> 应归入刚开辟的第 2 个星系，而不新开第 3 个星系
    await planetsDb.addPlanets([
      {
        domain: '概率论',
        knowledgePoint: '贝叶斯后验更新',
        summary: '结合先验概率与似然比对事件置信度进行动态更新。',
        weight: 70,
      },
    ]);
    await writer.processPending();

    map = await starMapStore.read();
    assert.equal(map.galaxies.length, 2, '后续同语义领域知识点应自动归入已有星系');
    assert.equal(map.planets.length, 5);

    // 4. 验证直接修改 planets-db.json 文件也能触发监听写入
    const diskJson = JSON.parse(await readFile(planetsDb.filePath, 'utf8'));
    diskJson.records.push({
      id: 'PL-0099',
      domain: '生物医学',
      knowledgePoint: 'CRISPR-Cas9 基因编辑',
      summary: '通过引导 RNA 与 PAM 序列精准定位并切割目标 DNA 双链。',
      weight: 80,
      status: 'pending',
    });
    await writeFile(planetsDb.filePath, JSON.stringify(diskJson, null, 2), 'utf8');
    await writer.processPending();

    map = await starMapStore.read();
    assert.equal(map.galaxies.length, 3, '外部写入全新领域后应实时开辟第 3 个星系');
    assert.ok(map.planets.some((p) => p.id === 'PL-0099'));

    writer.stopWatching();
  });
});

test('服务端统一模型模式：访客使用默认 DeepSeek，无法读取密钥或更改模型', async (t) => {
  const managedEnv = {
    STAR_ATLAS_MANAGED_MODEL: '1',
    AGENT_BASE_URL: '',
    AGENT_MODEL: '',
    AGENT_API_KEY: 'synthetic-managed-key',
  };
  const previousEnv = Object.fromEntries(Object.keys(managedEnv).map((key) => [key, process.env[key]]));
  t.after(() => {
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  Object.assign(process.env, managedEnv);

  await withTempDir(async (dir) => {
    const oldConfig = { baseURL: 'http://127.0.0.1:1/v1', modelName: 'local-model' };
    const oldKey = 'synthetic-local-key';
    await Promise.all([
      writeFile(path.join(dir, 'settings.json'), JSON.stringify(oldConfig)),
      writeFile(path.join(dir, 'secrets.json'), JSON.stringify({ apiKey: oldKey })),
    ]);
    const app = await createStarAtlasApp({
      dataDir: path.join(dir, 'data'),
      secretsDir: dir,
      autoWatch: false,
    });

    try {
      await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
      const base = `http://127.0.0.1:${app.server.address().port}`;
      const current = await fetch(`${base}/api/settings`);
      assert.equal(current.status, 200);
      const raw = await current.text();
      const config = JSON.parse(raw);
      assert.equal(config.managed, true);
      assert.equal(config.baseURL, 'https://api.deepseek.com/v1');
      assert.equal(config.modelName, 'deepseek-flash');
      assert.equal(config.ready, true);
      assert.equal(config.apiKeyConfigured, true);
      assert.ok(!raw.includes(managedEnv.AGENT_API_KEY));
      assert.ok(!raw.includes(oldKey));

      for (const route of ['/api/settings', '/api/settings/test']) {
        const response = await fetch(`${base}${route}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(oldConfig),
        });
        assert.equal(response.status, 403, route);
        await response.text();
      }
      const unchanged = await fetch(`${base}/api/settings`).then((response) => response.json());
      assert.deepEqual(unchanged, config);
    } finally {
      await app.close();
    }
  });
});

test('端到端 HTTP 服务：演示采集 -> 用户库 -> 画像 Agent + 数据转换 Agent -> 星球库 -> 星图写入 Agent 全链路闭环', async () => {
  await withTempDir(async (dir) => {
    const app = await createStarAtlasApp({
      dataDir: path.join(dir, 'data'),
      secretsDir: path.join(dir, '.data'),
      getModelOverride: async () => ({ model: null, modelName: null }),
    });

    await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const port = app.server.address().port;
    const base = `http://127.0.0.1:${port}`;

    try {
      // 第一轮演示采集（初次）
      const sync1 = await fetch(`${base}/api/collection/sync-demo`, { method: 'POST' }).then((r) => r.json());
      assert.equal(sync1.syncStats.mode, 'initial');
      assert.equal(sync1.syncStats.withinBudget, true);

      const [userDb, planetsDb, starMap, profileRes] = await Promise.all([
        fetch(`${base}/api/user-db`).then((r) => r.json()),
        fetch(`${base}/api/planets`).then((r) => r.json()),
        fetch(`${base}/api/starmap`).then((r) => r.json()),
        fetch(`${base}/api/profile`).then((r) => r.json()),
      ]);

      assert.ok(userDb.$formatDeclaration, '用户库接口返回包含前置格式说明');
      assert.ok(planetsDb.$formatDeclaration, '星球库接口返回包含前置格式说明');
      assert.ok(profileRes.profile?.summary, '采集结束后画像 Agent 自动同步生成画像');
      assert.ok(planetsDb.records.length >= 10, '数据转换 Agent 应提炼出有效知识星球');
      assert.ok(
        planetsDb.records.every((r) => !/穿越|黄焖鸡|明星直播|笑死我了/.test(r.knowledgePoint)),
        '星球库不得包含网文/日常/八卦噪音',
      );
      assert.equal(starMap.planets.length, planetsDb.records.length, '星图写入 Agent 应实时将全部星球写入 3D 星图');
      assert.ok(starMap.galaxies.length >= 3, '多领域数据应自动划分出合理数量的星系');
      assert.ok(planetsDb.records.every((r) => r.status === 'placed'));
      assert.ok(
        planetsDb.records.every((r) => Array.isArray(r.sources) && r.sources.length >= 1 && r.sources[0].title),
        '每颗从帖子归纳出的星球都应携带结构化出处（sources）',
      );
      assert.ok(
        starMap.planets.every((p) => Array.isArray(p.sources) && p.sources.length >= 1 && p.sources[0].title),
        '星图节点应透传结构化出处供详情卡展示',
      );

      // 第二轮演示采集（增量：新增 AI 同义领域与全新生物医学领域）
      const prevGalaxies = starMap.galaxies.length;
      const sync2 = await fetch(`${base}/api/collection/sync-demo`, { method: 'POST' }).then((r) => r.json());
      assert.equal(sync2.syncStats.mode, 'incremental');
      assert.equal(sync2.syncStats.withinBudget, true);

      const starMap2 = await fetch(`${base}/api/starmap`).then((r) => r.json());
      assert.ok(starMap2.planets.length > starMap.planets.length, '增量同步应新增星球');
      assert.equal(starMap2.galaxies.length, prevGalaxies + 1, '新增的 AI 归入已有星系，仅生物医学新开 1 个星系');

      // 手动通过 API 写入一条领域写为“AI”的知识点，验证实时落星图且不重复建星系
      const manual = await fetch(`${base}/api/planets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          domain: 'AI',
          knowledgePoint: 'FlashAttention IO 感知分块计算',
          summary: '通过 SRAM 分块融合 Softmax 减少 HBM 显存读写，实现线性显存复杂度的精确注意力。',
          weight: 94,
        }),
      }).then((r) => r.json());

      assert.equal(manual.added.length, 1);
      assert.equal(manual.writerResult.totalGalaxies, starMap2.galaxies.length, '手动写入“AI”应语义归入已有人工智能星系');
    } finally {
      await app.close();
    }
  });
});

test('星球探索 · 跃迁子模块：联想检索 3 个高互动知识帖 -> 选中后站内阅读 + 写入用户库 + 立刻生成新星球', async () => {
  await withTempDir(async (dir) => {
    const mockSearchTool = {
      hasOfficialSecret: () => true,
      async search(query) {
        return {
          provider: 'mock_official',
          query,
          items: [
            {
              key: 'article:9001',
              contentId: '9001',
              contentType: 'article',
              title: 'FlashAttention-3 异步流水线与 FP8 量化原理深度解析',
              excerpt: '利用 Hopper GPU 的 TMA 与 WGMMA 异步重叠计算和访存，使注意力算子算力利用率大幅提升。',
              url: 'https://zhuanlan.zhihu.com/p/9001',
              author: 'GPU 架构师',
              authorBadge: '深度学习系统研究员',
              voteCount: 3200,
              commentCount: 280,
              viewCount: 95000,
              rankingScore: 0.96,
            },
            {
              key: 'answer:9002',
              contentId: '9002',
              contentType: 'answer',
              title: 'Speculative Decoding（投机解码）如何做到大模型无损推理加速？',
              excerpt: '通过小草稿模型生成候选 Token 并由目标大模型并行一次前向校验，严格保持采样分布等价。',
              url: 'https://www.zhihu.com/answer/9002',
              author: '推理引擎作者',
              voteCount: 2450,
              commentCount: 190,
              viewCount: 68000,
              rankingScore: 0.92,
            },
            {
              key: 'article:9003',
              contentId: '9003',
              contentType: 'article',
              title: 'Ring Attention 分布式超长上下文注意力通信隐藏机制',
              excerpt: '将长序列切分至多卡环形传递 KV 块，在计算局部注意力的同时异步重叠通信延迟。',
              url: 'https://zhuanlan.zhihu.com/p/9003',
              author: '分布式训练工程师',
              voteCount: 1850,
              commentCount: 132,
              viewCount: 54000,
              rankingScore: 0.89,
            },
            {
              key: 'pin:9999',
              contentId: '9999',
              contentType: 'pin',
              title: '穿越回古代带着无限超市系统爽文',
              excerpt: '爽文日常吃瓜。',
              url: 'https://www.zhihu.com/pin/9999',
              author: '水帖',
              voteCount: 50000,
              commentCount: 1000,
              rankingScore: 0.99,
            },
          ],
        };
      },
    };

    const app = await createStarAtlasApp({
      dataDir: path.join(dir, 'data'),
      secretsDir: path.join(dir, '.data'),
      getModelOverride: async () => ({ model: null, modelName: null }),
      searchToolOverride: mockSearchTool,
    });

    await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${app.server.address().port}`;

    try {
      // 先准备初始星图
      await fetch(`${base}/api/collection/sync-demo`, { method: 'POST' });
      const beforeMap = await (await fetch(`${base}/api/starmap`)).json();
      const beforeUserDb = await (await fetch(`${base}/api/user-db`)).json();
      const originPlanet = beforeMap.planets[0];

      // 1. 发起「跃迁」联想检索
      const warpSession = await fetch(`${base}/api/exploration/warp/propose`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ planetId: originPlanet.id }),
      }).then((r) => r.json());

      assert.ok(warpSession.warpId);
      assert.equal(warpSession.targets.length, 3, '应选出 3 个最符合条件的跃迁目标');
      assert.ok(
        warpSession.targets.every((t) => t.title && t.briefSummary && t.knowledgeGain && !/爽文/.test(t.title)),
        '每个跃迁目标必须包含标题、最简明摘要、阅读收获且已过滤非知识噪音',
      );

      // 2. 选择第一个跃迁目标 -> 站内打开正文 + 写入用户库 + 立即触发新星球生成流程
      const chosen = warpSession.targets[0];
      const selectRes = await fetch(`${base}/api/exploration/warp/select`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ warpId: warpSession.warpId, targetKey: chosen.key, waitForPipeline: true }),
      }).then((r) => r.json());

      assert.equal(selectRes.article.title, chosen.title);
      assert.ok(selectRes.article.contentHtml.length > 0, '站内阅读器应返回可直接渲染的 HTML 正文');
      assert.equal(selectRes.pipelineTriggered, true);

      const afterUserDb = await (await fetch(`${base}/api/user-db`)).json();
      assert.ok(
        afterUserDb.records.some((r) => r.key === chosen.key),
        '选中跃迁目标后必须立刻写入用户数据库',
      );
      assert.equal(afterUserDb.records.length, beforeUserDb.records.length + 1);

      const afterMap = await (await fetch(`${base}/api/starmap`)).json();
      assert.ok(afterMap.planets.length >= beforeMap.planets.length + 1, '新增跃迁帖子后必须立刻生成并写入新星球');
      const newPlanet = afterMap.planets.find((p) => (p.sources || []).some((s) => s.key === chosen.key));
      assert.ok(newPlanet, '新生成的星球应携带跃迁帖子的出处信息');
    } finally {
      await app.close();
    }
  });
});

test('星球探索 · 开拓子模块与多子星图切换：热点话题+换一批 / 自选主题 / 同步新领域触发 / 迷雾星图内持续跃迁驱散迷雾', async () => {
  await withTempDir(async (dir) => {
    let searchCall = 0;
    const mockSearchTool = {
      hasOfficialSecret: () => true,
      async search(query) {
        searchCall += 1;
        const idBase = 7000 + searchCall * 10;
        return {
          provider: 'mock_official',
          query,
          items: [
            {
              key: `article:${idBase + 1}`,
              contentId: String(idBase + 1),
              contentType: 'article',
              title: `${query.split(' ')[0]} 核心机制与前沿突破深度解析 ${searchCall}`,
              excerpt: `系统讲解 ${query} 的底层物理/工程原理与最新实验结果，适合作为该领域知识起点。`,
              url: `https://zhuanlan.zhihu.com/p/${idBase + 1}`,
              author: '前沿科普作者',
              voteCount: 2200 + searchCall * 50,
              commentCount: 160,
              rankingScore: 0.94,
            },
            {
              key: `answer:${idBase + 2}`,
              contentId: String(idBase + 2),
              contentType: 'answer',
              title: `${query.split(' ')[0]} 进阶技术路线对比与开放难题 ${searchCall}`,
              excerpt: `对比不同路线在可扩展性、成本与稳定性上的权衡。`,
              url: `https://www.zhihu.com/answer/${idBase + 2}`,
              author: '一线研究员',
              voteCount: 1650,
              commentCount: 112,
              rankingScore: 0.9,
            },
            {
              key: `article:${idBase + 3}`,
              contentId: String(idBase + 3),
              contentType: 'article',
              title: `${query.split(' ')[0]} 工程实践与关键瓶颈拆解 ${searchCall}`,
              excerpt: `总结真实工程落地中面临的核心挑战与解决范式。`,
              url: `https://zhuanlan.zhihu.com/p/${idBase + 3}`,
              author: '系统架构师',
              voteCount: 1320,
              commentCount: 95,
              rankingScore: 0.87,
            },
            {
              key: `pin:${idBase + 9}`,
              contentId: String(idBase + 9),
              contentType: 'pin',
              title: '某明星八卦离婚热搜吃瓜爽文',
              excerpt: '娱乐吃瓜八卦。',
              url: `https://www.zhihu.com/pin/${idBase + 9}`,
              author: '营销号',
              voteCount: 99999,
              commentCount: 5000,
              rankingScore: 0.99,
            },
          ],
        };
      },
    };

    const app = await createStarAtlasApp({
      dataDir: path.join(dir, 'data'),
      secretsDir: path.join(dir, '.data'),
      getModelOverride: async () => ({ model: null, modelName: null }),
      searchToolOverride: mockSearchTool,
    });

    await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${app.server.address().port}`;

    try {
      // 1. 第一轮演示同步 -> 验证按领域亲缘关系自动划分为多张子星图 + 支持切换
      await fetch(`${base}/api/collection/sync-demo`, { method: 'POST' });
      const map1 = await (await fetch(`${base}/api/starmap`)).json();
      assert.ok(map1.subMaps.length >= 2, `相近领域应划分为多张子星图，实际 ${map1.subMaps.length}`);
      assert.ok(map1.activeSubMapId, '应存在默认激活子星图');

      const secondSubMap = map1.subMaps.find((m) => m.id !== map1.activeSubMapId);
      const switched = await fetch(`${base}/api/starmap/switch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subMapId: secondSubMap.id }),
      }).then((r) => r.json());
      assert.equal(switched.activeSubMapId, secondSubMap.id, '切换星图接口应更新当前激活子星图');

      // 2. 第二轮演示同步 -> 新增全新「生物医学」领域，验证系统自动弹出开拓探索建议并支持一键开启迷雾星图
      await fetch(`${base}/api/collection/sync-demo`, { method: 'POST' });
      const sugRes = await (await fetch(`${base}/api/exploration/frontier/suggestions`)).json();
      assert.ok(sugRes.suggestions.length >= 1, '同步出现不属于既有任一领域的新内容后，系统应给出开拓建议');
      assert.ok(
        sugRes.suggestions.some((s) => /生物|医学/.test(s.domain)),
        '开拓建议应精准命中最新出现的全新领域',
      );

      const accepted = await fetch(`${base}/api/exploration/frontier/accept-suggestion`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ suggestionId: sugRes.suggestions[0].suggestionId }),
      }).then((r) => r.json());
      assert.equal(accepted.subMap.mode, 'exploration');
      assert.equal(accepted.subMap.fogEnabled, true);
      assert.ok(accepted.seedPlanet, '接受系统开拓建议后应立即点亮第一颗种子星球');

      // 3. [主动发起 · 路线 1] 获取有知识启发性的热点话题 + 验证过滤娱乐八卦 + 验证「换一批」
      const batch1 = await fetch(`${base}/api/exploration/frontier/hot-topics`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ batchIndex: 0 }),
      }).then((r) => r.json());
      assert.equal(batch1.topics.length, 4, '热点话题应返回 4 个有启发性的知识话题');
      assert.ok(
        batch1.topics.every((t) => !/明星|八卦|爽文/.test(t.title)),
        '必须排除无知识启发意义的娱乐八卦热点',
      );

      const batch2 = await fetch(`${base}/api/exploration/frontier/hot-topics`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          batchIndex: batch1.nextBatchIndex,
          excludeTitles: batch1.topics.map((t) => t.title),
        }),
      }).then((r) => r.json());
      assert.equal(batch2.topics.length, 4);
      assert.notDeepEqual(
        batch2.topics.map((t) => t.title),
        batch1.topics.map((t) => t.title),
        '点击「换一批」必须返回不同的一批知识话题',
      );

      // 选择热点话题开启开拓迷雾星图
      const hotStart = await fetch(`${base}/api/exploration/frontier/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ route: 'hot_topic', topicId: batch2.topics[0].topicId }),
      }).then((r) => r.json());
      assert.equal(hotStart.subMap.mode, 'exploration');
      assert.equal(hotStart.subMap.fogEnabled, true);
      assert.ok(hotStart.seedPlanet?.id);

      // 4. [主动发起 · 路线 2] 用户输入自定义兴趣主题 -> 创建专属迷雾星图并点亮第一颗种子星球
      const customStart = await fetch(`${base}/api/exploration/frontier/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ route: 'custom_topic', customTopic: '可控核聚变托卡马克' }),
      }).then((r) => r.json());
      assert.equal(customStart.subMap.mode, 'exploration');
      assert.equal(customStart.subMap.fogEnabled, true);
      const exploreSubMapId = customStart.subMap.id;
      const seedPlanet = customStart.seedPlanet;
      assert.equal(seedPlanet.subMapId, exploreSubMapId, '种子星球必须落位在刚创建的迷雾探索子星图中');

      // 5. 在探索迷雾星图中从种子星球发起「跃迁」-> 新解锁的星球必须归属同一张迷雾星图，点亮星球数从 1 增至 2 以驱散迷雾
      const warpInExplore = await fetch(`${base}/api/exploration/warp/propose`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ planetId: seedPlanet.id }),
      }).then((r) => r.json());
      assert.equal(warpInExplore.targets.length, 3);

      await fetch(`${base}/api/exploration/warp/select`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          warpId: warpInExplore.warpId,
          targetKey: warpInExplore.targets[0].key,
          waitForPipeline: true,
        }),
      });

      const finalMap = await (await fetch(`${base}/api/starmap`)).json();
      const litInExplore = finalMap.planets.filter((p) => p.subMapId === exploreSubMapId);
      assert.ok(
        litInExplore.length >= 2,
        `在迷雾探索星图中跃迁后，该迷雾星图点亮星球数应增加（>=2）以驱散迷雾，实际 ${litInExplore.length}`,
      );
      const hasLinkFromSeed = finalMap.links.some(
        (l) => (l.from === seedPlanet.id || l.to === seedPlanet.id) && litInExplore.some((p) => p.id !== seedPlanet.id && (p.id === l.from || p.id === l.to)),
      );
      assert.ok(hasLinkFromSeed, '迷雾星图中由跃迁点亮的新星球应与起点星球自动建立星链连线');

      // 6. 校验知乎官方搜索返回的 api.zhihu.com 接口地址自动转换为可浏览网页地址
      assert.equal(
        contentUrl('https://api.zhihu.com/answers/2103599134787762045', 'answer', '2103599134787762045'),
        'https://www.zhihu.com/answer/2103599134787762045',
      );
      assert.equal(
        contentUrl('https://api.zhihu.com/articles/706137248', 'article', '706137248'),
        'https://zhuanlan.zhihu.com/p/706137248',
      );
      const readerApiRes = await fetch(`${base}/api/exploration/reader/load`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          target: {
            key: 'article:706137248',
            title: '【 量子纠错 】手写笔记总结',
            url: 'https://api.zhihu.com/articles/706137248',
            contentType: 'article',
          },
        }),
      }).then((r) => r.json());
      assert.equal(readerApiRes.article.url, 'https://zhuanlan.zhihu.com/p/706137248');
      assert.equal(readerApiRes.article.contentId, '706137248');
    } finally {
      await app.close();
    }
  });
});

test('星球探索 · 拓星阅读引导子模块：四阶段闭环（前置背景调查 -> 卫星扩展搜索 -> 文章阅读 -> 开拓点亮星球）', async () => {
  await withTempDir(async (dir) => {
    const mockSearchTool = {
      hasOfficialSecret: () => true,
      async search(query) {
        return {
          provider: 'mock_official',
          query,
          items: [
            {
              key: 'article:8801',
              contentId: '8801',
              contentType: 'article',
              title: `${query} 原理与直觉图解`,
              excerpt: `深入浅出讲解 ${query} 的核心工作机制、前置数学直觉与工程边界条件。`,
              url: 'https://api.zhihu.com/articles/8801',
              author: '知识科普作者',
              voteCount: 1980,
              commentCount: 145,
              rankingScore: 0.93,
            },
            {
              key: 'answer:8802',
              contentId: '8802',
              contentType: 'answer',
              title: `为什么理解 ${query} 对大模型推理很关键？`,
              excerpt: `从显存带宽瓶颈和计算访存比切入，解释为何该前置概念是理解后续优化的基石。`,
              url: 'https://api.zhihu.com/answers/8802',
              author: '系统研究者',
              voteCount: 1420,
              commentCount: 88,
              rankingScore: 0.89,
            },
          ],
        };
      },
    };

    const app = await createStarAtlasApp({
      dataDir: path.join(dir, 'data'),
      secretsDir: path.join(dir, '.data'),
      getModelOverride: async () => ({ model: null, modelName: null }),
      searchToolOverride: mockSearchTool,
    });

    await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${app.server.address().port}`;

    try {
      // 先准备基础星图
      await fetch(`${base}/api/collection/sync-demo`, { method: 'POST' });
      const initialMap = await (await fetch(`${base}/api/starmap`)).json();
      const beforeCount = initialMap.planets.length;

      // 1. 以「开拓新星域（自定义主题）」启动拓星四阶段会话 -> 验证先进入调查阶段且尚未直接点亮星图
      const startRes = await fetch(`${base}/api/exploration/pioneer/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sourceMode: 'frontier', route: 'custom_topic', customTopic: 'FlashAttention 显存优化' }),
      }).then((r) => r.json());

      assert.ok(startRes.sessionId);
      assert.equal(startRes.stage, 'survey');
      assert.ok(
        startRes.surveyQuestions.length >= 2 && startRes.surveyQuestions.length <= 3,
        `背景调查问题应控制在 2~3 个，实际 ${startRes.surveyQuestions.length}`,
      );
      assert.ok(startRes.planetPreview?.knowledgePoint, '应返回星球预览知识点');
      assert.ok(startRes.article?.contentHtml, '应预先加载主文章内容供阶段 3 阅览');

      const midMap = await (await fetch(`${base}/api/starmap`)).json();
      assert.equal(midMap.planets.length, beforeCount, '在第 4 阶段用户点击「开拓」前，不应提前写入点亮星图');

      // 2. 阶段 1 -> 阶段 2：提交前置知识调查作答 -> 调用知乎搜索生成知识卫星
      const surveyRes = await fetch(`${base}/api/exploration/pioneer/survey`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: startRes.sessionId,
          answers: startRes.surveyQuestions.map((q, i) => ({
            questionId: q.id,
            level: i === 0 ? 'none' : i === 1 ? 'partial' : 'solid',
          })),
        }),
      }).then((r) => r.json());

      assert.equal(surveyRes.stage, 'satellites');
      assert.ok(surveyRes.knowledgeAssessment.length > 0, '应输出用户前置知识储备总结');
      assert.ok(surveyRes.satellites.length >= 1, '应为薄弱前置知识点生成环绕知识卫星');
      assert.ok(
        surveyRes.satellites.every((s) => s.name && s.coreExplanation && Array.isArray(s.sources) && s.sources.every((x) => !x.url?.includes('api.zhihu.com'))),
        '每颗知识卫星应包含清晰讲解与规范化后的知乎来源链接',
      );

      // 3. 阶段 4：完成阅读后点击「星球开拓」-> 正式创建迷雾子星图并点亮对应星球
      const completeRes = await fetch(`${base}/api/exploration/pioneer/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: startRes.sessionId }),
      }).then((r) => r.json());

      assert.equal(completeRes.ok, true);
      assert.equal(completeRes.subMap.mode, 'exploration');
      assert.ok(completeRes.litPlanet?.id, '阶段 4 开拓后应正式点亮新星球');

      const afterMap = await (await fetch(`${base}/api/starmap`)).json();
      assert.equal(afterMap.planets.length, beforeCount + 1, '拓星完成后星图应新增并点亮该星球');
    } finally {
      await app.close();
    }
  });
});

test('主星预留禁区、迷雾完全驱散自动生成主星与同大领域「星域折叠」互斥侦测及合流更新主星', async () => {
  await withTempDir(async (dir) => {
    const app = await createStarAtlasApp({
      dataDir: path.join(dir, 'data'),
      secretsDir: path.join(dir, '.data'),
      getModelOverride: async () => ({ model: null, modelName: null }),
    });

    await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${app.server.address().port}`;

    try {
      // 1. 演示同步建图 -> 验证已完成点亮的动态星图自动生成主星，且所有星球均位于主星预留禁区外
      await fetch(`${base}/api/collection/sync-demo`, { method: 'POST' });
      let sm = await (await fetch(`${base}/api/starmap`)).json();
      const techSubMap = sm.subMaps.find((m) => (m.filterDomains || []).some((d) => d.includes('人工智能')));
      assert.ok(techSubMap?.mainStar?.id, '已完成点亮的星域必须自动生成主星（恒星）');
      assert.ok(techSubMap.mainStarZone?.radius >= 90, '每个星域应预设主星禁区');
      const techPlanets = sm.planets.filter((p) => p.subMapId === techSubMap.id);
      assert.ok(
        techPlanets.every((p) => {
          const z = techSubMap.mainStarZone;
          return Math.hypot(p.pos.x - z.center.x, p.pos.y - z.center.y, p.pos.z - z.center.z) >= z.radius;
        }),
        '所有星球均不得落入星域预留的主星禁区内',
      );

      // 2. 创建迷雾探索星图：验证星域一经创建即生成恒星主星，但未驱散迷雾前不触发折叠
      const { subMap: ex1 } = await app.starMapStore.createExplorationSubMap({
        name: '世界模型探索域',
        topic: '世界模型',
        domain: '人工智能',
      });
      assert.ok(ex1?.mainStar?.id, '星域一经创建即应生成中心恒星主星');
      for (let i = 1; i <= 3; i += 1) {
        await fetch(`${base}/api/planets`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            domain: '人工智能',
            knowledgePoint: `世界模型机制 ${i}`,
            summary: `世界模型预测控制原理要点 ${i}`,
            weight: 70 + i * 5,
            targetSubMapId: ex1.id,
          }),
        });
      }
      sm = await (await fetch(`${base}/api/starmap`)).json();
      const ex1Mid = sm.subMaps.find((m) => m.id === ex1.id);
      assert.equal(ex1Mid.fogEnabled, true, '未满额驱散前应维持迷雾状态');
      assert.ok(ex1Mid.mainStar?.id, '迷雾开拓星域在探索阶段也应保持恒星主星存在');
      assert.equal(
        sm.foldProposals.some((fp) => fp.baseSubMapId === ex1.id || fp.mergeSubMapId === ex1.id),
        false,
        '处于迷雾开拓状态的星域不得触发星域折叠',
      );

      // 3. 继续点亮至 8 颗星 -> 迷雾 100% 完全驱散 -> 自动生成主星，且侦测到与 submap-tech 属于同一大领域触发「星域折叠」
      for (let i = 4; i <= 8; i += 1) {
        await fetch(`${base}/api/planets`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            domain: '人工智能',
            knowledgePoint: `世界模型机制 ${i}`,
            summary: `世界模型预测控制原理要点 ${i}`,
            weight: 60 + i * 4,
            targetSubMapId: ex1.id,
          }),
        });
      }
      sm = await (await fetch(`${base}/api/starmap`)).json();
      const ex1Cleared = sm.subMaps.find((m) => m.id === ex1.id);
      assert.equal(ex1Cleared.fogEnabled, false, '达到阈值后迷雾应完全驱散');
      assert.ok(ex1Cleared.mainStar?.id, '迷雾完全驱散后必须自动诞生主星');

      // 4. 再点亮第 3 张同属人工智能的已点亮星图 -> 验证同一星域绝不同时出现在多个折叠请求中
      const { subMap: ex2 } = await app.starMapStore.createExplorationSubMap({
        name: '具身智能探索域',
        topic: '具身智能',
        domain: '人工智能',
      });
      for (let i = 1; i <= 8; i += 1) {
        await fetch(`${base}/api/planets`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            domain: '人工智能',
            knowledgePoint: `具身智能控制 ${i}`,
            summary: `具身智能多模态控制要点 ${i}`,
            weight: 65 + i * 3,
            targetSubMapId: ex2.id,
          }),
        });
      }
      sm = await (await fetch(`${base}/api/starmap`)).json();
      assert.ok(sm.foldProposals.length >= 1, '同大领域的两个已点亮星域应触发星域折叠建议');
      const seenInFold = new Set();
      for (const fp of sm.foldProposals) {
        assert.ok(!seenInFold.has(fp.baseSubMapId), '同一个星域不得同时处于多个折叠请求中');
        assert.ok(!seenInFold.has(fp.mergeSubMapId), '同一个星域不得同时处于多个折叠请求中');
        seenInFold.add(fp.baseSubMapId);
        seenInFold.add(fp.mergeSubMapId);
        assert.ok(fp.basePlanetCount >= fp.mergePlanetCount, '星球更多的星域必须作为折叠基础');
      }

      // 5. 执行「星域折叠」-> 星球较少星域并入较多星域，且基础星域主星信息同步更新
      const targetFold = sm.foldProposals[0];
      const expectedTotal = targetFold.basePlanetCount + targetFold.mergePlanetCount;
      const foldRes = await fetch(`${base}/api/starmap/fold`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          baseSubMapId: targetFold.baseSubMapId,
          mergeSubMapId: targetFold.mergeSubMapId,
        }),
      }).then((r) => r.json());

      assert.equal(foldRes.ok, true);
      assert.equal(foldRes.baseSubMap.id, targetFold.baseSubMapId);
      assert.equal(
        foldRes.baseSubMap.mainStar.planetIds.length,
        expectedTotal,
        '折叠完成后基础星域的主星信息必须更新包含合并后的全部星球',
      );
      assert.equal(
        foldRes.starMap.subMaps.some((m) => m.id === targetFold.mergeSubMapId),
        false,
        '被并入的旧星域应已折叠移除',
      );
    } finally {
      await app.close();
    }
  });
});

test('全动态星域划分、自定义星域改名（筛选原则不变）、跨星域迁移星球、100 条采集上限与阅读日期出处及 15s 分类预算', async () => {
  assert.equal(HISTORY_LIMIT, 100, '浏览历史采集上限应为 100 条');
  assert.equal(PART_LIMIT, 100, '单类记录上限应为 100 条');

  await withTempDir(async (dir) => {
    const app = await createStarAtlasApp({
      dataDir: path.join(dir, 'data'),
      secretsDir: path.join(dir, '.data'),
      getModelOverride: async () => ({ model: null, modelName: null }),
    });

    await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${app.server.address().port}`;

    try {
      // 1. 验证 100 条上限与阅读日期记录（模拟 100 条浏览历史带精确 read_time）
      const nowSec = Math.floor(Date.now() / 1000);
      const mock100Items = Array.from({ length: 100 }, (_, i) => ({
        data: {
          header: { title: `量子计算专题第 ${i + 1} 篇` },
          content: { summary: `解析量子门纠错码与逻辑比特容错阈值原理（篇目 ${i + 1}）。`, author_name: `作者${i + 1}` },
          action: { url: `https://www.zhihu.com/answer/${90000 + i}` },
          extra: { content_token: String(90000 + i), content_type: 'answer', read_time: nowSec - i * 3600 },
          voteup_count: 120 + i,
          comment_count: 15,
          topics: [{ id: 'tq', name: '物理学' }],
        },
      }));
      const mockGw = {
        async request(reqPath) {
          if (reqPath.startsWith('/api/v4/unify-consumption/read_history')) {
            const u = new URL(reqPath, 'https://www.zhihu.com');
            const offset = Number(u.searchParams.get('offset') || '0');
            const slice = mock100Items.slice(offset, offset + 50);
            const nextOffset = offset + 50;
            return {
              data: slice,
              paging:
                nextOffset < mock100Items.length
                  ? { is_end: false, next: `https://www.zhihu.com/api/v4/unify-consumption/read_history?offset=${nextOffset}&limit=50` }
                  : { is_end: true },
            };
          }
          return {};
        },
      };
      const collectRes = await collectSelectedData(
        mockGw,
        { id: 'u100', slug: 'u100', nickname: '测试' },
        { history: true, likes: false, collections: false, knowledgeFilter: true, fetchFullText: false },
        { pagePauseMs: 0, batchPauseMs: 0 },
      );
      assert.equal(collectRes.items.length, 100, '应完整采集 100 条浏览历史');
      assert.ok(
        collectRes.items.every((it) => typeof it.readDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(it.readDate)),
        '每条采集记录都必须携带 YYYY-MM-DD 格式的阅读日期 readDate',
      );

      // 2. 演示同步 -> 验证星域完全动态创建（无固定 submap-tech/submap-general），且所有星球出处携带阅读日期
      const syncRes = await fetch(`${base}/api/collection/sync-demo`, { method: 'POST' }).then((r) => r.json());
      assert.ok(syncRes.syncStats);
      let sm = await (await fetch(`${base}/api/starmap`)).json();
      assert.ok(sm.subMaps.length >= 2, '多领域知识应动态划分出多个独立星域');
      assert.equal(
        sm.subMaps.some((m) => ['submap-tech', 'submap-science', 'submap-humanities', 'submap-general'].includes(m.id)),
        false,
        '星域 ID 应完全动态生成，不得使用硬编码固定分组 ID',
      );
      const withSources = sm.planets.filter((p) => (p.sources || []).length > 0);
      assert.ok(withSources.length > 0);
      assert.ok(
        withSources.every((p) => p.sources.every((s) => /^\d{4}-\d{2}-\d{2}$/.test(s.readDate || ''))),
        '每颗星球的出处列表都必须标明阅读日期 readDate',
      );

      // 3. 写入一个冷门全新领域 -> 验证动态开辟新星域
      await fetch(`${base}/api/planets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          domain: '古典建筑学',
          knowledgePoint: '斗拱榫卯传力结构',
          summary: '通过层层出挑的木构件将屋檐荷载均匀传递至立柱并吸收地震水平剪力。',
          weight: 82,
        }),
      });
      sm = await (await fetch(`${base}/api/starmap`)).json();
      const archSubMap = sm.subMaps.find((m) => (m.filterDomains || []).includes('古典建筑学'));
      assert.ok(archSubMap, '新出现的独立领域应动态开辟对应星域并记录内置 filterDomains');

      // 4. 自定义星域名称 -> 验证名称改变但内置筛选原则 filterDomains 不变，且后续同领域星球依旧归入该星域
      const aiSubMap = sm.subMaps.find((m) => (m.filterDomains || []).includes('人工智能'));
      assert.ok(aiSubMap);
      const originalFilterDomains = [...aiSubMap.filterDomains];
      const renameRes = await fetch(`${base}/api/starmap/submaps/${encodeURIComponent(aiSubMap.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: '赛博炼丹炉' }),
      }).then((r) => r.json());
      assert.equal(renameRes.ok, true);
      assert.equal(renameRes.subMap.name, '赛博炼丹炉');
      assert.equal(renameRes.subMap.customName, true);
      assert.equal(renameRes.subMap.mainStar.name, '赛博炼丹炉');
      assert.deepEqual(renameRes.subMap.filterDomains, originalFilterDomains, '星域改名后内置筛选原则必须保持不变');

      await fetch(`${base}/api/planets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          domain: '人工智能',
          knowledgePoint: '投机解码 Speculative Decoding',
          summary: '用轻量草稿模型快速生成候选 token 并由主模型并行验证，在无损质量下显著提升推理速度。',
          weight: 85,
        }),
      });
      sm = await (await fetch(`${base}/api/starmap`)).json();
      const specPlanet = sm.planets.find((p) => p.knowledgePoint.includes('投机解码'));
      assert.equal(specPlanet?.subMapId, aiSubMap.id, '改名后的星域仍应按内置筛选原则自动接纳同领域新星球');

      // 5. 跨星域移动星球 -> 将「投机解码」从「赛博炼丹炉」迁入「古典建筑学」星域，由 Agent 编排新位置与连线
      const moveRes = await fetch(`${base}/api/starmap/planets/${encodeURIComponent(specPlanet.id)}/move`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetSubMapId: archSubMap.id }),
      }).then((r) => r.json());
      assert.equal(moveRes.ok, true);
      assert.equal(moveRes.planet.subMapId, archSubMap.id, '星球应已迁移至目标星域');
      assert.ok(moveRes.addedLinks.length >= 1, 'Agent 应为迁入星球建立至少一条目标星域关联连线');
      const targetZone = moveRes.starMap.subMaps.find((m) => m.id === archSubMap.id).mainStarZone;
      const distToMain = Math.hypot(
        moveRes.planet.pos.x - targetZone.center.x,
        moveRes.planet.pos.y - targetZone.center.y,
        moveRes.planet.pos.z - targetZone.center.z,
      );
      assert.ok(distToMain >= targetZone.radius, '迁入后的星球坐标仍须避开目标星域主星禁区');
    } finally {
      await app.close();
    }
  });
});

test('多账号独立本地数据库隔离：退出登录后禁止访问原账号星图，换号独立分库且回切原账号无损恢复', async () => {
  await withTempDir(async (dir) => {
    const dataDir = path.join(dir, 'data');
    let activeMockUser = null;
    const mockGw = {
      active: false,
      browserChannel: 'mock',
      async open() {
        this.active = true;
      },
      async gotoSignin() {},
      async captureLoginQr() {
        return null;
      },
      async request(urlPath) {
        if (urlPath === '/api/v4/me') {
          if (!activeMockUser) throw Object.assign(new Error('未登录'), { status: 401 });
          return { id: activeMockUser.id, url_token: activeMockUser.id, name: activeMockUser.nickname };
        }
        return {};
      },
      async clearSession() {
        this.active = false;
      },
      async close() {
        this.active = false;
      },
    };

    const app = await createStarAtlasApp({
      dataDir,
      secretsDir: path.join(dir, '.data'),
      getModelOverride: async () => ({ model: null, modelName: null }),
      gatewayFactory: () => mockGw,
    });

    await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${app.server.address().port}`;

    try {
      // 0. 初始未登录状态：不可访问/写入个人星图
      const initialMap = await (await fetch(`${base}/api/starmap`)).json();
      assert.equal(initialMap.authenticated, false);
      assert.equal(initialMap.planets.length, 0);
      const blockedWrite = await fetch(`${base}/api/planets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ domain: '物理', knowledgePoint: '未登录测试', summary: '应被拒绝', weight: 60 }),
      });
      assert.equal(blockedWrite.status, 401, '未登录状态下禁止写入星球数据');

      // 1. 账号 A 登录并写入专属星球
      activeMockUser = { id: 'user-alpha', nickname: '知友甲' };
      const loginA = await (await fetch(`${base}/api/collection/qr-login`, { method: 'POST' })).json();
      assert.equal(loginA.loggedIn, true);
      const dirA = app.accountManager.getAccountDir();
      assert.ok(dirA.includes(path.join('accounts', 'zhihu_user-alpha')), `账号 A 应使用独立目录，实际：${dirA}`);

      const addA = await fetch(`${base}/api/planets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          domain: '理论物理',
          knowledgePoint: '量子场论路径积分',
          summary: '通过对所有历史路径的相位振幅求和构建量子传播子。',
          weight: 90,
        }),
      });
      assert.equal(addA.status, 201);
      const mapA = await (await fetch(`${base}/api/starmap`)).json();
      assert.equal(mapA.authenticated, true);
      assert.equal(mapA.activeAccount?.nickname, '知友甲');
      assert.ok(mapA.planets.some((p) => p.knowledgePoint === '量子场论路径积分'));

      // 2. 账号 A 退出登录 -> 彻底阻断访问原账号星图、星球库与探索接口
      activeMockUser = null;
      const logoutRes = await (await fetch(`${base}/api/collection/logout`, { method: 'POST' })).json();
      assert.equal(logoutRes.ok, true);
      assert.equal(logoutRes.authenticated, false);

      const afterLogoutMap = await (await fetch(`${base}/api/starmap`)).json();
      assert.equal(afterLogoutMap.authenticated, false);
      assert.equal(afterLogoutMap.planets.length, 0, '退出登录后不得再返回原账号星图数据');
      assert.equal(afterLogoutMap.subMaps.length, 0);

      const afterLogoutPlanets = await (await fetch(`${base}/api/planets`)).json();
      assert.equal(afterLogoutPlanets.authenticated, false);
      assert.equal(afterLogoutPlanets.records.length, 0, '退出登录后不得再返回原账号星球库');

      const blockedSwitch = await fetch(`${base}/api/starmap/switch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subMapId: mapA.subMaps[0]?.id }),
      });
      assert.equal(blockedSwitch.status, 401, '退出登录后不得再操作原账号星图');

      // 3. 账号 B 登录 -> 自动创建独立本地数据库，绝不串号看到账号 A 的星球
      activeMockUser = { id: 'user-beta', nickname: '知友乙' };
      const loginB = await (await fetch(`${base}/api/collection/qr-login`, { method: 'POST' })).json();
      assert.equal(loginB.loggedIn, true);
      const dirB = app.accountManager.getAccountDir();
      assert.notEqual(dirA, dirB, '不同账号必须对应各自独立的本地数据库目录');
      assert.ok(dirB.includes(path.join('accounts', 'zhihu_user-beta')));

      const mapBEmpty = await (await fetch(`${base}/api/starmap`)).json();
      assert.equal(mapBEmpty.authenticated, true);
      assert.equal(mapBEmpty.planets.length, 0, '新登录的账号 B 星图初始应为空，不混入账号 A 数据');

      await fetch(`${base}/api/planets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          domain: '编译原理',
          knowledgePoint: '静态单赋值 SSA 形式',
          summary: '保证每个变量仅被赋值一次，大幅简化数据流分析与寄存器分配优化。',
          weight: 84,
        }),
      });
      const mapB = await (await fetch(`${base}/api/starmap`)).json();
      assert.equal(mapB.planets.length, 1);
      assert.equal(mapB.planets[0].knowledgePoint, '静态单赋值 SSA 形式');

      // 4. 退出账号 B 并重新登录账号 A -> 无损恢复账号 A 的独立星图且不含账号 B 数据
      activeMockUser = null;
      await fetch(`${base}/api/collection/logout`, { method: 'POST' });
      activeMockUser = { id: 'user-alpha', nickname: '知友甲' };
      await fetch(`${base}/api/collection/qr-login`, { method: 'POST' });

      const mapARestored = await (await fetch(`${base}/api/starmap`)).json();
      assert.equal(mapARestored.authenticated, true);
      assert.equal(mapARestored.planets.length, 1);
      assert.equal(mapARestored.planets[0].knowledgePoint, '量子场论路径积分');
      assert.equal(
        mapARestored.planets.some((p) => p.knowledgePoint === '静态单赋值 SSA 形式'),
        false,
        '回切账号 A 后不得混入账号 B 数据',
      );
    } finally {
      await app.close();
    }
  });
});
