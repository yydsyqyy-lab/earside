'use strict';

const statusEl = document.getElementById('status');
const songEl = document.getElementById('song');
const errorEl = document.getElementById('error');
const openWeb = document.getElementById('open-web');
const openOptions = document.getElementById('open-options');

async function render() {
  const data = await chrome.storage.local.get([
    'earsidePort',
    'earsideToken',
    'earsideStatus',
  ]);
  const status = data.earsideStatus || {};
  const paired = Boolean(data.earsideToken) || Boolean(status.paired);
  statusEl.textContent = paired ? '已配对本地侧耳' : '未配对';
  statusEl.className = paired ? 'ok' : 'bad';
  document.getElementById('port').textContent = String(data.earsidePort || 4317);

  if (status.lastSong) {
    songEl.textContent = `最近上报：${status.lastSong}`;
  } else if (status.lastReportAt) {
    songEl.textContent = '已收到播放上报';
  } else if (status.contentSeenAt) {
    songEl.textContent = '页面脚本已注入，等待播放栏出现 songId';
  } else {
    songEl.textContent = '还没有收到页面消息（加载扩展后请刷新网易云页面）';
  }
  errorEl.textContent = status.lastError ? `错误：${status.lastError}` : '';
}

openWeb.addEventListener('click', () => {
  void chrome.tabs.create({ url: 'https://music.163.com/' });
});

openOptions.addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
});

void render();
