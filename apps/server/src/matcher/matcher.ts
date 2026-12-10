import { normalizeNickname } from '@earside/core-models';
import type {
  CommentItem,
  CommentQueryResponse,
  DisambiguationCandidate,
  IndexStatus,
  PossibleMatch,
} from '@earside/protocol';
import type { CommentRef, MemIndex } from '../index/mem_index.js';
import type { Store, TrackRecord } from '../store/db.js';

export interface MatcherQueryOptions {
  trackId: number;
  nickname: string;
  userId?: string;
  limit: number;
  sort: 'recent' | 'hot';
}

export type StatusProvider = (trackId: number | null) => IndexStatus;

const FETCH_CAP = 500;

export class Matcher {
  private readonly store: Store;
  private readonly mem: MemIndex;
  private readonly statusFor: StatusProvider;

  constructor(store: Store, mem: MemIndex, statusFor: StatusProvider) {
    this.store = store;
    this.mem = mem;
    this.statusFor = statusFor;
  }

  query(options: MatcherQueryOptions): CommentQueryResponse {
    const started = performance.now();
    const track = this.store.getTrack(options.trackId);
    if (!track) {
      return {
        trackId: options.trackId,
        query: options.nickname,
        normalized: normalizeNickname(options.nickname),
        lockedUserId: null,
        renamed: false,
        items: [],
        totalHits: 0,
        limit: options.limit,
        disambiguation: [],
        possible: [],
        indexStatus: this.statusFor(null),
        tookMs: 0,
      };
    }

    const normalized = normalizeNickname(options.nickname);
    let refs: CommentRef[] = [];
    let lockedUserId: string | null = null;
    let renamed = false;

    if (options.userId) {
      const user = this.store.getUserByPlatformId(track.platform, options.userId);
      lockedUserId = options.userId;
      if (user) {
        refs = this.mem.byUser(track.id, user.id);
        renamed = normalized.length > 0 && user.nicknameNorm !== normalized;
      }
    } else {
      refs = this.mem.exact(track.id, normalized);
    }

    const disambiguation = options.userId
      ? []
      : this.disambiguate(track, refs);

    const items = this.toItems(track, refs, options.sort, options.limit);
    const possible = options.userId ? [] : this.possibleMatches(track.id, normalized);

    const tookMs = performance.now() - started;
    return {
      trackId: track.id,
      query: options.nickname,
      normalized,
      lockedUserId,
      renamed,
      items,
      totalHits: refs.length,
      limit: options.limit,
      disambiguation,
      possible,
      indexStatus: this.statusFor(track.id),
      tookMs: Number(tookMs.toFixed(2)),
    };
  }

  private disambiguate(track: TrackRecord, refs: CommentRef[]): DisambiguationCandidate[] {
    if (refs.length === 0) return [];
    const grouped = new Map<number, { count: number; latestAt: number | null }>();
    for (const ref of refs) {
      const current = grouped.get(ref.userId) ?? { count: 0, latestAt: null };
      current.count += 1;
      if (ref.postedAt != null && (current.latestAt == null || ref.postedAt > current.latestAt)) {
        current.latestAt = ref.postedAt;
      }
      grouped.set(ref.userId, current);
    }
    if (grouped.size <= 1) return [];
    const users = this.store.getUsersByIds([...grouped.keys()]);
    const candidates: DisambiguationCandidate[] = [];
    for (const [userId, info] of grouped) {
      const user = users.get(userId);
      if (!user) continue;
      candidates.push({
        platformUserId: user.platformUserId,
        nickname: user.nickname,
        avatarUrl: user.avatarUrl,
        count: info.count,
        latestAt: info.latestAt,
      });
    }
    candidates.sort((a, b) => b.count - a.count || (b.latestAt ?? 0) - (a.latestAt ?? 0));
    return candidates;
  }

  private toItems(
    track: TrackRecord,
    refs: CommentRef[],
    sort: 'recent' | 'hot',
    limit: number,
  ): CommentItem[] {
    if (refs.length === 0) return [];
    const sorted = [...refs].sort((a, b) => {
      if (sort === 'recent') return (b.postedAt ?? 0) - (a.postedAt ?? 0);
      return 0;
    });
    // 最热要看到全部候选后再按点赞排序；最新只取最近的一批即可。
    const cap = sort === 'hot' ? FETCH_CAP : Math.min(FETCH_CAP, Math.max(limit * 4, limit));
    const capped = sorted.slice(0, cap);
    const rows = this.store.getCommentsByRowids(capped.map((ref) => ref.rowid));
    const byId = new Map(rows.map((row) => [row.id, row]));
    const items: CommentItem[] = [];
    for (const ref of capped) {
      const row = byId.get(ref.rowid);
      if (!row) continue;
      items.push({
        id: row.id,
        platformCommentId: row.platformCommentId,
        authorId: row.platformUserId,
        nickname: row.nickname,
        avatarUrl: row.avatarUrl,
        content: row.content,
        replyTo: row.replyTo,
        likeCount: row.likeCount,
        postedAt: row.postedAt,
        isHot: row.isHot,
      });
    }
    if (sort === 'hot') {
      items.sort((a, b) => b.likeCount - a.likeCount || (b.postedAt ?? 0) - (a.postedAt ?? 0));
    }
    return items.slice(0, limit);
  }

  private possibleMatches(trackId: number, normalized: string): PossibleMatch[] {
    if (!normalized) return [];
    const results: PossibleMatch[] = [];
    const seen = new Set<string>(normalized ? [normalized] : []);
    for (const suggestion of this.mem.suggest(trackId, normalized, 5)) {
      if (seen.has(suggestion.normalized)) continue;
      seen.add(suggestion.normalized);
      results.push({
        nickname: suggestion.nickname,
        count: suggestion.count,
        tier: 'prefix',
        latestAt: suggestion.latestAt,
      });
    }
    if (results.length < 5 && normalized.length >= 2) {
      for (const suggestion of this.mem.fuzzySuggestions(trackId, normalized, 6)) {
        if (seen.has(suggestion.normalized)) continue;
        seen.add(suggestion.normalized);
        results.push({
          nickname: suggestion.nickname,
          count: suggestion.count,
          tier: 'fuzzy',
          latestAt: suggestion.latestAt,
        });
        if (results.length >= 5) break;
      }
    }
    return results;
  }
}
