import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * 一键打包：桌面端免安装目录 + 扩展压缩包。
 *
 * 产物：
 *   dist/侧耳-win-x64/                 解压即用的目录（exe + resources + 运行时）
 *   dist/侧耳-<version>-win-x64.zip     上面那个目录的压缩包
 *   dist/侧耳扩展-<version>.zip         浏览器扩展（解压后「加载解压缩的扩展」）
 *
 * 设计取舍：这里不依赖 electron-builder，而是直接复用本地 electron 运行时。
 * 好处是不用联网下载打包器/签名工具，任何能跑 `npm run desktop` 的机器都能复现；
 * 代价是没有安装包（NSIS）和签名，需要的话后续再接。
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
/**
 * 产物一律用 ASCII 文件名。
 * 踩过的坑：Node 的 fs.cpSync 在目标路径含中文时会直接访问冲突（0xC0000005）崩掉，
 * 中文 exe 名在部分解压工具里也会乱码。窗口标题、托盘提示仍然是中文。
 */
const APP_NAME = 'EarSide';
const STAGE = path.join(DIST, `${APP_NAME}-win-x64`);

function log(message) {
  // 同步写：避免 process.exit 时管道里的最后一行被丢掉
  fs.writeSync(1, `[package] ${message}\n`);
}

function run(command, args) {
  const result = spawnSync(command, args, { cwd: ROOT, stdio: 'inherit', shell: false });
  if (result.status !== 0) {
    throw new Error(`命令失败：${command} ${args.join(' ')}（退出码 ${result.status}）`);
  }
}

function runNpm(args) {
  // Windows 上 npm 是 npm.cmd，必须通过 shell 启动
  const result = spawnSync('npm', args, { cwd: ROOT, stdio: 'inherit', shell: true });
  if (result.status !== 0) {
    throw new Error(`npm ${args.join(' ')} 失败（退出码 ${result.status}）`);
  }
}

function runNode(script) {
  run(process.execPath, [script]);
}

function copy(from, to) {
  fs.cpSync(from, to, { recursive: true });
}

/**
 * 用 robocopy 复制大目录。
 * Node 的 fs.cpSync 在「目标路径带中文」时会触发访问冲突（0xC0000005）直接崩溃，
 * 复制 Electron 运行时（200MB+）必须绕开它。
 */
function robocopy(from, to) {
  const result = spawnSync(
    'robocopy',
    [from, to, '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/R:1', '/W:1'],
    { stdio: 'inherit' },
  );
  // robocopy 的退出码 0–7 都表示成功（1 = 有文件被复制）
  if (result.status === null || result.status >= 8) {
    throw new Error(`robocopy 失败（退出码 ${result.status}）`);
  }
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

/**
 * 用 .NET 压缩目录内容；`from` 下的东西会落在压缩包的根目录。
 *
 * 不用 Compress-Archive：PS 5.1 写出来的条目用反斜杠（`locales\af.pak`），
 * 虽然不是所有解压工具都认，但 7-Zip / macOS 上容易出问题。
 * 这里手动建条目并统一成正斜杠，压缩包才是标准的。
 */
function zipContents(from, destination) {
  if (fs.existsSync(destination)) fs.rmSync(destination, { force: true });
  const script = [
    'Add-Type -AssemblyName System.IO.Compression.FileSystem',
    `$root = (Resolve-Path '${from}').Path`,
    `$zip = [System.IO.Compression.ZipFile]::Open('${destination}', 'Create')`,
    'try {',
    '  Get-ChildItem $root -Recurse -File | ForEach-Object {',
    "    $rel = $_.FullName.Substring($root.Length + 1).Replace('\\', '/')",
    '    [void][System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $_.FullName, $rel, [System.IO.Compression.CompressionLevel]::Optimal)',
    '  }',
    '} finally { $zip.Dispose() }',
  ].join('\n');
  run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script]);
}

