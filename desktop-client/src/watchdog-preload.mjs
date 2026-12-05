// 经 --import 注入每个服务进程。收到父进程（监督器）的停止指令时转成 SIGTERM，
// 让服务自己注册的 SIGTERM 处理器优雅关停（关数据库、取消任务、释放 operation.lock）；
// 没有信号处理器的服务（如 information-search）靠兜底定时器强制退出。
//
// 父进程死亡检测：监督器在 Windows 上用 detached 派生服务，服务因此脱离父进程的
// kill-on-close Job Object；宿主崩溃/被强杀后服务仍存活，并会在百余毫秒内收到 IPC
// disconnect。这里把 disconnect 当作「宿主已死」信号，走与 {type:'stop'} 相同的优雅停服。
// 不再使用 ping 心跳：宿主被强杀时心跳根本来不及执行，而宿主主进程阻塞或系统睡眠
// 唤醒又会造成误判，反而会集体误杀服务。
let stopping = false;
const fallbackMs = Number(process.env.WATCHDOG_FALLBACK_MS) > 0 ? Number(process.env.WATCHDOG_FALLBACK_MS) : 10_000;

// 宿主死亡后 stdout/stderr 管道可能已断裂。服务优雅关闭期间仍可能写日志，
// EPIPE 会变成未捕获异常打断关停流程，所以停服一开始就把两个流静音并吞掉错误。
function silenceStreams() {
  const noop = () => true;
  try { process.stdout.write = noop; } catch { /* 流不可写时忽略 */ }
  try { process.stderr.write = noop; } catch { /* 流不可写时忽略 */ }
  try { process.stdout.on('error', noop); } catch { /* 忽略 */ }
  try { process.stderr.on('error', noop); } catch { /* 忽略 */ }
}

function stop() {
  if (stopping) return;
  stopping = true;
  silenceStreams();
  process.emit('SIGTERM');
  const fallback = setTimeout(() => process.exit(0), fallbackMs);
  if (fallback.unref) fallback.unref();
}

process.on('message', (message) => {
  if (message?.type === 'stop') stop();
});
process.on('disconnect', stop);
