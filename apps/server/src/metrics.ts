import type { MetricStat, MetricsSummary } from '@earside/protocol';

const MAX_SAMPLES = 4000;

/** 进程内的延迟埋点（附录 E），只保留最近若干次，重启即清空。 */
export class Metrics {
  private readonly samples = new Map<string, number[]>();

  record(name: string, ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) return;
    const list = this.samples.get(name) ?? [];
    list.push(ms);
    if (list.length > MAX_SAMPLES) list.splice(0, list.length - MAX_SAMPLES);
    this.samples.set(name, list);
  }

  private static percentile(sorted: number[], p: number): number {
    if (sorted.length === 0) return 0;
    const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
    return Number((sorted[index] ?? 0).toFixed(2));
  }

  summary(): MetricsSummary {
    const metrics: Record<string, MetricStat> = {};
    for (const [name, values] of this.samples) {
      const sorted = [...values].sort((a, b) => a - b);
      metrics[name] = {
        count: sorted.length,
        p50: Metrics.percentile(sorted, 50),
        p95: Metrics.percentile(sorted, 95),
        max: Number((sorted[sorted.length - 1] ?? 0).toFixed(2)),
      };
    }
    return { window: MAX_SAMPLES, metrics };
  }

  reset(): void {
    this.samples.clear();
  }
}
