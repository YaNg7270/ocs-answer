import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export class UserscriptSourceNotFoundError extends Error {
  readonly code = 'USERSCRIPT_SOURCE_NOT_CONFIGURED';
  constructor(message: string) {
    super(message);
    this.name = 'UserscriptSourceNotFoundError';
  }
}

/**
 * Resolves a local companion userscript template path via:
 * 1. Explicit `HYBRID_SOURCE_USERSCRIPT` environment variable (recommended).
 * 2. Optional local opt-in discovery inside an untracked `scriptcat-backup-*` folder at repo root.
 */
export function findOriginalUserscriptPath(): string | null {
  const fromEnv = (process.env.HYBRID_SOURCE_USERSCRIPT ?? '').trim();
  if (fromEnv) {
    const resolvedEnv = resolve(fromEnv);
    if (existsSync(resolvedEnv)) {
      return resolvedEnv;
    }
  }

  const here = dirname(fileURLToPath(import.meta.url));
  const candidateRoots = [
    resolve(process.cwd()),
    resolve(process.cwd(), '..', '..'),
    resolve(here, '..', '..', '..', '..'),
    resolve(here, '..', '..', '..', '..', '..')
  ];

  const visited = new Set<string>();
  for (const rootDir of candidateRoots) {
    if (visited.has(rootDir) || !existsSync(rootDir)) continue;
    visited.add(rootDir);
    try {
      const entries = readdirSync(rootDir, { withFileTypes: true });
      for (const ent of entries) {
        if (!ent.isDirectory() || !ent.name.startsWith('scriptcat-backup-')) continue;
        const backupDir = join(rootDir, ent.name);
        const subFiles = readdirSync(backupDir, { withFileTypes: true });
        for (const f of subFiles) {
          if (!f.isFile() || !f.name.endsWith('.user.js')) continue;
          const candidatePath = join(backupDir, f.name);
          const snippet = readFileSync(candidatePath, 'utf8');
          if (snippet.includes('GLOBAL') && snippet.includes('formatSearchAnswer')) {
            return candidatePath;
          }
        }
      }
    } catch {
      // Ignore unreadable candidate roots
    }
  }
  return null;
}

export interface BuildHybridUserscriptOptions {
  /** Full default TikuAdapter search endpoint URL, e.g. http://127.0.0.1:3721/api/tiku-adapter/search */
  endpointUrl: string;
  /** Optional explicit path to the read-only original userscript source */
  sourceScriptPath?: string;
}

const ORIGINAL_GLOBAL_BLOCK_RE =
  /var GLOBAL = \{[\s\S]*?answerApi:\s*\{[\s\S]*?tikuAdapter:\s*data => \{[\s\S]*?\}\s*\}\s*\};/;

const ORIGINAL_FORMAT_SEARCH_RE =
  /async function formatSearchAnswer\(initData\)\s*\{[\s\S]*?return \{\s*success:\s*false,\s*msg:\s*"发生异常"\s*\+\s*e\s*\+\s*"请反馈至QQ群"\s*\+\s*QQ_GROUP\s*\};\s*\}\s*\}/;

