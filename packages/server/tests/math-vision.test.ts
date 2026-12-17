import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  MathSandboxStatus,
  MathTestResult,
  PlaygroundTraceResult,
  ProviderDto,
  QueryLogItem
} from '@ocs-answer/shared';
import { createApp, type AppInstance } from '../src/app.js';
import { formatProviderAnswer } from '../src/engine/formatter.js';
import { parseLlmJsonObject } from '../src/engine/json-repair.js';
import { DEFAULT_MATH_TEST_CODE, runSandboxedPython } from '../src/engine/python-runner.js';
import { parseOptions } from '../src/engine/sanitizer.js';
import {
  parseMarkdownVisionFallback,
  reverseMapAnswerPartsToOriginalTokens
} from '../src/engine/vision.js';

const TINY_PNG_A =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
const TINY_PNG_B =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

describe('Layer 2 Python/SymPy AST Sandbox & Layer 3 Markdown/Reverse-Map Unit Tests', () => {
  it('executes exact 4x4 symbolic determinant, repairs double-escaped \\n code, and handles Unicode stdout safely', async () => {
    const res = await runSandboxedPython(DEFAULT_MATH_TEST_CODE, { timeoutMs: 5000 });
    expect(res.ok).toBe(true);
    expect(res.result).toBe('-2');
    expect(res.latexResult).toBe('-2');

    // Double-escaped single-line Python snippet + Chinese Unicode print (Windows stdout safety)
    const doubleEscaped =
      'import sympy as sp\\nprint("精确结果：负二")\\nRESULT = sp.Rational(-4, 2)';
    const res2 = await runSandboxedPython(doubleEscaped, { timeoutMs: 5000 });
    expect(res2.ok).toBe(true);
    expect(res2.result).toBe('-2');
    expect(res2.stdout).toContain('精确结果：负二');
  });

  it('hard-blocks dangerous imports, builtins, and dunder escapes BEFORE execution', async () => {
    const payloads = [
      'import os\nRESULT = os.getcwd()',
      'from subprocess import check_output\nRESULT = check_output(["whoami"])',
      'RESULT = open("package.json").read()',
      'RESULT = ().__class__.__base__.__subclasses__()',
      'RESULT = eval("1 + 1")',
      'RESULT = __import__("sys").version',
      'from . import secret\nRESULT = 1'
    ];
    for (const badCode of payloads) {
      const res = await runSandboxedPython(badCode, { timeoutMs: 3000 });
      expect(res.ok).toBe(false);
      expect(res.error).toMatch(/Disallowed|Relative imports/i);
    }
  });

  it('enforces execution timeout cleanly on infinite loops', async () => {
    const res = await runSandboxedPython('while True:\n    pass', { timeoutMs: 700 });
    expect(res.ok).toBe(false);
    expect(res.error).toContain('超时');
  });

  it('extracts KIMI-style Markdown & LaTeX non-JSON outputs cleanly onto exact candidate options', () => {
    const opts1 = parseOptions('A. a^n - a^{n-2}\nB. a^n + a^{n-2}\nC. -2\nD. 0');
    expect(
      formatProviderAnswer({
        rawText: '**答案：A**，即 $D = a^n - a^{n-2}$。',
        questionType: 'single',
        options: opts1,
        multiAnswerSeparator: '#'
      }).answer
    ).toBe('a^n - a^{n-2}');

    expect(
      formatProviderAnswer({
        rawText: '经计算，答案：**C**',
        questionType: 'single',
        options: opts1,
        multiAnswerSeparator: '#'
      }).answer
    ).toBe('-2');

    expect(
      formatProviderAnswer({
        rawText: '**答案：C. \\(-2\\)**',
        questionType: 'single',
        options: opts1,
        multiAnswerSeparator: '#'
      }).answer
    ).toBe('-2');

    expect(
      formatProviderAnswer({
        rawText: '综上所述：\n**D. 0**',
        questionType: 'single',
        options: opts1,
        multiAnswerSeparator: '#'
      }).answer
    ).toBe('0');

    // When options are [图片N] markers directly, "B. 保持不为零" maps to "[图片3]" via label fallback (never leaks OCR text!)
    const imgOpts = parseOptions('A. [图片2]\nB. [图片3]\nC. [图片4]\nD. [图片5]');
    expect(
      formatProviderAnswer({
        rawText: '**答案：B. 保持不为零**',
        questionType: 'single',
        options: imgOpts,
        multiAnswerSeparator: '#'
      }).answer
    ).toBe('[图片3]');

    // When solver returns raw OCR text without letter against pure [图片N] options, formatter refuses to leak it
    expect(
      formatProviderAnswer({
        rawText: '{"answers":["保持不为零"],"confidence":0.9}',
        questionType: 'single',
        options: imgOpts,
        multiAnswerSeparator: '#'
      }).answer
    ).toBe('');
  });

  it('deterministically reverse-maps transcribed solver outputs back to exact OCS [图片N] tokens', () => {
    const optionMap = [
      { label: 'A', originalToken: '[图片2]', transcribedText: '变为零' },
      { label: 'B', originalToken: '[图片3]', transcribedText: '保持不为零' },
      { label: 'C', originalToken: '[图片4]', transcribedText: 'a^n - a^{n-2}' },
      { label: 'D', originalToken: '0', transcribedText: '0' }
    ];

    expect(
      reverseMapAnswerPartsToOriginalTokens(['保持不为零'], optionMap, 'single', '#').answer
    ).toBe('[图片3]');
    expect(
      reverseMapAnswerPartsToOriginalTokens(['B. 保持不为零'], optionMap, 'single', '#').answer
    ).toBe('[图片3]');
    expect(
      reverseMapAnswerPartsToOriginalTokens(['$a^n - a^{n-2}$'], optionMap, 'single', '#').answer
    ).toBe('[图片4]');
    expect(
      reverseMapAnswerPartsToOriginalTokens(['D'], optionMap, 'single', '#').answer
    ).toBe('0');
  });

  it('repairs unescaped LaTeX backslashes inside JSON strings without corrupting \\begin / \\frac / \\times', () => {
    // Raw invalid JSON with single backslashes exactly as real VLMs emit
    const rawWithLatex =
      '{"stemText":"计算四阶行列式 \\begin{vmatrix} x & 1 \\ -1 & 0 \\end{vmatrix} 中 \\frac{1}{2} \\times \\lambda 与 \\(x^3\\) 的系数","options":[{"label":"A","originalToken":"[图片2]","transcribedText":"\\(-2\\)"}],"isMathOrCalculation":true}';

    const parsed = parseLlmJsonObject(rawWithLatex);
    expect(parsed).not.toBeNull();
    expect(String(parsed!.stemText)).toContain('\\begin{vmatrix}');
    expect(String(parsed!.stemText)).toContain('\\frac{1}{2}');
    expect(String(parsed!.stemText)).toContain('\\times');
    expect(String(parsed!.stemText)).toContain('\\lambda');
    expect(String(parsed!.stemText)).toContain('\\(x^3\\)');
    // Verify no ASCII backspace/formfeed/tab control-char corruption
    expect(String(parsed!.stemText)).not.toMatch(/[\x08\x0c\x09]/);
  });

  it('parses Markdown/prose vision OCR fallback and detects math calculation automatically', () => {
    const mdOcr = [
      '**题目：** 求四阶行列式 $\\begin{vmatrix} x & 1 & 2 & x \\\\ -1 & 0 & x & 4 \\end{vmatrix}$ 中 $x^3$ 的系数。',
      '**选项：**',
      'A. -1',
      'B. -2',
      'C. 1',
      'D. 2'
    ].join('\n');
    const inputOpts = parseOptions('A. [图片2]\nB. [图片3]\nC. [图片4]\nD. [图片5]');
    const parsed = parseMarkdownVisionFallback(mdOcr, inputOpts);
    expect(parsed).not.toBeNull();
    expect(parsed!.stemText).toContain('四阶行列式');
    expect(parsed!.isMathOrCalculation).toBe(true);
    expect(parsed!.optionMap).toEqual([
      { label: 'A', originalToken: '[图片2]', transcribedText: '-1' },
      { label: 'B', originalToken: '[图片3]', transcribedText: '-2' },
      { label: 'C', originalToken: '[图片4]', transcribedText: '1' },
      { label: 'D', originalToken: '[图片5]', transcribedText: '2' }
    ]);
  });
});

