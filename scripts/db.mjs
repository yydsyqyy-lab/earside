import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = path.join(root, '.data');
const livePath = path.join(dataDir, 'earside-live.db');
const demoPath = path.join(dataDir, 'earside.db');
const args = process.argv.slice(2);
const command = args.find((arg) => !arg.startsWith('-')) ?? 'stats';
const has = (name) => args.includes(`--${name}`);
const dbArg = args.find((arg) => arg.startsWith('--db='))?.slice('--db='.length);

const dbPath = dbArg
  ? path.resolve(root, dbArg)
  : has('demo')
    ? demoPath
    : has('live')
      ? livePath
      : fs.existsSync(livePath)
        ? livePath
        : demoPath;

function stamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function open(readOnly = false) {
  if (!fs.existsSync(dbPath)) {
    console.error(`数据库不存在：${dbPath}`);
    console.error('先运行 npm run demo:live 或 npm run demo。');
    process.exit(1);
  }
  const db = new DatabaseSync(dbPath, { readOnly });
  if (!readOnly) db.exec('PRAGMA busy_timeout = 5000;');
  return db;
}

function size(file) {
  try {
    return (fs.statSync(file).size / 1024 / 1024).toFixed(2) + ' MB';
  } catch {
    return '—';
  }
}

function coverage(indexed, total) {
  if (!total || total <= 0) return '—';
  const pct = Math.min(100, (indexed / total) * 100).toFixed(3);
  return indexed > total ? `100%（索引数已超过平台 total）` : pct + '%';
}

function stats() {
  const db = open(true);
  console.log(`数据库：${dbPath}`);
  console.log(`文件：${size(dbPath)}   WAL：${size(dbPath + '-wal')}   SHM：${size(dbPath + '-shm')}`);
  console.log(
    'PRAGMA：',
    db.prepare('PRAGMA journal_mode').get(),
    db.prepare('PRAGMA user_version').get(),
  );

  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
    .all()
    .map((row) => row.name);
  console.log('\n表：', tables.join(', '));
  for (const table of tables) {
    if (table.startsWith('sqlite_')) continue;
    try {
      console.log(`  ${table.padEnd(20)} ${db.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get().n}`);
    } catch {
      console.log(`  ${table.padEnd(20)} ?`);
    }
  }

  const rows = db
    .prepare(
      `SELECT t.id, t.title, t.artist, t.platform, t.platform_track_id,
              COUNT(c.id) AS indexed,
              (SELECT p.platform_total FROM track_progress p WHERE p.track_id = t.id) AS total,
              (SELECT p.posted_from FROM track_progress p WHERE p.track_id = t.id) AS posted_from,
              (SELECT p.posted_to FROM track_progress p WHERE p.track_id = t.id) AS posted_to
       FROM track t LEFT JOIN comment c ON c.track_id = t.id
       GROUP BY t.id ORDER BY t.id`,
    )
    .all();
  console.log('\n曲目索引：');
  for (const row of rows) {
    const day = (ms) => (ms == null ? '—' : new Date(Number(ms)).toISOString().slice(0, 10));
    console.log(
      `  #${row.id} ${String(row.title).slice(0, 24).padEnd(26)} ${String(row.artist).slice(0, 14).padEnd(16)} ` +
        `indexed=${String(row.indexed).padStart(6)} total=${String(row.total ?? '—').padStart(9)} ` +
        `coverage=${coverage(row.indexed, row.total)} ` +
        `评论时间=${day(row.posted_from)}~${day(row.posted_to)}`,
    );
  }

  const progress = db
    .prepare(
      `SELECT COUNT(*) AS n,
              SUM(CASE WHEN newest_end = 1 OR oldest_end = 1 OR closed = 1 THEN 1 ELSE 0 END) AS done
       FROM track_progress`,
    )
    .get();
  if (progress?.n) {
    console.log(`\n抓取进度：${progress.n} 首（已到头 ${progress.done ?? 0} 首）`);
  }
  const settingCount = db.prepare('SELECT COUNT(*) AS n FROM setting').get().n;
  console.log(`设置项：${settingCount}（自动预热、省电、冷却、手动锁定等）`);
  db.close();
}

