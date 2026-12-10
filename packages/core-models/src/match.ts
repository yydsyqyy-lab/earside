import { normalizeNickname } from './normalize.js';

export type MatchTier = 'exact' | 'prefix' | 'fuzzy';

/**
 * 有上限的编辑距离。超过 maxDistance 立即返回 maxDistance + 1，
 * 避免实时输入时对长字符串做完整 DP。
 */
export function levenshtein(a: string, b: string, maxDistance = 2): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  if (Math.abs(a.length - b.length) > maxDistance) return maxDistance + 1;

  let prev = new Array<number>(b.length + 1);
  let curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j += 1) prev[j] = j;

  for (let i = 1; i <= a.length; i += 1) {
    curr[0] = i;
    let rowMin = curr[0] ?? i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min((prev[j] ?? 0) + 1, (curr[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost);
      if ((curr[j] ?? 0) < rowMin) rowMin = curr[j] ?? 0;
    }
    if (rowMin > maxDistance) return maxDistance + 1;
    [prev, curr] = [curr, prev];
  }
  return Math.min(prev[b.length] ?? maxDistance + 1, maxDistance + 1);
}

/**
 * 四层匹配中的 L1 / L3 / L4。L2（userId 锁定）由查询层直接按 ID 处理。
 * 输入「阿」能前缀命中「阿澈」；模糊匹配默认折叠在「可能的匹配」里。
 */
export function matchNickname(query: string, candidate: string): MatchTier | null {
  const q = normalizeNickname(query);
  const c = normalizeNickname(candidate);
  if (!q || !c) return null;
  if (q === c) return 'exact';
  if (c.startsWith(q)) return 'prefix';
  if (q.length >= 2 && (c.includes(q) || q.includes(c))) return 'fuzzy';
  if (q.length >= 2 && levenshtein(q, c, 2) <= 2) return 'fuzzy';
  return null;
}
