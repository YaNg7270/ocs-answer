import { randomUUID } from 'node:crypto';
import type {
  ConsensusTrace,
  ConsensusVote,
  HitSource,
  MathSandboxTrace,
  OcsQueryResponse,
  ParsedOption,
  QueryAttemptTrace,
  QueryLogItem,
  QueryStatus,
  QueryTransport,
  QuestionType,
  SearchTrace,
  VisionOptionMapping,
  VisionTranscriptionTrace,
  WebSearchResultItem
} from '@ocs-answer/shared';
import type { BankRepository } from '../db/repositories/bank-repo.js';
import type { LogRepository } from '../db/repositories/log-repo.js';
import type {
  ProviderInternalRecord,
  ProviderRepository
} from '../db/repositories/provider-repo.js';
import type { SettingsRepository } from '../db/repositories/settings-repo.js';
import type { EventBus } from '../events/bus.js';
import { getProviderAdapter } from '../providers/registry.js';
import type { ProviderQueryContext } from '../providers/types.js';
import { buildSearchQuery, WebSearchService } from '../search/web-search.js';
import { canonicalizeAnswerKey, inferModelFamily, tallyConsensusVotes } from './consensus.js';
import { formatProviderAnswer } from './formatter.js';
import { runMathSandbox, shouldTriggerMathSandbox } from './math-sandbox.js';
import {
  buildConsensusJudgePrompts,
  buildPrompts,
  buildTruncationRescuePrompts
} from './prompts.js';
import {
  CircuitBreakerRegistry,
  ConcurrencyLimiter,
  retryWithBackoff
} from './resilience.js';
import { sanitizeInput } from './sanitizer.js';
import {
  extractMeaningfulStemText,
  reverseMapAnswerPartsToOriginalTokens,
  runVisionTranscriptionWithFallback,
  selectVisionProviders
} from './vision.js';

export interface AnswerExecutionRequest {
  title: string;
  type?: string | null;
  options?: string | string[] | null;
  images?: unknown;
  suggestionTitle?: string | null;
  suggestionOptions?: string | string[] | null;
  sourceIp?: string;
  transport: QueryTransport;
  skipCache?: boolean;
  saveLog?: boolean;
  allowAutoCache?: boolean;
  forceConsensus?: boolean;
  forceWebSearch?: boolean;
  forceMathSandbox?: boolean;
  skipVisionTranscribe?: boolean;
}

export interface AnswerExecutionResult {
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
    imageCount: number;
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
  ocsResponse: OcsQueryResponse;
  logItem?: QueryLogItem;
}

interface ProviderSuccessBundle {
  provider: ProviderInternalRecord;
  answer: string;
  answerParts: string[];
  confidence: number;
  explanation: string;
  reasoning: string;
  modelUsed?: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  latencyMs: number;
  trace: QueryAttemptTrace;
}

export class AnsweringOrchestrator {
  readonly circuitBreakers = new CircuitBreakerRegistry();
  readonly limiter: ConcurrencyLimiter;
  private readonly inFlightQueries = new Map<string, Promise<AnswerExecutionResult>>();

  constructor(
    private readonly providers: ProviderRepository,
    private readonly bank: BankRepository,
    private readonly logs: LogRepository,
    private readonly settings: SettingsRepository,
    private readonly eventBus: EventBus,
    private readonly webSearch: WebSearchService = new WebSearchService()
  ) {
    this.limiter = new ConcurrencyLimiter(this.settings.get().maxConcurrency);
  }

  syncConcurrencyLimit(): void {
    this.limiter.setLimit(this.settings.get().maxConcurrency);
  }