function backup() {
  fs.mkdirSync(path.join(dataDir, 'backups'), { recursive: true });
  const target = path.join(
    dataDir,
    'backups',
    `${path.basename(dbPath, '.db')}-${stamp()}.db`,
  );
  if (fs.existsSync(target)) {
    console.error(`备份文件已存在：${target}`);
    process.exit(1);
  }
  const db = open(false);
  const sqlPath = target.replaceAll("'", "''");
  db.exec(`VACUUM INTO '${sqlPath}'`);
  db.close();
  console.log(`备份完成：${target} (${size(target)})`);
  console.log('这是完整快照，不依赖 -wal / -shm。');
}

function vacuum() {
  const db = open(false);
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  db.exec('VACUUM;');
  db.exec('ANALYZE;');
  db.close();
  console.log(`已检查点并 VACUUM：${dbPath}`);
  console.log(`现在：${size(dbPath)}`);
}

function checkpoint() {
  const db = open(false);
  const result = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
  db.close();
  console.log('WAL checkpoint:', result);
}

function integrity() {
  const db = open(true);
  console.log('integrity_check:', db.prepare('PRAGMA integrity_check').all());
  console.log('foreign_key_check:', db.prepare('PRAGMA foreign_key_check').all());
  db.close();
}

function prune() {
  const db = open(false);
  const now = Date.now();
  const commentCutoff = now - 30 * 86_400_000;
  const userCutoff = now - 7 * 86_400_000;
  const comments = db.prepare('DELETE FROM comment WHERE fetched_at < ?').run(commentCutoff);
  const users = db
    .prepare(
      "UPDATE platform_user SET nickname = '已过期用户', nickname_norm = '已过期用户', avatar_url = NULL WHERE last_seen_at < ?",
    )
    .run(userCutoff);
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  db.close();
  console.log(`已清理评论：${comments.changes} 条（30 天 TTL）`);
  console.log(`已匿名化用户：${users.changes} 条（7 天 TTL）`);
  console.log('提示：这会破坏对应旧评论的昵称检索，但符合本地隐私 TTL。');
}

function reset() {
  const targets = [dbPath, dbPath + '-wal', dbPath + '-shm'];
  for (const target of targets) {
    if (!fs.existsSync(target)) continue;
    try {
      fs.rmSync(target);
      console.log(`removed ${path.relative(root, target)}`);
    } catch (error) {
      console.error(`无法删除 ${target}: ${error.message}`);
      console.error('请先停止 demo:live / demo，再运行。');
      process.exit(1);
    }
  }
  console.log('数据库已删除；下次启动会自动重建。');
}

function help() {
  console.log(`侧耳数据库管理

用法：
  npm run db -- stats        # 表、曲目索引、扫描任务、文件大小（默认）
  npm run db -- backup       # VACUUM INTO 到 .data/backups/
  npm run db -- vacuum       # WAL checkpoint + VACUUM + ANALYZE
  npm run db -- checkpoint   # 只把 WAL 合并回主库
  npm run db -- integrity    # integrity_check + foreign_key_check
  npm run db -- prune        # 手工执行 30 天评论 / 7 天昵称 TTL
  npm run db -- reset        # 删除当前库（需先停止服务）

选择数据库：
  默认优先 .data/earside-live.db，其次 .data/earside.db
  --demo                 强制离线 demo 库
  --live                 强制实时库
  --db=.data/foo.db      指定路径

安全：
  stats / integrity 可只读执行；backup 可在运行时执行；
  vacuum / prune / reset 建议先停止服务，避免和索引写入竞争。
`);
}

try {
  if (command === 'stats') stats();
  else if (command === 'backup') backup();
  else if (command === 'vacuum') vacuum();
  else if (command === 'checkpoint') checkpoint();
  else if (command === 'integrity') integrity();
  else if (command === 'prune') prune();
  else if (command === 'reset') reset();
  else if (command === 'help' || command === '--help') help();
  else {
    help();
    process.exit(1);
  }
} catch (error) {
  console.error('数据库操作失败：', error.message);
  process.exit(1);
}
