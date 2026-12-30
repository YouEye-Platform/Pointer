import { expect, test, type Page, type Route } from "@playwright/test";

const capabilities = {
  contractVersion: "1",
  deploymentMode: "standalone",
  localAuthAvailable: true,
  surface: "combined",
  managementContractVersion: "platform-v1",
  inferenceContractVersion: "gateway-v1",
};

const targets = {
  models: [{
    id: "model/example-reasoning",
    name: "Example Reasoning",
    canonicalModelId: "model/example-reasoning",
    providers: [{
      id: JSON.stringify(["example", "example/reasoning"]),
      providerId: "example",
      providerName: "Example Provider",
      providerIconKey: "example",
      rawModelId: "example/reasoning",
      providerAccountId: "acc-1",
      kinds: ["chat"],
    }],
  }],
  providers: [{
    id: "example",
    name: "Example Provider",
    iconKey: "example",
    modelCount: 1,
  }],
};

async function mockTestModel(page: Page, stream: string) {
  await page.addInitScript(() => localStorage.setItem("pointer_token", "fixture-jwt"));
  await page.route("**/.well-known/pointer", (route) => route.fulfill({ json: capabilities }));
  await page.route("**/api/**", async (route: Route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    if (pathname === "/api/auth/me") {
      return route.fulfill({
        json: { id: "fixture-user", email: "user@example.test", name: "User", role: "user" },
      });
    }
    if (pathname === "/api/test-model/targets") return route.fulfill({ json: targets });
    if (pathname === "/api/stats/summary") {
      return route.fulfill({
        json: {
          summary: {},
          daily: [],
          recent: [],
        },
      });
    }
    if (pathname === "/api/test-model" && request.method() === "POST") {
      return route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: stream,
      });
    }
    return route.fulfill({ status: 404, json: { error: "Not found" } });
  });
}

test("shows reasoning separately and completes only after a clean terminal", async ({ page }) => {
  await mockTestModel(page, [
    'data: {"choices":[{"index":0,"delta":{"role":"assistant"},"finish_reason":null}]}',
    "",
    'data: {"choices":[{"index":0,"delta":{"reasoning_content":"Checking the route."},"finish_reason":null}]}',
    "",
    'data: {"choices":[{"index":0,"delta":{"content":"OK"},"finish_reason":null}]}',
    "",
    'data: {"choices":[],"usage":{"prompt_tokens":4,"completion_tokens":5,"total_tokens":9}}',
    "",
    'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}',
    "",
    "data: [DONE]",
    "",
  ].join("\n"));

  await page.goto("/test-model");
  await expect(page.getByLabel("Max output tokens")).toHaveValue("512");
  await page.getByRole("button", { name: "Run test" }).click();

  await expect(page.getByText("Complete", { exact: true })).toBeVisible();
  await expect(page.getByText("OK", { exact: true })).toBeVisible();
  const reasoning = page.getByText(/Reasoning received/);
  await expect(reasoning).toBeVisible();
  await reasoning.click();
  await expect(page.getByTestId("test-reasoning-output")).toContainText("Checking the route.");
  await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);
});

test("surfaces an SSE error and never reports the run as complete", async ({ page }) => {
  await mockTestModel(page, [
    'data: {"choices":[{"index":0,"delta":{"content":"partial"},"finish_reason":null}]}',
    "",
    'data: {"error":{"type":"server_error","code":"upstream_error","message":"The provider stream could not be completed."}}',
    "",
    "data: [DONE]",
    "",
  ].join("\n"));

  await page.goto("/test-model");
  await page.getByRole("button", { name: "Run test" }).click();

  await expect(page.getByText("Failed", { exact: true })).toBeVisible();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("The provider stream could not be completed.");
  await expect(page.getByText("Complete", { exact: true })).toHaveCount(0);
  await expect(page.getByText("partial", { exact: true })).toBeVisible();
});