  async answer(req: AnswerExecutionRequest): Promise<AnswerExecutionResult> {
    const startedAt = Date.now();
    const queryId = randomUUID();
    const currentSettings = this.settings.get();
    this.limiter.setLimit(currentSettings.maxConcurrency);

    const normalized = sanitizeInput({
      title: req.title,
      type: req.type,
      options: req.options,
      images: req.images,
      suggestionTitle: req.suggestionTitle,
      suggestionOptions: req.suggestionOptions
    });
    const publicNormalizedInput: AnswerExecutionResult['normalizedInput'] = {
      rawQuestion: normalized.rawQuestion,
      cleanQuestion: normalized.cleanQuestion,
      normalizedQuestion: normalized.normalizedQuestion,
      questionType: normalized.questionType,
      options: normalized.options,
      imageCount: normalized.images.length
    };
    const effectiveOptions =
      normalized.images.length > 0 && normalized.suggestionOptions.length > 0
        ? normalized.suggestionOptions
        : normalized.options;

    // Guard against empty question
    if (!normalized.cleanQuestion) {
      const totalLatencyMs = Date.now() - startedAt;
      const ocsResponse: OcsQueryResponse = {
        code: 0,
        success: false,
        question: '',
        answer: '',
        answers: [],
        msg: '题目内容为空',
        ai: false,
        cache: false,
        type: normalized.questionType,
        source: 'none',
        confidence: 0,
        latencyMs: totalLatencyMs
      };
      return {
        queryId,
        status: 'error',
        hitSource: 'none',
        totalLatencyMs,
        normalizedInput: publicNormalizedInput,
        cacheLookup: {
          checked: false,
          hit: false,
          matchType: 'none',
          similarity: 0,
          latencyMs: 0
        },
        visionTrace: null,
        mathTrace: null,
        providerAttempts: [],
        consensus: null,
        searchTrace: null,
        formattedResult: {
          answer: '',
          answerParts: [],
          confidence: 0,
          explanation: '',
          cachedToBank: false
        },
        ocsResponse
      };
    }

    // In-flight singleflight coalescing for concurrent identical requests (before any async yield)
    const canSingleflight =
      !req.skipCache &&
      !req.forceConsensus &&
      !req.forceWebSearch &&
      !req.forceMathSandbox &&
      !req.skipVisionTranscribe;
    const singleflightKey = canSingleflight
      ? `${normalized.normalizedQuestion}::${normalized.questionType}::${effectiveOptions.map((o) => o.raw).join('|')}::${normalized.imagesDigest}`
      : '';

    if (singleflightKey) {
      const existingInFlight = this.inFlightQueries.get(singleflightKey);
      if (existingInFlight) {
        const shared = await existingInFlight;
        const totalLatencyMs = Date.now() - startedAt;
        return {
          ...shared,
          queryId,
          totalLatencyMs,
          ocsResponse: {
            ...shared.ocsResponse,
            latencyMs: totalLatencyMs
          }
        };
      }
    }

    const attempts: QueryAttemptTrace[] = [];

    // Tier 1: Local Question Bank (exact + configurable fuzzy match) — synchronous check
    const cacheStart = Date.now();
    let cacheLookup: AnswerExecutionResult['cacheLookup'] = {
      checked: !req.skipCache,
      hit: false,
      matchType: 'none',
      similarity: 0,
      latencyMs: 0
    };

    if (!req.skipCache) {
      const allowFuzzy = currentSettings.fuzzyMatchEnabled && normalized.images.length === 0;
      const match = this.bank.findBestMatch(
        normalized.normalizedQuestion,
        normalized.questionType,
        allowFuzzy,
        currentSettings.fuzzyThreshold
      );
      const cacheLatency = Date.now() - cacheStart;

      if (match) {
        this.eventBus.emit({
          type: 'query:start',
          timestamp: new Date().toISOString(),
          payload: {
            queryId,
            question: normalized.cleanQuestion,
            questionType: normalized.questionType,
            transport: req.transport
          }
        });
        this.bank.recordHit(match.item.id);
        cacheLookup = {
          checked: true,
          hit: true,
          matchType: match.matchType,
          similarity: match.similarity,
          bankItemId: match.item.id,
          latencyMs: cacheLatency
        };

        const tier = match.matchType === 'exact' ? 'local_exact' : 'local_fuzzy';
        attempts.push({
          tier,
          providerName: match.matchType === 'exact' ? '本地题库（精确命中）' : '本地题库（模糊命中）',
          status: 'hit',
          latencyMs: cacheLatency,
          similarity: match.similarity,
          extractedAnswer: match.item.answer
        });

        const formatted = formatProviderAnswer({
          rawText: match.item.answer,
          preExtractedAnswer: match.item.answer,
          preConfidence: match.item.confidence,
          preExplanation: match.item.explanation,
          questionType: normalized.questionType,
          options: effectiveOptions,
          multiAnswerSeparator: currentSettings.multiAnswerSeparator
        });
        const finalAnswer = formatted.answer || match.item.answer;
        const finalParts =
          formatted.answerParts.length > 0 ? formatted.answerParts : match.item.answerParts;

        const totalLatencyMs = Date.now() - startedAt;
        const status: QueryStatus = match.matchType === 'exact' ? 'hit_exact' : 'hit_fuzzy';
        const hitSource: HitSource = tier;

        const ocsResponse: OcsQueryResponse = {
          code: 1,
          success: true,
          question: normalized.cleanQuestion,
          answer: String(finalAnswer),
          answers: finalParts,
          msg: 'ok',
          ai: false,
          cache: true,
          type: normalized.questionType,
          source: hitSource,
          provider: match.item.providerName || '本地题库',
          confidence: match.item.confidence,
          explanation: match.item.explanation || undefined,
          latencyMs: totalLatencyMs
        };

        const logItem =
          req.saveLog !== false
            ? this.persistAndEmitLog({
                queryId,
                normalized: publicNormalizedInput,
                req,
                status,
                hitSource,
                providerId: null,
                providerName: '本地题库',
                answer: finalAnswer,
                answerParts: finalParts,
                confidence: match.item.confidence,
                explanation: match.item.explanation,
                latencyMs: totalLatencyMs,
                promptTokens: 0,
                completionTokens: 0,
                totalTokens: 0,
                attempts,
                visionTrace: null,
                mathTrace: null,
                consensus: null,
                searchTrace: null,
                errorMessage: ''
              })
            : undefined;

        return {
          queryId,
          status,
          hitSource,
          totalLatencyMs,
          normalizedInput: publicNormalizedInput,
          cacheLookup,
          visionTrace: null,
          mathTrace: null,
          providerAttempts: [],
          consensus: null,
          searchTrace: null,
          formattedResult: {
            answer: finalAnswer,
            answerParts: finalParts,
            confidence: match.item.confidence,
            explanation: match.item.explanation,
            cachedToBank: false
          },
          ocsResponse,
          logItem
        };
      }

      cacheLookup = {
        checked: true,
        hit: false,
        matchType: 'none',
        similarity: 0,
        latencyMs: cacheLatency
      };
      attempts.push({
        tier: 'local_exact',
        providerName: '本地题库',
        status: 'miss',
        latencyMs: cacheLatency
      });
    }

    this.eventBus.emit({
      type: 'query:start',
      timestamp: new Date().toISOString(),
      payload: {
        queryId,
        question: normalized.cleanQuestion,
        questionType: normalized.questionType,
        transport: req.transport
      }
    });

    const executeTier2 = async (): Promise<AnswerExecutionResult> => {

    // Tier 2: 4-Layer Pipeline (Vision Transcription -> Math Sandbox -> Web Search -> Consensus / Priority / Race)
    const enabledProviders = this.providers.listInternal(true);
    const httpBanks = enabledProviders.filter((p) => p.kind === 'http-bank');
    const llmProviders = enabledProviders.filter((p) => p.kind !== 'http-bank');

    const breakerConfig = {
      failureThreshold: currentSettings.circuitBreakerThreshold,
      cooldownMs: currentSettings.circuitBreakerCooldownMs
    };
    const effectiveRoutingMode = req.forceConsensus ? 'consensus' : currentSettings.routingMode;

    let visionTrace: VisionTranscriptionTrace | null = null;
    let mathTrace: MathSandboxTrace | null = null;
    let solverQuestionText = normalized.suggestionTitle || normalized.cleanQuestion;
    let solverOptions: ParsedOption[] = effectiveOptions;
    let downstreamImages = normalized.images;
    let reverseOptionMap: VisionOptionMapping[] = [];

    const searchState: {
      trace: SearchTrace | null;
      results: WebSearchResultItem[];
    } = {
      trace: null,
      results: []
    };

    const runWebSearch = async (
      reason: SearchTrace['reason']
    ): Promise<WebSearchResultItem[]> => {
      // Pure-image / no-meaningful-text guard: skip cleanly without emitting "检索关键词为空"
      if (extractMeaningfulStemText(solverQuestionText).length < 4) {
        searchState.trace = {
          triggered: false,
          reason: 'skipped_no_text',
          engine: currentSettings.webSearchEngine,
          query: '',
          latencyMs: 0,
          results: []
        };
        searchState.results = [];
        return [];
      }

      const searchQuery = buildSearchQuery(solverQuestionText);
      const res = await this.webSearch.search({
        query: searchQuery,
        engine: currentSettings.webSearchEngine,
        apiKey: this.settings.getWebSearchApiKey(),
        baseUrl: currentSettings.webSearchBaseUrl,
        maxResults: currentSettings.webSearchMaxResults,
        timeoutMs: currentSettings.webSearchTimeoutMs
      });
      searchState.trace = {
        triggered: true,
        reason,
        engine: res.engine,
        query: res.query,
        latencyMs: res.latencyMs,
        results: res.results,
        error: res.error
      };
      searchState.results = res.results;
      return res.results;
    };

    const makeProviderCtx = (results: WebSearchResultItem[]): ProviderQueryContext => {
      const { systemPrompt, userPrompt } = buildPrompts({
        cleanQuestion: solverQuestionText,
        questionType: normalized.questionType,
        options: solverOptions,
        customPrompts: currentSettings.prompts,
        images: downstreamImages,
        suggestionTitle: downstreamImages.length > 0 ? normalized.suggestionTitle : '',
        suggestionOptions: downstreamImages.length > 0 ? normalized.suggestionOptions : [],
        searchResults: results.length > 0 ? results : undefined,
        mathTrace
      });
      return {
        rawQuestion: normalized.rawQuestion,
        cleanQuestion: solverQuestionText,
        normalizedQuestion: normalized.normalizedQuestion,
        questionType: normalized.questionType,
        options: solverOptions,
        images: downstreamImages,
        suggestionTitle: downstreamImages.length > 0 ? normalized.suggestionTitle : '',
        suggestionOptions: downstreamImages.length > 0 ? normalized.suggestionOptions : [],
        systemPrompt,
        userPrompt
      };
    };

    const providerAttempts: QueryAttemptTrace[] = [];
    let winner: ProviderSuccessBundle | null = null;
    let consensusTrace: ConsensusTrace | null = null;
    let lastErrorMessage = '';
    let aggregatePromptTokens = 0;
    let aggregateCompletionTokens = 0;
    let aggregateTotalTokens = 0;

    if (enabledProviders.length === 0) {
      lastErrorMessage = '未配置或未启用任何第三方 API / 题库接入源';
    } else {
      // Optional http-bank-first shortcut in consensus mode before running Vision/Math/Multi-LLM
      if (
        effectiveRoutingMode === 'consensus' &&
        currentSettings.httpBankFirst &&
        httpBanks.length > 0 &&
        !req.forceConsensus &&
        !req.forceMathSandbox
      ) {
        winner = await this.limiter.run(() =>
          this.executePriorityMode(
            httpBanks,
            makeProviderCtx([]),
            breakerConfig,
            currentSettings.defaultTimeoutMs,
            currentSettings.maxRetries,
            currentSettings.retryBaseDelayMs,
            currentSettings.multiAnswerSeparator,
            [],
            llmProviders,
            providerAttempts
          )
        );
      }

      if (!winner) {
        // Layer 1: Unified Vision Transcription (parallel race when auto, or explicit preferred + fallback)
        if (
          normalized.images.length > 0 &&
          currentSettings.visionTranscribeEnabled &&
          !req.skipVisionTranscribe &&
          llmProviders.length > 0
        ) {
          const healthyVisionProviders = selectVisionProviders(
            llmProviders,
            currentSettings.visionProviderId
          ).filter((p) => this.circuitBreakers.canExecute(p.id, breakerConfig));

          if (healthyVisionProviders.length > 0) {
            visionTrace = await this.limiter.run(() =>
              runVisionTranscriptionWithFallback({
                cleanQuestion: normalized.cleanQuestion,
                suggestionTitle: normalized.suggestionTitle,
                questionType: normalized.questionType,
                options: effectiveOptions,
                images: normalized.images,
                providers: healthyVisionProviders,
                preferredProviderId: currentSettings.visionProviderId,
                defaultTimeoutMs: currentSettings.defaultTimeoutMs
              })
            );

            if (
              visionTrace &&
              !visionTrace.error &&
              (visionTrace.stemText || visionTrace.optionMap.length > 0)
            ) {
              if (visionTrace.stemText) {
                solverQuestionText = visionTrace.stemText;
              }
              if (visionTrace.optionMap.length > 0) {
                reverseOptionMap = visionTrace.optionMap;
                solverOptions = visionTrace.optionMap.map((m) => ({
                  label: m.label,
                  text: m.transcribedText,
                  raw: `${m.label}. ${m.transcribedText}`
                }));
              }
              // Downstream solvers receive clean transcribed text+LaTeX without duplicate PNG uploads
              downstreamImages = [];
            }
          }
        }

        // Layer 2: Local Python + SymPy Symbolic Math Sandbox
        if (
          currentSettings.mathSandboxEnabled &&
          llmProviders.length > 0 &&
          shouldTriggerMathSandbox({
            questionText: solverQuestionText,
            options: solverOptions,
            visionTrace,
            forceMathSandbox: req.forceMathSandbox
          })
        ) {
          const healthyLlms = llmProviders.filter((p) =>
            this.circuitBreakers.canExecute(p.id, breakerConfig)
          );
          const mathPool = healthyLlms.length > 0 ? healthyLlms : llmProviders;
          const mathProvider =
            (currentSettings.mathProviderId
              ? mathPool.find((p) => p.id === currentSettings.mathProviderId)
              : undefined) ??
            // Prefer fast text-capable models (e.g. qwen-max / deepseek-chat) for concise SymPy codegen
            mathPool.find((p) => !p.supportsVision) ??
            mathPool[0]!;

          const cappedPrimaryTimeout = Math.min(
            mathProvider.timeoutMs || currentSettings.defaultTimeoutMs,
            10000
          );
          mathTrace = await this.limiter.run(() =>
            runMathSandbox({
              questionText: solverQuestionText,
              questionType: normalized.questionType,
              options: solverOptions,
              provider: mathProvider,
              pythonPath: currentSettings.mathPythonPath || 'python',
              timeoutMs: currentSettings.mathSandboxTimeoutMs,
              llmTimeoutMs: cappedPrimaryTimeout
            })
          );

          // Single fast fallback if preferred/pinned mathProvider failed codegen or timed out
          if (mathTrace?.error && mathPool.length > 1) {
            const remainingMathPool = mathPool.filter((p) => p.id !== mathProvider.id);
            const isLocalProxy = (p: ProviderInternalRecord): boolean =>
              /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?/i.test(p.baseUrl || '');
            const fallbackProvider =
              remainingMathPool.find(
                (p) => !isLocalProxy(p) && inferModelFamily(p.name, p.model) === 'deepseek'
              ) ??
              remainingMathPool.find((p) => !isLocalProxy(p)) ??
              remainingMathPool[0];

            if (fallbackProvider) {
              const cappedFallbackTimeout = Math.min(
                fallbackProvider.timeoutMs || currentSettings.defaultTimeoutMs,
                10000
              );
              const fallbackTrace = await this.limiter.run(() =>
                runMathSandbox({
                  questionText: solverQuestionText,
                  questionType: normalized.questionType,
                  options: solverOptions,
                  provider: fallbackProvider,
                  pythonPath: currentSettings.mathPythonPath || 'python',
                  timeoutMs: currentSettings.mathSandboxTimeoutMs,
                  llmTimeoutMs: cappedFallbackTimeout
                })
              );
              if (!fallbackTrace.error) {
                mathTrace = {
                  ...fallbackTrace,
                  latencyMs: (mathTrace.latencyMs || 0) + (fallbackTrace.latencyMs || 0)
                };
              }
            }
          }
        }

        const shouldSearchUpfront =
          Boolean(req.forceWebSearch) || currentSettings.webSearchMode === 'always';

        if (effectiveRoutingMode === 'consensus') {
          if (llmProviders.length > 0) {
            if (shouldSearchUpfront) {
              await runWebSearch(req.forceWebSearch ? 'manual' : 'always');
            }
            const providerCtx = makeProviderCtx(searchState.results);
            const minModels = Math.max(2, currentSettings.consensusMinModels);
            const participantProviders = llmProviders.slice(0, minModels);

            const consensusExec = await this.executeConsensusParticipants({
              participants: participantProviders,
              allLlmProviders: llmProviders,
              ctx: providerCtx,
              breakerConfig,
              defaultTimeoutMs: currentSettings.defaultTimeoutMs,
              maxRetries: currentSettings.maxRetries,
              retryBaseDelayMs: currentSettings.retryBaseDelayMs,
              multiAnswerSeparator: currentSettings.multiAnswerSeparator,
              reverseOptionMap,
              questionType: normalized.questionType,
              earlyExit: currentSettings.consensusEarlyExit,
              quorum: currentSettings.consensusQuorum,
              attemptsOut: providerAttempts
            });

            const successes = consensusExec.successes;

            if (successes.length === 0) {
              const backups = [
                ...llmProviders.slice(minModels),
                ...(!currentSettings.httpBankFirst || req.forceConsensus ? httpBanks : [])
              ];
              if (backups.length > 0) {
                winner = await this.limiter.run(() =>
                  this.executePriorityMode(
                    backups,
                    providerCtx,
                    breakerConfig,
                    currentSettings.defaultTimeoutMs,
                    currentSettings.maxRetries,
                    currentSettings.retryBaseDelayMs,
                    currentSettings.multiAnswerSeparator,
                    reverseOptionMap,
                    llmProviders,
                    providerAttempts
                  )
                );
              }
            } else if (successes.length === 1) {
              let sole = successes[0]!;
              if (
                !searchState.trace?.triggered &&
                currentSettings.webSearchMode === 'smart' &&
                sole.confidence < 0.85
              ) {
                const found = await runWebSearch('low_confidence');
                if (found.length > 0) {
                  const grounded = await this.limiter.run(() =>
                    this.invokeSingleProvider(
                      sole.provider,
                      makeProviderCtx(found),
                      breakerConfig,
                      currentSettings.defaultTimeoutMs,
                      currentSettings.maxRetries,
                      currentSettings.retryBaseDelayMs,
                      currentSettings.multiAnswerSeparator,
                      reverseOptionMap,
                      llmProviders
                    )
                  );
                  providerAttempts.push(grounded.trace);
                  if (grounded.success) {
                    sole = grounded.success;
                  }
                }
              }
              winner = sole;
              consensusTrace = {
                enabled: true,
                status: 'single_fallback',
                participants: 1,
                agreementRatio: 1,
                earlyExited: false,
                votes: [this.bundleToVote(sole, normalized.questionType)],
                finalAnswer: sole.answer
              };
            } else {
              const votes = successes.map((b) => this.bundleToVote(b, normalized.questionType));
              const tally = tallyConsensusVotes(votes);

              if (consensusExec.earlyExited || tally.isAgreed) {
                const repBundle =
                  successes.find(
                    (s) =>
                      s.provider.id === tally.leadingVote.providerId &&
                      s.answer === tally.leadingVote.answer
                  ) ?? successes[0]!;
                const maxWinConf = Math.max(...tally.winningGroup.map((v) => v.confidence));
                const boostedConfidence = Number(Math.max(0.95, maxWinConf).toFixed(3));
                winner = {
                  ...repBundle,
                  confidence: boostedConfidence
                };
                consensusTrace = {
                  enabled: true,
                  status: 'agreed',
                  participants: tally.participants,
                  agreementRatio: tally.agreementRatio,
                  earlyExited: consensusExec.earlyExited,
                  votes,
                  finalAnswer: winner.answer
                };
              } else {
                // Disagreement! Trigger smart web search BEFORE Judge Arbiter
                if (
                  !searchState.trace?.triggered &&
                  (currentSettings.webSearchMode === 'smart' ||
                    currentSettings.webSearchMode === 'always' ||
                    req.forceWebSearch)
                ) {
                  await runWebSearch('disagreement');
                }

                let resolvedByJudge = false;
                if (currentSettings.consensusJudgeMode === 'strongest') {
                  const judgeProvider =
                    (currentSettings.consensusJudgeProviderId
                      ? llmProviders.find((p) => p.id === currentSettings.consensusJudgeProviderId)
                      : undefined) ?? llmProviders[0]!;

                  const judgePrompts = buildConsensusJudgePrompts({
                    cleanQuestion: solverQuestionText,
                    questionType: normalized.questionType,
                    options: solverOptions,
                    votes,
                    searchResults: searchState.results.length > 0 ? searchState.results : undefined,
                    mathTrace
                  });

                  const judgeCtx: ProviderQueryContext = {
                    rawQuestion: normalized.rawQuestion,
                    cleanQuestion: solverQuestionText,
                    normalizedQuestion: normalized.normalizedQuestion,
                    questionType: normalized.questionType,
                    options: solverOptions,
                    images: downstreamImages,
                    suggestionTitle: downstreamImages.length > 0 ? normalized.suggestionTitle : '',
                    suggestionOptions:
                      downstreamImages.length > 0 ? normalized.suggestionOptions : [],
                    systemPrompt: judgePrompts.systemPrompt,
                    userPrompt: judgePrompts.userPrompt
                  };

                  const judgeRes = await this.limiter.run(() =>
                    this.invokeSingleProvider(
                      judgeProvider,
                      judgeCtx,
                      breakerConfig,
                      currentSettings.defaultTimeoutMs,
                      currentSettings.maxRetries,
                      currentSettings.retryBaseDelayMs,
                      currentSettings.multiAnswerSeparator,
                      reverseOptionMap,
                      llmProviders
                    )
                  );
                  providerAttempts.push({
                    ...judgeRes.trace,
                    providerName: `${judgeProvider.name}（仲裁裁判）`
                  });

                  if (judgeRes.success) {
                    resolvedByJudge = true;
                    winner = judgeRes.success;
                    consensusTrace = {
                      enabled: true,
                      status: 'resolved_by_judge',
                      participants: tally.participants,
                      agreementRatio: tally.agreementRatio,
                      earlyExited: false,
                      votes,
                      finalAnswer: judgeRes.success.answer,
                      judge: {
                        providerId: judgeProvider.id,
                        providerName: judgeProvider.name,
                        modelUsed: judgeRes.success.modelUsed,
                        answer: judgeRes.success.answer,
                        reasoning: judgeRes.success.reasoning || judgeRes.success.explanation,
                        confidence: judgeRes.success.confidence,
                        latencyMs: judgeRes.success.latencyMs,
                        usedSearchEvidence: searchState.results.length > 0
                      }
                    };
                  }
                }

                if (!resolvedByJudge) {
                  const fallbackBundle =
                    successes.find((s) => s.provider.id === tally.leadingVote.providerId) ??
                    successes[0]!;
                  winner = {
                    ...fallbackBundle,
                    confidence: Number(Math.min(fallbackBundle.confidence, 0.72).toFixed(3))
                  };
                  consensusTrace = {
                    enabled: true,
                    status: 'disagreed',
                    participants: tally.participants,
                    agreementRatio: tally.agreementRatio,
                    earlyExited: false,
                    votes,
                    finalAnswer: winner.answer
                  };
                }
              }
            }
          } else if (httpBanks.length > 0) {
            winner = await this.limiter.run(() =>
              this.executePriorityMode(
                httpBanks,
                makeProviderCtx([]),
                breakerConfig,
                currentSettings.defaultTimeoutMs,
                currentSettings.maxRetries,
                currentSettings.retryBaseDelayMs,
                currentSettings.multiAnswerSeparator,
                reverseOptionMap,
                llmProviders,
                providerAttempts
              )
            );
          }
        } else {
          // Priority or Race mode
          if (shouldSearchUpfront) {
            await runWebSearch(req.forceWebSearch ? 'manual' : 'always');
          }
          const providerCtx = makeProviderCtx(searchState.results);

          await this.limiter.run(async () => {
            if (effectiveRoutingMode === 'race' && enabledProviders.length > 1) {
              winner = await this.executeRaceMode(
                enabledProviders,
                providerCtx,
                breakerConfig,
                currentSettings.defaultTimeoutMs,
                currentSettings.maxRetries,
                currentSettings.retryBaseDelayMs,
                currentSettings.multiAnswerSeparator,
                reverseOptionMap,
                llmProviders,
                providerAttempts
              );
            } else {
              winner = await this.executePriorityMode(
                enabledProviders,
                providerCtx,
                breakerConfig,
                currentSettings.defaultTimeoutMs,
                currentSettings.maxRetries,
                currentSettings.retryBaseDelayMs,
                currentSettings.multiAnswerSeparator,
                reverseOptionMap,
                llmProviders,
                providerAttempts
              );
            }
          });

          // Smart Web Search fallback on low confidence (< 0.85) in priority/race mode
          if (
            winner !== null &&
            (winner as ProviderSuccessBundle).provider.kind !== 'http-bank' &&
            (winner as ProviderSuccessBundle).confidence < 0.85 &&
            !searchState.trace?.triggered &&
            currentSettings.webSearchMode === 'smart'
          ) {
            const initialWinner = winner as ProviderSuccessBundle;
            const found = await runWebSearch('low_confidence');
            if (found.length > 0) {
              const grounded = await this.limiter.run(() =>
                this.invokeSingleProvider(
                  initialWinner.provider,
                  makeProviderCtx(found),
                  breakerConfig,
                  currentSettings.defaultTimeoutMs,
                  currentSettings.maxRetries,
                  currentSettings.retryBaseDelayMs,
                  currentSettings.multiAnswerSeparator,
                  reverseOptionMap,
                  llmProviders
                )
              );
              providerAttempts.push({
                ...grounded.trace,
                providerName: `${initialWinner.provider.name}（联网复核）`
              });
              if (grounded.success) {
                winner = grounded.success;
              }
            }
          }
        }
      }
    }

    attempts.push(...providerAttempts);
    for (const att of providerAttempts) {
      aggregatePromptTokens += att.promptTokens ?? 0;
      aggregateCompletionTokens += att.completionTokens ?? 0;
      aggregateTotalTokens += att.totalTokens ?? 0;
    }

    if (winner) {
      const w = winner as ProviderSuccessBundle;
      let cachedToBank = false;
      const consensusCacheAllowed =
        !consensusTrace ||
        !currentSettings.autoCacheOnlyOnConsensus ||
        consensusTrace.status === 'agreed';

      const shouldAutoCache =
        (req.allowAutoCache ?? true) &&
        currentSettings.autoCacheEnabled &&
        consensusCacheAllowed &&
        w.confidence >= currentSettings.autoCacheMinConfidence &&
        w.answer.trim().length > 0;

      if (shouldAutoCache) {
        const cacheRes = this.bank.upsertAutoCache({
          question: normalized.cleanQuestion,
          normalizedQuestion: normalized.normalizedQuestion,
          type: normalized.questionType,
          options: effectiveOptions.map((o) => o.text),
          answer: w.answer,
          answerParts: w.answerParts,
          explanation: w.explanation,
          providerName: w.provider.name,
          confidence: w.confidence
        });
        cachedToBank = cacheRes.cached;
        if (cachedToBank) {
          this.eventBus.emit({
            type: 'bank:updated',
            timestamp: new Date().toISOString(),
            payload: { action: 'created', count: 1 }
          });
        }
      }

      const totalLatencyMs = Date.now() - startedAt;
      const isAiProvider = w.provider.kind !== 'http-bank';
      const ocsResponse: OcsQueryResponse = {
        code: 1,
        success: true,
        question: normalized.cleanQuestion,
        answer: String(w.answer),
        answers: w.answerParts,
        msg: 'ok',
        ai: isAiProvider,
        cache: false,
        type: normalized.questionType,
        source: 'provider',
        provider: w.provider.name,
        confidence: w.confidence,
        explanation: w.explanation || undefined,
        latencyMs: totalLatencyMs
      };

      const logItem =
        req.saveLog !== false
          ? this.persistAndEmitLog({
              queryId,
              normalized: publicNormalizedInput,
              req,
              status: 'provider_success',
              hitSource: 'provider',
              providerId: w.provider.id,
              providerName: w.provider.name,
              answer: w.answer,
              answerParts: w.answerParts,
              confidence: w.confidence,
              explanation: w.explanation,
              latencyMs: totalLatencyMs,
              promptTokens: aggregatePromptTokens || w.promptTokens,
              completionTokens: aggregateCompletionTokens || w.completionTokens,
              totalTokens: aggregateTotalTokens || w.totalTokens,
              attempts,
              visionTrace,
              mathTrace,
              consensus: consensusTrace,
              searchTrace: searchState.trace,
              errorMessage: ''
            })
          : undefined;

      return {
        queryId,
        status: 'provider_success',
        hitSource: 'provider',
        totalLatencyMs,
        normalizedInput: publicNormalizedInput,
        cacheLookup,
        visionTrace,
        mathTrace,
        providerAttempts,
        consensus: consensusTrace,
        searchTrace: searchState.trace,
        formattedResult: {
          answer: w.answer,
          answerParts: w.answerParts,
          confidence: w.confidence,
          explanation: w.explanation,
          reasoning: w.reasoning || undefined,
          cachedToBank
        },
        ocsResponse,
        logItem
      };
    }

    // No provider succeeded
    const anyError = providerAttempts.find((a) => a.status === 'error')?.error;
    const finalErr = lastErrorMessage || anyError || '所有接入源均未返回有效答案';
    const status: QueryStatus = anyError ? 'error' : 'not_found';
    const totalLatencyMs = Date.now() - startedAt;

    const ocsResponse: OcsQueryResponse = {
      code: 0,
      success: false,
      question: normalized.cleanQuestion,
      answer: '',
      answers: [],
      msg: finalErr,
      ai: false,
      cache: false,
      type: normalized.questionType,
      source: 'none',
      confidence: 0,
      latencyMs: totalLatencyMs
    };

    const logItem =
      req.saveLog !== false
        ? this.persistAndEmitLog({
            queryId,
            normalized: publicNormalizedInput,
            req,
            status,
            hitSource: 'none',
            providerId: null,
            providerName: null,
            answer: '',
            answerParts: [],
            confidence: 0,
            explanation: '',
            latencyMs: totalLatencyMs,
            promptTokens: aggregatePromptTokens,
            completionTokens: aggregateCompletionTokens,
            totalTokens: aggregateTotalTokens,
            attempts,
            visionTrace,
            mathTrace,
            consensus: consensusTrace,
            searchTrace: searchState.trace,
            errorMessage: finalErr
          })
        : undefined;

      return {
        queryId,
        status,
        hitSource: 'none',
        totalLatencyMs,
        normalizedInput: publicNormalizedInput,
        cacheLookup,
        visionTrace,
        mathTrace,
        providerAttempts,
        consensus: consensusTrace,
        searchTrace: searchState.trace,
        formattedResult: {
          answer: '',
          answerParts: [],
          confidence: 0,
          explanation: '',
          cachedToBank: false
        },
        ocsResponse,
        logItem
      };
    };

    if (!singleflightKey) {
      return executeTier2();
    }

    const workPromise = executeTier2();
    this.inFlightQueries.set(singleflightKey, workPromise);
    try {
      return await workPromise;
    } finally {
      if (this.inFlightQueries.get(singleflightKey) === workPromise) {
        this.inFlightQueries.delete(singleflightKey);
      }
    }
  }

