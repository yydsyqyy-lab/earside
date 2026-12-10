import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { normalizeNickname } from '@earside/core-models';
import type { Platform } from '@earside/protocol';
import { FTS_FALLBACK_SCHEMA, FTS_SCHEMA, FTS_TRIGGERS, PRAGMAS, SCHEMA, SCHEMA_VERSION } from './schema.js';

type Stmt = ReturnType<DatabaseSync['prepare']>;

export interface TrackRecord {
  id: number;
  platform: Platform;
  platformTrackId: string;
  title: string;
  artist: string;
  album: string | null;
  durationMs: number | null;
  coverUrl: string | null;
  resolvedAt: number;
}

export interface UserRecord {
  id: number;
  platform: Platform;
  platformUserId: string;
  nickname: string;
  nicknameNorm: string;
  avatarUrl: string | null;
  lastSeenAt: number;
  isSelf: boolean;
}

export interface IndexRow {
  rowid: number;
  trackId: number;
  authorId: number;
  nicknameNorm: string;
  nickname: string;
  platformUserId: string;
  isHot: boolean;
  userId: number;
  postedAt: number | null;
}

export interface StoredComment {
  id: number;
  platformCommentId: string;
  content: string;
  replyTo: string | null;
  likeCount: number;
  postedAt: number | null;
  isHot: boolean;
  authorPk: number | null;
  platformUserId: string;
  nickname: string;
  avatarUrl: string | null;
}

/**
 * 抓取进度：一首歌一行，两个方向各一个游标。
 *
 * 这里只存"下一次请求要用的值"和"是否到头"，不存任务、预算、运行状态——
 * 那些属于内存里的 Action（见 scheduler），进程退出即消失。
 */
export interface TrackProgressRecord {
  trackId: number;
  /** 下次 newest 请求的 beforeTime（毫秒）；null = 还没开始，用当前时间。 */
  newestBefore: number | null;
  /** newest 方向是否已经翻到评论区末尾。 */
  newestEnd: boolean;
  /** 下次 oldest 请求的绝对 offset；null = 还没开始，用 total - pageSize。 */
  oldestOffset: number | null;
  /** oldest 方向是否已经翻到头部。 */
  oldestEnd: boolean;
  /** 平台声明的可见评论数；只用于展示。 */
  platformTotal: number | null;
  closed: boolean;
  /** 已入库评论的最早发布时间（comment.posted_at 的 MIN）；null = 还没有评论。 */
  postedFrom: number | null;
  /** 已入库评论的最晚发布时间（MAX）。 */
  postedTo: number | null;
  lastFetchAt: number | null;
  updatedAt: number;
}

/** 一页写成功后推进游标（在 writePage 的同一事务里调用）。 */
export interface ProgressAdvance {
  trackId: number;
  direction: 'newest' | 'oldest';
  /** newest：下一页的 beforeTime。 */
  before?: number | null;
  /** oldest：下一页的 offset。 */
  offset?: number | null;
  total?: number | null;
  feedEnd?: boolean;
  closed?: boolean;
  at: number;
}

/**
 * 数据库连接已关闭时抛出的错误。
 *
 * 应用退出时，调度器可能还有一页正在写库；连接关闭后继续写会得到
 * SQLite 的 CANTOPEN（unable to open database file）。用这个类型把它
 * 和真正的写库失败区分开，调度器据此把任务标成 paused 而不是 failed。
 */
export class StoreClosedError extends Error {
  constructor() {
    super('数据库已关闭');
    this.name = 'StoreClosedError';
  }
}

