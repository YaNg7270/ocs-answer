import type {
  OcsAnswererWrapper,
  OcsConfigGenerateInput,
  OcsConfigResponse,
  OcsConfigValidateResult
} from './types.js';

/**
 * Verified OCS 4.x & 5.x (OCS Desktop 3.14.0) handler string:
 * - Returns [question | undefined, String(answer), { ai, cache }] on hit (renders native AI / 题库缓存 tags)
 * - Returns [msg, undefined] on miss/error so OCS displays the exact Chinese reason
 * - Forces String(res.answer) to prevent worker.ts `.trim()` crash
 * - Contains ZERO OCS 5.x answer-wrapper-security.ts dangerous keywords
 */
export const DEFAULT_OCS_HANDLER =
  'return (res) => res && res.code === 1 && res.answer ? [res.question || undefined, String(res.answer), { ai: Boolean(res.ai), cache: Boolean(res.cache) }] : (res && res.msg ? [res.msg, undefined] : undefined)';

const IMAGE_OPTIMIZE_PLACEHOLDERS = [
  '${images}',
  '${suggestion_title}',
  '${suggestion_options}'
] as const;

const IMAGE_ENV_REF_PATTERN =
  /(^|[^\w$])(images|suggestion_title|suggestion_options)(?![\w$])/;

