// 桌面客户端大模型与 API 配置管理（无 Electron 依赖，单测可直接调用）：
// - 服务运行中优先经本机 star-atlas 的 /api/settings 与 /api/settings/test 读写，立即生效并触发星史预热；
// - 服务未启动时自动回退到 secretsDir 下的 settings.json / secrets.json 原子读写。
const fs = require('node:fs');
const path = require('node:path');

const LOOPBACK_URL_RE = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/i;

function normalizeBaseURL(raw) {
  let url = String(raw || '').trim();
  if (!url) return '';
  url = url.replace(/\/+$/, '');
  url = url.replace(/\/chat\/completions$/i, '');
  url = url.replace(/\/+$/, '');
  return url;
}

function isLoopbackBaseURL(baseURL) {
  return LOOPBACK_URL_RE.test(String(baseURL || '').trim());
}

function isApiConfigReady(cfg) {
  const baseURL = normalizeBaseURL(cfg?.baseURL);
  const modelName = String(cfg?.modelName || '').trim();
  if (!baseURL || !modelName) return false;
  return Boolean(cfg?.apiKeyConfigured) || isLoopbackBaseURL(baseURL);
}

function resolveSecretsDir({ paths, isPackaged = false, env = process.env } = {}) {
  if (env?.STAR_ATLAS_SECRETS_DIR) return path.resolve(env.STAR_ATLAS_SECRETS_DIR);
  if (isPackaged && paths?.dataDir) return path.join(paths.dataDir, 'star-atlas-secrets');
  if (paths?.repoRoot) return path.join(paths.repoRoot, 'star-atlas', '.data');
  return path.join(paths?.dataDir || process.cwd(), 'star-atlas-secrets');
}

function readJsonSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return {};
  }
}

function atomicWriteJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, filePath);
}

function readConfigFromDisk(secretsDir, env = process.env) {
  const settings = readJsonSafe(path.join(secretsDir, 'settings.json'));
  const secrets = readJsonSafe(path.join(secretsDir, 'secrets.json'));
  const baseURL = normalizeBaseURL(settings.baseURL || env.AGENT_BASE_URL || '');
  const modelName = String(settings.modelName || env.AGENT_MODEL || '').trim();
  const apiKey = String(secrets.apiKey || env.AGENT_API_KEY || '').trim();
  const zhihuAccessSecret = String(secrets.zhihuAccessSecret || env.ZHIHU_ACCESS_SECRET || '').trim();
  const publicCfg = {
    baseURL,
    modelName,
    apiKeyConfigured: Boolean(apiKey),
    zhihuAccessSecretConfigured: Boolean(zhihuAccessSecret),
  };
  return {
    ...publicCfg,
    ready: isApiConfigReady(publicCfg),
    source: 'disk',
  };
}

function writeConfigToDisk(secretsDir, payload, env = process.env) {
  const settingsPath = path.join(secretsDir, 'settings.json');
  const secretsPath = path.join(secretsDir, 'secrets.json');
  const currentSettings = readJsonSafe(settingsPath);
  const currentSecrets = readJsonSafe(secretsPath);

  const nextSettings = {
    ...currentSettings,
    ...(typeof payload.baseURL === 'string' ? { baseURL: normalizeBaseURL(payload.baseURL) } : {}),
    ...(typeof payload.modelName === 'string' ? { modelName: payload.modelName.trim() } : {}),
  };
  atomicWriteJson(settingsPath, nextSettings);

  const nextSecrets = { ...currentSecrets };
  let secretsDirty = false;
  if (typeof payload.apiKey === 'string' && payload.apiKey.trim()) {
    nextSecrets.apiKey = payload.apiKey.trim();
    secretsDirty = true;
  }
  if (typeof payload.zhihuAccessSecret === 'string' && payload.zhihuAccessSecret.trim()) {
    nextSecrets.zhihuAccessSecret = payload.zhihuAccessSecret.trim();
    secretsDirty = true;
  }
  if (secretsDirty) {
    atomicWriteJson(secretsPath, nextSecrets);
  }
  return readConfigFromDisk(secretsDir, env);
}

