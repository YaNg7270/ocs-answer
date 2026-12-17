import type { ProviderModelsResult } from '@ocs-answer/shared';
import { RetryableHttpError } from '../engine/resilience.js';
import type { ProviderInternalRecord } from '../db/repositories/provider-repo.js';
import type {
  ProviderAdapter,
  ProviderConnectionTestResult,
  ProviderQueryContext,
  ProviderRawResult
} from './types.js';

function resolveAnthropicUrl(baseUrl: string): string {
  const trimmed = (baseUrl || 'https://api.anthropic.com').trim().replace(/\/+$/, '');
  if (trimmed.endsWith('/v1/messages')) {
    return trimmed;
  }
  if (trimmed.endsWith('/v1')) {
    return `${trimmed}/messages`;
  }
  return `${trimmed}/v1/messages`;
}

function resolveAnthropicModelsUrl(baseUrl: string): string {
  const trimmed = (baseUrl || 'https://api.anthropic.com').trim().replace(/\/+$/, '');
  if (trimmed.endsWith('/v1/messages')) {
    return trimmed.replace(/\/messages$/, '/models');
  }
  if (trimmed.endsWith('/v1')) {
    return `${trimmed}/models`;
  }
  return `${trimmed}/v1/models`;
}

export class AnthropicAdapter implements ProviderAdapter {
  async query(
    ctx: ProviderQueryContext,
    provider: ProviderInternalRecord,
    signal: AbortSignal
  ): Promise<ProviderRawResult> {
    const url = resolveAnthropicUrl(provider.baseUrl);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'anthropic-version':
        typeof provider.extra?.anthropicVersion === 'string'
          ? provider.extra.anthropicVersion
          : '2023-06-01',
      ...provider.headers
    };
    if (provider.apiKey) {
      headers['x-api-key'] = provider.apiKey;
    }

    const sendRequest = async (withImages: boolean): Promise<Response> => {
      const content =
        withImages && ctx.images.length > 0
          ? [
              ...ctx.images.map((img) => ({
                type: 'image',
                source: {
                  type: 'base64',
                  media_type: img.mimeType,
                  data: img.base64
                }
              })),
              { type: 'text', text: ctx.userPrompt }
            ]
          : ctx.userPrompt;

      return fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: provider.model,
          max_tokens: provider.maxTokens || 1024,
          temperature: provider.temperature,
          system: ctx.systemPrompt,
          messages: [{ role: 'user', content }]
        }),
        signal
      });
    };

    const allowImages = ctx.images.length > 0 && provider.extra?.vision !== false;
    let response = await sendRequest(allowImages);

    if ((response.status === 400 || response.status === 422) && allowImages) {
      const errText = await response.text().catch(() => '');
      if (/image|vision|media_type|multimodal|not support/i.test(errText)) {
        response = await sendRequest(false);
      } else {
        throw new Error(`HTTP ${response.status} from ${provider.name}: ${errText.slice(0, 300)}`);
      }
    }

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

    const data = (await response.json()) as {
      model?: string;
      stop_reason?: string;
      content?: Array<{ type?: string; text?: string; thinking?: string }>;
      usage?: { input_tokens?: number; output_tokens?: number };
    };

    const blocks = data.content ?? [];
    const rawText = blocks
      .filter((b) => b.type === 'text' || (b.type !== 'thinking' && typeof b.text === 'string'))
      .map((b) => b.text ?? '')
      .join('\n')
      .trim();

    const reasoningContent = blocks
      .filter((b) => b.type === 'thinking' && typeof b.thinking === 'string')
      .map((b) => b.thinking ?? '')
      .join('\n')
      .trim();

    const promptTokens = Number(data.usage?.input_tokens ?? 0);
    const completionTokens = Number(data.usage?.output_tokens ?? 0);
    const finishReason =
      data.stop_reason === 'max_tokens' ? 'length' : data.stop_reason || undefined;

    return {
      rawText,
      reasoningContent: reasoningContent || undefined,
      finishReason,
      usage: {
        promptTokens,
        completionTokens,
        totalTokens: promptTokens + completionTokens
      },
      httpStatus: response.status,
      modelUsed: data.model ?? provider.model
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
          ? `Anthropic 接口连通正常，实际模型: ${actualModel}`
          : 'Anthropic 返回为空',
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
      const url = resolveAnthropicModelsUrl(provider.baseUrl);
      const headers: Record<string, string> = {
        Accept: 'application/json',
        'anthropic-version':
          typeof provider.extra?.anthropicVersion === 'string'
            ? provider.extra.anthropicVersion
            : '2023-06-01',
        ...provider.headers
      };
      if (provider.apiKey) {
        headers['x-api-key'] = provider.apiKey;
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
      const json = (await res.json()) as { data?: Array<{ id?: string }> };
      const models = (json.data ?? [])
        .map((m) => String(m.id ?? ''))
        .filter(Boolean)
        .sort((a, b) => a.localeCompare(b));
      return { ok: true, models, currentModel: provider.model };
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
