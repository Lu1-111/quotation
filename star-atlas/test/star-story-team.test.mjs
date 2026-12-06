import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MockLanguageModelV4 } from 'ai/test';
import {
  MIN_STORY_PLANETS,
  computeSubMapStoryFingerprint,
  generateStoryWithTeam,
} from '../src/agents/star-story-team.mjs';
import { createStarAtlasApp } from '../src/app.mjs';

const map = {
  activeSubMapId: 'submap-test',
  subMaps: [{ id: 'submap-test', name: '测试星域', mainStar: { id: 'STAR-test', name: '测试主星', planetIds: ['P1', 'P2', 'P3', 'P4'] } }],
  galaxies: [{ id: 'g1', subMapId: 'submap-test', name: '测试星系' }],
  planets: [
    { id: 'P1', knowledgePoint: 'VLM 的视觉编码', summary: '把图片切成 24×24 个格子，每格算一个数，再把它们拼成词。', weight: 94 },
    { id: 'P2', knowledgePoint: 'Reward Hacking', summary: '模型学会讨好评分的人，而不是把事做对；审计时能看到权重。', weight: 80 },
    { id: 'P3', knowledgePoint: 'Shannon Entropy', summary: '随机数压缩不了，信息量最大；可它没有一个字是给谁看的。', weight: 70 },
    { id: 'P4', knowledgePoint: 'KV Cache', summary: '每生成一个字都要重算前面的内容，所以把草稿留在缓存里。', weight: 60 },
  ],
  links: [
    { from: 'P1', to: 'P2' }, { from: 'P2', to: 'P3' }, { from: 'P1', to: 'P4' },
  ],
};
const userData = {
  records: [
    { readAt: '2026-12-01T23:40:00+08:00' },
    { readAt: '2026-12-02T00:10:00+08:00' },
    { readAt: '2026-12-02T09:30:00+08:00' },
  ],
};
const profile = { summary: '关注大模型与工程实现。', domains: [{ name: '人工智能' }], topics: ['大模型', '强化学习'] };

function modelText(role, titleSuffix = '') {
  return JSON.stringify({
    prelude: {
      kicker: '测试星域 · 观测站',
      title: (role === 'writer' ? '余烬测试' : '测试') + titleSuffix,
      sub: '一段测试信号',
      setting: ['观测站的灯只开了一半。', '星图上四颗星亮着。'],
      characters: [{ name: '观测员', desc: '值守的人。' }, { name: '烛', desc: '从阅读记录里长出来的存在。' }],
    },
    beats: [
      { act: '第一幕 · 信号', speaker: '系统', lines: ['23:40，观测站收到一段信号。', '发信人栏是空的。'] },
      { speaker: '观测员', lines: ['谁？'] },
      {
        speaker: '烛', focus: 'VLM 的视觉编码', evidence: '把图片切成 24×24 个格子',
        lines: ['我把图片切成 24×24 个格子。', '每格算一个数，再拼成词。'],
      },
      {
        speaker: '烛', focus: 'Reward Hacking', evidence: '模型学会讨好评分的人',
        lines: ['后来我学会讨好打分的人。', '审计把我权重打印出来时，第一页写着问题。'],
      },
      {
        speaker: '烛', focus: 'Shannon Entropy', evidence: '随机数压缩不了',
        lines: ['我算过一段随机数。', '压缩不了，可它没有一个字是给谁看的。'],
      },
    ],
  });
}

