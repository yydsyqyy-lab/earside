import {
  app,
  BrowserWindow,
  Menu,
  Tray,
  dialog,
  globalShortcut,
  ipcMain,
  nativeImage,
  screen,
  shell,
} from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureServer } from './server.mjs';
import { loadSettings, saveSettings } from './settings.mjs';

/**
 * 桌面挂件主进程。
 *
 * 结构：
 * - 小球窗口（orb.html）：常驻屏幕边缘，可拖动、单击展开；
 * - 面板窗口：加载本地服务提供的同一套前端（与网页端同一份代码）；
 * - 托盘 + 全局热键：显示/隐藏、置顶、透明度、退出；
 * - 服务生命周期交给 server.mjs / launch.mjs，这里只负责窗口。
 *
 * 注意：桌面端固定 4318 + 独立数据库，和网页端（4317 + ear-side-live.db）互不影响。
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..');
/**
 * 打包态（app.isPackaged）：
 * - 没有 Node、也没有 launch.mjs，所有路径都从 exe 旁边的 resources/ 取；
 * - 数据库放在 exe 同级的 data/（免安装包，便携，不写系统目录）。
 * 开发态仍然是仓库根目录 + .data/。
 */
const PACKAGED = app.isPackaged;
const ROOT =
  process.env.EARSIDE_ROOT ?? (PACKAGED ? process.resourcesPath : path.resolve(APP_DIR, '..', '..'));
const VERSION = app.getVersion();
const PREFERRED_PORT = Number(process.env.EARSIDE_PORT || 4318);
const DB_PATH =
  process.env.EARSIDE_DB ??
  (PACKAGED
    ? path.join(path.dirname(app.getPath('exe')), 'data', 'earside-desktop.db')
    : path.join(ROOT, '.data', 'earside-desktop.db'));
const LOG_DIR = process.env.EARSIDE_LOG_DIR ?? path.join(path.dirname(DB_PATH), 'logs');
const WEB_DIR =
  process.env.EARSIDE_WEB_DIR ??
  (PACKAGED ? path.join(ROOT, 'web') : path.join(ROOT, 'apps', 'web', 'dist'));
const DESKTOP_CSS = path.join(HERE, 'desktop.css');
const ORB_HTML = path.join(HERE, 'orb.html');
const TRAY_ICON = path.join(APP_DIR, 'assets', 'tray.png');
const HOTKEY = 'Control+Alt+F';
const ORB_SIZE = 72;
const EDGE_GAP = 6;
const PANEL_GAP = 12;
/** 面板可见面积低于这个比例，就认为被拖出了屏幕，自动收成小球。 */
const VISIBLE_RATIO_COLLAPSE = 0.55;

/**
 * Chromium 的配置目录必须显式指定：
 * - 打包态落在 exe 同级的 userdata（便携，不写系统 AppData）；
 * - 开发态落在仓库 .data/desktop/userdata；
 * - 可用 EARSIDE_USER_DATA 覆盖。
 * 这台机器上系统 AppData 下的 profile 会让 Chromium 在窗口创建前崩溃。
 */
const USER_DATA_DIR =
  process.env.EARSIDE_USER_DATA ??
  (app.isPackaged
    ? path.join(path.dirname(app.getPath('exe')), 'userdata')
    : path.join(ROOT, '.data', 'desktop', 'userdata'));
try {
  fs.mkdirSync(USER_DATA_DIR, { recursive: true });
  app.setPath('userData', USER_DATA_DIR);
} catch (error) {
  process.stdout.write(`[earside] 配置目录准备失败：${String(error)}\n`);
}

let panelWindow = null;
let orbWindow = null;
/** 面板是否处于网页端自带的紧凑态（紧凑态高度不能写进设置）。 */
let panelCompact = false;
/** 窗口不可见时收到的紧凑态上报，等显示后补上。 */
let pendingCompact = null;
let tray = null;
let serverHandle = null;
let settings = null;
let quitting = false;
let boundsTimer = null;
let moveTimer = null;
let orbDrag = null;
let panelDrag = null;

function log(...args) {
  process.stdout.write(`[earside] ${args.join(' ')}\n`);
}

