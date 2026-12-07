import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// Also works on the credential-free archive used by the release builder.
const root = fileURLToPath(new URL('../', import.meta.url));
const ignored = new Set(['.git', '.staging', '.artifacts', 'out', 'node_modules', '.next', 'dist', 'coverage', 'test-results', 'playwright-report']);
const violations = [];
async function scan(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (ignored.has(entry.name) || entry.name === '.env' || entry.name.startsWith('.env.') && !entry.name.endsWith('.example')) continue;
    const filename = path.join(dir, entry.name);
    if (entry.isDirectory()) { await scan(filename); continue; }
    if (!entry.isFile()) continue;
    const bytes = await readFile(filename);
    if (bytes.includes(0)) continue;
    const lines = bytes.toString('utf8').split('\n');
    lines.forEach((line, index) => {
      // A key block never belongs in the public source, not even in a fixture.
      if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(line)) violations.push(`${path.relative(root, filename)}:${index + 1}: private key`);
    });
  }
}
await scan(root);
if (violations.length) {
  console.error(violations.join('\n'));
  process.exitCode = 1;
} else console.log('Public source check passed');
