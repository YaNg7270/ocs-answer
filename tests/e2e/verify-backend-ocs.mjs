import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const WORKSPACE = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const SERVER_ENTRY = join(WORKSPACE, 'packages/server/dist/index.js');
const TEST_PORT = 13791;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;

// Full OCS 5.x answer-wrapper-security.ts dangerous pattern check (per docs/ocs-spec.md §3.4)
const FULL_V5_SECURITY_PATTERNS = [
  /\beval\b/,
  /\bFunction\s*\(/,
  /\bfetch\s*\(/,
  /\bXMLHttpRequest\b/,
  /\bGM_/,
  /\blocalStorage\b/,
  /\bsessionStorage\b/,
  /\bindexedDB\b/,
  /\bcookie\b/i,
  /\bsendBeacon\b/,
  /\bWebSocket\b/,
  /\bEventSource\b/,
  /\blocation\b/,
  /\b(?:window|globalThis|unsafeWindow|top|parent|opener|document)\b/,
  /\bpostMessage\b/,
  /\b(?:import|require)\s*\(/,
  /\.(?:constructor|__proto__)\b/,
  /\b(?:fromCharCode|atob|unescape|Worker)\b/,
  /\\x[0-9a-fA-F]{2}|\\u[0-9a-fA-F]{4}/
];

// Verbatim OCS 5.x isAnswererWrappersSupportImageOptimize from docs/ocs-spec.md §2.4
const OCS_V5_IMAGE_PLACEHOLDERS = ['${images}', '${suggestion_title}', '${suggestion_options}'];
const OCS_V5_IMAGE_ENV_RE = /(^|[^\w$])(images|suggestion_title|suggestion_options)(?![\w$])/;
function ocsV5SupportsImageOptimize(wrappers) {
  return wrappers.some((w) => {
    if (!w || String(w.method || 'get').toLowerCase() !== 'post') return false;
    for (const val of Object.values(w.data || {})) {
      if (typeof val === 'string' && OCS_V5_IMAGE_PLACEHOLDERS.some((p) => val.includes(p))) {
        return true;
      }
      if (
        val &&
        typeof val === 'object' &&
        typeof val.handler === 'string' &&
        OCS_V5_IMAGE_ENV_RE.test(val.handler)
      ) {
        return true;
      }
    }
    return false;
  });
}

// 1x1 tiny valid base64 PNGs with distinct payloads
const IMG_PNG_A =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const IMG_PNG_B =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const IMG_PNG_C =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPj/HwADBwIAMCbHYQAAAABJRU5ErkJggg==';

const results = [];
function record(name, passed, detail = '') {
  results.push({ name, passed, detail });
  console.log(`[${passed ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}`);
}

async function waitForHealth(url, timeoutMs = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${url}/api/health`);
      if (res.ok) return await res.json();
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Server did not become healthy at ${url} within ${timeoutMs}ms`);
}

function startServerProcess(dataDir, port) {
  const child = spawn(process.execPath, [SERVER_ENTRY], {
    cwd: WORKSPACE,
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(port),
      DATA_DIR: dataDir
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let stderr = '';
  child.stderr.on('data', (d) => {
    stderr += d.toString();
  });

  return {
    child,
    getStderr: () => stderr,
    async stop() {
      if (child.exitCode !== null) return;
      child.kill('SIGTERM');
      await new Promise((r) => {
        const t = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {}
          r();
        }, 3000);
        child.once('exit', () => {
          clearTimeout(t);
          r();
        });
      });
    }
  };
}

function startMockOpenAI(opts = {}) {
  const state = {
    mode: 'normal',
    requests: [],
    inFlight: 0,
    maxInFlight: 0,
    actualModel: opts.actualModel || 'mock-gpt-4o-2026',
    models: opts.models || ['mock-gpt-4o', 'qwen-max-latest', 'deepseek-r1'],
    role: opts.role || 'primary'
  };

  const server = http.createServer(async (req, res) => {
    if (req.method === 'GET' && req.url?.includes('/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          object: 'list',
          data: state.models.map((id) => ({ id, object: 'model' }))
        })
      );
      return;
    }

    const chunks = [];
    for await (const c of req) chunks.push(c);
    const rawBody = Buffer.concat(chunks).toString('utf8');
    let body = {};
    try {
      body = JSON.parse(rawBody);
    } catch {}
    state.requests.push({ url: req.url, headers: req.headers, body });
    state.inFlight += 1;
    if (state.inFlight > state.maxInFlight) state.maxInFlight = state.inFlight;

    const finish = (status, json) => {
      state.inFlight -= 1;
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(json));
    };

    if (state.mode === '500') return finish(500, { error: { message: 'Simulated upstream 500' } });
    if (state.mode === '429') {
      res.setHeader('Retry-After', '0');
      return finish(429, { error: { message: 'Simulated rate limit 429' } });
    }
    if (state.mode === 'slow') {
      await new Promise((r) => setTimeout(r, 220));
      return finish(200, {
        model: state.actualModel,
        choices: [
          {
            message: {
              content: JSON.stringify({
                reasoning: '慢请求并发压测',
                answers: ['并发响应'],
                confidence: 0.9,
                explanation: 'slow'
              })
            }
          }
        ],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
      });
    }
    if (state.mode === 'empty') {
      return finish(200, {
        model: state.actualModel,
        choices: [{ message: { content: JSON.stringify({ answers: [], confidence: 0 }) } }],
        usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 }
      });
    }
    if (state.mode === 'neg_judgement') {
      return finish(200, {
        model: state.actualModel,
        choices: [
          {
            message: {
              content: JSON.stringify({ answer: '不正确', confidence: 0.92, explanation: '命题有误' })
            }
          }
        ],
        usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 }
      });
    }
    if (state.mode === 'csharp') {
      return finish(200, {
        model: state.actualModel,
        choices: [
          {
            message: {
              content: JSON.stringify({ answer: 'C#', confidence: 0.95, explanation: '微软推出' })
            }
          }
        ],
        usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 }
      });
    }
    if (state.mode === 'no_vision_400') {
      const userObj = (body.messages || []).find((m) => m.role === 'user');
      if (Array.isArray(userObj?.content)) {
        return finish(400, {
          error: { message: 'This model does not support image_url / multimodal content' }
        });
      }
      return finish(200, {
        model: state.actualModel,
        choices: [
          {
            message: {
              content: JSON.stringify({
                reasoning: '纯文本模式降级回答',
                answers: ['文本降级成功'],
                confidence: 0.88,
                explanation: 'text fallback'
              })
            }
          }
        ],
        usage: { prompt_tokens: 15, completion_tokens: 8, total_tokens: 23 }
      });
    }

    const sysMsg = (body.messages || []).find((m) => m.role === 'system')?.content || '';
    const userMsgObj = (body.messages || []).find((m) => m.role === 'user');
    const userMsg = Array.isArray(userMsgObj?.content)
      ? userMsgObj.content
          .filter((p) => p.type === 'text')
          .map((p) => p.text)
          .join('\n')
      : userMsgObj?.content || '';
    const imageParts = Array.isArray(userMsgObj?.content)
      ? userMsgObj.content.filter((p) => p.type === 'image_url')
      : [];

    // Check Vision OCR transcription prompt vs Math CodeGen prompt vs Rescue prompt vs Judge vs normal!
    const isVisionOcr = sysMsg.includes('高精度题目视觉转录器') || sysMsg.includes('OCR');
    const isMathCodeGen = sysMsg.includes('SymPy/Python 符号数学求解代码生成器');
    const isRescue = sysMsg.includes('截断') || userMsg.includes('未完成推理') || sysMsg.includes('抢救');
    const isJudge = sysMsg.includes('仲裁') || userMsg.includes('各模型候选结果');
    let contentObj;
    let reasoningContent;
    let rawOverride;
    let finishReason = 'stop';

    if (state.mode === 'early_slow') {
      await new Promise((r) => setTimeout(r, 2500));
      return finish(200, {
        model: state.actualModel,
        choices: [{ message: { content: JSON.stringify({ answers: ['上海'], confidence: 0.7 }) }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
      });
    }

    if (state.mode === 'trunc_length' && !isRescue) {
      finishReason = 'length';
      return finish(200, {
        model: state.actualModel,
        choices: [
          {
            message: {
              content: '',
              reasoning_content:
                '我们将该四阶行列式按第一行展开，仔细计算每一项中 x^3 的系数：第一项贡献 +x^3，第二项贡献 -3x^3，合并同类项得 (1 - 3)x^3 = -2x^3，所以最终结果一定是 -2，对应选项 C。'
            },
            finish_reason: finishReason
          }
        ],
        usage: { prompt_tokens: 50, completion_tokens: 2048, total_tokens: 2098 }
      });
    }

    if (isVisionOcr) {
      contentObj = {
        stemText: '求四阶行列式 det([[x,1,2,x],[-1,0,x,4],[5,x,2,1],[x,0,0,2]]) 展开式中 x^3 项的系数。',
        options: [
          { label: 'A', originalToken: '[图片2]', transcribedText: '0' },
          { label: 'B', originalToken: '[图片3]', transcribedText: '-1' },
          { label: 'C', originalToken: '[图片4]', transcribedText: '-2' }
        ],
        isMathOrCalculation: true
      };
    } else if (isMathCodeGen) {
      contentObj = {
        needCode: true,
        code: "import sympy as sp\nx = sp.Symbol('x')\nM = sp.Matrix([[x,1,2,x],[-1,0,x,4],[5,x,2,1],[x,0,0,2]])\nRESULT = sp.expand(M.det()).coeff(x, 3)",
        reasoning: '用 SymPy 展开四阶行列式求 x^3 系数'
      };
    } else if (isRescue) {
      contentObj = {
        reasoning: '从被截断的推导过程提取最终结论：x^3 系数为 -2',
        answers: ['-2'],
        confidence: 0.92,
        explanation: '截断抢救提取结果 -2'
      };
    } else if (userMsg.includes('四阶行列式') && userMsg.includes('x^3')) {
      if (state.role === 'secondary') {
        // Simulates real-world KIMI Markdown non-JSON output!
        rawOverride = '**答案：C. \\(-2\\)**，由 SymPy 精确计算知 $x^3$ 项系数为 $-2$。';
      } else {
        contentObj = {
          reasoning: '根据本地 SymPy 精确计算结果 RESULT = -2，对应选项 C。',
          answers: ['-2'],
          confidence: 0.96,
          explanation: 'SymPy 验证系数为 -2'
        };
      }
    } else if (isJudge) {
      const hasSearchEvidence = userMsg.includes('2/3') || userMsg.includes('联网检索参考资料');
      contentObj = {
        reasoning: hasSearchEvidence
          ? '结合联网资料核实：普通蒸馏烧瓶内液体体积应控制在容积的1/3至2/3之间，不得超过2/3而非4/5，故原命题错误。'
          : '核对有机化学实验安全规范，不得超过2/3。',
        answers: ['错'],
        confidence: 0.96,
        explanation: '蒸馏烧瓶液体不得超过容积2/3'
      };
    } else if (userMsg.includes('4/5') && userMsg.includes('蒸馏')) {
      if (state.role === 'primary') {
        reasoningContent = '先分析蒸馏烧瓶装液量上限，若未查资料可能误判。';
        contentObj = {
          reasoning: '初步认为装液量上限接近4/5。',
          answers: ['对'],
          confidence: 0.78,
          explanation: '模型1初判为对'
        };
      } else {
        contentObj = {
          reasoning: '有机化学实验规范明确要求蒸馏烧瓶内液体体积不得超过容积的2/3，不少于1/3，题目说4/5错误。',
          answers: ['错'],
          confidence: 0.93,
          explanation: '规范上限为2/3而非4/5'
        };
      }
    } else if (userMsg.includes('共识一致测试')) {
      // Test semantic consensus: primary answers "对", secondary answers "正确" -> MUST agree!
      contentObj =
        state.role === 'primary'
          ? {
              reasoning: '太阳确实从东方升起',
              answers: ['对'],
              confidence: 0.9,
              explanation: '常识正确'
            }
          : {
              reasoning: '地球自西向东自转导致日出东方',
              answers: ['正确'],
              confidence: 0.91,
              explanation: '命题正确'
            };
    } else if (imageParts.length > 0 && userMsg.includes('求公式')) {
      contentObj = { answers: ['[图片2]'], confidence: 0.96, explanation: '公式选项为图片2' };
    } else if (imageParts.length === 1 && imageParts[0]?.image_url?.url === IMG_PNG_A) {
      contentObj = { answers: ['x = 1'], confidence: 0.95, explanation: '图A解' };
    } else if (imageParts.length === 1 && imageParts[0]?.image_url?.url === IMG_PNG_B) {
      contentObj = { answers: ['x = 2'], confidence: 0.95, explanation: '图B解' };
    } else if (userMsg.includes('1 + 1')) {
      contentObj = { answer: '2', confidence: 1 };
    } else if (userMsg.includes('multiple')) {
      contentObj = { answers: ['TCP', 'UDP'], confidence: 0.96, explanation: '传输层协议' };
    } else if (userMsg.includes('judgement')) {
      contentObj = { answers: ['错误'], confidence: 0.95, explanation: '太阳从东边升起' };
    } else if (userMsg.includes('completion')) {
      contentObj = { answers: ['三次握手', '四次挥手'], confidence: 0.94, explanation: 'TCP连接管理' };
    } else if (userMsg.includes('A network protocol')) {
      contentObj = { answers: ['C'], confidence: 0.95, explanation: 'C语言' };
    } else {
      contentObj = { answers: ['北京'], confidence: 0.98, explanation: '中国首都' };
    }

    const msgObj = { content: rawOverride !== undefined ? rawOverride : JSON.stringify(contentObj) };
    if (reasoningContent) msgObj.reasoning_content = reasoningContent;

    finish(200, {
      model: state.actualModel,
      choices: [{ message: msgObj, finish_reason: finishReason }],
      usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 }
    });
  });

  return new Promise((resolveStart) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolveStart({
        url: `http://127.0.0.1:${addr.port}/v1`,
        state,
        close: () => new Promise((r) => server.close(r))
      });
    });
  });
}

