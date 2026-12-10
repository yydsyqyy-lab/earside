import type { ErrorCode } from '@earside/protocol';

const STATUS: Record<ErrorCode, number> = {
  RATE_LIMITED: 429,
  AUTH_REQUIRED: 401,
  CAPTCHA: 409,
  TRACK_NOT_FOUND: 404,
  COMMENTS_CLOSED: 409,
  ADAPTER_DEGRADED: 502,
  COOLDOWN: 429,
  CANCELLED: 409,
  INTERNAL: 500,
};

export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly retryAfter: number | null;

  constructor(code: ErrorCode, message: string, retryAfter: number | null = null, status?: number) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status ?? STATUS[code];
    this.retryAfter = retryAfter;
  }
}
