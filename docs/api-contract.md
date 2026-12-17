# OCS Answer API Contract

Base URL (default): `http://127.0.0.1:3721`
Shared Types Package: `@ocs-answer/shared` (`packages/shared`, built to `dist/index.js` + `dist/index.d.ts`)

All REST JSON responses use UTF-8 `application/json`.
All endpoints set permissive CORS headers (`Access-Control-Allow-Origin: *`, `Access-Control-Allow-Methods: GET, POST, PATCH, PUT, DELETE, HEAD, OPTIONS`, `Access-Control-Allow-Headers: Content-Type, Authorization, X-OCS-Token`, `Access-Control-Allow-Private-Network: true`).

Error format (for management `/api/*` routes, **except** `/api/ocs/query` which always returns HTTP `200` per `docs/ocs-spec.md`):

```json
{
  "error": "Human-readable Chinese or English error message",
  "details": []
}
```

---

## 1. Health & Telemetry

### `HEAD /`
OCS 4.x connectivity probe (`HEAD http://127.0.0.1:3721/?t=...`). Returns `200 OK` immediately with zero side effects.

### `GET /api/health`
Response `200`: `HealthStatus`
```json
{
  "status": "ok",
  "version": "1.0.0",
  "uptimeSec": 128,
  "host": "127.0.0.1",
  "port": 3721,
  "nodeVersion": "v24.16.0",
  "dbReady": true,
  "bankCount": 42,
  "enabledProviders": 2,
  "activeConcurrency": 0,
  "queuedConcurrency": 0,
  "sseClients": 1,
  "accessTokenEnabled": false
}
```

### `GET /api/stats`
Response `200`: `DashboardStats`
```ts
{
  totalQueries: number;
  hitCount: number;
  hitRate: number;            // 0..1
  localCacheHits: number;
  localCacheRatio: number;    // 0..1
  providerHits: number;
  notFoundCount: number;
  errorCount: number;
  avgLatencyMs: number;
  medianLatencyMs: number;
  totalTokens: number;
  bankCount: number;
  enabledProviderCount: number;
  totalProviderCount: number;
  hourlySeries: Array<{
    hour: string;             // ISO hour bucket e.g. "2026-12-16T10:00:00Z"
    total: number;
    hits: number;
    localHits: number;
    avgLatencyMs: number;
  }>;
  providerBreakdown: Array<{
    providerId: string;
    providerName: string;
    total: number;
    successes: number;
    avgLatencyMs: number;
    totalTokens: number;
  }>;
}
```

---

## 2. OCS Live Answering Bridge & Config

### `HEAD /api/ocs/query`
OCS 5.x connectivity probe (`HEAD http://127.0.0.1:3721/api/ocs/query?t=...`). Returns `200 OK` with zero side effects.

### `GET /api/ocs/query` & `POST /api/ocs/query`
The live OCS `AnswererWrapper` answering endpoint.

- **Auth (optional)**: If `settings.accessToken` is non-empty, caller must supply matching token via:
  - Header `X-OCS-Token: <token>`, OR
  - Header `Authorization: Bearer <token>`, OR
  - Query / body field `token`.
- **GET query params**: `title` (or `question` / `q`), `type`, `options`, `token`
- **POST bodies**: supports `application/json`, `application/x-www-form-urlencoded`, and `text/plain` JSON fallback.
  ```json
  {
    "title": "中国的首都是哪里？",
    "type": "single",
    "options": "A. 北京\nB. 上海\nC. 广州\nD. 深圳",
    "images": [],
    "suggestion_title": "",
    "suggestion_options": ""
  }
  ```
  - `options` accepts either `\n`-separated string or `string[]`.
  - OCS 5.x multimodal / formula optimization fields (`images: string[]` of `data:image/...;base64,...`, `suggestion_title`, `suggestion_options`) are accepted natively: when `images.length > 0`, prompts prefer `suggestion_title`/`suggestion_options`, adapters forward images (`image_url` / `image` / `inlineData` with automatic 400 fallback to text-only on non-vision models), `[图片N]` option answers are preserved for OCS auto-restoration, and local cache keys include an image SHA-256 digest to prevent cache collisions.
  - Literal `"undefined"` / `"null"` sent by OCS 4.x placeholders are safely normalized to empty/unknown.
