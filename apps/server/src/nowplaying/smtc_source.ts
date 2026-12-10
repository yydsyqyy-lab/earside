import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { NowPlaying, Platform, PlaybackControlAction } from '@earside/protocol';
import { PLATFORMS } from '@earside/protocol';
import type { Logger } from '../logger.js';
import {
  unavailableNowPlaying,
  type NowPlayingEvent,
  type NowPlayingSource,
} from './types.js';

type Listener = (kind: NowPlayingEvent, nowPlaying: NowPlaying) => void;

/** sidecar 写出的状态文件结构（字段与 smtc-sidecar.ps1 一一对应）。 */
interface SidecarState {
  available?: boolean;
  reason?: string;
  appId?: string;
  title?: string;
  artist?: string;
  album?: string;
  durationMs?: number;
  positionMs?: number;
  playing?: boolean;
  /** SMTC 的媒体类型，浏览器普遍报 music，只作诊断。 */
  playbackType?: string;
  /** SMTC 的播放状态（Playing / Paused / Stopped / Closed …）；旧 sidecar 无此字段。 */
  status?: string;
  /** browser / desktop，决定要不要走「浏览器音乐门槛」和扩展短路。 */
  sessionKind?: string;
  /** 来源平台：netease / qqmusic / kugou / unknown。 */
  platform?: string;
  /** true = 平台由 appId 命中；false = 浏览器猜的。 */
  platformDetected?: boolean;
  /** 封面文件名（<sha256>.jpg），没有则为 null。 */
  coverFile?: string | null;
  /** 该会话最近一次内容变化的时间戳，仲裁用。 */
  sessionChangedAt?: number;
  /** 当前会话可用的传输控制能力。 */
  controls?: {
    canPlay?: boolean;
    canPause?: boolean;
    canNext?: boolean;
    canPrevious?: boolean;
  } | null;
  at?: number;
}

export interface SmtcSourceOptions {
  root: string;
  dbPath: string;
  logger: Logger;
  enabled: boolean;
  /** 测试时可关闭 sidecar，只读取预置的 JSON。 */
  sidecar?: boolean;
}

/** 浏览器进程特征：只有这些来源才需要跑「音乐门槛」。 */
const BROWSER_APPS = new Set([
  'msedge',
  'chrome',
  'chromium',
  'firefox',
  'brave',
  'opera',
  'vivaldi',
  '360se',
  '360se6',
  '360chrome',
  '360chromex',
  'qqbrowser',
  'sogouexplorer',
  'ucbrowser',
  'liebao',
  '2345explorer',
  'baidubrowser',
  'maxthon',
  'theworld',
  'huaweibrowser',
  'quarkpc',
  'quarkbrowser',
  'arc',
]);

/** 取 appId 的文件名（去目录、去 .exe、转小写），兼容完整路径与 "chrome.exe" 两种形式。 */
export function appBaseName(appId: string): string {
  const base = appId.split(/[\\/]/).pop() ?? appId;
  return base.toLowerCase().replace(/\.exe$/, '');
}

export function isBrowserAppId(appId: string): boolean {
  if (!appId) return false;
  if (BROWSER_APPS.has(appBaseName(appId))) return true;
  // 包名/特殊形式兜底；注意不要用 chrome 子串，否则会误伤 360chrome。
  return /msedge|firefox|qqbrowser|sogouexplorer|ucbrowser|liebao|2345explorer|baidubrowser|maxthon|theworld|huaweibrowser|quark/i.test(
    appId,
  );
}

/** 只认精确的 Google Chrome，不含 Chromium、Edge、360 极速。 */
export function isChromeAppId(appId: string): boolean {
  if (!appId) return false;
  return appBaseName(appId) === 'chrome' || appBaseName(appId) === 'google chrome';
}

function normalizePlaybackType(value: string | undefined): NowPlaying['playbackType'] {
  const text = (value ?? '').toLowerCase();
  if (text === 'music' || text === 'video' || text === 'image') return text;
  return 'unknown';
}

/** sidecar 的 PlaybackStatus 字符串 → 协议字段；未知/缺失返回 undefined。 */
function normalizePlaybackStatus(value: string | undefined): NowPlaying['playbackStatus'] {
  const text = (value ?? '').toLowerCase();
  if (text === 'playing') return 'Playing';
  if (text === 'paused') return 'Paused';
  if (text === 'stopped') return 'Stopped';
  if (text === 'closed') return 'Closed';
  if (text === 'changing') return 'Changing';
  if (text === 'opened') return 'Opened';
  if (text === 'unknown') return 'Unknown';
  return undefined;
}

/**
 * Windows SMTC 只读源。
 *
 * 链路：PowerShell sidecar 把「仲裁后的一条会话」写进 JSON → 这里每 500ms 读一次。
 * sidecar 负责多会话仲裁、封面落盘、平台识别；这里只做解析、音乐门槛和事件分发。
 */