function buildPatchedGlobalBlock(endpointUrl: string): string {
  const defaultUrlLiteral = JSON.stringify(endpointUrl);
  return `var OCS_ANSWER_DEFAULT_URL = ${defaultUrlLiteral};
var GLOBAL = {
    delay: GM_getValue("__delay", 2e3),
    fillAnswerDelay: GM_getValue("__fillAnswerDelay", 1500),
    length: GM_getValue("__length", 450),
    resolveOcsEndpoint: function() {
        var saved = GM_getValue("tiku_adapter");
        if (saved && typeof saved === "string" && saved.trim() && !saved.includes("undefined")) {
            return saved.trim();
        }
        return OCS_ANSWER_DEFAULT_URL;
    },
    buildOcsUrl: function(baseUrl, action, extraQuery) {
        var target = baseUrl;
        if (action === "sync") {
            if (/\\/search(\\?|$)/i.test(target)) {
                target = target.replace(/\\/search(?=\\?|$)/i, "/sync");
            } else {
                var qIdx = target.indexOf("?");
                if (qIdx >= 0) {
                    target = target.slice(0, qIdx).replace(/\\/+$/, "") + "/sync" + target.slice(qIdx);
                } else {
                    target = target.replace(/\\/+$/, "") + "/sync";
                }
            }
        }
        if (extraQuery) {
            target += (target.includes("?") ? "&" : "?") + extraQuery;
        }
        return target;
    },
    answerApi: {
        tikuAdapter: function(data, opts) {
            var url = GLOBAL.resolveOcsEndpoint();
            if (!url) return Promise.resolve([]);
            var cacheOnly = Boolean(opts && opts.cacheOnly);
            var timeoutMs = (opts && typeof opts.timeoutMs === "number")
                ? opts.timeoutMs
                : (cacheOnly ? 1500 : 35000);
            var query = cacheOnly ? "cacheOnly=1&wannengDisable=1" : "wannengDisable=1";
            var finalUrl = GLOBAL.buildOcsUrl(url, "search", query);
            return new Promise(function(resolve) {
                GM_xmlhttpRequest({
                    method: "POST",
                    url: finalUrl,
                    timeout: timeoutMs,
                    headers: {
                        "Content-Type": "application/json;charset=utf-8"
                    },
                    data: JSON.stringify({
                        question: data.question,
                        options: data.options,
                        type: data.type,
                        plat: data.plat,
                        qid: data.qid,
                        cacheOnly: cacheOnly
                    }),
                    onload: function(r) {
                        try {
                            var res = JSON.parse(r.responseText);
                            var allAns = res && res.answer && Array.isArray(res.answer.allAnswer)
                                ? res.answer.allAnswer
                                : [];
                            resolve(allAns);
                        } catch (e) {
                            resolve([]);
                        }
                    },
                    onerror: function() {
                        resolve([]);
                    },
                    ontimeout: function() {
                        resolve([]);
                    }
                });
            });
        },
        syncToLocal: function(data, rawAnswers, isIndexList) {
            try {
                var url = GLOBAL.resolveOcsEndpoint();
                if (!url || !data || !data.question || !Array.isArray(rawAnswers) || rawAnswers.length === 0) {
                    return;
                }
                var isCompletion = data.type === 2 || (data.type >= 4 && data.type <= 8);
                var syncParts = [];
                if (isIndexList) {
                    if (isCompletion) {
                        syncParts = rawAnswers.map(function(v) { return String(v == null ? "" : v).trim(); }).filter(Boolean);
                    } else {
                        var opts = Array.isArray(data.options) ? data.options : [];
                        for (var i = 0; i < rawAnswers.length; i++) {
                            var idx = Number(rawAnswers[i]);
                            if (Number.isInteger(idx) && idx >= 0 && idx < opts.length) {
                                var optText = String(opts[idx] || "").trim();
                                if (optText) syncParts.push(optText);
                            } else if (typeof rawAnswers[i] === "string" && rawAnswers[i].trim()) {
                                syncParts.push(rawAnswers[i].trim());
                            }
                        }
                    }
                } else {
                    // 2D list e.g. [["答案1","答案2"]] or 1D string[]
                    if (Array.isArray(rawAnswers[0])) {
                        for (var k = 0; k < rawAnswers.length; k++) {
                            if (Array.isArray(rawAnswers[k]) && rawAnswers[k].length > 0) {
                                syncParts = rawAnswers[k].map(function(v) { return String(v == null ? "" : v).trim(); }).filter(Boolean);
                                if (syncParts.length > 0) break;
                            }
                        }
                    } else {
                        syncParts = rawAnswers.map(function(v) { return String(v == null ? "" : v).trim(); }).filter(Boolean);
                    }
                }
                if (syncParts.length === 0) return;

                var syncUrl = GLOBAL.buildOcsUrl(url, "sync", "");
                GM_xmlhttpRequest({
                    method: "POST",
                    url: syncUrl,
                    timeout: 4000,
                    headers: {
                        "Content-Type": "application/json;charset=utf-8"
                    },
                    data: JSON.stringify({
                        question: data.question,
                        options: Array.isArray(data.options) ? data.options : [],
                        type: data.type,
                        answer: syncParts,
                        sourceLabel: "plugin_original_bank"
                    }),
                    onload: function() {},
                    onerror: function() {},
                    ontimeout: function() {}
                });
            } catch (_) {}
        }
    }
};`;
}

