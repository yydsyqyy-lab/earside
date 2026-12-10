import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { DEMO_CATALOG, createDemoAdapters, type CommentAdapter } from '@earside/adapters';
import {
  normalizeNickname,
  scanPageLimit,
} from '@earside/core-models';
import type {
  BootstrapResponse,
  CatalogTrack,
  CommentQueryResponse,
  DemoPlayerInput,
  IndexStatus,
  NowPlaying,
  NowPlayingReport,
  Platform,
  PlaybackControlAction,
  ScanJobView,
  ScanMode,
  SelectTrackInput,
  ServerEvent,
  Settings,
  TrackCandidate,
} from '@earside/protocol';
import { createHttpServer } from './api/http.js';
import { createLiveAdapters } from './adapters/live.js';
import type { AppConfig, ConfigOverrides } from './config.js';
import { loadConfig } from './config.js';
import { ApiError } from './errors.js';
import { EventBus } from './events.js';
import { MemIndex, type IndexEntry } from './index/mem_index.js';
import { IndexWriter } from './index/writer.js';
import { createLogger, cleanupOldLogs, type Logger } from './logger.js';
import { Matcher } from './matcher/matcher.js';
import { Metrics } from './metrics.js';
import { DemoPlayer } from './nowplaying/demo_player.js';
import { BrowserConnectorSource, CompositeNowPlayingSource } from './nowplaying/browser_connector.js';
import { SmtcNowPlayingSource } from './nowplaying/smtc_source.js';
import type { NowPlayingSource } from './nowplaying/types.js';
import { Resolver, aliasHash, weakAliasHash } from './resolver/resolver.js';
import { orderDuplicatesByCommentTotal } from './resolver/select.js';
import { Scheduler } from './scheduler/scheduler.js';
import { Store, type TrackRecord } from './store/db.js';
import { Warmer } from './warmer/warmer.js';

interface ActiveQuery {
  nickname: string;
  normalized: string;
  userId: string | null;
  expiresAt: number;
}

/** 「全部评论 / 精彩评论」共用的一条浏览项。 */
interface BrowseCommentItem {
  id: number;
  platformCommentId: string;
  authorId: string;
  nickname: string;
  avatarUrl: string | null;
  content: string;
  replyTo: string | null;
  likeCount: number;
  postedAt: number | null;
  isHot: boolean;
}

export interface AppOptions extends ConfigOverrides {
  autoStartPlayer?: boolean;
}

export class EarSideApp {
  readonly config: AppConfig;
  readonly logger: Logger;
  readonly metrics = new Metrics();
  readonly events = new EventBus();
  readonly store: Store;
  readonly mem = new MemIndex();
  readonly scheduler: Scheduler;
  readonly warmer: Warmer;
  readonly matcher: Matcher;
  readonly resolver: Resolver;
  readonly player: DemoPlayer;
  readonly writer: IndexWriter;
  private readonly adapters: Map<Platform, CommentAdapter>;
  private readonly source: NowPlayingSource;
  private readonly connector: BrowserConnectorSource | null;
  private smtcSource: SmtcNowPlayingSource | null = null;
  /** 浏览器扩展专用 token：只能上报当前播放，不能调用其他本地 API。 */
  readonly connectorToken = randomBytes(24).toString('hex');
  private readonly live: boolean;

  private settings: Settings;
  private currentTrackId: number | null = null;
  private resolveState: NowPlaying['resolveState'] = 'pending';
  private confidence: number | null = null;
  private manualNowPlaying: NowPlaying | null = null;
  /** 已经因为"播放结束"取消过抓取的曲目，避免每秒重复取消。 */
  private endedTrackId: number | null = null;
  private trackGeneration = 0;
  private server: http.Server | null = null;
  private closeSse: (() => void) | null = null;
  private maintenanceTimer: NodeJS.Timeout | null = null;
  private port: number;
  private readonly activeQueries = new Map<string, ActiveQuery>();
  private readonly lastRefreshAt = new Map<number, number>();
  private readonly refreshBusy = new Set<number>();
  private lastBrowseAt = 0;
  /** 「精彩评论」聚合结果缓存：平台策展 15 条 + 本地按点赞排序的已索引评论。 */
  private readonly hotFeedCache = new Map<number, { at: number; items: BrowseCommentItem[] }>();
  /** 手动搜索缓存（5 分钟）与同 query 并发合并。 */
  private readonly trackSearchCache = new Map<string, { at: number; items: TrackCandidate[] }>();
  private readonly trackSearchInFlight = new Map<string, Promise<TrackCandidate[]>>();
  private readonly autoStartPlayer: boolean;
  private started = false;
  constructor(options: AppOptions = {}) {
    this.config = loadConfig(options);
    this.live = this.config.live;
    this.autoStartPlayer = options.autoStartPlayer ?? true;
    this.logger = createLogger(this.config.logDir, this.config.quiet);
    this.store = new Store(this.config.dbPath);
    this.settings = this.loadSettings();
    this.adapters = this.live
      ? createLiveAdapters()
      : createDemoAdapters({ speed: () => this.settings.demoSpeed });
    this.writer = new IndexWriter(this.store, this.mem);
    this.scheduler = new Scheduler(this.store, this.mem, this.writer, this.adapters, {
      speed: () => (this.live ? 1 : this.settings.demoSpeed),
      warmAllowed: () => this.warmer.allowsWarming(),
      // 每页条数由设置页控制（20–100），调小可以明显降低被判反爬的概率。
      pageSize: () => this.settings.fetchPageSize,
      logger: this.logger,
      metrics: this.metrics,
      events: this.events,
    });
    this.resolver = new Resolver(
      this.store,
      this.adapters,
      this.logger,
      this.metrics,
      !this.live,
    );
    this.warmer = new Warmer({
      scheduler: this.scheduler,
      mem: this.mem,
      store: this.store,
      getSettings: () => this.settings,
    });
    this.warmer.setFullMode(this.live);
    this.matcher = new Matcher(this.store, this.mem, (trackId) => this.warmer.statusFor(trackId));
    this.player = new DemoPlayer();
    if (this.live) {
      const fallback = new SmtcNowPlayingSource({
        root: this.config.root,
        dbPath: this.config.dbPath,
        logger: this.logger,
        enabled: this.config.smtc,
        sidecar: this.config.smtcSidecar,
      });
      this.connector = new BrowserConnectorSource();
      this.smtcSource = fallback;
      this.source = new CompositeNowPlayingSource(this.connector, fallback);
    } else {
      this.connector = null;
      this.smtcSource = null;
      this.source = this.player;
    }
    this.port = this.config.port;

    this.restore();
    this.wire();
  }

