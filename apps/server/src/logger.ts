import fs from 'node:fs';
import path from 'node:path';
import { formatTime } from '@earside/core-models';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface Logger {
  debug(event: string, fields?: Record<string, unknown>): void;
  info(event: string, fields?: Record<string, unknown>): void;
  warn(event: string, fields?: Record<string, unknown>): void;
  error(event: string, fields?: Record<string, unknown>): void;
  close(): void;
}

function dayStamp(date = new Date()): string {
  const offset = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 10);
}

/**
 * 本地滚动日志：只写计数、耗时与错误码，绝不写昵称、正文、Cookie。
 * 每天一个文件，保留 30 天。
 */
export function createLogger(logDir: string, quiet = false): Logger {
  fs.mkdirSync(logDir, { recursive: true });
  cleanupOldLogs(logDir);
  let currentDay = dayStamp();
  let stream = fs.createWriteStream(path.join(logDir, `earside-${currentDay}.log`), { flags: 'a' });

  const write = (level: LogLevel, event: string, fields?: Record<string, unknown>): void => {
    const day = dayStamp();
    if (day !== currentDay) {
      stream.end();
      currentDay = day;
      stream = fs.createWriteStream(path.join(logDir, `earside-${day}.log`), { flags: 'a' });
    }
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      level,
      event,
      ...(fields ?? {}),
    });
    stream.write(`${line}\n`);
    if (!quiet && level !== 'debug') {
      const detail = fields && Object.keys(fields).length > 0 ? ` ${JSON.stringify(fields)}` : '';
      // eslint-disable-next-line no-console
      console.log(`[${formatTime(Date.now())}] ${level.toUpperCase().padEnd(5)} ${event}${detail}`);
    }
  };

  return {
    debug: (event, fields) => write('debug', event, fields),
    info: (event, fields) => write('info', event, fields),
    warn: (event, fields) => write('warn', event, fields),
    error: (event, fields) => write('error', event, fields),
    close: () => stream.end(),
  };
}

export function cleanupOldLogs(logDir: string, keepDays = 30): void {
  try {
    const cutoff = Date.now() - keepDays * 24 * 60 * 60 * 1000;
    for (const entry of fs.readdirSync(logDir)) {
      if (!/^earside-\d{4}-\d{2}-\d{2}\.log$/.test(entry)) continue;
      const full = path.join(logDir, entry);
      if (fs.statSync(full).mtimeMs < cutoff) fs.rmSync(full, { force: true });
    }
  } catch {
    // 日志清理失败不应影响主流程
  }
}
