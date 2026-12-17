import type { ConsensusVote, QuestionType } from '@ocs-answer/shared';
import { normalizeMathComparable } from './sanitizer.js';

const JUDGEMENT_TRUE = new Set([
  '正确',
  '正确的',
  '对',
  '对的',
  '是',
  '是的',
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

const JUDGEMENT_FALSE = new Set([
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

function stripLeadingOptionPrefix(raw: string): string {
  return raw
    .trim()
    .replace(/^(?:[\(\[（【][A-Ha-h][\)\]）】]\s*|[A-Ha-h]\s*[.、．:：)）\]]\s*|选项\s*[A-Ha-h]\s*[:：.、．)）]?\s*)/, '')
    .trim();
}

function canonicalizePart(part: string, questionType: QuestionType): string {
  const stripped = stripLeadingOptionPrefix(part);
  if (questionType === 'judgement') {
    const lower = stripped.toLowerCase().replace(/[。！!.，,]/g, '').trim();
    if (JUDGEMENT_FALSE.has(lower) || lower.includes('不正确') || lower.includes('不对') || lower.includes('错误')) {
      return '__FALSE__';
    }
    if (JUDGEMENT_TRUE.has(lower) || lower.includes('正确')) {
      return '__TRUE__';
    }
  }
  return normalizeMathComparable(stripped) || stripped.toLowerCase().trim();
}

const MODEL_FAMILY_PATTERNS: Array<[RegExp, string]> = [
  [/deepseek/i, 'deepseek'],
  [/qwen|tongyi|dashscope|千问|通义/i, 'qwen'],
  [/kimi|moonshot|月之暗面/i, 'kimi'],
  [/step[-\s]?\d|stepfun|阶跃/i, 'stepfun'],
  [/claude|anthropic/i, 'claude'],
  [/gemini/i, 'gemini'],
  [/(?:^|[^a-z0-9])(?:gpt|o1|o3|o4|chatgpt)(?:[^a-z0-9]|$)|openai/i, 'openai'],
  [/chatglm|glm|zhipu|智谱/i, 'glm'],
  [/doubao|volc|豆包/i, 'doubao'],
  [/minimax|abab/i, 'minimax'],
  [/llama/i, 'llama'],
  [/mistral|mixtral/i, 'mistral'],
  [/ollama/i, 'ollama']
];

/**
 * Infers the underlying model family (e.g. "deepseek", "qwen", "stepfun", "kimi")
 * from model ID and provider name so consensus early-exit does not short-circuit on
 * two same-family models (e.g. deepseek-chat + deepseek-reasoner).
 */
export function inferModelFamily(providerName: string, model: string): string {
  const cleanModel = (model || '').trim();
  const cleanName = (providerName || '').trim();

  for (const [pattern, family] of MODEL_FAMILY_PATTERNS) {
    if (cleanModel && pattern.test(cleanModel)) {
      return family;
    }
  }
  for (const [pattern, family] of MODEL_FAMILY_PATTERNS) {
    if (cleanName && pattern.test(cleanName)) {
      return family;
    }
  }

  // Fallback: normalized base prefix of model (stripping vendor prefix like "org/") or providerName
  const strippedModel = cleanModel.includes('/')
    ? cleanModel.slice(cleanModel.lastIndexOf('/') + 1)
    : cleanModel;
  const modelToken = strippedModel
    .toLowerCase()
    .split(/[-_:\s.]+/)
    .find((t) => t.length >= 2);
  if (modelToken) return modelToken;

  const nameToken = cleanName
    .toLowerCase()
    .replace(/[\s_-]+/g, '')
    .slice(0, 24);
  return nameToken || 'unknown';
}

/**
 * Produces a comparison key so semantically identical answers across different models
 * ("对" vs "正确", ["TCP","UDP"] vs ["UDP","TCP"], "A. 北京" vs "北京") match reliably.
 */
export function canonicalizeAnswerKey(
  answerParts: string[],
  questionType: QuestionType
): string {
  const parts = answerParts.map((p) => canonicalizePart(p, questionType)).filter(Boolean);
  if (parts.length === 0) return '';
  if (questionType === 'multiple') {
    return [...new Set(parts)].sort((a, b) => a.localeCompare(b)).join('|');
  }
  return parts.join('|');
}

export interface ConsensusTallyResult {
  isAgreed: boolean;
  participants: number;
  agreementRatio: number;
  leadingVote: ConsensusVote;
  winningGroup: ConsensusVote[];
}

export function tallyConsensusVotes(votes: ConsensusVote[]): ConsensusTallyResult {
  if (votes.length === 0) {
    throw new Error('Cannot tally empty consensus votes');
  }

  const groups = new Map<string, ConsensusVote[]>();
  for (const vote of votes) {
    const key = vote.canonicalKey || vote.answer;
    const list = groups.get(key) ?? [];
    list.push(vote);
    groups.set(key, list);
  }

  const sortedGroups = [...groups.values()].sort((a, b) => {
    if (b.length !== a.length) return b.length - a.length;
    const avgA = a.reduce((s, v) => s + v.confidence, 0) / a.length;
    const avgB = b.reduce((s, v) => s + v.confidence, 0) / b.length;
    return avgB - avgA;
  });

  const winningGroup = sortedGroups[0]!;
  const participants = votes.length;
  const agreementRatio = Number((winningGroup.length / participants).toFixed(3));

  // Unanimous for 2 models; strict majority (> 50%) for 3+ models
  const isAgreed =
    participants === 2
      ? winningGroup.length === 2
      : participants >= 3 && winningGroup.length > participants / 2;

  const leadingVote = [...winningGroup].sort((a, b) => b.confidence - a.confidence)[0]!;

  return {
    isAgreed,
    participants,
    agreementRatio,
    leadingVote,
    winningGroup
  };
}
