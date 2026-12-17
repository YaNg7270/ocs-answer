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
const PORT = 13898;
const MOCK_LLM_PORT = 13899;
const BASE_URL = `http://127.0.0.1:${PORT}`;

let passed = 0;
let failed = 0;
function check(name, cond, detail = '') {
  if (cond) {
    passed++;
    console.log(`[PASS] ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    failed++;
    console.error(`[FAIL] ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const mockLlm = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  const prompt = JSON.stringify(body.messages || []);
  let obj = { answers: ['北京'], confidence: 0.99, explanation: '中华人民共和国的首都是北京。' };
  if (prompt.includes('80') || prompt.includes('端口号')) {
    obj = { answers: ['80'], confidence: 0.99, explanation: 'HTTP 协议默认使用 80 端口，HTTPS 默认使用 443 端口。' };
  } else if (prompt.includes('TCP')) {
    obj = { answers: ['TCP'], confidence: 0.98, explanation: 'TCP 是面向连接的传输层协议。' };
  }
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(
    JSON.stringify({
      id: 'mock-ui-1',
      model: body.model || 'deepseek-chat',
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(obj) } }],
      usage: { prompt_tokens: 15, completion_tokens: 15, total_tokens: 30 }
    })
  );
});

const tempDir = mkdtempSync(join(tmpdir(), 'ocs-tiku-ui-'));
await new Promise((r) => mockLlm.listen(MOCK_LLM_PORT, '127.0.0.1', r));

const child = spawn(process.execPath, [SERVER_ENTRY], {
  cwd: WORKSPACE,
  env: { ...process.env, HOST: '127.0.0.1', PORT: String(PORT), DATA_DIR: tempDir, LOG_LEVEL: 'warn' },
  stdio: ['ignore', 'pipe', 'pipe']
});

async function waitForHealth() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`${BASE_URL}/api/health`);
      if (r.ok) return await r.json();
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('Server failed to start');
}

const consoleErrors = [];
const pageErrors = [];
const failedRequests = [];

