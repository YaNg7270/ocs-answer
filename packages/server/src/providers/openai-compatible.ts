import type { ProviderModelsResult } from '@ocs-answer/shared';
import { RetryableHttpError } from '../engine/resilience.js';
import { isPureImageQuestion } from '../engine/vision.js';
import type { ProviderInternalRecord } from '../db/repositories/provider-repo.js';
import type {
  ProviderAdapter,
  ProviderConnectionTestResult,
  ProviderQueryContext,
  ProviderRawResult
} from './types.js';

function resolveCompletionsUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  if (!trimmed) {
    throw new Error('Provider baseUrl is required for openai-compatible adapter');
  }
  if (trimmed.endsWith('/chat/completions')) {
    return trimmed;
  }
  if (/\/v\d+$/.test(trimmed) || trimmed.endsWith('/openai')) {
    return `${trimmed}/chat/completions`;
  }
  return `${trimmed}/v1/chat/completions`;
}

function resolveModelsUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  if (!trimmed) {
    throw new Error('Provider baseUrl is required');
  }
  if (trimmed.endsWith('/chat/completions')) {
    return trimmed.replace(/\/chat\/completions$/, '/models');
  }
  if (trimmed.endsWith('/models')) {
    return trimmed;
  }
  if (/\/v\d+$/.test(trimmed) || trimmed.endsWith('/openai')) {
    return `${trimmed}/models`;
  }
  return `${trimmed}/v1/models`;
}

function parseRetryAfterMs(header: string | null): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return seconds * 1000;
  }
  const dateMs = Date.parse(header);
  if (!Number.isNaN(dateMs)) {
    return Math.max(0, dateMs - Date.now());
  }
  return undefined;
}

function extractMessageParts(data: unknown): {
  content: string;
  reasoningContent: string;
  finishReason?: string;
} {
  if (!data || typeof data !== 'object') return { content: '', reasoningContent: '' };
  const obj = data as Record<string, unknown>;
  const choices = obj.choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    return { content: '', reasoningContent: '' };
  }
  const first = choices[0] as Record<string, unknown>;
  const finishReason =
    typeof first.finish_reason === 'string' && first.finish_reason.trim()
      ? first.finish_reason.trim()
      : undefined;
  const message = first.message as Record<string, unknown> | undefined;
  const rawReasoning = message?.reasoning_content ?? message?.reasoning ?? '';
  const reasoningContent = typeof rawReasoning === 'string' ? rawReasoning.trim() : '';

  const content = message?.content;
  if (typeof content === 'string') {
    return { content, reasoningContent, finishReason };
  }
  if (Array.isArray(content)) {
    const joined = content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && 'text' in part) {
          return String((part as { text?: unknown }).text ?? '');
        }
        return '';
      })
      .join('');
    return { content: joined, reasoningContent, finishReason };
  }
  if (typeof first.text === 'string') {
    return { content: first.text, reasoningContent, finishReason };
  }
  return { content: '', reasoningContent, finishReason };
}

function extractUsage(data: unknown): ProviderRawResult['usage'] | undefined {
  if (!data || typeof data !== 'object') return undefined;
  const usage = (data as Record<string, unknown>).usage as Record<string, unknown> | undefined;
  if (!usage || typeof usage !== 'object') return undefined;
  const promptTokens = Number(usage.prompt_tokens ?? 0);
  const completionTokens = Number(usage.completion_tokens ?? 0);
  const totalTokens = Number(usage.total_tokens ?? promptTokens + completionTokens);
  return {
    promptTokens: Number.isFinite(promptTokens) ? promptTokens : 0,
    completionTokens: Number.isFinite(completionTokens) ? completionTokens : 0,
    totalTokens: Number.isFinite(totalTokens) ? totalTokens : 0
  };
}

export class OpenAiCompatibleAdapter implements ProviderAdapter {
  async query(
    ctx: ProviderQueryContext,
    provider: ProviderInternalRecord,
    signal: AbortSignal
  ): Promise<ProviderRawResult> {
    const url = resolveCompletionsUrl(provider.baseUrl);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...provider.headers
    };
    if (provider.apiKey) {
      headers.Authorization = `Bearer ${provider.apiKey}`;
    }

    const pureImage = ctx.images.length > 0 && isPureImageQuestion(ctx.cleanQuestion, ctx.suggestionTitle);

    // Never send a pure-image question blind to a provider explicitly marked non-vision
    if (pureImage && (!provider.supportsVision || provider.extra?.vision === false)) {
      return {
        rawText: '',
        skippedReason: '该模型不支持图片视觉识别，已跳过纯图题'
      };
    }

    let useJsonMode = provider.extra?.jsonMode !== false;
    let useImages =
      ctx.images.length > 0 && provider.supportsVision && provider.extra?.vision !== false;
    let useTemperature = true;
    let useNativeSearch = Boolean(provider.enableNativeSearch);
    let useReasoningEffort = provider.reasoningEffort !== 'auto';

