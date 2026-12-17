# OCS Answer — 本地多模型自动答题中枢与工作台

[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D24.0-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![pnpm](https://img.shields.io/badge/pnpm-%3E%3D10.0-F69220?logo=pnpm&logoColor=white)](https://pnpm.io/)
[![SQLite](https://img.shields.io/badge/SQLite-node%3Asqlite%20WAL-003B57?logo=sqlite&logoColor=white)](https://nodejs.org/api/sqlite.html)
[![SymPy](https://img.shields.io/badge/SymPy-AST%20Sandbox-3B5526?logo=sympy&logoColor=white)](https://www.sympy.org/)

面向 **OCS 桌面版（OCS Desktop 3.14+ / OCS 4.x & 5.x）** 与 **TikuAdapter 开放协议** 打造的本地智能自动答题中枢。集成了本地 SQLite 题库缓存、并发单飞去重（Singleflight）、外部 HTTP / TikuAdapter 题库串联、统一视觉公式转写（Vision OCR）、AST 沙箱化 Python + SymPy 符号数学验算、多模型跨家族交叉验证（Cross-Family Consensus）与现代 Web 工作台——单进程运行于本地，所有密钥与题库数据完全掌握在自己手中。

---

## 核心架构与四层求解管线

```mermaid
flowchart LR
    A["OCS 桌面版 / TikuAdapter 客户端"] --> B["Tier 1: 本地 SQLite 题库 + Singleflight 单飞合并"]
    B -- "精确 / 模糊命中 (<5ms)" --> Z["格式化输出 (OCS / TikuAdapter)"]
    B -- "未命中" --> C["Tier 2: 外部 HTTP / TikuAdapter 题库 (可选优先)"]
    C -- "命中并自动入库" --> Z
    C -- "未命中" --> D["Tier 3a: 统一视觉转写 Vision OCR (防泄题守卫)"]
    D --> E["Tier 3b: AST 沙箱 Python/SymPy 符号验算"]
    E --> F["Tier 3c: 联网检索增强 (Smart / Always)"]
    F --> G["Tier 4: 跨家族多模型共识 + 早退法定人数 + 截断抢救"]
    G -- "高置信度共识自动缓存" --> Z
```

### 核心亮点

- **100% 兼容 OCS 官方协议（4.x & 5.x）**
  - 原生支持 `GET` / `POST`（JSON / Form / 容错文本）、`HEAD /` 与 `HEAD /api/ocs/query` 零副作用探活，始终返回 HTTP `200` 响应（符合 `GM_xmlhttpRequest` 规范）。
  - 内置 **OCS 5.x 图片与公式题优化**：一键生成的默认 POST 配置自动包含 `images` / `suggestion_title` / `suggestion_options` 与通过安全校验的默认 `handler`，粘贴至 OCS 桌面版 `解析器: 默认` 即可零警告启用。
  - 原生支持 `[图片N]` 选项占位符服务端逆向精确映射，确保图片选项点击零错位。

- **四层高精度求解与数学安全引擎**
  - **Tier 1 本地题库 + Singleflight**：基于 Node 24 原生 `node:sqlite`（WAL 模式，Windows 零 C++ / `node-gyp` 编译依赖），支持精确匹配 + Dice / Levenshtein / Token 模糊匹配，以及内存级并发单飞合并，杜绝客户端并发重试造成的重复算力消耗。
  - **Tier 2 外部题库优先串联**：支持通用 `http-bank` 与 `TikuAdapter 协议题库` 预设，支持 `{{question}}`、`{{optionsJson}}`、`{{typeCode}}`、`{{imagesJson}}` 原始 JSON 模板插值、多路径逗号回退提取与二维候选数组（`string[][]`）精确解析。
  - **Tier 3 视觉 OCR + Python/SymPy 沙箱 + 联网检索**：多视觉模型竞速转写并内置**防解题泄漏守卫**；涉及行列式、矩阵、微积分、方程等数学题自动生成 SymPy 代码并在 AST 白名单沙箱中执行精确验算（支持失败自修复与快速回退）；支持 Free Web / 博查 / Tavily / SearXNG 实时联网查证。
  - **Tier 4 跨家族多模型共识与数学安全比对**：内置 `normalizeMathComparable`（严格保留正负号与数学运算符并统一 LaTeX ↔ Unicode 等价关系，杜绝 `2` 与 `-2`、`a=2` 与 `a=-2` 误碰撞）；早退法定人数要求至少跨越 **2 个独立模型家族**，杜绝同源模型回声室；内置超长推理截断抢救（Truncation Rescue）。

- **双向 TikuAdapter 开放协议支持**
  - 提供标准 `HEAD|GET|POST /api/tiku-adapter/search` 端点，返回严格 `string[][]`（`allAnswer`）与精确 `answerIndex` / `answerKey`，并对图片选项自动翻译为可点击字母标号。
  - 支持 `cacheOnly=1` 本地毫秒级快速探测（未命中零上游调用、零垃圾日志）以及 `POST /api/tiku-adapter/sync` 外部命中自动沉淀（`source: "plugin_sync"`，不覆盖人工维护条目）。
  - 支持在配置本地源脚本模板环境变量 `HYBRID_SOURCE_USERSCRIPT` 后，通过 `GET /api/tiku-adapter/userscript` 或 `pnpm build:userscript` 生成三层混合增强脚本。

- **多协议第三方模型接入**
  - **OpenAI 兼容接口**：DeepSeek、硅基流动 SiliconFlow、通义千问 DashScope、OpenAI、Moonshot Kimi、OpenRouter、StepFun、Ollama 本地离线模型及任意 OpenAI 兼容端点。
  - **Anthropic Claude**：原生 Messages API。
  - **Google Gemini**：原生 REST API（含可选 Google Search Grounding）。
  - **HTTP / TikuAdapter 题库**：自定义 GET/POST 模板与多路径 JSON 提取。

- **现代本地 Web 工作台（Studio UI）**
  - **实时控制台（Live Console）**：SSE 实时遥测流、命中率 / 延迟 / Token 指标、单题四层瀑布链路剖析。
  - **OCS 接入配置（OCS Bridge）**：一键生成并校验 OCS 4.x/5.x `AnswererWrapper` JSON，同时提供 TikuAdapter 兼容地址复制与在线实测。
  - **API 接入源（Providers）**：11 组开箱即用厂商预设、拖拽排序、在线模型列表拉取、连通性测试与熔断器状态监控。
  - **调试演练场（Playground）**：模拟题干/选项/图片输入，完整展示归一化、缓存、OCR、SymPy、多模型共识及 `handler(res)` 实测输出。
  - **本地题库（Question Bank）**：按题型与来源（人工 / 自动缓存 / 批量导入 / 插件同步）检索编辑、JSON/CSV 导入导出、一键去重与强制重答。
  - **调用日志与设置（Logs & Settings）**：按通道与状态过滤日志、细粒度配置路由策略、共识参数、SymPy 沙箱、联网引擎与自定义提示词。

- **安全与隐私设计**
  - **密钥加密存储**：所有 API Key 与联网检索密钥均使用本地随机 32 字节主密钥（`<DATA_DIR>/.secret`）经 **AES-256-GCM** 加密落盘，API 响应始终脱敏为 `sk-****xxxx`。
  - **可选访问鉴权**：支持配置 `X-OCS-Token` / `Authorization: Bearer` / `?token=` 本地访问令牌（常量时间比对）。
  - **Python AST 白名单沙箱**：代码执行前通过 Python AST 静态校验，强制拦截非数学模块导入（`os`/`sys`/`subprocess`/`socket` 等）、危险内置函数（`open`/`eval`/`exec`）与双下划线属性逃逸，并严格限制执行超时。
  - **SSRF 防护图片抓取**：仅允许公网 HTTP(S) 图片拉取（4s 超时、5MB 上限、重定向二次校验），硬拦截回环/私网/链路本地/云元数据 IPv4 & IPv6 及内网域名，同时安全兼容桌面 TUN 代理 Fake-IP（`198.18.0.0/15`）下的公网域名解析。

---

## 环境要求

- **Node.js** `>= 24.0.0`（依赖内置 `node:sqlite`，无需 C++ 编译环境）
- **pnpm** `>= 10.0.0`
- **Python 3.10+**（可选，用于启用本地 SymPy 数学计算沙箱；建议安装 `sympy`、`numpy`、`scipy`）

```bash
# 可选：安装 SymPy 数学沙箱依赖
pip install sympy numpy scipy
```

---

## 快速启动

### 方式一：一键脚本（Windows 推荐）

```powershell
# 克隆仓库
git clone https://github.com/YaNg7270/ocs-answer.git
cd ocs-answer

# 生产单进程启动（自动安装依赖、构建并在 http://127.0.0.1:3721 同时提供 API 与 Web 工作台）
.\start.ps1

# 或指定端口 / 开发热重载模式
.\start.ps1 -Port 3721
.\start.ps1 -Dev
```

也可直接双击仓库根目录的 `start.bat`。

### 方式二：通用命令行（Windows / macOS / Linux）

```bash
git clone https://github.com/YaNg7270/ocs-answer.git
cd ocs-answer
pnpm install
pnpm build
pnpm start
```

启动后在浏览器访问工作台：`http://127.0.0.1:3721`

---

## 接入指南

### 1. 三步接入 OCS 桌面版

1. 打开 `http://127.0.0.1:3721` → **「API 接入源」**，选择预设添加至少一个大模型 API（如 DeepSeek、通义千问、硅基流动或 Ollama）或 HTTP 题库，点击 **「测试」** 确认连通。
2. 进入 **「OCS 接入配置」**，确认参数后点击 **「一键复制 OCS 配置」**。
3. 打开 OCS 桌面版 → `OCS 脚本配置` → `题库配置填写/修改区` → 确认 `解析器: 默认` → 粘贴 JSON 并保存，即可零警告接入并开始答题。

### 2. 接入 TikuAdapter 兼容客户端 / 脚本

- 兼容搜索端点：`POST http://127.0.0.1:3721/api/tiku-adapter/search`（启用访问令牌时可附加 `?token=<your-token>` 或 `X-OCS-Token` 请求头）。
- 请求体：`{ "question": "...", "options": ["..."], "type": 0 }`（`type`: `0` 单选 / `1` 多选 / `2` 填空 / `3` 判断；可选 `cacheOnly: true` 仅查本地库）。
- 若客户端默认请求超时较短（如 `5s`），本地题库命中可在 `<5ms` 内返回；如需等待完整的 SymPy + 多模型交叉验证，建议将客户端超时调至 `20~35s`。
- 如需在本地基于自己的兼容 `.user.js` 模板生成三层混合脚本，可在 `.env` 中配置 `HYBRID_SOURCE_USERSCRIPT=<本地源脚本路径>`，随后在工作台下载或运行 `pnpm build:userscript`。

---

## 环境变量（`.env.example`）

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | 服务监听地址 |
| `PORT` | `3721` | 服务监听端口 |
| `DATA_DIR` | `./data` | SQLite 数据库 (`ocs-answer.db`) 与加密主密钥 (`.secret`) 存储目录 |
| `SECRET_KEY` | 自动生成 | 可选：覆盖本地 AES-256-GCM 32 字节加密主密钥 |
| `HYBRID_SOURCE_USERSCRIPT` | 空 | 可选：本地兼容 TikuAdapter 源 `.user.js` 模板路径 |
| `LOG_LEVEL` | `info` | 日志级别（`debug` / `info` / `warn` / `error`） |

---

## 目录结构

```text
packages/
  shared/     # @ocs-answer/shared — Zod Schema、TypeScript 契约类型、OCS 配置生成/校验、11 组厂商预设
  server/     # @ocs-answer/server — Hono 服务端、node:sqlite 存储、AES-GCM 密钥库、四层求解引擎、SymPy 沙箱、TikuAdapter 路由、SSE 遥测
  web/        # @ocs-answer/web    — React 19 + Vite + Tailwind 本地工作台（6 大核心视图）
docs/
  api-contract.md   # 完整 REST / OCS / TikuAdapter / SSE 接口契约
  ocs-spec.md       # OCS 4.x / 5.x AnswererWrapper 协议规范梳理
  design-system.md  # Studio 工作台设计规范
scripts/
  dev.mjs                        # 前后端并发开发启动脚本
  generate-hybrid-userscript.mjs # 可选本地混合脚本构建工具（读取 HYBRID_SOURCE_USERSCRIPT）
tests/
  e2e/        # 端到端协议与浏览器验证脚本
```

## 开发与测试命令

```bash
# 同时启动前后端热重载开发服务
pnpm dev

# 全工作区 TypeScript 严格类型检查
pnpm typecheck

# 运行服务端单元与集成测试（Vitest，含 SymPy 沙箱、跨家族共识、Singleflight、TikuAdapter 回归测试）
pnpm --filter @ocs-answer/server test

# 构建全部工作区包（shared -> server & web）
pnpm build
```

---

## 免责声明与开源协议

本项目仅用于个人学习辅助、本地多模型编排架构研究与开源工程技术探索。使用第三方大模型 API、外部题库或自动化工具时，请自觉遵守相关平台的服务条款与所在学校的学术规范，因不当使用产生的后果由使用者自行承担。

本仓库以 [MIT License](https://opensource.org/licenses/MIT) 理念开源，不含任何内置第三方商业题库代码、私有密钥或个人题库数据。
