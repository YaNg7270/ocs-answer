import type {
  ParsedOption,
  QuestionType,
  VisionOptionMapping,
  VisionTranscriptionTrace
} from '@ocs-answer/shared';
import type { ProviderInternalRecord } from '../db/repositories/provider-repo.js';
import { getProviderAdapter } from '../providers/registry.js';
import { parseLlmJsonObject } from './json-repair.js';
import { shouldTriggerMathSandbox } from './math-sandbox.js';
import {
  extractMathOperatorSignature,
  normalizeMathComparable,
  type ParsedImage
} from './sanitizer.js';
import { computeQuestionSimilarity } from './similarity.js';

/**
 * Extracts meaningful non-URL, non-image-placeholder text to determine whether a question
 * is pure-image (or lacks searchable text keywords).
 */
export function extractMeaningfulStemText(raw: string): string {
  return raw
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/\[图片\d+\]/g, ' ')
    .replace(/^\s*(?:【[^】]{1,12}】|\[[^\]]{1,12}\]|\([^)]{1,12}\)|（[^）]{1,12}）)\s*/g, '')
    .replace(/^\s*\d{1,4}\s*[.、．)）]\s*/, '')
    .replace(/[\s\u3000，。！？、；：“”‘’（）()【】\[\]{}<>《》"'.,!?;:`~·\-_—–…]+/g, '')
    .trim();
}

export function isPureImageQuestion(cleanQuestion: string, suggestionTitle: string): boolean {
  const best = suggestionTitle || cleanQuestion;
  return extractMeaningfulStemText(best).length < 4;
}

export function selectVisionProviders(
  llmProviders: ProviderInternalRecord[],
  preferredProviderId: string
): ProviderInternalRecord[] {
  const visionCapable = llmProviders.filter((p) => p.supportsVision);
  if (visionCapable.length === 0) return [];
  if (preferredProviderId) {
    const exact = visionCapable.find((p) => p.id === preferredProviderId);
    if (exact) {
      return [exact, ...visionCapable.filter((p) => p.id !== exact.id)];
    }
  }
  return visionCapable;
}

export function selectVisionProvider(
  llmProviders: ProviderInternalRecord[],
  preferredProviderId: string
): ProviderInternalRecord | null {
  return selectVisionProviders(llmProviders, preferredProviderId)[0] ?? null;
}

/**
 * Detects vision model responses that solved the question instead of faithfully
 * transcribing the stem & options (e.g. "答案：**B. 1**", "**解析：**", "故选B").
 */
const OCR_SOLUTION_LEAK_RE =
  /(?:^|[\n\s])(?:\*{0,2}|#{1,4}\s*)(?:最终|正确)?答案\s*[:：]|(?:\*\*\s*(?:最终|正确)?答案)|(?:^|\n)(?:\*{0,2}|#{1,4}\s*)(?:解析|解答|理由|解题思路|思路分析)\s*[:：]|(?:所以|因此|故|综上)\s*(?:应?选(?:择)?|选)\s*[A-H\d（(]/i;

const OCR_DERIVATION_OPENING_RE = /^(?:由行变换|由题意|因为|解\s*[:：]|证明\s*[:：])/;

export function looksLikeOcrSolutionLeak(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (OCR_SOLUTION_LEAK_RE.test(trimmed)) return true;
  if (OCR_DERIVATION_OPENING_RE.test(trimmed) && /(?:可得|因此|所以|故|答案|选\s*[A-H])/.test(trimmed)) {
    return true;
  }
  return false;
}

/**
 * Resilient Markdown/prose OCR fallback parser when a vision model (e.g. KIMI) ignores
 * response_format: json_object and outputs Markdown text with stem + A./B./C./D. lines.
 * Rejects solved/leaked answers so racing vision providers (e.g. StepFun 5) win cleanly.
 */
export function parseMarkdownVisionFallback(
  rawText: string,
  inputOptions: ParsedOption[]
): { stemText: string; optionMap: VisionOptionMapping[]; isMathOrCalculation: boolean } | null {
  const cleaned = rawText
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/```[a-z]*\n?([\s\S]*?)```/gi, '$1')
    .trim();
  if (!cleaned) return null;

  // Guard: don't misinterpret an unrelated answering JSON (e.g. {"answers":["北京"]}) as OCR prose
  if (cleaned.startsWith('{') && /"answers"\s*:/.test(cleaned) && !/"stemText"\s*:/.test(cleaned)) {
    return null;
  }

  // Guard: reject outputs that solved the problem instead of transcribing it
  if (looksLikeOcrSolutionLeak(cleaned)) {
    return null;
  }

  const lines = cleaned
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const optionLineRe = /^(?:[-*]\s*)?(?:\*\*)?(?:选项\s*)?\(?([A-H])\)?\s*[.、．:：)）]\s*(.+)$/;
  const stemLines: string[] = [];
  const extractedOpts = new Map<string, string>();
  let inOptions = false;

  for (const line of lines) {
    // Skip boilerplate section headings like "**选项：**" or "### 选项"
    if (/^(?:#{1,4}\s*)?(?:\*\*)?(?:选项|选项列表|选项转录)(?:[:：])?(?:\*\*)?$/.test(line)) {
      inOptions = true;
      continue;
    }
    const optMatch = line.match(optionLineRe);
    if (optMatch?.[1] && optMatch[2]) {
      inOptions = true;
      const lbl = optMatch[1].toUpperCase();
      const val = optMatch[2]
        .replace(/^\*\*|\*\*$/g, '')
        .replace(/^\[图片\d+\]\s*(?:->|→|:|：|-)\s*/, '')
        .trim();
      if (val && !looksLikeOcrSolutionLeak(val)) {
        extractedOpts.set(lbl, val);
      }
      continue;
    }

    if (!inOptions) {
      const strippedStemLine = line
        .replace(
          /^(?:#{1,4}\s*)?(?:\*\*)?(?:题干|题目|题干转录|题目内容)(?:\s*[:：]\s*|\*\*\s+|\s+)(?:\*\*)?/i,
          ''
        )
        .replace(/^\*\*(?:题干|题目|题干转录|题目内容)\*\*$/i, '')
        .trim();
      if (strippedStemLine && !/^[\-*_]{3,}$/.test(strippedStemLine)) {
        stemLines.push(strippedStemLine);
      }
    }
  }

  const stemText = stemLines.join('\n').trim();
  if (!stemText && extractedOpts.size === 0) {
    return null;
  }

  if (looksLikeOcrSolutionLeak(stemText)) {
    return null;
  }

  // Must actually contain meaningful transcribed content (not just "[图片1]" echoed back)
  if (extractMeaningfulStemText(stemText).length < 3 && extractedOpts.size === 0) {
    return null;
  }

  // When input had image placeholder options ([图片2..5]), require >= 2 distinct real option transcriptions
  const imageOptionCount = inputOptions.filter((o) => /^\[图片\d+\]$/.test(o.text.trim())).length;
  if (imageOptionCount >= 2) {
    const distinctValidOptions = new Set(
      [...extractedOpts.values()]
        .map((v) => v.trim())
        .filter((v) => v.length > 0 && !/^\[图片\d+\]$/.test(v) && !looksLikeOcrSolutionLeak(v))
    );
    if (distinctValidOptions.size < 2) {
      return null;
    }
  }

  const optionMap: VisionOptionMapping[] = [];
  if (inputOptions.length > 0) {
    for (const origOpt of inputOptions) {
      const lbl = origOpt.label.toUpperCase();
      const transcribedText = extractedOpts.get(lbl) || origOpt.text;
      optionMap.push({
        label: origOpt.label,
        originalToken: origOpt.text,
        transcribedText
      });
    }
  } else {
    for (const [lbl, val] of extractedOpts.entries()) {
      optionMap.push({ label: lbl, originalToken: val, transcribedText: val });
    }
  }

  const mappedAsOptions: ParsedOption[] = optionMap.map((m) => ({
    label: m.label,
    text: m.transcribedText,
    raw: `${m.label}. ${m.transcribedText}`
  }));

  const isMathOrCalculation = shouldTriggerMathSandbox({
    questionText: stemText,
    options: mappedAsOptions
  });

  return { stemText, optionMap, isMathOrCalculation };
}

function buildVisionTranscribePrompts(input: {
  questionHint: string;
  options: ParsedOption[];
  imageCount: number;
}): { systemPrompt: string; userPrompt: string } {
  const systemPrompt = [
    '你是高精度题目视觉转录器（OCR + 数学公式 LaTeX 转录）。',
    `用户附带了 ${input.imageCount} 张题目/选项图片，按顺序严格对应 [图片1] 到 [图片${input.imageCount}]。`,
    '你的唯一任务是**忠实转录**图片中的中文题干、数学符号、矩阵/行列式、上下标、分段函数和选项内容（数学公式使用清晰标准 LaTeX，JSON 字符串中反斜杠必须双写，例如 \\\\frac、\\\\begin{vmatrix}）。',
    '**不要求解题目，不要给出答案，只做精确转录！**',
    '判断该题是否涉及数学计算、公式推导、矩阵/行列式、方程、微积分、概率统计或数值计算，如实设置 isMathOrCalculation 为 true 或 false。',
    '必须只输出严格 JSON 对象：',
    '{"stemText":"完整转录后的题干（含精确 LaTeX 公式）","options":[{"label":"A","originalToken":"[图片2]","transcribedText":"该选项转录后的完整文字或公式"}],"isMathOrCalculation":true}'
  ].join('\n');

  const lines: string[] = [
    `题干占位提示：${input.questionHint || '[图片1]'}`
  ];
  if (input.options.length > 0) {
    lines.push('选项占位列表（请按相同 label 与 originalToken 逐一转录）：');
    for (const opt of input.options) {
      lines.push(`${opt.label}. ${opt.text}`);
    }
  }

  return { systemPrompt, userPrompt: lines.join('\n') };
}

export async function runVisionTranscription(input: {
  cleanQuestion: string;
  suggestionTitle: string;
  questionType: QuestionType;
  options: ParsedOption[];
  images: ParsedImage[];
  provider: ProviderInternalRecord;
  timeoutMs: number;
  parentSignal?: AbortSignal;
}): Promise<VisionTranscriptionTrace> {
  const startedAt = Date.now();
  const adapter = getProviderAdapter(input.provider.kind);
  const questionHint = input.suggestionTitle || input.cleanQuestion;
  const { systemPrompt, userPrompt } = buildVisionTranscribePrompts({
    questionHint,
    options: input.options,
    imageCount: input.images.length
  });

  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new Error(`视觉转录超时 (${input.timeoutMs}ms)`)),
    input.timeoutMs
  );
  const onParentAbort = () => controller.abort(input.parentSignal?.reason);
  input.parentSignal?.addEventListener('abort', onParentAbort, { once: true });

  try {
    const raw = await adapter.query(
      {
        rawQuestion: input.cleanQuestion,
        cleanQuestion: questionHint,
        normalizedQuestion: questionHint,
        questionType: input.questionType,
        options: input.options,
        images: input.images,
        suggestionTitle: input.suggestionTitle,
        suggestionOptions: input.options,
        systemPrompt,
        userPrompt
      },
      {
        ...input.provider,
        temperature: 0,
        maxTokens: Math.max(1024, Math.min(input.provider.maxTokens || 2048, 2048))
      },
      controller.signal
    );

    const parsed = parseLlmJsonObject(raw.rawText);
    if (!parsed) {
      // Resilient fallback when vision model outputs Markdown prose instead of JSON
      const mdFallback = parseMarkdownVisionFallback(raw.rawText, input.options);
      if (mdFallback) {
        return {
          triggered: true,
          providerId: input.provider.id,
          providerName: input.provider.name,
          modelUsed: raw.modelUsed,
          stemText: mdFallback.stemText,
          optionMap: mdFallback.optionMap,
          isMathOrCalculation: mdFallback.isMathOrCalculation,
          imageCount: input.images.length,
          latencyMs: Date.now() - startedAt
        };
      }

      return {
        triggered: true,
        providerId: input.provider.id,
        providerName: input.provider.name,
        modelUsed: raw.modelUsed,
        stemText: '',
        optionMap: [],
        isMathOrCalculation: false,
        imageCount: input.images.length,
        latencyMs: Date.now() - startedAt,
        error: '视觉模型未返回可解析的转录 JSON'
      };
    }

    const stemText = typeof parsed.stemText === 'string' ? parsed.stemText.trim() : '';
    const rawOptions = Array.isArray(parsed.options)
      ? (parsed.options as Array<Record<string, unknown>>)
      : [];
    const hasAnyTranscribedOption = rawOptions.some(
      (o) => typeof o?.transcribedText === 'string' && o.transcribedText.trim().length > 0
    );

    if ((!stemText && !hasAnyTranscribedOption) || looksLikeOcrSolutionLeak(stemText)) {
      return {
        triggered: true,
        providerId: input.provider.id,
        providerName: input.provider.name,
        modelUsed: raw.modelUsed,
        stemText: '',
        optionMap: [],
        isMathOrCalculation: false,
        imageCount: input.images.length,
        latencyMs: Date.now() - startedAt,
        error: looksLikeOcrSolutionLeak(stemText)
          ? '视觉转录疑似泄漏解题答案，已拒收'
          : '视觉转录内容为空'
      };
    }

    // Anchor originalToken deterministically from input.options so OCR never corrupts [图片N] tokens
    const optionMap: VisionOptionMapping[] = [];

    if (input.options.length > 0) {
      input.options.forEach((origOpt, idx) => {
        const matched =
          rawOptions.find(
            (o) =>
              typeof o?.label === 'string' &&
              o.label.trim().toUpperCase() === origOpt.label.toUpperCase()
          ) ?? rawOptions[idx];
        const transcribedText =
          matched && typeof matched.transcribedText === 'string' && matched.transcribedText.trim()
            ? matched.transcribedText.trim()
            : origOpt.text;
        optionMap.push({
          label: origOpt.label,
          originalToken: origOpt.text,
          transcribedText
        });
      });
    } else {
      for (let i = 0; i < rawOptions.length; i++) {
        const o = rawOptions[i]!;
        const label =
          typeof o.label === 'string' && o.label.trim()
            ? o.label.trim().toUpperCase()
            : 'ABCDEFGH'[i] ?? String(i + 1);
        const transcribedText =
          typeof o.transcribedText === 'string' ? o.transcribedText.trim() : '';
        const originalToken =
          typeof o.originalToken === 'string' && o.originalToken.trim()
            ? o.originalToken.trim()
            : transcribedText;
        if (transcribedText || originalToken) {
          optionMap.push({ label, originalToken, transcribedText: transcribedText || originalToken });
        }
      }
    }

    const mappedOpts: ParsedOption[] = optionMap.map((m) => ({
      label: m.label,
      text: m.transcribedText,
      raw: `${m.label}. ${m.transcribedText}`
    }));
    const isMathOrCalculation =
      Boolean(parsed.isMathOrCalculation) ||
      shouldTriggerMathSandbox({ questionText: stemText, options: mappedOpts });

    return {
      triggered: true,
      providerId: input.provider.id,
      providerName: input.provider.name,
      modelUsed: raw.modelUsed,
      stemText,
      optionMap,
      isMathOrCalculation,
      imageCount: input.images.length,
      latencyMs: Date.now() - startedAt
    };
  } catch (err) {
    return {
      triggered: true,
      providerId: input.provider.id,
      providerName: input.provider.name,
      stemText: '',
      optionMap: [],
      isMathOrCalculation: false,
      imageCount: input.images.length,
      latencyMs: Date.now() - startedAt,
      error: err instanceof Error ? err.message : String(err)
    };
  } finally {
    clearTimeout(timer);
    input.parentSignal?.removeEventListener('abort', onParentAbort);
  }
}

