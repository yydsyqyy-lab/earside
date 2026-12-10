import type { CommentAdapter, CommentPage } from '@earside/adapters';
import { AdapterError } from '@earside/adapters';
import type { ErrorCode, Platform, ScanJobView } from '@earside/protocol';
import type { EventBus } from '../events.js';
import type { IndexEntry, MemIndex } from '../index/mem_index.js';
import type { IndexWriter } from '../index/writer.js';
import type { Logger } from '../logger.js';
import type { Metrics } from '../metrics.js';
import type { Store, TrackRecord } from '../store/db.js';
import { StoreClosedError } from '../store/db.js';
import { sleep, TokenBucket } from './token_bucket.js';

export type CancelReason = 'user' | 'playback_ended' | 'track_changed' | 'shutdown';
export type ActionKind = 'pages' | 'untilEnd';
export type ActionState = 'queued' | 'running' | 'paused' | 'done' | 'failed' | 'cancelled';

/**
 * 一次抓取动作。只在内存里存在：进程退出即消失。
 * 断点在 store.track_progress 里，与 Action 无关。
 */
export interface FetchAction {
  id: number;
  trackId: number;
  direction: 'newest' | 'oldest';
  kind: ActionKind;
  /** 仅 kind='pages'：剩余请求次数（「获取更多」会追加）。 */
  requestsLeft: number;
  requestsDone: number;
  /** 本次动作从平台取回的条数（仅展示）。 */
  scanned: number;
  state: ActionState;
  errorCode: ErrorCode | null;
  cancelReason: CancelReason | null;
  cancelRequested: boolean;
  controller: AbortController | null;
  /** 仅用于 ScanJobView 兼容：quick / standard / deep。 */
  label: 'quick' | 'standard' | 'deep';
  /** auto = 识别/切回时自动抓（UI 不弹完成 toast）；user = 用户点击。 */
  trigger: 'auto' | 'user';
  startedAt: number;
  updatedAt: number;
}

export interface FetchRequest {
  /** kind='pages' 时的请求次数。 */
  requests?: number;
  /** 抓到 feed 末尾（自动预热）。 */
  untilEnd?: boolean;
  direction?: 'newest' | 'oldest';
  label?: 'quick' | 'standard' | 'deep';
  trigger?: 'auto' | 'user';
}

export interface SchedulerOptions {
  speed: () => number;
  warmAllowed: () => boolean;
  /** 每页请求条数（来自设置，20–100）。 */
  pageSize: () => number;
  logger: Logger;
  metrics: Metrics;
  events: EventBus;
}

const MAX_RECENT = 100;
const DAY_MS = 86_400_000;

/**
 * 扫描调度器：令牌桶、单平台串行、退避、取消。
 *
 * 模型：进度（track_progress，持久）+ Action（内存，瞬态）。
 * 不再有"任务行"，所以取消/切歌/重启都不会留下旧任务。
 */
export class Scheduler {
  private readonly store: Store;
  private readonly mem: MemIndex;
  private readonly writer: IndexWriter;
  private readonly adapters: Map<Platform, CommentAdapter>;
  private readonly options: SchedulerOptions;
  private readonly bucket: TokenBucket;
  /** key = `${trackId}:${direction}`，同一方向同一时刻最多一个动作。 */
  private readonly actions = new Map<string, FetchAction>();
  private readonly queue = new Set<string>();
  /** 最近结束的动作，供 cancel/getJobView 幂等查询。 */
  private readonly recent = new Map<number, FetchAction>();
  private readonly platformPausedUntil = new Map<Platform, number>();
  private readonly pauseTimers = new Map<Platform, NodeJS.Timeout>();
  private nextId = 1;
  private running = false;
  private stopped = false;
  private activeRun: Promise<void> | null = null;
  onPageWritten: ((trackId: number, entries: IndexEntry[]) => void) | null = null;

  constructor(
    store: Store,
    mem: MemIndex,
    writer: IndexWriter,
    adapters: Map<Platform, CommentAdapter>,
    options: SchedulerOptions,
  ) {
    this.store = store;
    this.mem = mem;
    this.writer = writer;
    this.adapters = adapters;
    this.options = options;
    this.bucket = new TokenBucket(0.6, 2, options.speed);
  }

  /* ------------------------------- public -------------------------------- */

