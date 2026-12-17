import { randomUUID } from 'node:crypto';
import type {
  BankCreateInput,
  BankDeduplicateResult,
  BankImportInput,
  BankImportResult,
  BankItem,
  BankListResponse,
  BankSource,
  BankUpdateInput,
  QuestionType
} from '@ocs-answer/shared';
import type { AppDatabase } from '../database.js';
import {
  cleanQuestionText,
  normalizeQuestion,
  normalizeQuestionType,
  parseOptions
} from '../../engine/sanitizer.js';
import { computeQuestionSimilarity } from '../../engine/similarity.js';

interface BankRow {
  id: string;
  question: string;
  normalized_question: string;
  type: string;
  options_json: string;
  answer: string;
  answer_parts_json: string;
  explanation: string;
  source: string;
  provider_name: string;
  confidence: number;
  hit_count: number;
  last_hit_at: string | null;
  created_at: string;
  updated_at: string;
}

function safeJsonArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

export interface BankMatchResult {
  item: BankItem;
  matchType: 'exact' | 'fuzzy';
  similarity: number;
}

function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      fields.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current.trim());
  return fields;
}

export class BankRepository {
  constructor(private readonly appDb: AppDatabase) {}

  private rowToItem(row: BankRow): BankItem {
    return {
      id: row.id,
      question: row.question,
      normalizedQuestion: row.normalized_question,
      type: row.type as QuestionType,
      options: safeJsonArray(row.options_json),
      answer: row.answer,
      answerParts: safeJsonArray(row.answer_parts_json),
      explanation: row.explanation,
      source: row.source as BankSource,
      providerName: row.provider_name,
      confidence: Number(row.confidence),
      hitCount: Number(row.hit_count),
      lastHitAt: row.last_hit_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  count(): number {
    const row = this.appDb.db.prepare('SELECT COUNT(*) AS cnt FROM question_bank').get() as {
      cnt: number;
    };
    return Number(row.cnt ?? 0);
  }

  getById(id: string): BankItem | null {
    const row = this.appDb.db
      .prepare('SELECT * FROM question_bank WHERE id = ?')
      .get(id) as unknown as BankRow | undefined;
    return row ? this.rowToItem(row) : null;
  }

  list(params: {
    q?: string;
    type?: string;
    source?: string;
    page?: number;
    pageSize?: number;
  }): BankListResponse {
    const page = Math.max(1, params.page ?? 1);
    const pageSize = Math.min(200, Math.max(1, params.pageSize ?? 20));
    const offset = (page - 1) * pageSize;

    const where: string[] = [];
    const args: Array<string | number> = [];

    if (params.q && params.q.trim()) {
      const like = `%${params.q.trim()}%`;
      where.push('(question LIKE ? OR answer LIKE ? OR normalized_question LIKE ?)');
      args.push(like, like, `%${normalizeQuestion(params.q)}%`);
    }
    if (params.type && params.type !== 'all') {
      where.push('type = ?');
      args.push(params.type);
    }
    if (params.source && params.source !== 'all') {
      where.push('source = ?');
      args.push(params.source);
    }

    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const countRow = this.appDb.db
      .prepare(`SELECT COUNT(*) AS cnt FROM question_bank ${whereSql}`)
      .get(...args) as { cnt: number };

    const rows = this.appDb.db
      .prepare(
        `SELECT * FROM question_bank ${whereSql} ORDER BY updated_at DESC, hit_count DESC LIMIT ? OFFSET ?`
      )
      .all(...args, pageSize, offset) as unknown as BankRow[];

    return {
      items: rows.map((r) => this.rowToItem(r)),
      total: Number(countRow.cnt ?? 0),
      page,
      pageSize
    };
  }

  listAll(): BankItem[] {
    const rows = this.appDb.db
      .prepare('SELECT * FROM question_bank ORDER BY updated_at DESC')
      .all() as unknown as BankRow[];
    return rows.map((r) => this.rowToItem(r));
  }

  create(input: BankCreateInput, normalizedQuestionOverride?: string): BankItem {
    const id = randomUUID();
    const now = new Date().toISOString();
    const cleanQ = cleanQuestionText(input.question);
    const normQ = normalizedQuestionOverride || normalizeQuestion(cleanQ);
    const answerParts =
      input.answerParts && input.answerParts.length > 0
        ? input.answerParts
        : input.answer
            .split('#')
            .map((s) => s.trim())
            .filter(Boolean);

    this.appDb.db
      .prepare(
        `INSERT INTO question_bank (
          id, question, normalized_question, type, options_json, answer,
          answer_parts_json, explanation, source, provider_name, confidence,
          hit_count, last_hit_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?)`
      )
      .run(
        id,
        cleanQ,
        normQ,
        input.type,
        JSON.stringify(input.options ?? []),
        input.answer.trim(),
        JSON.stringify(answerParts),
        input.explanation ?? '',
        input.source ?? 'manual',
        input.providerName ?? '',
        input.confidence ?? 1,
        now,
        now
      );

    return this.getById(id)!;
  }

  update(id: string, patch: BankUpdateInput): BankItem | null {
    const existing = this.getById(id);
    if (!existing) return null;

    const question = patch.question !== undefined ? cleanQuestionText(patch.question) : existing.question;
    const normalizedQuestion =
      patch.question !== undefined ? normalizeQuestion(question) : existing.normalizedQuestion;
    const answer = patch.answer !== undefined ? patch.answer.trim() : existing.answer;
    const answerParts =
      patch.answerParts !== undefined
        ? patch.answerParts
        : patch.answer !== undefined
          ? answer
              .split('#')
              .map((s) => s.trim())
              .filter(Boolean)
          : existing.answerParts;
    const now = new Date().toISOString();

    this.appDb.db
      .prepare(
        `UPDATE question_bank SET
          question = ?, normalized_question = ?, type = ?, options_json = ?,
          answer = ?, answer_parts_json = ?, explanation = ?, source = ?,
          provider_name = ?, confidence = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        question,
        normalizedQuestion,
        patch.type ?? existing.type,
        JSON.stringify(patch.options ?? existing.options),
        answer,
        JSON.stringify(answerParts),
        patch.explanation ?? existing.explanation,
        patch.source ?? existing.source,
        patch.providerName ?? existing.providerName,
        patch.confidence ?? existing.confidence,
        now,
        id
      );

    return this.getById(id);
  }

  delete(id: string): boolean {
    const res = this.appDb.db.prepare('DELETE FROM question_bank WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  findExact(normalizedQuestion: string, questionType: QuestionType): BankItem | null {
    if (!normalizedQuestion) return null;
    let rows = this.appDb.db
      .prepare(
        'SELECT * FROM question_bank WHERE normalized_question = ? ORDER BY confidence DESC, hit_count DESC, updated_at DESC'
      )
      .all(normalizedQuestion) as unknown as BankRow[];

    // Cross-bridge cache sharing: when querying by unique image URL without fetching bytes
    // (e.g. cacheOnly probe), match rows cached with the same URL + `#img:<sha256>` suffix.
    if (
      rows.length === 0 &&
      !normalizedQuestion.includes('#img:') &&
      normalizedQuestion.length >= 28 &&
      /^https?\/\//.test(normalizedQuestion)
    ) {
      rows = this.appDb.db
        .prepare(
          'SELECT * FROM question_bank WHERE normalized_question LIKE ? ORDER BY confidence DESC, hit_count DESC, updated_at DESC LIMIT 5'
        )
        .all(`${normalizedQuestion}#img:%`) as unknown as BankRow[];
    }

    if (rows.length === 0) return null;
    if (questionType !== 'unknown') {
      const sameType = rows.find((r) => r.type === questionType);
      if (sameType) return this.rowToItem(sameType);
      const unknownType = rows.find((r) => r.type === 'unknown');
      if (unknownType) return this.rowToItem(unknownType);
    }
    return this.rowToItem(rows[0]!);
  }

  findBestMatch(
    normalizedQuestion: string,
    questionType: QuestionType,
    fuzzyEnabled: boolean,
    fuzzyThreshold: number
  ): BankMatchResult | null {
    const exact = this.findExact(normalizedQuestion, questionType);
    if (exact) {
      return { item: exact, matchType: 'exact', similarity: 1 };
    }

    if (!fuzzyEnabled || !normalizedQuestion || normalizedQuestion.length < 4) {
      return null;
    }

    // Filter by reasonable length bounds in SQL for fast scanning
    const minLen = Math.max(2, Math.floor(normalizedQuestion.length * 0.5));
    const maxLen = Math.ceil(normalizedQuestion.length * 1.8);
    const candidates = this.appDb.db
      .prepare(
        `SELECT * FROM question_bank
         WHERE LENGTH(normalized_question) BETWEEN ? AND ?
         ORDER BY hit_count DESC, updated_at DESC
         LIMIT 1500`
      )
      .all(minLen, maxLen) as unknown as BankRow[];

    let bestItem: BankItem | null = null;
    let bestScore = 0;

    for (const row of candidates) {
      if (questionType !== 'unknown' && row.type !== 'unknown' && row.type !== questionType) {
        continue;
      }
      const score = computeQuestionSimilarity(normalizedQuestion, row.normalized_question);
      if (score >= fuzzyThreshold && score > bestScore) {
        bestScore = score;
        bestItem = this.rowToItem(row);
      }
    }

    if (!bestItem) return null;
    return { item: bestItem, matchType: 'fuzzy', similarity: bestScore };
  }

  recordHit(id: string): void {
    const now = new Date().toISOString();
    this.appDb.db
      .prepare('UPDATE question_bank SET hit_count = hit_count + 1, last_hit_at = ? WHERE id = ?')
      .run(now, id);
  }

  upsertAutoCache(input: {
    question: string;
    normalizedQuestion?: string;
    type: QuestionType;
    options: string[];
    answer: string;
    answerParts: string[];
    explanation: string;
    providerName: string;
    confidence: number;
  }): { cached: boolean; item: BankItem } {
    const cleanQ = cleanQuestionText(input.question);
    const normQ = input.normalizedQuestion || normalizeQuestion(cleanQ);
    const existing = this.findExact(normQ, input.type);
    if (existing) {
      // Do not overwrite manual high-trust entries with auto-cache
      if (existing.source === 'manual') {
        return { cached: false, item: existing };
      }
      const updated = this.update(existing.id, {
        answer: input.answer,
        answerParts: input.answerParts,
        explanation: input.explanation || existing.explanation,
        providerName: input.providerName,
        confidence: Math.max(existing.confidence, input.confidence),
        options: input.options.length > 0 ? input.options : existing.options
      });
      return { cached: true, item: updated ?? existing };
    }

    const created = this.create(
      {
        question: cleanQ,
        type: input.type,
        options: input.options,
        answer: input.answer,
        answerParts: input.answerParts,
        explanation: input.explanation,
        source: 'auto_cache',
        providerName: input.providerName,
        confidence: input.confidence
      },
      normQ
    );
    return { cached: true, item: created };
  }

  /**
   * Archives verified answers hit by an external userscript's native question bank.
   * Preserves manually curated 'manual' entries (when non-empty) and existing hit_count.
   */
  upsertPluginSync(input: {
    question: string;
    normalizedQuestion?: string;
    type: QuestionType;
    options: string[];
    answer: string;
    answerParts: string[];
    sourceLabel?: string;
  }): { id: string; created: boolean; skippedManual: boolean; item: BankItem } {
    const cleanQ = cleanQuestionText(input.question);
    const normQ = input.normalizedQuestion || normalizeQuestion(cleanQ);
    const providerLabel = (input.sourceLabel ?? '').trim() || '外部脚本同步';
    const existing = this.findExact(normQ, input.type);

    if (existing) {
      if (existing.source === 'manual' && existing.answer.trim().length > 0) {
        return { id: existing.id, created: false, skippedManual: true, item: existing };
      }
      const updated = this.update(existing.id, {
        question: cleanQ || existing.question,
        type: input.type !== 'unknown' ? input.type : existing.type,
        options: input.options.length > 0 ? input.options : existing.options,
        answer: input.answer,
        answerParts: input.answerParts,
        explanation: existing.explanation || '由外部答题脚本原题库命中自动沉淀',
        source: 'plugin_sync',
        providerName: providerLabel,
        confidence: Math.max(existing.confidence, 0.98)
      });
      const finalItem = updated ?? existing;
      return { id: finalItem.id, created: false, skippedManual: false, item: finalItem };
    }

    const created = this.create(
      {
        question: cleanQ,
        type: input.type,
        options: input.options,
        answer: input.answer,
        answerParts: input.answerParts,
        explanation: '由外部答题脚本原题库命中自动沉淀',
        source: 'plugin_sync',
        providerName: providerLabel,
        confidence: 0.98
      },
      normQ
    );
    return { id: created.id, created: true, skippedManual: false, item: created };
  }

  importItems(input: BankImportInput): BankImportResult {
    let parsedItems: Array<{
      question: string;
      type?: string;
      options?: string[] | string;
      answer: string;
      explanation?: string;
      confidence?: number;
    }> = [];
    const errors: string[] = [];

    if (input.items && input.items.length > 0) {
      parsedItems = input.items;
    } else if (input.rawText && input.rawText.trim()) {
      if (input.format === 'csv') {
        const lines = input.rawText
          .replace(/\r\n?/g, '\n')
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean);
        if (lines.length === 0) {
          return { imported: 0, updated: 0, skipped: 0, failed: 0, errors: ['CSV 内容为空'] };
        }
        const firstCols = parseCsvLine(lines[0]!).map((h) => h.toLowerCase());
        const hasHeader =
          firstCols.includes('question') ||
          firstCols.includes('title') ||
          firstCols.includes('题目');
        const startIdx = hasHeader ? 1 : 0;

        for (let i = startIdx; i < lines.length; i++) {
          const cols = parseCsvLine(lines[i]!);
          const q = cols[0] ?? '';
          const a = cols[1] ?? '';
          const t = cols[2] ?? 'unknown';
          const opts = cols[3] ?? '';
          const exp = cols[4] ?? '';
          if (!q || !a) {
            errors.push(`第 ${i + 1} 行缺少题目或答案`);
            continue;
          }
          parsedItems.push({
            question: q,
            answer: a,
            type: t,
            options: opts,
            explanation: exp
          });
        }
      } else {
        try {
          const json = JSON.parse(input.rawText);
          const arr = Array.isArray(json)
            ? json
            : json && typeof json === 'object' && Array.isArray((json as { items?: unknown }).items)
              ? (json as { items: unknown[] }).items
              : null;
          if (!arr) {
            return {
              imported: 0,
              updated: 0,
              skipped: 0,
              failed: 1,
              errors: ['JSON 必须是题目数组或包含 items 数组的对象']
            };
          }
          for (let i = 0; i < arr.length; i++) {
            const raw = arr[i] as Record<string, unknown>;
            const question = String(raw?.question ?? raw?.title ?? '').trim();
            const answer = String(raw?.answer ?? '').trim();
            if (!question || !answer) {
              errors.push(`第 ${i + 1} 条缺少 question 或 answer`);
              continue;
            }
            parsedItems.push({
              question,
              answer,
              type: raw?.type ? String(raw.type) : undefined,
              options: (raw?.options as string[] | string | undefined) ?? undefined,
              explanation: raw?.explanation ? String(raw.explanation) : undefined,
              confidence: typeof raw?.confidence === 'number' ? raw.confidence : undefined
            });
          }
        } catch (err) {
          return {
            imported: 0,
            updated: 0,
            skipped: 0,
            failed: 1,
            errors: [`JSON 解析失败: ${err instanceof Error ? err.message : String(err)}`]
          };
        }
      }
    }

    let imported = 0;
    let updated = 0;
    let skipped = 0;
    const failed = errors.length;

    this.appDb.transaction(() => {
      for (const item of parsedItems) {
        const parsedOpts = parseOptions(item.options).map((o) => o.text);
        const type = normalizeQuestionType(item.type, parseOptions(item.options));
        const cleanQ = cleanQuestionText(item.question);
        const normQ = normalizeQuestion(cleanQ);
        const existing = this.findExact(normQ, type);

        if (existing) {
          if (input.mode === 'overwrite') {
            this.update(existing.id, {
              question: cleanQ,
              type,
              options: parsedOpts.length > 0 ? parsedOpts : existing.options,
              answer: item.answer,
              explanation: item.explanation ?? existing.explanation,
              confidence: item.confidence ?? existing.confidence
            });
            updated++;
          } else {
            skipped++;
          }
        } else {
          this.create({
            question: cleanQ,
            type,
            options: parsedOpts,
            answer: item.answer,
            explanation: item.explanation ?? '',
            source: 'import',
            providerName: '',
            confidence: item.confidence ?? 1
          });
          imported++;
        }
      }
    });

    return { imported, updated, skipped, failed, errors };
  }

  deduplicate(): BankDeduplicateResult {
    const rows = this.appDb.db
      .prepare(
        `SELECT id, normalized_question, type, source, confidence, hit_count, updated_at
         FROM question_bank
         ORDER BY
           CASE source WHEN 'manual' THEN 0 WHEN 'plugin_sync' THEN 1 WHEN 'import' THEN 2 ELSE 3 END ASC,
           confidence DESC,
           hit_count DESC,
           updated_at DESC`
      )
      .all() as Array<{
      id: string;
      normalized_question: string;
      type: string;
    }>;

    const seen = new Set<string>();
    const toDelete: string[] = [];

    for (const row of rows) {
      const key = `${row.normalized_question}::${row.type}`;
      if (seen.has(key)) {
        toDelete.push(row.id);
      } else {
        seen.add(key);
      }
    }

    if (toDelete.length > 0) {
      const del = this.appDb.db.prepare('DELETE FROM question_bank WHERE id = ?');
      this.appDb.transaction(() => {
        for (const id of toDelete) {
          del.run(id);
        }
      });
    }

    return {
      removed: toDelete.length,
      remaining: this.count()
    };
  }
}
