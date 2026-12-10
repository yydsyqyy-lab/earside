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
import { isNeteaseSuccessCode, neteaseError } from './netease_errors.js';

export interface ParsedComments {
  comments: PlatformComment[];
  total: number | null;
  hasMore: boolean;
  hotComments: PlatformComment[];
  /** 最新评论页（不含热评），用于“最新优先”的索引与全部评论浏览。 */
  latestComments: PlatformComment[];
}

/** 所有网易云解析入口共用同一套 code 校验。 */
function assertNeteaseSuccess(root: Record<string, unknown>, action: string): void {
  const code = asNumber(root.code, 200);
  if (!isNeteaseSuccessCode(code)) throw neteaseError(code, action);
}

function mapNeteaseComment(raw: unknown, isHot: boolean): PlatformComment | null {
  const item = asRecord(raw);
  if (!item) return null;
  const user = asRecord(item.user);
  const id = asString(item.commentId ?? item.commentid, '');
  if (!id) return null;
  const replied = asRecord(asArray(item.beReplied)[0]);
  const replyContent = replied ? asString(replied.content, '') : '';
  const replyUser = replied ? asRecord(replied.user) : null;
  const replyNickname = replyUser ? asString(replyUser.nickname, '') : '';
  return {
    platformCommentId: id,
    platformUserId: asString(user?.userId ?? item.userId, ''),
    nickname: asString(user?.nickname ?? item.nickname, '匿名用户'),
    avatarUrl: asString(user?.avatarUrl ?? item.avatarUrl, '') || null,
    content: asString(item.content, ''),
    replyTo: replyContent ? `回复 @${replyNickname || '某人'}：${replyContent}` : null,
    likeCount: asNumber(item.likedCount ?? item.likeCount, 0),
    postedAt: toMillis(item.time ?? item.createTime),
    isHot,
  };
}

/** 纯解析函数：契约测试直接喂 fixtures，不发起网络请求。 */
export function parseNeteaseComments(payload: unknown): ParsedComments {
  const root = asRecord(payload);
  if (!root) {
    throw new AdapterError('ADAPTER_DEGRADED', '网易云评论响应不是对象');
  }
  const code = asNumber(root.code, 200);
  if (!isNeteaseSuccessCode(code)) throw neteaseError(code, '评论');

  const data = asRecord(root.data) ?? root;
  const hotComments = asArray(data.hotComments)
    .map((item) => mapNeteaseComment(item, true))
    .filter((item): item is PlatformComment => item !== null);
  const latest = asArray(data.comments)
    .map((item) => mapNeteaseComment(item, false))
    .filter((item): item is PlatformComment => item !== null);

  const seen = new Set<string>();
  const comments: PlatformComment[] = [];
  for (const comment of [...hotComments, ...latest]) {
    if (seen.has(comment.platformCommentId)) continue;
    seen.add(comment.platformCommentId);
    comments.push(comment);
  }

  const totalRaw = data.total ?? data.totalCount;
  return {
    comments,
    total: totalRaw == null ? null : asNumber(totalRaw, 0),
    hasMore: asBoolean(data.more) || asBoolean(data.hasMore),
    hotComments,
    latestComments: latest,
  };
}