  /**
   * 唯一入口：追加/启动一次抓取。
   * 同方向已有动作时合并（追加次数 / 升级成 untilEnd），不会新建第二个。
   */
  requestFetch(track: TrackRecord, opts: FetchRequest = {}): ScanJobView {
    const direction = opts.direction ?? 'newest';
    const key = this.keyOf(track.id, direction);
    const existing = this.actions.get(key);

    if (existing) {
      if (opts.untilEnd) {
        existing.kind = 'untilEnd';
        existing.label = 'deep';
      } else if (existing.kind === 'pages') {
        existing.requestsLeft += Math.max(0, opts.requests ?? 0);
      }
      if (existing.state === 'paused') {
        existing.state = 'queued';
        existing.errorCode = null;
        existing.cancelRequested = false;
        this.queue.add(key);
      }
      // 用户点过之后，这次动作就算"用户发起"，完成时要弹 toast。
      if (opts.trigger === 'user') existing.trigger = 'user';
      existing.updatedAt = Date.now();
      this.emit('progress', existing);
      this.kick();
      return this.actionView(existing);
    }

    const action: FetchAction = {
      id: this.nextId++,
      trackId: track.id,
      direction,
      kind: opts.untilEnd ? 'untilEnd' : 'pages',
      requestsLeft: opts.untilEnd ? 0 : Math.max(1, opts.requests ?? 1),
      requestsDone: 0,
      scanned: 0,
      state: 'queued',
      errorCode: null,
      cancelReason: null,
      cancelRequested: false,
      controller: null,
      label: opts.label ?? (opts.untilEnd ? 'deep' : 'quick'),
      trigger: opts.trigger ?? 'user',
      startedAt: 0,
      updatedAt: Date.now(),
    };
    this.actions.set(key, action);
    this.queue.add(key);
    this.emit('progress', action);
    this.kick();
    return this.actionView(action);
  }

  cancel(actionId: number, reason: CancelReason = 'user'): ScanJobView | null {
    const action = this.byId(actionId);
    if (!action) return null;
    if (action.state === 'done' || action.state === 'failed' || action.state === 'cancelled') {
      return this.actionView(action);
    }
    action.cancelRequested = true;
    action.cancelReason = reason;
    action.controller?.abort();
    // 立即收尾：断点已经落库，不需要等当前请求结束。
    this.settle(action, 'cancelled');
    return this.actionView(action);
  }

  /** 取消某首歌所有方向的动作（播放结束 / 切歌 / 退出时用）。返回取消个数。 */
  cancelTrack(trackId: number, reason: CancelReason): number {
    let cancelled = 0;
    for (const action of [...this.actions.values()]) {
      if (action.trackId !== trackId) continue;
      if (this.cancel(action.id, reason)) cancelled += 1;
    }
    return cancelled;
  }

  hasAction(trackId: number): boolean {
    for (const action of this.actions.values()) {
      if (action.trackId !== trackId) continue;
      if (action.state === 'queued' || action.state === 'running' || action.state === 'paused') return true;
    }
    return false;
  }

  getAction(trackId: number, direction: 'newest' | 'oldest'): FetchAction | null {
    return this.actions.get(this.keyOf(trackId, direction)) ?? null;
  }

  getJobView(actionId: number): ScanJobView | null {
    const action = this.byId(actionId);
    return action ? this.actionView(action) : null;
  }

  platformPauses(): Partial<Record<Platform, number>> {
    const result: Partial<Record<Platform, number>> = {};
    for (const [platform, until] of this.platformPausedUntil) {
      if (until > Date.now()) result[platform] = until;
    }
    return result;
  }

  kick(): void {
    if (this.activeRun || this.stopped) return;
    this.activeRun = this.pump()
      .catch(() => undefined)
      .finally(() => {
        this.activeRun = null;
        if (!this.stopped && this.pickNext()) this.kick();
      });
  }

