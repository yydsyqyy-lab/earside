import type { NowPlaying } from '@earside/protocol';

export type NowPlayingEvent = 'track' | 'progress';

/**
 * 只读的当前播放源。它不认识播放控制，也不应该认识：
 * 只负责把「现在播放什么」变成 NowPlaying。
 */
export interface NowPlayingSource {
  start(): void;
  stop(): void;
  snapshot(): NowPlaying;
  subscribe(listener: (kind: NowPlayingEvent, nowPlaying: NowPlaying) => void): () => void;
}

export function unavailableNowPlaying(reason: string): NowPlaying {
  return {
    platform: 'netease',
    title: '未检测到正在播放',
    artist: reason,
    album: null,
    durationMs: null,
    positionMs: 0,
    playing: false,
    coverUrl: null,
    accent: '#e05a5a',
    trackId: null,
    resolveState: 'unresolved',
    confidence: null,
    playSeconds: 0,
    source: 'smtc',
    sourceApp: null,
  };
}
