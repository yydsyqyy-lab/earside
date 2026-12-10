'use strict';

const portInput = document.getElementById('port');
const tokenInput = document.getElementById('token');
const status = document.getElementById('status');

async function load() {
  const data = await chrome.storage.local.get(['earsidePort', 'earsideToken']);
  portInput.value = String(data.earsidePort || 4317);
  tokenInput.value = typeof data.earsideToken === 'string' ? data.earsideToken : '';
}

async function save() {
  const port = Number(portInput.value) || 4317;
  const token = tokenInput.value.trim() || null;
  // 手动改端口后清掉多端口登记表，让后台按新端口重新探测/配对。
  await chrome.storage.local.set({ earsidePort: port, earsideToken: token, earsideTokens: {} });
  if (!token) {
    await pair(port);
  } else {
    status.textContent = `已保存：127.0.0.1:${port}`;
  }
}

async function pair(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/v1/connector/pair`, {
      cache: 'no-store',
      headers: { 'X-EarSide-Connector': 'web-extension' },
    });
    const data = await response.json();
    if (!response.ok || !data.token) throw new Error(data.message || `HTTP ${response.status}`);
    tokenInput.value = data.token;
    await chrome.storage.local.set({ earsidePort: port, earsideToken: data.token });
    status.textContent = `配对成功：127.0.0.1:${port}`;
  } catch (error) {
    status.textContent = `配对失败：${error.message}\n先启动 npm run demo:live，再试。`;
  }
}

async function test() {
  const port = Number(portInput.value) || 4317;
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/v1/connector/pair`, {
      cache: 'no-store',
      headers: { 'X-EarSide-Connector': 'web-extension' },
    });
    const data = await response.json();
    if (!response.ok || !data.token) throw new Error(data.message || `HTTP ${response.status}`);
    tokenInput.value = data.token;
    await chrome.storage.local.set({ earsidePort: port, earsideToken: data.token });
    status.textContent = `连接成功：127.0.0.1:${port}`;
  } catch (error) {
    status.textContent = `失败：${error.message}`;
  }
}

document.getElementById('save').addEventListener('click', () => void save());
document.getElementById('test').addEventListener('click', () => void test());
void load();