export class SmtcNowPlayingSource implements NowPlayingSource {
  private readonly options: SmtcSourceOptions;
  private readonly filePath: string;
  private readonly controlPath: string;
  private readonly sidecar: boolean;
  private readonly listeners = new Set<Listener>();
  private child: ChildProcess | null = null;
  private timer: NodeJS.Timeout | null = null;
  private current: NowPlaying = unavailableNowPlaying('正在等待媒体播放会话…');
  private currentKey: string | null = null;
  private playSeconds = 0;
  private lastTick = Date.now();
  private lastProgressAt = 0;
  private lastTrackEmitAt = 0;

  constructor(options: SmtcSourceOptions) {
    this.options = options;
    // 状态文件跟着数据库走：桌面端和网页端各自一个库时，sidecar 不会互相覆盖。
    const dbBase = path.basename(options.dbPath, path.extname(options.dbPath));
    this.filePath = path.join(path.dirname(options.dbPath), `nowplaying-${dbBase}.json`);
    this.controlPath = path.join(path.dirname(options.dbPath), `control-${dbBase}.json`);
    this.sidecar = options.sidecar ?? true;
  }

  start(): void {
    if (process.platform !== 'win32') {
      this.setUnavailable('SMTC 仅支持 Windows；请手动指定歌曲');
      return;
    }
    if (!this.options.enabled) {
      this.setUnavailable('SMTC 已关闭；请手动指定歌曲');
      return;
    }
    if (this.sidecar) {
      const script = path.join(this.options.root, 'scripts', 'smtc-sidecar.ps1');
      if (!fs.existsSync(script)) {
        this.setUnavailable('找不到 SMTC sidecar 脚本');
        this.options.logger.warn('smtc.script_missing', { script });
        return;
      }
      try {
        this.child = spawn(
          'powershell.exe',
          [
            '-NoProfile',
            '-ExecutionPolicy',
            'Bypass',
            '-WindowStyle',
            'Hidden',
            '-File',
            script,
            '-OutFile',
            this.filePath,
            '-ControlFile',
            this.controlPath,
            '-IntervalMs',
            '500',
          ],
          {
            cwd: this.options.root,
            stdio: 'ignore',
            windowsHide: true,
          },
        );
        this.child.on('exit', (code) => {
          this.options.logger.warn('smtc.sidecar_exit', { code });
        });
        this.child.on('error', (error) => {
          this.options.logger.warn('smtc.sidecar_error', { error: String(error) });
          this.setUnavailable('SMTC 启动失败；请手动指定歌曲');
        });
        this.options.logger.info('smtc.started', { file: this.filePath });
      } catch (error) {
        this.options.logger.warn('smtc.spawn_failed', { error: String(error) });
        this.setUnavailable('SMTC 启动失败；请手动指定歌曲');
        return;
      }
    }

    this.lastTick = Date.now();
    this.poll();
    this.timer = setInterval(() => this.poll(), 500);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.child && !this.child.killed) {
      try {
        this.child.kill();
      } catch {
        // ignore
      }
    }
    this.child = null;
  }

  /** 测试/手动刷新：重新读取 sidecar 状态文件。 */
  refresh(): void {
    this.poll();
  }

  /** 把控制命令交给 sidecar；只负责投递，不等待播放器结果。 */
  control(action: PlaybackControlAction): boolean {
    if (!this.options.enabled) return false;
    try {
      fs.writeFileSync(this.controlPath, JSON.stringify({ action, at: Date.now() }), 'utf8');
      return true;
    } catch {
      return false;
    }
  }

  snapshot(): NowPlaying {
    return {
      ...this.current,
      playSeconds: this.playSeconds,
      trackId: null,
      resolveState: this.current.resolveState,
    };
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(kind: NowPlayingEvent): void {
    const snapshot = this.snapshot();
    for (const listener of this.listeners) listener(kind, snapshot);
  }

  private setUnavailable(reason: string): void {
    const next = unavailableNowPlaying(reason);
    const changed =
      this.current.title !== next.title ||
      this.current.artist !== next.artist ||
      this.current.playing !== next.playing;
    this.current = next;
    if (changed && Date.now() - this.lastTrackEmitAt > 300) {
      this.lastTrackEmitAt = Date.now();
      this.currentKey = null;
      this.emit('track');
    }
  }

  /** 封面 URL：sidecar 只写文件名；返回相对路径，由页面按当前 origin 解析。 */
  private coverUrlOf(state: SidecarState): string | null {
    const file = typeof state.coverFile === 'string' ? state.coverFile : '';
    if (!/^[a-f0-9]{64}\.jpg$/.test(file)) return null;
    return `/cover/${file}`;
  }

  /**
   * 平台：优先用 sidecar 判定值，其次按 appId 兜底。
   * 浏览器判定不出来时按网易云处理，并标记 platformDetected=false（UI 显示「推测」）。
   */
  private platformOf(state: SidecarState, appId: string): { platform: Platform; detected: boolean } {
    const raw = (state.platform ?? '').toLowerCase();
    if ((PLATFORMS as readonly string[]).includes(raw)) {
      return { platform: raw as Platform, detected: Boolean(state.platformDetected) };
    }
    if (/qqmusic|qq音乐/i.test(appId)) return { platform: 'qqmusic', detected: true };
    if (/kugou/i.test(appId)) return { platform: 'kugou', detected: true };
    if (/cloudmusic|netease|music\.163/i.test(appId)) return { platform: 'netease', detected: true };
    // 浏览器或未知来源：只能按网易云搜，标成推测
    return { platform: 'netease', detected: false };
  }

  private poll(): void {
    let state: SidecarState;
    try {
      const raw = fs.readFileSync(this.filePath, 'utf8');
      state = JSON.parse(raw) as SidecarState;
    } catch {
      this.setUnavailable('正在等待媒体播放会话…');
      return;
    }

    const fresh = typeof state.at === 'number' && Date.now() - state.at < 5_000;
    if (!fresh) {
      this.setUnavailable('正在等待媒体播放会话…');
      return;
    }

    // 有会话但没有音乐：sidecar 明确告知整帧忽略，服务端保持上一首。
    if (state.reason === 'IGNORED_SOURCE') return;

    const appId = state.appId ?? '';
    // 旧 sidecar 兜底：Chrome 帧一律丢弃（新 sidecar 已在仲裁前过滤）。
    if (state.available && isChromeAppId(appId)) return;
    // 旧 sidecar 兜底：桌面视频帧丢弃（浏览器 PlaybackType 不可信，仍走 Artist 门槛）。
    if (state.available && (state.playbackType ?? '').toLowerCase() === 'video') return;

    if (!state.available || !state.title) {
      const reason =
        state.reason === 'NO_SESSION'
          ? '没有检测到正在播放的媒体；请先播放一首歌'
          : state.reason === 'EMPTY_METADATA'
            ? '播放器没有提供歌曲信息'
            : '正在等待媒体播放会话…';
      this.setUnavailable(reason);
      return;
    }

    const browser = isBrowserAppId(appId);
    // 旧版 sidecar 没有 sessionKind 时按 appId 推断，保证向后兼容。
    const sessionKind: 'browser' | 'desktop' =
      state.sessionKind === 'browser' || (state.sessionKind !== 'desktop' && browser)
        ? 'browser'
        : 'desktop';

    // 浏览器音乐门槛：抖音/B 站这类页面的 Artist 为空。
    // 这不是「媒体不可用」，而是「这条广播不是音乐」：静默丢弃这一帧，
    // 保留上一首音乐的信息与状态（不 emit track/progress，也不动 current/currentKey/playSeconds）。
    if (sessionKind === 'browser' && !(state.artist ?? '').trim()) {
      return;
    }

    const { platform, detected } = this.platformOf(state, appId);
    const source: NowPlaying['source'] = browser ? 'web' : 'smtc';
    const now = Date.now();
    const nextKey = `${state.title}\u0000${state.artist ?? ''}\u0000${appId}`;
    const changed = nextKey !== this.currentKey;
    const coverUrl = this.coverUrlOf(state);
    const playbackType = normalizePlaybackType(state.playbackType);

    if (changed) {
      this.currentKey = nextKey;
      this.playSeconds = 0;
      this.lastTick = now;
      this.current = {
        platform,
        title: state.title,
        artist: state.artist ?? '',
        album: state.album ?? null,
        durationMs: state.durationMs && state.durationMs > 0 ? state.durationMs : null,
        positionMs: state.positionMs ?? 0,
        playing: Boolean(state.playing),
        coverUrl,
        accent: platform === 'qqmusic' ? '#31c27c' : '#e05a5a',
        trackId: null,
        resolveState: 'pending',
        confidence: null,
        playSeconds: 0,
        source,
        sourceApp: appId || null,
        sessionKind,
        platformDetected: detected,
        playbackType,
        playbackStatus: normalizePlaybackStatus(state.status),
        controls: state.controls
          ? {
              canPlay: Boolean(state.controls.canPlay),
              canPause: Boolean(state.controls.canPause),
              canNext: Boolean(state.controls.canNext),
              canPrevious: Boolean(state.controls.canPrevious),
            }
          : null,
      };
      this.lastTrackEmitAt = now;
      this.emit('track');
      return;
    }

    if (state.playing) {
      const delta = Math.max(0, (now - this.lastTick) / 1000);
      if (delta > 0 && delta < 5) this.playSeconds += delta;
    }
    this.lastTick = now;
    this.current = {
      ...this.current,
      album: state.album ?? this.current.album,
      durationMs: state.durationMs && state.durationMs > 0 ? state.durationMs : this.current.durationMs,
      positionMs: state.positionMs ?? this.current.positionMs,
      playing: Boolean(state.playing),
      playSeconds: this.playSeconds,
      coverUrl,
      source,
      sourceApp: appId || this.current.sourceApp,
      sessionKind,
      platformDetected: detected,
      playbackType,
      playbackStatus: normalizePlaybackStatus(state.status) ?? this.current.playbackStatus,
      controls: state.controls
        ? {
            canPlay: Boolean(state.controls.canPlay),
            canPause: Boolean(state.controls.canPause),
            canNext: Boolean(state.controls.canNext),
            canPrevious: Boolean(state.controls.canPrevious),
          }
        : this.current.controls,
    };

    if (now - this.lastProgressAt >= 1_000) {
      this.lastProgressAt = now;
      this.emit('progress');
    }
  }
}
