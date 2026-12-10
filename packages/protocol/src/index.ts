import { z } from 'zod';

/* ------------------------------------------------------------------ */
/* 基础枚举                                                            */
/* ------------------------------------------------------------------ */

/**
 * 支持的音乐平台。
 * - netease：已实现搜索/评论；
 * - qqmusic：仅有占位适配器（未实现）；
 * - kugou：仅有占位适配器（未实现），保留类型位置方便后续接入。
 */
export const PLATFORMS = ['netease', 'qqmusic', 'kugou'] as const;
export type Platform = (typeof PLATFORMS)[number];

export const PLATFORM_LABEL: Record<Platform, string> = {
  netease: '网易云音乐',
  qqmusic: 'QQ 音乐',
  kugou: '酷狗音乐',
};

export const SCAN_MODES = ['quick', 'standard', 'deep'] as const;
export type ScanMode = (typeof SCAN_MODES)[number];

export const ERROR_CODES = [
  'RATE_LIMITED',
  'AUTH_REQUIRED',
  'CAPTCHA',
  'TRACK_NOT_FOUND',
  'COMMENTS_CLOSED',
  'ADAPTER_DEGRADED',
  'COOLDOWN',
  'CANCELLED',
  'INTERNAL',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export type WarmState =
  | 'idle'
  | 'heating'
  | 'budget_exhausted'
  | 'saturated'
  | 'paused'
  | 'off'
  | 'closed'
  | 'manual';

/* ------------------------------------------------------------------ */
/* 领域模型                                                            */
/* ------------------------------------------------------------------ */

export interface TrackInfo {
  platform: Platform;
  title: string;
  artist: string;
  album?: string | null;
  durationMs?: number | null;
  platformTrackId?: string;
}

export type ResolveState = 'pending' | 'resolved' | 'unresolved';

/** 当前 SMTC 会话支持的传输控制能力。 */
export interface PlaybackControls {
  canPlay: boolean;
  canPause: boolean;
  canNext: boolean;
  canPrevious: boolean;
}

export interface NowPlaying {
  platform: Platform;
  title: string;
  artist: string;
  album: string | null;
  durationMs: number | null;
  positionMs: number;
  playing: boolean;
  /** 本地 SMTC 封面为 /cover/... 相对路径；外链封面（网易云/QQ/手动）为绝对 URL。 */
  coverUrl: string | null;
  accent: string;
  trackId: number | null;
  resolveState: ResolveState;
  confidence: number | null;
  playSeconds: number;
  source: 'demo' | 'smtc' | 'title' | 'web' | 'extension' | 'manual';
  /** SMTC 当前会话可用的播放控制；非 SMTC 来源或旧 sidecar 为空。 */
  controls?: PlaybackControls | null;
  /** SMTC 报告的应用标识，例如 CloudMusic.exe / msedge.exe（仅诊断用）。 */
  sourceApp?: string | null;
  /** 连接器直出的平台 songId；有它就别再按标题搜索。 */
  platformTrackId?: string | null;
  /**
   * 当前播放会话的类型：
   * - browser：来自浏览器（可能是音乐，也可能是视频，需要过音乐门槛）；
   * - desktop：来自桌面播放器（客户端 / QQ 音乐 / 酷狗等）。
   */
  sessionKind?: 'browser' | 'desktop';
  /**
   * 平台是否由可靠信号判定：true = appId 命中映射；
   * false = 浏览器猜的（UI 显示「（推测）」）。
   */
  platformDetected?: boolean;
  /** SMTC 的媒体类型（浏览器普遍报 music，仅作诊断）。 */
  playbackType?: 'music' | 'video' | 'image' | 'unknown';
  /**
   * SMTC 的播放状态（sidecar 透传）。
   * 用来区分"播完/停止"与"暂停"：Stopped/Closed 视为播放结束。
   * 旧 sidecar 没有这个字段时为 undefined。
   */
  playbackStatus?: 'Playing' | 'Paused' | 'Stopped' | 'Closed' | 'Changing' | 'Opened' | 'Unknown';
}

export interface IndexStatus {
  trackId: number | null;
  /** 本地获取的评论数（去重后，与已索引一致） */
  fetched: number;
  /** 本地已索引条数（去重后） */
  indexed: number;
  /** 平台声明的总条数，拿不到则为 null */
  total: number | null;
  /** indexed / total，0~1 */
  coverage: number | null;
  warming: boolean;
  warmState: WarmState;
  lastPageAt: number | null;
  saturated: boolean;
  pagesDone: number;
  pagesPlanned: number;
  /** 当前每次请求的评论条数（页数按它换算，供 UI 展示"每页 N 条"）。 */
  pageSize: number;
  commentsClosed: boolean;
  pausedReason: string | null;
  /**
   * 当前曲目「已入库评论」的发布时间范围（毫秒），取 comment.posted_at 的 MIN/MAX。
   * 由动作终态/刷新结束时重算并落库；为 null = 还没有任何评论（UI 不显示）。
   */
  postedFrom: number | null;
  postedTo: number | null;
}

export interface CommentItem {
  id: number;
  platformCommentId: string;
  /** 平台内的用户 ID，用于锁定身份 */
  authorId: string;
  nickname: string;
  avatarUrl: string | null;
  content: string;
  replyTo: string | null;
  likeCount: number;
  postedAt: number | null;
  isHot: boolean;
}

export interface DisambiguationCandidate {
  platformUserId: string;
  nickname: string;
  avatarUrl: string | null;
  count: number;
  latestAt: number | null;
}

export interface PossibleMatch {
  nickname: string;
  count: number;
  tier: 'prefix' | 'fuzzy';
  latestAt: number | null;
}

export interface CommentQueryResponse {
  trackId: number;
  query: string;
  normalized: string;
  lockedUserId: string | null;
  /** 按 userId 命中时，用户已改名 */
  renamed: boolean;
  items: CommentItem[];
  totalHits: number;
  limit: number;
  disambiguation: DisambiguationCandidate[];
  possible: PossibleMatch[];
  indexStatus: IndexStatus;
  tookMs: number;
}

/** “全部评论”按页浏览：直接请求平台最新页，不要求先进入本地索引。 */
export interface BrowseCommentsResponse {
  trackId: number;
  mode: 'latest' | 'hot';
  page: number;
  pageSize: number;
  total: number | null;
  hasMore: boolean;
  items: CommentItem[];
  indexStatus: IndexStatus;
}

export interface RefreshCommentsResponse {
  trackId: number;
  pages: number;
  added: number;
  updated: number;
  indexStatus: IndexStatus;
}

export interface TrackCandidate {
  platform: Platform;
  platformTrackId: string;
  title: string;
  artist: string;
  album: string | null;
  durationMs: number | null;
  /** 网易云封面外链；SMTC 的本地封面不走这里。 */
  coverUrl?: string | null;
  score: number;
}

export interface ScanJobView {
  id: number;
  trackId: number;
  mode: ScanMode;
  state: 'queued' | 'running' | 'paused' | 'done' | 'failed' | 'cancelled';
  /** 已完成请求次数（历史口径，仅诊断用；UI 进度用 scanned/targetComments 换算）。 */
  pagesDone: number;
  /** 由预算派生的页数（历史口径，仅诊断用）。 */
  maxPages: number;
  /** 已抓到的评论条数（去重后新增）。 */
  scanned: number;
  /** 本任务的总预算（评论条数）。 */
  targetComments: number;
  /** 是否已经翻到评论区末尾（hasMore=false）。 */
  feedEnd: boolean;
  total: number | null;
  truncated: boolean;
  errorCode: string | null;
  /** 由谁发起：auto = 识别/切回时自动抓（UI 不弹完成 toast）；user = 用户点击。 */
  trigger: 'auto' | 'user';
  updatedAt: number;
}

export interface CatalogTrack {
  key: string;
  platform: Platform;
  title: string;
  artist: string;
  album: string;
  durationMs: number;
  total: number;
  accent: string;
  note: string;
  closed: boolean;
}

export interface Settings {
  autoWarm: boolean;
  batterySaver: boolean;
  demoSpeed: number;
  cooldownSeconds: number;
  /** 抓取评论时每次向平台请求的条数（所有抓取共用，20–100）。 */
  fetchPageSize: number;
  /** 点「获取更多」时发几次请求（1–20，默认 1）；每次 = fetchPageSize 条。 */
  moreRequests: number;
  /**
   * 抓取方向：
   * - newest：最新优先（时间倒序，用 beforeTime 游标往回翻）；
   * - oldest：最早优先（从评论区最旧的一段开始）。
   */
  fetchDirection: 'newest' | 'oldest';
}

export interface MetricStat {
  count: number;
  p50: number;
  p95: number;
  max: number;
}

export interface MetricsSummary {
  window: number;
  metrics: Record<string, MetricStat>;
}

/* ------------------------------------------------------------------ */
/* SSE 事件                                                            */
/* ------------------------------------------------------------------ */

export type ServerEvent =
  | { type: 'track.changed'; at: number; nowPlaying: NowPlaying }
  | {
      type: 'track.resolved';
      at: number;
      trackId: number;
      fromAlias: boolean;
      confidence: number;
      nowPlaying: NowPlaying;
    }
  | { type: 'track.unresolved'; at: number; reason: string; nowPlaying: NowPlaying; candidates?: TrackCandidate[] }
  | { type: 'index.progress'; at: number; status: IndexStatus }
  | {
      type: 'hits.delta';
      at: number;
      trackId: number;
      nickname: string;
      normalized: string;
      added: number;
      totalHits: number;
      status: IndexStatus;
    }
  | { type: 'scan.progress'; at: number; job: ScanJobView }
  | { type: 'scan.done'; at: number; job: ScanJobView }
  | { type: 'play.progress'; at: number; nowPlaying: NowPlaying }
  | { type: 'system'; at: number; level: 'info' | 'warn'; message: string };

/* ------------------------------------------------------------------ */
/* 请求校验                                                            */
/* ------------------------------------------------------------------ */

export const ResolveTrackSchema = z.object({
  title: z.string().trim().min(1).max(200),
  artist: z.string().trim().max(200).default(''),
  album: z.string().trim().max(200).optional(),
  durationMs: z.number().int().positive().max(3_600_000).optional(),
  platform: z.enum(PLATFORMS).optional(),
});
export type ResolveTrackInput = z.infer<typeof ResolveTrackSchema>;

export const WarmIndexSchema = z.object({
  trackId: z.number().int().positive(),
  /** 请求次数；每次请求的条数统一用 Settings.fetchPageSize。 */
  requests: z.number().int().min(1).max(20).default(1),
});

export const CreateScanSchema = z.object({
  trackId: z.number().int().positive(),
  mode: z.enum(SCAN_MODES),
  maxPages: z.number().int().min(1).max(500).optional(),
});

export const LockUserSchema = z.object({
  platform: z.enum(PLATFORMS),
  userId: z.string().trim().min(1).max(128),
  nickname: z.string().trim().max(100).default(''),
});

export const MetricInputSchema = z.object({
  name: z.enum(['t_input', 't_track', 't_resolve', 't_firstpage', 't_hit']),
  ms: z.number().min(0).max(600_000),
});

export const SettingsPatchSchema = z
  .object({
    autoWarm: z.boolean().optional(),
    batterySaver: z.boolean().optional(),
    demoSpeed: z.number().min(1).max(20).optional(),
    cooldownSeconds: z.number().int().min(0).max(3600).optional(),
    fetchPageSize: z.number().int().min(20).max(100).optional(),
    moreRequests: z.number().int().min(1).max(20).optional(),
    fetchDirection: z.enum(['newest', 'oldest']).optional(),
  })
  .strict();
export type SettingsPatch = z.infer<typeof SettingsPatchSchema>;

export const DemoPlayerSchema = z.object({
  action: z.enum(['play', 'pause', 'next', 'select', 'advance', 'restart']),
  trackKey: z.string().trim().min(1).max(64).optional(),
  seconds: z.number().int().min(0).max(3600).optional(),
});
export type DemoPlayerInput = z.infer<typeof DemoPlayerSchema>;

/** 当前 SMTC 会话的传输控制；只支持播放/暂停/上一首/下一首。 */
export const PlaybackControlSchema = z.object({
  action: z.enum(['play', 'pause', 'toggle', 'next', 'previous']),
});
export type PlaybackControlAction = z.infer<typeof PlaybackControlSchema>['action'];

/** 手动指定当前曲目：用于 SMTC 识别不到或平台搜索结果不可靠时兜底。 */
export const SelectTrackSchema = z.object({
  platform: z.enum(PLATFORMS).default('netease'),
  platformTrackId: z.string().trim().min(1).max(64),
  title: z.string().trim().max(200).default(''),
  artist: z.string().trim().max(200).default(''),
  album: z.string().trim().max(200).optional(),
  durationMs: z.number().int().positive().max(3_600_000).optional(),
  /** 网易云封面外链；不传则不写。 */
  coverUrl: z.string().trim().max(500).url().optional(),
});
export type SelectTrackInput = z.infer<typeof SelectTrackSchema>;

/** 浏览器扩展/桌面连接器上报的当前播放；必须带 platformTrackId，服务端直接对齐。 */
export const NowPlayingReportSchema = z.object({
  platform: z.enum(PLATFORMS).default('netease'),
  platformTrackId: z.string().trim().min(1).max(64),
  title: z.string().trim().max(300).default(''),
  artist: z.string().trim().max(300).default(''),
  album: z.string().trim().max(300).optional().nullable(),
  durationMs: z.number().int().positive().max(3_600_000).optional().nullable(),
  positionMs: z.number().int().min(0).max(3_600_000).optional().default(0),
  playing: z.boolean().default(true),
  coverUrl: z.string().trim().max(1000).optional().nullable(),
  sourceApp: z.string().trim().max(200).optional().nullable(),
});
export type NowPlayingReport = z.infer<typeof NowPlayingReportSchema>;

export const TrackCandidateSchema = z.object({
  platform: z.enum(PLATFORMS),
  platformTrackId: z.string().min(1),
  title: z.string().min(1),
  artist: z.string().default(''),
  album: z.string().nullable().optional(),
  durationMs: z.number().int().positive().nullable().optional(),
  coverUrl: z.string().nullable().optional(),
  score: z.number().min(0).max(1).optional(),
});

/** 手动指定歌曲的名称搜索：q 为「歌手 / 歌名 / 歌手 歌名」。 */
export const SearchTracksQuerySchema = z.object({
  platform: z.enum(PLATFORMS).default('netease'),
  q: z.string().trim().min(1).max(60),
  limit: z.coerce.number().int().min(1).max(20).default(8),
});
export type SearchTracksQuery = z.infer<typeof SearchTracksQuerySchema>;

export interface CommentsQueryInput {
  nickname: string;
  userId?: string;
  limit: number;
  sort: 'recent' | 'hot';
}

export interface ApiErrorBody {
  code: ErrorCode;
  message: string;
  retryAfter?: number;
}

/** 注入到 index.html 的启动信息，不包含任何用户数据。 */
export interface BootInfo {
  token: string;
  port: number;
  version: string;
  demo: true;
  ssePath: string;
}

export interface BootstrapResponse {
  nowPlaying: NowPlaying;
  catalog: CatalogTrack[];
  settings: Settings;
  indexStatus: IndexStatus;
  version: string;
  serverTime: number;
  platformPauses: Partial<Record<Platform, number>>;
  /** demo = 本地虚构曲库；live = 真实网易云评论（当前仅 live 网易云）。 */
  mode: 'demo' | 'live';
}
