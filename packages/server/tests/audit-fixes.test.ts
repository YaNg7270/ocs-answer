import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { providerCreateSchema, type ConsensusVote } from '@ocs-answer/shared';
import { createApp, type AppInstance } from '../src/app.js';
import {
  canonicalizeAnswerKey,
  inferModelFamily,
  tallyConsensusVotes
} from '../src/engine/consensus.js';
import { formatProviderAnswer } from '../src/engine/formatter.js';
import { extractMathJson } from '../src/engine/math-sandbox.js';
import { normalizeMathComparable, parseOptions } from '../src/engine/sanitizer.js';
import {
  parseMarkdownVisionFallback,
  reverseMapAnswerPartsToOriginalTokens
} from '../src/engine/vision.js';

const TINY_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';

describe('Audit Fixes — Unit Regression Tests (Fixes 1, 2, 3, 5)', () => {
  it('Fix 1a: normalizeMathComparable preserves signs/operators and unifies LaTeX ↔ Unicode', () => {
    // Signs & operators strictly preserved
    expect(normalizeMathComparable('2')).toBe('2');
    expect(normalizeMathComparable('-2')).toBe('-2');
    expect(normalizeMathComparable('2')).not.toBe(normalizeMathComparable('-2'));
    expect(normalizeMathComparable('a=2, b=0')).not.toBe(normalizeMathComparable('a=-2, b=0'));
    expect(normalizeMathComparable('a=-2，b=0')).toBe(normalizeMathComparable('a=-2, b=0'));
    expect(normalizeMathComparable('a = −2、b = 0')).toBe(normalizeMathComparable('a=-2, b=0'));
    expect(normalizeMathComparable('0.5')).toBe('0.5');
    expect(normalizeMathComparable('-0.5')).toBe('-0.5');
    expect(normalizeMathComparable('n!')).toBe('n!');
    expect(normalizeMathComparable('n!')).not.toBe(normalizeMathComparable('n'));
    expect(normalizeMathComparable('$-E-\\frac{1}{2}A$')).toBe('-e-1/2a');
    expect(normalizeMathComparable('$E+\\frac{1}{2}A$')).toBe('e+1/2a');

    // LaTeX ↔ Unicode equivalence
    expect(normalizeMathComparable('$k\\neq 0$ 且 $k\\neq -3$')).toBe(
      normalizeMathComparable('k≠0 且 k≠-3')
    );
    expect(normalizeMathComparable('$lm\\neq 1$')).toBe(normalizeMathComparable('lm≠1'));
    expect(normalizeMathComparable('$a\\ne b$ 且 $a+2b=0$')).toBe(
      normalizeMathComparable('a≠b 且 a+2b=0')
    );
    expect(
      normalizeMathComparable(
        '\\(\\alpha_1 + \\alpha_2, \\alpha_2 + \\alpha_3, \\alpha_3 + \\alpha_4, \\alpha_4 - \\alpha_1\\) 线性无关'
      )
    ).toBe(
      normalizeMathComparable('α_1 + α_2, α_2 + α_3, α_3 + α_4, α_4 - α_1 线性无关')
    );
    expect(normalizeMathComparable('\\(R(\\alpha)\\le r+t\\)')).toBe(
      normalizeMathComparable('R(α) ≤ r + t')
    );
    expect(normalizeMathComparable('$x \\ge 0, y \\in \\infty$')).toBe(
      normalizeMathComparable('x >= 0, y ∈ ∞')
    );
  });

  it('Fix 1b: B#30 sign-collision regression in formatter & vision reverse-map', () => {
    const textOpts = parseOptions('A. a=2, b=0\nB. a=-2, b=0\nC. a=0, b=2\nD. a=0, b=-2');
    for (const rawAns of [
      '{"answers":["a=-2，b=0"],"confidence":0.99}',
      '{"answers":["a = −2、b = 0"],"confidence":0.99}',
      '{"answers":["B. a=-2, b=0"],"confidence":0.99}',
      '{"answers":["(B) a=-2, b=0"],"confidence":0.99}',
      '{"answers":["选B"],"confidence":0.99}'
    ]) {
      const formatted = formatProviderAnswer({
        rawText: rawAns,
        questionType: 'single',
        options: textOpts,
        multiAnswerSeparator: '#'
      });
      expect(formatted.answer).toBe('a=-2, b=0');
    }

    // Exact B#30 image optionMap scenario
    const b30Map = [
      { label: 'A', originalToken: '[图片2]', transcribedText: '$a=2, b=0$' },
      { label: 'B', originalToken: '[图片3]', transcribedText: '$a=-2, b=0$' },
      { label: 'C', originalToken: '[图片4]', transcribedText: '$a=0, b=2$' },
      { label: 'D', originalToken: '[图片5]', transcribedText: '$a=0, b=-2$' }
    ];
    for (const part of ['a=-2，b=0', 'a=-2、b=0', 'a = −2, b = 0', 'B. a=-2, b=0', '(B) a=-2, b=0', '选B', 'B']) {
      expect(reverseMapAnswerPartsToOriginalTokens([part], b30Map, 'single', '#').answer).toBe(
        '[图片3]'
      );
    }
    // Positive option A still maps cleanly to [图片2]
    expect(reverseMapAnswerPartsToOriginalTokens(['a=2, b=0'], b30Map, 'single', '#').answer).toBe(
      '[图片2]'
    );
  });

  it('Fix 1c: LaTeX ↔ Unicode reverse-mapping on B#26, B#35, B#38, B#60 and safe (a)(b-c) math expr', () => {
    const b26Map = [
      { label: 'A', originalToken: '[图片2]', transcribedText: '$k=0$' },
      { label: 'B', originalToken: '[图片3]', transcribedText: '$k=-3$' },
      { label: 'C', originalToken: '[图片4]', transcribedText: '$k\\neq 0$' },
      { label: 'D', originalToken: '[图片5]', transcribedText: '$k\\neq 0$ 且 $k\\neq -3$' }
    ];
    expect(reverseMapAnswerPartsToOriginalTokens(['k≠0 且 k≠-3'], b26Map, 'single', '#').answer).toBe(
      '[图片5]'
    );

    const b35Map = [
      { label: 'A', originalToken: '[图片2]', transcribedText: '$lm=0$' },
      { label: 'B', originalToken: '[图片3]', transcribedText: '$lm=1$' },
      { label: 'C', originalToken: '[图片4]', transcribedText: '$lm\\neq 1$' },
      { label: 'D', originalToken: '[图片5]', transcribedText: '$lm\\neq 0$' }
    ];
    expect(reverseMapAnswerPartsToOriginalTokens(['lm≠1'], b35Map, 'single', '#').answer).toBe(
      '[图片4]'
    );

    const b38Map = [
      {
        label: 'A',
        originalToken: '[图片2]',
        transcribedText: '\\(\\alpha_1 + \\alpha_2, \\alpha_2 + \\alpha_3, \\alpha_3 + \\alpha_4, \\alpha_4 + \\alpha_1\\) 线性无关'
      },
      {
        label: 'C',
        originalToken: '[图片4]',
        transcribedText: '\\(\\alpha_1 + \\alpha_2, \\alpha_2 + \\alpha_3, \\alpha_3 + \\alpha_4, \\alpha_4 - \\alpha_1\\) 线性无关'
      }
    ];
    expect(
      reverseMapAnswerPartsToOriginalTokens(
        ['α_1 + α_2, α_2 + α_3, α_3 + α_4, α_4 - α_1 线性无关'],
        b38Map,
        'single',
        '#'
      ).answer
    ).toBe('[图片4]');

    const b60Map = [
      { label: 'A', originalToken: '[图片2]', transcribedText: '$a=b$ 或 $a+2b=0$' },
      { label: 'C', originalToken: '[图片4]', transcribedText: '$a\\ne b$ 且 $a+2b=0$' }
    ];
    expect(reverseMapAnswerPartsToOriginalTokens(['a≠b 且 a+2b=0'], b60Map, 'single', '#').answer).toBe(
      '[图片4]'
    );

    // Math expression starting with lowercase "(a)" must NOT falsely match Option A label!
    const factorMap = [
      { label: 'A', originalToken: '[图片2]', transcribedText: '$(b)(a-c)$' },
      { label: 'B', originalToken: '[图片3]', transcribedText: '$(a)(b-c)$' }
    ];
    expect(reverseMapAnswerPartsToOriginalTokens(['(a)(b-c)'], factorMap, 'single', '#').answer).toBe(
      '[图片3]'
    );
  });

  it('Fix 1d: B#19 consensus canonicalizeAnswerKey never collides "2" with "-2"', () => {
    const keyPos = canonicalizeAnswerKey(['2'], 'single');
    const keyNeg = canonicalizeAnswerKey(['-2'], 'single');
    expect(keyPos).toBe('2');
    expect(keyNeg).toBe('-2');
    expect(keyPos).not.toBe(keyNeg);

    const votes: ConsensusVote[] = [
      {
        providerId: 'p1',
        providerName: 'DeepSeek',
        answer: '2',
        answerParts: ['2'],
        canonicalKey: keyPos,
        confidence: 0.99,
        latencyMs: 1200
      },
      {
        providerId: 'p2',
        providerName: 'Qwen Max',
        answer: '-2',
        answerParts: ['-2'],
        canonicalKey: keyNeg,
        confidence: 0.95,
        latencyMs: 2500
      }
    ];
    const tally = tallyConsensusVotes(votes);
    expect(tally.isAgreed).toBe(false);
    expect(tally.agreementRatio).toBe(0.5);
  });

  it('Fix 2a: extractMathJson extracts fenced python/py and generic math blocks, rejects prose without code', () => {
    const pyBlock = extractMathJson('下面用 SymPy 验证：\n```py\nimport sympy as sp\nRESULT = -2\n```');
    expect(pyBlock).not.toBeNull();
    expect(pyBlock!.needCode).toBe(true);
    expect(pyBlock!.code).toContain('RESULT = -2');

    const genericBlock = extractMathJson(
      '```\nimport sympy as sp\nM = sp.Matrix([[1,2],[3,4]])\nRESULT = M.det()\n```'
    );
    expect(genericBlock).not.toBeNull();
    expect(genericBlock!.needCode).toBe(true);
    expect(genericBlock!.code).toContain('M.det()');

    // Pure Chinese prose without code returns null (triggering fast fallback)
    expect(extractMathJson('答案：**B. 1**\n解析：由行变换可知矩阵秩为 2。')).toBeNull();
  });

  it('Fix 3a: parseMarkdownVisionFallback rejects leaked OCR solutions & incomplete image-option parses', () => {
    const imgOpts = parseOptions('A. [图片2]\nB. [图片3]\nC. [图片4]\nD. [图片5]');

    // Exact leaked traces from DB (B#4, B#52, B#57)
    const leakB4 =
      '答案：**B. A的列向量组线性无关**\n理由：齐次线性方程组 \\(AX=0\\) 仅有零解，当且仅当系数矩阵列满秩。';
    const leakB52 =
      '**答案：B（1）**\n**解析：**\n矩阵 $A$ 是一个 $3\\times 3$ 矩阵，因此可以写成外积形式。';
    const leakB57 =
      '由行变换：\n\\[\nr_2-r_1=(0,1,0),\\qquad r_3-2r_1=(0,1,\\lambda-1)\n\\]\n可得 \\det A = \\lambda - 1。\n**答案：B. 1**';

    expect(parseMarkdownVisionFallback(leakB4, imgOpts)).toBeNull();
    expect(parseMarkdownVisionFallback(leakB52, parseOptions('A. 0\nB. 1\nC. 2\nD. 3'))).toBeNull();
    expect(parseMarkdownVisionFallback(leakB57, parseOptions('A. 2\nB. 1\nC. 0\nD. -1'))).toBeNull();

    // Missing transcribed options when input has 4 image options -> rejected
    const missingOpts = '**题干** 已知向量组线性无关，则下列正确的是';
    expect(parseMarkdownVisionFallback(missingOpts, imgOpts)).toBeNull();

    // Legitimate clean Markdown transcription -> accepted and strips "**题干**" prefix cleanly
    const cleanMd = [
      '**题干** 设两个向量组均线性相关，则',
      'A. 选项一',
      'B. 选项二',
      'C. 选项三',
      'D. 选项四'
    ].join('\n');
    const parsed = parseMarkdownVisionFallback(cleanMd, imgOpts);
    expect(parsed).not.toBeNull();
    expect(parsed!.stemText).toBe('设两个向量组均线性相关，则');
    expect(parsed!.optionMap.map((o) => o.transcribedText)).toEqual([
      '选项一',
      '选项二',
      '选项三',
      '选项四'
    ]);
  });

  it('Fix 5a: inferModelFamily accurately groups model families across proxy names', () => {
    expect(inferModelFamily('DeepSeek', 'deepseek-chat')).toBe('deepseek');
    expect(inferModelFamily('DeepSeek Proxy', 'deepseek-v3-proxy')).toBe('deepseek');
    expect(inferModelFamily('StepFun 5', 'step-5')).toBe('stepfun');
    expect(inferModelFamily('通义千问 DashScope Qwen Max', 'qwen-max')).toBe('qwen');
    expect(inferModelFamily('Kimi Proxy', 'custom/kimi-k2')).toBe('kimi');
    expect(inferModelFamily('Claude', 'claude-3-7-sonnet')).toBe('claude');
    expect(inferModelFamily('Gemini', 'gemini-2.5-pro')).toBe('gemini');
    expect(inferModelFamily('OpenAI', 'gpt-4o-mini')).toBe('openai');
    expect(inferModelFamily('Zhipu', 'glm-4-plus')).toBe('glm');
  });
});

