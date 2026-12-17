import { resolve } from 'node:path';

export interface ServerConfig {
  host: string;
  port: number;
  dataDir: string;
  dbPath: string;
  secretKey?: string;
  logLevel: 'debug' | 'info' | 'warn' | 'error';
  webDistDir: string;
}

export function loadServerConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  const cwd = process.cwd();
  // Support running from workspace root or packages/server
  const isServerSubdir = cwd.replace(/\\/g, '/').endsWith('/packages/server');
  const workspaceRoot = isServerSubdir ? resolve(cwd, '../..') : cwd;

  const dataDir = overrides.dataDir ?? resolve(workspaceRoot, process.env.DATA_DIR ?? './data');
  const dbPath = overrides.dbPath ?? resolve(dataDir, 'ocs-answer.db');
  const webDistDir = overrides.webDistDir ?? resolve(workspaceRoot, 'packages/web/dist');

  const rawPort = Number(process.env.PORT ?? 3721);
  const port = overrides.port ?? (Number.isFinite(rawPort) && rawPort >= 0 ? rawPort : 3721);
  const host = overrides.host ?? process.env.HOST ?? '127.0.0.1';
  const rawLevel = (process.env.LOG_LEVEL ?? 'info').toLowerCase();
  const logLevel =
    overrides.logLevel ??
    (rawLevel === 'debug' || rawLevel === 'info' || rawLevel === 'warn' || rawLevel === 'error'
      ? rawLevel
      : 'info');

  return {
    host,
    port,
    dataDir,
    dbPath,
    secretKey: overrides.secretKey ?? process.env.SECRET_KEY,
    logLevel,
    webDistDir
  };
}
