import type { TrackCandidate } from '@earside/protocol';
import {
  AdapterError,
  type CommentAdapter,
  type CommentPage,
} from './types.js';

/**
 * 酷狗音乐占位适配器。
 *
 * 当前不实现真正的评论抓取：酷狗的公开评论接口尚未验证，
 * 而侧耳的原则是「不猜测、不伪造」。这里只保留平台位置，
 * 让调度器、解析器、UI 都能正常处理「该平台暂不支持」的情况。
 *
 * 后续接入时，只需要实现下面三个方法并替换这个类：
 * - searchTracks：按歌名+歌手搜索（拿到 hash / albumid 之类的平台 ID）
 * - fetchComments：按平台 ID 抓评论
 * - trackUrl：给 UI 用的平台链接
 */
export class UnavailableKugouAdapter implements CommentAdapter {
  readonly platform = 'kugou' as const;
  readonly pageSize = 50;

  async fetchComments(): Promise<CommentPage> {
    throw new AdapterError(
      'ADAPTER_DEGRADED',
      '酷狗音乐评论暂未接入：需要先验证公开评论接口，再实现适配器。',
    );
  }

  async searchTracks(): Promise<TrackCandidate[]> {
    throw new AdapterError('ADAPTER_DEGRADED', '酷狗音乐搜索暂未接入');
  }

  trackUrl(platformTrackId: string): string {
    return `https://www.kugou.com/song/#hash=${encodeURIComponent(platformTrackId)}`;
  }
}
