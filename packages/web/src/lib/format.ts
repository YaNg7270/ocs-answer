export function formatDuration(ms: number | null | undefined): string {
  if (ms == null || Number.isNaN(ms)) return '-';
  if (ms < 1) return '<1 ms';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

export function formatPercent(value: number | null | undefined, digits = 1): string {
  if (value == null || Number.isNaN(value)) return '0%';
  const normalized = value <= 1 && value >= 0 ? value * 100 : value;
  return `${normalized.toFixed(digits)}%`;
}

export function formatTimeClock(input: string | number | Date | null | undefined): string {
  if (!input) return '-';
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return '-';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function formatDateTime(input: string | number | Date | null | undefined): string {
  if (!input) return '-';
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return '-';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day} ${formatTimeClock(d)}`;
}

export function formatRelativeTime(input: string | number | Date | null | undefined): string {
  if (!input) return '-';
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return '-';
  const diffSec = Math.floor((Date.now() - d.getTime()) / 1000);
  if (diffSec < 5) return '刚刚';
  if (diffSec < 60) return `${diffSec} 秒前`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 小时前`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 30) return `${diffDay} 天前`;
  return formatDateTime(d);
}

const QUESTION_TYPE_MAP: Record<string, string> = {
  single: '单选题',
  multiple: '多选题',
  judgement: '判断题',
  completion: '填空题',
  unknown: '未分类',
};

export function getQuestionTypeLabel(type: string | null | undefined): string {
  if (!type) return '未分类';
  return QUESTION_TYPE_MAP[type] ?? type;
}

export type JsonTokenType = 'key' | 'string' | 'number' | 'boolean' | 'null' | 'punct' | 'plain';

export interface JsonToken {
  type: JsonTokenType;
  value: string;
}

const JSON_TOKEN_REGEX =
  /("(?:\\u[a-fA-F0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(?:true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?|[{}\[\],:])/g;

export function tokenizeJson(source: string): JsonToken[] {
  const tokens: JsonToken[] = [];
  let lastIndex = 0;

  for (const match of source.matchAll(JSON_TOKEN_REGEX)) {
    const index = match.index ?? 0;
    if (index > lastIndex) {
      tokens.push({ type: 'plain', value: source.slice(lastIndex, index) });
    }
    const raw = match[0];
    if (raw.startsWith('"')) {
      if (raw.endsWith(':')) {
        const colonIdx = raw.lastIndexOf(':');
        tokens.push({ type: 'key', value: raw.slice(0, colonIdx) });
        tokens.push({ type: 'punct', value: raw.slice(colonIdx) });
      } else {
        tokens.push({ type: 'string', value: raw });
      }
    } else if (raw === 'true' || raw === 'false') {
      tokens.push({ type: 'boolean', value: raw });
    } else if (raw === 'null') {
      tokens.push({ type: 'null', value: raw });
    } else if (/^[{}\[\],:]$/.test(raw)) {
      tokens.push({ type: 'punct', value: raw });
    } else {
      tokens.push({ type: 'number', value: raw });
    }
    lastIndex = index + raw.length;
  }

  if (lastIndex < source.length) {
    tokens.push({ type: 'plain', value: source.slice(lastIndex) });
  }
  return tokens;
}
