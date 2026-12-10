import fs from 'node:fs';
import path from 'node:path';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { ZodError, z } from 'zod';
import {
  CreateScanSchema,
  DemoPlayerSchema,
  LockUserSchema,
  MetricInputSchema,
  NowPlayingReportSchema,
  PlaybackControlSchema,
  ResolveTrackSchema,
  SearchTracksQuerySchema,
  SelectTrackSchema,
  SettingsPatchSchema,
  WarmIndexSchema,
  type BootInfo,
} from '@earside/protocol';
import { AdapterError } from '@earside/adapters';
import type { EarSideApp } from '../app.js';
import { ApiError } from '../errors.js';
import { SseHub } from './sse.js';

const MAX_BODY = 1024 * 1024;

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendError(res: ServerResponse, error: unknown, app: EarSideApp): void {
  if (error instanceof ApiError) {
    if (error.retryAfter != null) res.setHeader('Retry-After', String(Math.ceil(error.retryAfter)));
    sendJson(res, error.status, {
      code: error.code,
      message: error.message,
      ...(error.retryAfter != null ? { retryAfter: error.retryAfter } : {}),
    });
    return;
  }
  if (error instanceof AdapterError) {
    const status =
      error.code === 'RATE_LIMITED' || error.code === 'COOLDOWN'
        ? 429
        : error.code === 'AUTH_REQUIRED'
          ? 401
          : error.code === 'CAPTCHA'
            ? 403
            : error.code === 'TRACK_NOT_FOUND'
              ? 404
              : error.code === 'COMMENTS_CLOSED'
                ? 409
                : 502;
    const retryAfter =
      error.retryAfterMs == null ? null : Math.max(1, Math.ceil(error.retryAfterMs / 1000));
    if (retryAfter != null) res.setHeader('Retry-After', String(retryAfter));
    sendJson(res, status, {
      code: error.code,
      message: error.message,
      ...(retryAfter != null ? { retryAfter } : {}),
    });
    return;
  }
  if (error instanceof ZodError) {
    const issue = error.issues[0];
    sendJson(res, 400, {
      code: 'INTERNAL',
      message: `参数不合法：${issue?.path.join('.') ?? ''} ${issue?.message ?? ''}`.trim(),
    });
    return;
  }
  app.logger.error('api.error', { error: String(error) });
  sendJson(res, 500, { code: 'INTERNAL', message: '服务内部错误' });
}

function readJson(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new ApiError('INTERNAL', '请求体过大', null, 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw) as unknown);
      } catch {
        reject(new ApiError('INTERNAL', '请求体不是合法 JSON', null, 400));
      }
    });
    req.on('error', reject);
  });
}

