import { z } from 'zod';

export const QUESTION_TYPES = ['single', 'multiple', 'judgement', 'completion', 'unknown'] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];
export const questionTypeSchema = z.enum(QUESTION_TYPES);

export const PROVIDER_KINDS = ['openai-compatible', 'anthropic', 'gemini', 'http-bank'] as const;
export type ProviderKind = (typeof PROVIDER_KINDS)[number];
export const providerKindSchema = z.enum(PROVIDER_KINDS);

export const ROUTING_MODES = ['priority', 'race', 'consensus'] as const;
export type RoutingMode = (typeof ROUTING_MODES)[number];
export const routingModeSchema = z.enum(ROUTING_MODES);

export const CONSENSUS_JUDGE_MODES = ['strongest', 'majority', 'none'] as const;
export type ConsensusJudgeMode = (typeof CONSENSUS_JUDGE_MODES)[number];
export const consensusJudgeModeSchema = z.enum(CONSENSUS_JUDGE_MODES);

export type ConsensusStatus =
  | 'agreed'
  | 'resolved_by_judge'
  | 'disagreed'
  | 'single_fallback';

export const WEB_SEARCH_MODES = ['off', 'smart', 'always'] as const;
export type WebSearchMode = (typeof WEB_SEARCH_MODES)[number];
export const webSearchModeSchema = z.enum(WEB_SEARCH_MODES);

export const WEB_SEARCH_ENGINES = ['free-web', 'bocha', 'tavily', 'searxng'] as const;
export type WebSearchEngine = (typeof WEB_SEARCH_ENGINES)[number];
export const webSearchEngineSchema = z.enum(WEB_SEARCH_ENGINES);

export const REASONING_EFFORTS = ['auto', 'low', 'medium', 'high'] as const;
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];
export const reasoningEffortSchema = z.enum(REASONING_EFFORTS);

const TEXT_ONLY_MODEL_RE =
  /^(?:qwen-(?:max|plus|turbo|long|coder)|deepseek-(?:chat|reasoner|v\d)|moonshot-v\d|kimi-k2(?!\.5)|glm-4-(?:air|flash|plus)(?!v))/i;
const VISION_MODEL_RE =
  /(?:vl|vision|omni|gpt-4o|gpt-4\.1|gpt-5|claude-3|claude-4|claude-sonnet|claude-opus|claude-haiku|gemini-|kimi-k2\.5|step-.*(?:v|3\.5|5)|qvq|pixtral|llava)/i;

/**
 * Shared heuristic determining whether a provider/model supports image_url / vision inputs
 * when `supportsVision` is not explicitly specified.
 */
export function inferModelSupportsVision(model: string, kind: ProviderKind): boolean {
  if (kind === 'http-bank') return false;
  if (kind === 'anthropic' || kind === 'gemini') return true;
  const trimmed = model.trim();
  if (!trimmed) return true;
  if (VISION_MODEL_RE.test(trimmed)) return true;
  if (TEXT_ONLY_MODEL_RE.test(trimmed)) return false;
  return true;
}

export type CircuitBreakerState = 'closed' | 'open' | 'half-open';

export interface CircuitBreakerSnapshot {
  state: CircuitBreakerState;
  consecutiveFailures: number;
  totalFailures: number;
  totalSuccesses: number;
  nextRetryAt: string | null;
  lastError: string | null;
}

export interface ParsedOption {
  label: string;
  text: string;
  raw: string;
}

export const httpBankConfigSchema = z.object({
  method: z.enum(['GET', 'POST']).default('GET'),
  contentType: z.enum(['json', 'form']).default('json'),
  bodyTemplate: z.string().default(''),
  answerPath: z.string().default('data.answer'),
  questionPath: z.string().default(''),
  successCheckPath: z.string().default(''),
  successCheckValue: z.string().default('')
});
export type HttpBankConfig = z.infer<typeof httpBankConfigSchema>;

export const providerCreateSchema = z.object({
  name: z.string().trim().min(1, '名称不能为空').max(80),
  kind: providerKindSchema,
  enabled: z.boolean().default(true),
  priority: z.number().int().min(1).max(9999).default(100),
  baseUrl: z.string().trim().min(1, 'API 地址不能为空').max(500),
  apiKey: z.string().default(''),
  model: z.string().trim().max(160).default(''),
  temperature: z.number().min(0).max(2).default(0.1),
  maxTokens: z.number().int().min(16).max(16384).default(2048),
  timeoutMs: z.number().int().min(1000).max(120000).default(15000),
  enableNativeSearch: z.boolean().default(false),
  supportsVision: z.boolean().optional(),
  reasoningEffort: reasoningEffortSchema.default('auto'),
  headers: z.record(z.string(), z.string()).default({}),
  extra: z.record(z.string(), z.unknown()).default({})
});
export type ProviderCreateInput = z.infer<typeof providerCreateSchema>;

