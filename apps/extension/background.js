/**
 * P1 骨架：点击工具栏图标打开侧栏。
 * 真正的适配器桥接在 content.js + 后续的 transport 实现里。
 */
chrome.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: true }).catch(() => {
  // 旧版 Edge/Chrome 没有 sidePanel，忽略
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.set({ installedAt: Date.now() });
});