/** One model for each type, through a paid provider and, for video, an app on the box. */
const account = (name: string) => ({ providerId: name, providerName: name, providerAccountId: `acc-${name}`, providerAccountNickname: null, providerIconKey: name });
const oneOfEach = {
  models: [["gpt-6", "chat"], ["painter", "image"], ["listener", "speech"], ["reader", "tts"], ["embedder", "embedding"], ["sorter", "rerank"], ["judge", "decision"], ["clips", "video"]]
    .map(([id, kind]) => ({ id, name: id, canonicalModelId: null, providers: [{ ...account("example"), id: `example:${id}`, rawModelId: `vendor/${id}`, kinds: [kind], ...(kind === "tts" ? { voices: ["alloy", "coral"] } : {}) },
      ...(kind === "video" ? [{ ...account("app-localai"), id: "app:clips", rawModelId: "clips", kinds: ["video"] }] : [])] })),
  providers: [{ id: "example", name: "example", iconKey: "example", modelCount: 8 }, { id: "app-localai", name: "app-localai", iconKey: "app-localai", modelCount: 1 }],
};
const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

async function mockEveryType(page: Page) {
  const asked: Record<string, any>[] = [];
  let polls = 0;
  await mockTestModel(page, "");
  await page.route("**/api/test-model/targets", route => route.fulfill({ json: oneOfEach }));
  await page.route("**/api/test-model/videos/v1", route => route.fulfill({ json: ++polls < 2 ? { id: "v1", status: "working", progress: 40 } : { id: "v1", status: "completed" } }));
  await page.route("**/api/test-model/videos/v1/content", route => route.fulfill({ contentType: "video/mp4", body: "film" }));
  await page.route("**/api/test-model", route => {
    const request = route.request();
    if (request.headers()["content-type"]!.startsWith("multipart/")) {
      asked.push({ kind: "speech", form: request.postDataBuffer()!.toString("latin1") });
      return route.fulfill({ json: { text: "Hello there" } });
    }
    const body = request.postDataJSON();
    asked.push(body);
    if (body.kind === "image") return route.fulfill({ json: { pictures: [PIXEL] } });
    if (body.kind === "tts") return route.fulfill({ contentType: "audio/mpeg", body: "sound" });
    if (body.kind === "video") return route.fulfill({ json: { id: "v1", status: "waiting" } });
    if (body.kind === "decision") return route.fulfill({ json: { probability: 0.97 } });
    return route.fulfill({ json: { results: [{ index: 1, score: 0.91 }, { index: 0, score: 0.2 }, { index: 2, score: 0.1 }], ...(body.kind === "embedding" ? { dimensions: 384 } : {}) } });
  });
  return asked;
}
const result = (page: Page) => page.getByRole("main").locator(".test-result");

test("tries a model of every type and shows what it made", async ({ page }) => {
  const asked = await mockEveryType(page);
  await page.goto("/test-model");
  const choose = (name: string) => page.getByLabel("Type", { exact: true }).selectOption({ label: name });
  const run = async () => { await page.getByRole("button", { name: "Run test" }).click(); await expect(page.getByText("Complete", { exact: true })).toBeVisible(); };

  await choose("Images");
  await page.getByLabel("Describe the picture").fill("A red boat");
  await run();
  await expect(result(page).getByRole("img", { name: "The picture the model made" })).toBeVisible();
  expect(asked.at(-1)).toMatchObject({ kind: "image", prompt: "A red boat", modelId: "vendor/painter", providerId: "example", providerAccountId: "acc-example" });

  await choose("Text to speech");
  await page.getByLabel("Voice").selectOption("coral");
  await run();
  await expect(result(page).getByRole("link", { name: "Download" })).toHaveAttribute("download", "sound.mp3");
  expect(asked.at(-1)).toMatchObject({ kind: "tts", voice: "coral" });

  await choose("Speech to text");
  await page.getByRole("button", { name: "Run test" }).click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Record or choose a clip first.");
  await page.locator('input[type="file"]').setInputFiles({ name: "hello.wav", mimeType: "audio/wav", buffer: Buffer.from("RIFF") });
  await run();
  await expect(result(page)).toContainText("Hello there");
  expect(asked.at(-1)!.form).toContain('filename="hello.wav"');

  await choose("Re-ranking");
  await run();
  await expect(result(page).getByRole("listitem").first()).toContainText("I forgot my password");
  expect(asked.at(-1)).toMatchObject({ kind: "rerank", query: "How do I get back into my account?" });
  expect(asked.at(-1)!.texts).toHaveLength(3);

  await choose("Embeddings");
  await run();
  await expect(result(page)).toContainText("Each text became 384 numbers.");

  await choose("Decisions");
  await run();
  await expect(result(page)).toContainText("Yes");
  await expect(result(page)).toContainText("97%");
});

