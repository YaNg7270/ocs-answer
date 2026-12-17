import {
  appSettingsSchema,
  type AppSettings,
  type AppSettingsUpdateInput
} from '@ocs-answer/shared';
import type { AppDatabase } from '../database.js';
import { DEFAULT_PROMPTS } from '../../engine/prompts.js';
import { maskSecret, type SecretVault } from '../../security/crypto.js';

const WEB_SEARCH_KEY_ENC_SETTING = 'webSearchApiKeyEnc';

export const DEFAULT_SETTINGS: AppSettings = {
  routingMode: 'priority',
  maxConcurrency: 6,
  defaultTimeoutMs: 15000,
  maxRetries: 2,
  retryBaseDelayMs: 400,
  circuitBreakerThreshold: 3,
  circuitBreakerCooldownMs: 60000,
  fuzzyMatchEnabled: true,
  fuzzyThreshold: 0.86,
  autoCacheEnabled: true,
  autoCacheMinConfidence: 0.8,
  accessToken: '',
  multiAnswerSeparator: '#',
  consensusMinModels: 2,
  consensusJudgeMode: 'strongest',
  consensusJudgeProviderId: '',
  consensusEarlyExit: true,
  consensusQuorum: 2,
  autoCacheOnlyOnConsensus: true,
  httpBankFirst: true,
  visionTranscribeEnabled: true,
  visionProviderId: '',
  mathSandboxEnabled: true,
  mathSandboxTimeoutMs: 3000,
  mathProviderId: '',
  mathPythonPath: 'python',
  webSearchMode: 'smart',
  webSearchEngine: 'free-web',
  webSearchApiKeyMasked: '',
  hasWebSearchApiKey: false,
  webSearchBaseUrl: '',
  webSearchMaxResults: 4,
  webSearchTimeoutMs: 5000,
  prompts: { ...DEFAULT_PROMPTS }
};

function maskWebSearchKey(secret: string): string {
  const trimmed = secret.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 6) return 'ws-****';
  const base = maskSecret(trimmed);
  if (base.includes('-****')) return base;
  return `ws-****${trimmed.slice(-4)}`;
}

export class SettingsRepository {
  private cached: AppSettings | null = null;
  private cachedWebSearchKey: string | null = null;

  constructor(
    private readonly appDb: AppDatabase,
    private readonly vault: SecretVault
  ) {}

  private loadWebSearchApiKey(): string {
    if (this.cachedWebSearchKey !== null) {
      return this.cachedWebSearchKey;
    }
    const row = this.appDb.db
      .prepare('SELECT value_json FROM settings WHERE key = ?')
      .get(WEB_SEARCH_KEY_ENC_SETTING) as { value_json: string } | undefined;

    if (!row) {
      this.cachedWebSearchKey = '';
      return '';
    }
    try {
      const enc = JSON.parse(row.value_json);
      if (typeof enc === 'string' && enc.length > 0) {
        this.cachedWebSearchKey = this.vault.decrypt(enc);
        return this.cachedWebSearchKey;
      }
    } catch {
      // Ignore corrupt secret
    }
    this.cachedWebSearchKey = '';
    return '';
  }

  getWebSearchApiKey(): string {
    return this.loadWebSearchApiKey();
  }

  get(): AppSettings {
    if (this.cached) {
      return this.cached;
    }

    const rows = this.appDb.db
      .prepare('SELECT key, value_json FROM settings')
      .all() as Array<{ key: string; value_json: string }>;

    const merged: Record<string, unknown> = {
      ...DEFAULT_SETTINGS,
      prompts: { ...DEFAULT_SETTINGS.prompts }
    };

    for (const row of rows) {
      if (
        row.key === WEB_SEARCH_KEY_ENC_SETTING ||
        row.key === 'webSearchApiKey' ||
        row.key === 'webSearchApiKeyMasked' ||
        row.key === 'hasWebSearchApiKey'
      ) {
        continue;
      }
      try {
        const val = JSON.parse(row.value_json);
        if (row.key === 'prompts' && val && typeof val === 'object') {
          merged.prompts = { ...DEFAULT_SETTINGS.prompts, ...(val as Record<string, string>) };
        } else {
          merged[row.key] = val;
        }
      } catch {
        // Ignore corrupt setting value and keep default
      }
    }

    const rawSearchKey = this.loadWebSearchApiKey();
    merged.webSearchApiKeyMasked = maskWebSearchKey(rawSearchKey);
    merged.hasWebSearchApiKey = rawSearchKey.trim().length > 0;

    const parsed = appSettingsSchema.safeParse(merged);
    this.cached = parsed.success
      ? parsed.data
      : {
          ...DEFAULT_SETTINGS,
          webSearchApiKeyMasked: maskWebSearchKey(rawSearchKey),
          hasWebSearchApiKey: rawSearchKey.trim().length > 0
        };
    return this.cached;
  }

  update(patch: AppSettingsUpdateInput): AppSettings {
    const current = this.get();
    let nextSearchKey = this.loadWebSearchApiKey();

    if (patch.clearWebSearchApiKey) {
      nextSearchKey = '';
    } else if (patch.webSearchApiKey !== undefined && patch.webSearchApiKey.trim() !== '') {
      nextSearchKey = patch.webSearchApiKey.trim();
    }

    const {
      webSearchApiKey: _ignoreKey,
      clearWebSearchApiKey: _ignoreClear,
      prompts: patchPrompts,
      ...restPatch
    } = patch;

    const nextCandidate: AppSettings = {
      ...current,
      ...restPatch,
      webSearchApiKeyMasked: maskWebSearchKey(nextSearchKey),
      hasWebSearchApiKey: nextSearchKey.trim().length > 0,
      prompts: {
        ...current.prompts,
        ...(patchPrompts ?? {})
      }
    };

    const validated = appSettingsSchema.parse(nextCandidate);
    const now = new Date().toISOString();
    const stmt = this.appDb.db.prepare(
      `INSERT INTO settings (key, value_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
    );

    const encryptedSearchKey = nextSearchKey ? this.vault.encrypt(nextSearchKey) : '';

    this.appDb.transaction(() => {
      for (const [key, value] of Object.entries(validated)) {
        if (key === 'webSearchApiKeyMasked' || key === 'hasWebSearchApiKey') {
          continue;
        }
        stmt.run(key, JSON.stringify(value), now);
      }
      stmt.run(WEB_SEARCH_KEY_ENC_SETTING, JSON.stringify(encryptedSearchKey), now);
    });

    this.cachedWebSearchKey = nextSearchKey;
    this.cached = validated;
    return validated;
  }
}
