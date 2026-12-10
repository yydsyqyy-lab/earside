import { spawn } from 'node:child_process';
import { createApp } from './app.js';

const app = createApp();
const info = await app.start();

const line = '─'.repeat(56);
const live = app.config.live;
process.stdout.write(
  `\n${line}\n  侧耳 EarSide v${app.config.version} · ${live ? '实时网易云模式' : '离线演示模式'}\n` +
    `  本机地址   ${info.url}\n` +
    `  数据库     ${app.config.dbPath}\n` +
    (live
      ? `  数据      真实公开评论（Windows SMTC 识别当前播放，0.6 req/s）\n` +
        `  说明      支持播放/暂停/上一首/下一首（受播放器 SMTC 能力限制）；识别不到可手动粘贴 songId\n${line}\n\n`
      : `  速率       ${app.getSettings().demoSpeed}× 演示加速（基础限速 0.6 req/s）\n` +
        `  数据      本地确定性虚构曲库，不访问真实平台\n${line}\n\n`),
);

if (process.env.EARSIDE_OPEN === '1') {
  try {
    spawn('cmd', ['/c', 'start', '', info.url], { stdio: 'ignore', detached: true }).unref();
  } catch {
    // 打开浏览器失败不影响服务
  }
}

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  process.stdout.write(`\n收到 ${signal}，正在关闭…\n`);
  await app.stop();
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('uncaughtException', (error) => {
  app.logger.error('process.uncaught', { error: String(error) });
  process.exitCode = 1;
});
process.on('unhandledRejection', (reason) => {
  app.logger.error('process.unhandled_rejection', { error: String(reason) });
});