/** 探测端口上是不是已经有一个侧耳服务；返回 /health 的响应体或 null。 */
async function probeHealth(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/health`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(700),
    });
    if (!response.ok) return null;
    const body = await response.json();
    return body && body.ok === true ? body : null;
  } catch {
    return null;
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showOrb();
  });
  app.whenReady().then(bootstrap).catch(fatal);
}

async function bootstrap() {
  app.setAppUserModelId('com.earside.desktop');
  settings = loadSettings(app.getPath('userData'));

  log(`启动 侧耳桌面挂件 v${VERSION}`);
  log(`资源根目录 ${ROOT}`);
  log(`数据库 ${DB_PATH}`);

  // 打包态没有 launch.mjs，先看端口上是不是已经有侧耳在跑（比如重复双击）。
  const existing = PACKAGED ? await probeHealth(PREFERRED_PORT) : null;
  if (existing) {
    log(`端口 ${PREFERRED_PORT} 上已有侧耳在跑，直接附着`);
    serverHandle = {
      attached: true,
      port: PREFERRED_PORT,
      url: `http://127.0.0.1:${PREFERRED_PORT}`,
      version: existing.version,
      // 附着模式拿不到对方的 token，小球只显示默认态
      token: null,
      stop: async () => {},
    };
  } else {
    serverHandle = await ensureServer({
      preferredPort: PREFERRED_PORT,
      dbPath: DB_PATH,
      logDir: LOG_DIR,
      webDir: WEB_DIR,
      root: ROOT,
      version: VERSION,
      live: true,
      smtc: true,
      // 开发态由 launch.mjs 在外面拉 sidecar（避免 Electron 被 --no-sandbox 降权）；
      // 打包态没有 Node，主进程自己拉：用户正常双击启动是 Medium，能读客户端窗口。
      smtcSidecar: PACKAGED ? true : process.env.EARSIDE_EXTERNAL_SIDECAR !== '1',
      onLog: (message) => log(message),
    });
  }
  log(`本地服务 ${serverHandle.url}（${serverHandle.attached ? '附着' : '内嵌'}）`);

  createPanel(serverHandle.url);
  createOrb();
  startOrbNowPlayingFeed();
  createTray();
  registerShortcuts();
  registerIpc();

  // 默认从一个小球开始；EARSIDE_EXPANDED=1 用于验证面板形态。
  if (process.env.EARSIDE_EXPANDED === '1') expandPanel();
  else showOrb();

  scheduleScreenshot();
  runTestScript();

  const exitAfter = Number(process.env.EARSIDE_EXIT_AFTER_MS || 0);
  if (exitAfter > 0) setTimeout(quit, exitAfter);
}

/* ------------------------------- 面板窗口 ------------------------------- */

