import type {
  MathSandboxTrace,
  ParsedOption,
  QuestionType,
  VisionTranscriptionTrace
} from '@ocs-answer/shared';
import type { ProviderInternalRecord } from '../db/repositories/provider-repo.js';
import { getProviderAdapter } from '../providers/registry.js';
import { parseLlmJsonObject } from './json-repair.js';
import { runSandboxedPython, sanitizePythonSnippet } from './python-runner.js';

const LATEX_OR_MATH_SYMBOL_RE =
  /\\(?:frac|int|lim|sum|prod|sqrt|begin|det|matrix|pmatrix|bmatrix|vmatrix|alpha|beta|gamma|lambda|theta|sigma|omega|infty|partial|cdot|times|leq|geq|neq|approx)|[∫∑∏√∞≠≤≥∂∇×÷²³]|(?:\b[a-zA-Z]\^\d|\b[a-zA-Z]\^\{)/;

const MATH_KEYWORD_RE =
  /(行列式|矩阵|特征值|特征向量|线性相关|线性无关|伴随矩阵|逆矩阵|齐次线性方程组|非齐次线性方程组|方程组|微分|积分|导数|偏导|极限|级数|概率|方差|期望|正态分布|二项分布|泊松分布|系数|多项式|化简|求值|计算|余数|最大公约|最小公倍|排列|组合|向量|内积|范数|拉普拉斯|傅里叶|泰勒|收敛|发散|微分方程|二次型|正定|对角化|满秩|秩为|初等变换|克莱姆|克拉默|余子式|代数余子式|解为|等于多少)/;

export function shouldTriggerMathSandbox(input: {
  questionText: string;
  options: ParsedOption[];
  visionTrace?: VisionTranscriptionTrace | null;
  forceMathSandbox?: boolean;
}): boolean {
  if (input.forceMathSandbox) return true;
  if (input.visionTrace?.isMathOrCalculation) return true;

  const combined = [input.questionText, ...input.options.map((o) => o.text)].join('\n');
  if (LATEX_OR_MATH_SYMBOL_RE.test(combined)) return true;
  if (MATH_KEYWORD_RE.test(combined)) return true;
  return false;
}

const GENERIC_PYTHON_MATH_CODE_RE =
  /\b(?:sympy|import\s+math|import\s+numpy|Matrix|symbols|solve|diff|integrate|limit|simplify|factor|expand|det|rank|RESULT\s*=|print\s*\()/;

export function extractMathJson(
  rawText: string
): { needCode: boolean; code: string; reasoning: string } | null {
  const obj = parseLlmJsonObject(rawText);
  if (obj) {
    const rawCode = typeof obj.code === 'string' ? obj.code : '';
    const code = sanitizePythonSnippet(rawCode);
    const needCode = Boolean(obj.needCode ?? obj.need_code ?? code.length > 0);
    const reasoning = typeof obj.reasoning === 'string' ? obj.reasoning.trim() : '';
    return { needCode, code, reasoning };
  }

  // Fallback 1: extract ```python ... ``` or ```py ... ``` code fence directly when model ignores JSON
  const cleaned = rawText.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const pyFence = cleaned.match(/```(?:python|py)\s*\r?\n?([\s\S]*?)```/i);
  if (pyFence?.[1]?.trim()) {
    return { needCode: true, code: sanitizePythonSnippet(pyFence[1]), reasoning: '' };
  }

  // Fallback 2: generic fenced code block ``` ... ``` containing Python/SymPy math indicators
  for (const match of cleaned.matchAll(/```[a-z0-9_-]*\s*\r?\n?([\s\S]*?)```/gi)) {
    const body = match[1]?.trim() ?? '';
    if (body && GENERIC_PYTHON_MATH_CODE_RE.test(body)) {
      return { needCode: true, code: sanitizePythonSnippet(body), reasoning: '' };
    }
  }

  return null;
}

function buildCodeGenSystemPrompt(): string {
  return [
    '你是 SymPy/Python 符号数学求解代码生成器。',
    '判断该题是否适合通过编写简短 Python 代码（sympy / numpy / scipy / math / fractions）精确计算或验证（如行列式、矩阵、特征值、多项式系数、积分、导数、极限、方程求解、数值/概率计算、代数化简）。',
    '- 若纯概念/文字判断且无需任何代数或数值计算，输出：{"needCode":false,"code":"","reasoning":"纯概念题无需代码计算"}',
    '- 若需要计算，编写 5~25 行纯净 Python 代码，将最终精确结果赋值给变量 RESULT（例如 RESULT = sp.simplify(...) 或 RESULT = ...）。',
    '- 安全限制：仅允许导入 sympy / math / cmath / fractions / decimal / itertools / functools / statistics / numpy / scipy；严禁使用 os/sys/open/exec/eval 或任何双下划线属性。',
    '- 对带符号参数 n 的题目（如 n 阶行列式），可以代入具体小值（如 n=3, 4, 5）计算列表并与各选项公式比对，将比对结果（如匹配选项列表与数值）赋给 RESULT！',
    '只输出严格 JSON：{"needCode":true,"code":"import sympy as sp\\n...\\nRESULT = ...","reasoning":"简短求解思路"}'
  ].join('\n');
}

export async function runMathSandbox(input: {
  questionText: string;
  questionType: QuestionType;
  options: ParsedOption[];
  provider: ProviderInternalRecord;
  pythonPath: string;
  timeoutMs: number;
  llmTimeoutMs: number;
}): Promise<MathSandboxTrace> {
  const startedAt = Date.now();
  const adapter = getProviderAdapter(input.provider.kind);

  const optionLines =
    input.options.length > 0
      ? `\n选项：\n${input.options.map((o) => `${o.label}. ${o.text}`).join('\n')}`
      : '';
  const baseUserPrompt = `题型：${input.questionType}\n题目：${input.questionText}${optionLines}`;

  const callCodeGen = async (userPrompt: string): Promise<{ needCode: boolean; code: string; reasoning: string }> => {
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(new Error(`数学代码生成超时 (${input.llmTimeoutMs}ms)`)),
      input.llmTimeoutMs
    );
    try {
      const raw = await adapter.query(
        {
          rawQuestion: input.questionText,
          cleanQuestion: input.questionText,
          normalizedQuestion: input.questionText,
          questionType: input.questionType,
          options: input.options,
          images: [],
          suggestionTitle: '',
          suggestionOptions: [],
          systemPrompt: buildCodeGenSystemPrompt(),
          userPrompt
        },
        {
          ...input.provider,
          temperature: 0,
          reasoningEffort: 'low',
          maxTokens: Math.max(1024, Math.min(input.provider.maxTokens || 2048, 2048))
        },
        controller.signal
      );
      const parsed = extractMathJson(raw.rawText);
      if (!parsed) {
        throw new Error('未能从模型响应中解析 Python 求解代码 JSON');
      }
      return parsed;
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    const gen = await callCodeGen(baseUserPrompt);
    if (!gen.needCode || !gen.code) {
      return {
        triggered: true,
        needCode: false,
        providerName: input.provider.name,
        latencyMs: Date.now() - startedAt
      };
    }

    let code = gen.code;
    let execRes = await runSandboxedPython(code, {
      pythonPath: input.pythonPath,
      timeoutMs: input.timeoutMs
    });
    let retried = false;

    // Allow at most 1 fast self-repair retry on syntax/runtime error
    if (!execRes.ok && execRes.error) {
      retried = true;
      try {
        const repairPrompt = [
          baseUserPrompt,
          '',
          '你刚才生成的 Python 代码执行报错，请修复并重新输出严格 JSON：',
          `原代码：\n${code}`,
          `报错信息：${execRes.error}`
        ].join('\n');
        const repaired = await callCodeGen(repairPrompt);
        if (repaired.needCode && repaired.code) {
          code = repaired.code;
          execRes = await runSandboxedPython(code, {
            pythonPath: input.pythonPath,
            timeoutMs: input.timeoutMs
          });
        }
      } catch {
        // Keep original error cleanly
      }
    }

    return {
      triggered: true,
      needCode: true,
      providerName: input.provider.name,
      code,
      result: execRes.ok ? execRes.result : undefined,
      latexResult: execRes.ok ? execRes.latexResult : undefined,
      stdout: execRes.stdout || undefined,
      retried,
      latencyMs: Date.now() - startedAt,
      error: execRes.ok ? undefined : execRes.error
    };
  } catch (err) {
    return {
      triggered: true,
      needCode: false,
      providerName: input.provider.name,
      latencyMs: Date.now() - startedAt,
      error: err instanceof Error ? err.message : String(err)
    };
  }
}