  private bundleToVote(bundle: ProviderSuccessBundle, questionType: QuestionType): ConsensusVote {
    return {
      providerId: bundle.provider.id,
      providerName: bundle.provider.name,
      modelUsed: bundle.modelUsed,
      answer: bundle.answer,
      answerParts: bundle.answerParts,
      canonicalKey: canonicalizeAnswerKey(bundle.answerParts, questionType),
      confidence: bundle.confidence,
      reasoning: bundle.reasoning || undefined,
      explanation: bundle.explanation || undefined,
      latencyMs: bundle.latencyMs
    };
  }

  /**
   * Executes consensus participants in parallel with optional early-exit quorum:
   * as soon as `quorumTarget` providers agree on the same canonical answer,
   * remaining slower requests are immediately aborted.
   */
  private async executeConsensusParticipants(input: {
    participants: ProviderInternalRecord[];
    allLlmProviders: ProviderInternalRecord[];
    ctx: ProviderQueryContext;
    breakerConfig: { failureThreshold: number; cooldownMs: number };
    defaultTimeoutMs: number;
    maxRetries: number;
    retryBaseDelayMs: number;
    multiAnswerSeparator: string;
    reverseOptionMap: VisionOptionMapping[];
    questionType: QuestionType;
    earlyExit: boolean;
    quorum: number;
    attemptsOut: QueryAttemptTrace[];
  }): Promise<{ successes: ProviderSuccessBundle[]; earlyExited: boolean }> {
    const quorumTarget = Math.min(Math.max(2, input.quorum), input.participants.length);
    const canEarlyExit = input.earlyExit && input.participants.length > quorumTarget;

    if (!canEarlyExit) {
      const settled = await Promise.all(
        input.participants.map((provider) =>
          this.limiter.run(() =>
            this.invokeSingleProvider(
              provider,
              input.ctx,
              input.breakerConfig,
              input.defaultTimeoutMs,
              input.maxRetries,
              input.retryBaseDelayMs,
              input.multiAnswerSeparator,
              input.reverseOptionMap,
              input.allLlmProviders
            )
          )
        )
      );
      const successes: ProviderSuccessBundle[] = [];
      for (const item of settled) {
        input.attemptsOut.push(item.trace);
        if (item.success) successes.push(item.success);
      }
      return { successes, earlyExited: false };
    }

    // Incremental quorum race with AbortController cancelling slower stragglers.
    // When participants span >= 2 distinct model families, require agreeing early-exit votes
    // from at least 2 distinct families while any provider from another family is still in flight
    // (prevents same-family echo chambers like two deepseek-* providers agreeing alone).
    const quorumAbort = new AbortController();
    const successes: ProviderSuccessBundle[] = [];
    const voteCounts = new Map<string, number>();
    const voteFamilies = new Map<string, Set<string>>();
    const participantFamilies = new Map<string, string>();
    const inFlightByFamily = new Map<string, number>();

    for (const p of input.participants) {
      const fam = inferModelFamily(p.name, p.model);
      participantFamilies.set(p.id, fam);
      inFlightByFamily.set(fam, (inFlightByFamily.get(fam) ?? 0) + 1);
    }
    const requireCrossFamily = inFlightByFamily.size >= 2;

    const isEarlyExitReady = (): boolean => {
      for (const [key, count] of voteCounts.entries()) {
        if (count < quorumTarget) continue;
        const families = voteFamilies.get(key)!;
        if (!requireCrossFamily || families.size >= 2) {
          return true;
        }
        // Only 1 family agreed so far: wait while any provider from another family is still in flight
        let otherFamilyInFlight = false;
        for (const [inFlightFam, inFlightCount] of inFlightByFamily.entries()) {
          if (inFlightCount > 0 && !families.has(inFlightFam)) {
            otherFamilyInFlight = true;
            break;
          }
        }
        if (!otherFamilyInFlight) {
          return true;
        }
      }
      return false;
    };

    return new Promise<{ successes: ProviderSuccessBundle[]; earlyExited: boolean }>((resolve) => {
      let settled = false;
      let remaining = input.participants.length;

      for (const provider of input.participants) {
        this.limiter
          .run(() =>
            this.invokeSingleProvider(
              provider,
              input.ctx,
              input.breakerConfig,
              input.defaultTimeoutMs,
              input.maxRetries,
              input.retryBaseDelayMs,
              input.multiAnswerSeparator,
              input.reverseOptionMap,
              input.allLlmProviders,
              quorumAbort.signal
            )
          )
          .then((res) => {
            remaining -= 1;
            const fam = participantFamilies.get(provider.id) ?? 'unknown';
            const nextInFlight = (inFlightByFamily.get(fam) ?? 1) - 1;
            if (nextInFlight <= 0) {
              inFlightByFamily.delete(fam);
            } else {
              inFlightByFamily.set(fam, nextInFlight);
            }

            if (!settled) {
              input.attemptsOut.push(res.trace);
              if (res.success) {
                successes.push(res.success);
                const key = canonicalizeAnswerKey(res.success.answerParts, input.questionType);
                const nextCount = (voteCounts.get(key) ?? 0) + 1;
                voteCounts.set(key, nextCount);
                const famSet = voteFamilies.get(key) ?? new Set<string>();
                famSet.add(fam);
                voteFamilies.set(key, famSet);
              }
              if (isEarlyExitReady()) {
                settled = true;
                quorumAbort.abort(new Error('Early-exit quorum reached'));
                resolve({ successes: [...successes], earlyExited: remaining > 0 });
                return;
              }
              if (remaining <= 0) {
                settled = true;
                resolve({ successes: [...successes], earlyExited: false });
              }
            }
          });
      }
    });
  }

