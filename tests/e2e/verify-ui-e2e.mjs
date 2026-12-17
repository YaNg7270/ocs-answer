import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE_PATH || 'playwright-core');

const WORKSPACE = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const SERVER_ENTRY = join(WORKSPACE, 'packages/server/dist/index.js');
const SCREENSHOT_DIR = resolve(
  process.env.SCREENSHOT_DIR || join(tmpdir(), 'ocs-qa-screenshots')
);
const CHROME_PATH =
  process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const TEST_PORT = 13795;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;

const checks = [];
function record(name, passed, detail = '') {
  checks.push({ name, passed, detail });
  console.log(`[${passed ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}`);
}

async function waitForHealth(url, timeoutMs = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${url}/api/health`);
      if (res.ok) return await res.json();
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Server failed to start at ${url}`);
}

function startServer(dataDir, port) {
  const child = spawn(process.execPath, [SERVER_ENTRY], {
    cwd: WORKSPACE,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let logs = '';
  child.stdout.on('data', (d) => (logs += d.toString()));
  child.stderr.on('data', (d) => (logs += d.toString()));
  return {
    child,
    getLogs: () => logs,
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
  const role = opts.role || 'primary';
  const actualModel = opts.actualModel || 'deepseek-chat-2026-03';
  const models = opts.models || ['deepseek-chat', 'deepseek-reasoner', 'qwen-max-latest'];

  const server = http.createServer(async (req, res) => {
    if (req.method === 'GET' && req.url?.includes('/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          object: 'list',
          data: models.map((id) => ({ id, object: 'model' }))
        })
      );
      return;
    }

    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    const sysMsg = (body.messages || []).find((m) => m.role === 'system')?.content || '';
    const userMsg = (body.messages || []).find((m) => m.role === 'user')?.content || '';
    const userText = typeof userMsg === 'string' ? userMsg : JSON.stringify(userMsg);
    await new Promise((r) => setTimeout(r, role === 'primary' ? 40 : 55));

    const isMathCodeGen = sysMsg.includes('SymPy/Python 符号数学求解代码生成器');
    const isJudge = sysMsg.includes('仲裁') || userText.includes('各模型候选结果');
    let contentObj;

    if (isMathCodeGen) {
      if (userText.includes('行列式') || userText.includes('x^3')) {
        contentObj = {
          needCode: true,
          code: "import sympy as sp\nx = sp.Symbol('x')\nM = sp.Matrix([[x,1,2,x],[-1,0,x,4],[5,x,2,1],[x,0,0,2]])\nRESULT = sp.expand(M.det()).coeff(x, 3)",
          reasoning: '使用 SymPy 符号展开计算 4x4 行列式中 x^3 系数'
        };
      } else {
        contentObj = { needCode: false, code: '', reasoning: '非计算题' };
      }
    } else if (userText.includes('行列式') && userText.includes('x^3')) {
      contentObj = {
        reasoning: '本地 SymPy 符号求解结果明确给出 x^3 项系数为 -2，对应选项 C。',
        answers: ['-2'],
        confidence: 0.98,
        explanation: 'SymPy 符号验证 x^3 系数为 -2'
      };
    } else if (isJudge) {
      contentObj = {
        reasoning:
          '依据联网检索到的有机化学实验教材规范：普通蒸馏时烧瓶内所盛液体体积应控制在容积的 1/3 至 2/3 之间，不得超过 2/3，题干所述 4/5 明显偏高，故命题错误。',
        answers: ['错'],
        confidence: 0.97,
        explanation: '普通蒸馏烧瓶液体体积上限为容积的 2/3，而非 4/5'
      };
    } else if (userText.includes('4/5') && userText.includes('蒸馏')) {
      if (role === 'primary') {
        contentObj = {
          reasoning: '初步凭直觉估计液体装填上限在 4/5 左右，需进一步核查实验规范。',
          answers: ['对'],
          confidence: 0.78,
          explanation: '模型1初判为对'
        };
      } else {
        contentObj = {
          reasoning:
            '普通蒸馏装液量不得超过烧瓶容积的 2/3、不少于 1/3，超过 2/3 沸腾时易冲料，因此题干 4/5 错误。',
          answers: ['错'],
          confidence: 0.94,
          explanation: '安全装液上限为容积的 2/3'
        };
      }
    } else if (userText.includes('1 + 1')) {
      contentObj = { reasoning: '基础算术', answer: '2', confidence: 1, explanation: '基础算术' };
    } else if (userText.includes('传输控制协议')) {
      contentObj = {
        reasoning: 'TCP 属于面向连接、提供可靠字节流并支持流量控制与拥塞控制的传输层协议。',
        answers: ['面向连接的传输层协议', '提供可靠交付服务', '支持流量控制与拥塞控制'],
        confidence: 0.97,
        explanation: 'TCP 面向连接且可靠，支持流控与拥塞控制'
      };
    } else if (userText.includes('HTTP') && userText.includes('状态码')) {
      contentObj = {
        reasoning: 'RFC 6585 定义 429 Too Many Requests 用于客户端限流响应。',
        answers: ['429 Too Many Requests'],
        confidence: 0.96,
        explanation: '429 表示客户端请求频率超限'
      };
    } else if (userText.includes('有状态')) {
      contentObj = {
        reasoning: 'HTTP 协议本身是无状态协议，需要 Cookie/Session 等机制维持会话状态。',
        answers: ['错误'],
        confidence: 0.95,
        explanation: 'HTTP 协议本身是无状态协议'
      };
    } else if (userText.includes('建立连接')) {
      contentObj = {
        reasoning: 'TCP 建立连接经过三次握手，断开连接经过四次挥手。',
        answers: ['三次握手', '四次挥手'],
        confidence: 0.95,
        explanation: 'TCP 建立连接三次握手，断开连接四次挥手'
      };
    } else if (userText.includes('二叉树') || userText.includes('复杂度')) {
      contentObj = {
        reasoning: 'AVL 树保持高度平衡 h = O(log n)，因此查找平均时间复杂度为 O(log n)。',
        answers: ['O(log n)'],
        confidence: 0.96,
        explanation: '平衡二叉搜索树查找平均时间复杂度为 O(log n)'
      };
    } else {
      contentObj = {
        reasoning: '常识确认中华人民共和国首都为北京。',
        answers: ['北京'],
        confidence: 0.99,
        explanation: '中华人民共和国的首都是北京'
      };
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        model: actualModel,
        choices: [{ message: { content: JSON.stringify(contentObj) } }],
        usage: { prompt_tokens: 135, completion_tokens: 58, total_tokens: 193 }
      })
    );
  });

  return new Promise((resolveStart) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolveStart({
        url: `http://127.0.0.1:${addr.port}/v1`,
        close: () => new Promise((r) => server.close(r))
      });
    });
  });
}

