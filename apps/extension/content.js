/**
 * 页面上下文适配器桥（骨架）。
 *
 * 核心进程永远不持有 Cookie。扩展把页面里的 fetch 暴露成一个受限的 transport：
 * 只允许 music.163.com / y.qq.com 的评论/搜索路径，并只把 JSON 文本回传给扩展页。
 *
 * 注意：这是 P1 的接入点，不是已完成的 live 适配器。P0 之前不要打开自动请求。
 */
const ALLOWED_HOSTS = new Set(['music.163.com', 'y.qq.com', 'c.y.qq.com']);

function allowed(url) {
  try {
    const parsed = new URL(url);
    if (!ALLOWED_HOSTS.has(parsed.hostname)) return false;
    return (
      parsed.pathname.includes('/api/') ||
      parsed.pathname.includes('/comment') ||
      parsed.pathname.includes('/search') ||
      parsed.pathname.includes('/soso/') ||
      parsed.pathname.includes('/base/fcgi-bin/')
    );
  } catch {
    return false;
  }
}

window.addEventListener('message', async (event) => {
  if (event.source !== window) return;
  const data = event.data;
  if (!data || data.type !== 'earside:fetch' || typeof data.url !== 'string') return;
  if (!allowed(data.url)) {
    window.postMessage(
      { type: 'earside:fetch:result', id: data.id, ok: false, status: 0, error: 'URL_NOT_ALLOWED' },
      window.location.origin,
    );
    return;
  }
  try {
    const response = await fetch(data.url, { credentials: 'include', headers: { Accept: 'application/json' } });
    const body = await response.text();
    window.postMessage(
      {
        type: 'earside:fetch:result',
        id: data.id,
        ok: response.ok,
        status: response.status,
        body,
      },
      window.location.origin,
    );
  } catch (error) {
    window.postMessage(
      { type: 'earside:fetch:result', id: data.id, ok: false, status: 0, error: String(error) },
      window.location.origin,
    );
  }
});
