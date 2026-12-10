import { secondsToNextPage, warmPageBudget } from '@earside/core-models';
import type { IndexStatus, Settings, WarmState } from '@earside/protocol';
import type { MemIndex } from '../index/mem_index.js';
import type { FetchAction, Scheduler } from '../scheduler/scheduler.js';
import type { Store, TrackRecord } from '../store/db.js';

export interface WarmerDeps {
  scheduler: Scheduler;
  mem: MemIndex;
  store: Store;
  getSettings: () => Settings;
}

/**
 * IndexWarmer：把「播放时长 / 用户点击」翻译成一次抓取动作。
 *
 * 抓取进度在 store.track_progress，动作在 Scheduler 内存里；
 * 这里只负责"什么时候发多少请求"和"给 UI 一个可读的状态"。
 */
export class Warmer {
  private readonly deps: WarmerDeps;
  private currentTrack: TrackRecord | null = null;
  private playSeconds = 0;
  private playing = true;
  private pausedAt: number | null = null;
  private manual = false;
  private fullMode = false;

  constructor(deps: WarmerDeps) {
    this.deps = deps;
  }

  /** 实时模式：识别后先拿 10 次请求，之后由用户点「自动预热」继续全量。 */
  setFullMode(value: boolean): void {
    this.fullMode = value;
  }

  /** 手动启动/续跑自动预热：从 track_progress 的断点继续。 */
  startAutoWarm(track: TrackRecord, direction?: 'newest' | 'oldest') {
    const settings = this.deps.getSettings();
    return this.deps.scheduler.requestFetch(track, {
      untilEnd: true,
      direction: direction ?? settings.fetchDirection,
      label: 'deep',
    });
  }

  /** 手动指定歌曲时没有播放时长，避免把“等待播放”误报给用户。 */
  setManualMode(value: boolean): void {
    if (this.fullMode) return;
    this.manual = value;
  }

  get track(): TrackRecord | null {
    return this.currentTrack;
  }

  onTrack(track: TrackRecord, playSeconds: number): void {
    this.currentTrack = track;
    this.playSeconds = Math.max(0, playSeconds);
    this.pausedAt = null;

    if (this.fullMode) {
      // 首次识别、以及切回一首没抓完的歌：直接全量续抓（与「自动预热」同一个动作）。
      // 已饱和/已关闭就不启动；有动作在跑（或限流暂停）也不重复启动。
      if (this.deps.scheduler.hasAction(track.id)) return;
      const progress = this.deps.store.getProgress(track.id);
      const saturated = progress
        ? progress.closed || progress.newestEnd || progress.oldestEnd
        : this.deps.mem.getStat(track.id).saturated;
      if (saturated) return;
      this.deps.scheduler.requestFetch(track, {
        untilEnd: true,
        direction: this.deps.getSettings().fetchDirection,
        label: 'deep',
        trigger: 'auto',
      });
      return;
    }
    // 网页 demo：首次识别先抓一页，保证一进页面就有数据；之后按播放时长加页。
    if (!this.deps.scheduler.hasAction(track.id) && this.deps.mem.getStat(track.id).indexed === 0) {
      this.deps.scheduler.requestFetch(track, {
        requests: 1,
        direction: this.deps.getSettings().fetchDirection,
        label: 'standard',
      });
    }
    this.grant();
  }

  onProgress(playSeconds: number, playing: boolean): void {
    this.playSeconds = Math.max(0, playSeconds);
    this.playing = playing;
    if (this.fullMode) return;
    if (playing) {
      this.pausedAt = null;
    } else if (this.pausedAt == null) {
      this.pausedAt = Date.now();
    }
    this.grant();
  }

  refresh(): void {
    if (!this.currentTrack || this.fullMode) return;
    this.grant();
  }

  private isPausedTooLong(): boolean {
    if (this.playing || this.pausedAt == null) return false;
    return Date.now() - this.pausedAt > 60_000;
  }

  private warmAllowed(): boolean {
    const settings = this.deps.getSettings();
    if (!settings.autoWarm) return false;
    if (settings.batterySaver) return false;
    if (this.isPausedTooLong()) return false;
    return true;
  }

  allowsWarming(): boolean {
    return this.warmAllowed();
  }

