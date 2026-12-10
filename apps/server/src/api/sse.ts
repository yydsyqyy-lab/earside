import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ServerEvent } from '@earside/protocol';
import type { EventBus } from '../events.js';

/**
 * SSE 推送：命中一条推一条，不攒齐再渲染（设计书 §4.8.6）。
 */
export class SseHub {
  private readonly clients = new Set<ServerResponse>();
  private readonly unsubscribe: () => void;
  private readonly heartbeat: NodeJS.Timeout;

  constructor(bus: EventBus) {
    this.unsubscribe = bus.subscribe((event) => this.broadcast(event));
    this.heartbeat = setInterval(() => {
      for (const client of this.clients) {
        try {
          client.write(': ping\n\n');
        } catch {
          this.clients.delete(client);
        }
      }
    }, 15_000);
    this.heartbeat.unref?.();
  }

  add(req: IncomingMessage, res: ServerResponse): void {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 3000\n\n');
    res.write(`event: system\ndata: ${JSON.stringify({ type: 'system', at: Date.now(), level: 'info', message: 'connected' })}\n\n`);
    this.clients.add(res);
    req.on('close', () => {
      this.clients.delete(res);
      res.end();
    });
    req.socket.setKeepAlive?.(true);
    req.socket.setTimeout?.(0);
  }

  broadcast(event: ServerEvent): void {
    const payload = `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
    for (const client of this.clients) {
      try {
        client.write(payload);
      } catch {
        this.clients.delete(client);
      }
    }
  }

  close(): void {
    this.unsubscribe();
    clearInterval(this.heartbeat);
    for (const client of this.clients) {
      try {
        client.end();
      } catch {
        // ignore
      }
    }
    this.clients.clear();
  }
}
