import { useEffect, useRef, useState } from 'react';
import {
  formatCount,
  formatPercent,
  formatRelative,
} from '../../../../packages/core-models/src/index';
import type {
  CatalogTrack,
  IndexStatus,
  NowPlaying,
  Settings,
} from '../../../../packages/protocol/src/index';
import { IconX } from './Visuals';

interface DiagnosticsProps {
  open: boolean;
  onClose: () => void;
  mode: 'demo' | 'live';
  version: string;
  nowPlaying: NowPlaying | null;
  status: IndexStatus | null;
  catalog: CatalogTrack[];
  connectionState: 'connecting' | 'online' | 'reconnecting';
  /** 全局设置（唯一来源；保存后由 hook 更新，App 的按钮也读这一份）。 */
  settings: Settings;
  /** 保存设置：走 useEarSide.updateSettings，成功后回写全局状态。 */
  onSaveSettings: (patch: Partial<Settings>) => Promise<Settings | null>;
  onSelectDemo: (key: string) => void;
  onResetDemo: () => void;
  recentCount: number;
  onClearRecent: () => void;
}

const PRESETS = [
  { key: 'low', label: '低调防风控', hint: '30 条 × 2 次', pageSize: 30, requests: 2 },
  { key: 'balanced', label: '均衡', hint: '100 条 × 3 次', pageSize: 100, requests: 3 },
  { key: 'deep', label: '深度全量', hint: '100 条 × 10 次', pageSize: 100, requests: 10 },
] as const;

/**
 * 设置与诊断抽屉。
 *
 * 左边是抓取参数（每次请求条数 / 获取更多请求次数 / 抓取方向），右边是当前曲目与索引状态。
 * 保存统一走 useEarSide.updateSettings，避免抽屉和主界面各存一份设置导致不一致。
 */
