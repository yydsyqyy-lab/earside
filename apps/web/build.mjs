import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const webDir = path.join(root, 'apps', 'web');
const outDir = path.join(webDir, 'dist');
const assetsDir = path.join(outDir, 'assets');

const candidates =
  process.platform === 'win32'
    ? [
        path.join(root, 'node_modules', '@esbuild', 'win32-x64', 'esbuild.exe'),
        path.join(root, 'node_modules', 'esbuild', 'bin', 'esbuild'),
      ]
    : [path.join(root, 'node_modules', '.bin', 'esbuild'), path.join(root, 'node_modules', 'esbuild', 'bin', 'esbuild')];

const binary = candidates.find((candidate) => fs.existsSync(candidate));
if (!binary) {
  console.error('未找到 esbuild，请先在项目根目录运行 npm install。');
  process.exit(1);
}

fs.mkdirSync(assetsDir, { recursive: true });

const args = [
  path.join(webDir, 'src', 'main.tsx'),
  '--bundle',
  `--outdir=${assetsDir}`,
  '--entry-names=app',
  '--asset-names=[name]',
  '--loader:.css=css',
  '--format=esm',
  '--target=chrome100',
  '--jsx=automatic',
  '--charset=utf8',
  '--sourcemap',
  '--log-level=warning',
  '--define:process.env.NODE_ENV="production"',
];

const result = spawnSync(binary, args, { cwd: root, stdio: 'inherit', env: process.env });
if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}
if (result.status !== 0) process.exit(result.status ?? 1);

fs.copyFileSync(path.join(webDir, 'index.html'), path.join(outDir, 'index.html'));
console.log('web built → apps/web/dist');