let browser;
try {
  await waitForHealth();

  // Seed a mock LLM provider & switch to priority mode so live "实测 TikuAdapter 接口" responds deterministically
  await fetch(`${BASE_URL}/api/providers`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'DeepSeek Mock',
      kind: 'openai-compatible',
      enabled: true,
      priority: 10,
      baseUrl: `http://127.0.0.1:${MOCK_LLM_PORT}/v1`,
      apiKey: 'sk-mock-123456',
      model: 'deepseek-chat',
      temperature: 0.1,
      maxTokens: 512,
      timeoutMs: 5000
    })
  });
  await fetch(`${BASE_URL}/api/settings`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ routingMode: 'priority', mathSandboxEnabled: false })
  });

  // Also trigger one live POST /api/tiku-adapter/search?wannengDisable=1 so Logs & LiveConsole already have rich TikuAdapter rows
  await fetch(`${BASE_URL}/api/tiku-adapter/search?wannengDisable=1`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      question: '以下哪种传输层协议提供面向连接的可靠交付？',
      options: ['UDP', 'TCP', 'IP', 'ICMP'],
      type: 0
    })
  });

  browser = await chromium.launch({
    executablePath: CHROME_PATH,
    headless: true,
    args: ['--no-sandbox', '--disable-gpu']
  });

  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    permissions: ['clipboard-read', 'clipboard-write']
  });
  const page = await context.newPage();

  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('response', (res) => {
    if (res.status() >= 400 && res.url().includes('/api/')) {
      failedRequests.push(`${res.status()} ${res.url()}`);
    }
  });

  await page.goto(BASE_URL, { waitUntil: 'networkidle' });
  await page.waitForTimeout(400);

  // 1. Live Console — verify Tiku badge renders cleanly
  const hasTikuBadgeLive = await page.locator('text=Tiku').first().isVisible();
  check('Live Console: renders compact Tiku channel badge for TikuAdapter traffic', hasTikuBadgeLive);
  const liveOverflow1440 = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  check('Live Console 1440x900: zero horizontal overflow', !liveOverflow1440);

  // 2. OCS Bridge View — TikuAdapter Compatible Endpoint Card + Copy + Live Test!
  await page.getByRole('button', { name: /OCS 接入配置/ }).click();
  await page.waitForTimeout(350);

  const tikuCardHeading = page.locator('text=TikuAdapter 兼容接口').first();
  await tikuCardHeading.scrollIntoViewIfNeeded();
  check('OCS Bridge: TikuAdapter 兼容接口 card visible', await tikuCardHeading.isVisible());

  const urlDisplayed = await page.locator(`text=http://127.0.0.1:${PORT}/api/tiku-adapter/search`).first().isVisible();
  check('OCS Bridge: live copy-ready /api/tiku-adapter/search URL shown', urlDisplayed);

  // Click Copy button
  await page.getByRole('button', { name: /复制兼容地址/ }).click();
  await page.waitForTimeout(200);
  const copiedFeedback = await page.getByRole('button', { name: /已复制/ }).isVisible();
  check('OCS Bridge: 复制兼容地址 shows 已复制 feedback', copiedFeedback);

  // Click Live Test TikuAdapter button!
  await page.getByRole('button', { name: /实测 TikuAdapter 接口/ }).click();
  await page.waitForSelector('text=allAnswer', { timeout: 6000 });
  await page.waitForTimeout(300);

  const testResultVisible = await page.locator('text=80').first().isVisible();
  check('OCS Bridge: 实测 TikuAdapter 接口 live run succeeded & rendered allAnswer / answerKey', testResultVisible);

  // Scroll the actual scrollable container to bottom so the ENTIRE TikuAdapter card + live result is visible!
  await page.evaluate(() => {
    for (const el of document.querySelectorAll('div, main')) {
      if (el.scrollHeight > el.clientHeight + 20) {
        el.scrollTop = el.scrollHeight;
      }
    }
    window.scrollTo(0, document.body.scrollHeight);
  });
  await page.waitForTimeout(250);
  const s1 = join(SCREENSHOT_DIR, 'qa-tiku-01-ocs-bridge.png');
  await page.screenshot({ path: s1, fullPage: false });
  const ocsOverflow1440 = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  check('OCS Bridge 1440x900: zero horizontal overflow', !ocsOverflow1440);

  // 3. Providers View — Balanced 9 + 2 Preset Grid & TikuAdapter Drawer Form!
  await page.getByRole('button', { name: /API 接入源/ }).click();
  await page.waitForTimeout(350);

  const llmGroupVisible = await page.locator('text=大模型推理源').first().isVisible();
  const httpGroupVisible = await page.locator('text=外部 HTTP / TikuAdapter 题库协议').first().isVisible();
  const tikuPresetCard = page.getByRole('button', { name: /TikuAdapter 协议题库/ }).first();
  check(
    'Providers View: balanced 9+2 preset groups & TikuAdapter 协议题库 preset card visible',
    llmGroupVisible && httpGroupVisible && (await tikuPresetCard.isVisible())
  );

  // Scroll preset grid into view and capture 1440x900 screenshot
  await page.locator('text=大模型推理源').first().scrollIntoViewIfNeeded();
  await page.waitForTimeout(200);
  const s2 = join(SCREENSHOT_DIR, 'qa-tiku-02-providers-grid.png');
  await page.screenshot({ path: s2, fullPage: false });

  // Open TikuAdapter preset drawer and check pre-filled template & variable hints!
  await tikuPresetCard.click();
  await page.waitForTimeout(350);
  const hasOptionsJsonHint = await page.locator('text={{optionsJson}}').first().isVisible();
  const hasTypeCodeHint = await page.locator('text={{typeCode}}').first().isVisible();
  const drawerText = await page.locator('textarea').first().inputValue();
  check(
    'Providers Drawer: TikuAdapter preset pre-fills {{optionsJson}} & {{typeCode}} + displays cheat sheet',
    hasOptionsJsonHint && hasTypeCodeHint && drawerText.includes('{{optionsJson}}') && drawerText.includes('{{typeCode}}'),
    `bodyTemplateLen=${drawerText.length}`
  );
  const s3 = join(SCREENSHOT_DIR, 'qa-tiku-03-tiku-drawer.png');
  await page.screenshot({ path: s3, fullPage: false });

  // Close drawer cleanly (click Cancel button or press Escape)
  const cancelBtn = page.getByRole('button', { name: /取消/ }).first();
  if (await cancelBtn.isVisible()) {
    await cancelBtn.click();
  } else {
    await page.keyboard.press('Escape');
  }
  await page.waitForTimeout(200);
  const provOverflow1440 = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  check('Providers View 1440x900: zero horizontal overflow', !provOverflow1440);

  // 4. Logs & Settings View — Tiku badge in 74px table column + Channel Filter!
  await page.getByRole('button', { name: /日志与策略/ }).click();
  await page.waitForTimeout(400);

  // Check Tiku badge bounding box inside table cell (no wrap / no overflow)
  const badgeMetrics = await page.evaluate(() => {
    const badges = [...document.querySelectorAll('span')].filter((el) => el.textContent?.trim() === 'Tiku');
    if (badges.length === 0) return null;
    const b = badges[0];
    const td = b.closest('td');
    const titledEl = b.closest('[title]');
    const br = b.getBoundingClientRect();
    const tr = td ? td.getBoundingClientRect() : null;
    return {
      count: badges.length,
      title: b.getAttribute('title') || titledEl?.getAttribute('title') || null,
      badgeWidth: Math.round(br.width),
      badgeHeight: Math.round(br.height),
      tdWidth: tr ? Math.round(tr.width) : 0,
      fitsInCell: tr ? br.right <= tr.right + 1 && br.height <= 28 : true
    };
  });
  check(
    'Logs Table: compact Tiku badge fits cleanly inside 74px column with tooltip',
    Boolean(badgeMetrics && badgeMetrics.count >= 1 && badgeMetrics.title === 'TikuAdapter 协议' && badgeMetrics.fitsInCell),
    JSON.stringify(badgeMetrics)
  );

  // Filter by TikuAdapter transport in channel dropdown
  const transportSelect = page.locator('select').filter({ has: page.locator('option[value="tiku-adapter"]') }).first();
  const hasFilterOption = (await transportSelect.count()) > 0;
  if (hasFilterOption) {
    await transportSelect.selectOption('tiku-adapter');
    await page.waitForTimeout(300);
  }
  const filteredRows = await page.locator('tbody tr').count();
  check(
    'Logs View: TikuAdapter channel filter dropdown exists and filters Tiku rows cleanly',
    hasFilterOption && filteredRows >= 2,
    `filteredRows=${filteredRows}`
  );
  const s4 = join(SCREENSHOT_DIR, 'qa-tiku-04-logs-tiku-badge.png');
  await page.screenshot({ path: s4, fullPage: false });

  // 5. Responsive 1024x768 Zero Horizontal Overflow Check across ALL affected views!
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.waitForTimeout(250);
  for (const [label, btnRe] of [
    ['Logs & Settings', /日志与策略/],
    ['OCS Bridge', /OCS 接入配置/],
    ['Providers', /API 接入源/],
    ['Live Console', /实时工作台/]
  ]) {
    await page.getByRole('button', { name: btnRe }).click();
    await page.waitForTimeout(250);
    const dims = await page.evaluate(() => ({
      scrollW: document.documentElement.scrollWidth,
      clientW: document.documentElement.clientWidth
    }));
    check(`1024x768 ${label}: zero horizontal overflow`, dims.scrollW <= dims.clientW, `${dims.scrollW}/${dims.clientW}`);
  }

  check('Zero browser console errors', consoleErrors.length === 0, JSON.stringify(consoleErrors));
  check('Zero uncaught page errors', pageErrors.length === 0, JSON.stringify(pageErrors));
  check('Zero 4xx/5xx API failures', failedRequests.length === 0, JSON.stringify(failedRequests));

  console.log('\n=== TIKU-ADAPTER UI E2E SUMMARY ===');
  console.log(`Passed: ${passed} / ${passed + failed}`);
  console.log('Screenshots:', [s1, s2, s3, s4].join(', '));
  process.exitCode = failed === 0 ? 0 : 1;
} finally {
  if (browser) await browser.close();
  child.kill('SIGTERM');
  await new Promise((r) => setTimeout(r, 300));
  try { child.kill('SIGKILL'); } catch {}
  mockLlm.close();
  rmSync(tempDir, { recursive: true, force: true });
}