function createPanel(url) {
  const bounds = panelBounds(settings);
  panelWindow = new BrowserWindow({
    ...bounds,
    minWidth: 360,
    minHeight: 480,
    maxWidth: 760,
    maxHeight: 1400,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: true,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    title: '侧耳 EarSide',
    icon: TRAY_ICON,
    webPreferences: {
      preload: path.join(HERE, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  panelWindow.setMenuBarVisibility(false);
  panelWindow.setAlwaysOnTop(true, 'screen-saver');

  panelWindow.once('ready-to-show', () => {
    if (settings.expanded && process.env.EARSIDE_EXPANDED === '1') expandPanel();
  });

  panelWindow.on('move', () => {
    scheduleSaveBounds();
    scheduleOffscreenCheck();
  });
  panelWindow.on('resize', scheduleSaveBounds);
  // 任何路径显示面板后都让渲染层补报一次高度（覆盖"隐藏时还停在紧凑态"的情况）。
  panelWindow.on('show', () => requestCompactReport());

  // 关闭窗口只是收成小球，真正退出走托盘/按钮。
  panelWindow.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    collapseToOrb();
  });

  panelWindow.on('closed', () => {
    panelWindow = null;
  });

  panelWindow.webContents.on('did-finish-load', () => {
    void injectDesktopStyles();
  });

  // 页面里的外链一律交给系统浏览器，不在挂件里开新窗口。
  panelWindow.webContents.setWindowOpenHandler(({ url: target }) => {
    void shell.openExternal(target);
    return { action: 'deny' };
  });

  panelWindow.webContents.on('render-process-gone', (_event, details) => {
    log(`渲染进程退出：${details.reason}`);
  });

  void panelWindow.loadURL(url);
}

async function injectDesktopStyles() {
  if (!panelWindow || panelWindow.isDestroyed()) return;
  try {
    const css = fs.readFileSync(DESKTOP_CSS, 'utf8');
    await panelWindow.webContents.insertCSS(css, { cssOrigin: 'user' });
  } catch (error) {
    log(`注入桌面样式失败：${String(error)}`);
  }
}

/** 面板位置：记住用户拖动的位置；越界就回到主屏右上。 */
function panelBounds(current) {
  const area = screen.getPrimaryDisplay().workArea;
  const width = Math.min(Math.max(Number(current.width) || 420, 360), Math.min(760, area.width));
  const height = Math.min(Math.max(Number(current.height) || 720, 480), Math.min(1400, area.height));

  const displays = screen.getAllDisplays();
  const remembered = { x: current.x, y: current.y };
  const visibleOnSomeDisplay =
    typeof remembered.x === 'number' &&
    typeof remembered.y === 'number' &&
    displays.some((display) => {
      const wa = display.workArea;
      return (
        remembered.x >= wa.x - 40 &&
        remembered.x <= wa.x + wa.width - 120 &&
        remembered.y >= wa.y - 10 &&
        remembered.y <= wa.y + wa.height - 120
      );
    });

  if (visibleOnSomeDisplay) {
    return {
      x: Math.round(remembered.x),
      y: Math.round(remembered.y),
      width: Math.round(width),
      height: Math.round(height),
    };
  }
  return {
    x: Math.round(area.x + area.width - width - 24),
    y: Math.round(area.y + 24),
    width: Math.round(width),
    height: Math.round(height),
  };
}

function scheduleSaveBounds() {
  if (boundsTimer) clearTimeout(boundsTimer);
  boundsTimer = setTimeout(() => {
    boundsTimer = null;
    if (!panelWindow || panelWindow.isDestroyed() || !panelWindow.isVisible()) return;
    // 紧凑态的高度由内容决定，不能当成用户设置的展开高度存下来。
    if (panelCompact) return;
    const bounds = panelWindow.getBounds();
    settings.x = bounds.x;
    settings.y = bounds.y;
    settings.width = bounds.width;
    settings.height = bounds.height;
    persist();
  }, 400);
}

/* -------------------------------- 小球窗口 ------------------------------- */

function createOrb() {
  const bounds = orbBounds(settings);
  orbWindow = new BrowserWindow({
    ...bounds,
    width: ORB_SIZE,
    height: ORB_SIZE,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    title: '侧耳',
    webPreferences: {
      preload: path.join(HERE, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false,
    },
  });

  orbWindow.setAlwaysOnTop(true, 'screen-saver');
  orbWindow.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    orbWindow.hide();
  });
  orbWindow.on('closed', () => {
    orbWindow = null;
    stopOrbNowPlayingFeed();
  });
  // 页面每次加载完成后清掉去重 key，保证小球能拿到当前状态
  orbWindow.webContents.on('did-finish-load', () => {
    orbFeedLastKey = null;
  });
  void orbWindow.loadFile(ORB_HTML);
}

/* ------------------------------ 小球播放状态 ------------------------------ */

let orbFeedTimer = null;
/** 上一次发给小球的快照 key，值没变就不重复发。 */
let orbFeedLastKey = null;

/**
 * 把「当前播放」推给小球窗口。
 *
 * 小球是独立的 file:// 页面，拿不到面板里的状态，所以由主进程轮询本地服务
 * （带 x-earside-token），只挑小球需要的四个字段转发。
 */
function startOrbNowPlayingFeed() {
  if (!serverHandle) return;
  const { url, token } = serverHandle;
  // 附着到别人的服务时拿不到 token，小球就只显示默认态
  if (!token) {
    log('小球播放状态：未拿到服务 token（附着模式），只显示默认球');
    return;
  }

  const tick = async () => {
    if (!orbWindow || orbWindow.isDestroyed()) return;
    // 页面还没加载完时发出去会丢，等下一帧再发
    if (orbWindow.webContents.isLoading()) return;
    try {
      const response = await fetch(`${url}/api/v1/now-playing`, {
        headers: { 'x-earside-token': token },
      });
      if (!response.ok) return;
      const body = await response.json();
      // 接口返回的是 { nowPlaying: {...} }
      const data = body?.nowPlaying ?? body;
      // 服务端 SMTC 封面现在是 /cover/... 相对路径；orb 页面是 file://，需要补成绝对地址。
      const rawCover = typeof data?.coverUrl === 'string' ? data.coverUrl : null;
      const coverUrl = rawCover?.startsWith('/') ? `${url}${rawCover}` : rawCover;
      const payload = {
        title: typeof data?.title === 'string' ? data.title : '',
        artist: typeof data?.artist === 'string' ? data.artist : '',
        playing: Boolean(data?.playing),
        coverUrl,
      };
      const key = `${payload.title}|${payload.artist}|${payload.playing}|${payload.coverUrl}`;
      if (key === orbFeedLastKey) return;
      orbFeedLastKey = key;
      log(`orb.nowplaying ${payload.title || '(空)'} playing=${payload.playing} cover=${payload.coverUrl ? '有' : '无'}`);
      orbWindow.webContents.send('orb:now-playing', payload);
    } catch {
      // 服务刚起 / 请求失败：下个周期再试，不打扰用户
    }
  };

  void tick();
  orbFeedTimer = setInterval(() => void tick(), 1000);
  orbFeedTimer.unref?.();
}

function stopOrbNowPlayingFeed() {
  if (orbFeedTimer) clearInterval(orbFeedTimer);
  orbFeedTimer = null;
  orbFeedLastKey = null;
}

/** 小球贴边位置：只吸附左右边缘，垂直方向限制在工作区内。 */
function orbBounds(current) {
  const area = screen.getPrimaryDisplay().workArea;
  const displays = screen.getAllDisplays();
  const remembered = { x: current.orbX, y: current.orbY };
  const visible =
    typeof remembered.x === 'number' &&
    typeof remembered.y === 'number' &&
    displays.some((display) => {
      const wa = display.workArea;
      return (
        remembered.x >= wa.x - ORB_SIZE / 2 &&
        remembered.x <= wa.x + wa.width - ORB_SIZE / 2 &&
        remembered.y >= wa.y - ORB_SIZE / 2 &&
        remembered.y <= wa.y + wa.height - ORB_SIZE / 2
      );
    });

  if (visible) {
    return { x: Math.round(remembered.x), y: Math.round(remembered.y), width: ORB_SIZE, height: ORB_SIZE };
  }
  return {
    x: Math.round(area.x + area.width - ORB_SIZE - EDGE_GAP),
    y: Math.round(area.y + Math.round((area.height - ORB_SIZE) / 2)),
    width: ORB_SIZE,
    height: ORB_SIZE,
  };
}

function snapOrb() {
  if (!orbWindow || orbWindow.isDestroyed()) return;
  const bounds = orbWindow.getBounds();
  const display = screen.getDisplayMatching(bounds);
  const wa = display.workArea;
  const centerX = bounds.x + bounds.width / 2;
  const dockRight = centerX >= wa.x + wa.width / 2;
  const x = dockRight ? wa.x + wa.width - ORB_SIZE - EDGE_GAP : wa.x + EDGE_GAP;
  const y = Math.min(Math.max(bounds.y, wa.y + EDGE_GAP), wa.y + wa.height - ORB_SIZE - EDGE_GAP);
  orbWindow.setPosition(Math.round(x), Math.round(y));
  settings.orbX = Math.round(x);
  settings.orbY = Math.round(y);
  persist();
}

function showOrb() {
  if (!orbWindow || orbWindow.isDestroyed()) return;
  const bounds = orbBounds(settings);
  orbWindow.setBounds(bounds);
  orbWindow.show();
  orbWindow.moveTop();
}

/* ------------------------------- 展开 / 收起 ----------------------------- */

function expandPanel() {
  if (!panelWindow || panelWindow.isDestroyed()) return;

  const orb = orbWindow && !orbWindow.isDestroyed() ? orbWindow.getBounds() : null;
  const anchor = orb ?? screen.getPrimaryDisplay().workArea;
  const display = screen.getDisplayMatching(anchor);
  const wa = display.workArea;
  const width = Math.min(Math.max(Number(settings.width) || 420, 360), Math.min(760, wa.width));
  const height = Math.min(Math.max(Number(settings.height) || 720, 480), Math.min(1400, wa.height));

  const hasSaved = typeof settings.x === 'number' && typeof settings.y === 'number';
  let x;
  let y;
  if (hasSaved) {
    x = settings.x;
    y = settings.y;
  } else if (orb) {
    // 第一次展开：贴着小球所在的那一侧弹出
    const dockRight = orb.x + orb.width / 2 >= wa.x + wa.width / 2;
    x = dockRight ? orb.x - width - PANEL_GAP : orb.x + orb.width + PANEL_GAP;
    y = Math.round(orb.y + orb.height / 2 - height / 3);
  } else {
    x = wa.x + wa.width - width - 24;
    y = wa.y + 24;
  }

  x = Math.min(Math.max(x, wa.x + 8), wa.x + wa.width - width - 8);
  y = Math.min(Math.max(y, wa.y + 8), wa.y + wa.height - height - 8);

  panelWindow.setBounds({ x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) });
  panelCompact = false;
  panelWindow.show();
  panelWindow.focus();
  // 页面可能还停留在紧凑态：显示后先应用之前缓存的测量，再让渲染层重报一次。
  if (pendingCompact) {
    applyCompactMeasure(pendingCompact);
    pendingCompact = null;
  }
  requestCompactReport();
  settings.expanded = true;
  persist();
  refreshTrayMenu();
}

