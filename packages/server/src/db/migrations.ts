import { DatabaseSync } from 'node:sqlite';

interface Migration {
  version: number;
  name: string;
  apply(db: DatabaseSync): void;
}

function getTableColumns(db: DatabaseSync, tableName: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>;
  return new Set(rows.map((r) => r.name));
}

const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'init_core_tables',
    apply(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS providers (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          kind TEXT NOT NULL,
          enabled INTEGER NOT NULL DEFAULT 1,
          priority INTEGER NOT NULL DEFAULT 100,
          base_url TEXT NOT NULL DEFAULT '',
          api_key_enc TEXT NOT NULL DEFAULT '',
          model TEXT NOT NULL DEFAULT '',
          temperature REAL NOT NULL DEFAULT 0.1,
          max_tokens INTEGER NOT NULL DEFAULT 1024,
          timeout_ms INTEGER NOT NULL DEFAULT 15000,
          headers_json TEXT NOT NULL DEFAULT '{}',
          extra_json TEXT NOT NULL DEFAULT '{}',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_providers_enabled_priority
          ON providers(enabled, priority ASC);

        CREATE TABLE IF NOT EXISTS question_bank (
          id TEXT PRIMARY KEY,
          question TEXT NOT NULL,
          normalized_question TEXT NOT NULL,
          type TEXT NOT NULL DEFAULT 'unknown',
          options_json TEXT NOT NULL DEFAULT '[]',
          answer TEXT NOT NULL,
          answer_parts_json TEXT NOT NULL DEFAULT '[]',
          explanation TEXT NOT NULL DEFAULT '',
          source TEXT NOT NULL DEFAULT 'manual',
          provider_name TEXT NOT NULL DEFAULT '',
          confidence REAL NOT NULL DEFAULT 1.0,
          hit_count INTEGER NOT NULL DEFAULT 0,
          last_hit_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_bank_normalized
          ON question_bank(normalized_question);
        CREATE INDEX IF NOT EXISTS idx_bank_type
          ON question_bank(type);
        CREATE INDEX IF NOT EXISTS idx_bank_source
          ON question_bank(source);
        CREATE INDEX IF NOT EXISTS idx_bank_updated
          ON question_bank(updated_at DESC);

        CREATE TABLE IF NOT EXISTS query_logs (
          id TEXT PRIMARY KEY,
          raw_question TEXT NOT NULL,
          normalized_question TEXT NOT NULL,
          question_type TEXT NOT NULL DEFAULT 'unknown',
          options_json TEXT NOT NULL DEFAULT '[]',
          source_ip TEXT NOT NULL DEFAULT '',
          transport TEXT NOT NULL DEFAULT 'post',
          status TEXT NOT NULL,
          hit_source TEXT NOT NULL DEFAULT 'none',
          provider_id TEXT,
          provider_name TEXT,
          answer TEXT NOT NULL DEFAULT '',
          answer_parts_json TEXT NOT NULL DEFAULT '[]',
          confidence REAL NOT NULL DEFAULT 0,
          explanation TEXT NOT NULL DEFAULT '',
          latency_ms INTEGER NOT NULL DEFAULT 0,
          prompt_tokens INTEGER NOT NULL DEFAULT 0,
          completion_tokens INTEGER NOT NULL DEFAULT 0,
          total_tokens INTEGER NOT NULL DEFAULT 0,
          attempts_json TEXT NOT NULL DEFAULT '[]',
          error_message TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_logs_created
          ON query_logs(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_logs_status
          ON query_logs(status);
        CREATE INDEX IF NOT EXISTS idx_logs_provider
          ON query_logs(provider_id);

        CREATE TABLE IF NOT EXISTS settings (
          key TEXT PRIMARY KEY,
          value_json TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
      `);
    }
  },
  {
    version: 2,
    name: 'add_consensus_and_search_traces',
    apply(db) {
      const cols = getTableColumns(db, 'query_logs');
      if (!cols.has('consensus_json')) {
        db.exec(`ALTER TABLE query_logs ADD COLUMN consensus_json TEXT NOT NULL DEFAULT ''`);
      }
      if (!cols.has('search_trace_json')) {
        db.exec(`ALTER TABLE query_logs ADD COLUMN search_trace_json TEXT NOT NULL DEFAULT ''`);
      }
    }
  },
  {
    version: 3,
    name: 'add_vision_and_math_traces',
    apply(db) {
      const cols = getTableColumns(db, 'query_logs');
      if (!cols.has('vision_trace_json')) {
        db.exec(`ALTER TABLE query_logs ADD COLUMN vision_trace_json TEXT NOT NULL DEFAULT ''`);
      }
      if (!cols.has('math_trace_json')) {
        db.exec(`ALTER TABLE query_logs ADD COLUMN math_trace_json TEXT NOT NULL DEFAULT ''`);
      }
    }
  }
];

export function runMigrations(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const appliedRows = db
    .prepare('SELECT version FROM schema_migrations ORDER BY version ASC')
    .all() as Array<{ version: number }>;
  const applied = new Set(appliedRows.map((r) => Number(r.version)));

  const insertMigration = db.prepare(
    'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)'
  );

  for (const migration of MIGRATIONS) {
    if (applied.has(migration.version)) {
      continue;
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      migration.apply(db);
      insertMigration.run(migration.version, migration.name, new Date().toISOString());
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
}
