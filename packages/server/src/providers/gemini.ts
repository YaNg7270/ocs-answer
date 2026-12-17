import type { ProviderModelsResult } from '@ocs-answer/shared';
import { RetryableHttpError } from '../engine/resilience.js';
import type { ProviderInternalRecord } from '../db/repositories/provider-repo.js';
import type {
  ProviderAdapter,
  ProviderConnectionTestResult,
  ProviderQueryContext,
  ProviderRawResult
} from './types.js';

function resolveGeminiUrl(baseUrl: string, model: string, apiKey: string): string {
  const base = (baseUrl || 'https://generativelanguage.googleapis.com')
    .trim()
    .replace(/\/+$/, '');
  const cleanModel = model.replace(/^models\//, '');
  const endpoint = base.includes(':generateContent')
    ? base
    : base.endsWith('/v1beta') || base.endsWith('/v1')
      ? `${base}/models/${encodeURIComponent(cleanModel)}:generateContent`
      : `${base}/v1beta/models/${encodeURIComponent(cleanModel)}:generateContent`;

  if (!apiKey) return endpoint;
  const separator = endpoint.includes('?') ? '&' : '?';
  return `${endpoint}${separator}key=${encodeURIComponent(apiKey)}`;
}

function resolveGeminiModelsUrl(baseUrl: string, apiKey: string): string {
  const base = (baseUrl || 'https://generativelanguage.googleapis.com')
    .trim()
    .replace(/\/+$/, '');
  const endpoint =
    base.endsWith('/v1beta') || base.endsWith('/v1')
      ? `${base}/models`
      : `${base}/v1beta/models`;
  if (!apiKey) return endpoint;
  return `${endpoint}?key=${encodeURIComponent(apiKey)}`;
}

export class GeminiAdapter implements ProviderAdapter {
  async query(
    ctx: ProviderQueryContext,
    provider: ProviderInternalRecord,
    signal: AbortSignal
  ): Promise<ProviderRawResult> {
    const url = resolveGeminiUrl(provider.baseUrl, provider.model, provider.apiKey);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...provider.headers
    };

    let useImages = ctx.images.length > 0 && provider.extra?.vision !== false;
    let useNativeSearch = Boolean(provider.enableNativeSearch);

    const sendRequest = async (): Promise<Response> => {
      const userParts: Array<Record<string, unknown>> = [{ text: ctx.userPrompt }];
      if (useImages && ctx.images.length > 0) {
        for (const img of ctx.images) {
          userParts.push({
            inlineData: {
              mimeType: img.mimeType,
              data: img.base64
            }
          });
        }
      }

      const body: Record<string, unknown> = {
        systemInstruction: {
          parts: [{ text: ctx.systemPrompt }]
        },
        contents: [
          {
            role: 'user',
            parts: userParts
          }
        ],
        generationConfig: {
          temperature: provider.temperature,
          maxOutputTokens: provider.maxTokens || 1024,
          // Gemini disallows application/json mimeType combined with google_search grounding tool on some versions
          responseMimeType:
            provider.extra?.jsonMode === false || useNativeSearch
              ? 'text/plain'
              : 'application/json'
        }
      };

      if (useNativeSearch) {
        body.tools = [{ google_search: {} }];
      }

      return fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal
      });
    };

    let response = await sendRequest();

    for (let downgrade = 0; downgrade < 2 && (response.status === 400 || response.status === 422); downgrade++) {
      const errText = await response.text().catch(() => '');
      if (useNativeSearch && /google_search|tools|search|grounding/i.test(errText)) {
        useNativeSearch = false;
        response = await sendRequest();
        continue;
      }
      if (useImages && /image|inlineData|inline_data|multimodal|mime/i.test(errText)) {
        useImages = false;
        response = await sendRequest();
        continue;
      }
      throw new Error(`HTTP ${response.status} from ${provider.name}: ${errText.slice(0, 300)}`);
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
      candidates?: Array<{
        finishReason?: string;
        content?: { parts?: Array<{ text?: string; thought?: boolean }> };
      }>;
      usageMetadata?: {
        promptTokenCount?: number;
        candidatesTokenCount?: number;
        totalTokenCount?: number;
      };
      modelVersion?: string;
    };

    const firstCandidate = data.candidates?.[0];
    const parts = firstCandidate?.content?.parts ?? [];
    const rawText = parts
      .filter((p) => !p.thought)
      .map((p) => p.text ?? '')
      .join('\n')
      .trim();
    const reasoningContent = parts
      .filter((p) => p.thought)
      .map((p) => p.text ?? '')
      .join('\n')
      .trim();

    const promptTokens = Number(data.usageMetadata?.promptTokenCount ?? 0);
    const completionTokens = Number(data.usageMetadata?.candidatesTokenCount ?? 0);
    const totalTokens = Number(data.usageMetadata?.totalTokenCount ?? promptTokens + completionTokens);
    const rawFinish = firstCandidate?.finishReason;
    const finishReason =
      rawFinish === 'MAX_TOKENS' ? 'length' : rawFinish ? rawFinish.toLowerCase() : undefined;

    return {
      rawText,
      reasoningContent: reasoningContent || undefined,
      finishReason,
      usage: { promptTokens, completionTokens, totalTokens },
      httpStatus: response.status,
      modelUsed: data.modelVersion ?? provider.model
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
          ? `Gemini 接口连通正常，实际模型: ${actualModel}`
          : 'Gemini 返回为空',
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
      const url = resolveGeminiModelsUrl(provider.baseUrl, provider.apiKey);
      const res = await fetch(url, {
        method: 'GET',
        headers: { Accept: 'application/json', ...provider.headers },
        signal
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        return {
          ok: false,
          models: [],
          currentModel: provider.model,
          error: `HTTP ${res.status}: ${text.slice(0, 200)}`
        };
      }
      const json = (await res.json()) as { models?: Array<{ name?: string }> };
      const models = (json.models ?? [])
        .map((m) => String(m.name ?? '').replace(/^models\//, ''))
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
