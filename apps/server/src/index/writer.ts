import type { CommentPage } from '@earside/adapters';
import type { TrackRecord } from '../store/db.js';
import type { Store } from '../store/db.js';
import type { IndexEntry, MemIndex } from './mem_index.js';

export interface WritePageInput {
  track: TrackRecord;
  page: CommentPage;
  /**
   * 与评论写入在同一个事务里落下的游标推进。
   * 这样"断点"永远等于"已完整入库到哪一页"，不会出现写了一半的状态。
   */
  progress: {
    direction: 'newest' | 'oldest';
    /** newest：下一页的 beforeTime。 */
    before: number | null;
    /** oldest：下一页的 offset。 */
    offset: number | null;
    total: number | null;
    feedEnd: boolean;
    closed: boolean;
    at: number;
  };
}

export interface WritePageResult {
  inserted: number;
  updated: number;
  newEntries: IndexEntry[];
}

/**
 * 唯一写入口（设计书 §4.8.4）：一个 WAL 事务内写 SQLite（评论 + 游标），
 * 提交后再更新 MemIndex。这样 MemIndex 永远不会领先于数据库，断点也不会领先于评论。
 */
export class IndexWriter {
  private readonly store: Store;
  private readonly mem: MemIndex;

  constructor(store: Store, mem: MemIndex) {
    this.store = store;
    this.mem = mem;
  }

  writePage(input: WritePageInput): WritePageResult {
    const { track, page, progress } = input;
    const now = progress.at;
    const entries: IndexEntry[] = [];
    let inserted = 0;
    let updated = 0;

    this.store.transaction(() => {
      for (const comment of page.comments) {
        const user = this.store.upsertUser({
          platform: track.platform,
          platformUserId: comment.platformUserId,
          nickname: comment.nickname,
          avatarUrl: comment.avatarUrl,
          lastSeenAt: now,
        });
        const result = this.store.insertComment({
          trackId: track.id,
          platformCommentId: comment.platformCommentId,
          authorId: user.id,
          content: comment.content,
          replyTo: comment.replyTo,
          likeCount: comment.likeCount,
          postedAt: comment.postedAt || null,
          fetchedAt: now,
          isHot: comment.isHot,
        });
        if (result.inserted) {
          inserted += 1;
          entries.push({
            rowid: result.rowid,
            trackId: track.id,
            userId: user.id,
            nicknameNorm: user.nicknameNorm,
            nickname: comment.nickname,
            platformUserId: comment.platformUserId,
            isHot: comment.isHot,
            postedAt: comment.postedAt || null,
          });
        } else {
          updated += 1;
        }
      }

      this.store.advanceProgress({
        trackId: track.id,
        direction: progress.direction,
        before: progress.before,
        offset: progress.offset,
        total: progress.total,
        feedEnd: progress.feedEnd,
        closed: progress.closed,
        at: progress.at,
      });
    });

    if (entries.length > 0) this.mem.add(entries);
    // “已获取”按本地去重后实际新增计，避免热评/刷新重复把数字抬高。
    this.mem.noteFetched(track.id, inserted);

    const stat = this.mem.getStat(track.id);
    this.mem.setMeta(track.id, {
      total: progress.total ?? stat.total,
      commentsClosed: progress.closed || stat.commentsClosed,
      saturated: progress.feedEnd || progress.closed || stat.saturated,
      lastPageAt: now,
    });

    return { inserted, updated, newEntries: entries };
  }
}