function constantTimeEquals(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

function isExtensionOrigin(origin: string | undefined): boolean {
  return Boolean(origin?.startsWith('chrome-extension://') || origin?.startsWith('moz-extension://'));
}

function connectorAuthorized(app: EarSideApp, req: IncomingMessage): boolean {
  const header = req.headers['x-earside-connector-token'];
  const token = Array.isArray(header) ? header[0] : header;
  return Boolean(token && constantTimeEquals(token, app.connectorToken));
}

function originAllowed(app: EarSideApp, origin: string | undefined): boolean {
  if (!origin) return true;
  if (origin === 'null') return false;
  const port = app.httpPort;
  if (origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`) return true;
  return isExtensionOrigin(origin);
}

function authorized(app: EarSideApp, req: IncomingMessage, url: URL): boolean {
  const header = req.headers['x-earside-token'];
  const headerToken = Array.isArray(header) ? header[0] : header;
  if (headerToken && constantTimeEquals(headerToken, app.config.token)) return true;
  const auth = req.headers.authorization;
  if (auth?.startsWith('Bearer ')) {
    if (constantTimeEquals(auth.slice(7), app.config.token)) return true;
  }
  const queryToken = url.searchParams.get('token');
  if (queryToken && constantTimeEquals(queryToken, app.config.token)) return true;
  return false;
}

function setSecurityHeaders(res: ServerResponse): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
}

function applyCors(app: EarSideApp, req: IncomingMessage, res: ServerResponse): void {
  const origin = req.headers.origin;
  if (origin && originAllowed(app, origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'content-type, x-earside-token, x-earside-connector-token, x-earside-connector, authorization');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, OPTIONS');
    res.setHeader('Access-Control-Allow-Credentials', 'false');
  }
}

function contentType(file: string): string {
  switch (path.extname(file).toLowerCase()) {
    case '.js':
      return 'text/javascript; charset=utf-8';
    case '.css':
      return 'text/css; charset=utf-8';
    case '.map':
      return 'application/json; charset=utf-8';
    case '.svg':
      return 'image/svg+xml';
    case '.png':
      return 'image/png';
    case '.ico':
      return 'image/x-icon';
    case '.woff2':
      return 'font/woff2';
    default:
      return 'application/octet-stream';
  }
}

function serveIndex(app: EarSideApp, res: ServerResponse): void {
  const file = path.join(app.config.webDir, 'index.html');
  if (!fs.existsSync(file)) {
    res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(
      '<!doctype html><meta charset="utf-8"><body style="font:14px system-ui;background:#111;color:#eee;padding:40px">' +
        '<h2>前端尚未构建</h2><p>请先运行 <code>npm run build:web</code>，或直接运行 <code>npm run demo</code>。</p></body>',
    );
    return;
  }
  const nonce = randomBytes(16).toString('base64');
  const boot: BootInfo = {
    token: app.config.token,
    port: app.httpPort,
    version: app.config.version,
    demo: true,
    ssePath: '/api/v1/events',
  };
  const bootScript = `<script nonce="${nonce}">window.__EARSIDE_BOOT__ = ${JSON.stringify(boot)};</script>`;
  let html = fs.readFileSync(file, 'utf8');
  html = html.includes('<!--EARSIDE_BOOT-->')
    ? html.replace('<!--EARSIDE_BOOT-->', bootScript)
    : html.replace('</head>', `${bootScript}</head>`);
res.writeHead(200, {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'Content-Security-Policy':
    `default-src 'self'; script-src 'self' 'nonce-${nonce}'; style-src 'self' 'unsafe-inline'; ` +
    "img-src 'self' data: http://*.music.126.net https://*.music.126.net; " +
    "connect-src 'self'; font-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
});
  res.end(html);
}

/**
 * 提供 SMTC 封面缓存（由 sidecar 写、服务端只读）。
 *
 * 文件名是内容 SHA256，所以内容永不变，可以强缓存；
 * 只接受 `^[a-f0-9]{64}\.jpg$`，并且强制落在 coversDir 内，防目录穿越。
 */
function serveCover(app: EarSideApp, res: ServerResponse, fileName: string): void {
  if (!/^[a-f0-9]{64}\.jpg$/.test(fileName)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  const root = path.resolve(app.config.coversDir);
  const file = path.join(root, fileName);
  if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  res.writeHead(200, {
    'Content-Type': 'image/jpeg',
    'Cache-Control': 'public, max-age=31536000, immutable',
  });
  fs.createReadStream(file).pipe(res);
}

function serveAsset(app: EarSideApp, res: ServerResponse, pathname: string): void {
  const assetsRoot = path.resolve(app.config.webDir, 'assets');
  const candidate = path.resolve(app.config.webDir, `.${pathname}`);
  if (!candidate.startsWith(assetsRoot + path.sep) || !fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  res.writeHead(200, {
    'Content-Type': contentType(candidate),
    'Cache-Control': 'no-cache',
  });
  fs.createReadStream(candidate).pipe(res);
}

async function handleApi(
  app: EarSideApp,
  sse: SseHub,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
): Promise<void> {
  const method = req.method ?? 'GET';
  const pathname = url.pathname;

  if (pathname === '/api/v1/events' && method === 'GET') {
    sse.add(req, res);
    return;
  }

  if (pathname === '/api/v1/bootstrap' && method === 'GET') {
    sendJson(res, 200, app.bootstrap());
    return;
  }
  if (pathname === '/api/v1/now-playing' && method === 'GET') {
    sendJson(res, 200, { nowPlaying: app.getNowPlaying() });
    return;
  }

  if (pathname === '/api/v1/nowplaying/control' && method === 'POST') {
    const input = PlaybackControlSchema.parse(await readJson(req));
    const ok = app.controlPlayback(input.action);
    if (!ok) {
      sendJson(res, 409, {
        ok: false,
        code: 'PLAYBACK_UNAVAILABLE',
        message: '当前没有可控制的 SMTC 播放器',
      });
      return;
    }
    sendJson(res, 200, { ok: true });
    return;
  }
  if (pathname === '/api/v1/catalog' && method === 'GET') {
    sendJson(res, 200, { catalog: app.getCatalog() });
    return;
  }

  if (pathname === '/api/v1/settings' && method === 'GET') {
    sendJson(res, 200, { settings: app.getSettings() });
    return;
  }
  if (pathname === '/api/v1/settings' && method === 'PATCH') {
    const patch = SettingsPatchSchema.parse(await readJson(req));
    sendJson(res, 200, { settings: app.updateSettings(patch) });
    return;
  }

  if (pathname === '/api/v1/index/status' && method === 'GET') {
    const raw = url.searchParams.get('trackId');
    const trackId = raw == null || raw === '' ? null : Number(raw);
    if (trackId != null && (!Number.isInteger(trackId) || trackId <= 0)) {
      throw new ApiError('INTERNAL', 'trackId 不合法', null, 400);
    }
    sendJson(res, 200, { status: app.getIndexStatus(trackId) });
    return;
  }

  if (pathname === '/api/v1/index/warm' && method === 'POST') {
    const input = WarmIndexSchema.parse(await readJson(req));
    sendJson(res, 200, { job: app.warmIndex(input.trackId, input.requests) });
    return;
  }

  if (pathname === '/api/v1/index/auto-warm' && method === 'POST') {
    const input = z
      .object({
        trackId: z.number().int().positive(),
        direction: z.enum(['newest', 'oldest']).optional(),
      })
      .parse(await readJson(req));
    sendJson(res, 200, { job: app.startAutoWarm(input.trackId, input.direction) });
    return;
  }

  if (pathname === '/api/v1/tracks/resolve' && method === 'POST') {
    const input = ResolveTrackSchema.parse(await readJson(req));
    sendJson(res, 200, await app.resolveTrack(input));
    return;
  }

  if (pathname === '/api/v1/tracks/select' && method === 'POST') {
    const input = SelectTrackSchema.parse(await readJson(req));
    const track = await app.selectTrack(input);
    sendJson(res, 200, { track, nowPlaying: app.getNowPlaying() });
    return;
  }

  if (pathname === '/api/v1/tracks/search' && method === 'GET') {
    const input = SearchTracksQuerySchema.parse({
      platform: url.searchParams.get('platform') ?? undefined,
      q: url.searchParams.get('q') ?? '',
      limit: url.searchParams.get('limit') ?? undefined,
    });
    sendJson(res, 200, { items: await app.searchTracks(input.platform, input.q, input.limit) });
    return;
  }

  if (pathname === '/api/v1/tracks/lookup' && method === 'GET') {
    const platform = url.searchParams.get('platform') === 'qqmusic' ? 'qqmusic' : 'netease';
    const id = url.searchParams.get('id') ?? '';
    if (!id.trim()) throw new ApiError('INTERNAL', '缺少歌曲 ID', null, 400);
    const track = await app.lookupTrack(platform, id.trim());
    sendJson(res, 200, { track });
    return;
  }

  if (pathname === '/api/v1/index/refresh' && method === 'POST') {
    const input = WarmIndexSchema.parse(await readJson(req));
    // 刷新最新评论固定 3 页，请求次数不从「获取更多」取。
    sendJson(res, 200, await app.refreshComments(input.trackId, 3));
    return;
  }

  const commentsMatch = /^\/api\/v1\/tracks\/(\d+)\/comments$/.exec(pathname);
  if (commentsMatch && method === 'GET') {
    const trackId = Number(commentsMatch[1]);
    const nickname = url.searchParams.get('nickname') ?? '';
    const userId = url.searchParams.get('userId') ?? undefined;
    const limit = Number(url.searchParams.get('limit') ?? '50');
    const sort = url.searchParams.get('sort') === 'hot' ? 'hot' : 'recent';
    if (!Number.isInteger(trackId) || trackId <= 0) {
      throw new ApiError('INTERNAL', 'trackId 不合法', null, 400);
    }
    sendJson(
      res,
      200,
      app.queryComments({
        trackId,
        nickname,
        userId,
        limit: Number.isFinite(limit) ? limit : 50,
        sort,
      }),
    );
    return;
  }

  const suggestMatch = /^\/api\/v1\/tracks\/(\d+)\/suggest$/.exec(pathname);
  if (suggestMatch && method === 'GET') {
    const trackId = Number(suggestMatch[1]);
    const q = url.searchParams.get('q') ?? '';
    sendJson(res, 200, { items: app.suggest(trackId, q) });
    return;
  }

  const browseMatch = /^\/api\/v1\/tracks\/(\d+)\/comments\/browse$/.exec(pathname);
  if (browseMatch && method === 'GET') {
    const trackId = Number(browseMatch[1]);
    const page = Number(url.searchParams.get('page') ?? '1');
    const pageSize = Number(url.searchParams.get('pageSize') ?? '50');
    const mode = url.searchParams.get('mode') === 'hot' ? 'hot' : 'latest';
    sendJson(res, 200, await app.browseComments(trackId, page, pageSize, mode));
    return;
  }

  if (pathname === '/api/v1/scans' && method === 'POST') {
    const input = CreateScanSchema.parse(await readJson(req));
    sendJson(res, 200, { job: app.createScan(input.trackId, input.mode, input.maxPages) });
    return;
  }
  const scanMatch = /^\/api\/v1\/scans\/(\d+)$/.exec(pathname);
  if (scanMatch && method === 'GET') {
    sendJson(res, 200, { job: app.getScan(Number(scanMatch[1])) });
    return;
  }
  const cancelMatch = /^\/api\/v1\/scans\/(\d+)\/cancel$/.exec(pathname);
  if (cancelMatch && method === 'POST') {
    sendJson(res, 200, { job: app.cancelScan(Number(cancelMatch[1])) });
    return;
  }

  if (pathname === '/api/v1/users/lock' && method === 'POST') {
    const input = LockUserSchema.parse(await readJson(req));
    sendJson(res, 200, { lock: app.lockUser(input) });
    return;
  }

  if (pathname === '/api/v1/users/unlock' && method === 'POST') {
    const body = z
      .object({ platform: z.enum(['netease', 'qqmusic']), nickname: z.string().min(1) })
      .parse(await readJson(req));
    app.unlockUser(body.platform, body.nickname);
    sendJson(res, 200, { ok: true });
    return;
  }

  if (pathname === '/api/v1/metrics' && method === 'GET') {
    sendJson(res, 200, app.getMetrics());
    return;
  }
  if (pathname === '/api/v1/metrics' && method === 'POST') {
    const input = MetricInputSchema.parse(await readJson(req));
    app.recordClientMetric(input.name, input.ms);
    sendJson(res, 200, { ok: true });
    return;
  }

  if (pathname === '/api/v1/demo/player' && method === 'POST') {
    const input = DemoPlayerSchema.parse(await readJson(req));
    sendJson(res, 200, { nowPlaying: app.demoControl(input) });
    return;
  }
  if (pathname === '/api/v1/demo/reset' && method === 'POST') {
    await app.resetDemo();
    sendJson(res, 200, { ok: true });
    return;
  }

  sendJson(res, 404, { code: 'INTERNAL', message: '接口不存在' });
}

export function createHttpServer(app: EarSideApp): { server: http.Server; closeSse: () => void } {
  const hub = new SseHub(app.events);

  const server = http.createServer((req, res) => {
    void (async () => {
      setSecurityHeaders(res);
      let url: URL;
      try {
        url = new URL(req.url ?? '/', `http://${req.headers.host ?? `127.0.0.1:${app.httpPort}`}`);
      } catch {
        sendJson(res, 400, { code: 'INTERNAL', message: '非法 URL' });
        return;
      }

      if (!originAllowed(app, req.headers.origin)) {
        sendJson(res, 403, { code: 'INTERNAL', message: '来源不被允许' });
        return;
      }
      applyCors(app, req, res);

      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }

      if (url.pathname === '/health') {
        sendJson(res, 200, { ok: true, version: app.config.version, demo: true });
        return;
      }

      if (url.pathname === '/api/v1/connector/pair' && req.method === 'GET') {
        const connectorHeader = req.headers['x-earside-connector'];
        if (!isExtensionOrigin(req.headers.origin) && connectorHeader !== 'web-extension') {
          sendJson(res, 403, { code: 'AUTH_REQUIRED', message: '只允许浏览器扩展配对' });
          return;
        }
        sendJson(res, 200, {
          token: app.connectorToken,
          port: app.httpPort,
          version: app.config.version,
        });
        app.logger.info('connector.pair', { origin: req.headers.origin ?? null });
        return;
      }

      if (url.pathname === '/api/v1/nowplaying/report' && req.method === 'POST') {
        if (!connectorAuthorized(app, req)) {
          sendJson(res, 401, {
            code: 'AUTH_REQUIRED',
            message: '缺少或错误的 X-EarSide-Connector-Token',
          });
          return;
        }
        const input = NowPlayingReportSchema.parse(await readJson(req));
        sendJson(res, 200, { ok: true, nowPlaying: app.reportNowPlaying(input) });
        return;
      }

      if (url.pathname.startsWith('/api/')) {
        if (!authorized(app, req, url)) {
          sendJson(res, 401, { code: 'AUTH_REQUIRED', message: '缺少或错误的 X-EarSide-Token' });
          return;
        }
        await handleApi(app, hub, req, res, url);
        return;
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendJson(res, 405, { code: 'INTERNAL', message: '不支持的请求方法' });
        return;
      }

      if (url.pathname === '/' || url.pathname === '/index.html') {
        serveIndex(app, res);
        return;
      }
      if (url.pathname === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
      }
      // SMTC 封面：文件名为内容 SHA256，可长期强缓存。
      if (url.pathname.startsWith('/cover/')) {
        serveCover(app, res, url.pathname.slice('/cover/'.length));
        return;
      }
      serveAsset(app, res, decodeURIComponent(url.pathname));
    })().catch((error: unknown) => {
      if (!res.headersSent) {
        sendError(res, error, app);
      } else {
        try {
          res.end();
        } catch {
          // ignore
        }
      }
    });
  });

  return { server, closeSse: () => hub.close() };
}