  pausePlatform(platform: Platform, durationMs: number): void {
    const until = Date.now() + durationMs;
    this.platformPausedUntil.set(platform, until);
    const existing = this.pauseTimers.get(platform);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.platformPausedUntil.delete(platform);
      this.pauseTimers.delete(platform);
      this.resumePaused(platform);
      this.kick();
    }, durationMs);
    timer.unref?.();
    this.pauseTimers.set(platform, timer);
    this.options.logger.warn('scheduler.platform_paused', { platform, durationMs });
  }

  async stop(): Promise<void> {
    this.stopped = true;
    for (const timer of this.pauseTimers.values()) clearTimeout(timer);
    this.pauseTimers.clear();
    for (const action of this.actions.values()) {
      action.cancelRequested = true;
      action.controller?.abort();
    }
    const active = this.activeRun;
    if (active) {
      try {
        await active;
      } catch {
        // pump 内部的错误已经在 action 里处理过
      }
    }
    for (const action of this.actions.values()) {
      if (action.state === 'running' || action.state === 'queued') {
        this.settle(action, 'paused');
      }
    }
  }

  /** 演示重置：停掉当前动作但不关闭调度器。 */
  async reset(): Promise<void> {
    await this.stop();
    this.actions.clear();
    this.queue.clear();
    this.recent.clear();
    this.platformPausedUntil.clear();
    this.stopped = false;
  }

  /* ------------------------------- internal ------------------------------ */

  private keyOf(trackId: number, direction: 'newest' | 'oldest'): string {
    return `${trackId}:${direction}`;
  }

  private byId(actionId: number): FetchAction | null {
    for (const action of this.actions.values()) if (action.id === actionId) return action;
    return this.recent.get(actionId) ?? null;
  }

  private remember(action: FetchAction): void {
    this.recent.set(action.id, { ...action, controller: null });
    while (this.recent.size > MAX_RECENT) {
      const oldest = this.recent.keys().next().value;
      if (oldest === undefined) break;
      this.recent.delete(oldest);
    }
  }

  private actionView(action: FetchAction): ScanJobView {
    const progress = this.store.getProgress(action.trackId);
    const pageSize = Math.max(20, Math.min(100, this.options.pageSize()));
    const feedEnd =
      action.direction === 'newest' ? (progress?.newestEnd ?? false) : (progress?.oldestEnd ?? false);
    const remaining = action.kind === 'pages' ? Math.max(0, action.requestsLeft) : 0;
    return {
      id: action.id,
      trackId: action.trackId,
      mode: action.label,
      state: action.state,
      pagesDone: action.requestsDone,
      maxPages: action.kind === 'pages' ? action.requestsDone + remaining : 0,
      scanned: action.scanned,
      targetComments:
        action.kind === 'pages'
          ? (action.requestsDone + remaining) * pageSize
          : (progress?.platformTotal ?? 0),
      feedEnd,
      total: progress?.platformTotal ?? null,
      truncated: action.state === 'done' && action.kind === 'pages',
      errorCode: action.errorCode,
      trigger: action.trigger,
      updatedAt: action.updatedAt,
    };
  }

  private emit(type: 'progress' | 'done', action: FetchAction): void {
    const event = {
      type: type === 'progress' ? ('scan.progress' as const) : ('scan.done' as const),
      at: Date.now(),
      job: this.actionView(action),
    };
    this.options.events.emit(event);
  }

  private settle(action: FetchAction, state: ActionState, errorCode: ErrorCode | null = null): void {
    if (action.state === state && action.errorCode === errorCode) return;
    action.state = state;
    action.errorCode = errorCode;
    action.updatedAt = Date.now();
    const key = this.keyOf(action.trackId, action.direction);
    this.queue.delete(key);
    if (state === 'queued' || state === 'running' || state === 'paused') {
      this.emit('progress', action);
      return;
    }
    this.actions.delete(key);
    this.remember(action);
    // 动作结束（写库也结束了）→ 重算"已入库评论"的时间范围，再推 done。
    // 进行中的页不会走到这里，所以 UI 的范围只在任务结束时变化。
    try {
      this.store.refreshPostedRange(action.trackId);
    } catch (error) {
      this.options.logger.warn('scheduler.refresh_posted_range_failed', {
        jobId: action.id,
        trackId: action.trackId,
        error: String(error),
      });
    }
    this.emit('done', action);
  }

  private resumePaused(platform: Platform): void {
    for (const action of this.actions.values()) {
      if (action.state !== 'paused' || action.errorCode !== 'RATE_LIMITED') continue;
      const track = this.store.getTrack(action.trackId);
      if (!track || track.platform !== platform) continue;
      action.state = 'queued';
      action.errorCode = null;
      this.queue.add(this.keyOf(action.trackId, action.direction));
      this.emit('progress', action);
    }
  }

  private shouldContinue(action: FetchAction): boolean {
    if (action.cancelRequested) return false;
    return action.kind === 'untilEnd' || action.requestsLeft > 0;
  }

  private pickNext(): FetchAction | null {
    const now = Date.now();
    for (const key of this.queue) {
      const action = this.actions.get(key);
      if (!action) {
        this.queue.delete(key);
        continue;
      }
      if (action.cancelRequested) continue;
      if (action.state !== 'queued' && action.state !== 'running') continue;
      if (!this.shouldContinue(action)) continue;
      const platform = this.store.getTrack(action.trackId)?.platform ?? 'netease';
      const pause = this.platformPausedUntil.get(platform);
      if (pause != null && pause > now) continue;
      if (action.label !== 'standard' && action.label !== 'deep' && !this.options.warmAllowed()) {
        continue;
      }
      return action;
    }
    return null;
  }

  private async pump(): Promise<void> {
    if (this.running || this.stopped) return;
    this.running = true;
    try {
      for (;;) {
        const action = this.pickNext();
        if (!action) break;
        await this.runAction(action);
      }
    } finally {
      this.running = false;
    }
  }

  private async runAction(action: FetchAction): Promise<void> {
    const track = this.store.getTrack(action.trackId);
    if (!track) {
      this.settle(action, 'failed', 'TRACK_NOT_FOUND');
      return;
    }
    const adapter = this.adapters.get(track.platform);
    if (!adapter) {
      this.settle(action, 'failed', 'ADAPTER_DEGRADED');
      return;
    }

    action.state = 'running';
    action.startedAt ||= Date.now();
    action.updatedAt = Date.now();
    this.emit('progress', action);

    let emptyStreak = 0;
    while (this.shouldContinue(action)) {
      if (action.cancelRequested) {
        this.settle(action, 'cancelled');
        break;
      }
      if (this.stopped) {
        this.settle(action, 'paused');
        break;
      }
      const pausedUntil = this.platformPausedUntil.get(track.platform);
      if (pausedUntil != null && pausedUntil > Date.now()) {
        this.settle(action, 'paused', 'RATE_LIMITED');
        break;
      }
      if (action.label !== 'standard' && action.label !== 'deep' && !this.options.warmAllowed()) {
        this.settle(action, 'paused');
        break;
      }
      if (this.mem.getStat(track.id).saturated) {
        this.settle(action, 'done');
        break;
      }

      const pageSize = Math.max(20, Math.min(100, this.options.pageSize()));
      const progress = this.store.ensureProgress(track.id);
      const beforeTime = action.direction === 'oldest' ? 0 : (progress.newestBefore ?? Date.now());
      const offset = action.direction === 'oldest' ? (progress.oldestOffset ?? undefined) : undefined;

      action.controller = new AbortController();
      const signal = action.controller.signal;
      const started = performance.now();
      const page = await this.fetchPage(adapter, track, action, pageSize, beforeTime, offset, signal);
      action.controller = null;
      if (page === null) break;
      if (action.cancelRequested) {
        this.settle(action, 'cancelled');
        break;
      }

      // 空页：不写评论，但也要推进游标/计数，并按方向决定是跳洞还是暂停。
      if (page.comments.length === 0) {
        if (!page.hasMore) {
          this.store.transaction(() =>
            this.store.advanceProgress({
              trackId: track.id,
              direction: action.direction,
              before: action.direction === 'newest' ? beforeTime : null,
              offset: action.direction === 'oldest' ? offset ?? 0 : null,
              total: page.total,
              feedEnd: true,
              closed: page.commentsClosed,
              at: Date.now(),
            }),
          );
          this.mem.setMeta(track.id, {
            saturated: true,
            commentsClosed: page.commentsClosed || this.mem.getStat(track.id).commentsClosed,
            ...(page.total != null ? { total: page.total } : {}),
          });
          this.settle(action, 'done');
          break;
        }
        emptyStreak += 1;
        if (action.direction === 'oldest') {
          if (emptyStreak >= 3) {
            this.options.logger.warn('scheduler.page_holes', {
              jobId: action.id,
              offset,
              emptyStreak,
              action: 'pause_job',
            });
            this.settle(action, 'paused', 'ADAPTER_DEGRADED');
            break;
          }
          const nextOffset = Math.max(0, (page.offset ?? offset ?? 0) - pageSize);
          this.store.transaction(() =>
            this.store.advanceProgress({
              trackId: track.id,
              direction: 'oldest',
              offset: nextOffset,
              total: page.total,
              at: Date.now(),
            }),
          );
          this.consumeRequest(action);
          this.emit('progress', action);
          await sleep(2_500, signal).catch(() => undefined);
          continue;
        }
        if (emptyStreak >= 2) {
          this.options.logger.warn('scheduler.empty_pages', {
            jobId: action.id,
            emptyStreak,
            action: 'pause_platform',
          });
          this.settle(action, 'paused', 'RATE_LIMITED');
          this.pausePlatform(track.platform, 5 * 60_000);
          break;
        }
        const fallback = (progress.newestBefore ?? Date.now()) - DAY_MS;
        this.store.transaction(() =>
          this.store.advanceProgress({
            trackId: track.id,
            direction: 'newest',
            before: fallback,
            total: page.total,
            at: Date.now(),
          }),
        );
        this.consumeRequest(action);
        this.emit('progress', action);
        await sleep(2_500, signal).catch(() => undefined);
        continue;
      }

      emptyStreak = 0;
      const nextBefore =
        action.direction === 'newest'
          ? (page.nextBeforeTime ?? (progress.newestBefore ?? Date.now()) - DAY_MS)
          : null;
      const nextOffset =
        action.direction === 'oldest' ? Math.max(0, (page.offset ?? 0) - pageSize) : null;
      const at = Date.now();

      const result = this.writer.writePage({
        track,
        page,
        progress: {
          direction: action.direction,
          before: nextBefore,
          offset: nextOffset,
          total: page.total,
          feedEnd: !page.hasMore,
          closed: page.commentsClosed,
          at,
        },
      });

      action.requestsDone += 1;
      action.scanned += page.comments.length;
      if (action.kind === 'pages') action.requestsLeft -= 1;
      action.updatedAt = at;
      if (action.requestsDone === 1) {
        this.options.metrics.record('t_firstpage', performance.now() - started);
      }
      this.emit('progress', action);
      if (this.onPageWritten) this.onPageWritten(track.id, result.newEntries);

      if (page.commentsClosed || !page.hasMore) {
        this.settle(action, 'done');
        break;
      }
      if (action.kind === 'pages' && action.requestsLeft <= 0) {
        this.settle(action, 'done');
        break;
      }
    }

    if (action.state === 'running') this.settle(action, 'done');
  }

  private consumeRequest(action: FetchAction): void {
    action.requestsDone += 1;
    if (action.kind === 'pages') action.requestsLeft -= 1;
    action.updatedAt = Date.now();
  }

  private async fetchPage(
    adapter: CommentAdapter,
    track: TrackRecord,
    action: FetchAction,
    pageSize: number,
    beforeTime: number,
    offset: number | undefined,
    signal: AbortSignal,
  ): Promise<CommentPage | null> {
    let retries = 0;
    for (;;) {
      try {
        await this.bucket.take(signal);
        const jitter = this.jitterMs();
        if (jitter > 0) await sleep(jitter, signal);
        return await adapter.fetchComments({
          platformTrackId: track.platformTrackId,
          // 兼容"按 page 翻页"的适配器（demo/浏览）：真实网易云在游标模式下会忽略它。
          page: action.requestsDone + 1,
          pageSize,
          mode: 'latest',
          direction: action.direction,
          beforeTime,
          offset,
          totalHint: this.store.getProgress(track.id)?.platformTotal ?? null,
          signal,
        });
      } catch (error) {
        const caught = error as Error;
        if (action.cancelRequested || caught?.name === 'AbortError') {
          // 退出/停机导致的中断标 paused（可续跑）；用户取消/切歌标 cancelled。
          this.settle(action, action.cancelRequested ? 'cancelled' : 'paused');
          return null;
        }
        const code: ErrorCode = error instanceof AdapterError ? error.code : 'INTERNAL';
        if (code === 'COMMENTS_CLOSED') {
          this.store.transaction(() =>
            this.store.advanceProgress({
              trackId: track.id,
              direction: action.direction,
              feedEnd: true,
              closed: true,
              at: Date.now(),
            }),
          );
          this.mem.setMeta(track.id, { commentsClosed: true, saturated: true, total: 0 });
          this.settle(action, 'done', 'COMMENTS_CLOSED');
          return null;
        }
        if (code === 'RATE_LIMITED' || code === 'AUTH_REQUIRED' || code === 'CAPTCHA') {
          this.settle(action, 'paused', code);
          const retryAfterMs = error instanceof AdapterError ? error.retryAfterMs : null;
          this.pausePlatform(
            track.platform,
            code === 'RATE_LIMITED' ? (retryAfterMs ?? 30 * 60_000) : 10 * 60_000,
          );
          return null;
        }
        retries += 1;
        if (retries >= 4) {
          this.settle(action, 'failed', code);
          return null;
        }
        const backoff = (1000 * 2 ** (retries - 1)) / Math.max(1, this.options.speed());
        this.options.logger.warn('scheduler.retry', {
          jobId: action.id,
          code,
          retry: retries,
          backoffMs: Math.round(backoff),
        });
        await sleep(backoff, signal);
      }
    }
  }

  private jitterMs(): number {
    const speed = Math.max(1, this.options.speed());
    return Math.round((Math.random() * 600) / speed);
  }
}
