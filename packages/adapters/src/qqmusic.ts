import type { TrackCandidate } from '@earside/protocol';
import {
  asArray,
  asBoolean,
  asNumber,
  asRecord,
  asString,
  looksLikeHtml,
  toMillis,
} from './parse-utils.js';
import {
  AdapterError,
  type CommentAdapter,
  type CommentPage,
  type FetchCommentsOptions,
  type PageTransport,
  type PlatformComment,
} from './types.js';

function mapQQComment(raw: unknown, isHot: boolean): PlatformComment | null {
  const item = asRecord(raw);
  if (!item) return null;
  const user = asRecord(item.user);
  const id = asString(item.commentid ?? item.commentId ?? item.id, '');
  if (!id) return null;
  const replied = asRecord(asArray(item.repliedcomments)[0]);
  const replyContent = replied
    ? asString(replied.rootcommentcontent ?? replied.content, '')
    : '';
  const replyUser = replied ? asRecord(replied.user) : null;
  const content =
    asString(item.rootcommentcontent, '') ||
    asString(item.content, '') ||
    asString(item.comment, '');
  return {
    platformCommentId: id,
    platformUserId: asString(user?.uin ?? user?.encrypt_uin ?? item.uin, ''),
    nickname: asString(user?.nick ?? user?.nickname ?? item.nick, '匿名用户'),
    avatarUrl: asString(user?.avatarurl ?? user?.avatarUrl, '') || null,
    content,
    replyTo: replyContent
      ? `回复 @${asString(replyUser?.nick, '某人')}：${replyContent}`
      : null,
    likeCount: asNumber(item.praisenum ?? item.likes ?? item.like_count, 0),
    postedAt: toMillis(item.time ?? item.pubtime),
    isHot,
  };
}

export interface ParsedQQComments {
  comments: PlatformComment[];
  total: number | null;
  hasMore: boolean;
}

export function parseQQComments(payload: unknown): ParsedQQComments {
  const root = asRecord(payload);
  if (!root) throw new AdapterError('ADAPTER_DEGRADED', 'QQ 音乐评论响应不是对象');
  const code = asNumber(root.code, 0);
  if (code === 401 || code === 1000) {
    throw new AdapterError('AUTH_REQUIRED', 'QQ 音乐要求登录，请在内嵌窗口完成登录');
  }
  if (code === 429) {
    throw new AdapterError('RATE_LIMITED', 'QQ 音乐请求过于频繁', 30 * 60_000);
  }
  const data = asRecord(root.comment) ?? asRecord(root.data) ?? root;
  const list = asArray(data.commentlist ?? data.comments ?? data.list);
  const comments = list
    .map((item) => mapQQComment(item, false))
    .filter((item): item is PlatformComment => item !== null);
  const totalRaw = data.total ?? data.commenttotal;
  return {
    comments,
    total: totalRaw == null ? null : asNumber(totalRaw, 0),
    hasMore: asBoolean(data.hasmore) || asBoolean(data.hasMore),
  };
}

export function parseQQSearch(payload: unknown): TrackCandidate[] {
  const root = asRecord(payload);
  const data = asRecord(root?.data);
  const list = asArray(asRecord(data?.song)?.list);
  return list
    .map((raw): TrackCandidate | null => {
      const song = asRecord(raw);
      if (!song) return null;
      const mid = asString(song.mid ?? song.songmid, '');
      if (!mid) return null;
      const singers = asArray(song.singer)
        .map((singer) => asString(asRecord(singer)?.name, ''))
        .filter(Boolean);
      return {
        platform: 'qqmusic' as const,
        platformTrackId: mid,
        title: asString(song.name ?? song.songname, ''),
        artist: singers.join(' / '),
        album: asString(asRecord(song.album)?.name, '') || null,
        durationMs: asNumber(song.interval, 0) ? asNumber(song.interval, 0) * 1000 : null,
        score: 0.9,
      };
    })
    .filter((item): item is TrackCandidate => item !== null);
}

export class QQMusicAdapter implements CommentAdapter {
  readonly platform = 'qqmusic' as const;
  readonly pageSize = 50;
  private readonly transport: PageTransport;

  constructor(transport: PageTransport) {
    this.transport = transport;
  }

  private async get(url: string, signal?: AbortSignal): Promise<unknown> {
    try {
      return await this.transport(url, { signal });
    } catch (error) {
      if (error instanceof AdapterError) throw error;
      if (looksLikeHtml(error)) {
        throw new AdapterError('CAPTCHA', '触发安全验证，请手动完成');
      }
      throw new AdapterError('ADAPTER_DEGRADED', `QQ 音乐请求失败：${String(error)}`);
    }
  }

  async fetchComments(options: FetchCommentsOptions): Promise<CommentPage> {
    const { platformTrackId, mode, page, pageSize, signal } = options;
    const pageNo = mode === 'hot' ? 0 : page - 1;
    const url =
      'https://c.y.qq.com/base/fcgi-bin/fcg_global_comment_h5.fcg' +
      `?songmid=${encodeURIComponent(platformTrackId)}&cid=205360772&reqtype=2&biztype=1` +
      `&topid=${encodeURIComponent(platformTrackId)}&cmd=6&pagenum=${pageNo}&pagesize=${Math.min(50, pageSize)}`;
    const parsed = parseQQComments(await this.get(url, signal));
    return {
      comments: parsed.comments,
      total: parsed.total,
      hasMore: mode === 'hot' ? false : parsed.hasMore,
      nextPage: mode === 'hot' || !parsed.hasMore ? null : page + 1,
      commentsClosed: parsed.total === 0 && parsed.comments.length === 0,
    };
  }

  async searchTracks(query: string, signal?: AbortSignal): Promise<TrackCandidate[]> {
    const url =
      'https://c.y.qq.com/soso/fcgi-bin/client_search_cp?format=json&n=5&w=' +
      encodeURIComponent(query);
    return parseQQSearch(await this.get(url, signal));
  }

  trackUrl(platformTrackId: string): string {
    return `https://y.qq.com/n/ryqq/songDetail/${encodeURIComponent(platformTrackId)}`;
  }
}

export class UnavailableQQMusicAdapter implements CommentAdapter {
  readonly platform = 'qqmusic' as const;
  readonly pageSize = 50;

  async fetchComments(): Promise<CommentPage> {
    throw new AdapterError(
      'AUTH_REQUIRED',
      'QQ 音乐适配器需要已登录的页面上下文（浏览器扩展或内嵌 WebView）；P0 阶段未启用直连。',
    );
  }

  async searchTracks(): Promise<TrackCandidate[]> {
    throw new AdapterError('AUTH_REQUIRED', 'QQ 音乐搜索需要页面上下文');
  }

  trackUrl(platformTrackId: string): string {
    return `https://y.qq.com/n/ryqq/songDetail/${encodeURIComponent(platformTrackId)}`;
  }
}
