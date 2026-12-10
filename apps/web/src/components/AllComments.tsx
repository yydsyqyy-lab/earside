import type { BrowseCommentsResponse } from '../../../../packages/protocol/src/index';
import { CommentCard } from './CommentCard';

interface AllCommentsProps {
  data: BrowseCommentsResponse | null;
  loading: boolean;
  lockedUserId: string | null;
  onLoadMore: () => void;
  onLock: (userId: string, nickname: string) => void;
  onUnlock: () => void;
  onSearchNickname: (nickname: string) => void;
}

export function AllComments({
  data,
  loading,
  lockedUserId,
  onLoadMore,
  onLock,
  onUnlock,
  onSearchNickname,
}: AllCommentsProps) {
  if (!data && loading) {
    return (
      <div className="all-comments-empty">
        <span className="spinner" /> 正在读取最新评论…
      </div>
    );
  }
  if (!data) {
    return <div className="all-comments-empty">还没有加载评论</div>;
  }

  return (
    <div className="all-comments">
      <div className="results-list">
        {data.items.map((item) => (
          <CommentCard
            key={item.platformCommentId}
            item={item}
            locked={lockedUserId != null && item.authorId === lockedUserId}
            onLock={onLock}
            onUnlock={onUnlock}
            onSearchNickname={onSearchNickname}
          />
        ))}
      </div>
      {data.items.length === 0 && (
        <div className="all-comments-empty">这一页没有评论，可能已经到末尾。</div>
      )}
      <div className="all-comments__more">
        {data.hasMore ? (
          <button type="button" className="btn btn--ghost" onClick={onLoadMore} disabled={loading}>
            {loading ? '加载中…' : '加载更多 50 条'}
          </button>
        ) : (
          <span>已经到末尾</span>
        )}
      </div>
    </div>
  );
}
