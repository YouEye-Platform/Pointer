import { expect, test, type Page } from "@playwright/test";

/** The headers of YouEye's Settings pages: before 0.14, and since. */
const policy = (media: string) => `default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; ${media}connect-src 'self'; frame-ancestors 'none';`;
const BEFORE = { "content-security-policy": policy(""), "permissions-policy": "camera=(), microphone=(), geolocation=()" };
const SINCE = { "content-security-policy": policy("media-src 'self' blob:; "), "permissions-policy": "camera=(), microphone=(self), geolocation=()" };

async function openTest(page: Page, headers: Record<string, string>) {
  await page.route("http://127.0.0.1:3202/", async route => {
    const response = await route.fetch();
    await route.fulfill({ response, headers: { ...response.headers(), ...headers } });
  });
  await page.goto("/");
  const settings = page.locator("#pointer-settings");
  await expect(settings.getByRole("heading", { name: "Providers", exact: true })).toBeVisible();
  await page.evaluate(() => {
    const target = (id: string, kind: string) => ({ id, name: id, canonicalModelId: null, providers: [{ id, providerId: "p", providerName: "app-localai", providerAccountId: "a", providerAccountNickname: null, providerIconKey: "p", rawModelId: id, kinds: [kind] }] });
    // A tenth of a second of silence.
    const size = 1600, view = new DataView(new ArrayBuffer(44 + size));
    const word = (at: number, text: string) => [...text].forEach((letter, index) => view.setUint8(at + index, letter.charCodeAt(0)));
    word(0, "RIFF"); view.setUint32(4, 36 + size, true); word(8, "WAVEfmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, 8000, true); view.setUint32(28, 16000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); word(36, "data"); view.setUint32(40, size, true);
    (window as any).fixtureRespond = async (path: string, init: RequestInit) => {
      if (path === "/api/test-model/targets") return Response.json({ models: [target("reader", "tts"), target("listener", "speech")], providers: [{ id: "p", name: "app-localai", iconKey: "p", modelCount: 2 }] });
      if (path === "/api/test-model" && init.method === "POST") return new Response(view.buffer as ArrayBuffer, { headers: { "content-type": "audio/wav" } });
      if (path.startsWith("/api/stats/summary")) return Response.json({ recent: [] });
    };
    (window as any).pointerSettings.navigate("/test-model/tts~~");
  });
  await expect(settings.getByRole("heading", { name: "Test model", exact: true })).toBeVisible();
  await settings.getByRole("button", { name: "Run test" }).click();
  await expect(settings.getByText("Complete", { exact: true })).toBeVisible();
  return settings;
}

test("in a YouEye before 0.14 a made voice is downloaded and a clip is a file", async ({ page }) => {
  const settings = await openTest(page, BEFORE);
  await expect(settings.getByText("Playing it here needs YouEye 0.14 or newer. Download it instead.")).toBeVisible();
  await expect(settings.getByRole("link", { name: "Download" })).toHaveAttribute("download", "sound.wav");
  await settings.getByLabel("Type", { exact: true }).selectOption("speech");
  await expect(settings.getByText("Recording needs YouEye 0.14 or newer. You can choose a file.")).toBeVisible();
  await expect(settings.getByRole("button", { name: "Record", exact: true })).toHaveCount(0);
  await expect(settings.getByRole("button", { name: "Choose a file" })).toBeEnabled();
});

test("in a newer YouEye a made voice plays and a clip can be recorded", async ({ page }) => {
  const settings = await openTest(page, SINCE);
  const player = settings.getByLabel("The spoken text");
  await expect.poll(() => player.evaluate((sound: HTMLAudioElement) => sound.duration)).toBeCloseTo(0.1, 2);
  await expect(settings.getByText(/needs YouEye/)).toHaveCount(0);
  await settings.getByLabel("Type", { exact: true }).selectOption("speech");
  await expect(settings.getByRole("button", { name: "Record", exact: true })).toBeEnabled();
});
