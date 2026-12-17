import { createHash } from 'node:crypto';
import type { ParsedOption, QuestionType } from '@ocs-answer/shared';

export interface ParsedImage {
  dataUrl: string;
  mimeType: string;
  base64: string;
}

const MAX_IMAGES = 16;
const DATA_URL_IMAGE_RE = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/;

const HTML_ENTITY_MAP: Record<string, string> = {
  '&nbsp;': ' ',
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&apos;': "'",
  '&ldquo;': '“',
  '&rdquo;': '”',
  '&lsquo;': '‘',
  '&rsquo;': '’',
  '&mdash;': '—',
  '&ndash;': '–',
  '&hellip;': '…'
};

export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&[a-z]+;|&#\d+;|&#x[0-9a-f]+;/gi, (entity) => {
      const lower = entity.toLowerCase();
      if (lower in HTML_ENTITY_MAP) {
        return HTML_ENTITY_MAP[lower]!;
      }
      if (lower.startsWith('&#x')) {
        const code = Number.parseInt(lower.slice(3, -1), 16);
        return Number.isFinite(code) ? String.fromCodePoint(code) : entity;
      }
      if (lower.startsWith('&#')) {
        const code = Number.parseInt(lower.slice(2, -1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : entity;
      }
      return entity;
    });
}

export function stripHtml(input: string): string {
  if (!input) return '';
  const withNewlines = input
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\/\s*(p|div|li|tr|h[1-6])\s*>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  return decodeHtmlEntities(withNewlines)
    .replace(/\u00a0/g, ' ')
    .replace(/\r\n?/g, '\n')
    .trim();
}