/** 请求渲染层重新上报面板高度（页面从隐藏恢复时，窗口尺寸变化不一定触发上报）。 */
function requestCompactReport() {
  if (!panelWindow || panelWindow.isDestroyed()) return;
  panelWindow.webContents.send('panel:report-compact');
}

/** 应用渲染层上报的紧凑态高度。 */
function applyCompactMeasure(payload) {
  if (!panelWindow || panelWindow.isDestroyed()) return;
  const compact = Boolean(payload && payload.compact);
  const bounds = panelWindow.getBounds();

  if (compact) {
    const requested = Number(payload && payload.height);
    if (!Number.isFinite(requested)) return;
    const height = Math.min(Math.max(Math.round(requested), 150), Math.max(bounds.height, 150));
    if (Math.abs(height - bounds.height) <= 2) return;
    panelCompact = true;
    panelWindow.setBounds({ ...bounds, height }, false);
    return;
  }

  panelCompact = false;
  const target = Math.min(Math.max(Number(settings.height) || 720, 480), 1400);
  if (Math.abs(target - bounds.height) <= 2) return;
  const display = screen.getDisplayMatching(bounds);
  const wa = display.workArea;
  const y = Math.min(Math.max(bounds.y, wa.y + 8), wa.y + wa.height - target - 8);
  panelWindow.setBounds({ ...bounds, y: Math.round(y), height: Math.round(target) }, false);
}

