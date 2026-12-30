import { expect, test } from "bun:test";
import { passThrough } from "./relay-core";

const part = new Uint8Array([1, 2]);
/** A body that sends one part and then nothing, until it is let go. */
const stalled = (stopped: () => void = () => {}) => new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(part); }, cancel: stopped });

test("how a stream ended is said once, whoever ended it", async () => {
  const said: string[] = [];
  const pass = (body: ReadableStream<Uint8Array>, signal = new AbortController().signal, idle?: number) => passThrough(body, signal, outcome => { said.push(outcome); }, idle).getReader();
  const ends = () => said.splice(0);

  const whole = pass(new Response(part).body!);
  while (!(await whole.read()).done);
  expect(ends()).toEqual(["success"]);

  // The caller leaves while the next part is being waited for.
  let stops = 0;
  const left = pass(stalled(() => { stops++; }));
  await left.read();
  const waiting = left.read();
  await left.cancel();
  await waiting.catch(() => {});
  await Bun.sleep(5);
  expect([ends(), stops]).toEqual([["client_abort"], 1]);

  // The request's own signal breaks the read off first.
  const gone = new AbortController();
  let fail!: (error: Error) => void;
  const cut = pass(new ReadableStream({ start(controller) { controller.enqueue(part); fail = error => controller.error(error); } }), gone.signal);
  await cut.read();
  gone.abort();
  fail(new Error("cancelled"));
  await expect(cut.read()).rejects.toThrow("cancelled");
  await cut.cancel().catch(() => {});
  expect(ends()).toEqual(["client_abort"]);

  const silent = pass(stalled(() => { stops++; }), undefined, 20);
  await silent.read();
  await expect(silent.read()).rejects.toThrow("stopped answering");
  expect([ends(), stops]).toEqual([["incomplete_stream"], 2]);
});