/**
 * Multi-vision orchestrator:
 * - When preferredProviderId is explicitly configured: tries preferred first, falls back to others on failure.
 * - When preferredProviderId is empty ('auto') and 2+ vision providers are enabled:
 *   races them in parallel and returns the FIRST valid parsed transcription, immediately aborting slower ones!
 */
export async function runVisionTranscriptionWithFallback(input: {
  cleanQuestion: string;
  suggestionTitle: string;
  questionType: QuestionType;
  options: ParsedOption[];
  images: ParsedImage[];
  providers: ProviderInternalRecord[];
  preferredProviderId: string;
  defaultTimeoutMs: number;
}): Promise<VisionTranscriptionTrace | null> {
  if (input.providers.length === 0) return null;

  const isSuccess = (t: VisionTranscriptionTrace): boolean =>
    !t.error && (Boolean(t.stemText) || t.optionMap.length > 0);

  // Explicit single preferred provider -> try sequentially with fallback
  if (input.preferredProviderId || input.providers.length === 1) {
    let lastTrace: VisionTranscriptionTrace | null = null;
    for (const provider of input.providers) {
      const timeoutMs = Math.min(provider.timeoutMs || input.defaultTimeoutMs, 15000);
      const trace = await runVisionTranscription({
        cleanQuestion: input.cleanQuestion,
        suggestionTitle: input.suggestionTitle,
        questionType: input.questionType,
        options: input.options,
        images: input.images,
        provider,
        timeoutMs
      });
      lastTrace = trace;
      if (isSuccess(trace)) {
        return trace;
      }
    }
    return lastTrace;
  }

  // Auto mode with 2+ vision providers -> race in parallel, fastest valid OCR wins immediately!
  const raceAbort = new AbortController();
  return new Promise<VisionTranscriptionTrace | null>((resolve) => {
    let settled = false;
    let remaining = input.providers.length;
    let lastFailure: VisionTranscriptionTrace | null = null;

    for (const provider of input.providers) {
      const timeoutMs = Math.min(provider.timeoutMs || input.defaultTimeoutMs, 15000);
      runVisionTranscription({
        cleanQuestion: input.cleanQuestion,
        suggestionTitle: input.suggestionTitle,
        questionType: input.questionType,
        options: input.options,
        images: input.images,
        provider,
        timeoutMs,
        parentSignal: raceAbort.signal
      }).then((trace) => {
        remaining -= 1;
        if (!settled && isSuccess(trace)) {
          settled = true;
          raceAbort.abort(new Error('Faster vision OCR provider succeeded'));
          resolve(trace);
          return;
        }
        if (!isSuccess(trace)) {
          lastFailure = trace;
        }
        if (!settled && remaining <= 0) {
          settled = true;
          resolve(lastFailure);
        }
      });
    }
  });
}

