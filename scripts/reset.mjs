import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = path.join(root, '.data');
if (!dataDir.startsWith(root + path.sep)) {
  console.error('拒绝删除工作目录之外的文件');
  process.exit(1);
}

for (const name of ['earside.db', 'earside.db-wal', 'earside.db-shm']) {
  const target = path.join(dataDir, name);
  if (fs.existsSync(target)) {
    fs.rmSync(target);
    console.log(`removed ${path.relative(root, target)}`);
  }
}
