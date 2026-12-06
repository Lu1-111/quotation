import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createStarAtlasApp } from '../src/app.mjs';
import {
  ONBOARDING_DOMAIN_CATALOG,
  ONBOARDING_DOMAINS_PER_ROUND,
  ONBOARDING_TOTAL_ROUNDS,
  ROUND1_MACRO_DOMAINS,
  SUBDOMAINS_BY_PARENT,
  getDomainsForRound,
} from '../src/agents/onboarding-agent.mjs';

async function withTempDir(fn) {
  const dir = await mkdtemp(path.join(tmpdir(), 'star-atlas-onboarding-test-'));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function startTestApp(dir, overrides = {}) {
  const app = await createStarAtlasApp({
    dataDir: path.join(dir, 'data'),
    secretsDir: path.join(dir, '.data'),
    autoWatch: false,
    autoPrewarmStories: false,
    getModelOverride: async () => ({ model: null, config: { ready: false } }),
    ...overrides,
  });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  return { app, baseUrl };
}

test('第 1 轮提供 12 个宏观大领域，每个大类均具备专属细分领域树且与第 1 轮零重复', () => {
  assert.equal(ONBOARDING_TOTAL_ROUNDS, 3);
  assert.equal(ONBOARDING_DOMAINS_PER_ROUND, 12);
  assert.equal(ROUND1_MACRO_DOMAINS.length, 12);
  assert.equal(ONBOARDING_DOMAIN_CATALOG.length, 36);

  const macroNames = new Set(ROUND1_MACRO_DOMAINS.map((d) => d.name));
  assert.equal(macroNames.has('科学研究'), true);
  assert.equal(macroNames.has('软件开发'), true);
  assert.equal(macroNames.has('经济金融'), true);
  assert.equal(macroNames.has('生活美学'), true);

  for (const macro of ROUND1_MACRO_DOMAINS) {
    const subs = SUBDOMAINS_BY_PARENT[macro.id];
    assert.ok(Array.isArray(subs) && subs.length >= 4, `宏观大类 ${macro.name} 应至少包含 4 个细分领域`);
    for (const sub of subs) {
      assert.equal(macroNames.has(sub.name), false, `细分领域 ${sub.name} 不得与宏观大类重名`);
    }
  }

  const r1 = getDomainsForRound(1, []);
  assert.equal(r1.length, 12);
});

test('三轮递进式全链路：第 1 轮选大类 -> 第 2 轮动态细分 -> 第 3 轮调用搜索出知乎热议 -> 合并 OAuth 收藏构图', async () => {
  await withTempDir(async (dir) => {
    const searchCalls = [];
    const mockSearchTool = {
      async search(query, opts) {
        searchCalls.push({ query, opts });
        if (query.includes('量子纠错')) {
          return {
            items: [
              {
                key: 'article:custom_qec_1',
                contentId: 'custom_qec_1',
                contentType: 'article',
                title: '量子纠错表面码原理：如何用冗余物理比特保护逻辑量子态',
                excerpt: '深入解析表面码稳定子测量、容错阈值定理与逻辑比特错误率指数抑制机制。',
                author: '量子计算研究员',
                url: 'https://zhuanlan.zhihu.com/p/990001',
                voteCount: 2450,
                commentCount: 188,
              },
            ],
          };
        }
        // 模拟第 3 轮知乎实时热议搜索返回高赞讨论帖
        const tagIdx = searchCalls.length;
        return {
          items: [
            {
              key: `article:zhihu_hot_${tagIdx}_a`,
              contentId: `zhihu_hot_${tagIdx}_a`,
              contentType: 'article',
              title: `知乎高赞热议 #${tagIdx}：${query.slice(0, 14)} 的前沿演进与真实影响`,
              excerpt: `围绕「${query}」的高互动知乎长文，拆解核心趋势与行业争议。`,
              author: '知乎热议答主',
              url: `https://zhuanlan.zhihu.com/p/98000${tagIdx}`,
              voteCount: 4200 + tagIdx * 300,
              commentCount: 310 + tagIdx * 20,
            },
          ],
        };
      },
    };

    const { app, baseUrl } = await startTestApp(dir, {
      searchToolOverride: mockSearchTool,
    });

    try {
      // 1. 核验独立引导页
      const pageRes = await fetch(`${baseUrl}/onboarding`);
      assert.equal(pageRes.status, 200);
      const pageHtml = await pageRes.text();
      assert.match(pageHtml, /PROJECT APOGEE \/\/ 2091/);
      assert.match(pageHtml, /onboarding-ui\.js/);

      // 2. 模拟首次登录并预缓存 OAuth 收藏
      await app.accountManager.switchAccount({
        id: 'new_pioneer_3tier',
        nickname: '远地点领航员',
        provider: 'zhihu',
      });

      await app.onboardingAgent.saveOAuthPrefetch({
        records: [
          {
            key: 'article:oauth_fav_001',
            contentId: 'oauth_fav_001',
            contentType: 'article',
            kinds: ['collections'],
            title: 'Rust 所有权与借用检查器：零成本内存安全的设计哲学',
            summary: '从生命周期标注、移动语义到无数据竞争并发，拆解 Rust 编译期内存安全保证。',
            author: '系统编程语言作者',
            url: 'https://zhuanlan.zhihu.com/p/880001',
            topics: [{ id: null, name: '系统编程' }],
            voteCount: 3100,
            commentCount: 240,
            sourceReadTime: '1700000000',
          },
        ],
        followees: [],
        summary: { creationsCount: 0, collectionsCount: 1, favlistsFetched: 1 },
        fetchDurationMs: 120,
      });

      // 3. 第 1 轮应返回 12 个宏观大类
      const st1 = await (await fetch(`${baseUrl}/api/onboarding/state`)).json();
      assert.equal(st1.needsOnboarding, true);
      assert.equal(st1.currentRound, 1);
      assert.equal(st1.roundDomains.length, 12);
      const round1Ids = st1.roundDomains.map((d) => d.id);
      const round1Names = st1.roundDomains.map((d) => d.name);
      assert.equal(round1Ids.includes('macro-science'), true);
      assert.equal(round1Ids.includes('macro-econ'), true);

      // 4. 提交第 1 轮：选择「科学研究」+ 自定义「量子纠错」
      const r1 = await (
        await fetch(`${baseUrl}/api/onboarding/round`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            round: 1,
            selectedDomainIds: ['macro-science'],
            customDomains: ['量子纠错'],
          }),
        })
      ).json();
      assert.equal(r1.ok, true);
      assert.equal(r1.nextRound, 2);
      assert.equal(r1.customSearchCount, 1);
      assert.equal(r1.nextDomains.length, 12);

      // 验证第 2 轮根据「科学研究」动态展开了数学、计算机科学理论、理论物理等细分领域，且与第 1 轮零重复
      const round2Names = r1.nextDomains.map((d) => d.name);
      const round2Ids = r1.nextDomains.map((d) => d.id);
      assert.equal(round2Names.includes('数学与信息论'), true, '第 1 轮选了科学研究，第 2 轮应展开数学相关细分');
      assert.equal(round2Names.includes('计算机科学理论'), true, '第 1 轮选了科学研究，第 2 轮应展开计算机相关细分');
      for (const name of round2Names) {
        assert.equal(round1Names.includes(name), false, `第 2 轮不得重复第 1 轮领域 ${name}`);
      }

      // 5. 提交第 2 轮 -> 触发调用 searchTool 搜索知乎高讨论度热门领域生成第 3 轮
      const searchCallsBeforeR2 = searchCalls.length;
      const r2 = await (
        await fetch(`${baseUrl}/api/onboarding/round`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            round: 2,
            selectedDomainIds: [round2Ids[0], round2Ids[1]],
            customDomains: [],
          }),
        })
      ).json();
      assert.equal(r2.ok, true);
      assert.equal(r2.nextRound, 3);
      assert.equal(r2.nextDomains.length, 12);
      assert.ok(searchCalls.length > searchCallsBeforeR2, '进入第 3 轮时必须调用搜索工具探测知乎热议领域');
      assert.ok((r2.roundMeta?.round3SearchPostsCount || 0) >= 6, '应记录真实知乎搜索热帖条数');

      // 验证第 3 轮与前两轮完全不重复且带有知乎热议标签
      const round3Ids = r2.nextDomains.map((d) => d.id);
      const round3Names = r2.nextDomains.map((d) => d.name);
      for (const name of round3Names) {
        assert.equal(round1Names.includes(name), false, `第 3 轮不得重复第 1 轮领域 ${name}`);
        assert.equal(round2Names.includes(name), false, `第 3 轮不得重复第 2 轮领域 ${name}`);
      }
      assert.match(r2.nextDomains[0].tag, /知乎热议/);

      // 6. 提交第 3 轮（选择前 2 个实时搜出的知乎热议领域）
      const r3 = await (
        await fetch(`${baseUrl}/api/onboarding/round`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            round: 3,
            selectedDomainIds: [round3Ids[0], round3Ids[1]],
            customDomains: [],
          }),
        })
      ).json();
      assert.equal(r3.ok, true);
      assert.equal(r3.allRoundsDone, true);

      // 7. Finalize 合并 OAuth 收藏 + 三轮初始数据（含自定义搜索与第 3 轮热议实帖）并生成星图
      const finRes = await fetch(`${baseUrl}/api/onboarding/finalize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      assert.equal(finRes.status, 200);
      const fin = await finRes.json();
      assert.equal(fin.ok, true);
      assert.equal(fin.summary.oauthCount, 1);
      assert.ok(
        fin.summary.planetsCount >= 20 && fin.summary.planetsCount <= 30,
        `初始星图星球总数应控制在 20~30 颗区间，实际为 ${fin.summary.planetsCount}`,
      );

      const userDbData = await app.userDb.read();
      const keys = new Set(userDbData.records.map((r) => r.key));
      assert.equal(keys.has('article:oauth_fav_001'), true, '应保留先前 OAuth 收藏记录');
      assert.equal(keys.has('article:custom_qec_1'), true, '应包含自定义领域搜索记录');
      const hasHotRecord = [...keys].some((k) => k.startsWith('article:zhihu_hot_'));
      assert.equal(hasHotRecord, true, '选择第 3 轮知乎热议领域后，应直接将搜到的高互动知乎热帖合入总数据');

      // 8. 核验 reset
      const resetJson = await (await fetch(`${baseUrl}/api/onboarding/reset`, { method: 'POST' })).json();
      assert.equal(resetJson.ok, true);
      assert.equal(resetJson.state.currentRound, 1);
      assert.equal(resetJson.state.roundDomains.length, 12);
    } finally {
      app.server.closeAllConnections?.();
      await app.close();
    }
  });
});
