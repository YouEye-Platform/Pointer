import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {test} from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import * as React from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import {renderToStaticMarkup} from 'react-dom/server';

function evaluateModule(relativePath, imports = {}) {
  const filename = resolve(import.meta.dirname, '../src/lib', relativePath);
  const source = ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX},
  }).outputText;
  const exports = {};
  const require = name => {
    assert.ok(Object.hasOwn(imports, name), `Unexpected runtime dependency: ${name}`);
    return imports[name];
  };
  // Execute real source in separate module graphs, as createPointerUI does per invocation.
  const initialize = new vm.Script(`(function(exports, require) { ${source}\n})`, {filename}).runInNewContext({URL});
  initialize(exports, require);
  return exports;
}
const freshRuntime = () => evaluateModule('host-runtime.ts', {'./locale': evaluateModule('locale.ts')});

test('separate factory module graphs isolate locales, subscriptions and draft storage', () => {
  const first = freshRuntime(), second = freshRuntime();
  first.configureHostRuntime({locale: 'ru-RU'}); second.configureHostRuntime({locale: 'en-US'});
  first.pointerStorage.setItem('draft', 'first private draft'); second.pointerStorage.setItem('draft', 'second private draft');
  const firstChanges = [], secondChanges = [];
  const offFirst = first.subscribeInterfaceLocale(() => firstChanges.push(first.getInterfaceLocale()));
  const offSecond = second.subscribeInterfaceLocale(() => secondChanges.push(second.getInterfaceLocale()));
  first.setInterfaceLocale('fr-CA');
  assert.equal(first.getInterfaceLocale(), 'fr'); assert.equal(second.getInterfaceLocale(), 'en');
  assert.deepEqual(firstChanges, ['fr']); assert.deepEqual(secondChanges, []);
  assert.equal(first.pointerStorage.getItem('draft'), 'first private draft');
  assert.equal(second.pointerStorage.getItem('draft'), 'second private draft');
  first.configureHostRuntime(null);
  assert.equal(second.getInterfaceLocale(), 'en'); assert.equal(second.pointerStorage.getItem('draft'), 'second private draft');
  offFirst(); offSecond();
});

test('embedded provider avatars keep app images on the host and resolve bundled marks under the asset base', () => {
  const runtime = freshRuntime();
  runtime.configureHostRuntime({assetBase: 'https://box.example.test/api/pointer-ui/'});
  const embedded = evaluateModule('../embed/navigation.tsx', {
    react: React, 'react/jsx-runtime': jsxRuntime, '../lib/host-runtime': runtime,
  });
  const {IconAvatar} = evaluateModule('../components/IconAvatar.tsx', {
    react: React, 'react/jsx-runtime': jsxRuntime, 'next/image': {default: embedded.Image},
    '@/lib/brand-icons': {brandIcon: iconKey => ({normalized: iconKey, file: iconKey ? 'example.svg' : ''})},
  });
  const appIcon = '/settings/api/apps/local-models/icon';
  const render = props => renderToStaticMarkup(React.createElement(IconAvatar, {name: 'Local models', ...props}));

  assert.match(render({src: appIcon}), new RegExp(`<img src="${appIcon}"`));
  assert.match(render({iconKey: 'example'}), /https:\/\/box.example.test\/api\/pointer-ui\/icons\/brands\/example.svg/);
  assert.match(render({src: null}), /data-icon-kind="generic".*LM/);
  assert.match(render({src: null, name: "Мои модели"}), /data-icon-kind="generic".*ММ/);
});
