import { expect, test } from "bun:test";
import { engineModelMetadata, KIND_RULES } from "./engine-model-metadata";

test("engine discovery retains reasoning support and supported efforts for native clients", () => {
  expect(engineModelMetadata({ namespaced: "fixture/model", supportsReasoning: true, reasoningEfforts: ["low", "high", "max"] }))
    .toEqual({ engineSelector: "fixture/model", kind: "chat", kindRules: KIND_RULES, supportsReasoning: true, wireCapabilities: { reasoningEfforts: ["low", "high", "max"] } });
});
test("unknown capabilities remain unknown; explicit denials and future effort values do not invent support", () => {
  expect(engineModelMetadata({ namespaced: "fixture/model" })).toEqual({ engineSelector: "fixture/model", kind: "chat", kindRules: KIND_RULES });
  expect(engineModelMetadata({ namespaced: "fixture/model", supportsTools: false, supportsReasoning: false, reasoningEfforts: ["high"] }))
    .toEqual({ engineSelector: "fixture/model", kind: "chat", kindRules: KIND_RULES, supportsTools: false, supportsReasoning: false });
  expect(engineModelMetadata({ namespaced: "fixture/model", supportsReasoning: true, reasoningEfforts: ["future", "low"] }).wireCapabilities)
    .toEqual({ reasoningEfforts: ["low"] });
});
test("each model gets its kind: image, speech, video and chat; unknown is chat", () => {
  const kind = (id: string, outputModalities?: string[]) => engineModelMetadata({ id, namespaced: `fixture/${id}` }, { outputModalities }).kind;
  expect(kind("gpt-image-1")).toBe("image");
  expect(kind("dall-e-3")).toBe("image");
  expect(kind("whisper-1")).toBe("speech");
  expect(kind("gpt-4o-mini-transcribe")).toBe("speech");
  // Speech is transcription; text to speech is its own kind, never chat and never speech.
  for (const id of ["tts-1", "tts-1-hd", "gpt-4o-mini-tts", "gemini-2.5-flash-preview-tts", "kokoro", "hexgrad/Kokoro-82M"])
    expect(kind(id)).toBe("tts");
  // The name decides even when the reference lists text among the outputs.
  expect(kind("gpt-4o-mini-tts", ["text", "audio"])).toBe("tts");
  expect(kind("sora-2")).toBe("video");
  expect(kind("grok-imagine-video-1.5-lite")).toBe("video");
  expect(kind("gpt-5.2")).toBe("chat");
  expect(kind("totally-unknown-model")).toBe("chat");
  // A Gemini model that answers in chat with inline images stays a chat model.
  expect(kind("gemini-3.1-flash-image")).toBe("chat");
  // The reference catalog decides when the id says nothing: no text output means a media model.
  expect(kind("studio-render", ["image"])).toBe("image");
  expect(kind("studio-voice", ["audio"])).toBe("tts");
  // Audio with text is a chat model that can also speak (gpt-4o-audio-preview).
  expect(kind("gpt-4o-audio-preview", ["text", "audio"])).toBe("chat");
  expect(kind("studio-writer", ["text", "image"])).toBe("chat");
  // An image or video word in the id does not outweigh a reference that says the model answers in text.
  for (const id of ["gemini-2.5-flash-image", "gemini-2.5-flash-image-preview", "gpt-5-image", "gpt-5-image-mini"]) {
    expect(kind(id, ["image", "text"])).toBe("chat");
    expect(kind(id)).toBe("image");
  }
  expect(kind("video-llava", ["text"])).toBe("chat");
  // A transcription model answers in text too: the engine's word decides it.
  expect(kind("whisper-1", ["text"])).toBe("speech");
  expect(kind("gpt-4o-transcribe", ["text"])).toBe("speech");
  expect(engineModelMetadata({ id: "studio-render", namespaced: "x/studio-render" }, { outputModalities: ["image"] }))
    .toEqual({ engineSelector: "x/studio-render", kind: "image", kindRules: KIND_RULES, outputModalities: ["image"] });
});
