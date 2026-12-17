import type { ParsedOption, QuestionType } from '@ocs-answer/shared';
import { parseLlmJsonObject } from './json-repair.js';
import { computeQuestionSimilarity } from './similarity.js';
import { extractMathOperatorSignature, normalizeMathComparable } from './sanitizer.js';

export interface FormattedAnswer {
  answer: string;
  answerParts: string[];
  confidence: number;
  explanation: string;
  reasoning: string;
  /** True when response was parsed from valid JSON object rather than loose Markdown/prose */
  parsedFromJson?: boolean;
}

const TRUE_TOKENS = new Set([
  '正确',
  '正确的',
  '对',
  '对的',
  '是的',
  '是',
  '确定',
  'true',
  't',
  'yes',
  'right',
  '√',
  '✓',
  '✔',
  '1'
]);

const FALSE_TOKENS = new Set([
  '错误',
  '错误的',
  '错',
  '错的',
  '不正确',
  '不正确的',
  '不对',
  '否',
  '非',
  '不是',
  '不是的',
  'false',
  'f',
  'no',
  'wrong',
  '×',
  '✕',
  '✗',
  '✘',
  'x',
  '0'
]);

function extractThinkingTags(raw: string): string {
  const matches = [...raw.matchAll(/<think>([\s\S]*?)<\/think>/gi)];
  return matches
    .map((m) => (m[1] ?? '').trim())
    .filter(Boolean)
    .join('\n')
    .slice(0, 600);
}

