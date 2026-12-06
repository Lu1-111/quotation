import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createProfileAgent, buildProfilePromptFromUserDb } from '../src/agents/profile-agent.mjs';
import { createStarAtlasApp } from '../src/app.mjs';
import { createZhihuOAuthService } from '../src/auth/zhihu-oauth.mjs';
import { createAccountDatabaseManager } from '../src/db/account-manager.mjs';

function makeMockResponse() {
  const state = {
    statusCode: 200,
    headers: {},
    body: '',
  };
  const res = {
    writeHead(code, headers = {}) {
      state.statusCode = code;
      state.headers = headers;
    },
    end(chunk = '') {
      state.body += String(chunk || '');
    },
  };
  return { res, state };
}

function extractCookies(setCookieHeader) {
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : setCookieHeader ? [setCookieHeader] : [];
  return list
    .map((entry) => String(entry).split(';')[0].trim())
    .filter(Boolean)
    .join('; ');
}

function makeOAuthEnv(extra = {}) {
  return {
    ZHIHU_OAUTH_APP_ID: '1194',
    ZHIHU_OAUTH_APP_KEY: 'test-app-key-placeholder',
    ZHIHU_OAUTH_REDIRECT_URI: 'https://atlas.example.com/auth/zhihu/callback',
    ZHIHU_ACCESS_SECRET: 'test-access-secret-placeholder',
    ...extra,
  };
}

test('OAuth 回调兼容知乎实测不返 state：通过 FLOW_COOKIE 完成授权并标记 stateVerified=false', async () => {
  const fetchCalls = [];
  const oauth = createZhihuOAuthService({
    env: makeOAuthEnv(),
    fetchImpl: async (url, opts = {}) => {
      const target = String(url);
      fetchCalls.push({ url: target, headers: opts.headers || {} });
      if (target === 'https://openapi.zhihu.com/access_token') {
        return new Response(
          JSON.stringify({ code: 20000, data: { access_token: 'oauth-tok-no-state', expires_in: 3600 } }),
          { status: 200 },
        );
      }
      if (target === 'https://openapi.zhihu.com/user') {
        return new Response(
          JSON.stringify({ code: 20000, data: { uid: '98765432101234567890', fullname: '星图测试者' } }),
          { status: 200 },
        );
      }
      throw new Error(`unexpected fetch: ${target}`);
    },
  });

  // 1. 发起登录
  const startMock = makeMockResponse();
  oauth.handleStart({ headers: {} }, startMock.res, 'https://atlas.example.com');
  assert.equal(startMock.state.statusCode, 303);
  assert.ok(startMock.state.headers.Location.startsWith('https://openapi.zhihu.com/authorize?'));
  const flowCookie = extractCookies(startMock.state.headers['Set-Cookie']);
  assert.ok(flowCookie.startsWith('star_atlas_zhihu_flow='));

  // 2. 模拟知乎真实回调：仅带 authorization_code，无 state
  let authedSession = null;
  const cbMock = makeMockResponse();
  await oauth.handleCallback(
    { headers: { cookie: flowCookie } },
    cbMock.res,
    new URL('https://atlas.example.com/auth/zhihu/callback?authorization_code=code-no-state'),
    async (sess) => {
      authedSession = sess;
    },
  );
  assert.equal(cbMock.state.statusCode, 303);
  assert.equal(cbMock.state.headers.Location, 'https://atlas.example.com/?oauth=ok');
  assert.ok(authedSession);
  assert.equal(authedSession.accountId, 'uid:98765432101234567890');
  assert.equal(authedSession.nickname, '星图测试者');
  assert.equal(authedSession.stateVerified, false);

  // 校验 /user 携带了双凭证请求头
  const userCall = fetchCalls.find((c) => c.url === 'https://openapi.zhihu.com/user');
  assert.equal(userCall.headers.Authorization, 'Bearer test-access-secret-placeholder');
  assert.equal(userCall.headers['X-OAuth-Token'], 'oauth-tok-no-state');

  const sessCookie = extractCookies(cbMock.state.headers['Set-Cookie'])
    .split(';')
    .find((c) => c.includes('star_atlas_zhihu_session=')) || extractCookies(cbMock.state.headers['Set-Cookie']);
  const readSess = oauth.getSession({ headers: { cookie: sessCookie } });
  assert.equal(readSess.stateVerified, false);
  assert.equal(readSess.accountId, 'uid:98765432101234567890');
});

