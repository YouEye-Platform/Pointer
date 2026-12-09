import assert from 'node:assert/strict';
import {existsSync, readFileSync, readdirSync} from 'node:fs';
import {relative, resolve} from 'node:path';
import {test} from 'node:test';
import {EMBED_API, EMBED_ICONS, EMBED_SECTIONS, embedManifestScreens} from './embed-screens';
import {interfaceLocales} from './locale';

const web = resolve(import.meta.dirname, '../..');
const read = (path: string) => readFileSync(resolve(web, path), 'utf8');
const sources = (directory: string): string[] => readdirSync(resolve(web, directory), {withFileTypes: true}).flatMap(entry =>
  entry.isDirectory() ? sources(`${directory}/${entry.name}`)
    : /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [`${directory}/${entry.name}`] : []);
/** The keys of one `const <name>: Record<string, React.ComponentType> = {…};` table in entry.tsx. */
function routeKeys(source: string, name: string) {
  const table = new RegExp(`const ${name}: Record<string, React\\.ComponentType> = \\{([^}]*)\\};`).exec(source);
  assert.ok(table, `entry.tsx has no ${name} table`);
  return [...table[1].matchAll(/(?:^|,)\s*(?:"([a-z0-9-]+)"|([a-z][a-z0-9]*))\s*:/g)].map(match => match[1] ?? match[2]);
}
const catalogues = Object.fromEntries(interfaceLocales.map(locale => [locale, JSON.parse(read(`src/messages/${locale}.json`))])) as
  Record<string, Record<string, string>>;
// Only the standalone sign-in calls these; the host signs people in and supplies the user.
const STANDALONE_ONLY: Record<string, string[]> = {'/api/auth': ['src/app/login/page.tsx', 'src/app/register/page.tsx', 'src/lib/store.ts']};

test('every screen of the embed is a section or part of one, and every section is a screen', () => {
  const entry = read('src/embed/entry.tsx');
  const routes = routeKeys(entry, 'routes'), details = routeKeys(entry, 'details');
  assert.ok(routes.length >= EMBED_SECTIONS.length);
  const claimed = EMBED_SECTIONS.flatMap(section => [section.path, ...(section.also ?? [])]);
  for (const route of new Set([...routes, ...details])) assert.ok(claimed.includes(`/${route}`), `/${route} is in no section`);
  for (const path of claimed) assert.ok(routes.includes(path.slice(1)), `${path} is no route of entry.tsx`);
  assert.equal(new Set(claimed).size, claimed.length, 'a path belongs to one section');
});

test('sections are well formed and labelled in every interface language', () => {
  assert.equal(new Set(EMBED_SECTIONS.map(section => section.id)).size, EMBED_SECTIONS.length);
  assert.equal(new Set(EMBED_SECTIONS.map(section => section.order)).size, EMBED_SECTIONS.length);
  for (const section of EMBED_SECTIONS) {
    assert.match(section.id, /^[a-z0-9][a-z0-9-]{0,31}$/);
    for (const path of [section.path, ...(section.also ?? [])]) assert.match(path, /^\/[a-z0-9][a-z0-9-]{0,31}$/);
    assert.ok((EMBED_ICONS as readonly string[]).includes(section.icon), section.icon);
    for (const locale of interfaceLocales) {
      const label = catalogues[locale][section.label];
      assert.ok(label, `${locale}: no message "${section.label}"`);
      assert.ok(label.length <= 40, `${locale}: "${label}" is longer than a host shows`);
    }
  }
  const {sections, api} = embedManifestScreens(catalogues);
  assert.deepEqual(sections.map(section => section.id), [...EMBED_SECTIONS].sort((a, b) => a.order - b.order).map(section => section.id));
  assert.equal(sections.find(section => section.id === 'admin')?.label.de, 'KI-Verwaltung');
  assert.equal(sections.find(section => section.id === 'admin')?.admin, true);
  assert.deepEqual(Object.keys(sections[0].label), [...interfaceLocales]);
  assert.deepEqual(api, [...EMBED_API]);
  // A missing message falls back to English, then to the English text itself.
  assert.equal(embedManifestScreens({en: {}, ru: {}}).sections[0].label.ru, 'Models');
});

