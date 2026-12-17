import { Hono } from 'hono';
import {
  DEFAULT_OCS_HANDLER,
  evaluateOcsHandler,
  generateOcsConfig,
  ocsConfigGenerateSchema,
  playgroundTestSchema,
  validateOcsConfigJson,
  type OcsQueryResponse,
  type PlaygroundTraceResult
} from '@ocs-answer/shared';
import type { ServerContext } from '../context.js';
import { timingSafeTokenEquals } from '../security/crypto.js';
import { formatZodError, getClientIp, parseJsonBody } from './http-utils.js';

function extractAuthToken(
  headerToken: string | undefined,
  authHeader: string | undefined,
  paramToken: string | undefined
): string {
  if (headerToken && headerToken.trim()) {
    return headerToken.trim();
  }
  if (authHeader && authHeader.trim()) {
    const match = authHeader.trim().match(/^Bearer\s+(.+)$/i);
    return (match?.[1] ?? authHeader).trim();
  }
  return (paramToken ?? '').trim();
}

function makeErrorOcsResponse(msg: string, startedAt: number): OcsQueryResponse {
  return {
    code: 0,
    success: false,
    question: '',
    answer: '',
    answers: [],
    msg,
    ai: false,
    cache: false,
    type: 'unknown',
    source: 'none',
    confidence: 0,
    latencyMs: Math.max(0, Date.now() - startedAt)
  };
}

async function extractPostPayload(
  req: Request
): Promise<Record<string, unknown>> {
  const ct = (req.headers.get('content-type') ?? '').toLowerCase();
  const rawText = await req.text();
  if (!rawText.trim()) return {};

  if (ct.includes('application/x-www-form-urlencoded')) {
    const params = new URLSearchParams(rawText);
    const out: Record<string, unknown> = {};
    for (const [k, v] of params.entries()) {
      out[k] = v;
    }
    return out;
  }

  // Try JSON first (works for application/json, text/plain, or missing Content-Type from OCS 4.x)
  try {
    const parsed = JSON.parse(rawText);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Fallback to URL-encoded form parsing
    if (rawText.includes('=')) {
      const params = new URLSearchParams(rawText);
      const out: Record<string, unknown> = {};
      for (const [k, v] of params.entries()) {
        out[k] = v;
      }
      return out;
    }
  }

  return {};
}

function isBlankOrSentinel(val: unknown): boolean {
  if (val === null || val === undefined) return true;
  const s = String(val).trim().toLowerCase();
  return s === '' || s === 'undefined' || s === 'null';
}

