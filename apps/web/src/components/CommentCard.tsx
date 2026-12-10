import { useEffect, useRef, useState } from 'react';
import { formatCount, formatRelative } from '../../../../packages/core-models/src/index';
import type { CommentItem } from '../../../../packages/protocol/src/index';
import { copyText } from '../lib/clipboard';
import { Avatar, IconCopy, IconLock, IconSearch } from './Visuals';

type CopyState = 'idle' | 'ok' | 'fail';

interface CommentCardProps {
  item: CommentItem;
  locked?: boolean;
  onLock?: (userId: string, nickname: string) => void;
  onUnlock?: () => void;
  onSearchNickname?: (nickname: string) => void;
}

/**
 * 评论卡：昵称检索与“全部 / 精彩评论”共用。
 *
 * 操作区常驻，不做 hover 才显示——触屏用户没有 hover；
 * 复制只复制正文，昵称用「检索 TA」填入搜索栏即可复制。
 */
export function CommentCard({
  item,
  locked = false,
  onLock,
  onUnlock,
  onSearchNickname,
}: CommentCardProps) {
  const [copied, setCopied] = useState<CopyState>('idle');
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, []);

  const copy = async (): Promise<void> => {
    const ok = await copyText(item.content);
    setCopied(ok ? 'ok' : 'fail');
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setCopied('idle'), 1600);
  };

  const copyLabel = copied === 'ok' ? '已复制' : copied === 'fail' ? '复制失败' : '复制';

  return (
    <article className="comment">
      <Avatar nickname={item.nickname} userId={item.authorId} avatarUrl={item.avatarUrl} />
      <div className="comment__main">
        <div className="comment__head">
          <span className="comment__name">{item.nickname}</span>
          {item.isHot && <span className="hot-tag">热评</span>}
          <span className="comment__time">{formatRelative(item.postedAt)}</span>
          <span className="comment__like" title="点赞数">
            ♥ {formatCount(item.likeCount)}
          </span>
        </div>
        <p className="comment__body">{item.content}</p>
        {item.replyTo && <p className="comment__reply">{item.replyTo}</p>}

        <div className="comment__actions">
          <button
            type="button"
            className={`ghost-action ${
              copied === 'ok' ? 'is-ok' : copied === 'fail' ? 'is-fail' : ''
            }`}
            onClick={() => void copy()}
            title="复制评论正文"
            aria-label={`复制 ${item.nickname} 的评论`}
          >
            <IconCopy size={12} /> {copyLabel}
          </button>

          {onSearchNickname && (
            <button
              type="button"
              className="ghost-action"
              onClick={() => onSearchNickname(item.nickname)}
              title={`在昵称检索里查看「${item.nickname}」`}
            >
              <IconSearch size={12} /> 检索 TA
            </button>
          )}

          {locked ? (
            <button
              type="button"
              className="locked-chip"
              aria-pressed="true"
              title="解除锁定"
              onClick={() => onUnlock?.()}
            >
              <IconLock size={12} /> 已锁定
            </button>
          ) : (
            onLock && (
              <button
                type="button"
                className="lock-btn"
                aria-pressed="false"
                title="锁定后只按用户 ID 匹配，改名也能找到"
                onClick={() => onLock(item.authorId, item.nickname)}
              >
                <IconLock size={12} /> 锁定
              </button>
            )
          )}
        </div>
      </div>
    </article>
  );
}
