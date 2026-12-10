import { normalizeText, primaryArtist } from '@earside/core-models';
import type { TrackCandidate } from '@earside/protocol';

/**
 * 曲目对齐：搜索候选打分 + 自动选定。
 *
 * 背景：桌面端只能从窗口标题拿到「歌名 - 歌手」，**没有时长**。
 * 旧逻辑满分要求 0.85，而「标题全等 0.55 + 歌手包含 0.25 = 0.80」，
 * 所以桌面端永远达不到阈值，每次都要用户手动选。这里改成三档决策：
 *
 *   A 档（决定性）：标题与歌手都精确相等 —— 不看分数，直接选；
 *   B 档（高置信）：分数够高、且明显领先第二名 —— 直接选；
 *   C 档（模糊）：交给 UI 让用户选（真分不出来时不瞎猜）。
 */

/** 版本修饰词：命中即认为「这是特殊版本」，用来区分同名 Live/Remaster/翻唱。 */
const VERSION_TAG_RULES: Array<{ key: string; pattern: RegExp }> = [
  { key: 'live', pattern: /\blive\b|现场|演唱会/i },
  { key: 'remaster', pattern: /\bremaster(?:ed)?\b|重制|母带/i },
  { key: 'version', pattern: /\b(?:original|special|deluxe|album|radio|single|piano)\s+version\b/i },
  { key: 'demo', pattern: /\bdemo\b/i },
  { key: 'acoustic', pattern: /\bacoustic\b|不插电/i },
  { key: 'instrumental', pattern: /\binstrumental\b|伴奏|纯音乐/i },
  { key: 'cover', pattern: /\bcover\b|翻唱/i },
  { key: 'remix', pattern: /\bremix\b|\bdj\b/i },
  { key: 'edit', pattern: /\b(?:edit|cut|clip)\b|片段|剪辑/i },
  { key: 'female', pattern: /女声版/i },
];

export interface TitleInfo {
  /** 完整归一化标题（保留括号里的修饰）。 */
  normalized: string;
  /** 去掉括号修饰后的主标题，例如「柳叶笺 (Original Version)」→「柳叶笺」。 */
  base: string;
  /** 命中的版本标记 key 列表。 */
  tags: string[];
}

/** 拆标题：归一化 + 主标题 + 版本标记。 */
export function inspectTitle(raw: string | null | undefined): TitleInfo {
  const normalized = normalizeText(raw);
  const base = normalized
    .replace(/[（(\[【][^）)\]】]*[）)\]】]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const tags = VERSION_TAG_RULES.filter((rule) => rule.pattern.test(normalized)).map((rule) => rule.key);
  return { normalized, base, tags };
}

/** 把「朱彦安/张诗莉」拆成 ['朱彦安','张诗莉']，用于判断是不是同一批歌手。 */
function splitArtists(value: string): string[] {
  return normalizeText(value)
    .split(/\s*(?:\/|、|&|,|，|;|；|feat\.?|ft\.?)\s*/i)
    .map((item) => item.trim())
    .filter(Boolean);
}

/** 两位歌手字段是否完全等价（集合相同，顺序无关）。 */
export function artistsEqual(left: string, right: string): boolean {
  const a = splitArtists(left);
  const b = splitArtists(right);
  if (a.length === 0 || b.length === 0) return false;
  if (a.length !== b.length) return false;
  return a.every((name) => b.includes(name));
}

/**
 * 输入歌手是否被候选歌手「覆盖」（输入是候选的子集）。
 *
 * 典型场景：客户端只给主歌手 `SawanoHiroyuki[nZk]`，
 * 而网易云候选写成 `SawanoHiroyuki[nZk] / 澤野弘之(mizuki)`。
 * 这类候选仍是同一首歌，没必要让用户手选。
 *
 * 只在「标题也精确相等」时使用，避免把翻唱/串烧也放进来。
 */
export function artistsCoveredBy(input: string, candidate: string): boolean {
  const target = splitArtists(input);
  const pool = splitArtists(candidate);
  if (target.length === 0 || pool.length === 0) return false;
  return target.every((name) => pool.includes(name));
}

/** 歌手字段里的人数，用来在多个等价候选里优先选「最接近输入」的那个。 */
function artistCount(value: string): number {
  return splitArtists(value).length;
}