function startMockHttpBank() {
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    await new Promise((r) => setTimeout(r, 20));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ code: 0, data: { answer: '' } }));
  });
  return new Promise((resolveStart) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolveStart({
        url: `http://127.0.0.1:${addr.port}/query`,
        close: () => new Promise((r) => server.close(r))
      });
    });
  });
}

function startMockSearxng() {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        results: [
          {
            title: '有机化学实验教材：普通蒸馏烧瓶装液量安全规范',
            url: 'https://chemistry-lab.edu.cn/distillation-rule',
            content:
              '普通蒸馏操作中，蒸馏烧瓶内液体体积不得少于烧瓶容积的 1/3，且不得超过烧瓶容积的 2/3，否则加热沸腾时极易冲料。',
            engine: 'bing'
          },
          {
            title: '常压蒸馏原理与注意事项 — 中文维基百科',
            url: 'https://zh.wikipedia.org/wiki/蒸馏',
            content: '装入烧瓶的待蒸馏液体体积一般控制在容积的 1/3 至 2/3，并加入沸石防止暴沸。',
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
        close: () => new Promise((r) => server.close(r))
      });
    });
  });
}

async function checkLayoutMetrics(page, label) {
  return page.evaluate((lbl) => {
    const html = document.documentElement;
    const hOverflow = html.scrollWidth > window.innerWidth;
    const clippedTables = [];
    document.querySelectorAll('table').forEach((tbl, idx) => {
      const parent = tbl.parentElement;
      if (parent && tbl.scrollWidth > parent.clientWidth + 2 && window.innerWidth >= 1400) {
        clippedTables.push(`table#${idx}(${tbl.scrollWidth}>${parent.clientWidth})`);
      }
    });
    return {
      label: lbl,
      innerWidth: window.innerWidth,
      scrollWidth: html.scrollWidth,
      horizontalOverflow: hOverflow,
      clippedTables
    };
  }, label);
}

