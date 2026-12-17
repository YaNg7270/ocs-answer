import type { ProviderKind } from '@ocs-answer/shared';
import { AnthropicAdapter } from './anthropic.js';
import { GeminiAdapter } from './gemini.js';
import { HttpBankAdapter } from './http-bank.js';
import { OpenAiCompatibleAdapter } from './openai-compatible.js';
import type { ProviderAdapter } from './types.js';

const adapters: Record<ProviderKind, ProviderAdapter> = {
  'openai-compatible': new OpenAiCompatibleAdapter(),
  anthropic: new AnthropicAdapter(),
  gemini: new GeminiAdapter(),
  'http-bank': new HttpBankAdapter()
};

export function getProviderAdapter(kind: ProviderKind): ProviderAdapter {
  const adapter = adapters[kind];
  if (!adapter) {
    throw new Error(`Unsupported provider kind: ${kind}`);
  }
  return adapter;
}
