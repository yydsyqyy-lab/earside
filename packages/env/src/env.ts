/**
 * 侧耳 EarSide 环境变量唯一清单。
 *
 * 约定：
 * - 这里是“清单 + 元数据”，不是 `.env` 加载器；项目仍然不自动读取 .env。
 * - 服务端通过本文件导出的小工具读取并给默认值，避免字符串散落。
 * - 桌面壳 / 启动脚本是纯 JS/Electron，运行时直接读 process.env；
 *   `npm run env:check` 会扫描源码，确保没有清单之外的环境变量。
 * - status:
 *   active   运行时真实生效
 *   unused   代码里曾读取，但没有实际效果
 *   dead     只有写入 / 文档提及，没有读取
 *   doc-only 只存在于设计文档，代码尚未实现
 */

export type EnvOwner = 'server' | 'desktop' | 'scripts' | 'build' | 'verification';
export type EnvStatus = 'active' | 'unused' | 'dead' | 'doc-only';
export type EnvValueType = 'string' | 'number' | 'boolean' | 'path' | 'secret';

export interface EnvSpec {
  readonly name: string;
  readonly owners: readonly EnvOwner[];
  readonly type: EnvValueType;
  readonly default: string | number | boolean | null;
  readonly description: string;
  /** 读取/写入位置，格式 `path:line`；checker 会校验文件存在。 */
  readonly readers: readonly string[];
  readonly status: EnvStatus;
  readonly note?: string;
}

/** 代码里使用的环境变量名称常量。 */
export const ENV = {
  ROOT: 'EARSIDE_ROOT',
  HOST: 'EARSIDE_HOST',
  PORT: 'EARSIDE_PORT',
  DB: 'EARSIDE_DB',
  LOG_DIR: 'EARSIDE_LOG_DIR',
  VERSION: 'EARSIDE_VERSION',
  DEMO_SPEED: 'EARSIDE_DEMO_SPEED',
  TOKEN: 'EARSIDE_TOKEN',
  QUIET: 'EARSIDE_QUIET',
  MAINTENANCE: 'EARSIDE_MAINTENANCE',
  LIVE: 'EARSIDE_LIVE',
  SMTC: 'EARSIDE_SMTC',
  SMTC_SIDECAR: 'EARSIDE_SMTC_SIDECAR',
  COVER_DIR: 'EARSIDE_COVER_DIR',
  OPEN: 'EARSIDE_OPEN',
  DEMO: 'EARSIDE_DEMO',
  AUTO_WARM: 'EARSIDE_AUTO_WARM',
  WEB_DIR: 'EARSIDE_WEB_DIR',
  USER_DATA: 'EARSIDE_USER_DATA',
  EXTERNAL_SIDECAR: 'EARSIDE_EXTERNAL_SIDECAR',
  EXPANDED: 'EARSIDE_EXPANDED',
  EXIT_AFTER_MS: 'EARSIDE_EXIT_AFTER_MS',
  SHOT: 'EARSIDE_SHOT',
  SHOT_DELAY: 'EARSIDE_SHOT_DELAY',
  SHOT_JS: 'EARSIDE_SHOT_JS',
  SHOT_KEEP: 'EARSIDE_SHOT_KEEP',
  TEST: 'EARSIDE_TEST',
  TEST_DELAY: 'EARSIDE_TEST_DELAY',
  SKIP_TSC: 'EARSIDE_SKIP_TSC',
  COVER_MAX_PX: 'EARSIDE_COVER_MAX_PX',
  COVER_LRU: 'EARSIDE_COVER_LRU',
  SESSION_STICKY_MS: 'EARSIDE_SESSION_STICKY_MS',
  BROWSER_MUSIC_GATE: 'EARSIDE_BROWSER_MUSIC_GATE',
} as const;

export type EnvName = (typeof ENV)[keyof typeof ENV];

/**
 * 静态默认值。动态默认（仓库根、数据库同级目录、打包路径）在读取处计算，
 * 清单里的 default 只用于说明。
 */
