import { randomUUID } from 'node:crypto';
import {
  inferModelSupportsVision,
  type ProviderCreateInput,
  type ProviderDto,
  type ProviderKind,
  type ProviderUpdateInput,
  type ReasoningEffort
} from '@ocs-answer/shared';
import type { AppDatabase } from '../database.js';
import type { SecretVault } from '../../security/crypto.js';
import { maskSecret } from '../../security/crypto.js';
import type { CircuitBreakerConfig, CircuitBreakerRegistry } from '../../engine/resilience.js';

export interface ProviderInternalRecord {
  id: string;
  name: string;
  kind: ProviderKind;
  enabled: boolean;
  priority: number;
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
  maxTokens: number;
  timeoutMs: number;
  enableNativeSearch: boolean;
  supportsVision: boolean;
  reasoningEffort: ReasoningEffort;
  headers: Record<string, string>;
  extra: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

interface ProviderRow {
  id: string;
  name: string;
  kind: string;
  enabled: number;
  priority: number;
  base_url: string;
  api_key_enc: string;
  model: string;
  temperature: number;
  max_tokens: number;
  timeout_ms: number;
  headers_json: string;
  extra_json: string;
  created_at: string;
  updated_at: string;
}

function safeJsonParse<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export class ProviderRepository {
  constructor(
    private readonly appDb: AppDatabase,
    private readonly vault: SecretVault
  ) {}

  private rowToInternal(row: ProviderRow): ProviderInternalRecord {
    let apiKey = '';
    if (row.api_key_enc) {
      try {
        apiKey = this.vault.decrypt(row.api_key_enc);
      } catch {
        apiKey = '';
      }
    }
    const extra = safeJsonParse<Record<string, unknown>>(row.extra_json, {});
    const kind = row.kind as ProviderKind;
    const supportsVision =
      typeof extra.supportsVision === 'boolean'
        ? extra.supportsVision
        : typeof extra.vision === 'boolean'
          ? extra.vision
          : inferModelSupportsVision(row.model, kind);
    const rawEffort = typeof extra.reasoningEffort === 'string' ? extra.reasoningEffort : 'auto';
    const reasoningEffort: ReasoningEffort =
      rawEffort === 'low' || rawEffort === 'medium' || rawEffort === 'high' ? rawEffort : 'auto';

    return {
      id: row.id,
      name: row.name,
      kind,
      enabled: row.enabled === 1,
      priority: Number(row.priority),
      baseUrl: row.base_url,
      apiKey,
      model: row.model,
      temperature: Number(row.temperature),
      maxTokens: Number(row.max_tokens),
      timeoutMs: Number(row.timeout_ms),
      enableNativeSearch: Boolean(extra.enableNativeSearch),
      supportsVision,
      reasoningEffort,
      headers: safeJsonParse<Record<string, string>>(row.headers_json, {}),
      extra,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  toDto(
    record: ProviderInternalRecord,
    breaker: CircuitBreakerRegistry,
    breakerConfig: CircuitBreakerConfig
  ): ProviderDto {
    return {
      id: record.id,
      name: record.name,
      kind: record.kind,
      enabled: record.enabled,
      priority: record.priority,
      baseUrl: record.baseUrl,
      apiKeyMasked: maskSecret(record.apiKey),
      hasApiKey: record.apiKey.trim().length > 0,
      model: record.model,
      temperature: record.temperature,
      maxTokens: record.maxTokens,
      timeoutMs: record.timeoutMs,
      enableNativeSearch: record.enableNativeSearch,
      supportsVision: record.supportsVision,
      reasoningEffort: record.reasoningEffort,
      headers: record.headers,
      extra: record.extra,
      circuitBreaker: breaker.getSnapshot(record.id, breakerConfig),
      createdAt: record.createdAt,
      updatedAt: record.updatedAt
    };
  }

  listInternal(enabledOnly = false): ProviderInternalRecord[] {
    const sql = enabledOnly
      ? 'SELECT * FROM providers WHERE enabled = 1 ORDER BY priority ASC, created_at ASC'
      : 'SELECT * FROM providers ORDER BY priority ASC, created_at ASC';
    const rows = this.appDb.db.prepare(sql).all() as unknown as ProviderRow[];
    return rows.map((row) => this.rowToInternal(row));
  }

  getByIdInternal(id: string): ProviderInternalRecord | null {
    const row = this.appDb.db
      .prepare('SELECT * FROM providers WHERE id = ?')
      .get(id) as unknown as ProviderRow | undefined;
    return row ? this.rowToInternal(row) : null;
  }

  count(): { total: number; enabled: number } {
    const row = this.appDb.db
      .prepare(
        'SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN enabled = 1 THEN 1 ELSE 0 END), 0) AS enabled FROM providers'
      )
      .get() as { total: number; enabled: number };
    return { total: Number(row.total ?? 0), enabled: Number(row.enabled ?? 0) };
  }

  create(input: ProviderCreateInput): ProviderInternalRecord {
    const id = randomUUID();
    const now = new Date().toISOString();
    const encryptedKey = input.apiKey ? this.vault.encrypt(input.apiKey) : '';

    // Auto-assign next priority if default 100 and providers already exist
    let priority = input.priority;
    if (priority === 100) {
      const maxRow = this.appDb.db
        .prepare('SELECT MAX(priority) AS max_p FROM providers')
        .get() as { max_p: number | null };
      if (maxRow.max_p !== null && maxRow.max_p !== undefined) {
        priority = Number(maxRow.max_p) + 10;
      } else {
        priority = 10;
      }
    }

    const resolvedSupportsVision =
      input.supportsVision !== undefined
        ? input.supportsVision
        : typeof input.extra?.supportsVision === 'boolean'
          ? input.extra.supportsVision
          : inferModelSupportsVision(input.model, input.kind);
    const resolvedReasoningEffort: ReasoningEffort = input.reasoningEffort ?? 'auto';
    const extraObj: Record<string, unknown> = {
      ...(input.extra ?? {}),
      enableNativeSearch: Boolean(input.enableNativeSearch ?? input.extra?.enableNativeSearch),
      supportsVision: resolvedSupportsVision,
      reasoningEffort: resolvedReasoningEffort
    };

    this.appDb.db
      .prepare(
        `INSERT INTO providers (
          id, name, kind, enabled, priority, base_url, api_key_enc, model,
          temperature, max_tokens, timeout_ms, headers_json, extra_json,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.name,
        input.kind,
        input.enabled ? 1 : 0,
        priority,
        input.baseUrl,
        encryptedKey,
        input.model,
        input.temperature,
        input.maxTokens,
        input.timeoutMs,
        JSON.stringify(input.headers ?? {}),
        JSON.stringify(extraObj),
        now,
        now
      );

    return this.getByIdInternal(id)!;
  }

  update(id: string, patch: ProviderUpdateInput): ProviderInternalRecord | null {
    const existing = this.getByIdInternal(id);
    if (!existing) return null;

    let nextApiKey = existing.apiKey;
    if (patch.clearApiKey) {
      nextApiKey = '';
    } else if (patch.apiKey !== undefined && patch.apiKey !== '') {
      // Only overwrite apiKey when caller sends a non-empty new key
      nextApiKey = patch.apiKey;
    }

    const nextExtra: Record<string, unknown> = {
      ...(patch.extra ?? existing.extra)
    };
    const nextEnableNativeSearch =
      patch.enableNativeSearch !== undefined
        ? patch.enableNativeSearch
        : patch.extra && 'enableNativeSearch' in patch.extra
          ? Boolean(patch.extra.enableNativeSearch)
          : existing.enableNativeSearch;
    const nextSupportsVision =
      patch.supportsVision !== undefined
        ? patch.supportsVision
        : patch.extra && typeof patch.extra.supportsVision === 'boolean'
          ? patch.extra.supportsVision
          : existing.supportsVision;
    const nextReasoningEffort: ReasoningEffort =
      patch.reasoningEffort ??
      (patch.extra && typeof patch.extra.reasoningEffort === 'string'
        ? (patch.extra.reasoningEffort as ReasoningEffort)
        : existing.reasoningEffort);
    nextExtra.enableNativeSearch = nextEnableNativeSearch;
    nextExtra.supportsVision = nextSupportsVision;
    nextExtra.reasoningEffort = nextReasoningEffort;

    const updated: ProviderInternalRecord = {
      ...existing,
      name: patch.name ?? existing.name,
      kind: patch.kind ?? existing.kind,
      enabled: patch.enabled ?? existing.enabled,
      priority: patch.priority ?? existing.priority,
      baseUrl: patch.baseUrl ?? existing.baseUrl,
      apiKey: nextApiKey,
      model: patch.model ?? existing.model,
      temperature: patch.temperature ?? existing.temperature,
      maxTokens: patch.maxTokens ?? existing.maxTokens,
      timeoutMs: patch.timeoutMs ?? existing.timeoutMs,
      enableNativeSearch: nextEnableNativeSearch,
      supportsVision: nextSupportsVision,
      reasoningEffort: nextReasoningEffort,
      headers: patch.headers ?? existing.headers,
      extra: nextExtra,
      updatedAt: new Date().toISOString()
    };

    const encryptedKey = updated.apiKey ? this.vault.encrypt(updated.apiKey) : '';

    this.appDb.db
      .prepare(
        `UPDATE providers SET
          name = ?, kind = ?, enabled = ?, priority = ?, base_url = ?,
          api_key_enc = ?, model = ?, temperature = ?, max_tokens = ?,
          timeout_ms = ?, headers_json = ?, extra_json = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        updated.name,
        updated.kind,
        updated.enabled ? 1 : 0,
        updated.priority,
        updated.baseUrl,
        encryptedKey,
        updated.model,
        updated.temperature,
        updated.maxTokens,
        updated.timeoutMs,
        JSON.stringify(updated.headers),
        JSON.stringify(updated.extra),
        updated.updatedAt,
        id
      );

    return this.getByIdInternal(id);
  }

  delete(id: string): boolean {
    const res = this.appDb.db.prepare('DELETE FROM providers WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  reorder(ids: string[]): ProviderInternalRecord[] {
    const now = new Date().toISOString();
    const stmt = this.appDb.db.prepare(
      'UPDATE providers SET priority = ?, updated_at = ? WHERE id = ?'
    );
    this.appDb.transaction(() => {
      ids.forEach((id, idx) => {
        stmt.run((idx + 1) * 10, now, id);
      });
    });
    return this.listInternal(false);
  }
}
