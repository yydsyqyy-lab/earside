import { normalizeNickname } from '../../../../packages/core-models/src/index';

export interface RecentQuery {
  nickname: string;
  at: number;
}

const KEY = 'earside.recentQueries.v1';
const MAX = 8;
const TTL = 30 * 24 * 60 * 60 * 1000;

function isRecentQuery(value: unknown): value is RecentQuery {
  if (typeof value !== 'object' || value === null) return false;
  const item = value as { nickname?: unknown; at?: unknown };
  return typeof item.nickname === 'string' && typeof item.at === 'number';
}

/** 读取本机最近检索；过期、空值、损坏数据直接丢弃。 */
export function readRecentQueries(now = Date.now()): RecentQuery[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(isRecentQuery)
      .filter((item) => item.nickname.trim() && item.nickname.trim().length <= 40)
      .filter((item) => Number.isFinite(item.at) && item.at > now - TTL && item.at <= now + 60_000)
      .slice(0, MAX);
  } catch {
    return [];
  }
}

/** 记住一次显式检索，返回更新后的列表。 */
export function rememberQuery(nickname: string, now = Date.now()): RecentQuery[] {
  const trimmed = nickname.trim();
  if (!trimmed || trimmed.length > 40) return readRecentQueries(now);
  const normalized = normalizeNickname(trimmed);
  const next = [
    { nickname: trimmed, at: now },
    ...readRecentQueries(now).filter(
      (item) => normalizeNickname(item.nickname) !== normalized,
    ),
  ].slice(0, MAX);
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // 配额 / 隐私模式：内存里仍然可用
  }
  return next;
}

export function clearRecentQueries(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // 忽略
  }
}