- **HTTP Status**: **ALWAYS `200 OK`** (required by OCS `GM_xmlhttpRequest` which rejects non-200 and discards error text).
- **Response (`OcsQueryResponse`)**:
  ```json
  {
    "code": 1,
    "success": true,
    "question": "中国的首都是哪里？",
    "answer": "北京",
    "answers": ["北京"],
    "msg": "ok",
    "ai": false,
    "cache": true,
    "type": "single",
    "source": "local_exact",
    "provider": "本地题库",
    "confidence": 1,
    "explanation": "",
    "latencyMs": 2
  }
  ```
  When missed / unauthorized / missing title:
  ```json
  {
    "code": 0,
    "success": false,
    "question": "",
    "answer": "",
    "answers": [],
    "msg": "未配置或未启用任何第三方 API / 题库接入源",
    "ai": false,
    "cache": false,
    "type": "unknown",
    "source": "none",
    "confidence": 0,
    "latencyMs": 1
  }
  ```

### `GET /api/ocs/config`
Generates ready-to-paste `AnswererWrapper[]` JSON using current server port and access token.
- Optional query params: `name`, `host`, `port`, `protocol` (`http`|`https`), `method` (`post`|`get`), `requestType` (`GM_xmlhttpRequest`|`fetch`), `includeToken` (`true`|`false`), `includeMultimodal` (`true`|`false`, **default `true`** for `post` so OCS 5.x image/formula check passes with zero warnings), `homepage`.
- Response `200`: `OcsConfigResponse`
  ```ts
  {
    wrappers: OcsAnswererWrapper[];
    jsonText: string;             // Strict RFC 8259 JSON string ready to paste into OCS
    endpointUrl: string;
    tokenEnabled: boolean;
    imageOptimizeSupported: boolean;
  }
  ```

### `POST /api/ocs/config`
Dual-purpose endpoint:
1. **Validate custom JSON** (`{ "action": "validate", "jsonText": "[...]" }` or `{ "jsonText": "[...]" }`):
   - Response `200`: `OcsConfigValidateResult`
   ```ts
   {
     valid: boolean;
     wrappersCount: number;
     imageOptimizeSupported: boolean;
     errors: string[];
     warnings: string[];
     sampleHandlerCheck?: { passed: boolean; sampleOutput: unknown; error?: string };
   }
   ```
2. **Generate config** (`OcsConfigGenerateInput`):
   - Response `200`: `OcsConfigResponse`

### `POST /api/playground/test`
Executes the full answering pipeline with waterfall trace AND compiles/evaluates `DEFAULT_OCS_HANDLER` via `new Function` against the actual `OcsQueryResponse`.
- Body (`PlaygroundTestInput`):
  ```json
  {
    "title": "以下哪些属于传输层协议？",
    "type": "multiple",
    "options": ["TCP", "UDP", "HTTP", "DNS"],
    "images": [],
    "suggestion_title": "",
    "suggestion_options": "",
    "skipCache": false,
    "saveLog": true,
    "allowAutoCache": false,
    "forceConsensus": false,
    "forceWebSearch": false,
    "forceMathSandbox": false,
    "skipVisionTranscribe": false,
    "method": "post"
  }
  ```
- Response `200`: `PlaygroundTraceResult` (includes `visionTrace?: VisionTranscriptionTrace | null`, `mathTrace?: MathSandboxTrace | null`, `consensus?: ConsensusTrace | null`, `searchTrace?: SearchTrace | null`, `formattedResult.reasoning?`, and per-attempt `reasoning?`, `finishReason?`, `rescued?`)

