import type { HttpBankConfig, ProviderModelsResult, QuestionType } from '@ocs-answer/shared';
import { RetryableHttpError } from '../engine/resilience.js';
import type { ProviderInternalRecord } from '../db/repositories/provider-repo.js';
import type {
  ProviderAdapter,
  ProviderConnectionTestResult,
  ProviderQueryContext,
  ProviderRawResult
} from './types.js';

/**
 * Extracts a nested value using dot and bracket notation: e.g. "data.answer", "data[0].ans", "res.items[0]"
 */
export function getByPath(root: unknown, path: string): unknown {
  if (!path || path === '$') return root;
  const cleaned = path.replace(/^\$\.?/, '');
  const tokens: string[] = [];
  const regex = /([^.[\]]+)|\[(\d+|['"][^'"]+['"])\]/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(cleaned)) !== null) {
    const token = match[1] ?? match[2] ?? '';
    tokens.push(token.replace(/^['"]|['"]$/g, ''));
  }

  let current: unknown = root;
  for (const token of tokens) {
    if (current === null || current === undefined) return undefined;
    if (Array.isArray(current)) {
      const idx = Number(token);
      if (!Number.isInteger(idx) || idx < 0 || idx >= current.length) return undefined;
      current = current[idx];
    } else if (typeof current === 'object') {
      current = (current as Record<string, unknown>)[token];
    } else {
      return undefined;
    }
  }
  return current;
}

export function questionTypeToTikuCode(questionType: QuestionType): number {
  switch (questionType) {
    case 'single':
      return 0;
    case 'multiple':
      return 1;
    case 'completion':
      return 2;
    case 'judgement':
      return 3;
    default:
      return -1;
  }
}

function renderTemplate(
  template: string,
  vars: Record<string, string>,
  encodeValues: boolean
): string {
  return template.replace(/(?:\{\{|\$\{)\s*([a-zA-Z0-9_]+)\s*(?:\}\}|\})/g, (full, key: string) => {
    if (!(key in vars)) return full;
    const val = vars[key] ?? '';
    return encodeValues ? encodeURIComponent(val) : val;
  });
}

/**
 * Renders a JSON body template supporting BOTH:
 * - Quoted string placeholders: `"question": "{{question}}"` (safely JSON-escaped)
 * - Unquoted raw JSON value placeholders: `"options": {{optionsJson}}, "type": {{typeCode}}`
 *   (also gracefully unwraps standalone quoted raw placeholders like `"{{optionsJson}}"` into valid JSON).
 */
export function renderJsonTemplate(
  template: string,
  stringVars: Record<string, string>,
  rawJsonVars: Record<string, string> = {}
): string {
  // Pass 1: unwrap standalone quoted raw-JSON placeholders like `"{{optionsJson}}"` -> `["A","B"]`
  const unwrapped = template.replace(
    /(?<!\\)"(?:\{\{|\$\{)\s*([a-zA-Z0-9_]+)\s*(?:\}\}|\})"/g,
    (full, key: string) => {
      if (key in rawJsonVars) {
        return rawJsonVars[key]!;
      }
      return full;
    }
  );

  // Pass 2: scan string-literal context so placeholders emit valid JSON whether quoted or unquoted
  const placeholderRe = /(?:\{\{|\$\{)\s*([a-zA-Z0-9_]+)\s*(?:\}\}|\})/g;
  let result = '';
  let lastIndex = 0;
  let inString = false;
  let escaped = false;

  const advanceScanState = (segment: string): void => {
    for (let i = 0; i < segment.length; i++) {
      const ch = segment[i]!;
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        if (inString) escaped = true;
        continue;
      }
      if (ch === '"') {
        inString = !inString;
      }
    }
  };

  let match: RegExpExecArray | null;
  while ((match = placeholderRe.exec(unwrapped)) !== null) {
    const before = unwrapped.slice(lastIndex, match.index);
    result += before;
    advanceScanState(before);

    const key = match[1]!;
    if (key in rawJsonVars) {
      const rawVal = rawJsonVars[key]!;
      result += inString ? JSON.stringify(rawVal).slice(1, -1) : rawVal;
    } else if (key in stringVars) {
      const strVal = stringVars[key] ?? '';
      result += inString ? JSON.stringify(strVal).slice(1, -1) : JSON.stringify(strVal);
    } else {
      result += match[0];
    }
    lastIndex = match.index + match[0].length;
  }

  result += unwrapped.slice(lastIndex);
  return result;
}

function getHttpBankConfig(provider: ProviderInternalRecord): HttpBankConfig {
  const extra = (provider.extra ?? {}) as Partial<HttpBankConfig>;
  return {
    method: extra.method === 'POST' ? 'POST' : 'GET',
    contentType: extra.contentType === 'form' ? 'form' : 'json',
    bodyTemplate: extra.bodyTemplate ?? '',
    answerPath: extra.answerPath || 'data.answer',
    questionPath: extra.questionPath || '',
    successCheckPath: extra.successCheckPath || '',
    successCheckValue: extra.successCheckValue ?? ''
  };
}

export function extractAnswerString(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return '';
    // 2D candidate array (e.g. TikuAdapter allAnswer: [["opt1","opt2"], ["alt1"]]):
    // take ONLY the first non-empty candidate array instead of flattening distinct candidates together.
    if (value.some((item) => Array.isArray(item))) {
      for (const candidate of value) {
        const str = extractAnswerString(candidate);
        if (str) return str;
      }
      return '';
    }
    return value
      .map((item) => extractAnswerString(item))
      .filter(Boolean)
      .join('#');
  }
  return '';
}