interface FourLayerMockState {
  visionTranscribeCalls: number;
  textOnlySawImageUrl: boolean;
  mathCodeGenCalls: number;
  sawSympyResultInSolver: boolean;
  sawReasoningEffort: string | null;
  rejectedEffortOnce: boolean;
  rescueCalls: number;
  slowAborted: boolean;
}

function startFourLayerMockServer(state: FourLayerMockState): Promise<{ server: Server; baseUrl: string }> {
  return new Promise((resolve) => {
    const server = createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const rawBody = Buffer.concat(chunks).toString('utf8');
      const body = rawBody
        ? (JSON.parse(rawBody) as {
            reasoning_effort?: string;
            messages?: Array<{ role: string; content: string | Array<{ type: string; text?: string }> }>;
          })
        : {};
      const sys = typeof body.messages?.[0]?.content === 'string' ? body.messages[0].content : '';
      const rawUser = body.messages?.[1]?.content ?? '';
      const userText = Array.isArray(rawUser)
        ? rawUser.map((p) => p.text ?? '').join('\n')
        : rawUser;
      const hasImages = Array.isArray(rawUser) && rawUser.some((p) => p.type === 'image_url');

      if (body.reasoning_effort) {
        state.sawReasoningEffort = body.reasoning_effort;
        if (!state.rejectedEffortOnce && url.pathname.startsWith('/text-a')) {
          state.rejectedEffortOnce = true;
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'Unknown parameter: reasoning_effort' } }));
          return;
        }
      }

      // 1. Vision Transcription prompt (Slow C hangs 1500ms while Vision B returns fast with raw LaTeX backslashes!)
      if (sys.includes('题目视觉转录器')) {
        if (url.pathname.startsWith('/slow-c')) {
          const timer = setTimeout(() => {
            if (!res.writableEnded) {
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ model: 'slow-c', choices: [{ message: { content: '{}' } }] }));
            }
          }, 1500);
          req.on('close', () => clearTimeout(timer));
          return;
        }
        state.visionTranscribeCalls += 1;
        // Return JSON containing unescaped single-backslash LaTeX (\begin, \frac, \times, \() to verify real-world repair!
        const rawLatexJson =
          '{"stemText":"求四阶行列式 \\begin{vmatrix} x & 1 & 2 & x \\\\ -1 & 0 & x & 4 \\\\ 5 & x & 2 & 1 \\\\ x & 0 & 0 & 2 \\end{vmatrix} 中 \\(x^3\\) 的系数（含 \\frac{1}{1} \\times 1）。","options":[{"label":"A","originalToken":"[图片2]","transcribedText":"-1"},{"label":"B","originalToken":"[图片3]","transcribedText":"-2"},{"label":"C","originalToken":"[图片4]","transcribedText":"1"},{"label":"D","originalToken":"[图片5]","transcribedText":"2"}],"isMathOrCalculation":true}';
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            model: 'mock-vision-ocr',
            choices: [
              {
                finish_reason: 'stop',
                message: {
                  content: rawLatexJson
                }
              }
            ]
          })
        );
        return;
      }

      // 2. SymPy Math Code Generation prompt (fail once on syntax error to test 1-shot self-repair!)
      if (sys.includes('SymPy/Python 符号数学求解代码生成器')) {
        state.mathCodeGenCalls += 1;
        if (state.mathCodeGenCalls === 1 && !userText.includes('报错信息')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              model: 'mock-codegen',
              choices: [
                {
                  finish_reason: 'stop',
                  message: {
                    content: JSON.stringify({
                      needCode: true,
                      code: 'import sympy as sp\nRESULT = undefined_var + 1',
                      reasoning: '故意触发一次自愈重试'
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
            model: 'mock-codegen',
            choices: [
              {
                finish_reason: 'stop',
                message: {
                  content: JSON.stringify({
                    needCode: true,
                    code: DEFAULT_MATH_TEST_CODE,
                    reasoning: '计算四阶行列式并提取 x^3 系数'
                  })
                }
              }
            ]
          })
        );
        return;
      }

      // 3. Truncation Rescue prompt
      if (sys.includes('答案收束提取助手')) {
        state.rescueCalls += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            model: 'mock-rescuer',
            choices: [
              {
                finish_reason: 'stop',
                message: {
                  content: JSON.stringify({
                    reasoning: '从推导过程提取最终系数 -2',
                    answers: ['-2'],
                    confidence: 0.92,
                    explanation: '截断抢救成功'
                  })
                }
              }
            ]
          })
        );
        return;
      }

      // 4. Text-only Provider A (qwen-max style)
      if (url.pathname === '/text-a/v1/chat/completions') {
        if (hasImages) state.textOnlySawImageUrl = true;
        if (userText.includes('[本地 Python/SymPy 精确计算结果]') && userText.includes('-2')) {
          state.sawSympyResultInSolver = true;
        }
        // Special truncation test trigger
        if (userText.includes('触发长度截断抢救')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              model: 'mock-thinking-truncated',
              choices: [
                {
                  finish_reason: 'length',
                  message: {
                    reasoning_content:
                      '逐步展开四阶行列式，按第四行展开得到含 x^3 的项为 -2*x^3，因此 x^3 的系数确定为 -2，对应选项 B。',
                    content: ''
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
            model: 'mock-qwen-max',
            choices: [
              {
                finish_reason: 'stop',
                message: {
                  content: JSON.stringify({
                    reasoning: 'SymPy 精确计算结果为 -2，匹配选项 B。',
                    answers: ['-2'],
                    confidence: 0.96,
                    explanation: 'x^3 系数为 -2'
                  })
                }
              }
            ]
          })
        );
        return;
      }

      // 5. Vision Provider B (KIMI style returning Markdown prose!)
      if (url.pathname === '/vision-b/v1/chat/completions') {
        if (userText.includes('[本地 Python/SymPy 精确计算结果]') && userText.includes('-2')) {
          state.sawSympyResultInSolver = true;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            model: 'mock-kimi-vision',
            choices: [
              {
                finish_reason: 'stop',
                message: {
                  content: '根据 SymPy 计算验证，**答案：B. \\(-2\\)**，即系数为 $-2$。'
                }
              }
            ]
          })
        );
        return;
      }

      // 6. Slow Provider C (1500ms delay -> aborted by early-exit quorum!)
      if (url.pathname === '/slow-c/v1/chat/completions') {
        const timer = setTimeout(() => {
          if (!res.writableEnded) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                model: 'mock-slow-c',
                choices: [
                  {
                    finish_reason: 'stop',
                    message: {
                      content: '{"reasoning":"slow","answers":["-1"],"confidence":0.8}'
                    }
                  }
                ]
              })
            );
          }
        }, 1500);
        req.on('close', () => {
          if (!res.writableEnded) {
            state.slowAborted = true;
            clearTimeout(timer);
          }
        });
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

