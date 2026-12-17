import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { createApp } from './app.js';

const instance = createApp();
const { app, ctx } = instance;

const server = serve(
  {
    fetch: app.fetch,
    hostname: ctx.config.host,
    port: ctx.config.port
  },
  (info) => {
    const baseUrl = `http://${ctx.config.host}:${info.port}`;
    const hasWebDist = existsSync(resolve(ctx.config.webDistDir, 'index.html'));
    const counts = ctx.providers.count();
    console.log('');
    console.log('  OCS Answer Local Auto-Answering Service');
    console.log('  ───────────────────────────────────────────────');
    console.log(`  Console URL : ${baseUrl}${hasWebDist ? '' : ' (API only — build web UI with pnpm build)'}`);
    console.log(`  OCS Bridge  : ${baseUrl}/api/ocs/query`);
    console.log(`  OCS Config  : ${baseUrl}/api/ocs/config`);
    console.log(`  SQLite DB   : ${ctx.config.dbPath}`);
    console.log(`  Providers   : ${counts.enabled} enabled / ${counts.total} configured`);
    console.log(`  Local Bank  : ${ctx.bank.count()} questions`);
    console.log('');
  }
);

let shuttingDown = false;
function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n[OCS Answer] Received ${signal}, shutting down gracefully...`);
  server.close(() => {
    instance.close();
    process.exit(0);
  });
  if ('closeIdleConnections' in server && typeof server.closeIdleConnections === 'function') {
    server.closeIdleConnections();
  }
  // Force exit if keepalive connections linger
  setTimeout(() => {
    instance.close();
    process.exit(0);
  }, 3000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