  /** 网页 demo：按播放时长授予页预算（0.6 req/s 的硬约束不变）。 */
  private grant(): void {
    const track = this.currentTrack;
    if (!track) return;
    if (!this.warmAllowed()) return;
    if (this.deps.mem.getStat(track.id).saturated) return;
    if (this.deps.scheduler.hasAction(track.id)) return;

    const settings = this.deps.getSettings();
    const pageSize = Math.max(20, Math.min(100, settings.fetchPageSize));
    const budget = warmPageBudget(this.playSeconds);
    const pagesDone = Math.ceil(this.deps.mem.getStat(track.id).indexed / pageSize);
    if (budget <= pagesDone) return;
    this.deps.scheduler.requestFetch(track, {
      requests: budget - pagesDone,
      direction: settings.fetchDirection,
      label: 'quick',
    });
  }

  /** 当前曲目状态：进度 + 动作 + 设置 → UI 可直接展示的语义。 */
  statusFor(trackId: number | null): IndexStatus {
    const settings = this.deps.getSettings();
    const pageSize = Math.max(20, Math.min(100, settings.fetchPageSize));
    const track =
      trackId == null
        ? null
        : trackId === this.currentTrack?.id
          ? this.currentTrack
          : this.deps.store.getTrack(trackId);
    if (!track) {
      return this.deps.mem.getStatus(null, {
        warming: false,
        warmState: 'idle',
        pausedReason: null,
        pageSize,
      });
    }

    const stat = this.deps.mem.getStat(track.id);
    const progress = this.deps.store.getProgress(track.id);
    const other = settings.fetchDirection === 'newest' ? 'oldest' : 'newest';
    const action =
      this.deps.scheduler.getAction(track.id, settings.fetchDirection) ??
      this.deps.scheduler.getAction(track.id, other);

    const indexed = stat.indexed;
    const pagesDone = indexed > 0 ? Math.ceil(indexed / pageSize) : 0;
    const saturated = progress
      ? progress.closed || progress.newestEnd || progress.oldestEnd
      : stat.saturated;
    const remaining = action?.kind === 'pages' ? Math.max(0, action.requestsLeft) : 0;
    const pagesPlanned = pagesDone + remaining;
    const isCurrent = track.id === this.currentTrack?.id;
    const budget = warmPageBudget(isCurrent ? this.playSeconds : 0);

    let state: WarmState = 'idle';
    let reason: string | null = null;

    if (progress?.closed) {
      state = 'closed';
    } else if (saturated) {
      state = 'saturated';
    } else if (action && (action.state === 'running' || action.state === 'queued')) {
      state = 'heating';
    } else if (action && action.state === 'paused') {
      state = 'paused';
      reason = this.reasonForAction(action);
    } else if (!this.fullMode) {
      // 网页 demo：沿用"播放时长解锁页数"的状态机。
      if (!settings.autoWarm) {
        state = 'off';
        reason = '自动预热已关闭';
      } else if (settings.batterySaver) {
        state = 'paused';
        reason = '省电模式：预热暂停';
      } else if (isCurrent && this.isPausedTooLong()) {
        state = 'paused';
        reason = '播放已暂停超过 60 秒';
      } else if (budget > pagesDone) {
        state = 'heating';
      } else if (pagesDone >= budget && budget < 20) {
        state = 'budget_exhausted';
        const wait = secondsToNextPage(isCurrent ? this.playSeconds : 0, pagesDone, 20);
        reason = wait == null ? null : `再听 ${wait} 秒解锁下一页`;
      } else {
        state = 'heating';
      }
    } else if (indexed === 0) {
      state = 'paused';
      reason = '等待初始抓取（10 次请求）';
    } else {
      state = 'manual';
      reason = `已获取 ${indexed} 条（第 ${pagesDone} 页，每页 ${pageSize} 条），可点「自动预热」继续`;
    }

    if (this.manual && state === 'budget_exhausted') {
      state = 'manual';
      reason = '手动指定模式：可点「获取更多」继续抓取';
    }

    return this.deps.mem.getStatus(track.id, {
      warming: state === 'heating',
      warmState: state,
      pausedReason: reason,
      pageSize,
      pagesDone,
      pagesPlanned,
      postedFrom: progress?.postedFrom ?? null,
      postedTo: progress?.postedTo ?? null,
    });
  }

  private reasonForAction(action: FetchAction): string {
    if (action.errorCode === 'RATE_LIMITED') return '平台限流，冷却后自动继续';
    if (action.errorCode === 'AUTH_REQUIRED') return '平台要求登录/验证';
    if (action.errorCode === 'CAPTCHA') return '触发平台安全验证，请稍后重试';
    if (action.errorCode === 'ADAPTER_DEGRADED') return '评论区分页空洞过多，已暂停';
    if (action.cancelReason === 'playback_ended') return '播放结束，抓取已停止（断点已保存）';
    if (action.cancelReason === 'track_changed') return '已切歌，抓取已停止（断点已保存）';
    return '已暂停';
  }
}