function matchesSuccessCheck(actual: unknown, expectedRaw: string): boolean {
  const expected = expectedRaw.trim();
  if (!expected) return true;
  if (actual === null || actual === undefined) return false;
  const actualStr = String(actual).trim();
  if (expected.toLowerCase() === 'true' || expected.toLowerCase() === 'false') {
    return actualStr.toLowerCase() === expected.toLowerCase();
  }
  return actualStr === expected;
}

export class HttpBankAdapter implements ProviderAdapter {
  async query(
    ctx: ProviderQueryContext,
    provider: ProviderInternalRecord,
    signal: AbortSignal
  ): Promise<ProviderRawResult> {
    const cfg = getHttpBankConfig(provider);
    const optionsJoined = ctx.options.map((o) => o.text).join('\n');
    const suggestionOptionsJoined = ctx.suggestionOptions.map((o) => o.text).join('\n');
    const imageUrls = ctx.images.map((i) => i.dataUrl);
    const typeCodeStr = String(questionTypeToTikuCode(ctx.questionType));
    const optionsJsonStr = JSON.stringify(ctx.options.map((o) => o.text));
    const optionsRawJsonStr = JSON.stringify(ctx.options.map((o) => o.raw));
    const imagesJsonStr = JSON.stringify(imageUrls);

    const rawJsonVars: Record<string, string> = {
      typeCode: typeCodeStr,
      optionsJson: optionsJsonStr,
      optionsRawJson: optionsRawJsonStr,
      imagesJson: imagesJsonStr
    };
    const stringVars: Record<string, string> = {
      title: ctx.cleanQuestion,
      question: ctx.cleanQuestion,
      rawTitle: ctx.rawQuestion,
      type: ctx.questionType,
      options: optionsJoined,
      optionsRaw: ctx.options.map((o) => o.raw).join('\n'),
      images: imagesJsonStr,
      suggestion_title: ctx.suggestionTitle,
      suggestion_options: suggestionOptionsJoined,
      apiKey: provider.apiKey,
      token: provider.apiKey
    };
    const allTemplateVars: Record<string, string> = {
      ...stringVars,
      ...rawJsonVars
    };

    const rawUrl = provider.baseUrl.trim();
    if (!rawUrl) {
      throw new Error(`HTTP question bank "${provider.name}" has empty baseUrl`);
    }

    let url = renderTemplate(rawUrl, allTemplateVars, true);
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(provider.headers)) {
      headers[k] = renderTemplate(v, allTemplateVars, false);
    }
    if (provider.apiKey && !headers.Authorization && !headers['x-api-key'] && !rawUrl.includes('apiKey') && !rawUrl.includes('token')) {
      headers.Authorization = `Bearer ${provider.apiKey}`;
    }

