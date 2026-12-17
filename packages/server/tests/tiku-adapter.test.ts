import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  PROVIDER_PRESETS,
  providerCreateSchema,
  type QueryLogListResponse,
  type TikuAdapterSearchResponse
} from '@ocs-answer/shared';
import { createApp, type AppInstance } from '../src/app.js';
import {
  extractAnswerString,
  questionTypeToTikuCode,
  renderJsonTemplate
} from '../src/providers/http-bank.js';
import { mapTikuAdapterTypeToQuestionType } from '../src/routes/tiku-adapter.js';

describe('Plan A + B Unit Tests — HTTP Bank Template, 2D Extractor, Preset & Type Mapping', () => {
  it('maps QuestionType to standard TikuAdapter numeric codes and back cleanly', () => {
    expect(questionTypeToTikuCode('single')).toBe(0);
    expect(questionTypeToTikuCode('multiple')).toBe(1);
    expect(questionTypeToTikuCode('completion')).toBe(2);
    expect(questionTypeToTikuCode('judgement')).toBe(3);
    expect(questionTypeToTikuCode('unknown')).toBe(-1);

    expect(mapTikuAdapterTypeToQuestionType(0)).toBe('single');
    expect(mapTikuAdapterTypeToQuestionType(1)).toBe('multiple');
    expect(mapTikuAdapterTypeToQuestionType(66)).toBe('multiple');
    expect(mapTikuAdapterTypeToQuestionType(2)).toBe('completion');
    expect(mapTikuAdapterTypeToQuestionType(4)).toBe('completion');
    expect(mapTikuAdapterTypeToQuestionType(8)).toBe('completion');
    expect(mapTikuAdapterTypeToQuestionType(3)).toBe('judgement');
    expect(mapTikuAdapterTypeToQuestionType('single')).toBe('single');
    expect(mapTikuAdapterTypeToQuestionType(undefined)).toBeUndefined();
  });

  it('renders JSON body templates supporting both quoted strings and unquoted/quoted raw JSON values', () => {
    const stringVars = {
      question: '什么是 "HTTP"\n协议？',
      type: 'single'
    };
    const rawJsonVars = {
      typeCode: '0',
      optionsJson: JSON.stringify(['超文本传输协议', '文件传输协议']),
      optionsRawJson: JSON.stringify(['A. 超文本传输协议', 'B. 文件传输协议']),
      imagesJson: JSON.stringify(['data:image/png;base64,AAA'])
    };

    // Unquoted raw JSON values (standard TikuAdapter preset bodyTemplate)
    const template1 = `{
      "question": "{{question}}",
      "options": {{optionsJson}},
      "optionsRaw": {{optionsRawJson}},
      "type": {{typeCode}},
      "images": {{imagesJson}}
    }`;
    const parsed1 = JSON.parse(renderJsonTemplate(template1, stringVars, rawJsonVars)) as Record<string, unknown>;
    expect(parsed1.question).toBe('什么是 "HTTP"\n协议？');
    expect(parsed1.options).toEqual(['超文本传输协议', '文件传输协议']);
    expect(parsed1.optionsRaw).toEqual(['A. 超文本传输协议', 'B. 文件传输协议']);
    expect(parsed1.type).toBe(0);
    expect(parsed1.images).toEqual(['data:image/png;base64,AAA']);

    // Quoted raw JSON placeholders ("{{optionsJson}}", "{{typeCode}}") safely unwrap without crashing JSON
    const template2 = `{"question":"{{question}}","options":"{{optionsJson}}","type":"{{typeCode}}","note":"code={{typeCode}}"}`;
    const parsed2 = JSON.parse(renderJsonTemplate(template2, stringVars, rawJsonVars)) as Record<string, unknown>;
    expect(parsed2.options).toEqual(['超文本传输协议', '文件传输协议']);
    expect(parsed2.type).toBe(0);
    expect(parsed2.note).toBe('code=0');
  });

  it('extractAnswerString preserves first non-empty 2D candidate array instead of flattening distinct sets', () => {
    expect(extractAnswerString([['选项A', '选项C'], ['备选B', '备选D']])).toBe('选项A#选项C');
    expect(extractAnswerString([[], ['北京'], ['南京']])).toBe('北京');
    expect(extractAnswerString([])).toBe('');
    expect(extractAnswerString(['TCP', 'UDP'])).toBe('TCP#UDP');
    expect(extractAnswerString('北京')).toBe('北京');
    expect(extractAnswerString(0)).toBe('0');
    expect(extractAnswerString(true)).toBe('true');
  });

  it('exposes the TikuAdapter preset alongside http-bank with valid JSON template', () => {
    const preset = PROVIDER_PRESETS.find((p) => p.id === 'tiku-adapter');
    const generic = PROVIDER_PRESETS.find((p) => p.id === 'http-bank');
    expect(preset).toBeDefined();
    expect(generic).toBeDefined();
    expect(preset!.kind).toBe('http-bank');
    expect(preset!.baseUrl).toBe('http://127.0.0.1:8060/adapter-service/search');
    const extra = preset!.extra as Record<string, string>;
    expect(extra.method).toBe('POST');
    expect(extra.contentType).toBe('json');
    expect(extra.answerPath).toBe('answer.bestAnswer,answer.allAnswer[0]');

    const rendered = renderJsonTemplate(
      extra.bodyTemplate!,
      { question: '测试题目' },
      { optionsJson: '["A1","B1"]', typeCode: '0' }
    );
    expect(JSON.parse(rendered)).toEqual({
      question: '测试题目',
      options: ['A1', 'B1'],
      type: 0
    });
  });
});

