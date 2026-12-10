import type { ServerEvent } from '@earside/protocol';

type Listener = (event: ServerEvent) => void;

/**
 * 单进程事件总线。所有后台时间线只通过这里把变化推给 API/SSE，
 * 不允许反过来从 UI 直接触发抓取。
 */
export class EventBus {
  private readonly listeners = new Set<Listener>();

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(event: ServerEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // 一个订阅者出错不影响其他订阅者
      }
    }
  }

  get size(): number {
    return this.listeners.size;
  }
}