function stripThinkingTags(raw: string): string {
  return raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

export function stripMarkdownAndLatex(raw: string): string {
  return raw
    .replace(/\*\*([\s\S]*?)\*\*/g, '$1')
    .replace(/__([\s\S]*?)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/(^|\s)\*([^*\n]+)\*(?=\s|$|[，,。.；;])/g, '$1$2')
    .replace(/\\\(([\s\S]*?)\\\)/g, '$1')
    .replace(/\\\[([\s\S]*?)\\\]/g, '$1')
    .replace(/\$([^$\n]+)\$/g, '$1')
    .replace(/\*\*/g, '')
    .trim();
}

function tryExtractJsonObject(text: string): Record<string, unknown> | null {
  return parseLlmJsonObject(text);
}

function stripProsePrefix(raw: string): string {
  const cleanMd = stripMarkdownAndLatex(raw);
  return cleanMd
    .replace(/^(?:最终|正确)?答案(?:为|是)?\s*[:：]?\s*/i, '')
    .replace(/^(?:应?选(?:择)?|选项)\s*[:：]?\s*/i, '')
    .replace(/^[`'"]+|[`'"]+$/g, '')
    .trim();
}

/**
 * Extracts explicit answer clause from Markdown/prose responses such as:
 * - "**答案：A**，即 $D = a^n - a^{n-2}$。"
 * - "答案：**C**"
 * - "**答案：B. 保持不为零**"
 * - "**答案：C. \(-2\)**"
 * - "**D. 0**"
 */
function extractExplicitProseAnswer(raw: string, questionType: QuestionType): string {
  const cleaned = stripMarkdownAndLatex(stripThinkingTags(raw));
  if (!cleaned) return '';

  // Look for explicit "答案：..." / "正确答案为..." markers (prefer LAST occurrence in multi-step derivation)
  const markerMatches = [
    ...cleaned.matchAll(/(?:最终|正确)?答案\s*(?:为|是)?\s*[:：]\s*([^\n。；;]+)/gi),
    ...cleaned.matchAll(/(?:最终|正确)?答案(?:为|是)\s+([^\n。；;]+)/gi),
    ...cleaned.matchAll(/(?:因此|所以|故)\s*(?:应?选(?:择)?|选)\s*[:：]?\s*([^\n。；;]+)/gi)
  ];

  let candidate = '';
  if (markerMatches.length > 0) {
    // Pick the match that appears latest in the text
    const latest = markerMatches.sort((a, b) => (b.index ?? 0) - (a.index ?? 0))[0];
    candidate = (latest?.[1] ?? '').trim();
  } else {
    // Otherwise check lines for standalone labeled option like "**D. 0**"
    const lines = cleaned
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    const optionLine = [...lines]
      .reverse()
      .find((l) => /^(?:选项\s*)?\(?[A-H]\)?\s*[.、．:：)）]?\s*\S*/.test(l) && l.length <= 80);
    candidate = optionLine ?? lines[0] ?? '';
  }

  candidate = stripProsePrefix(candidate);

  // Strip trailing explanation after comma/parenthesis when answer starts with a clear choice letter
  // e.g. "A，即 D = a^n - a^{n-2}" -> "A"
  // e.g. "C. -2（说明...）" -> "C. -2"
  if (questionType === 'single' || questionType === 'unknown') {
    const letterLeadTrail = candidate.match(/^([A-Ha-h])(?:\s*[，,（(]|\s+即\b|\s*——)/);
    if (letterLeadTrail?.[1]) {
      return letterLeadTrail[1].toUpperCase();
    }
    const labelTextTrail = candidate.match(/^([A-Ha-h]\s*[.、．:：)）]\s*[^，,（(。；;]+)/);
    if (labelTextTrail?.[1]) {
      return labelTextTrail[1].trim();
    }
  }

  // Strip trailing Chinese sentence punctuation
  return candidate.replace(/[。！!，,；;]+$/g, '').trim();
}

function splitLooseParts(raw: string, questionType: QuestionType): string[] {
  const cleaned = stripProsePrefix(stripThinkingTags(raw));
  if (!cleaned) return [];

  // Single-choice and judgement answers must NEVER be split on '#' / '###' / '==='
  // (e.g. "C#" or "#include" is a single atomic option)
  if (questionType === 'single' || questionType === 'judgement') {
    const extracted = extractExplicitProseAnswer(raw, questionType);
    return extracted ? [extracted] : [];
  }

  const proseExtracted = extractExplicitProseAnswer(raw, questionType) || cleaned;

  if (proseExtracted.includes('###')) {
    const parts = proseExtracted.split(/\s*###\s*/).map((s) => s.trim()).filter(Boolean);
    if (parts.length >= 2) return parts;
  }
  if (proseExtracted.includes('===')) {
    const parts = proseExtracted.split(/\s*===\s*/).map((s) => s.trim()).filter(Boolean);
    if (parts.length >= 2) return parts;
  }
  if (proseExtracted.includes('#')) {
    // Only split on '#' when it actually separates >= 2 non-empty segments (preserves "C#" / "#include")
    const parts = proseExtracted.split('#').map((s) => s.trim()).filter(Boolean);
    if (parts.length >= 2) return parts;
  }
  if (questionType === 'multiple' || questionType === 'completion') {
    // Compact letters e.g. "ACD" or "A, B, D" or "A、C"
    const compactLetters = proseExtracted.match(/^([A-Ha-h](?:[\s,，、;；/&]+[A-Ha-h])+)/);
    if (compactLetters?.[1]) {
      return compactLetters[1].toUpperCase().match(/[A-H]/g) ?? [proseExtracted];
    }
    if (/^[A-Ha-h]{2,8}$/.test(proseExtracted)) {
      return proseExtracted.toUpperCase().split('');
    }
    if (cleaned.includes('\n')) {
      return cleaned.split('\n').map(stripProsePrefix).filter(Boolean);
    }
  }

  const firstLine = proseExtracted.split('\n').map((l) => l.trim()).find(Boolean) ?? '';
  return firstLine ? [firstLine] : [];
}

function matchSingleTokenToOption(token: string, options: ParsedOption[]): string | null {
  if (options.length === 0) return null;
  const trimmed = stripProsePrefix(token);
  if (!trimmed) return null;

  // 0. Embedded [图片N] token match when options are image markers
  const imgMarker = trimmed.match(/\[图片\d+\]/);
  if (imgMarker) {
    const byImg = options.find((o) => o.text.includes(imgMarker[0]));
    if (byImg) return byImg.text;
  }

  // 1. Direct letter match e.g. "A", "A.", "(B)", "选项C", "选B"
  const letterMatch = trimmed.match(/^(?:选项?\s*)?\(?([A-Ha-h])\)?[.、．:：)）]?$/);
  if (letterMatch?.[1]) {
    const targetLabel = letterMatch[1].toUpperCase();
    const byLabel = options.find((o) => o.label.toUpperCase() === targetLabel);
    if (byLabel) return byLabel.text;
    const idx = targetLabel.charCodeAt(0) - 65;
    if (idx >= 0 && idx < options.length) {
      return options[idx]!.text;
    }
  }

  // 2. Leading explicit letter prefix + text e.g. "B. 北京", "(B) a=-2, b=0", "选B: -2"
  const leadMatch = trimmed.match(
    /^(?:(?:选项?\s*([A-Ha-h])\s*[.、．:：)）]?|[\(\[（【]([A-H])[\)\]）】]\s*[.、．:：]?|([A-H])\s*[.、．:：)）])\s+(.+)|(?:选项?\s*([A-Ha-h])\s*[.、．:：)）]|[\(\[（【]([A-H])[\)\]）】]\s*[.、．:：]|([A-H])\s*[.、．:：)）])(.+))$/
  );
  const explicitLabel = (
    leadMatch?.[1] ??
    leadMatch?.[2] ??
    leadMatch?.[3] ??
    leadMatch?.[5] ??
    leadMatch?.[6] ??
    leadMatch?.[7]
  )?.toUpperCase();
  const candidateText = (leadMatch?.[4] ?? leadMatch?.[8] ?? trimmed).trim();

  // 3. Exact or case-insensitive text match (comparing stripped Markdown/LaTeX on both sides)
  const lowerCand = candidateText.toLowerCase();
  const exact = options.find(
    (o) =>
      stripMarkdownAndLatex(o.text).toLowerCase() === lowerCand ||
      stripMarkdownAndLatex(o.raw).toLowerCase() === lowerCand
  );
  if (exact) return exact.text;

  // 4. Math-safe normalized exact match (preserves '-', '+', '=', '≠', '≤', '≥' & LaTeX↔Unicode)
  const normCand = normalizeMathComparable(candidateText);
  if (normCand) {
    const normExact = options.find(
      (o) => normalizeMathComparable(stripMarkdownAndLatex(o.text)) === normCand
    );
    if (normExact) return normExact.text;
  }

  // 5. Explicit option letter prefix takes precedence BEFORE fuzzy text fallback
  // (critical when option is "[图片3]" or formatting differs, e.g. "B. 保持不为零" or "(B) a=-2, b=0")
  if (explicitLabel) {
    const byLabel = options.find((o) => o.label.toUpperCase() === explicitLabel);
    if (byLabel) return byLabel.text;
    const idx = explicitLabel.charCodeAt(0) - 65;
    if (idx >= 0 && idx < options.length) {
      return options[idx]!.text;
    }
  }

  // 6. Math-safe fuzzy best option match (never fuzzy-match bare signed numbers or opposite signs/operators)
  if (normCand.length >= 3 && !/^[+-]?\d+(?:\.\d+)?$/.test(normCand)) {
    const candOpSig = extractMathOperatorSignature(normCand);
    let bestOpt: ParsedOption | null = null;
    let bestScore = 0;
    for (const opt of options) {
      const normOpt = normalizeMathComparable(stripMarkdownAndLatex(opt.text));
      if (!normOpt) continue;
      if (candOpSig !== extractMathOperatorSignature(normOpt)) continue;
      const score = computeQuestionSimilarity(normCand, normOpt);
      if (score > bestScore) {
        bestScore = score;
        bestOpt = opt;
      }
    }
    if (bestOpt && bestScore >= 0.72) {
      return bestOpt.text;
    }
  }

  return null;
}

