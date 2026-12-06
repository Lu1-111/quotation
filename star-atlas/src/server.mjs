// Star Atlas 服务入口，默认只监听本机。
import { createServer } from 'node:http';
import { createStarAtlasApp } from './app.mjs';

const HOST = process.env.STAR_ATLAS_HOST || '127.0.0.1';
const DISPLAY_HOST = HOST === '0.0.0.0' ? '127.0.0.1' : HOST;
const PORT = Number(process.env.STAR_ATLAS_PORT || 3300);
const callbackPort = Number(process.env.STAR_ATLAS_OAUTH_CALLBACK_PORT || 0);
if (callbackPort && (HOST !== '127.0.0.1' || !Number.isInteger(callbackPort)
  || callbackPort < 1024 || callbackPort > 65535 || callbackPort === PORT)) {
  throw new Error('OAuth 回调联调需要独立的本机监听端口。');
}

const app = await createStarAtlasApp({
  ...(process.env.STAR_ATLAS_DATA_DIR ? { dataDir: process.env.STAR_ATLAS_DATA_DIR } : {}),
  ...(process.env.STAR_ATLAS_SECRETS_DIR ? { secretsDir: process.env.STAR_ATLAS_SECRETS_DIR } : {}),
  ...(callbackPort ? { oauthLoopbackOrigin: `http://127.0.0.1:${PORT}` } : {}),
});

let callbackServer;
if (callbackPort) {
  if (!app.zhihuOAuth.configured) {
    await app.close();
    throw new Error('请先配置知乎 OAuth 应用凭据和公网 HTTPS 回调地址。');
  }
  callbackServer = createServer(async (req, res) => {
    const url = URL.parse(req.url || '/', app.zhihuOAuth.publicOrigin);
    if (req.method !== 'GET' || url?.pathname !== '/auth/zhihu/callback'
      || url.origin !== app.zhihuOAuth.publicOrigin) {
      res.writeHead(404, { 'Cache-Control': 'no-store' }).end();
      return;
    }
    try {
      await app.handleOAuthCallback(req, res, url);
    } catch {
      res.writeHead(502, { 'Cache-Control': 'no-store' }).end();
    }
  });
  callbackServer.listen(callbackPort, '127.0.0.1');
}

app.server.listen(PORT, HOST, () => {
  const origin = `http://${DISPLAY_HOST}:${PORT}`;
  console.log(`[Star Atlas] 工作台入口：${origin}/workbench`);
  if (HOST === '0.0.0.0') console.log(`[Star Atlas] 局域网访问： http://<本机局域网IP>:${PORT}/`);
  console.log(`[Star Atlas] 星图首页：  ${origin}/`);
  if (app.zhihuOAuth.configured) {
    console.log(`[Star Atlas] 知乎 OAuth 已配置，回调地址：${app.zhihuOAuth.redirectUri}`);
  }
  console.log('[Star Atlas] 星图写入 Agent 已开启对 data/planets-db.json 的实时变动监测');
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    console.log(`\n[Star Atlas] 收到 ${sig}，正在安全关闭...`);
    callbackServer?.close();
    await app.close();
    process.exit(0);
  });
}