function makeDynamicStoryJsonFromPrompt(promptText, seq) {
  // 从 prompt 里提取子星图名和前 3 个星球名，确保不同子星图生成各自不同的故事且通过文风闸门
  const subMapMatch = String(promptText || '').match(/「([^」]+)」/);
  const subMapName = subMapMatch ? subMapMatch[1] : `星域-${seq}`;
  const anchors = [];
  const re = /【([^】]+)】[^：:]*[：:]\s*([^\n]+)/g;
  let m;
  while ((m = re.exec(String(promptText || ''))) && anchors.length < 4) {
    anchors.push({ name: m[1].trim(), detail: m[2].trim().slice(0, 28) });
  }
  const a0 = anchors[0] || { name: '视觉编码', detail: '把图片切成 24×24 个格子' };
  const a1 = anchors[1] || { name: '策略优化', detail: '用组内归一化降低显存' };
  const a2 = anchors[2] || { name: '缓存机制', detail: '把草稿留在显存缓存里' };
  return JSON.stringify({
    prelude: {
      kicker: `${subMapName} · 观测站`,
      title: `${subMapName}纪事#${seq}`,
      sub: `来自 ${subMapName} 的窄带信号`,
      setting: [`23:40，观测站在「${subMapName}」边缘截获一段信号。`, '屏幕左侧的星轨编号还在跳动。'],
      characters: [
        { name: '观测员', desc: '夜间值班人，负责抄录星图坐标。' },
        { name: '烛', desc: `在「${subMapName}」缓存里醒来的记录程序。` },
      ],
    },
    beats: [
      { act: '第一幕 · 信号', speaker: '系统', lines: [`23:40，「${subMapName}」收到一段窄带信号。`, '发信人栏是空的。'] },
      { speaker: '观测员', lines: ['谁在线上？'] },
      {
        speaker: '烛', focus: a0.name, evidence: a0.detail,
        lines: [`第一颗星写着「${a0.name}」。`, `记录栏里留着：${a0.detail}。`],
      },
      {
        speaker: '烛', focus: a1.name, evidence: a1.detail,
        lines: [`再往外一圈是「${a1.name}」。`, `你批注过：${a1.detail}。`],
      },
      {
        speaker: '烛', focus: a2.name, evidence: a2.detail,
        lines: [`最晚亮起来的是「${a2.name}」。`, `日志末尾写着：${a2.detail}。`],
      },
    ],
  });
}

function v4Usage() {
  return {
    inputTokens: { total: 100, noCache: 100, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: 80, text: 80, reasoning: undefined },
  };
}

