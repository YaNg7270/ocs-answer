import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import {
  tikuAdapterSyncSchema,
  type ParsedOption,
  type QuestionType,
  type TikuAdapterAnswerPayload,
  type TikuAdapterSearchResponse,
  type TikuAdapterSyncResponse
} from '@ocs-answer/shared';
import type { ServerContext } from '../context.js';
import { formatProviderAnswer } from '../engine/formatter.js';
import {
  normalizeMathComparable,
  normalizeQuestionType,
  parseOptions,
  sanitizeInput,
  stripHtml
} from '../engine/sanitizer.js';
import { questionTypeToTikuCode } from '../providers/http-bank.js';
import { timingSafeTokenEquals } from '../security/crypto.js';
import {
  buildHybridUserscript,
  UserscriptSourceNotFoundError
} from '../tiku/hybrid-userscript.js';
import {
  buildStaticOptionImageTokenMap,
  extractImageUrlsFromText,
  fetchAndPrepareTikuImages,
  preserveImgSrcUrls
} from '../tiku/image-fetcher.js';
import { formatZodError, getClientIp } from './http-utils.js';

const TRUE_JUDGEMENT = new Set([
  '正确',
  '正确的',
  '对',
  '对的',
  '是',
  '是的',
  'true',
  't',
  'yes',
  'right',
  '√',
  '✓',
  '✔'
]);

const FALSE_JUDGEMENT = new Set([
  '错误',
  '错误的',
  '错',
  '错的',
  '不正确',
  '不对',
  '否',
  '非',
  '不是',
  'false',
  'f',
  'no',
  'wrong',
  '×',
  '✕',
  '✗',
  '✘'
]);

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