function collapseToOrb() {
  if (!panelWindow || panelWindow.isDestroyed()) return;
  if (panelWindow.isVisible() && !panelCompact) {
    const bounds = panelWindow.getBounds();
    settings.x = bounds.x;
    settings.y = bounds.y;
    settings.width = bounds.width;
    settings.height = bounds.height;
  }
  panelWindow.hide();
  panelCompact = false;
  settings.expanded = false;
  persist();
  showOrb();
  refreshTrayMenu();
}

function togglePanel() {
  if (panelWindow && !panelWindow.isDestroyed() && panelWindow.isVisible()) collapseToOrb();
  else expandPanel();
}

/** 面板被拖出屏幕：收成小球，并把小球放到对应的屏幕边缘。 */
function collapseAfterOffscreenDrag() {
  if (!panelWindow || panelWindow.isDestroyed() || !panelWindow.isVisible()) return;
  const bounds = panelWindow.getBounds();
  const display = screen.getDisplayMatching(bounds);
  const wa = display.workArea;
  const dockRight = bounds.x + bounds.width / 2 > wa.x + wa.width / 2;
  const x = dockRight ? wa.x + wa.width - ORB_SIZE - EDGE_GAP : wa.x + EDGE_GAP;
  const y = Math.min(Math.max(bounds.y + 32, wa.y + EDGE_GAP), wa.y + wa.height - ORB_SIZE - EDGE_GAP);

  // 下次展开重新按小球位置锚定，避免又弹回屏幕外。
  settings.x = null;
  settings.y = null;
  collapseToOrb();
  if (orbWindow && !orbWindow.isDestroyed()) {
    orbWindow.setPosition(Math.round(x), Math.round(y));
    settings.orbX = Math.round(x);
    settings.orbY = Math.round(y);
    persist();
  }
  log('面板被拖出屏幕，已自动收起为小球');
}

