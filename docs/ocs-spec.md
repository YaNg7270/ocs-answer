# OCS 自动答题协议与 AnswererWrapper 技术规范

> **验证来源（实时抓取）**：
> - 官方开发文档：[https://docs.ocsjs.com/docs/other/api#AnswererWrapper](https://docs.ocsjs.com/docs/other/api#AnswererWrapper)（源码 `enncy/ocs-docs/docs/other/api.md`）
> - 官方自动答题教程：[https://docs.ocsjs.com/docs/work](https://docs.ocsjs.com/docs/work)（源码 `enncy/ocs-docs/docs/work.mdx`）及 FAQ（`docs/other/FQA.md`）
> - 官方 OCS 核心与脚本源码：`ocsjs/ocsjs` `4.0` 与 `5.0` 分支（`packages/core/src/core/answer-wrapper/*`、`packages/core/src/core/utils/request.ts`、`packages/core/src/core/worker/*`、`packages/scripts/src/projects/common.ts`、`packages/scripts/src/utils/answer-wrapper-security.ts`、`packages/scripts/src/utils/answerer-env.ts`、`packages/scripts/src/utils/ui.ts`、`scripts/build-core.js`、`tests/answerer.config.schema.json`）
> - 目标环境：**OCS 桌面版 3.14.0**（界面布局已确认为 OCS 5.x 脚本：`题库配置填写/修改区` + `解析器: 默认` + `读取剪贴板` + `保存配置`），同时保持对 OCS 4.x 脚本 100% 向下兼容。

---

## 1. `AnswererWrapper` 完整接口定义

OCS 题库配置是一个非空 JSON 数组：`Array<AnswererWrapper>`（单次配置上限 **10 个**）。

### 1.1 TypeScript 接口（综合 OCS 4.x / 5.x）

```ts
export interface AnswererWrapper {
  /** 题库名称（必填，在 OCS 界面与搜题结果卡片中展示，也用于禁用名单匹配） */
  name: string;
  /** 题库请求地址（必填，必须为合法 URL；GET 模式下支持 ${...} 占位符） */
  url: string;
  /** 响应解析器函数体字符串（必填，通过 new Function(handler)() 编译） */
  handler: string;
  /** 题库主页地址（可选，默认 "#"；在结果面板点击题库名时跳转） */
  homepage?: string;
  /** 请求方法（可选，默认 "get"；解析器严格校验小写，禁止 "GET"/"POST"） */
  method?: 'get' | 'post';
  /** 请求通道（可选，默认 "fetch"；跨站/本地服务强烈推荐使用 "GM_xmlhttpRequest"） */
  type?: 'fetch' | 'GM_xmlhttpRequest';
  /**
   * 响应体解析模式（可选，默认 "json"）——决定传入 handler(res) 的参数类型！
   * 注意：这是 OCS 历史遗留命名，不是 HTTP 请求头 Content-Type，绝不能填 "form"！
   * OCS 5.x 已将其标记为 @deprecated 并引入 responseType，但 OCS 4.x 仅读取 contentType。
   */
  contentType?: 'json' | 'text';
  /** OCS 5.x 新增的响应解析模式别名（可选，默认 "json"，优先级高于 contentType） */
  responseType?: 'json' | 'text';
  /** 附加 HTTP 请求头（可选，默认 {}；不做占位符替换） */
  headers?: Record<string, string>;
  /**
   * 请求参数（可选，默认 {}）：
   * - GET：全部键值通过 url.searchParams.set 拼接到查询参数（覆盖 URL 原同名参数）
   * - POST：构造请求体对象；值可为字符串（支持占位符）、普通字面量，或字段解析器 { handler: string }
   */
  data?: Record<string, string | number | boolean | { handler: string } | any>;
  /** OCS 5.x 可选配置版本号（如 2 表示支持图片题优化字段；OCS 4.x 忽略） */
  v?: number;
}
```

### 1.2 字段明细表

| 字段 | 类型 | 必填 | 允许值 | 默认值 | 说明与兼容注意事项 |
| --- | --- | :---: | --- | --- | --- |
| `name` | `string` | **是** | 任意非空字符串 | `'未知题库'`（运行时解构兜底） | `AnswerWrapperParser.fromObject` 强制校验 `typeof item.name === 'string'`；用于 UI 展示与 `disabledAnswererWrapperNames` 启停控制 |
| `url` | `string` | **是** | 合法 `http(s)://` URL | 无 | 强制校验 `typeof item.url === 'string'`；运行时经 `new URL(...)` 解析 |
| `handler` | `string` | **是** | 可被 `Function(handler)()` 执行并返回函数的 JS 代码字符串 | `'return (res)=> [JSON.stringify(res), undefined]'` | 强制校验 `typeof item.handler === 'string'`；详见第 3 节 |
| `homepage` | `string` | 否 | 合法 URL 或 `'#'` | `'#'` | 结果卡片题库名称的 `<a href>` 链接，推荐填本地控制台地址 `http://127.0.0.1:3721` |
| `method` | `'get' \| 'post'` | 否 | 严格小写 `'get'` 或 `'post'` | `'get'` | **坑点**：`AnswerWrapperParser` 使用严格 `!==` 校验，大写 `'POST'`/`'GET'` 会直接保存失败 |
| `type` | `'fetch' \| 'GM_xmlhttpRequest'` | 否 | `'fetch'` \| `'GM_xmlhttpRequest'` | `'fetch'` | 本地服务强烈推荐 `'GM_xmlhttpRequest'`，绕过浏览器 CORS / PNA 拦截 |
| `contentType` | `'json' \| 'text'` | 否 | 严格 `'json'` 或 `'text'` | `'json'` | **关键澄清**：仅控制**响应解析**（`JSON.parse` vs 原文字符串），不是表单/JSON 请求体格式！传 `'form'` 会触发解析器报错。为同时兼容 OCS 4.x 与 5.x，建议始终显式写 `"contentType": "json"` |
| `responseType` | `'json' \| 'text'` | 否 | `'json'` \| `'text'` | `'json'` | OCS 5.x 新增（替代 `contentType`），运行时取 `responseType \|\| contentType`；OCS 4.x 不读取该字段 |
| `headers` | `Record<string, string>` | 否 | 字符串键值对象 | `{}` | 若为 POST JSON 请求，**必须显式包含 `"Content-Type": "application/json"`**（OCS 5.x 会自动补齐，但 OCS 4.x 不会） |
| `data` | `Record<string, any>` | 否 | JSON 对象 | `{}` | 仅第一层嵌套支持 `{ handler: string }` 字段解析器（仅 POST）；字符串值支持 `${...}` 占位符 |
| `v` | `number` | 否 | 正整数（如 `2`） | 无 | OCS 5.x `tests/answerer.config.schema.json` 定义的可选版本号字段 |

> **关于 `namespace` 字段的明确说明**：
> `namespace` **不是** `AnswererWrapper` 的字段（官方文档、OCS 4.x/5.x `AnswererWrapper` 接口及 `tests/answerer.config.schema.json` 均不包含该字段，且 Schema 设置了 `"additionalProperties": false`）。`namespace` 仅存在于油猴脚本元信息 `// @namespace` 以及 OCS 内部面板路由 `Script.namespace`。生成题库配置时**不要**添加 `namespace` 等多余字段。

---

## 2. 模板占位符与自定义字段解析器

### 2.1 OCS 注入的上下文变量（`env`）

OCS 答题器调用 `defaultAnswerWrapperHandler(answererWrappers, env)` 时注入的精确变量名如下：

| 占位符 | `env` 属性名 | 类型 | 来源 / 默认值 | 说明 |
| --- | --- | --- | --- | --- |
| `${title}` | `env.title` | `string` | 题目文本（OCS 5.x 缺失时默认 `""`） | 题干全文（可能含题型前缀、序号或图片 URL） |
| `${type}` | `env.type` | `string` | `'single' \| 'multiple' \| 'judgement' \| 'completion'` 等（OCS 5.x 缺失默认 `'unknown'`；**OCS 4.x 缺失时会替换成字面量 `"undefined"`！**） | 题目类型，在线手动搜题或未知题型时可能为空 |
| `${options}` | `env.options` | `string` | 各选项按换行符 `\n` 拼接的字符串（如 `"A. 1\nB. 2\nC. 3\nD. 4"`；OCS 5.x 会按行去重且缺失默认 `""`；**OCS 4.x 缺失时可能替换为 `"undefined"`**） | 题目选项列表（判断题/选择题有值，填空题通常为空字符串） |
| `${images}` | `env.images` | `string[]` | OCS 5.x 图片题优化开启时注入的 `data:image/...;base64,...` 数组（默认 `[]`） | 顺序严格对应 `[图片1]`、`[图片2]`…；**字符串占位符会触发 `Array.toString()`，因此 POST 传数组必须使用 `data.images.handler`** |
| `${suggestion_title}` | `env.suggestion_title` | `string` | OCS 5.x 图片题优化注入（默认 `""`） | 题干中图片 URL 替换为 `[图片N]` 后的文本 |
| `${suggestion_options}` | `env.suggestion_options` | `string` | OCS 5.x 图片题优化注入（默认 `""`） | 选项中图片 URL 替换为 `[图片N]` 后的文本 |

> **后端健壮性必做处理**：
> 由于 OCS 4.x `resolvePlaceHolder` 直接执行 `data.replace(placeHolder, env[key])`，当 `env.type` 或 `env.options` 未传入（例如使用 OCS「在线搜题」侧边栏仅传入 `{ title }`）时，服务端收到的 `type` / `options` 可能是字面量字符串 **`"undefined"`**！服务端必须将 `""`、`"undefined"`、`"null"`、`"unknown"`、`null`、`undefined` 统一归一为空/未知类型。

### 2.2 占位符生效范围（源码级精确行为）

| 请求方式 | `url` 字段 | `data` 字段（字符串值） | `data` 字段（`{ handler }` 对象） | `headers` 字段 |
| --- | --- | --- | --- | --- |
| `method: "get"` | **支持占位符**（`encodeURIComponent` 编码） | **支持占位符**（通过 `url.searchParams.set` 自动编码，同名参数覆盖 `url` 中的参数） | **不支持**（`GET` 分支不检查 `handler`） | **不支持**（纯静态深拷贝） |
| `method: "post"` | **不支持占位符**（直接 `new URL(wrapper.url)`） | **支持占位符**（直接替换，支持对象内递归替换） | **支持**（仅检测 `data` 第一层键值且存在 `handler` 属性时求值：`Function(field.handler)()(env)`） | **不支持**（纯静态深拷贝） |

### 2.3 自定义字段解析器（OCS ≥ 4.7.21，仅 `POST`）

当 `data` 的第一层属性值为 `{ "handler": "return (env) => ..." }` 时，OCS 用 `Function(handler)()(env)` 求值，可将字符串转为数组、数字或保留 `env.images` 数组原结构：

```json
"data": {
  "title": "${title}",
  "type": "${type}",
  "options": {
    "handler": "return (env) => env.options ? env.options.split('\\n') : []"
  },
  "images": {
    "handler": "return (env) => env.images || []"
  }
}
```

> 若希望同一配置兼容字符串和数组选项，服务端 `/api/ocs/query` 应**同时接受** `options` 为 `string`（`\n` 分隔）或 `string[]`。

### 2.4 OCS 5.x「图片题优化」与「当前题库配置暂不支持图片、公式等题目处理」精确判定机制

在 **OCS 5.x / OCS 桌面版 3.14.0** 中，高级设置项 `imageOptimize`（「图片题优化」）的 **`defaultValue` 为 `true`（默认开启）**（`packages/scripts/src/projects/common.ts:1056-1068`）。每当配置加载或变更时，OCS 都会在顶层窗口执行兼容性检查：

#### 触发警告的精确源码条件

1. **警告弹窗触发点**（`ocsjs/ocsjs` `5.0` 分支 `packages/scripts/src/projects/common.ts:1367-1404`）：
   ```ts
   if (!this.cfg.imageOptimize || wrappers.length === 0 || isAnswererWrappersSupportImageOptimize(wrappers)) {
     state.setting.imageOptimizeMessage?.remove();
     state.setting.imageOptimizeMessage = undefined;
     return;
   }
   // 否则弹出 duration: 0 持久警告：
   // "当前题库配置暂不支持图片、公式等题目处理
   //  请前往题库配置源头获取新配置并重新配置题库，否则图片题优化功能无法生效。
   //  题库开发人员请查看： https://docs.ocsjs.com/docs/other/api"
   ```
   > 警告消息按全字段 FNV-1a 哈希签名（`createAnswererWrappersSignature`）去重，用户手动关闭后同配置不再弹窗；一旦配置变化即重新检测。

2. **精确判定表达式**（`ocsjs/ocsjs` `5.0` 分支 `packages/scripts/src/utils/answerer-env.ts:381-427`）：
   ```ts
   const IMAGE_OPTIMIZE_PLACEHOLDERS = [`\${images}`, `\${suggestion_title}`, `\${suggestion_options}`] as const;
   const IMAGE_ENV_REF_PATTERN = /(^|[^\w$])(images|suggestion_title|suggestion_options)(?![\w$])/;

   export function isAnswererWrapperSupportImageOptimize(wrapper: AnswererWrapper): boolean {
     if (!wrapper || String(wrapper.method || 'get').toLowerCase() !== 'post') {
       return false;
     }
     for (const value of Object.values(wrapper.data || {})) {
       if (typeof value === 'string') {
         if (IMAGE_OPTIMIZE_PLACEHOLDERS.some((placeholder) => value.includes(placeholder))) {
           return true;
         }
       } else if (value && typeof value === 'object' && typeof (value as any).handler === 'string') {
         if (IMAGE_ENV_REF_PATTERN.test((value as any).handler)) {
           return true;
         }
       }
     }
     return false;
   }

   export function isAnswererWrappersSupportImageOptimize(wrappers: AnswererWrapper[]): boolean {
     return wrappers.some(isAnswererWrapperSupportImageOptimize);
   }
   ```

**关键结论（逐项核实）**：
- **不检测** `v` 字段（`v: 2` 仅为 `tests/answerer.config.schema.json` 文档/测试元数据，可不写或可选写），**不检测** `responseType`，也**不存在**名为 `formula` 的独立字段。
- **必须同时满足两项条件**才算通过（任意一个题库条目通过即不弹窗）：
  1. `method` 为 **`"post"`**（大小写不敏感；**`GET` 配置永远返回 `false`**，因为 URL 无法承载 Base64 图片数组）。
  2. `data` 的至少一个第一层键值满足以下之一：
     - 值为字符串，且包含 `${images}`、`${suggestion_title}` 或 `${suggestion_options}`；
     - 值为 `{ handler: string }`，且 `handler` 源码匹配 `/(^|[^\w$])(images|suggestion_title|suggestion_options)(?![\w$])/`（如 `"return (env) => env.images || []"`）。
- **结论**：本地服务默认生成的 **POST 配置应当默认包含 `images`（`handler`）、`suggestion_title` 与 `suggestion_options`**，使 OCS 桌面版 3.14.0 粘贴即通过检测、**零警告**；同时在 OCS 4.x (≥ 4.7.21) 下 `env.images || []` 安全返回 `[]`，服务端忽略 OCS 4.x 传入的字面量 `"undefined"` 即可 100% 向下兼容！

#### 图片与公式题运行期精确协议（`answerer-env.ts` & `work.ts`）

- **为什么提示文案提及“图片、公式等题目”**：
  - 网课平台的数学/物理公式通常以两种形态出现：① **公式图片 `<img>`**（由 `createImageSuggestion` 下载转 Base64 并放入 `env.images`）；② **MathJax `<mjx-container>` SVG**（由 `packages/scripts/src/utils/work.ts` 的 `extractMathJaxText` 线性化为纯文本并直接拼入 `title`/`options`，无额外 `formula` 字段）。
- **OCS 5.x 实际发送的字段格式**（`buildAnswererEnv` + `defaultAnswerWrapperHandler`）：
  - `title: string`：原题干全文（**绝不被覆盖**；含图题时保留原始图片 URL）。
  - `options: string`：原选项 `\n` 拼接去重文本（**绝不被覆盖**）。
  - `images: string[]`：统一归一化为 **`data:image/png;base64,<b64>`** 格式的数组（最小边 `< 14px` 的公式小图会自动放大至 `≥ 14px` 防模型拒收）；按题目+选项中出现顺序严格对应 `[图片1]`、`[图片2]`…；**无图片题目时默认为空数组 `[]`**。
    - ⚠️ **必须用字段解析器** `"images": { "handler": "return (env) => env.images || []" }` 保留数组结构（用 `"${images}"` 字符串占位符会被 `Array.toString()` 拼成逗号字符串导致破坏！）。
  - `suggestion_title: string`：将 `title` 中的图片 URL 替换为 ` [图片N] `（左右带空格，1-based 编号）后的文本；无图片时为 `""`（OCS 4.x 下可能为 `"undefined"`）。
  - `suggestion_options: string`：将 `options` 中的图片 URL 替换为 ` [图片N] ` 后的文本；仅选项含图片时有值，否则为 `""`（OCS 4.x 下可能为 `"undefined"`）。
- **答案中 `[图片N]` 的自动还原机制**（`packages/scripts/src/utils/work.ts:745-753`）：
  ```ts
  if (imageUrls.length) {
    for (const info of searchInfos) {
      for (const res of info.results) {
        if (res.answer && res.answer.includes('[图片')) {
          res.answer = res.answer.replace(/\[图片(\d+)\]/g, (m, n) => imageUrls[Number(n) - 1] ?? m);
        }
      }
    }
  }
  ```
  当选项本身是图片（如 `A. [图片2]`、`B. [图片3]`）时，服务端直接返回 `[图片2]`（多选返回 `[图片2]#[图片4]`），OCS 会在匹配前自动把 `[图片N]` 还原为对应的原始图片 URL 并准确点击对应图片选项！
- **服务端对图片/公式字段的处理建议**：
  1. 清洗 `suggestion_title` / `suggestion_options` 的 `"undefined"` / `"null"` / 空串；校验 `images` 为合法 `data:image/...;base64,...` 字符串数组。
  2. 当 `images.length > 0` 时：
     - 构造 LLM Prompt 时优先使用 `suggestion_title` / `suggestion_options`（避免冗长防盗链 URL 干扰，并告知模型图片按序对应 `[图片1]`、`[图片2]`…，若正确选项为图片请直接返回 `[图片N]`）；
     - 将 `images` 按多模态协议传入上游适配器：OpenAI 兼容接口传 `{ type: 'image_url', image_url: { url } }`（若上游纯文本模型报 400 拒绝图片，自动降级为纯文本重试）；Anthropic 传 `{ type: 'image', source: { type: 'base64', media_type, data } }`；Gemini 传 `{ inlineData: { mimeType, data } }`；HTTP 题库暴露 `{{images}}` / `{{suggestion_title}}` / `{{suggestion_options}}` 模板变量。
  3. **本地题库缓存键安全**：切勿仅用 `suggestion_title` 做缓存键（两道不同图片题的 `suggestion_title` 可能都是 `" [图片1] "`），应使用原始 `title`（保留唯一图片 URL）或结合 `images` 内容摘要防止缓存串题。

---

## 3. `handler` 响应解析器与 `解析器: 默认` 规范

### 3.1 `handler` 编译与调用机制

OCS 在拿到响应体 `responseData` 后执行：

```ts
const responseHandler = Function(handler)();
if (typeof responseHandler !== 'function') {
  throw new Error('handler 响应处理器必须返回一个函数');
}
const info = responseHandler(responseData);
```

- `handler` 字符串**必须以 `return` 返回一个接收单参数 `(res)` 的函数**（如 `return (res) => ...`）。
- `res` 的类型由 `contentType` / `responseType` 决定：
  - `'json'`：已 `JSON.parse` 的 JS 对象；
  - `'text'`：原始响应文本字符串。

### 3.2 `handler(res)` 返回值契约

`defaultAnswerWrapperHandler` 对 `info = responseHandler(responseData)` 的精确处理逻辑如下：

| 返回值形态 | OCS 内部转换结果（`Result[]`） | 使用场景与效果 |
| --- | --- | --- |
| `[question, answer]` | `[{ question: info[0], answer: info[1], extra_data: {} }]` | 单条命中结果（最常用）。**`answer` 必须是 `string`**！ |
| `[question, answer, extra_data]` | `[{ question: info[0], answer: info[1], extra_data: info[2] \|\| {} }]` | 带扩展元数据的单条命中。OCS 原生支持在结果面板渲染标签：`{ ai: true }` 显示蓝色 **`AI`** 标签，`{ cache: true }` 显示灰色 **`题库缓存`** 标签，`{ tags: [{ text, title, color }] }` 显示自定义标签 |
| `[[q1, a1, extra1?], [q2, a2, extra2?]]` | 映射为多条 `Result` | 返回多个**相似候选题目**（**注意**：多选题的多个选项**绝不能**返回二维数组或答案数组，必须用分隔符如 `#` 拼成单个字符串！） |
| `[undefined, answer]` 或 `[undefined, answer, extra_data]` | `{ question: undefined, answer, extra_data }` | 接口不回显题目时可传 `undefined`，OCS 面板会自动显示原题干 |
| `[msg, undefined]` | `{ question: msg, answer: undefined }` | **未命中但向用户展示提示信息**（如 `"未配置模型"`、`"访问令牌无效"`）。`worker.ts` 会将 `undefined` 规范为空字符串 `""`，各题型 resolver 安全跳过不误答，同时在 OCS 面板显示 `msg` |
| `undefined` 或 `[]` | `results = []`（0 条结果） | 静默未搜到答案 |

> **致命类型陷阱（`worker.ts` 源码实证）**：
> `worker.ts` 对每条结果的 `answer` 执行 `ans.answer = ans.answer ? ans.answer.trim() : ''`。
> 如果服务端返回了 JSON 数字（如 `answer: 42`）或布尔值（`answer: true`）或数组（`answer: ["A", "B"]`），且 `handler` 未做 `String(...)` 转换，OCS 会直接抛出 `TypeError: ans.answer.trim is not a function` 导致整题失败！
> **规范要求**：服务端返回字段 `answer` 必须始终为 `string`，且 `handler` 中使用 `String(res.answer)` 双重兜底。

### 3.3 错误处理契约（HTTP 状态码陷阱）

在 `packages/core/src/core/utils/request.ts` 中：
- **`GM_xmlhttpRequest` 分支**：**严格判断 `response.status === 200`**！任何非 `200` 状态码（`400`、`401`、`404`、`429`、`500`）都会执行 `reject(response.responseText)`（抛出的是**字符串**而非 `Error` 对象）。
- `answer.wrapper.handler.ts` 的 `catch (error)` 写法是 `error: (error as any)?.message || '题库连接失败'`。由于字符串的 `.message` 是 `undefined`，**所有非 200 HTTP 响应都会丢失服务端错误详情，只显示笼统的 `"题库连接失败"`！**
- **规范要求**：`/api/ocs/query` 在业务状态（未命中、Token 校验失败、未配置上游 Provider、上游超时等）下应统一返回 **HTTP `200 OK`** + 结构化 JSON `{ "code": 0, "msg": "具体中文原因", "question": "", "answer": "" }`，由 `handler` 返回 `[res.msg, undefined]`，让用户在 OCS 面板里直接看到明确原因！

### 3.4 OCS 5.x 安全扫描约束（`answer-wrapper-security.ts`）

OCS 5.x 在用户点击「保存配置」前会对 `handler` 和 `data.*.handler` 执行启发式安全扫描，命中以下特征会弹出红色高危警告弹窗（`⚠️ 检测到题库配置中包含可疑代码`）：
- 禁止出现：`eval`、`Function(`、`fetch(`、`XMLHttpRequest`、`GM_*`、`localStorage`/`sessionStorage`/`indexedDB`、`cookie`、`sendBeacon`、`WebSocket`/`EventSource`、`location`、`window`/`globalThis`/`unsafeWindow`/`top`/`parent`/`opener`、`document`、`postMessage`、`import(`、`require(`、`.constructor`/`__proto__`、`fromCharCode`/`atob`/`unescape`、`Worker`、字符串拼接属性访问、`\xNN`/`\uNNNN` 转义字符、超长 Base64 字符串（>100 字符）。
- **结论**：生成的 `handler` 应保持为简洁纯表达式，只读写 `res` 属性，绝不触碰任何上述关键字。

### 3.5 OCS 桌面版「`题库配置填写/修改区` + `解析器: 默认`」解析规则

用户在 OCS 桌面版（`OCS脚本配置 -> 全局设置 -> 题库配置`）弹窗中粘贴内容并点击「保存配置」时，完整执行流程如下（源码 `packages/scripts/src/projects/common.ts` + `AnswerWrapperParser`）：

1. **TikuAdapter 误触拦截**：若文本包含 `adapter-service/search` 且下拉框不是 `TikuAdapter`，会弹出切换提示（我们的接口路径为 `/api/ocs/query`，完全避免误触）。
2. **`###` 多配置分段**：选择 `解析器: 默认` 时，先按 `value.split('###').map(i => i.trim()).filter(Boolean)` 分段（支持把多个题库 JSON 数组用 `###` 拼接粘贴）。
3. **严格 JSON 解析（`AnswerWrapperParser.from`）**：
   - **OCS 5.x**：直接拒绝 `http://` / `https://` 远程订阅链接（安全策略已移除 `fromURL`），仅支持粘贴纯 JSON 字符串；调用原生 `JSON.parse(raw)`。
   - **OCS 4.x**：若以 `http` 开头则走 `fetch` 拉取文本再 `JSON.parse`，否则直接 `JSON.parse(raw)`。
   - **严格 RFC 8259 JSON**：**不支持** `//` 或 `/* */` 注释（非 JSONC）、**不支持**尾随逗号、**不支持**单引号键/字符串。
   - **剪贴板避坑**：不要经微信/QQ 中转复制（易将符号转为表情或全角标点）；若弹窗内无法 `Ctrl+V`，可点击弹窗内的 `读取剪贴板` 按钮。
4. **字段严格校验（`AnswerWrapperParser.fromObject`）**：
   - 必须为非空数组（`Array.isArray(aw) && aw.length > 0`），否则报 `题库配置格式错误！` 或 `题库为空！`。
   - 逐项检查：`name`/`url`/`handler` 必须为 `string`；`headers`/`data` 若存在必须为 `object`；`contentType` 若存在只能是 `'json' | 'text'`；`method` 若存在只能是 `'post' | 'get'`；`type` 若存在只能是 `'fetch' | 'GM_xmlhttpRequest'`。
5. **去重、上限与保存**：
   - 按 `JSON.stringify` 去重；
   - 若与当前已保存配置完全一致，弹窗提示“配置没有变化”；
   - 总数不能超过 **10** 个；
   - OCS 5.x 执行安全风险扫描；
   - 写入配置、格式化回显至文本框，并在油猴上下文校验 `@connect` 白名单。

---

## 4. 题型 (`type`) 与答案匹配规则

### 4.1 OCS 发送的 `type` 取值

| `type` 值 | 中文题型 | 来源 | 说明 |
| --- | --- | --- | --- |
| `'single'` | 单选题 | 核心 `QuestionTypes` | `radio > 2` 或平台显式识别 |
| `'multiple'` | 多选题 | 核心 `QuestionTypes` | `checkbox > 2` 或平台显式识别 |
| `'judgement'` | 判断题 | 核心 `QuestionTypes` | `radio === 2` 或平台显式识别；单选若仅 2 个正误选项也会自动走判断解析器 |
| `'completion'` | 填空题 / 简答题 | 核心 `QuestionTypes` | `textarea >= 1`、输入框或问答/编程/计算等主观题 |
| `'unknown'` / `undefined` / `''` / `'undefined'` | 未知 / 在线搜题 | 在线搜题面板、未识别题型 | OCS 5.x 默认 `'unknown'`；OCS 4.x 占位符未传时可能发 `'undefined'` |
| `'line'` / `'fill'` / `'reader'` / `'common_options'` / `'sort'` | 平台扩展题型 | 超星 `cx.ts` 特殊题型 | 连线题、完形填空、阅读理解、共用选项、排序题；后端应兼容接收而不报 Schema 校验错误 |

### 4.2 OCS 默认答案分隔符（`splitAnswer`）

源码默认顺序（`packages/core/src/core/worker/utils.ts`）：

```ts
const DEFAULT_ANSWER_SEPARATORS = ['===', '#', '---', '###', '|', ';', '；'];
```

- **切分优先级**：先尝试 `JSON.parse(answer)`（若为 JSON 字符串数组如 `["选项1","选项2"]` 会自动拆开）；否则按上述数组顺序找到**第一个**能把答案切分为 `>1` 段的分隔符进行 `split`。
- **代码题保护**：当 `isProgramAnswer(answer)` 检测到答案像程序代码时，OCS 自动取消 `;`、`|`、`；` 作为分隔符，防止代码语句被截断。
- **本服务标准规范**：多选题多个选项文本、多空填空题多个空之间，**统一使用 `#` 拼接**（如 `"TCP#UDP#IP"` 或 `"第一空#第二空"`）。如果单个选项/答案本身含 `#`，可回退使用 `===` 或 `---`。

### 4.3 四大题型 OCS 匹配算法与最优输出规范

1. **单选题 (`single`)** — `resolveSingle` 四阶段自适应匹配：
   - **阶段 1（归一化精确匹配）**：先 `removeRedundant` 剥离选项前导标号（`A.`、`A、`、`A)`、`A选项` 等，并做轻量 LaTeX 线性化 `\frac{a}{b} -> (a)/(b)`），再去标点/空白/全半角归一化；要求 `answer === option` 或 `answer.includes(option)`（仅单向包含，不反选）。并列时依次做**正负号消歧**（`-x` vs `x`）和**标点消歧**。
   - **阶段 2（Dice 相似度匹配）**：基于 `string-similarity` 计算，取最高分且 **`rating > 0.6`**。
   - **阶段 3（纯字母兜底）**：答案清洗后为单个字母 `A-Z` 时按选项下标选择（0-based）。
   - **阶段 4（多片段合并重试）**：若误被分隔符切分，合并后重试一次。
   - **服务端最优格式**：当收到 `options` 时，**优先输出命中的完整选项原文（去掉 `A.` 前缀或保留均可，推荐去前缀后的精确选项文本）**，而不是裸字母 `A/B/C/D`——因为部分网课平台会随机打乱选项顺序或题库缓存跨账号复用！仅在无选项文本时才回退字母。

2. **多选题 (`multiple`)** — `resolveMultiple`：
   - 先用 `splitAnswer` 按分隔符（`#` 等）拆分为数组。
   - **阶段 1（归一化包含匹配）**：单向 `answer ⊇ option`（避免 `"TCP"` 误选 `"TCP/IP协议"`）+ 符号/标点消歧 + 相似选项领先度消歧（两候选选项本身文本相似度 `> 0.6` 时只留得分更高者，防止一字之差干扰项被全选）。
   - **阶段 2（相似度 + 领先度消歧）**：保留 `rating > 0.6` 的选项并消歧；与阶段 1 综合择优（匹配数量权重 `×100` + 相似度总和）。
   - **阶段 3（OCS 5.x 空格安全兜底）**：仅当常规分隔符完全无命中、且空格分段满足语言一致+长度比 ≤3 时启用。
   - **阶段 4（纯字母兜底）**：清洗 `[,，.。．、 #]` 并转大写后，要求**严格递增且无重复**的 `A-Z` 串（如 `ACD`；**注意 `DBA` 乱序会被 `isPlainAnswer` 拒绝！**）。
   - **服务端最优格式**：输出所有正确选项的**精确文本**，用 **`#`** 连接（如 `"北京#上海#广州"`）；绝不输出说明文字、换行或 JSON 数组对象。

3. **判断题 (`judgement`)** — `resolveJudgement`：
   - 精确全等匹配（经 `removeRedundant` 和 `clearString(..., '√', '×')` 处理）：
     - **正确词表 (`CORRECT_WORDS`)**：`['是', '对', '正确', '确定', '√', '对的', '是的', '正确的', 'true', 'True', 'T', 'yes', '1']`
     - **错误词表 (`INCORRECT_WORDS`)**：`['非', '否', '错', '错误', '×', 'X', '错的', '不对', '不正确的', '不正确', '不是', '不是的', 'false', 'False', 'F', 'no', '0']`
   - **注意**：`'A'` / `'B'` **不在**判断题词表中！且长句如 `"该说法是正确的"` 会因为全等比对失败而无法勾选！
   - **服务端最优格式**：统一输出规范值 **`"正确"`** 或 **`"错误"`**（若题干选项不是正误词而实际是两项文本，则按单选题原文返回）。

4. **填空题 (`completion`)** — `resolveCompletion`：
   - 先对单条答案做 `splitAnswer(ans, separators)` 拆分；OCS 5.x 额外支持 `1. xxx 2. yyy` 编号列表与安全空格兜底。
   - 匹配规则：拆分后段数 `=== blankCount` 时按序逐空填入；若只有 1 个空（`blankCount === 1`）则用空格拼回填入；**若多空且段数与空数不一致，则判定未完成 (`finish: false`) 不填写**。
   - **服务端最优格式**：单空直接返回纯答案文本（不含“答案：”前缀与解释）；多空严格按题目空位顺序用 **`#`** 拼接（如 `"第一空答案#第二空答案"`）。

---

## 5. 网络传输、跨域、超时与连通性探测细节

### 5.1 `GM_xmlhttpRequest` vs `fetch` 与请求体编码

| 维度 | `GM_xmlhttpRequest`（**强烈推荐**） | `fetch`（浏览器原生） |
| --- | --- | --- |
| 跨域 / CORS | **完全绕过**浏览器 CORS 限制与混合内容策略 | 受浏览器 CORS 与 Chrome Private Network Access (PNA) 约束，HTTPS 网课页访问 `http://127.0.0.1` 若带自定义 Header 或 `application/json` 会触发 `OPTIONS` 预检 |
| `@connect` 白名单 | **官方 OCS 4.x 与 5.x 主版本均已内置 `@connect localhost` 与 `@connect 127.0.0.1`**（见 `scripts/build-core.js`）！使用 `127.0.0.1` 或 `localhost` **无需**安装全域名 `*` 版本，也无需用户手动改脚本头！ | 不受 `@connect` 限制 |
| `POST` 请求体编码 | 若 `headers['Content-Type'] === 'application/x-www-form-urlencoded'` 发送 `URLSearchParams`；否则若有字段则发送 `JSON.stringify(data)` | 始终发送 `JSON.stringify(data)`（**忽略** `application/x-www-form-urlencoded`） |
| `POST` 默认 `Content-Type` | OCS 5.x 自动补 `application/json`；**OCS 4.x 不自动补**，必须在配置 `headers` 中显式声明 | 同左 |
| 非 200 状态码处理 | **严格要求 `status === 200`**，否则 `reject(responseText)`（且丢失错误文本） | 不校验 `response.ok`，直接尝试 `.json()` / `.text()` |

> **服务端 CORS 与请求解析建议**：
> 1. 为兼容用户切换为 `fetch` 模式或通过 Web UI 调试，服务端应设置 `Access-Control-Allow-Origin: *`、`Access-Control-Allow-Methods: GET, POST, HEAD, OPTIONS`、`Access-Control-Allow-Headers: Content-Type, Authorization, X-OCS-Token` 以及 `Access-Control-Allow-Private-Network: true`（响应 `OPTIONS` 预检返回 `204`）。
> 2. `POST /api/ocs/query` 应同时支持 `application/json`、`application/x-www-form-urlencoded` 以及缺失/为 `text/plain` 时的 JSON 容错解析。

### 5.2 超时机制

- **单题搜题超时**：`AnswerWrapperHandlerConfig.timeout_seconds`：
  - 核心库默认值：`60` 秒；
  - OCS 5.x 高级设置「搜题最大耗时（秒）」默认 **`120` 秒**（可调范围 `10–180` 秒）；
  - `OCSWorker` 答题线程等待上限为 `timeout_seconds + 10` 秒。
- **建议服务端策略**：单次上游 LLM/HTTP 题库超时默认控制在 `15–30s`、整条链路总耗时控制在 `< 55s`，确保在 OCS 默认 60s/120s 超时前稳定返回结构化响应。

### 5.3 OCS 面板连通性探测（`连接成功🟢` 关键协议！）

配置保存后，OCS 会在设置面板中主动发起 **10 秒超时** 的健康探测：

- **OCS 4.x**（`packages/scripts/src/projects/common.ts`）：
  - 发送 `HEAD <new URL(item.url).origin>/?t=<timestamp>`（即 `HEAD http://127.0.0.1:3721/?t=...`），通过 `GM_xmlhttpRequest`；
  - **严格要求返回 HTTP `200`**（非 200 显示 `连接失败🔴`）。
- **OCS 5.x**（`packages/scripts/src/utils/ui.ts` `probeAnswerer`）：
  - 发送 `HEAD <item.url>?t=<timestamp>`（即 `HEAD http://127.0.0.1:3721/api/ocs/query?t=...`），通过 `GM_xmlhttpRequest`；
  - 若返回 `405` 或 `501`，自动回退发送 `GET <item.url>?t=<timestamp>`；
  - 判定 `200 <= status < 400` 即显示 **`连接成功（200）`** 及延迟毫秒数。

> **服务端硬性要求**：
> 1. 显式处理 **`HEAD /api/ocs/query`** 与 **`HEAD /`**，直接返回 **`200 OK`**，**严禁**触发 LLM 调用或写入假查题日志！
> 2. `GET /api/ocs/query` 在缺少 `title` 参数（如仅带 `?t=...` 的探活回退或浏览器直接访问）时，同样返回 **HTTP `200 OK`** + `{ "code": 0, "msg": "OCS Answer 服务运行正常，缺少题目参数 title", "question": "", "answer": "" }`，避免返回 `400` 导致探测失败。

---

## 6. 本地服务标准契约与可直接粘贴的 `AnswererWrapper` 示例

### 6.1 `/api/ocs/query` 推荐响应体结构（HTTP 200）

**命中答案**：
```json
{
  "code": 1,
  "question": "中国的首都是哪里？",
  "answer": "北京",
  "msg": "ok",
  "ai": false,
  "cache": true
}
```

**未命中 / 提示信息（同样返回 HTTP 200）**：
```json
{
  "code": 0,
  "question": "",
  "answer": "",
  "msg": "未搜索到答案，请检查 API 接入源配置"
}
```

### 6.2 示例一：POST JSON（推荐默认，原生通过 OCS 5.x / 桌面版 3.14.0 图片与公式题检测，并兼容 OCS 4.x）

可直接复制粘贴到 OCS 桌面版 `题库配置填写/修改区`（`解析器: 默认` -> `保存配置`），**不会**触发 `"当前题库配置暂不支持图片、公式等题目处理"` 警告，同时在 OCS 4.x (≥ 4.7.21) 下也可正常运行：

```json
[
  {
    "name": "OCS Answer 本地智能题库",
    "homepage": "http://127.0.0.1:3721",
    "url": "http://127.0.0.1:3721/api/ocs/query",
    "method": "post",
    "type": "GM_xmlhttpRequest",
    "contentType": "json",
    "headers": {
      "Content-Type": "application/json"
    },
    "data": {
      "title": "${title}",
      "type": "${type}",
      "options": "${options}",
      "images": {
        "handler": "return (env) => env.images || []"
      },
      "suggestion_title": "${suggestion_title}",
      "suggestion_options": "${suggestion_options}"
    },
    "handler": "return (res) => res && res.code === 1 && res.answer ? [res.question || undefined, String(res.answer), { ai: Boolean(res.ai), cache: Boolean(res.cache) }] : (res && res.msg ? [res.msg, undefined] : undefined)"
  }
]
```

> **启用本地访问令牌（Token）时**：在 `headers` 中追加 `"X-OCS-Token": "your-local-token"`（或 `"Authorization": "Bearer your-local-token"`）即可，不暴露于 URL 查询串。

### 6.3 示例二：POST JSON 精简纯文本版（仅文字题，不上传图片）

> ⚠️ 在 OCS 5.x 默认开启「图片题优化」时会触发 `"当前题库配置暂不支持图片、公式等题目处理"` 提示（仅提示不阻断，可在 OCS 高级设置关闭「图片题优化」或改用示例一）。

```json
[
  {
    "name": "OCS Answer 本地智能题库 (纯文本)",
    "homepage": "http://127.0.0.1:3721",
    "url": "http://127.0.0.1:3721/api/ocs/query",
    "method": "post",
    "type": "GM_xmlhttpRequest",
    "contentType": "json",
    "headers": {
      "Content-Type": "application/json"
    },
    "data": {
      "title": "${title}",
      "type": "${type}",
      "options": "${options}"
    },
    "handler": "return (res) => res && res.code === 1 && res.answer ? [res.question || undefined, String(res.answer), { ai: Boolean(res.ai), cache: Boolean(res.cache) }] : (res && res.msg ? [res.msg, undefined] : undefined)"
  }
]
```

### 6.4 示例三：GET 查询参数（轻量兼容版）

适合极简调试或只希望发送 GET 请求的场景（注意超长题干/选项可能受 URL 长度限制，且无法上传 Base64 图片，OCS 5.x 开启「图片题优化」时会提示暂不支持图片/公式处理）：

```json
[
  {
    "name": "OCS Answer 本地智能题库 (GET)",
    "homepage": "http://127.0.0.1:3721",
    "url": "http://127.0.0.1:3721/api/ocs/query",
    "method": "get",
    "type": "GM_xmlhttpRequest",
    "contentType": "json",
    "headers": {},
    "data": {
      "title": "${title}",
      "type": "${type}",
      "options": "${options}"
    },
    "handler": "return (res) => res && res.code === 1 && res.answer ? [res.question || undefined, String(res.answer), { ai: Boolean(res.ai), cache: Boolean(res.cache) }] : (res && res.msg ? [res.msg, undefined] : undefined)"
  }
]
```

---

## 7. 给后端 / 前端 / 验证的协议落地检查清单

- **严格 JSON 校验**：生成的 `AnswererWrapper[]` 必须能通过纯 `JSON.parse()`，无注释、无尾逗号，`method` 小写，`contentType` 为 `"json"`，不含 `namespace` 等非规范字段。
- **默认通过 OCS 5.x 图片/公式优化检测**：默认 POST 配置必须包含 `images`（`{ "handler": "return (env) => env.images || []" }`）、`suggestion_title: "${suggestion_title}"`、`suggestion_options: "${suggestion_options}"`，使 OCS 5.x `isAnswererWrappersSupportImageOptimize(wrappers)` 返回 `true`、消除「当前题库配置暂不支持图片、公式等题目处理」弹窗；同时后端妥善清洗 OCS 4.x 传入的 `"undefined"` 字面量。
- **多模态图片与公式支持**：当 `images` 非空时，优先使用 `suggestion_title` / `suggestion_options` 构造 Prompt，并按各 LLM 视觉协议传入 Base64 图片（非视觉模型 400 自动降级为纯文本）；缓存键以原始 `title`（或含图片哈希）为准防串题。
- **`handler` 零安全告警**：禁止包含 OCS 5.x `DANGEROUS_PATTERNS` 关键字，且强制 `String(res.answer)` 防止 `worker.ts` `.trim()` 崩溃。
- **HTTP 200 契约**：`/api/ocs/query` 的业务结果（命中/未命中/鉴权失败/无模型）均返回 HTTP `200` + JSON；`HEAD /api/ocs/query` 与 `HEAD /` 直接返回 `200 OK`（零开销通过 OCS 4.x & 5.x 连通性探测）。
- **输入宽容归一**：`GET` 查询参数与 `POST` JSON/Form 请求体统一支持；将 `type` 为 `""` / `"undefined"` / `"null"` / `"unknown"` 归一为未知题型；`options` 同时接受 `\n` 拼接字符串与 `string[]`。
- **答案格式对齐 OCS Resolver**：单选返回精确选项原文；多选返回 `#` 拼接的精确选项原文；判断返回 `"正确"` 或 `"错误"`；填空单空返回纯文本、多空返回 `#` 拼接文本。
