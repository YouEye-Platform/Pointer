import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import {
  ENGINE_IMAGE_CHAT_MODELS, ENGINE_MEDIA_GENERATION_FAMILIES, ENGINE_TRANSCRIPTION_MODELS, engineStatedKind,
} from "../../../apps/server/src/services/model-kind";

// Pointer mirrors the pinned engine's media model families instead of loading
// engine internals into the server. This fails when an engine update changes them.
const source = (path: string) => readFileSync(new URL(`../node_modules/@bitkyc08/opencodex/src/${path}`, import.meta.url), "utf8");
const list = (text: string, pattern: RegExp) => [...(pattern.exec(text)?.[1] ?? "").matchAll(/"([^"]+)"/g)].map(match => match[1]);

test("the media model families match the pinned engine", () => {
  const parsing = source("codex/catalog/parsing.ts");
  expect(list(parsing, /MEDIA_GEN_FAMILIES = \[([^\]]*)\]/)).toEqual([...ENGINE_MEDIA_GENERATION_FAMILIES]);
  expect(list(parsing, /GEMINI_IMAGE_CHAT_MODEL_IDS = new Set\(\[([^\]]*)\]/)).toEqual([...ENGINE_IMAGE_CHAT_MODELS]);
  const audio = source("server/audio-transcriptions.ts");
  const constants = Object.fromEntries([...(source("server/audio-upstream.ts") + audio).matchAll(/const ([A-Z_]+) = "([^"]+)";/g)]
    .map(match => [match[1], match[2]]));
  const declared = /const MODELS = new Set\(\[([^\]]*)\]\)/.exec(audio)![1]!.split(",").map(part => part.trim())
    .map(part => part.startsWith('"') ? part.slice(1, -1) : constants[part]);
  expect(declared.sort()).toEqual([...ENGINE_TRANSCRIPTION_MODELS].sort());
  for (const id of source("images/video-capabilities.ts").match(/grok-imagine-video[\w.-]*/g)!) expect(engineStatedKind(id)).toBe("video");
});