  /* ------------------------------- settings ------------------------------ */

  private loadSettings(): Settings {
    const bool = (key: string, fallback: boolean): boolean => {
      const raw = this.store.getSetting(key);
      if (raw == null) return fallback;
      return raw === '1' || raw === 'true';
    };
    const int = (key: string, fallback: number): number => {
      const raw = this.store.getSetting(key);
      if (raw == null) return fallback;
      const parsed = Number(raw);
      return Number.isFinite(parsed) ? parsed : fallback;
    };
    return {
      // 预热是索引存在的前提；UI 已移除开关，这里始终开启。
      autoWarm: true,
      batterySaver: false,
      demoSpeed: this.live
        ? 1
        : Math.max(1, Math.min(20, int('settings.demoSpeed', this.config.demoSpeed))),
      cooldownSeconds: Math.max(0, int('settings.cooldownSeconds', 600)),
      // 每次向平台请求的评论条数：所有抓取共用，越少越不容易触发反爬，默认 100（平台上限）。
      fetchPageSize: Math.max(20, Math.min(100, int('settings.fetchPageSize', 100))),
      // 「获取更多」按钮：一次点击 = moreRequests 次请求，每次 fetchPageSize 条。
      moreRequests: Math.max(1, Math.min(20, int('settings.moreRequests', 1))),
      // 抓取方向：newest（时间游标往回翻）/ oldest（从最旧一段开始）。
      fetchDirection: this.store.getSetting('settings.fetchDirection') === 'oldest' ? 'oldest' : 'newest',
    };
  }

  getSettings(): Settings {
    return { ...this.settings };
  }

  updateSettings(patch: Partial<Settings>): Settings {
    const next: Settings = {
      autoWarm: true,
      batterySaver: false,
      demoSpeed: this.live
        ? 1
        : Math.max(1, Math.min(20, patch.demoSpeed ?? this.settings.demoSpeed)),
      cooldownSeconds: Math.max(0, patch.cooldownSeconds ?? this.settings.cooldownSeconds),
      fetchPageSize: Math.max(
        20,
        Math.min(100, Math.round(patch.fetchPageSize ?? this.settings.fetchPageSize)),
      ),
      moreRequests: Math.max(
        1,
        Math.min(20, Math.round(patch.moreRequests ?? this.settings.moreRequests)),
      ),
      fetchDirection: patch.fetchDirection ?? this.settings.fetchDirection,
    };
    this.settings = next;
    this.store.setSetting('settings.autoWarm', next.autoWarm ? '1' : '0');
    this.store.setSetting('settings.batterySaver', next.batterySaver ? '1' : '0');
    this.store.setSetting('settings.demoSpeed', String(next.demoSpeed));
    this.store.setSetting('settings.cooldownSeconds', String(next.cooldownSeconds));
    this.store.setSetting('settings.fetchPageSize', String(next.fetchPageSize));
    this.store.setSetting('settings.moreRequests', String(next.moreRequests));
    this.store.setSetting('settings.fetchDirection', next.fetchDirection);
    this.warmer.refresh();
    this.scheduler.kick();
    return this.getSettings();
  }

  /* ------------------------------- lifecycle ----------------------------- */

  private restore(): void {
    const rows = this.store.loadIndexRows();
    this.mem.rebuild(rows);
    for (const track of this.store.listTracks(1000)) {
      const stat = this.mem.getStat(track.id);
      const progress = this.store.getProgress(track.id);
      stat.total = progress?.platformTotal ?? null;
      stat.fetched = this.store.countComments(track.id);
      stat.commentsClosed = progress?.closed ?? false;
      // saturated 只认"真的翻到评论区末尾"；平台 total 是可见评论数，不能拿来判饱和。
      stat.saturated =
        (progress?.closed ?? false) ||
        (progress?.newestEnd ?? false) ||
        (progress?.oldestEnd ?? false);
      stat.pagesDone = 0;
      stat.pagesPlanned = 0;
      // 修正"已入库评论范围"快照（异常退出/旧库可能停在旧值）。
      if (stat.indexed > 0) this.store.refreshPostedRange(track.id);
    }
    this.logger.info('app.restored', { tracks: this.store.listTracks(1000).length, comments: rows.length });
  }

  private wire(): void {
    this.source.subscribe((kind, nowPlaying) => {
      if (kind === 'track') {
        void this.handleTrackChange(nowPlaying);
      } else {
        this.handleProgress();
      }
    });

    this.scheduler.onPageWritten = (trackId, entries) => {
      this.handlePageWritten(trackId, entries);
    };

    this.events.subscribe((event) => {
      if (event.type === 'scan.progress' || event.type === 'scan.done') {
        this.broadcastIndexStatus(event.job.trackId);
      }
    });
  }

