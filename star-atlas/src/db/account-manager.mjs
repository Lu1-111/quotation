// 多账号独立本地数据库管理器：
// - 每个知乎账号（以及演示账号 demo）在 data/accounts/<accountKey>/ 下拥有完全独立的本地数据库文件：
//   user-db.json / planets-db.json / star-map.json / profile.json / detail-cache.json
// - 退出登录后 activeAccount 置为 null：所有读取均返回空态，所有星图/数据写入均拒绝，绝不暴露原账号数据
// - 通过统一代理对象暴露 userDb / planetsDb / starMapStore / profileStore，切换账号时自动重绑文件监听
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createEmptyPlanetsDb, createPlanetsDatabase, PLANETS_DB_FORMAT_DECLARATION } from './planets-db.mjs';
import { createProfileStore } from './profile-store.mjs';
import { createEmptyStarMap, createStarMapStore } from './star-map-store.mjs';
import { createEmptyUserDb, createUserDatabase, USER_DB_FORMAT_DECLARATION } from './user-db.mjs';

function shortHash(value) {
  return createHash('sha256').update(String(value || '')).digest('hex').slice(0, 12);
}

function sanitizeSegment(raw) {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 36);
  return cleaned;
}

function authRequiredError(message = '当前未登录账号，请先登录知乎账号后再操作个人数据。') {
  return Object.assign(new Error(message), { status: 401, code: 'AUTH_REQUIRED' });
}

let tmpFileSeq = 0;

