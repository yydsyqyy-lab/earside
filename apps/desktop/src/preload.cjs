'use strict';

/**
 * 挂件窗口的受控桥（contextIsolation + sandbox）。
 *
 * 两个窗口共用一个 preload：
 * - 小球窗口：拖动 / 点击 / 右键菜单走 IPC；
 * - 面板窗口：注入桌面专用的窗口操作按钮（收起、退出），把「紧凑态高度」报给主进程，
 *   并负责面板 chrome 的拖动（IPC 移动窗口，不改 apps/web 一行代码）。
 */

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('earsideDesktop', {
  isDesktop: true,
  platform: process.platform,
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
  },
  hide: () => ipcRenderer.invoke('earside:hide'),
  togglePin: () => ipcRenderer.invoke('earside:pin'),
  setOpacity: (value) => ipcRenderer.invoke('earside:opacity', value),
  orbDragStart: () => ipcRenderer.send('orb:drag-start'),
  orbDragMove: (dx, dy) => ipcRenderer.send('orb:drag-move', dx, dy),
  orbDragEnd: (moved) => ipcRenderer.send('orb:drag-end', Boolean(moved)),
  orbClick: () => ipcRenderer.send('orb:click'),
  showContextMenu: () => ipcRenderer.send('orb:context-menu'),
  /**
   * 订阅「当前播放」推送（仅小球窗口用）。
   * 返回取消订阅函数，窗口关闭时调用即可。
   */
  onNowPlaying: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('orb:now-playing', handler);
    return () => ipcRenderer.removeListener('orb:now-playing', handler);
  },
});

/* ------------------------------ 面板窗口逻辑 ------------------------------ */

const ACTIONS_HTML = `
  <button type="button" data-act="collapse" title="收起为小球" aria-label="收起为小球">
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M5 9l7 7 7-7" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />
    </svg>
  </button>
  <button type="button" data-act="quit" title="退出侧耳" aria-label="退出侧耳">
    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" />
    </svg>
  </button>
`;

/**
 * 面板拖动：只从 .panel__chrome 的空白/品牌区开始，
 * 用 IPC 移动窗口；不依赖 -webkit-app-region，避免 no-drag 父级覆盖。
 */
function installPanelDrag(panel) {
  if (panel.dataset.earsideDrag === '1') return;
  panel.dataset.earsideDrag = '1';

  let drag = null;
  const isInteractive = (target) =>
    target instanceof Element &&
    Boolean(target.closest('button, input, select, textarea, a, [role="button"]'));

  panel.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    if (isInteractive(event.target)) return;
    if (!(event.target instanceof Element) || !event.target.closest('.panel__chrome')) return;
    drag = { x: event.screenX, y: event.screenY };
    panel.setPointerCapture?.(event.pointerId);
    ipcRenderer.send('panel:drag-start');
    event.preventDefault();
  });

  panel.addEventListener('pointermove', (event) => {
    if (!drag) return;
    ipcRenderer.send('panel:drag-move', event.screenX - drag.x, event.screenY - drag.y);
  });

  const end = (event) => {
    if (!drag) return;
    drag = null;
    try {
      panel.releasePointerCapture?.(event.pointerId);
    } catch {
      // 指针已释放
    }
    ipcRenderer.send('panel:drag-end');
  };
  panel.addEventListener('pointerup', end);
  panel.addEventListener('pointercancel', end);
}

function installPanelChrome() {
  if (!document.body || document.querySelector('.es-window-actions')) return;
  const panel = document.querySelector('.panel');
  if (!panel) return;

  const actions = document.createElement('div');
  actions.className = 'es-window-actions';
  actions.innerHTML = ACTIONS_HTML;
  actions.addEventListener('pointerdown', (event) => event.stopPropagation());
  actions.addEventListener('click', (event) => {
    const button = event.target && event.target.closest ? event.target.closest('button') : null;
    if (!button) return;
    event.preventDefault();
    event.stopPropagation();
    if (button.dataset.act === 'quit') ipcRenderer.send('app:quit');
    else ipcRenderer.send('panel:collapse');
  });
  document.body.appendChild(actions);
  installPanelDrag(panel);

  let last = { compact: null, height: 0 };
  const report = () => {
    const current = document.querySelector('.panel');
    if (!current) return;
    const compact = current.classList.contains('panel--compact');
    const panelRect = current.getBoundingClientRect();
    const footer = document.querySelector('.page-foot');
    const footerRect = footer ? footer.getBoundingClientRect() : null;
    const bottom = Math.max(panelRect.bottom, footerRect ? footerRect.bottom : 0);
    const height = Math.ceil(bottom + 12);
    if (last.compact === compact && Math.abs(last.height - height) <= 2) return;
    last = { compact, height };
    ipcRenderer.send('panel:compact', { compact, height });
  };
  // 强制重算并上报：清掉 last 缓存，保证同样的值也能再发一次。
  const forceReport = () => {
    last = { compact: null, height: 0 };
    report();
  };

  // 紧凑态切换是给 .panel 加/去 class，直接盯这个元素。
  const observer = new MutationObserver(report);
  observer.observe(panel, { attributes: true, attributeFilter: ['class'] });
  if (typeof ResizeObserver === 'function') {
    const resizeObserver = new ResizeObserver(report);
    resizeObserver.observe(panel);
  }
  window.addEventListener('resize', () => setTimeout(report, 80));

  // 面板被收起再展开时，页面没有卸载、也不一定有 resize 事件，
  // 主进程会在 show 之后主动请求一次；页面重新可见/获得焦点时也补报一次。
  ipcRenderer.on('panel:report-compact', forceReport);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) forceReport();
  });
  window.addEventListener('focus', forceReport);

  setTimeout(report, 200);
}

function boot() {
  let tries = 0;
  const tick = () => {
    installPanelChrome();
    if (document.querySelector('.panel') || tries > 60) return;
    tries += 1;
    setTimeout(tick, 150);
  };
  tick();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}