function validateSavePayload(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('API 配置参数必须是对象');
  const baseURL = typeof raw.baseURL === 'string' ? normalizeBaseURL(raw.baseURL) : undefined;
  const modelName = typeof raw.modelName === 'string' ? raw.modelName.trim() : undefined;
  const apiKey = typeof raw.apiKey === 'string' ? raw.apiKey.trim() : undefined;
  const zhihuAccessSecret = typeof raw.zhihuAccessSecret === 'string' ? raw.zhihuAccessSecret.trim() : undefined;

  if (baseURL) {
    let parsed;
    try {
      parsed = new URL(baseURL);
    } catch {
      throw new Error('Base URL 格式无效，请填写完整的 http:// 或 https:// 地址');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('Base URL 仅支持 http:// 或 https:// 协议');
    }
  }
  return { baseURL, modelName, apiKey, zhihuAccessSecret };
}

function serviceOriginFromConfig(config) {
  const atlas = (config?.services || []).find((s) => s.id === 'star-atlas') || (config?.services || [])[0];
  const port = atlas?.primaryPort || 3300;
  return `http://127.0.0.1:${port}`;
}

async function getApiConfig({ serviceUrl = 'http://127.0.0.1:3300', secretsDir, env = process.env, fetchImpl = fetch } = {}) {
  try {
    const res = await fetchImpl(`${serviceUrl.replace(/\/+$/, '')}/api/settings`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(2500),
    });
    if (res.ok) {
      const json = await res.json();
      const publicCfg = {
        baseURL: normalizeBaseURL(json?.baseURL || ''),
        modelName: String(json?.modelName || '').trim(),
        apiKeyConfigured: Boolean(json?.apiKeyConfigured),
        zhihuAccessSecretConfigured: Boolean(json?.zhihuAccessSecretConfigured),
      };
      return {
        ...publicCfg,
        ready: isApiConfigReady(publicCfg),
        source: 'service',
      };
    }
  } catch {
    // 服务未启动或暂未响应时回退到磁盘配置
  }
  return readConfigFromDisk(secretsDir, env);
}

async function saveApiConfig(rawPayload, { serviceUrl = 'http://127.0.0.1:3300', secretsDir, env = process.env, fetchImpl = fetch } = {}) {
  const payload = validateSavePayload(rawPayload);
  try {
    const res = await fetchImpl(`${serviceUrl.replace(/\/+$/, '')}/api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(5000),
    });
    if (res.ok) {
      const json = await res.json();
      const publicCfg = {
        baseURL: normalizeBaseURL(json?.baseURL || ''),
        modelName: String(json?.modelName || '').trim(),
        apiKeyConfigured: Boolean(json?.apiKeyConfigured),
        zhihuAccessSecretConfigured: Boolean(json?.zhihuAccessSecretConfigured),
      };
      return {
        ...publicCfg,
        ready: isApiConfigReady(publicCfg),
        source: 'service',
      };
    }
  } catch {
    // 服务未启动时直接原子写入磁盘
  }
  return writeConfigToDisk(secretsDir, payload, env);
}

async function testApiConfig(rawPayload, { serviceUrl = 'http://127.0.0.1:3300', fetchImpl = fetch } = {}) {
  const payload = validateSavePayload(rawPayload || {});
  const res = await fetchImpl(`${serviceUrl.replace(/\/+$/, '')}/api/settings/test`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(20000),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json?.ok === false) {
    throw new Error(json?.error || `连通性检测失败（HTTP ${res.status}）`);
  }
  return json;
}

module.exports = {
  normalizeBaseURL,
  isLoopbackBaseURL,
  isApiConfigReady,
  resolveSecretsDir,
  serviceOriginFromConfig,
  getApiConfig,
  saveApiConfig,
  testApiConfig,
};