async function atomicWriteJson(filePath, data) {
  await mkdir(path.dirname(filePath), { recursive: true });
  const unique = `${++tmpFileSeq}.${Math.random().toString(36).slice(2, 8)}`;
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${unique}.tmp`;
  await writeFile(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  await rename(tmpPath, filePath);
}

async function readJsonSafe(filePath, fallback = null) {
  try {
    const raw = await readFile(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function createAccountDatabaseManager({ dataDir }) {
  const accountsRoot = path.join(dataDir, 'accounts');
  const registryPath = path.join(dataDir, 'active-account.json');

  let registry = {
    schemaVersion: 1,
    activeAccount: null,
    knownAccounts: [],
    nicknameAliases: {},
  };

  let activeStores = null;
  let watchingPlanets = false;
  const planetsEvents = new EventEmitter();
  let detachPlanetsListener = null;
  const requestScope = new AsyncLocalStorage();
  const storesByKey = new Map();
  const storeInitPromises = new Map();
  let registryWriteChain = Promise.resolve();

  function getEffectiveAccount() {
    const scope = requestScope.getStore();
    return scope ? scope.account : registry.activeAccount;
  }

  function getEffectiveStores() {
    const scope = requestScope.getStore();
    return scope ? scope.stores : activeStores;
  }

  function saveRegistry() {
    const snapshot = structuredClone(registry);
    const task = registryWriteChain.then(() => atomicWriteJson(registryPath, snapshot));
    registryWriteChain = task.catch(() => {});
    return task;
  }

  function resolveAccountDir(accountKey) {
    return path.join(accountsRoot, accountKey);
  }

  function resolveAccountKey({ id, slug, nickname, provider = 'zhihu' } = {}) {
    if (provider === 'demo' || id === 'demo') {
      return 'demo';
    }
    const cleanId = String(id || slug || '').trim();
    const cleanNick = String(nickname || '').trim();

    // 1. 若已知账号中存在相同 id，直接复用其专属目录
    if (cleanId) {
      const byId = (registry.knownAccounts || []).find(
        (acc) => acc.provider !== 'demo' && (acc.id === cleanId || (slug && acc.slug === slug)),
      );
      if (byId?.key) return byId.key;
    }

    // 2. 若存在同昵称的旧版单库迁移目录且尚未绑定真实 ID，自动认领该目录以无缝继承历史星图
    if (cleanNick && registry.nicknameAliases?.[cleanNick]) {
      const aliasKey = registry.nicknameAliases[cleanNick];
      const existing = (registry.knownAccounts || []).find((acc) => acc.key === aliasKey);
      if (!existing || !existing.id || existing.id === cleanId || existing.id.startsWith('legacy_')) {
        return aliasKey;
      }
    }

    // 3. 为新账号分配全新独立本地库目录
    if (cleanId) {
      const seg = sanitizeSegment(cleanId);
      const key = seg && seg.length >= 3 ? `zhihu_${seg}` : `zhihu_${shortHash(cleanId)}`;
      // 防碰撞：若该 key 已被其他 id 占用，则追加哈希区分
      const conflict = (registry.knownAccounts || []).find((acc) => acc.key === key && acc.id && acc.id !== cleanId);
      return conflict ? `zhihu_${shortHash(`${cleanId}:${cleanNick}`)}` : key;
    }
    if (cleanNick) {
      return `zhihu_nick_${shortHash(cleanNick)}`;
    }
    return `zhihu_${shortHash(Date.now())}`;
  }

  function detachCurrentPlanetsWatcher() {
    if (detachPlanetsListener) {
      detachPlanetsListener();
      detachPlanetsListener = null;
    }
    if (activeStores?.planetsDb) {
      activeStores.planetsDb.stopWatching();
    }
  }

  async function getOrCreateAccountStores(account) {
    if (!account?.key) return null;
    if (storesByKey.has(account.key)) {
      return storesByKey.get(account.key);
    }
    if (storeInitPromises.has(account.key)) {
      return storeInitPromises.get(account.key);
    }
    const initTask = (async () => {
      const accountDir = resolveAccountDir(account.key);
      await mkdir(accountDir, { recursive: true });
      const uDb = createUserDatabase(path.join(accountDir, 'user-db.json'));
      const pDb = createPlanetsDatabase(path.join(accountDir, 'planets-db.json'));
      const sMap = createStarMapStore(path.join(accountDir, 'star-map.json'));
      const prof = createProfileStore(path.join(accountDir, 'profile.json'));
      await Promise.all([uDb.ensureInitialized(), pDb.ensureInitialized(), sMap.ensureInitialized()]);
      const stores = {
        accountDir,
        detailCachePath: path.join(accountDir, 'detail-cache.json'),
        userDb: uDb,
        planetsDb: pDb,
        starMapStore: sMap,
        profileStore: prof,
      };
      storesByKey.set(account.key, stores);
      return stores;
    })().finally(() => {
      storeInitPromises.delete(account.key);
    });
    storeInitPromises.set(account.key, initTask);
    return initTask;
  }

  async function mountAccountStores(account) {
    detachCurrentPlanetsWatcher();
    const stores = await getOrCreateAccountStores(account);
    if (!stores) {
      activeStores = null;
      return null;
    }

    const onPlanetsChange = (payload) => {
      planetsEvents.emit('change', payload);
    };
    stores.planetsDb.events.on('change', onPlanetsChange);
    detachPlanetsListener = () => stores.planetsDb.events.off('change', onPlanetsChange);
    if (watchingPlanets) {
      stores.planetsDb.startWatching();
    }

    activeStores = stores;
    return activeStores;
  }

  async function migrateLegacyDataIfNeeded() {
    if (existsSync(registryPath)) return false;

    const legacyFiles = ['user-db.json', 'planets-db.json', 'star-map.json', 'profile.json', 'detail-cache.json'];
    const legacyUser = await readJsonSafe(path.join(dataDir, 'user-db.json'), null);
    const legacyMap = await readJsonSafe(path.join(dataDir, 'star-map.json'), null);
    const legacyPlanets = await readJsonSafe(path.join(dataDir, 'planets-db.json'), null);

    const hasLegacyRecords =
      (Array.isArray(legacyUser?.records) && legacyUser.records.length > 0) ||
      (Array.isArray(legacyMap?.planets) && legacyMap.planets.length > 0) ||
      (Array.isArray(legacyPlanets?.records) && legacyPlanets.records.length > 0);

    if (!hasLegacyRecords) {
      await saveRegistry();
      return false;
    }

    const isDemo = legacyUser?.source === 'demo_history';
    const nickname = String(legacyUser?.account?.nickname || '').trim();
    const hasBrowserProfile = existsSync(path.join(dataDir, 'browser-profile'));
    const key = isDemo ? 'demo' : `zhihu_legacy_${shortHash(nickname || 'default')}`;
    const targetDir = resolveAccountDir(key);
    await mkdir(targetDir, { recursive: true });

    for (const file of legacyFiles) {
      const src = path.join(dataDir, file);
      const dst = path.join(targetDir, file);
      if (existsSync(src) && !existsSync(dst)) {
        await copyFile(src, dst).catch(() => {});
      }
    }

    const migratedAccount = {
      key,
      id: isDemo ? 'demo' : `legacy_${shortHash(nickname || 'default')}`,
      slug: isDemo ? 'demo' : '',
      nickname: nickname || (isDemo ? '演示账号' : '知乎账号'),
      provider: isDemo ? 'demo' : 'zhihu',
      updatedAt: new Date().toISOString(),
    };

    registry.knownAccounts = [migratedAccount];
    if (!isDemo && nickname) {
      registry.nicknameAliases[nickname] = key;
    }
    // 仅当存在演示数据或本地持久化浏览器会话时自动恢复激活态；否则保持未登录状态
    registry.activeAccount = isDemo || hasBrowserProfile ? migratedAccount : null;
    await saveRegistry();
    return true;
  }

  async function initialize() {
    await mkdir(accountsRoot, { recursive: true });
    await migrateLegacyDataIfNeeded();
    const saved = await readJsonSafe(registryPath, null);
    if (saved && typeof saved === 'object') {
      registry = {
        schemaVersion: 1,
        // OAuth 会话只存在于服务进程中，重启后需重新授权。
        activeAccount: saved.activeAccount?.provider === 'oauth' ? null : saved.activeAccount || null,
        knownAccounts: Array.isArray(saved.knownAccounts) ? saved.knownAccounts : [],
        nicknameAliases: saved.nicknameAliases && typeof saved.nicknameAliases === 'object' ? saved.nicknameAliases : {},
      };
    }
    if (registry.activeAccount?.key) {
      await mountAccountStores(registry.activeAccount);
    }
    return registry.activeAccount;
  }

  async function registerAccountRecord({ id, slug = '', nickname = '', provider = 'zhihu' } = {}) {
    const key = resolveAccountKey({ id, slug, nickname, provider });
    const cleanId = String(id || slug || (provider === 'demo' ? 'demo' : '')).trim() || key;
    const cleanSlug = String(slug || '').trim();
    const cleanNick = String(nickname || '').trim() || (provider === 'demo' ? '演示账号' : '知乎用户');

    const idx = registry.knownAccounts.findIndex((a) => a.key === key);
    const prev = idx >= 0 ? registry.knownAccounts[idx] : null;
    const aliasChanged = provider !== 'demo' && cleanNick && registry.nicknameAliases[cleanNick] !== key;
    const recordChanged =
      !prev ||
      prev.id !== cleanId ||
      (prev.slug || '') !== cleanSlug ||
      prev.nickname !== cleanNick ||
      prev.provider !== provider ||
      Boolean(aliasChanged);

    if (!recordChanged) {
      return { account: prev, changed: false };
    }

    const now = new Date().toISOString();
    const account = {
      ...(prev || {}),
      key,
      id: cleanId,
      slug: cleanSlug,
      nickname: cleanNick,
      provider,
      updatedAt: now,
    };

    if (idx >= 0) {
      registry.knownAccounts[idx] = account;
    } else {
      registry.knownAccounts.push(account);
    }
    if (provider !== 'demo' && cleanNick) {
      registry.nicknameAliases[cleanNick] = key;
    }
    return { account, changed: true };
  }

  async function ensureAccountStores(accountInfo = {}) {
    const { account, changed } = await registerAccountRecord(accountInfo);
    if (changed) {
      await saveRegistry();
    }
    const stores = await getOrCreateAccountStores(account);
    return { account, stores };
  }

  function runWithAccount(ctxOrNull, fn) {
    const scope = ctxOrNull
      ? { account: ctxOrNull.account, stores: ctxOrNull.stores }
      : { account: null, stores: null };
    return requestScope.run(scope, fn);
  }

  async function switchAccount(accountInfo = {}) {
    const prevKey = registry.activeAccount?.key || null;
    const { account } = await registerAccountRecord(accountInfo);
    registry.activeAccount = account;
    await saveRegistry();

    const switched = prevKey !== account.key || !activeStores;
    if (switched) {
      await mountAccountStores(account);
    }
    return { account, switched, previousKey: prevKey };
  }

  async function clearActiveAccount() {
    const prev = registry.activeAccount;
    detachCurrentPlanetsWatcher();
    activeStores = null;
    registry.activeAccount = null;
    await saveRegistry();
    return prev;
  }

  function requireStores(label) {
    const stores = getEffectiveStores();
    const account = getEffectiveAccount();
    if (!stores || !account) {
      throw authRequiredError(`请先登录知乎账号后再操作${label || '个人数据'}。`);
    }
    return stores;
  }

  // ---------- 账号隔离代理：userDb ----------
  const userDbProxy = {
    get filePath() {
      return getEffectiveStores()?.userDb?.filePath || path.join(dataDir, 'user-db.json');
    },
    formatDeclaration: USER_DB_FORMAT_DECLARATION,
    async ensureInitialized() {
      const stores = getEffectiveStores();
      if (!stores) return createEmptyUserDb();
      return stores.userDb.ensureInitialized();
    },
    async read() {
      const stores = getEffectiveStores();
      if (!stores) return createEmptyUserDb();
      return stores.userDb.read();
    },
    async saveSnapshot(snapshot, meta) {
      return requireStores('用户数据库').userDb.saveSnapshot(snapshot, meta);
    },
    async upsertRecords(records, opts) {
      return requireStores('用户数据库').userDb.upsertRecords(records, opts);
    },
    async markConverted(keys) {
      return requireStores('用户数据库').userDb.markConverted(keys);
    },
    async clear() {
      return requireStores('用户数据库').userDb.clear();
    },
  };

  // ---------- 账号隔离代理：planetsDb ----------
  const planetsDbProxy = {
    get filePath() {
      return getEffectiveStores()?.planetsDb?.filePath || path.join(dataDir, 'planets-db.json');
    },
    formatDeclaration: PLANETS_DB_FORMAT_DECLARATION,
    events: planetsEvents,
    async ensureInitialized() {
      const stores = getEffectiveStores();
      if (!stores) return createEmptyPlanetsDb();
      return stores.planetsDb.ensureInitialized();
    },
    async read() {
      const stores = getEffectiveStores();
      if (!stores) return createEmptyPlanetsDb();
      return stores.planetsDb.read();
    },
    async addPlanets(list) {
      return requireStores('星球数据库').planetsDb.addPlanets(list);
    },
    async backfillSources(recordByKey) {
      const stores = getEffectiveStores();
      if (!stores) return createEmptyPlanetsDb();
      return stores.planetsDb.backfillSources(recordByKey);
    },
    async markPlaced(ids) {
      return requireStores('星球数据库').planetsDb.markPlaced(ids);
    },
    async resetAllPending() {
      return requireStores('星球数据库').planetsDb.resetAllPending();
    },
    async clear() {
      return requireStores('星球数据库').planetsDb.clear();
    },
    async getPending() {
      const stores = getEffectiveStores();
      if (!stores) return [];
      return stores.planetsDb.getPending();
    },
    startWatching() {
      watchingPlanets = true;
      if (activeStores?.planetsDb) {
        activeStores.planetsDb.startWatching();
      }
    },
    stopWatching() {
      watchingPlanets = false;
      if (activeStores?.planetsDb) {
        activeStores.planetsDb.stopWatching();
      }
    },
  };

  // ---------- 账号隔离代理：starMapStore ----------
  const starMapStoreProxy = {
    get filePath() {
      return getEffectiveStores()?.starMapStore?.filePath || path.join(dataDir, 'star-map.json');
    },
    async ensureInitialized() {
      const stores = getEffectiveStores();
      if (!stores) return createEmptyStarMap();
      return stores.starMapStore.ensureInitialized();
    },
    async read() {
      const stores = getEffectiveStores();
      if (!stores) return createEmptyStarMap();
      return stores.starMapStore.read();
    },
    async save(map) {
      return requireStores('知识星图').starMapStore.save(map);
    },
    async setActiveSubMap(subMapId) {
      return requireStores('知识星图').starMapStore.setActiveSubMap(subMapId);
    },
    async renameSubMap(subMapId, nextName) {
      return requireStores('知识星图').starMapStore.renameSubMap(subMapId, nextName);
    },
    async createExplorationSubMap(opts) {
      return requireStores('知识星图').starMapStore.createExplorationSubMap(opts);
    },
    async foldSubMaps(baseId, mergeId) {
      return requireStores('知识星图').starMapStore.foldSubMaps(baseId, mergeId);
    },
    async clear() {
      return requireStores('知识星图').starMapStore.clear();
    },
  };

  // ---------- 账号隔离代理：profileStore ----------
  const profileStoreProxy = {
    get filePath() {
      return getEffectiveStores()?.profileStore?.filePath || path.join(dataDir, 'profile.json');
    },
    async read() {
      const stores = getEffectiveStores();
      if (!stores) return null;
      return stores.profileStore.read();
    },
    async save(profile) {
      return requireStores('用户画像').profileStore.save(profile);
    },
    async clear() {
      return requireStores('用户画像').profileStore.clear();
    },
  };

  return {
    initialize,
    switchAccount,
    ensureAccountStores,
    runWithAccount,
    clearActiveAccount,
    isAuthenticated: () => Boolean(getEffectiveAccount() && getEffectiveStores()),
    getActiveAccount: () => {
      const acc = getEffectiveAccount();
      return acc ? { ...acc } : null;
    },
    getAccountDir: () => getEffectiveStores()?.accountDir || null,
    getDetailCachePath: () => getEffectiveStores()?.detailCachePath || path.join(dataDir, 'detail-cache.json'),
    listAccounts: () => {
      if (requestScope.getStore()) {
        const eff = getEffectiveAccount();
        return eff
          ? [{
              key: eff.key,
              nickname: eff.nickname,
              provider: eff.provider,
              updatedAt: eff.updatedAt,
              active: true,
            }]
          : [];
      }
      return (registry.knownAccounts || []).map((a) => ({
        key: a.key,
        nickname: a.nickname,
        provider: a.provider,
        updatedAt: a.updatedAt,
        active: registry.activeAccount?.key === a.key,
      }));
    },
    userDb: userDbProxy,
    planetsDb: planetsDbProxy,
    starMapStore: starMapStoreProxy,
    profileStore: profileStoreProxy,
  };
}