const OCS_V5_DANGEROUS_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: 'eval', regex: /\beval\s*\(/ },
  { label: 'Function', regex: /\bFunction\s*\(/ },
  { label: 'fetch', regex: /\bfetch\s*\(/ },
  { label: 'XMLHttpRequest', regex: /\bXMLHttpRequest\b/ },
  { label: 'GM_*', regex: /\bGM_[a-zA-Z0-9_]+/ },
  { label: 'Storage', regex: /\b(?:localStorage|sessionStorage|indexedDB)\b/ },
  { label: 'cookie', regex: /\bcookie\b/i },
  { label: 'window/document', regex: /\b(?:window|globalThis|unsafeWindow|document|location)\b/ },
  { label: 'import/require', regex: /\b(?:import|require)\s*\(/ },
  { label: 'constructor/__proto__', regex: /\.(?:constructor|__proto__)\b/ }
];

/**
 * Mirrors OCS 5.x (`packages/scripts/src/utils/answerer-env.ts:381-427`) verbatim.
 * Determines whether OCS Desktop suppresses the
 * "当前题库配置暂不支持图片、公式等题目处理" warning banner.
 */
export function isAnswererWrapperSupportImageOptimize(
  wrapper: Partial<OcsAnswererWrapper> | Record<string, unknown> | null | undefined
): boolean {
  if (!wrapper || typeof wrapper !== 'object') {
    return false;
  }
  const method = String((wrapper as { method?: unknown }).method ?? 'get').toLowerCase();
  if (method !== 'post') {
    return false;
  }
  const data = (wrapper as { data?: unknown }).data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return false;
  }
  for (const value of Object.values(data as Record<string, unknown>)) {
    if (typeof value === 'string') {
      if (IMAGE_OPTIMIZE_PLACEHOLDERS.some((p) => value.includes(p))) {
        return true;
      }
    } else if (
      value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      typeof (value as { handler?: unknown }).handler === 'string'
    ) {
      if (IMAGE_ENV_REF_PATTERN.test((value as { handler: string }).handler)) {
        return true;
      }
    }
  }
  return false;
}

export function isAnswererWrappersSupportImageOptimize(
  wrappers: ReadonlyArray<Partial<OcsAnswererWrapper> | Record<string, unknown>>
): boolean {
  return wrappers.some((w) => isAnswererWrapperSupportImageOptimize(w));
}

export function buildOcsEndpointUrl(input: {
  protocol: 'http' | 'https';
  host: string;
  port: number;
}): string {
  const cleanHost = input.host.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  const omitPort =
    (input.protocol === 'http' && input.port === 80) ||
    (input.protocol === 'https' && input.port === 443);
  const hostPort = omitPort ? cleanHost : `${cleanHost}:${input.port}`;
  return `${input.protocol}://${hostPort}/api/ocs/query`;
}

export function generateOcsConfig(
  input: OcsConfigGenerateInput,
  activeAccessToken = ''
): OcsConfigResponse {
  const endpointUrl = buildOcsEndpointUrl({
    protocol: input.protocol,
    host: input.host,
    port: input.port
  });
  const token = input.includeToken
    ? (input.tokenOverride !== undefined ? input.tokenOverride : activeAccessToken).trim()
    : '';

  const headers: Record<string, string> = {};
  if (input.method === 'post') {
    // Explicit Content-Type required for OCS 4.x compatibility
    headers['Content-Type'] = 'application/json';
  }
  if (token) {
    headers['X-OCS-Token'] = token;
  }

  const data: Record<string, unknown> = {
    title: '${title}',
    type: '${type}',
    options: '${options}'
  };

  // Enabled by default on POST so OCS 5.x / OCS Desktop 3.14.0 passes image & formula check with zero warning
  const includeImageFields = input.method === 'post' && input.includeMultimodal !== false;
  if (includeImageFields) {
    data.images = {
      handler: 'return (env) => env.images || []'
    };
    data.suggestion_title = '${suggestion_title}';
    data.suggestion_options = '${suggestion_options}';
  }

  const cleanHost = input.host.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  const defaultHomepage = `${input.protocol}://${cleanHost}:${input.port}`;

  const wrapper: OcsAnswererWrapper = {
    name: input.name,
    homepage: input.homepage || defaultHomepage,
    url: endpointUrl,
    method: input.method,
    type: input.requestType,
    contentType: 'json',
    headers,
    data,
    handler: DEFAULT_OCS_HANDLER
  };

  const wrappers = [wrapper];
  return {
    wrappers,
    jsonText: JSON.stringify(wrappers, null, 2),
    endpointUrl,
    tokenEnabled: Boolean(token),
    imageOptimizeSupported: isAnswererWrappersSupportImageOptimize(wrappers)
  };
}

export function evaluateOcsHandler(
  handlerCode: string,
  responsePayload: unknown
): { ok: boolean; output: unknown; error?: string } {
  try {
    const factory = new Function(handlerCode);
    const fn = factory();
    if (typeof fn !== 'function') {
      return {
        ok: false,
        output: undefined,
        error: 'handler 响应处理器必须返回一个函数（例如 return (res) => ...）'
      };
    }
    const output = fn(responsePayload);
    return { ok: true, output };
  } catch (err) {
    return {
      ok: false,
      output: undefined,
      error: err instanceof Error ? err.message : String(err)
    };
  }
}

export function validateOcsConfigJson(rawJson: string): OcsConfigValidateResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (rawJson.includes('adapter-service/search')) {
    warnings.push('检测到 URL 包含 adapter-service/search，在 OCS 中会触发 TikuAdapter 提示');
  }

  // OCS `解析器: 默认` supports splitting multiple JSON array segments with `###`
  const segments = rawJson
    .split('###')
    .map((s) => s.trim())
    .filter(Boolean);

  if (segments.length === 0) {
    return {
      valid: false,
      wrappersCount: 0,
      imageOptimizeSupported: false,
      errors: ['题库配置为空'],
      warnings
    };
  }

  const allWrappers: unknown[] = [];

  for (let segIdx = 0; segIdx < segments.length; segIdx++) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(segments[segIdx]!);
    } catch (err) {
      return {
        valid: false,
        wrappersCount: 0,
        imageOptimizeSupported: false,
        errors: [
          `第 ${segIdx + 1} 段 JSON 解析失败（OCS 默认解析器要求严格 RFC 8259 JSON，不支持注释或尾随逗号）: ${
            err instanceof Error ? err.message : String(err)
          }`
        ],
        warnings
      };
    }

    if (!Array.isArray(parsed)) {
      return {
        valid: false,
        wrappersCount: 0,
        imageOptimizeSupported: false,
        errors: [`第 ${segIdx + 1} 段顶层必须是数组 (AnswererWrapper[])`],
        warnings
      };
    }
    allWrappers.push(...parsed);
  }

  if (allWrappers.length === 0) {
    errors.push('题库配置数组不能为空');
  }
  if (allWrappers.length > 10) {
    errors.push(`OCS 单次题库配置上限为 10 个，当前包含 ${allWrappers.length} 个`);
  }

  let sampleHandlerCheck: OcsConfigValidateResult['sampleHandlerCheck'];
  const validObjects: Array<Record<string, unknown>> = [];

  allWrappers.forEach((item, idx) => {
    const label = `第 ${idx + 1} 项`;
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      errors.push(`${label}不是合法对象`);
      return;
    }
    const obj = item as Record<string, unknown>;
    validObjects.push(obj);

    if (typeof obj.name !== 'string' || !obj.name.trim()) {
      errors.push(`${label}缺少必填字符串字段 name`);
    }
    if (typeof obj.url !== 'string' || !/^https?:\/\//i.test(obj.url)) {
      errors.push(`${label} url 必须是以 http:// 或 https:// 开头的合法 URL`);
    }
    if (obj.method !== undefined && obj.method !== 'get' && obj.method !== 'post') {
      errors.push(`${label} method 必须为严格小写 "get" 或 "post"`);
    }
    if (obj.type !== undefined && obj.type !== 'fetch' && obj.type !== 'GM_xmlhttpRequest') {
      errors.push(`${label} type 仅支持 "fetch" 或 "GM_xmlhttpRequest"`);
    }
    if (obj.contentType !== undefined && obj.contentType !== 'json' && obj.contentType !== 'text') {
      errors.push(`${label} contentType 仅支持 "json" 或 "text"（不可填 "form"）`);
    }
    if (obj.responseType !== undefined && obj.responseType !== 'json' && obj.responseType !== 'text') {
      errors.push(`${label} responseType 仅支持 "json" 或 "text"`);
    }
    if (obj.headers !== undefined && (typeof obj.headers !== 'object' || obj.headers === null || Array.isArray(obj.headers))) {
      errors.push(`${label} headers 必须为对象`);
    }
    if (obj.data !== undefined && (typeof obj.data !== 'object' || obj.data === null || Array.isArray(obj.data))) {
      errors.push(`${label} data 必须为对象`);
    } else if (obj.data && typeof obj.data === 'object') {
      // Scan POST data.*.handler against OCS 5.x security scanner too
      for (const [k, v] of Object.entries(obj.data as Record<string, unknown>)) {
        if (v && typeof v === 'object' && !Array.isArray(v) && typeof (v as { handler?: unknown }).handler === 'string') {
          const fieldHandler = (v as { handler: string }).handler;
          for (const pattern of OCS_V5_DANGEROUS_PATTERNS) {
            if (pattern.regex.test(fieldHandler)) {
              warnings.push(`${label} data.${k}.handler 命中 OCS 5.x 安全扫描关键字 (${pattern.label})`);
            }
          }
        }
      }
    }
    if ('namespace' in obj) {
      warnings.push(`${label}包含非标准字段 namespace（OCS AnswererWrapper 规范中无此字段）`);
    }
    if (obj.method === 'post') {
      const headersObj = (obj.headers ?? {}) as Record<string, unknown>;
      const hasCt = Object.keys(headersObj).some((k) => k.toLowerCase() === 'content-type');
      if (!hasCt) {
        warnings.push(`${label}为 POST 请求但未显式设置 Content-Type 请求头（OCS 4.x 不会自动补齐）`);
      }
    }

    if (typeof obj.handler !== 'string' || !obj.handler.trim()) {
      errors.push(`${label}缺少必填字符串字段 handler`);
    } else {
      for (const pattern of OCS_V5_DANGEROUS_PATTERNS) {
        if (pattern.regex.test(obj.handler)) {
          warnings.push(`${label} handler 命中 OCS 5.x 安全扫描关键字 (${pattern.label})，保存时将触发安全警告`);
        }
      }

      if (idx === 0) {
        const sampleRes = {
          code: 1,
          success: true,
          question: '示例题目',
          answer: '北京',
          answers: ['北京'],
          msg: 'ok',
          ai: false,
          cache: true
        };
        const evalRes = evaluateOcsHandler(obj.handler, sampleRes);
        const passed =
          evalRes.ok &&
          Array.isArray(evalRes.output) &&
          evalRes.output.length >= 2 &&
          typeof evalRes.output[1] === 'string' &&
          evalRes.output[1].length > 0;
        sampleHandlerCheck = {
          passed,
          sampleOutput: evalRes.output,
          error: evalRes.error
        };
        if (!evalRes.ok) {
          errors.push(`${label} handler 编译或执行失败: ${evalRes.error}`);
        } else if (!passed) {
          warnings.push(`${label} handler 对标准响应的返回格式不是 [question, stringAnswer, extra?]`);
        }
      }
    }
  });

  const imageOptimizeSupported = isAnswererWrappersSupportImageOptimize(validObjects);
  if (validObjects.length > 0 && !imageOptimizeSupported) {
    warnings.push(
      '当前配置不包含 POST 图片/公式优化字段 (images / suggestion_title / suggestion_options)，OCS 5.x 开启「图片题优化」时会提示暂不支持图片、公式处理'
    );
  }

  return {
    valid: errors.length === 0,
    wrappersCount: allWrappers.length,
    imageOptimizeSupported,
    errors,
    warnings,
    sampleHandlerCheck
  };
}
