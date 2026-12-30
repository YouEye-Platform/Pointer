import { expect, test } from "bun:test";
import { entryJobs, reorderJob, servedJobs, storedJobs } from "./group-jobs";
import type { ModelKind } from "./model-kind";

const luna = { kind: "chat", alsoKinds: ["decision"] };

test("a row without stored jobs is in its model's main list, and a further job is only there when added", () => {
  expect(entryJobs({ kinds: null }, luna)).toEqual(["chat"]);
  expect(entryJobs({}, { kind: "embedding" })).toEqual(["embedding"]);
  expect(entryJobs({ kinds: ["chat", "decision"] }, luna)).toEqual(["chat", "decision"]);
  expect(entryJobs({ kinds: ["decision"] }, luna)).toEqual(["decision"]);
  // Words of a later release, and a damaged value.
  expect(entryJobs({ kinds: ["song"] }, luna)).toEqual(["chat"]);
  expect(entryJobs({ kinds: "decision" }, luna)).toEqual(["chat"]);
});

test("a job counts only while the model can do it", () => {
  expect(servedJobs({ kinds: ["chat", "decision"] }, { kind: "chat" })).toEqual(["chat"]);
  expect(servedJobs({ kinds: ["decision"] }, { kind: "chat" })).toEqual([]);
  // A corrected type moves a row that has no jobs stored.
  expect(servedJobs({ kinds: null }, { kind: "rerank" })).toEqual(["rerank"]);
});

test("only what differs from the main kind is stored", () => {
  expect(storedJobs(["chat"], luna)).toBeNull();
  expect(storedJobs(["decision"], luna)).toEqual(["decision"]);
  expect(storedJobs(["chat", "decision", "chat"], luna)).toEqual(["chat", "decision"]);
});

const order = (rows: { id: string; jobs: ModelKind[] }[], ids: string[], job: ModelKind) =>
  ids.filter(id => rows.find(row => row.id === id)!.jobs.includes(job));

test("moving a row in one list keeps every other list's order", () => {
  const rows: { id: string; jobs: ModelKind[] }[] = [
    { id: "a", jobs: ["chat"] }, { id: "x", jobs: ["chat", "decision"] }, { id: "b", jobs: ["chat"] },
    { id: "pic", jobs: ["image"] }, { id: "y", jobs: ["decision"] }, { id: "pic2", jobs: ["image"] }];
  const moved = reorderJob(rows, "decision", ["y", "x"]);
  expect([...moved].sort()).toEqual(rows.map(row => row.id).sort());
  expect(order(rows, moved, "decision")).toEqual(["y", "x"]);
  expect(order(rows, moved, "chat")).toEqual(["a", "x", "b"]);
  expect(order(rows, moved, "image")).toEqual(["pic", "pic2"]);

  const chat = reorderJob(rows, "chat", ["b", "x", "a"]);
  expect(order(rows, chat, "chat")).toEqual(["b", "x", "a"]);
  expect(order(rows, chat, "decision")).toEqual(["x", "y"]);
  // Nothing moved: nothing changes.
  expect(reorderJob(rows, "chat", ["a", "x", "b"])).toEqual(rows.map(row => row.id));
});

test("rows that share pairs of lists keep them where one order can hold all", () => {
  const rows: { id: string; jobs: ModelKind[] }[] = [
    { id: "a", jobs: ["chat"] }, { id: "x", jobs: ["chat", "decision"] }, { id: "b", jobs: ["chat"] },
    { id: "z", jobs: ["image", "decision"] }, { id: "i", jobs: ["image"] }];
  const moved = reorderJob(rows, "decision", ["z", "x"]);
  expect(order(rows, moved, "decision")).toEqual(["z", "x"]);
  expect(order(rows, moved, "chat")).toEqual(["a", "x", "b"]);
  expect(order(rows, moved, "image")).toEqual(["z", "i"]);
});

test("two models that share both lists follow the list that is moved", () => {
  const rows: { id: string; jobs: ModelKind[] }[] = [
    { id: "a", jobs: ["chat"] }, { id: "x", jobs: ["chat", "decision"] }, { id: "y", jobs: ["chat", "decision"] }, { id: "b", jobs: ["chat"] }];
  const moved = reorderJob(rows, "decision", ["y", "x"]);
  expect(order(rows, moved, "decision")).toEqual(["y", "x"]);
  expect([...moved].sort()).toEqual(["a", "b", "x", "y"]);
  expect(moved.indexOf("a")).toBeLessThan(moved.indexOf("x"));
});
