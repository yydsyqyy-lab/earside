function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, Math.max(0, ms));
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * 令牌桶：默认 0.6 req/s，容量 2。演示加速只放大倍率，
 * 不会改变"限速是硬约束"这件事。
 */
export class TokenBucket {
  private tokens: number;
  private lastRefill: number;
  private readonly ratePerSecond: number;
  private readonly capacity: number;
  private readonly speed: () => number;

  constructor(ratePerSecond = 0.6, capacity = 2, speed: () => number = () => 1) {
    this.ratePerSecond = ratePerSecond;
    this.capacity = capacity;
    this.tokens = capacity;
    this.lastRefill = Date.now();
    this.speed = speed;
  }

  private refill(): void {
    const now = Date.now();
    const rate = this.ratePerSecond * Math.max(1, this.speed());
    const elapsed = (now - this.lastRefill) / 1000;
    this.tokens = Math.min(this.capacity, this.tokens + elapsed * rate);
    this.lastRefill = now;
  }

  async take(signal?: AbortSignal): Promise<void> {
    for (;;) {
      this.refill();
      if (this.tokens >= 1) {
        this.tokens -= 1;
        return;
      }
      const rate = this.ratePerSecond * Math.max(1, this.speed());
      const waitMs = Math.ceil(((1 - this.tokens) / rate) * 1000);
      await sleep(Math.max(20, waitMs), signal);
    }
  }

  get currentRate(): number {
    return this.ratePerSecond * Math.max(1, this.speed());
  }
}

export { sleep };
