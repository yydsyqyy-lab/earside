/**
 * 真实网易云只读探针：只取 1 页公开评论 + 1 次搜索，用来确认当前网络下
 * 接口是否可用、total 是否真实。不会写入数据库，也不会输出评论正文。
 *
 *   npm run live:probe -- 186016
 */
const songId = process.argv[2] ?? '186016';
const headers = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  Referer: 'https://music.163.com/',
  Accept: 'application/json, text/plain, */*',
};

async function get(url) {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(20_000) });
  const text = await response.text();
  return { status: response.status, bytes: text.length, payload: JSON.parse(text) };
}

try {
  const comments = await get(
    `https://music.163.com/api/v1/resource/comments/R_SO_4_${encodeURIComponent(songId)}?limit=5&offset=0`,
  );
  const root = comments.payload;
  const hot = root.hotComments?.length ?? 0;
  const latest = root.comments?.length ?? 0;
  console.log('comments', {
    status: comments.status,
    songId,
    total: root.total,
    hot,
    latest,
    more: root.more,
  });

  const search = await get(
    'https://music.163.com/api/search/get/web?s=' +
      encodeURIComponent('起风了 买辣椒也用券') +
      '&type=1&limit=5',
  );
  const songs = search.payload.result?.songs ?? [];
  console.log(
    'search',
    {
      status: search.status,
      count: songs.length,
      top: songs.slice(0, 3).map((song) => ({
        id: song.id,
        title: song.name,
        artist: (song.artists ?? song.ar ?? []).map((item) => item.name).join('/'),
      })),
    },
  );
} catch (error) {
  console.error('live probe failed:', error.message);
  process.exit(1);
}