    let body: string | undefined;
    if (cfg.method === 'GET') {
      // If user supplied bare URL without template placeholders, append standard query params
      if (!rawUrl.includes('{{') && !rawUrl.includes('${')) {
        const u = new URL(url);
        u.searchParams.set('title', ctx.cleanQuestion);
        if (ctx.questionType !== 'unknown') u.searchParams.set('type', ctx.questionType);
        if (optionsJoined) u.searchParams.set('options', optionsJoined);
        url = u.toString();
      }
    } else {
      if (cfg.contentType === 'form') {
        headers['Content-Type'] = headers['Content-Type'] ?? 'application/x-www-form-urlencoded';
        if (cfg.bodyTemplate.trim()) {
          body = renderTemplate(cfg.bodyTemplate, allTemplateVars, true);
        } else {
          const params = new URLSearchParams();
          params.set('title', ctx.cleanQuestion);
          params.set('type', ctx.questionType);
          if (optionsJoined) params.set('options', optionsJoined);
          body = params.toString();
        }
      } else {
        headers['Content-Type'] = headers['Content-Type'] ?? 'application/json';
        if (cfg.bodyTemplate.trim()) {
          body = renderJsonTemplate(cfg.bodyTemplate, stringVars, rawJsonVars);
        } else {
          const payload: Record<string, unknown> = {
            title: ctx.cleanQuestion,
            type: ctx.questionType,
            options: optionsJoined
          };
          if (imageUrls.length > 0) {
            payload.images = imageUrls;
            if (ctx.suggestionTitle) payload.suggestion_title = ctx.suggestionTitle;
            if (suggestionOptionsJoined) payload.suggestion_options = suggestionOptionsJoined;
          }
          body = JSON.stringify(payload);
        }
      }
    }

    const response = await fetch(url, {
      method: cfg.method,
      headers,
      body,
      signal
    });

    if (response.status === 429 || response.status >= 500) {
      const errText = await response.text().catch(() => '');
      throw new RetryableHttpError(
        `HTTP ${response.status} from ${provider.name}: ${errText.slice(0, 240)}`,
        response.status
      );
    }

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new Error(`HTTP ${response.status} from ${provider.name}: ${errText.slice(0, 300)}`);
    }

    const rawText = await response.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return {
        rawText,
        extractedAnswer: rawText.trim(),
        confidence: rawText.trim() ? 0.9 : 0,
        httpStatus: response.status
      };
    }

    // Optional success gate (handles numbers, booleans, and strings cleanly)
    if (cfg.successCheckPath) {
      const checkVal = getByPath(parsed, cfg.successCheckPath);
      if (!matchesSuccessCheck(checkVal, String(cfg.successCheckValue ?? ''))) {
        return {
          rawText,
          extractedAnswer: '',
          confidence: 0,
          httpStatus: response.status
        };
      }
    }

    // Support multiple fallback paths separated by comma or pipe
    const candidatePaths = cfg.answerPath
      .split(/[,|]/)
      .map((p) => p.trim())
      .filter(Boolean);

    let extracted = '';
    for (const p of candidatePaths) {
      const val = getByPath(parsed, p);
      const str = extractAnswerString(val);
      if (str) {
        extracted = str;
        break;
      }
    }

    return {
      rawText,
      extractedAnswer: extracted,
      confidence: extracted ? 0.92 : 0,
      explanation: extracted ? `命中第三方 HTTP 题库 (${provider.name})` : undefined,
      httpStatus: response.status
    };
  }

  async testConnection(
    provider: ProviderInternalRecord,
    signal: AbortSignal
  ): Promise<ProviderConnectionTestResult> {
    const started = Date.now();
    try {
      const res = await this.query(
        {
          rawQuestion: '中华人民共和国的首都是哪里？',
          cleanQuestion: '中华人民共和国的首都是哪里？',
          normalizedQuestion: '中华人民共和国的首都是哪里',
          questionType: 'single',
          options: [
            { label: 'A', text: '北京', raw: 'A. 北京' },
            { label: 'B', text: '上海', raw: 'B. 上海' }
          ],
          images: [],
          suggestionTitle: '',
          suggestionOptions: [],
          systemPrompt: '',
          userPrompt: ''
        },
        provider,
        signal
      );
      return {
        ok: true,
        latencyMs: Date.now() - started,
        message: res.extractedAnswer
          ? `题库接口连通正常，解析到答案: ${res.extractedAnswer.slice(0, 60)}`
          : '题库接口 HTTP 响应正常（测试题未命中答案）',
        rawPreview: res.rawText.slice(0, 180)
      };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        message: err instanceof Error ? err.message : String(err)
      };
    }
  }

  async listModels(provider: ProviderInternalRecord): Promise<ProviderModelsResult> {
    return {
      ok: true,
      models: [],
      currentModel: provider.model
    };
  }
}
