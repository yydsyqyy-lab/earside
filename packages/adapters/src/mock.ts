import { normalizeText } from '@earside/core-models';
import type { Platform, TrackCandidate } from '@earside/protocol';
import { DEMO_CATALOG, findDemoTrackByPlatformId, type DemoTrackSpec } from './demo/catalog.js';
import { buildDemoPage } from './demo/generator.js';
import type {
  CommentAdapter,
  CommentPage,
  FetchCommentsOptions,
  PlatformComment,
} from './types.js';

export interface MockAdapterOptions {
  /** 1× 时的模拟网络延迟（设计书按 1.5s 估算）。 */
  latencyMs?: number;
  jitterMs?: number;
  /** 演示加速倍率，来自设置。 */
  speed?: () => number;
  now?: () => number;
}

function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * 演示适配器：一个平台一个实例，按 platformTrackId 路由到对应的确定性数据源。
 * 它模拟"页面上下文里的分页接口"，不访问真实平台。
 */
export class MockPlatformAdapter implements CommentAdapter {
  readonly platform: Platform;
  readonly pageSize: number;
  private readonly specs: DemoTrackSpec[];
  private readonly latencyMs: number;
  private readonly jitterMs: number;
  private readonly speed: () => number;
  private readonly now: () => number;

  constructor(platform: Platform, specs: DemoTrackSpec[], options: MockAdapterOptions = {}) {
    this.platform = platform;
    this.specs = specs;
    this.pageSize = platform === 'qqmusic' ? 50 : 100;
    this.latencyMs = options.latencyMs ?? 900;
    this.jitterMs = options.jitterMs ?? 120;
    this.speed = options.speed ?? (() => 1);
    this.now = options.now ?? (() => Date.now());
  }

  private latency(): number {
    const speed = Math.max(1, this.speed());
    const base = Math.max(24, Math.round(this.latencyMs / speed));
    const jitter = Math.round((Math.random() * 2 - 1) * (this.jitterMs / speed));
    return Math.max(12, base + jitter);
  }

  async fetchComments(options: FetchCommentsOptions): Promise<CommentPage> {
    const spec = findDemoTrackByPlatformId(this.platform, options.platformTrackId);
    if (!spec) {
      throw new Error(`演示曲库中没有 ${this.platform}/${options.platformTrackId}`);
    }
    await abortableDelay(this.latency(), options.signal);
    const page = buildDemoPage(spec, options.mode, options.page, this.pageSize, this.now());
    return {
      comments: page.comments,
      total: page.total,
      hasMore: page.hasMore,
      nextPage: page.nextPage,
      commentsClosed: page.commentsClosed,
    };
  }

  async searchTracks(query: string, signal?: AbortSignal): Promise<TrackCandidate[]> {
    await abortableDelay(Math.min(300, this.latency()), signal);
    const q = normalizeText(query);
    if (!q) return [];
    const scored: TrackCandidate[] = [];
    for (const spec of this.specs) {
      const title = normalizeText(spec.title);
      const artist = normalizeText(spec.artist);
      const haystack = `${title} ${artist}`;
      if (!haystack.includes(q) && !q.includes(title) && !title.includes(q)) continue;
      scored.push({
        platform: spec.platform,
        platformTrackId: spec.platformTrackId,
        title: spec.title,
        artist: spec.artist,
        album: spec.album,
        durationMs: spec.durationMs,
        score: title === q ? 0.97 : 0.88,
      });
    }
    return scored.slice(0, 5);
  }

  async lookupTrack(platformTrackId: string, signal?: AbortSignal): Promise<TrackCandidate | null> {
    await abortableDelay(Math.min(200, this.latency()), signal);
    const spec = this.specs.find((item) => item.platformTrackId === platformTrackId);
    if (!spec) return null;
    return {
      platform: spec.platform,
      platformTrackId: spec.platformTrackId,
      title: spec.title,
      artist: spec.artist,
      album: spec.album,
      durationMs: spec.durationMs,
      score: 1,
    };
  }

  trackUrl(platformTrackId: string): string {
    if (this.platform === 'netease') {
      return `https://music.163.com/#/song?id=${encodeURIComponent(platformTrackId)}`;
    }
    return `https://y.qq.com/n/ryqq/songDetail/${encodeURIComponent(platformTrackId)}`;
  }
}

export function createDemoAdapters(
  options: MockAdapterOptions = {},
): Map<Platform, CommentAdapter> {
  const adapters = new Map<Platform, CommentAdapter>();
  for (const platform of ['netease', 'qqmusic'] as const) {
    adapters.set(
      platform,
      new MockPlatformAdapter(
        platform,
        DEMO_CATALOG.filter((spec) => spec.platform === platform),
        options,
      ),
    );
  }
  return adapters;
}

export function createMockAdapter(
  spec: DemoTrackSpec,
  options: MockAdapterOptions = {},
): MockPlatformAdapter {
  return new MockPlatformAdapter(spec.platform, [spec], options);
}

export type { PlatformComment };
