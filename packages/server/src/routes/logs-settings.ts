import { Hono } from 'hono';
import { appSettingsUpdateSchema, mathTestSchema, webSearchTestSchema } from '@ocs-answer/shared';
import type { ServerContext } from '../context.js';
import {
  checkMathSandboxStatus,
  DEFAULT_MATH_TEST_CODE,
  runSandboxedPython
} from '../engine/python-runner.js';
import { formatZodError, parseJsonBody } from './http-utils.js';

export function createLogAndSettingsRoutes(ctx: ServerContext): Hono {
  const app = new Hono();

  app.get('/logs', (c) => {
    const page = Number(c.req.query('page') ?? 1);
    const pageSize = Number(c.req.query('pageSize') ?? 25);

    const res = ctx.logs.list({
      q: c.req.query('q'),
      status: c.req.query('status'),
      hitSource: c.req.query('hitSource'),
      transport: c.req.query('transport'),
      providerId: c.req.query('providerId'),
      page: Number.isFinite(page) ? page : 1,
      pageSize: Number.isFinite(pageSize) ? pageSize : 25
    });
    return c.json(res, 200);
  });

  app.get('/logs/:id', (c) => {
    const item = ctx.logs.getById(c.req.param('id'));
    if (!item) {
      return c.json({ error: '未找到该条调用日志' }, 404);
    }
    return c.json({ item }, 200);
  });

  app.delete('/logs', (c) => {
    const rawDays = c.req.query('olderThanDays');
    const olderThanDays = rawDays !== undefined ? Number(rawDays) : undefined;
    const deleted = ctx.logs.clear(
      olderThanDays !== undefined && Number.isFinite(olderThanDays) ? olderThanDays : undefined
    );
    return c.json({ deleted }, 200);
  });

  app.get('/settings', (c) => {
    return c.json({ settings: ctx.settings.get() }, 200);
  });

  app.patch('/settings', async (c) => {
    const body = await parseJsonBody(c);
    const parsed = appSettingsUpdateSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(formatZodError(parsed.error), 400);
    }

    const updated = ctx.settings.update(parsed.data);
    ctx.orchestrator.syncConcurrencyLimit();
    ctx.eventBus.emit({
      type: 'settings:updated',
      timestamp: new Date().toISOString(),
      payload: { routingMode: updated.routingMode }
    });
    return c.json({ settings: updated }, 200);
  });

  app.post('/search/test', async (c) => {
    const body = await parseJsonBody(c);
    const parsed = webSearchTestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(formatZodError(parsed.error), 400);
    }

    const input = parsed.data;
    const current = ctx.settings.get();
    const apiKey =
      input.apiKey !== undefined && input.apiKey.trim() !== ''
        ? input.apiKey.trim()
        : ctx.settings.getWebSearchApiKey();

    const result = await ctx.webSearch.search({
      query: input.query,
      engine: input.engine ?? current.webSearchEngine,
      apiKey,
      baseUrl: input.baseUrl !== undefined ? input.baseUrl : current.webSearchBaseUrl,
      maxResults: input.maxResults ?? current.webSearchMaxResults,
      timeoutMs: input.timeoutMs ?? current.webSearchTimeoutMs
    });

    return c.json(result, 200);
  });

  app.get('/math/status', async (c) => {
    const pythonPath = ctx.settings.get().mathPythonPath || 'python';
    const status = await checkMathSandboxStatus(pythonPath);
    return c.json(status, 200);
  });

  app.post('/math/test', async (c) => {
    const body = (await parseJsonBody(c)) ?? {};
    const parsed = mathTestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(formatZodError(parsed.error), 400);
    }

    const current = ctx.settings.get();
    const code = parsed.data.code?.trim() ? parsed.data.code : DEFAULT_MATH_TEST_CODE;
    const timeoutMs = parsed.data.timeoutMs ?? current.mathSandboxTimeoutMs;
    const result = await runSandboxedPython(code, {
      pythonPath: current.mathPythonPath || 'python',
      timeoutMs
    });
    return c.json(result, 200);
  });

  return app;
}