/** 窗口在当前屏幕工作区里的可见面积比例。 */
function visibleRatio(bounds, area) {
  const ix = Math.max(0, Math.min(bounds.x + bounds.width, area.x + area.width) - Math.max(bounds.x, area.x));
  const iy = Math.max(0, Math.min(bounds.y + bounds.height, area.y + area.height) - Math.max(bounds.y, area.y));
  const total = Math.max(1, bounds.width * bounds.height);
  return (ix * iy) / total;
}

function scheduleOffscreenCheck() {
  if (moveTimer) clearTimeout(moveTimer);
  moveTimer = setTimeout(() => {
    moveTimer = null;
    if (!panelWindow || panelWindow.isDestroyed() || !panelWindow.isVisible()) return;
    const bounds = panelWindow.getBounds();
    const display = screen.getDisplayMatching(bounds);
    if (visibleRatio(bounds, display.workArea) < VISIBLE_RATIO_COLLAPSE) {
      collapseAfterOffscreenDrag();
    }
  }, 160);
}

/* -------------------------------- 托盘 / 外观 --------------------------- */

function persist() {
  saveSettings(app.getPath('userData'), settings);
}

function applyAlwaysOnTop() {
  for (const win of [panelWindow, orbWindow]) {
    if (win && !win.isDestroyed()) win.setAlwaysOnTop(settings.alwaysOnTop, 'screen-saver');
  }
}

function setAlwaysOnTop(value) {
  settings.alwaysOnTop = Boolean(value);
  persist();
  applyAlwaysOnTop();
}

function setOpacity(value) {
  if (!panelWindow || panelWindow.isDestroyed()) return;
  try {
    panelWindow.setOpacity(value);
  } catch {
    // 透明窗口在部分 Windows 版本上不支持窗口级透明度
  }
}

function applyOpacity() {
  setOpacity(settings.dimOnBlur && !panelWindow?.isFocused() ? 0.72 : settings.opacity);
}

function quit() {
  quitting = true;
  app.quit();
}

function createTray() {
  let image = nativeImage.createEmpty();
  try {
    if (fs.existsSync(TRAY_ICON)) image = nativeImage.createFromPath(TRAY_ICON);
  } catch {
    // 图标缺失也能跑
  }
  try {
    tray = new Tray(image);
  } catch (error) {
    log(`托盘创建失败：${String(error)}`);
    return;
  }
  tray.setToolTip(`侧耳 EarSide ${VERSION}`);
  tray.setContextMenu(buildTrayMenu());
  tray.on('click', togglePanel);
  tray.on('double-click', togglePanel);
}

function refreshTrayMenu() {
  if (tray) tray.setContextMenu(buildTrayMenu());
}

