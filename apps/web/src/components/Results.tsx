import {
  emptyStateSentence,
  formatCount,
  formatPercent,
  formatRelative,
} from '../../../../packages/core-models/src/index';
import type { CommentQueryResponse, IndexStatus } from '../../../../packages/protocol/src/index';
import { CommentCard } from './CommentCard';
import { Avatar, StateBadge } from './Visuals';

interface ResultsProps {
  query: string;
  result: CommentQueryResponse | null;
  status: IndexStatus | null;
  loading: boolean;
  sort: 'recent' | 'hot';
  onSort: (sort: 'recent' | 'hot') => void;
  onLock: (userId: string, nickname: string) => void;
  onUnlock: () => void;
  onPickPossible: (nickname: string) => void;
}

function Skeleton() {
  return (
    <div className="skeleton-list" aria-hidden="true">
      {[0, 1, 2].map((index) => (
        <div className="skeleton" key={index}>
          <span className="skeleton__avatar" />
          <div className="skeleton__lines">
            <span style={{ width: `${28 + index * 12}%` }} />
            <span style={{ width: `${72 - index * 9}%` }} />
            <span style={{ width: `${48 + index * 5}%` }} />
          </div>
        </div>
      ))}
    </div>
  );
}

export function Results({
  query,
  result,
  status,
  loading,
  sort,
  onSort,
  onLock,
  onUnlock,
  onPickPossible,
}: ResultsProps) {
  const trimmed = query.trim();
  if (!trimmed) {
    return (
      <div className="results-empty results-empty--intro">
        <div className="empty-orbit" aria-hidden="true">
          <span />
          <span />
          <span />
        </div>
        <h3>输入一个昵称，查此刻的评论区</h3>
        <p>
          只查本地已索引的公开评论。当前歌曲已索引{' '}
          <strong>{formatCount(status?.indexed ?? 0)}</strong> 条
          {status?.coverage != null ? `（约 ${formatPercent(status.coverage)}）` : ''}。
        </p>
        <div className="intro-tips">
          <span>试试「阿澈」</span>
          <span>先听一会儿，索引会自己长</span>
        </div>
      </div>
    );
  }

  if (loading && !result) {
    return (
      <div className="results-list">
        <Skeleton />
      </div>
    );
  }

  if (!result) {
    return <div className="results-empty">等待索引对齐…</div>;
  }

  const sentence =
    result.indexStatus.warmState === 'manual'
      ? `已索引 ${formatCount(result.indexStatus.indexed)} 条${
          result.indexStatus.coverage == null
            ? ''
            : `（约 ${formatPercent(result.indexStatus.coverage)}）`
        }，暂未发现「${trimmed}」；手动模式下可继续追加页预算`
      : emptyStateSentence({
          indexed: result.indexStatus.indexed,
          total: result.indexStatus.total,
          coverage: result.indexStatus.coverage,
          saturated: result.indexStatus.saturated,
          commentsClosed: result.indexStatus.commentsClosed,
          nickname: trimmed,
        });

  return (
    <div className="results-block">
      {result.disambiguation.length > 1 && (
        <section className="disambig" aria-label="同名用户">
          <div className="disambig__head">
            <strong>
              「{trimmed}」对应 {result.disambiguation.length} 位用户
            </strong>
            <span>先确认是谁，工具绝不自动合并</span>
          </div>
          <div className="disambig__list">
            {result.disambiguation.map((candidate) => (
              <button
                type="button"
                key={candidate.platformUserId}
                className="disambig__item"
                onClick={() => onLock(candidate.platformUserId, candidate.nickname)}
              >
                <Avatar
                  nickname={candidate.nickname}
                  userId={candidate.platformUserId}
                  avatarUrl={candidate.avatarUrl}
                />
                <span className="disambig__meta">
                  <b>{candidate.nickname}</b>
                  <small>
                    {candidate.count} 条 · 最近 {formatRelative(candidate.latestAt)}
                  </small>
                </span>
                <span className="disambig__lock">锁定</span>
              </button>
            ))}
          </div>
        </section>
      )}

      {result.items.length > 0 ? (
        <>
          <div className="results-head">
            <div>
              <strong>「{trimmed}」</strong>
              <span className="results-count">
                {result.lockedUserId ? '身份已锁定 · ' : ''}
                命中 {formatCount(result.totalHits)} 条
              </span>
            </div>
            <div className="segmented" role="group" aria-label="排序">
              <button
                type="button"
                className={sort === 'recent' ? 'is-on' : ''}
                onClick={() => onSort('recent')}
              >
                最新
              </button>
              <button
                type="button"
                className={sort === 'hot' ? 'is-on' : ''}
                onClick={() => onSort('hot')}
              >
                最热
              </button>
            </div>
          </div>
          {result.totalHits > result.items.length && (
            <p className="results-note">
              为保证可读性，最多展示 {result.items.length} 条（共 {formatCount(result.totalHits)} 条命中）。
            </p>
          )}
          <div className="results-list">
            {result.items.map((item) => (
              <CommentCard
                key={item.id}
                item={item}
                locked={result.lockedUserId != null && item.authorId === result.lockedUserId}
                onLock={onLock}
                onUnlock={onUnlock}
                onSearchNickname={onPickPossible}
              />
            ))}
          </div>
        </>
      ) : (
        <div className="results-empty">
          <div className="empty-mark" aria-hidden="true">
            <span />
          </div>
          <h3>暂未发现</h3>
          <p>{sentence}</p>
          <div className="empty-status">
            <StateBadge state={result.indexStatus.warmState} />
            <span>
              已扫 {result.indexStatus.pagesDone} / {result.indexStatus.pagesPlanned || '—'} 页
            </span>
            {result.indexStatus.coverage != null && (
              <span>覆盖约 {formatPercent(result.indexStatus.coverage)}</span>
            )}
          </div>
        </div>
      )}

      {result.possible.length > 0 && (
        <section className="possible" aria-label="可能的匹配">
          <div className="possible__head">
            <span>可能的匹配</span>
            <small>前缀 / 模糊，默认折叠</small>
          </div>
          <div className="possible__list">
            {result.possible.map((item) => (
              <button
                type="button"
                className="possible__chip"
                key={`${item.tier}-${item.nickname}`}
                onClick={() => onPickPossible(item.nickname)}
                title="填入搜索栏并重新查询"
              >
                {item.nickname}
                <small>{item.count}</small>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
