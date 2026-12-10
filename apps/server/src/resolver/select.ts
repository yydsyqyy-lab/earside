import type { TrackCandidate } from '@earside/protocol';

/** 同名同歌手去重时，最多查几首的评论总数。 */
const DEFAULT_MAX_LOOKUPS = 3;
/** 查询评论总数的最小间隔，和抓取令牌桶 0.6 req/s 保持一致。 */
const DEFAULT_GAP_MS = 1_700;

export interface DuplicateOrderOptions {
  /** 读取评论总数；不传则保持原顺序。 */
  commentTotal?: (platformTrackId: string) => Promise<number | null>;
  /** 组内最多查几首，默认 3。 */
  maxLookups?: number;
  /** 两次计数之间的等待，默认 1700ms；测试可传 0。 */
  gapMs?: number;
}

/** 归一化歌名/歌手，用于判断是不是"完全一样"。 */
function normalizePart(value: string | null | undefined): string {
  return (value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
}

/** 同名同歌手的 key。 */
export function duplicateKey(candidate: TrackCandidate): string {
  return `${normalizePart(candidate.title)}\u0000${normalizePart(candidate.artist)}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 同名同歌手的候选按评论总数排序（评论多的排前面）。
 *
 * 只调整重复组内成员的相对顺序，不改变其它候选的位置；这样调用方原有的
 * 相关性排序 / autoPick 逻辑可以原样使用。
 */
export async function orderDuplicatesByCommentTotal(
  candidates: TrackCandidate[],
  options: DuplicateOrderOptions = {},
): Promise<TrackCandidate[]> {
  const commentTotal = options.commentTotal;
  if (!commentTotal || candidates.length < 2) return candidates;

  const groups = new Map<string, number[]>();
  candidates.forEach((candidate, index) => {
    const key = duplicateKey(candidate);
    const list = groups.get(key);
    if (list) list.push(index);
    else groups.set(key, [index]);
  });

  const duplicates = [...groups.values()].filter((indices) => indices.length > 1);
  if (duplicates.length === 0) return candidates;

  const result = [...candidates];
  const maxLookups = Math.max(1, options.maxLookups ?? DEFAULT_MAX_LOOKUPS);
  const gapMs = Math.max(0, options.gapMs ?? DEFAULT_GAP_MS);

  for (const indices of duplicates) {
    const checked = indices.slice(0, maxLookups);
    const totals = new Map<number, number | null>();

    for (let i = 0; i < checked.length; i += 1) {
      if (i > 0 && gapMs > 0) await sleep(gapMs);
      const candidate = result[checked[i]];
      try {
        totals.set(checked[i], await commentTotal(candidate.platformTrackId));
      } catch {
        totals.set(checked[i], null);
      }
    }

    // 评论数降序；拿不到计数的排后面；相同则保持原顺序（sort 稳定）。
    const sorted = [...checked].sort((left, right) => {
      const a = totals.get(left);
      const b = totals.get(right);
      if (a == null && b == null) return 0;
      if (a == null) return 1;
      if (b == null) return -1;
      return b - a;
    });

    sorted.forEach((originalIndex, slot) => {
      result[indices[slot]] = candidates[originalIndex];
    });
  }

  return result;
}
