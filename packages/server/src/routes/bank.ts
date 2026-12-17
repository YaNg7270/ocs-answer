import { Hono } from 'hono';
import {
  bankCreateSchema,
  bankImportSchema,
  bankReanswerSchema,
  bankUpdateSchema,
  type BankItem,
  type BankReanswerResult
} from '@ocs-answer/shared';
import type { ServerContext } from '../context.js';
import { formatZodError, getClientIp, parseJsonBody } from './http-utils.js';

function escapeCsvCell(val: string): string {
  const needsQuote = /[",\n\r]/.test(val);
  const escaped = val.replace(/"/g, '""');
  return needsQuote ? `"${escaped}"` : escaped;
}

export function createBankRoutes(ctx: ServerContext): Hono {
  const app = new Hono();

  app.get('/bank', (c) => {
    const q = c.req.query('q');
    const type = c.req.query('type');
    const source = c.req.query('source');
    const page = Number(c.req.query('page') ?? 1);
    const pageSize = Number(c.req.query('pageSize') ?? 20);

    const res = ctx.bank.list({
      q,
      type,
      source,
      page: Number.isFinite(page) ? page : 1,
      pageSize: Number.isFinite(pageSize) ? pageSize : 20
    });
    return c.json(res, 200);
  });

  app.post('/bank', async (c) => {
    const body = await parseJsonBody(c);
    const parsed = bankCreateSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(formatZodError(parsed.error), 400);
    }

    const item = ctx.bank.create(parsed.data);
    ctx.eventBus.emit({
      type: 'bank:updated',
      timestamp: new Date().toISOString(),
      payload: { action: 'created', count: 1 }
    });
    return c.json({ item }, 201);
  });

  app.post('/bank/import', async (c) => {
    const body = await parseJsonBody(c);
    const parsed = bankImportSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(formatZodError(parsed.error), 400);
    }

    const result = ctx.bank.importItems(parsed.data);
    if (result.imported > 0 || result.updated > 0) {
      ctx.eventBus.emit({
        type: 'bank:updated',
        timestamp: new Date().toISOString(),
        payload: { action: 'imported', count: result.imported + result.updated }
      });
    }
    return c.json(result, 200);
  });

  app.get('/bank/export', (c) => {
    const format = (c.req.query('format') ?? 'json').toLowerCase();
    const items = ctx.bank.listAll();
    const dateStamp = new Date().toISOString().slice(0, 10);

    if (format === 'csv') {
      const header = ['question', 'answer', 'type', 'options', 'explanation', 'source', 'confidence', 'hitCount'];
      const rows = items.map((item) =>
        [
          item.question,
          item.answer,
          item.type,
          item.options.join('###'),
          item.explanation,
          item.source,
          String(item.confidence),
          String(item.hitCount)
        ]
          .map(escapeCsvCell)
          .join(',')
      );
      // UTF-8 BOM for clean Chinese display in Windows Excel
      const csv = '\uFEFF' + [header.join(','), ...rows].join('\r\n');
      return new Response(csv, {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="ocs-answer-bank-${dateStamp}.csv"`
        }
      });
    }

    const payload = JSON.stringify(
      {
        exportedAt: new Date().toISOString(),
        count: items.length,
        items
      },
      null,
      2
    );
    return new Response(payload, {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="ocs-answer-bank-${dateStamp}.json"`
      }
    });
  });

  app.post('/bank/deduplicate', (c) => {
    const res = ctx.bank.deduplicate();
    if (res.removed > 0) {
      ctx.eventBus.emit({
        type: 'bank:updated',
        timestamp: new Date().toISOString(),
        payload: { action: 'deduplicated', count: res.removed }
      });
    }
    return c.json(res, 200);
  });

  app.post('/bank/reanswer', async (c) => {
    const body = await parseJsonBody(c);
    const parsed = bankReanswerSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(formatZodError(parsed.error), 400);
    }

    const input = parsed.data;
    const existingBank = input.bankId ? ctx.bank.getById(input.bankId) : null;
    const existingLog = input.logId ? ctx.logs.getById(input.logId) : null;

    if (input.bankId && !existingBank && !input.title) {
      return c.json({ error: '未找到指定题库条目' }, 404);
    }
    if (input.logId && !existingLog && !input.title && !existingBank) {
      return c.json({ error: '未找到指定调用日志' }, 404);
    }

    const title = input.title ?? existingBank?.question ?? existingLog?.rawQuestion ?? '';
    const type = input.type ?? existingBank?.type ?? existingLog?.questionType ?? 'unknown';
    const options =
      input.options !== undefined
        ? input.options
        : existingBank && existingBank.options.length > 0
          ? existingBank.options
          : existingLog && existingLog.options.length > 0
            ? existingLog.options
            : [];

    const execRes = await ctx.orchestrator.answer({
      title,
      type,
      options,
      images: input.images,
      sourceIp: getClientIp(c),
      transport: 'playground',
      skipCache: true,
      saveLog: true,
      allowAutoCache: false,
      forceConsensus: input.forceConsensus,
      forceWebSearch: input.forceWebSearch,
      forceMathSandbox: input.forceMathSandbox,
      skipVisionTranscribe: input.skipVisionTranscribe
    });

    const gotAnswer = Boolean(execRes.formattedResult.answer.trim());
    let overwritten = false;
    let bankItem: BankItem | undefined;

    if (gotAnswer && input.overwriteBank !== false) {
      const target =
        existingBank ??
        ctx.bank.findExact(
          execRes.normalizedInput.normalizedQuestion,
          execRes.normalizedInput.questionType
        );
      if (target) {
        const updated = ctx.bank.update(target.id, {
          answer: execRes.formattedResult.answer,
          answerParts: execRes.formattedResult.answerParts,
          explanation: execRes.formattedResult.explanation,
          providerName: execRes.ocsResponse.provider ?? target.providerName,
          confidence: execRes.formattedResult.confidence,
          options:
            execRes.normalizedInput.options.length > 0
              ? execRes.normalizedInput.options.map((o) => o.text)
              : target.options
        });
        bankItem = updated ?? target;
        overwritten = true;
      } else {
        bankItem = ctx.bank.create(
          {
            question: execRes.normalizedInput.cleanQuestion,
            type: execRes.normalizedInput.questionType,
            options: execRes.normalizedInput.options.map((o) => o.text),
            answer: execRes.formattedResult.answer,
            answerParts: execRes.formattedResult.answerParts,
            explanation: execRes.formattedResult.explanation,
            source: 'manual',
            providerName: execRes.ocsResponse.provider ?? '',
            confidence: execRes.formattedResult.confidence
          },
          execRes.normalizedInput.normalizedQuestion
        );
        overwritten = true;
      }

      ctx.eventBus.emit({
        type: 'bank:updated',
        timestamp: new Date().toISOString(),
        payload: { action: 'reanswered', count: 1 }
      });
    }

    const result: BankReanswerResult = {
      ok: gotAnswer,
      queryId: execRes.queryId,
      status: execRes.status,
      answer: execRes.formattedResult.answer,
      answerParts: execRes.formattedResult.answerParts,
      confidence: execRes.formattedResult.confidence,
      explanation: execRes.formattedResult.explanation,
      reasoning: execRes.formattedResult.reasoning,
      providerName: execRes.ocsResponse.provider,
      bankItem,
      overwritten,
      visionTrace: execRes.visionTrace ?? null,
      mathTrace: execRes.mathTrace ?? null,
      consensus: execRes.consensus ?? null,
      searchTrace: execRes.searchTrace ?? null,
      providerAttempts: execRes.providerAttempts,
      latencyMs: execRes.totalLatencyMs,
      ...(!gotAnswer ? { error: execRes.ocsResponse.msg || '重答未返回有效答案' } : {})
    };

    return c.json(result, 200);
  });

  app.patch('/bank/:id', async (c) => {
    const id = c.req.param('id');
    const body = await parseJsonBody(c);
    const parsed = bankUpdateSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(formatZodError(parsed.error), 400);
    }

    const updated = ctx.bank.update(id, parsed.data);
    if (!updated) {
      return c.json({ error: '未找到指定题库条目' }, 404);
    }
    ctx.eventBus.emit({
      type: 'bank:updated',
      timestamp: new Date().toISOString(),
      payload: { action: 'updated', count: 1 }
    });
    return c.json({ item: updated }, 200);
  });

  app.delete('/bank/:id', (c) => {
    const id = c.req.param('id');
    const deleted = ctx.bank.delete(id);
    if (!deleted) {
      return c.json({ error: '未找到指定题库条目' }, 404);
    }
    ctx.eventBus.emit({
      type: 'bank:updated',
      timestamp: new Date().toISOString(),
      payload: { action: 'deleted', count: 1 }
    });
    return c.json({ deleted: true, id }, 200);
  });

  return app;
}
