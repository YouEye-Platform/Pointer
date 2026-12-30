import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {resolve} from 'node:path';
import {test} from 'node:test';
import {providerChoices, servedByLabel} from './provider-choices';
import {providerLabelFrom} from './provider-inventory';

const definitions = resolve(import.meta.dirname, '../../../server/providers.d');
/** Pointer's own provider definitions, as an account added from each of them names its provider. */
const defined = readdirSync(definitions).filter(file => file.endsWith('.yaml')).map(file => {
  const text = readFileSync(resolve(definitions, file), 'utf8');
  const providerId = /^id:\s*(\S+)/m.exec(text)![1];
  const required = /^endpoint:\s*\n\s+mode:\s*required/m.test(text);
  return {id: `pa_${providerId}`, providerId, providerName: /^name:\s*(.+)$/m.exec(text)![1].trim(), isBuiltin: true, status: 'active',
    displayName: `My ${providerId}`, endpoint: {mode: required ? 'required' : 'fixed'}};
});
const label = (name: string) => providerLabelFrom(presets, name);
const presets = [
  {id: 'openrouter', label: 'OpenRouter'},
  {id: 'anthropic-apikey', label: 'Anthropic (API key)'},
  {id: 'example-sign-in', label: 'Example Sign-in', oauthProvider: 'example-account'},
];

test('every provider definition is offered once, by its name; a custom endpoint as its account, last', () => {
  assert.ok(defined.length > 10);
  const custom = defined.filter(row => row.endpoint.mode === 'required');
  assert.deepEqual(custom.map(row => row.providerId).sort(), ['custom-anthropic-compatible', 'custom-google-gemini-compatible', 'custom-openai-compatible']);
  const choices = providerChoices([...defined, ...defined], [], 'en');
  assert.deepEqual(choices.map(choice => choice.providerId).sort(), defined.map(row => row.providerId).sort());
  for (const row of defined) {
    const choice = choices.find(entry => entry.providerId === row.providerId)!;
    if (row.endpoint.mode === 'required') assert.deepEqual(choice, {value: `${row.providerId}\u0000${row.id}`, providerId: row.providerId, providerAccountId: row.id, label: row.displayName, custom: true});
    else assert.deepEqual(choice, {value: row.providerId, providerId: row.providerId, label: row.providerName, custom: false});
  }
  const firstCustom = choices.findIndex(choice => choice.custom);
  assert.ok(firstCustom > 0);
  assert.ok(choices.slice(firstCustom).every(choice => choice.custom && choice.providerAccountId), JSON.stringify(choices));
  const known = choices.slice(0, firstCustom).map(choice => choice.label);
  assert.deepEqual(known, [...known].sort((left, right) => left.localeCompare(right, 'en', {sensitivity: 'base'})));
});

test('providers the engine found read by their preset name; an owner-named endpoint is custom', () => {
  const choices = providerChoices([
    {providerId: 'ep_c', providerName: 'my-lab-endpoint'},
    {providerId: 'ep_b', providerName: 'example-account'},
    {providerId: 'ep_a', providerName: 'openrouter'},
    {providerId: 'ep_d', providerName: 'anthropic-apikey'},
  ].map((row, index) => ({...row, id: `pa_${index}`})), presets, 'en');
  assert.deepEqual(choices, [
    {value: 'ep_d', providerId: 'ep_d', label: 'Anthropic', custom: false},
    {value: 'ep_b', providerId: 'ep_b', label: 'Example Sign-in', custom: false},
    {value: 'ep_a', providerId: 'ep_a', label: 'OpenRouter', custom: false},
    {value: 'ep_c', providerId: 'ep_c', label: 'my-lab-endpoint', custom: true},
  ]);
});

test('two endpoints of one kind are two choices by their names; an account that is not active is left out', () => {
  const endpoint = {mode: 'required'};
  const choices = providerChoices([
    {id: 'pa_home', providerId: 'custom-openai-compatible', providerName: 'Custom OpenAI-compatible Endpoint', isBuiltin: true, status: 'active', displayName: 'Home GPU', endpoint},
    {id: 'pa_lab', providerId: 'custom-openai-compatible', providerName: 'Custom OpenAI-compatible Endpoint', isBuiltin: true, status: 'active', displayName: 'Lab server', endpoint},
    {id: 'pa_old', providerId: 'custom-openai-compatible', providerName: 'Custom OpenAI-compatible Endpoint', isBuiltin: true, status: 'disabled', displayName: 'Old box', endpoint},
    {id: 'pa_x', providerId: 'xai', providerName: 'xAI', isBuiltin: true, status: 'error', displayName: 'xAI · pa_x', endpoint: {mode: 'fixed'}},
  ], presets, 'en');
  assert.deepEqual(choices.map(choice => [choice.label, choice.providerAccountId]), [['Home GPU', 'pa_home'], ['Lab server', 'pa_lab']]);
});

test('a saved model reads by its endpoint\'s name, or by its provider\'s name with the account\'s', () => {
  const accounts = [
    {id: 'pa_home', providerId: 'custom-openai-compatible', providerName: 'Custom OpenAI-compatible Endpoint', status: 'active', displayName: 'Home GPU', endpoint: {mode: 'required'}},
    {id: 'pa_work', providerId: 'ep_a', providerName: 'openrouter', status: 'active', displayName: 'Work', endpoint: {mode: 'fixed'}},
  ];
  const custom = {providerId: 'custom-openai-compatible', providerName: 'Custom OpenAI-compatible Endpoint'};
  assert.equal(servedByLabel({...custom, providerAccountId: 'pa_home', providerAccountName: 'Home GPU'}, accounts, label), 'Home GPU');
  // An account the list no longer holds still reads by its saved name when it is a custom endpoint.
  assert.equal(servedByLabel({...custom, providerAccountId: 'pa_gone', providerAccountName: 'Old box'}, [], label), 'Old box');
  assert.equal(servedByLabel({providerId: 'ep_a', providerName: 'openrouter', providerAccountId: 'pa_work', providerAccountName: 'Work'}, accounts, label), 'OpenRouter, Work');
  assert.equal(servedByLabel({providerId: 'ep_a', providerName: 'openrouter', providerAccountId: null, providerAccountName: null}, accounts, label), 'OpenRouter');
  assert.equal(servedByLabel({providerId: 'ep_gone', providerName: null}, accounts, label), 'ep_gone');
});

test("an app's provider goes by the app's name, among the providers", () => {
  const accounts = [{id: 'pa_a', providerId: 'ep_app', providerName: 'app-ollama', status: 'active'}];
  assert.deepEqual(providerChoices(accounts, presets, 'en', name => name === 'app-ollama' ? 'Ollama' : name)
    .map(choice => [choice.label, choice.custom]), [['Ollama', false]]);
});