export function Diagnostics({
  open,
  onClose,
  mode,
  version,
  nowPlaying,
  status,
  catalog,
  connectionState,
  settings,
  onSaveSettings,
  onSelectDemo,
  onResetDemo,
  recentCount,
  onClearRecent,
}: DiagnosticsProps) {
  const [fetchPageSize, setFetchPageSize] = useState<number>(settings.fetchPageSize);
  const [moreRequests, setMoreRequests] = useState<number>(settings.moreRequests);
  const [direction, setDirection] = useState<Settings['fetchDirection']>(settings.fetchDirection);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState('');
  const drawerRef = useRef<HTMLDivElement>(null);

  // 打开抽屉时用全局设置初始化，避免把旧值当默认值写回去。
  useEffect(() => {
    if (!open) return;
    setFetchPageSize(settings.fetchPageSize);
    setMoreRequests(settings.moreRequests);
    setDirection(settings.fetchDirection);
  }, [open, settings]);

  // Modal：焦点进入抽屉、Tab 循环、关闭后归还焦点，并锁住页面滚动。
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const node = drawerRef.current;
    const focusables = (): HTMLElement[] =>
      Array.from(
        node?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), select:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      );
    focusables()[0]?.focus();

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Tab') return;
      const items = focusables();
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (!first || !last) return;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    node?.addEventListener('keydown', onKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    return () => {
      node?.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
      previous?.focus();
    };
  }, [open]);

  if (!open) return null;

  const demoKey =
    catalog.find(
      (track) => track.title === nowPlaying?.title && track.artist === nowPlaying?.artist,
    )?.key ??
    catalog[0]?.key ??
    '';

  const activePreset = PRESETS.find(
    (preset) => preset.pageSize === fetchPageSize && preset.requests === moreRequests,
  )?.key;

  const flashSaved = (): void => {
    setSaved(true);
    window.setTimeout(() => setSaved(false), 1800);
  };

  const save = async (): Promise<void> => {
    setSaving(true);
    setSaved(false);
    setSaveError('');
    try {
      const response = await onSaveSettings({
        fetchPageSize: Math.max(20, Math.min(100, Math.round(fetchPageSize) || 100)),
        moreRequests: Math.max(1, Math.min(20, Math.round(moreRequests) || 1)),
        fetchDirection: direction,
      });
      if (!response) {
        setSaveError('保存失败，请重试');
        return;
      }
      setFetchPageSize(response.fetchPageSize);
      setMoreRequests(response.moreRequests);
      setDirection(response.fetchDirection);
      flashSaved();
    } finally {
      setSaving(false);
    }
  };

  const applyPreset = async (preset: (typeof PRESETS)[number]): Promise<void> => {
    setFetchPageSize(preset.pageSize);
    setMoreRequests(preset.requests);
    setSaving(true);
    setSaved(false);
    setSaveError('');
    try {
      const response = await onSaveSettings({
        fetchPageSize: preset.pageSize,
        moreRequests: preset.requests,
      });
      if (!response) {
        setSaveError('预设保存失败，请重试');
        return;
      }
      setFetchPageSize(response.fetchPageSize);
      setMoreRequests(response.moreRequests);
      setDirection(response.fetchDirection);
      flashSaved();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="diag-layer"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="diag-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="diag-title"
        ref={drawerRef}
      >
        <div className="diag-drawer__head">
          <div>
            <span className="eyebrow">SETTINGS &amp; DIAGNOSTICS · v{version}</span>
            <h3 id="diag-title">设置与诊断</h3>
          </div>
          <button
            type="button"
            className="icon-btn icon-btn--quiet"
            onClick={onClose}
            title="关闭"
            aria-label="关闭设置与诊断"
          >
            <IconX size={15} />
          </button>
        </div>

        {/* 内容区单独滚动，标题固定在顶部 */}
        <div className="diag-drawer__body">
          <div className="diag-grid">
            <div>
              <span>模式</span>
              <b>{mode === 'live' ? '实时网易云' : '离线 demo'}</b>
            </div>
            <div>
              <span>播放源</span>
              <b>{nowPlaying?.source ?? '—'}</b>
            </div>
            <div>
              <span>trackId</span>
              <b>{status?.trackId ?? '—'}</b>
            </div>
            <div>
              <span>songId</span>
              <b>{nowPlaying?.platformTrackId ?? '—'}</b>
            </div>
            <div>
              <span>最后更新</span>
              <b>{status?.lastPageAt ? formatRelative(status.lastPageAt) : '—'}</b>
            </div>
            <div>
              <span>事件流</span>
              <b>
                {connectionState === 'online'
                  ? '已连接'
                  : connectionState === 'reconnecting'
                    ? '重连中'
                    : '连接中'}
              </b>
            </div>
          </div>

          <div className="ledger ledger--wide">
            <div>
              <span>已获取</span>
              <b>{formatCount(status?.fetched ?? 0)}</b>
            </div>
            <div>
              <span>已索引</span>
              <b>{formatCount(status?.indexed ?? 0)}</b>
            </div>
            <div>
              <span>平台总数</span>
              <b>{status?.total == null ? '未知' : formatCount(status.total)}</b>
            </div>
            <div>
              <span>覆盖率</span>
              <b>{status?.coverage == null ? '—' : formatPercent(status.coverage)}</b>
            </div>
            <div>
              <span>页数</span>
              <b>
                {status?.pagesDone ?? 0}/{status?.pagesPlanned ?? 0}
              </b>
            </div>
            <div>
              <span>饱和</span>
              <b>{status?.saturated ? '是' : '否'}</b>
            </div>
          </div>

          <div className="diag-section-title">抓取设置</div>
          <div className="diag-presets" role="group" aria-label="抓取预设">
            {PRESETS.map((preset) => (
              <button
                key={preset.key}
                type="button"
                className={`preset ${activePreset === preset.key ? 'is-on' : ''}`}
                onClick={() => void applyPreset(preset)}
                disabled={saving}
              >
                <b>{preset.label}</b>
                <small>{preset.hint}</small>
              </button>
            ))}
          </div>
          <p className="diag-settings__hint">
            预设同时作用于自动预热 / 刷新 / 获取更多；「次数」只决定点一次「获取更多」发几次请求。
          </p>

          <div className="diag-settings">
            <label className="diag-settings__row">
              <span>每次请求条数</span>
              <input
                type="number"
                min={20}
                max={100}
                step={10}
                value={fetchPageSize}
                onChange={(event) => setFetchPageSize(Number(event.target.value) || 100)}
              />
            </label>
            <p className="diag-settings__hint">
              所有抓取共用：自动预热、更新最新评论、获取更多。调小（如 30 / 50）能明显降低被平台判为反爬的概率，
              代价是抓同样数量需要更多次请求。范围 20–100，默认 100。
            </p>

            <label className="diag-settings__row">
              <span>获取更多 · 请求次数</span>
              <input
                type="number"
                min={1}
                max={20}
                step={1}
                value={moreRequests}
                onChange={(event) => setMoreRequests(Number(event.target.value) || 1)}
              />
            </label>
            <p className="diag-settings__hint">
              点一次「获取更多」≈ {moreRequests} 次请求 × {fetchPageSize} 条 ={' '}
              {moreRequests * fetchPageSize} 条。范围：次数 1–20。
            </p>

            <label className="diag-settings__row">
              <span>抓取方向</span>
              <select
                value={direction}
                onChange={(event) => setDirection(event.target.value as Settings['fetchDirection'])}
              >
                <option value="newest">最新优先（倒序）</option>
                <option value="oldest">最早优先（顺序）</option>
              </select>
            </label>
            <p className="diag-settings__hint">
              下一次抓取生效：最新优先用时间游标从最新往回翻；最早优先从最旧的评论开始往回收。
              平台接口只按时间倒序返回，最早方向靠 offset 定位（旧评论区可能有空洞，会自动跳过）。
            </p>

            <div className="diag-actions">
              <button
                type="button"
                className="btn btn--ghost"
                onClick={() => void save()}
                disabled={saving}
              >
                {saving ? '保存中…' : '保存设置'}
              </button>
              <span className="diag-saved" role="status">
                {saveError ? (
                  <span className="diag-error">{saveError}</span>
                ) : saving ? (
                  ''
                ) : saved ? (
                  '已保存'
                ) : (
                  ''
                )}
              </span>
            </div>
          </div>

          <div className="diag-section-title">本地数据</div>
          <button
            type="button"
            className="btn btn--ghost"
            onClick={onClearRecent}
            disabled={recentCount === 0}
          >
            清除检索历史（{recentCount}）
          </button>
          <p className="diag-settings__hint">
            只清除本机的最近检索昵称，不影响已索引评论和锁定用户。
          </p>

          {mode === 'demo' && (
            <div className="diag-demo">
              <div className="diag-section-title">离线演示曲目</div>
              <select
                className="demo-select"
                value={demoKey}
                onChange={(event) => onSelectDemo(event.target.value)}
              >
                {catalog.map((track) => (
                  <option key={track.key} value={track.key}>
                    {track.title} · {track.artist}
                  </option>
                ))}
              </select>
              <button type="button" className="btn btn--ghost" onClick={onResetDemo}>
                重置演示数据
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
