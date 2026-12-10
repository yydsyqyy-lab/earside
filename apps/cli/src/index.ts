import fs from 'node:fs';
import path from 'node:path';
import {
  adapterPageSizes,
  type CommentAdapter,
} from '@earside/adapters';
import {
  buildDemoPage,
  createMockAdapter,
  findDemoTrack,
} from '@earside/adapters';
import { parseNeteaseComments, parseQQComments } from '@earside/adapters';
import {
  emptyStateSentence,
  formatPercent,
  normalizeNickname,
  warmPageBudget,
} from '@earside/core-models';

const root = process.cwd();
let failures = 0;

function pass(label: string, detail = ''): void {
  console.log(`  \u2713 ${label}${detail ? `  ${detail}` : ''}`);
}

function fail(label: string, detail: string): void {
  failures += 1;
  console.log(`  \u2717 ${label}  ${detail}`);
}

function assert(condition: boolean, label: string, detail = ''): void {
  if (condition) pass(label, detail);
  else fail(label, detail || '断言失败');
}

function heading(text: string): void {
  console.log(`\n${text}`);
  console.log('─'.repeat(Math.max(18, text.length + 4)));
}

function readFixture(name: string): unknown {
  const file = path.join(root, 'fixtures', name);
  return JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
}

function normalizeChecks(): void {
  heading('1. 昵称归一化（L1 精确匹配的基础）');
  const cases: [string, string, string][] = [
    ['全角转半角', normalizeNickname('ＡＢＣ'), 'abc'],
    ['零宽字符', normalizeNickname('阿\u200b澈'), '阿澈'],
    ['前后空格', normalizeNickname('  阿澈  '), '阿澈'],
    ['连续空白', normalizeNickname('阿   澈'), '阿 澈'],
    ['大小写', normalizeNickname('Ache'), 'ache'],
  ];
  for (const [name, actual, expected] of cases) {
    assert(actual === expected, name, `"${actual}"`);
  }
}

function contractChecks(): void {
  heading('2. 适配器契约（合成 fixtures，不发网络请求）');
  try {
    const parsed = parseNeteaseComments(readFixture('netease-comments-page.json'));
    assert(parsed.total === 1203, '网易云 total 解析', String(parsed.total));
    assert(parsed.comments.length === 4, '网易云评论条数', String(parsed.comments.length));
    const ache = parsed.comments.find((item) => item.nickname === '阿澈');
    assert(Boolean(ache), '网易云字段映射：昵称');
    assert(ache?.likeCount === 128, '网易云字段映射：点赞', String(ache?.likeCount));
    assert(Boolean(ache?.replyTo?.includes('同款青春')), '网易云字段映射：楼中楼');
  } catch (error) {
    fail('网易云契约解析', String(error));
  }

  try {
    const parsed = parseQQComments(readFixture('qqmusic-comments-page.json'));
    assert(parsed.total === 860, 'QQ 音乐 total 解析', String(parsed.total));
    assert(parsed.comments.length === 2, 'QQ 音乐评论条数', String(parsed.comments.length));
    const time = parsed.comments[0]?.postedAt ?? 0;
    assert(time > 1_000_000_000_000, 'QQ 音乐秒级时间戳转毫秒', String(time));
    assert(
      parsed.comments[1]?.replyTo?.includes('同款下班路') === true,
      'QQ 音乐字段映射：回复',
    );
  } catch (error) {
    fail('QQ 音乐契约解析', String(error));
  }
}

