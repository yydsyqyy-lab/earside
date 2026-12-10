import type { Platform } from '@earside/protocol';

export interface DemoSpecial {
  index: number;
  platformUserId: string;
  nickname: string;
  content: string;
  likeCount: number;
  replyTo?: string;
  /** 相对「现在」的分钟数；不填则按索引推算。 */
  minutesAgo?: number;
  hot?: boolean;
}

export interface DemoTrackSpec {
  key: string;
  platform: Platform;
  platformTrackId: string;
  title: string;
  artist: string;
  album: string;
  durationMs: number;
  total: number;
  accent: string;
  note: string;
  closed: boolean;
  authorCount: number;
  seed: number;
  specials: DemoSpecial[];
}

/**
 * 演示曲库：完全本地、确定性的虚构评论数据。
 * 不包含任何真实用户信息；昵称与正文均为脚本生成。
 */
export const DEMO_CATALOG: DemoTrackSpec[] = [
  {
    key: 'qingtian',
    platform: 'netease',
    platformTrackId: '186016',
    title: '晴天',
    artist: '周杰伦',
    album: '叶惠美',
    durationMs: 269_000,
    total: 1203,
    accent: '#f0b45f',
    note: '热评有「阿澈」；第 3 页出现同名用户，第 10 页出现改名样本。',
    closed: false,
    authorCount: 360,
    seed: 20030831,
    specials: [
      {
        index: 0,
        platformUserId: 'n_ache_01',
        nickname: '阿澈',
        content: '副歌那句「故事的小黄花」，是我高中午休时用复读机反复倒带的一段。十年后再听，还是会停在那一句。',
        likeCount: 128,
        replyTo: '回复 @晚风不晚：+1，同款青春。',
        minutesAgo: 120,
        hot: true,
      },
      {
        index: 150,
        platformUserId: 'n_ache_01',
        nickname: '阿澈',
        content: '下雨天听这首，窗外的雨声和鼓点刚好合上。',
        likeCount: 6,
        minutesAgo: 3 * 24 * 60,
      },
      {
        index: 260,
        platformUserId: 'n_ache_02',
        nickname: '阿澈',
        content: '同名而已，我也来留个脚印。这首歌陪我度过了高三最后一个晚自习。',
        likeCount: 3,
        minutesAgo: 5 * 24 * 60,
      },
      {
        index: 620,
        platformUserId: 'n_ache_01',
        nickname: '阿澈',
        content: '第 7 页这条也是我。每次听到「好不容易又能再多爱一天」，都会想起那年操场。',
        likeCount: 12,
        minutesAgo: 8 * 24 * 60,
      },
      {
        index: 900,
        platformUserId: 'n_ache_01',
        nickname: '阿澈今天早睡',
        content: '改了名字，歌单没变。还是会在副歌前把音量调大一点。',
        likeCount: 9,
        minutesAgo: 12 * 24 * 60,
      },
      {
        index: 1050,
        platformUserId: 'n_ache_01',
        nickname: '阿澈今天早睡',
        content: '第 11 页打卡。把这首歌留给以后每一个晴天。',
        likeCount: 4,
        minutesAgo: 20 * 24 * 60,
      },
    ],
  },
  {
    key: 'xiaocheng',
    platform: 'netease',
    platformTrackId: '1955871654',
    title: '小城夏天',
    artist: 'LBI利比',
    album: '小城夏天',
    durationMs: 178_000,
    total: 2760,
    accent: '#6fd3b8',
    note: '含零宽字符与前后空格昵称变体，用来验证归一化。',
    closed: false,
    authorCount: 520,
    seed: 20220618,
    specials: [
      {
        index: 0,
        platformUserId: 'n_ache_01',
        nickname: '阿澈\u200b',
        content: '夏天结束了，蝉鸣还在。耳机里的风比窗外大。',
        likeCount: 88,
        minutesAgo: 75,
        hot: true,
      },
      {
        index: 420,
        platformUserId: 'n_ache_04',
        nickname: ' 阿澈 ',
        content: '来晚了，但还是要说一句：好听。',
        likeCount: 2,
        minutesAgo: 6 * 24 * 60,
      },
      {
        index: 930,
        platformUserId: 'n_ache_01',
        nickname: '阿澈\u200b',
        content: '循环到第七遍，外卖都凉了。',
        likeCount: 11,
        minutesAgo: 18 * 24 * 60,
      },
    ],
  },
  {
    key: 'pingfan',
    platform: 'qqmusic',
    platformTrackId: '0039MnYb0qxYhV',
    title: '平凡之路',
    artist: '朴树',
    album: '猎户星座',
    durationMs: 302_000,
    total: 860,
    accent: '#8f9dff',
    note: 'QQ 音乐适配器样本，页大小 50；热评与第 2 页各有一位「阿澈」。',
    closed: false,
    authorCount: 240,
    seed: 20140716,
    specials: [
      {
        index: 10,
        platformUserId: 'n_ache_01',
        nickname: '阿澈',
        content: '「平凡才是唯一的答案」这句，二十岁听不懂，三十岁不敢听。',
        likeCount: 311,
        minutesAgo: 240,
        hot: true,
      },
      {
        index: 400,
        platformUserId: 'n_ache_02',
        nickname: '阿澈',
        content: '骑车下班路上随机到这首，突然就不想加速了。',
        likeCount: 7,
        minutesAgo: 9 * 24 * 60,
      },
    ],
  },
  {
    key: 'qifeng',
    platform: 'netease',
    platformTrackId: '1330348068',
    title: '起风了',
    artist: '买辣椒也用券',
    album: '起风了',
    durationMs: 325_000,
    total: 50_000,
    accent: '#ef8f8f',
    note: '5 万条超大评论区：演示「已索引 2.5%」这种诚实覆盖度。',
    closed: false,
    authorCount: 2400,
    seed: 20180201,
    specials: [
      {
        index: 45_000,
        platformUserId: 'n_ache_01',
        nickname: '阿澈',
        content: '翻到很后面才看到这条。愿你我都能在风里站稳。',
        likeCount: 1,
        minutesAgo: 300 * 24 * 60,
      },
    ],
  },
  {
    key: 'daoxiang',
    platform: 'netease',
    platformTrackId: '185809',
    title: '稻香',
    artist: '周杰伦',
    album: '魔杰座',
    durationMs: 223_000,
    total: 0,
    accent: '#d6c27a',
    note: '评论区关闭样本：任何查询都必须显示「已关闭」，不能显示 0%。',
    closed: true,
    authorCount: 0,
    seed: 20081015,
    specials: [],
  },
];

export function findDemoTrack(key: string): DemoTrackSpec | undefined {
  return DEMO_CATALOG.find((track) => track.key === key);
}

export function findDemoTrackByPlatformId(
  platform: Platform,
  platformTrackId: string,
): DemoTrackSpec | undefined {
  return DEMO_CATALOG.find(
    (track) => track.platform === platform && track.platformTrackId === platformTrackId,
  );
}