---

## 2b. TikuAdapter Open Protocol Server Endpoint

Standard `DokiDoki1103/tikuAdapter` & third-party TikuAdapter-compatible userscript local answering bridge.

### `HEAD /api/tiku-adapter/search`
Zero-side-effect connectivity probe (`200 OK`).

### `GET /api/tiku-adapter/search`
Health & protocol discovery endpoint (`200 OK`):
```json
{
  "ok": true,
  "protocol": "tiku-adapter",
  "endpoint": "/api/tiku-adapter/search",
  "msg": "OCS Answer TikuAdapter 开放协议端点运行正常"
}
```

### `POST /api/tiku-adapter/search`
Ignores extra query parameters such as `?wannengDisable=1`. Supports optional `settings.accessToken` via `X-OCS-Token`, `Authorization: Bearer <token>`, `?token=<token>`, or body `token`.

- **Request Body (`TikuAdapterSearchRequest`)**:
  ```json
  {
    "question": "中国的首都是哪里？",
    "options": ["北京", "上海", "广州", "深圳"],
    "type": 0,
    "plat": 0,
    "qid": "optional",
    "images": [],
    "suggestion_title": "",
    "suggestion_options": []
  }
  ```
  - Also accepts `title` as alias for `question`, and string or `string[]` for `options`.
  - Numeric `type` mapping: `0 -> single`, `1 | 66 -> multiple`, `2 | 4 | 5 | 6 | 7 | 8 -> completion`, `3 -> judgement` (string types `'single' | 'multiple' | 'judgement' | 'completion'` are also accepted).
- **HTTP Status**: Always `200 OK`.
- **Response (`TikuAdapterSearchResponse`)**:
  ```json
  {
    "question": "中国的首都是哪里？",
    "type": 0,
    "options": ["北京", "上海", "广州", "深圳"],
    "answer": {
      "answerKey": ["A"],
      "answerKeyText": "A",
      "answerIndex": [0],
      "answerText": "北京",
      "bestAnswer": ["北京"],
      "allAnswer": [["北京"]]
    },
    "extra": {
      "code": 1,
      "source": "local_exact",
      "providerName": "本地题库",
      "confidence": 1,
      "latencyMs": 2,
      "ai": false,
      "cache": true,
      "msg": "ok"
    }
  }
  ```
  - `answer.allAnswer` is strictly `string[][]` (e.g. `[["北京"]]` for single, `[["选项1", "选项2"]]` for multiple, `[["正确"]]` for judgement, `[["空1", "空2"]]` for completion, and `[]` on miss/error/unauthorized).
  - `answer.answerIndex` and `answer.answerKey` (`A`–`H`) are computed deterministically against the supplied `options`.
  - **Fast Cache-Only Probe (`cacheOnly: true` or `?cacheOnly=1`)**: checks ONLY Tier-1 local SQLite `question_bank` (`<5ms`), returning `allAnswer` on hit or `allAnswer: []` on miss with **zero** upstream/LLM/OCR/SymPy calls and **zero** miss log spam.
  - **Server-Side Image URL Fetching & Clickable Option Translation**: when `cacheOnly` is false and `images` is not provided, automatically scans `question`/`options` for public image URLs (`<img src="https?://...">` or bare `.png|.jpg|.jpeg|.webp|.gif` / `edu-image.nosdn.127.net`), fetches up to 8 images (4s timeout, 5MB limit, SSRF private/loopback IP guard), converts to base64 `images[]` with `[图片1]..[图片N]` placeholders for Vision OCR + SymPy + Consensus, and translates `[图片N]` results back into clickable `defaultQuestionResolve` answers (exact option text or option letter `["B"]` for pure-image options).
  - Requests are logged with `transport: "tiku-adapter"`.

