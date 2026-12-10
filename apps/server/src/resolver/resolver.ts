import { createHash } from 'node:crypto';
import { AdapterError, DEMO_CATALOG, type CommentAdapter } from '@earside/adapters';
import { durationBucket, normalizeText } from '@earside/core-models';
import type { Platform, NowPlaying, TrackCandidate } from '@earside/protocol';
import type { Logger } from '../logger.js';
import type { Metrics } from '../metrics.js';
import type { Store, TrackRecord } from '../store/db.js';
import { autoPick, artistsEqual, inspectTitle, scoreCandidate } from './match.js';
import { orderDuplicatesByCommentTotal } from './select.js';

export interface ResolveInput {
  platform: Platform;
  title: string;
  artist: string;
  album?: string | null;
  durationMs?: number | null;
}

export type ResolveResult =
  | { state: 'resolved'; track: TrackRecord; confidence: number; fromAlias: boolean }
  | { state: 'candidates'; candidates: TrackCandidate[] }
  | { state: 'not_found'; reason: string };

// 打分逻辑在 match.ts（可单测）；这里保留导出，避免外部引用路径变化。
export { scoreCandidate };

/** 强 alias：歌名 + 歌手 + 时长桶，三样都一致才算同一次对齐。 */
export function aliasHash(input: {
  title: string;
  artist: string;
  durationMs?: number | null;
}): string {
  const material = `${normalizeText(input.title)}|${normalizeText(input.artist)}|${durationBucket(
    input.durationMs ?? null,
  )}`;
  return createHash('sha1').update(material).digest('hex');
}

/**
 * 弱 alias：只看「歌名 + 歌手」。
 * 桌面客户端拿不到时长，强 alias 的时长桶永远是 0，命中率和普通 alias 一样；
 * 但用户手动选过一次之后，我们希望下次同一首歌直接命中，不再走搜索。
 */
export function weakAliasHash(input: { title: string; artist: string }): string {
  const material = `weak|${normalizeText(input.title)}|${normalizeText(input.artist)}`;
  return createHash('sha1').update(material).digest('hex');
}

export class Resolver {
  private readonly store: Store;
  private readonly adapters: Map<Platform, CommentAdapter>;
  private readonly logger: Logger;
  private readonly metrics: Metrics | null;
  private readonly useDemoCatalog: boolean;
  private readonly inflight = new Map<string, Promise<ResolveResult>>();

  constructor(
    store: Store,
    adapters: Map<Platform, CommentAdapter>,
    logger: Logger,
    metrics: Metrics | null = null,
    useDemoCatalog = true,
  ) {
    this.store = store;
    this.adapters = adapters;
    this.logger = logger;
    this.metrics = metrics;
    this.useDemoCatalog = useDemoCatalog;
  }

  private catalogMatch(input: ResolveInput): ResolveResult | null {
    if (!this.useDemoCatalog) return null;
    const title = normalizeText(input.title);
    const artist = normalizeText(input.artist);
    const spec = DEMO_CATALOG.find(
      (item) =>
        item.platform === input.platform &&
        normalizeText(item.title) === title &&
        (!artist || normalizeText(item.artist).includes(artist) || artist.includes(normalizeText(item.artist))),
    );
    if (!spec) return null;
    const track = this.store.upsertTrack({
      platform: spec.platform,
      platformTrackId: spec.platformTrackId,
      title: spec.title,
      artist: spec.artist,
      album: spec.album,
      durationMs: spec.durationMs,
      resolvedAt: Date.now(),
    });
    this.rememberAliases(track, { title: spec.title, artist: spec.artist, durationMs: spec.durationMs }, 0.99);
    return { state: 'resolved', track, confidence: 0.99, fromAlias: false };
  }

  /** 同时写强 alias 和弱 alias，保证下次同曲直接命中。 */
  private rememberAliases(
    track: TrackRecord,
    input: { title: string; artist: string; durationMs?: number | null },
    confidence: number,
  ): void {
    const now = Date.now();
    this.store.upsertAlias(
      aliasHash({ title: input.title, artist: input.artist, durationMs: input.durationMs ?? null }),
      track.id,
      confidence,
      now,
    );
    this.store.upsertAlias(
      weakAliasHash({ title: input.title, artist: input.artist }),
      track.id,
      Math.min(confidence, 0.95),
      now,
    );
  }

  /**
   * 弱 alias 命中后仍要校验一次：alias 表可能被同名不同版本覆盖过，
   * 名字对不上就当作没命中，继续走搜索。
   */
  private weakAliasMatches(track: TrackRecord, input: ResolveInput): boolean {
    const target = inspectTitle(input.title);
    const trackTitle = inspectTitle(track.title);
    if (!target.normalized || !trackTitle.normalized) return false;
    const titleOk = trackTitle.normalized === target.normalized || trackTitle.base === target.base;
    const artistOk = !input.artist || artistsEqual(input.artist, track.artist);
    return titleOk && artistOk;
  }