describe('4-Layer Math & Vision Architecture Integration', () => {
  let tempDir: string;
  let appInstance: AppInstance;
  let httpServer: ReturnType<typeof serve>;
  let serverUrl: string;
  let mockServer: { server: Server; baseUrl: string };
  let providerAId: string;
  let providerBId: string;
  let providerCId: string;

  const state: FourLayerMockState = {
    visionTranscribeCalls: 0,
    textOnlySawImageUrl: false,
    mathCodeGenCalls: 0,
    sawSympyResultInSolver: false,
    sawReasoningEffort: null,
    rejectedEffortOnce: false,
    rescueCalls: 0,
    slowAborted: false
  };

  beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'ocs-4layer-'));
    mockServer = await startFourLayerMockServer(state);
    appInstance = createApp({
      host: '127.0.0.1',
      port: 0,
      dataDir: tempDir,
      dbPath: join(tempDir, '4layer.db')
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

    // Provider A: text-only Qwen-Max style (priority 10, supportsVision=false, reasoningEffort='low')
    const rA = await fetch(`${serverUrl}/api/providers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Text-Only Qwen Max',
        kind: 'openai-compatible',
        priority: 10,
        baseUrl: `${mockServer.baseUrl}/text-a/v1`,
        apiKey: 'sk-a-123',
        model: 'qwen-max',
        reasoningEffort: 'low'
      })
    });
    const pA = ((await rA.json()) as { provider: ProviderDto }).provider;
    providerAId = pA.id;
    expect(pA.supportsVision).toBe(false);
    expect(pA.maxTokens).toBe(2048);

    // Provider B: Vision KIMI style (priority 20, supportsVision=true)
    const rB = await fetch(`${serverUrl}/api/providers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Vision KIMI',
        kind: 'openai-compatible',
        priority: 20,
        baseUrl: `${mockServer.baseUrl}/vision-b/v1`,
        apiKey: 'sk-b-123',
        model: 'kimi-k2.5',
        supportsVision: true
      })
    });
    providerBId = ((await rB.json()) as { provider: ProviderDto }).provider.id;

    // Provider C: Slow straggler (priority 30, 1500ms)
    const rC = await fetch(`${serverUrl}/api/providers`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Slow Model C',
        kind: 'openai-compatible',
        priority: 30,
        baseUrl: `${mockServer.baseUrl}/slow-c/v1`,
        apiKey: 'sk-c-123',
        model: 'step-5',
        supportsVision: true
      })
    });
    providerCId = ((await rC.json()) as { provider: ProviderDto }).provider.id;
  });

  afterAll(async () => {
    if ('closeAllConnections' in httpServer && typeof httpServer.closeAllConnections === 'function') {
      httpServer.closeAllConnections();
    }
    mockServer.server.closeAllConnections();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    await new Promise<void>((resolve) => mockServer.server.close(() => resolve()));
    appInstance.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('exposes GET /api/math/status and POST /api/math/test with local Python+SymPy', async () => {
    const status = (await fetch(`${serverUrl}/api/math/status`).then((r) =>
      r.json()
    )) as MathSandboxStatus;
    expect(status.available).toBe(true);
    expect(status.packages.sympy).toBeTruthy();

    const testRes = (await fetch(`${serverUrl}/api/math/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    }).then((r) => r.json())) as MathTestResult;
    expect(testRes.ok).toBe(true);
    expect(testRes.result).toBe('-2');
  });

  it('runs Vision OCR -> SymPy self-repair -> Early-Exit Quorum Consensus -> Reverse [图片3] mapping and persists v3 traces', async () => {
    await fetch(`${serverUrl}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        routingMode: 'consensus',
        consensusMinModels: 3,
        consensusEarlyExit: true,
        consensusQuorum: 2,
        visionTranscribeEnabled: true,
        mathSandboxEnabled: true,
        webSearchMode: 'off'
      })
    });

    const started = Date.now();
    const res = (await fetch(`${serverUrl}/api/playground/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'https://img.example.edu.cn/F7B40E7C.png',
        type: 'single',
        options: 'A. https://img.example.edu.cn/o1.png\nB. https://img.example.edu.cn/o2.png\nC. https://img.example.edu.cn/o3.png\nD. https://img.example.edu.cn/o4.png',
        images: [TINY_PNG_A, TINY_PNG_B],
        suggestion_title: '[图片1]',
        suggestion_options: 'A. [图片2]\nB. [图片3]\nC. [图片4]\nD. [图片5]',
        skipCache: true
      })
    }).then((r) => r.json())) as PlaygroundTraceResult;
    const elapsed = Date.now() - started;

    // 1. Vision Transcription ran ONCE on vision-capable provider; text-only Qwen Max never received image_url!
    expect(state.visionTranscribeCalls).toBe(1);
    expect(state.textOnlySawImageUrl).toBe(false);
    expect(res.visionTrace?.triggered).toBe(true);
    expect(res.visionTrace?.providerId).toBe(providerBId);
    expect(res.visionTrace?.isMathOrCalculation).toBe(true);

    // 2. SymPy Sandbox ran with 1-shot self-repair and injected exact result "-2"
    expect(res.mathTrace?.triggered).toBe(true);
    expect(res.mathTrace?.needCode).toBe(true);
    expect(res.mathTrace?.retried).toBe(true);
    expect(res.mathTrace?.result).toBe('-2');
    expect(state.sawSympyResultInSolver).toBe(true);

    // 3. reasoning_effort was sent & auto-downgraded cleanly on 400
    expect(state.sawReasoningEffort).toBe('low');

    // 4. Early-Exit Quorum resolved on A + B (2/2 agreed on [图片3]) well before Slow C's 1500ms!
    const consensusMs =
      res.totalLatencyMs - (res.visionTrace?.latencyMs ?? 0) - (res.mathTrace?.latencyMs ?? 0);
    expect(res.consensus?.status).toBe('agreed');
    expect(res.consensus?.earlyExited).toBe(true);
    expect(consensusMs).toBeLessThan(1200);
    expect(elapsed).toBeLessThan((res.mathTrace?.latencyMs ?? 0) + 1200);

    // 5. Reverse-mapped deterministically to clickable OCS token "[图片3]"!
    expect(res.formattedResult.answer).toBe('[图片3]');
    expect(res.handlerEvaluation.ok).toBe(true);
    expect(res.handlerEvaluation.output).toEqual([
      'https://img.example.edu.cn/F7B40E7C.png',
      '[图片3]',
      { ai: true, cache: false }
    ]);

    // 6. Persisted visionTrace & mathTrace in SQLite v3 query_logs
    const logRes = (await fetch(`${serverUrl}/api/logs/${res.queryId}`).then((r) => r.json())) as {
      item: QueryLogItem;
    };
    expect(logRes.item.visionTrace?.triggered).toBe(true);
    expect(logRes.item.mathTrace?.result).toBe('-2');
    expect(logRes.item.consensus?.earlyExited).toBe(true);
  });

  it('rescues truncated finish_reason=length responses and skips pure-image search & non-vision models cleanly', async () => {
    await fetch(`${serverUrl}/api/settings`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        routingMode: 'priority',
        mathSandboxEnabled: false,
        webSearchMode: 'off'
      })
    });

    // 1. Truncation rescue test
    const rescueRes = (await fetch(`${serverUrl}/api/playground/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '触发长度截断抢救：求四阶行列式 x^3 的系数',
        type: 'single',
        options: ['A. -1', 'B. -2', 'C. 1', 'D. 2'],
        skipCache: true
      })
    }).then((r) => r.json())) as PlaygroundTraceResult;

    expect(state.rescueCalls).toBeGreaterThanOrEqual(1);
    expect(rescueRes.formattedResult.answer).toBe('-2');
    expect(rescueRes.providerAttempts[0]?.finishReason).toBe('length');
    expect(rescueRes.providerAttempts[0]?.rescued).toBe(true);

    // 2. Pure-image question with skipVisionTranscribe=true + forceWebSearch=true:
    //    - Web Search skips cleanly (reason='skipped_no_text', no error)
    //    - Text-only Provider A skips cleanly instead of blind hallucinating -> falls through to Vision Provider B!
    await fetch(`${serverUrl}/api/providers/${providerCId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: false })
    });

    const pureImgRes = (await fetch(`${serverUrl}/api/playground/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'https://img.example.edu.cn/ONLY_IMG.png',
        type: 'single',
        options: 'A. -1\nB. -2\nC. 1\nD. 2',
        images: [TINY_PNG_A],
        suggestion_title: '[图片1]',
        skipCache: true,
        skipVisionTranscribe: true,
        forceWebSearch: true
      })
    }).then((r) => r.json())) as PlaygroundTraceResult;

    expect(pureImgRes.searchTrace?.triggered).toBe(false);
    expect(pureImgRes.searchTrace?.reason).toBe('skipped_no_text');
    expect(pureImgRes.providerAttempts[0]?.providerId).toBe(providerAId);
    expect(pureImgRes.providerAttempts[0]?.status).toBe('miss');
    expect(pureImgRes.providerAttempts[0]?.error).toContain('不支持图片视觉识别');
    expect(pureImgRes.providerAttempts[1]?.providerId).toBe(providerBId);
    expect(pureImgRes.formattedResult.answer).toBe('-2');
  });
});