function classifyJudgement(raw: string): 'true' | 'false' | null {
  const norm = stripProsePrefix(raw).toLowerCase().replace(/[。！!.，,]/g, '').trim();
  if (FALSE_TOKENS.has(norm)) return 'false';
  if (TRUE_TOKENS.has(norm)) return 'true';
  // Check negative expressions strictly BEFORE positive substrings (e.g. "不正确" contains "正确")
  if (
    norm.includes('不正确') ||
    norm.includes('不对') ||
    norm.includes('不是') ||
    norm.includes('错误') ||
    norm.includes('false') ||
    norm.startsWith('错') ||
    norm.startsWith('否') ||
    norm.startsWith('非')
  ) {
    return 'false';
  }
  if (
    norm.includes('正确') ||
    norm.includes('true') ||
    norm.startsWith('对') ||
    norm.startsWith('是')
  ) {
    return 'true';
  }
  return null;
}

function resolveJudgementPart(rawPart: string, options: ParsedOption[]): string {
  // First check direct option match (handles e.g. A/B or exact option text)
  const mappedOpt = matchSingleTokenToOption(rawPart, options);
  if (mappedOpt) {
    const cls = classifyJudgement(mappedOpt);
    if (cls) return mappedOpt;
  }

  const cls = classifyJudgement(rawPart);
  if (!cls) {
    return mappedOpt ?? stripProsePrefix(rawPart);
  }

  if (options.length > 0) {
    const match = options.find((o) => classifyJudgement(o.text) === cls);
    if (match) return match.text;
  }

  return cls === 'true' ? '正确' : '错误';
}