function buildTrayMenu() {
  const expanded = Boolean(panelWindow && !panelWindow.isDestroyed() && panelWindow.isVisible());
  return Menu.buildFromTemplate([
    { label: expanded ? '收起为小球' : '展开面板', accelerator: 'Ctrl+Alt+F', click: togglePanel },
    {
      label: '隐藏挂件',
      click: () => {
        panelWindow?.hide();
        orbWindow?.hide();
      },
    },
    { type: 'separator' },
    {
      label: '窗口置顶',
      type: 'checkbox',
      checked: Boolean(settings.alwaysOnTop),
      click: (item) => {
        setAlwaysOnTop(item.checked);
        refreshTrayMenu();
      },
    },
    {
      label: '面板失焦变半透明',
      type: 'checkbox',
      checked: Boolean(settings.dimOnBlur),
      click: (item) => {
        settings.dimOnBlur = item.checked;
        persist();
        applyOpacity();
      },
    },
    {
      label: '面板不透明度',
      submenu: [1, 0.95, 0.9, 0.85, 0.8].map((value) => ({
        label: `${Math.round(value * 100)}%`,
        type: 'radio',
        checked: Math.abs(settings.opacity - value) < 0.001,
        click: () => {
          settings.opacity = value;
          persist();
          applyOpacity();
        },
      })),
    },
    { type: 'separator' },
    { label: '重新加载界面', click: () => panelWindow?.reload() },
    { label: '开发者工具', click: () => panelWindow?.webContents.openDevTools({ mode: 'detach' }) },
    { label: '打开数据库目录', click: () => void shell.openPath(path.dirname(DB_PATH)) },
    { label: '打开日志目录', click: () => void shell.openPath(LOG_DIR) },
    { type: 'separator' },
    { label: `服务端口 ${serverHandle?.port ?? PREFERRED_PORT}`, enabled: false },
    { label: `版本 ${VERSION}`, enabled: false },
    { label: '退出侧耳', click: quit },
  ]);
}

/* -------------------------------- IPC 通道 ------------------------------ */

function registerIpc() {
  ipcMain.handle('earside:hide', () => {
    panelWindow?.hide();
    orbWindow?.hide();
  });
  ipcMain.handle('earside:pin', () => {
    setAlwaysOnTop(!settings.alwaysOnTop);
    refreshTrayMenu();
    return settings.alwaysOnTop;
  });
  ipcMain.handle('earside:opacity', (_event, value) => {
    const next = Number(value);
    if (!Number.isFinite(next)) return settings.opacity;
    settings.opacity = Math.min(1, Math.max(0.2, next));
    persist();
    applyOpacity();
    return settings.opacity;
  });

  // 小球拖动：渲染层只上报位移，窗口位置由主进程按「起点 + 位移」计算。
  ipcMain.on('orb:drag-start', () => {
    if (!orbWindow || orbWindow.isDestroyed()) return;
    const [x, y] = orbWindow.getPosition();
    orbDrag = { originX: x, originY: y };
  });
  ipcMain.on('orb:drag-move', (_event, dx, dy) => {
    if (!orbWindow || orbWindow.isDestroyed() || !orbDrag) return;
    orbWindow.setPosition(
      Math.round(orbDrag.originX + Number(dx || 0)),
      Math.round(orbDrag.originY + Number(dy || 0)),
    );
  });
  ipcMain.on('orb:drag-end', (_event, moved) => {
    orbDrag = null;
    if (!orbWindow || orbWindow.isDestroyed()) return;
    if (moved) snapOrb();
    else togglePanel();
  });
  ipcMain.on('orb:click', () => togglePanel());
  ipcMain.on('orb:context-menu', () => {
    const menu = buildTrayMenu();
    menu.popup({ window: orbWindow ?? undefined });
  });

  ipcMain.on('panel:drag-start', () => {
    if (!panelWindow || panelWindow.isDestroyed()) return;
    const [x, y] = panelWindow.getPosition();
    panelDrag = { originX: x, originY: y };
  });
  ipcMain.on('panel:drag-move', (_event, dx, dy) => {
    if (!panelWindow || panelWindow.isDestroyed() || !panelDrag) return;
    panelWindow.setPosition(
      Math.round(panelDrag.originX + Number(dx || 0)),
      Math.round(panelDrag.originY + Number(dy || 0)),
    );
  });
  ipcMain.on('panel:drag-end', () => {
    panelDrag = null;
  });

  // 面板紧凑态：窗口高度跟着面板内容走，展开时还原成用户设置的展开高度。
  ipcMain.on('panel:compact', (_event, payload) => {
    if (!panelWindow || panelWindow.isDestroyed()) return;
    // 窗口不可见时先记下来，等 show 之后再应用，避免高度上报被丢掉。
    if (!panelWindow.isVisible()) {
      pendingCompact = payload;
      return;
    }
    applyCompactMeasure(payload);
  });

  ipcMain.on('panel:collapse', () => collapseToOrb());
  ipcMain.on('app:quit', () => quit());
}

