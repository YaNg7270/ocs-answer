import type { ProviderPreset } from './types.js';

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    kind: 'openai-compatible',
    description: '高性价比中文答题主力，支持 DeepSeek-V3 / DeepSeek-Chat，响应快且成本极低',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    suggestedModels: ['deepseek-chat', 'deepseek-reasoner'],
    requiresApiKey: true,
    docsUrl: 'https://platform.deepseek.com/'
  },
  {
    id: 'siliconflow',
    name: '硅基流动 SiliconFlow',
    kind: 'openai-compatible',
    description: '国内高速聚合推理平台，直连 Qwen / DeepSeek 等开源模型，无需代理',
    baseUrl: 'https://api.siliconflow.cn/v1',
    defaultModel: 'Qwen/Qwen2.5-72B-Instruct',
    suggestedModels: [
      'Qwen/Qwen2.5-72B-Instruct',
      'deepseek-ai/DeepSeek-V3',
      'Qwen/Qwen2.5-7B-Instruct'
    ],
    requiresApiKey: true,
    docsUrl: 'https://cloud.siliconflow.cn/'
  },
  {
    id: 'qwen',
    name: '通义千问 DashScope',
    kind: 'openai-compatible',
    description: '阿里云百炼 OpenAI 兼容接口，中文学术与通识题库准确率优秀',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-plus',
    suggestedModels: ['qwen-plus', 'qwen-turbo', 'qwen-max'],
    requiresApiKey: true,
    docsUrl: 'https://bailian.console.aliyun.com/'
  },
  {
    id: 'openai',
    name: 'OpenAI',
    kind: 'openai-compatible',
    description: 'OpenAI 官方或兼容中转接口，支持 GPT-4o / GPT-4o-mini',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    suggestedModels: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini'],
    requiresApiKey: true,
    docsUrl: 'https://platform.openai.com/'
  },
  {
    id: 'anthropic',
    name: 'Anthropic Claude',
    kind: 'anthropic',
    description: 'Claude Messages API，长题干推理与严谨多选题表现优异',
    baseUrl: 'https://api.anthropic.com',
    defaultModel: 'claude-3-5-haiku-latest',
    suggestedModels: ['claude-3-5-haiku-latest', 'claude-sonnet-4-20250514'],
    requiresApiKey: true,
    docsUrl: 'https://console.anthropic.com/'
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    kind: 'gemini',
    description: 'Google Gemini REST API，支持 Gemini 2.5 Flash 高速低延迟作答',
    baseUrl: 'https://generativelanguage.googleapis.com',
    defaultModel: 'gemini-2.5-flash',
    suggestedModels: ['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-2.5-pro'],
    requiresApiKey: true,
    docsUrl: 'https://aistudio.google.com/'
  },
  {
    id: 'moonshot',
    name: 'Moonshot Kimi',
    kind: 'openai-compatible',
    description: '月之暗面 Kimi OpenAI 兼容接口，中文理解稳定',
    baseUrl: 'https://api.moonshot.cn/v1',
    defaultModel: 'moonshot-v1-8k',
    suggestedModels: ['moonshot-v1-8k', 'kimi-k2-0711-preview'],
    requiresApiKey: true,
    docsUrl: 'https://platform.moonshot.cn/'
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    kind: 'openai-compatible',
    description: '一站式多模型路由网关，单一 Key 调用各家顶尖模型',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'openai/gpt-4o-mini',
    suggestedModels: [
      'openai/gpt-4o-mini',
      'deepseek/deepseek-chat',
      'google/gemini-2.5-flash'
    ],
    requiresApiKey: true,
    docsUrl: 'https://openrouter.ai/'
  },
  {
    id: 'ollama',
    name: 'Ollama 本地模型',
    kind: 'openai-compatible',
    description: '零费用纯离线本地推理（默认端口 11434），无需 API Key',
    baseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'qwen2.5:7b',
    suggestedModels: ['qwen2.5:7b', 'qwen2.5:14b', 'deepseek-r1:8b'],
    requiresApiKey: false,
    docsUrl: 'https://ollama.com/',
    extra: { jsonMode: false }
  },
  {
    id: 'tiku-adapter',
    name: 'TikuAdapter 协议题库',
    kind: 'http-bank',
    description: '对接 TikuAdapter 开放协议或万能脚本兼容 JSON 题库服务，支持 optionsJson / typeCode 模板与多路径答案提取',
    baseUrl: 'http://127.0.0.1:8060/adapter-service/search',
    defaultModel: '',
    suggestedModels: [],
    requiresApiKey: false,
    docsUrl: 'https://github.com/DokiDoki1103/tikuAdapter',
    extra: {
      method: 'POST',
      contentType: 'json',
      bodyTemplate: '{\n  "question": "{{question}}",\n  "options": {{optionsJson}},\n  "type": {{typeCode}}\n}',
      answerPath: 'answer.bestAnswer,answer.allAnswer[0]',
      questionPath: 'question',
      successCheckPath: '',
      successCheckValue: ''
    }
  },
  {
    id: 'http-bank',
    name: '第三方 HTTP 题库',
    kind: 'http-bank',
    description: '串联言溪、网课小报等外部 HTTP 题库接口，支持自定义模板与 JSON 路径提取',
    baseUrl: 'https://example.com/api/query?title={{title}}&type={{type}}&options={{options}}',
    defaultModel: '',
    suggestedModels: [],
    requiresApiKey: false,
    docsUrl: 'https://docs.ocsjs.com/docs/work',
    extra: {
      method: 'GET',
      contentType: 'json',
      bodyTemplate: '',
      answerPath: 'data.answer,answer,data',
      questionPath: 'data.question',
      successCheckPath: '',
      successCheckValue: ''
    }
  }
];