export function cleanQuestionText(raw: string): string {
  const plain = stripHtml(raw);
  return plain
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Produces a canonical normalized string for exact & fuzzy local bank matching.
 */
export function normalizeQuestion(raw: string): string {
  let text = cleanQuestionText(raw);
  // Strip common leading question tags/numbers like "1.", "（1）", "【单选题】", "[多选]"
  text = text
    .replace(/^\s*(?:【[^】]{1,12}】|\[[^\]]{1,12}\]|\([^)]{1,12}\)|（[^）]{1,12}）)\s*/g, '')
    .replace(/^\s*\d{1,4}\s*[.、．)）]\s*/, '');

  // Full-width alphanumeric to half-width
  text = text.replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));

  // Lowercase and collapse punctuation/whitespace for robust matching
  return text
    .toLowerCase()
    .replace(/[\s\u3000]+/g, '')
    .replace(/[，。！？、；：“”‘’（）()【】\[\]{}<>《》"'.,!?;:`~·\-_—–…]/g, '');
}

const MATH_LATEX_REPLACEMENTS: Array<[RegExp, string]> = [
  [/\\(?:d|t)?frac\s*\{([^{}]+)\}\s*\{([^{}]+)\}/g, '$1/$2'],
  [/\\(?:d|t)?frac\s*\{([^{}]+)\}\s*\{([^{}]+)\}/g, '$1/$2'],
  [/\\(?:neq|ne)(?![a-zA-Z])/g, '≠'],
  [/!=/g, '≠'],
  [/\\(?:leqslant|leq|le)(?![a-zA-Z])/g, '≤'],
  [/<=/g, '≤'],
  [/\\(?:geqslant|geq|ge)(?![a-zA-Z])/g, '≥'],
  [/>=/g, '≥'],
  [/\\pm(?![a-zA-Z])/g, '±'],
  [/\\mp(?![a-zA-Z])/g, '∓'],
  [/\\(?:times|cdot)(?![a-zA-Z])/g, '*'],
  [/[×·]/g, '*'],
  [/\\div(?![a-zA-Z])/g, '/'],
  [/÷/g, '/'],
  [/\\infty(?![a-zA-Z])/g, '∞'],
  [/\\sqrt(?![a-zA-Z])/g, '√'],
  [/\\notin(?![a-zA-Z])/g, '∉'],
  [/\\in(?![a-zA-Z])/g, '∈'],
  [/\\approx(?![a-zA-Z])/g, '≈'],
  [/\\alpha(?![a-zA-Z])/g, 'α'],
  [/\\beta(?![a-zA-Z])/g, 'β'],
  [/\\gamma(?![a-zA-Z])/g, 'γ'],
  [/\\delta(?![a-zA-Z])/g, 'δ'],
  [/\\Delta(?![a-zA-Z])/g, 'Δ'],
  [/\\(?:varepsilon|epsilon)(?![a-zA-Z])/g, 'ε'],
  [/\\zeta(?![a-zA-Z])/g, 'ζ'],
  [/\\eta(?![a-zA-Z])/g, 'η'],
  [/\\(?:vartheta|theta)(?![a-zA-Z])/g, 'θ'],
  [/\\Theta(?![a-zA-Z])/g, 'Θ'],
  [/\\lambda(?![a-zA-Z])/g, 'λ'],
  [/\\Lambda(?![a-zA-Z])/g, 'Λ'],
  [/\\mu(?![a-zA-Z])/g, 'μ'],
  [/\\nu(?![a-zA-Z])/g, 'ν'],
  [/\\xi(?![a-zA-Z])/g, 'ξ'],
  [/\\pi(?![a-zA-Z])/g, 'π'],
  [/\\Pi(?![a-zA-Z])/g, 'Π'],
  [/\\rho(?![a-zA-Z])/g, 'ρ'],
  [/\\sigma(?![a-zA-Z])/g, 'σ'],
  [/\\Sigma(?![a-zA-Z])/g, 'Σ'],
  [/\\tau(?![a-zA-Z])/g, 'τ'],
  [/\\(?:varphi|phi)(?![a-zA-Z])/g, 'φ'],
  [/\\Phi(?![a-zA-Z])/g, 'Φ'],
  [/\\chi(?![a-zA-Z])/g, 'χ'],
  [/\\psi(?![a-zA-Z])/g, 'ψ'],
  [/\\Psi(?![a-zA-Z])/g, 'Ψ'],
  [/\\omega(?![a-zA-Z])/g, 'ω'],
  [/\\Omega(?![a-zA-Z])/g, 'Ω'],
  [
    /\\(?:left|right|big|Big|bigg|Bigg|text|mathrm|mathbf|mathit|boldsymbol|operatorname|displaystyle|limits|quad|qquad)(?![a-zA-Z])/g,
    ''
  ],
  [/\\[,;:!\s]/g, '']
];

/**
 * Math-safe answer/option normalization that preserves signs and mathematical operators
 * (+, -, ±, =, <, >, ≤, ≥, ≠, /, *, ^, %, !, ∞, √, ∈, ∉) while unifying LaTeX ↔ Unicode
 * forms so "a=-2, b=0" NEVER collides with "a=2, b=0", "2" NEVER collides with "-2",
 * and "$k\\neq 0$" matches "k≠0".
 */
export function normalizeMathComparable(raw: string): string {
  let text = cleanQuestionText(raw);
  if (!text) return '';

  // Strip Markdown emphasis/code and LaTeX math delimiters
  text = text
    .replace(/\*\*|__|`/g, '')
    .replace(/\\\(([\s\S]*?)\\\)/g, '$1')
    .replace(/\\\[([\s\S]*?)\\\]/g, '$1')
    .replace(/\$\$/g, '')
    .replace(/\$/g, '');

  // Strip Chinese sentence exclamation before full-width conversion so ASCII factorial '!' stays intact
  text = text.replace(/！/g, '');

  // Full-width ASCII alphanumerics & symbols -> half-width
  text = text
    .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/\u3000/g, ' ');

  // Normalize Unicode minus/dash variants to ASCII '-'
  text = text.replace(/[\u2212\u2013\u2014\u2010\u2011\uFE63]/g, '-');

  // Normalize LaTeX operators, Greek letters, and formatting macros
  for (const [pattern, replacement] of MATH_LATEX_REPLACEMENTS) {
    text = text.replace(pattern, replacement);
  }

  // Lowercase ASCII Latin letters (preserving uppercase Greek Δ/Σ/Ω distinctness)
  text = text.replace(/[A-Z]/g, (ch) => ch.toLowerCase());

  // Strip whitespace, LaTeX grouping braces, subscript underscores, and non-math punctuation
  // while preserving decimals (digits on both sides of '.') and all mathematical operators
  return text
    .replace(/[\s\u3000]+/g, '')
    .replace(/[，,。；;、？?：:“”‘’"'【】《》`~…_{}]/g, '')
    .replace(/(?<!\d)\.(?!\d)/g, '');
}

