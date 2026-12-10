import { useEffect, useRef, useState } from 'react';
import {
  formatCount,
  formatDay,
  formatPercent,
  formatRelative,
} from '../../../../packages/core-models/src/index';
import type { IndexStatus } from '../../../../packages/protocol/src/index';
import { IconChevron, StateBadge } from './Visuals';

/**
 * 单行索引覆盖率。
 *
 * 旧版三行卡片约占 100px；这里压成 32–34px 的胶囊，
 * 详细页数 / 时间范围 / 暂停原因放进点击展开的浮层，不占列表高度。
 */
export function CoverageStrip({ status }: { status: IndexStatus | null }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const coverage = status?.coverage ?? null;
  const percent = coverage == null ? 0 : Math.max(0, Math.min(100, coverage * 100));
  const indexed = status?.indexed ?? 0;
  // 平台总数偶尔会小于本地已索引（平台计数回退 / 缓存），避免出现 851/833 却 100% 的割裂。
  const total = status?.total == null ? null : Math.max(status.total, indexed);
  const closed = status?.commentsClosed ?? false;
  const pausedReason = status?.pausedReason ?? null;

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  return (
    <div
      ref={rootRef}
      className={`coverage coverage--strip ${closed ? 'coverage--closed' : ''}`}
    >
      <button
        type="button"
        className="coverage__summary"
        aria-expanded={open}
        aria-controls="coverage-detail"
        title="查看索引详情"
        onClick={() => setOpen((value) => !value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && open) {
            event.stopPropagation();
            setOpen(false);
          }
        }}
      >
        <StateBadge state={status?.warmState ?? 'idle'} />
        <span className="coverage__stat">
          <b>{formatCount(indexed)}</b>
          {total != null && <span className="coverage__of">/ {formatCount(total)}</span>}
          {coverage != null && <em>约 {formatPercent(coverage)}</em>}
        </span>
        <span className="coverage__track" aria-hidden="true">
          <i style={{ width: coverage == null ? '0%' : `${Math.max(1.5, percent)}%` }} />
        </span>
        {pausedReason && (
          <span className="coverage__flag" title={pausedReason}>
            暂停中
          </span>
        )}
        <IconChevron size={13} className={open ? 'is-open' : ''} />
      </button>

      {open && (
        <div className="coverage__detail" id="coverage-detail">
          <div>
            <span>已获取</span>
            <b>{formatCount(status?.fetched ?? 0)}</b>
          </div>
          <div>
            <span>已索引</span>
            <b>{formatCount(indexed)}</b>
          </div>
          <div>
            <span>页数</span>
            <b>
              {status?.pagesDone ?? 0}/{status?.pagesPlanned || '—'}
            </b>
          </div>
          <div>
            <span>最后更新</span>
            <b>{status?.lastPageAt ? formatRelative(status.lastPageAt) : '—'}</b>
          </div>
          {status?.postedFrom != null && status?.postedTo != null && (
            <p className="coverage__range">
              评论时间 {formatDay(status.postedFrom)} — {formatDay(status.postedTo)}
            </p>
          )}
          {pausedReason && <p className="coverage__paused">{pausedReason}</p>}
          {closed && <p>该歌曲不接受新评论</p>}
        </div>
      )}
    </div>
  );
}