function startMockHttpBank() {
  const state = { requests: [], mode: 'normal' };
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const rawBody = Buffer.concat(chunks).toString('utf8');
    state.requests.push({ method: req.method, url: req.url, body: rawBody, headers: req.headers });

    if (state.mode === 'miss') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ code: 0, data: { answer: '' } }));
      return;
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ code: 1, data: { answer: 'HTTP题库兜底答案' } }));
  });

  return new Promise((resolveStart) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolveStart({
        url: `http://127.0.0.1:${addr.port}/search`,
        state,
        close: () => new Promise((r) => server.close(r))
      });
    });
  });
}

function startMockSearxng() {
  const state = { requests: [] };
  const server = http.createServer((req, res) => {
    state.requests.push({ url: req.url, headers: req.headers });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        results: [
          {
            title: '有机化学实验规范：普通蒸馏操作注意事项',
            url: 'https://chem-lab.edu.cn/distillation-guide',
            content:
              '普通蒸馏时，蒸馏烧瓶内所盛液体的体积一般不少于容积的 1/3，且不得超过烧瓶容积的 2/3，防止沸腾冲料。',
            engine: 'bing'
          },
          {
            title: '常压蒸馏装置安全装液量标准',
            url: 'https://zh.wikipedia.org/wiki/蒸馏',
            content: '实验教材明确规定装液量为烧瓶容积的 1/3 ~ 2/3，超过 2/3 易发生暴沸或液体冲入冷凝管。',
            engine: 'wikipedia'
          }
        ]
      })
    );
  });

  return new Promise((resolveStart) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolveStart({
        url: `http://127.0.0.1:${addr.port}`,
        state,
        close: () => new Promise((r) => server.close(r))
      });
    });
  });
}

