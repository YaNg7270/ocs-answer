import { Hono } from 'hono';
import {
  PROVIDER_PRESETS,
  providerCreateSchema,
  providerReorderSchema,
  providerUpdateSchema
} from '@ocs-answer/shared';
import type { ServerContext } from '../context.js';
import { getProviderAdapter } from '../providers/registry.js';
import { formatZodError, parseJsonBody } from './http-utils.js';

export function createProviderRoutes(ctx: ServerContext): Hono {
  const app = new Hono();

  const getBreakerConfig = () => {
    const s = ctx.settings.get();
    return {
      failureThreshold: s.circuitBreakerThreshold,
      cooldownMs: s.circuitBreakerCooldownMs
    };
  };

  app.get('/providers/presets', (c) => {
    return c.json({ presets: PROVIDER_PRESETS }, 200);
  });

  app.get('/providers', (c) => {
    const breakerConfig = getBreakerConfig();
    const list = ctx.providers
      .listInternal(false)
      .map((rec) => ctx.providers.toDto(rec, ctx.orchestrator.circuitBreakers, breakerConfig));
    return c.json({ providers: list }, 200);
  });

  app.post('/providers', async (c) => {
    const body = await parseJsonBody(c);
    const parsed = providerCreateSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(formatZodError(parsed.error), 400);
    }

    const created = ctx.providers.create(parsed.data);
    ctx.eventBus.emit({
      type: 'provider:updated',
      timestamp: new Date().toISOString(),
      payload: { action: 'created', providerId: created.id }
    });

    const dto = ctx.providers.toDto(created, ctx.orchestrator.circuitBreakers, getBreakerConfig());
    return c.json({ provider: dto }, 201);
  });

  app.post('/providers/reorder', async (c) => {
    const body = await parseJsonBody(c);
    const parsed = providerReorderSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(formatZodError(parsed.error), 400);
    }

    const updated = ctx.providers.reorder(parsed.data.ids);
    ctx.eventBus.emit({
      type: 'provider:updated',
      timestamp: new Date().toISOString(),
      payload: { action: 'reordered' }
    });

    const breakerConfig = getBreakerConfig();
    return c.json(
      {
        providers: updated.map((rec) =>
          ctx.providers.toDto(rec, ctx.orchestrator.circuitBreakers, breakerConfig)
        )
      },
      200
    );
  });

  app.patch('/providers/:id', async (c) => {
    const id = c.req.param('id');
    const body = await parseJsonBody(c);
    const parsed = providerUpdateSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(formatZodError(parsed.error), 400);
    }

    const updated = ctx.providers.update(id, parsed.data);
    if (!updated) {
      return c.json({ error: '未找到指定接入源' }, 404);
    }

    ctx.eventBus.emit({
      type: 'provider:updated',
      timestamp: new Date().toISOString(),
      payload: { action: 'updated', providerId: id }
    });

    const dto = ctx.providers.toDto(updated, ctx.orchestrator.circuitBreakers, getBreakerConfig());
    return c.json({ provider: dto }, 200);
  });

  app.delete('/providers/:id', (c) => {
    const id = c.req.param('id');
    const deleted = ctx.providers.delete(id);
    if (!deleted) {
      return c.json({ error: '未找到指定接入源' }, 404);
    }
    ctx.orchestrator.circuitBreakers.reset(id);
    ctx.eventBus.emit({
      type: 'provider:updated',
      timestamp: new Date().toISOString(),
      payload: { action: 'deleted', providerId: id }
    });
    return c.json({ deleted: true, id }, 200);
  });

  app.post('/providers/:id/reset-breaker', (c) => {
    const id = c.req.param('id');
    const rec = ctx.providers.getByIdInternal(id);
    if (!rec) {
      return c.json({ error: '未找到指定接入源' }, 404);
    }
    ctx.orchestrator.circuitBreakers.reset(id);
    ctx.eventBus.emit({
      type: 'provider:updated',
      timestamp: new Date().toISOString(),
      payload: { action: 'updated', providerId: id }
    });
    return c.json(
      {
        provider: ctx.providers.toDto(rec, ctx.orchestrator.circuitBreakers, getBreakerConfig())
      },
      200
    );
  });

  app.get('/providers/:id/models', async (c) => {
    const id = c.req.param('id');
    const rec = ctx.providers.getByIdInternal(id);
    if (!rec) {
      return c.json({ error: '未找到指定接入源' }, 404);
    }

    const controller = new AbortController();
    const timeoutMs = Math.min(rec.timeoutMs || 10000, 15000);
    const timer = setTimeout(() => controller.abort(new Error(`拉取模型列表超时 (${timeoutMs}ms)`)), timeoutMs);

    try {
      const adapter = getProviderAdapter(rec.kind);
      if (!adapter.listModels) {
        return c.json({ ok: true, models: [], currentModel: rec.model }, 200);
      }
      const result = await adapter.listModels(rec, controller.signal);
      return c.json(result, 200);
    } finally {
      clearTimeout(timer);
    }
  });

  app.post('/providers/:id/test', async (c) => {
    const id = c.req.param('id');
    const rec = ctx.providers.getByIdInternal(id);
    if (!rec) {
      return c.json({ error: '未找到指定接入源' }, 404);
    }

    const controller = new AbortController();
    const timeoutMs = Math.min(rec.timeoutMs || 15000, 30000);
    const timer = setTimeout(() => controller.abort(new Error(`连通性测试超时 (${timeoutMs}ms)`)), timeoutMs);

    try {
      const adapter = getProviderAdapter(rec.kind);
      const result = await adapter.testConnection(rec, controller.signal);
      if (result.ok) {
        ctx.orchestrator.circuitBreakers.recordSuccess(id);
      }
      ctx.eventBus.emit({
        type: 'provider:updated',
        timestamp: new Date().toISOString(),
        payload: { action: 'tested', providerId: id }
      });
      return c.json(result, 200);
    } finally {
      clearTimeout(timer);
    }
  });

  return app;
}