function cleanLatexAndMarkdown(text: string): string {
  return text
    .replace(/\*\*|__|`/g, '')
    .replace(/\\\(([\s\S]*?)\\\)/g, '$1')
    .replace(/\\\[([\s\S]*?)\\\]/g, '$1')
    .replace(/\$([^$]+)\$/g, '$1')
    .trim();
}

/**
 * Deterministic server-side reverse mapping from solver outputs (letters, transcribed LaTeX/text,
 * or [图片N] markers) back to the exact original OCS clickable option token (e.g. "[图片3]" or "0").
 */
export function reverseMapAnswerPartsToOriginalTokens(
  answerParts: string[],
  optionMap: VisionOptionMapping[],
  questionType: QuestionType,
  multiAnswerSeparator: string
): { answer: string; answerParts: string[] } {
  if (optionMap.length === 0 || answerParts.length === 0) {
    const sep = multiAnswerSeparator || '#';
    return {
      answer: answerParts.length === 1 ? answerParts[0]! : answerParts.join(sep),
      answerParts
    };
  }

  const mapped: string[] = [];
  const seen = new Set<string>();

  for (const rawPart of answerParts) {
    const cleaned = cleanLatexAndMarkdown(rawPart);
    if (!cleaned) continue;

    let resolved: string | null = null;

    // 1. Direct match to exact originalToken (e.g. "[图片3]" or "0") or embedded [图片N] token
    const byOrig = optionMap.find(
      (m) => m.originalToken.trim().toLowerCase() === cleaned.toLowerCase()
    );
    if (byOrig) {
      resolved = byOrig.originalToken;
    }

    if (!resolved) {
      const markerMatch = cleaned.match(/\[图片\d+\]/);
      if (markerMatch) {
        const byMarker = optionMap.find((m) => m.originalToken.includes(markerMatch[0]));
        if (byMarker) resolved = byMarker.originalToken;
      }
    }

    // 2. Explicit option label prefix ("B", "B.", "B、", "(B)", "选B", "选项C", "B. a=-2, b=0")
    // Checked BEFORE text/normalized matching so explicit label is never hijacked by option text similarity
    if (!resolved) {
      const bareLetterMatch = cleaned.match(/^(?:选项?\s*)?[\(\[（【]?([A-Ha-h])[\)\]）】]?[.、．:：)）]?$/);
      const leadLabelMatch = cleaned.match(
        /^(?:选项?\s*([A-Ha-h])(?:\s*[.、．:：)）]|\s+)|[\(\[（【]([A-H])[\)\]）】](?:\s*[.、．:：]\s*|\s+)|([A-H])\s*[.、．:：)）])/
      );
      const lbl = (
        bareLetterMatch?.[1] ??
        leadLabelMatch?.[1] ??
        leadLabelMatch?.[2] ??
        leadLabelMatch?.[3]
      )?.toUpperCase();
      if (lbl) {
        const byLabel = optionMap.find((m) => m.label.toUpperCase() === lbl);
        if (byLabel) resolved = byLabel.originalToken;
      }
    }

    // 3. Exact trimmed text match against transcribedText
    if (!resolved) {
      const lower = cleaned.toLowerCase();
      const exactText = optionMap.find(
        (m) => cleanLatexAndMarkdown(m.transcribedText).toLowerCase() === lower
      );
      if (exactText) resolved = exactText.originalToken;
    }

    // 4. Math-safe normalized match (preserves '-', '+', '=', '≠', '≤', '≥' & LaTeX↔Unicode)
    if (!resolved) {
      const norm = normalizeMathComparable(cleaned);
      if (norm.length > 0) {
        const mathMatch = optionMap.find(
          (m) => normalizeMathComparable(m.transcribedText) === norm
        );
        if (mathMatch) resolved = mathMatch.originalToken;
      }
    }

    // 5. Math-safe fuzzy similarity fallback against transcribedText
    if (!resolved) {
      const norm = normalizeMathComparable(cleaned);
      if (norm.length >= 3 && !/^[+-]?\d+(?:\.\d+)?$/.test(norm)) {
        const candOpSig = extractMathOperatorSignature(norm);
        let best: VisionOptionMapping | null = null;
        let bestScore = 0;
        for (const m of optionMap) {
          const normTrans = normalizeMathComparable(m.transcribedText);
          if (!normTrans) continue;
          if (candOpSig !== extractMathOperatorSignature(normTrans)) continue;
          const score = computeQuestionSimilarity(norm, normTrans);
          if (score > bestScore) {
            bestScore = score;
            best = m;
          }
        }
        if (best && bestScore >= 0.72) {
          resolved = best.originalToken;
        }
      }
    }

    const finalToken = resolved ?? cleaned;
    if (finalToken && !seen.has(finalToken)) {
      seen.add(finalToken);
      mapped.push(finalToken);
    }
  }

  const finalParts = questionType === 'single' ? mapped.slice(0, 1) : mapped;
  const preferredSep = multiAnswerSeparator || '#';
  const safeSep =
    finalParts.length > 1 && finalParts.some((p) => p.includes(preferredSep))
      ? preferredSep === '==='
        ? '---'
        : '==='
      : preferredSep;

  return {
    answer: finalParts.length === 1 ? finalParts[0]! : finalParts.join(safeSep),
    answerParts: finalParts
  };
}
