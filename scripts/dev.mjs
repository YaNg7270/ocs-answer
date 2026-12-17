import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const root = process.cwd();
const hasWeb = existsSync(resolve(root, 'packages/web/package.json'));

const procs = [];

function start(name, args) {
  const isWin = process.platform === 'win32';
  const child = spawn(isWin ? 'pnpm.cmd' : 'pnpm', args, {
    cwd: root,
    stdio: 'inherit',
    shell: isWin
  });
  child.on('exit', (code) => {
    if (code && code !== 0) {
      console.error(`[${name}] exited with code ${code}`);
    }
  });
  procs.push(child);
}

start('server', ['--filter', '@ocs-answer/server', 'dev']);
if (hasWeb) {
  start('web', ['--filter', '@ocs-answer/web', 'dev']);
} else {
  console.log('[dev] packages/web not found yet — running @ocs-answer/server only.');
}

function shutdown() {
  for (const proc of procs) {
    if (!proc.killed) {
      proc.kill('SIGINT');
    }
  }
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
