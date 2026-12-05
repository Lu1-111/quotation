const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {
  normalizeBaseURL,
  isApiConfigReady,
  resolveSecretsDir,
  getApiConfig,
  saveApiConfig,
  testApiConfig,
} = require('../src/api-config.cjs');

test('normalizeBaseURL 与 isApiConfigReady：云端需 API Key，本机回环可免 Key', () => {
  assert.equal(normalizeBaseURL('https://api.deepseek.com/v1/chat/completions/'), 'https://api.deepseek.com/v1');
  assert.equal(isApiConfigReady({ baseURL: 'https://api.deepseek.com/v1', modelName: 'deepseek-chat', apiKeyConfigured: false }), false);
  assert.equal(isApiConfigReady({ baseURL: 'https://api.deepseek.com/v1', modelName: 'deepseek-chat', apiKeyConfigured: true }), true);
  assert.equal(isApiConfigReady({ baseURL: 'http://127.0.0.1:11434/v1', modelName: 'qwen2.5', apiKeyConfigured: false }), true);
  assert.equal(isApiConfigReady({ baseURL: '', modelName: 'deepseek-chat', apiKeyConfigured: true }), false);
});

test('resolveSecretsDir：打包态与开发态及环境变量覆写', () => {
  const pkgDir = resolveSecretsDir({
    paths: { dataDir: '/app-data', repoRoot: '/repo' },
    isPackaged: true,
    env: {},
  });
  assert.equal(pkgDir, path.join('/app-data', 'star-atlas-secrets'));

  const devDir = resolveSecretsDir({
    paths: { dataDir: '/app-data', repoRoot: '/repo' },
    isPackaged: false,
    env: {},
  });
  assert.equal(devDir, path.join('/repo', 'star-atlas', '.data'));

  const override = resolveSecretsDir({
    paths: { dataDir: '/app-data', repoRoot: '/repo' },
    isPackaged: true,
    env: { STAR_ATLAS_SECRETS_DIR: path.join(os.tmpdir(), 'custom-secrets') },
  });
  assert.equal(override, path.resolve(path.join(os.tmpdir(), 'custom-secrets')));
});

test('getApiConfig / saveApiConfig：服务不可达时自动回退磁盘原子读写并保留已有密钥', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-api-cfg-'));
  const failFetch = async () => { throw new Error('ECONNREFUSED'); };
  try {
    const initial = await getApiConfig({ serviceUrl: 'http://127.0.0.1:1', secretsDir: dir, env: {}, fetchImpl: failFetch });
    assert.equal(initial.ready, false);
    assert.equal(initial.source, 'disk');

    const saved = await saveApiConfig(
      { baseURL: 'https://api.deepseek.com/v1/chat/completions', modelName: 'deepseek-chat', apiKey: 'sk-test-123' },
      { serviceUrl: 'http://127.0.0.1:1', secretsDir: dir, env: {}, fetchImpl: failFetch },
    );
    assert.equal(saved.baseURL, 'https://api.deepseek.com/v1');
    assert.equal(saved.modelName, 'deepseek-chat');
    assert.equal(saved.apiKeyConfigured, true);
    assert.equal(saved.ready, true);

    // 留空 apiKey 再次保存模型名，原有密钥应保持不变
    const updated = await saveApiConfig(
      { baseURL: 'https://api.deepseek.com/v1', modelName: 'deepseek-reasoner', apiKey: '' },
      { serviceUrl: 'http://127.0.0.1:1', secretsDir: dir, env: {}, fetchImpl: failFetch },
    );
    assert.equal(updated.modelName, 'deepseek-reasoner');
    assert.equal(updated.apiKeyConfigured, true);
    assert.equal(updated.ready, true);

    await assert.rejects(
      saveApiConfig({ baseURL: 'ftp://bad.example', modelName: 'x' }, { secretsDir: dir, fetchImpl: failFetch }),
      /http:\/\/ 或 https:\/\//,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('getApiConfig / saveApiConfig / testApiConfig：服务在线时优先走本机 /api/settings 接口', async () => {
  let stored = { baseURL: '', modelName: '', apiKeyConfigured: false, zhihuAccessSecretConfigured: false, ready: false };
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
    if (req.method === 'GET' && req.url === '/api/settings') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(stored));
      return;
    }
    if (req.method === 'POST' && req.url === '/api/settings') {
      stored = {
        baseURL: body.baseURL || stored.baseURL,
        modelName: body.modelName || stored.modelName,
        apiKeyConfigured: Boolean(body.apiKey) || stored.apiKeyConfigured,
        zhihuAccessSecretConfigured: Boolean(body.zhihuAccessSecret) || stored.zhihuAccessSecretConfigured,
        ready: true,
      };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(stored));
      return;
    }
    if (req.method === 'POST' && req.url === '/api/settings/test') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, modelName: body.modelName, elapsedMs: 120, sample: '连通正常' }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const serviceUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const saved = await saveApiConfig(
      { baseURL: 'https://api.openai.com/v1', modelName: 'gpt-4o-mini', apiKey: 'sk-live' },
      { serviceUrl, secretsDir: os.tmpdir(), env: {} },
    );
    assert.equal(saved.source, 'service');
    assert.equal(saved.ready, true);

    const fetched = await getApiConfig({ serviceUrl, secretsDir: os.tmpdir(), env: {} });
    assert.equal(fetched.source, 'service');
    assert.equal(fetched.modelName, 'gpt-4o-mini');

    const tested = await testApiConfig({ baseURL: 'https://api.openai.com/v1', modelName: 'gpt-4o-mini' }, { serviceUrl });
    assert.equal(tested.ok, true);
    assert.equal(tested.sample, '连通正常');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