  private async invokeSingleProvider(
    provider: ProviderInternalRecord,
    ctx: ProviderQueryContext,
    breakerConfig: { failureThreshold: number; cooldownMs: number },
    defaultTimeoutMs: number,
    maxRetries: number,
    retryBaseDelayMs: number,
    multiAnswerSeparator: string,
    reverseOptionMap: VisionOptionMapping[],
    allLlmProviders: ProviderInternalRecord[],
    parentSignal?: AbortSignal
  ): Promise<{ success?: ProviderSuccessBundle; trace: QueryAttemptTrace }> {
    if (!this.circuitBreakers.canExecute(provider.id, breakerConfig)) {
      return {
        trace: {
          tier: 'provider',
          providerId: provider.id,
          providerName: provider.name,
          providerKind: provider.kind,
          status: 'skipped_circuit_open',
          latencyMs: 0,
          error: '熔断器开启中，等待冷却窗口恢复'
        }
      };
    }

    const started = Date.now();
    const adapter = getProviderAdapter(provider.kind);
    const timeoutMs = provider.timeoutMs || defaultTimeoutMs;
    const formatOptions =
      ctx.images.length > 0 && ctx.suggestionOptions.length > 0
        ? ctx.suggestionOptions
        : ctx.options;

    try {
      const rawRes = await retryWithBackoff(
        (_attempt, signal) => adapter.query(ctx, provider, signal),
        {
          maxRetries,
          baseDelayMs: retryBaseDelayMs,
          timeoutMs,
          parentSignal
        }
      );

      // Clean skip (e.g. non-vision model on pure-image question): do NOT penalize circuit breaker
      if (rawRes.skippedReason) {
        return {
          trace: {
            tier: 'provider',
            providerId: provider.id,
            providerName: provider.name,
            providerKind: provider.kind,
            status: 'miss',
            latencyMs: Date.now() - started,
            httpStatus: rawRes.httpStatus,
            modelUsed: rawRes.modelUsed,
            error: rawRes.skippedReason
          }
        };
      }

      let formatted = formatProviderAnswer({
        rawText: rawRes.rawText,
        preExtractedAnswer: rawRes.extractedAnswer,
        preConfidence: rawRes.confidence,
        preExplanation: rawRes.explanation,
        preReasoning: rawRes.reasoningContent,
        questionType: ctx.questionType,
        options: formatOptions,
        multiAnswerSeparator
      });

      // Layer 3: Truncation Rescue pass when finish_reason === 'length' left answer missing/unparsed
      let rescued = false;
      const partialDerivation = [rawRes.reasoningContent, rawRes.rawText]
        .filter(Boolean)
        .join('\n')
        .trim();
      const needsRescue =
        provider.kind !== 'http-bank' &&
        rawRes.finishReason === 'length' &&
        (!formatted.answer || (!formatted.parsedFromJson && !rawRes.rawText.trim())) &&
        partialDerivation.length >= 40 &&
        !parentSignal?.aborted;

      if (needsRescue) {
        const rescueProvider =
          allLlmProviders.find((p) => p.id !== provider.id && this.circuitBreakers.canExecute(p.id, breakerConfig)) ??
          provider;
        const rescuePrompts = buildTruncationRescuePrompts({
          questionText: ctx.cleanQuestion,
          questionType: ctx.questionType,
          options: formatOptions,
          partialDerivation
        });
        const rescueController = new AbortController();
        const rescueTimer = setTimeout(() => rescueController.abort(), Math.min(timeoutMs, 8000));
        try {
          const rescueRaw = await getProviderAdapter(rescueProvider.kind).query(
            {
              ...ctx,
              images: [],
              systemPrompt: rescuePrompts.systemPrompt,
              userPrompt: rescuePrompts.userPrompt
            },
            {
              ...rescueProvider,
              maxTokens: 256,
              temperature: 0,
              reasoningEffort: 'low'
            },
            rescueController.signal
          );
          const rescuedFormatted = formatProviderAnswer({
            rawText: rescueRaw.rawText,
            preReasoning: partialDerivation.slice(0, 600),
            questionType: ctx.questionType,
            options: formatOptions,
            multiAnswerSeparator
          });
          if (rescuedFormatted.answer) {
            formatted = rescuedFormatted;
            rescued = true;
          }
        } catch {
          // Keep original formatted result if rescue fails
        } finally {
          clearTimeout(rescueTimer);
        }
      }

      // Layer 1 Deterministic Server-Side [图片N] Reverse Mapping
      if (reverseOptionMap.length > 0 && formatted.answerParts.length > 0) {
        const mapped = reverseMapAnswerPartsToOriginalTokens(
          formatted.answerParts,
          reverseOptionMap,
          ctx.questionType,
          multiAnswerSeparator
        );
        formatted = {
          ...formatted,
          answer: mapped.answer,
          answerParts: mapped.answerParts
        };
      }

      const latencyMs = Date.now() - started;
      this.circuitBreakers.recordSuccess(provider.id);

      const trace: QueryAttemptTrace = {
        tier: 'provider',
        providerId: provider.id,
        providerName: provider.name,
        providerKind: provider.kind,
        status: formatted.answer ? 'success' : 'miss',
        latencyMs,
        httpStatus: rawRes.httpStatus,
        modelUsed: rawRes.modelUsed,
        promptTokens: rawRes.usage?.promptTokens ?? 0,
        completionTokens: rawRes.usage?.completionTokens ?? 0,
        totalTokens: rawRes.usage?.totalTokens ?? 0,
        rawResponsePreview: (rawRes.rawText || rawRes.reasoningContent || '').slice(0, 320),
        extractedAnswer: formatted.answer || undefined,
        reasoning: formatted.reasoning || undefined,
        finishReason: rawRes.finishReason,
        ...(rescued ? { rescued: true } : {})
      };

      if (!formatted.answer) {
        return { trace };
      }

      return {
        trace,
        success: {
          provider,
          answer: formatted.answer,
          answerParts: formatted.answerParts,
          confidence: formatted.confidence,
          explanation: formatted.explanation,
          reasoning: formatted.reasoning,
          modelUsed: rawRes.modelUsed,
          promptTokens: rawRes.usage?.promptTokens ?? 0,
          completionTokens: rawRes.usage?.completionTokens ?? 0,
          totalTokens: rawRes.usage?.totalTokens ?? 0,
          latencyMs,
          trace
        }
      };
    } catch (err) {
      const latencyMs = Date.now() - started;
      const errMsg = err instanceof Error ? err.message : String(err);
      // Do not penalize circuit breaker when cancelled because another racer/quorum won
      if (!parentSignal?.aborted) {
        this.circuitBreakers.recordFailure(provider.id, errMsg, breakerConfig);
      }
      return {
        trace: {
          tier: 'provider',
          providerId: provider.id,
          providerName: provider.name,
          providerKind: provider.kind,
          status: 'error',
          latencyMs,
          error: errMsg
        }
      };
    }
  }

