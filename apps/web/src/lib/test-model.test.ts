import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';
import {wav} from './recording';
import {askTarget, defaultComparisonSelection, linkedSelection, pictureType, readTestPath, targetsOf, testPath, testableKinds, type TestModelProviderTarget, type TestModelTargetsResponse} from './test-model';

const target = (id: string, kinds: TestModelProviderTarget['kinds'], extra: Partial<TestModelProviderTarget> = {}): TestModelProviderTarget => ({id, providerId: 'p', providerName: 'p', providerAccountId: 'a', providerAccountNickname: null, providerIconKey: 'p', rawModelId: id, kinds, ...extra});
const all: TestModelTargetsResponse = {
  models: [{id: 'm/chat', name: 'Chat', canonicalModelId: 'm/chat', providers: [target('chat', ['chat', 'decision'])]},
    {id: 'm/judge', name: 'Judge', canonicalModelId: 'm/judge', providers: [target('judge', ['decision']), target('judge-2', ['decision'], {providerAccountId: 'b', rawModelId: 'x~y/judge'})]}],
  providers: [{id: 'p', name: 'p', iconKey: 'p', modelCount: 2}, {id: 'q', name: 'q', iconKey: 'q', modelCount: 1}],
};

test('a type lists the models that serve it, the ones made for it first', () => {
  assert.deepEqual(testableKinds(all), ['chat', 'decision']);
  assert.deepEqual(targetsOf(all, 'decision').models.map(model => model.id), ['m/judge', 'm/chat']);
  assert.deepEqual(targetsOf(all, 'chat').models.map(model => model.id), ['m/chat']);
  assert.deepEqual(targetsOf(all, 'chat').providers.map(({id, modelCount}) => [id, modelCount]), [['p', 1]]);
  assert.deepEqual(targetsOf(all, 'image'), {models: [], providers: []});
});

test('a link to a test is one path segment and survives any model name', () => {
  for (const link of [{kind: 'decision', accountId: 'b', model: 'x~y/judge'}, {kind: 'chat', model: 'm/chat?a#b', accountId: undefined}, {kind: 'image', model: undefined, accountId: undefined}] as const) {
    const path = testPath(link);
    assert.match(path, /^\/test-model\/[^/?#]+$/);
    assert.deepEqual(readTestPath(path.slice('/test-model/'.length)), link);
  }
  assert.equal(readTestPath(undefined), null);
  assert.equal(readTestPath('unknown~~x'), null);
  assert.deepEqual(linkedSelection(all.models, {kind: 'decision', accountId: 'b', model: 'x~y/judge'}), {modelId: 'm/judge', targetId: 'judge-2'});
  assert.deepEqual(linkedSelection(all.models, {kind: 'decision', model: 'm/judge'}), {modelId: 'm/judge', targetId: 'judge'});
  assert.deepEqual(linkedSelection(all.models, {kind: 'chat', model: 'gone'}), {modelId: '', targetId: ''});
  assert.deepEqual(defaultComparisonSelection(all.models, {modelId: 'm/judge', targetId: 'judge'}), {modelId: 'm/judge', targetId: 'judge-2'});
});

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
/** Answers the page's requests in order; the paths asked are returned. */
function answers(...list: (() => Response)[]) {
  const asked: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request) => { asked.push(String(input instanceof Request ? input.url : input).replace(/^.*\/api\/test-model/, '')); return list.shift()!(); }) as typeof fetch;
  return asked;
}
const video = {kind: 'video', prompt: 'x'} as const;

test('an answer that takes minutes is asked for again until it is here', async () => {
  const asked = answers(() => Response.json({later: 'x'}, {status: 202}), () => Response.json({later: 'x'}, {status: 202}), () => Response.json({pictures: ['iVBORw0']}));
  assert.deepEqual(await askTarget(target('painter', ['image']), {kind: 'image', prompt: 'a boat'}, new AbortController().signal), {type: 'pictures', pictures: ['iVBORw0']});
  assert.deepEqual(asked, ['', '/answers/x', '/answers/x']);
});

test('a video is followed over a lost answer, until its file is here', async () => {
  const asked = answers(() => Response.json({id: 'v', status: 'waiting'}), () => new Response('busy', {status: 503}), () => Response.json({id: 'v', status: 'working', progress: 30}), () => Response.json({id: 'v', status: 'completed'}), () => new Response('film', {headers: {'content-type': 'video/mp4'}}));
  const progress: (number | null)[] = [];
  const answer = await askTarget(target('clips', ['video']), video, new AbortController().signal, value => progress.push(value), 1);
  assert.equal(answer.type === 'video' && await answer.file.text(), 'film');
  assert.deepEqual(asked, ['', '/videos/v', '/videos/v', '/videos/v', '/videos/v/content']);
  assert.deepEqual(progress, [null, null, 30]);
});

test('a video that failed or is gone ends the test with the reason', async () => {
  answers(() => Response.json({id: 'v', status: 'failed', error: 'The provider declined this video.'}));
  await assert.rejects(askTarget(target('clips', ['video']), video, new AbortController().signal, undefined, 1), /declined this video/);
  answers(() => Response.json({id: 'v', status: 'waiting'}), () => Response.json({error: 'This video is no longer here.'}, {status: 404}));
  await assert.rejects(askTarget(target('clips', ['video']), video, new AbortController().signal, undefined, 1), /no longer here/);
});

test('stopping ends the wait for a video', async () => {
  const asked = answers(() => Response.json({id: 'v', status: 'waiting'}));
  const stop = new AbortController();
  const run = askTarget(target('clips', ['video']), video, stop.signal, () => stop.abort(), 60_000);
  await assert.rejects(run);
  assert.equal(asked.length, 1);
});

test('a model that declines to decide has no probability', async () => {
  answers(() => Response.json({refused: true}));
  assert.deepEqual(await askTarget(target('judge', ['decision']), {kind: 'decision', text: 'a', question: 'b'}, new AbortController().signal), {type: 'decision', probability: null});
});

test('a recording is a WAV every transcription server reads', () => {
  const view = new DataView(wav(new Float32Array([0, 1, -1, 2]), 16_000));
  const word = (at: number) => String.fromCharCode(...[0, 1, 2, 3].map(index => view.getUint8(at + index)));
  assert.deepEqual([word(0), word(8), word(12), word(36)], ['RIFF', 'WAVE', 'fmt ', 'data']);
  assert.deepEqual([view.getUint32(4, true), view.getUint16(22, true), view.getUint32(24, true), view.getUint32(28, true), view.getUint32(40, true), view.byteLength], [44, 1, 16_000, 32_000, 8, 52]);
  assert.deepEqual([0, 1, 2, 3].map(index => view.getInt16(44 + index * 2, true)), [0, 32_767, -32_767, 32_767]);
});

test('a picture says its type by its first bytes', () => {
  assert.deepEqual(['iVBORw0', '/9j/4AA', 'UklGRh4', 'R0lGODl'].map(pictureType), ['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
});