/**
 * Extracts ordered math sign/comparison operators so fuzzy matching never crosses
 * opposite signs ("-2" vs "2") or contradictory relations ("=" vs "≠").
 */
export function extractMathOperatorSignature(norm: string): string {
  return (norm.match(/[+\-±∓=<>≤≥≠]/g) ?? []).join('');
}

const OPTION_PREFIX_RE =
  /^\s*(?:[\(\[（【]([A-Ha-h])[\)\]）】]\s*|([A-Ha-h])\s*[.、．:：)）\]]\s*|选项\s*([A-Ha-h])\s*[:：.、．)）]?\s*|([A-H])(?:\t| {2,}))/;

const STANDALONE_DELIMITED_LABEL_RE =
  /^\s*(?:[\(\[（【]([A-Ha-h])[\)\]）】]|([A-Ha-h])\s*[.、．:：)）\]]|选项\s*([A-Ha-h])\s*[:：.、．)）]?)\s*$/;

const STANDALONE_BARE_LABEL_RE = /^\s*([A-H])\s*$/;

function extractStandaloneLabel(item: string, allowBare: boolean): string | null {
  const m = item.match(STANDALONE_DELIMITED_LABEL_RE);
  if (m) {
    return (m[1] ?? m[2] ?? m[3])?.toUpperCase() ?? null;
  }
  if (allowBare) {
    const bare = item.match(STANDALONE_BARE_LABEL_RE);
    if (bare?.[1]) return bare[1].toUpperCase();
  }
  return null;
}

/**
 * Merges split-line OCS option lists like ["A.", "对", "B.", "错"] or ["A", "对", "B", "错"]
 * into paired option lines, while preserving normal ["A. 对", "B. 错"], bare-letter choices
 * ["A", "B", "C", "D"], and unprefixed choices ["A network protocol", "B tree", ...].
 */
function mergeSplitLabelLines(rawItems: string[]): Array<{ label?: string; text: string; raw: string }> {
  if (rawItems.length < 2) {
    return rawItems.map((raw) => ({ text: raw, raw }));
  }

  // Detect whether items strictly alternate bare labels ("A", "text", "B", "text")
  const hasAlternatingBareLabels =
    rawItems.length >= 4 &&
    rawItems.length % 2 === 0 &&
    rawItems.every((item, idx) =>
      idx % 2 === 0
        ? STANDALONE_BARE_LABEL_RE.test(item)
        : !STANDALONE_BARE_LABEL_RE.test(item) && !STANDALONE_DELIMITED_LABEL_RE.test(item)
    );

  const merged: Array<{ label?: string; text: string; raw: string }> = [];
  let i = 0;

  while (i < rawItems.length) {
    const current = rawItems[i]!.trim();
    if (!current) {
      i++;
      continue;
    }

    const standaloneLabel = extractStandaloneLabel(current, hasAlternatingBareLabels);
    if (standaloneLabel) {
      // Collect subsequent content line(s) until the next standalone or prefixed option label
      const contentParts: string[] = [];
      let j = i + 1;
      while (j < rawItems.length) {
        const candidate = rawItems[j]!.trim();
        if (!candidate) {
          j++;
          continue;
        }
        if (
          extractStandaloneLabel(candidate, hasAlternatingBareLabels) ||
          OPTION_PREFIX_RE.test(candidate)
        ) {
          break;
        }
        contentParts.push(candidate);
        j++;
        if (hasAlternatingBareLabels) {
          break;
        }
      }

      if (contentParts.length > 0) {
        const text = contentParts.join(' ').trim();
        merged.push({
          label: standaloneLabel,
          text,
          raw: `${standaloneLabel}. ${text}`
        });
        i = j;
        continue;
      }
    }

    merged.push({ text: current, raw: current });
    i++;
  }

  return merged;
}

