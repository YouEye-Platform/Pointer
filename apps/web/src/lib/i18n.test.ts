import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {createPointerFormats, translatePointer} from './i18n';
import {configureHostRuntime, type HostRuntime} from './host-runtime';
import {interfaceLocales} from './locale';

test('messages interpolate user content as plain text and preserve unknown keys', () => {
  const content = '<script> & {other}';
  assert.equal(translatePointer('en', 'Revoke {name}?', {name: content}), `Revoke ${content}?`);
  assert.equal(translatePointer('ru', 'Revoke {name}?'), 'Отозвать {name}?');
  for (const key of ['Unknown diagnostic key', '__proto__', 'constructor']) assert.equal(translatePointer('de', key), key);
});
test('counts and quantities use the resolved locale while zero stays a measurement', () => {
  for (const locale of interfaceLocales) {
    const format = createPointerFormats(locale);
    assert.equal(format.number(12345.6), new Intl.NumberFormat(locale).format(12345.6));
    assert.equal(format.metric(null), translatePointer(locale, 'Unknown'));
    assert.equal(format.metric(undefined), translatePointer(locale, 'Unknown'));
    assert.equal(format.metric(0, '%'), `${new Intl.NumberFormat(locale, {minimumFractionDigits: 1, maximumFractionDigits: 1}).format(0)}%`);
    assert.equal(format.tokens(12345), new Intl.NumberFormat(locale, {notation: 'compact'}).format(12345));
  }
});
test('currency formatting preserves estimate precision and unknown prices', () => {
  for (const locale of interfaceLocales) {
    const format = createPointerFormats(locale);
    assert.equal(format.price(null), translatePointer(locale, 'Unknown'));
    assert.equal(format.price(0.00012, 5), new Intl.NumberFormat(locale, {style: 'currency', currency: 'USD', minimumFractionDigits: 5, maximumFractionDigits: 5}).format(0.00012));
  }
});
test('spent money keeps its small amounts visible and its large ones in cents', () => {
  const usd = (locale: string, value: number, digits: number) => new Intl.NumberFormat(locale, {style: 'currency', currency: 'USD', minimumFractionDigits: digits, maximumFractionDigits: digits}).format(value);
  for (const locale of interfaceLocales) {
    const format = createPointerFormats(locale);
    assert.equal(format.cost(null), translatePointer(locale, 'Unknown'));
    assert.equal(format.cost(undefined), translatePointer(locale, 'Unknown'));
    assert.equal(format.cost(0), usd(locale, 0, 2));
    assert.equal(format.cost(1234.5678), usd(locale, 1234.5678, 2));
    assert.equal(format.cost(1), usd(locale, 1, 2));
    assert.equal(format.cost(0.5), usd(locale, 0.5, 2));
    assert.equal(format.cost(0.034), usd(locale, 0.034, 3));
    assert.equal(format.cost(0.00012), usd(locale, 0.00012, 5));
    assert.equal(format.cost(0.0000001), usd(locale, 0.0000001, 6));
  }
  const en = createPointerFormats('en');
  for (const value of [0.00012, 0.0042, 0.034, 0.25]) assert.notEqual(en.cost(value), '$0.00');
  assert.equal(en.cost(0.00012), '$0.00012');
  assert.equal(en.cost(0.0042), '$0.0042');
  assert.equal(en.cost(12.3456), '$12.35');
});
test('unavailable dates remain localized rather than reporting a fabricated time', () => {
  for (const locale of interfaceLocales) assert.equal(createPointerFormats(locale).date('not-a-date'), translatePointer(locale, 'Not reported'));
});
test('counts choose the plural form of each language', () => {
  assert.equal(translatePointer('en', '{count} days', {count: 1}), '1 day');
  assert.equal(translatePointer('en', '{count} days', {count: 7}), '7 days');
  assert.equal(translatePointer('en', 'All providers ({count} models)', {count: 1}), 'All providers (1 model)');
  assert.equal(translatePointer('en', '{models} models, {enabled} enabled', {models: 1, enabled: 1}), '1 model, 1 enabled');
  assert.deepEqual([1, 3, 5, 21, 112].map(count => translatePointer('ru', '{count} days', {count})), ['1 день', '3 дня', '5 дней', '21 день', '112 дней']);
  assert.equal(translatePointer('fr', '{count} days', {count: 0}), '0 jour');
  assert.equal(translatePointer('de', '{count} days', {count: 1000}), `${new Intl.NumberFormat('de').format(1000)} Tage`);
  assert.equal(translatePointer('es', '{models} models, {enabled} enabled', {models: 2, enabled: 1}), '2 modelos, 1 activado');
});
test('every plural message reads as words for any count in every language', () => {
  const english = JSON.parse(readFileSync(new URL('../messages/en.json', import.meta.url), 'utf8')) as Record<string, string>;
  const counted = Object.keys(english).filter(key => /plural,/.test(english[key]));
  assert.ok(counted.length >= 20);
  for (const locale of interfaceLocales) for (const key of counted) for (const count of [0, 1, 2, 5, 21, 1.5, 1_000_000]) {
    const values = Object.fromEntries([...key.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map(match => [match[1], count]));
    const text = translatePointer(locale, key, values);
    assert.doesNotMatch(text, /[{}#]|plural/, `${locale}: ${key} for ${count} reads "${text}"`);
  }
});
test('a value is written once and never read as a message', () => {
  assert.equal(translatePointer('en', '{date}: {requests} requests, {cost}', {date: '{cost} #', requests: 2, cost: '$1'}), '{cost} #: 2 requests, $1');
  assert.equal(translatePointer('en', '{count} days', {count: 'several'}), 'several days');
});
test('inside YouEye the service has one name, and a value keeps its own', () => {
  const text = 'Not usable here: Pointer can use this connection only for {jobs}.';
  assert.match(translatePointer('en', text, {jobs: 'Chat'}), /Pointer can use/);
  configureHostRuntime({} as HostRuntime);
  try {
    assert.equal(translatePointer('en', text, {jobs: 'Pointer Chat'}), 'Not usable here: YouEye AI can use this connection only for Pointer Chat.');
    for (const locale of interfaceLocales) for (const key of Object.keys(JSON.parse(readFileSync(new URL('../messages/en.json', import.meta.url), 'utf8'))))
      assert.doesNotMatch(translatePointer(locale, key), /\bPointer\b/, `${locale}: ${key}`);
  } finally { configureHostRuntime(null); }
});