try {
  log(`版本 ${VERSION}`);
  fs.rmSync(DIST, { recursive: true, force: true });
  ensureDir(DIST);

  // 1. 构建：服务端 tsc → 前端 → 桌面端内嵌服务端 bundle
  log('构建服务端…');
  runNpm(['run', 'build']);
  log('构建前端…');
  runNode('apps/web/build.mjs');
  log('打包内嵌服务端…');
  runNode('apps/desktop/build.mjs');

  // 2. 复制 Electron 运行时（不联网，直接用本地 node_modules 里的）
  const electronDist = path.join(ROOT, 'node_modules', 'electron', 'dist');
  if (!fs.existsSync(electronDist)) {
    throw new Error('找不到 node_modules/electron/dist，请先执行 npm install');
  }
  log('复制 Electron 运行时…');
  try {
    robocopy(electronDist, STAGE);
  } catch (error) {
    throw new Error(`复制 Electron 运行时失败：${error instanceof Error ? error.message : String(error)}`);
  }

  // 默认空应用占位去掉，exe 改名成产品名
  const defaultApp = path.join(STAGE, 'resources', 'default_app.asar');
  if (fs.existsSync(defaultApp)) fs.rmSync(defaultApp);
  const electronExe = path.join(STAGE, 'electron.exe');
  const appExe = path.join(STAGE, `${APP_NAME}.exe`);
  if (fs.existsSync(electronExe)) fs.renameSync(electronExe, appExe);

  // 3. 应用本体（主进程 + 内嵌服务端 + 资源）
  const appDir = path.join(STAGE, 'resources', 'app');
  ensureDir(appDir);
  copy(path.join(ROOT, 'apps', 'desktop', 'src'), path.join(appDir, 'src'));
  copy(path.join(ROOT, 'apps', 'desktop', 'dist'), path.join(appDir, 'dist'));
  copy(path.join(ROOT, 'apps', 'desktop', 'assets'), path.join(appDir, 'assets'));
  fs.writeFileSync(
    path.join(appDir, 'package.json'),
    JSON.stringify(
      {
        name: 'earside-desktop',
        productName: APP_NAME,
        version: VERSION,
        type: 'module',
        main: 'src/main.mjs',
      },
      null,
      2,
    ),
  );

  // 4. 必须放在 asar 之外的资源：
  //    - SMTC 采集脚本（PowerShell 读不了 asar）
  //    - 前端静态文件
  //    - 浏览器扩展（供用户手动安装 / 以后做「导出扩展」）
  const resources = path.join(STAGE, 'resources');
  ensureDir(path.join(resources, 'scripts'));
  copy(
    path.join(ROOT, 'scripts', 'smtc-sidecar.ps1'),
    path.join(resources, 'scripts', 'smtc-sidecar.ps1'),
  );
  copy(path.join(ROOT, 'apps', 'web', 'dist'), path.join(resources, 'web'));
  copy(
    path.join(ROOT, 'extensions', 'netease-web'),
    path.join(resources, 'extension', 'netease-web'),
  );

  // 5. 扩展压缩包：根目录必须是 manifest.json，解压后可以直接加载
  const tempExt = path.join(DIST, '.extension-tmp');
  ensureDir(tempExt);
  copy(path.join(ROOT, 'extensions', 'netease-web'), path.join(tempExt, 'netease-web'));
  fs.writeFileSync(
    path.join(tempExt, 'netease-web', '安装说明.txt'),
    [
      '侧耳 EarSide · 浏览器扩展',
      '',
      '1. 打开 Edge，地址栏输入 edge://extensions（Chrome 用 chrome://extensions）',
      '2. 打开「开发人员模式」',
      '3. 点「加载解压缩的扩展」，选择本文件夹',
      '4. 打开 https://music.163.com 并播放一首歌',
      '5. 侧耳面板顶部应显示「浏览器扩展」来源',
      '',
      '说明：扩展只负责拿到精确的歌曲 ID（songId）；歌名、封面、播放状态由侧耳从系统媒体会话读取。',
      '不装扩展也能用：侧耳会按歌名 + 歌手搜索对齐，只是可能需要在候选里手动确认一次。',
    ].join('\r\n'),
  );
  const extensionZip = path.join(DIST, `${APP_NAME}-extension-${VERSION}.zip`);
  log('压缩扩展…');
  zipContents(path.join(tempExt, 'netease-web'), extensionZip);
  fs.rmSync(tempExt, { recursive: true, force: true });

  // 6. 打包前清掉运行时产物（本地试跑过 exe 会留下 data/ 和 userdata/）
  for (const leftover of ['data', 'userdata']) {
    const dir = path.join(STAGE, leftover);
    if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
  }

  // 7. 免安装目录压缩包
  const portableZip = path.join(DIST, `${APP_NAME}-${VERSION}-win-x64.zip`);
  log('压缩免安装目录（约 100–200 MB，稍等）…');
  zipContents(STAGE, portableZip);

  // 8. 结果
  const size = (file) => `${(fs.statSync(file).size / 1024 / 1024).toFixed(1)} MB`;
  log('完成：');
  log(`  免安装目录  ${path.relative(ROOT, STAGE)}`);
  log(`  免安装压缩  ${path.relative(ROOT, portableZip)}（${size(portableZip)}）`);
  log(`  扩展压缩    ${path.relative(ROOT, extensionZip)}（${size(extensionZip)}）`);
} catch (error) {
  fs.writeSync(
    2,
    `[package] 打包失败：${error instanceof Error ? error.stack ?? error.message : String(error)}\n`,
  );
  process.exit(1);
}
