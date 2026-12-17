/**
 * Resilient single-pass JSON escape repair for LLM responses that embed raw LaTeX backslashes
 * (e.g. \begin{vmatrix}, \frac, \times, \lambda, \(, \\ row breaks) inside JSON strings.
 */

/**
 * Restores ASCII control characters that JSON.parse silently created when an LLM emitted
 * unescaped LaTeX commands like \begin (0x08), \frac (0x0c), \right (0x0d), \times (0x09).
 */
export function restoreLatexControlChars(str: string): string {
  return str
    .replace(/\x08(?=(?:egin|eta|ar|inom|matrix|ig|oldsymbol|mod)\b)/g, '\\b')
    .replace(/\x0c(?=(?:rac|orall|lat|rown)\b)/g, '\\f')
    .replace(/\x0d(?=(?:ight|ho|angle|ightarrow|m)\b)/g, '\\r')
    .replace(/\x09(?=(?:imes|ext|extbf|extrm|heta|o|an|au|ilde|riangle|frac|op)\b)/g, '\\t');
}

/**
 * Single-pass tokenizer that preserves valid JSON escape pairs (including \\ followed by space)
 * as atomic tokens while escaping colliding LaTeX commands (\begin, \frac, \times, \neq, \right)
 * and invalid JSON escapes (\( \) \{ \} \lambda \det \sqrt \cdot).
 */
export function repairJsonLatexEscapes(raw: string): string {
  // Single-pass scan handling both valid/colliding escapes and arbitrary invalid backslashes
  return raw.replace(
    /\\(?:(["\\/])|(u[0-9a-fA-F]{4})|((?:begin|beta|bar|binom|bmatrix|big|boldsymbol|bmod|frac|forall|flat|frown|neq|nu|nabla|notin|norm|natural|right|rho|rangle|rightarrow|Rightarrow|rm|times|text|textbf|textrm|theta|to|tan|tau|tilde|triangle|tfrac|top)\b)|([bfnrt])|)/g,
    (full, simpleEsc, unicodeEsc, latexCmd, wsEsc) => {
      if (simpleEsc || unicodeEsc || wsEsc) {
        return full;
      }
      if (latexCmd) {
        return `\\\\${latexCmd}`;
      }
      return '\\\\';
    }
  );
}

function deepRestoreStrings(value: unknown): unknown {
  if (typeof value === 'string') {
    return restoreLatexControlChars(value);
  }
  if (Array.isArray(value)) {
    return value.map(deepRestoreStrings);
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = deepRestoreStrings(v);
    }
    return out;
  }
  return value;
}

function tryParseCandidate(candidate: string): Record<string, unknown> | null {
  if (!candidate) return null;
  for (const attempt of [candidate, repairJsonLatexEscapes(candidate)]) {
    try {
      const parsed = JSON.parse(attempt);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return deepRestoreStrings(parsed) as Record<string, unknown>;
      }
    } catch {
      // try repaired variant
    }
  }
  return null;
}

export function parseLlmJsonObject(rawText: string): Record<string, unknown> | null {
  const cleaned = rawText.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  if (!cleaned) return null;

  // 1. Direct
  const direct = tryParseCandidate(cleaned);
  if (direct) return direct;

  // 2. Markdown ```json ... ``` fence
  const fenceMatches = [...cleaned.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)];
  for (const m of fenceMatches) {
    if (m[1]) {
      const parsed = tryParseCandidate(m[1].trim());
      if (parsed) return parsed;
    }
  }

  // 3. Outermost braces
  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    const parsed = tryParseCandidate(cleaned.slice(firstBrace, lastBrace + 1));
    if (parsed) return parsed;
  }

  return null;
}
