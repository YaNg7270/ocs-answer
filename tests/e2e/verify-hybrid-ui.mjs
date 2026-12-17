import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_CORE_PATH || 'playwright-core');

const WORKSPACE = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const SERVER_ENTRY = join(WORKSPACE, 'packages/server/dist/index.js');
const SCREENSHOT_DIR = resolve(
  process.env.SCREENSHOT_DIR || join(tmpdir(), 'ocs-qa-screenshots')
);
const CHROME_PATH =
  process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 13912;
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

const tempDir = mkdtempSync(join(tmpdir(), 'ocs-hybrid-ui-'));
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

  // Seed 2 plugin_sync rows + 1 manual row so QuestionBankView filter & mineral-teal badge shine clearly!
  await fetch(`${BASE_URL}/api/tiku-adapter/sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      question: '环己醇和硝酸切不可用同一量筒量取，因为两者相遇会发生剧烈反应，甚至引起意外。',
      options: ['错', '对'],
      type: 3,
      answer: ['对'],
      sourceLabel: 'plugin_original_bank'
    })
  });
  await fetch(`${BASE_URL}/api/tiku-adapter/sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      question: '以下哪些协议属于 TCP/IP 传输层核心协议？',
      options: ['TCP', 'HTTP', 'UDP', 'ICMP'],
      type: 1,
      answer: ['TCP', 'UDP'],
      sourceLabel: 'plugin_original_bank'
    })
  });
  await fetch(`${BASE_URL}/api/bank`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      question: '手动录入示例题：HTTP 默认端口是？',
      type: 'single',
      options: ['21', '22', '80', '443'],
      answer: '80',
      source: 'manual'
    })
  });

  browser = await chromium.launch({
    executablePath: CHROME_PATH,
    headless: true,
    args: ['--no-sandbox', '--disable-gpu']
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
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
  await page.waitForTimeout(300);

  // 1. OCS Bridge View — Download Hybrid Userscript Button + 3-Stage Relay Strip
  await page.getByRole('button', { name: 'OCS 接入配置', exact: true }).click();
  await page.waitForTimeout(350);

  const dlLink = page.locator('a', { hasText: /下载混合增强版脚本/ }).first();
  const dlVisible = await dlLink.isVisible();
  const dlHref = await dlLink.getAttribute('href');
  const dlAttr = await dlLink.getAttribute('download');
  check(
    'OCS Bridge: 下载混合增强版脚本 (.user.js) link visible with valid download href',
    dlVisible && Boolean(dlHref?.includes('/api/tiku-adapter/userscript')) && dlAttr === 'ocs-answer-hybrid.user.js',
    `href=${dlHref}, download=${dlAttr}`
  );

  // Actually fetch the exact link href from the UI to verify it returns valid downloadable .user.js!
  const fullDlUrl = new URL(dlHref, BASE_URL).toString();
  const dlResp = await fetch(fullDlUrl);
  const dlCode = await dlResp.text();
  let dlSyntaxOk = false;
  try {
    new vm.Script(dlCode);
    dlSyntaxOk = true;
  } catch {}
  check(
    'OCS Bridge: clicking download link URL serves HTTP 200 valid .user.js',
    dlResp.status === 200 && dlSyntaxOk && dlCode.includes(`:${PORT}/api/tiku-adapter/search`),
    `status=${dlResp.status}, bytes=${dlCode.length}`
  );

  // Check 3-stage relay strip text
  const hasStage1 = await page.locator('text=本地题库秒查').first().isVisible();
  const hasStage2 = await page.locator('text=原插件原题库命中并自动同步本地').first().isVisible();
  const hasStage3 = await page.locator('text=SymPy').first().isVisible();
  const hasScriptCatHint = await page.locator('text=ScriptCat').first().isVisible();
  check(
    'OCS Bridge: 3-stage hybrid relay strip & ScriptCat drag-and-drop note rendered',
    hasStage1 && hasStage2 && hasStage3 && hasScriptCatHint
  );

  // Scroll cleanly to show the entire TikuAdapter hybrid card + 3-stage relay strip!
  await page.evaluate(() => {
    for (const el of document.querySelectorAll('div, main')) {
      if (el.scrollHeight > el.clientHeight + 20) el.scrollTop = el.scrollHeight;
    }
    window.scrollTo(0, document.body.scrollHeight);
  });
  await page.waitForTimeout(250);
  const s1 = join(SCREENSHOT_DIR, 'qa-hybrid-01-ocs-bridge.png');
  await page.screenshot({ path: s1, fullPage: false });
  const ocsOverflow1440 = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  check('OCS Bridge 1440x900: zero horizontal overflow', !ocsOverflow1440);

  // 2. Question Bank View — 插件同步 (plugin_sync) Badge & Source Filter
  await page.getByRole('button', { name: /本地题库/ }).click();
  await page.waitForTimeout(400);

  const badgeCount = await page.locator('span', { hasText: /^插件同步$/ }).count();
  check('Question Bank: distinct 插件同步 badge rendered on synced rows', badgeCount >= 2, `count=${badgeCount}`);

  const sourceSelect = page.locator('select').filter({ has: page.locator('option[value="plugin_sync"]') }).first();
  const hasPluginSyncOpt = (await sourceSelect.count()) > 0;
  if (hasPluginSyncOpt) {
    await sourceSelect.selectOption('plugin_sync');
    await page.waitForTimeout(350);
  }
  const filteredRows = await page.locator('tbody tr').count();
  check(
    'Question Bank: 插件同步 (plugin_sync) filter works cleanly (filters out manual row)',
    hasPluginSyncOpt && filteredRows === 2,
    `filteredRows=${filteredRows} (expected 2)`
  );

  const s2 = join(SCREENSHOT_DIR, 'qa-hybrid-02-bank-plugin-sync.png');
  await page.screenshot({ path: s2, fullPage: false });
  const bankOverflow1440 = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  check('Question Bank 1440x900: zero horizontal overflow', !bankOverflow1440);

  // 3. Responsive 1024x768 Zero Horizontal Overflow Check
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.waitForTimeout(250);
  for (const [label, btnRe] of [
    ['Question Bank', /本地题库/],
    ['OCS Bridge', /OCS 接入配置/]
  ]) {
    await page.locator('aside').getByRole('button', { name: btnRe }).click();
    await page.waitForTimeout(250);
    const dims = await page.evaluate(() => ({
      scrollW: document.documentElement.scrollWidth,
      clientW: document.documentElement.clientWidth
    }));
    check(`1024x768 ${label}: zero horizontal overflow`, dims.scrollW <= dims.clientW, `${dims.scrollW}/${dims.clientW}`);
  }

  check('Zero browser console errors', consoleErrors.length === 0, JSON.stringify(consoleErrors));
  check('Zero uncaught page errors', pageErrors.length === 0, JSON.stringify(pageErrors));
  check('Zero HTTP 4xx/5xx API failures', failedRequests.length === 0, JSON.stringify(failedRequests));

  console.log('\n=== HYBRID UI E2E SUMMARY ===');
  console.log(`Passed: ${passed} / ${passed + failed}`);
  console.log('Screenshots:', [s1, s2].join(', '));
  process.exitCode = failed === 0 ? 0 : 1;
} finally {
  if (browser) await browser.close();
  child.kill('SIGTERM');
  await new Promise((r) => setTimeout(r, 300));
  try { child.kill('SIGKILL'); } catch {}
  rmSync(tempDir, { recursive: true, force: true });
}
