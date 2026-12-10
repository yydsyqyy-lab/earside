import { computeCoverage } from '@earside/core-models';
import type { IndexStatus, WarmState } from '@earside/protocol';

export interface CommentRef {
  rowid: number;
  userId: number;
  isHot: boolean;
  postedAt: number | null;
}

export interface IndexEntry extends CommentRef {
  trackId: number;
  nicknameNorm: string;
  nickname: string;
  platformUserId: string;
}

export interface TrackStat {
  fetched: number;
  indexed: number;
  total: number | null;
  lastPageAt: number | null;
  saturated: boolean;
  commentsClosed: boolean;
  pagesDone: number;
  pagesPlanned: number;
}

export interface IndexStatusExtra {
  warming: boolean;
  warmState: WarmState;
  pausedReason: string | null;
  /** 当前每次请求条数；页数按它换算（不传时用 stat 里记录的旧值）。 */
  pageSize?: number;
  /** 覆盖页数（warmer 按"条数 / 当前 pageSize"实时算出来）。 */
  pagesDone?: number;
  pagesPlanned?: number;
  /** 当前曲目已入库评论的发布时间范围（快照，来自 track_progress）。 */
  postedFrom?: number | null;
  postedTo?: number | null;
}

export interface NicknameSuggestion {
  nickname: string;
  normalized: string;
  count: number;
  latestAt: number | null;
}

const EMPTY_STAT: TrackStat = {
  fetched: 0,
  indexed: 0,
  total: null,
  lastPageAt: null,
  saturated: false,
  commentsClosed: false,
  pagesDone: 0,
  pagesPlanned: 0,
};

/**
 * MemIndex：常驻内存的「昵称 → 评论引用」反向索引（设计书 §4.8.4）。
 * 正文不驻留，查询命中后按 rowid 从 SQLite 懒加载。
 */
export class MemIndex {
  private readonly byTrackNick = new Map<number, Map<string, CommentRef[]>>();
  private readonly byTrackUser = new Map<number, Map<number, CommentRef[]>>();
  private readonly displayByNorm = new Map<string, string>();
  private readonly sortedByTrack = new Map<number, string[]>();
  private readonly dirtyTracks = new Set<number>();
  private readonly stats = new Map<number, TrackStat>();

  reset(): void {
    this.byTrackNick.clear();
    this.byTrackUser.clear();
    this.displayByNorm.clear();
    this.sortedByTrack.clear();
    this.dirtyTracks.clear();
    this.stats.clear();
  }

  add(entries: IndexEntry[]): void {
    for (const entry of entries) {
      let nickMap = this.byTrackNick.get(entry.trackId);
      if (!nickMap) {
        nickMap = new Map();
        this.byTrackNick.set(entry.trackId, nickMap);
      }
      let refs = nickMap.get(entry.nicknameNorm);
      if (!refs) {
        refs = [];
        nickMap.set(entry.nicknameNorm, refs);
        this.dirtyTracks.add(entry.trackId);
      }
      refs.push({
        rowid: entry.rowid,
        userId: entry.userId,
        isHot: entry.isHot,
        postedAt: entry.postedAt,
      });
      const display = this.displayByNorm.get(entry.nicknameNorm);
      if (!display) this.displayByNorm.set(entry.nicknameNorm, entry.nickname);

      let userMap = this.byTrackUser.get(entry.trackId);
      if (!userMap) {
        userMap = new Map();
        this.byTrackUser.set(entry.trackId, userMap);
      }
      const userRefs = userMap.get(entry.userId) ?? [];
      userRefs.push({ rowid: entry.rowid, userId: entry.userId, isHot: entry.isHot, postedAt: entry.postedAt });
      userMap.set(entry.userId, userRefs);

      const stat = this.ensureStat(entry.trackId);
      stat.indexed += 1;
      stat.lastPageAt = Date.now();
    }
  }

  exact(trackId: number, nicknameNorm: string): CommentRef[] {
    return this.byTrackNick.get(trackId)?.get(nicknameNorm) ?? [];
  }

  byUser(trackId: number, userId: number): CommentRef[] {
    return this.byTrackUser.get(trackId)?.get(userId) ?? [];
  }

  countForNickname(trackId: number, nicknameNorm: string): number {
    return this.byTrackNick.get(trackId)?.get(nicknameNorm)?.length ?? 0;
  }

  ensureStat(trackId: number): TrackStat {
    let stat = this.stats.get(trackId);
    if (!stat) {
      stat = { ...EMPTY_STAT };
      this.stats.set(trackId, stat);
    }
    return stat;
  }

  getStat(trackId: number): TrackStat {
    return this.stats.get(trackId) ?? { ...EMPTY_STAT };
  }

  setMeta(
    trackId: number,
    meta: Partial<
      Pick<
        TrackStat,
        'total' | 'saturated' | 'commentsClosed' | 'pagesDone' | 'pagesPlanned' | 'lastPageAt'
      >
    >,
  ): void {
    Object.assign(this.ensureStat(trackId), meta);
  }

