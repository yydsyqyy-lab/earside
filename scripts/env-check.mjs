/**
 * 环境变量清单校验。
 *
 * 用法：
 *   node scripts/env-check.mjs            # 校验源码里没有清单之外的环境变量
 *   node scripts/env-check.mjs --list     # 打印完整清单
 *   node scripts/env-check.mjs --json     # 输出 JSON
 *
 * 需要先构建 packages/env（npm run build / npm run env:check 会自动做）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXCLUDE_DIRS = new Set(['node_modules', 'dist', 'dist-test', '.data', '.scratch', '.git']);
const EXTENSIONS = new Set(['.ts', '.mts', '.cts', '.mjs', '.cjs', '.js']);
const args = new Set(process.argv.slice(2));

let ENV_SPECS;
let ENV;
try {
  ({ ENV_SPECS, ENV } = await import('../packages/env/dist/index.js'));
} catch {
  console.error('找不到 packages/env/dist，请先运行：npm run build');
  process.exit(1);
}

const specs = [...ENV_SPECS];
const known = new Set(specs.map((spec) => spec.name));
const errors = [];
const refs = [];

// 清单自身与构建产物不参与扫描
const SKIP_FILES = new Set([path.join(ROOT, 'packages', 'env', 'src', 'env.ts')]);

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (EXCLUDE_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full);
      continue;
    }
    if (!EXTENSIONS.has(path.extname(entry.name))) continue;
    if (SKIP_FILES.has(full)) continue;
    scan(full);
  }
}

function addRef(name, file, line) {
  refs.push({ name, file: path.relative(ROOT, file), line });
  if (!known.has(name)) {
    errors.push(`${path.relative(ROOT, file)}:${line} 未在 env.ts 清单中声明：${name}`);
  }
}

function scan(file) {
  const text = fs.readFileSync(file, 'utf8');
  const lines = text.split(/\r?\n/);
  const patterns = [
    /process\.env\.(EARSIDE_[A-Z0-9_]+)/g,
    /process\.env\[['"](EARSIDE_[A-Z0-9_]+)['"]\]/g,
    /^\s*(EARSIDE_[A-Z0-9_]+)\s*:/gm,
    /\benv\.(EARSIDE_[A-Z0-9_]+)\s*=/g,
  ];
  for (let index = 0; index < lines.length; index++) {
    for (const pattern of patterns) {
      pattern.lastIndex = 0;
      let match;
      while ((match = pattern.exec(lines[index])) !== null) {
        addRef(match[1], file, index + 1);
      }
    }
    // 服务端通过 ENV.PORT 这类常量读取，映射回清单里的真实名称
    const constPattern = /\bENV\.([A-Z0-9_]+)\b/g;
    let constMatch;
    while ((constMatch = constPattern.exec(lines[index])) !== null) {
      const name = ENV[constMatch[1]];
      if (name) addRef(name, file, index + 1);
      else errors.push(`${path.relative(ROOT, file)}:${index + 1} 未知 ENV 常量：${constMatch[0]}`);
    }
  }
}

for (const dir of ['apps', 'scripts', 'packages']) {
  const target = path.join(ROOT, dir);
  if (fs.existsSync(target)) walk(target);
}

// 校验清单里的 readers 文件都存在，且行号没有越界
for (const spec of specs) {
  for (const reader of spec.readers) {
    const matched = reader.match(/^(.*):(\d+)$/);
    const file = matched ? matched[1] : reader;
    const line = matched ? Number(matched[2]) : null;
    const absolute = path.join(ROOT, file);
    if (!fs.existsSync(absolute)) {
      errors.push(`${spec.name} 的 readers 路径不存在：${reader}`);
      continue;
    }
    if (line != null) {
      const lineCount = fs.readFileSync(absolute, 'utf8').split(/\r?\n/).length;
      if (line < 1 || line > lineCount) {
        errors.push(`${spec.name} 的 readers 行号越界：${reader}（文件共 ${lineCount} 行）`);
      }
    }
  }
}

// 重复声明
const seen = new Set();
for (const spec of specs) {
  if (seen.has(spec.name)) errors.push(`env.ts 重复声明：${spec.name}`);
  seen.add(spec.name);
}

const counts = specs.reduce(
  (acc, spec) => {
    acc[spec.status] = (acc[spec.status] ?? 0) + 1;
    return acc;
  },
  { active: 0, unused: 0, dead: 0, 'doc-only': 0 },
);

if (args.has('--json')) {
  console.log(
    JSON.stringify({ specs, counts, refs, errors }, null, 2),
  );
  process.exit(errors.length ? 1 : 0);
}

if (args.has('--list')) {
  const statusLabel = {
    active: '生效',
    unused: '未使用',
    dead: '已废弃',
    'doc-only': '仅文档',
  };
  console.log(`环境变量清单：${specs.length} 项`);
  for (const status of ['active', 'unused', 'dead', 'doc-only']) {
    const group = specs.filter((spec) => spec.status === status);
    if (group.length === 0) continue;
    console.log(`\n[${statusLabel[status]}] ${group.length} 项`);
    for (const spec of group) {
      const def = spec.default == null ? '—' : String(spec.default);
      console.log(
        `  ${spec.name.padEnd(28)} ${String(def).padEnd(18)} ${spec.description}`,
      );
    }
  }
  process.exit(errors.length ? 1 : 0);
}

if (errors.length) {
  console.error(`环境变量校验失败：${errors.length} 个问题`);
  for (const error of errors) console.error(`  - ${error}`);
  process.exit(1);
}

const files = new Set(refs.map((ref) => ref.file));
console.log(
  `env:check OK · ${specs.length} 项（active ${counts.active} / unused ${counts.unused} / dead ${counts.dead} / doc-only ${counts['doc-only']}）· 源码引用 ${refs.length} 处 / ${files.size} 个文件`,
);