export function createOcsRoutes(ctx: ServerContext): Hono {
  const app = new Hono();

  // OCS 5.x health probe: HEAD /api/ocs/query?t=... -> 200 OK with zero side effects
  app.on('HEAD', '/ocs/query', (c) => {
    return c.body(null, 200);
  });

  // GET /api/ocs/query (also handles OCS 5.x fallback probe when title is omitted)
  app.get('/ocs/query', async (c) => {
    const startedAt = Date.now();
    const title = c.req.query('title') ?? c.req.query('question') ?? c.req.query('q') ?? '';
    const type = c.req.query('type');
    const options = c.req.query('options');
    const paramToken = c.req.query('token');

    // Probe / empty title guard -> return HTTP 200 without invoking providers or writing fake logs
    if (isBlankOrSentinel(title)) {
      return c.json(
        makeErrorOcsResponse('OCS Answer 服务运行正常，缺少题目参数 title', startedAt),
        200
      );
    }

    // Optional local access token verification (returns HTTP 200 per OCS GM_xmlhttpRequest contract)
    const configuredToken = ctx.settings.get().accessToken.trim();
    if (configuredToken) {
      const supplied = extractAuthToken(
        c.req.header('x-ocs-token'),
        c.req.header('authorization'),
        paramToken
      );
      if (!supplied || !timingSafeTokenEquals(supplied, configuredToken)) {
        return c.json(
          makeErrorOcsResponse('访问令牌无效，请在 OCS 题库配置中检查 X-OCS-Token', startedAt),
          200
        );
      }
    }

    const result = await ctx.orchestrator.answer({
      title,
      type,
      options,
      sourceIp: getClientIp(c),
      transport: 'get',
      saveLog: true,
      allowAutoCache: true
    });

    return c.json(result.ocsResponse, 200);
  });

  // POST /api/ocs/query (JSON / Form / text/plain容错)
  app.post('/ocs/query', async (c) => {
    const startedAt = Date.now();
    const body = await extractPostPayload(c.req.raw);

    const rawTitle =
      body.title ??
      body.question ??
      body.q ??
      c.req.query('title') ??
      '';
    const rawSuggestionTitle = body.suggestion_title;
    const rawType = body.type ?? c.req.query('type');
    const rawOptions = body.options ?? c.req.query('options');
    const rawSuggestionOptions = body.suggestion_options;
    const rawImages = body.images;
    const paramToken =
      typeof body.token === 'string' ? body.token : c.req.query('token');

    const configuredToken = ctx.settings.get().accessToken.trim();
    if (configuredToken) {
      const supplied = extractAuthToken(
        c.req.header('x-ocs-token'),
        c.req.header('authorization'),
        paramToken
      );
      if (!supplied || !timingSafeTokenEquals(supplied, configuredToken)) {
        return c.json(
          makeErrorOcsResponse('访问令牌无效，请在 OCS 题库配置中检查 X-OCS-Token', startedAt),
          200
        );
      }
    }

    const hasImagesArray = Array.isArray(rawImages) && rawImages.length > 0;
    if (isBlankOrSentinel(rawTitle) && isBlankOrSentinel(rawSuggestionTitle) && !hasImagesArray) {
      return c.json(
        makeErrorOcsResponse('缺少题目参数 title', startedAt),
        200
      );
    }

    const result = await ctx.orchestrator.answer({
      title: isBlankOrSentinel(rawTitle) ? '' : String(rawTitle),
      type: rawType !== undefined && rawType !== null ? String(rawType) : undefined,
      options: Array.isArray(rawOptions)
        ? rawOptions.map(String)
        : rawOptions !== undefined && rawOptions !== null
          ? String(rawOptions)
          : undefined,
      images: rawImages,
      suggestionTitle:
        rawSuggestionTitle !== undefined && rawSuggestionTitle !== null
          ? String(rawSuggestionTitle)
          : undefined,
      suggestionOptions: Array.isArray(rawSuggestionOptions)
        ? rawSuggestionOptions.map(String)
        : rawSuggestionOptions !== undefined && rawSuggestionOptions !== null
          ? String(rawSuggestionOptions)
          : undefined,
      sourceIp: getClientIp(c),
      transport: 'post',
      saveLog: true,
      allowAutoCache: true
    });

    return c.json(result.ocsResponse, 200);
  });

  // GET /api/ocs/config -> generate ready-to-paste AnswererWrapper[] JSON
  app.get('/ocs/config', (c) => {
    const settings = ctx.settings.get();
    const rawPort = c.req.query('port');
    const parsedPort = rawPort ? Number(rawPort) : ctx.config.port || 3721;

    const parsed = ocsConfigGenerateSchema.safeParse({
      name: c.req.query('name') || undefined,
      host: c.req.query('host') || undefined,
      port: Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 3721,
      protocol: c.req.query('protocol') || undefined,
      method: c.req.query('method') || undefined,
      requestType: c.req.query('requestType') || undefined,
      includeToken:
        c.req.query('includeToken') !== undefined
          ? c.req.query('includeToken') !== 'false'
          : true,
      includeMultimodal:
        c.req.query('includeMultimodal') !== undefined
          ? c.req.query('includeMultimodal') !== 'false'
          : true,
      homepage: c.req.query('homepage') || undefined
    });

    if (!parsed.success) {
      return c.json(formatZodError(parsed.error), 400);
    }

    return c.json(generateOcsConfig(parsed.data, settings.accessToken), 200);
  });

  // POST /api/ocs/config -> generate custom config OR validate pasted JSON config
  app.post('/ocs/config', async (c) => {
    const body = (await parseJsonBody(c)) as Record<string, unknown> | null;
    if (!body || typeof body !== 'object') {
      return c.json({ error: '请求体必须为合法 JSON 对象' }, 400);
    }

    if (body.action === 'validate' || (typeof body.jsonText === 'string' && !body.method)) {
      const jsonText = typeof body.jsonText === 'string' ? body.jsonText : '';
      return c.json(validateOcsConfigJson(jsonText), 200);
    }

    const settings = ctx.settings.get();
    const parsed = ocsConfigGenerateSchema.safeParse({
      ...body,
      port: body.port ?? (ctx.config.port || 3721)
    });
    if (!parsed.success) {
      return c.json(formatZodError(parsed.error), 400);
    }

    return c.json(generateOcsConfig(parsed.data, settings.accessToken), 200);
  });

  // POST /api/playground/test -> full execution waterfall + real handler(res) evaluation
  app.post('/playground/test', async (c) => {
    const body = await parseJsonBody(c);
    const parsed = playgroundTestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(formatZodError(parsed.error), 400);
    }

    const input = parsed.data;
    const execRes = await ctx.orchestrator.answer({
      title: input.title,
      type: input.type,
      options: input.options,
      images: input.images,
      suggestionTitle: input.suggestion_title,
      suggestionOptions: input.suggestion_options,
      sourceIp: getClientIp(c),
      transport: 'playground',
      skipCache: input.skipCache,
      saveLog: input.saveLog,
      allowAutoCache: input.allowAutoCache,
      forceConsensus: input.forceConsensus,
      forceWebSearch: input.forceWebSearch,
      forceMathSandbox: input.forceMathSandbox,
      skipVisionTranscribe: input.skipVisionTranscribe
    });

    const settings = ctx.settings.get();
    const generated = generateOcsConfig(
      {
        name: 'OCS Answer 本地智能题库',
        host: '127.0.0.1',
        port: ctx.config.port || 3721,
        protocol: 'http',
        method: input.method,
        requestType: 'GM_xmlhttpRequest',
        includeToken: true,
        includeMultimodal: input.method === 'post'
      },
      settings.accessToken
    );

    const wrapper = generated.wrappers[0]!;
    const handlerCode = wrapper.handler || DEFAULT_OCS_HANDLER;
    const evalResult = evaluateOcsHandler(handlerCode, execRes.ocsResponse);

    const trace: PlaygroundTraceResult = {
      queryId: execRes.queryId,
      status: execRes.status,
      hitSource: execRes.hitSource,
      totalLatencyMs: execRes.totalLatencyMs,
      normalizedInput: execRes.normalizedInput,
      cacheLookup: execRes.cacheLookup,
      visionTrace: execRes.visionTrace ?? null,
      mathTrace: execRes.mathTrace ?? null,
      providerAttempts: execRes.providerAttempts,
      consensus: execRes.consensus ?? null,
      searchTrace: execRes.searchTrace ?? null,
      formattedResult: execRes.formattedResult,
      ocsHttpResponse: execRes.ocsResponse,
      handlerEvaluation: {
        ok: evalResult.ok,
        wrapperName: wrapper.name,
        handlerCode,
        output: evalResult.output,
        error: evalResult.error
      }
    };

    return c.json(trace, 200);
  });

  return app;
}
