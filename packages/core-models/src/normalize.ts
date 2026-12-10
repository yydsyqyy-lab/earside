const ZERO_WIDTH = /[\u200b\u200c\u200d\u2060\ufeff]/g;
const WHITESPACE = /\s+/g;

/**
 * 昵称归一化：展示用原文，比较用归一化。
 * 与设计书 §4.4 完全一致：
 * NFKC（全角→半角）→ 去零宽字符 → 合并空白 → trim → 小写。
 */
export function normalizeNickname(input: string | null | undefined): string {
  return (input ?? '')
    .normalize('NFKC')
    .replace(ZERO_WIDTH, '')
    .replace(WHITESPACE, ' ')
    .trim()
    .toLowerCase();
}

/** 标题/歌手归一化，用于别名表与曲目对齐。 */
export function normalizeText(input: string | null | undefined): string {
  return (input ?? '')
    .normalize('NFKC')
    .replace(ZERO_WIDTH, '')
    .replace(WHITESPACE, ' ')
    .trim()
    .toLowerCase();
}

/** 中文歌曲常有多位歌手，别名匹配时用第一顺位歌手更稳。 */
export function primaryArtist(input: string | null | undefined): string {
  const text = normalizeText(input);
  if (!text) return '';
  return (
    text
      .split(/\s*(?:\/|、|&|,|，|;|；|feat\.?|ft\.?)\s*/i)
      .filter(Boolean)[0] ?? text
  );
}

/** 时长桶：秒数整除 5，用来区分同名翻唱。 */
export function durationBucket(durationMs: number | null | undefined): number {
  if (!durationMs || !Number.isFinite(durationMs) || durationMs <= 0) return 0;
  return Math.floor(Math.floor(durationMs / 1000) / 5);
}
