import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';

// 假服务：监督器单测的被拉起对象。端口与标记文件可用 --port/--marker 传，
// 也可用 FAKE_PORT/FAKE_MARKER 环境变量传（后者让监督器走完整的 npm script + envDefaults 链路）。
const argv = process.argv.slice(2);
const arg = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const port = Number(arg('--port') ?? process.env.FAKE_PORT);
const marker = arg('--marker') ?? process.env.FAKE_MARKER;
const noHandler = argv.includes('--no-handler');
const crash = argv.includes('--crash');
// 次端口：用于验证「主端口就绪后继续探测次端口」。延迟/永不监听都可控。
const secondaryPort = Number(arg('--secondary-port') ?? process.env.FAKE_SECONDARY_PORT);
const secondaryDelay = Number(arg('--secondary-delay') ?? process.env.FAKE_SECONDARY_DELAY_MS ?? 0);
const secondaryNever = argv.includes('--secondary-never') || process.env.FAKE_SECONDARY_NEVER === '1';

if (crash) {
  process.stderr.write('fake-service 按要求立即退出\n');
  process.exit(3);
}

const handler = (req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, service: 'fake', pid: process.pid }));
    return;
  }
  res.writeHead(404);
  res.end();
};

const server = createServer(handler);
server.listen(port, '127.0.0.1', () => process.stdout.write(`fake-service 已监听 ${port}（pid ${process.pid}）\n`));

let secondary = null;
if (secondaryPort > 0 && !secondaryNever) {
  secondary = createServer(handler);
  setTimeout(() => {
    secondary.listen(secondaryPort, '127.0.0.1', () => process.stdout.write(`fake-service 次端口已监听 ${secondaryPort}\n`));
  }, secondaryDelay).unref();
}

const graceful = () => {
  if (secondary) { try { secondary.close(); } catch { /* 未监听 */ } }
  server.close(() => {
    if (marker) writeFileSync(marker, 'graceful', 'utf8');
    process.exit(0);
  });
  // 有连接挂着导致 close 回调不来时，500ms 后照样写标记退出，别让监督器等满宽限期。
  setTimeout(() => {
    if (marker) writeFileSync(marker, 'graceful', 'utf8');
    process.exit(0);
  }, 500).unref();
};
if (!noHandler) process.once('SIGTERM', graceful);