  private async executePriorityMode(
    providers: ProviderInternalRecord[],
    ctx: ProviderQueryContext,
    breakerConfig: { failureThreshold: number; cooldownMs: number },
    defaultTimeoutMs: number,
    maxRetries: number,
    retryBaseDelayMs: number,
    multiAnswerSeparator: string,
    reverseOptionMap: VisionOptionMapping[],
    allLlmProviders: ProviderInternalRecord[],
    attemptsOut: QueryAttemptTrace[]
  ): Promise<ProviderSuccessBundle | null> {
    for (const provider of providers) {
      const result = await this.invokeSingleProvider(
        provider,
        ctx,
        breakerConfig,
        defaultTimeoutMs,
        maxRetries,
        retryBaseDelayMs,
        multiAnswerSeparator,
        reverseOptionMap,
        allLlmProviders
      );
      attemptsOut.push(result.trace);
      if (result.success) {
        return result.success;
      }
    }
    return null;
  }

  private async executeRaceMode(
    providers: ProviderInternalRecord[],
    ctx: ProviderQueryContext,
    breakerConfig: { failureThreshold: number; cooldownMs: number },
    defaultTimeoutMs: number,
    maxRetries: number,
    retryBaseDelayMs: number,
    multiAnswerSeparator: string,
    reverseOptionMap: VisionOptionMapping[],
    allLlmProviders: ProviderInternalRecord[],
    attemptsOut: QueryAttemptTrace[]
  ): Promise<ProviderSuccessBundle | null> {
    const raceController = new AbortController();

    return new Promise<ProviderSuccessBundle | null>((resolve) => {
      let settled = false;
      let remaining = providers.length;

      for (const provider of providers) {
        this.invokeSingleProvider(
          provider,
          ctx,
          breakerConfig,
          defaultTimeoutMs,
          maxRetries,
          retryBaseDelayMs,
          multiAnswerSeparator,
          reverseOptionMap,
          allLlmProviders,
          raceController.signal
        ).then((res) => {
          attemptsOut.push(res.trace);
          remaining -= 1;

          if (!settled && res.success) {
            settled = true;
            raceController.abort();
            resolve(res.success);
            return;
          }
          if (!settled && remaining <= 0) {
            settled = true;
            resolve(null);
          }
        });
      }
    });
  }