export const providerUpdateSchema = providerCreateSchema.partial().extend({
  /** Explicitly clear stored API key when true */
  clearApiKey: z.boolean().optional()
});
export type ProviderUpdateInput = z.infer<typeof providerUpdateSchema>;

export const providerReorderSchema = z.object({
  ids: z.array(z.string().min(1)).min(1)
});
export type ProviderReorderInput = z.infer<typeof providerReorderSchema>;

export interface ProviderDto {
  id: string;
  name: string;
  kind: ProviderKind;
  enabled: boolean;
  priority: number;
  baseUrl: string;
  apiKeyMasked: string;
  hasApiKey: boolean;
  model: string;
  temperature: number;
  maxTokens: number;
  timeoutMs: number;
  enableNativeSearch: boolean;
  supportsVision: boolean;
  reasoningEffort: ReasoningEffort;
  headers: Record<string, string>;
  extra: Record<string, unknown>;
  circuitBreaker: CircuitBreakerSnapshot;
  createdAt: string;
  updatedAt: string;
}

export interface ProviderPreset {
  id: string;
  name: string;
  kind: ProviderKind;
  description: string;
  baseUrl: string;
  defaultModel: string;
  suggestedModels: string[];
  requiresApiKey: boolean;
  docsUrl: string;
  headers?: Record<string, string>;
  extra?: Record<string, unknown>;
}

export interface ProviderTestResult {
  ok: boolean;
  latencyMs: number;
  message: string;
  model?: string;
  actualModel?: string;
  rawPreview?: string;
}

export interface ProviderModelsResult {
  ok: boolean;
  models: string[];
  currentModel: string;
  error?: string;
}

export const BANK_SOURCES = ['manual', 'auto_cache', 'import', 'plugin_sync'] as const;
export type BankSource = (typeof BANK_SOURCES)[number];
export const bankSourceSchema = z.enum(BANK_SOURCES);

export const bankCreateSchema = z.object({
  question: z.string().trim().min(1, '题目不能为空').max(4000),
  type: questionTypeSchema.default('unknown'),
  options: z.array(z.string()).default([]),
  answer: z.string().trim().min(1, '答案不能为空').max(4000),
  answerParts: z.array(z.string()).optional(),
  explanation: z.string().max(2000).default(''),
  source: bankSourceSchema.default('manual'),
  providerName: z.string().max(120).default(''),
  confidence: z.number().min(0).max(1).default(1)
});
export type BankCreateInput = z.infer<typeof bankCreateSchema>;

export const bankUpdateSchema = bankCreateSchema.partial();
export type BankUpdateInput = z.infer<typeof bankUpdateSchema>;

export const bankImportItemSchema = z.object({
  question: z.string().trim().min(1),
  type: z.string().optional(),
  options: z.union([z.array(z.string()), z.string()]).optional(),
  answer: z.string().trim().min(1),
  explanation: z.string().optional(),
  confidence: z.number().min(0).max(1).optional()
});

export const bankImportSchema = z.object({
  format: z.enum(['json', 'csv']).default('json'),
  mode: z.enum(['skip_duplicates', 'overwrite']).default('skip_duplicates'),
  items: z.array(bankImportItemSchema).optional(),
  rawText: z.string().optional()
});
export type BankImportInput = z.infer<typeof bankImportSchema>;