  noteFetched(trackId: number, count: number): void {
    if (count <= 0) return;
    this.ensureStat(trackId).fetched += count;
  }

  getStatus(trackId: number | null, extra: IndexStatusExtra): IndexStatus {
    const pageSize = Math.max(20, Math.min(100, extra.pageSize ?? 100));
    if (trackId == null) {
      return {
        trackId: null,
        fetched: 0,
        indexed: 0,
        total: null,
        coverage: null,
        warming: extra.warming,
        warmState: extra.warmState,
        lastPageAt: null,
        saturated: false,
        pagesDone: 0,
        pagesPlanned: 0,
        pageSize,
        commentsClosed: false,
        pausedReason: extra.pausedReason,
        postedFrom: null,
        postedTo: null,
      };
    }
    const stat = this.getStat(trackId);
    const pagesDone = extra.pagesDone ?? stat.pagesDone;
    const planned = extra.pagesPlanned ?? stat.pagesPlanned;
    return {
      trackId,
      fetched: stat.fetched,
      indexed: stat.indexed,
      total: stat.total,
      coverage: computeCoverage(stat.indexed, stat.total),
      warming: extra.warming,
      warmState: extra.warmState,
      lastPageAt: stat.lastPageAt,
      saturated: stat.saturated,
      pagesDone,
      pagesPlanned: stat.saturated || stat.commentsClosed ? pagesDone : planned,
      pageSize,
      commentsClosed: stat.commentsClosed,
      pausedReason: extra.pausedReason,
      postedFrom: extra.postedFrom ?? null,
      postedTo: extra.postedTo ?? null,
    };
  }

  private ensureSorted(trackId: number): string[] {
    let keys = this.sortedByTrack.get(trackId);
    if (!keys) {
      keys = [];
      this.sortedByTrack.set(trackId, keys);
      this.dirtyTracks.add(trackId);
    }
    if (this.dirtyTracks.has(trackId)) {
      keys = [...(this.byTrackNick.get(trackId)?.keys() ?? [])].sort();
      this.sortedByTrack.set(trackId, keys);
      this.dirtyTracks.delete(trackId);
    }
    return keys;
  }

  /** 前缀提示：候选项先行，用户可能直接点选，连打字都省了。 */
  suggest(trackId: number, queryNorm: string, limit = 8): NicknameSuggestion[] {
    const keys = this.ensureSorted(trackId);
    if (!queryNorm) {
      return keys
        .slice(0, limit)
        .map((key) => this.toSuggestion(trackId, key))
        .filter((item): item is NicknameSuggestion => item !== null);
    }
    let low = 0;
    let high = keys.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if ((keys[mid] ?? '') < queryNorm) low = mid + 1;
      else high = mid;
    }
    const results: NicknameSuggestion[] = [];
    for (let i = low; i < keys.length && results.length < limit; i += 1) {
      const key = keys[i];
      if (key === undefined || !key.startsWith(queryNorm)) break;
      const suggestion = this.toSuggestion(trackId, key);
      if (suggestion) results.push(suggestion);
    }
    return results;
  }

  /** 模糊候选：包含 / 编辑距离 ≤2，默认折叠展示。 */
  fuzzySuggestions(trackId: number, queryNorm: string, limit = 6, maxDistance = 2): NicknameSuggestion[] {
    if (!queryNorm) return [];
    const results: NicknameSuggestion[] = [];
    for (const key of this.ensureSorted(trackId)) {
      if (key === queryNorm) continue;
      const contains = key.includes(queryNorm) || queryNorm.includes(key);
      if (!contains && Math.abs(key.length - queryNorm.length) <= maxDistance) {
        if (levenshteinBounded(key, queryNorm, maxDistance) > maxDistance) continue;
      } else if (!contains) {
        continue;
      }
      const suggestion = this.toSuggestion(trackId, key);
      if (suggestion) results.push(suggestion);
      if (results.length >= limit) break;
    }
    return results;
  }

  private toSuggestion(trackId: number, key: string): NicknameSuggestion | null {
    const refs = this.byTrackNick.get(trackId)?.get(key);
    if (!refs || refs.length === 0) return null;
    let latestAt: number | null = null;
    for (const ref of refs) {
      if (ref.postedAt != null && (latestAt == null || ref.postedAt > latestAt)) latestAt = ref.postedAt;
    }
    return {
      nickname: this.displayByNorm.get(key) ?? key,
      normalized: key,
      count: refs.length,
      latestAt,
    };
  }

  rebuild(rows: IndexEntry[]): void {
    this.reset();
    this.add(rows);
  }
}

function levenshteinBounded(a: string, b: string, maxDistance: number): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > maxDistance) return maxDistance + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  let curr = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i += 1) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min((prev[j] ?? 0) + 1, (curr[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return Math.min(prev[b.length] ?? maxDistance + 1, maxDistance + 1);
}