function splitRawOptionString(raw: string): string[] {
  const cleaned = stripHtml(raw);
  if (!cleaned) return [];

  // Try JSON array first
  if (cleaned.startsWith('[') && cleaned.endsWith(']')) {
    try {
      const parsed = JSON.parse(cleaned);
      if (Array.isArray(parsed)) {
        return parsed.map((v) => stripHtml(String(v ?? ''))).filter(Boolean);
      }
    } catch {
      // Fall through to delimiter split
    }
  }

  // Common OCS / question bank delimiters
  if (cleaned.includes('###')) {
    return cleaned.split(/\s*###\s*/).map((s) => s.trim()).filter(Boolean);
  }
  if (cleaned.includes('|||')) {
    return cleaned.split(/\s*\|\|\|\s*/).map((s) => s.trim()).filter(Boolean);
  }
  if (cleaned.includes('===')) {
    return cleaned.split(/\s*===\s*/).map((s) => s.trim()).filter(Boolean);
  }
  if (cleaned.includes('\n')) {
    return cleaned
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
  }

  // Inline A. xxx B. xxx C. xxx D. xxx
  const inlineSplit = cleaned
    .split(/(?=(?:^|\s)[A-H][.、．:：)）]\s*)/g)
    .map((s) => s.trim())
    .filter(Boolean);
  if (inlineSplit.length >= 2) {
    return inlineSplit;
  }

  if (cleaned.includes('#') && cleaned.split('#').length >= 2) {
    return cleaned.split('#').map((s) => s.trim()).filter(Boolean);
  }

  return [cleaned];
}

function isSentinelEmpty(val: unknown): boolean {
  if (val === null || val === undefined) return true;
  if (typeof val === 'string') {
    const t = val.trim().toLowerCase();
    return t === '' || t === 'undefined' || t === 'null';
  }
  return false;
}

export function parseImages(input: unknown): ParsedImage[] {
  if (isSentinelEmpty(input)) return [];

  let rawList: unknown[] = [];
  if (Array.isArray(input)) {
    rawList = input;
  } else if (typeof input === 'string') {
    const trimmed = input.trim();
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          rawList = parsed;
        }
      } catch {
        rawList = [trimmed];
      }
    } else if (trimmed.startsWith('data:image/')) {
      rawList = [trimmed];
    }
  }

  const results: ParsedImage[] = [];
  for (const item of rawList) {
    if (results.length >= MAX_IMAGES) break;
    if (typeof item !== 'string' || isSentinelEmpty(item)) continue;
    const match = item.trim().match(DATA_URL_IMAGE_RE);
    if (!match?.[1] || !match[2]) continue;
    const mimeType = match[1].toLowerCase();
    const base64 = match[2].replace(/\s+/g, '');
    if (!base64) continue;
    results.push({
      dataUrl: `data:${mimeType};base64,${base64}`,
      mimeType,
      base64
    });
  }
  return results;
}

export function computeImagesDigest(images: ParsedImage[]): string {
  if (images.length === 0) return '';
  const hash = createHash('sha256');
  for (const img of images) {
    hash.update(img.mimeType);
    hash.update('\0');
    hash.update(img.base64);
    hash.update('\n');
  }
  return hash.digest('hex').slice(0, 16);
}

export function parseOptions(input: string | string[] | undefined | null): ParsedOption[] {
  if (isSentinelEmpty(input)) return [];

  const rawItems: string[] = Array.isArray(input)
    ? input.flatMap((item) => {
        if (isSentinelEmpty(item)) return [];
        const s = stripHtml(String(item ?? ''));
        return s ? [s] : [];
      })
    : splitRawOptionString(String(input));

  const mergedItems = mergeSplitLabelLines(rawItems);
  const labels = 'ABCDEFGH';
  const result: ParsedOption[] = [];

  for (let i = 0; i < mergedItems.length; i++) {
    const entry = mergedItems[i]!;
    if (entry.label) {
      result.push({
        label: entry.label,
        text: entry.text,
        raw: entry.raw
      });
      continue;
    }
    const raw = entry.raw.trim();
    if (!raw) continue;
    const match = raw.match(OPTION_PREFIX_RE);
    const matchedLabel = (match?.[1] ?? match?.[2] ?? match?.[3] ?? match?.[4])?.toUpperCase();
    const text = match ? raw.slice(match[0].length).trim() : raw;
    const label = matchedLabel ?? labels[i] ?? String(i + 1);
    result.push({
      label,
      text: text || raw,
      raw
    });
  }

  return result;
}