async function extractRequestPayload(req: Request): Promise<Record<string, unknown>> {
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

  try {
    const parsed = JSON.parse(rawText);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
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

/**
 * Maps TikuAdapter numeric & string question type codes to internal QuestionType.
 * Standard TikuAdapter codes:
 * - 0 -> single
 * - 1 | 66 -> multiple
 * - 2 | 4 | 5 | 6 | 7 | 8 -> completion
 * - 3 -> judgement
 */
export function mapTikuAdapterTypeToQuestionType(rawType: unknown): string | undefined {
  if (rawType === null || rawType === undefined) return undefined;
  const trimmed = String(rawType).trim();
  if (!trimmed || trimmed.toLowerCase() === 'undefined' || trimmed.toLowerCase() === 'null') {
    return undefined;
  }

  if (/^-?\d+$/.test(trimmed)) {
    const code = Number.parseInt(trimmed, 10);
    if (code === 0) return 'single';
    if (code === 1 || code === 66) return 'multiple';
    if (code === 2 || (code >= 4 && code <= 8)) return 'completion';
    if (code === 3) return 'judgement';
    return 'unknown';
  }

  return trimmed;
}

function resolveResponseTypeCode(rawType: unknown, resolvedType: QuestionType): number {
  if (rawType !== null && rawType !== undefined) {
    const trimmed = String(rawType).trim();
    if (/^\d+$/.test(trimmed)) {
      return Number.parseInt(trimmed, 10);
    }
  }
  return questionTypeToTikuCode(resolvedType);
}

function classifyBool(val: string): 'true' | 'false' | null {
  const norm = val.trim().toLowerCase().replace(/[。！!.，,]/g, '');
  if (FALSE_JUDGEMENT.has(norm)) return 'false';
  if (TRUE_JUDGEMENT.has(norm)) return 'true';
  return null;
}

function isImageOrHtmlOption(rawOpt: string): boolean {
  if (!rawOpt) return false;
  if (/<img\b/i.test(rawOpt)) return true;
  if (extractImageUrlsFromText(rawOpt).length > 0) return true;
  if (stripHtml(rawOpt).trim() === '') return true;
  return false;
}

function findMatchingOptionIndex(
  part: string,
  options: ParsedOption[],
  questionType: QuestionType,
  tokenToOptionIndex: Map<string, number>
): number {
  const trimmed = part.trim();
  if (!trimmed) return -1;

  // 0. Direct [图片N] token lookup from server-side image extraction
  const imgTokenMatch = trimmed.match(/\[图片\d+\]/);
  if (imgTokenMatch) {
    const mappedIdx = tokenToOptionIndex.get(imgTokenMatch[0]);
    if (mappedIdx !== undefined) return mappedIdx;
  }

  if (options.length === 0) return -1;

  // 1. Exact trimmed text or raw match
  const exactIdx = options.findIndex(
    (o) => o.text.trim() === trimmed || o.raw.trim() === trimmed
  );
  if (exactIdx >= 0) return exactIdx;

  // 2. Case-insensitive match
  const lower = trimmed.toLowerCase();
  const ciIdx = options.findIndex(
    (o) => o.text.trim().toLowerCase() === lower || o.raw.trim().toLowerCase() === lower
  );
  if (ciIdx >= 0) return ciIdx;

  // 3. Math-safe normalized match (preserves signs & LaTeX↔Unicode)
  const normPart = normalizeMathComparable(trimmed);
  if (normPart) {
    const normIdx = options.findIndex((o) => normalizeMathComparable(o.text) === normPart);
    if (normIdx >= 0) return normIdx;
  }

  // 4. Semantic judgement equivalence ("正确" <-> "对", "错误" <-> "错")
  if (questionType === 'judgement') {
    const partBool = classifyBool(trimmed);
    if (partBool) {
      const boolIdx = options.findIndex((o) => classifyBool(o.text) === partBool);
      if (boolIdx >= 0) return boolIdx;
    }
  }

  // 5. Direct letter match ("A".."H")
  const letterMatch = trimmed.match(/^(?:选项?\s*)?\(?([A-Ha-h])\)?[.、．:：)）]?$/);
  if (letterMatch?.[1]) {
    const targetLabel = letterMatch[1].toUpperCase();
    const labelIdx = options.findIndex((o) => o.label.toUpperCase() === targetLabel);
    if (labelIdx >= 0) return labelIdx;
    const ord = targetLabel.charCodeAt(0) - 65;
    if (ord >= 0 && ord < options.length) return ord;
  }

  return -1;
}

/**
 * Translates internal answer parts (including OCS `[图片N]` placeholders) into
 * `defaultQuestionResolve`-clickable TikuAdapter answers:
 * - For clean text options -> exact option text (matches `$.inArray(val, beautifulOptions)`)
 * - For pure-image / `<img` / image-URL options -> verified uppercase letter `A`..`H`
 *   (matches `defaultQuestionResolve` L6743 `ans.length === 1 && isPlainAnswer(ans)` -> exact index click!)
 */
function buildClickableTikuAnswerPayload(input: {
  answerParts: string[];
  rawAnswer: string;
  parsedOptions: ParsedOption[];
  rawOptionStrings: string[];
  questionType: QuestionType;
  tokenToOptionIndex: Map<string, number>;
}): TikuAdapterAnswerPayload {
  const answerIndex: number[] = [];
  const answerKey: string[] = [];
  const clickableParts: string[] = [];
  const seenIndices = new Set<number>();
  const seenParts = new Set<string>();

  for (const rawPart of input.answerParts) {
    const part = rawPart.trim();
    if (!part) continue;

    const idx = findMatchingOptionIndex(
      part,
      input.parsedOptions,
      input.questionType,
      input.tokenToOptionIndex
    );

    if (idx >= 0) {
      const letter = input.parsedOptions[idx]?.label?.toUpperCase() || ('ABCDEFGH'[idx] ?? String(idx + 1));
      if (!seenIndices.has(idx)) {
        seenIndices.add(idx);
        answerIndex.push(idx);
        answerKey.push(letter);
      }

      const rawOpt = input.rawOptionStrings[idx] ?? input.parsedOptions[idx]?.text ?? '';
      const isChoiceType =
        input.questionType === 'single' ||
        input.questionType === 'multiple' ||
        input.questionType === 'unknown';

      let emitted: string;
      if (isChoiceType && (isImageOrHtmlOption(rawOpt) || /^\[图片\d+\]$/.test(part))) {
        // Pure-image / HTML-img option: emit single letter "A".."H" so defaultQuestionResolve
        // deterministically clicks option index `letter.charCodeAt(0) - 65`!
        emitted = letter;
      } else if (/^\[图片\d+\]$/.test(part)) {
        emitted = input.parsedOptions[idx]?.text || letter;
      } else {
        emitted = part;
      }

      if (emitted && !seenParts.has(emitted)) {
        seenParts.add(emitted);
        clickableParts.push(emitted);
      }
    } else if (!/^\[图片\d+\]$/.test(part)) {
      if (!seenParts.has(part)) {
        seenParts.add(part);
        clickableParts.push(part);
      }
    }
  }

  return {
    answerKey,
    answerKeyText: answerKey.join(''),
    answerIndex,
    answerText: clickableParts.length > 0 ? clickableParts.join('#') : input.rawAnswer,
    bestAnswer: clickableParts,
    // STRICT TikuAdapter contract (2D string[][]): single=[["A"]], multiple=[["A","B"]]
    allAnswer: clickableParts.length > 0 ? [clickableParts] : []
  };
}

export function buildEmptyTikuAdapterAnswer(): TikuAdapterAnswerPayload {
  return {
    answerKey: [],
    answerKeyText: '',
    answerIndex: [],
    answerText: '',
    bestAnswer: [],
    allAnswer: []
  };
}

export function buildTikuAdapterErrorResponse(
  msg: string,
  startedAt: number,
  question = '',
  type = -1,
  options: string[] = []
): TikuAdapterSearchResponse {
  return {
    question,
    type,
    options,
    answer: buildEmptyTikuAdapterAnswer(),
    extra: {
      code: 0,
      source: 'none',
      confidence: 0,
      latencyMs: Math.max(0, Date.now() - startedAt),
      ai: false,
      cache: false,
      msg
    }
  };
}

function normalizeRawOptionStrings(rawOptions: unknown): string[] {
  if (Array.isArray(rawOptions)) {
    return rawOptions.map((item) => String(item ?? ''));
  }
  if (typeof rawOptions === 'string' && rawOptions.trim()) {
    return parseOptions(rawOptions).map((o) => o.raw);
  }
  return [];
}

function isTruthyFlag(val: unknown): boolean {
  if (val === true || val === 1) return true;
  if (typeof val === 'string') {
    const s = val.trim().toLowerCase();
    return s === '1' || s === 'true' || s === 'yes';
  }
  return false;
}

export function createTikuAdapterRoutes(ctx: ServerContext): Hono {
  const app = new Hono();

  // Zero-side-effect connectivity probe
  app.on('HEAD', '/tiku-adapter/search', (c) => {
    return c.body(null, 200);
  });

  // Protocol discovery / health probe
  app.get('/tiku-adapter/search', (c) => {
    return c.json(
      {
        ok: true,
        protocol: 'tiku-adapter',
        endpoint: '/api/tiku-adapter/search',
        syncEndpoint: '/api/tiku-adapter/sync',
        userscriptEndpoint: '/api/tiku-adapter/userscript',
        msg: 'OCS Answer TikuAdapter 开放协议端点运行正常'
      },
      200
    );
  });

  // Standard + 3-Tier Hybrid TikuAdapter search endpoint (always HTTP 200)
  app.post('/tiku-adapter/search', async (c) => {
    const startedAt = Date.now();
    const body = await extractRequestPayload(c.req.raw);

    const rawQuestion =
      body.question ??
      body.title ??
      body.q ??
      c.req.query('question') ??
      c.req.query('title') ??
      '';
    const rawOptions = body.options;
    const rawType = body.type;
    const rawImages = body.images;
    const rawSuggestionTitle = body.suggestion_title;
    const rawSuggestionOptions = body.suggestion_options;
    const cacheOnly =
      isTruthyFlag(body.cacheOnly) || isTruthyFlag(c.req.query('cacheOnly'));
    const paramToken =
      (typeof body.token === 'string' ? body.token : undefined) ?? c.req.query('token');

    const configuredToken = ctx.settings.get().accessToken.trim();
    if (configuredToken) {
      const supplied = extractAuthToken(
        c.req.header('x-ocs-token'),
        c.req.header('authorization'),
        paramToken
      );
      if (!supplied || !timingSafeTokenEquals(supplied, configuredToken)) {
        return c.json(
          buildTikuAdapterErrorResponse(
            '访问令牌无效，请检查 X-OCS-Token / Authorization / token 参数',
            startedAt
          ),
          200
        );
      }
    }

    const rawTitleStr = String(rawQuestion ?? '').trim();
    if (
      !rawTitleStr ||
      rawTitleStr.toLowerCase() === 'undefined' ||
      rawTitleStr.toLowerCase() === 'null'
    ) {
      return c.json(buildTikuAdapterErrorResponse('缺少题目参数 question', startedAt), 200);
    }

    const mappedType = mapTikuAdapterTypeToQuestionType(rawType);
    const rawOptionStrings = normalizeRawOptionStrings(rawOptions);
    // Preserve `<img src="URL">` inside title/options so stripHtml keeps image URL identity
    const titleForEngine = preserveImgSrcUrls(rawTitleStr).trim() || rawTitleStr;
    const optionsForEngine =
      rawOptionStrings.length > 0
        ? rawOptionStrings.map((opt) => preserveImgSrcUrls(opt).trim() || opt)
        : undefined;

    // Stage 1: Fast Tier-1 SQLite Cache-Only Probe (<5ms, zero LLM/OCR/SymPy/image-fetch, zero miss log spam!)
    if (cacheOnly) {
      const currentSettings = ctx.settings.get();
      const normalized = sanitizeInput({
        title: titleForEngine,
        type: mappedType,
        options: optionsForEngine,
        images: rawImages
      });
      const responseType = resolveResponseTypeCode(rawType, normalized.questionType);
      const responseOptions = normalized.options.map((o) => o.text);

      const allowFuzzy = currentSettings.fuzzyMatchEnabled && normalized.images.length === 0;
      const match = ctx.bank.findBestMatch(
        normalized.normalizedQuestion,
        normalized.questionType,
        allowFuzzy,
        currentSettings.fuzzyThreshold
      );

      if (!match) {
        return c.json(
          buildTikuAdapterErrorResponse(
            '本地题库未命中 (cacheOnly)',
            startedAt,
            normalized.cleanQuestion,
            responseType,
            responseOptions
          ),
          200
        );
      }

      ctx.bank.recordHit(match.item.id);
      const tokenToOptionIndex = buildStaticOptionImageTokenMap(
        rawTitleStr,
        rawOptionStrings,
        match.item.options
      );
      const formatted = formatProviderAnswer({
        rawText: match.item.answer,
        preExtractedAnswer: match.item.answer,
        preConfidence: match.item.confidence,
        preExplanation: match.item.explanation,
        questionType: normalized.questionType,
        options: normalized.options,
        multiAnswerSeparator: currentSettings.multiAnswerSeparator
      });
      const finalParts =
        formatted.answerParts.length > 0 ? formatted.answerParts : match.item.answerParts;
      const answerPayload = buildClickableTikuAnswerPayload({
        answerParts: finalParts,
        rawAnswer: formatted.answer || match.item.answer,
        parsedOptions: normalized.options,
        rawOptionStrings,
        questionType: normalized.questionType,
        tokenToOptionIndex
      });

      const latencyMs = Math.max(0, Date.now() - startedAt);
      const hitSource = match.matchType === 'exact' ? 'local_exact' : 'local_fuzzy';
      const status = match.matchType === 'exact' ? 'hit_exact' : 'hit_fuzzy';

      // Log verified Stage-1 cache hit cleanly (no miss spam!)
      const logItem = ctx.logs.insert({
        id: randomUUID(),
        rawQuestion: normalized.cleanQuestion || normalized.rawQuestion,
        normalizedQuestion: normalized.normalizedQuestion,
        questionType: normalized.questionType,
        options: responseOptions,
        sourceIp: getClientIp(c),
        transport: 'tiku-adapter',
        status,
        hitSource,
        providerId: null,
        providerName: '本地题库',
        answer: answerPayload.answerText,
        answerParts: answerPayload.bestAnswer,
        confidence: match.item.confidence,
        explanation: match.item.explanation,
        latencyMs,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        attempts: [
          {
            tier: hitSource,
            providerName:
              match.matchType === 'exact'
                ? '本地题库（精确命中 · cacheOnly）'
                : '本地题库（模糊命中 · cacheOnly）',
            status: 'hit',
            latencyMs,
            similarity: match.similarity,
            extractedAnswer: answerPayload.answerText
          }
        ],
        visionTrace: null,
        mathTrace: null,
        consensus: null,
        searchTrace: null,
        errorMessage: ''
      });
      ctx.eventBus.emit({
        type: 'query:complete',
        timestamp: new Date().toISOString(),
        payload: logItem
      });

      const response: TikuAdapterSearchResponse = {
        question: normalized.cleanQuestion,
        type: responseType,
        options: responseOptions,
        answer: answerPayload,
        extra: {
          code: answerPayload.allAnswer.length > 0 ? 1 : 0,
          source: hitSource,
          providerName: match.item.providerName || '本地题库',
          confidence: match.item.confidence,
          latencyMs,
          ai: false,
          cache: true,
          msg: 'ok'
        }
      };
      return c.json(response, 200);
    }

    // Stage 3 / Full Pipeline: Server-side public image URL fetching when caller didn't pass base64 images[]
    let effectiveImages: unknown = rawImages;
    let effectiveSuggestionTitle =
      typeof rawSuggestionTitle === 'string' ? rawSuggestionTitle : undefined;
    let effectiveSuggestionOptions: string[] | string | undefined = Array.isArray(rawSuggestionOptions)
      ? rawSuggestionOptions.map((item) => String(item ?? ''))
      : typeof rawSuggestionOptions === 'string'
        ? rawSuggestionOptions
        : undefined;
    let tokenToOptionIndex = buildStaticOptionImageTokenMap(rawTitleStr, rawOptionStrings);

    const hasCallerImages =
      (Array.isArray(rawImages) && rawImages.length > 0) ||
      (typeof rawImages === 'string' && rawImages.trim().length > 0);

    if (!hasCallerImages) {
      const prepared = await fetchAndPrepareTikuImages({
        question: rawTitleStr,
        options: rawOptionStrings,
        fetchImpl: ctx.imageFetch,
        lookupImpl: ctx.dnsLookup
      });
      if (prepared.images.length > 0) {
        effectiveImages = prepared.images;
        if (!effectiveSuggestionTitle && prepared.suggestionTitle) {
          effectiveSuggestionTitle = prepared.suggestionTitle;
        }
        if (!effectiveSuggestionOptions && prepared.suggestionOptions.length > 0) {
          effectiveSuggestionOptions = prepared.suggestionOptions;
        }
        tokenToOptionIndex = prepared.tokenToOptionIndex;
      }
    }

    const result = await ctx.orchestrator.answer({
      title: titleForEngine,
      type: mappedType,
      options: optionsForEngine,
      images: effectiveImages,
      suggestionTitle: effectiveSuggestionTitle,
      suggestionOptions: effectiveSuggestionOptions,
      sourceIp: getClientIp(c),
      transport: 'tiku-adapter',
      saveLog: true,
      allowAutoCache: true
    });

    const parsedOptions = result.normalizedInput.options;
    const responseOptions = parsedOptions.map((o) => o.text);
    const responseType = resolveResponseTypeCode(rawType, result.normalizedInput.questionType);
    const hit = result.ocsResponse.success && result.formattedResult.answerParts.length > 0;

    const answerPayload = hit
      ? buildClickableTikuAnswerPayload({
          answerParts: result.formattedResult.answerParts,
          rawAnswer: result.formattedResult.answer,
          parsedOptions,
          rawOptionStrings,
          questionType: result.normalizedInput.questionType,
          tokenToOptionIndex
        })
      : buildEmptyTikuAdapterAnswer();

    const response: TikuAdapterSearchResponse = {
      question: result.normalizedInput.cleanQuestion,
      type: responseType,
      options: responseOptions,
      answer: answerPayload,
      extra: {
        code: hit && answerPayload.allAnswer.length > 0 ? 1 : 0,
        source: result.hitSource,
        providerName: result.ocsResponse.provider,
        confidence: result.ocsResponse.confidence,
        latencyMs: result.totalLatencyMs,
        ai: result.ocsResponse.ai,
        cache: result.ocsResponse.cache,
        msg: result.ocsResponse.msg
      }
    };

    return c.json(response, 200);
  });

  // Verified-Hit Local Sync Endpoint (Stage 2 -> Tier 1 SQLite archive with source='plugin_sync')
  app.post('/tiku-adapter/sync', async (c) => {
    const body = await extractRequestPayload(c.req.raw);
    const paramToken =
      (typeof body.token === 'string' ? body.token : undefined) ?? c.req.query('token');

    const configuredToken = ctx.settings.get().accessToken.trim();
    if (configuredToken) {
      const supplied = extractAuthToken(
        c.req.header('x-ocs-token'),
        c.req.header('authorization'),
        paramToken
      );
      if (!supplied || !timingSafeTokenEquals(supplied, configuredToken)) {
        return c.json(
          {
            ok: false,
            id: '',
            created: false,
            error: '访问令牌无效，请检查 X-OCS-Token / Authorization / token 参数'
          } satisfies TikuAdapterSyncResponse,
          401
        );
      }
    }

    const parsed = tikuAdapterSyncSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(formatZodError(parsed.error), 400);
    }

    const input = parsed.data;
    const preservedQuestion = preserveImgSrcUrls(input.question).trim() || input.question;
    const rawOpts = normalizeRawOptionStrings(input.options);
    const preservedOpts = rawOpts.map((opt) => preserveImgSrcUrls(opt).trim() || opt);
    const parsedOpts = parseOptions(preservedOpts);
    const mappedTypeStr = mapTikuAdapterTypeToQuestionType(input.type);
    const resolvedType = normalizeQuestionType(mappedTypeStr, parsedOpts);

    const sep = ctx.settings.get().multiAnswerSeparator || '#';
    const answerParts = Array.isArray(input.answer)
      ? input.answer.map((a) => a.trim()).filter(Boolean)
      : input.answer
          .split('#')
          .map((a) => a.trim())
          .filter(Boolean);
    const answerStr = answerParts.length === 1 ? answerParts[0]! : answerParts.join(sep);

    const upsertRes = ctx.bank.upsertPluginSync({
      question: preservedQuestion,
      type: resolvedType,
      options: parsedOpts.map((o) => o.text),
      answer: answerStr,
      answerParts,
      sourceLabel: input.sourceLabel
    });

    if (!upsertRes.skippedManual) {
      ctx.eventBus.emit({
        type: 'bank:updated',
        timestamp: new Date().toISOString(),
        payload: { action: upsertRes.created ? 'created' : 'updated', count: 1 }
      });
    }

    const response: TikuAdapterSyncResponse = {
      ok: true,
      id: upsertRes.id,
      created: upsertRes.created,
      skippedManual: upsertRes.skippedManual
    };
    return c.json(response, 200);
  });

  // Dynamic 3-Tier Hybrid Companion Userscript Generator & Download Route
  app.get('/tiku-adapter/userscript', (c) => {
    const protocol = c.req.query('protocol') === 'https' ? 'https' : 'http';
    const host = (c.req.query('host') ?? ctx.config.host ?? '127.0.0.1').trim() || '127.0.0.1';
    const portParam = Number(c.req.query('port'));
    const port =
      Number.isInteger(portParam) && portParam >= 1 && portParam <= 65535
        ? portParam
        : ctx.config.port;
    const includeTokenParam = c.req.query('includeToken');
    const includeToken = includeTokenParam === undefined ? true : isTruthyFlag(includeTokenParam);
    const configuredToken = ctx.settings.get().accessToken.trim();

    let endpointUrl = `${protocol}://${host}:${port}/api/tiku-adapter/search`;
    if (includeToken && configuredToken) {
      endpointUrl += `?token=${encodeURIComponent(configuredToken)}`;
    }

    try {
      const built = buildHybridUserscript({ endpointUrl });
      const headers: Record<string, string> = {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'no-cache'
      };
      if (isTruthyFlag(c.req.query('download'))) {
        headers['Content-Disposition'] = 'attachment; filename="ocs-answer-hybrid.user.js"';
      }
      return new Response(built.code, { status: 200, headers });
    } catch (err) {
      const status = err instanceof UserscriptSourceNotFoundError ? 404 : 500;
      return c.json(
        {
          error: err instanceof Error ? err.message : '生成混合增强版脚本失败'
        },
        status
      );
    }
  });

  return app;
}