### `POST /api/tiku-adapter/sync`
Archives verified answers hit by an external userscript's native question bank into local SQLite `question_bank` with `source: "plugin_sync"` (respects optional `accessToken`, preserves manually curated `"manual"` entries and existing `hitCount`).
- Body (`TikuAdapterSyncInput`):
  ```json
  {
    "question": "中国的首都是哪里？",
    "options": ["北京", "上海", "广州", "深圳"],
    "type": 0,
    "answer": ["北京"],
    "sourceLabel": "plugin_original_bank"
  }
  ```
- Response `200` (`TikuAdapterSyncResponse`): `{ ok: true, id: string, created: boolean, skippedManual?: boolean }`

### `GET /api/tiku-adapter/userscript`
Dynamically generates and serves a ready-to-import **3-Tier Hybrid Companion Userscript** (`ocs-answer-hybrid.user.js`, `Content-Type: application/javascript; charset=utf-8`) with current server `host:port` and optional `token` baked in (supports query overrides `?host=&port=&protocol=&includeToken=true|false&download=1`). Requires local env var `HYBRID_SOURCE_USERSCRIPT` pointing to a compatible local `.user.js` template (returns HTTP `404` JSON with setup instructions when not configured).
- Stage 1: Local SQLite Fast Probe (`?cacheOnly=1`, 1.5s timeout)
- Stage 2: Untouched Original Userscript `searchAnswer(data)` + fire-and-forget `POST /api/tiku-adapter/sync`
- Stage 3: Full Local OCS Answer AI / Vision OCR / SymPy / Cross-Family Consensus fallback (35s timeout)

---

## 3. Providers & Routing

### `GET /api/providers/presets`
Response `200`: `{ presets: ProviderPreset[] }` (includes `tiku-adapter` and `http-bank` presets).

**`http-bank` Template Variables & Response Extraction**:
- String variables (JSON-escaped inside `"{{var}}"`): `{{title}}`, `{{question}}`, `{{rawTitle}}`, `{{type}}`, `{{options}}`, `{{optionsRaw}}`, `{{images}}`, `{{suggestion_title}}`, `{{suggestion_options}}`, `{{apiKey}}`, `{{token}}`.
- Raw JSON value variables (interpolated unquoted as JSON array/number, e.g. `"options": {{optionsJson}}, "type": {{typeCode}}`; also safely handled if wrapped in quotes):
  - `{{typeCode}}`: `single -> 0`, `multiple -> 1`, `completion -> 2`, `judgement -> 3`, `unknown -> -1`
  - `{{optionsJson}}`: JSON array of cleaned option texts (`["选项1","选项2"]`)
  - `{{optionsRawJson}}`: JSON array of raw option strings
  - `{{imagesJson}}`: JSON array of image data URLs
- `answerPath`: supports comma- or pipe-separated fallback paths (e.g. `answer.bestAnswer,answer.allAnswer[0]`) and 2D candidate arrays (`string[][]` takes the first non-empty candidate array joined with `#`).
- `successCheckPath` / `successCheckValue`: compares stringified primitives (`0`, `true`, `"ok"`).

### `GET /api/providers`
Response `200`: `{ providers: ProviderDto[] }` (API keys are ALWAYS masked as `apiKeyMasked`, never raw plaintext)

### `POST /api/providers`
Body: `ProviderCreateInput` (`maxTokens` default `2048`, max `16384`; optional `enableNativeSearch: boolean`, `supportsVision?: boolean` (auto-inferred via `inferModelSupportsVision`), `reasoningEffort: 'auto' | 'low' | 'medium' | 'high'`)
Response `201`: `{ provider: ProviderDto }`

### `PATCH /api/providers/:id`
Body: `ProviderUpdateInput` (omitting `apiKey` or sending `""` preserves existing key; pass `clearApiKey: true` to clear it)
Response `200`: `{ provider: ProviderDto }`

### `DELETE /api/providers/:id`
Response `200`: `{ deleted: true, id: string }`

### `POST /api/providers/:id/test`
Tests live connectivity against the provider (with timeout) and resets its circuit breaker if successful.
Response `200`: `ProviderTestResult` (`{ ok, latencyMs, message, model?, actualModel?, rawPreview? }`)