  async start(): Promise<{ port: number; url: string; token: string }> {
    if (this.started) throw new Error('EarSideApp already started');
    const { server, closeSse } = createHttpServer(this);
    this.server = server;
    this.closeSse = closeSse;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.config.port, this.config.host, () => {
        server.off('error', reject);
        resolve();
      });
    });
    const address = server.address();
    this.port = typeof address === 'object' && address ? address.port : this.config.port;
    this.started = true;
    if (this.autoStartPlayer) {
      this.source.start();
      if (!this.live) void this.handleTrackChange(this.source.snapshot());
    }
    this.maintenanceTimer = setInterval(() => this.runMaintenance(), 6 * 60 * 60 * 1000);
    this.maintenanceTimer.unref?.();
    this.runMaintenance();
    this.logger.info('app.ready', {
      port: this.port,
      host: this.config.host,
      db: this.config.dbPath,
      mode: this.live ? 'live' : 'demo',
      smtc: this.config.smtc,
    });
    return {
      port: this.port,
      url: `http://${this.config.host}:${this.port}`,
      token: this.config.token,
    };
  }

  async stop(): Promise<void> {
    if (this.maintenanceTimer) clearInterval(this.maintenanceTimer);
    this.source.stop();
    if (this.source !== this.player) this.player.stop();
    // 先等调度器把正在写的那一页收尾，再关数据库；否则会撞出 CANTOPEN。
    await this.scheduler.stop();
    this.closeSse?.();
    if (this.server) {
      await new Promise<void>((resolve) => this.server?.close(() => resolve()));
      this.server = null;
    }
    this.logger.info('app.stopped', {});
    this.logger.close();
    this.store.close();
  }

  private runMaintenance(): void {
    if (!this.config.maintenance) return;
    try {
      this.store.cleanup({ commentTtlDays: 30, nicknameTtlDays: 7 });
      cleanupOldLogs(this.config.logDir, 30);
    } catch (error) {
      this.logger.warn('maintenance.failed', { error: String(error) });
    }
  }

  /* -------------------------------- player ------------------------------- */

  private async handleTrackChange(input?: NowPlaying): Promise<void> {
    const base = input ?? this.source.snapshot();
    const unavailable = base.title.startsWith('未检测到正在播放');

    // 手动指定歌曲后，SMTC 的空状态不能把用户的选择冲掉。
    if (this.manualNowPlaying && unavailable) return;
    // 手动指定歌曲后，只有真实的 SMTC/网页媒体能接管；否则会保留旧标题，
    // 出现“评论已经切到新歌、标题和歌手还是上一首”的错位。
    if (this.live && !unavailable && base.source !== 'manual') {
      this.manualNowPlaying = null;
      this.warmer.setManualMode(false);
    }

    const generation = ++this.trackGeneration;
    // 切歌 / 会话消失：取消上一首的所有抓取动作（断点已逐页落库）。
    const previousTrackId = this.currentTrackId;
    if (previousTrackId != null) {
      const cancelled = this.scheduler.cancelTrack(
        previousTrackId,
        unavailable ? 'playback_ended' : 'track_changed',
      );
      if (cancelled > 0) {
        this.logger.info('fetch.stopped_on_track_change', {
          trackId: previousTrackId,
          actions: cancelled,
          reason: unavailable ? 'playback_ended' : 'track_changed',
        });
      }
    }
    this.endedTrackId = null;
    this.currentTrackId = null;
    this.resolveState = unavailable ? 'unresolved' : 'pending';
    this.confidence = null;
    const nowPlaying = this.getNowPlaying();
    this.emit({ type: 'track.changed', at: Date.now(), nowPlaying });

    if (unavailable) {
      this.emit({
        type: 'track.unresolved',
        at: Date.now(),
        reason: base.artist || '没有检测到正在播放的网易云歌曲',
        nowPlaying,
      });
      return;
    }

    // 浏览器扩展/桌面连接器直接给 songId，不再按标题搜索。
    if (base.platformTrackId) {
      const direct = this.store.upsertTrack({
        platform: base.platform,
        platformTrackId: base.platformTrackId,
        title: base.title || `网易云歌曲 ${base.platformTrackId}`,
        artist: base.artist || '',
        album: base.album ?? null,
        durationMs: base.durationMs ?? null,
        coverUrl: base.coverUrl ?? null,
        resolvedAt: Date.now(),
      });
      if (generation !== this.trackGeneration) return;
      this.currentTrackId = direct.id;
      this.resolveState = 'resolved';
      this.confidence = 1;
      this.emit({
        type: 'track.resolved',
        at: Date.now(),
        trackId: direct.id,
        fromAlias: false,
        confidence: 1,
        nowPlaying: this.getNowPlaying(),
      });
      this.warmer.onTrack(direct, base.playSeconds);
      this.broadcastIndexStatus(direct.id);
      this.logger.info('track.connector_resolved', {
        trackId: direct.id,
        platform: direct.platform,
        platformTrackId: direct.platformTrackId,
        source: base.source,
      });
      return;
    }

    const result = await this.resolver.resolveNowPlaying(base);
    if (generation !== this.trackGeneration) return;

    if (result.state === 'resolved') {
      this.currentTrackId = result.track.id;
      this.resolveState = 'resolved';
      this.confidence = result.confidence;
      const updated = this.getNowPlaying();
      this.emit({
        type: 'track.resolved',
        at: Date.now(),
        trackId: result.track.id,
        fromAlias: result.fromAlias,
        confidence: result.confidence,
        nowPlaying: updated,
      });
      this.warmer.onTrack(result.track, base.playSeconds);
      this.broadcastIndexStatus(result.track.id);
      this.logger.info('track.resolved', {
        trackId: result.track.id,
        platform: result.track.platform,
        fromAlias: result.fromAlias,
        confidence: Number(result.confidence.toFixed(3)),
      });
      return;
    }

    this.resolveState = 'unresolved';
    this.confidence = null;
    const reason = result.state === 'not_found' ? result.reason : '需要从候选曲目中选择';
    // 仅记录平台、状态与原因，不写入曲目或敏感内容，方便排查搜索无结果问题
    this.logger.warn('track.unresolved', {
      platform: base.platform,
      state: result.state,
      reason,
      hasDuration: base.durationMs != null && base.durationMs > 0,
    });
    this.emit({
      type: 'track.unresolved',
      at: Date.now(),
      reason,
      nowPlaying: this.getNowPlaying(),
      ...(result.state === 'candidates' ? { candidates: result.candidates } : {}),
    });
  }

  private handleProgress(): void {
    const nowPlaying = this.getNowPlaying();
    this.emit({ type: 'play.progress', at: Date.now(), nowPlaying });
    this.warmer.onProgress(nowPlaying.playSeconds, nowPlaying.playing);

    // 播放结束（自然播完 / 播放器停止）：取消这首歌剩下的抓取。
    // 断点已在每页写库时落了，所以这里只需要丢弃内存里的动作。
    if (nowPlaying.trackId != null && this.isPlaybackEnded(nowPlaying)) {
      if (this.endedTrackId !== nowPlaying.trackId) {
        this.endedTrackId = nowPlaying.trackId;
        const cancelled = this.scheduler.cancelTrack(nowPlaying.trackId, 'playback_ended');
        if (cancelled > 0) {
          this.logger.info('fetch.stopped_on_playback_end', {
            trackId: nowPlaying.trackId,
            actions: cancelled,
          });
          this.broadcastIndexStatus(nowPlaying.trackId);
        }
      }
    } else if (nowPlaying.playing) {
      this.endedTrackId = null;
    }

    if (this.currentTrackId != null) this.broadcastIndexStatus(this.currentTrackId);
  }

  /**
   * 播放是否已经结束。
   *
   * 优先看 sidecar 透传的 PlaybackStatus（Stopped/Closed），拿不到时用
   * "暂停且播放位置已经到末尾 2 秒内"兜底——不能只看 playing=false，
   * 否则用户中途暂停也会被当成结束。
   */
  private isPlaybackEnded(np: NowPlaying): boolean {
    if (np.playing) return false;
    if (np.playbackStatus === 'Stopped' || np.playbackStatus === 'Closed') return true;
    const duration = np.durationMs;
    if (!duration || duration <= 0) return false;
    return np.positionMs >= duration - 2_000;
  }

  private handlePageWritten(trackId: number, entries: IndexEntry[]): void {
    if (entries.length === 0) return;
    const track = this.store.getTrack(trackId);
    if (!track) return;
    const now = Date.now();
    for (const [key, query] of this.activeQueries) {
      if (query.expiresAt < now) {
        this.activeQueries.delete(key);
        continue;
      }
      let added = 0;
      if (query.userId) {
        added = entries.filter((entry) => entry.platformUserId === query.userId).length;
      } else {
        added = entries.filter((entry) => entry.nicknameNorm === query.normalized).length;
      }
      if (added === 0) continue;

      let totalHits = 0;
      if (query.userId) {
        const user = this.store.getUserByPlatformId(track.platform, query.userId);
        totalHits = user ? this.mem.byUser(trackId, user.id).length : 0;
      } else {
        totalHits = this.mem.countForNickname(trackId, query.normalized);
      }
      this.metrics.record('t_hit', 0.2);
      this.emit({
        type: 'hits.delta',
        at: now,
        trackId,
        nickname: query.nickname,
        normalized: query.normalized,
        added,
        totalHits,
        status: this.warmer.statusFor(trackId),
      });
    }
  }

  private emit(event: ServerEvent): void {
    this.events.emit(event);
  }

  private broadcastIndexStatus(trackId: number | null): void {
    this.emit({ type: 'index.progress', at: Date.now(), status: this.warmer.statusFor(trackId) });
  }

  /* --------------------------------- read -------------------------------- */

  /** 浏览器扩展/桌面连接器上报；只允许实时模式，不触发播放控制。 */
  reportNowPlaying(input: NowPlayingReport): NowPlaying {
    if (!this.live || !this.connector) {
      throw new ApiError('INTERNAL', '当前不是实时模式，连接器不可用', null, 409);
    }
    this.logger.info('connector.report', {
      platform: input.platform,
      platformTrackId: input.platformTrackId,
      title: input.title,
      sourceApp: input.sourceApp ?? null,
    });
    this.connector.report(input);
    return this.getNowPlaying();
  }

  getNowPlaying(): NowPlaying {
    const base = this.manualNowPlaying ?? this.source.snapshot();
    const track = this.currentTrackId != null ? this.store.getTrack(this.currentTrackId) : null;
    return {
      ...base,
      trackId: this.currentTrackId,
      // 连接器直出的 songId 优先；否则回填已解析曲目的平台 ID，供诊断页查看。
      platformTrackId: base.platformTrackId ?? track?.platformTrackId ?? null,
      resolveState: this.currentTrackId != null ? 'resolved' : this.resolveState,
      confidence: this.confidence,
    };
  }

  getCurrentTrackId(): number | null {
    return this.currentTrackId;
  }

  /** 把传输控制投递给 SMTC sidecar；只支持播放/暂停/上一首/下一首。 */
  controlPlayback(action: PlaybackControlAction): boolean {
    return this.smtcSource?.control(action) ?? false;
  }

  getCatalog(): CatalogTrack[] {
    if (this.live) return [];
    return DEMO_CATALOG.map((spec) => ({
      key: spec.key,
      platform: spec.platform,
      title: spec.title,
      artist: spec.artist,
      album: spec.album,
      durationMs: spec.durationMs,
      total: spec.total,
      accent: spec.accent,
      note: spec.note,
      closed: spec.closed,
    }));
  }

  bootstrap(): BootstrapResponse {
    return {
      nowPlaying: this.getNowPlaying(),
      catalog: this.getCatalog(),
      settings: this.getSettings(),
      indexStatus: this.warmer.statusFor(this.currentTrackId),
      version: this.config.version,
      serverTime: Date.now(),
      platformPauses: this.scheduler.platformPauses(),
      mode: this.live ? 'live' : 'demo',
    };
  }

  getIndexStatus(trackId: number | null): IndexStatus {
    if (trackId != null) {
      const track = this.store.getTrack(trackId);
      if (!track) throw new ApiError('TRACK_NOT_FOUND', '曲目不存在');
    }
    return this.warmer.statusFor(trackId ?? this.currentTrackId);
  }

  requireCurrentTrackId(): number {
    if (this.currentTrackId == null) {
      throw new ApiError('TRACK_NOT_FOUND', '当前曲目尚未完成对齐，请稍候');
    }
    return this.currentTrackId;
  }

  /* -------------------------------- actions ------------------------------ */

  async resolveTrack(input: {
    title: string;
    artist: string;
    album?: string | null;
    durationMs?: number | null;
    platform?: Platform;
  }): Promise<{
    trackId: number;
    confidence: number;
    fromAlias: boolean;
    track: TrackRecord;
  } | { candidates: unknown[] }> {
    const result = await this.resolver.resolve({
      platform: input.platform ?? this.getNowPlaying().platform,
      title: input.title,
      artist: input.artist,
      album: input.album,
      durationMs: input.durationMs,
    });
    if (result.state === 'resolved') {
      return {
        trackId: result.track.id,
        confidence: result.confidence,
        fromAlias: result.fromAlias,
        track: result.track,
      };
    }
    if (result.state === 'candidates') return { candidates: result.candidates };
    throw new ApiError('TRACK_NOT_FOUND', result.reason);
  }

  queryComments(input: {
    trackId?: number;
    nickname: string;
    userId?: string;
    limit?: number;
    sort?: 'recent' | 'hot';
  }): CommentQueryResponse {
    const trackId = input.trackId ?? this.requireCurrentTrackId();
    const track = this.store.getTrack(trackId);
    if (!track) throw new ApiError('TRACK_NOT_FOUND', '曲目不存在');
    const normalized = normalizeNickname(input.nickname);
    if (!normalized && !input.userId) {
      throw new ApiError('INTERNAL', '请输入昵称，或传入已锁定的用户 ID', null, 400);
    }

    let effectiveUserId = input.userId;
    if (!effectiveUserId && normalized) {
      effectiveUserId = this.readLock(track.platform, normalized)?.userId;
    }

    const result = this.matcher.query({
      trackId,
      nickname: input.nickname,
      userId: effectiveUserId,
      limit: Math.max(1, Math.min(50, input.limit ?? 50)),
      sort: input.sort ?? 'recent',
    });

    const key = `${trackId}:${effectiveUserId ?? `n:${normalized}`}`;
    this.activeQueries.set(key, {
      nickname: input.nickname,
      normalized,
      userId: effectiveUserId ?? null,
      expiresAt: Date.now() + 5 * 60_000,
    });
    return result;
  }

  suggest(trackId: number, query: string): { nickname: string; count: number }[] {
    if (!this.store.getTrack(trackId)) throw new ApiError('TRACK_NOT_FOUND', '曲目不存在');
    return this.mem
      .suggest(trackId, normalizeNickname(query), 8)
      .map((item) => ({ nickname: item.nickname, count: item.count }));
  }

  /**
   * “全部评论”按页浏览：直接读平台最新页，不要求先入索引。
   * 每次最多 50 条，并做 1.2s 节流，避免连续点“加载更多”打爆接口。
   */
  async browseComments(
    trackId: number,
    page: number,
    pageSize = 50,
    mode: 'latest' | 'hot' = 'latest',
  ): Promise<{
    trackId: number;
    mode: 'latest' | 'hot';
    page: number;
    pageSize: number;
    total: number | null;
    hasMore: boolean;
    items: BrowseCommentItem[];
    indexStatus: IndexStatus;
  }> {
    const track = this.store.getTrack(trackId);
    if (!track) throw new ApiError('TRACK_NOT_FOUND', '曲目不存在');
    const adapter = this.adapters.get(track.platform);
    if (!adapter) throw new ApiError('ADAPTER_DEGRADED', '当前平台适配器不可用');

    if (mode === 'hot') {
      const feed = await this.hotCommentFeed(track);
      const safePage = Number.isFinite(page) ? Math.max(1, Math.floor(page)) : 1;
      const safeSize = Number.isFinite(pageSize)
        ? Math.max(1, Math.min(50, Math.floor(pageSize)))
        : 50;
      const start = (safePage - 1) * safeSize;
      const items = feed.slice(start, start + safeSize);
      return {
        trackId,
        mode: 'hot',
        page: safePage,
        pageSize: safeSize,
        total: feed.length,
        hasMore: start + items.length < feed.length,
        items,
        indexStatus: this.warmer.statusFor(trackId),
      };
    }

    const safePage = Number.isFinite(page) ? Math.max(1, Math.floor(page)) : 1;
    const safeSize = Number.isFinite(pageSize)
      ? Math.max(1, Math.min(50, Math.floor(pageSize)))
      : 50;
    const backendSize = adapter.pageSize || 100;
    const globalOffset = (safePage - 1) * safeSize;
    const backendPage = Math.floor(globalOffset / backendSize) + 1;
    const within = globalOffset % backendSize;

    const wait = 1_700 - (Date.now() - this.lastBrowseAt);
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    this.lastBrowseAt = Date.now();

    const pageData = await adapter.fetchComments({
      platformTrackId: track.platformTrackId,
      page: backendPage,
      pageSize: backendSize,
      mode: 'latest',
    });
    const total = pageData.total;
    // 与全量索引使用同一个平台 total 边界，避免“全部评论”比索引多出页尾幽灵评论。
    const remaining = total == null ? safeSize : Math.max(0, total - globalOffset);
    const comments = pageData.comments.slice(
      within,
      within + Math.min(safeSize, remaining),
    );
    const hasMore =
      total != null ? globalOffset + comments.length < total : pageData.hasMore;
    return {
      trackId,
      mode,
      page: safePage,
      pageSize: safeSize,
      total,
      hasMore,
      items: comments.map((comment) => ({
        id: 0,
        platformCommentId: comment.platformCommentId,
        authorId: comment.platformUserId,
        nickname: comment.nickname,
        avatarUrl: comment.avatarUrl,
        content: comment.content,
        replyTo: comment.replyTo,
        likeCount: comment.likeCount,
        postedAt: comment.postedAt || null,
        isHot: comment.isHot,
      })),
      indexStatus: this.warmer.statusFor(trackId),
    };
  }

  /**
   * 精彩评论聚合：
   * 1. 平台策展热评（`hotComments`，网易云固定只给 15 条上下）；
   * 2. 本地已索引评论按点赞排序补齐（最多 500 条）。
   * 平台接口失败（限流/风控）时只用本地部分，不让整个标签报错。
   */
  private async hotCommentFeed(track: TrackRecord): Promise<BrowseCommentItem[]> {
    const cached = this.hotFeedCache.get(track.id);
    if (cached && Date.now() - cached.at < 3 * 60_000) return cached.items;

    const items: BrowseCommentItem[] = [];
    const seen = new Set<string>();

    const adapter = this.adapters.get(track.platform);
    if (adapter) {
      try {
        const wait = 1_700 - (Date.now() - this.lastBrowseAt);
        if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
        this.lastBrowseAt = Date.now();
        const pageData = await adapter.fetchComments({
          platformTrackId: track.platformTrackId,
          page: 1,
          pageSize: adapter.pageSize,
          mode: 'hot',
        });
        for (const comment of pageData.comments) {
          if (seen.has(comment.platformCommentId)) continue;
          seen.add(comment.platformCommentId);
          items.push({
            id: 0,
            platformCommentId: comment.platformCommentId,
            authorId: comment.platformUserId,
            nickname: comment.nickname,
            avatarUrl: comment.avatarUrl,
            content: comment.content,
            replyTo: comment.replyTo,
            likeCount: comment.likeCount,
            postedAt: comment.postedAt || null,
            isHot: true,
          });
        }
      } catch (error) {
        this.logger.warn('browse.hot_platform_failed', { trackId: track.id, error: String(error) });
      }
    }

    for (const comment of this.store.getTopLikedComments(track.id, 500)) {
      if (seen.has(comment.platformCommentId)) continue;
      seen.add(comment.platformCommentId);
      items.push({
        id: comment.id,
        platformCommentId: comment.platformCommentId,
        authorId: comment.platformUserId,
        nickname: comment.nickname,
        avatarUrl: comment.avatarUrl,
        content: comment.content,
        replyTo: comment.replyTo,
        likeCount: comment.likeCount,
        postedAt: comment.postedAt,
        isHot: comment.isHot,
      });
    }

    const capped = items.slice(0, 500);
    this.hotFeedCache.set(track.id, { at: Date.now(), items: capped });
    return capped;
  }

  /**
   * 重新抓取“最新”页（从第 1 页开始），用于用户手动更新。
   * 与 +10 页预算不同：它会重新读取最新几页，能拿到刚发布的新评论。
   */
  async refreshComments(trackId: number, pages = 3): Promise<{
    trackId: number;
    pages: number;
    added: number;
    updated: number;
    indexStatus: IndexStatus;
  }> {
    const track = this.store.getTrack(trackId);
    if (!track) throw new ApiError('TRACK_NOT_FOUND', '曲目不存在');
    const adapter = this.adapters.get(track.platform);
    if (!adapter) throw new ApiError('ADAPTER_DEGRADED', '当前平台适配器不可用');
    if (this.refreshBusy.has(trackId)) {
      throw new ApiError('COOLDOWN', '正在更新最新评论，请稍候', 2);
    }
    const cooldown = 15_000;
    const last = this.lastRefreshAt.get(trackId) ?? 0;
    const remaining = Math.ceil((last + cooldown - Date.now()) / 1000);
    if (remaining > 0) {
      throw new ApiError('COOLDOWN', `刷新冷却中，还需 ${remaining} 秒`, remaining);
    }

    const safePages = Math.max(1, Math.min(10, Math.floor(pages)));
    this.refreshBusy.add(trackId);
    let added = 0;
    let updated = 0;
    try {
      for (let page = 1; page <= safePages; page += 1) {
        if (page > 1) await new Promise((resolve) => setTimeout(resolve, 1_700));
        const started = performance.now();
        const pageData = await adapter.fetchComments({
          platformTrackId: track.platformTrackId,
          page,
          pageSize: adapter.pageSize,
          mode: 'latest',
        });
        const p = this.store.getProgress(trackId);
        const result = this.writer.writePage({
          track,
          page: pageData,
          progress: {
            direction: 'newest',
            before: p?.newestBefore ?? null,
            offset: null,
            total: pageData.total,
            feedEnd: false,
            closed: pageData.commentsClosed,
            at: Date.now(),
          },
        });
        added += result.inserted;
        updated += result.updated;
        if (page === 1) this.metrics.record('t_firstpage', performance.now() - started);
        this.broadcastIndexStatus(track.id);
        this.handlePageWritten(track.id, result.newEntries);
      }
      // 刷新写的是"最新页"，也会改变已入库范围 → 结束后重算一次再推状态。
      this.store.refreshPostedRange(trackId);
      this.broadcastIndexStatus(track.id);
      this.lastRefreshAt.set(trackId, Date.now());
      this.logger.info('index.refresh', { trackId, pages: safePages, added, updated });
      return {
        trackId,
        pages: safePages,
        added,
        updated,
        indexStatus: this.warmer.statusFor(trackId),
      };
    } finally {
      this.refreshBusy.delete(trackId);
    }
  }

  lockUser(input: { platform: Platform; userId: string; nickname: string }): {
    platformUserId: string;
    nickname: string;
    expiresAt: number;
  } {
    let user = this.store.getUserByPlatformId(input.platform, input.userId);
    // 「精彩评论」直接来自平台、不落库；从那里锁一个尚未索引的用户时，
    // 先补一条 platform_user，否则会误报“没有找到该用户”。
    if (!user) {
      user = this.store.upsertUser({
        platform: input.platform,
        platformUserId: input.userId,
        nickname: input.nickname || `用户 ${input.userId}`,
        lastSeenAt: Date.now(),
      });
    }
    const expiresAt = Date.now() + 7 * 86_400_000;
    const key = `lock.${input.platform}.${normalizeNickname(input.nickname || user.nickname)}`;
    this.store.setSetting(
      key,
      JSON.stringify({ userId: user.platformUserId, nickname: user.nickname, expiresAt }),
    );
    return { platformUserId: user.platformUserId, nickname: user.nickname, expiresAt };
  }

  unlockUser(platform: Platform, nickname: string): void {
    this.store.deleteSetting(`lock.${platform}.${normalizeNickname(nickname)}`);
  }

  private readLock(platform: Platform, normalized: string): { userId: string; nickname: string } | null {
    const raw = this.store.getSetting(`lock.${platform}.${normalized}`);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as { userId?: string; nickname?: string; expiresAt?: number };
      if (!parsed.userId || !parsed.expiresAt || parsed.expiresAt < Date.now()) {
        this.store.deleteSetting(`lock.${platform}.${normalized}`);
        return null;
      }
      return { userId: parsed.userId, nickname: parsed.nickname ?? normalized };
    } catch {
      return null;
    }
  }

  /** 「获取更多」：追加 requests 次请求（每次 Settings.fetchPageSize 条）。 */
  warmIndex(trackId: number, requests: number): ScanJobView {
    const track = this.store.getTrack(trackId);
    if (!track) throw new ApiError('TRACK_NOT_FOUND', '曲目不存在');
    if (this.mem.getStat(trackId).saturated) {
      throw new ApiError('COMMENTS_CLOSED', '索引已饱和，没有更多页面可加');
    }
    return this.scheduler.requestFetch(track, {
      requests: Math.max(1, requests),
      direction: this.settings.fetchDirection,
      label: 'quick',
    });
  }

  /** 用户点击「自动预热」：从 track_progress 的断点继续抓，直到评论区末尾。 */
  startAutoWarm(trackId: number, direction?: 'newest' | 'oldest'): ScanJobView {
    const track = this.store.getTrack(trackId);
    if (!track) throw new ApiError('TRACK_NOT_FOUND', '曲目不存在');
    if (this.mem.getStat(trackId).saturated) {
      throw new ApiError('COMMENTS_CLOSED', '索引已饱和，没有更多页面可获取');
    }
    return this.warmer.startAutoWarm(track, direction ?? this.settings.fetchDirection);
  }

  createScan(trackId: number, mode: ScanMode, maxPages?: number): ScanJobView {
    const track = this.store.getTrack(trackId);
    if (!track) throw new ApiError('TRACK_NOT_FOUND', '曲目不存在');
    if (mode === 'standard' || mode === 'deep') {
      const cooldown = this.settings.cooldownSeconds;
      if (cooldown > 0) {
        const last = Number(this.store.getSetting(`scan.cooldown.${trackId}`) ?? '0');
        const remaining = Math.ceil((last + cooldown * 1000 - Date.now()) / 1000);
        if (remaining > 0) {
          throw new ApiError('COOLDOWN', `深度扫描冷却中，还需 ${remaining} 秒`, remaining);
        }
      }
      this.store.setSetting(`scan.cooldown.${trackId}`, String(Date.now()));
    }
    if (mode === 'deep') {
      return this.scheduler.requestFetch(track, {
        untilEnd: true,
        direction: this.settings.fetchDirection,
        label: 'deep',
      });
    }
    return this.scheduler.requestFetch(track, {
      requests: scanPageLimit(mode, maxPages),
      direction: this.settings.fetchDirection,
      label: mode,
    });
  }

  cancelScan(jobId: number): ScanJobView {
    const job = this.scheduler.cancel(jobId);
    if (!job) throw new ApiError('TRACK_NOT_FOUND', '扫描任务不存在');
    return job;
  }

  getScan(jobId: number): ScanJobView {
    const job = this.scheduler.getJobView(jobId);
    if (!job) throw new ApiError('TRACK_NOT_FOUND', '扫描任务不存在');
    return job;
  }

  recordClientMetric(name: string, ms: number): void {
    this.metrics.record(name, ms);
  }

  /**
   * 手动指定歌曲的名称搜索：q 可以是歌手、歌名或「歌手 歌名」。
   * 同名同歌手的候选按评论总数排序（与自动识别共用同一套逻辑）。
   */
  async searchTracks(platform: Platform, query: string, limit = 8): Promise<TrackCandidate[]> {
    const normalized = query.trim().replace(/\s+/g, ' ');
    if (!normalized) throw new ApiError('INTERNAL', '请输入歌手或歌名', null, 400);
    const adapter = this.adapters.get(platform);
    if (!adapter) throw new ApiError('TRACK_NOT_FOUND', `未注册 ${platform} 适配器`);

    const key = `${platform}\u0000${normalized.toLowerCase()}`;
    const cached = this.trackSearchCache.get(key);
    if (cached && Date.now() - cached.at < 5 * 60_000) {
      return cached.items.slice(0, limit);
    }

    let pending = this.trackSearchInFlight.get(key);
    if (!pending) {
      pending = (async () => {
        const candidates = await adapter.searchTracks(normalized);
        const ordered = await orderDuplicatesByCommentTotal(candidates, {
          commentTotal: adapter.commentTotal
            ? (platformTrackId) => adapter.commentTotal!(platformTrackId)
            : undefined,
        });
        const seen = new Set<string>();
        const unique = ordered.filter((candidate) => {
          if (seen.has(candidate.platformTrackId)) return false;
          seen.add(candidate.platformTrackId);
          return true;
        });
        this.trackSearchCache.set(key, { at: Date.now(), items: unique });
        while (this.trackSearchCache.size > 50) {
          const oldest = this.trackSearchCache.keys().next().value;
          if (oldest === undefined) break;
          this.trackSearchCache.delete(oldest);
        }
        return unique;
      })().finally(() => this.trackSearchInFlight.delete(key));
      this.trackSearchInFlight.set(key, pending);
    }

    const items = await pending;
    return items.slice(0, limit);
  }

  /**
   * 手动指定当前曲目：SMTC 识别不到、或搜索没有拿到原曲时，
   * 用户可以直接粘贴网易云分享链接/歌曲 ID。它只设置索引目标，不播放。
   */
  async lookupTrack(platform: Platform, platformTrackId: string): Promise<TrackCandidate | null> {
    const adapter = this.adapters.get(platform);
    if (!adapter?.lookupTrack) return null;
    try {
      return await adapter.lookupTrack(platformTrackId);
    } catch (error) {
      this.logger.warn('track.lookup_failed', { platform, error: String(error) });
      return null;
    }
  }

  async selectTrack(input: SelectTrackInput): Promise<{
    trackId: number;
    title: string;
    artist: string;
    platformTrackId: string;
  }> {
    let title = input.title.trim();
    let artist = input.artist.trim();
    let album = input.album;
    let durationMs = input.durationMs;
    let coverUrl = input.coverUrl ?? null;

    // 只给了链接/songId 时，用平台详情回显歌名与歌手。
    if (!title || !artist) {
      const detail = await this.lookupTrack(input.platform, input.platformTrackId);
      if (detail) {
        title = title || detail.title;
        artist = artist || detail.artist;
        album = album ?? detail.album ?? undefined;
        durationMs = durationMs ?? detail.durationMs ?? undefined;
        coverUrl = coverUrl ?? detail.coverUrl ?? null;
      }
    }
    if (!title) title = `网易云歌曲 ${input.platformTrackId}`;

    const track = this.store.upsertTrack({
      platform: input.platform,
      platformTrackId: input.platformTrackId,
      title,
      artist,
      album: album ?? null,
      durationMs: durationMs ?? null,
      coverUrl,
      resolvedAt: Date.now(),
    });

    // 记住这次手动选择：强 alias + 弱 alias 都写。
    // 桌面端没有时长，只写强 alias 的话下次还会走搜索、再让用户选一次。
    const selectedAt = Date.now();
    this.store.upsertAlias(aliasHash({ title, artist, durationMs: durationMs ?? null }), track.id, 0.99, selectedAt);
    this.store.upsertAlias(weakAliasHash({ title, artist }), track.id, 0.95, selectedAt);

    this.trackGeneration += 1;
    // 手动换歌也等于切歌：取消上一首的所有抓取动作（断点已落库）。
    if (this.currentTrackId != null) {
      this.scheduler.cancelTrack(this.currentTrackId, 'track_changed');
    }
    this.endedTrackId = null;
    this.currentTrackId = null;
    this.resolveState = 'pending';
    this.confidence = null;
    this.manualNowPlaying = {
      platform: input.platform,
      title,
      artist,
      album: album ?? null,
      durationMs: durationMs ?? null,
      positionMs: 0,
      playing: false,
      coverUrl,
      accent: input.platform === 'qqmusic' ? '#31c27c' : '#e05a5a',
      trackId: null,
      resolveState: 'pending',
      confidence: null,
      playSeconds: 15,
      source: 'manual',
    };
    this.emit({ type: 'track.changed', at: Date.now(), nowPlaying: this.getNowPlaying() });

    this.currentTrackId = track.id;
    this.resolveState = 'resolved';
    this.confidence = 1;
    this.manualNowPlaying = {
      ...this.manualNowPlaying,
      resolveState: 'resolved',
      confidence: 1,
      playSeconds: 15,
    };
    this.emit({
      type: 'track.resolved',
      at: Date.now(),
      trackId: track.id,
      fromAlias: false,
      confidence: 1,
      nowPlaying: this.getNowPlaying(),
    });
    this.warmer.onTrack(track, 15);
    this.warmer.setManualMode(true);
    this.broadcastIndexStatus(track.id);
    this.logger.info('track.manual_selected', {
      trackId: track.id,
      platform: track.platform,
      platformTrackId: track.platformTrackId,
    });
    return {
      trackId: track.id,
      title: track.title,
      artist: track.artist,
      platformTrackId: track.platformTrackId,
    };
  }

  demoControl(input: DemoPlayerInput): NowPlaying {
    if (this.live) {
      throw new ApiError('INTERNAL', '实时模式下不提供演示播放器控制', null, 409);
    }
    switch (input.action) {
      case 'play':
        this.player.play();
        break;
      case 'pause':
        this.player.pause();
        break;
      case 'next':
        this.player.next();
        break;
      case 'select':
        if (!input.trackKey) throw new ApiError('INTERNAL', '缺少 trackKey', null, 400);
        if (!this.player.select(input.trackKey)) throw new ApiError('TRACK_NOT_FOUND', '演示曲目不存在');
        break;
      case 'advance':
        this.player.advance(input.seconds ?? 60);
        break;
      case 'restart':
        this.player.restart();
        break;
    }
    return this.player.snapshot();
  }

  async resetDemo(): Promise<void> {
    if (this.live) {
      throw new ApiError('INTERNAL', '实时模式不提供演示数据重置', null, 409);
    }
    await this.scheduler.reset();
    await new Promise((resolve) => setTimeout(resolve, 60));
    this.store.resetDemoData();
    this.mem.reset();
    this.activeQueries.clear();
    this.currentTrackId = null;
    this.trackGeneration += 1;
    this.player.restart();
    this.logger.info('demo.reset', {});
  }

  getMetrics() {
    return this.metrics.summary();
  }

  get httpPort(): number {
    return this.port;
  }

  get isStarted(): boolean {
    return this.started;
  }
}

export function createApp(options: AppOptions = {}): EarSideApp {
  return new EarSideApp(options);
}