test("a video asks first when it costs money, and is followed until it is done", async ({ page }) => {
  const asked = await mockEveryType(page);
  await page.goto("/test-model/video~~clips");
  await page.getByRole("button", { name: "Run test" }).click();
  const dialog = page.getByRole("dialog", { name: "Make a video?" });
  await expect(dialog).toContainText("charges for each video");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect(asked).toHaveLength(0);

  await page.getByRole("button", { name: "Run test" }).click();
  await dialog.getByRole("button", { name: "Make it" }).click();
  await expect(result(page)).toContainText("40% done");
  // The stand-in file is no film: what does not play can still be downloaded.
  await expect(result(page)).toContainText("This browser cannot play it. Download it instead.");
  await expect(result(page).getByRole("link", { name: "Download" })).toHaveAttribute("download", "video.mp4");
  expect(asked).toHaveLength(1);

  await page.getByLabel("Run through").selectOption("app:clips");
  await page.getByRole("button", { name: "Run test" }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => asked.length).toBe(2);
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(page.getByText("Stopped", { exact: true })).toBeVisible();
});

test("opens on the type and the model a link names, and says when it cannot be tried", async ({ page }) => {
  await mockEveryType(page);
  await page.goto(`/test-model/${encodeURIComponent("rerank~acc-example~vendor/sorter")}`);
  await expect(page.getByLabel("Type", { exact: true })).toHaveValue("rerank");
  await expect(page.getByRole("combobox", { name: "Model", exact: true })).toHaveValue("sorter");
  await page.goto(`/test-model/${encodeURIComponent("rerank~acc-example~vendor/gone")}`);
  await expect(page.getByRole("main").getByRole("alert")).toContainText("cannot be tried right now");
});

test("records a clip from the microphone", async ({ browser }) => {
  const context = await browser.newContext({ permissions: ["microphone"] });
  const page = await context.newPage();
  // A tone instead of a microphone, which a test computer has none of.
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      const audio = new AudioContext(), tone = audio.createOscillator(), out = audio.createMediaStreamDestination();
      tone.connect(out); tone.start();
      return out.stream;
    };
  });
  const asked = await mockEveryType(page);
  await page.goto("/test-model/speech~~");
  await page.getByRole("button", { name: "Record", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "of 60 seconds" })).toBeVisible();
  await page.waitForTimeout(1_200);
  await page.getByRole("button", { name: "Stop recording" }).click();
  await expect(page.getByText("Your recording")).toBeVisible();
  await page.getByRole("button", { name: "Run test" }).click();
  await expect(page.getByText("Complete", { exact: true })).toBeVisible();
  // 16 kHz, mono, 16 bits.
  const form = asked.at(-1)!.form as string, header = Buffer.from(form.slice(form.indexOf("RIFF"), form.indexOf("RIFF") + 44), "latin1");
  expect([header.readUInt16LE(22), header.readUInt32LE(24), header.readUInt16LE(34)]).toEqual([1, 16_000, 16]);
  expect(header.readUInt32LE(40)).toBeGreaterThan(16_000);
  await context.close();
});