export function normalizeQuestionType(rawType?: string | null, options?: ParsedOption[]): QuestionType {
  const t = (rawType ?? '').trim().toLowerCase();
  if (!t || t === 'undefined' || t === 'null' || t === 'unknown') {
    return inferTypeFromOptions(options);
  }

  if (
    t === 'single' ||
    t === '0' ||
    t === 'radio' ||
    t.includes('单选') ||
    t.includes('single')
  ) {
    return 'single';
  }
  if (
    t === 'multiple' ||
    t === '1' ||
    t === 'checkbox' ||
    t.includes('多选') ||
    t.includes('multiple') ||
    t.includes('multi')
  ) {
    return 'multiple';
  }
  if (
    t === 'judgement' ||
    t === 'judgment' ||
    t === 'judge' ||
    t === '3' ||
    t === 'boolean' ||
    t.includes('判断') ||
    t.includes('是非') ||
    t.includes('judg')
  ) {
    return 'judgement';
  }
  if (
    t === 'completion' ||
    t === '2' ||
    t === 'fill' ||
    t === 'blank' ||
    t.includes('填空') ||
    t.includes('completion') ||
    t.includes('blank')
  ) {
    return 'completion';
  }

  // Chaoxing extension types ('line', 'reader', 'common_options', 'sort') degrade gracefully
  return inferTypeFromOptions(options);
}

function inferTypeFromOptions(options?: ParsedOption[]): QuestionType {
  if (!options || options.length === 0) {
    return 'unknown';
  }
  if (options.length === 2) {
    const joined = options.map((o) => o.text.trim().toLowerCase()).join('|');
    if (
      /^(正确|对|是|true|t|√|yes)\|(错误|错|否|false|f|×|no)$/.test(joined) ||
      /^(错误|错|否|false|f|×|no)\|(正确|对|是|true|t|√|yes)$/.test(joined)
    ) {
      return 'judgement';
    }
  }
  return 'unknown';
}

export function sanitizeInput(input: {
  title: string;
  type?: string | null;
  options?: string | string[] | null;
  images?: unknown;
  suggestionTitle?: string | null;
  suggestionOptions?: string | string[] | null;
}): {
  rawQuestion: string;
  cleanQuestion: string;
  normalizedQuestion: string;
  questionType: QuestionType;
  options: ParsedOption[];
  images: ParsedImage[];
  imagesDigest: string;
  suggestionTitle: string;
  suggestionOptions: ParsedOption[];
} {
  const images = parseImages(input.images);
  const imagesDigest = computeImagesDigest(images);
  const suggestionTitle = isSentinelEmpty(input.suggestionTitle)
    ? ''
    : cleanQuestionText(String(input.suggestionTitle));
  const suggestionOptions = parseOptions(input.suggestionOptions);

  const rawQuestion = isSentinelEmpty(input.title) ? '' : String(input.title ?? '');
  const cleanQuestion =
    cleanQuestionText(rawQuestion) || suggestionTitle || (images.length > 0 ? '[图片题]' : '');

  // Cache key safety: preserve raw title URLs AND bind image content digest so two distinct
  // pure-image or formula questions (e.g. both " [图片1] ") never collide in local question_bank.
  const baseNormalized = normalizeQuestion(rawQuestion || cleanQuestion);
  const normalizedQuestion =
    imagesDigest ? `${baseNormalized}#img:${imagesDigest}` : baseNormalized;

  const options = parseOptions(input.options);
  const effectiveOptions = suggestionOptions.length > 0 ? suggestionOptions : options;
  const questionType = normalizeQuestionType(input.type, effectiveOptions);

  return {
    rawQuestion,
    cleanQuestion,
    normalizedQuestion,
    questionType,
    options,
    images,
    imagesDigest,
    suggestionTitle,
    suggestionOptions
  };
}
