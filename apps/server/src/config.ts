import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { ENV, ENV_DEFAULTS, envBool, envInt } from '@earside/env';

export interface AppConfig {
  root: string;
  host: string;
  port: number;
  dbPath: string;
  logDir: string;
  webDir: string;
  version: string;
  demoSpeed: number;
  token: string;
  quiet: boolean;
  maintenance: boolean;
  /** 实时模式：真实网易云评论 + SMTC 识别当前播放；默认关闭，避免误触真实平台。 */
  live: boolean;
  /** 实时模式下是否启动 Windows SMTC sidecar。 */
  smtc: boolean;
  /** SMTC sidecar 是否由本进程拉起；桌面端由启动器在外面拉起（权限更高）。 */
  smtcSidecar: boolean;
  /** SMTC 封面的本地缓存目录（sidecar 写、服务端只读）。 */
  coversDir: string;
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, '../../..');

export interface ConfigOverrides {
  port?: number;
  dbPath?: string;
  logDir?: string;
  webDir?: string;
  demoSpeed?: number;
  quiet?: boolean;
  token?: string;
  maintenance?: boolean;
  live?: boolean;
  smtc?: boolean;
  /** 由外部启动器拉起 sidecar 时设为 false，服务只读状态文件。 */
  smtcSidecar?: boolean;
  /** 仓库资源根目录；桌面端打包后指向 app.asar 外部的 resources。 */
  root?: string;
  /** 对外展示的版本号；桌面端会覆盖。 */
  version?: string;
  /** 封面缓存目录；默认放在数据库同级的 covers/ 下。 */
  coversDir?: string;
}

/**
 * 服务端配置：变量名与静态默认值来自 @earside/env 的唯一清单，
 * 动态路径（仓库根、数据库同级 covers）在这里计算。
 */
export function loadConfig(overrides: ConfigOverrides = {}): AppConfig {
  const root = overrides.root ?? process.env[ENV.ROOT] ?? REPO_ROOT;
  const dbPath =
    overrides.dbPath ?? process.env[ENV.DB] ?? path.join(root, ENV_DEFAULTS.DB);

  return {
    root,
    host: process.env[ENV.HOST] ?? ENV_DEFAULTS.HOST,
    port: overrides.port ?? envInt(ENV.PORT, ENV_DEFAULTS.PORT),
    dbPath,
    logDir:
      overrides.logDir ??
      process.env[ENV.LOG_DIR] ??
      path.join(root, ENV_DEFAULTS.LOG_DIR),
    webDir: overrides.webDir ?? path.join(root, 'apps', 'web', 'dist'),
    version: overrides.version ?? process.env[ENV.VERSION] ?? ENV_DEFAULTS.VERSION,
    demoSpeed: overrides.demoSpeed ?? envInt(ENV.DEMO_SPEED, ENV_DEFAULTS.DEMO_SPEED),
    token:
      overrides.token ??
      process.env[ENV.TOKEN] ??
      randomBytes(24).toString('hex'),
    quiet: overrides.quiet ?? envBool(ENV.QUIET, ENV_DEFAULTS.QUIET),
    maintenance:
      overrides.maintenance ?? envBool(ENV.MAINTENANCE, ENV_DEFAULTS.MAINTENANCE),
    live: overrides.live ?? envBool(ENV.LIVE, ENV_DEFAULTS.LIVE),
    smtc: overrides.smtc ?? envBool(ENV.SMTC, ENV_DEFAULTS.SMTC),
    smtcSidecar:
      overrides.smtcSidecar ?? envBool(ENV.SMTC_SIDECAR, ENV_DEFAULTS.SMTC_SIDECAR),
    // 封面跟着数据库走：桌面端和网页端各自一个库时，缓存目录也各自独立。
    coversDir:
      overrides.coversDir ??
      process.env[ENV.COVER_DIR] ??
      path.join(path.dirname(dbPath), ENV_DEFAULTS.COVER_DIR),
  };
}
