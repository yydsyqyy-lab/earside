import type { ErrorCode, Platform, TrackCandidate } from '@earside/protocol';

export interface PlatformComment {
  platformCommentId: string;
  platformUserId: string;
  nickname: string;
  avatarUrl: string | null;
  content: string;
  replyTo: string | null;
  likeCount: number;
  postedAt: number;
  isHot: boolean;
}

export interface CommentPage {
  comments: PlatformComment[];
  total: number | null;
  hasMore: boolean;
  nextPage: number | null;
  commentsClosed: boolean;
  /** 本次实际使用的 offset（oldest 方向用它定位续跑位置）。 */
  offset?: number;
  /** 下一页的时间游标（本页最旧一条的 time），newest 方向续翻用。 */
  nextBeforeTime?: number | null;
}

export interface FetchCommentsOptions {
  platformTrackId: string;
  /** latest 模式从 1 开始；hot 模式忽略。 */
  page: number;
  pageSize: number;
  mode: 'hot' | 'latest';
  /**
   * 抓取方向（只影响索引抓取，浏览/热评不传，默认 newest）：
   * - newest：用 beforeTime 时间游标往回翻；
   * - oldest：从最旧的评论开始，offset = max(0, total - page × pageSize)。
   */
  direction?: 'newest' | 'oldest';
  /** 时间游标：只返回早于该毫秒时间戳的评论；0/undefined = 从最新开始。 */
  beforeTime?: number;
  /**
   * oldest 方向的显式绝对 offset（调度器续跑用）。
   * 传了就优先用它，不再用 page 反推；浏览接口仍走 page。
   */
  offset?: number;
  /** 已知的平台总数；oldest 方向没有它时由适配器自己取一次。 */
  totalHint?: number | null;
  signal?: AbortSignal;
}

export interface CommentAdapter {
  readonly platform: Platform;
  readonly pageSize: number;
  fetchComments(options: FetchCommentsOptions): Promise<CommentPage>;
  searchTracks(query: string, signal?: AbortSignal): Promise<TrackCandidate[]>;
  /** 手动指定 songId 时，用平台详情补全歌名/歌手/专辑/时长。 */
  lookupTrack?(platformTrackId: string, signal?: AbortSignal): Promise<TrackCandidate | null>;
  /** 评论总数（同名同歌手去重用）；不实现则跳过计数。 */
  commentTotal?(platformTrackId: string, signal?: AbortSignal): Promise<number | null>;
  trackUrl(platformTrackId: string): string;
}

/** 页面上下文提供的 fetch（浏览器扩展 / Tauri WebView 注入）。核心进程不直接持有 Cookie。 */
export type PageTransport = (url: string, init?: { signal?: AbortSignal }) => Promise<unknown>;

export class AdapterError extends Error {
  readonly code: ErrorCode;
  readonly retryAfterMs: number | null;

  constructor(code: ErrorCode, message: string, retryAfterMs: number | null = null) {
    super(message);
    this.name = 'AdapterError';
    this.code = code;
    this.retryAfterMs = retryAfterMs;
  }
}

export function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === 'AbortError') ||
    (typeof error === 'object' && error !== null && (error as { name?: string }).name === 'AbortError')
  );
}
