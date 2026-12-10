import type { PlatformComment } from '../types.js';
import type { DemoTrackSpec } from './catalog.js';

const AUTHOR_NAMES = [
  '晚风',
  '南栀',
  '初一',
  '听雨',
  '北岛',
  '小鹿',
  '半糖',
  '不晚',
  '山月',
  '陈皮',
  '橘络',
  '青柠',
  '慢热',
  '与海',
  '未眠',
  '十九',
  '小满',
  '阿树',
  '南乔',
  '星期八',
  '云吞',
  '夏目',
  '白露',
  '苏打',
  '林深',
  '江迟',
  '顾里',
  '温言',
  '知夏',
  '望舒',
  '拾光',
  '有点困',
  '一颗西柚',
  '冬眠中',
  '银河系',
  '纸飞机',
  '老唱片',
  '不系舟',
  '普通朋友',
];

const NAME_SUFFIXES = ['', '', '', '。', '同学', '呀', '1998', '_', '的耳机', '在听', '0901'];

const MEMORIES = [
  '是我高中午休时用复读机反复倒带的一段',
  '是毕业那天没敢说出口的话',
  '是第一次一个人坐长途火车的窗口',
  '是旧手机里一直没删的录音',
  '是每次加班到深夜都会想起的路灯',
];

const REPLY_TEMPLATES = [
  '+1，同款青春。',
  '抱抱，这首歌真的会把人拽回去。',
  '我也一样，听到第二遍就绷不住了。',
  '这条评论我收藏了。',
  '同款耳机，同款单曲循环。',
];

interface Flavor {
  lyrics: string[];
  seasons: string[];
  places: string[];
  years: number[];
}

const FLAVORS: Record<string, Flavor> = {
  qingtian: {
    lyrics: ['故事的小黄花', '雨下整夜', '好不容易又能再多爱一天'],
    seasons: ['夏天', '梅雨季', '六月'],
    places: ['操场', '放学路', '旧教室'],
    years: [2003, 2008, 2012, 2016],
  },
  xiaocheng: {
    lyrics: ['夏天的风', '小城的傍晚', '橘子汽水'],
    seasons: ['夏天', '七月', '暑期末'],
    places: ['江边', '老街', '屋顶'],
    years: [2019, 2020, 2021, 2022],
  },
  pingfan: {
    lyrics: ['平凡才是唯一的答案', '我曾经跨过山和大海', '直到看见平凡'],
    seasons: ['春天', '深秋', '年末'],
    places: ['环城路', '出租屋', '天台'],
    years: [2014, 2017, 2020, 2023],
  },
  qifeng: {
    lyrics: ['我曾难自拔于世界之大', '起风了', '以爱之名'],
    seasons: ['春天', '毕业季', '九月'],
    places: ['大学城', '旧站台', '海边'],
    years: [2018, 2019, 2021, 2024],
  },
  daoxiang: {
    lyrics: ['回家吧', '稻香', '童年的纸飞机'],
    seasons: ['秋天', '夏末', '收获季'],
    places: ['田埂', '老家', '村口'],
    years: [2008, 2012, 2016, 2020],
  },
};

const GENERIC_CONTENTS = [
  '这首歌我单曲循环了整个{season}。',
  '前奏一响，{place}的风就吹回来了。',
  '想起 {year} 年的{season}，耳机里一直是这首歌。',
  '副歌那句「{lyric}」，{memory}。',
  '今天在地铁上听到，差点坐过站。',
  '推荐给朋友了，他说这歌有旧磁带的味道。',
  '如果把这首歌比作一段路，我愿意多绕两公里。',
  '凌晨两点，文案写不出来，就循环这首。',
  '听完把音量调小，怕吵醒隔壁。',
  '收藏夹里躺了三年，今天终于听懂。',
  '评论区比歌还长，我一页一页翻到现在。',
  '在陌生城市的第一晚，随机到了这首。',
  '没什么故事，就是觉得好听。',
  '这前奏一出来，DNA 动了。',
  '耳机坏了一只，还是舍不得摘。',
  '循环到手机发烫，才发现已经凌晨。',
];

function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function flavorFor(spec: DemoTrackSpec): Flavor {
  return FLAVORS[spec.key] ?? FLAVORS.qingtian!;
}

function pick<T>(rand: () => number, items: T[]): T {
  return items[Math.floor(rand() * items.length)] ?? items[0]!;
}

function authorFor(spec: DemoTrackSpec, authorIndex: number): { id: string; nickname: string } {
  const rand = mulberry32(hashString(`${spec.key}:author:${authorIndex}`));
  const base = AUTHOR_NAMES[authorIndex % AUTHOR_NAMES.length] ?? '听歌的人';
  const suffix = pick(rand, NAME_SUFFIXES);
  return {
    id: `${spec.key}_u${authorIndex}`,
    nickname: `${base}${suffix}`,
  };
}

