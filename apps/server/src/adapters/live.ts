import {
  AdapterError,
  NeteaseAdapter,
  UnavailableKugouAdapter,
  UnavailableQQMusicAdapter,
  type CommentAdapter,
  type PageTransport,
} from '@earside/adapters';
import type { Platform } from '@earside/protocol';

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

let lastSearchAt = 0;

async function waitSearchSlot(signal: AbortSignal): Promise<void> {
  const wait = 1_500 - (Date.now() - lastSearchAt);
  if (wait > 0) {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, wait);
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          reject(new DOMException('Aborted', 'AbortError'));
        },
        { once: true },
      );
    });
  }
  lastSearchAt = Date.now();
}

/**
 * 真实网易云公开页面的只读 transport。
 *
 * 不读取 Cookie、不携带登录态；只请求公开搜索/评论接口，并受 Scheduler 的
 * 0.6 req/s 令牌桶约束。请求失败一律映射到设计书 §4.6 的错误语义。
 */
export function createNeteaseTransport(): PageTransport {
  return async (url, init) => {
    const timeout = AbortSignal.timeout(20_000);
    const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
    // 搜索接口（含旧版 search/get/web 与新版 cloudsearch/pc）统一走 1.5s 间隔节流，降低频控风险。
    if (/\/api\/(?:cloud)?search\//.test(url)) await waitSearchSlot(signal);
    let response: Response;
    try {
      response = await fetch(url, {
        method: 'GET',
        signal,
        redirect: 'follow',
        credentials: 'omit',
        headers: {
          'User-Agent': USER_AGENT,
          Referer: 'https://music.163.com/',
          Accept: 'application/json, text/plain, */*',
          'Accept-Language': 'zh-CN,zh;q=0.9',
          'Cache-Control': 'no-cache',
        },
      });
    } catch (error) {
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      throw new AdapterError('ADAPTER_DEGRADED', `网易云网络请求失败：${String(error)}`);
    }

    if (response.status === 429) {
      throw new AdapterError('RATE_LIMITED', '网易云请求过于频繁', 30 * 60_000);
    }
    if (response.status === 401 || response.status === 403) {
      throw new AdapterError('AUTH_REQUIRED', '网易云要求登录或拒绝了本次请求');
    }
    if (!response.ok) {
      throw new AdapterError('ADAPTER_DEGRADED', `网易云返回 HTTP ${response.status}`);
    }

    const text = await response.text();
    if (!text.trim()) {
      throw new AdapterError('ADAPTER_DEGRADED', '网易云返回空响应');
    }
    if (/^\s*</.test(text)) {
      if (/验证码|captcha|verify/i.test(text)) {
        throw new AdapterError('CAPTCHA', '触发网易云安全验证，请手动完成');
      }
      if (/登录|login/i.test(text)) {
        throw new AdapterError('AUTH_REQUIRED', '网易云要求登录');
      }
      throw new AdapterError('ADAPTER_DEGRADED', '网易云返回了 HTML 而不是 JSON，接口可能已变更');
    }

    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new AdapterError('ADAPTER_DEGRADED', '网易云返回了无法解析的 JSON');
    }
  };
}

export function createLiveAdapters(): Map<Platform, CommentAdapter> {
  const transport = createNeteaseTransport();
  return new Map<Platform, CommentAdapter>([
    ['netease', new NeteaseAdapter(transport)],
    // QQ 音乐 / 酷狗：只保留占位适配器，调用时给出「暂不支持」而不是崩掉。
    ['qqmusic', new UnavailableQQMusicAdapter()],
    ['kugou', new UnavailableKugouAdapter()],
  ]);
}