/** 网易云封面外链：统一升 https，避免 https 页面混合内容。 */
function neteaseCoverUrl(album: Record<string, unknown> | null): string | null {
  const raw = asString(album?.picUrl, '');
  if (!raw) return null;
  return raw.replace(/^http:\/\//i, 'https://');
}

export function parseNeteaseSearch(payload: unknown): TrackCandidate[] {
  const root = asRecord(payload);
  if (root) assertNeteaseSuccess(root, '搜索');
  // 部分网络出口下，旧版搜索端点会返回 code=200、abroad=true 且 result 为十六进制密文；
  // 必须显式抛出接口降级错误，避免被上层静默当成「无结果 / 已下架」。
  if (typeof root?.result === 'string' || typeof root?.data === 'string') {
    throw new AdapterError('ADAPTER_DEGRADED', '网易云搜索返回了加密响应，当前接口不可用');
  }
  const result = asRecord(root?.result) ?? asRecord(root?.data);
  const songs = asArray(result?.songs);
  return songs
    .map((raw): TrackCandidate | null => {
      const song = asRecord(raw);
      if (!song) return null;
      const artists = asArray(song.artists ?? song.ar)
        .map((artist) => asString(asRecord(artist)?.name, ''))
        .filter(Boolean);
      const album = asRecord(song.album ?? song.al);
      const id = asString(song.id, '');
      if (!id) return null;
      return {
        platform: 'netease' as const,
        platformTrackId: id,
        title: asString(song.name, ''),
        artist: artists.join(' / '),
        album: album ? asString(album.name, '') || null : null,
        durationMs: asNumber(song.duration ?? song.dt, 0) || null,
        coverUrl: neteaseCoverUrl(album),
        score: 0.9,
      };
    })
    .filter((item): item is TrackCandidate => item !== null);
}

/** 解析 /api/v1/song/detail 或 /api/song/detail 的返回，用来回显手动 songId 的歌曲信息。 */
export function parseNeteaseTrackDetail(payload: unknown): TrackCandidate | null {
  const root = asRecord(payload);
  if (root) assertNeteaseSuccess(root, '歌曲详情');
  const songs = asArray(root?.songs ?? asRecord(root?.data)?.songs);
  const song = asRecord(songs[0]);
  if (!song) return null;
  const id = asString(song.id, '');
  if (!id) return null;
  const artists = asArray(song.ar ?? song.artists)
    .map((artist) => asString(asRecord(artist)?.name, ''))
    .filter(Boolean);
  const album = asRecord(song.al ?? song.album);
  return {
    platform: 'netease',
    platformTrackId: id,
    title: asString(song.name, ''),
    artist: artists.join(' / '),
    album: album ? asString(album.name, '') || null : null,
    durationMs: asNumber(song.dt ?? song.duration, 0) || null,
    coverUrl: neteaseCoverUrl(album),
    score: 1,
  };
}

export class NeteaseAdapter implements CommentAdapter {
  readonly platform = 'netease' as const;
  readonly pageSize = 100;
  private readonly transport: PageTransport;
  /** 「最早优先」要先知道 total，这里按曲目缓存一小会儿，避免每页都多打一次。 */
  private readonly totalCache = new Map<string, { total: number; at: number }>();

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
      throw new AdapterError('ADAPTER_DEGRADED', `网易云请求失败：${String(error)}`);
    }
  }

  private commentsUrl(
    platformTrackId: string,
    offset: number,
    limit: number,
    beforeTime?: number,
  ): string {
    const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
    // beforeTime 只往回：返回早于该毫秒时间戳的评论。传 0/不传表示不限制。
    if (beforeTime != null && beforeTime > 0) params.set('beforeTime', String(beforeTime));
    return (
      `https://music.163.com/api/v1/resource/comments/R_SO_4_${encodeURIComponent(platformTrackId)}` +
      `?${params.toString()}`
    );
  }

  /** 只取一次 total：请求 1 条评论，读响应里的总数（「最早优先」需要它算尾部 offset）。 */
  private async readTotal(platformTrackId: string, signal?: AbortSignal): Promise<number | null> {
    const cached = this.totalCache.get(platformTrackId);
    if (cached && Date.now() - cached.at < 60_000) return cached.total;
    const parsed = parseNeteaseComments(
      await this.get(this.commentsUrl(platformTrackId, 0, 1), signal),
    );
    if (parsed.total == null) return null;
    this.totalCache.set(platformTrackId, { total: parsed.total, at: Date.now() });
    return parsed.total;
  }

  /** 只读评论总数：同名同歌手去重时用，复用 readTotal 的 60s 缓存。 */
  async commentTotal(platformTrackId: string, signal?: AbortSignal): Promise<number | null> {
    return this.readTotal(platformTrackId, signal);
  }

  async fetchComments(options: FetchCommentsOptions): Promise<CommentPage> {
    const {
      platformTrackId,
      mode,
      page,
      pageSize,
      direction = 'newest',
      beforeTime,
      offset: explicitOffset,
      totalHint,
      signal,
    } = options;
    const limit = Math.min(100, pageSize);
    // newest 方向用时间游标（beforeTime）翻页；没有游标时退回 offset 分页。
    const cursorMode = direction !== 'oldest' && beforeTime != null && beforeTime > 0;

    // 热评：固定取 offset 0，和抓取方向无关。
    if (mode === 'hot') {
      const parsed = parseNeteaseComments(
        await this.get(this.commentsUrl(platformTrackId, 0, limit), signal),
      );
      const comments = parsed.hotComments.length > 0 ? parsed.hotComments : parsed.comments;
      return {
        comments,
        total: parsed.total,
        hasMore: false,
        nextPage: null,
        commentsClosed: parsed.total === 0 && comments.length === 0,
        offset: 0,
      };
    }

    // 最新：游标模式固定 offset=0，靠 beforeTime 往回；没有游标时用 offset 递增。
    // 最早：offset 从 total - pageSize 往前退，翻到 0 就说明覆盖到评论区的起点。
    let total = totalHint ?? null;
    let offset = cursorMode ? 0 : (page - 1) * pageSize;
    if (direction === 'oldest') {
      if (explicitOffset != null) {
        // 调度器续跑：直接用落库的"下次请求 offset"，不再按页号反推。
        offset = Math.max(0, explicitOffset);
      } else {
        if (total == null) total = await this.readTotal(platformTrackId, signal);
        offset = total == null ? 0 : Math.max(0, total - page * pageSize);
      }
    }

    let parsed = parseNeteaseComments(
      await this.get(
        this.commentsUrl(platformTrackId, offset, limit, cursorMode ? beforeTime : 0),
        signal,
      ),
    );
    total = parsed.total ?? total;
    let comments = parsed.latestComments.length > 0 ? parsed.latestComments : parsed.comments;

    // 旧评论所在的 offset 偶尔是「空洞」（平台不返回这一段）：往前退一页再试，最多 3 次。
    let attempts = 0;
    while (direction === 'oldest' && comments.length === 0 && offset > 0 && attempts < 3) {
      attempts += 1;
      offset = Math.max(0, offset - pageSize);
      parsed = parseNeteaseComments(
        await this.get(this.commentsUrl(platformTrackId, offset, limit), signal),
      );
      total = parsed.total ?? total;
      comments = parsed.latestComments.length > 0 ? parsed.latestComments : parsed.comments;
    }

    const hasMore =
      direction === 'oldest'
        ? offset > 0
        : cursorMode
          ? parsed.hasMore || comments.length > 0
          : parsed.hasMore || (total != null && page * pageSize < total);

    // 本页最旧一条的时间，作为下一页的 beforeTime。
    const oldest = comments.length > 0 ? comments[comments.length - 1].postedAt || null : null;

    return {
      comments,
      total,
      hasMore,
      nextPage: hasMore ? page + 1 : null,
      commentsClosed: total === 0 && comments.length === 0,
      offset,
      nextBeforeTime: oldest,
    };
  }

  /**
   * 按关键词搜索单曲。
   *
   * 主用云搜索接口（cloudsearch/pc），parseNeteaseSearch 已兼容其 ar/al/dt 字段；
   * 仅当主接口发生降级（ADAPTER_DEGRADED）时回退旧版 search/get/web，
   * 遇到频控、鉴权、验证码或请求取消时直接抛出，避免重复打接口加重风控。
   */
  async searchTracks(query: string, signal?: AbortSignal): Promise<TrackCandidate[]> {
    const encoded = encodeURIComponent(query);
    const primaryUrl = `https://music.163.com/api/cloudsearch/pc?s=${encoded}&type=1&limit=30`;
    const fallbackUrl = `https://music.163.com/api/search/get/web?s=${encoded}&type=1&limit=30`;

    try {
      return parseNeteaseSearch(await this.get(primaryUrl, signal));
    } catch (primaryError) {
      if (
        signal?.aborted ||
        !(primaryError instanceof AdapterError) ||
        primaryError.code !== 'ADAPTER_DEGRADED'
      ) {
        throw primaryError;
      }
      return parseNeteaseSearch(await this.get(fallbackUrl, signal));
    }
  }

  async lookupTrack(platformTrackId: string, signal?: AbortSignal): Promise<TrackCandidate | null> {
    const url = `https://music.163.com/api/v1/song/detail?ids=[${encodeURIComponent(platformTrackId)}]`;
    return parseNeteaseTrackDetail(await this.get(url, signal));
  }

  trackUrl(platformTrackId: string): string {
    return `https://music.163.com/#/song?id=${encodeURIComponent(platformTrackId)}`;
  }
}

/** 没有注入页面上下文时，明确告诉用户缺什么，而不是偷偷直连。 */
export class UnavailableNeteaseAdapter implements CommentAdapter {
  readonly platform = 'netease' as const;
  readonly pageSize = 100;

  async fetchComments(): Promise<CommentPage> {
    throw new AdapterError(
      'AUTH_REQUIRED',
      '网易云适配器需要已登录的页面上下文（浏览器扩展或内嵌 WebView）；P0 阶段未启用直连。',
    );
  }

  async searchTracks(): Promise<TrackCandidate[]> {
    throw new AdapterError('AUTH_REQUIRED', '网易云搜索需要页面上下文');
  }

  trackUrl(platformTrackId: string): string {
    return `https://music.163.com/#/song?id=${encodeURIComponent(platformTrackId)}`;
  }
}