export interface BankItem {
  id: string;
  question: string;
  normalizedQuestion: string;
  type: QuestionType;
  options: string[];
  answer: string;
  answerParts: string[];
  explanation: string;
  source: BankSource;
  providerName: string;
  confidence: number;
  hitCount: number;
  lastHitAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BankListResponse {
  items: BankItem[];
  total: number;
  page: number;
  pageSize: number;
}

export interface BankImportResult {
  imported: number;
  updated: number;
  skipped: number;
  failed: number;
  errors: string[];
}

export interface BankDeduplicateResult {
  removed: number;
  remaining: number;
}

export type QueryStatus =
  | 'hit_exact'
  | 'hit_fuzzy'
  | 'provider_success'
  | 'not_found'
  | 'error';

export const QUERY_TRANSPORTS = ['get', 'post', 'playground', 'tiku-adapter'] as const;
export type QueryTransport = (typeof QUERY_TRANSPORTS)[number];
export const queryTransportSchema = z.enum(QUERY_TRANSPORTS);

export type HitSource = 'local_exact' | 'local_fuzzy' | 'provider' | 'none';

export interface QueryAttemptTrace {
  tier: 'local_exact' | 'local_fuzzy' | 'provider';
  providerId?: string;
  providerName: string;
  providerKind?: ProviderKind;
  status: 'hit' | 'miss' | 'success' | 'error' | 'skipped_circuit_open';
  latencyMs: number;
  similarity?: number;
  httpStatus?: number;
  modelUsed?: string;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  rawResponsePreview?: string;
  extractedAnswer?: string;
  reasoning?: string;
  finishReason?: string;
  rescued?: boolean;
  error?: string;
}

export interface VisionOptionMapping {
  label: string;
  originalToken: string;
  transcribedText: string;
}

export interface VisionTranscriptionTrace {
  triggered: boolean;
  providerId?: string;
  providerName: string;
  modelUsed?: string;
  stemText: string;
  optionMap: VisionOptionMapping[];
  isMathOrCalculation: boolean;
  imageCount: number;
  latencyMs: number;
  error?: string;
}

export interface MathSandboxTrace {
  triggered: boolean;
  needCode: boolean;
  providerName?: string;
  code?: string;
  result?: string;
  latexResult?: string;
  stdout?: string;
  retried?: boolean;
  latencyMs: number;
  error?: string;
}

export interface MathSandboxStatus {
  available: boolean;
  pythonVersion?: string;
  packages: {
    sympy?: string | null;
    numpy?: string | null;
    scipy?: string | null;
  };
  error?: string;
}

export const mathTestSchema = z.object({
  code: z.string().max(12000).optional(),
  timeoutMs: z.number().int().min(500).max(10000).optional()
});
export type MathTestInput = z.infer<typeof mathTestSchema>;

export interface MathTestResult {
  ok: boolean;
  result?: string;
  latexResult?: string;
  stdout: string;
  latencyMs: number;
  error?: string;
}

export interface ConsensusVote {
  providerId: string;
  providerName: string;
  modelUsed?: string;
  answer: string;
  answerParts: string[];
  canonicalKey: string;
  confidence: number;
  reasoning?: string;
  explanation?: string;
  latencyMs: number;
}

export interface ConsensusTrace {
  enabled: boolean;
  status: ConsensusStatus;
  participants: number;
  agreementRatio: number;
  earlyExited?: boolean;
  votes: ConsensusVote[];
  finalAnswer: string;
  judge?: {
    providerId: string;
    providerName: string;
    modelUsed?: string;
    answer: string;
    reasoning: string;
    confidence: number;
    latencyMs: number;
    usedSearchEvidence: boolean;
  };
}

export interface WebSearchResultItem {
  title: string;
  url: string;
  snippet: string;
  source: string;
}

export interface SearchTrace {
  triggered: boolean;
  reason: 'always' | 'disagreement' | 'low_confidence' | 'manual' | 'skipped_no_text' | 'none';
  engine: WebSearchEngine;
  query: string;
  latencyMs: number;
  results: WebSearchResultItem[];
  error?: string;
}

export const webSearchTestSchema = z.object({
  query: z.string().trim().min(1, '检索关键词不能为空').max(400),
  engine: webSearchEngineSchema.optional(),
  apiKey: z.string().optional(),
  baseUrl: z.string().max(500).optional(),
  maxResults: z.number().int().min(1).max(8).optional(),
  timeoutMs: z.number().int().min(1500).max(15000).optional()
});
export type WebSearchTestInput = z.infer<typeof webSearchTestSchema>;

export interface WebSearchTestResult {
  ok: boolean;
  engine: WebSearchEngine;
  query: string;
  latencyMs: number;
  results: WebSearchResultItem[];
  error?: string;
}

export const bankReanswerSchema = z
  .object({
    bankId: z.string().min(1).optional(),
    logId: z.string().min(1).optional(),
    title: z.string().trim().min(1).max(4000).optional(),
    type: questionTypeSchema.optional(),
    options: z.union([z.array(z.string()), z.string()]).optional(),
    images: z.array(z.string()).max(16).optional(),
    forceConsensus: z.boolean().default(false),
    forceWebSearch: z.boolean().default(false),
    forceMathSandbox: z.boolean().default(false),
    skipVisionTranscribe: z.boolean().default(false),
    overwriteBank: z.boolean().default(true)
  })
  .refine((val) => Boolean(val.bankId || val.logId || val.title), {
    message: '必须提供 bankId、logId 或 title 之一'
  });
export type BankReanswerInput = z.infer<typeof bankReanswerSchema>;

export interface BankReanswerResult {
  ok: boolean;
  queryId: string;
  status: QueryStatus;
  answer: string;
  answerParts: string[];
  confidence: number;
  explanation: string;
  reasoning?: string;
  providerName?: string;
  bankItem?: BankItem;
  overwritten: boolean;
  visionTrace?: VisionTranscriptionTrace | null;
  mathTrace?: MathSandboxTrace | null;
  consensus?: ConsensusTrace | null;
  searchTrace?: SearchTrace | null;
  providerAttempts: QueryAttemptTrace[];
  latencyMs: number;
  error?: string;
}

export interface QueryLogItem {
  id: string;
  rawQuestion: string;
  normalizedQuestion: string;
  questionType: QuestionType;
  options: string[];
  sourceIp: string;
  transport: QueryTransport;
  status: QueryStatus;
  hitSource: HitSource;
  providerId: string | null;
  providerName: string | null;
  answer: string;
  answerParts: string[];
  confidence: number;
  explanation: string;
  latencyMs: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  attempts: QueryAttemptTrace[];
  visionTrace?: VisionTranscriptionTrace | null;
  mathTrace?: MathSandboxTrace | null;
  consensus?: ConsensusTrace | null;
  searchTrace?: SearchTrace | null;
  errorMessage: string;
  createdAt: string;
}

export interface QueryLogListResponse {
  items: QueryLogItem[];
  total: number;
  page: number;
  pageSize: number;
}

export const promptsMapSchema = z.object({
  single: z.string(),
  multiple: z.string(),
  judgement: z.string(),
  completion: z.string(),
  unknown: z.string()
});

export const appSettingsSchema = z.object({
  routingMode: routingModeSchema,
  maxConcurrency: z.number().int().min(1).max(50),
  defaultTimeoutMs: z.number().int().min(1000).max(120000),
  maxRetries: z.number().int().min(0).max(5),
  retryBaseDelayMs: z.number().int().min(100).max(10000),
  circuitBreakerThreshold: z.number().int().min(1).max(20),
  circuitBreakerCooldownMs: z.number().int().min(5000).max(600000),
  fuzzyMatchEnabled: z.boolean(),
  fuzzyThreshold: z.number().min(0.5).max(1),
  autoCacheEnabled: z.boolean(),
  autoCacheMinConfidence: z.number().min(0).max(1),
  accessToken: z.string().max(200),
  multiAnswerSeparator: z.string().min(1).max(10),
  // Multi-model cross-verification (consensus)
  consensusMinModels: z.number().int().min(2).max(5),
  consensusJudgeMode: consensusJudgeModeSchema,
  consensusJudgeProviderId: z.string().max(120),
  consensusEarlyExit: z.boolean(),
  consensusQuorum: z.number().int().min(2).max(5),
  autoCacheOnlyOnConsensus: z.boolean(),
  httpBankFirst: z.boolean(),
  // Unified Vision Transcription
  visionTranscribeEnabled: z.boolean(),
  visionProviderId: z.string().max(120),
  // Local Python + SymPy Symbolic Math Sandbox
  mathSandboxEnabled: z.boolean(),
  mathSandboxTimeoutMs: z.number().int().min(1000).max(10000),
  mathProviderId: z.string().max(120),
  mathPythonPath: z.string().trim().min(1).max(260),
  // Real-time Web Search Grounding (API key is always masked in read responses)
  webSearchMode: webSearchModeSchema,
  webSearchEngine: webSearchEngineSchema,
  webSearchApiKeyMasked: z.string(),
  hasWebSearchApiKey: z.boolean(),
  webSearchBaseUrl: z.string().max(500),
  webSearchMaxResults: z.number().int().min(1).max(8),
  webSearchTimeoutMs: z.number().int().min(1500).max(15000),
  prompts: promptsMapSchema
});
export type AppSettings = z.infer<typeof appSettingsSchema>;

export const appSettingsUpdateSchema = appSettingsSchema
  .omit({ webSearchApiKeyMasked: true, hasWebSearchApiKey: true })
  .partial()
  .extend({
    prompts: promptsMapSchema.partial().optional(),
    /** Write-only API key update; omitted or empty preserves stored key */
    webSearchApiKey: z.string().max(500).optional(),
    /** Explicitly clear stored web search API key when true */
    clearWebSearchApiKey: z.boolean().optional()
  });
export type AppSettingsUpdateInput = z.infer<typeof appSettingsUpdateSchema>;

export interface OcsAnswererWrapper {
  name: string;
  homepage?: string;
  url: string;
  method: 'get' | 'post';
  type?: 'GM_xmlhttpRequest' | 'fetch';
  contentType?: 'json' | 'text';
  responseType?: 'json' | 'text';
  headers?: Record<string, string>;
  data?: Record<string, unknown>;
  handler: string;
  v?: number;
}

export const ocsConfigGenerateSchema = z.object({
  name: z.string().trim().min(1).max(60).default('OCS Answer 本地智能题库'),
  host: z.string().trim().min(1).default('127.0.0.1'),
  port: z.number().int().min(1).max(65535).default(3721),
  protocol: z.enum(['http', 'https']).default('http'),
  method: z.enum(['get', 'post']).default('post'),
  requestType: z.enum(['GM_xmlhttpRequest', 'fetch']).default('GM_xmlhttpRequest'),
  includeToken: z.boolean().default(true),
  /** Defaults to true for POST so OCS 5.x / OCS Desktop 3.14.0 passes image/formula check with zero warnings */
  includeMultimodal: z.boolean().default(true),
  tokenOverride: z.string().optional(),
  homepage: z.string().optional()
});
export type OcsConfigGenerateInput = z.infer<typeof ocsConfigGenerateSchema>;

export interface OcsConfigResponse {
  wrappers: OcsAnswererWrapper[];
  jsonText: string;
  endpointUrl: string;
  tokenEnabled: boolean;
  imageOptimizeSupported: boolean;
}

export interface OcsConfigValidateResult {
  valid: boolean;
  wrappersCount: number;
  imageOptimizeSupported: boolean;
  errors: string[];
  warnings: string[];
  sampleHandlerCheck?: {
    passed: boolean;
    sampleOutput: unknown;
    error?: string;
  };
}

export interface OcsQueryResponse {
  code: 0 | 1;
  success: boolean;
  question: string;
  answer: string;
  answers: string[];
  msg: string;
  ai: boolean;
  cache: boolean;
  type: QuestionType;
  source: HitSource;
  provider?: string;
  confidence: number;
  explanation?: string;
  latencyMs: number;
}

export interface TikuAdapterSearchRequest {
  question?: string;
  title?: string;
  options?: string[] | string;
  type?: number | string;
  plat?: number | string;
  qid?: string | number;
  images?: string[];
  suggestion_title?: string;
  suggestion_options?: string[] | string;
  /** When true, checks Tier-1 local SQLite cache ONLY (<5ms, zero LLM/OCR calls, zero miss log spam) */
  cacheOnly?: boolean;
  token?: string;
}

export const tikuAdapterSyncSchema = z.object({
  question: z.string().trim().min(1, '题目不能为空').max(4000),
  options: z.union([z.array(z.string()), z.string()]).optional(),
  type: z.union([z.number(), z.string()]).optional(),
  answer: z.union([z.string().trim().min(1), z.array(z.string().trim().min(1)).min(1)]),
  sourceLabel: z.string().max(120).optional(),
  token: z.string().optional()
});
export type TikuAdapterSyncInput = z.infer<typeof tikuAdapterSyncSchema>;

export interface TikuAdapterSyncResponse {
  ok: boolean;
  id: string;
  created: boolean;
  skippedManual?: boolean;
  error?: string;
}

export interface TikuAdapterAnswerPayload {
  answerKey: string[];
  answerKeyText: string;
  answerIndex: number[];
  answerText: string;
  bestAnswer: string[];
  allAnswer: string[][];
}

export interface TikuAdapterSearchExtra {
  code: 0 | 1;
  source: HitSource;
  providerName?: string;
  confidence: number;
  latencyMs: number;
  ai: boolean;
  cache: boolean;
  msg: string;
}

export interface TikuAdapterSearchResponse {
  question: string;
  type: number;
  options: string[];
  answer: TikuAdapterAnswerPayload;
  extra: TikuAdapterSearchExtra;
}

export const playgroundTestSchema = z.object({
  title: z.string().trim().min(1, '题目内容不能为空').max(4000),
  type: questionTypeSchema.default('single'),
  options: z.union([z.array(z.string()), z.string()]).default([]),
  images: z.array(z.string()).max(16).optional(),
  suggestion_title: z.string().max(4000).optional(),
  suggestion_options: z.union([z.array(z.string()), z.string()]).optional(),
  skipCache: z.boolean().default(false),
  saveLog: z.boolean().default(true),
  allowAutoCache: z.boolean().default(false),
  forceConsensus: z.boolean().default(false),
  forceWebSearch: z.boolean().default(false),
  forceMathSandbox: z.boolean().default(false),
  skipVisionTranscribe: z.boolean().default(false),
  method: z.enum(['get', 'post']).default('post')
});
export type PlaygroundTestInput = z.infer<typeof playgroundTestSchema>;

export interface PlaygroundTraceResult {
  queryId: string;
  status: QueryStatus;
  hitSource: HitSource;
  totalLatencyMs: number;
  normalizedInput: {
    rawQuestion: string;
    cleanQuestion: string;
    normalizedQuestion: string;
    questionType: QuestionType;
    options: ParsedOption[];
    imageCount?: number;
  };
  cacheLookup: {
    checked: boolean;
    hit: boolean;
    matchType: 'exact' | 'fuzzy' | 'none';
    similarity: number;
    bankItemId?: string;
    latencyMs: number;
  };
  visionTrace?: VisionTranscriptionTrace | null;
  mathTrace?: MathSandboxTrace | null;
  providerAttempts: QueryAttemptTrace[];
  consensus?: ConsensusTrace | null;
  searchTrace?: SearchTrace | null;
  formattedResult: {
    answer: string;
    answerParts: string[];
    confidence: number;
    explanation: string;
    reasoning?: string;
    cachedToBank: boolean;
  };
  ocsHttpResponse: OcsQueryResponse;
  handlerEvaluation: {
    ok: boolean;
    wrapperName: string;
    handlerCode: string;
    output: unknown;
    error?: string;
  };
}

export interface DashboardStats {
  totalQueries: number;
  hitCount: number;
  hitRate: number;
  localCacheHits: number;
  localCacheRatio: number;
  providerHits: number;
  notFoundCount: number;
  errorCount: number;
  avgLatencyMs: number;
  medianLatencyMs: number;
  totalTokens: number;
  bankCount: number;
  enabledProviderCount: number;
  totalProviderCount: number;
  hourlySeries: Array<{
    hour: string;
    total: number;
    hits: number;
    localHits: number;
    avgLatencyMs: number;
  }>;
  providerBreakdown: Array<{
    providerId: string;
    providerName: string;
    total: number;
    successes: number;
    avgLatencyMs: number;
    totalTokens: number;
  }>;
}

export interface HealthStatus {
  status: 'ok';
  version: string;
  uptimeSec: number;
  host: string;
  port: number;
  nodeVersion: string;
  dbReady: boolean;
  bankCount: number;
  enabledProviders: number;
  activeConcurrency: number;
  queuedConcurrency: number;
  sseClients: number;
  accessTokenEnabled: boolean;
}

export type SseEvent =
  | {
      type: 'query:start';
      timestamp: string;
      payload: {
        queryId: string;
        question: string;
        questionType: QuestionType;
        transport: QueryTransport;
      };
    }
  | {
      type: 'query:complete';
      timestamp: string;
      payload: QueryLogItem;
    }
  | {
      type: 'provider:updated';
      timestamp: string;
      payload: { action: 'created' | 'updated' | 'deleted' | 'reordered' | 'tested'; providerId?: string };
    }
  | {
      type: 'bank:updated';
      timestamp: string;
      payload: { action: 'created' | 'updated' | 'deleted' | 'imported' | 'deduplicated' | 'reanswered'; count?: number };
    }
  | {
      type: 'settings:updated';
      timestamp: string;
      payload: { routingMode: RoutingMode };
    }
  | {
      type: 'heartbeat';
      timestamp: string;
      payload: { uptimeSec: number; sseClients: number };
    };
