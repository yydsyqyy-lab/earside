/** 索引覆盖度：宁可显示一个难看的 2.5%，也不假装 100%。 */
export function computeCoverage(indexed: number, total: number | null | undefined): number | null {
  if (total == null || !Number.isFinite(total) || total <= 0) return null;
  return Math.max(0, Math.min(1, indexed / total));
}

export function formatPercent(coverage: number | null): string {
  if (coverage == null) return '未知';
  const pct = coverage * 100;
  if (pct > 0 && pct < 0.1) return '<0.1%';
  return `${pct >= 10 ? pct.toFixed(0) : pct.toFixed(1)}%`;
}

export interface CoverageSentenceInput {
  indexed: number;
  total: number | null;
  coverage: number | null;
  saturated: boolean;
  commentsClosed: boolean;
  nickname?: string;
}

/**
 * 空态三态文案（设计书 §3.5），必须区分：
 * 1. 已饱和且无命中；2. 未饱和且无命中；3. 评论关闭。
 */
export function emptyStateSentence(input: CoverageSentenceInput): string {
  const who = input.nickname?.trim() ? `「${input.nickname.trim()}」` : '该昵称';
  if (input.commentsClosed) return '该歌曲已关闭评论区';
  if (input.saturated) {
    return `已索引全部 ${formatCount(input.indexed)} 条，未发现${who}`;
  }
  const pct = input.coverage == null ? '' : `（约 ${formatPercent(input.coverage)}）`;
  return `已索引 ${formatCount(input.indexed)} 条${pct}，暂未发现${who}，索引仍在增长`;
}

export function formatCount(value: number): string {
  return new Intl.NumberFormat('zh-CN').format(Math.max(0, Math.round(value)));
}

/**
 * 页数换算：按"当前每次请求条数"把评论数折成页数（0 条 = 0 页）。
 * 页数只作展示，改条数后应实时重算，不能和历史页数混用。
 */
export function pageCount(comments: number, pageSize: number): number {
  const size = Math.max(1, Math.round(pageSize));
  return comments > 0 ? Math.ceil(comments / size) : 0;
}
