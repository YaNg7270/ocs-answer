import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  AppSettings,
  BankReanswerResult,
  OcsQueryResponse,
  PlaygroundTraceResult,
  ProviderDto,
  ProviderModelsResult,
  ProviderTestResult,
  QueryLogItem,
  WebSearchTestResult
} from '@ocs-answer/shared';
import { createApp, type AppInstance } from '../src/app.js';

interface MultiModelMockState {
  modelAMode: 'agree_false' | 'disagree_true' | 'low_conf_then_grounded';
  modelBCalls: number;
  modelACalls: number;
  judgeCalls: number;
  sawEnableSearch: boolean;
  sawGeminiGoogleSearch: boolean;
  sawSearchEvidenceInJudge: boolean;
  sawSearchEvidenceInGrounded: boolean;
  rejectTemperatureOnce: boolean;
  searchCalls: number;
  lastBochaAuth: string;
}

function startMultiModelMockServer(state: MultiModelMockState): Promise<{ server: Server; baseUrl: string }> {
  return new Promise((resolve) => {
    const server = createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const rawBody = Buffer.concat(chunks).toString('utf8');

      // OpenAI /models discovery
      if (req.method === 'GET' && url.pathname.endsWith('/models')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            data: [
              { id: 'qwen-plus-latest' },
              { id: 'deepseek-r1' },
              { id: 'qwen-vl-max' }
            ]
          })
        );
        return;
      }

      // Gemini endpoint (verify google_search tool)
      if (url.pathname.includes(':generateContent')) {
        const body = rawBody ? (JSON.parse(rawBody) as { tools?: Array<Record<string, unknown>> }) : {};
        if (body.tools?.some((t) => 'google_search' in t)) {
          state.sawGeminiGoogleSearch = true;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            modelVersion: 'gemini-2.5-flash-live',
            candidates: [
              {
                content: {
                  parts: [
                    { text: '核查：蒸馏装液量不超过2/3', thought: true },
                    { text: '{"reasoning":"装液量不超过2/3","answers":["错"],"confidence":0.95}' }
                  ]
                }
              }
            ]
          })
        );
        return;
      }

      // OpenAI-compatible Model A (also acts as strongest Judge Arbiter)
      if (url.pathname === '/model-a/v1/chat/completions') {
        const body = rawBody
          ? (JSON.parse(rawBody) as {
              model?: string;
              temperature?: number;
              enable_search?: boolean;
              messages?: Array<{ role: string; content: string }>;
            })
          : {};

        if (body.enable_search === true) {
          state.sawEnableSearch = true;
        }
        if (state.rejectTemperatureOnce && body.temperature !== undefined) {
          state.rejectTemperatureOnce = false;
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'Unsupported parameter: temperature' } }));
          return;
        }

        const sys = body.messages?.[0]?.content ?? '';
        const usr = body.messages?.[1]?.content ?? '';

        // Judge Arbiter call
        if (sys.includes('仲裁专家')) {
          state.judgeCalls += 1;
          if (usr.includes('[联网检索参考资料]') && usr.includes('2/3')) {
            state.sawSearchEvidenceInJudge = true;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              model: 'qwen-max-judge-actual',
              choices: [
                {
                  message: {
                    reasoning_content: '综合检索资料与教材规范，普通蒸馏装液量不得超过容积的2/3，4/5错误。',
                    content: JSON.stringify({
                      reasoning: '权威实验规范明确规定蒸馏烧瓶加液量不超过2/3而非4/5。',
                      answers: ['错'],
                      confidence: 0.96,
                      explanation: '装液量应不超过烧瓶容积的2/3'
                    })
                  }
                }
              ],
              usage: { prompt_tokens: 90, completion_tokens: 45, total_tokens: 135 }
            })
          );
          return;
        }

        state.modelACalls += 1;

        if (usr.includes('1 + 1')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              model: 'dashscope-qwen3-actual',
              choices: [{ message: { content: '{"reasoning":"1+1=2","answers":["2"],"confidence":1}' } }]
            })
          );
          return;
        }

        if (state.modelAMode === 'low_conf_then_grounded') {
          if (usr.includes('[联网检索参考资料]')) {
            state.sawSearchEvidenceInGrounded = true;
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                model: 'dashscope-qwen3-actual',
                choices: [
                  {
                    message: {
                      content: JSON.stringify({
                        reasoning: '检索确认标准阈值为2/3，故4/5错误。',
                        answers: ['错'],
                        confidence: 0.95,
                        explanation: '联网检索核实应为2/3'
                      })
                    }
                  }
                ]
              })
            );
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              model: 'dashscope-qwen3-actual',
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      reasoning: '不确定是2/3还是4/5',
                      answers: ['对'],
                      confidence: 0.62,
                      explanation: '置信度较低'
                    })
                  }
                }
              ]
            })
          );
          return;
        }

        const ans = state.modelAMode === 'disagree_true' ? '对' : '错';
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            model: 'dashscope-qwen3-actual',
            choices: [
              {
                message: {
                  reasoning_content: `Model A reasoning -> ${ans}`,
                  content: JSON.stringify({
                    reasoning: `模型A独立核验结论为${ans}`,
                    answers: [ans],
                    confidence: 0.88,
                    explanation: `模型A判定${ans}`
                  })
                }
              }
            ],
            usage: { prompt_tokens: 50, completion_tokens: 25, total_tokens: 75 }
          })
        );
        return;
      }

      // OpenAI-compatible Model B (always accurately returns 错误 / 错)
      if (url.pathname === '/model-b/v1/chat/completions') {
        state.modelBCalls += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            model: 'deepseek-chat-actual',
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    reasoning: '化学实验规范规定普通蒸馏装液量应在烧瓶容积的1/3到2/3之间，不得超过2/3。',
                    answers: ['错误'],
                    confidence: 0.94,
                    explanation: '装液量不能超过2/3'
                  })
                }
              }
            ],
            usage: { prompt_tokens: 52, completion_tokens: 28, total_tokens: 80 }
          })
        );
        return;
      }

      res.writeHead(404);
      res.end('Not found');
    });

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