export function formatProviderAnswer(input: {
  rawText: string;
  preExtractedAnswer?: string;
  preConfidence?: number;
  preExplanation?: string;
  preReasoning?: string;
  questionType: QuestionType;
  options: ParsedOption[];
  multiAnswerSeparator: string;
}): FormattedAnswer {
  let rawParts: string[] = [];
  let confidence = input.preConfidence ?? 0.85;
  let explanation = input.preExplanation ?? '';
  let reasoning = (input.preReasoning ?? '').trim().slice(0, 600);
  let parsedFromJson = false;

  if (!reasoning && input.rawText) {
    reasoning = extractThinkingTags(input.rawText);
  }

  if (input.preExtractedAnswer !== undefined) {
    rawParts = splitLooseParts(input.preExtractedAnswer, input.questionType);
    parsedFromJson = true;
  } else {
    const json = tryExtractJsonObject(input.rawText);
    if (json) {
      parsedFromJson = true;
      if (typeof json.reasoning === 'string' && json.reasoning.trim()) {
        reasoning = json.reasoning.trim().slice(0, 600);
      }
      if (Array.isArray(json.answers)) {
        rawParts = json.answers.map((v) => String(v ?? '').trim()).filter(Boolean);
      } else if (typeof json.answers === 'string' && json.answers.trim()) {
        rawParts = splitLooseParts(json.answers, input.questionType);
      } else if (Array.isArray(json.answer)) {
        rawParts = json.answer.map((v) => String(v ?? '').trim()).filter(Boolean);
      } else if (typeof json.answer === 'string' && json.answer.trim()) {
        rawParts = splitLooseParts(json.answer, input.questionType);
      }

      if (typeof json.confidence === 'number' && Number.isFinite(json.confidence)) {
        confidence = Math.max(0, Math.min(1, json.confidence));
      }
      if (typeof json.explanation === 'string') {
        explanation = json.explanation.trim().slice(0, 300);
      }
    } else {
      rawParts = splitLooseParts(input.rawText, input.questionType);
      confidence = rawParts.length > 0 ? 0.78 : 0;
      if (!reasoning && input.rawText.trim()) {
        reasoning = stripMarkdownAndLatex(stripThinkingTags(input.rawText)).slice(0, 360);
      }
    }
  }

  // Expand compact multi-letter answers like ["ACD"] or ["A, B"] for multiple-choice
  if (input.questionType === 'multiple' && input.options.length > 0) {
    rawParts = rawParts.flatMap((part) => {
      const p = stripProsePrefix(part);
      if (/^[A-Ha-h]{2,8}$/.test(p)) {
        return p.toUpperCase().split('');
      }
      if (/^[A-Ha-h](?:[\s,，、;；/&]+[A-Ha-h])+$/.test(p)) {
        return p.toUpperCase().match(/[A-H]/g) ?? [p];
      }
      return [p];
    });
  }

  let resolvedParts: string[];

  if (input.questionType === 'judgement') {
    const first = rawParts[0];
    resolvedParts = first ? [resolveJudgementPart(first, input.options)] : [];
  } else if (
    input.options.length > 0 &&
    (input.questionType === 'single' ||
      input.questionType === 'multiple' ||
      input.questionType === 'unknown')
  ) {
    const optionsAreImageMarkers = input.options.every((o) => /^\[图片\d+\]$/.test(o.text.trim()));
    const mapped: string[] = [];
    const seen = new Set<string>();
    for (const part of rawParts) {
      const m = matchSingleTokenToOption(part, input.options);
      // Guard: when ALL options are [图片N] markers, never leak unmapped raw OCR text!
      const resolved = m ?? (optionsAreImageMarkers ? null : stripProsePrefix(part));
      if (resolved && !seen.has(resolved)) {
        seen.add(resolved);
        mapped.push(resolved);
      }
    }
    resolvedParts = input.questionType === 'single' ? mapped.slice(0, 1) : mapped;
  } else {
    resolvedParts = rawParts.map((p) => stripProsePrefix(p)).filter(Boolean);
  }

  if (resolvedParts.length === 0) {
    return {
      answer: '',
      answerParts: [],
      confidence: 0,
      explanation,
      reasoning,
      parsedFromJson
    };
  }

  const preferredSep = input.multiAnswerSeparator || '#';
  // If any answer part itself contains the preferred separator, fall back to OCS-supported '==='
  const safeSep =
    resolvedParts.length > 1 && resolvedParts.some((p) => p.includes(preferredSep))
      ? preferredSep === '==='
        ? '---'
        : '==='
      : preferredSep;
  const answer =
    resolvedParts.length === 1 ? resolvedParts[0]! : resolvedParts.join(safeSep);

  return {
    answer,
    answerParts: resolvedParts,
    confidence: Number(confidence.toFixed(3)),
    explanation: explanation || reasoning.slice(0, 120),
    reasoning,
    parsedFromJson
  };
}
