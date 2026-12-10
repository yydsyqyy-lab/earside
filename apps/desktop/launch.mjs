import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

/**
 * 桌面端启动器。
 *
 * 为什么需要这一层：Electron 在禁用沙箱（--no-sandbox）时会把自己降成 Low 完整性级别，
 * 那时子进程既枚举不到 cloudmusic.exe、也读不到它的窗口标题，桌面客户端就识别不了。
 * Electron 本身跑不跑低权限我们控制不了，但启动器是普通权限进程，可以在外面把
 * SMTC sidecar 拉起来（Medium 权限），sidecar 只负责写状态文件，服务端只负责读。
 *
 * 另外这里统一负责：
 * - 端口/数据库（桌面端固定 4318 + .data/earside-desktop.db，与网页端互不影响）；
 * - 单实例：端口上已经有侧耳就直接附着，不重复起服务；
 * - 退出：Electron 关闭后把 sidecar 一起收掉，不留孤儿进程；
 * - Chromium 沙箱崩溃时自动加 --no-sandbox 重试，并清掉 ELECTRON_RUN_AS_NODE。
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const require = createRequire(import.meta.url);

const PORT = Number(process.env.EARSIDE_PORT || 4318);
const DB_PATH = process.env.EARSIDE_DB ?? path.join(ROOT, '.data', 'earside-desktop.db');
const SIDECAR_SCRIPT = path.join(ROOT, 'scripts', 'smtc-sidecar.ps1');
const DB_BASE = path.basename(DB_PATH, path.extname(DB_PATH));
const STATE_FILE = path.join(path.dirname(DB_PATH), `nowplaying-${DB_BASE}.json`);
const CONTROL_FILE = path.join(path.dirname(DB_PATH), `control-${DB_BASE}.json`);

let electronPath;
try {
  electronPath = require('electron');
} catch {
  console.error('未找到 electron 依赖，请先在项目根目录运行：npm install');
  process.exit(1);
}
if (typeof electronPath !== 'string') {
  console.error('electron 路径解析失败。');
  process.exit(1);
}

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
env.EARSIDE_PORT = String(PORT);
env.EARSIDE_DB = DB_PATH;
env.EARSIDE_EXTERNAL_SIDECAR = '1';

const passthrough = process.argv.slice(2);
const CRASH_CODES = new Set([-2147483645, -1073741819, 3221225477, 3221226519, 2147483651, -36861]);

/** 端口上是不是已经在跑侧耳（例如上一次没退干净，或用户自己起了服务）。 */
async function probeEarSide() {
  try {
    const response = await fetch(`http://127.0.0.1:${PORT}/health`, {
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

function startSidecar() {
  if (!fs.existsSync(SIDECAR_SCRIPT)) {
    console.warn(`[earside] 找不到 SMTC sidecar：${SIDECAR_SCRIPT}`);
    return null;
  }
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  const child = spawn(
    'powershell.exe',
    [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-WindowStyle',
      'Hidden',
      '-File',
      SIDECAR_SCRIPT,
      '-OutFile',
      STATE_FILE,
      '-ControlFile',
      CONTROL_FILE,
      '-IntervalMs',
      '500',
    ],
    { cwd: ROOT, stdio: 'ignore', windowsHide: true },
  );
  child.on('error', (error) => console.warn(`[earside] sidecar 启动失败：${error.message}`));
  return child;
}

function stopSidecar(child) {
  if (!child || child.killed) return;
  try {
    child.kill();
  } catch {
    // 已经退出
  }
}

function runElectron(args) {
  const startedAt = Date.now();
  const result = spawnSync(electronPath, [...args, HERE], { stdio: 'inherit', env });
  return { ...result, elapsed: Date.now() - startedAt };
}

const looksLikeCrash = (result) =>
  result.status !== 0 && (CRASH_CODES.has(result.status ?? 0) || result.elapsed < 8000);

async function main() {
  const existing = await probeEarSide();
  if (existing) {
    console.log(`[earside] 端口 ${PORT} 上已有侧耳 ${existing.version}，直接附着（不重复启动服务）。`);
  }

  // 已有服务时不再拉 sidecar：那是别人的进程，由它自己管理。
  const sidecar = existing ? null : startSidecar();

  const cleanup = () => stopSidecar(sidecar);
  process.on('exit', cleanup);
  process.on('SIGINT', () => {
    cleanup();
    process.exit(130);
  });
  process.on('SIGTERM', () => {
    cleanup();
    process.exit(143);
  });

  let result = runElectron(passthrough);
  if (result.error) {
    console.error(`启动失败：${result.error.message}`);
    cleanup();
    process.exit(1);
  }

  if (looksLikeCrash(result) && !passthrough.includes('--no-sandbox')) {
    console.log('[earside] Chromium 沙箱在当前会话不可用，改用 --no-sandbox 重试…');
    result = runElectron([...passthrough, '--no-sandbox']);
    if (looksLikeCrash(result)) {
      console.log('[earside] 仍然崩溃，关闭 GPU 再试一次…');
      result = runElectron([...passthrough, '--no-sandbox', '--disable-gpu']);
    }
  }

  cleanup();
  process.exit(result.status ?? 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
