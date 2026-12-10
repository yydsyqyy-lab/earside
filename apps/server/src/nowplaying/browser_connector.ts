import type { NowPlaying, NowPlayingReport } from '@earside/protocol';
import { unavailableNowPlaying, type NowPlayingEvent, type NowPlayingSource } from './types.js';

type Listener = (kind: NowPlayingEvent, nowPlaying: NowPlaying) => void;

/** 扩展超过 30 秒没有上报才回退 SMTC，避免后台节流造成动画抖动。 */
const CONNECTOR_ACTIVE_TTL_MS = 30_000;

/**
 * 浏览器扩展/桌面连接器的上报源。
 *
 * 它只接收「平台 songId + 元数据」，不做搜索；这是与 SMTC 的最大区别。
 * 连接器超时后由 CompositeNowPlayingSource 自动回退到 SMTC。
 */
export class BrowserConnectorSource implements NowPlayingSource {
  private readonly listeners = new Set<Listener>();
  private current: NowPlaying = unavailableNowPlaying('等待浏览器扩展上报…');
  private lastReportAt = 0;
  private lastProgressAt = 0;
  private lastTrackKey = '';
  private timer: NodeJS.Timeout | null = null;

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      // 仅用于让 UI 的 lastReport 状态有机会刷新；事件由 report() 触发。
    }, 1_000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  isActive(): boolean {
    return this.lastReportAt > 0 && Date.now() - this.lastReportAt < CONNECTOR_ACTIVE_TTL_MS;
  }

  snapshot(): NowPlaying {
    return { ...this.current, playSeconds: Math.max(0, this.current.playSeconds) };
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  report(report: NowPlayingReport): void {
    const now = Date.now();
    const key = `${report.platform}:${report.platformTrackId}`;
    const changed = key !== this.lastTrackKey;
    const positionMs = Math.max(0, report.positionMs ?? 0);
    const next: NowPlaying = {
      platform: report.platform,
      title: report.title || (changed ? '扩展已连接' : this.current.title),
      artist: report.artist || (changed ? '等待网页播放信息' : this.current.artist),
      album: report.album ?? null,
      durationMs: report.durationMs ?? null,
      positionMs,
      playing: report.playing,
      // 进度心跳不一定每次都带封面；同曲目保留上一帧封面，避免图片反复卸载/重载。
      coverUrl: report.coverUrl ?? (changed ? null : this.current.coverUrl),
      accent: report.platform === 'qqmusic' ? '#31c27c' : '#e05a5a',
      trackId: null,
      resolveState: 'pending',
      confidence: null,
      playSeconds: Math.floor(positionMs / 1000),
      source: 'extension',
      sourceApp: report.sourceApp ?? 'browser-extension',
      platformTrackId: report.platformTrackId,
    };

    this.lastReportAt = now;
    this.current = next;
    if (changed) {
      this.lastTrackKey = key;
      this.lastProgressAt = now;
      this.emit('track');
      return;
    }

    if (now - this.lastProgressAt >= 900) {
      this.lastProgressAt = now;
      this.emit('progress');
    }
  }

  private emit(kind: NowPlayingEvent): void {
    const snapshot = this.snapshot();
    for (const listener of this.listeners) listener(kind, snapshot);
  }
}

/**
 * 连接器优先、SMTC/桌面客户端兜底。
 *
 * 规则（2026-12-03 调整）：
 * - 扩展 30 秒内上报过且**在播放** → 连接器独占，避免桌面客户端标题抢走网页端的精确 songId；
 * - 扩展在报但在暂停 → 只有当兜底源正在播**另一首**歌时才让位，
 *   否则会出现在网页端暂停、桌面客户端播放时仍显示网页旧歌的问题；
 * - 扩展停止上报 → 兜底源接管。
 */
export class CompositeNowPlayingSource implements NowPlayingSource {
  private readonly listeners = new Set<Listener>();
  private unsubscribes: Array<() => void> = [];
  private started = false;
  private wasActive = false;
  private watchdog: NodeJS.Timeout | null = null;

  constructor(
    private readonly connector: BrowserConnectorSource,
    private readonly fallback: NowPlayingSource,
  ) {}

  /** 连接器是否应该独占当前曲目。 */
  private connectorOwns(): boolean {
    // 桌面播放器（客户端 / QQ 音乐 / 酷狗）正在播：扩展只在音乐网页里注入，
    // 不可能是它的来源，所以直接否决，不用等连接器的 30 秒 TTL 过期。
    // 注意：桌面来源只是「暂停」时不能否决，否则会压掉正在播放的网页端。
    const fallbackNow = this.fallback.snapshot();
    if (fallbackNow.sessionKind === 'desktop' && fallbackNow.playing) return false;

    if (!this.connector.isActive()) return false;
    const connectorNow = this.connector.snapshot();
    if (connectorNow.playing) return true;
    const fallbackPlayingElsewhere =
      fallbackNow.playing && Boolean(fallbackNow.title) && fallbackNow.title !== connectorNow.title;
    return !fallbackPlayingElsewhere;
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.unsubscribes.push(
      this.connector.subscribe((kind) => {
        if (this.connectorOwns()) this.emit(kind, this.snapshot());
      }),
      this.fallback.subscribe((kind) => {
        if (!this.connectorOwns()) this.emit(kind, this.snapshot());
      }),
    );
    this.connector.start();
    this.fallback.start();
    this.wasActive = this.connectorOwns();
    this.watchdog = setInterval(() => {
      const active = this.connectorOwns();
      if (this.wasActive !== active) {
        // 归属切换：立刻推一帧，让 UI 从扩展切到 SMTC/桌面客户端（或反向）
        this.emit('track', this.snapshot());
      }
      this.wasActive = active;
    }, 1_000);
    this.watchdog.unref?.();
  }

  stop(): void {
    this.connector.stop();
    this.fallback.stop();
    if (this.watchdog) clearInterval(this.watchdog);
    this.watchdog = null;
    for (const unsubscribe of this.unsubscribes) unsubscribe();
    this.unsubscribes = [];
    this.started = false;
    this.wasActive = false;
  }

  /**
   * 当前曲目。
   *
   * 元数据只有 SMTC 一个来源；扩展只补「平台 + songId」（它能看到网页域名）。
   * 只有 SMTC 完全没有曲目时（关闭 / 非 Windows / 没有会话），才退回扩展上报的内容。
   */
  snapshot(): NowPlaying {
    const fallbackNow = this.fallback.snapshot();
    if (!this.connectorOwns()) return fallbackNow;

    const connectorNow = this.connector.snapshot();
    const hasSmtcTrack = Boolean(fallbackNow.title) && !fallbackNow.title.startsWith('未检测到正在播放');
    if (!hasSmtcTrack) return connectorNow;

    return {
      ...fallbackNow,
      // 扩展知道自己在哪个站点，平台比窗口标题推断可靠
      platform: connectorNow.platform,
      platformDetected: true,
      platformTrackId: connectorNow.platformTrackId ?? null,
      source: 'extension',
    };
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  report(report: NowPlayingReport): void {
    this.connector.report(report);
  }

  private emit(kind: NowPlayingEvent, nowPlaying: NowPlaying): void {
    for (const listener of this.listeners) listener(kind, nowPlaying);
  }
}
