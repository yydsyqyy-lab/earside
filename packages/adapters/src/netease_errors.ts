import type { ErrorCode } from '@earside/protocol';
import { AdapterError } from './types.js';

/**
 * 网易云开放平台/公开接口的统一错误码表。
 *
 * 这些 code 既可能出现在 HTTP 200 的 JSON body 里，也可能出现在 4xx 响应里；
 * Adapter 层统一转换成侧耳的 ErrorCode，调度器和 UI 不再各自猜。
 */
export interface NeteaseErrorInfo {
  code: ErrorCode;
  message: string;
  retryAfterMs: number | null;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export const NETEASE_CODE_INFO: Readonly<Record<number, NeteaseErrorInfo>> = {
  300: {
    code: 'AUTH_REQUIRED',
    message: '应用未授权当前接口',
    retryAfterMs: null,
  },
  301: {
    code: 'AUTH_REQUIRED',
    message: '需要登录或跳转授权',
    retryAfterMs: null,
  },
  302: {
    code: 'AUTH_REQUIRED',
    message: '需要登录或跳转授权',
    retryAfterMs: null,
  },
  429: {
    code: 'RATE_LIMITED',
    message: '请求过于频繁',
    retryAfterMs: 30 * MINUTE,
  },
  // 公开搜索/评论接口在短时间内被调用太多时返回 405/406「操作频繁，请稍候再试」
  405: {
    code: 'RATE_LIMITED',
    message: '操作频繁，请稍候再试',
    retryAfterMs: 20 * MINUTE,
  },
  406: {
    code: 'RATE_LIMITED',
    message: '操作频繁，请稍候再试',
    retryAfterMs: 20 * MINUTE,
  },
  2402: {
    code: 'AUTH_REQUIRED',
    message: '缺少 sign 参数',
    retryAfterMs: null,
  },
  2403: {
    code: 'AUTH_REQUIRED',
    message: '缺少 signType 参数',
    retryAfterMs: null,
  },
  2404: {
    code: 'AUTH_REQUIRED',
    message: '缺少 timestamp 参数',
    retryAfterMs: null,
  },
  2405: {
    code: 'AUTH_REQUIRED',
    message: '缺少 appId 参数',
    retryAfterMs: null,
  },
  2406: {
    code: 'AUTH_REQUIRED',
    message: '应用未完成加密配置',
    retryAfterMs: null,
  },
  2501: {
    code: 'ADAPTER_DEGRADED',
    message: '缺少 channel 参数',
    retryAfterMs: null,
  },
  2502: {
    code: 'ADAPTER_DEGRADED',
    message: '缺少 deviceId 参数',
    retryAfterMs: null,
  },
  2503: {
    code: 'ADAPTER_DEGRADED',
    message: '缺少 deviceType 参数',
    retryAfterMs: null,
  },
  2504: {
    code: 'ADAPTER_DEGRADED',
    message: '缺少 appVer 参数',
    retryAfterMs: null,
  },
  2505: {
    code: 'ADAPTER_DEGRADED',
    message: '缺少 os 参数',
    retryAfterMs: null,
  },
  2506: {
    code: 'ADAPTER_DEGRADED',
    message: '缺少 osVer 参数',
    retryAfterMs: null,
  },
  2507: {
    code: 'ADAPTER_DEGRADED',
    message: '缺少 brand 参数',
    retryAfterMs: null,
  },
  2508: {
    code: 'ADAPTER_DEGRADED',
    message: '缺少 model 参数',
    retryAfterMs: null,
  },
  401: {
    code: 'ADAPTER_DEGRADED',
    message: '非法参数',
    retryAfterMs: null,
  },
  402: {
    code: 'ADAPTER_DEGRADED',
    message: '非法业务参数',
    retryAfterMs: null,
  },
  1401: {
    code: 'ADAPTER_DEGRADED',
    message: '不支持的 HTTP 方法',
    retryAfterMs: null,
  },
  1402: {
    code: 'AUTH_REQUIRED',
    message: '非法 sign 参数',
    retryAfterMs: null,
  },
  1403: {
    code: 'AUTH_REQUIRED',
    message: '非法 signType 参数',
    retryAfterMs: null,
  },
  1404: {
    code: 'AUTH_REQUIRED',
    message: '非法 timestamp 参数',
    retryAfterMs: null,
  },
  1405: {
    code: 'AUTH_REQUIRED',
    message: '非法 appId 参数',
    retryAfterMs: null,
  },
  1406: {
    code: 'AUTH_REQUIRED',
    message: 'accessToken 过期',
    retryAfterMs: null,
  },
  1407: {
    code: 'AUTH_REQUIRED',
    message: '对应账号不存在或已被封禁；授权码错误或已过期',
    retryAfterMs: null,
  },
  1408: {
    code: 'AUTH_REQUIRED',
    message: 'accessToken 无效',
    retryAfterMs: null,
  },
  [-444]: {
    code: 'RATE_LIMITED',
    message: '请求太过频繁',
    retryAfterMs: 30 * MINUTE,
  },
  [-445]: {
    code: 'RATE_LIMITED',
    message: '请求太过频繁',
    retryAfterMs: 60 * MINUTE,
  },
  [-446]: {
    code: 'RATE_LIMITED',
    message: '请求太过频繁',
    retryAfterMs: 120 * MINUTE,
  },
  [-461]: {
    code: 'RATE_LIMITED',
    message: '请求总量超限，配额可能已耗尽',
    retryAfterMs: 6 * HOUR,
  },
};

export function neteaseErrorInfo(code: number): NeteaseErrorInfo {
  return (
    NETEASE_CODE_INFO[code] ?? {
      code: 'ADAPTER_DEGRADED',
      message: `未收录的网易云错误码 code=${code}`,
      retryAfterMs: null,
    }
  );
}

export function neteaseError(code: number, action: string): AdapterError {
  const info = neteaseErrorInfo(code);
  const retry =
    info.retryAfterMs == null
      ? ''
      : `；建议 ${Math.round(info.retryAfterMs / 60_000)} 分钟后再试`;
  return new AdapterError(
    info.code,
    `网易云${action}失败：${info.message}（code=${code}）${retry}`,
    info.retryAfterMs,
  );
}

export function isNeteaseSuccessCode(code: number): boolean {
  return code === 200 || code === 0;
}
