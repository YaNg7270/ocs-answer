import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, normalize, resolve } from 'node:path';
import { Hono } from 'hono';
import { loadServerConfig, type ServerConfig } from './config.js';
import type { ServerContext } from './context.js';
import { openDatabase } from './db/database.js';
import { BankRepository } from './db/repositories/bank-repo.js';
import { LogRepository } from './db/repositories/log-repo.js';
import { ProviderRepository } from './db/repositories/provider-repo.js';
import { SettingsRepository } from './db/repositories/settings-repo.js';
import { AnsweringOrchestrator } from './engine/orchestrator.js';
import { EventBus } from './events/bus.js';
import { createBankRoutes } from './routes/bank.js';
import { createLogAndSettingsRoutes } from './routes/logs-settings.js';
import { createOcsRoutes } from './routes/ocs.js';
import { createProviderRoutes } from './routes/providers.js';
import { createSystemRoutes } from './routes/system.js';
import {
  buildTikuAdapterErrorResponse,
  createTikuAdapterRoutes
} from './routes/tiku-adapter.js';
import type { DnsLookupFn, ImageFetchFn } from './tiku/image-fetcher.js';
import { type FetchLike, WebSearchService } from './search/web-search.js';
import { SecretVault } from './security/crypto.js';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8'
};

export interface AppInstance {
  app: Hono;
  ctx: ServerContext;
  close(): void;
}

export interface CreateAppOptions extends Partial<ServerConfig> {
  /** Optional custom fetch implementation for deterministic Web Search testing */
  searchFetch?: FetchLike;
  /** Optional custom image fetch / DNS lookup for deterministic TikuAdapter image fetch testing */
  imageFetch?: ImageFetchFn;
  dnsLookup?: DnsLookupFn;
}

export function createApp(overrides: CreateAppOptions = {}): AppInstance {
  const { searchFetch, imageFetch, dnsLookup, ...configOverrides } = overrides;
  const config = loadServerConfig(configOverrides);
  const vault = SecretVault.fromDataDir(
    config.dbPath === ':memory:' ? ':memory:' : config.dataDir,
    config.secretKey
  );
  const appDb = openDatabase(config.dbPath);
  const providers = new ProviderRepository(appDb, vault);
  const bank = new BankRepository(appDb);
  const logs = new LogRepository(appDb);
  const settings = new SettingsRepository(appDb, vault);
  const eventBus = new EventBus();
  const webSearch = new WebSearchService(searchFetch);
  const orchestrator = new AnsweringOrchestrator(
    providers,
    bank,
    logs,
    settings,
    eventBus,
    webSearch
  );

  const ctx: ServerContext = {
    version: '1.0.0',
    startedAt: Date.now(),
    config,
    appDb,
    vault,
    providers,
    bank,
    logs,
    settings,
    eventBus,
    webSearch,
    orchestrator,
    imageFetch,
    dnsLookup
  };

  const app = new Hono();

  // Global CORS + Chrome Private Network Access headers + zero-side-effect OCS HEAD probes
  app.use('*', async (c, next) => {
    const corsHeaders: Record<string, string> = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PATCH, PUT, DELETE, HEAD, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-OCS-Token',
      'Access-Control-Allow-Private-Network': 'true'
    };
    if (c.req.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }
    // OCS 4.x probes HEAD /?t=... and OCS 5.x probes HEAD /api/ocs/query?t=...
    // Handle explicitly before Hono's HEAD->GET dispatch so probes never trigger GET handlers or logs
    if (
      c.req.method === 'HEAD' &&
      (c.req.path === '/' ||
        c.req.path === '/api/ocs/query' ||
        c.req.path === '/api/tiku-adapter/search')
    ) {
      return new Response(null, { status: 200, headers: corsHeaders });
    }
    for (const [k, v] of Object.entries(corsHeaders)) {
      c.header(k, v);
    }
    await next();
    for (const [k, v] of Object.entries(corsHeaders)) {
      if (!c.res.headers.has(k)) {
        try {
          c.res.headers.set(k, v);
        } catch {
          const headers = new Headers(c.res.headers);
          for (const [hk, hv] of Object.entries(corsHeaders)) {
            headers.set(hk, hv);
          }
          c.res = new Response(c.res.body, {
            status: c.res.status,
            statusText: c.res.statusText,
            headers
          });
          break;
        }
      }
    }
  });

  // Global error handler
  app.onError((err, c) => {
    const message = err instanceof Error ? err.message : '服务器内部错误';
    if (c.req.path === '/api/ocs/query') {
      // OCS GM_xmlhttpRequest requires HTTP 200 even on error
      return c.json(
        {
          code: 0,
          success: false,
          question: '',
          answer: '',
          answers: [],
          msg: `服务端异常: ${message}`,
          ai: false,
          cache: false,
          type: 'unknown',
          source: 'none',
          confidence: 0,
          latencyMs: 0
        },
        200
      );
    }
    if (c.req.path === '/api/tiku-adapter/search') {
      return c.json(buildTikuAdapterErrorResponse(`服务端异常: ${message}`, Date.now()), 200);
    }
    return c.json({ error: message }, 500);
  });

  // Mount API routes
  app.route('/api', createSystemRoutes(ctx));
  app.route('/api', createOcsRoutes(ctx));
  app.route('/api', createTikuAdapterRoutes(ctx));
  app.route('/api', createProviderRoutes(ctx));
  app.route('/api', createBankRoutes(ctx));
  app.route('/api', createLogAndSettingsRoutes(ctx));

  // Unmatched API route -> clean JSON 404
  app.all('/api/*', (c) => {
    return c.json({ error: `API 路径不存在: ${c.req.method} ${c.req.path}` }, 404);
  });

  // Production static file serving for packages/web/dist + SPA fallback
  app.get('*', (c) => {
    const distRoot = resolve(config.webDistDir);
    const indexHtmlPath = resolve(distRoot, 'index.html');

    if (!existsSync(indexHtmlPath)) {
      return c.json(
        {
          service: 'OCS Answer',
          status: 'ok',
          ocsEndpoint: `http://${config.host}:${config.port}/api/ocs/query`,
          configEndpoint: `http://${config.host}:${config.port}/api/ocs/config`,
          hint: 'Web UI dist not built yet. Run "pnpm build" or "pnpm dev" to access the workbench.'
        },
        200
      );
    }

    const reqPath = c.req.path === '/' ? '/index.html' : c.req.path;
    const safeRel = normalize(reqPath).replace(/^(\.\.(\/|\\|$))+/, '').replace(/^[/\\]+/, '');
    const candidate = resolve(distRoot, safeRel);

    if (
      candidate.startsWith(distRoot) &&
      existsSync(candidate) &&
      statSync(candidate).isFile()
    ) {
      const ext = extname(candidate).toLowerCase();
      const mime = MIME_TYPES[ext] ?? 'application/octet-stream';
      const content = readFileSync(candidate);
      const cacheControl =
        reqPath.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache';
      return new Response(content, {
        status: 200,
        headers: {
          'Content-Type': mime,
          'Cache-Control': cacheControl
        }
      });
    }

    // SPA fallback for client-side routes
    const html = readFileSync(indexHtmlPath);
    return new Response(html, {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache'
      }
    });
  });

  return {
    app,
    ctx,
    close() {
      eventBus.clear();
      appDb.close();
    }
  };
}
