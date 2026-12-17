import { createServer, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  OcsConfigResponse,
  OcsQueryResponse,
  PlaygroundTraceResult,
  ProviderDto
} from '@ocs-answer/shared';
import { createApp, type AppInstance } from '../src/app.js';

interface MockUpstreamControl {
  openAiMode: 'ok' | 'fail500' | 'fail429Once' | 'slow' | 'rejectVision400';
  openAiCalls: number;
  openAiVisionCalls: number;
  openAiTextFallbackCalls: number;
  httpBankCalls: number;
  anthropicCalls: number;
  anthropicVisionCalls: number;
  geminiCalls: number;
  geminiVisionCalls: number;
}

function startMockUpstream(control: MockUpstreamControl): Promise<{ server: Server; baseUrl: string }> {
  return new Promise((resolve) => {
    const server = createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const rawBody = Buffer.concat(chunks).toString('utf8');

      // 1. Mock OpenAI-compatible endpoint
      if (url.pathname === '/v1/chat/completions') {
        control.openAiCalls += 1;

        if (control.openAiMode === 'fail500') {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'Mock upstream 500 error' } }));
          return;
        }
        if (control.openAiMode === 'fail429Once' && control.openAiCalls === 1) {
          res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '0' });
          res.end(JSON.stringify({ error: { message: 'Rate limited' } }));
          return;
        }
        if (control.openAiMode === 'slow') {
          await new Promise((r) => setTimeout(r, 350));
        }

        const parsed = rawBody
          ? (JSON.parse(rawBody) as {
              messages?: Array<{ content: string | Array<{ type: string; text?: string; image_url?: { url: string } }> }>;
            })
          : {};
        const rawUserContent = parsed.messages?.[1]?.content ?? '';
        const hasImageUrlPart =
          Array.isArray(rawUserContent) &&
          rawUserContent.some((p) => p.type === 'image_url' && Boolean(p.image_url?.url));

        if (hasImageUrlPart) {
          control.openAiVisionCalls += 1;
          if (control.openAiMode === 'rejectVision400') {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                error: { message: 'This model does not support image_url / multimodal content' }
              })
            );
            return;
          }
        } else if (control.openAiMode === 'rejectVision400') {
          control.openAiTextFallbackCalls += 1;
        }

        const userMsg = Array.isArray(rawUserContent)
          ? rawUserContent.map((p) => p.text ?? '').join('\n')
          : rawUserContent;
        const firstImageUrl = Array.isArray(rawUserContent)
          ? rawUserContent.find((p) => p.type === 'image_url')?.image_url?.url ?? ''
          : '';

        let content = JSON.stringify({
          answers: ['北京'],
          confidence: 0.96,
          explanation: '北京是中华人民共和国首都'
        });

        if (hasImageUrlPart && firstImageUrl.includes('AAAABCAQ')) {
          content = JSON.stringify({
            answers: ['[图片2]'],
            confidence: 0.96,
            explanation: '识别公式图片1对应选项[图片2]'
          });
        } else if (hasImageUrlPart && firstImageUrl.includes('AAAABCAY')) {
          content = JSON.stringify({
            answers: ['[图片3]'],
            confidence: 0.96,
            explanation: '识别公式图片2对应选项[图片3]'
          });
        } else if (userMsg.includes('纯文本降级测试')) {
          content = JSON.stringify({
            answers: ['42'],
            confidence: 0.91,
            explanation: '非视觉模型降级文本作答成功'
          });
        } else if (userMsg.includes('传输层')) {
          content = JSON.stringify({
            answers: ['A', 'B'],
            confidence: 0.95,
            explanation: 'TCP和UDP属于传输层协议'
          });
        } else if (userMsg.includes('太阳从西边升起')) {
          content = JSON.stringify({
            answers: ['False'],
            confidence: 0.99,
            explanation: '太阳从东边升起'
          });
        } else if (userMsg.includes('1 + 1')) {
          content = JSON.stringify({ answers: ['2'], confidence: 1 });
        } else if (userMsg.includes('HTTP 默认端口')) {
          content = JSON.stringify({ answers: ['80', '443'], confidence: 0.93 });
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'chatcmpl-mock',
            model: 'mock-gpt-4o-mini',
            choices: [{ index: 0, message: { role: 'assistant', content } }],
            usage: { prompt_tokens: 40, completion_tokens: 20, total_tokens: 60 }
          })
        );
        return;
      }

      // 2. Mock Anthropic Messages API
      if (url.pathname === '/v1/messages') {
        control.anthropicCalls += 1;
        const body = rawBody ? (JSON.parse(rawBody) as { messages?: Array<{ content?: unknown }> }) : {};
        const userContent = body.messages?.[0]?.content;
        if (
          Array.isArray(userContent) &&
          userContent.some(
            (b) =>
              b &&
              typeof b === 'object' &&
              (b as { type?: string }).type === 'image' &&
              (b as { source?: { type?: string } }).source?.type === 'base64'
          )
        ) {
          control.anthropicVisionCalls += 1;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            model: 'claude-3-5-haiku-mock',
            content: [{ type: 'text', text: '{"answers":["量子力学"],"confidence":0.94}' }],
            usage: { input_tokens: 30, output_tokens: 15 }
          })
        );
        return;
      }

      // 3. Mock Google Gemini API
      if (url.pathname.includes(':generateContent')) {
        control.geminiCalls += 1;
        const body = rawBody
          ? (JSON.parse(rawBody) as { contents?: Array<{ parts?: Array<Record<string, unknown>> }> })
          : {};
        const parts = body.contents?.[0]?.parts ?? [];
        if (parts.some((p) => Boolean(p.inlineData))) {
          control.geminiVisionCalls += 1;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            modelVersion: 'gemini-2.5-flash-mock',
            candidates: [
              { content: { parts: [{ text: '{"answers":["光合作用"],"confidence":0.95}' }] } }
            ],
            usageMetadata: { promptTokenCount: 25, candidatesTokenCount: 10, totalTokenCount: 35 }
          })
        );
        return;
      }

      // 4. Mock Third-Party HTTP Question Bank
      if (url.pathname === '/ext-bank/query') {
        control.httpBankCalls += 1;
        const title = url.searchParams.get('title') ?? '';
        if (title.includes('降级测试题')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ code: 1, data: { answer: '第三方题库备用答案' } }));
          return;
        }
        if (title.includes('首都')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ code: 1, data: { answer: '北京' } }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ code: 0, data: { answer: '' } }));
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