describe('Plan A + B Integration Tests — Upgraded HTTP Bank + /api/tiku-adapter/search', () => {
  let tempDir: string;
  let mockServer: Server;
  let mockBaseUrl: string;
  let app: AppInstance;

  const state = {
    tikuBankCalls: 0,
    lastTikuBankBody: null as Record<string, unknown> | null,
    llmCalls: 0,
    gateBankSuccessCode: 0,
    gateBankBoolSuccess: true
  };

  beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'ocs-tiku-adapter-'));

    mockServer = createServer(async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const rawBody = Buffer.concat(chunks).toString('utf8');
      const body = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {};

      // Mock External TikuAdapter server
      if (url.pathname === '/adapter-service/search') {
        state.tikuBankCalls += 1;
        state.lastTikuBankBody = body;
        const q = String(body.question ?? '');

        // Hit 1: Single choice via bestAnswer empty -> fallback to allAnswer[0]
        if (q.includes('外部题库命中单选')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              question: q,
              type: body.type,
              options: body.options,
              answer: {
                bestAnswer: [],
                allAnswer: [['北京'], ['备选城市']]
              }
            })
          );
          return;
        }

        // Hit 2: Multiple choice returned directly as 2D allAnswer with 2 distinct candidate sets
        if (q.includes('外部题库多选二维数组')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              question: q,
              type: body.type,
              options: body.options,
              answer: {
                bestAnswer: [],
                allAnswer: [
                  ['TCP', 'UDP'],
                  ['HTTP', 'DNS']
                ]
              }
            })
          );
          return;
        }

        // Miss: triggers seamless fallback to LLM consensus!
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            question: q,
            type: body.type,
            options: body.options,
            answer: {
              bestAnswer: [],
              allAnswer: []
            }
          })
        );
        return;
      }

      // Mock Custom JSON Bank with numeric code=0 or boolean success=true gate
      if (url.pathname === '/custom-bank/num-gate') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            code: state.gateBankSuccessCode,
            result: { answers: ['精确答案'] }
          })
        );
        return;
      }
      if (url.pathname === '/custom-bank/bool-gate') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            result: { success: state.gateBankBoolSuccess, answer: '布尔校验答案' }
          })
        );
        return;
      }

      // Mock LLM Fallback Providers (2 distinct families for consensus)
      if (url.pathname.startsWith('/llm-')) {
        state.llmCalls += 1;
        const messages = (body.messages ?? []) as Array<{ role: string; content: string }>;
        const userText = messages.map((m) => m.content).join('\n');

        let answers = ['未知'];
        if (userText.includes('外部未命中走大模型')) {
          answers = ['上海'];
        } else if (userText.includes('哪些属于传输层协议')) {
          answers = ['TCP', 'UDP'];
        } else if (userText.includes('微积分的两位创始人')) {
          answers = ['牛顿', '莱布尼茨'];
        } else if (userText.includes('水的沸点')) {
          answers = ['对'];
        } else if (userText.includes('中国的首都')) {
          answers = ['北京'];
        } else if (userText.includes('必定未命中题目')) {
          answers = [];
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            model: url.pathname.includes('deepseek') ? 'deepseek-chat' : 'step-5',
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    answers,
                    confidence: answers.length > 0 ? 0.98 : 0,
                    explanation: 'Mock LLM answer'
                  })
                }
              }
            ]
          })
        );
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

  it('Plan A: http-bank sends TikuAdapter JSON template, handles fallback answerPath & 2D arrays, auto-caches on hit, and falls back to LLM on miss', async () => {
    const tikuPreset = PROVIDER_PRESETS.find((p) => p.id === 'tiku-adapter')!;
    const pBank = app.ctx.providers.create(
      providerCreateSchema.parse({
        name: 'External TikuAdapter',
        kind: 'http-bank',
        enabled: true,
        priority: 10,
        baseUrl: `${mockBaseUrl}/adapter-service/search`,
        extra: { ...tikuPreset.extra }
      })
    );
    const pLlm1 = app.ctx.providers.create(
      providerCreateSchema.parse({
        name: 'DeepSeek',
        kind: 'openai-compatible',
        enabled: true,
        priority: 20,
        baseUrl: `${mockBaseUrl}/llm-deepseek`,
        apiKey: 'sk-ds',
        model: 'deepseek-chat'
      })
    );
    const pLlm2 = app.ctx.providers.create(
      providerCreateSchema.parse({
        name: 'StepFun 5',
        kind: 'openai-compatible',
        enabled: true,
        priority: 30,
        baseUrl: `${mockBaseUrl}/llm-stepfun`,
        apiKey: 'sk-sf',
        model: 'step-5'
      })
    );

    app.ctx.settings.update({
      routingMode: 'consensus',
      httpBankFirst: true,
      autoCacheEnabled: true,
      mathSandboxEnabled: false,
      webSearchMode: 'off',
      maxRetries: 0
    });

    // 1. Hit external TikuAdapter bank via fallback path answer.allAnswer[0] -> zero LLM calls + auto-cached!
    state.tikuBankCalls = 0;
    state.llmCalls = 0;
    const hitRes = await app.ctx.orchestrator.answer({
      title: '外部题库命中单选：首都是？',
      type: 'single',
      options: 'A. 北京\nB. 上海\nC. 广州',
      transport: 'post'
    });
    expect(hitRes.ocsResponse.answer).toBe('北京');
    expect(hitRes.formattedResult.cachedToBank).toBe(true);
    expect(state.tikuBankCalls).toBe(1);
    expect(state.llmCalls).toBe(0);
    expect(state.lastTikuBankBody).toEqual({
      question: '外部题库命中单选：首都是？',
      options: ['北京', '上海', '广州'],
      type: 0
    });

    // Repeat query hits local cache directly (zero external bank calls)
    const cachedRes = await app.ctx.orchestrator.answer({
      title: '外部题库命中单选：首都是？',
      type: 'single',
      options: 'A. 北京\nB. 上海\nC. 广州',
      transport: 'post'
    });
    expect(cachedRes.status).toBe('hit_exact');
    expect(state.tikuBankCalls).toBe(1);

    // 2. Multiple choice 2D array extraction (answerPath: answer.allAnswer without [0])
    app.ctx.providers.update(pBank.id, {
      extra: {
        ...tikuPreset.extra,
        answerPath: 'answer.bestAnswer,answer.allAnswer'
      }
    });
    const multiHit = await app.ctx.orchestrator.answer({
      title: '外部题库多选二维数组：传输层协议？',
      type: 'multiple',
      options: ['TCP', 'HTTP', 'UDP', 'DNS'],
      transport: 'post',
      skipCache: true
    });
    expect(multiHit.ocsResponse.answer).toBe('TCP#UDP');
    expect(multiHit.ocsResponse.answers).toEqual(['TCP', 'UDP']);
    expect(state.lastTikuBankBody).toEqual({
      question: '外部题库多选二维数组：传输层协议？',
      options: ['TCP', 'HTTP', 'UDP', 'DNS'],
      type: 1
    });

    // 3. Miss on external TikuAdapter -> falls back seamlessly to LLM consensus!
    state.llmCalls = 0;
    const fallbackRes = await app.ctx.orchestrator.answer({
      title: '外部未命中走大模型：东方明珠在哪？',
      type: 'single',
      options: ['北京', '上海', '深圳'],
      transport: 'post',
      skipCache: true
    });
    expect(fallbackRes.ocsResponse.answer).toBe('上海');
    expect(state.llmCalls).toBe(2);
    expect(fallbackRes.consensus?.status).toBe('agreed');

    // 4. Verify numeric (code: 0) & boolean (result.success: true) successCheckPath gates
    const pNumGate = app.ctx.providers.create(
      providerCreateSchema.parse({
        name: 'Num Gate Bank',
        kind: 'http-bank',
        enabled: true,
        priority: 5,
        baseUrl: `${mockBaseUrl}/custom-bank/num-gate`,
        extra: {
          method: 'POST',
          contentType: 'json',
          bodyTemplate: '{"q":"{{question}}"}',
          answerPath: 'result.answers',
          successCheckPath: 'code',
          successCheckValue: '0'
        }
      })
    );
    app.ctx.providers.update(pBank.id, { enabled: false });
    app.ctx.providers.update(pLlm1.id, { enabled: false });
    app.ctx.providers.update(pLlm2.id, { enabled: false });

    state.gateBankSuccessCode = 1;
    const gateFail = await app.ctx.orchestrator.answer({
      title: '数字门控失败题',
      type: 'single',
      transport: 'post',
      skipCache: true
    });
    expect(gateFail.ocsResponse.success).toBe(false);

    state.gateBankSuccessCode = 0;
    const gatePass = await app.ctx.orchestrator.answer({
      title: '数字门控成功题',
      type: 'single',
      transport: 'post',
      skipCache: true
    });
    expect(gatePass.ocsResponse.answer).toBe('精确答案');

    const pBoolGate = app.ctx.providers.create(
      providerCreateSchema.parse({
        name: 'Bool Gate Bank',
        kind: 'http-bank',
        enabled: true,
        priority: 4,
        baseUrl: `${mockBaseUrl}/custom-bank/bool-gate`,
        extra: {
          method: 'POST',
          contentType: 'json',
          bodyTemplate: '{"q":"{{question}}"}',
          answerPath: 'result.answer',
          successCheckPath: 'result.success',
          successCheckValue: 'true'
        }
      })
    );
    app.ctx.providers.update(pNumGate.id, { enabled: false });

    state.gateBankBoolSuccess = false;
    const boolFail = await app.ctx.orchestrator.answer({
      title: '布尔门控失败题',
      type: 'single',
      transport: 'post',
      skipCache: true
    });
    expect(boolFail.ocsResponse.success).toBe(false);

    state.gateBankBoolSuccess = true;
    const boolPass = await app.ctx.orchestrator.answer({
      title: '布尔门控成功题',
      type: 'single',
      transport: 'post',
      skipCache: true
    });
    expect(boolPass.ocsResponse.answer).toBe('布尔校验答案');

    // Restore clean LLM providers for Plan B tests
    app.ctx.providers.delete(pBoolGate.id);
    app.ctx.providers.delete(pNumGate.id);
    app.ctx.providers.delete(pBank.id);
    app.ctx.providers.update(pLlm1.id, { enabled: true });
    app.ctx.providers.update(pLlm2.id, { enabled: true });
  });

  it('Plan B: HEAD/GET/POST /api/tiku-adapter/search matches exact TikuAdapter + defaultQuestionResolve wire contract across all 4 types, auth & miss', async () => {
    // 1. HEAD probe (zero side effects)
    const logsBeforeHead = app.ctx.logs.list({ page: 1, pageSize: 50 }).total;
    const headRes = await app.app.request('/api/tiku-adapter/search', { method: 'HEAD' });
    expect(headRes.status).toBe(200);
    expect(app.ctx.logs.list({ page: 1, pageSize: 50 }).total).toBe(logsBeforeHead);

    // 2. GET discovery probe
    const getRes = await app.app.request('/api/tiku-adapter/search');
    expect(getRes.status).toBe(200);
    const getJson = (await getRes.json()) as Record<string, unknown>;
    expect(getJson.ok).toBe(true);
    expect(getJson.protocol).toBe('tiku-adapter');

    // Helper simulating userscript's defaultQuestionResolve consuming res.answer.allAnswer (string[][])
    const resolveLikeUserscript = (res: TikuAdapterSearchResponse): string[] => {
      expect(Array.isArray(res.answer.allAnswer)).toBe(true);
      for (const candidate of res.answer.allAnswer) {
        expect(Array.isArray(candidate)).toBe(true);
        if (candidate.length > 0) return candidate;
      }
      return [];
    };

    // 3. Single choice (type: 0) with ?wannengDisable=1 query param
    const singleRes = await app.app.request('/api/tiku-adapter/search?wannengDisable=1', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        question: '中国的首都是哪里？',
        options: ['北京', '上海', '广州', '深圳'],
        type: 0,
        plat: 0
      })
    });
    expect(singleRes.status).toBe(200);
    const singleJson = (await singleRes.json()) as TikuAdapterSearchResponse;
    expect(singleJson.type).toBe(0);
    expect(singleJson.options).toEqual(['北京', '上海', '广州', '深圳']);
    expect(singleJson.answer).toEqual({
      answerKey: ['A'],
      answerKeyText: 'A',
      answerIndex: [0],
      answerText: '北京',
      bestAnswer: ['北京'],
      allAnswer: [['北京']]
    });
    expect(singleJson.extra.code).toBe(1);
    expect(resolveLikeUserscript(singleJson)).toEqual(['北京']);

    // 4. Multiple choice (type: 1 & alias 66)
    for (const multiType of [1, 66]) {
      const multiRes = await app.app.request('/api/tiku-adapter/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          question: `以下哪些属于传输层协议？(${multiType})`,
          options: ['TCP', 'HTTP', 'UDP', 'DNS'],
          type: multiType
        })
      });
      expect(multiRes.status).toBe(200);
      const multiJson = (await multiRes.json()) as TikuAdapterSearchResponse;
      expect(multiJson.type).toBe(multiType);
      expect(multiJson.answer.answerKey).toEqual(['A', 'C']);
      expect(multiJson.answer.answerKeyText).toBe('AC');
      expect(multiJson.answer.answerIndex).toEqual([0, 2]);
      expect(multiJson.answer.bestAnswer).toEqual(['TCP', 'UDP']);
      expect(multiJson.answer.allAnswer).toEqual([['TCP', 'UDP']]);
      expect(resolveLikeUserscript(multiJson)).toEqual(['TCP', 'UDP']);
    }

    // 5. Completion (type: 2 & alias 4)
    const compRes = await app.app.request('/api/tiku-adapter/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        question: '微积分的两位创始人是____和____。',
        options: [],
        type: 2
      })
    });
    expect(compRes.status).toBe(200);
    const compJson = (await compRes.json()) as TikuAdapterSearchResponse;
    expect(compJson.type).toBe(2);
    expect(compJson.answer.bestAnswer).toEqual(['牛顿', '莱布尼茨']);
    expect(compJson.answer.allAnswer).toEqual([['牛顿', '莱布尼茨']]);
    expect(resolveLikeUserscript(compJson)).toEqual(['牛顿', '莱布尼茨']);

    // 6. Judgement (type: 3) + title alias
    const judgeRes = await app.app.request('/api/tiku-adapter/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: '标准大气压下水的沸点是100℃。',
        options: ['对', '错'],
        type: 3
      })
    });
    expect(judgeRes.status).toBe(200);
    const judgeJson = (await judgeRes.json()) as TikuAdapterSearchResponse;
    expect(judgeJson.type).toBe(3);
    expect(judgeJson.answer.answerKey).toEqual(['A']);
    expect(judgeJson.answer.answerIndex).toEqual([0]);
    expect(judgeJson.answer.allAnswer).toEqual([['对']]);
    expect(resolveLikeUserscript(judgeJson)).toEqual(['对']);

    // 7. Miss / empty question -> HTTP 200 with allAnswer: []
    const emptyRes = await app.app.request('/api/tiku-adapter/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: '', type: 0 })
    });
    expect(emptyRes.status).toBe(200);
    const emptyJson = (await emptyRes.json()) as TikuAdapterSearchResponse;
    expect(emptyJson.answer.allAnswer).toEqual([]);
    expect(emptyJson.extra.code).toBe(0);

    const missRes = await app.app.request('/api/tiku-adapter/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: '必定未命中题目', options: ['甲', '乙'], type: 0 })
    });
    expect(missRes.status).toBe(200);
    const missJson = (await missRes.json()) as TikuAdapterSearchResponse;
    expect(missJson.answer.allAnswer).toEqual([]);
    expect(missJson.answer.bestAnswer).toEqual([]);
    expect(missJson.extra.code).toBe(0);

    // 8. Query logs record transport = 'tiku-adapter' and filter cleanly
    const logsRes = await app.app.request('/api/logs?transport=tiku-adapter&pageSize=20');
    expect(logsRes.status).toBe(200);
    const logsJson = (await logsRes.json()) as QueryLogListResponse;
    expect(logsJson.total).toBeGreaterThanOrEqual(5);
    expect(logsJson.items.every((item) => item.transport === 'tiku-adapter')).toBe(true);

    // 9. Optional accessToken protection (HTTP 200 on failure, succeeds with header/query token)
    app.ctx.settings.update({ accessToken: 'secret-tiku-token' });
    const unauthRes = await app.app.request('/api/tiku-adapter/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: '中国的首都是哪里？', options: ['北京', '上海'], type: 0 })
    });
    expect(unauthRes.status).toBe(200);
    const unauthJson = (await unauthRes.json()) as TikuAdapterSearchResponse;
    expect(unauthJson.extra.code).toBe(0);
    expect(unauthJson.answer.allAnswer).toEqual([]);

    const authRes = await app.app.request('/api/tiku-adapter/search?token=secret-tiku-token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: '中国的首都是哪里？', options: ['北京', '上海'], type: 0 })
    });
    expect(authRes.status).toBe(200);
    const authJson = (await authRes.json()) as TikuAdapterSearchResponse;
    expect(authJson.extra.code).toBe(1);
    expect(authJson.answer.allAnswer).toEqual([['北京']]);

    app.ctx.settings.update({ accessToken: '' });
  });
});
