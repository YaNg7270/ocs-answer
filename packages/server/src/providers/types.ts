import type {
  ParsedOption,
  ProviderModelsResult,
  QuestionType
} from '@ocs-answer/shared';
import type { ProviderInternalRecord } from '../db/repositories/provider-repo.js';
import type { ParsedImage } from '../engine/sanitizer.js';

export interface ProviderQueryContext {
  rawQuestion: string;
  cleanQuestion: string;
  normalizedQuestion: string;
  questionType: QuestionType;
  options: ParsedOption[];
  images: ParsedImage[];
  suggestionTitle: string;
  suggestionOptions: ParsedOption[];
  systemPrompt: string;
  userPrompt: string;
}

export interface ProviderRawResult {
  rawText: string;
  /** Optional reasoning / thinking content from reasoning models (e.g. DeepSeek-R1, QwQ, Claude thinking) */
  reasoningContent?: string;
  /** Normalized finish reason from upstream LLM (e.g. 'stop', 'length') */
  finishReason?: string;
  /** Non-empty when provider was safely skipped (e.g. non-vision model on pure-image question) */
  skippedReason?: string;
  /** Optional pre-extracted answer when the provider is an HTTP question bank */
  extractedAnswer?: string;
  /** Optional pre-extracted confidence */
  confidence?: number;
  explanation?: string;
  usage?: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
  };
  httpStatus?: number;
  modelUsed?: string;
}

export interface ProviderConnectionTestResult {
  ok: boolean;
  latencyMs: number;
  message: string;
  model?: string;
  actualModel?: string;
  rawPreview?: string;
}

export interface ProviderAdapter {
  query(
    ctx: ProviderQueryContext,
    provider: ProviderInternalRecord,
    signal: AbortSignal
  ): Promise<ProviderRawResult>;

  testConnection(
    provider: ProviderInternalRecord,
    signal: AbortSignal
  ): Promise<ProviderConnectionTestResult>;

  listModels?(
    provider: ProviderInternalRecord,
    signal: AbortSignal
  ): Promise<ProviderModelsResult>;
}