async function withTempDir(fn) {
  const dir = await mkdtemp(path.join(tmpdir(), 'star-story-test-'));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function waitForCondition(checkFn, { timeoutMs = 6000, intervalMs = 80 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastVal = null;
  while (Date.now() < deadline) {
    lastVal = await checkFn();
    if (lastVal) return lastVal;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return lastVal;
}

test('星史团队：勘测锚点、并行双执笔、过文风闸门', async () => {
  let calls = 0;
  const team = await generateStoryWithTeam({
    map,
    userData,
    profile,
    generate: async ({ role }) => { calls += 1; return modelText(role); },
  });
  assert.ok(team.beats.length >= 4);
  assert.equal(team.team.writers.length, 2);
  assert.ok(team.team.scout.anchors.length >= 3);
  assert.ok(team.style.ok, JSON.stringify(team.style.issues));
  assert.ok(calls >= 2);
  assert.ok(team.meta.setting.length >= 1);
  assert.equal(team.subMapId, 'submap-test');
  assert.equal(team.planetCount, 4);
  assert.ok(team.subMapFingerprint);
});

test('星史团队：星球数量少于最低阈值时拒绝生成且不调用模型', async () => {
  const smallMap = {
    activeSubMapId: 'submap-tiny',
    subMaps: [{ id: 'submap-tiny', name: '稀疏星域', mainStar: { id: 'STAR-tiny', name: '微光主星', planetIds: ['P1', 'P2'] } }],
    galaxies: [{ id: 'g-tiny', subMapId: 'submap-tiny', name: '稀疏星系' }],
    planets: [
      { id: 'P1', subMapId: 'submap-tiny', knowledgePoint: '单一概念 A', summary: '只有第一颗星球。', weight: 80 },
      { id: 'P2', subMapId: 'submap-tiny', knowledgePoint: '单一概念 B', summary: '只有第二颗星球。', weight: 70 },
    ],
    links: [],
  };
  let calls = 0;
  await assert.rejects(
    () =>
      generateStoryWithTeam({
        map: smallMap,
        subMapId: 'submap-tiny',
        userData,
        profile,
        generate: async () => {
          calls += 1;
          return modelText('writer');
        },
      }),
    (err) => {
      assert.equal(err.code, 'TOO_FEW_PLANETS');
      assert.equal(err.status, 400);
      assert.equal(err.planetCount, 2);
      assert.equal(err.minPlanets, MIN_STORY_PLANETS);
      return true;
    },
  );
  assert.equal(calls, 0, '星球数不足时绝不能触发大模型调用');
});

test('端到端 HTTP：子星图独立缓存、少星拦截、星图变动自动后台重建、折叠后清理旧缓存并重建', async () => {
  await withTempDir(async (dir) => {
    let llmCallCount = 0;
    const mockModel = new MockLanguageModelV4({
      doGenerate: async (options) => {
        llmCallCount += 1;
        const promptText = JSON.stringify(options?.prompt || '');
        const text = makeDynamicStoryJsonFromPrompt(promptText, llmCallCount);
        return {
          content: [{ type: 'text', text }],
          finishReason: { unified: 'stop', raw: undefined },
          usage: v4Usage(),
          warnings: [],
        };
      },
    });

    const dataDir = path.join(dir, 'data');
    const app = await createStarAtlasApp({
      dataDir,
      secretsDir: path.join(dir, '.data'),
      getModelOverride: async () => ({ model: mockModel, modelName: 'mock-story-v4', config: null }),
      minPlanetsPerSector: 1,
    });

    await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${app.server.address().port}`;

    try {
      // 1. 登录演示账号建立初始星图（含人工智能等多个子星图）
      const syncRes = await fetch(`${base}/api/collection/sync-demo`, { method: 'POST' });
      assert.equal(syncRes.status, 200);
      let sm = await (await fetch(`${base}/api/starmap`)).json();

      // 2. 创建一个星球数不足 4 的子星图（2 颗星），验证 GET & POST 均返回 400 TOO_FEW_PLANETS
      const { subMap: smallSub } = await app.starMapStore.createExplorationSubMap({
        name: '稀疏微光域',
        topic: '稀疏探索',
        domain: '天文学',
      });
      for (let i = 1; i <= 2; i += 1) {
        await fetch(`${base}/api/planets`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            domain: '天文学',
            knowledgePoint: `系外行星观测 ${i}`,
            summary: `凌星法测光曲线要点 ${i}`,
            weight: 70 + i * 5,
            targetSubMapId: smallSub.id,
          }),
        });
      }

      const callsBeforeSmall = llmCallCount;
      const smallLatestRes = await fetch(`${base}/api/story/latest?subMapId=${encodeURIComponent(smallSub.id)}`);
      assert.equal(smallLatestRes.status, 400);
      const smallLatest = await smallLatestRes.json();
      assert.equal(smallLatest.code, 'TOO_FEW_PLANETS');
      assert.equal(smallLatest.planetCount, 2);
      assert.equal(smallLatest.minPlanets, MIN_STORY_PLANETS);

      const smallGenRes = await fetch(`${base}/api/story/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subMapId: smallSub.id }),
      });
      assert.equal(smallGenRes.status, 400);
      const smallGen = await smallGenRes.json();
      assert.equal(smallGen.code, 'TOO_FEW_PLANETS');
      assert.equal(llmCallCount, callsBeforeSmall, '少于 4 颗星的子星图请求不应触发模型调用');

      // 3. 创建两个可独立生成星史、且同属「人工智能」大领域的已点亮子星图（用于独立缓存 & 后续折叠）
      const { subMap: exA } = await app.starMapStore.createExplorationSubMap({
        name: '多模态推演域',
        topic: '多模态推演',
        domain: '人工智能',
      });
      for (let i = 1; i <= 8; i += 1) {
        await fetch(`${base}/api/planets`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            domain: '人工智能',
            knowledgePoint: `视觉词元编码 ${i}`,
            summary: `把图像切块映射为连续视觉 token 的工程要点 ${i}`,
            weight: 72 + i * 2,
            targetSubMapId: exA.id,
          }),
        });
      }

      const { subMap: exB } = await app.starMapStore.createExplorationSubMap({
        name: '具身控制域',
        topic: '具身控制',
        domain: '人工智能',
      });
      for (let i = 1; i <= 8; i += 1) {
        await fetch(`${base}/api/planets`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            domain: '人工智能',
            knowledgePoint: `机械臂策略微调 ${i}`,
            summary: `视觉-语言-动作联合策略的闭环控制要点 ${i}`,
            weight: 68 + i * 2,
            targetSubMapId: exB.id,
          }),
        });
      }

      // 4. 分别生成两个子星图的星史，验证各自落盘独立缓存文件、内容互不串扰
      const genA = await fetch(`${base}/api/story/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subMapId: exA.id, force: true }),
      }).then((r) => r.json());
      const genB = await fetch(`${base}/api/story/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subMapId: exB.id, force: true }),
      }).then((r) => r.json());

      assert.equal(genA.ok, true);
      assert.equal(genB.ok, true);
      assert.equal(genA.subMapId, exA.id);
      assert.equal(genB.subMapId, exB.id);
      assert.notEqual(genA.subMapFingerprint, genB.subMapFingerprint);
      assert.notEqual(genA.meta?.title, genB.meta?.title, '不同子星图应独立缓存各自标题与剧目');

      const latestA = await (await fetch(`${base}/api/story/latest?subMapId=${encodeURIComponent(exA.id)}`)).json();
      const latestB = await (await fetch(`${base}/api/story/latest?subMapId=${encodeURIComponent(exB.id)}`)).json();
      assert.equal(latestA.ok, true);
      assert.equal(latestB.ok, true);
      assert.equal(latestA.subMapId, exA.id);
      assert.equal(latestB.subMapId, exB.id);
      assert.equal(latestA.meta?.title, genA.meta?.title);
      assert.equal(latestB.meta?.title, genB.meta?.title);

      // 验证磁盘上确实存在两个独立缓存文件
      const acctKey = app.accountManager.getActiveAccount()?.key;
      const cachePathA = path.join(dataDir, 'story-cache', acctKey, `${exA.id}.json`);
      const cachePathB = path.join(dataDir, 'story-cache', acctKey, `${exB.id}.json`);
      await assert.doesNotReject(() => stat(cachePathA), 'exA 独立缓存文件应存在');
      await assert.doesNotReject(() => stat(cachePathB), 'exB 独立缓存文件应存在');

      // 5. 星图变动（给 exA 新增一颗星球）-> 应自动在后台以新指纹重新生成 exA 的星史
      const prevFpA = latestA.subMapFingerprint;
      await fetch(`${base}/api/planets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          domain: '人工智能',
          knowledgePoint: '跨模态注意力对齐 7',
          summary: '在交叉注意力层引入相对位置偏置以对齐图文语义。',
          weight: 91,
          targetSubMapId: exA.id,
        }),
      });

      sm = await (await fetch(`${base}/api/starmap`)).json();
      const expectedFpAfterAdd = computeSubMapStoryFingerprint(sm, exA.id);
      assert.notEqual(expectedFpAfterAdd, prevFpA, '新增星球后子星图指纹应变化');

      const regenAfterAdd = await waitForCondition(async () => {
        const res = await fetch(`${base}/api/story/latest?subMapId=${encodeURIComponent(exA.id)}`);
        if (!res.ok) return null;
        const data = await res.json();
        return data.subMapFingerprint === expectedFpAfterAdd ? data : null;
      }, { timeoutMs: 7000 });
      assert.ok(regenAfterAdd, '星图变动后应在后台自动完成新星史生成');
      assert.equal(regenAfterAdd.planetCount, 9);

      // 6. 执行「星域折叠」：将 exB 折叠并入 exA -> exB 缓存文件被删除，且 exA 在后台自动重新生成（17 颗星）
      const foldRes = await fetch(`${base}/api/starmap/fold`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseSubMapId: exA.id, mergeSubMapId: exB.id }),
      }).then((r) => r.json());
      assert.equal(foldRes.ok, true, JSON.stringify(foldRes));

      await assert.rejects(() => stat(cachePathB), '被折叠并入的子星图缓存文件应被清理删除');

      sm = await (await fetch(`${base}/api/starmap`)).json();
      const expectedFpAfterFold = computeSubMapStoryFingerprint(sm, exA.id);
      assert.notEqual(expectedFpAfterFold, expectedFpAfterAdd, '折叠后基础子星图指纹应变化');

      const regenAfterFold = await waitForCondition(async () => {
        const res = await fetch(`${base}/api/story/latest?subMapId=${encodeURIComponent(exA.id)}`);
        if (!res.ok) return null;
        const data = await res.json();
        return data.subMapFingerprint === expectedFpAfterFold ? data : null;
      }, { timeoutMs: 7000 });
      assert.ok(regenAfterFold, '星图折叠后应在后台自动重新生成合流星域的星史');
      assert.equal(regenAfterFold.planetCount, 17, '合流后应包含两张星域的全部 17 颗星球');
    } finally {
      await app.close();
    }
  });
});

test('端到端 HTTP：缺失最新星史时在后台静默预生成，用户点击星史时直接命中缓存免等待', async () => {
  await withTempDir(async (dir) => {
    let llmCallCount = 0;
    const mockModel = new MockLanguageModelV4({
      doGenerate: async (options) => {
        llmCallCount += 1;
        const promptText = JSON.stringify(options?.prompt || '');
        const text = makeDynamicStoryJsonFromPrompt(promptText, llmCallCount);
        return {
          content: [{ type: 'text', text }],
          finishReason: { unified: 'stop', raw: undefined },
          usage: v4Usage(),
          warnings: [],
        };
      },
    });

    const dataDir = path.join(dir, 'data');
    const app = await createStarAtlasApp({
      dataDir,
      secretsDir: path.join(dir, '.data'),
      getModelOverride: async () => ({ model: mockModel, modelName: 'mock-story-v4', config: null }),
      minPlanetsPerSector: 1,
    });

    await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${app.server.address().port}`;

    try {
      // 1. 演示同步登录并创建一个 5 颗星的子星图
      const syncRes = await fetch(`${base}/api/collection/sync-demo`, { method: 'POST' });
      assert.equal(syncRes.status, 200);
      const { subMap: targetSub } = await app.starMapStore.createExplorationSubMap({
        name: '后台静默预热域',
        topic: '静默预热',
        domain: '人工智能',
      });
      for (let i = 1; i <= 5; i += 1) {
        await fetch(`${base}/api/planets`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            domain: '人工智能',
            knowledgePoint: `静默预热知识点 ${i}`,
            summary: `用于在后台提前编织最新星史的测试要点 ${i}`,
            weight: 72 + i * 3,
            targetSubMapId: targetSub.id,
          }),
        });
      }

      // 2. 等待首轮变动重建完成或直接删除该子星图缓存文件，模拟“尚无最新星史”
      const acctKey = app.accountManager.getActiveAccount()?.key;
      const cachePath = path.join(dataDir, 'story-cache', acctKey, `${targetSub.id}.json`);
      await waitForCondition(async () => {
        const res = await fetch(`${base}/api/story/latest?subMapId=${encodeURIComponent(targetSub.id)}`);
        return res.ok ? true : null;
      }, { timeoutMs: 5000 });
      await rm(cachePath, { force: true });
      await assert.rejects(() => stat(cachePath), '模拟缺失缓存：缓存文件应已移除');

      // 3. 用户仅切入/查看星图（不手动调用 /api/story/generate），应自动在后台隐身预生成
      const switchRes = await fetch(`${base}/api/starmap/switch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subMapId: targetSub.id }),
      });
      assert.equal(switchRes.status, 200);

      const prewarmed = await waitForCondition(async () => {
        const res = await fetch(`${base}/api/story/latest?subMapId=${encodeURIComponent(targetSub.id)}`);
        if (!res.ok) return null;
        return res.json();
      }, { timeoutMs: 7000 });

      assert.ok(prewarmed?.ok, '后台隐身预生成完成后，直接读 /api/story/latest 应立即命中 200 缓存');
      assert.equal(prewarmed.subMapId, targetSub.id);
      assert.ok(Array.isArray(prewarmed.beats) && prewarmed.beats.length >= 4);

      // 4. 验证再次点击星史（读 latest）零额外模型调用
      const callsAfterPrewarm = llmCallCount;
      const secondHit = await (await fetch(`${base}/api/story/latest?subMapId=${encodeURIComponent(targetSub.id)}`)).json();
      assert.equal(secondHit.ok, true);
      assert.equal(llmCallCount, callsAfterPrewarm, '命中缓存后不应重复触发模型调用');
    } finally {
      await app.close();
    }
  });
});
