import { useCallback, useEffect, useRef, useState } from 'react';
import { normalizeNickname } from '../../../packages/core-models/src/index';
import type {
  BootstrapResponse,
  BrowseCommentsResponse,
  CatalogTrack,
  CommentQueryResponse,
  DemoPlayerInput,
  IndexStatus,
  NowPlaying,
  Platform,
  PlaybackControlAction,
  ScanJobView,
  ServerEvent,
  Settings,
  TrackCandidate,
} from '../../../packages/protocol/src/index';
import { api, ApiError, boot } from './api';
import {
  clearRecentQueries,
  readRecentQueries,
  rememberQuery,
  type RecentQuery,
} from './lib/recentQueries';

export interface ToastMessage {
  id: number;
  text: string;
  tone: 'info' | 'success' | 'warn' | 'error';
}

export type ConnectionState = 'connecting' | 'online' | 'reconnecting';

const STILL_MODE = new URLSearchParams(window.location.search).get('still') === '1';

function messageOf(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error) return error.message;
  return String(error);
}

export function useEarSide() {
  const [nowPlaying, setNowPlaying] = useState<NowPlaying | null>(null);
  const [catalog, setCatalog] = useState<CatalogTrack[]>([]);
  const [mode, setMode] = useState<'demo' | 'live'>('demo');
  // 从服务端 /bootstrap 同步实际运行版本号，用于界面展示
  const [version, setVersion] = useState<string>('1.5.3-desktop');
  const [candidates, setCandidates] = useState<TrackCandidate[]>([]);
  const [settings, setSettings] = useState<Settings>({
    autoWarm: true,
    batterySaver: false,
    demoSpeed: 4,
    cooldownSeconds: 600,
    fetchPageSize: 100,
    // 「获取更多」默认：请求 1 次（每次 = 抓取设置里的条数）
    moreRequests: 1,
    fetchDirection: 'newest',
  });
  const [status, setStatus] = useState<IndexStatus | null>(null);
  const [query, setQueryState] = useState(() => {
    const fromUrl = new URLSearchParams(window.location.search).get('q');
    return fromUrl ?? localStorage.getItem('earside.query') ?? '';
  });
  const [sort, setSort] = useState<'recent' | 'hot'>('recent');
  const [result, setResult] = useState<CommentQueryResponse | null>(null);
  const [suggestions, setSuggestions] = useState<{ nickname: string; count: number }[]>([]);
  const [recentQueries, setRecentQueries] = useState<RecentQuery[]>(() => readRecentQueries());
  const [loading, setLoading] = useState(false);
  const [connectionState, setConnectionState] = useState<ConnectionState>('connecting');
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [scanJob, setScanJob] = useState<ScanJobView | null>(null);
  const [compact, setCompactState] = useState(() => localStorage.getItem('earside.compact') === '1');
  const [noticeVisible, setNoticeVisible] = useState(() => {
    const param = new URLSearchParams(window.location.search).get('notice');
    if (param === 'off') return false;
    return localStorage.getItem('earside.notice.v1') !== '1';
  });
  const [hitPulse, setHitPulse] = useState(0);
  const [refreshKey, setRefreshKey] = useState(0);
  const [browseLatest, setBrowseLatest] = useState<BrowseCommentsResponse | null>(null);
  const [browseHot, setBrowseHot] = useState<BrowseCommentsResponse | null>(null);
  const [browseLoading, setBrowseLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [stablePlaying, setStablePlaying] = useState(false);
  const browseSeqRef = useRef(0);

  const queryRef = useRef(query);
  const trackIdRef = useRef<number | null>(null);
  const seqRef = useRef(0);
  const hitsTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const refreshRef = useRef<() => void>(() => {});

  const trackId = nowPlaying?.trackId ?? null;
  queryRef.current = query;
  trackIdRef.current = trackId;

  /*
   * 1.5s 滞回：开播立即响应，暂停必须持续 1.5s 才切到 paused。
   * 连接器/SMTC 在切歌、后台节流时会有单帧抖动，直接驱动动画会闪。
   */
  useEffect(() => {
    const playing = Boolean(nowPlaying?.playing);
    if (playing) {
      setStablePlaying(true);
      return;
    }
    const timer = window.setTimeout(() => setStablePlaying(false), 1_500);
    return () => window.clearTimeout(timer);
  }, [nowPlaying?.playing]);

  const showToast = useCallback((text: string, tone: ToastMessage['tone'] = 'info') => {
    setToast({ id: Date.now(), text, tone });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  const refreshQuery = useCallback(() => {
    setRefreshKey((value) => value + 1);
  }, []);
  refreshRef.current = refreshQuery;

  /* --------------------------------- boot -------------------------------- */

  useEffect(() => {
    let alive = true;
    api
      .bootstrap()
      .then((data: BootstrapResponse) => {
        if (!alive) return;
        setNowPlaying(data.nowPlaying);
        setCatalog(data.catalog);
        setSettings(data.settings);
        setStatus(data.indexStatus);
        setMode(data.mode);
        if (data.version) setVersion(data.version);
      })
      .catch((error: unknown) => {
        if (alive) showToast(`启动失败：${messageOf(error)}`, 'error');
      });
    return () => {
      alive = false;
    };
  }, [showToast]);

  /* ---------------------------------- SSE -------------------------------- */

  useEffect(() => {
    if (STILL_MODE) {
      setConnectionState('online');
      return;
    }
    const source = new EventSource(`${boot.ssePath}?token=${encodeURIComponent(boot.token)}`);
    source.onopen = () => {
      setConnectionState('online');
    };
    source.onerror = () => {
      setConnectionState('reconnecting');
    };

    const onEvent = (raw: Event): void => {
      const message = raw as MessageEvent<string>;
      let event: ServerEvent;
      try {
        event = JSON.parse(message.data) as ServerEvent;
      } catch {
        return;
      }
      switch (event.type) {
        case 'track.changed':
          setNowPlaying(event.nowPlaying);
          setCandidates([]);
          setResult(null);
          setStatus(null);
          setScanJob(null);
          break;
        case 'track.resolved':
          setNowPlaying(event.nowPlaying);
          setCandidates([]);
          api
            .status(event.trackId)
            .then((response) => setStatus(response.status))
            .catch(() => undefined);
          break;
        case 'track.unresolved':
          setNowPlaying(event.nowPlaying);
          setCandidates(event.candidates ?? []);
          showToast(event.reason, 'warn');
          break;
        case 'play.progress':
          setNowPlaying(event.nowPlaying);
          break;
        case 'index.progress':
          if (event.status.trackId == null || event.status.trackId === trackIdRef.current) {
            setStatus(event.status);
          }
          break;
        case 'scan.progress':
          if (event.job.trackId === trackIdRef.current) setScanJob(event.job);
          break;
        case 'scan.done':
          if (event.job.trackId === trackIdRef.current) {
            setScanJob(event.job);
            // 自动抓取（识别/切回触发）完成时不打扰用户；错误仍然提示。
            const auto = event.job.trigger === 'auto';
            if (!auto || event.job.errorCode != null) {
              showToast(
                event.job.errorCode === 'COMMENTS_CLOSED'
                  ? '该歌曲已关闭评论区'
                  : event.job.state === 'done'
                    ? '扫描完成'
                    : '扫描已暂停',
                event.job.errorCode === 'COMMENTS_CLOSED' ? 'warn' : 'success',
              );
            }
          }
          break;
        case 'hits.delta': {
          if (event.trackId !== trackIdRef.current) break;
          if (event.normalized !== normalizeNickname(queryRef.current)) break;
          setStatus(event.status);
          setHitPulse((value) => value + 1);
          showToast(`「${event.nickname}」又出现 ${event.added} 条，索引自己长出来了`, 'success');
          if (hitsTimerRef.current) window.clearTimeout(hitsTimerRef.current);
          hitsTimerRef.current = window.setTimeout(() => refreshRef.current(), 160);
          break;
        }
        case 'system':
          setConnectionState('online');
          break;
      }
    };

    const types: ServerEvent['type'][] = [
      'track.changed',
      'track.resolved',
      'track.unresolved',
      'play.progress',
      'index.progress',
      'scan.progress',
      'scan.done',
      'hits.delta',
      'system',
    ];
    for (const type of types) source.addEventListener(type, onEvent);
    return () => {
      for (const type of types) source.removeEventListener(type, onEvent);
      source.close();
      if (hitsTimerRef.current) window.clearTimeout(hitsTimerRef.current);
    };
  }, [showToast]);

  /* --------------------------------- query ------------------------------- */

  const setQuery = useCallback((value: string) => {
    setQueryState(value);
    localStorage.setItem('earside.query', value);
  }, []);

  const rememberRecent = useCallback((nickname: string) => {
    setRecentQueries(rememberQuery(nickname));
  }, []);

  const clearRecent = useCallback(() => {
    clearRecentQueries();
    setRecentQueries([]);
  }, []);

  useEffect(() => {
    if (trackId == null) return;
    const nickname = query.trim();
    if (!nickname) {
      setResult(null);
      setSuggestions([]);
      return;
    }
    const seq = ++seqRef.current;
    const timer = window.setTimeout(() => {
      setLoading(true);
      void api
        .comments(trackId, { nickname, limit: 50, sort })
        .then((response) => {
          if (seq !== seqRef.current) return;
          setResult(response);
          setStatus(response.indexStatus);
        })
        .catch((error: unknown) => {
          if (seq !== seqRef.current) return;
          showToast(messageOf(error), 'error');
        })
        .finally(() => {
          if (seq === seqRef.current) setLoading(false);
        });
    }, 70);
    return () => window.clearTimeout(timer);
  }, [query, trackId, sort, refreshKey, showToast]);

  // 切歌后先清掉上一首的昵称，避免旧建议短暂串场。
  useEffect(() => {
    setSuggestions([]);
  }, [trackId]);

  useEffect(() => {
    if (trackId == null) return;
    const nickname = query.trim();
    if (!nickname) {
      setSuggestions([]);
      return;
    }
    const timer = window.setTimeout(() => {
      void api
        .suggest(trackId, nickname)
        .then((response) => {
          const normalized = normalizeNickname(nickname);
          setSuggestions(
            response.items
              .filter((item) => normalizeNickname(item.nickname) !== normalized)
              .slice(0, 6),
          );
        })
        .catch(() => undefined);
    }, 120);
    return () => window.clearTimeout(timer);
  }, [query, trackId]);

  /* -------------------------------- actions ------------------------------ */

  const controlPlayer = useCallback(
    async (input: DemoPlayerInput) => {
      try {
        const response = await api.player(input);
        setNowPlaying(response.nowPlaying);
      } catch (error) {
        showToast(messageOf(error), 'error');
      }
    },
    [showToast],
  );

  const controlPlayback = useCallback(
    async (action: PlaybackControlAction) => {
      try {
        await api.control(action);
        if (action === 'toggle') {
          setNowPlaying((prev) => (prev ? { ...prev, playing: !prev.playing } : prev));
        }
      } catch (error) {
        showToast(messageOf(error), 'error');
      }
    },
    [showToast],
  );

  const updateSettings = useCallback(
    async (patch: Partial<Settings>): Promise<Settings | null> => {
      try {
        const response = await api.settings(patch);
        setSettings(response.settings);
        return response.settings;
      } catch (error) {
        showToast(messageOf(error), 'error');
        return null;
      }
    },
    [showToast],
  );

  const startScan = useCallback(
    async (mode: 'standard' | 'deep') => {
      if (trackId == null) return;
      try {
        const response = await api.scan(trackId, mode);
        setScanJob(response.job);
        showToast(mode === 'deep' ? '深度扫描已排入后台队列' : '标准扫描已开始', 'success');
      } catch (error) {
        showToast(messageOf(error), 'warn');
      }
    },
    [trackId, showToast],
  );

  const addBudget = useCallback(
    async (requests: number) => {
      if (trackId == null) return;
      try {
        const response = await api.warm(trackId, requests);
        setScanJob(response.job);
        showToast(`已追加 ${requests} 次请求`, 'success');
      } catch (error) {
        showToast(messageOf(error), 'warn');
      }
    },
    [trackId, showToast],
  );

  const startAutoWarm = useCallback(async () => {
    if (trackId == null) return;
    try {
      const response = await api.autoWarm(trackId, settings.fetchDirection);
      setScanJob(response.job);
      showToast('自动预热已启动，将从断点继续抓取', 'success');
    } catch (error) {
      showToast(messageOf(error), 'warn');
    }
  }, [trackId, settings.fetchDirection, showToast]);

  const cancelScan = useCallback(async () => {
    if (!scanJob) return;
    try {
      const response = await api.cancelScan(scanJob.id);
      setScanJob(response.job);
      showToast('扫描已取消', 'info');
    } catch (error) {
      showToast(messageOf(error), 'error');
    }
  }, [scanJob, showToast]);

  const lockUser = useCallback(
    async (userId: string, nickname: string) => {
      if (!nowPlaying) return;
      try {
        await api.lock(nowPlaying.platform, userId, nickname);
        rememberRecent(nickname);
        showToast(`已锁定「${nickname}」，之后按用户 ID 匹配`, 'success');
        refreshQuery();
      } catch (error) {
        showToast(messageOf(error), 'error');
      }
    },
    [nowPlaying, refreshQuery, rememberRecent, showToast],
  );

  const unlockUser = useCallback(async () => {
    if (!nowPlaying || !query.trim()) return;
    try {
      await api.unlock(nowPlaying.platform, query.trim());
      showToast('已解除锁定，恢复按昵称匹配', 'info');
      refreshQuery();
    } catch (error) {
      showToast(messageOf(error), 'error');
    }
  }, [nowPlaying, query, refreshQuery, showToast]);

  const resetDemo = useCallback(async () => {
    try {
      await api.reset();
      setResult(null);
      setScanJob(null);
      setHitPulse(0);
      refreshQuery();
      showToast('演示数据已重置，索引从 0 开始', 'success');
    } catch (error) {
      showToast(messageOf(error), 'error');
    }
  }, [refreshQuery, showToast]);

  const setCompact = useCallback((next: boolean) => {
    setCompactState(next);
    localStorage.setItem('earside.compact', next ? '1' : '0');
  }, []);

  const dismissNotice = useCallback(() => {
    setNoticeVisible(false);
    localStorage.setItem('earside.notice.v1', '1');
  }, []);

  useEffect(() => {
    setBrowseLatest(null);
    setBrowseHot(null);
  }, [trackId]);

  const loadBrowse = useCallback(
    async (mode: 'latest' | 'hot', page = 1, append = false) => {
      if (trackId == null) return;
      const seq = ++browseSeqRef.current;
      setBrowseLoading(true);
      try {
        const response = await api.browseComments(trackId, page, 50, mode);
        if (seq !== browseSeqRef.current) return;
        setStatus(response.indexStatus);
        const setter = mode === 'hot' ? setBrowseHot : setBrowseLatest;
        setter((previous) =>
          append && previous
            ? { ...response, items: [...previous.items, ...response.items] }
            : response,
        );
      } catch (error) {
        if (seq === browseSeqRef.current) showToast(messageOf(error), 'error');
      } finally {
        if (seq === browseSeqRef.current) setBrowseLoading(false);
      }
    },
    [trackId, showToast],
  );

  const refreshLatest = useCallback(async () => {
    if (trackId == null || refreshing) return;
    setRefreshing(true);
    try {
      const response = await api.refreshComments(trackId, 3);
      setStatus(response.indexStatus);
      setBrowseLatest(null);
      setBrowseHot(null);
      refreshQuery();
      showToast(`已更新最新评论：新增 ${response.added} 条`, 'success');
    } catch (error) {
      showToast(messageOf(error), 'warn');
    } finally {
      setRefreshing(false);
    }
  }, [trackId, refreshing, refreshQuery, showToast]);

  const selectLiveTrack = useCallback(
    async (input: {
      platform: Platform;
      platformTrackId: string;
      title: string;
      artist: string;
      album?: string;
      durationMs?: number;
      coverUrl?: string;
    }) => {
      try {
        const response = await api.selectTrack(input);
        setNowPlaying(response.nowPlaying);
        setCandidates([]);
        setResult(null);
        refreshQuery();
        showToast(`已对齐：${response.track.title || input.title}`, 'success');
        return true;
      } catch (error) {
        showToast(messageOf(error), 'error');
        return false;
      }
    },
    [refreshQuery, showToast],
  );

  const selectDemoTrack = useCallback(
    (key: string) => {
      setResult(null);
      void controlPlayer({ action: 'select', trackKey: key });
    },
    [controlPlayer],
  );

  return {
    nowPlaying,
    catalog,
    mode,
    version,
    candidates,
    settings,
    status,
    query,
    setQuery,
    recentQueries,
    rememberRecent,
    clearRecent,
    sort,
    setSort,
    result,
    suggestions,
    loading,
    connectionState,
    toast,
    scanJob,
    compact,
    setCompact,
    noticeVisible,
    dismissNotice,
    hitPulse,
    trackId,
    controlPlayer,
    controlPlayback,
    updateSettings,
    startScan,
    addBudget,
    startAutoWarm,
    cancelScan,
    lockUser,
    unlockUser,
    resetDemo,
    selectTrack: selectDemoTrack,
    selectLiveTrack,
    browseLatest,
    browseHot,
    browseLoading,
    loadBrowse,
    refreshing,
    stablePlaying,
    refreshLatest,
    refreshQuery,
    showToast,
  };
}
