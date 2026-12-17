import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { buildHybridUserscript } from '../packages/server/dist/tiku/hybrid-userscript.js';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outPath = resolve(rootDir, 'userscript', 'ocs-answer-hybrid.user.js');
const endpointUrl = process.env.OCS_TIKU_URL || 'http://127.0.0.1:3721/api/tiku-adapter/search';

const { code, sourcePath } = buildHybridUserscript({ endpointUrl });

// Verify zero JavaScript syntax errors before writing artifact
new vm.Script(code, { filename: 'ocs-answer-hybrid.user.js' });

mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, code, 'utf8');

console.log(
  `[generate-hybrid-userscript] Generated ${outPath} (${code.length} chars) from ${sourcePath} (default endpoint: ${endpointUrl})`
);