test('OAuth 回调携带正确 state 时置 stateVerified=true，错误 state 被拒绝', async () => {
  const oauth = createZhihuOAuthService({
    env: makeOAuthEnv(),
    fetchImpl: async (url) => {
      const target = String(url);
      if (target === 'https://openapi.zhihu.com/access_token') {
        return new Response(JSON.stringify({ access_token: 'oauth-tok-with-state', expires_in: 3600 }), { status: 200 });
      }
      if (target === 'https://openapi.zhihu.com/user') {
        return new Response(JSON.stringify({ data: { hash_id: 'abc123hash', name: '有State用户' } }), { status: 200 });
      }
      throw new Error(`unexpected fetch: ${target}`);
    },
  });

  const startMock = makeMockResponse();
  oauth.handleStart({ headers: {} }, startMock.res, 'https://atlas.example.com');
  const authUrl = new URL(startMock.state.headers.Location);
  const stateParam = authUrl.searchParams.get('state');
  const flowCookie = extractCookies(startMock.state.headers['Set-Cookie']);

  // 错误 state 先被拦截（不销毁原有效 flow）
  const badMock = makeMockResponse();
  await oauth.handleCallback(
    { headers: { cookie: flowCookie } },
    badMock.res,
    new URL('https://atlas.example.com/auth/zhihu/callback?authorization_code=x&state=sa.wrong_state_value_12345678901234567890123'),
  );
  assert.equal(badMock.state.headers.Location, 'https://atlas.example.com/?oauth_error=expired');

  // 正确 state 通过
  const okMock = makeMockResponse();
  let authed = null;
  await oauth.handleCallback(
    { headers: { cookie: flowCookie } },
    okMock.res,
    new URL(`https://atlas.example.com/auth/zhihu/callback?authorization_code=ok-code&state=${encodeURIComponent(stateParam)}`),
    async (s) => { authed = s; },
  );
  assert.equal(okMock.state.headers.Location, 'https://atlas.example.com/?oauth=ok');
  assert.equal(authed.stateVerified, true);
  assert.equal(authed.accountId, 'hash:abc123hash');
});

test('/user 接口异常或字段缺失时不阻断登录，自动使用 oauth 摘要兜底标识', async () => {
  const oauth = createZhihuOAuthService({
    env: makeOAuthEnv(),
    fetchImpl: async (url) => {
      const target = String(url);
      if (target === 'https://openapi.zhihu.com/access_token') {
        return new Response(JSON.stringify({ access_token: 'fallback-token-xyz' }), { status: 200 });
      }
      if (target === 'https://openapi.zhihu.com/user') {
        return new Response('internal error', { status: 500 });
      }
      throw new Error(`unexpected fetch: ${target}`);
    },
  });

  const startMock = makeMockResponse();
  oauth.handleStart({ headers: {} }, startMock.res, 'https://atlas.example.com');
  const flowCookie = extractCookies(startMock.state.headers['Set-Cookie']);

  const cbMock = makeMockResponse();
  let authed = null;
  await oauth.handleCallback(
    { headers: { cookie: flowCookie } },
    cbMock.res,
    new URL('https://atlas.example.com/auth/zhihu/callback?authorization_code=ok-code'),
    async (s) => { authed = s; },
  );
  assert.equal(cbMock.state.headers.Location, 'https://atlas.example.com/?oauth=ok');
  assert.ok(authed.accountId.startsWith('oauth:'));
  assert.equal(authed.nickname, '知乎用户');
});

