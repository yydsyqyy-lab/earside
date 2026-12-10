/**
 * IndexWarmer 的预算算法（设计书 §4.8.3）。
 *
 * budget(track) = clamp(floor(playSeconds / 15), 0, maxPagesPerTrack)
 * allow(track)  = budget(track) - pagesAlreadyScanned(track)
 *
 * 注意：热评 1 页不计入 budget，它在切歌后立即发出。
 */
export const MAX_WARM_PAGES = 20;
export const SECONDS_PER_PAGE = 15;

export function warmPageBudget(playSeconds: number, maxPages = MAX_WARM_PAGES): number {
  const seconds = Number.isFinite(playSeconds) ? Math.max(0, Math.floor(playSeconds)) : 0;
  return Math.min(maxPages, Math.max(0, Math.floor(seconds / SECONDS_PER_PAGE)));
}

export function warmPagesRemaining(
  playSeconds: number,
  pagesDone: number,
  maxPages = MAX_WARM_PAGES,
): number {
  return Math.max(0, warmPageBudget(playSeconds, maxPages) - Math.max(0, pagesDone));
}

/** 下一档预算还需播放多少秒；已到上限返回 null。 */
export function secondsToNextPage(playSeconds: number, pagesDone: number, maxPages = MAX_WARM_PAGES): number | null {
  const budget = warmPageBudget(playSeconds, maxPages);
  if (budget >= maxPages) return null;
  const nextThreshold = (Math.max(pagesDone, budget) + 1) * SECONDS_PER_PAGE;
  return Math.max(0, nextThreshold - Math.max(0, Math.floor(playSeconds)));
}

export const SCAN_MODE_LIMITS = {
  hot: 1,
  quick: MAX_WARM_PAGES,
  standard: 80,
  deep: 500,
} as const;

export function scanPageLimit(mode: keyof typeof SCAN_MODE_LIMITS, maxPages?: number): number {
  const limit = SCAN_MODE_LIMITS[mode];
  if (maxPages == null) return limit;
  return Math.min(limit, Math.max(1, Math.floor(maxPages)));
}