    const sendRequest = async (): Promise<Response> => {
      const userContent =
        useImages && ctx.images.length > 0
          ? [
              { type: 'text', text: ctx.userPrompt },
              ...ctx.images.map((img) => ({
                type: 'image_url',
                image_url: { url: img.dataUrl }
              }))
            ]
          : ctx.userPrompt;

      const payload: Record<string, unknown> = {
        model: provider.model,
        max_tokens: provider.maxTokens || 2048,
        messages: [
          { role: 'system', content: ctx.systemPrompt },
          { role: 'user', content: userContent }
        ]
      };
      if (useTemperature) {
        payload.temperature = provider.temperature;
      }
      if (useJsonMode) {
        payload.response_format = { type: 'json_object' };
      }
      if (useNativeSearch) {
        payload.enable_search = true;
      }
      if (useReasoningEffort) {
        payload.reasoning_effort = provider.reasoningEffort;
      }

      return fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal
      });
    };

    let response = await sendRequest();

    // Graceful downgrade loop on HTTP 400 / 422 for optional model-specific features:
    // vision image_url (skipped on pure-image!), reasoning_effort, enable_search, temperature, response_format
    for (let downgrade = 0; downgrade < 5 && (response.status === 400 || response.status === 422); downgrade++) {
      const errText = await response.text().catch(() => '');
      const rejectedJson = useJsonMode && /response_format|json_object/i.test(errText);
      const rejectedTemp = useTemperature && /temperature/i.test(errText);
      const rejectedSearch = useNativeSearch && /enable_search|unknown field|extra_forbidden/i.test(errText);
      const rejectedEffort = useReasoningEffort && /reasoning_effort/i.test(errText);
      const rejectedVision =
        useImages &&
        (!rejectedJson && !rejectedTemp && !rejectedSearch && !rejectedEffort
          ? true
          : /image|vision|multimodal|content.*string|unknown variant|not support/i.test(errText));

      if (rejectedVision) {
        if (pureImage) {
          return {
            rawText: '',
            httpStatus: response.status,
            skippedReason: '该模型不支持图片视觉识别，已跳过纯图题'
          };
        }
        useImages = false;
        response = await sendRequest();
        continue;
      }
      if (rejectedEffort) {
        useReasoningEffort = false;
        response = await sendRequest();
        continue;
      }
      if (rejectedSearch) {
        useNativeSearch = false;
        response = await sendRequest();
        continue;
      }
      if (rejectedTemp) {
        useTemperature = false;
        response = await sendRequest();
        continue;
      }
      if (rejectedJson) {
        useJsonMode = false;
        response = await sendRequest();
        continue;
      }

      throw new Error(`HTTP ${response.status} from ${provider.name}: ${errText.slice(0, 300)}`);
    }

    if (response.status === 429 || response.status >= 500) {
      const errText = await response.text().catch(() => '');
      throw new RetryableHttpError(
        `HTTP ${response.status} from ${provider.name}: ${errText.slice(0, 240)}`,
        response.status,
        parseRetryAfterMs(response.headers.get('retry-after'))
      );
    }

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new Error(`HTTP ${response.status} from ${provider.name}: ${errText.slice(0, 300)}`);
    }

    const data = (await response.json()) as Record<string, unknown>;
    const { content, reasoningContent, finishReason } = extractMessageParts(data);
    const actualModel =
      typeof data.model === 'string' && data.model.trim() ? data.model.trim() : provider.model;

    return {
      rawText: content,
      reasoningContent: reasoningContent || undefined,
      finishReason,
      usage: extractUsage(data),
      httpStatus: response.status,
      modelUsed: actualModel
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
          rawQuestion: '1 + 1 = ?',
          cleanQuestion: '1 + 1 = ?',
          normalizedQuestion: '1+1',
          questionType: 'completion',
          options: [],
          images: [],
          suggestionTitle: '',
          suggestionOptions: [],
          systemPrompt: 'Reply strictly in JSON: {"reasoning":"1+1=2","answers":["2"],"confidence":1}',
          userPrompt: '1 + 1 = ?'
        },
        { ...provider, maxTokens: Math.min(provider.maxTokens || 128, 128) },
        signal
      );
      const actualModel = res.modelUsed ?? provider.model;
      return {
        ok: Boolean(res.rawText.trim()),
        latencyMs: Date.now() - started,
        message: res.rawText.trim()
          ? `连通正常，实际返回模型: ${actualModel || '未声明'}`
          : '接口返回为空',
        model: actualModel,
        actualModel,
        rawPreview: res.rawText.slice(0, 160)
      };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        message: err instanceof Error ? err.message : String(err),
        model: provider.model
      };
    }
  }

  async listModels(
    provider: ProviderInternalRecord,
    signal: AbortSignal
  ): Promise<ProviderModelsResult> {
    try {
      const url = resolveModelsUrl(provider.baseUrl);
      const headers: Record<string, string> = {
        Accept: 'application/json',
        ...provider.headers
      };
      if (provider.apiKey) {
        headers.Authorization = `Bearer ${provider.apiKey}`;
      }
      const res = await fetch(url, { method: 'GET', headers, signal });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        return {
          ok: false,
          models: [],
          currentModel: provider.model,
          error: `HTTP ${res.status}: ${text.slice(0, 200)}`
        };
      }
      const json = (await res.json()) as {
        data?: Array<{ id?: string }>;
        models?: Array<{ id?: string; name?: string } | string>;
      };
      const ids = new Set<string>();
      for (const item of json.data ?? []) {
        if (item?.id) ids.add(String(item.id));
      }
      for (const item of json.models ?? []) {
        if (typeof item === 'string') ids.add(item);
        else if (item?.id) ids.add(String(item.id));
        else if (item?.name) ids.add(String(item.name));
      }
      return {
        ok: true,
        models: [...ids].sort((a, b) => a.localeCompare(b)),
        currentModel: provider.model
      };
    } catch (err) {
      return {
        ok: false,
        models: [],
        currentModel: provider.model,
        error: err instanceof Error ? err.message : String(err)
      };
    }
  }
}
