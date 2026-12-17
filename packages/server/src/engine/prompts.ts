import type {
  ConsensusVote,
  MathSandboxTrace,
  ParsedOption,
  QuestionType,
  WebSearchResultItem
} from '@ocs-answer/shared';
import type { ParsedImage } from './sanitizer.js';

export const DEFAULT_PROMPTS: Record<QuestionType, string> = {
  single:
    '这是一道单选题。请先在 reasoning 中独立核对核心知识点、数值/比例阈值、边界条件与否定词（严禁盲从题干暗示），逐项排除干扰项后再从给出的选项中选出唯一正确的选项原文（不要包含 A./B. 等前缀字母），作为 answers 数组中唯一的字符串元素。',
  multiple:
    '这是一道多选题。请先在 reasoning 中逐项核实每个选项的准确度、定量阈值与限定词，确认无遗漏、无多选后，将所有正确选项原文（不要包含 A./B. 等前缀字母）按选项顺序放入 answers 字符串数组中。',
  judgement:
    '这是一道判断题。请先在 reasoning 中独立核实题干中的事实、数值比例/阈值（如 2/3 与 4/5、大于与不大于）、绝对化限定词与否定表达，严禁顺从题干表述产生肯定偏差；若命题存在任何事实或数值错误均应判为错误。若提供了选项，返回对应正确选项原文；若未提供选项，则 answers 返回 ["正确"] 或 ["错误"]。',
  completion:
    '这是一道填空题。请先在 reasoning 中简要核对专业术语、公式或标准数值，再给出每个空最简洁、标准的答案，按空格先后顺序放入 answers 字符串数组中，不要添加多余解释文字。',
  unknown:
    '请先在 reasoning 中简要核对核心知识点与边界条件，再给出该题最准确、简洁的标准答案；若给出了选项，请优先返回正确选项原文（不含前缀字母），放入 answers 数组中。'
};

export const QUESTION_TYPE_LABELS: Record<QuestionType, string> = {
  single: '单选题',
  multiple: '多选题',
  judgement: '判断题',
  completion: '填空题',
  unknown: '未知题型'
};

export function formatSearchContextBlock(results: WebSearchResultItem[]): string {
  if (!results || results.length === 0) return '';
  const lines: string[] = [
    '[联网检索参考资料]',
    '以下为实时联网检索到的参考片段，请优先对照教材定义、行业标准与数值规范核实题干正误；若检索结果包含无关或噪声信息请自行甄别，切勿盲从：'
  ];
  results.forEach((item, idx) => {
    const domain = item.source || 'web';
    const snippet = item.snippet.replace(/\s+/g, ' ').trim().slice(0, 320);
    lines.push(`${idx + 1}. 【${item.title}】(${domain}): ${snippet}`);
  });
  return lines.join('\n');
}

export function formatMathSandboxContextBlock(mathTrace?: MathSandboxTrace | null): string {
  if (!mathTrace || !mathTrace.triggered || !mathTrace.needCode || !mathTrace.result) {
    return '';
  }
  const lines: string[] = [
    '[本地 Python/SymPy 精确计算结果]',
    '以下为本地 Python + SymPy 符号计算沙箱已运行验证的精确计算结果，请直接对照此结果匹配正确选项（若代码建模明显有误可指出，否则请优先采信精确计算值，避免心算误差）：'
  ];
  if (mathTrace.code) {
    lines.push(`执行代码：\n${mathTrace.code}`);
  }
  lines.push(`精确结果 (RESULT)：${mathTrace.result}`);
  if (mathTrace.latexResult && mathTrace.latexResult !== mathTrace.result) {
    lines.push(`LaTeX 形式：${mathTrace.latexResult}`);
  }
  if (mathTrace.stdout && mathTrace.stdout !== mathTrace.result) {
    lines.push(`标准输出：${mathTrace.stdout.slice(0, 400)}`);
  }
  return lines.join('\n');
}