export const ENV_DEFAULTS = {
  HOST: '127.0.0.1',
  PORT: 4317,
  DB: '.data/earside.db',
  LOG_DIR: '.data/logs',
  VERSION: '1.5.3-desktop',
  DEMO_SPEED: 4,
  QUIET: false,
  MAINTENANCE: true,
  LIVE: false,
  SMTC: true,
  SMTC_SIDECAR: true,
  COVER_DIR: 'covers',
} as const;

export const ENV_SPECS: readonly EnvSpec[] = [
  {
    name: ENV.ROOT,
    owners: ['server', 'desktop'],
    type: 'path',
    default: null,
    description: '资源根目录；服务端从它推导 .data、web dist，桌面壳从它推导开发态路径。',
    readers: ['apps/server/src/config.ts:57', 'apps/desktop/src/main.mjs:41'],
    status: 'active',
    note: '默认：仓库根；打包态为 process.resourcesPath。',
  },
  {
    name: ENV.HOST,
    owners: ['server'],
    type: 'string',
    default: ENV_DEFAULTS.HOST,
    description: 'HTTP / SSE 监听地址，只建议 127.0.0.1。',
    readers: ['apps/server/src/config.ts:63'],
    status: 'active',
  },
  {
    name: ENV.PORT,
    owners: ['server', 'desktop', 'scripts'],
    type: 'number',
    default: ENV_DEFAULTS.PORT,
    description: '本地服务端口；网页默认 4317，桌面默认 4318。',
    readers: [
      'apps/server/src/config.ts:64',
      'apps/desktop/launch.mjs:26',
      'apps/desktop/src/main.mjs:43',
    ],
    status: 'active',
  },
  {
    name: ENV.DB,
    owners: ['server', 'desktop', 'scripts'],
    type: 'path',
    default: ENV_DEFAULTS.DB,
    description: 'SQLite 数据库路径；web live 未显式设置时回退 .data/earside-live.db。',
    readers: [
      'apps/server/src/config.ts:59',
      'apps/desktop/launch.mjs:27',
      'apps/desktop/src/main.mjs:45',
      'scripts/web.mjs:45',
    ],
    status: 'active',
  },
  {
    name: ENV.LOG_DIR,
    owners: ['server', 'desktop'],
    type: 'path',
    default: ENV_DEFAULTS.LOG_DIR,
    description: 'JSONL 日志目录。',
    readers: ['apps/server/src/config.ts:68', 'apps/desktop/src/main.mjs:49'],
    status: 'active',
  },
  {
    name: ENV.VERSION,
    owners: ['server'],
    type: 'string',
    default: ENV_DEFAULTS.VERSION,
    description: '服务端对外展示版本号，注入 bootstrap / 页面。',
    readers: ['apps/server/src/config.ts:71'],
    status: 'active',
    note: '桌面壳使用 app.getVersion() 覆盖，此变量对桌面端无效。',
  },
  {
    name: ENV.DEMO_SPEED,
    owners: ['server'],
    type: 'number',
    default: ENV_DEFAULTS.DEMO_SPEED,
    description: '离线演示倍速；live 模式固定 1×。',
    readers: ['apps/server/src/config.ts:72'],
    status: 'active',
    note: '只是默认值，设置表里的 settings.demoSpeed 可覆盖。',
  },
  {
    name: ENV.AUTO_WARM,
    owners: ['server'],
    type: 'boolean',
    default: true,
    description: '历史上用于关闭自动预热。',
    readers: [],
    status: 'unused',
    note: 'config.autoWarm 从未被消费；UI/设置固定开启。本次已从 config.ts 移除读取。',
  },
  {
    name: ENV.TOKEN,
    owners: ['server'],
    type: 'secret',
    default: null,
    description: '固定本地 API token；不设则每次启动随机生成。',
    readers: ['apps/server/src/config.ts:75'],
    status: 'active',
    note: '网页端由服务端注入 window.__EARSIDE_BOOT__.token。',
  },
  {
    name: ENV.QUIET,
    owners: ['server'],
    type: 'boolean',
    default: ENV_DEFAULTS.QUIET,
    description: '安静模式，降低日志输出。',
    readers: ['apps/server/src/config.ts:77'],
    status: 'active',
  },
  {
    name: ENV.MAINTENANCE,
    owners: ['server'],
    type: 'boolean',
    default: ENV_DEFAULTS.MAINTENANCE,
    description: '是否启动 TTL 清理（启动时 + 每 6 小时）。',
    readers: ['apps/server/src/config.ts:79'],
    status: 'active',
  },
  {
    name: ENV.LIVE,
    owners: ['server', 'scripts'],
    type: 'boolean',
    default: ENV_DEFAULTS.LIVE,
    description: '1 = 实时网易云模式，0 = 离线演示。',
    readers: ['apps/server/src/config.ts:80', 'scripts/web.mjs:44'],
    status: 'active',
    note: 'npm run web-demo 会强制 0；实时用 npm run web。桌面 main.mjs 固定传 live:true。',
  },
  {
    name: ENV.SMTC,
    owners: ['server'],
    type: 'boolean',
    default: ENV_DEFAULTS.SMTC,
    description: 'live 模式下是否读取 Windows SMTC 当前播放。',
    readers: ['apps/server/src/config.ts:81'],
    status: 'active',
    note: '桌面 main.mjs 固定传 smtc:true，此变量对桌面端无效。',
  },
  {
    name: ENV.SMTC_SIDECAR,
    owners: ['server'],
    type: 'boolean',
    default: ENV_DEFAULTS.SMTC_SIDECAR,
    description: 'sidecar 是否由服务端自己拉起。',
    readers: ['apps/server/src/config.ts:83'],
    status: 'active',
    note: '桌面端改用 EARSIDE_EXTERNAL_SIDECAR 决定，此变量对桌面端无效。',
  },
  {
    name: ENV.COVER_DIR,
    owners: ['server'],
    type: 'path',
    default: null,
    description: 'SMTC 封面缓存目录。',
    readers: ['apps/server/src/config.ts:87'],
    status: 'active',
    note: '默认：数据库同级的 covers/。',
  },
  {
    name: ENV.OPEN,
    owners: ['server'],
    type: 'boolean',
    default: false,
    description: '服务启动后尝试打开浏览器。',
    readers: ['apps/server/src/index.ts:20'],
    status: 'active',
    note: '只在直接运行 apps/server/src/index.ts 时生效；桌面 main.mjs 不读。',
  },

  {
    name: ENV.DEMO,
    owners: ['scripts'],
    type: 'boolean',
    default: null,
    description: 'demo.mjs 曾设置 EARSIDE_DEMO=1。',
    readers: [],
    status: 'dead',
    note: '服务端从未读取；本次已从 demo.mjs 移除。',
  },

  {
    name: ENV.WEB_DIR,
    owners: ['desktop'],
    type: 'path',
    default: null,
    description: '桌面壳加载的前端产物目录。',
    readers: ['apps/desktop/src/main.mjs:51'],
    status: 'active',
    note: '开发态 apps/web/dist，打包态 resources/web。',
  },
  {
    name: ENV.USER_DATA,
    owners: ['desktop'],
    type: 'path',
    default: null,
    description: 'Electron / Chromium 配置目录。',
    readers: ['apps/desktop/src/main.mjs:71'],
    status: 'active',
    note: '开发态 .data/desktop/userdata，打包态 exe 同级 userdata。',
  },
  {
    name: ENV.EXTERNAL_SIDECAR,
    owners: ['desktop', 'scripts'],
    type: 'boolean',
    default: null,
    description: '1 = sidecar 由启动器在外部拉起，Electron 只读状态文件。',
    readers: ['apps/desktop/launch.mjs:48', 'apps/desktop/src/main.mjs:158'],
    status: 'active',
    note: 'launch.mjs 固定设为 1。',
  },
  {
    name: ENV.EXPANDED,
    owners: ['desktop'],
    type: 'boolean',
    default: false,
    description: '1 = 启动即展开面板（默认从小球开始）。',
    readers: ['apps/desktop/src/main.mjs:172', 'apps/desktop/src/main.mjs:218'],
    status: 'active',
  },
  {
    name: ENV.EXIT_AFTER_MS,
    owners: ['desktop', 'verification'],
    type: 'number',
    default: 0,
    description: 'N 毫秒后走完整关闭流程退出。',
    readers: ['apps/desktop/src/main.mjs:178'],
    status: 'active',
  },
  {
    name: ENV.SHOT,
    owners: ['desktop', 'verification'],
    type: 'path',
    default: null,
    description: '验证用：截图输出路径。',
    readers: ['apps/desktop/src/main.mjs:829'],
    status: 'active',
  },
  {
    name: ENV.SHOT_DELAY,
    owners: ['desktop', 'verification'],
    type: 'number',
    default: 3500,
    description: '验证用：截图前等待毫秒数。',
    readers: ['apps/desktop/src/main.mjs:831'],
    status: 'active',
  },
  {
    name: ENV.SHOT_JS,
    owners: ['desktop', 'verification'],
    type: 'string',
    default: null,
    description: '验证用：截图前在页面执行的脚本。',
    readers: ['apps/desktop/src/main.mjs:837'],
    status: 'active',
  },
  {
    name: ENV.SHOT_KEEP,
    owners: ['desktop', 'verification'],
    type: 'boolean',
    default: false,
    description: '验证用：截图后不退出。',
    readers: ['apps/desktop/src/main.mjs:849'],
    status: 'active',
  },
  {
    name: ENV.TEST,
    owners: ['desktop', 'verification'],
    type: 'string',
    default: null,
    description: '验证用：offscreen 模拟面板被拖出屏幕。',
    readers: ['apps/desktop/src/main.mjs:855'],
    status: 'active',
  },
  {
    name: ENV.TEST_DELAY,
    owners: ['desktop', 'verification'],
    type: 'number',
    default: 2500,
    description: '验证用：测试动作延迟。',
    readers: ['apps/desktop/src/main.mjs:869'],
    status: 'active',
  },
  {
    name: ENV.SKIP_TSC,
    owners: ['build'],
    type: 'boolean',
    default: false,
    description: '桌面构建时跳过服务端 tsc。',
    readers: ['apps/desktop/build.mjs:28'],
    status: 'active',
  },

  {
    name: ENV.COVER_MAX_PX,
    owners: ['server', 'desktop'],
    type: 'number',
    default: 256,
    description: 'SMTC 封面解码目标宽度。',
    readers: [],
    status: 'doc-only',
    note: '只出现在 docs/播放源与评论来源方案.md，代码未实现。',
  },
  {
    name: ENV.COVER_LRU,
    owners: ['server'],
    type: 'number',
    default: 5,
    description: '封面内存 LRU 张数。',
    readers: [],
    status: 'doc-only',
    note: '只出现在 docs/播放源与评论来源方案.md，代码未实现。',
  },
  {
    name: ENV.SESSION_STICKY_MS,
    owners: ['server'],
    type: 'number',
    default: 2000,
    description: '播放源仲裁粘性窗口。',
    readers: [],
    status: 'doc-only',
    note: '只出现在 docs/播放源与评论来源方案.md，代码未实现。',
  },
  {
    name: ENV.BROWSER_MUSIC_GATE,
    owners: ['server'],
    type: 'string',
    default: 'strict',
    description: '浏览器音乐判定严格度（strict / loose）。',
    readers: [],
    status: 'doc-only',
    note: '只出现在 docs/播放源与评论来源方案.md，代码未实现。',
  },
];

export const ENV_BY_NAME: Readonly<Record<string, EnvSpec>> = Object.fromEntries(
  ENV_SPECS.map((spec) => [spec.name, spec]),
);

function raw(name: EnvName): string | undefined {
  return process.env[name];
}

export function envString(name: EnvName): string | undefined {
  const value = raw(name);
  return value == null || value.trim() === '' ? undefined : value;
}

export function envInt(name: EnvName, fallback: number): number {
  const value = raw(name);
  if (value == null || value.trim() === '') return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.trunc(parsed) : fallback;
}

export function envBool(name: EnvName, fallback: boolean): boolean {
  const value = raw(name);
  if (value == null) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
}
