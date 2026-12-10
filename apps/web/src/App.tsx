import { useCallback, useEffect, useRef, useState } from 'react';
import { formatCount, pageCount } from '../../../packages/core-models/src/index';
import type { NowPlaying, TrackCandidate } from '../../../packages/protocol/src/index';
import { api } from './api';
import { AllComments } from './components/AllComments';
import { CoverageStrip } from './components/CoverageStrip';
import { Diagnostics } from './components/Diagnostics';
import { Results } from './components/Results';
import { SearchBar } from './components/SearchBar';
import {
  CoverArt,
  Equalizer,
  IconChevron,
  IconCollapse,
  IconExpand,
  IconHeader,
  IconLock,
  IconNext,
  IconPause,
  IconPlay,
  IconPrev,
  IconScan,
  IconSearch,
  IconUnlock,
  IconX,
} from './components/Visuals';
import { useEarSide } from './useEarSide';

const PLATFORM_LABEL: Record<string, string> = {
  netease: '网易云音乐',
  qqmusic: 'QQ 音乐',
  kugou: '酷狗音乐',
};

type ManualInput =
  | { kind: 'id'; id: string }
  | { kind: 'query'; q: string };

/** 手动输入分流：链接/纯数字 → songId；其余 → 歌手/歌名搜索。 */
function parseManualInput(value: string): ManualInput | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) return { kind: 'id', id: trimmed };

  const url = trimmed.match(/https?:\/\/[^\s]+/)?.[0];
  if (url) {
    try {
      const id = new URL(url).searchParams.get('id');
      if (id && /^\d+$/.test(id)) return { kind: 'id', id };
    } catch {
      // 不是合法 URL，继续用正则兜底
    }
    const match = url.match(/[?&#]id=(\d+)/) ?? url.match(/song\?id=(\d+)/);
    if (match?.[1]) return { kind: 'id', id: match[1] };
  }

  return { kind: 'query', q: trimmed };
}

export default function App() {
  const state = useEarSide();
  const {
    settings,
    nowPlaying,
    catalog,
    mode,
    version,
    candidates,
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
    addBudget,
    startAutoWarm,
    cancelScan,
    lockUser,
    unlockUser,
    controlPlayback,
    resetDemo,
    selectTrack,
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
    updateSettings,
  } = state;

  const searchRef = useRef<HTMLInputElement>(null);
  const playbackControls = nowPlaying?.controls ?? null;
  const [view, setView] = useState<'search' | 'all' | 'hot'>(() => {
    const value = new URLSearchParams(window.location.search).get('view');
    return value === 'all' || value === 'hot' ? value : 'search';
  });
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [manualInput, setManualInput] = useState('');
  const [manualTitle, setManualTitle] = useState('');
  const [manualArtist, setManualArtist] = useState('');
  const [manualPreview, setManualPreview] = useState<TrackCandidate | null>(null);
  const [manualBusy, setManualBusy] = useState(false);
  const [manualCandidates, setManualCandidates] = useState<TrackCandidate[]>([]);
  const [manualSearching, setManualSearching] = useState(false);
  const [manualError, setManualError] = useState('');
  const [manualPreciseOpen, setManualPreciseOpen] = useState(false);
  const manualSeqRef = useRef(0);
  const scrollRef = useRef<HTMLDivElement>(null);

  const closeManual = useCallback((): void => {
    setManualOpen(false);
    setView('search');
    setManualInput('');
    setManualTitle('');
    setManualArtist('');
    setManualPreview(null);
    setManualCandidates([]);
    setManualError('');
    setManualPreciseOpen(false);
    setManualSearching(false);
  }, []);

  const escState = useRef({ showDiagnostics, manualOpen, query, view, compact });
  escState.current = { showDiagnostics, manualOpen, query, view, compact };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // 中文输入法组词中的 Esc / 方向键属于 IME，不抢
      if (event.isComposing || event.keyCode === 229) return;

      if (event.key === 'Escape') {
        const state = escState.current;
        if (state.showDiagnostics) {
          setShowDiagnostics(false);
          return;
        }
        if (state.manualOpen) {
          closeManual();
          return;
        }
        if (
          state.view === 'search' &&
          state.query &&
          document.activeElement === searchRef.current
        ) {
          setQuery('');
          searchRef.current?.focus();
          return;
        }
        if (!state.compact) setCompact(true);
        return;
      }

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setShowDiagnostics(false);
        setCompact(false);
        setView('search');
        window.setTimeout(() => searchRef.current?.focus(), 60);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [closeManual, setCompact, setQuery]);

  // 切换视图 / 查询 / 排序后回到列表顶部，避免停留在上一屏的中段。
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, [view, query, sort, trackId]);

  useEffect(() => {
    const parsed = parseManualInput(manualInput);
    if (!parsed || parsed.kind !== 'id') {
      setManualPreview(null);
      return;
    }
    const id = parsed.id;
    let alive = true;
    const timer = window.setTimeout(() => {
      void api
        .lookupTrack('netease', id)
        .then((response) => {
          if (!alive) return;
          setManualPreview(response.track);
          if (response.track) {
            setManualTitle(response.track.title);
            setManualArtist(response.track.artist);
          }
        })
        .catch(() => undefined);
    }, 350);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [manualInput]);

  // 名称输入：600ms 防抖联想，点候选直接选歌；ID / 链接不触发搜索。
  useEffect(() => {
    const seq = ++manualSeqRef.current;
    const parsed = parseManualInput(manualInput);
    if (
      !manualOpen ||
      mode !== 'live' ||
      !parsed ||
      parsed.kind !== 'query' ||
      parsed.q.trim().length < 2
    ) {
      setManualCandidates([]);
      setManualSearching(false);
      return;
    }

    setManualSearching(true);
    setManualError('');
    const timer = window.setTimeout(() => {
      void api
        .searchTracks('netease', parsed.q.trim(), 6)
        .then((response) => {
          if (seq !== manualSeqRef.current) return;
          setManualCandidates(response.items);
          if (response.items.length === 0) {
            setManualError('没有搜到这首歌，试试「歌手 歌名」或粘贴链接 / ID');
          }
        })
        .catch((error: unknown) => {
          if (seq !== manualSeqRef.current) return;
          setManualCandidates([]);
          setManualError(error instanceof Error ? error.message : '搜索失败，请稍后重试');
        })
        .finally(() => {
          if (seq === manualSeqRef.current) setManualSearching(false);
        });
    }, 600);

    return () => window.clearTimeout(timer);
  }, [manualInput, manualOpen, mode]);

  useEffect(() => {
    if (trackId == null) return;
    if (view === 'hot') {
      if (!browseHot) void loadBrowse('hot', 1, false);
      return;
    }
    if (view === 'all') {
      if (!browseLatest) void loadBrowse('latest', 1, false);
      return;
    }
    // 首页也预热一次精彩评论，让标签上的数量提示一进页面就有值。
    if (!browseHot) void loadBrowse('hot', 1, false);
  }, [view, trackId, loadBrowse, browseHot, browseLatest]);

  const activeScan =
    scanJob && scanJob.trackId === trackId && ['queued', 'running', 'paused'].includes(scanJob.state)
      ? scanJob
      : null;
  // 页数一律按"当前每次请求条数"换算：改设置后进度立即重算，和诊断页口径一致。
  const scanPageSize = Math.max(20, Math.min(100, settings.fetchPageSize));
  const scanDonePages = activeScan ? pageCount(activeScan.scanned, scanPageSize) : 0;
  const scanPlannedPages = activeScan ? pageCount(activeScan.targetComments, scanPageSize) : 0;
  const scanPercent =
    scanPlannedPages > 0 ? Math.min(100, (scanDonePages / scanPlannedPages) * 100) : 0;
  const closed = status?.commentsClosed ?? false;
  const hits = result?.totalHits ?? 0;
  const demoKey =
    catalog.find((track) => track.title === nowPlaying?.title && track.artist === nowPlaying?.artist)
      ?.key ?? catalog[0]?.key ?? '';
  const browseData = view === 'hot' ? browseHot : browseLatest;
  const browseTotal = browseData?.total ?? null;

  const commitCandidate = async (candidate: TrackCandidate): Promise<boolean> => {
    setManualPreview(candidate);
    const ok = await selectLiveTrack({
      platform: candidate.platform,
      platformTrackId: candidate.platformTrackId,
      title: candidate.title,
      artist: candidate.artist,
      album: candidate.album ?? undefined,
      durationMs: candidate.durationMs ?? undefined,
      coverUrl: candidate.coverUrl ?? undefined,
    });
    if (ok) closeManual();
    return ok;
  };

  const submitManual = async (): Promise<void> => {
    if (manualBusy) return;
    const typedTitle = manualTitle.trim();
    const typedArtist = manualArtist.trim();
    let parsed = parseManualInput(manualInput);

    // 顶部输入框为空时，允许直接用「歌曲名 / 歌手」两个输入框搜索。
    if (!parsed && (typedTitle || typedArtist)) {
      parsed = { kind: 'query', q: [typedTitle, typedArtist].filter(Boolean).join(' ') };
    }
    if (!parsed) {
      setManualError('请粘贴网易云链接 / 歌曲 ID，或输入歌手、歌名');
      return;
    }

    setManualBusy(true);
    setManualError('');
    try {
      // ID/链接：完全保持现有行为，只把预览到的封面一起带上。
      if (parsed.kind === 'id') {
        const ok = await selectLiveTrack({
          platform: 'netease',
          platformTrackId: parsed.id,
          title: typedTitle,
          artist: typedArtist,
          coverUrl: manualPreview?.coverUrl ?? undefined,
        });
        if (ok) closeManual();
        return;
      }

      // 名称：优先用已经联想出来的候选，避免盲选第一条。
      let candidates = manualCandidates;
      if (candidates.length === 0) {
        const response = await api.searchTracks('netease', parsed.q, 8);
        candidates = response.items;
        setManualCandidates(candidates);
      }

      if (candidates.length === 0) {
        setManualError('没有搜到这首歌，试试「歌手 歌名」或粘贴链接 / ID');
        return;
      }
      if (candidates.length > 1) {
        setManualError(`找到 ${candidates.length} 首，请在候选里点选一首`);
        return;
      }
      await commitCandidate(candidates[0] as TrackCandidate);
    } catch (error) {
      setManualError(error instanceof Error ? error.message : '手动指定失败，请稍后重试');
    } finally {
      setManualBusy(false);
    }
  };

  const chooseCandidate = async (candidate: TrackCandidate): Promise<void> => {
    await selectLiveTrack({
      platform: candidate.platform,
      platformTrackId: candidate.platformTrackId,
      title: candidate.title,
      artist: candidate.artist,
      album: candidate.album ?? undefined,
      durationMs: candidate.durationMs ?? undefined,
      coverUrl: candidate.coverUrl ?? undefined,
    });
  };

  const pickPossible = (nickname: string): void => {
    rememberRecent(nickname);
    setQuery(nickname);
    refreshQuery();
    window.setTimeout(() => searchRef.current?.focus(), 30);
  };

  const searchNickname = (nickname: string): void => {
    rememberRecent(nickname);
    setView('search');
    setQuery(nickname);
    refreshQuery();
    window.setTimeout(() => searchRef.current?.focus(), 30);
  };

  // 在「全部 / 精彩评论」里锁定一个人后，直接切回检索看 TA 在本曲的已索引评论。
  const lockAndView = (userId: string, nickname: string): void => {
    void lockUser(userId, nickname);
    if (view !== 'search') searchNickname(nickname);
  };

  const submitSearch = (): void => {
    const trimmed = query.trim();
    if (!trimmed) {
      searchRef.current?.focus();
      return;
    }
    rememberRecent(trimmed);
    refreshQuery();
  };

  return (
    <div className="stage">
      <div className="aurora" aria-hidden="true">
        <span className="aurora__a" />
        <span className="aurora__b" />
        <span className="aurora__grid" />
      </div>

      <main className="layout layout--single">
        <section className="panel-wrap" aria-label="侧耳悬浮窗">
          <div
            className={`panel panel--main ${compact ? 'panel--compact' : ''}`}
            style={{ ['--cover-accent' as string]: nowPlaying?.accent ?? '#f0b45f' }}
          >
            <div className="panel__chrome">
              <span className="panel__brand">
                <IconHeader size={17} />
                <b>侧耳</b>
                <small>EarSide</small>
              </span>
              <span
                className={`conn conn--${connectionState}`}
                title={
                  connectionState === 'online'
                    ? '本地服务已连接 · 只读公开评论，数据只留本机'
                    : connectionState === 'reconnecting'
                      ? '本地服务连接中断，正在自动重连；索引与命中计数可能延迟'
                      : '正在连接本地服务'
                }
                aria-label={
                  connectionState === 'online'
                    ? '本地服务已连接'
                    : connectionState === 'reconnecting'
                      ? '本地服务重连中'
                      : '本地服务连接中'
                }
              >
                <i />
                {connectionState !== 'online' && (
                  <span>{connectionState === 'connecting' ? '连接中…' : '重连中…'}</span>
                )}
              </span>
              <button
                type="button"
                className="icon-btn icon-btn--quiet"
                onClick={() => setShowDiagnostics(true)}
                title="设置与诊断"
              >
                <IconScan size={16} />
              </button>
              <button
                type="button"
                className="icon-btn icon-btn--quiet"
                onClick={() => setCompact(!compact)}
                title={compact ? '展开（Ctrl+K）' : '收起（Esc）'}
              >
                {compact ? <IconExpand /> : <IconCollapse />}
              </button>
            </div>

            {noticeVisible && !compact && (
              <div className="notice">
                <IconLock size={14} />
                <p>
                  <b>首次使用声明</b> 仅检索你可见的公开评论；不保存他人身份到云端、不导出、不做跨平台关联。
                </p>
                <button type="button" onClick={dismissNotice}>
                  知道了
                </button>
              </div>
            )}

            <div className="now">
              <CoverArt
                title={nowPlaying?.title ?? '侧耳'}
                accent={nowPlaying?.accent ?? '#f0b45f'}
                coverUrl={nowPlaying?.coverUrl ?? null}
                size={54}
                spinning={stablePlaying}
              />
              <div className="now__meta">
                <div className="now__title">
                  <h2 title={nowPlaying?.title ?? '等待播放器…'}>
                    {nowPlaying?.title ?? '等待播放器…'}
                  </h2>
                  <Equalizer active={stablePlaying} />
                </div>
                <div className="now__sub">
                  <span>{nowPlaying?.artist || '—'}</span>
                  {nowPlaying && (
                    <span className="platform-pill">
                      {PLATFORM_LABEL[nowPlaying.platform] ?? nowPlaying.platform}
                      {/* 浏览器来源推断不出平台时（SMTC 没有 URL），标注为推测 */}
                      {nowPlaying.platformDetected === false ? '（推测）' : ''}
                    </span>
                  )}
                  {nowPlaying &&
                    (nowPlaying.source === 'manual' ||
                      nowPlaying.resolveState !== 'resolved') && (
                      <span className="now__state">
                        {nowPlaying.source === 'manual'
                          ? '手动指定'
                          : nowPlaying.resolveState === 'pending'
                            ? '对齐中'
                            : '未对齐'}
                      </span>
                    )}
                </div>
              </div>
              <div className="now__right">
                {playbackControls && (
                  <div className="now__controls">
                    <button
                      type="button"
                      className="icon-btn icon-btn--quiet"
                      disabled={!playbackControls.canPrevious}
                      onClick={() => void controlPlayback('previous')}
                      title="上一首"
                      aria-label="上一首"
                    >
                      <IconPrev size={15} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn icon-btn--quiet"
                      disabled={
                        nowPlaying?.playing
                          ? !playbackControls.canPause
                          : !playbackControls.canPlay
                      }
                      onClick={() => void controlPlayback('toggle')}
                      title={nowPlaying?.playing ? '暂停' : '播放'}
                      aria-label={nowPlaying?.playing ? '暂停' : '播放'}
                    >
                      {nowPlaying?.playing ? <IconPause size={15} /> : <IconPlay size={15} />}
                    </button>
                    <button
                      type="button"
                      className="icon-btn icon-btn--quiet"
                      disabled={!playbackControls.canNext}
                      onClick={() => void controlPlayback('next')}
                      title="下一首"
                      aria-label="下一首"
                    >
                      <IconNext size={15} />
                    </button>
                  </div>
                )}
                <span key={hitPulse} className={`hits ${hitPulse > 0 ? 'hits--pulse' : ''}`}>
                  <b>{formatCount(hits)}</b>
                  <small>命中</small>
                </span>
              </div>
            </div>

            {mode === 'demo' && catalog.length > 0 && !compact && (
              <div className="demo-bar">
                <span>演示曲目</span>
                <select value={demoKey} onChange={(event) => selectTrack(event.target.value)}>
                  {catalog.map((track) => (
                    <option key={track.key} value={track.key}>
                      {track.title} · {track.artist}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {!compact && (
              <>
                <div className="view-tabs" role="tablist" aria-label="视图">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={view === 'search'}
                    className={view === 'search' ? 'is-on' : ''}
                    onClick={() => setView('search')}
                  >
                    <IconSearch size={14} /> 昵称检索
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={view === 'all'}
                    className={view === 'all' ? 'is-on' : ''}
                    onClick={() => setView('all')}
                  >
                    全部评论
                    {status?.total != null && <small>{formatCount(status.total)}</small>}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={view === 'hot'}
                    className={view === 'hot' ? 'is-on' : ''}
                    onClick={() => setView('hot')}
                  >
                    精彩评论
                    {browseHot?.total != null && <small>{formatCount(browseHot.total)}</small>}
                  </button>
                </div>

                {view === 'search' && (
                  <SearchBar
                    value={query}
                    onChange={setQuery}
                    onPick={pickPossible}
                    onSubmit={submitSearch}
                    suggestions={suggestions}
                    recent={recentQueries}
                    inputRef={searchRef}
                    searching={loading}
                    resultNormalized={result?.normalized ?? null}
                    placeholder={
                      mode === 'live'
                        ? '输入昵称，查真实网易云评论…'
                        : '输入昵称，查这首歌的评论区…'
                    }
                  />
                )}

                {view === 'search' && mode === 'live' && candidates.length > 0 && (
                  <section className="candidate-panel" aria-label="候选曲目">
                    <div className="candidate-panel__head">
                      <b>找到 {candidates.length} 个可能曲目</b>
                      <span>选择后开始索引真实评论</span>
                    </div>
                    {candidates.map((candidate) => (
                      <button
                        type="button"
                        key={`${candidate.platform}-${candidate.platformTrackId}`}
                        className="candidate"
                        onClick={() => void chooseCandidate(candidate)}
                      >
                        <span className="candidate__meta">
                          <b>{candidate.title}</b>
                          <small>
                            {candidate.artist || '未知歌手'}
                            {candidate.album ? ` · ${candidate.album}` : ''}
                          </small>
                        </span>
                        <em>选择</em>
                      </button>
                    ))}
                  </section>
                )}

                {mode === 'live' && !trackId && !manualOpen && (
                  <div className="live-fallback">
                    <div>
                      <b>{nowPlaying?.title ?? '未检测到正在播放'}</b>
                      <p>{nowPlaying?.artist || '在网易云桌面端播放，或手动指定歌曲'}</p>
                    </div>
                    <button type="button" className="btn btn--primary" onClick={() => setManualOpen(true)}>
                      手动指定歌曲
                    </button>
                  </div>
                )}

                {mode === 'live' && manualOpen && (
                  <div className="manual-form">
                    <div className="manual-form__head">
                      <b>手动指定网易云歌曲</b>
                      <button type="button" onClick={closeManual} aria-label="关闭">
                        <IconX size={14} />
                      </button>
                    </div>
                    <div className="manual-form__search">
                      <input
                        className="manual-form__input"
                        value={manualInput}
                        onChange={(event) => {
                          setManualInput(event.target.value);
                          setManualError('');
                        }}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') {
                            event.preventDefault();
                            void submitManual();
                          }
                        }}
                        placeholder="粘贴网易云链接 / 歌曲 ID，或输入歌手、歌名"
                        spellCheck={false}
                      />
                      {manualSearching && <span className="spinner" aria-label="搜索中" />}
                    </div>

                    {manualPreview && (
                      <div className="manual-preview">
                        {manualPreview.coverUrl && (
                          <img
                            className="manual-preview__cover"
                            src={manualPreview.coverUrl}
                            alt=""
                            loading="lazy"
                          />
                        )}
                        <span>已匹配</span>
                        <b>{manualPreview.title}</b>
                        <small>
                          {manualPreview.artist || '未知歌手'}
                          {manualPreview.album ? ` · ${manualPreview.album}` : ''}
                        </small>
                      </div>
                    )}

                    {manualCandidates.length > 0 && (
                      <div className="manual-candidates" role="listbox" aria-label="候选曲目">
                        {manualCandidates.map((candidate) => (
                          <button
                            type="button"
                            key={`${candidate.platform}-${candidate.platformTrackId}`}
                            className="candidate"
                            role="option"
                            aria-selected="false"
                            disabled={manualBusy}
                            onClick={() => void commitCandidate(candidate)}
                          >
                            <span className="candidate__meta">
                              <b>{candidate.title}</b>
                              <small>
                                {candidate.artist || '未知歌手'}
                                {candidate.album ? ` · ${candidate.album}` : ''}
                              </small>
                            </span>
                            <em>选择</em>
                          </button>
                        ))}
                      </div>
                    )}

                    {manualError && (
                      <p className="manual-form__error" role="status">
                        {manualError}
                      </p>
                    )}

                    <button
                      type="button"
                      className="manual-form__precise-toggle"
                      aria-expanded={manualPreciseOpen}
                      onClick={() => setManualPreciseOpen((value) => !value)}
                    >
                      {manualPreciseOpen ? '收起精确指定' : '精确指定歌名 / 歌手'}
                    </button>

                    {manualPreciseOpen && (
                      <div className="manual-form__row">
                        <input
                          className="manual-form__input"
                          value={manualTitle}
                          onChange={(event) => setManualTitle(event.target.value)}
                          placeholder="歌曲名"
                        />
                        <input
                          className="manual-form__input"
                          value={manualArtist}
                          onChange={(event) => setManualArtist(event.target.value)}
                          placeholder="歌手"
                        />
                      </div>
                    )}

                    <div className="manual-form__actions">
                      <span>只读取公开评论，不会播放或控制播放</span>
                      <button
                        type="button"
                        className="btn btn--primary"
                        onClick={() => void submitManual()}
                        disabled={
                          manualBusy || manualSearching || manualCandidates.length > 1
                        }
                      >
                        {manualBusy
                          ? '处理中…'
                          : manualPreview
                            ? '用这首开始索引'
                            : manualCandidates.length === 1
                              ? '用候选开始索引'
                              : manualCandidates.length > 1
                                ? '请在候选里选择'
                                : '搜索并选择'}
                      </button>
                    </div>
                  </div>
                )}

                {view === 'search' && <CoverageStrip status={status} />}

                {result?.lockedUserId && (
                  <div className="locked-banner">
                    <IconLock size={14} />
                    <span>
                      已锁定「{query.trim() || '该用户'}」
                      {result.renamed ? '（已改名，仍按用户 ID 命中）' : ''}
                      · 仅匹配已索引评论
                    </span>
                    <button type="button" onClick={() => void unlockUser()}>
                      <IconUnlock size={13} /> 解除
                    </button>
                  </div>
                )}

                {view !== 'search' && (
                  <>
                    <div className="browse-header">
                      <div>
                        <strong>{view === 'hot' ? '精彩评论' : '全部评论'}</strong>
                        <span>
                          {view === 'hot'
                            ? `共 ${formatCount(browseTotal ?? 0)} 条`
                            : `共 ${
                                browseTotal == null ? '未知' : formatCount(browseTotal)
                              } 条 · 已加载 ${formatCount(browseData?.items.length ?? 0)} 条`}
                        </span>
                      </div>
                      <span className="browse-header__page">
                        第 {formatCount(browseData?.page ?? 1)} 页
                      </span>
                    </div>
                    <p className="browse-note">
                      {view === 'hot'
                        ? '平台返回的精彩评论，按点赞/热度排序。'
                        : '按最新页浏览，每次 50 条；热门歌不会一次性全部下载。'}
                    </p>
                  </>
                )}

                <div className="panel__scroll" ref={scrollRef}>
                  {view === 'search' ? (
                    <Results
                      query={query}
                      result={result}
                      status={status}
                      loading={loading}
                      sort={sort}
                      onSort={setSort}
                      onLock={lockAndView}
                      onUnlock={() => void unlockUser()}
                      onPickPossible={pickPossible}
                    />
                  ) : (
                    <AllComments
                      data={browseData}
                      loading={browseLoading}
                      lockedUserId={result?.lockedUserId ?? null}
                      onLock={lockAndView}
                      onUnlock={() => void unlockUser()}
                      onSearchNickname={searchNickname}
                      onLoadMore={() => {
                        // 两个标签都要能继续翻页：全部评论走 latest，精彩评论走 hot。
                        if (view === 'all') {
                          void loadBrowse('latest', (browseLatest?.page ?? 1) + 1, true);
                        } else if (view === 'hot') {
                          void loadBrowse('hot', (browseHot?.page ?? 1) + 1, true);
                        }
                      }}
                    />
                  )}
                </div>

                <footer className={`panel__footer ${activeScan ? 'is-scanning' : ''}`}>
                  {activeScan && (
                    <span className="footer-progress" aria-hidden="true">
                      <i style={{ width: `${scanPercent}%` }} />
                    </span>
                  )}
                  <div className="footer-actions">
                    {activeScan ? (
                      <button
                        type="button"
                        className="btn btn--scan"
                        onClick={() => void cancelScan()}
                        title="取消本次预热；已完成的部分会保留，之后可再次自动预热继续"
                      >
                       取消 · {scanDonePages}/{scanPlannedPages}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn btn--primary"
                        disabled={!trackId || closed || Boolean(status?.saturated)}
                        onClick={() => void startAutoWarm()}
                        title="从上次断点继续抓取，不重复已获取的评论"
                      >
                        <IconScan size={15} />{' '}
                        {status?.saturated ? '已获取完' : '自动预热'}
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn--ghost"
                      disabled={!trackId || closed || Boolean(status?.saturated) || Boolean(activeScan)}
                      onClick={() => void addBudget(settings.moreRequests)}
                      title={`按设置抓取：${settings.moreRequests} 次 × ${settings.fetchPageSize} 条（在「设置与诊断」里修改）`}
                    >
                      获取更多
                    </button>
                    <button
                      type="button"
                      className="btn btn--ghost"
                      disabled={!trackId || refreshing}
                      onClick={() => void refreshLatest()}
                      title="重新读取最新 3 页，能拿到刚发布的新评论"
                    >
                      {refreshing ? '更新中…' : '刷新最新'}
                    </button>
                    {mode === 'live' && (
                      <button
                        type="button"
                        className="btn btn--ghost"
                        onClick={() => setManualOpen((open) => !open)}
                      >
                        手动指定
                      </button>
                    )}
                  </div>
                </footer>
              </>
            )}

            {compact && (
              <button type="button" className="compact-expand" onClick={() => setCompact(false)}>
                展开 <IconChevron size={14} />
              </button>
            )}
          </div>

          {toast && (
            <div className={`toast toast--${toast.tone}`} role="status">
              <span className="toast__dot" />
              {toast.text}
            </div>
          )}
        </section>
      </main>

      <Diagnostics
        open={showDiagnostics}
        onClose={() => setShowDiagnostics(false)}
        mode={mode}
        version={version}
        nowPlaying={nowPlaying}
        status={status}
        catalog={catalog}
        connectionState={connectionState}
        settings={settings}
        onSaveSettings={updateSettings}
        onSelectDemo={selectTrack}
        onResetDemo={() => void resetDemo()}
        recentCount={recentQueries.length}
        onClearRecent={clearRecent}
      />

      <footer className="page-foot">
        <span>v{version} · {mode === 'live' ? 'Live NetEase' : 'Latency-first demo'}</span>
        <span className="dot-sep" />
        <span>
          {mode === 'live' ? '只读公开评论 · 数据只留本机' : '本地 MemIndex · 数据只留本机'}
        </span>
        <span className="dot-sep" />
        <span className="mono">{mode === 'live' ? '0.6 req/s 限速' : '离线演示'}</span>
      </footer>
    </div>
  );
}
