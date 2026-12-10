import type { DemoTrackSpec } from '@earside/adapters';
import { DEMO_CATALOG, findDemoTrack } from '@earside/adapters';
import type { NowPlaying } from '@earside/protocol';

export type PlayerEvent = 'track' | 'progress';

export class DemoPlayer {
  private spec: DemoTrackSpec;
  private positionMs = 0;
  private playing = true;
  private readonly playSeconds = new Map<string, number>();
  private timer: NodeJS.Timeout | null = null;
  private trackId: number | null = null;
  private resolveState: NowPlaying['resolveState'] = 'pending';
  private confidence: number | null = null;
  private readonly listeners = new Set<(kind: PlayerEvent, nowPlaying: NowPlaying) => void>();

  constructor(initialKey = 'qingtian') {
    this.spec = findDemoTrack(initialKey) ?? DEMO_CATALOG[0]!;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), 1000);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  subscribe(listener: (kind: PlayerEvent, nowPlaying: NowPlaying) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(kind: PlayerEvent): void {
    const snapshot = this.snapshot();
    for (const listener of this.listeners) listener(kind, snapshot);
  }

  private tick(): void {
    if (!this.playing) return;
    this.positionMs += 1000;
    this.playSeconds.set(this.spec.key, (this.playSeconds.get(this.spec.key) ?? 0) + 1);
    if (this.positionMs >= this.spec.durationMs) {
      this.next();
      return;
    }
    this.emit('progress');
  }

  snapshot(): NowPlaying {
    return {
      platform: this.spec.platform,
      title: this.spec.title,
      artist: this.spec.artist,
      album: this.spec.album,
      durationMs: this.spec.durationMs,
      positionMs: Math.min(this.positionMs, this.spec.durationMs),
      playing: this.playing,
      coverUrl: null,
      accent: this.spec.accent,
      trackId: this.trackId,
      resolveState: this.resolveState,
      confidence: this.confidence,
      playSeconds: this.playSeconds.get(this.spec.key) ?? 0,
      source: 'demo',
    };
  }

  current(): DemoTrackSpec {
    return this.spec;
  }

  currentPlaySeconds(): number {
    return this.playSeconds.get(this.spec.key) ?? 0;
  }

  setResolution(trackId: number | null, state: NowPlaying['resolveState'], confidence: number | null): void {
    this.trackId = trackId;
    this.resolveState = state;
    this.confidence = confidence;
  }

  play(): void {
    this.playing = true;
    this.emit('progress');
  }

  pause(): void {
    this.playing = false;
    this.emit('progress');
  }

  select(key: string): boolean {
    const next = findDemoTrack(key);
    if (!next) return false;
    this.spec = next;
    this.positionMs = 0;
    this.trackId = null;
    this.resolveState = 'pending';
    this.confidence = null;
    this.emit('track');
    return true;
  }

  next(): void {
    const index = DEMO_CATALOG.findIndex((item) => item.key === this.spec.key);
    const next = DEMO_CATALOG[(index + 1) % DEMO_CATALOG.length]!;
    this.select(next.key);
  }

  advance(seconds: number): void {
    const delta = Math.max(0, Math.floor(seconds)) * 1000;
    this.positionMs = Math.min(this.spec.durationMs, this.positionMs + delta);
    this.playSeconds.set(this.spec.key, this.currentPlaySeconds() + Math.max(0, Math.floor(seconds)));
    this.emit('progress');
  }

  restart(): void {
    this.playSeconds.clear();
    this.spec = DEMO_CATALOG[0]!;
    this.positionMs = 0;
    this.playing = true;
    this.trackId = null;
    this.resolveState = 'pending';
    this.confidence = null;
    this.emit('track');
  }
}
