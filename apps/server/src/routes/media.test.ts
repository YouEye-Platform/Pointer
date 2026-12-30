import { expect, test } from "bun:test";
import { chatRouteRefusal, kindRefusal } from "../services/model-kind";

test("each route names the route that serves a model of another kind", () => {
  expect(chatRouteRefusal("Painter", ["image"])).toBe("Painter makes images; use /v1/images/generations");
  expect(chatRouteRefusal("Ears", ["speech"])).toBe("Ears transcribes speech; use /v1/audio/transcriptions");
  expect(chatRouteRefusal("Film", ["video"])).toBe("Film makes videos; use /v1/videos");
  expect(chatRouteRefusal("Writer", ["chat"])).toBeUndefined();
  expect(chatRouteRefusal("Voice", ["tts"])).toBe("Voice makes speech from text; use /v1/audio/speech");
  expect(chatRouteRefusal("Finder", ["embedding"])).toBe("Finder makes embeddings; use /v1/embeddings");
  expect(chatRouteRefusal("Sorter", ["rerank"])).toBe("Sorter re-ranks documents; use /v1/rerank");
  expect(chatRouteRefusal("Judge", ["decision"])).toBe("Judge answers decision questions; use /v1/decisions");
  expect(kindRefusal("Writer", ["chat"], "image")).toBe("Writer is a chat model; use /v1/chat/completions or /v1/responses");
  expect(kindRefusal("Film", ["video"], "speech")).toBe("Film makes videos; use /v1/videos");
  expect(kindRefusal("Painter", ["image"], "image")).toBeUndefined();
  // A model with a second kind serves both routes, and is named by its main one on a third.
  expect(kindRefusal("Luna", ["chat", "decision"], "decision")).toBeUndefined();
  expect(kindRefusal("Luna", ["chat", "decision"], "image")).toContain("is a chat model");
});
