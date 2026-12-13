import { expect, test } from "bun:test";
import { chatRouteRefusal, MEDIA_KIND_ROUTES } from "../services/model-kind";
import { engineMediaConnection, mediaRouteRefusal } from "./media";

test("each route names the route that serves a model of another kind", () => {
  expect(chatRouteRefusal("Painter", "image")).toBe("Painter makes images; use /v1/images/generations");
  expect(chatRouteRefusal("Ears", "speech")).toBe("Ears transcribes speech; use /v1/audio/transcriptions");
  expect(chatRouteRefusal("Film", "video")).toBe("Film makes videos; use /v1/videos");
  expect(chatRouteRefusal("Writer", "chat")).toBeUndefined();
  // Text to speech is listed but no route serves it yet.
  expect(chatRouteRefusal("Voice", "tts")).toBe("Voice makes speech from text, which no route here serves yet");
  expect(mediaRouteRefusal("Voice", "tts", "speech")).toBe("Voice makes speech from text, which no route here serves yet");
  expect(mediaRouteRefusal("Writer", "chat", "image")).toBe("Writer is a chat model; use /v1/chat/completions or /v1/responses");
  expect(mediaRouteRefusal("Film", "video", "speech")).toBe(`Film is a video model; use ${MEDIA_KIND_ROUTES.video}`);
  expect(mediaRouteRefusal("Painter", "image", "image")).toBeUndefined();
});

test("image and transcription jobs go through a usable OpenAI API key only", () => {
  expect(engineMediaConnection(["openai-apikey", "openai"])).toBe("openai-apikey");
  expect(engineMediaConnection(["studio", "openai-apikey"])).toBe("openai-apikey");
  // The ChatGPT sign-in is not offered: it never takes a job.
  expect(engineMediaConnection(["openai"])).toBeUndefined();
  expect(engineMediaConnection(["studio", "google-antigravity"])).toBeUndefined();
});