async function run() {
  const dataDir = mkdtempSync(join(tmpdir(), 'ocs-verify-'));
  const mockOpenAI = await startMockOpenAI({
    role: 'primary',
    actualModel: 'qwen-max-2026-actual',
    models: ['mock-gpt-4o', 'qwen-max-latest', 'deepseek-r1']
  });
  const mockOpenAI2 = await startMockOpenAI({
    role: 'secondary',
    actualModel: 'deepseek-chat-v3',
    models: ['deepseek-chat', 'deepseek-reasoner']
  });
  const mockBank = await startMockHttpBank();
  const mockSearxng = await startMockSearxng();
  let srv = startServerProcess(dataDir, TEST_PORT);

  try {
    await waitForHealth(BASE_URL);
    record('Server compiled ESM startup', true, `listening at ${BASE_URL}`);

    // 1. OCS Probes & CORS + PNA
    {
      const hRoot = await fetch(`${BASE_URL}/?t=${Date.now()}`, { method: 'HEAD' });
      const hQuery = await fetch(`${BASE_URL}/api/ocs/query?t=${Date.now()}`, { method: 'HEAD' });
      const gProbe = await fetch(`${BASE_URL}/api/ocs/query?t=${Date.now()}`);
      const gProbeJson = await gProbe.json();
      const optRes = await fetch(`${BASE_URL}/api/ocs/query`, { method: 'OPTIONS' });
      const logsAfterProbes = await (await fetch(`${BASE_URL}/api/logs`)).json();

      const ok =
        hRoot.status === 200 &&
        hQuery.status === 200 &&
        gProbe.status === 200 &&
        gProbeJson.code === 0 &&
        optRes.status === 204 &&
        optRes.headers.get('access-control-allow-private-network') === 'true' &&
        logsAfterProbes.total === 0;
      record(
        'OCS 4.x/5.x HEAD probes, empty GET probe & CORS/PNA',
        ok,
        `HEAD /=${hRoot.status}, HEAD /query=${hQuery.status}, GET empty=${gProbe.status}, OPTIONS=${optRes.status}, logs=${logsAfterProbes.total}`
      );
    }

    // 2. OCS 5.x Default POST Config & Strict Validation
    let compiledHandler;
    {
      const cfgDefault = await (await fetch(`${BASE_URL}/api/ocs/config`)).json();
      const cfgGet = await (await fetch(`${BASE_URL}/api/ocs/config?method=get`)).json();
      const parsedPost = JSON.parse(cfgDefault.jsonText);
      const parsedGet = JSON.parse(cfgGet.jsonText);
      const wPost = parsedPost[0];
      const wGet = parsedGet[0];

      const secHitsHandler = FULL_V5_SECURITY_PATTERNS.filter((re) => re.test(wPost.handler));
      const secHitsImg = FULL_V5_SECURITY_PATTERNS.filter((re) =>
        re.test(wPost.data.images?.handler || '')
      );

      assert.equal(wPost.method, 'post');
      assert.equal(wGet.method, 'get');
      assert.equal(wPost.contentType, 'json');
      assert.equal(wPost.type, 'GM_xmlhttpRequest');
      assert.equal(wPost.headers['Content-Type'], 'application/json');
      assert.equal('namespace' in wPost, false);
      assert.equal(cfgDefault.imageOptimizeSupported, true);
      assert.equal(ocsV5SupportsImageOptimize(parsedPost), true);
      assert.equal(cfgGet.imageOptimizeSupported, false);
      assert.equal(ocsV5SupportsImageOptimize(parsedGet), false);
      assert.equal(secHitsHandler.length, 0);
      assert.equal(secHitsImg.length, 0);

      const imgFieldFn = new Function(wPost.data.images.handler)();
      assert.deepEqual(imgFieldFn({ images: [IMG_PNG_A] }), [IMG_PNG_A]);
      assert.deepEqual(imgFieldFn({}), []);

      compiledHandler = new Function(wPost.handler)();
      assert.equal(typeof compiledHandler, 'function');

      const valRes = await (
        await fetch(`${BASE_URL}/api/ocs/config`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'validate', jsonText: cfgDefault.jsonText })
        })
      ).json();
      assert.equal(valRes.valid, true);
      assert.equal(valRes.imageOptimizeSupported, true);
      assert.equal(valRes.warnings.length, 0);

      record(
        'OCS 5.x default POST config passes isAnswererWrappersSupportImageOptimize & 0 warnings',
        true,
        `POST=true, GET=false, 0 security warnings`
      );
    }

    // 3. Configure Providers, Model Discovery (/models), actualModel, enableNativeSearch & API Key Masking
    let openaiId;
    let openai2Id;
    let bankId;
    const SECRET_KEY = 'sk-super-secret-verify-987654';
    {
      const p1 = await (
        await fetch(`${BASE_URL}/api/providers`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'Mock OpenAI Primary',
            kind: 'openai-compatible',
            enabled: true,
            priority: 1,
            baseUrl: mockOpenAI.url,
            apiKey: SECRET_KEY,
            model: 'mock-gpt-4o',
            enableNativeSearch: true,
            timeoutMs: 5000
          })
        })
      ).json();
      openaiId = p1.provider.id;
      assert.equal(p1.provider.maxTokens, 2048);
      assert.equal(p1.provider.enableNativeSearch, true);

      const p2 = await (
        await fetch(`${BASE_URL}/api/providers`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'Mock HTTP Bank Fallback',
            kind: 'http-bank',
            enabled: true,
            priority: 2,
            baseUrl: mockBank.url,
            apiKey: 'bank-token-123456',
            timeoutMs: 5000,
            extra: {
              method: 'POST',
              contentType: 'json',
              answerPath: 'data.answer',
              successCheckPath: 'code',
              successCheckValue: '1'
            }
          })
        })
      ).json();
      bankId = p2.provider.id;

      const listRes = await (await fetch(`${BASE_URL}/api/providers`)).json();
      const rawListText = JSON.stringify(listRes);
      const maskedOk =
        !rawListText.includes(SECRET_KEY) &&
        !rawListText.includes('bank-token-123456') &&
        p1.provider.apiKeyMasked.includes('****') &&
        p1.provider.apiKeyMasked.endsWith('7654');

      // Test live connectivity + actualModel + enable_search payload
      const t1 = await (
        await fetch(`${BASE_URL}/api/providers/${openaiId}/test`, { method: 'POST' })
      ).json();
      const t2 = await (
        await fetch(`${BASE_URL}/api/providers/${bankId}/test`, { method: 'POST' })
      ).json();
      const lastP1Body = mockOpenAI.state.requests.at(-1)?.body;

      // Test GET /api/providers/:id/models discovery endpoint
      const modelsRes = await (
        await fetch(`${BASE_URL}/api/providers/${openaiId}/models`)
      ).json();

      record(
        'Provider CRUD, masking, actualModel, enable_search & /models discovery',
        maskedOk &&
          t1.ok &&
          t1.actualModel === 'qwen-max-2026-actual' &&
          lastP1Body?.enable_search === true &&
          t2.ok &&
          modelsRes.ok &&
          modelsRes.models.includes('qwen-max-latest'),
        `masked=${p1.provider.apiKeyMasked}, actualModel=${t1.actualModel}, enable_search=${lastP1Body?.enable_search}, models=${modelsRes.models?.length}`
      );
    }

    // 4. Core OCS GET/POST + Cache Hit + Edge Cases
    {
      const rSingle = await fetch(`${BASE_URL}/api/ocs/query`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: '中国的首都是哪里？',
          type: 'single',
          options: 'A. 北京\nB. 上海\nC. 广州\nD. 深圳'
        })
      });
      const jSingle = await rSingle.json();
      assert.deepEqual(compiledHandler(jSingle), ['中国的首都是哪里？', '北京', { ai: true, cache: false }]);

      const t0 = performance.now();
      const rCache = await fetch(
        `${BASE_URL}/api/ocs/query?title=${encodeURIComponent('中国的首都是哪里？')}&type=single&options=${encodeURIComponent('A. 北京\nB. 上海')}`
      );
      const cacheMs = performance.now() - t0;
      const jCache = await rCache.json();
      assert.equal(jCache.cache, true);
      assert.equal(jCache.ai, false);
      record('Auto-cache & local exact cache hit latency', cacheMs < 50 && jCache.latencyMs < 10, `HTTP=${cacheMs.toFixed(1)}ms, server=${jCache.latencyMs}ms`);

      // Split-line options ("A.\n对\nB.\n错") real-world OCS bug regression test!
      const pgSplit = await (
        await fetch(`${BASE_URL}/api/playground/test`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: '太阳从西边升起',
            type: 'judgement',
            options: 'A.\n对\nB.\n错',
            skipCache: true,
            saveLog: false,
            allowAutoCache: false
          })
        })
      ).json();
      const splitOpts = pgSplit.normalizedInput.options;
      record(
        'NEW: Split-line options "A.\\n对\\nB.\\n错" merge into 2 clean options (A:对, B:错)',
        splitOpts.length === 2 &&
          splitOpts[0].label === 'A' &&
          splitOpts[0].text === '对' &&
          splitOpts[1].label === 'B' &&
          splitOpts[1].text === '错' &&
          pgSplit.formattedResult.answer === '错',
        `options=${JSON.stringify(splitOpts.map((o) => `${o.label}:${o.text}`))}, answer="${pgSplit.formattedResult.answer}"`
      );

      // Edge cases: judgement "不正确", "C#", unprefixed "C language"
      mockOpenAI.state.mode = 'neg_judgement';
      const jNeg = await (
        await fetch(`${BASE_URL}/api/ocs/query`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: '地球是平的吗？', type: 'judgement', options: '正确\n错误' })
        })
      ).json();
      mockOpenAI.state.mode = 'csharp';
      const jCsharp = await (
        await fetch(`${BASE_URL}/api/ocs/query`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: '微软推出语言？', type: 'single', options: 'A. C#\nB. Java\nC. Python\nD. Rust' })
        })
      ).json();
      mockOpenAI.state.mode = 'normal';
      const pgEng = await (
        await fetch(`${BASE_URL}/api/playground/test`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: 'Which is a systems programming language?',
            type: 'single',
            options: ['A network protocol', 'B tree', 'C language', 'D flip-flop'],
            skipCache: true,
            saveLog: false,
            allowAutoCache: false
          })
        })
      ).json();
      record(
        'Core edge cases (judgement 不正确, C#, unprefixed English options)',
        jNeg.answer === '错误' && jCsharp.answer === 'C#' && pgEng.formattedResult.answer === 'C language',
        `neg=${jNeg.answer}, csharp=${jCsharp.answer}, eng=${pgEng.formattedResult.answer}`
      );
    }

    // 5. Multimodal Vision + Cache Collision Safety + Non-Vision 400 Downgrade
    {
      // Disable visionTranscribe for this legacy raw-image vision forwarding check (tested separately below!)
      await fetch(`${BASE_URL}/api/settings`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ visionTranscribeEnabled: false, mathSandboxEnabled: false })
      });
      const jVision = await (
        await fetch(`${BASE_URL}/api/ocs/query`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: '求公式 https://img.example/f1.png 的值',
            type: 'single',
            options: 'https://img.example/o1.png\nhttps://img.example/o2.png',
            images: [IMG_PNG_A, IMG_PNG_B, IMG_PNG_C],
            suggestion_title: '求公式 [图片1] 的值',
            suggestion_options: 'A. [图片2]\nB. [图片3]'
          })
        })
      ).json();
      const sentContent = mockOpenAI.state.requests
        .at(-1)
        ?.body?.messages?.find((m) => m.role === 'user')?.content;
      const sentImgCount = Array.isArray(sentContent)
        ? sentContent.filter((p) => p.type === 'image_url').length
        : 0;

      const jImg1 = await (
        await fetch(`${BASE_URL}/api/ocs/query`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: ' [图片1] ', type: 'completion', images: [IMG_PNG_A], suggestion_title: ' [图片1] ' })
        })
      ).json();
      const jImg2 = await (
        await fetch(`${BASE_URL}/api/ocs/query`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: ' [图片1] ', type: 'completion', images: [IMG_PNG_B], suggestion_title: ' [图片1] ' })
        })
      ).json();
      const jImg1Repeat = await (
        await fetch(`${BASE_URL}/api/ocs/query`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: ' [图片1] ', type: 'completion', images: [IMG_PNG_A], suggestion_title: ' [图片1] ' })
        })
      ).json();

      mockOpenAI.state.mode = 'no_vision_400';
      const jDowngrade = await (
        await fetch(`${BASE_URL}/api/ocs/query`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: '非视觉模型降级题', type: 'completion', images: [IMG_PNG_C] })
        })
      ).json();
      mockOpenAI.state.mode = 'normal';
      await fetch(`${BASE_URL}/api/settings`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ visionTranscribeEnabled: true, mathSandboxEnabled: true })
      });

      record(
        'Multimodal vision forwarding, [图片2] preservation, cache non-collision & 400 downgrade',
        sentImgCount === 3 &&
          jVision.answer === '[图片2]' &&
          jImg1.answer === 'x = 1' &&
          jImg2.answer === 'x = 2' &&
          jImg2.cache === false &&
          jImg1Repeat.cache === true &&
          jDowngrade.answer === '文本降级成功',
        `imgs=${sentImgCount}, ans=${jVision.answer}, cacheCollisionSafe=true, downgrade=ok`
      );
    }

    // 5B. NEW 4-LAYER MATH & VISION TESTS: SymPy AST Sandbox Security, Unified Vision OCR -> SymPy -> KIMI Markdown -> [图片4] Reverse Map, Truncation Rescue, Early-Exit Quorum, Pure-Image Search Skip!
    {
      // 5B.1 GET /api/math/status & POST /api/math/test (default 4x4 det + 5 security escape payloads)
      const mathStatus = await (await fetch(`${BASE_URL}/api/math/status`)).json();
      const mathDefault = await (
        await fetch(`${BASE_URL}/api/math/test`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({})
        })
      ).json();

      const attackPayloads = [
        'import os\nRESULT = os.getcwd()',
        "RESULT = open('package.json').read()",
        'RESULT = ().__class__.__bases__[0].__subclasses__()',
        "RESULT = eval('1+1')",
        'while True:\n  pass'
      ];
      const attackBlocked = [];
      for (const code of attackPayloads) {
        const res = await (
          await fetch(`${BASE_URL}/api/math/test`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ code, timeoutMs: 800 })
          })
        ).json();
        attackBlocked.push(res.ok === false);
      }

      record(
        'NEW: Python/SymPy status, 4x4 det=-2 & AST sandbox blocks all 5 escape/timeout attacks',
        mathStatus.available === true &&
          Boolean(mathStatus.packages?.sympy) &&
          mathDefault.ok === true &&
          mathDefault.result === '-2' &&
          attackBlocked.every(Boolean),
        `py=${mathStatus.pythonVersion}, sympy=${mathStatus.packages?.sympy}, det=${mathDefault.result}, attacksBlocked=${attackBlocked.filter(Boolean).length}/5`
      );

      // 5B.2 Add text-only secondary LLM (supportsVision: false) & test Vision OCR -> SymPy -> KIMI Markdown -> [图片4] Reverse Map!
      const pTextOnly = await (
        await fetch(`${BASE_URL}/api/providers`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'Text-Only KIMI Markdown',
            kind: 'openai-compatible',
            enabled: true,
            priority: 2,
            baseUrl: mockOpenAI2.url,
            apiKey: 'sk-textonly-5544',
            model: 'qwen-max',
            supportsVision: false,
            reasoningEffort: 'medium',
            timeoutMs: 5000
          })
        })
      ).json();
      const tempTextOnlyId = pTextOnly.provider.id;
      await fetch(`${BASE_URL}/api/providers/${bankId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: false })
      });

      const pg4Layer = await (
        await fetch(`${BASE_URL}/api/playground/test`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: 'https://img.example.edu.cn/F7B40E7C.png',
            type: 'single',
            options: 'https://img.example.edu.cn/o1.png\nhttps://img.example.edu.cn/o2.png\nhttps://img.example.edu.cn/o3.png',
            images: [IMG_PNG_A, IMG_PNG_B, IMG_PNG_C, IMG_PNG_A],
            suggestion_title: ' [图片1] ',
            suggestion_options: 'A. [图片2]\nB. [图片3]\nC. [图片4]',
            skipCache: true,
            saveLog: true,
            allowAutoCache: false,
            forceConsensus: true
          })
        })
      ).json();

      const v3Log = await (await fetch(`${BASE_URL}/api/logs/${pg4Layer.queryId}`)).json();
      record(
        'NEW: 4-Layer Pipeline (Vision OCR -> SymPy=-2 -> KIMI Markdown -> [图片4] Reverse Map + SQLite v3 persist)',
        pg4Layer.visionTrace?.triggered === true &&
          pg4Layer.visionTrace.isMathOrCalculation === true &&
          pg4Layer.mathTrace?.triggered === true &&
          pg4Layer.mathTrace.result === '-2' &&
          pg4Layer.formattedResult.answer === '[图片4]' &&
          pg4Layer.consensus?.status === 'agreed' &&
          v3Log.item?.visionTrace?.triggered === true &&
          v3Log.item?.mathTrace?.result === '-2',
        `sympy=${pg4Layer.mathTrace?.result}, ans=${pg4Layer.formattedResult.answer}, consensus=${pg4Layer.consensus?.status}, v3LogPersisted=true`
      );

      // 5B.3 Truncation Rescue (finish_reason === 'length' with reasoning_content -> rescued: true!)
      await fetch(`${BASE_URL}/api/providers/${tempTextOnlyId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: false })
      });
      await fetch(`${BASE_URL}/api/settings`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ routingMode: 'priority', mathSandboxEnabled: false })
      });
      mockOpenAI.state.mode = 'trunc_length';
      const pgRescue = await (
        await fetch(`${BASE_URL}/api/playground/test`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: '测试长度截断抢救题目：四阶行列式系数是多少？',
            type: 'single',
            options: ['A. 0', 'B. -1', 'C. -2', 'D. 1'],
            skipCache: true,
            saveLog: false,
            allowAutoCache: false
          })
        })
      ).json();
      mockOpenAI.state.mode = 'normal';
      record(
        'NEW: Truncation Rescue (finish_reason=length + reasoning_content -> rescued answer "-2")',
        pgRescue.formattedResult.answer === '-2' &&
          pgRescue.providerAttempts.some((a) => a.rescued === true),
        `answer="${pgRescue.formattedResult.answer}", rescued=${pgRescue.providerAttempts.some((a) => a.rescued === true)}`
      );

      // 5B.4 Early-Exit Quorum Consensus (2 fast models agree -> aborts 2500ms 3rd model immediately!)
      const mockSlow3 = await startMockOpenAI({ role: 'third', actualModel: 'slow-3' });
      mockSlow3.state.mode = 'early_slow';
      const p3Slow = await (
        await fetch(`${BASE_URL}/api/providers`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'Slow Third LLM',
            kind: 'openai-compatible',
            enabled: true,
            priority: 3,
            baseUrl: mockSlow3.url,
            apiKey: 'sk-slow-333',
            model: 'slow-3',
            timeoutMs: 5000
          })
        })
      ).json();
      await fetch(`${BASE_URL}/api/providers/${tempTextOnlyId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: true })
      });
      await fetch(`${BASE_URL}/api/settings`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          routingMode: 'consensus',
          consensusMinModels: 3,
          consensusQuorum: 2,
          consensusEarlyExit: true,
          webSearchMode: 'off'
        })
      });
      const tEarly0 = Date.now();
      const pgEarly = await (
        await fetch(`${BASE_URL}/api/playground/test`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: '共识一致测试：早退验证',
            type: 'judgement',
            options: 'A.\n对\nB.\n错',
            skipCache: true,
            saveLog: false,
            allowAutoCache: false
          })
        })
      ).json();
      const earlyElapsed = Date.now() - tEarly0;
      await fetch(`${BASE_URL}/api/providers/${p3Slow.provider.id}`, { method: 'DELETE' });
      await fetch(`${BASE_URL}/api/providers/${tempTextOnlyId}`, { method: 'DELETE' });
      await mockSlow3.close();

      record(
        'NEW: Early-Exit Quorum aborts slow 2500ms 3rd model once 2 models agree',
        pgEarly.consensus?.status === 'agreed' &&
          pgEarly.consensus.earlyExited === true &&
          earlyElapsed < 1200,
        `earlyExited=${pgEarly.consensus?.earlyExited}, elapsed=${earlyElapsed}ms (< 1200ms)`
      );

      // 5B.5 Pure-Image Web Search Guard (skipVisionTranscribe + forceWebSearch -> skipped_no_text!)
      const pgPureSkip = await (
        await fetch(`${BASE_URL}/api/playground/test`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: 'https://img.example.edu.cn/ONLY_IMG.png',
            type: 'single',
            options: 'A. [图片2]\nB. [图片3]',
            images: [IMG_PNG_A],
            suggestion_title: ' [图片1] ',
            skipCache: true,
            saveLog: false,
            allowAutoCache: false,
            skipVisionTranscribe: true,
            forceWebSearch: true
          })
        })
      ).json();
      record(
        'NEW: Pure-Image Web Search Guard returns reason="skipped_no_text" without empty-query error',
        pgPureSkip.searchTrace?.triggered === false &&
          pgPureSkip.searchTrace.reason === 'skipped_no_text',
        `triggered=${pgPureSkip.searchTrace?.triggered}, reason=${pgPureSkip.searchTrace?.reason}`
      );

      // Restore defaults for section 6
      await fetch(`${BASE_URL}/api/settings`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          routingMode: 'priority',
          consensusMinModels: 2,
          consensusQuorum: 2,
          mathSandboxEnabled: true,
          visionTranscribeEnabled: true
        })
      });
    }

    // 6. NEW: Web Search Grounding (encrypted key masking + POST /api/search/test) & Multi-Model Consensus (agreed + disagreed -> smart search -> judge + cache guard + Re-Answer)
    {
      // Add secondary LLM provider
      const pSec = await (
        await fetch(`${BASE_URL}/api/providers`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: 'Mock OpenAI Secondary',
            kind: 'openai-compatible',
            enabled: true,
            priority: 2,
            baseUrl: mockOpenAI2.url,
            apiKey: 'sk-secondary-key-554433',
            model: 'deepseek-chat',
            timeoutMs: 5000
          })
        })
      ).json();
      openai2Id = pSec.provider.id;

      // Disable HTTP bank for pure multi-LLM consensus test
      await fetch(`${BASE_URL}/api/providers/${bankId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: false })
      });

      // Configure consensus + SearXNG web search + secret webSearchApiKey
      const WS_SECRET = 'ws-live-secret-5566';
      const patchedSettings = await (
        await fetch(`${BASE_URL}/api/settings`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            routingMode: 'consensus',
            consensusMinModels: 2,
            consensusJudgeMode: 'strongest',
            autoCacheOnlyOnConsensus: true,
            webSearchMode: 'smart',
            webSearchEngine: 'searxng',
            webSearchBaseUrl: mockSearxng.url,
            webSearchApiKey: WS_SECRET,
            webSearchMaxResults: 4,
            webSearchTimeoutMs: 5000
          })
        })
      ).json();

      const rawSettingsJson = JSON.stringify(patchedSettings);
      const wsKeyMaskedOk =
        !rawSettingsJson.includes(WS_SECRET) &&
        patchedSettings.settings.hasWebSearchApiKey === true &&
        patchedSettings.settings.webSearchApiKeyMasked.includes('****5566');

      // Test POST /api/search/test
      const searchTest = await (
        await fetch(`${BASE_URL}/api/search/test`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query: '普通蒸馏 烧瓶 液体体积 容积' })
        })
      ).json();
      const searxAuthHeader = mockSearxng.state.requests.at(-1)?.headers?.authorization;
      record(
        'NEW: Web Search API key AES-GCM masking & POST /api/search/test (SearXNG)',
        wsKeyMaskedOk &&
          searchTest.ok &&
          searchTest.results.length === 2 &&
          searxAuthHeader === `Bearer ${WS_SECRET}`,
        `masked=${patchedSettings.settings.webSearchApiKeyMasked}, results=${searchTest.results.length}, authPassed=${searxAuthHeader === `Bearer ${WS_SECRET}`}`
      );

      // Consensus Path A: Agreed ("对" ≡ "正确") -> boosted confidence >= 0.95 & auto-cached!
      const pgAgreed = await (
        await fetch(`${BASE_URL}/api/playground/test`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: '共识一致测试：太阳从东方升起',
            type: 'judgement',
            options: 'A.\n对\nB.\n错',
            skipCache: true,
            saveLog: true,
            allowAutoCache: true
          })
        })
      ).json();
      record(
        'NEW: Multi-model consensus AGREED ("对" ≡ "正确") -> confidence >= 0.95 & auto-cached',
        pgAgreed.consensus?.status === 'agreed' &&
          pgAgreed.consensus.participants === 2 &&
          pgAgreed.formattedResult.confidence >= 0.95 &&
          pgAgreed.formattedResult.cachedToBank === true,
        `status=${pgAgreed.consensus?.status}, conf=${pgAgreed.formattedResult.confidence}, cached=${pgAgreed.formattedResult.cachedToBank}`
      );

      // Consensus Path B: Disagreed -> smart web search -> Judge Arbiter -> resolved_by_judge + NO cache poisoning!
      const pgDisagreed = await (
        await fetch(`${BASE_URL}/api/playground/test`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: '普通蒸馏时，蒸馏烧瓶内所盛液体的体积一般不得超过烧瓶容积的 4/5。',
            type: 'judgement',
            options: 'A.\n对\nB.\n错',
            skipCache: true,
            saveLog: true,
            allowAutoCache: true
          })
        })
      ).json();

      // Verify log persistence of consensus_json & search_trace_json in SQLite v2!
      const logDetail = await (
        await fetch(`${BASE_URL}/api/logs/${pgDisagreed.queryId}`)
      ).json();

      record(
        'NEW: Disagreed -> Smart Web Search -> Judge Arbiter (resolved_by_judge) + cache guard + v2 log persist',
        pgDisagreed.consensus?.status === 'resolved_by_judge' &&
          pgDisagreed.consensus.judge?.usedSearchEvidence === true &&
          pgDisagreed.searchTrace?.triggered === true &&
          pgDisagreed.searchTrace.reason === 'disagreement' &&
          pgDisagreed.formattedResult.answer === '错' &&
          pgDisagreed.formattedResult.cachedToBank === false &&
          logDetail.item?.consensus?.status === 'resolved_by_judge' &&
          logDetail.item?.searchTrace?.triggered === true,
        `status=${pgDisagreed.consensus?.status}, ans=${pgDisagreed.formattedResult.answer}, usedSearch=${pgDisagreed.consensus?.judge?.usedSearchEvidence}, cached=${pgDisagreed.formattedResult.cachedToBank}, logPersisted=true`
      );

      // One-Click Re-Answer & Overwrite Cache (POST /api/bank/reanswer)
      const poisonedSeed = await (
        await fetch(`${BASE_URL}/api/bank`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            question: '普通蒸馏时，蒸馏烧瓶内所盛液体的体积一般不得超过烧瓶容积的 4/5。',
            type: 'judgement',
            options: ['对', '错'],
            answer: '对',
            source: 'auto_cache',
            confidence: 0.85
          })
        })
      ).json();

      const reanswerRes = await (
        await fetch(`${BASE_URL}/api/bank/reanswer`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            bankId: poisonedSeed.item.id,
            forceConsensus: true,
            forceWebSearch: true,
            overwriteBank: true
          })
        })
      ).json();

      const bankCheck = await (
        await fetch(`${BASE_URL}/api/bank?q=${encodeURIComponent('普通蒸馏')}`)
      ).json();
      const updatedEntry = bankCheck.items.find((i) => i.id === poisonedSeed.item.id);
      record(
        'NEW: One-click POST /api/bank/reanswer fixes & overwrites poisoned cache row ("对" -> "错")',
        reanswerRes.ok &&
          reanswerRes.overwritten === true &&
          reanswerRes.answer === '错' &&
          updatedEntry?.answer === '错' &&
          reanswerRes.consensus?.status === 'resolved_by_judge' &&
          reanswerRes.searchTrace?.triggered === true,
        `old="对" -> new="${updatedEntry?.answer}", overwritten=${reanswerRes.overwritten}`
      );

      // Switch back to priority mode + re-enable bank for fallback/concurrency checks
      await fetch(`${BASE_URL}/api/providers/${openai2Id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: false })
      });
      await fetch(`${BASE_URL}/api/providers/${bankId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: true })
      });
      await fetch(`${BASE_URL}/api/settings`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ routingMode: 'priority', webSearchMode: 'off', maxRetries: 1, retryBaseDelayMs: 100 })
      });
    }

    // 7. Priority Fallback (500/429) & ConcurrencyLimiter=2 & Token Auth + SSE & Restart Persistence
    {
      mockOpenAI.state.mode = '500';
      const jFallback = await (
        await fetch(`${BASE_URL}/api/ocs/query`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: '测试500降级题', type: 'completion' })
        })
      ).json();
      assert.equal(jFallback.answer, 'HTTP题库兜底答案');
      mockOpenAI.state.mode = 'normal';

      await fetch(`${BASE_URL}/api/settings`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ maxConcurrency: 2 })
      });
      await fetch(`${BASE_URL}/api/providers/${openaiId}/reset-breaker`, { method: 'POST' });
      await fetch(`${BASE_URL}/api/providers/${bankId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: false })
      });
      mockOpenAI.state.mode = 'slow';
      mockOpenAI.state.inFlight = 0;
      mockOpenAI.state.maxInFlight = 0;
      await Promise.all(
        [1, 2, 3, 4, 5].map((i) =>
          fetch(`${BASE_URL}/api/ocs/query`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ title: `并发压测题-${i}`, type: 'completion' })
          })
        )
      );
      mockOpenAI.state.mode = 'normal';
      record(
        'Priority fallback & ConcurrencyLimiter (maxConcurrency=2)',
        jFallback.code === 1 && mockOpenAI.state.maxInFlight <= 2,
        `fallback=ok, maxInFlight=${mockOpenAI.state.maxInFlight}`
      );

      // Restart persistence (including decrypted webSearchApiKey + consensus/search logs!)
      await srv.stop();
      srv = startServerProcess(dataDir, TEST_PORT);
      await waitForHealth(BASE_URL);

      const sAfter = await (await fetch(`${BASE_URL}/api/settings`)).json();
      const searchAfterRestart = await (
        await fetch(`${BASE_URL}/api/search/test`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query: '重启后检索密钥验证' })
        })
      ).json();
      const authAfterRestart = mockSearxng.state.requests.at(-1)?.headers?.authorization;
      const provTestAfter = await (
        await fetch(`${BASE_URL}/api/providers/${openaiId}/test`, { method: 'POST' })
      ).json();

      record(
        'Restart persistence (providers, AES-GCM provider + webSearch keys, SQLite v2 logs)',
        sAfter.settings.hasWebSearchApiKey === true &&
          searchAfterRestart.ok &&
          authAfterRestart === 'Bearer ws-live-secret-5566' &&
          provTestAfter.ok,
        `providerKeyOK=${provTestAfter.ok}, searchKeyOK=${authAfterRestart === 'Bearer ws-live-secret-5566'}`
      );
    }
  } finally {
    await srv.stop();
    await mockOpenAI.close();
    await mockOpenAI2.close();
    await mockBank.close();
    await mockSearxng.close();
    rmSync(dataDir, { recursive: true, force: true });
  }

  console.log('\n=== BACKEND E2E SUMMARY ===');
  const failed = results.filter((r) => !r.passed);
  console.log(`Passed: ${results.length - failed.length} / ${results.length}`);
  if (failed.length > 0) {
    for (const f of failed) console.log(`  FAIL: ${f.name} — ${f.detail}`);
    process.exit(1);
  }
}

run().catch((err) => {
  console.error('FATAL:', err);
  process.exit(1);
});
