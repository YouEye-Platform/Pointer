import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {OUTCOMES, ROUTING_CHOICE_PROVIDER_ID, outcomeWords, sourceWord, usageProvider} from './usage-words';
import {providerLabelFrom} from './provider-inventory';
import {interfaceLocales} from './locale';

const catalogue = (locale: string) => JSON.parse(readFileSync(new URL(`../messages/${locale}.json`, import.meta.url), 'utf8')) as Record<string, string>;

test('every outcome the server records reads as translated words, never as its code', () => {
  const server = readFileSync(new URL('../../../server/src/services/usage-metrics.ts', import.meta.url), 'utf8');
  const recorded = [...server.slice(server.indexOf('export type UsageOutcome'), server.indexOf(';', server.indexOf('export type UsageOutcome'))).matchAll(/"([a-z_]+)"/g)].map(match => match[1]);
  assert.ok(recorded.length >= 6);
  assert.deepEqual(Object.keys(OUTCOMES).sort(), recorded.sort());
  const words = [...Object.values(OUTCOMES).map(outcome => outcome.text), outcomeWords('rate_limited').text, sourceWord('proxy'), sourceWord('test'), sourceWord('batch')];
  for (const locale of interfaceLocales) for (const text of words) assert.ok(Object.hasOwn(catalogue(locale), text), `${locale} lacks "${text}"`);
  for (const text of words) assert.doesNotMatch(text, /_/);
});
test('an outcome code the screen does not know is a plain failure', () => {
  assert.deepEqual(outcomeWords('rate_limited'), {text: 'Failed', tone: 'danger'});
  assert.equal(outcomeWords('success').tone, 'success');
  assert.equal(sourceWord('proxy'), 'App');
  assert.equal(sourceWord('something_new'), 'Other');
});
test('providers are named as people know them, and a name the owner typed stays as typed', () => {
  const presets = [{id: 'openrouter', label: 'OpenRouter'}, {id: 'claude', label: 'Claude - Auth', oauthProvider: 'claude-code'}];
  assert.equal(providerLabelFrom(presets, 'openrouter'), 'OpenRouter');
  assert.equal(providerLabelFrom(presets, 'claude-code'), 'Claude');
  assert.equal(providerLabelFrom([], 'google-antigravity'), 'Google Antigravity');
  assert.equal(providerLabelFrom([], 'my-home-server'), 'my-home-server');
});
test('a request through a group routing choice says so, and never reads as a removed provider', () => {
  const server = readFileSync(new URL('../../../server/src/routes/inference.ts', import.meta.url), 'utf8');
  // The id the server records for a routing choice is the one the screen knows.
  assert.ok(server.includes(`route.combo ? "${ROUTING_CHOICE_PROVIDER_ID}"`));
  assert.deepEqual(usageProvider(ROUTING_CHOICE_PROVIDER_ID, null), {text: 'Routing choice'});
  assert.deepEqual(usageProvider('ep_123', 'openrouter'), {name: 'openrouter'});
  assert.deepEqual(usageProvider('ep_gone', null), {text: 'Removed provider'});
  for (const locale of interfaceLocales) for (const text of ['Routing choice', 'Removed provider']) assert.ok(Object.hasOwn(catalogue(locale), text), `${locale} lacks "${text}"`);
});
