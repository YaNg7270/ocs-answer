import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import type { HealthStatus, SseEvent } from '@ocs-answer/shared';
import type { ServerContext } from '../context.js';

export function createSystemRoutes(ctx: ServerContext): Hono {
  const app = new Hono();

  app.get('/health', (c) => {
    const providerCounts = ctx.providers.count();
    const limiterStats = ctx.orchestrator.limiter.getStats();
    const settings = ctx.settings.get();

    const health: HealthStatus = {
      status: 'ok',
      version: ctx.version,
      uptimeSec: Math.floor((Date.now() - ctx.startedAt) / 1000),
      host: ctx.config.host,
      port: ctx.config.port,
      nodeVersion: process.version,
      dbReady: true,
      bankCount: ctx.bank.count(),
      enabledProviders: providerCounts.enabled,
      activeConcurrency: limiterStats.active,
      queuedConcurrency: limiterStats.queued,
      sseClients: ctx.eventBus.getSubscriberCount(),
      accessTokenEnabled: settings.accessToken.trim().length > 0
    };
    return c.json(health, 200);
  });

  app.get('/stats', (c) => {
    const stats = ctx.logs.getDashboardStats(ctx.bank.count(), ctx.providers.count());
    return c.json(stats, 200);
  });

  app.get('/events', (c) => {
    const replay = c.req.query('replay') === 'true';

    return streamSSE(c, async (stream) => {
      let closed = false;
      const sendEvent = async (ev: SseEvent) => {
        if (closed) return;
        try {
          await stream.writeSSE({
            event: ev.type,
            data: JSON.stringify(ev)
          });
        } catch {
          closed = true;
        }
      };

      const unsubscribe = ctx.eventBus.subscribe((ev) => {
        void sendEvent(ev);
      });

      // Immediate initial heartbeat so client marks connection live right away
      await sendEvent({
        type: 'heartbeat',
        timestamp: new Date().toISOString(),
        payload: {
          uptimeSec: Math.floor((Date.now() - ctx.startedAt) / 1000),
          sseClients: ctx.eventBus.getSubscriberCount()
        }
      });

      if (replay) {
        for (const ev of ctx.eventBus.getRecentEvents()) {
          await sendEvent(ev);
        }
      }

      const heartbeatTimer = setInterval(() => {
        void sendEvent({
          type: 'heartbeat',
          timestamp: new Date().toISOString(),
          payload: {
            uptimeSec: Math.floor((Date.now() - ctx.startedAt) / 1000),
            sseClients: ctx.eventBus.getSubscriberCount()
          }
        });
      }, 15_000);

      await new Promise<void>((resolve) => {
        stream.onAbort(() => {
          closed = true;
          clearInterval(heartbeatTimer);
          unsubscribe();
          resolve();
        });
      });
    });
  });

  return app;
}