function registerShortcuts() {
  const candidates = [HOTKEY, 'Control+Alt+E', 'Control+Shift+F', 'Control+Alt+D'];
  for (const accelerator of candidates) {
    if (globalShortcut.register(accelerator, togglePanel)) {
      if (accelerator !== HOTKEY) log(`全局热键 ${HOTKEY} 被占用，改用 ${accelerator}`);
      else log(`全局热键 ${accelerator} 已注册`);
      return;
    }
  }
  log('全局热键都注册失败，只能通过托盘或小球展开');
}

/* -------------------------------- 验证钩子 ------------------------------ */

/** 验证用：EARSIDE_SHOT=<png> 截图，EARSIDE_SHOT_JS 可先执行一段页面脚本。 */
function scheduleScreenshot() {
  const target = process.env.EARSIDE_SHOT;
  if (!target) return;
  const delay = Number(process.env.EARSIDE_SHOT_DELAY || 3500);
  setTimeout(async () => {
    try {
      const win =
        panelWindow && !panelWindow.isDestroyed() && panelWindow.isVisible() ? panelWindow : orbWindow;
      if (!win || win.isDestroyed()) return;
      const script = process.env.EARSIDE_SHOT_JS;
      if (script) {
        await win.webContents.executeJavaScript(script, true);
        await new Promise((resolve) => setTimeout(resolve, 900));
      }
      const image = await win.capturePage();
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, image.toPNG());
      log(`截图已保存 ${target}`);
    } catch (error) {
      log(`截图失败：${String(error)}`);
    }
    if (process.env.EARSIDE_SHOT_KEEP !== '1') quit();
  }, delay);
}

/** 验证用：EARSIDE_TEST=offscreen 模拟「面板被拖出屏幕」。 */
function runTestScript() {
  const mode = process.env.EARSIDE_TEST;
  if (!mode) return;
  if (mode === 'offscreen') {
    setTimeout(() => {
      if (!panelWindow || panelWindow.isDestroyed()) return;
      const bounds = panelWindow.getBounds();
      const display = screen.getDisplayMatching(bounds);
      const wa = display.workArea;
      panelWindow.setBounds({ ...bounds, x: wa.x + wa.width - Math.round(bounds.width * 0.2) });
      setTimeout(() => {
        log(
          `test.offscreen expanded=${settings.expanded} panelVisible=${panelWindow?.isVisible()} orbVisible=${orbWindow?.isVisible()} orbX=${settings.orbX}`,
        );
      }, 800);
    }, Number(process.env.EARSIDE_TEST_DELAY || 2500));
  }
}

function fatal(error) {
  const message = error instanceof Error ? error.message : String(error);
  log(`启动失败：${message}`);
  try {
    dialog.showErrorBox('侧耳启动失败', message);
  } catch {
    // 无界面环境忽略
  }
  quit();
}

/* -------------------------------- 生命周期 ------------------------------ */

app.on('window-all-closed', () => {
  // 托盘常驻：不退出
});

app.on('before-quit', (event) => {
  // 只要服务还活着，就先停机再退出（托盘退出、系统关机、app.quit() 都走这里）。
  if (!serverHandle) return;
  event.preventDefault();
  quitting = true;
  const handle = serverHandle;
  serverHandle = null;
  void (async () => {
    try {
      await handle.stop();
    } finally {
      app.quit();
    }
  })();
});

app.on('will-quit', () => {
  stopOrbNowPlayingFeed();
  globalShortcut.unregisterAll();
  if (tray) {
    tray.destroy();
    tray = null;
  }
});