### `GET /api/providers/:id/models`
Queries upstream `/models` (OpenAI-compatible, Anthropic, Gemini) using the provider's decrypted API key so users can discover/verify served models.
Response `200`: `ProviderModelsResult` (`{ ok, models: string[], currentModel, error? }`)

### `POST /api/providers/:id/reset-breaker`
Manually resets an open circuit breaker for a provider.
Response `200`: `{ provider: ProviderDto }`

### `POST /api/providers/reorder`
Body: `{ ids: string[] }` (ordered from highest priority to lowest)
Response `200`: `{ providers: ProviderDto[] }`

---

## 4. Local Question Bank

### `GET /api/bank`
Query params: `q`, `type` (`all|single|multiple|judgement|completion|unknown`), `source` (`all|manual|auto_cache|import|plugin_sync`), `page` (default `1`), `pageSize` (default `20`, max `200`).
Response `200`: `BankListResponse` (`{ items: BankItem[], total, page, pageSize }`)

### `POST /api/bank`
Body: `BankCreateInput`
Response `201`: `{ item: BankItem }`

### `PATCH /api/bank/:id`
Body: `BankUpdateInput`
Response `200`: `{ item: BankItem }`

### `DELETE /api/bank/:id`
Response `200`: `{ deleted: true, id: string }`

### `POST /api/bank/import`
Body: `BankImportInput` (`{ format: 'json'|'csv', mode: 'skip_duplicates'|'overwrite', items?: [...], rawText?: string }`)
Response `200`: `BankImportResult` (`{ imported, updated, skipped, failed, errors }`)

### `GET /api/bank/export`
Query param: `format=json` (default) or `format=csv`.
Response `200`: Downloadable JSON (`{ exportedAt, count, items }`) or UTF-8 BOM CSV file.

### `POST /api/bank/deduplicate`
Removes duplicate `(normalizedQuestion, type)` rows while keeping highest-trust entry (`manual > import > auto_cache`, then highest confidence/hits).
Response `200`: `BankDeduplicateResult` (`{ removed, remaining }`)

### `POST /api/bank/reanswer`
Re-runs the answering pipeline (`skipCache: true`) for an existing bank entry, log item, or raw question, optionally forcing multi-model consensus and/or live web search, and overwrites the cached `question_bank` answer when `overwriteBank !== false`.
- Body (`BankReanswerInput`):
  ```json
  {
    "bankId": "optional-bank-uuid",
    "logId": "optional-log-uuid",
    "title": "optional if bankId/logId provided",
    "type": "judgement",
    "options": ["对", "错"],
    "images": [],
    "forceConsensus": true,
    "forceWebSearch": true,
    "forceMathSandbox": false,
    "skipVisionTranscribe": false,
    "overwriteBank": true
  }
  ```
- Response `200`: `BankReanswerResult` (`{ ok, queryId, status, answer, answerParts, confidence, explanation, reasoning?, providerName?, bankItem?, overwritten, visionTrace?, mathTrace?, consensus?, searchTrace?, providerAttempts, latencyMs, error? }`)

---

## 5. Query Logs

### `GET /api/logs`
Query params: `q`, `status` (`all|hit_exact|hit_fuzzy|provider_success|not_found|error`), `hitSource` (`all|local_exact|local_fuzzy|provider|none`), `transport` (`all|get|post|playground|tiku-adapter`), `providerId`, `page` (default `1`), `pageSize` (default `25`, max `200`).
Response `200`: `QueryLogListResponse` (`{ items: QueryLogItem[], total, page, pageSize }`)

### `GET /api/logs/:id`
Response `200`: `{ item: QueryLogItem }`

### `DELETE /api/logs`
Optional query param: `olderThanDays=<number>` (omit to clear all logs).
Response `200`: `{ deleted: number }`

---

