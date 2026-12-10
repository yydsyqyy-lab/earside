/**
 * schema 版本闸门：版本不符时直接清库重建（本项目不做迁移）。
 * 3 = v1.5 增加 track_progress.posted_from/posted_to；2 的库缺这两列，必须重建。
 */
export const SCHEMA_VERSION = 3;

export const PRAGMAS = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA synchronous = NORMAL;
PRAGMA busy_timeout = 3000;
-- 临时表/排序/FTS 合并全部放内存。
-- 否则 SQLite 会在系统临时目录建临时文件，遇到受限账户（如低完整性级别、
-- 沙箱、只读 %TEMP%）时会报 "unable to open database file"，表现为写库失败。
PRAGMA temp_store = MEMORY;
`;

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS track (
  id                 INTEGER PRIMARY KEY,
  platform           TEXT    NOT NULL,
  platform_track_id  TEXT    NOT NULL,
  title              TEXT    NOT NULL,
  artist             TEXT,
  album              TEXT,
  duration_ms        INTEGER,
  cover_url          TEXT,
  resolved_at        INTEGER NOT NULL,
  UNIQUE (platform, platform_track_id)
);

CREATE TABLE IF NOT EXISTS track_alias (
  alias_hash  TEXT PRIMARY KEY,
  track_id    INTEGER NOT NULL REFERENCES track(id) ON DELETE CASCADE,
  confidence  REAL    NOT NULL,
  hit_count   INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS platform_user (
  id                 INTEGER PRIMARY KEY,
  platform           TEXT    NOT NULL,
  platform_user_id   TEXT    NOT NULL,
  nickname           TEXT    NOT NULL,
  nickname_norm      TEXT    NOT NULL,
  avatar_url         TEXT,
  last_seen_at       INTEGER NOT NULL,
  is_self            INTEGER NOT NULL DEFAULT 0,
  UNIQUE (platform, platform_user_id)
);
CREATE INDEX IF NOT EXISTS idx_user_norm ON platform_user(platform, nickname_norm);

CREATE TABLE IF NOT EXISTS comment (
  id                  INTEGER PRIMARY KEY,
  track_id            INTEGER NOT NULL REFERENCES track(id) ON DELETE CASCADE,
  platform_comment_id TEXT    NOT NULL,
  author_id           INTEGER REFERENCES platform_user(id),
  content             TEXT    NOT NULL,
  reply_to            TEXT,
  like_count          INTEGER DEFAULT 0,
  posted_at           INTEGER,
  fetched_at          INTEGER NOT NULL,
  is_hot              INTEGER DEFAULT 0,
  is_deleted          INTEGER DEFAULT 0,
  UNIQUE (track_id, platform_comment_id)
);
CREATE INDEX IF NOT EXISTS idx_comment_author ON comment(author_id, posted_at DESC);
CREATE INDEX IF NOT EXISTS idx_comment_track  ON comment(track_id, posted_at DESC);

-- 抓取进度：一首歌一行，两个方向各一个游标。
-- 这里只存"下一次请求要用的值"和"是否到头"，不再存任务/预算/状态。
-- posted_from / posted_to 是「已入库评论发布时间范围」的物化快照：
-- 动作终态/刷新结束时由 comment 表的 MIN/MAX(posted_at) 重算，UI 直接读。
CREATE TABLE IF NOT EXISTS track_progress (
  track_id       INTEGER PRIMARY KEY REFERENCES track(id) ON DELETE CASCADE,
  newest_before  INTEGER,
  newest_end     INTEGER NOT NULL DEFAULT 0,
  oldest_offset  INTEGER,
  oldest_end     INTEGER NOT NULL DEFAULT 0,
  platform_total INTEGER,
  closed         INTEGER NOT NULL DEFAULT 0,
  posted_from    INTEGER,
  posted_to      INTEGER,
  last_fetch_at  INTEGER,
  updated_at     INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS watch_target (
  id          INTEGER PRIMARY KEY,
  track_id    INTEGER NOT NULL REFERENCES track(id) ON DELETE CASCADE,
  note        TEXT,
  created_at  INTEGER NOT NULL,
  UNIQUE (track_id)
);

CREATE TABLE IF NOT EXISTS setting (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

export const FTS_SCHEMA = `
CREATE VIRTUAL TABLE IF NOT EXISTS comment_fts USING fts5(
  content, content='comment', content_rowid='id', tokenize='trigram'
);
`;

export const FTS_FALLBACK_SCHEMA = `
CREATE VIRTUAL TABLE IF NOT EXISTS comment_fts USING fts5(
  content, content='comment', content_rowid='id', tokenize='unicode61'
);
`;

export const FTS_TRIGGERS = `
CREATE TRIGGER IF NOT EXISTS comment_fts_ai AFTER INSERT ON comment BEGIN
  INSERT INTO comment_fts(rowid, content) VALUES (new.id, new.content);
END;
CREATE TRIGGER IF NOT EXISTS comment_fts_ad AFTER DELETE ON comment BEGIN
  INSERT INTO comment_fts(comment_fts, rowid, content) VALUES ('delete', old.id, old.content);
END;
CREATE TRIGGER IF NOT EXISTS comment_fts_au AFTER UPDATE OF content ON comment BEGIN
  INSERT INTO comment_fts(comment_fts, rowid, content) VALUES ('delete', old.id, old.content);
  INSERT INTO comment_fts(rowid, content) VALUES (new.id, new.content);
END;
`;
