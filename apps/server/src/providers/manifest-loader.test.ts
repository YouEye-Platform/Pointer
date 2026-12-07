import { describe, expect, test } from "bun:test";
import { loadHandler, loadManifests } from "./manifest-loader";

describe("provider handler packaging", () => {
  test.each(["codex", "google-gemini", "xai-grok"])(
    "loads the repository-owned %s handler from the server bundle",
    async (handlerId) => {
      await expect(loadHandler(handlerId)).resolves.not.toBeNull();
    },
  );
});

describe("OpenRouter app attribution", () => {
  test("names YouEye with its public address, the same on every box, and lists it publicly", async () => {
    const openrouter = (await loadManifests()).find((manifest) => manifest.id === "openrouter");
    expect(openrouter?.headers).toEqual({
      "HTTP-Referer": "https://youeye.me",
      "X-OpenRouter-Title": "YouEye",
      "X-Title": "YouEye",
      "X-OpenRouter-Categories": "personal-agent,general-chat",
    });
  });
});