function buildPatchedFormatSearchAnswer(): string {
  return `async function formatSearchAnswer(initData) {
        const data = {
            plat: initData.plat ? parseInt(initData.plat) : null,
            qid: initData.qid ? String(initData.qid) : null,
            question: initData.question,
            options: initData.options,
            options_id: initData.options_id ? initData.options_id : [],
            type: initData.type
        };

        // Stage 1: Local SQLite Fast Probe (cacheOnly=1, 1500ms timeout, zero cloud/LLM requests)
        try {
            const localHit = await waitWithTimeout(
                GLOBAL.answerApi.tikuAdapter(data, { cacheOnly: true, timeoutMs: 1500 }),
                1500,
                "",
                []
            );
            if (Array.isArray(localHit) && localHit.length > 0) {
                try {
                    iframeMsg("tip", { tip: "[OCS Answer] 本地题库毫秒命中" });
                } catch (_) {}
                return {
                    success: true,
                    msg: "[OCS Answer] 本地题库毫秒命中",
                    num: -1,
                    list: localHit
                };
            }
        } catch (_) {}

        // Stage 2: Untouched Original Plugin Bank (searchAnswer)
        let res = null;
        let stage2Err = null;
        try {
            res = await waitWithTimeout(searchAnswer(data), 15e3, "(原题库超时)");
        } catch (err) {
            stage2Err = err;
        }

        if (res && typeof res === "object" && res.code === 0 && res.result) {
            const msg = res.message || res.msg || "";
            if (res.result.success) {
                try {
                    GLOBAL.answerApi.syncToLocal(data, res.result.answers, true);
                } catch (_) {}
                return {
                    success: true,
                    msg: msg,
                    num: res.result.num,
                    answers: res.result.answers
                };
            }
            console.log("官方结果", JSON.stringify(res));
            if (Array.isArray(res.result.answers) && res.result.answers.length > 0) {
                try {
                    GLOBAL.answerApi.syncToLocal(data, res.result.answers, false);
                } catch (_) {}
                return {
                    success: true,
                    msg: msg,
                    num: res.result.num,
                    list: res.result.answers
                };
            }
        }

        // Stage 3: Local OCS Answer Full AI / Vision OCR / SymPy / Cross-Family Consensus Fallback (35s timeout)
        try {
            iframeMsg("tip", {
                tip: "[OCS Answer] 原题库未命中，切换本地 SymPy + 多模型交叉验证..."
            });
        } catch (_) {}
        try {
            const aiList = await waitWithTimeout(
                GLOBAL.answerApi.tikuAdapter(data, { cacheOnly: false, timeoutMs: 35e3 }),
                35e3,
                "",
                []
            );
            if (Array.isArray(aiList) && aiList.length > 0) {
                return {
                    success: true,
                    msg: "[OCS Answer] 本地 AI + SymPy 验证命中",
                    num: -1,
                    list: aiList
                };
            }
        } catch (_) {}

        // Preserve original Stage 2 error/miss semantics when all 3 stages miss
        try {
            if (res && typeof res === "object") {
                const msg = res.message || res.msg;
                if (res.code !== 0) {
                    return {
                        success: false,
                        code: res.code,
                        msg: msg
                    };
                }
                return {
                    success: true,
                    msg: msg,
                    num: res.result ? res.result.num : -1,
                    list: []
                };
            }
            return {
                success: false,
                code: -1,
                msg: stage2Err ? String(stage2Err) : "本地与原题库均未命中"
            };
        } catch (e) {
            return {
                success: false,
                msg: "发生异常" + e + "请反馈至QQ群" + QQ_GROUP
            };
        }
    }`;
}

/**
 * Generates the ready-to-import 3-Tier Hybrid Companion Userscript by surgically
 * patching ONLY the metadata header, GLOBAL.answerApi, and formatSearchAnswer
 * while leaving all original platform adapters, paywall/token/auth logic, and
 * searchAnswer(data) 100% untouched.
 */
export function buildHybridUserscript(options: BuildHybridUserscriptOptions): {
  code: string;
  sourcePath: string;
  endpointUrl: string;
} {
  const sourcePath = options.sourceScriptPath ?? findOriginalUserscriptPath();
  if (!sourcePath || !existsSync(sourcePath)) {
    throw new UserscriptSourceNotFoundError(
      '未配置本地源油猴脚本：请先设置环境变量 HYBRID_SOURCE_USERSCRIPT 指向兼容 TikuAdapter 的本地 .user.js 模板路径，再重新生成混合增强版脚本。'
    );
  }

  const original = readFileSync(sourcePath, 'utf8');
  let patched = original;

  // 1. Update @name and add @connect 127.0.0.1
  if (!/^\/\/ @name\s+.+$/m.test(patched)) {
    throw new Error('源脚本缺少 @name 元数据头');
  }
  patched = patched.replace(
    /^\/\/ @name\s+.+$/m,
    '// @name        【混合增强】OCS Answer × 全平台自动答题脚本'
  );

  if (!/^\/\/ @connect\s+127\.0\.0\.1\s*$/m.test(patched)) {
    patched = patched.replace(
      /^(\/\/ @connect\s+localhost\s*)$/m,
      '$1\n// @connect      127.0.0.1'
    );
  }

  // 2. Patch GLOBAL block with baked-in default endpointUrl + Stage 1/3 tikuAdapter + Stage 2 syncToLocal
  if (!ORIGINAL_GLOBAL_BLOCK_RE.test(patched)) {
    throw new Error('源脚本 GLOBAL.answerApi.tikuAdapter 区块不匹配，中止生成以防损坏脚本');
  }
  patched = patched.replace(ORIGINAL_GLOBAL_BLOCK_RE, () =>
    buildPatchedGlobalBlock(options.endpointUrl)
  );

  // 3. Patch formatSearchAnswer with 3-Stage Hybrid Waterfall (searchAnswer stays 100% untouched!)
  if (!ORIGINAL_FORMAT_SEARCH_RE.test(patched)) {
    throw new Error('源脚本 formatSearchAnswer 函数区块不匹配，中止生成以防损坏脚本');
  }
  patched = patched.replace(ORIGINAL_FORMAT_SEARCH_RE, () => buildPatchedFormatSearchAnswer());

  return {
    code: patched,
    sourcePath,
    endpointUrl: options.endpointUrl
  };
}