/**
 * 候选打分（0–0.99）。权重按「能区分同名版本」来分配：
 * 标题 > 歌手 > 版本标记 > 时长（时长只在两边都有时参与，作为决胜项）。
 */
export function scoreCandidate(
  candidate: TrackCandidate,
  input: { title: string; artist: string; durationMs?: number | null },
): number {
  const target = inspectTitle(input.title);
  const cand = inspectTitle(candidate.title);
  const artist = normalizeText(input.artist);
  const candArtist = normalizeText(candidate.artist);

  let score = 0;

  // 标题：完整相等 > 主标题相等 > 互相包含
  if (target.normalized && cand.normalized === target.normalized) score += 0.5;
  else if (target.base && cand.base === target.base) score += 0.45;
  else if (
    target.normalized &&
    cand.normalized &&
    (cand.normalized.includes(target.normalized) || target.normalized.includes(cand.normalized))
  ) {
    score += 0.22;
  }

  // 歌手：集合相等 > 包含 > 主歌手相等；完全不相关视为翻唱/别人唱的，扣分
  if (artist && candArtist) {
    if (artistsEqual(artist, candArtist)) score += 0.26;
    else if (candArtist.includes(artist)) score += 0.24;
    else if (primaryArtist(candArtist) === primaryArtist(artist)) score += 0.22;
    else score -= 0.15;
  }

  // 版本标记：目标没有的特殊版本扣分；目标有且候选相同则加分
  const extraTags = cand.tags.filter((tag) => !target.tags.includes(tag));
  const sameTags = cand.tags.filter((tag) => target.tags.includes(tag));
  if (sameTags.length > 0) score += 0.1;
  if (extraTags.length > 0) score -= 0.12;
  if (target.tags.length > 0 && sameTags.length === 0) score -= 0.08;

  // 时长：只有两边都有意义，用来区分同名不同版本
  if (input.durationMs != null && candidate.durationMs != null && input.durationMs > 0) {
    const diff = Math.abs(input.durationMs - candidate.durationMs);
    if (diff < 3_000) score += 0.15;
    else if (diff < 8_000) score += 0.06;
    else if (diff > 20_000) score -= 0.2;
  }

  return Math.max(0, Math.min(0.99, score));
}

export interface ScoredCandidate {
  candidate: TrackCandidate;
  score: number;
}

/** 自动选定的判定档位。 */
export type AutoPickRule = 'exact-both' | 'exact-subset' | 'margin';

export interface AutoPickResult {
  pick: ScoredCandidate;
  rule: AutoPickRule;
  /** 第二名的分数，便于日志里判断是否接近。 */
  secondScore: number | null;
}

/**
 * 交给调用方的自动选定结果：能选就返回，选不了（C 档）返回 null，
 * 由上层决定是否把候选列表交还给用户。
 */
export function autoPick(
  scored: ScoredCandidate[],
  input: { title: string; artist: string },
): AutoPickResult | null {
  const best = scored[0];
  if (!best) return null;

  const target = inspectTitle(input.title);
  const secondScore = scored[1] ? Number(scored[1].score.toFixed(3)) : null;
  const exactTitle = target.normalized !== '';

  // A 档：歌名精确相等，且歌手满足（相等，或输入歌手是候选歌手的子集）。
  // 如果同时有多个这样的人选（同名不同版本），优先取「歌手最少」的那个：
  // 歌手越少越接近输入，避免选到合作版/合辑版。
  if (exactTitle) {
    const matches = scored.filter((item) => {
      if (inspectTitle(item.candidate.title).normalized !== target.normalized) return false;
      return artistsCoveredBy(input.artist, item.candidate.artist);
    });
    if (matches.length > 0) {
      const picked = [...matches].sort((a, b) => {
        const diff = artistCount(a.candidate.artist) - artistCount(b.candidate.artist);
        return diff !== 0 ? diff : b.score - a.score;
      })[0];
      return {
        pick: picked,
        rule: artistsEqual(input.artist, picked.candidate.artist) ? 'exact-both' : 'exact-subset',
        secondScore,
      };
    }
  }

  // B 档：分数够高且明显领先；0.72 是「标题 + 歌手基本对上」的下限
  const margin = scored[1] ? best.score - scored[1].score : 1;
  if (best.score >= 0.72 && margin >= 0.12) {
    return { pick: best, rule: 'margin', secondScore };
  }

  // C 档：分不出来，交回候选列表
  return null;
}
