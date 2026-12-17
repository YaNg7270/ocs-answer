/**
 * Fast, language-agnostic (Chinese + English) text similarity helpers
 * for Tier-1 local question bank fuzzy matching.
 */

function bigrams(input: string): Map<string, number> {
  const map = new Map<string, number>();
  if (input.length < 2) {
    if (input.length === 1) {
      map.set(input, 1);
    }
    return map;
  }
  for (let i = 0; i < input.length - 1; i++) {
    const gram = input.slice(i, i + 2);
    map.set(gram, (map.get(gram) ?? 0) + 1);
  }
  return map;
}

export function diceSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  if (!a || !b) return 0;
  if (a.length < 2 || b.length < 2) {
    return a === b ? 1 : 0;
  }

  const mapA = bigrams(a);
  const mapB = bigrams(b);
  let overlap = 0;
  let totalA = 0;
  let totalB = 0;

  for (const count of mapA.values()) totalA += count;
  for (const count of mapB.values()) totalB += count;

  for (const [gram, countA] of mapA.entries()) {
    const countB = mapB.get(gram);
    if (countB) {
      overlap += Math.min(countA, countB);
    }
  }

  return (2 * overlap) / (totalA + totalB);
}

export function levenshteinSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  const lenA = a.length;
  const lenB = b.length;
  if (lenA === 0 || lenB === 0) return 0;

  const maxLen = Math.max(lenA, lenB);
  // Early bailout if length difference alone makes similarity very low
  if (Math.abs(lenA - lenB) / maxLen > 0.65) {
    return 0;
  }

  // Cap very long strings to keep O(n*m) bounded
  const sa = lenA > 280 ? a.slice(0, 280) : a;
  const sb = lenB > 280 ? b.slice(0, 280) : b;
  const n = sa.length;
  const m = sb.length;

  let prev = new Uint16Array(m + 1);
  let curr = new Uint16Array(m + 1);
  for (let j = 0; j <= m; j++) {
    prev[j] = j;
  }

  for (let i = 1; i <= n; i++) {
    curr[0] = i;
    const chA = sa.charCodeAt(i - 1);
    for (let j = 1; j <= m; j++) {
      const cost = chA === sb.charCodeAt(j - 1) ? 0 : 1;
      const del = (prev[j] ?? 0) + 1;
      const ins = (curr[j - 1] ?? 0) + 1;
      const sub = (prev[j - 1] ?? 0) + cost;
      curr[j] = Math.min(del, ins, sub);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }

  const dist = prev[m] ?? Math.max(n, m);
  return Math.max(0, 1 - dist / Math.max(n, m));
}

function tokenize(text: string): Set<string> {
  // Split Latin words/numbers and CJK characters
  const tokens = text.match(/[a-z0-9]+|[\u4e00-\u9fff]/gi);
  return new Set((tokens ?? []).map((t) => t.toLowerCase()));
}

export function tokenOverlapSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  if (!a || !b) return 0;
  const setA = tokenize(a);
  const setB = tokenize(b);
  if (setA.size === 0 || setB.size === 0) return 0;
  let inter = 0;
  for (const t of setA) {
    if (setB.has(t)) inter++;
  }
  const union = setA.size + setB.size - inter;
  return union === 0 ? 0 : inter / union;
}

export function computeQuestionSimilarity(normA: string, normB: string): number {
  if (normA === normB) return 1;
  if (!normA || !normB) return 0;

  // Quick length ratio guard
  const minLen = Math.min(normA.length, normB.length);
  const maxLen = Math.max(normA.length, normB.length);
  if (minLen / maxLen < 0.45) {
    return 0;
  }

  const dice = diceSimilarity(normA, normB);
  // Fast pre-filter before Levenshtein
  if (dice < 0.45) {
    return dice;
  }
  const token = tokenOverlapSimilarity(normA, normB);
  const lev = levenshteinSimilarity(normA, normB);
  return Number((dice * 0.5 + lev * 0.3 + token * 0.2).toFixed(4));
}