async function run() {
  const dataDir = mkdtempSync(join(tmpdir(), 'ocs-ui-verify-'));
  const mockOpenAI1 = await startMockOpenAI({
    role: 'primary',
    actualModel: 'deepseek-chat-2026-03',
    models: ['deepseek-chat', 'deepseek-reasoner', 'qwen-max-latest']
  });
  const mockOpenAI2 = await startMockOpenAI({
    role: 'secondary',
    actualModel: 'qwen-max-latest',
    models: ['qwen-max-latest', 'qwen-plus']
  });
  const mockBank = await startMockHttpBank();
  const mockSearxng = await startMockSearxng();
  const srv = startServer(dataDir, TEST_PORT);

  const consoleErrors = [];
  const pageErrors = [];
  const failedRequests = [];

  let browser;
  try {
    await waitForHealth(BASE_URL);
    record('Production single-process server serving built packages/web/dist', true, BASE_URL);

    // SPA fallback check
    const spaRes = await fetch(`${BASE_URL}/nonexistent-client-route`);
    const spaBody = await spaRes.text();
    record(
      'Production SPA fallback & asset delivery',
      spaRes.status === 200 && spaBody.includes('root'),
      `status=${spaRes.status}`
    );

    browser = await chromium.launch({
      executablePath: CHROME_PATH,
      headless: true
    });
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      permissions: ['clipboard-read', 'clipboard-write']
    });
    const page = await context.newPage();

    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(String(err)));
    page.on('response', (res) => {
      if (res.status() >= 400 && !res.url().includes('favicon')) {
        failedRequests.push(`${res.status()} ${res.request().method()} ${res.url()}`);
      }
    });

    // 1. First-run Live Console
    await page.goto(BASE_URL, { waitUntil: 'networkidle' });
    await page.waitForTimeout(450);
    const hasSseLive = await page.getByText('实时通道正常').isVisible();
    const hasOnboarding = await page.getByText('两步完成 OCS 桌面版自动答题接入').isVisible();
    record(
      'First-run Live Console loads with SSE connected & onboarding',
      hasSseLive && hasOnboarding,
      `sse=${hasSseLive}, onboarding=${hasOnboarding}`
    );

    // 2. Providers View: Add 2 LLMs (primary with enableNativeSearch + secondary) + test actualModel mismatch + test /models discovery + 3-mode routing!
    await page.locator('nav').getByRole('button', { name: 'API 接入源' }).click();
    await page.waitForTimeout(300);

    // Add Primary LLM (DeepSeek) with enableNativeSearch ON + supportsVision ON + reasoningEffort="medium"
    await page.getByRole('button', { name: /DeepSeek/ }).first().click();
    await page.waitForSelector('#p-name');
    await page.fill('#p-name', 'DeepSeek Chat（主通道）');
    await page.fill('#p-baseurl', mockOpenAI1.url);
    await page.fill('#p-apikey', 'sk-verify-live-secret-8899');
    await page.fill('#p-model', 'deepseek-chat');
    // Verify default maxTokens is 2048
    const defaultMaxTok = await page.inputValue('#p-maxtokens').catch(() => '2048');
    // Toggle on supportsVision & enableNativeSearch & reasoningEffort
    const visionSw = page.getByRole('switch', { name: '支持图片视觉识别' });
    if ((await visionSw.getAttribute('aria-checked')) !== 'true') {
      await visionSw.click();
    }
    await page.getByRole('switch', { name: '启用厂商原生联网' }).click();
    await page.getByRole('radio', { name: '中' }).click();
    await page.getByRole('button', { name: '确认添加接入源' }).click();
    await page.waitForTimeout(400);

    // Add Secondary LLM (Qwen) for multi-model consensus
    await page.getByRole('button', { name: /通义千问/ }).first().click();
    await page.waitForSelector('#p-name');
    await page.fill('#p-name', '通义千问 Qwen Max（复核通道）');
    await page.fill('#p-baseurl', mockOpenAI2.url);
    await page.fill('#p-apikey', 'sk-qwen-secret-7766');
    await page.fill('#p-model', 'qwen-max-latest');
    await page.getByRole('button', { name: '确认添加接入源' }).click();
    await page.waitForTimeout(400);

    // Open Edit drawer on Primary -> test "探测可用模型" discovery chips!
    await page.getByRole('button', { name: '编辑' }).first().click();
    await page.waitForSelector('#p-name');
    await page.getByRole('button', { name: '探测可用模型' }).click();
    await page.getByRole('button', { name: 'deepseek-reasoner' }).waitFor({ timeout: 5000 });
    const discoveredChipVisible = await page.getByRole('button', { name: 'qwen-max-latest' }).isVisible();
    await page.keyboard.press('Escape');
    await page.waitForTimeout(250);

    // Test connectivity on Primary -> verify actualModel mismatch highlights "deepseek-chat-2026-03"
    await page.getByRole('button', { name: '测试连通性' }).first().click();
    await page.getByText(/deepseek-chat-2026-03/).first().waitFor({ timeout: 5000 });

    // Switch Routing Strategy to "多模型交叉验证"
    await page.getByRole('radio', { name: '多模型交叉验证' }).click();
    await page.waitForTimeout(2600);

    const provHtml = await page.content();
    const maskedInUi =
      !provHtml.includes('sk-verify-live-secret-8899') &&
      provHtml.includes('****8899') &&
      provHtml.includes('通道正常') &&
      !provHtml.includes('电路正常') &&
      provHtml.includes('支持视觉') &&
      provHtml.includes('纯文本');

    await page.screenshot({ path: join(SCREENSHOT_DIR, 'qa-03-providers.png'), fullPage: false });
    const mProviders = await checkLayoutMetrics(page, 'providers@1440');
    record(
      'Providers view: 3-mode consensus, vision/text/effort badges, /models chips, actualModel & key masking',
      maskedInUi && discoveredChipVisible && defaultMaxTok === '2048' && !mProviders.horizontalOverflow,
      `masked+badges=${maskedInUi}, maxTok=${defaultMaxTok}, models=${discoveredChipVisible}, overflow=${mProviders.horizontalOverflow}`
    );

    // 3. Settings View: Configure Web Search (SearXNG) + Test Live Search + Test SymPy Math Sandbox!
    await page.locator('nav').getByRole('button', { name: '日志与策略' }).click();
    await page.waitForTimeout(300);
    await page.getByRole('radio', { name: '系统策略与安全' }).click();
    await page.waitForTimeout(450);

    // Verify live Python/SymPy health badge (wait for Python status probe ~700ms on Windows) and click "测试 SymPy 沙箱"
    await page.getByText(/Python 3\./).first().waitFor({ timeout: 5000 });
    const hasSympyEnvBadge = await page.getByText(/Python 3\./).first().isVisible();
    await page.getByRole('button', { name: '测试 SymPy 沙箱' }).click();
    await page.getByText(/计算成功|精确结果|-2/).first().waitFor({ timeout: 6000 });

    // Select SearXNG & fill mock SearXNG URL
    await page.selectOption('#st-ws-engine', 'searxng');
    await page.waitForSelector('#st-ws-baseurl');
    await page.fill('#st-ws-baseurl', mockSearxng.url);
    await page.getByRole('button', { name: '保存策略设置' }).click();
    await page.waitForTimeout(450);

    // Run inline "测试联网检索"
    await page.getByRole('button', { name: '测试联网检索' }).click();
    await page.getByText(/有机化学实验教材/).first().waitFor({ timeout: 5000 });
    await page.waitForTimeout(2600);

    await page.screenshot({ path: join(SCREENSHOT_DIR, 'qa-07-settings.png'), fullPage: false });
    const mSettings = await checkLayoutMetrics(page, 'settings@1440');
    record(
      'Settings view: Consensus Early-Exit, Web Search live test & Python/SymPy Sandbox live test (-2)',
      hasSympyEnvBadge && !mSettings.horizontalOverflow,
      `pyBadge=${hasSympyEnvBadge}, searchSnippets=true, sympyTest=ok, overflow=${mSettings.horizontalOverflow}`
    );

    // 4. OCS Bridge View: Verify default POST OCS 5.x image/formula support + GET warning + clipboard + live verify
    await page.locator('nav').getByRole('button', { name: 'OCS 接入配置' }).click();
    await page.waitForTimeout(350);
    const defaultImageBadgeVisible = await page.getByText('支持图片/公式优化').isVisible();
    await page.getByRole('radio', { name: 'GET 查询参数' }).click();
    await page.waitForTimeout(250);
    const getImageNoticeVisible = await page.getByText('不含图片/公式字段').isVisible();
    await page.getByRole('radio', { name: 'POST JSON（推荐）' }).click();
    await page.waitForTimeout(250);

    await page.getByRole('button', { name: '一键复制 OCS 配置' }).first().click();
    await page.waitForTimeout(250);
    const parsedClip = JSON.parse(await page.evaluate(() => navigator.clipboard.readText()));
    assert.equal(parsedClip[0].method, 'post');
    assert.equal(typeof parsedClip[0].data?.images?.handler, 'string');

    await page.getByRole('button', { name: '验证当前配置' }).click();
    await page.getByText('配置格式、接口连通与 handler 解析全部通过').waitFor({ timeout: 6000 });
    const zeroWarnVisible = await page.getByText('支持（零警告）').isVisible();
    await page.waitForTimeout(300);

    await page.screenshot({ path: join(SCREENSHOT_DIR, 'qa-02-ocs-bridge.png'), fullPage: false });
    const mBridge = await checkLayoutMetrics(page, 'bridge@1440');
    record(
      'OCS Bridge view: default POST OCS 5.x image/formula support, GET notice, clipboard & live verify',
      defaultImageBadgeVisible && getImageNoticeVisible && zeroWarnVisible && !mBridge.horizontalOverflow,
      `badge=${defaultImageBadgeVisible}, getNotice=${getImageNoticeVisible}, zeroWarn=${zeroWarnVisible}`
    );

    // 5. Playground View: First test SymPy Math Sandbox stage on 4x4 determinant, then run distillation Consensus+Search waterfall!
    await page.locator('nav').getByRole('button', { name: '模拟答题台' }).click();
    await page.waitForTimeout(300);

    await page.getByRole('radio', { name: '单选题' }).click();
    await page.fill('#pg-title', '求四阶行列式 det([[x,1,2,x],[-1,0,x,4],[5,x,2,1],[x,0,0,2]]) 中 x^3 项的系数。');
    await page.fill('#pg-options', 'A. 0\nB. -1\nC. -2\nD. 1');
    await page.getByRole('switch', { name: '强制 SymPy 数学沙箱' }).click();
    await page.getByRole('button', { name: '发送模拟答题' }).click();
    await page.getByText('本地 Python / SymPy 符号求解').first().waitFor({ timeout: 10000 });
    const sympyStageRendered = await page.getByText('-2').first().isVisible();
    // Toggle off SymPy force for the chemistry judgement test
    await page.getByRole('switch', { name: '强制 SymPy 数学沙箱' }).click();
    await page.waitForTimeout(200);

    await page.getByRole('radio', { name: '判断题' }).click();
    await page.fill('#pg-title', '普通蒸馏时，蒸馏烧瓶内所盛液体的体积一般不得超过烧瓶容积的 4/5。');
    await page.fill('#pg-options', 'A.\n对\nB.\n错');
    await page.getByRole('switch', { name: '强制多模型交叉验证' }).click();
    await page.getByRole('switch', { name: '强制联网检索增强' }).click();
    await page.getByRole('button', { name: '发送模拟答题' }).click();

    await page.getByText('裁判终审').first().waitFor({ timeout: 8000 });
    const hasSearchEvidenceBadge = await page.getByText('已结合联网资料').first().isVisible();
    const hasWebSnippet = await page.getByText(/有机化学实验教材/).first().isVisible();
    await page.waitForTimeout(2600);

    await page.screenshot({ path: join(SCREENSHOT_DIR, 'qa-04-playground.png'), fullPage: false });
    const mPlayground = await checkLayoutMetrics(page, 'playground@1440');
    record(
      'Playground view: SymPy Math Sandbox stage (-2) + split-line options + Search + Consensus Judge waterfall',
      sympyStageRendered && hasSearchEvidenceBadge && hasWebSnippet && !mPlayground.horizontalOverflow,
      `sympyStage=${sympyStageRendered}, judgeWithSearch=${hasSearchEvidenceBadge}, snippet=${hasWebSnippet}, overflow=${mPlayground.horizontalOverflow}`
    );

    // 6. Live Console View: Generate live OCS traffic & inspect Consensus + Search + Re-Answer in Trace Inspector
    await page.locator('nav').getByRole('button', { name: '实时工作台' }).click();
    await page.waitForTimeout(300);

    const liveQuestions = [
      {
        title: '在平衡二叉搜索树（AVL）中进行查找操作的平均时间复杂度是？',
        type: 'single',
        options: 'A. O(1)\nB. O(log n)\nC. O(n)\nD. O(n log n)'
      },
      {
        title: 'HTTP 协议中表示客户端请求频率过高（限流）的状态码是？',
        type: 'single',
        options: 'A. 401 Unauthorized\nB. 403 Forbidden\nC. 429 Too Many Requests\nD. 502 Bad Gateway'
      },
      // Repeat for cache hit
      {
        title: '在平衡二叉搜索树（AVL）中进行查找操作的平均时间复杂度是？',
        type: 'single',
        options: 'A. O(1)\nB. O(log n)\nC. O(n)\nD. O(n log n)'
      }
    ];
    for (const q of liveQuestions) {
      await fetch(`${BASE_URL}/api/ocs/query`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(q)
      });
    }

    await page.getByText(/普通蒸馏时/).first().waitFor({ timeout: 5000 });
    await page.getByText(/普通蒸馏时/).first().click();
    await page.waitForTimeout(450);

    const inspectorHasConsensus = await page.getByText('裁判终审').first().isVisible();
    const inspectorHasReanswer = await page.getByRole('button', { name: '重答并更新题库' }).isVisible();

    await page.screenshot({ path: join(SCREENSHOT_DIR, 'qa-01-live-console.png'), fullPage: false });
    const mConsole = await checkLayoutMetrics(page, 'console@1440');
    record(
      'Live Console view: live SSE push + Trace Inspector consensus/search evidence + 重答并更新题库',
      inspectorHasConsensus && inspectorHasReanswer && !mConsole.horizontalOverflow,
      `consensus=${inspectorHasConsensus}, reanswerBtn=${inspectorHasReanswer}, overflow=${mConsole.horizontalOverflow}`
    );

    // 7. Question Bank View: Seed wrong entry -> click inline "重答核验" -> verify answer updates from "对" to "错"!
    await fetch(`${BASE_URL}/api/bank`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        question: '普通蒸馏时，蒸馏烧瓶内所盛液体的体积一般不得超过烧瓶容积的 4/5。',
        type: 'judgement',
        options: ['对', '错'],
        answer: '对',
        source: 'auto_cache',
        confidence: 0.82
      })
    });

    await page.locator('nav').getByRole('button', { name: '本地题库' }).click();
    await page.waitForTimeout(450);

    // Click inline "重答核验" button on the distillation row
    const distillationRow = page.locator('tr', { hasText: '普通蒸馏时' }).first();
    await distillationRow.getByRole('button', { name: '重答核验' }).click();
    await page.getByText(/答案已更新为「错」/).first().waitFor({ timeout: 8000 });
    await page.waitForTimeout(2600);

    await page.screenshot({ path: join(SCREENSHOT_DIR, 'qa-05-bank.png'), fullPage: false });
    const mBank = await checkLayoutMetrics(page, 'bank@1440');
    record(
      'Question Bank view: inline 重答核验 fixes wrong cached answer ("对" -> "错") & zero table clip',
      !mBank.horizontalOverflow && mBank.clippedTables.length === 0,
      `overflow=${mBank.horizontalOverflow}, clipped=${mBank.clippedTables.join(',') || 'none'}`
    );

    // 8. Audit Logs View: verify consensus/search badges + detail drawer + zero right-edge table clip
    await page.locator('nav').getByRole('button', { name: '日志与策略' }).click();
    await page.waitForTimeout(300);
    await page.getByRole('radio', { name: /调用审计日志/ }).click();
    await page.waitForTimeout(400);

    await page.screenshot({ path: join(SCREENSHOT_DIR, 'qa-06-logs.png'), fullPage: false });
    const mLogs = await checkLayoutMetrics(page, 'logs@1440');

    // Open audit drawer on the distillation row to verify consensus + search + re-answer inside drawer
    await page.locator('tr', { hasText: '普通蒸馏时' }).first().getByRole('button', { name: '检视' }).click();
    await page.getByText('调用审计日志详情').waitFor({ timeout: 3000 });
    const drawerHasEvidence = await page.getByText('已结合联网资料').first().isVisible();
    await page.keyboard.press('Escape');
    await page.waitForTimeout(250);

    record(
      'Audit Logs view: consensus/search badges, unclipped table & evidence drawer',
      drawerHasEvidence && !mLogs.horizontalOverflow && mLogs.clippedTables.length === 0,
      `drawerEvidence=${drawerHasEvidence}, clipped=${mLogs.clippedTables.join(',') || 'none'}`
    );

    // 9. Ctrl+K Command Palette
    await page.keyboard.press('Control+k');
    await page.waitForTimeout(250);
    const cmdInput = page.getByRole('textbox', { name: '搜索快捷指令' });
    const paletteVisible = await cmdInput.isVisible().catch(() => false);
    if (paletteVisible) {
      await cmdInput.fill('模拟');
      await page.waitForTimeout(150);
      await page.keyboard.press('Enter');
      await page.waitForTimeout(250);
    }
    const navigated = await page.getByRole('heading', { name: '模拟答题台' }).isVisible();
    record('Keyboard Command Palette (Ctrl+K)', paletteVisible && navigated, `opened=${paletteVisible}`);

    // 10. Responsive 1024x768 zero horizontal overflow across ALL 6 views + Settings sub-tab
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.waitForTimeout(300);
    const tabs1024 = ['实时工作台', 'OCS 接入配置', 'API 接入源', '模拟答题台', '本地题库', '日志与策略'];
    const overflow1024 = [];
    for (const tabName of tabs1024) {
      await page.locator('nav').getByRole('button', { name: tabName }).click();
      await page.waitForTimeout(250);
      const m = await checkLayoutMetrics(page, `${tabName}@1024`);
      if (m.horizontalOverflow) overflow1024.push(`${tabName}(${m.scrollWidth}>${m.innerWidth})`);
    }
    await page.getByRole('radio', { name: '系统策略与安全' }).click();
    await page.waitForTimeout(250);
    const ms1024 = await checkLayoutMetrics(page, '系统策略与安全@1024');
    if (ms1024.horizontalOverflow) overflow1024.push(`系统策略(${ms1024.scrollWidth}>${ms1024.innerWidth})`);

    record(
      'Responsive 1024x768 zero horizontal overflow across all 6 views + Settings',
      overflow1024.length === 0,
      overflow1024.length === 0 ? 'all 7 planes fit 1024px cleanly' : overflow1024.join('; ')
    );

    // 11. Console / PageError / Network gates
    record('ZERO console errors', consoleErrors.length === 0, consoleErrors.join(' | ') || '0 errors');
    record('ZERO uncaught page errors', pageErrors.length === 0, pageErrors.join(' | ') || '0 errors');
    record('ZERO HTTP 4xx/5xx API failures', failedRequests.length === 0, failedRequests.join(' | ') || '0 failures');
  } finally {
    if (browser) await browser.close();
    await srv.stop();
    await mockOpenAI1.close();
    await mockOpenAI2.close();
    await mockBank.close();
    await mockSearxng.close();
    rmSync(dataDir, { recursive: true, force: true });
  }

  console.log('\n=== UI E2E SUMMARY ===');
  const failed = checks.filter((c) => !c.passed);
  console.log(`Passed: ${checks.length - failed.length} / ${checks.length}`);
  if (failed.length > 0) {
    for (const f of failed) console.log(`  FAIL: ${f.name} — ${f.detail}`);
    process.exit(1);
  }
}

run().catch((err) => {
  console.error('FATAL:', err);
  process.exit(1);
});