/**
 * 给定索引生成一条确定性评论。相同 (track, index) 永远得到相同正文，
 * 这样翻页、增量索引与重启后的去重都能对齐。
 */
export function buildDemoComment(
  spec: DemoTrackSpec,
  index: number,
  now: number,
  mode: 'hot' | 'latest' = 'latest',
): PlatformComment {
  const special = spec.specials.find((item) => item.index === index);
  if (special) {
    return {
      platformCommentId: `${spec.key}_c${index}`,
      platformUserId: special.platformUserId,
      nickname: special.nickname,
      avatarUrl: null,
      content: special.content,
      replyTo: special.replyTo ?? null,
      likeCount: special.likeCount,
      postedAt:
        special.minutesAgo != null
          ? now - Math.max(0, special.minutesAgo) * 60_000
          : now - index * 7 * 60_000 - 120_000,
      isHot: Boolean(special.hot) || mode === 'hot',
    };
  }

  const rand = mulberry32(hashString(`${spec.key}:${index}`));
  const flavor = flavorFor(spec);
  const authorIndex = Math.floor(rand() * Math.max(1, spec.authorCount));
  const author = authorFor(spec, authorIndex);
  const template = pick(rand, GENERIC_CONTENTS);
  const content = template
    .replaceAll('{season}', pick(rand, flavor.seasons))
    .replaceAll('{place}', pick(rand, flavor.places))
    .replaceAll('{year}', String(pick(rand, flavor.years)))
    .replaceAll('{lyric}', pick(rand, flavor.lyrics))
    .replaceAll('{memory}', pick(rand, MEMORIES));

  const replyRoll = rand();
  const replyTo =
    replyRoll < 0.12
      ? `回复 @${authorFor(spec, (authorIndex + 17) % Math.max(1, spec.authorCount)).nickname}：${pick(
          rand,
          REPLY_TEMPLATES,
        )}`
      : null;

  const likeCount = Math.floor(rand() * 160) + (index < 200 ? Math.floor(rand() * 120) : 0);

  return {
    platformCommentId: `${spec.key}_c${index}`,
    platformUserId: author.id,
    nickname: author.nickname,
    avatarUrl: null,
    content,
    replyTo,
    likeCount,
    postedAt: now - index * 7 * 60_000 - Math.floor(rand() * 6 * 60_000),
    isHot: mode === 'hot',
  };
}

/** 热评页：优先放标记为 hot 的特殊样本，再按固定步长从全量里取样。 */
export function hotIndexes(spec: DemoTrackSpec, pageSize: number): number[] {
  if (spec.total <= 0) return [];
  const selected = new Set<number>();
  const excluded = new Set<number>();
  for (const special of spec.specials) {
    if (special.hot && special.index < spec.total) selected.add(special.index);
    else if (special.index < spec.total) excluded.add(special.index);
  }
  const step = Math.max(1, Math.floor(spec.total / Math.max(1, pageSize)));
  for (let i = 0; i < spec.total && selected.size < pageSize; i += step) {
    if (!excluded.has(i)) selected.add(i);
  }
  let cursor = 0;
  while (selected.size < pageSize && cursor < spec.total) {
    if (!excluded.has(cursor)) selected.add(cursor);
    cursor += 1;
  }
  return [...selected].slice(0, pageSize);
}

export function latestIndexes(spec: DemoTrackSpec, page: number, pageSize: number): number[] {
  const start = Math.max(0, (page - 1) * pageSize);
  const end = Math.min(spec.total, start + pageSize);
  if (start >= end) return [];
  return Array.from({ length: end - start }, (_, offset) => start + offset);
}

export interface DemoPage {
  comments: PlatformComment[];
  total: number;
  hasMore: boolean;
  nextPage: number | null;
  commentsClosed: boolean;
}

export function buildDemoPage(
  spec: DemoTrackSpec,
  mode: 'hot' | 'latest',
  page: number,
  pageSize: number,
  now = Date.now(),
): DemoPage {
  if (spec.closed) {
    return { comments: [], total: 0, hasMore: false, nextPage: null, commentsClosed: true };
  }
  if (mode === 'hot') {
    const indexes = hotIndexes(spec, pageSize);
    return {
      comments: indexes.map((index) => buildDemoComment(spec, index, now, 'hot')),
      total: spec.total,
      hasMore: false,
      nextPage: null,
      commentsClosed: false,
    };
  }
  const indexes = latestIndexes(spec, page, pageSize);
  const hasMore = page * pageSize < spec.total;
  return {
    comments: indexes.map((index) => buildDemoComment(spec, index, now, 'latest')),
    total: spec.total,
    hasMore,
    nextPage: hasMore ? page + 1 : null,
    commentsClosed: false,
  };
}
