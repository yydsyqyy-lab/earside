const statusEl = document.getElementById('status');
const openButton = document.getElementById('open');
const LOCAL = 'http://127.0.0.1:4317';

openButton.addEventListener('click', () => {
  chrome.tabs.create({ url: LOCAL });
});

fetch(`${LOCAL}/health`)
  .then((response) => response.json())
  .then((data) => {
    statusEl.textContent = data.ok ? `本地服务已连接 · v${data.version}` : '本地服务异常';
  })
  .catch(() => {
    statusEl.textContent = '未检测到本地服务，请先运行 npm run demo';
    statusEl.style.color = '#ff8d7a';
  });