describe('Multi-Model Consensus, Web Search Grounding, Re-Answer & v2 Migration', () => {
  let tempDir: string;
  let dbPath: string;
  let appInstance: AppInstance;
  let httpServer: ReturnType<typeof serve>;
  let serverUrl: string;
  let mockUpstream: { server: Server; baseUrl: string };
  let providerAId: string;
  let providerBId: string;
  let geminiId: string;

  const state: MultiModelMockState = {
    modelAMode: 'agree_false',
    modelBCalls: 0,
    modelACalls: 0,
    judgeCalls: 0,
    sawEnableSearch: false,
    sawGeminiGoogleSearch: false,
    sawSearchEvidenceInJudge: false,
    sawSearchEvidenceInGrounded: false,
    rejectTemperatureOnce: true,
    searchCalls: 0,
    lastBochaAuth: ''
  };

  const mockSearchFetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    state.searchCalls += 1;

    if (url.includes('bochaai.com')) {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      state.lastBochaAuth = headers.Authorization ?? '';
      return new Response(
        JSON.stringify({
          data: {
            webPages: {
              value: [
                {
                  name: '有机化学实验教材：普通蒸馏',
                  url: 'https://chem-textbook.cn/distillation',
                  summary: '普通蒸馏时，圆底蒸馏烧瓶中装入液体的体积一般不超过容积的2/3，且不少于1/3。',
                  siteName: '有机化学教材'
                }
              ]
            }
          }
        }),
        { status: 200 }
      );
    }

    if (url.includes('cn.bing.com')) {
      return new Response(
        '<li class="b_algo"><h2><a href="https://edu.cn/chem">蒸馏烧瓶装液量标准</a></h2><p>普通蒸馏装液量不应超过烧瓶容积的2/3（并非4/5）。</p></li>',
        { status: 200 }
      );
    }
    if (url.includes('zh.wikipedia.org')) {
      return new Response(
        JSON.stringify({
          query: { search: [{ title: '蒸馏', snippet: '蒸馏烧瓶中液体体积不超过容积的三分之二' }] }
        }),
        { status: 200 }
      );
    }
    return new Response('', { status: 404 });
  };

  beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'ocs-consensus-e2e-'));
    dbPath = join(tempDir, 'legacy-v1.db');

    // Seed a real v1 database (WITHOUT consensus_json / search_trace_json) to verify zero-loss v2 migration!
    const seedDb = new DatabaseSync(dbPath);
    seedDb.exec(`
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL);
      INSERT INTO schema_migrations VALUES (1, 'init_core_tables', '2026-01-01T00:00:00.000Z');
      CREATE TABLE providers (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
        priority INTEGER NOT NULL DEFAULT 100, base_url TEXT NOT NULL DEFAULT '', api_key_enc TEXT NOT NULL DEFAULT '',
        model TEXT NOT NULL DEFAULT '', temperature REAL NOT NULL DEFAULT 0.1, max_tokens INTEGER NOT NULL DEFAULT 512,
        timeout_ms INTEGER NOT NULL DEFAULT 15000, headers_json TEXT NOT NULL DEFAULT '{}', extra_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE question_bank (
        id TEXT PRIMARY KEY, question TEXT NOT NULL, normalized_question TEXT NOT NULL, type TEXT NOT NULL DEFAULT 'unknown',
        options_json TEXT NOT NULL DEFAULT '[]', answer TEXT NOT NULL, answer_parts_json TEXT NOT NULL DEFAULT '[]',
        explanation TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT 'manual', provider_name TEXT NOT NULL DEFAULT '',
        confidence REAL NOT NULL DEFAULT 1.0, hit_count INTEGER NOT NULL DEFAULT 0, last_hit_at TEXT,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE query_logs (
        id TEXT PRIMARY KEY, raw_question TEXT NOT NULL, normalized_question TEXT NOT NULL, question_type TEXT NOT NULL DEFAULT 'unknown',
        options_json TEXT NOT NULL DEFAULT '[]', source_ip TEXT NOT NULL DEFAULT '', transport TEXT NOT NULL DEFAULT 'post',
        status TEXT NOT NULL, hit_source TEXT NOT NULL DEFAULT 'none', provider_id TEXT, provider_name TEXT,
        answer TEXT NOT NULL DEFAULT '', answer_parts_json TEXT NOT NULL DEFAULT '[]', confidence REAL NOT NULL DEFAULT 0,
        explanation TEXT NOT NULL DEFAULT '', latency_ms INTEGER NOT NULL DEFAULT 0, prompt_tokens INTEGER NOT NULL DEFAULT 0,
        completion_tokens INTEGER NOT NULL DEFAULT 0, total_tokens INTEGER NOT NULL DEFAULT 0, attempts_json TEXT NOT NULL DEFAULT '[]',
        error_message TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL
      );
      CREATE TABLE settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL);
      INSERT INTO query_logs VALUES (
        'legacy-log-1', '历史遗留题目', '历史遗留题目', 'single', '[]', '127.0.0.1', 'post',
        'provider_success', 'provider', NULL, 'OldProvider', '北京', '["北京"]', 0.9, '', 12, 0, 0, 0, '[]', '', '2026-01-01T00:00:00.000Z'
      );
    `);
    seedDb.close();

    mockUpstream = await startMultiModelMockServer(state);

    appInstance = createApp({
      host: '127.0.0.1',
      port: 0,
      dataDir: tempDir,
      dbPath,
      searchFetch: mockSearchFetch
    });

    await new Promise<void>((resolve) => {
      httpServer = serve(
        { fetch: appInstance.app.fetch, hostname: '127.0.0.1', port: 0 },
        (info) => {
          appInstance.ctx.config.port = info.port;
          serverUrl = `http://127.0.0.1:${info.port}`;
          resolve();
        }
      );
    });
  });

  afterAll(async () => {
    if ('closeAllConnections' in httpServer && typeof httpServer.closeAllConnections === 'function') {
      httpServer.closeAllConnections();
    }
    mockUpstream.server.closeAllConnections();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    await new Promise<void>((resolve) => mockUpstream.server.close(() => resolve()));
    appInstance.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('migrates legacy v1 DB cleanly to v2 with zero data loss', async () => {
    const legacyLog = (await fetch(`${serverUrl}/api/logs/legacy-log-1`).then((r) => r.json())) as {
      item: QueryLogItem;
    };
    expect(legacyLog.item.id).toBe('legacy-log-1');
    expect(legacyLog.item.answer).toBe('北京');
    expect(legacyLog.item.consensus).toBeNull();
    expect(legacyLog.item.searchTrace).toBeNull();
  });

  it('supports provider model discovery, actualModel reporting, temperature 400 downgrade, and native search flags', async () => {
    const rA = await fetch(`${serverUrl}/api/providers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Model A (DashScope)',
        kind: 'openai-compatible',
        priority: 10,
        baseUrl: `${mockUpstream.baseUrl}/model-a/v1`,
        apiKey: 'sk-model-a-123456',
        model: 'qwen-plus',
        enableNativeSearch: true
      })
    });
    expect(rA.status).toBe(201);
    const { provider: pA } = (await rA.json()) as { provider: ProviderDto };
    providerAId = pA.id;
    expect(pA.maxTokens).toBe(2048);
    expect(pA.enableNativeSearch).toBe(true);

    // Test connection triggers temperature-400 downgrade + enable_search:true + actualModel
    const testRes = (await fetch(`${serverUrl}/api/providers/${providerAId}/test`, {
      method: 'POST'
    }).then((r) => r.json())) as ProviderTestResult;
    expect(testRes.ok).toBe(true);
    expect(testRes.actualModel).toBe('dashscope-qwen3-actual');
    expect(state.sawEnableSearch).toBe(true);

    // GET /api/providers/:id/models
    const modelsRes = (await fetch(`${serverUrl}/api/providers/${providerAId}/models`).then((r) =>
      r.json()
    )) as ProviderModelsResult;
    expect(modelsRes.ok).toBe(true);
    expect(modelsRes.models).toEqual(['deepseek-r1', 'qwen-plus-latest', 'qwen-vl-max']);
    expect(modelsRes.currentModel).toBe('qwen-plus');

    // Create Model B & Gemini (native google_search)
    const rB = await fetch(`${serverUrl}/api/providers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Model B (DeepSeek)',
        kind: 'openai-compatible',
        priority: 20,
        baseUrl: `${mockUpstream.baseUrl}/model-b/v1`,
        apiKey: 'sk-model-b-999999',
        model: 'deepseek-chat'
      })
    });
    providerBId = ((await rB.json()) as { provider: ProviderDto }).provider.id;

    const rG = await fetch(`${serverUrl}/api/providers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Model C (Gemini)',
        kind: 'gemini',
        priority: 30,
        enabled: false,
        baseUrl: mockUpstream.baseUrl,
        apiKey: 'AIza-test-key',
        model: 'gemini-2.5-flash',
        enableNativeSearch: true
      })
    });
    geminiId = ((await rG.json()) as { provider: ProviderDto }).provider.id;
    const gTest = (await fetch(`${serverUrl}/api/providers/${geminiId}/test`, {
      method: 'POST'
    }).then((r) => r.json())) as ProviderTestResult;
    expect(gTest.ok).toBe(true);
    expect(gTest.actualModel).toBe('gemini-2.5-flash-live');
    expect(state.sawGeminiGoogleSearch).toBe(true);
  });

  it('encrypts webSearchApiKey at rest, masks on GET /api/settings, and passes POST /api/search/test', async () => {
    const patchRes = (await fetch(`${serverUrl}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        webSearchEngine: 'bocha',
        webSearchApiKey: 'bocha-live-secret-987654'
      })
    }).then((r) => r.json())) as { settings: AppSettings };

    expect(patchRes.settings.hasWebSearchApiKey).toBe(true);
    expect(patchRes.settings.webSearchApiKeyMasked).toBe('bocha-****7654');
    expect(JSON.stringify(patchRes.settings)).not.toContain('987654');

    // Test Bocha search using stored decrypted API key
    const searchTest = (await fetch(`${serverUrl}/api/search/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: '蒸馏烧瓶装液量不超过几分之几' })
    }).then((r) => r.json())) as WebSearchTestResult;
    expect(searchTest.ok).toBe(true);
    expect(searchTest.engine).toBe('bocha');
    expect(state.lastBochaAuth).toBe('Bearer bocha-live-secret-987654');
    expect(searchTest.results[0]!.snippet).toContain('2/3');

    // Verify encrypted persistence across app restart
    const reopened = createApp({ dataDir: tempDir, dbPath, searchFetch: mockSearchFetch });
    try {
      expect(reopened.ctx.settings.getWebSearchApiKey()).toBe('bocha-live-secret-987654');
      expect(reopened.ctx.settings.get().webSearchApiKeyMasked).toBe('bocha-****7654');
    } finally {
      reopened.close();
    }

    // Switch back to free-web & clear API key
    const cleared = (await fetch(`${serverUrl}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ webSearchEngine: 'free-web', clearWebSearchApiKey: true })
    }).then((r) => r.json())) as { settings: AppSettings };
    expect(cleared.settings.hasWebSearchApiKey).toBe(false);
    expect(cleared.settings.webSearchApiKeyMasked).toBe('');
  });

  it('runs consensus mode: agreed auto-caches; disagreement triggers smart web search + Judge Arbiter and respects autoCacheOnlyOnConsensus', async () => {
    await fetch(`${serverUrl}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        routingMode: 'consensus',
        consensusMinModels: 2,
        consensusJudgeMode: 'strongest',
        autoCacheEnabled: true,
        autoCacheOnlyOnConsensus: true,
        webSearchMode: 'smart',
        webSearchEngine: 'free-web'
      })
    });

    // 1. AGREED case: Model A returns "错", Model B returns "错误" -> unanimous consensus + auto-cache
    state.modelAMode = 'agree_false';
    const agreedRes = (await fetch(`${serverUrl}/api/playground/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '一致验证测试：普通蒸馏时烧瓶装液量不超过4/5。',
        type: 'judgement',
        options: 'A.\n对\nB.\n错',
        allowAutoCache: true
      })
    }).then((r) => r.json())) as PlaygroundTraceResult;

    expect(agreedRes.normalizedInput.options.map((o) => `${o.label}:${o.text}`)).toEqual([
      'A:对',
      'B:错'
    ]);
    expect(agreedRes.consensus?.status).toBe('agreed');
    expect(agreedRes.consensus?.agreementRatio).toBe(1);
    expect(agreedRes.formattedResult.answer).toBe('错');
    expect(agreedRes.formattedResult.confidence).toBeGreaterThanOrEqual(0.95);
    expect(agreedRes.formattedResult.cachedToBank).toBe(true);

    // Verify persisted consensus trace in query_logs
    const agreedLog = (await fetch(`${serverUrl}/api/logs/${agreedRes.queryId}`).then((r) =>
      r.json()
    )) as { item: QueryLogItem };
    expect(agreedLog.item.consensus?.status).toBe('agreed');
    expect(agreedLog.item.consensus?.votes).toHaveLength(2);

    // 2. DISAGREED case: Model A returns "对", Model B returns "错误" -> triggers smart web search -> Judge resolves to "错" -> NOT auto-cached
    state.modelAMode = 'disagree_true';
    state.sawSearchEvidenceInJudge = false;
    state.judgeCalls = 0;

    const judgeRes = (await fetch(`${serverUrl}/api/playground/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '分歧仲裁测试：普通蒸馏选择烧瓶规格时，加入的液体体积应不超过烧瓶容积的4/5。',
        type: 'judgement',
        options: 'A.\n对\nB.\n错',
        allowAutoCache: true
      })
    }).then((r) => r.json())) as PlaygroundTraceResult;

    expect(judgeRes.searchTrace?.triggered).toBe(true);
    expect(judgeRes.searchTrace?.reason).toBe('disagreement');
    expect(judgeRes.consensus?.status).toBe('resolved_by_judge');
    expect(judgeRes.consensus?.judge?.usedSearchEvidence).toBe(true);
    expect(state.sawSearchEvidenceInJudge).toBe(true);
    expect(state.judgeCalls).toBe(1);
    expect(judgeRes.formattedResult.answer).toBe('错');
    // autoCacheOnlyOnConsensus = true prevents non-'agreed' auto-caching
    expect(judgeRes.formattedResult.cachedToBank).toBe(false);

    // Verify searchTrace persisted in query_logs
    const judgeLog = (await fetch(`${serverUrl}/api/logs/${judgeRes.queryId}`).then((r) =>
      r.json()
    )) as { item: QueryLogItem };
    expect(judgeLog.item.searchTrace?.triggered).toBe(true);
    expect(judgeLog.item.consensus?.status).toBe('resolved_by_judge');

    // 3. Single fallback when only 1 LLM enabled -> does NOT auto-cache
    await fetch(`${serverUrl}/api/providers/${providerBId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false })
    });
    const singleRes = (await fetch(`${serverUrl}/api/playground/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '单模型回退测试题',
        type: 'judgement',
        options: 'A.\n对\nB.\n错',
        allowAutoCache: true
      })
    }).then((r) => r.json())) as PlaygroundTraceResult;
    expect(singleRes.consensus?.status).toBe('single_fallback');
    expect(singleRes.formattedResult.cachedToBank).toBe(false);

    // Re-enable Model B
    await fetch(`${serverUrl}/api/providers/${providerBId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true })
    });
  });

  it('triggers smart web search on low confidence in priority mode and supports one-click POST /api/bank/reanswer overwrite', async () => {
    await fetch(`${serverUrl}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        routingMode: 'priority',
        webSearchMode: 'smart',
        webSearchEngine: 'free-web'
      })
    });

    state.modelAMode = 'low_conf_then_grounded';
    state.sawSearchEvidenceInGrounded = false;
    const groundedPg = (await fetch(`${serverUrl}/api/playground/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '低置信度联网复核题：蒸馏烧瓶装液量不超过4/5。',
        type: 'judgement',
        options: 'A.\n对\nB.\n错',
        skipCache: true
      })
    }).then((r) => r.json())) as PlaygroundTraceResult;

    expect(groundedPg.searchTrace?.triggered).toBe(true);
    expect(groundedPg.searchTrace?.reason).toBe('low_confidence');
    expect(state.sawSearchEvidenceInGrounded).toBe(true);
    expect(groundedPg.formattedResult.answer).toBe('错');

    // Seed a wrong cached entry in question_bank and fix it in 1 click via POST /api/bank/reanswer!
    const createdBank = (await fetch(`${serverUrl}/api/bank`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        question: '普通蒸馏选择烧瓶规格时，加入的液体体积应不超过烧瓶容积的4/5。',
        type: 'judgement',
        options: ['对', '错'],
        answer: '对',
        source: 'auto_cache'
      })
    }).then((r) => r.json())) as { item: { id: string } };

    state.modelAMode = 'disagree_true';
    const reanswer = (await fetch(`${serverUrl}/api/bank/reanswer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        bankId: createdBank.item.id,
        forceConsensus: true,
        forceWebSearch: true,
        overwriteBank: true
      })
    }).then((r) => r.json())) as BankReanswerResult;

    expect(reanswer.ok).toBe(true);
    expect(reanswer.overwritten).toBe(true);
    expect(reanswer.answer).toBe('错');
    expect(reanswer.bankItem?.id).toBe(createdBank.item.id);
    expect(reanswer.bankItem?.answer).toBe('错');
    expect(reanswer.consensus?.status).toBe('resolved_by_judge');
    expect(reanswer.searchTrace?.triggered).toBe(true);

    // Subsequent OCS query hits overwritten local bank returning "错"
    const ocsAfter = (await fetch(`${serverUrl}/api/ocs/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '普通蒸馏选择烧瓶规格时，加入的液体体积应不超过烧瓶容积的4/5。',
        type: 'judgement',
        options: 'A.\n对\nB.\n错'
      })
    }).then((r) => r.json())) as OcsQueryResponse;
    expect(ocsAfter.code).toBe(1);
    expect(ocsAfter.cache).toBe(true);
    expect(ocsAfter.answer).toBe('错');
  });
});
