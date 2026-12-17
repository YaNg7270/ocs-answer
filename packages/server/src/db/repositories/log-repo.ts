import { randomUUID } from 'node:crypto';
import type {
  ConsensusTrace,
  DashboardStats,
  HitSource,
  MathSandboxTrace,
  QueryAttemptTrace,
  QueryLogItem,
  QueryLogListResponse,
  QueryStatus,
  QueryTransport,
  QuestionType,
  SearchTrace,
  VisionTranscriptionTrace
} from '@ocs-answer/shared';
import type { AppDatabase } from '../database.js';

interface QueryLogRow {
  id: string;
  raw_question: string;
  normalized_question: string;
  question_type: string;
  options_json: string;
  source_ip: string;
  transport: string;
  status: string;
  hit_source: string;
  provider_id: string | null;
  provider_name: string | null;
  answer: string;
  answer_parts_json: string;
  confidence: number;
  explanation: string;
  latency_ms: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  attempts_json: string;
  vision_trace_json?: string;
  math_trace_json?: string;
  consensus_json?: string;
  search_trace_json?: string;
  error_message: string;
  created_at: string;
}

function safeJson<T>(raw: string | undefined | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export interface CreateLogInput {
  id?: string;
  rawQuestion: string;
  normalizedQuestion: string;
  questionType: QuestionType;
  options: string[];
  sourceIp: string;
  transport: QueryTransport;
  status: QueryStatus;
  hitSource: HitSource;
  providerId: string | null;
  providerName: string | null;
  answer: string;
  answerParts: string[];
  confidence: number;
  explanation: string;
  latencyMs: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  attempts: QueryAttemptTrace[];
  visionTrace?: VisionTranscriptionTrace | null;
  mathTrace?: MathSandboxTrace | null;
  consensus?: ConsensusTrace | null;
  searchTrace?: SearchTrace | null;
  errorMessage: string;
  createdAt?: string;
}

export class LogRepository {
  constructor(private readonly appDb: AppDatabase) {}

  private rowToItem(row: QueryLogRow): QueryLogItem {
    return {
      id: row.id,
      rawQuestion: row.raw_question,
      normalizedQuestion: row.normalized_question,
      questionType: row.question_type as QuestionType,
      options: safeJson<string[]>(row.options_json, []),
      sourceIp: row.source_ip,
      transport: row.transport as QueryLogItem['transport'],
      status: row.status as QueryStatus,
      hitSource: row.hit_source as HitSource,
      providerId: row.provider_id,
      providerName: row.provider_name,
      answer: row.answer,
      answerParts: safeJson<string[]>(row.answer_parts_json, []),
      confidence: Number(row.confidence),
      explanation: row.explanation,
      latencyMs: Number(row.latency_ms),
      promptTokens: Number(row.prompt_tokens),
      completionTokens: Number(row.completion_tokens),
      totalTokens: Number(row.total_tokens),
      attempts: safeJson<QueryAttemptTrace[]>(row.attempts_json, []),
      visionTrace: safeJson<VisionTranscriptionTrace | null>(row.vision_trace_json, null),
      mathTrace: safeJson<MathSandboxTrace | null>(row.math_trace_json, null),
      consensus: safeJson<ConsensusTrace | null>(row.consensus_json, null),
      searchTrace: safeJson<SearchTrace | null>(row.search_trace_json, null),
      errorMessage: row.error_message,
      createdAt: row.created_at
    };
  }

  insert(input: CreateLogInput): QueryLogItem {
    const id = input.id ?? randomUUID();
    const createdAt = input.createdAt ?? new Date().toISOString();

    this.appDb.db
      .prepare(
        `INSERT INTO query_logs (
          id, raw_question, normalized_question, question_type, options_json,
          source_ip, transport, status, hit_source, provider_id, provider_name,
          answer, answer_parts_json, confidence, explanation, latency_ms,
          prompt_tokens, completion_tokens, total_tokens, attempts_json,
          vision_trace_json, math_trace_json, consensus_json, search_trace_json,
          error_message, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.rawQuestion,
        input.normalizedQuestion,
        input.questionType,
        JSON.stringify(input.options),
        input.sourceIp,
        input.transport,
        input.status,
        input.hitSource,
        input.providerId,
        input.providerName,
        input.answer,
        JSON.stringify(input.answerParts),
        input.confidence,
        input.explanation,
        Math.max(0, Math.round(input.latencyMs)),
        input.promptTokens,
        input.completionTokens,
        input.totalTokens,
        JSON.stringify(input.attempts),
        input.visionTrace ? JSON.stringify(input.visionTrace) : '',
        input.mathTrace ? JSON.stringify(input.mathTrace) : '',
        input.consensus ? JSON.stringify(input.consensus) : '',
        input.searchTrace ? JSON.stringify(input.searchTrace) : '',
        input.errorMessage,
        createdAt
      );

    return this.getById(id)!;
  }

  getById(id: string): QueryLogItem | null {
    const row = this.appDb.db
      .prepare('SELECT * FROM query_logs WHERE id = ?')
      .get(id) as unknown as QueryLogRow | undefined;
    return row ? this.rowToItem(row) : null;
  }

  list(params: {
    q?: string;
    status?: string;
    hitSource?: string;
    transport?: string;
    providerId?: string;
    page?: number;
    pageSize?: number;
  }): QueryLogListResponse {
    const page = Math.max(1, params.page ?? 1);
    const pageSize = Math.min(200, Math.max(1, params.pageSize ?? 25));
    const offset = (page - 1) * pageSize;

    const where: string[] = [];
    const args: Array<string | number> = [];

    if (params.q && params.q.trim()) {
      const like = `%${params.q.trim()}%`;
      where.push('(raw_question LIKE ? OR answer LIKE ? OR provider_name LIKE ?)');
      args.push(like, like, like);
    }
    if (params.status && params.status !== 'all') {
      where.push('status = ?');
      args.push(params.status);
    }
    if (params.hitSource && params.hitSource !== 'all') {
      where.push('hit_source = ?');
      args.push(params.hitSource);
    }
    if (params.transport && params.transport !== 'all') {
      where.push('transport = ?');
      args.push(params.transport);
    }
    if (params.providerId && params.providerId !== 'all') {
      where.push('provider_id = ?');
      args.push(params.providerId);
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const countRow = this.appDb.db
      .prepare(`SELECT COUNT(*) AS cnt FROM query_logs ${whereSql}`)
      .get(...args) as { cnt: number };

    const rows = this.appDb.db
      .prepare(
        `SELECT * FROM query_logs ${whereSql} ORDER BY created_at DESC LIMIT ? OFFSET ?`
      )
      .all(...args, pageSize, offset) as unknown as QueryLogRow[];

    return {
      items: rows.map((r) => this.rowToItem(r)),
      total: Number(countRow.cnt ?? 0),
      page,
      pageSize
    };
  }

  clear(olderThanDays?: number): number {
    if (olderThanDays !== undefined && olderThanDays > 0) {
      const cutoff = new Date(Date.now() - olderThanDays * 86_400_000).toISOString();
      const res = this.appDb.db
        .prepare('DELETE FROM query_logs WHERE created_at < ?')
        .run(cutoff);
      return Number(res.changes);
    }
    const res = this.appDb.db.prepare('DELETE FROM query_logs').run();
    return Number(res.changes);
  }

  getDashboardStats(bankCount: number, providerCounts: { total: number; enabled: number }): DashboardStats {
    const agg = this.appDb.db
      .prepare(
        `SELECT
          COUNT(*) AS total,
          COALESCE(SUM(CASE WHEN status IN ('hit_exact','hit_fuzzy','provider_success') THEN 1 ELSE 0 END), 0) AS hits,
          COALESCE(SUM(CASE WHEN status IN ('hit_exact','hit_fuzzy') THEN 1 ELSE 0 END), 0) AS local_hits,
          COALESCE(SUM(CASE WHEN status = 'provider_success' THEN 1 ELSE 0 END), 0) AS provider_hits,
          COALESCE(SUM(CASE WHEN status = 'not_found' THEN 1 ELSE 0 END), 0) AS not_found,
          COALESCE(SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END), 0) AS errors,
          COALESCE(AVG(latency_ms), 0) AS avg_latency,
          COALESCE(SUM(total_tokens), 0) AS total_tokens
        FROM query_logs`
      )
      .get() as Record<string, number>;

    const totalQueries = Number(agg.total ?? 0);
    const hitCount = Number(agg.hits ?? 0);
    const localCacheHits = Number(agg.local_hits ?? 0);
    const providerHits = Number(agg.provider_hits ?? 0);
    const notFoundCount = Number(agg.not_found ?? 0);
    const errorCount = Number(agg.errors ?? 0);
    const avgLatencyMs = Math.round(Number(agg.avg_latency ?? 0));
    const totalTokens = Number(agg.total_tokens ?? 0);

    // Median latency across most recent 500 queries
    const latencies = (
      this.appDb.db
        .prepare('SELECT latency_ms FROM query_logs ORDER BY created_at DESC LIMIT 500')
        .all() as Array<{ latency_ms: number }>
    )
      .map((r) => Number(r.latency_ms))
      .sort((a, b) => a - b);

    const medianLatencyMs =
      latencies.length === 0
        ? 0
        : latencies.length % 2 === 1
          ? latencies[Math.floor(latencies.length / 2)]!
          : Math.round(
              ((latencies[latencies.length / 2 - 1] ?? 0) + (latencies[latencies.length / 2] ?? 0)) / 2
            );

    const since24h = new Date(Date.now() - 24 * 3_600_000).toISOString();
    const hourlyRows = this.appDb.db
      .prepare(
        `SELECT
          substr(created_at, 1, 13) || ':00:00Z' AS hour,
          COUNT(*) AS total,
          COALESCE(SUM(CASE WHEN status IN ('hit_exact','hit_fuzzy','provider_success') THEN 1 ELSE 0 END), 0) AS hits,
          COALESCE(SUM(CASE WHEN status IN ('hit_exact','hit_fuzzy') THEN 1 ELSE 0 END), 0) AS local_hits,
          COALESCE(AVG(latency_ms), 0) AS avg_latency
         FROM query_logs
         WHERE created_at >= ?
         GROUP BY substr(created_at, 1, 13)
         ORDER BY hour ASC`
      )
      .all(since24h) as Array<{
      hour: string;
      total: number;
      hits: number;
      local_hits: number;
      avg_latency: number;
    }>;

    const providerRows = this.appDb.db
      .prepare(
        `SELECT
          COALESCE(provider_id, 'unknown') AS provider_id,
          COALESCE(provider_name, '未知来源') AS provider_name,
          COUNT(*) AS total,
          COALESCE(SUM(CASE WHEN status = 'provider_success' THEN 1 ELSE 0 END), 0) AS successes,
          COALESCE(AVG(latency_ms), 0) AS avg_latency,
          COALESCE(SUM(total_tokens), 0) AS total_tokens
         FROM query_logs
         WHERE provider_id IS NOT NULL
         GROUP BY provider_id, provider_name
         ORDER BY total DESC`
      )
      .all() as Array<{
      provider_id: string;
      provider_name: string;
      total: number;
      successes: number;
      avg_latency: number;
      total_tokens: number;
    }>;

    return {
      totalQueries,
      hitCount,
      hitRate: totalQueries > 0 ? Number((hitCount / totalQueries).toFixed(4)) : 0,
      localCacheHits,
      localCacheRatio: totalQueries > 0 ? Number((localCacheHits / totalQueries).toFixed(4)) : 0,
      providerHits,
      notFoundCount,
      errorCount,
      avgLatencyMs,
      medianLatencyMs,
      totalTokens,
      bankCount,
      enabledProviderCount: providerCounts.enabled,
      totalProviderCount: providerCounts.total,
      hourlySeries: hourlyRows.map((r) => ({
        hour: r.hour,
        total: Number(r.total),
        hits: Number(r.hits),
        localHits: Number(r.local_hits),
        avgLatencyMs: Math.round(Number(r.avg_latency))
      })),
      providerBreakdown: providerRows.map((r) => ({
        providerId: r.provider_id,
        providerName: r.provider_name,
        total: Number(r.total),
        successes: Number(r.successes),
        avgLatencyMs: Math.round(Number(r.avg_latency)),
        totalTokens: Number(r.total_tokens)
      }))
    };
  }
}
