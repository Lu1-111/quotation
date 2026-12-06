// 知乎官方 OAuth 授权与用户数据接口。
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const AUTH_ORIGIN = 'https://openapi.zhihu.com';
const DATA_ORIGIN = 'https://developer.zhihu.com';
const CALLBACK_PATH = '/auth/zhihu/callback';
const FLOW_TTL_MS = 10 * 60_000;
const SESSION_TTL_MS = 8 * 3600_000;
const FLOW_COOKIE = 'star_atlas_zhihu_flow';
const SESSION_COOKIE = 'star_atlas_zhihu_session';
const OAUTH_COLLECTION_LIMIT = 300;
const OAUTH_CREATION_LIMIT = 100;
const OAUTH_FAVLIST_ITEM_LIMIT = 200;

const nonce = () => randomBytes(32).toString('base64url');
const digest = (value) => createHash('sha256').update(value).digest('hex');

export class ZhihuOAuthError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.status = status;
  }
}

async function requestJson(url, options, fetchImpl = fetch) {
  let response;
  try {
    response = await fetchImpl(url, {
      ...options,
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new ZhihuOAuthError('连接知乎官方授权服务失败，请检查网络后重试。', 502);
  }
  if ([401, 403].includes(response.status)) {
    throw new ZhihuOAuthError('知乎拒绝了本次授权或数据请求，请重新授权。', 403);
  }
  if (response.status === 429) {
    throw new ZhihuOAuthError('知乎官方接口暂时限流，请稍后重试。', 429);
  }
  if (!response.ok) {
    throw new ZhihuOAuthError(`知乎官方接口返回 HTTP ${response.status}。`, 502);
  }
  try {
    return JSON.parse(await response.text(), (key, value, context) => {
      if (key === 'uid' && typeof value === 'number') return context.source;
      return value;
    });
  } catch {
    throw new ZhihuOAuthError('知乎返回数据无法解析。', 502);
  }
}

function unwrapOAuthBody(body) {
  const code = body?.code ?? body?.Code;
  if (!body || (code !== undefined && ![0, 20000].includes(code))) {
    throw new ZhihuOAuthError('知乎授权请求失败，请重新发起授权。', 403);
  }
  return body.data ?? body.Data ?? body;
}

function readCookie(req, name) {
  const value = (req.headers.cookie ?? '')
    .split(';')
    .map((item) => item.trim())
    .find((item) => item.startsWith(`${name}=`))
    ?.slice(name.length + 1);
  return value && /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null;
}

function makeCookie(name, value, maxAgeSeconds, secure = false) {
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure ? '; Secure' : ''}`;
}

function sendRedirect(res, location, cookies = []) {
  res.writeHead(303, {
    Location: location,
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    ...(cookies.length ? { 'Set-Cookie': cookies } : {}),
  });
  res.end();
}

function safeZhihuUrl(raw) {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:' && (parsed.hostname === 'zhihu.com' || parsed.hostname.endsWith('.zhihu.com'))) {
      parsed.username = '';
      parsed.password = '';
      parsed.search = '';
      parsed.hash = '';
      return parsed.href;
    }
  } catch {
    // ignore
  }
  return null;
}

function extractContentId(url, kind, idx) {
  if (typeof url === 'string') {
    const match = url.match(/\/(?:answers?|p|articles?|questions?|pins?|zvideos?)\/([A-Za-z0-9_-]+)/);
    if (match?.[1]) return match[1];
    const lastSeg = url.split('/').filter(Boolean).pop();
    if (lastSeg) return lastSeg;
  }
  return `oauth-${kind}-${idx + 1}`;
}

function toFiniteNumber(value) {
  if (value == null || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function extractTopicsFromItem(item, extraFavlist = null) {
  const map = new Map();
  const addFav = (fav) => {
    if (!fav || typeof fav !== 'object') return;
    const name = String(fav.Title ?? fav.title ?? '').trim();
    if (!name) return;
    const rawId = fav.UrlToken ?? fav.urlToken ?? fav.url_token ?? fav.id ?? null;
    const id = rawId != null && rawId !== 0 && String(rawId) !== '0' ? String(rawId) : null;
    const dedupKey = id ? `id:${id}` : `name:${name.toLowerCase()}`;
    if (!map.has(dedupKey)) {
      map.set(dedupKey, { id, name });
    }
  };
  if (Array.isArray(item?.Favlists)) {
    for (const fav of item.Favlists) addFav(fav);
  }
  if (extraFavlist) addFav(extraFavlist);
  return [...map.values()];
}

function mergeTopics(left = [], right = []) {
  const map = new Map();
  for (const topic of [...left, ...right]) {
    if (!topic?.name) continue;
    const key = topic.id ? `id:${topic.id}` : `name:${topic.name.toLowerCase()}`;
    if (!map.has(key)) map.set(key, topic);
  }
  return [...map.values()];
}

export function createZhihuOAuthService({
  env = process.env,
  fetchImpl = fetch,
  getAccessSecret = () => env.ZHIHU_ACCESS_SECRET?.trim() || '',
  loopbackOrigin = null,
  sessionFilePath = null,
} = {}) {
  const appId = env.ZHIHU_OAUTH_APP_ID?.trim() || '';
  const appKey = env.ZHIHU_OAUTH_APP_KEY?.trim() || '';
  const redirectUri = env.ZHIHU_OAUTH_REDIRECT_URI?.trim() || '';
  const callbackUrl = URL.parse(redirectUri);
  const publicOrigin = callbackUrl?.protocol === 'https:'
    && callbackUrl.pathname === CALLBACK_PATH
    && !callbackUrl.username && !callbackUrl.password && !callbackUrl.search && !callbackUrl.hash
    && !/^(?:localhost$|.*\.localhost$|127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|0\.|\[)/i.test(callbackUrl.hostname)
    ? callbackUrl.origin
    : null;
  const configured = Boolean(appId && appKey && publicOrigin);
  const local = URL.parse(loopbackOrigin || '');
  const loginOrigin = local?.protocol === 'http:' && local.hostname === '127.0.0.1'
    && local.origin === loopbackOrigin ? local.origin : publicOrigin;

  const flows = new Map(); // flowHash -> attempt
  const flowsByState = new Map(); // stateHash -> attempt
  const tickets = new Map();
  const sessions = new Map(); // tokenHash -> { accountId, hashId, nickname, accessToken, expiresAt, stateVerified }

  function loadPersistedSessions() {
    if (!sessionFilePath) return;
    try {
      const parsed = JSON.parse(readFileSync(sessionFilePath, 'utf8'));
      const entries = Array.isArray(parsed?.sessions) ? parsed.sessions : [];
      const now = Date.now();
      for (const item of entries) {
        if (Array.isArray(item) && typeof item[0] === 'string' && item[1] && Number(item[1].expiresAt) > now) {
          sessions.set(item[0], item[1]);
        }
      }
    } catch {
      // 文件不存在或损坏时忽略，保持空会话表
    }
  }

  function persistSessions() {
    if (!sessionFilePath) return;
    try {
      const now = Date.now();
      const entries = [];
      for (const [hash, entry] of sessions) {
        if (entry && Number(entry.expiresAt) > now) {
          entries.push([hash, entry]);
        }
      }
      mkdirSync(path.dirname(sessionFilePath), { recursive: true });
      const tmp = `${sessionFilePath}.${process.pid}.${Date.now()}.${randomBytes(4).toString('hex')}.tmp`;
      writeFileSync(tmp, `${JSON.stringify({ schemaVersion: 1, sessions: entries })}\n`, { encoding: 'utf8', mode: 0o600 });
      renameSync(tmp, sessionFilePath);
    } catch {
      // 忽略持久化失败，不影响内存会话
    }
  }

  loadPersistedSessions();

  function sweep() {
    const now = Date.now();
    for (const m of [flows, flowsByState, tickets, sessions]) {
      for (const [k, v] of m) {
        if ((v.expiresAt ?? v.expires ?? 0) <= now) m.delete(k);
      }
    }
  }

  function deleteAttempt(attempt) {
    if (!attempt) return;
    if (attempt.flowHash) flows.delete(attempt.flowHash);
    if (attempt.stateHash) flowsByState.delete(attempt.stateHash);
  }

  function authorizeUrl(state) {
    const url = new URL('/authorize', AUTH_ORIGIN);
    url.search = new URLSearchParams({
      app_id: appId,
      redirect_uri: redirectUri,
      response_type: 'code',
      state,
    });
    return url.href;
  }

  async function exchangeCode(code) {
    const body = await requestJson(
      new URL('/access_token', AUTH_ORIGIN),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          app_id: appId,
          app_key: appKey,
          grant_type: 'authorization_code',
          redirect_uri: redirectUri,
          code,
        }),
      },
      fetchImpl,
    );
    const grant = unwrapOAuthBody(body);
    const accessToken =
      grant?.access_token ||
      body?.access_token ||
      body?.data?.access_token ||
      body?.Data?.access_token ||
      '';
    if (typeof accessToken !== 'string' || !accessToken) {
      throw new ZhihuOAuthError('知乎未返回有效的访问令牌。', 502);
    }
    const rawExpires = Number(grant?.expires_in ?? body?.expires_in ?? body?.data?.expires_in ?? body?.Data?.expires_in);
    const ttlMs = Number.isFinite(rawExpires) && rawExpires > 0 ? rawExpires * 1000 : SESSION_TTL_MS;
    return { token: accessToken, expiresAt: Date.now() + ttlMs };
  }

  async function fetchIdentity(token) {
    const accessSecret = getAccessSecret();
    const candidates = [];
    if (accessSecret) {
      candidates.push({
        Authorization: `Bearer ${accessSecret}`,
        'X-OAuth-Token': token,
        'X-Request-Timestamp': String(Math.floor(Date.now() / 1000)),
        Accept: 'application/json',
        'Content-Type': 'application/json',
      });
    }
    candidates.push({
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    });

    for (const headers of candidates) {
      try {
        const body = await requestJson(new URL('/user', AUTH_ORIGIN), { headers }, fetchImpl);
        const raw = unwrapOAuthBody(body);
        const profile = raw?.user && typeof raw.user === 'object' ? raw.user : raw;
        if (!profile || typeof profile !== 'object') continue;
        const uid = profile.uid ?? profile.Uid;
        const hashId = profile.hash_id ?? profile.HashId ?? null;
        const urlToken = profile.url_token ?? profile.UrlToken ?? null;
        const accountId =
          typeof uid === 'string' && /^\d+$/.test(uid)
            ? `uid:${uid}`
            : typeof hashId === 'string' && hashId
              ? `hash:${hashId}`
              : typeof urlToken === 'string' && urlToken
                ? `token:${urlToken}`
                : null;
        const nickname = profile.fullname ?? profile.Fullname ?? profile.name ?? profile.Name;
        if (accountId) {
          return {
            accountId,
            hashId: typeof hashId === 'string' ? hashId : null,
            nickname: typeof nickname === 'string' && nickname.trim() ? nickname.trim() : '知乎用户',
          };
        }
      } catch {
        // /user 无正式 schema，读取失败不阻断登录，尝试下一候选头或回退
      }
    }

    return {
      accountId: `oauth:${digest(token).slice(0, 16)}`,
      hashId: null,
      nickname: '知乎用户',
    };
  }

  async function fetchOfficialUserData(token, { onProgress } = {}) {
    const accessSecret = getAccessSecret();
    if (!accessSecret) throw new ZhihuOAuthError('尚未配置知乎开放平台 Access Secret。', 503);

    const minIntervalMs = fetchImpl === fetch ? 380 : 0;
    const retryWaitMs = fetchImpl === fetch ? 1100 : 10;
    let queueTail = Promise.resolve();
    let lastRequestAt = 0;

    let done = 0;
    let expected = 4;
    let favlistsDone = 0;
    let favlistsTotal = 0;
    const collectionMap = new Map();

    const emitProgress = () => {
      try {
        onProgress?.({
          done,
          expected,
          collections: collectionMap.size,
          favlistsDone,
          favlistsTotal,
        });
      } catch {
        // 进度回调异常不得影响主同步流程
      }
    };

    const scheduleSlot = () => {
      if (minIntervalMs <= 0) return Promise.resolve();
      const slot = queueTail.then(async () => {
        const waitMs = Math.max(0, lastRequestAt + minIntervalMs - Date.now());
        if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
        lastRequestAt = Date.now();
      });
      queueTail = slot.catch(() => {});
      return slot;
    };

    const callData = async (subpath, query, { onBeforeEmit } = {}) => {
      const url = new URL(`/api/v1/user/${subpath}`, DATA_ORIGIN);
      url.search = new URLSearchParams(query);
      try {
        for (let attempt = 0; attempt < 3; attempt += 1) {
          await scheduleSlot();
          let body;
          try {
            body = await requestJson(
              url,
              {
                headers: {
                  Authorization: `Bearer ${accessSecret}`,
                  ...(token ? { 'X-OAuth-Token': token } : {}),
                  'X-Request-Timestamp': String(Math.floor(Date.now() / 1000)),
                  Accept: 'application/json',
                  'Content-Type': 'application/json',
                },
              },
              fetchImpl,
            );
          } catch (err) {
            if (err instanceof ZhihuOAuthError && err.status === 429 && attempt < 2) {
              await new Promise((resolve) => setTimeout(resolve, retryWaitMs));
              continue;
            }
            throw err;
          }
          const code = body?.Code ?? body?.code;
          if (code === 20001) {
            throw new ZhihuOAuthError('知乎授权已失效或开放平台凭据无效，请重新授权。', 401);
          }
          if (code === 30001) {
            if (attempt < 2) {
              await new Promise((resolve) => setTimeout(resolve, retryWaitMs));
              continue;
            }
            throw new ZhihuOAuthError('知乎开放平台接口触发限流或配额上限，请稍后再试。', 429);
          }
          if (code === 30002) {
            throw new ZhihuOAuthError('知乎开放平台接口触发限流或配额上限，请稍后再试。', 429);
          }
          if (code !== 0 || !body?.Data || typeof body.Data !== 'object') {
            throw new ZhihuOAuthError('知乎用户数据请求失败，请检查开放平台凭据及账号授权。');
          }
          const result = {
            items: Array.isArray(body.Data.Items) ? body.Data.Items : [],
            paging: body.Data.Paging || null,
          };
          onBeforeEmit?.(result);
          return result;
        }
        throw new ZhihuOAuthError('知乎开放平台接口触发限流或配额上限，请稍后再试。', 429);
      } finally {
        done += 1;
        emitProgress();
      }
    };

    const toRecord = (item, kind, idx, extraFavlist = null) => {
      const rawType = String(item?.ContentType || 'article').toLowerCase();
      const contentType = ['answer', 'article', 'pin', 'question', 'zvideo'].includes(rawType) ? rawType : 'article';
      const url = safeZhihuUrl(item?.Url);
      const id = extractContentId(url, kind, idx);
      const ts = item?.FavTime || item?.CreatedAt;
      const author = typeof item?.Author?.Name === 'string'
        ? item.Author.Name.trim()
        : typeof item?.author?.name === 'string'
          ? item.author.name.trim()
          : '';
      return {
        key: `${contentType}:${id}`,
        kind,
        contentId: id,
        contentType,
        title: typeof item?.Title === 'string' ? item.Title : '',
        summary: typeof item?.Summary === 'string' ? item.Summary : '',
        author,
        url,
        voteCount: toFiniteNumber(item?.LikeCount),
        commentCount: toFiniteNumber(item?.CommentCount),
        topics: extractTopicsFromItem(item, extraFavlist),
        sourceReadTime: toFiniteNumber(ts) != null && Number(ts) > 0 ? String(ts) : null,
      };
    };

    const addCollectionRecord = (rec) => {
      const existing = collectionMap.get(rec.key);
      if (!existing) {
        collectionMap.set(rec.key, rec);
        return;
      }
      const existingTime = Number(existing.sourceReadTime) || 0;
      const incomingTime = Number(rec.sourceReadTime) || 0;
      collectionMap.set(rec.key, {
        ...existing,
        title: existing.title || rec.title,
        summary: (rec.summary || '').length > (existing.summary || '').length ? rec.summary : existing.summary,
        author: existing.author || rec.author,
        url: existing.url || rec.url,
        voteCount: existing.voteCount ?? rec.voteCount,
        commentCount: existing.commentCount ?? rec.commentCount,
        topics: mergeTopics(existing.topics, rec.topics),
        sourceReadTime: incomingTime > existingTime ? rec.sourceReadTime : existing.sourceReadTime,
      });
    };

    const filterPublicFavlists = (items = []) =>
      items.filter(
        (fav) => fav && fav.IsPublic !== false && fav.UrlToken != null && String(fav.UrlToken) !== '' && String(fav.UrlToken) !== '0',
      );

    // 1. 我的创作（最多翻 2 页，上限 100 条）
    const contentsPage1Promise = callData('contents', {
      ContentType: 'all',
      SortField: 'ts',
      SortOrder: 'desc',
      Offset: '0',
      Limit: '50',
    }, {
      onBeforeEmit(res) {
        const nextOffset = res.paging?.IsEnd === false && res.paging?.NextOffset != null ? String(res.paging.NextOffset) : '';
        if (/^\d+$/.test(nextOffset)) expected += 1;
      },
    });

    // 2. 近期收藏 + 收藏夹列表 + 我的关注（均允许局部降级，其中主入口 contents/collections 失败时保留错误反馈）
    const recentCollectionsPromise = callData('collections', { Limit: '50' }, {
      onBeforeEmit(res) {
        res.items.forEach((item, idx) => addCollectionRecord(toRecord(item, 'collections', idx)));
      },
    });
    const favlistsPromise = callData('favlists', { Limit: '50' }, {
      onBeforeEmit(res) {
        const pubs = filterPublicFavlists(res.items);
        favlistsTotal = pubs.length;
        expected += pubs.length;
      },
    }).catch(() => ({ items: [], paging: null }));
    const followeesPromise = callData('followees', { Offset: '0', Limit: '50' }).catch(() => ({ items: [], paging: null }));

    const [contentsPage1, recentCollections, favlistsRes, followeesRes] = await Promise.all([
      contentsPage1Promise,
      recentCollectionsPromise,
      favlistsPromise,
      followeesPromise,
    ]);

    const creationRawItems = [...contentsPage1.items];
    if (contentsPage1.paging?.IsEnd === false && contentsPage1.paging?.NextOffset != null && String(contentsPage1.paging.NextOffset) !== '') {
      const nextOffset = String(contentsPage1.paging.NextOffset);
      if (/^\d+$/.test(nextOffset)) {
        const contentsPage2 = await callData('contents', {
          ContentType: 'all',
          SortField: 'ts',
          SortOrder: 'desc',
          Offset: nextOffset,
          Limit: '50',
        }).catch(() => ({ items: [] }));
        creationRawItems.push(...contentsPage2.items);
      }
    }

    // 3. 收藏夹内容：拉取全部公开收藏夹，每个翻页至 OAUTH_FAVLIST_ITEM_LIMIT (200 条)
    const publicFavlists = filterPublicFavlists(favlistsRes.items);

    await Promise.allSettled(
      publicFavlists.map(async (fav) => {
        let offset = '0';
        let collectedInFav = 0;
        try {
          while (collectedInFav < OAUTH_FAVLIST_ITEM_LIMIT) {
            let nextOffset = '';
            try {
              const res = await callData(
                'favlist_contents',
                {
                  FavlistUrlToken: String(fav.UrlToken),
                  Offset: offset,
                  Limit: '50',
                },
                {
                  onBeforeEmit(pageRes) {
                    pageRes.items.forEach((item, idx) =>
                      addCollectionRecord(toRecord(item, 'collections', collectedInFav + idx, fav)),
                    );
                    collectedInFav += pageRes.items.length;
                    const candidate =
                      pageRes.paging?.IsEnd === false && pageRes.paging?.NextOffset != null
                        ? String(pageRes.paging.NextOffset)
                        : '';
                    if (
                      pageRes.items.length > 0 &&
                      collectedInFav < OAUTH_FAVLIST_ITEM_LIMIT &&
                      /^\d+$/.test(candidate) &&
                      candidate !== offset
                    ) {
                      nextOffset = candidate;
                      expected += 1;
                    }
                  },
                },
              );
              if (!res.items.length || !nextOffset) break;
              offset = nextOffset;
            } catch {
              break;
            }
          }
        } finally {
          favlistsDone += 1;
          emitProgress();
        }
      }),
    );

    const creations = creationRawItems
      .slice(0, OAUTH_CREATION_LIMIT)
      .map((item, idx) => toRecord(item, 'creations', idx));

    const collections = [...collectionMap.values()]
      .sort((a, b) => (Number(b.sourceReadTime) || 0) - (Number(a.sourceReadTime) || 0))
      .slice(0, OAUTH_COLLECTION_LIMIT);

    const followees = followeesRes.items
      .map((item) => ({
        fullname: typeof item?.Fullname === 'string' ? item.Fullname.trim() : '',
        urlToken: typeof item?.UrlToken === 'string' ? item.UrlToken.trim() : '',
        url: safeZhihuUrl(item?.Url),
        headline: typeof item?.Headline === 'string' ? item.Headline.trim() : '',
        followerCount: toFiniteNumber(item?.FollowerCount),
      }))
      .filter((f) => f.fullname);

    return {
      creations,
      collections,
      followees,
      summary: {
        creationsCount: creations.length,
        collectionsCount: collections.length,
        favlistsCount: favlistsRes.items.length,
        favlistsFetched: publicFavlists.length,
        followeesCount: followees.length,
      },
    };
  }

  function getSession(req) {
    sweep();
    const sid = readCookie(req, SESSION_COOKIE);
    if (!sid) return null;
    const sess = sessions.get(digest(sid));
    if (!sess || sess.expiresAt <= Date.now()) return null;
    return sess;
  }

  async function completeAttempt(req, res, attempt, onAuthenticated) {
    const secure = attempt.returnOrigin.startsWith('https:');
    const clearFlow = makeCookie(FLOW_COOKIE, '', 0, secure);
    const returnUrl = `${attempt.returnOrigin}/`;
    const flow = readCookie(req, FLOW_COOKIE);
    if (!flow || digest(flow) !== attempt.flowHash || attempt.expires <= Date.now()) {
      return sendRedirect(res, `${returnUrl}?oauth_error=expired`, [clearFlow]);
    }
    if (attempt.error) {
      return sendRedirect(res, `${returnUrl}?oauth_error=${encodeURIComponent(attempt.error)}`, [clearFlow]);
    }
    try {
      const grant = await exchangeCode(attempt.code);
      const identity = await fetchIdentity(grant.token);
      const now = Date.now();
      const expiresAt = Math.min(now + SESSION_TTL_MS, grant.expiresAt);
      const sid = nonce();
      const session = {
        ...identity,
        accessToken: grant.token,
        stateVerified: Boolean(attempt.stateVerified),
        createdAt: now,
        expiresAt,
      };
      await onAuthenticated?.(session);
      sessions.set(digest(sid), session);
      persistSessions();
      const maxAge = Math.max(60, Math.floor((expiresAt - now) / 1000));
      return sendRedirect(res, `${returnUrl}?oauth=ok`, [clearFlow, makeCookie(SESSION_COOKIE, sid, maxAge, secure)]);
    } catch (err) {
      const code = err instanceof ZhihuOAuthError ? 'provider_error' : 'failed';
      return sendRedirect(res, `${returnUrl}?oauth_error=${code}`, [clearFlow]);
    }
  }

  function handleStart(req, res, origin) {
    if (!configured || origin !== loginOrigin) {
      return sendRedirect(res, '/?oauth_error=not_configured');
    }
    sweep();
    const flow = nonce();
    const state = `sa.${nonce()}`;
    const target = authorizeUrl(state);
    const attempt = {
      flowHash: digest(flow),
      state,
      stateHash: digest(state),
      stateVerified: false,
      returnOrigin: origin,
      expires: Date.now() + FLOW_TTL_MS,
    };
    flows.set(attempt.flowHash, attempt);
    flowsByState.set(attempt.stateHash, attempt);
    return sendRedirect(res, target, [makeCookie(FLOW_COOKIE, flow, Math.floor(FLOW_TTL_MS / 1000), origin.startsWith('https:'))]);
  }

  async function handleCallback(req, res, url, onAuthenticated) {
    if (!configured || url.origin !== publicOrigin) {
      return sendRedirect(res, '/?oauth_error=not_configured');
    }
    sweep();
    const returnedState = url.searchParams.get('state');
    const flow = readCookie(req, FLOW_COOKIE);
    let attempt = null;

    if (returnedState) {
      const stateKey = /^sa\.[A-Za-z0-9_-]{43}$/.test(returnedState) ? digest(returnedState) : null;
      attempt = stateKey ? flowsByState.get(stateKey) : null;
      if (!attempt || attempt.expires <= Date.now()) {
        if (attempt) deleteAttempt(attempt);
        return sendRedirect(res, `${loginOrigin}/?oauth_error=expired`);
      }
      attempt.stateVerified = true;
    } else {
      const flowKey = flow ? digest(flow) : null;
      attempt = flowKey ? flows.get(flowKey) : null;
      if (!attempt || attempt.expires <= Date.now()) {
        if (attempt) deleteAttempt(attempt);
        return sendRedirect(res, `${loginOrigin}/?oauth_error=expired`);
      }
      attempt.stateVerified = false;
    }

    deleteAttempt(attempt);

    const code = url.searchParams.get('authorization_code') || url.searchParams.get('code');
    if (url.searchParams.has('error')) {
      attempt.error = 'cancelled';
    } else if (!code || code.length > 4096) {
      attempt.error = 'expired';
    } else {
      attempt.code = code;
    }

    if (attempt.returnOrigin === publicOrigin) {
      return completeAttempt(req, res, attempt, onAuthenticated);
    }

    // 公开回调仅签发一次性票据，令牌交换由持有原始会话 Cookie 的本机浏览器完成。
    const ticket = nonce();
    attempt.expires = Math.min(attempt.expires, Date.now() + 60_000);
    tickets.set(digest(ticket), attempt);
    return sendRedirect(res, `${attempt.returnOrigin}/auth/zhihu/finish?ticket=${ticket}`);
  }

  async function handleFinish(req, res, url, onAuthenticated) {
    sweep();
    const ticket = url.searchParams.get('ticket');
    const key = ticket && /^[A-Za-z0-9_-]{43}$/.test(ticket) ? digest(ticket) : null;
    const attempt = key ? tickets.get(key) : null;
    if (!attempt || attempt.expires <= Date.now() || url.origin !== attempt.returnOrigin) {
      return sendRedirect(res, '/?oauth_error=expired');
    }
    tickets.delete(key);
    return completeAttempt(req, res, attempt, onAuthenticated);
  }

  function handleLogout(req, res) {
    const sid = readCookie(req, SESSION_COOKIE);
    if (sid) {
      sessions.delete(digest(sid));
      persistSessions();
    }
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Set-Cookie': makeCookie(SESSION_COOKIE, '', 0, Boolean(loginOrigin?.startsWith('https:'))),
    });
    res.end(JSON.stringify({ ok: true }));
  }

  return {
    configured,
    publicOrigin,
    loginOrigin,
    get syncAvailable() { return Boolean(getAccessSecret()); },
    redirectUri,
    getSession,
    fetchOfficialUserData,
    handleStart,
    handleCallback,
    handleFinish,
    handleLogout,
  };
}