  async resolve(input: ResolveInput): Promise<ResolveResult> {
    const key = `${input.platform}|${normalizeText(input.title)}|${normalizeText(input.artist)}|${
      input.durationMs ?? ''
    }`;
    const existing = this.inflight.get(key);
    if (existing) return existing;

    const started = performance.now();
    const task = this.resolveInner(input).finally(() => {
      this.inflight.delete(key);
      this.metrics?.record('t_resolve', performance.now() - started);
    });
    this.inflight.set(key, task);
    return task;
  }

  private async resolveInner(input: ResolveInput): Promise<ResolveResult> {
    const started = performance.now();

    // 1) 强 alias（歌名 + 歌手 + 时长桶）
    const hash = aliasHash(input);
    const alias = this.store.findTrackByAlias(hash);
    if (alias) {
      this.store.touchAlias(hash);
      return { state: 'resolved', track: alias.track, confidence: alias.confidence, fromAlias: true };
    }

    // 2) 弱 alias（歌名 + 歌手），命中后仍校验标题/歌手
    const weakHash = weakAliasHash({ title: input.title, artist: input.artist });
    const weak = this.store.findTrackByAlias(weakHash);
    if (weak && this.weakAliasMatches(weak.track, input)) {
      this.store.touchAlias(weakHash);
      this.logger.debug('resolve.weak_alias_hit', { platform: input.platform });
      return { state: 'resolved', track: weak.track, confidence: weak.confidence, fromAlias: true };
    }

    // 3) 离线 demo 曲库
    const catalog = this.catalogMatch(input);
    if (catalog) return catalog;

    const adapter = this.adapters.get(input.platform);
    if (!adapter) {
      return { state: 'not_found', reason: `未注册 ${input.platform} 适配器` };
    }

    try {
      const candidates = await orderDuplicatesByCommentTotal(
        await adapter.searchTracks(`${input.title} ${input.artist}`.trim()),
        {
          commentTotal: adapter.commentTotal
            ? (platformTrackId) => adapter.commentTotal!(platformTrackId)
            : undefined,
        },
      );
      const scored = candidates
        .map((candidate) => ({ candidate, score: scoreCandidate(candidate, input) }))
        .sort((a, b) => b.score - a.score);

      const best = scored[0];
      if (!best) return { state: 'not_found', reason: '平台搜索无结果，可能已下架' };

      // 4) 自动选定：绝大多数情况下不需要用户再选
      const picked = autoPick(scored, input);
      if (picked) {
        const track = this.store.upsertTrack({
          platform: picked.pick.candidate.platform,
          platformTrackId: picked.pick.candidate.platformTrackId,
          title: picked.pick.candidate.title,
          artist: picked.pick.candidate.artist,
          album: picked.pick.candidate.album,
          durationMs: picked.pick.candidate.durationMs,
          resolvedAt: Date.now(),
        });
        this.rememberAliases(track, input, picked.pick.score);
        this.logger.info('resolve.auto_pick', {
          platform: input.platform,
          title: input.title,
          artist: input.artist,
          picked: picked.pick.candidate.title,
          pickedArtist: picked.pick.candidate.artist,
          rule: picked.rule,
          score: Number(picked.pick.score.toFixed(3)),
          secondScore: picked.secondScore,
          hasDuration: input.durationMs != null,
          ms: Number((performance.now() - started).toFixed(2)),
        });
        return { state: 'resolved', track, confidence: picked.pick.score, fromAlias: false };
      }

      // 5) C 档：真分不出来才让用户选
      this.logger.info('resolve.need_choice', {
        platform: input.platform,
        title: input.title,
        artist: input.artist,
        best: Number(best.score.toFixed(3)),
        second: scored[1] ? Number(scored[1].score.toFixed(3)) : null,
        hasDuration: input.durationMs != null,
      });
      return {
        state: 'candidates',
        candidates: scored.slice(0, 5).map((entry) => ({ ...entry.candidate, score: Number(entry.score.toFixed(3)) })),
      };
    } catch (error) {
      // 区分接口异常/风控与真实搜索无结果，避免上层误报「可能已下架」
      const reason = error instanceof AdapterError ? error.message : String(error);
      const code = error instanceof AdapterError ? error.code : 'INTERNAL';
      this.logger.warn('resolve.failed', { platform: input.platform, code, error: reason });
      return { state: 'not_found', reason };
    }
  }

  async resolveNowPlaying(nowPlaying: NowPlaying): Promise<ResolveResult> {
    return this.resolve({
      platform: nowPlaying.platform,
      title: nowPlaying.title,
      artist: nowPlaying.artist,
      album: nowPlaying.album,
      durationMs: nowPlaying.durationMs,
    });
  }
}