## 6. Settings, Vision, Math Sandbox & Web Search

### `GET /api/settings`
Response `200`: `{ settings: AppSettings }`
Includes:
- Routing & consensus: `routingMode` (`'priority' | 'race' | 'consensus'`), `consensusMinModels` (`2..5`, default `2`), `consensusJudgeMode` (`'strongest' | 'majority' | 'none'`, default `'strongest'`), `consensusJudgeProviderId` (`""` = auto highest-priority enabled LLM), `consensusEarlyExit` (default `true`), `consensusQuorum` (`2..5`, default `2`), `autoCacheOnlyOnConsensus` (default `true`), `httpBankFirst` (default `true`).
- Unified Vision Transcription: `visionTranscribeEnabled` (default `true`), `visionProviderId` (`""` = auto first vision-capable enabled LLM).
- Local Python + SymPy Symbolic Math Sandbox: `mathSandboxEnabled` (default `true`), `mathSandboxTimeoutMs` (`1000..10000`, default `3000`), `mathProviderId` (`""` = auto highest-priority enabled LLM), `mathPythonPath` (default `'python'`).
- Web Search Grounding: `webSearchMode` (`'off' | 'smart' | 'always'`, default `'smart'`), `webSearchEngine` (`'free-web' | 'bocha' | 'tavily' | 'searxng'`, default `'free-web'`), `webSearchApiKeyMasked` (always masked e.g. `ws-****abcd` or `""`), `hasWebSearchApiKey`, `webSearchBaseUrl`, `webSearchMaxResults` (`1..8`, default `4`), `webSearchTimeoutMs` (`1500..15000`, default `5000`).

### `PATCH /api/settings`
Body: `AppSettingsUpdateInput` (send `webSearchApiKey` to update encrypted key at rest; omit or send `""` to keep existing; send `clearWebSearchApiKey: true` to clear it).
Response `200`: `{ settings: AppSettings }`

### `GET /api/math/status`
Checks local Python executable availability and installed scientific package versions (`sympy`, `numpy`, `scipy`).
Response `200`: `MathSandboxStatus` (`{ available, pythonVersion?, packages: { sympy, numpy, scipy }, error? }`)

### `POST /api/math/test`
Executes AST-sandboxed Python/SymPy code directly (defaults to a 4×4 symbolic determinant `Matrix([[x,1,2,x],[-1,0,x,4],[5,x,2,1],[x,0,0,2]]).det().expand().coeff(x, 3)` returning `-2`).
- Body (`MathTestInput`): `{ code?: string, timeoutMs?: number }`
- Response `200`: `MathTestResult` (`{ ok, result?, latexResult?, stdout, latencyMs, error? }`)

### `POST /api/search/test`
Tests live web search retrieval against the selected engine (`free-web`, `bocha`, `tavily`, `searxng`). If `apiKey` is omitted, uses the stored decrypted `webSearchApiKey` from settings.
- Body (`WebSearchTestInput`):
  ```json
  {
    "query": "蒸馏瓶 装液量 不能超过容积的几分之几",
    "engine": "free-web",
    "apiKey": "",
    "baseUrl": "",
    "maxResults": 4,
    "timeoutMs": 5000
  }
  ```
- Response `200`: `WebSearchTestResult` (`{ ok, engine, query, latencyMs, results: [{ title, url, snippet, source }], error? }`)

---

## 7. Live Telemetry SSE Stream

### `GET /api/events`
Optional query param: `replay=true` (replays recent buffered events on connect).
`Content-Type: text/event-stream; charset=utf-8`

Each frame is sent as:
```text
event: <SseEvent.type>
data: <JSON serialized SseEvent>

```

Event types (`SseEvent` union in `@ocs-answer/shared`):
- `query:start`
- `query:complete` (payload is full `QueryLogItem`)
- `provider:updated`
- `bank:updated`
- `settings:updated`
- `heartbeat` (sent immediately on connect and every 15 seconds)