async function scanChecks(): Promise<void> {
  heading('3. 本地回放：热评 + 最新 10 页（确定性数据源）');
  const spec = findDemoTrack('qingtian');
  if (!spec) {
    fail('演示曲库', '未找到 qingtian');
    return;
  }
  const adapter: CommentAdapter = createMockAdapter(spec, { latencyMs: 0, jitterMs: 0 });
  const started = performance.now();
  const hot = await adapter.fetchComments({
    platformTrackId: spec.platformTrackId,
    page: 1,
    pageSize: adapter.pageSize,
    mode: 'hot',
  });
  const ids = new Set(hot.comments.map((item) => item.platformCommentId));
  let scanned = hot.comments.length;
  for (let page = 1; page <= 10; page += 1) {
    const result = await adapter.fetchComments({
      platformTrackId: spec.platformTrackId,
      page,
      pageSize: adapter.pageSize,
      mode: 'latest',
    });
    for (const comment of result.comments) ids.add(comment.platformCommentId);
    scanned += result.comments.length;
  }
  const elapsed = performance.now() - started;
  assert(scanned === 1100, '扫描条数（热评 100 + 最新 1000）', String(scanned));
  assert(ids.size <= scanned && ids.size > 1000, '按平台评论 ID 去重', `${ids.size} 唯一`);
  const coverage = ids.size / spec.total;
  pass('覆盖度计算', `${formatPercent(coverage)}（${ids.size}/${spec.total}）`);
  pass('回放耗时', `${elapsed.toFixed(0)}ms（本地确定性数据，不代表真实网络）`);

  const closed = findDemoTrack('daoxiang');
  if (closed) {
    const page = buildDemoPage(closed, 'latest', 1, 100);
    assert(page.commentsClosed && page.comments.length === 0, '评论关闭样本');
  }
  const hotNames = new Set(hot.comments.map((item) => item.nickname));
  assert(!hotNames.has('阿澈今天早睡'), '热评页不提前泄露深层改名样本');
}

function budgetChecks(): void {
  heading('4. IndexWarmer 预算算法');
  for (const [seconds, expected] of [
    [0, 0],
    [14, 0],
    [15, 1],
    [60, 4],
    [180, 12],
    [900, 20],
  ] as const) {
    assert(warmPageBudget(seconds) === expected, `播放 ${seconds}s → ${expected} 页`, String(warmPageBudget(seconds)));
  }
  const sentence = emptyStateSentence({
    indexed: 1200,
    total: 50000,
    coverage: 0.024,
    saturated: false,
    commentsClosed: false,
    nickname: '阿澈',
  });
  assert(sentence.includes('索引仍在增长'), '未饱和空态文案', sentence);
  const saturated = emptyStateSentence({
    indexed: 1203,
    total: 1203,
    coverage: 1,
    saturated: true,
    commentsClosed: false,
  });
  assert(saturated.includes('全部'), '饱和空态文案', saturated);
}

function rateReport(): void {
  heading('5. 速率与页数估算（0.6 req/s 安全线）');
  const onePage = (1 / 0.6).toFixed(1);
  const standard = (80 / 0.6).toFixed(0);
  const deep = (500 / 0.6).toFixed(0);
  console.log(`  页大小    网易云 ${adapterPageSizes.netease} / QQ 音乐 ${adapterPageSizes.qqmusic}`);
  console.log(`  单请求    ${onePage}s（含抖动前）`);
  console.log(`  80 页     ${standard}s（约 ${(Number(standard) / 60).toFixed(1)} 分钟）`);
  console.log(`  500 页    ${deep}s（约 ${(Number(deep) / 60).toFixed(1)} 分钟）`);
  console.log('  说明      演示倍速只缩放本地模拟延迟，不改变生产限速结论。');
}

console.log('\n侧耳 EarSide · P0 本地验证');
console.log('==========================');

if (process.argv.includes('--live')) {
  console.log('\n[拒绝] live 模式未启用：真实适配器需要已登录的页面上下文（扩展/WebView）。');
  console.log('      这是合规约束，不是缺少实现。');
  process.exit(2);
}

normalizeChecks();
contractChecks();
await scanChecks();
budgetChecks();
rateReport();

heading('结论');
if (failures === 0) {
  console.log('  所有本地检查通过。演示适配器与核心算法可继续进入 P1。');
  console.log('  真实平台字段、凭证与风控仍需在 P0 用登录态实测复核。\n');
  process.exit(0);
} else {
  console.log(`  有 ${failures} 项失败，请先修复再继续。\n`);
  process.exit(1);
}