describe('OCS Answer Full HTTP Integration', () => {
  let tempDir: string;
  let webDistDir: string;
  let appInstance: AppInstance;
  let httpServer: ReturnType<typeof serve>;
  let serverUrl: string;
  let mockUpstream: { server: Server; baseUrl: string };

  const control: MockUpstreamControl = {
    openAiMode: 'ok',
    openAiCalls: 0,
    openAiVisionCalls: 0,
    openAiTextFallbackCalls: 0,
    httpBankCalls: 0,
    anthropicCalls: 0,
    anthropicVisionCalls: 0,
    geminiCalls: 0,
    geminiVisionCalls: 0
  };

  beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'ocs-answer-e2e-'));
    webDistDir = join(tempDir, 'web-dist');
    mkdirSync(join(webDistDir, 'assets'), { recursive: true });
    writeFileSync(join(webDistDir, 'index.html'), '<!doctype html><html><body>OCS UI</body></html>');
    writeFileSync(join(webDistDir, 'assets', 'app.js'), 'console.log("ok");');

    mockUpstream = await startMockUpstream(control);

    appInstance = createApp({
      host: '127.0.0.1',
      port: 0,
      dataDir: tempDir,
      dbPath: join(tempDir, 'test.db'),
      webDistDir
    });

    await new Promise<void>((resolve) => {
      httpServer = serve(
        {
          fetch: appInstance.app.fetch,
          hostname: '127.0.0.1',
          port: 0
        },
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

  it('passes OCS 4.x & 5.x connectivity probes with HTTP 200 and zero fake logs', async () => {
    const headRoot = await fetch(`${serverUrl}/?t=${Date.now()}`, { method: 'HEAD' });
    expect(headRoot.status).toBe(200);
    expect(headRoot.headers.get('access-control-allow-private-network')).toBe('true');

    const headOcs = await fetch(`${serverUrl}/api/ocs/query?t=${Date.now()}`, { method: 'HEAD' });
    expect(headOcs.status).toBe(200);
    expect(headOcs.headers.get('access-control-allow-private-network')).toBe('true');

    const preflight = await fetch(`${serverUrl}/api/ocs/query`, { method: 'OPTIONS' });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-private-network')).toBe('true');

    const getProbe = await fetch(`${serverUrl}/api/ocs/query?t=${Date.now()}`);
    expect(getProbe.status).toBe(200);
    const body = (await getProbe.json()) as OcsQueryResponse;
    expect(body.code).toBe(0);
    expect(body.msg).toContain('服务运行正常');

    const logsRes = await fetch(`${serverUrl}/api/logs`).then((r) => r.json() as Promise<{ total: number }>);
    expect(logsRes.total).toBe(0);
  });

  it('serves built SPA static assets and falls back to index.html while returning 404 for unknown /api/*', async () => {
    const rootRes = await fetch(`${serverUrl}/`);
    expect(rootRes.status).toBe(200);
    expect(await rootRes.text()).toContain('OCS UI');

    const assetRes = await fetch(`${serverUrl}/assets/app.js`);
    expect(assetRes.status).toBe(200);
    expect(assetRes.headers.get('content-type')).toContain('javascript');

    const spaRoute = await fetch(`${serverUrl}/providers`);
    expect(spaRoute.status).toBe(200);
    expect(await spaRoute.text()).toContain('OCS UI');

    const api404 = await fetch(`${serverUrl}/api/not-a-real-route`);
    expect(api404.status).toBe(404);
  });

  it('executes real AnswererWrapper handler from /api/ocs/config against live /api/ocs/query across all question types & caches hits', async () => {
    // 1. Add mock OpenAI-compatible provider + mock HTTP bank fallback
    const p1Res = await fetch(`${serverUrl}/api/providers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Mock DeepSeek',
        kind: 'openai-compatible',
        priority: 10,
        baseUrl: `${mockUpstream.baseUrl}/v1`,
        apiKey: 'sk-test-1234567890abcd',
        model: 'deepseek-chat',
        supportsVision: true,
        timeoutMs: 5000
      })
    });
    expect(p1Res.status).toBe(201);
    const { provider: p1 } = (await p1Res.json()) as { provider: ProviderDto };
    expect(p1.apiKeyMasked).toBe('sk-****abcd');
    expect(p1.hasApiKey).toBe(true);

    const p2Res = await fetch(`${serverUrl}/api/providers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Mock HTTP Bank',
        kind: 'http-bank',
        priority: 20,
        baseUrl: `${mockUpstream.baseUrl}/ext-bank/query?title={{title}}`,
        extra: {
          method: 'GET',
          answerPath: 'data.answer',
          successCheckPath: 'code',
          successCheckValue: '1'
        }
      })
    });
    expect(p2Res.status).toBe(201);

    // Test provider connectivity
    const testConn = await fetch(`${serverUrl}/api/providers/${p1.id}/test`, { method: 'POST' }).then(
      (r) => r.json() as Promise<{ ok: boolean }>
    );
    expect(testConn.ok).toBe(true);

    // 2. Fetch generated AnswererWrapper JSON (default POST includes image/formula optimization) and compile its handler
    const cfg = (await fetch(`${serverUrl}/api/ocs/config`).then((r) => r.json())) as OcsConfigResponse;
    expect(cfg.imageOptimizeSupported).toBe(true);
    const wrappers = JSON.parse(cfg.jsonText) as Array<{
      handler: string;
      url: string;
      data?: Record<string, unknown>;
    }>;
    expect(wrappers[0]!.data?.images).toEqual({ handler: 'return (env) => env.images || []' });
    expect(wrappers[0]!.data?.suggestion_title).toBe('${suggestion_title}');
    expect(wrappers[0]!.data?.suggestion_options).toBe('${suggestion_options}');
    const handlerFn = new Function(wrappers[0]!.handler)() as (res: unknown) => unknown;
    expect(typeof handlerFn).toBe('function');

    // 3. Single choice via POST JSON -> AI hit + auto-cache
    const singleRes = (await fetch(`${serverUrl}/api/ocs/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '中国的首都是哪里？',
        type: 'single',
        options: 'A. 北京\nB. 上海\nC. 广州\nD. 深圳'
      })
    }).then((r) => r.json())) as OcsQueryResponse;

    expect(singleRes.code).toBe(1);
    expect(singleRes.answer).toBe('北京');
    expect(singleRes.ai).toBe(true);
    expect(singleRes.cache).toBe(false);
    expect(handlerFn(singleRes)).toEqual(['中国的首都是哪里？', '北京', { ai: true, cache: false }]);

    // 4. Repeat same question via GET -> Tier-1 local cache exact hit!
    const callsBefore = control.openAiCalls;
    const cachedRes = (await fetch(
      `${serverUrl}/api/ocs/query?title=${encodeURIComponent('1. 中国的首都是哪里？')}&type=single&options=${encodeURIComponent('A. 北京\nB. 上海')}`
    ).then((r) => r.json())) as OcsQueryResponse;

    expect(control.openAiCalls).toBe(callsBefore);
    expect(cachedRes.code).toBe(1);
    expect(cachedRes.source).toBe('local_exact');
    expect(cachedRes.cache).toBe(true);
    expect(cachedRes.ai).toBe(false);
    expect(handlerFn(cachedRes)).toEqual(['1. 中国的首都是哪里？', '北京', { ai: false, cache: true }]);

    // 5. Multiple choice via POST form-urlencoded
    const formParams = new URLSearchParams({
      title: '以下哪些属于传输层协议？',
      type: 'multiple',
      options: 'A. TCP\nB. UDP\nC. HTTP\nD. IP'
    });
    const multiRes = (await fetch(`${serverUrl}/api/ocs/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: formParams.toString()
    }).then((r) => r.json())) as OcsQueryResponse;

    expect(multiRes.code).toBe(1);
    expect(multiRes.answer).toBe('TCP#UDP');
    expect(handlerFn(multiRes)).toEqual([
      '以下哪些属于传输层协议？',
      'TCP#UDP',
      { ai: true, cache: false }
    ]);

    // 6. Judgement & Completion
    const judgeRes = (await fetch(`${serverUrl}/api/ocs/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '太阳从西边升起。',
        type: 'judgement'
      })
    }).then((r) => r.json())) as OcsQueryResponse;
    expect(judgeRes.answer).toBe('错误');

    const compRes = (await fetch(`${serverUrl}/api/ocs/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'HTTP 默认端口和 HTTPS 默认端口分别是？',
        type: 'completion'
      })
    }).then((r) => r.json())) as OcsQueryResponse;
    expect(compRes.answer).toBe('80#443');
  });

  it('falls back to secondary HTTP bank on primary 500, opens circuit breaker after threshold, and recovers', async () => {
    // Lower breaker threshold & retries for fast deterministic test
    await fetch(`${serverUrl}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        maxRetries: 0,
        circuitBreakerThreshold: 2,
        circuitBreakerCooldownMs: 30000
      })
    });

    control.openAiMode = 'fail500';

    // Query 1: primary fails (1/2) -> secondary HTTP bank hits
    const r1 = (await fetch(`${serverUrl}/api/ocs/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '降级测试题 A', type: 'single' })
    }).then((r) => r.json())) as OcsQueryResponse;
    expect(r1.code).toBe(1);
    expect(r1.answer).toBe('第三方题库备用答案');
    expect(r1.ai).toBe(false); // HTTP bank is not LLM

    // Query 2: primary fails (2/2 -> circuit breaker OPENS) -> secondary hits
    const r2 = (await fetch(`${serverUrl}/api/ocs/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '降级测试题 B', type: 'single' })
    }).then((r) => r.json())) as OcsQueryResponse;
    expect(r2.code).toBe(1);

    // Check provider DTO shows circuit breaker OPEN
    const providersRes = (await fetch(`${serverUrl}/api/providers`).then((r) => r.json())) as {
      providers: ProviderDto[];
    };
    const primary = providersRes.providers.find((p) => p.name === 'Mock DeepSeek')!;
    expect(primary.circuitBreaker.state).toBe('open');

    // Query 3 via Playground: primary is skipped due to open circuit breaker!
    const pg = (await fetch(`${serverUrl}/api/playground/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '降级测试题 C',
        type: 'single',
        skipCache: true
      })
    }).then((r) => r.json())) as PlaygroundTraceResult;

    expect(pg.providerAttempts[0]!.status).toBe('skipped_circuit_open');
    expect(pg.handlerEvaluation.ok).toBe(true);
    expect(pg.formattedResult.answer).toBe('第三方题库备用答案');

    // Reset breaker & restore normal mode
    control.openAiMode = 'ok';
    await fetch(`${serverUrl}/api/providers/${primary.id}/reset-breaker`, { method: 'POST' });
    const afterReset = (await fetch(`${serverUrl}/api/providers`).then((r) => r.json())) as {
      providers: ProviderDto[];
    };
    expect(
      afterReset.providers.find((p) => p.id === primary.id)!.circuitBreaker.state
    ).toBe('closed');
  });

  it('supports Anthropic and Gemini adapters and race mode', async () => {
    const aRes = await fetch(`${serverUrl}/api/providers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Mock Claude',
        kind: 'anthropic',
        priority: 30,
        baseUrl: mockUpstream.baseUrl,
        apiKey: 'sk-ant-1234567890',
        model: 'claude-3-5-haiku-latest'
      })
    });
    expect(aRes.status).toBe(201);
    const { provider: claude } = (await aRes.json()) as { provider: ProviderDto };

    const gRes = await fetch(`${serverUrl}/api/providers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Mock Gemini',
        kind: 'gemini',
        priority: 40,
        baseUrl: mockUpstream.baseUrl,
        apiKey: 'mock-gemini-key-1234',
        model: 'gemini-2.5-flash'
      })
    });
    expect(gRes.status).toBe(201);
    const { provider: gemini } = (await gRes.json()) as { provider: ProviderDto };

    const claudeTest = await fetch(`${serverUrl}/api/providers/${claude.id}/test`, { method: 'POST' }).then(
      (r) => r.json() as Promise<{ ok: boolean }>
    );
    expect(claudeTest.ok).toBe(true);

    const geminiTest = await fetch(`${serverUrl}/api/providers/${gemini.id}/test`, { method: 'POST' }).then(
      (r) => r.json() as Promise<{ ok: boolean }>
    );
    expect(geminiTest.ok).toBe(true);

    expect(control.anthropicCalls).toBeGreaterThanOrEqual(1);
    expect(control.geminiCalls).toBeGreaterThanOrEqual(1);

    // Retry on 429 test
    await fetch(`${serverUrl}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ maxRetries: 2, retryBaseDelayMs: 100, routingMode: 'priority' })
    });
    control.openAiCalls = 0;
    control.openAiMode = 'fail429Once';
    const retryRes = (await fetch(`${serverUrl}/api/ocs/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '429重试测试：中国的首都是哪？',
        type: 'single',
        options: 'A. 北京\nB. 上海'
      })
    }).then((r) => r.json())) as OcsQueryResponse;
    expect(retryRes.code).toBe(1);
    expect(retryRes.answer).toBe('北京');
    expect(control.openAiCalls).toBe(2);

    // Race mode test: slow primary (350ms) vs fast secondary HTTP bank (<20ms)
    control.openAiMode = 'slow';
    await fetch(`${serverUrl}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ routingMode: 'race' })
    });
    const racePg = (await fetch(`${serverUrl}/api/playground/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '竞速测试：降级测试题 Race',
        type: 'single',
        skipCache: true
      })
    }).then((r) => r.json())) as PlaygroundTraceResult;
    expect(racePg.status).toBe('provider_success');
    expect(racePg.formattedResult.answer).toBe('第三方题库备用答案');

    // Restore normal priority mode
    control.openAiMode = 'ok';
    await fetch(`${serverUrl}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ routingMode: 'priority' })
    });
  });

  it('supports Question Bank CRUD, JSON/CSV import, export, deduplicate, and Access Token enforcement', async () => {
    // Bulk import JSON
    const imp = await fetch(`${serverUrl}/api/bank/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        format: 'json',
        mode: 'skip_duplicates',
        items: [
          { question: '导入题一：水的化学式是什么？', answer: 'H2O', type: 'completion' },
          { question: '导入题二：地球围绕太阳公转。', answer: '正确', type: 'judgement' }
        ]
      })
    }).then((r) => r.json() as Promise<{ imported: number }>);
    expect(imp.imported).toBe(2);

    // Export CSV & JSON
    const csvRes = await fetch(`${serverUrl}/api/bank/export?format=csv`);
    expect(csvRes.status).toBe(200);
    expect(await csvRes.text()).toContain('H2O');

    const dedup = await fetch(`${serverUrl}/api/bank/deduplicate`, { method: 'POST' }).then(
      (r) => r.json() as Promise<{ removed: number; remaining: number }>
    );
    expect(dedup.remaining).toBeGreaterThanOrEqual(2);

    // Enable access token -> reject missing token with HTTP 200 + code:0, accept valid X-OCS-Token
    await fetch(`${serverUrl}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accessToken: 'secret-ocs-token-99' })
    });

    const unauth = (await fetch(`${serverUrl}/api/ocs/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '导入题一：水的化学式是什么？' })
    }).then((r) => r.json())) as OcsQueryResponse;
    expect(unauth.code).toBe(0);
    expect(unauth.msg).toContain('访问令牌无效');

    const authed = (await fetch(`${serverUrl}/api/ocs/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-OCS-Token': 'secret-ocs-token-99' },
      body: JSON.stringify({ title: '导入题一：水的化学式是什么？' })
    }).then((r) => r.json())) as OcsQueryResponse;
    expect(authed.code).toBe(1);
    expect(authed.answer).toBe('H2O');

    // Clear token for subsequent tests
    await fetch(`${serverUrl}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accessToken: '' })
    });
  });

  it('streams live query:complete telemetry over SSE /api/events and aggregates /api/stats & /api/health', async () => {
    const controller = new AbortController();
    const sseRes = await fetch(`${serverUrl}/api/events`, { signal: controller.signal });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get('content-type')).toContain('text/event-stream');

    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();

    // Read initial heartbeat
    const firstChunk = await reader.read();
    const firstText = decoder.decode(firstChunk.value);
    expect(firstText).toContain('event: heartbeat');

    // Trigger an OCS query and verify SSE emits query:complete
    const queryPromise = fetch(`${serverUrl}/api/ocs/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: '导入题一：水的化学式是什么？', type: 'completion' })
    });

    let accumulated = '';
    for (let i = 0; i < 6; i++) {
      const next = await reader.read();
      if (next.done) break;
      accumulated += decoder.decode(next.value);
      if (accumulated.includes('event: query:complete')) break;
    }
    await queryPromise;
    controller.abort();

    expect(accumulated).toContain('event: query:complete');
    expect(accumulated).toContain('H2O');

    const health = await fetch(`${serverUrl}/api/health`).then((r) => r.json() as Promise<{ status: string; dbReady: boolean }>);
    expect(health.status).toBe('ok');
    expect(health.dbReady).toBe(true);

    const stats = await fetch(`${serverUrl}/api/stats`).then((r) => r.json() as Promise<{ totalQueries: number; hitRate: number }>);
    expect(stats.totalQueries).toBeGreaterThanOrEqual(5);
    expect(stats.hitRate).toBeGreaterThan(0.5);
  });

  it('handles OCS 5.x multimodal image/formula payloads, prevents image cache collisions, and falls back on non-vision 400', async () => {
    const pngA =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
    const pngB =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

    // 1. First image/formula question -> hits OpenAI with image_url, preserves [图片2] answer
    const q1 = (await fetch(`${serverUrl}/api/ocs/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '计算下列公式的值',
        type: 'single',
        options: 'A. https://img.example.com/opt1.png\nB. https://img.example.com/opt2.png',
        images: [pngA],
        suggestion_title: '计算下列公式的值 [图片1]',
        suggestion_options: 'A. [图片2]\nB. [图片3]'
      })
    }).then((r) => r.json())) as OcsQueryResponse;
    expect(q1.code).toBe(1);
    expect(q1.answer).toBe('[图片2]');
    expect(q1.ai).toBe(true);
    expect(control.openAiVisionCalls).toBeGreaterThanOrEqual(1);

    // 2. Second DISTINCT image/formula question with identical text -> MUST NOT collide with q1 in local cache!
    const q2 = (await fetch(`${serverUrl}/api/ocs/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '计算下列公式的值',
        type: 'single',
        options: 'A. https://img.example.com/opt1.png\nB. https://img.example.com/opt2.png',
        images: [pngB],
        suggestion_title: '计算下列公式的值 [图片1]',
        suggestion_options: 'A. [图片2]\nB. [图片3]'
      })
    }).then((r) => r.json())) as OcsQueryResponse;
    expect(q2.code).toBe(1);
    expect(q2.cache).toBe(false);
    expect(q2.answer).toBe('[图片3]');

    // 3. Repeat exact first image question -> hits Tier-1 exact local cache returning [图片2]
    const visionCallsBefore = control.openAiVisionCalls;
    const q1Cached = (await fetch(`${serverUrl}/api/ocs/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '计算下列公式的值',
        type: 'single',
        options: 'A. https://img.example.com/opt1.png\nB. https://img.example.com/opt2.png',
        images: [pngA],
        suggestion_title: '计算下列公式的值 [图片1]',
        suggestion_options: 'A. [图片2]\nB. [图片3]'
      })
    }).then((r) => r.json())) as OcsQueryResponse;
    expect(q1Cached.code).toBe(1);
    expect(q1Cached.cache).toBe(true);
    expect(q1Cached.answer).toBe('[图片2]');
    expect(control.openAiVisionCalls).toBe(visionCallsBefore);

    // 4. Non-vision model returns HTTP 400 for image_url -> automatic downgrade to text-only succeeds!
    control.openAiMode = 'rejectVision400';
    const fallbackRes = (await fetch(`${serverUrl}/api/playground/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '纯文本降级测试：看图计算结果',
        type: 'completion',
        images: [pngA],
        suggestion_title: '纯文本降级测试 [图片1]',
        skipCache: true
      })
    }).then((r) => r.json())) as PlaygroundTraceResult;
    expect(fallbackRes.status).toBe('provider_success');
    expect(fallbackRes.formattedResult.answer).toBe('42');
    expect(fallbackRes.normalizedInput.imageCount).toBe(1);
    expect(control.openAiTextFallbackCalls).toBeGreaterThanOrEqual(1);
    control.openAiMode = 'ok';

    // 5. Verify Anthropic & Gemini adapters send native image blocks when queried with images
    const providers = (await fetch(`${serverUrl}/api/providers`).then((r) => r.json())) as {
      providers: ProviderDto[];
    };
    const deepseek = providers.providers.find((p) => p.name === 'Mock DeepSeek')!;
    const httpBank = providers.providers.find((p) => p.name === 'Mock HTTP Bank')!;
    const claude = providers.providers.find((p) => p.name === 'Mock Claude')!;
    const gemini = providers.providers.find((p) => p.name === 'Mock Gemini')!;

    // Disable DeepSeek & HTTP Bank briefly to exercise Claude & Gemini multimodal paths
    await fetch(`${serverUrl}/api/providers/${deepseek.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false })
    });
    await fetch(`${serverUrl}/api/providers/${httpBank.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false })
    });

    const claudeImgRes = (await fetch(`${serverUrl}/api/playground/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Claude 看图测试题',
        type: 'completion',
        images: [pngA],
        skipCache: true
      })
    }).then((r) => r.json())) as PlaygroundTraceResult;
    expect(claudeImgRes.formattedResult.answer).toBe('量子力学');
    expect(control.anthropicVisionCalls).toBeGreaterThanOrEqual(1);

    await fetch(`${serverUrl}/api/providers/${claude.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false })
    });
    const geminiImgRes = (await fetch(`${serverUrl}/api/playground/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Gemini 看图测试题',
        type: 'completion',
        images: [pngB],
        skipCache: true
      })
    }).then((r) => r.json())) as PlaygroundTraceResult;
    expect(geminiImgRes.formattedResult.answer).toBe('光合作用');
    expect(control.geminiVisionCalls).toBeGreaterThanOrEqual(1);

    // Re-enable providers
    await fetch(`${serverUrl}/api/providers/${deepseek.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true })
    });
    await fetch(`${serverUrl}/api/providers/${httpBank.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true })
    });
    await fetch(`${serverUrl}/api/providers/${claude.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true })
    });
    expect(gemini.id).toBeTruthy();
  });

  it('persists encrypted provider keys across app restart', async () => {
    // Open a second AppInstance against the same SQLite DB & dataDir
    const reopened = createApp({
      host: '127.0.0.1',
      port: 0,
      dataDir: tempDir,
      dbPath: join(tempDir, 'test.db'),
      webDistDir
    });
    try {
      const providers = reopened.ctx.providers.listInternal(false);
      const deepseek = providers.find((p) => p.name === 'Mock DeepSeek');
      expect(deepseek).toBeDefined();
      expect(deepseek!.apiKey).toBe('sk-test-1234567890abcd');
    } finally {
      reopened.close();
    }
  });
});