export function buildPrompts(input: {
  cleanQuestion: string;
  questionType: QuestionType;
  options: ParsedOption[];
  customPrompts: Record<QuestionType, string>;
  images?: ParsedImage[];
  suggestionTitle?: string;
  suggestionOptions?: ParsedOption[];
  searchResults?: WebSearchResultItem[];
  mathTrace?: MathSandboxTrace | null;
}): { systemPrompt: string; userPrompt: string } {
  const typeRule = input.customPrompts[input.questionType] || DEFAULT_PROMPTS[input.questionType];
  const hasImages = Boolean(input.images && input.images.length > 0);
  const promptQuestion =
    hasImages && input.suggestionTitle ? input.suggestionTitle : input.cleanQuestion;
  const promptOptions =
    hasImages && input.suggestionOptions && input.suggestionOptions.length > 0
      ? input.suggestionOptions
      : input.options;
  const optionsHaveImageMarkers = promptOptions.some((o) => /\[图片\d+\]/.test(o.text));

  const systemLines = [
    '你是一个严谨的中文学术与课程题库答题引擎，为 OCS 自动答题系统提供高准确率标准化答案。',
    typeRule
  ];

  if (hasImages) {
    systemLines.push(
      `本题附带 ${input.images!.length} 张图片/公式，按上传顺序严格对应题干与选项中的 [图片1] 到 [图片${input.images!.length}]。请仔细识别图片中的文字、数学公式与图表后再作答。`
    );
  }
  if (optionsHaveImageMarkers) {
    systemLines.push(
      '【图片选项强约束】选项包含 [图片N] 占位符时，answers 中必须直接返回对应的 [图片N] 占位符（例如 ["[图片3]"]），严禁返回你自己识别出的图片文字！'
    );
  }

  systemLines.push(
    '必须只输出合法 JSON 对象，且必须先输出 reasoning 再输出 answers（先推理核验，后给结论），禁止输出 JSON 以外的额外说明：',
    '{"reasoning":"简要核对核心知识点、公式/数值阈值或排除依据（30~100字）","answers":["答案1"],"confidence":0.95,"explanation":"不超过40字结论摘要"}',
    '如果你完全无法确定答案，请将 answers 设为空数组 [] 且 confidence 设为 0。'
  );

  const lines: string[] = [
    `题型：${QUESTION_TYPE_LABELS[input.questionType]} (${input.questionType})`,
    `题目：${promptQuestion}`
  ];

  if (promptOptions.length > 0) {
    lines.push('选项：');
    for (const opt of promptOptions) {
      lines.push(`${opt.label}. ${opt.text}`);
    }
  }

  const mathBlock = formatMathSandboxContextBlock(input.mathTrace);
  if (mathBlock) {
    lines.push('', mathBlock);
  }

  if (input.searchResults && input.searchResults.length > 0) {
    lines.push('', formatSearchContextBlock(input.searchResults));
  }

  return {
    systemPrompt: systemLines.join('\n'),
    userPrompt: lines.join('\n')
  };
}

export function buildConsensusJudgePrompts(input: {
  cleanQuestion: string;
  questionType: QuestionType;
  options: ParsedOption[];
  votes: ConsensusVote[];
  searchResults?: WebSearchResultItem[];
  mathTrace?: MathSandboxTrace | null;
}): { systemPrompt: string; userPrompt: string } {
  const systemPrompt = [
    '你是多模型交叉验题仲裁专家（Judge Arbiter）。多个 AI 模型对同一道学术/课程题目给出了存在分歧的答案。',
    '请你独立、审慎地核验题目核心事实、定量数值/比例阈值、边界条件、否定词，并优先参考本地 Python/SymPy 精确计算结果（如有）、联网检索资料（如有）以及各候选模型的推理依据，指出错误模型的漏洞并裁定唯一正确答案。',
    '若提供了选项，answers 必须返回精确选项原文（不含 A./B. 前缀）；若选项为 [图片N] 占位符则直接返回 [图片N]；判断题返回 ["正确"] 或 ["错误"]（或对应选项原文）。',
    '必须只输出合法 JSON 对象（先 reasoning 后 answers）：',
    '{"reasoning":"逐一对比分歧点并给出权威核验依据（40~120字）","answers":["最终裁定答案"],"confidence":0.95,"explanation":"不超过40字裁定摘要"}'
  ].join('\n');

  const lines: string[] = [
    `题型：${QUESTION_TYPE_LABELS[input.questionType]} (${input.questionType})`,
    `题目：${input.cleanQuestion}`
  ];

  if (input.options.length > 0) {
    lines.push('选项：');
    for (const opt of input.options) {
      lines.push(`${opt.label}. ${opt.text}`);
    }
  }

  const mathBlock = formatMathSandboxContextBlock(input.mathTrace);
  if (mathBlock) {
    lines.push('', mathBlock);
  }

  lines.push('', '[候选模型作答与推理分歧]');
  input.votes.forEach((v, idx) => {
    const modelLabel = v.modelUsed ? `${v.providerName} (${v.modelUsed})` : v.providerName;
    const reasonText = v.reasoning || v.explanation || '未提供推理说明';
    lines.push(
      `模型 ${idx + 1} [${modelLabel}] -> 答案：${v.answer}（置信度 ${v.confidence}）\n  推理依据：${reasonText}`
    );
  });

  if (input.searchResults && input.searchResults.length > 0) {
    lines.push('', formatSearchContextBlock(input.searchResults));
  }

  return {
    systemPrompt,
    userPrompt: lines.join('\n')
  };
}

export function buildTruncationRescuePrompts(input: {
  questionText: string;
  questionType: QuestionType;
  options: ParsedOption[];
  partialDerivation: string;
}): { systemPrompt: string; userPrompt: string } {
  const systemPrompt = [
    '你是答案收束提取助手。上一个思考模型在输出长度上限前被截断，未能输出最终 JSON。',
    '请根据题目、选项和该模型已完成的推导过程，直接补全并输出最终严格 JSON 答案（不要重复长推导，最多 150 tokens）：',
    '{"reasoning":"一句话总结推导结论","answers":["精确选项原文"],"confidence":0.88,"explanation":"不超过30字结论"}'
  ].join('\n');

  const lines: string[] = [
    `题型：${QUESTION_TYPE_LABELS[input.questionType]}`,
    `题目：${input.questionText}`
  ];
  if (input.options.length > 0) {
    lines.push('选项：', ...input.options.map((o) => `${o.label}. ${o.text}`));
  }
  lines.push('', '[被截断的模型推导内容]', input.partialDerivation.slice(0, 2400));

  return { systemPrompt, userPrompt: lines.join('\n') };
}
