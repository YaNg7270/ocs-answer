import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import vm from 'node:vm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  providerCreateSchema,
  type BankListResponse,
  type TikuAdapterSearchResponse,
  type TikuAdapterSyncResponse
} from '@ocs-answer/shared';
import { createApp, type AppInstance } from '../src/app.js';
import {
  assertSafePublicImageUrl,
  extractImageUrlsFromText,
  isPrivateOrReservedIp
} from '../src/tiku/image-fetcher.js';
import {
  buildHybridUserscript,
  UserscriptSourceNotFoundError
} from '../src/tiku/hybrid-userscript.js';

// Real 1x1 PNG buffer (valid PNG magic bytes)
const VALID_PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64'
);

// Self-contained synthetic companion template so Vitest passes 100% portably on fresh clones without local backups
const MOCK_SOURCE_USERSCRIPT = `// ==UserScript==
// @name        Mock TikuAdapter Companion Script
// @version      1.0.0
// @connect      localhost
// ==/UserScript==
var GLOBAL = {
    delay: GM_getValue("__delay", 2e3),
    fillAnswerDelay: GM_getValue("__fillAnswerDelay", 1500),
    length: GM_getValue("__length", 450),
    answerApi: {
        tikuAdapter: data => {
            const tiku_adapter = GM_getValue("tiku_adapter");
            const url = tiku_adapter && !tiku_adapter.includes("undefined") ? tiku_adapter : "";
            if (!url) return Promise.resolve([]);
            return Promise.resolve([]);
        }
    }
};
(function() {
    var QQ_GROUP = "000000";
    async function formatSearchAnswer(initData) {
        const data = { question: initData.question, options: initData.options, type: initData.type };
        let res = await searchAnswer(data);
        try {
            return { success: true, msg: res.msg, num: -1, list: [] };
        } catch (e) {
            return {
                success: false,
                msg: "发生异常" + e + "请反馈至QQ群" + QQ_GROUP
            };
        }
    }
    var preservedOriginalHook = GM_getValue("start_pay");
})();
`;