test('every management path the screens call is in api, and api names only paths they call', () => {
  const called = new Map<string, Set<string>>();
  for (const file of sources('src').filter(file => file !== 'src/lib/embed-screens.ts')) {
    const text = read(file);
    assert.doesNotMatch(text, /\/api\/\$\{|["'`]\/api\/["'`]\s*\+/, `${file} builds an /api/ prefix at run time`);
    for (const match of text.matchAll(/\/api\/([a-z0-9-]+)/g)) {
      const prefix = `/api/${match[1]}`;
      called.set(prefix, (called.get(prefix) ?? new Set()).add(file));
    }
  }
  for (const [prefix, files] of called) {
    if (STANDALONE_ONLY[prefix]) {
      for (const file of files) assert.ok(STANDALONE_ONLY[prefix].includes(file), `${file} calls ${prefix}, which the host refuses`);
      continue;
    }
    assert.ok(EMBED_API.includes(prefix), `${prefix} (${[...files].join(', ')}) is not in EMBED_API`);
  }
  for (const prefix of EMBED_API) assert.ok(called.has(prefix), `${prefix} is in EMBED_API but no screen calls it`);
});

test('api names only mounted management routes, never sign-in or the platform API', () => {
  const app = readFileSync(resolve(web, '../server/src/app.ts'), 'utf8');
  const management = /function mountManagementRoutes[\s\S]*?\n\}/.exec(app)?.[0] ?? '';
  const mounted = [...management.matchAll(/app\.route\("(\/api\/[a-z0-9-]+)/g)].map(match => match[1]);
  assert.ok(mounted.length > 5, relative(web, '../server/src/app.ts'));
  for (const prefix of EMBED_API) {
    assert.match(prefix, /^\/api\/[a-z0-9][a-z0-9-]*$/);
    assert.ok(mounted.includes(prefix), `${prefix} is not a management route`);
    assert.ok(!['/api/auth', '/api/platform'].includes(prefix), prefix);
  }
});

// What a host before YouEye 0.7.0 knows: its own menu and API allow-list (it reads neither `sections` nor `api`, nor
// `requires_youeye`). Frozen: those releases never change.
const OLDER_HOST_PATHS = ['/models', '/providers', '/connections', '/instances', '/keys', '/groups', '/routing', '/dashboard', '/test-model', '/admin'];
const OLDER_HOST_MENU = ['/models', '/providers', '/instances', '/groups', '/routing', '/dashboard', '/test-model', '/admin'];
const OLDER_HOST_API = ['/api/providers', '/api/provider-accounts', '/api/catalog', '/api/groups', '/api/instances', '/api/keys', '/api/stats',
  '/api/test-model', '/api/connections', '/api/sources', '/api/codex-auth', '/api/admin'];
const FIRST_HOST_WITH_SECTIONS = [0, 7, 0];

/** What the screens rely on that a host before 0.7.0 lacks: a section path or API prefix outside its lists, or a menu entry of it taken away. */
function beyondOlderHosts(sections: readonly {path: string; also?: string[]}[], api: readonly string[]) {
  const paths = sections.flatMap(section => [section.path, ...(section.also ?? [])]);
  return [
    ...paths.filter(path => !OLDER_HOST_PATHS.includes(path)).map(path => `section ${path}`),
    ...OLDER_HOST_MENU.filter(path => !paths.includes(path)).map(path => `no screen at ${path}`),
    ...api.filter(prefix => !OLDER_HOST_API.includes(prefix)).map(prefix => `api ${prefix}`),
  ];
}

test('older hosts: screens that rely on more than their lists need .youeye/requires-youeye 0.7.0 or later', () => {
  const file = resolve(web, '../../.youeye/requires-youeye');
  const requires = existsSync(file) ? readFileSync(file, 'utf8').trim() : '';
  const needed = beyondOlderHosts(EMBED_SECTIONS, EMBED_API);
  if (!needed.length) return;
  assert.match(requires, /^\d+\.\d+\.\d+$/, `${needed.join(', ')}: a host before YouEye 0.7.0 doesn't know it; set .youeye/requires-youeye to 0.7.0 (docs/shared-ui.md "Hosts before YouEye 0.7.0")`);
  const line = requires.split('.').map(Number);
  const meets = line[0] !== FIRST_HOST_WITH_SECTIONS[0] ? line[0] > FIRST_HOST_WITH_SECTIONS[0]
    : line[1] !== FIRST_HOST_WITH_SECTIONS[1] ? line[1] > FIRST_HOST_WITH_SECTIONS[1] : line[2] >= FIRST_HOST_WITH_SECTIONS[2];
  assert.ok(meets, `${needed.join(', ')}: .youeye/requires-youeye ${requires} is older than 0.7.0, the first YouEye that reads sections and api`);
});

test('older hosts: the check sees a new section, a new prefix and a screen taken away', () => {
  const today = [{path: '/models'}, {path: '/providers', also: ['/connections']}, {path: '/instances', also: ['/keys']}, {path: '/groups'},
    {path: '/routing'}, {path: '/dashboard'}, {path: '/test-model'}, {path: '/admin'}];
  assert.deepEqual(beyondOlderHosts(today, ['/api/admin', '/api/stats']), []);
  assert.deepEqual(beyondOlderHosts([...today, {path: '/probe'}], ['/api/admin', '/api/probe']), ['section /probe', 'api /api/probe']);
  assert.deepEqual(beyondOlderHosts(today.filter(section => section.path !== '/routing'), []), ['no screen at /routing']);
});
