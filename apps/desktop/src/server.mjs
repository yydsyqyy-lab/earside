import { createApp } from '../dist/server.mjs';
import net from 'node:net';

/**
 * 桌面端内嵌的侧耳本地服务。
 *
 * 设计原则：
 * - 一个 SQLite 只允许一个写进程，所以端口上已有侧耳时**附着**而不是再起一个；
 * - 端口被别的程序占用时顺延，避免和 `npm run demo:live` 抢 4317 直接失败。
 */

export async function probeEarSide(port, timeoutMs = 800) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/health`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return null;
    const body = await response.json();
    if (!body || body.ok !== true || typeof body.version !== 'string') return null;
    return body;
  } catch {
    return null;
  }
}

function portAvailable(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.once('listening', () => server.close(() => resolve(true)));
    server.listen({ port, host: '127.0.0.1' });
  });
}

export async function ensureServer(options) {
  const {
    preferredPort = 4317,
    span = 10,
    dbPath,
    logDir,
    webDir,
    root,
    version,
    live = true,
    smtc = true,
    smtcSidecar = true,
    onLog = () => {},
  } = options;

  const existing = await probeEarSide(preferredPort);
  if (existing) {
    onLog(`已发现运行中的侧耳 ${existing.version}（127.0.0.1:${preferredPort}），直接附着，不重复启动服务。`);
    return {
      attached: true,
      port: preferredPort,
      url: `http://127.0.0.1:${preferredPort}`,
      version: existing.version,
      app: null,
      stop: async () => {},
    };
  }

  let port = null;
  for (let offset = 0; offset < span; offset += 1) {
    const candidate = preferredPort + offset;
    if (await portAvailable(candidate)) {
      port = candidate;
      break;
    }
  }
  if (port === null) throw new Error(`端口 ${preferredPort}–${preferredPort + span - 1} 都被占用，无法启动本地服务`);

  const app = createApp({
    port,
    dbPath,
    logDir,
    webDir,
    root,
    version,
    live,
    smtc,
    smtcSidecar,
  });
  const info = await app.start();
  if (port !== preferredPort) {
    onLog(`端口 ${preferredPort} 被占用，本地服务改用 ${port}（浏览器扩展需改配对端口）。`);
  }
  return {
    attached: false,
    port: info.port,
    url: info.url,
    token: info.token,
    version,
    app,
    stop: async () => {
      try {
        await app.stop();
      } catch {
        // 关闭失败不阻断退出
      }
    },
  };
}