test('5 项官方用户接口同步：支持创作翻页、收藏夹内容合并去重、保留 Author/Topics 并注入画像与 3D 星图', async () => {
  const oauth = createZhihuOAuthService({
    env: makeOAuthEnv(),
    fetchImpl: async (url) => {
      const u = new URL(String(url));
      if (u.pathname === '/api/v1/user/contents') {
        const offset = u.searchParams.get('Offset');
        if (offset === '0') {
          return new Response(JSON.stringify({
            Code: 0,
            Message: 'success',
            Data: {
              Items: [{
                ContentType: 'article',
                Url: 'https://zhuanlan.zhihu.com/p/5001',
                CreatedAt: 1760000100,
                LikeCount: 120,
                CommentCount: 18,
                Title: 'KV Cache 显存优化与 PagedAttention 机制',
                Summary: '分析大模型推理过程中 KV Cache 分页内存管理与注意力吞吐优化原理。',
              }],
              Paging: { IsEnd: false, NextOffset: '1', Totals: 2 },
            },
          }), { status: 200 });
        }
        return new Response(JSON.stringify({
          Code: 0,
          Message: 'success',
          Data: {
            Items: [{
              ContentType: 'answer',
              Url: 'https://www.zhihu.com/answer/5002',
              CreatedAt: 1760000200,
              LikeCount: 64,
              CommentCount: 9,
              Title: '强化学习 GRPO 相对优势估计的原理',
              Summary: '组内归一化奖励估计省去 Critic 网络显存开销并配合 KL 散度防止坍缩。',
            }],
            Paging: { IsEnd: true, Totals: 2 },
          },
        }), { status: 200 });
      }
      if (u.pathname === '/api/v1/user/collections') {
        return new Response(JSON.stringify({
          Code: 0,
          Message: 'success',
          Data: {
            Items: [{
              ContentType: 'article',
              Url: 'https://zhuanlan.zhihu.com/p/6001',
              CreatedAt: 1760000000,
              FavTime: 1760000300,
              LikeCount: 310,
              CommentCount: 42,
              Title: 'CRISPR-Cas9 基因编辑原理与脱靶控制',
              Summary: '简短摘要',
              Favlists: [{ UrlToken: 8801, Title: '生物医学前沿', Url: 'https://www.zhihu.com/collection/8801' }],
              Author: { Name: '分子生物作者' },
            }],
          },
        }), { status: 200 });
      }
      if (u.pathname === '/api/v1/user/favlists') {
        return new Response(JSON.stringify({
          Code: 0,
          Message: 'success',
          Data: {
            Items: [
              { UrlToken: 8801, Title: '生物医学前沿', Description: '生命科学精选', IsPublic: true },
              { UrlToken: 8802, Title: '大模型系统', Description: 'AI 架构与推理', IsPublic: true },
              { UrlToken: 8803, Title: '私密收藏夹', Description: '', IsPublic: false },
            ],
          },
        }), { status: 200 });
      }
      if (u.pathname === '/api/v1/user/favlist_contents') {
        const token = u.searchParams.get('FavlistUrlToken');
        if (token === '8801') {
          return new Response(JSON.stringify({
            Code: 0,
            Message: 'success',
            Data: {
              Items: [{
                ContentType: 'article',
                Url: 'https://zhuanlan.zhihu.com/p/6001',
                CreatedAt: 1760000000,
                FavTime: 1760000300,
                LikeCount: 310,
                CommentCount: 42,
                Title: 'CRISPR-Cas9 基因编辑原理与脱靶控制',
                Summary: '更完整的摘要：解析 sgRNA 与 PAM 序列协同识别 DNA 目标位点及高保真变体降低双链断裂风险的策略。',
                Author: { Name: '分子生物作者' },
              }],
              Paging: { IsEnd: true, Totals: 1 },
            },
          }), { status: 200 });
        }
        if (token === '8802') {
          return new Response(JSON.stringify({
            Code: 0,
            Message: 'success',
            Data: {
              Items: [{
                ContentType: 'answer',
                Url: 'https://www.zhihu.com/answer/6002',
                CreatedAt: 1759990000,
                FavTime: 1760000500,
                LikeCount: 520,
                CommentCount: 65,
                Title: 'Transformer 旋转位置编码 RoPE 数学推导',
                Summary: '利用复数平面旋转矩阵令注意力内积只依赖相对距离 m-n，提升长上下文外推能力。',
                Author: { Name: '算法工程师' },
              }],
              Paging: { IsEnd: true, Totals: 1 },
            },
          }), { status: 200 });
        }
      }
      if (u.pathname === '/api/v1/user/followees') {
        return new Response(JSON.stringify({
          Code: 0,
          Message: 'success',
          Data: {
            Items: [
              { Fullname: '深度学习研究员', UrlToken: 'dl-researcher', Url: 'https://www.zhihu.com/people/dl-researcher', Headline: '专注 LLM 推理与算子优化', FollowerCount: 12000 },
            ],
            Paging: { IsEnd: true, Totals: 1 },
          },
        }), { status: 200 });
      }
      throw new Error(`unexpected fetch: ${u.href}`);
    },
  });

  const data = await oauth.fetchOfficialUserData('oauth-token-1');
  assert.equal(data.creations.length, 2, '应自动翻页拿到 2 条创作');
  assert.equal(data.creations[0].kind, 'creations');
  assert.equal(data.collections.length, 2, '6001 应与近期收藏去重合并，保留 6001 与 6002');
  const item6001 = data.collections.find((c) => c.contentId === '6001');
  assert.equal(item6001.author, '分子生物作者');
  assert.ok(item6001.summary.includes('更完整的摘要'));
  assert.ok(item6001.topics.some((t) => t.name === '生物医学前沿'));
  const item6002 = data.collections.find((c) => c.contentId === '6002');
  assert.ok(item6002.topics.some((t) => t.name === '大模型系统'));
  assert.equal(data.followees.length, 1);
  assert.equal(data.followees[0].fullname, '深度学习研究员');

  // 验证下游全链路：写入 userDb -> 画像 Prompt 含关注者 -> 星图生成星球 -> OAuth 阅读器免浏览器加载
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'star-atlas-oauth-test-'));
  try {
    const app = await createStarAtlasApp({
      dataDir: path.join(tmpDir, 'data'),
      secretsDir: path.join(tmpDir, 'secrets'),
      getModelOverride: () => ({ model: null, modelName: null, config: {} }),
      enableWikiFallback: false,
      autoWatch: false,
    });

    try {
      const account = { accountId: 'uid:10086', nickname: '测试学者' };
      await app.accountManager.switchAccount({ id: account.accountId, nickname: account.nickname, provider: 'oauth' });

      // 预先写入一条探索记录，验证重新同步 OAuth 时不会被抹掉
      await app.userDb.upsertRecords([{
        key: 'article:99999',
        contentId: '99999',
        contentType: 'article',
        kind: 'history',
        kinds: ['history', 'warp'],
        title: '量子纠错表面码基础',
        summary: '通过二维晶格稳定子测量保护逻辑量子比特。',
        observedAt: new Date().toISOString(),
        weight: 5,
      }]);

      const syncRes = await app.collector.syncFromOAuthRecords({
        account,
        oauthRecords: [...data.creations, ...data.collections],
        followees: data.followees,
        fetchDurationMs: 120,
      });

      assert.equal(syncRes.syncStats.source, 'zhihu_oauth_official');
      assert.ok(syncRes.syncStats.fetchDurationMs >= 120);

      const savedUserDb = await app.userDb.read();
      assert.equal(savedUserDb.followees.length, 1);
      assert.ok(savedUserDb.records.some((r) => r.key === 'article:99999'), '既有的探索记录应保留');
      assert.ok(savedUserDb.records.some((r) => r.key === 'article:5001'), '个人创作应入库');
      assert.ok(savedUserDb.records.some((r) => r.key === 'answer:6002'), '收藏夹内容应入库');

      const promptText = buildProfilePromptFromUserDb(savedUserDb);
      assert.ok(promptText.includes('[创作｜article'), '画像提示词应识别创作类型');
      assert.ok(promptText.includes('深度学习研究员'), '画像提示词应包含关注的创作者参考');

      const profileAgent = createProfileAgent({
        userDb: app.userDb,
        profileStore: app.profileStore,
        getModel: () => ({ model: null, modelName: null }),
      });
      await profileAgent.run({ force: true });

      const starMap = await app.starMapStore.read();
      assert.ok(starMap.planets.length >= 4, `星图应产出至少 4 颗星球，实际 ${starMap.planets.length}`);

      // OAuth 账号下站内阅读器不应尝试拉起本地浏览器，直接透传官方摘要且无需重新登录
      const loaded = await app.exploration.reloadPost({
        key: 'answer:6002',
        contentId: '6002',
        contentType: 'answer',
        title: 'Transformer 旋转位置编码 RoPE 数学推导',
        url: 'https://www.zhihu.com/answer/6002',
        rawExcerpt: '利用复数平面旋转矩阵令注意力内积只依赖相对距离 m-n，提升长上下文外推能力。',
      });
      assert.equal(loaded.requiresLogin, false);
      assert.equal(loaded.viewer.loggedIn, true);
      assert.ok(loaded.article.contentHtml.includes('旋转矩阵'));
    } finally {
      await app.close();
    }
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test('提高收藏上限与分页：拉取全部 7 个公开收藏夹（跳过私密）、支持单夹翻页 >150 条、onProgress 单调完结且入库 >100 条', async () => {
  const requestedFavTokens = [];
  let page2Requested = false;

  const makeItems = (prefixId, count, titlePrefix) =>
    Array.from({ length: count }, (_, i) => ({
      ContentType: 'article',
      Url: `https://zhuanlan.zhihu.com/p/${prefixId * 1000 + i + 1}`,
      CreatedAt: 1760000000 + i,
      FavTime: 1761000000 + prefixId * 1000 + i,
      LikeCount: 100 + i,
      CommentCount: 10,
      Title: `${titlePrefix}原理与体系分析第 ${i + 1} 讲`,
      Summary: `系统阐述${titlePrefix}的核心机制与工程推导过程（条目 ${i + 1}）。`,
      Author: { Name: `作者${prefixId}` },
    }));

  const oauth = createZhihuOAuthService({
    env: makeOAuthEnv(),
    fetchImpl: async (url) => {
      const u = new URL(String(url));
      if (u.pathname === '/api/v1/user/contents') {
        return new Response(JSON.stringify({ Code: 0, Data: { Items: [], Paging: { IsEnd: true, Totals: 0 } } }), { status: 200 });
      }
      if (u.pathname === '/api/v1/user/collections') {
        return new Response(JSON.stringify({ Code: 0, Data: { Items: [] } }), { status: 200 });
      }
      if (u.pathname === '/api/v1/user/followees') {
        return new Response(JSON.stringify({ Code: 0, Data: { Items: [], Paging: { IsEnd: true, Totals: 0 } } }), { status: 200 });
      }
      if (u.pathname === '/api/v1/user/favlists') {
        return new Response(JSON.stringify({
          Code: 0,
          Data: {
            Items: [
              { UrlToken: 9001, Title: '大模型架构', IsPublic: true },
              { UrlToken: 9002, Title: '量子物理', IsPublic: true },
              { UrlToken: 9003, Title: '分布式系统', IsPublic: true },
              { UrlToken: 9004, Title: '信息论', IsPublic: true },
              { UrlToken: 9005, Title: '认知科学', IsPublic: true },
              { UrlToken: 9006, Title: '现代历史', IsPublic: true },
              { UrlToken: 9007, Title: '数学基础', IsPublic: true },
              { UrlToken: 9999, Title: '私密收藏夹', IsPublic: false },
            ],
          },
        }), { status: 200 });
      }
      if (u.pathname === '/api/v1/user/favlist_contents') {
        const token = u.searchParams.get('FavlistUrlToken');
        const offset = u.searchParams.get('Offset') || '0';
        requestedFavTokens.push(`${token}:${offset}`);
        if (token === '9999') {
          throw new Error('不应请求私密收藏夹');
        }
        if (token === '9001') {
          if (offset === '0') {
            return new Response(JSON.stringify({
              Code: 0,
              Data: {
                Items: makeItems(1, 50, '大模型推理'),
                Paging: { IsEnd: false, NextOffset: '50', Totals: 80 },
              },
            }), { status: 200 });
          }
          if (offset === '50') {
            page2Requested = true;
            return new Response(JSON.stringify({
              Code: 0,
              Data: {
                Items: makeItems(101, 30, '大模型算子'),
                Paging: { IsEnd: true, Totals: 80 },
              },
            }), { status: 200 });
          }
        }
        const idx = Number(token) - 9000;
        return new Response(JSON.stringify({
          Code: 0,
          Data: {
            Items: makeItems(idx, 15, `专题${idx}`),
            Paging: { IsEnd: true, Totals: 15 },
          },
        }), { status: 200 });
      }
      throw new Error(`unexpected fetch: ${u.href}`);
    },
  });

  const progressEvents = [];
  const data = await oauth.fetchOfficialUserData('oauth-token-big', {
    onProgress(info) {
      progressEvents.push({ ...info });
    },
  });

  for (const tk of ['9001', '9002', '9003', '9004', '9005', '9006', '9007']) {
    assert.ok(requestedFavTokens.some((e) => e.startsWith(`${tk}:`)), `应请求公开收藏夹 ${tk}`);
  }
  assert.equal(requestedFavTokens.some((e) => e.startsWith('9999:')), false, '私密收藏夹不得请求');
  assert.equal(page2Requested, true, '分页收藏夹第 2 页 Offset=50 应被请求');
  assert.equal(data.summary.favlistsFetched, 7);
  assert.ok(data.collections.length > 150 && data.collections.length <= 300, `收藏应为 170 条左右，实际 ${data.collections.length}`);

  assert.ok(progressEvents.length >= 5, 'onProgress 应被多次回调');
  for (let i = 1; i < progressEvents.length; i += 1) {
    assert.ok(progressEvents[i].done >= progressEvents[i - 1].done, 'progress done 必须单调递增');
  }
  const lastEv = progressEvents[progressEvents.length - 1];
  assert.equal(lastEv.done, lastEv.expected, '最终回调 done 应等于 expected');

  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'star-atlas-oauth-cap-'));
  try {
    const app = await createStarAtlasApp({
      dataDir: path.join(tmpDir, 'data'),
      secretsDir: path.join(tmpDir, 'secrets'),
      getModelOverride: () => ({ model: null, modelName: null, config: {} }),
      enableWikiFallback: false,
      autoWatch: false,
    });
    try {
      const syncRes = await app.collector.syncFromOAuthRecords({
        account: { accountId: 'uid:88888', nickname: '收藏达人' },
        oauthRecords: [...data.creations, ...data.collections],
        followees: data.followees,
        fetchDurationMs: 200,
      });
      assert.ok(syncRes.userDbData.records.length > 100, `入库记录应突破旧 100 条上限，实际 ${syncRes.userDbData.records.length}`);
      assert.equal(syncRes.userDbData.records.length, data.collections.length);
    } finally {
      await app.close();
    }
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test('同毫秒高并发 ensureAccountStores / 多账号注册不发生 active-account.json 临时文件 ENOENT 碰撞', async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'star-atlas-concurrent-'));
  try {
    const manager = createAccountDatabaseManager({ dataDir: tmpDir });
    await manager.initialize();

    // 模拟登录回跳瞬间同一毫秒内 30 个并发请求（含同账号重复请求与多账号并发首次注册）
    const tasks = [];
    for (let i = 0; i < 20; i += 1) {
      tasks.push(
        manager.ensureAccountStores({
          id: 'uid:10001',
          nickname: '高并发用户A',
          provider: 'oauth',
        }),
      );
    }
    for (let i = 0; i < 10; i += 1) {
      tasks.push(
        manager.ensureAccountStores({
          id: `uid:${20000 + i}`,
          nickname: `并发用户${i}`,
          provider: 'oauth',
        }),
      );
    }

    const results = await Promise.all(tasks);
    assert.equal(results.length, 30);
    // 同一账号应复用同一个 stores 实例
    const firstStore = results[0].stores;
    for (let i = 1; i < 20; i += 1) {
      assert.equal(results[i].stores, firstStore, '同一账号并发初始化应复用同一 stores 实例');
    }

    // active-account.json 必须完整落盘且可正常解析
    const raw = await readFile(path.join(tmpDir, 'active-account.json'), 'utf8');
    const parsed = JSON.parse(raw);
    assert.equal(parsed.knownAccounts.length, 11);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});