function num(value: unknown, fallback = 0): number {
  if (typeof value === 'number') return value;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'string' && value !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function nullableStr(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function mapTrack(row: Record<string, unknown>): TrackRecord {
  return {
    id: num(row.id),
    platform: str(row.platform) as Platform,
    platformTrackId: str(row.platform_track_id),
    title: str(row.title),
    artist: str(row.artist),
    album: nullableStr(row.album),
    durationMs: row.duration_ms == null ? null : num(row.duration_ms),
    coverUrl: nullableStr(row.cover_url),
    resolvedAt: num(row.resolved_at),
  };
}

function mapProgress(row: Record<string, unknown>): TrackProgressRecord {
  return {
    trackId: num(row.track_id),
    newestBefore: row.newest_before == null ? null : num(row.newest_before),
    newestEnd: num(row.newest_end) === 1,
    oldestOffset: row.oldest_offset == null ? null : num(row.oldest_offset),
    oldestEnd: num(row.oldest_end) === 1,
    platformTotal: row.platform_total == null ? null : num(row.platform_total),
    closed: num(row.closed) === 1,
    postedFrom: row.posted_from == null ? null : num(row.posted_from),
    postedTo: row.posted_to == null ? null : num(row.posted_to),
    lastFetchAt: row.last_fetch_at == null ? null : num(row.last_fetch_at),
    updatedAt: num(row.updated_at),
  };
}

export class Store {
  readonly db: DatabaseSync;
  private readonly statements = new Map<string, Stmt>();
  private depth = 0;
  /** 连接是否已关闭：关闭后再执行语句会抛 StoreClosedError。 */
  private closed = false;
  private readonly filePath: string;

  constructor(filePath: string) {
    this.filePath = filePath;
    if (filePath !== ':memory:') {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
    }
    this.db = new DatabaseSync(filePath);
    this.db.exec(filePath === ':memory:' ? 'PRAGMA foreign_keys = ON;' : PRAGMAS);
    // schema 版本闸门：本项目不做迁移，旧版本库直接清空重建。
    // 除了版本号，还做一次结构自检——防止"版本号没变但表结构变了"（v1.5 中间版本踩过）。
    const current = num(this.rawGet('PRAGMA user_version')?.user_version);
    if (current !== SCHEMA_VERSION || !this.schemaLooksCurrent()) {
      this.dropAllTables();
      this.db.exec(SCHEMA);
      this.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    } else {
      this.db.exec(SCHEMA);
    }
    try {
      this.db.exec(FTS_SCHEMA);
    } catch {
      this.db.exec(FTS_FALLBACK_SCHEMA);
    }
    this.db.exec(FTS_TRIGGERS);
  }

  /** 升级时清空所有表（评论、曲目、别名、设置都会丢，属设计选择）。 */
  private dropAllTables(): void {
    this.db.exec(`
      DROP TABLE IF EXISTS comment_fts;
      DROP TABLE IF EXISTS comment;
      DROP TABLE IF EXISTS platform_user;
      DROP TABLE IF EXISTS scan_job;
      DROP TABLE IF EXISTS track_alias;
      DROP TABLE IF EXISTS watch_target;
      DROP TABLE IF EXISTS track;
      DROP TABLE IF EXISTS setting;
      DROP TABLE IF EXISTS track_progress;
    `);
  }

  /**
   * 结构自检：版本号对得上不代表表结构对得上（v1.5 中间版本就出现过
   * `user_version=2` 但没有 `posted_from` 的库）。缺列就按"版本不符"处理。
   */
  private schemaLooksCurrent(): boolean {
    try {
      const columns = this.rawAll('PRAGMA table_info(track_progress)').map((row) => str(row.name));
      if (columns.length === 0) return false;
      return ['newest_before', 'oldest_offset', 'posted_from', 'posted_to'].every((name) =>
        columns.includes(name),
      );
    } catch {
      return false;
    }
  }

  /** 连接是否已关闭（调度器用它判断"是不是在退出途中"）。 */
  get isClosed(): boolean {
    return this.closed;
  }

  private stmt(sql: string): Stmt {
    if (this.closed) throw new StoreClosedError();
    let cached = this.statements.get(sql);
    if (!cached) {
      cached = this.db.prepare(sql);
      this.statements.set(sql, cached);
    }
    return cached;
  }

  private rawGet(sql: string, ...params: (string | number | null)[]): Record<string, unknown> | undefined {
    return this.stmt(sql).get(...params) as Record<string, unknown> | undefined;
  }

  private rawAll(sql: string, ...params: (string | number | null)[]): Record<string, unknown>[] {
    return this.stmt(sql).all(...params) as Record<string, unknown>[];
  }

  transaction<T>(fn: () => T): T {
    if (this.closed) throw new StoreClosedError();
    if (this.depth > 0) return fn();
    this.db.exec('BEGIN IMMEDIATE');
    this.depth += 1;
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore rollback errors
      }
      throw error;
    } finally {
      this.depth -= 1;
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.statements.clear();
    this.db.close();
  }

  /* ------------------------------- settings ------------------------------ */

  getSetting(key: string): string | null {
    const row = this.rawGet('SELECT value FROM setting WHERE key = ?', key);
    return row ? str(row.value) : null;
  }

  setSetting(key: string, value: string): void {
    this.stmt(
      'INSERT INTO setting(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    ).run(key, value);
  }

  deleteSetting(key: string): void {
    this.stmt('DELETE FROM setting WHERE key = ?').run(key);
  }

  /* -------------------------------- tracks ------------------------------- */

  upsertTrack(input: {
    platform: Platform;
    platformTrackId: string;
    title: string;
    artist: string;
    album?: string | null;
    durationMs?: number | null;
    coverUrl?: string | null;
    resolvedAt: number;
  }): TrackRecord {
    const existing = this.rawGet(
      'SELECT * FROM track WHERE platform = ? AND platform_track_id = ?',
      input.platform,
      input.platformTrackId,
    );
    if (existing) {
      this.stmt(
        `UPDATE track SET title = ?, artist = ?, album = COALESCE(?, album),
           duration_ms = COALESCE(?, duration_ms), cover_url = COALESCE(?, cover_url) WHERE id = ?`,
      ).run(
        input.title,
        input.artist,
        input.album ?? null,
        input.durationMs ?? null,
        input.coverUrl ?? null,
        num(existing.id),
      );
      const updated = this.rawGet('SELECT * FROM track WHERE id = ?', num(existing.id));
      return updated ? mapTrack(updated) : mapTrack(existing);
    }
    const result = this.stmt(
      `INSERT INTO track(platform, platform_track_id, title, artist, album, duration_ms, cover_url, resolved_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      input.platform,
      input.platformTrackId,
      input.title,
      input.artist,
      input.album ?? null,
      input.durationMs ?? null,
      input.coverUrl ?? null,
      input.resolvedAt,
    );
    const row = this.rawGet('SELECT * FROM track WHERE id = ?', num(result.lastInsertRowid));
    if (!row) throw new Error('track insert failed');
    return mapTrack(row);
  }

  getTrack(id: number): TrackRecord | null {
    const row = this.rawGet('SELECT * FROM track WHERE id = ?', id);
    return row ? mapTrack(row) : null;
  }

  findTrack(platform: Platform, platformTrackId: string): TrackRecord | null {
    const row = this.rawGet(
      'SELECT * FROM track WHERE platform = ? AND platform_track_id = ?',
      platform,
      platformTrackId,
    );
    return row ? mapTrack(row) : null;
  }

  listTracks(limit = 20): TrackRecord[] {
    return this.rawAll('SELECT * FROM track ORDER BY resolved_at DESC LIMIT ?', limit).map(mapTrack);
  }

  /* -------------------------------- aliases ------------------------------ */

  findTrackByAlias(aliasHash: string): { track: TrackRecord; confidence: number } | null {
    const row = this.rawGet(
      `SELECT t.*, a.confidence AS alias_confidence
       FROM track_alias a JOIN track t ON t.id = a.track_id
       WHERE a.alias_hash = ?`,
      aliasHash,
    );
    if (!row) return null;
    return { track: mapTrack(row), confidence: num(row.alias_confidence, 0.9) };
  }

  upsertAlias(aliasHash: string, trackId: number, confidence: number, now: number): void {
    this.stmt(
      `INSERT INTO track_alias(alias_hash, track_id, confidence, hit_count, created_at)
       VALUES (?, ?, ?, 1, ?)
       ON CONFLICT(alias_hash) DO UPDATE SET
         track_id = excluded.track_id,
         confidence = excluded.confidence,
         hit_count = track_alias.hit_count + 1`,
    ).run(aliasHash, trackId, confidence, now);
  }

  touchAlias(aliasHash: string): void {
    this.stmt('UPDATE track_alias SET hit_count = hit_count + 1 WHERE alias_hash = ?').run(aliasHash);
  }

  /* -------------------------------- users -------------------------------- */

  upsertUser(input: {
    platform: Platform;
    platformUserId: string;
    nickname: string;
    avatarUrl?: string | null;
    lastSeenAt: number;
  }): UserRecord {
    const nicknameNorm = normalizeNickname(input.nickname);
    const existing = this.rawGet(
      'SELECT * FROM platform_user WHERE platform = ? AND platform_user_id = ?',
      input.platform,
      input.platformUserId,
    );
    if (existing) {
      this.stmt(
        `UPDATE platform_user SET nickname = ?, nickname_norm = ?,
           avatar_url = COALESCE(?, avatar_url), last_seen_at = ? WHERE id = ?`,
      ).run(input.nickname, nicknameNorm, input.avatarUrl ?? null, input.lastSeenAt, num(existing.id));
      return {
        id: num(existing.id),
        platform: input.platform,
        platformUserId: input.platformUserId,
        nickname: input.nickname,
        nicknameNorm,
        avatarUrl: input.avatarUrl ?? nullableStr(existing.avatar_url),
        lastSeenAt: input.lastSeenAt,
        isSelf: num(existing.is_self) === 1,
      };
    }
    const result = this.stmt(
      `INSERT INTO platform_user(platform, platform_user_id, nickname, nickname_norm, avatar_url, last_seen_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(input.platform, input.platformUserId, input.nickname, nicknameNorm, input.avatarUrl ?? null, input.lastSeenAt);
    return {
      id: num(result.lastInsertRowid),
      platform: input.platform,
      platformUserId: input.platformUserId,
      nickname: input.nickname,
      nicknameNorm,
      avatarUrl: input.avatarUrl ?? null,
      lastSeenAt: input.lastSeenAt,
      isSelf: false,
    };
  }

  getUserByPlatformId(platform: Platform, platformUserId: string): UserRecord | null {
    const row = this.rawGet(
      'SELECT * FROM platform_user WHERE platform = ? AND platform_user_id = ?',
      platform,
      platformUserId,
    );
    return row ? this.mapUser(row) : null;
  }

  getUsersByIds(ids: number[]): Map<number, UserRecord> {
    const map = new Map<number, UserRecord>();
    if (ids.length === 0) return map;
    const placeholders = ids.map(() => '?').join(',');
    for (const row of this.rawAll(`SELECT * FROM platform_user WHERE id IN (${placeholders})`, ...ids)) {
      const user = this.mapUser(row);
      map.set(user.id, user);
    }
    return map;
  }

  private mapUser(row: Record<string, unknown>): UserRecord {
    return {
      id: num(row.id),
      platform: str(row.platform) as Platform,
      platformUserId: str(row.platform_user_id),
      nickname: str(row.nickname),
      nicknameNorm: str(row.nickname_norm),
      avatarUrl: nullableStr(row.avatar_url),
      lastSeenAt: num(row.last_seen_at),
      isSelf: num(row.is_self) === 1,
    };
  }

  /* ------------------------------- comments ------------------------------ */

  insertComment(input: {
    trackId: number;
    platformCommentId: string;
    authorId: number;
    content: string;
    replyTo: string | null;
    likeCount: number;
    postedAt: number | null;
    fetchedAt: number;
    isHot: boolean;
  }): { rowid: number; inserted: boolean } {
    const existing = this.rawGet(
      'SELECT id FROM comment WHERE track_id = ? AND platform_comment_id = ?',
      input.trackId,
      input.platformCommentId,
    );
    if (existing) {
      this.stmt(
        `UPDATE comment SET like_count = ?, is_hot = MAX(is_hot, ?), content = ?, reply_to = ?,
           fetched_at = ? WHERE id = ?`,
      ).run(
        input.likeCount,
        input.isHot ? 1 : 0,
        input.content,
        input.replyTo,
        input.fetchedAt,
        num(existing.id),
      );
      return { rowid: num(existing.id), inserted: false };
    }
    const result = this.stmt(
      `INSERT INTO comment(track_id, platform_comment_id, author_id, content, reply_to,
         like_count, posted_at, fetched_at, is_hot, is_deleted)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
    ).run(
      input.trackId,
      input.platformCommentId,
      input.authorId,
      input.content,
      input.replyTo,
      input.likeCount,
      input.postedAt,
      input.fetchedAt,
      input.isHot ? 1 : 0,
    );
    return { rowid: num(result.lastInsertRowid), inserted: true };
  }

  countComments(trackId: number): number {
    const row = this.rawGet('SELECT COUNT(*) AS n FROM comment WHERE track_id = ?', trackId);
    return row ? num(row.n) : 0;
  }

  /** 批量检查评论 ID 是否已在本曲目库中，用于全量抓取时精确补缺。 */
  getCommentIds(trackId: number, platformCommentIds: string[]): Set<string> {
    if (platformCommentIds.length === 0) return new Set();
    const placeholders = platformCommentIds.map(() => '?').join(',');
    const rows = this.rawAll(
      `SELECT platform_comment_id FROM comment
       WHERE track_id = ? AND platform_comment_id IN (${placeholders})`,
      trackId,
      ...platformCommentIds,
    );
    return new Set(rows.map((row) => str(row.platform_comment_id)));
  }

  getCommentsByRowids(rowids: number[]): StoredComment[] {
    if (rowids.length === 0) return [];
    const placeholders = rowids.map(() => '?').join(',');
    return this.rawAll(
      `SELECT c.id, c.platform_comment_id, c.content, c.reply_to, c.like_count, c.posted_at, c.is_hot,
              u.id AS author_pk, u.platform_user_id, u.nickname, u.avatar_url
       FROM comment c LEFT JOIN platform_user u ON u.id = c.author_id
       WHERE c.id IN (${placeholders})`,
      ...rowids,
    ).map((row) => ({
      id: num(row.id),
      platformCommentId: str(row.platform_comment_id),
      content: str(row.content),
      replyTo: nullableStr(row.reply_to),
      likeCount: num(row.like_count),
      postedAt: row.posted_at == null ? null : num(row.posted_at),
      isHot: num(row.is_hot) === 1,
      authorPk: row.author_pk == null ? null : num(row.author_pk),
      platformUserId: str(row.platform_user_id),
      nickname: str(row.nickname),
      avatarUrl: nullableStr(row.avatar_url),
    }));
  }

  /**
   * 本地索引里点赞最高的评论，用于「精彩评论」聚合：
   * 平台策展热评只有 15 条上下，剩下的从已索引评论按点赞排序补齐。
   */
  getTopLikedComments(trackId: number, limit = 500, offset = 0): StoredComment[] {
    const safeLimit = Math.max(1, Math.min(1000, Math.floor(limit)));
    const safeOffset = Math.max(0, Math.floor(offset));
    return this.rawAll(
      `SELECT c.id, c.platform_comment_id, c.content, c.reply_to, c.like_count, c.posted_at, c.is_hot,
              u.id AS author_pk, u.platform_user_id, u.nickname, u.avatar_url
       FROM comment c LEFT JOIN platform_user u ON u.id = c.author_id
       WHERE c.track_id = ? AND c.is_deleted = 0
       ORDER BY c.like_count DESC, c.posted_at DESC
       LIMIT ? OFFSET ?`,
      trackId,
      safeLimit,
      safeOffset,
    ).map((row) => ({
      id: num(row.id),
      platformCommentId: str(row.platform_comment_id),
      content: str(row.content),
      replyTo: nullableStr(row.reply_to),
      likeCount: num(row.like_count),
      postedAt: row.posted_at == null ? null : num(row.posted_at),
      isHot: num(row.is_hot) === 1,
      authorPk: row.author_pk == null ? null : num(row.author_pk),
      platformUserId: str(row.platform_user_id),
      nickname: str(row.nickname),
      avatarUrl: nullableStr(row.avatar_url),
    }));
  }

  loadIndexRows(): IndexRow[] {
    return this.rawAll(
      `SELECT c.id AS rowid, c.track_id, c.author_id, u.nickname_norm, u.nickname,
              u.platform_user_id, c.is_hot, c.posted_at
       FROM comment c JOIN platform_user u ON u.id = c.author_id`,
    ).map((row) => ({
      rowid: num(row.rowid),
      trackId: num(row.track_id),
      authorId: num(row.author_id),
      nicknameNorm: str(row.nickname_norm),
      nickname: str(row.nickname),
      platformUserId: str(row.platform_user_id),
      isHot: num(row.is_hot) === 1,
      userId: num(row.author_id),
      postedAt: row.posted_at == null ? null : num(row.posted_at),
    }));
  }

  findRefsByNickname(trackId: number, nicknameNorm: string): { rowid: number; authorId: number; isHot: boolean }[] {
    return this.rawAll(
      `SELECT c.id AS rowid, c.author_id, c.is_hot
       FROM comment c JOIN platform_user u ON u.id = c.author_id
       WHERE c.track_id = ? AND u.nickname_norm = ?`,
      trackId,
      nicknameNorm,
    ).map((row) => ({ rowid: num(row.rowid), authorId: num(row.author_id), isHot: num(row.is_hot) === 1 }));
  }

  /* ----------------------------- track progress --------------------------- */

  getProgress(trackId: number): TrackProgressRecord | null {
    const row = this.rawGet('SELECT * FROM track_progress WHERE track_id = ?', trackId);
    return row ? mapProgress(row) : null;
  }

  /** 没有进度行时补一行默认值（首次抓取）。 */
  ensureProgress(trackId: number): TrackProgressRecord {
    const existing = this.getProgress(trackId);
    if (existing) return existing;
    const now = Date.now();
    this.stmt(
      `INSERT INTO track_progress(track_id, newest_before, newest_end, oldest_offset, oldest_end,
         platform_total, closed, posted_from, posted_to, last_fetch_at, updated_at)
       VALUES (?, NULL, 0, NULL, 0, NULL, 0, NULL, NULL, NULL, ?)
       ON CONFLICT(track_id) DO NOTHING`,
    ).run(trackId, now);
    return (
      this.getProgress(trackId) ?? {
        trackId,
        newestBefore: null,
        newestEnd: false,
        oldestOffset: null,
        oldestEnd: false,
        platformTotal: null,
        closed: false,
        postedFrom: null,
        postedTo: null,
        lastFetchAt: null,
        updatedAt: now,
      }
    );
  }

  /**
   * 某页写成功后推进游标。
   * 调用方保证与评论写入在同一个事务里（IndexWriter.writePage）。
   */
  advanceProgress(input: ProgressAdvance): void {
    const next: TrackProgressRecord = this.getProgress(input.trackId) ?? {
      trackId: input.trackId,
      newestBefore: null,
      newestEnd: false,
      oldestOffset: null,
      oldestEnd: false,
      platformTotal: null,
      closed: false,
      postedFrom: null,
      postedTo: null,
      lastFetchAt: null,
      updatedAt: input.at,
    };
    if (input.direction === 'newest') {
      if (input.before !== undefined) next.newestBefore = input.before;
      if (input.feedEnd !== undefined) next.newestEnd = input.feedEnd;
    } else {
      if (input.offset !== undefined) next.oldestOffset = input.offset;
      if (input.feedEnd !== undefined) next.oldestEnd = input.feedEnd;
    }
    if (input.total != null) next.platformTotal = input.total;
    if (input.closed) next.closed = true;
    next.lastFetchAt = input.at;
    next.updatedAt = input.at;
    this.writeProgress(next);
  }

  private writeProgress(p: TrackProgressRecord): void {
    this.stmt(
      `INSERT INTO track_progress(track_id, newest_before, newest_end, oldest_offset, oldest_end,
         platform_total, closed, posted_from, posted_to, last_fetch_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(track_id) DO UPDATE SET
         newest_before = excluded.newest_before,
         newest_end = excluded.newest_end,
         oldest_offset = excluded.oldest_offset,
         oldest_end = excluded.oldest_end,
         platform_total = excluded.platform_total,
         closed = excluded.closed,
         posted_from = excluded.posted_from,
         posted_to = excluded.posted_to,
         last_fetch_at = excluded.last_fetch_at,
         updated_at = excluded.updated_at`,
    ).run(
      p.trackId,
      p.newestBefore,
      p.newestEnd ? 1 : 0,
      p.oldestOffset,
      p.oldestEnd ? 1 : 0,
      p.platformTotal,
      p.closed ? 1 : 0,
      p.postedFrom,
      p.postedTo,
      p.lastFetchAt,
      p.updatedAt,
    );
  }

  /**
   * 重算某首歌「已入库评论」的发布时间范围并写回快照。
   *
   * 展示值的唯一来源：UI 只读 track_progress.posted_from/posted_to，
   * 所以只有这里改它——动作终态、手动刷新结束、启动恢复、prune 之后。
   * 走 idx_comment_track(track_id, posted_at DESC)，单次查询是微秒级。
   */
  refreshPostedRange(trackId: number): void {
    const row = this.rawGet(
      'SELECT MIN(posted_at) AS from_at, MAX(posted_at) AS to_at FROM comment WHERE track_id = ?',
      trackId,
    );
    this.stmt('UPDATE track_progress SET posted_from = ?, posted_to = ? WHERE track_id = ?').run(
      row?.from_at == null ? null : num(row.from_at),
      row?.to_at == null ? null : num(row.to_at),
      trackId,
    );
  }

  /** 清除某首歌的进度（「清除评论」时用）。 */
  clearProgress(trackId: number): void {
    this.stmt('DELETE FROM track_progress WHERE track_id = ?').run(trackId);
  }

  /* ------------------------------ maintenance ---------------------------- */

  resetDemoData(): void {
    this.transaction(() => {
      this.db.exec(
        "DELETE FROM comment; DELETE FROM platform_user; DELETE FROM track_progress; DELETE FROM track_alias; DELETE FROM track; DELETE FROM watch_target; DELETE FROM setting WHERE key LIKE 'lock.%' OR key LIKE 'scan.cooldown.%';",
      );
    });
  }

  cleanup(options: { commentTtlDays: number; nicknameTtlDays: number }, now = Date.now()): void {
    if (options.commentTtlDays > 0) {
      const cutoff = now - options.commentTtlDays * 86_400_000;
      // 先记下会被删到评论的曲目，删完后逐个重算时间范围（快照不能比数据旧）。
      const affected = this.rawAll(
        'SELECT DISTINCT track_id FROM comment WHERE fetched_at < ?',
        cutoff,
      ).map((row) => num(row.track_id));
      this.stmt('DELETE FROM comment WHERE fetched_at < ?').run(cutoff);
      for (const trackId of affected) this.refreshPostedRange(trackId);
    }
    if (options.nicknameTtlDays > 0) {
      const cutoff = now - options.nicknameTtlDays * 86_400_000;
      this.stmt(
        "UPDATE platform_user SET nickname = '已过期用户', nickname_norm = '已过期用户', avatar_url = NULL WHERE last_seen_at < ?",
      ).run(cutoff);
    }
  }

  vacuum(): void {
    this.db.exec('VACUUM');
  }

  get dbFile(): string {
    return this.filePath;
  }
}