describe('Audit Fixes — Integration Tests (Fixes 2, 3, 4, 5)', () => {
  let tempDir: string;
  let mockServer: Server;
  let mockBaseUrl: string;
  let app: AppInstance;

  const counters = {
    singleflightCalls: 0,
    ds1ConsensusCalls: 0,
    ds2ConsensusCalls: 0,
    stepfunConsensusCalls: 0,
    kimiConsensusCalls: 0,
    kimiAborted: false,
    leakedOcrCalls: 0,
    cleanOcrCalls: 0,
    brokenMathCalls: 0,
    fallbackMathCalls: 0,
    stepfunShouldError: false
  };

  beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'ocs-audit-fixes-'));

    mockServer = createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const rawBody = Buffer.concat(chunks).toString('utf8');
      const body = rawBody
        ? (JSON.parse(rawBody) as {
            messages?: Array<{ role: string; content: string | Array<{ type: string; text?: string }> }>;
          })
        : {};
      const sys = typeof body.messages?.[0]?.content === 'string' ? body.messages[0].content : '';

      // Vision OCR race test
      if (sys.includes('题目视觉转录器')) {
        if (url.pathname.startsWith('/ds-proxy')) {
          counters.leakedOcrCalls += 1;
          setTimeout(() => {
            if (!res.writableEnded) {
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(
                JSON.stringify({
                  model: 'deepseek-v3-proxy',
                  choices: [
                    {
                      message: {
                        content: '由行变换可得 det A = λ - 1 = 0。\n**答案：B. 1**'
                      }
                    }
                  ]
                })
              );
            }
          }, 20);
          return;
        }
        if (url.pathname.startsWith('/stepfun')) {
          counters.cleanOcrCalls += 1;
          setTimeout(() => {
            if (!res.writableEnded) {
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(
                JSON.stringify({
                  model: 'step-5',
                  choices: [
                    {
                      message: {
                        content: JSON.stringify({
                          stemText: '设矩阵 A 秩为 2，求 λ 的值',
                          options: [
                            { label: 'A', originalToken: '[图片2]', transcribedText: '2' },
                            { label: 'B', originalToken: '[图片3]', transcribedText: '1' },
                            { label: 'C', originalToken: '[图片4]', transcribedText: '0' },
                            { label: 'D', originalToken: '[图片5]', transcribedText: '-1' }
                          ],
                          isMathOrCalculation: true
                        })
                      }
                    }
                  ]
                })
              );
            }
          }, 90);
          return;
        }
      }

      // SymPy Math Sandbox codegen fallback test
      if (sys.includes('符号数学求解代码生成器')) {
        if (url.pathname.startsWith('/ds-proxy')) {
          counters.brokenMathCalls += 1;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              model: 'deepseek-v3-proxy',
              choices: [{ message: { content: '答案：**B. 1**（无 JSON 也无代码块）' } }]
            })
          );
          return;
        }
        counters.fallbackMathCalls += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            model: 'deepseek-chat',
            choices: [
              {
                message: {
                  content: '用 SymPy 求解：\n```python\nimport sympy as sp\nRESULT = sp.Integer(1)\n```'
                }
              }
            ]
          })
        );
        return;
      }

      // Singleflight test endpoint
      if (url.pathname.startsWith('/singleflight')) {
        counters.singleflightCalls += 1;
        setTimeout(() => {
          if (!res.writableEnded) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                model: 'deepseek-chat',
                choices: [
                  {
                    message: {
                      content: '{"answers":["北京"],"confidence":0.99,"explanation":"首都为北京"}'
                    }
                  }
                ]
              })
            );
          }
        }, 120);
        return;
      }

      // Cross-family consensus endpoints
      if (url.pathname.startsWith('/ds-official')) {
        counters.ds1ConsensusCalls += 1;
        setTimeout(() => {
          if (!res.writableEnded) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                model: 'deepseek-chat',
                choices: [{ message: { content: '{"answers":["1"],"confidence":0.99}' } }]
              })
            );
          }
        }, 20);
        return;
      }
      if (url.pathname.startsWith('/ds-proxy')) {
        counters.ds2ConsensusCalls += 1;
        setTimeout(() => {
          if (!res.writableEnded) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                model: 'deepseek-v3-proxy',
                choices: [{ message: { content: '{"answers":["1"],"confidence":0.95}' } }]
              })
            );
          }
        }, 30);
        return;
      }
      if (url.pathname.startsWith('/stepfun')) {
        counters.stepfunConsensusCalls += 1;
        setTimeout(() => {
          if (!res.writableEnded) {
            if (counters.stepfunShouldError) {
              res.writeHead(500, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: { message: 'StepFun temporary error' } }));
              return;
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                model: 'step-5',
                choices: [{ message: { content: '{"answers":["1"],"confidence":0.99}' } }]
              })
            );
          }
        }, 140);
        return;
      }
      if (url.pathname.startsWith('/kimi')) {
        counters.kimiConsensusCalls += 1;
        const timer = setTimeout(() => {
          if (!res.writableEnded) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(
              JSON.stringify({
                model: 'custom/kimi-k2',
                choices: [{ message: { content: '{"answers":["1"],"confidence":0.96}' } }]
              })
            );
          }
        }, 1500);
        req.on('close', () => {
          counters.kimiAborted = true;
          clearTimeout(timer);
        });
        return;
      }

      res.writeHead(404);
      res.end('Not found');
    });

    await new Promise<void>((resolve) => {
      mockServer.listen(0, '127.0.0.1', () => {
        const addr = mockServer.address() as AddressInfo;
        mockBaseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });

    app = createApp({ dataDir: tempDir });
  });

  afterAll(async () => {
    app.close();
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('Fix 4: coalesces 3 concurrent identical requests via singleflight (executes provider ONCE)', async () => {
    counters.singleflightCalls = 0;

    const p = app.ctx.providers.create(
      providerCreateSchema.parse({
        name: 'Singleflight DeepSeek',
        kind: 'openai-compatible',
        enabled: true,
        priority: 10,
        baseUrl: `${mockBaseUrl}/singleflight`,
        apiKey: 'sk-test',
        model: 'deepseek-chat'
      })
    );
    app.ctx.settings.update({
      routingMode: 'priority',
      mathSandboxEnabled: false,
      webSearchMode: 'off',
      autoCacheEnabled: true
    });

    const req = {
      title: '单飞并发合并测试题：中国的首都是哪里？',
      type: 'single',
      options: 'A. 北京\nB. 上海\nC. 广州\nD. 深圳',
      transport: 'post' as const
    };

    const [r1, r2, r3] = await Promise.all([
      app.ctx.orchestrator.answer(req),
      app.ctx.orchestrator.answer(req),
      app.ctx.orchestrator.answer(req)
    ]);

    expect(r1.ocsResponse.answer).toBe('北京');
    expect(r2.ocsResponse.answer).toBe('北京');
    expect(r3.ocsResponse.answer).toBe('北京');
    expect(new Set([r1.queryId, r2.queryId, r3.queryId]).size).toBe(3);
    // All 3 concurrent callers shared ONE upstream provider call
    expect(counters.singleflightCalls).toBe(1);

    // Subsequent call after completion hits local cache directly
    const r4 = await app.ctx.orchestrator.answer(req);
    expect(r4.status).toBe('hit_exact');
    expect(counters.singleflightCalls).toBe(1);

    app.ctx.providers.delete(p.id);
  });

  it('Fixes 2 + 3 + 5: rejects leaked OCR, falls back SymPy on prose failure, and enforces cross-family early-exit quorum', async () => {
    counters.ds1ConsensusCalls = 0;
    counters.ds2ConsensusCalls = 0;
    counters.stepfunConsensusCalls = 0;
    counters.kimiConsensusCalls = 0;
    counters.kimiAborted = false;
    counters.leakedOcrCalls = 0;
    counters.cleanOcrCalls = 0;
    counters.brokenMathCalls = 0;
    counters.fallbackMathCalls = 0;
    counters.stepfunShouldError = false;

    const pDs1 = app.ctx.providers.create(
      providerCreateSchema.parse({
        name: 'DeepSeek',
        kind: 'openai-compatible',
        enabled: true,
        priority: 10,
        baseUrl: `${mockBaseUrl}/ds-official`,
        apiKey: 'sk-ds1',
        model: 'deepseek-chat',
        supportsVision: false
      })
    );
    const pDs2 = app.ctx.providers.create(
      providerCreateSchema.parse({
        name: 'DeepSeek Proxy',
        kind: 'openai-compatible',
        enabled: true,
        priority: 20,
        baseUrl: `${mockBaseUrl}/ds-proxy`,
        apiKey: 'sk-ds2',
        model: 'deepseek-v3-proxy',
        supportsVision: true
      })
    );
    const pStep = app.ctx.providers.create(
      providerCreateSchema.parse({
        name: 'StepFun 5',
        kind: 'openai-compatible',
        enabled: true,
        priority: 30,
        baseUrl: `${mockBaseUrl}/stepfun`,
        apiKey: 'sk-step',
        model: 'step-5',
        supportsVision: true
      })
    );
    const pKimi = app.ctx.providers.create(
      providerCreateSchema.parse({
        name: 'Kimi Proxy',
        kind: 'openai-compatible',
        enabled: true,
        priority: 40,
        baseUrl: `${mockBaseUrl}/kimi`,
        apiKey: 'sk-kimi',
        model: 'custom/kimi-k2',
        supportsVision: false
      })
    );

    // Pin broken mathProviderId to DeepSeek Proxy to verify fast fallback -> fenced python -> SymPy!
    app.ctx.settings.update({
      routingMode: 'consensus',
      consensusMinModels: 4,
      consensusQuorum: 2,
      consensusEarlyExit: true,
      visionTranscribeEnabled: true,
      visionProviderId: '',
      mathSandboxEnabled: true,
      mathProviderId: pDs2.id,
      webSearchMode: 'off',
      maxRetries: 0
    });

    const result = await app.ctx.orchestrator.answer({
      title: '[图片1]',
      type: 'single',
      options: 'A. [图片2]\nB. [图片3]\nC. [图片4]\nD. [图片5]',
      images: [TINY_PNG],
      transport: 'post',
      skipCache: true
    });

    // Fix 3: Leaked fast OCR from DeepSeek Proxy was rejected; StepFun 5 won cleanly!
    expect(counters.leakedOcrCalls).toBe(1);
    expect(counters.cleanOcrCalls).toBe(1);
    expect(result.visionTrace?.providerName).toBe('StepFun 5');
    expect(result.visionTrace?.stemText).toBe('设矩阵 A 秩为 2，求 λ 的值');

    // Fix 2: Broken prose math provider fell back to DeepSeek, extracted ```python``` block, ran SymPy!
    expect(counters.brokenMathCalls).toBe(1);
    expect(counters.fallbackMathCalls).toBe(1);
    expect(result.mathTrace?.error).toBeUndefined();
    expect(result.mathTrace?.result).toBe('1');
    expect(result.mathTrace?.providerName).toBe('DeepSeek');

    // Fix 5: DeepSeek + DeepSeek Proxy (both 'deepseek') did NOT early-exit before StepFun 5 ('stepfun') finished,
    // and once StepFun 5 confirmed cross-family quorum, slow Kimi Proxy was early-exited!
    expect(result.ocsResponse.answer).toBe('[图片3]');
    expect(result.consensus?.earlyExited).toBe(true);
    const votedProviders = result.consensus?.votes.map((v) => v.providerName) ?? [];
    expect(votedProviders).toContain('DeepSeek');
    expect(votedProviders).toContain('DeepSeek Proxy');
    expect(votedProviders).toContain('StepFun 5');
    expect(votedProviders).not.toContain('Kimi Proxy');

    // Fix 5 fallback check: if the only other-family provider errors out, same-family quorum still settles without blocking
    app.ctx.providers.delete(pKimi.id);
    counters.stepfunShouldError = true;
    const fallbackResult = await app.ctx.orchestrator.answer({
      title: '跨家族退化不阻塞测试题：1+0=？',
      type: 'single',
      options: 'A. 2\nB. 1\nC. 0\nD. -1',
      transport: 'post',
      skipCache: true
    });
    expect(fallbackResult.ocsResponse.answer).toBe('1');
    expect(fallbackResult.consensus?.status).toBe('agreed');

    app.ctx.providers.delete(pDs1.id);
    app.ctx.providers.delete(pDs2.id);
    app.ctx.providers.delete(pStep.id);
  });
});
