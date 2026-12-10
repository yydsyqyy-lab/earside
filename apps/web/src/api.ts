import type {
  BootstrapResponse,
  BootInfo,
  BrowseCommentsResponse,
  CommentQueryResponse,
  DemoPlayerInput,
  IndexStatus,
  NowPlaying,
  Platform,
  PlaybackControlAction,
  RefreshCommentsResponse,
  ScanJobView,
  Settings,
  TrackCandidate,
} from '../../../packages/protocol/src/index';

declare global {
  interface Window {
    __EARSIDE_BOOT__?: BootInfo;
  }
}

export const boot: BootInfo = window.__EARSIDE_BOOT__ ?? {
  token: '',
  port: window.location.port ? Number(window.location.port) : 4317,
  version: 'dev',
  demo: true,
  ssePath: '/api/v1/events',
};

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly retryAfter: number | null;

  constructor(code: string, message: string, status: number, retryAfter: number | null = null) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

async function request<T>(pathname: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('X-EarSide-Token', boot.token);
  if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  const response = await fetch(pathname, { ...init, headers });
  const text = await response.text();
  let payload: unknown = null;
  if (text) {
    try {
      payload = JSON.parse(text) as unknown;
    } catch {
      payload = null;
    }
  }
  if (!response.ok) {
    const body = payload as { code?: string; message?: string; retryAfter?: number } | null;
    throw new ApiError(
      body?.code ?? 'INTERNAL',
      body?.message ?? `请求失败（HTTP ${response.status}）`,
      response.status,
      body?.retryAfter ?? null,
    );
  }
  return payload as T;
}

function queryString(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value != null && value !== '') search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

export const api = {
  bootstrap: () => request<BootstrapResponse>('/api/v1/bootstrap'),
  comments: (
    trackId: number,
    options: { nickname: string; limit?: number; sort?: 'recent' | 'hot' },
  ) =>
    request<CommentQueryResponse>(
      `/api/v1/tracks/${trackId}/comments${queryString({
        nickname: options.nickname,
        limit: options.limit ?? 50,
        sort: options.sort ?? 'recent',
      })}`,
    ),
  suggest: (trackId: number, query: string) =>
    request<{ items: { nickname: string; count: number }[] }>(
      `/api/v1/tracks/${trackId}/suggest${queryString({ q: query })}`,
    ),
  selectTrack: (input: {
    platform: Platform;
    platformTrackId: string;
    title: string;
    artist: string;
    album?: string;
    durationMs?: number;
    coverUrl?: string;
  }) =>
    request<{
      track: { trackId: number; title: string; artist: string; platformTrackId: string };
      nowPlaying: NowPlaying;
    }>('/api/v1/tracks/select', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  lookupTrack: (platform: 'netease' | 'qqmusic', id: string) =>
    request<{ track: TrackCandidate | null }>(
      `/api/v1/tracks/lookup${queryString({ platform, id })}`,
    ),
  searchTracks: (platform: Platform, q: string, limit = 8) =>
    request<{ items: TrackCandidate[] }>(
      `/api/v1/tracks/search${queryString({ platform, q, limit })}`,
    ),
  browseComments: (trackId: number, page: number, pageSize = 50, mode: 'latest' | 'hot' = 'latest') =>
    request<BrowseCommentsResponse>(
      `/api/v1/tracks/${trackId}/comments/browse${queryString({ page, pageSize, mode })}`,
    ),
  refreshComments: (trackId: number, pages = 3) =>
    request<RefreshCommentsResponse>('/api/v1/index/refresh', {
      method: 'POST',
      body: JSON.stringify({ trackId, pages }),
    }),
  status: (trackId: number | null) =>
    request<{ status: IndexStatus }>(
      `/api/v1/index/status${queryString({ trackId: trackId ?? undefined })}`,
    ),
  warm: (trackId: number, requests: number) =>
    request<{ job: ScanJobView }>('/api/v1/index/warm', {
      method: 'POST',
      body: JSON.stringify({ trackId, requests }),
    }),
  autoWarm: (trackId: number, direction?: 'newest' | 'oldest') =>
    request<{ job: ScanJobView }>('/api/v1/index/auto-warm', {
      method: 'POST',
      body: JSON.stringify({ trackId, direction }),
    }),
  scan: (trackId: number, mode: 'standard' | 'deep') =>
    request<{ job: ScanJobView }>('/api/v1/scans', {
      method: 'POST',
      body: JSON.stringify({ trackId, mode }),
    }),
  cancelScan: (jobId: number) =>
    request<{ job: ScanJobView }>(`/api/v1/scans/${jobId}/cancel`, { method: 'POST' }),
  lock: (platform: string, userId: string, nickname: string) =>
    request<{ lock: { platformUserId: string; nickname: string; expiresAt: number } }>(
      '/api/v1/users/lock',
      { method: 'POST', body: JSON.stringify({ platform, userId, nickname }) },
    ),
  unlock: (platform: string, nickname: string) =>
    request<{ ok: true }>('/api/v1/users/unlock', {
      method: 'POST',
      body: JSON.stringify({ platform, nickname }),
    }),
  settings: (patch: Partial<Settings>) =>
    request<{ settings: Settings }>('/api/v1/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  getSettings: () => request<{ settings: Settings }>('/api/v1/settings'),
  player: (input: DemoPlayerInput) =>
    request<{ nowPlaying: NowPlaying }>('/api/v1/demo/player', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  control: (action: PlaybackControlAction) =>
    request<{ ok: boolean }>('/api/v1/nowplaying/control', {
      method: 'POST',
      body: JSON.stringify({ action }),
    }),
  reset: () => request<{ ok: true }>('/api/v1/demo/reset', { method: 'POST' }),
};