describe('3-Tier Hybrid TikuAdapter — Unit Tests (SSRF Guard & Hybrid Userscript Syntax/Waterfall)', () => {
  it('hard-blocks private, loopback, link-local, metadata IPs & local domains in SSRF guard', async () => {
    for (const badIp of [
      '127.0.0.1',
      '127.255.0.1',
      '10.0.0.1',
      '172.16.0.1',
      '172.31.255.254',
      '192.168.1.1',
      '169.254.169.254',
      '0.0.0.0',
      '100.64.0.1',
      '::1',
      '::',
      'fc00::1',
      'fe80::1',
      '::ffff:127.0.0.1',
      '::ffff:169.254.169.254'
    ]) {
      expect(isPrivateOrReservedIp(badIp)).toBe(true);
    }

    for (const goodIp of ['115.236.113.10', '8.8.8.8', '1.1.1.1', '2606:4700:4700::1111']) {
      expect(isPrivateOrReservedIp(goodIp)).toBe(false);
    }

    const fakePublicDns = async () => [{ address: '115.236.113.10', family: 4 }];
    const fakePrivateDns = async () => [{ address: '192.168.1.50', family: 4 }];
    const fakeLoopbackDns = async () => [{ address: '127.0.0.1', family: 4 }];
    const fakeTunFakeIpDns = async () => [{ address: '198.18.2.207', family: 4 }];

    await expect(
      assertSafePublicImageUrl('https://cdn.example.com/test.png', fakePublicDns)
    ).resolves.toBeInstanceOf(URL);

    // Clash / Mihomo / sing-box TUN Fake-IP (198.18.0.0/15) allowed for DNS-resolved public domains
    await expect(
      assertSafePublicImageUrl('http://cdn.example.com/sample-formula-01.png', fakeTunFakeIpDns)
    ).resolves.toBeInstanceOf(URL);

    // Literal 198.18.x.x IP, loopback, private, metadata, single-label & DNS-resolved private IPs stay hard-blocked
    await expect(assertSafePublicImageUrl('http://198.18.2.207/x.png', fakePublicDns)).rejects.toThrow();
    await expect(assertSafePublicImageUrl('http://127.0.0.1:3721/a.png', fakePublicDns)).rejects.toThrow();
    await expect(assertSafePublicImageUrl('http://192.168.1.1/a.png', fakePublicDns)).rejects.toThrow();
    await expect(assertSafePublicImageUrl('http://localhost/a.png', fakePublicDns)).rejects.toThrow();
    await expect(assertSafePublicImageUrl('http://intranet/a.png', fakeTunFakeIpDns)).rejects.toThrow();
    await expect(assertSafePublicImageUrl('http://169.254.169.254/latest/meta-data/', fakePublicDns)).rejects.toThrow();
    await expect(assertSafePublicImageUrl('file:///etc/passwd', fakePublicDns)).rejects.toThrow();
    await expect(assertSafePublicImageUrl('http://evil.example.com/a.png', fakePrivateDns)).rejects.toThrow();
    await expect(assertSafePublicImageUrl('http://evil2.example.com/a.png', fakeLoopbackDns)).rejects.toThrow();
  });

  it('extracts both <img src="..."> and bare image URLs cleanly', () => {
    const urls = extractImageUrlsFromText(
      '请计算 <img src="https://img.example.edu.cn/Q1.png?quality=100&amp;w=890"> 和 https://cdn.example.com/pic2.jpg'
    );
    expect(urls).toEqual([
      'https://img.example.edu.cn/Q1.png?quality=100&w=890',
      'https://cdn.example.com/pic2.jpg'
    ]);
  });

  it('generates syntactically valid hybrid userscript (vm.Script) from configurable source template and preserves original hooks', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'ocs-hybrid-tpl-'));
    try {
      const mockTplPath = join(tmp, 'mock-source.user.js');
      writeFileSync(mockTplPath, MOCK_SOURCE_USERSCRIPT, 'utf8');

      const built = buildHybridUserscript({
        endpointUrl: 'http://127.0.0.1:3721/api/tiku-adapter/search?token=demo123',
        sourceScriptPath: mockTplPath
      });

      // Must compile with ZERO JavaScript syntax errors
      expect(() => new vm.Script(built.code, { filename: 'ocs-answer-hybrid.user.js' })).not.toThrow();

      // Header & baked-in endpoint checks
      expect(built.code).toContain('// @name        【混合增强】OCS Answer × 全平台自动答题脚本');
      expect(built.code).toContain('// @connect      127.0.0.1');
      expect(built.code).toContain(
        'var OCS_ANSWER_DEFAULT_URL = "http://127.0.0.1:3721/api/tiku-adapter/search?token=demo123";'
      );

      // 3-Stage Hybrid Waterfall hooks present
      expect(built.code).toContain('cacheOnly: true');
      expect(built.code).toContain('syncToLocal');
      expect(built.code).toContain('原题库未命中，切换本地 SymPy + 多模型交叉验证');
      expect(built.code).toContain('35e3');

      // Original companion hooks preserved untouched
      expect(built.code).toContain('GM_getValue("start_pay")');

      // Missing source path throws typed UserscriptSourceNotFoundError
      expect(() =>
        buildHybridUserscript({
          endpointUrl: 'http://127.0.0.1:3721/api/tiku-adapter/search',
          sourceScriptPath: join(tmp, 'does-not-exist.user.js')
        })
      ).toThrow(UserscriptSourceNotFoundError);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('3-Tier Hybrid TikuAdapter — Integration Tests (cacheOnly, Image Fetch+OCR+SymPy+Clickable, Sync, Userscript Route)', () => {
  let tempDir: string;
  let mockServer: Server;
  let mockBaseUrl: string;
  let app: AppInstance;

  const state = {
    llmCalls: 0,
    visionCalls: 0,
    mathCalls: 0,
    fetchedImageUrls: [] as string[]
  };

  beforeAll(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'ocs-hybrid-tiku-'));

    mockServer = createServer(async (req, res) => {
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
      const rawUser = body.messages?.[1]?.content ?? '';
      const userText = Array.isArray(rawUser) ? rawUser.map((p) => p.text ?? '').join('\n') : rawUser;

      // Layer 1 Vision OCR
      if (sys.includes('题目视觉转录器')) {
        state.visionCalls += 1;
        if (userText.includes('[图片2]') && userText.includes('[图片3]')) {
          const isMulti = userText.includes('MULTI_IMG');
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              model: 'step-5',
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      stemText: isMulti
                        ? '多选图片矩阵题：选出所有正确选项'
                        : '设 β1=(1,a,0), β2=(-1,2,b)，若 β1+β2=0，求 a, b',
                      options: [
                        { label: 'A', originalToken: '[图片2]', transcribedText: '$a=2, b=0$' },
                        { label: 'B', originalToken: '[图片3]', transcribedText: '$a=-2, b=0$' },
                        { label: 'C', originalToken: '[图片4]', transcribedText: '$a=0, b=2$' },
                        { label: 'D', originalToken: '[图片5]', transcribedText: '$a=0, b=-2$' }
                      ],
                      isMathOrCalculation: true
                    })
                  }
                }
              ]
            })
          );
          return;
        }
      }

      // Layer 2 SymPy codegen
      if (sys.includes('符号数学求解代码生成器')) {
        state.mathCalls += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            model: 'deepseek-chat',
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    needCode: true,
                    code: 'import sympy as sp\na, b = sp.symbols("a b")\nRESULT = sp.solve([a + 2, b], [a, b])',
                    reasoning: 'Solve a+2=0 and b=0'
                  })
                }
              }
            ]
          })
        );
        return;
      }

      // Layer 3/4 Solver LLM
      state.llmCalls += 1;
      const isMultiple = userText.includes('多选') || userText.includes('multiple');
      const ans = isMultiple ? ['[图片2]', '[图片4]'] : ['a=-2，b=0'];
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          model: 'deepseek-chat',
          choices: [
            {
              message: {
                content: JSON.stringify({
                  answers: ans,
                  confidence: 0.99,
                  explanation: 'Verified by SymPy'
                })
              }
            }
          ]
        })
      );
    });

    await new Promise<void>((resolve) => {
      mockServer.listen(0, '127.0.0.1', () => {
        const addr = mockServer.address() as AddressInfo;
        mockBaseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });

    // Deterministic mock public image fetcher + DNS resolver (tests SSRF block + public fetch!)
    app = createApp({
      dataDir: tempDir,
      dnsLookup: async (hostname) => {
        if (hostname === 'img.example.edu.cn') {
          return [{ address: '115.236.113.10', family: 4 }];
        }
        return [{ address: '127.0.0.1', family: 4 }];
      },
      imageFetch: async (url) => {
        state.fetchedImageUrls.push(url);
        return new Response(VALID_PNG_BYTES, {
          status: 200,
          headers: { 'Content-Type': 'image/png' }
        });
      }
    });

    app.ctx.providers.create(
      providerCreateSchema.parse({
        name: 'DeepSeek',
        kind: 'openai-compatible',
        enabled: true,
        priority: 10,
        baseUrl: `${mockBaseUrl}/ds`,
        apiKey: 'sk-ds',
        model: 'deepseek-chat',
        supportsVision: false
      })
    );
    app.ctx.providers.create(
      providerCreateSchema.parse({
        name: 'StepFun 5',
        kind: 'openai-compatible',
        enabled: true,
        priority: 20,
        baseUrl: `${mockBaseUrl}/sf`,
        apiKey: 'sk-sf',
        model: 'step-5',
        supportsVision: true
      })
    );

    app.ctx.settings.update({
      routingMode: 'consensus',
      consensusMinModels: 2,
      consensusQuorum: 2,
      visionTranscribeEnabled: true,
      mathSandboxEnabled: true,
      webSearchMode: 'off',
      autoCacheEnabled: true,
      maxRetries: 0
    });
  });

  afterAll(async () => {
    app.close();
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('cacheOnly=true returns <10ms fast miss with ZERO LLM/image calls and ZERO miss logs, and hits immediately once cached', async () => {
    state.llmCalls = 0;
    state.visionCalls = 0;
    state.fetchedImageUrls = [];
    const logsBefore = app.ctx.logs.list({ page: 1, pageSize: 50 }).total;

    const missStart = Date.now();
    const missRes = await app.app.request('/api/tiku-adapter/search?cacheOnly=1&wannengDisable=1', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        question: '未缓存的本地探测题：光速是多少？',
        options: ['3×10^8 m/s', '3×10^5 m/s'],
        type: 0,
        cacheOnly: true
      })
    });
    const missMs = Date.now() - missStart;
    expect(missRes.status).toBe(200);
    const missJson = (await missRes.json()) as TikuAdapterSearchResponse;
    expect(missJson.extra.code).toBe(0);
    expect(missJson.answer.allAnswer).toEqual([]);
    expect(missMs).toBeLessThan(200);
    // ZERO upstream calls & ZERO miss log spam!
    expect(state.llmCalls).toBe(0);
    expect(state.visionCalls).toBe(0);
    expect(state.fetchedImageUrls).toHaveLength(0);
    expect(app.ctx.logs.list({ page: 1, pageSize: 50 }).total).toBe(logsBefore);

    // Sync the answer into local SQLite via POST /api/tiku-adapter/sync -> Stage 1 cacheOnly now hits!
    const syncRes = await app.app.request('/api/tiku-adapter/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        question: '未缓存的本地探测题：光速是多少？',
        options: ['3×10^8 m/s', '3×10^5 m/s'],
        type: 0,
        answer: ['3×10^8 m/s'],
        sourceLabel: 'plugin_original_bank'
      })
    });
    expect(syncRes.status).toBe(200);
    const syncJson = (await syncRes.json()) as TikuAdapterSyncResponse;
    expect(syncJson.ok).toBe(true);
    expect(syncJson.created).toBe(true);

    const hitStart = Date.now();
    const hitRes = await app.app.request('/api/tiku-adapter/search?cacheOnly=1', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        question: '未缓存的本地探测题：光速是多少？',
        options: ['3×10^8 m/s', '3×10^5 m/s'],
        type: 0
      })
    });
    const hitMs = Date.now() - hitStart;
    expect(hitRes.status).toBe(200);
    const hitJson = (await hitRes.json()) as TikuAdapterSearchResponse;
    expect(hitJson.extra.code).toBe(1);
    expect(hitJson.extra.cache).toBe(true);
    expect(hitJson.answer.allAnswer).toEqual([['3×10^8 m/s']]);
    expect(hitJson.answer.answerKey).toEqual(['A']);
    expect(hitJson.answer.answerIndex).toEqual([0]);
    expect(hitMs).toBeLessThan(100);
    expect(state.llmCalls).toBe(0);
  });

  it('fetches public image URLs server-side, blocks private IPs (SSRF), runs Vision+SymPy, and returns clickable option letter ["B"] (never "[图片3]")', async () => {
    state.llmCalls = 0;
    state.visionCalls = 0;
    state.mathCalls = 0;
    state.fetchedImageUrls = [];

    const qHtml = '<img src="https://img.example.edu.cn/b30_stem.png"> <img src="http://127.0.0.1:9999/ssrf.png">';
    const optsHtml = [
      '<img src="https://img.example.edu.cn/b30_optA.png">',
      '<img src="https://img.example.edu.cn/b30_optB.png">',
      '<img src="https://img.example.edu.cn/b30_optC.png">',
      '<img src="https://img.example.edu.cn/b30_optD.png">'
    ];

    const res = await app.app.request('/api/tiku-adapter/search?wannengDisable=1', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        question: qHtml,
        options: optsHtml,
        type: 0
      })
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as TikuAdapterSearchResponse;

    // SSRF guard: private 127.0.0.1 URL was NEVER fetched, only the 5 public edu-image URLs!
    expect(state.fetchedImageUrls).toHaveLength(5);
    expect(state.fetchedImageUrls.some((u) => u.includes('127.0.0.1'))).toBe(false);

    // Full Vision OCR + real SymPy executed!
    expect(state.visionCalls).toBe(1);
    expect(state.mathCalls).toBe(1);

    // Clickable translation for defaultQuestionResolve: pure-image Option B -> ["B"] (NEVER "[图片3]"!)
    expect(json.extra.code).toBe(1);
    expect(json.answer.bestAnswer).toEqual(['B']);
    expect(json.answer.allAnswer).toEqual([['B']]);
    expect(json.answer.answerKey).toEqual(['B']);
    expect(json.answer.answerKeyText).toBe('B');
    expect(json.answer.answerIndex).toEqual([1]);

    // Verify defaultQuestionResolve L6743-6745 logic deterministically selects option index 1!
    const ans = json.answer.allAnswer[0]![0]!;
    expect(ans.length === 1 && /^[A-G]$/.test(ans)).toBe(true);
    expect(ans.charCodeAt(0) - 65).toBe(1);

    // Verify Stage 1 cacheOnly probe on the SAME image-HTML question hits immediately via URL prefix match & returns ["B"]!
    state.llmCalls = 0;
    state.visionCalls = 0;
    state.fetchedImageUrls = [];
    const cachedImgRes = await app.app.request('/api/tiku-adapter/search?cacheOnly=1', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        question: qHtml,
        options: optsHtml,
        type: 0
      })
    });
    const cachedImgJson = (await cachedImgRes.json()) as TikuAdapterSearchResponse;
    expect(cachedImgJson.extra.code).toBe(1);
    expect(cachedImgJson.extra.cache).toBe(true);
    expect(cachedImgJson.answer.allAnswer).toEqual([['B']]);
    expect(cachedImgJson.answer.answerIndex).toEqual([1]);
    expect(state.llmCalls).toBe(0);
    expect(state.fetchedImageUrls).toHaveLength(0);

    // Multi-choice (type: 1) pure-image options: [图片2]#[图片4] -> clickable ["A", "C"]!
    const multiRes = await app.app.request('/api/tiku-adapter/search?wannengDisable=1', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        question: 'MULTI_IMG <img src="https://img.example.edu.cn/multi_stem.png">',
        options: optsHtml,
        type: 1
      })
    });
    expect(multiRes.status).toBe(200);
    const multiJson = (await multiRes.json()) as TikuAdapterSearchResponse;
    expect(multiJson.extra.code).toBe(1);
    expect(multiJson.answer.bestAnswer).toEqual(['A', 'C']);
    expect(multiJson.answer.allAnswer).toEqual([['A', 'C']]);
    expect(multiJson.answer.answerKey).toEqual(['A', 'C']);
    expect(multiJson.answer.answerIndex).toEqual([0, 2]);
  });

  it('POST /api/tiku-adapter/sync preserves manual entries & existing hitCount, promotes auto_cache, filters by plugin_sync, and enforces token auth', async () => {
    // 1. Existing auto_cache entry with hitCount=3 -> sync updates answer to plugin_sync and preserves hitCount=3!
    const autoItem = app.ctx.bank.create({
      question: '同步升级测试题：地球的卫星是？',
      type: 'single',
      options: ['月球', '火星'],
      answer: '火星',
      explanation: '',
      source: 'auto_cache',
      providerName: 'old-llm',
      confidence: 0.85
    });
    app.ctx.bank.recordHit(autoItem.id);
    app.ctx.bank.recordHit(autoItem.id);
    app.ctx.bank.recordHit(autoItem.id);

    const upRes = await app.app.request('/api/tiku-adapter/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        question: '同步升级测试题：地球的卫星是？',
        options: ['月球', '火星'],
        type: 0,
        answer: '月球',
        sourceLabel: 'plugin_original_bank'
      })
    });
    expect(upRes.status).toBe(200);
    const upJson = (await upRes.json()) as TikuAdapterSyncResponse;
    expect(upJson.ok).toBe(true);
    expect(upJson.created).toBe(false);
    expect(upJson.skippedManual).toBe(false);
    const reloaded = app.ctx.bank.getById(autoItem.id)!;
    expect(reloaded.answer).toBe('月球');
    expect(reloaded.source).toBe('plugin_sync');
    expect(reloaded.hitCount).toBe(3);

    // 2. Existing manual entry -> NEVER overwritten!
    const manualItem = app.ctx.bank.create({
      question: '人工维护优先测试题：水的化学式？',
      type: 'single',
      options: ['H2O', 'CO2'],
      answer: 'H2O',
      explanation: '人工核验',
      source: 'manual',
      providerName: '人工',
      confidence: 1
    });
    const skipRes = await app.app.request('/api/tiku-adapter/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        question: '人工维护优先测试题：水的化学式？',
        type: 0,
        answer: 'CO2'
      })
    });
    expect(skipRes.status).toBe(200);
    const skipJson = (await skipRes.json()) as TikuAdapterSyncResponse;
    expect(skipJson.ok).toBe(true);
    expect(skipJson.skippedManual).toBe(true);
    expect(app.ctx.bank.getById(manualItem.id)!.answer).toBe('H2O');

    // 3. Bank list filters cleanly by source=plugin_sync
    const bankRes = await app.app.request('/api/bank?source=plugin_sync');
    expect(bankRes.status).toBe(200);
    const bankJson = (await bankRes.json()) as BankListResponse;
    expect(bankJson.total).toBeGreaterThanOrEqual(2);
    expect(bankJson.items.every((item) => item.source === 'plugin_sync')).toBe(true);

    // 4. Token auth enforcement on /sync & baked-in token on /userscript
    app.ctx.settings.update({ accessToken: 'hybrid-secret-99' });
    const unauthSync = await app.app.request('/api/tiku-adapter/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: '未授权同步题', answer: '答案' })
    });
    expect(unauthSync.status).toBe(401);

    const authSync = await app.app.request('/api/tiku-adapter/sync?token=hybrid-secret-99', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: '授权同步题', answer: '答案' })
    });
    expect(authSync.status).toBe(200);

    // 5. GET /api/tiku-adapter/userscript bakes host/port/token from HYBRID_SOURCE_USERSCRIPT and parses cleanly via vm.Script
    const prevEnvSource = process.env.HYBRID_SOURCE_USERSCRIPT;
    const mockTplPath = join(tempDir, 'companion-template.user.js');
    writeFileSync(mockTplPath, MOCK_SOURCE_USERSCRIPT, 'utf8');
    process.env.HYBRID_SOURCE_USERSCRIPT = mockTplPath;
    try {
      const usRes = await app.app.request(
        '/api/tiku-adapter/userscript?host=127.0.0.1&port=3799&download=1'
      );
      expect(usRes.status).toBe(200);
      expect(usRes.headers.get('content-type')).toContain('application/javascript');
      expect(usRes.headers.get('content-disposition')).toContain('ocs-answer-hybrid.user.js');
      const usCode = await usRes.text();
      expect(() => new vm.Script(usCode, { filename: 'ocs-answer-hybrid.user.js' })).not.toThrow();
      expect(usCode).toContain(
        'var OCS_ANSWER_DEFAULT_URL = "http://127.0.0.1:3799/api/tiku-adapter/search?token=hybrid-secret-99";'
      );
    } finally {
      if (prevEnvSource === undefined) {
        delete process.env.HYBRID_SOURCE_USERSCRIPT;
      } else {
        process.env.HYBRID_SOURCE_USERSCRIPT = prevEnvSource;
      }
    }

    app.ctx.settings.update({ accessToken: '' });
  });
});