  private persistAndEmitLog(input: {
    queryId: string;
    normalized: AnswerExecutionResult['normalizedInput'];
    req: AnswerExecutionRequest;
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
    visionTrace: VisionTranscriptionTrace | null;
    mathTrace: MathSandboxTrace | null;
    consensus: ConsensusTrace | null;
    searchTrace: SearchTrace | null;
    errorMessage: string;
  }): QueryLogItem {
    const logItem = this.logs.insert({
      id: input.queryId,
      rawQuestion: input.normalized.cleanQuestion || input.normalized.rawQuestion,
      normalizedQuestion: input.normalized.normalizedQuestion,
      questionType: input.normalized.questionType,
      options: input.normalized.options.map((o) => o.text),
      sourceIp: input.req.sourceIp ?? '127.0.0.1',
      transport: input.req.transport,
      status: input.status,
      hitSource: input.hitSource,
      providerId: input.providerId,
      providerName: input.providerName,
      answer: input.answer,
      answerParts: input.answerParts,
      confidence: input.confidence,
      explanation: input.explanation,
      latencyMs: input.latencyMs,
      promptTokens: input.promptTokens,
      completionTokens: input.completionTokens,
      totalTokens: input.totalTokens,
      attempts: input.attempts,
      visionTrace: input.visionTrace,
      mathTrace: input.mathTrace,
      consensus: input.consensus,
      searchTrace: input.searchTrace,
      errorMessage: input.errorMessage
    });

    this.eventBus.emit({
      type: 'query:complete',
      timestamp: new Date().toISOString(),
      payload: logItem
    });

    return logItem;
  }
}
