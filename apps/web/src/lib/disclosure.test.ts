import assert from 'node:assert/strict';
import {readdirSync, readFileSync} from 'node:fs';
import {join, relative} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
function sources(dir: string): string[] {
  return readdirSync(dir, {withFileTypes: true}).flatMap(entry => entry.isDirectory()
    ? sources(join(dir, entry.name)) : entry.name.endsWith('.tsx') ? [join(dir, entry.name)] : []);
}

test('no disclosure shows the browser triangle: each has a styled class and the design mark', () => {
  const css = readFileSync(join(root, 'app/globals.css'), 'utf8');
  assert.match(css, /^summary \{ list-style: none; \}$/m);
  assert.match(css, /^summary::-webkit-details-marker \{ display: none; \}$/m);
  let count = 0;
  for (const file of sources(root)) {
    const text = readFileSync(file, 'utf8');
    for (const match of text.matchAll(/<details\b([^>]*)>\s*<summary>([\s\S]*?)<\/summary>/g)) {
      count++;
      assert.match(match[1], /className="(disclosure|panel)\b/, `${relative(root, file)}: ${match[0].slice(0, 80)}`);
      assert.match(match[2], /<Icon name="(chevron|plus)"/, `${relative(root, file)}: ${match[0].slice(0, 80)}`);
    }
    assert.equal((text.match(/<summary\b/g) ?? []).length, [...text.matchAll(/<details\b[^>]*>\s*<summary>/g)].length, `${relative(root, file)}: a summary outside the checked form`);
  }
  assert.ok(count >= 10);
});
