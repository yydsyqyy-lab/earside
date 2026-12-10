import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const demo = process.argv.includes('--demo');
const live = !demo;

function runNode(script, args) {
  return spawnSync(process.execPath, [path.join(root, script), ...args], {
    cwd: root,
    stdio: 'inherit',
    env: process.env,
  });
}

function build() {
  const tsc = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc');
  if (!fs.existsSync(tsc)) {
    console.error('未找到依赖，请先在项目根目录运行 npm install。');
    process.exit(1);
  }
  console.log('› 编译服务端…');
  const compiled = spawnSync(process.execPath, [tsc, '-b', 'apps/server', 'apps/cli'], {
    cwd: root,
    stdio: 'inherit',
    env: process.env,
  });
  if (compiled.status !== 0) process.exit(compiled.status ?? 1);

  console.log('› 构建前端…');
  const built = runNode('apps/web/build.mjs', []);
  if (built.status !== 0) process.exit(built.status ?? 1);
}

build();

const child = spawn(process.execPath, [path.join(root, 'apps/server/dist/index.js')], {
  cwd: root,
  stdio: 'inherit',
  env: {
    ...process.env,
    EARSIDE_LIVE: live ? '1' : '0',
    ...(live && !process.env.EARSIDE_DB
      ? { EARSIDE_DB: path.join(root, '.data', 'earside-live.db') }
      : {}),
  },
});

console.log(
  live
    ? '› 启动实时网页端（SMTC + 真实网易云；Ctrl+C 停止）'
    : '› 启动离线 demo 网页端（本地虚构曲库；Ctrl+C 停止）',
);

const forward = (signal) => {
  if (!child.killed) child.kill(signal);
};
process.on('SIGINT', () => forward('SIGINT'));
process.on('SIGTERM', () => forward('SIGTERM'));
child.on('exit', (code) => process.exit(code ?? 0));
