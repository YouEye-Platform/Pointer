import { afterAll, expect, test } from "bun:test";
import { aspectRatio, formImageJob, imageRequest, jsonImageJob, ownFile, ownFileUrl, pictureType, withPictures } from "./image-requests";
import { connectionVendor } from "./provider-vendor";
import type { RelayConnection } from "./relay";

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]);
const pngUrl = `data:image/png;base64,${Buffer.from(png).toString("base64")}`;
const connection = (baseUrl: string, extra: Partial<RelayConnection> = {}): RelayConnection =>
  ({ name: "studio", owner: "alice", baseUrl, keys: ["k"], headers: {}, allowPrivateNetwork: true, app: false, engineVideo: false, ...extra });
const servers: { stop: (now: boolean) => unknown }[] = [];
afterAll(() => { for (const server of servers) server.stop(true); });

function libraryForm() {
  const form = new FormData();
  form.set("model", "Painter"); form.set("prompt", "add a hat"); form.set("n", "2"); form.set("size", "1536x1024"); form.set("quality", "high");
  form.append("image[]", new File([png], "one.png", { type: "image/png" }));
  form.append("image[]", new File([png], "two.png"));
  return form;
}

test("the provider is told by the connection's address", () => {
  const vendor = (baseUrl: string) => connectionVendor({ baseUrl });
  expect(["https://api.openai.com/v1", "https://eu.api.openai.com/v1", "https://openrouter.ai/api/v1", "https://api.x.ai/v1", "http://localai:8080/v1", "https://openai.com.example.test/v1"].map(vendor))
    .toEqual(["openai", "openai", "openrouter", "xai", "server", "server"]);
});

test("a generation goes on as it came, in each provider's words", () => {
  const job = (extra: object = {}) => jsonImageJob({ model: "Painter", prompt: "a lighthouse", size: "1536x1024", quality: "hd", style: "vivid", ...extra }, false);
  expect(imageRequest(job(), "openai", "gpt-image-1")).toEqual({ path: "/images/generations",
    json: { model: "gpt-image-1", prompt: "a lighthouse", size: "1536x1024", quality: "hd", style: "vivid" } });
  expect(imageRequest(job({ steps: 4 }), "server", "flux")).toMatchObject({ path: "/images/generations", json: { model: "flux", steps: 4 } });
  expect(imageRequest(job({ aspect_ratio: "16:9" }), "openrouter", "google/gemini-3-pro-image")).toEqual({ path: "/images",
    json: { model: "google/gemini-3-pro-image", prompt: "a lighthouse", size: "1536x1024", aspect_ratio: "16:9", quality: "high" } });
  expect(imageRequest(job(), "openrouter", "x-ai/grok-imagine")).toMatchObject({ json: { aspect_ratio: "3:2" } });
  expect(imageRequest(job({ quality: "standard" }), "xai", "grok-imagine")).toEqual({ path: "/images/generations",
    json: { model: "grok-imagine", prompt: "a lighthouse", style: "vivid", aspect_ratio: "3:2" } });
  expect(() => jsonImageJob({ prompt: " " }, false)).toThrow("prompt");
});

test("an edit reaches each provider in the form it reads, whichever way it came", async () => {
  const fromForm = await formImageJob(libraryForm());
  const fromJson = jsonImageJob({ prompt: "add a hat", n: 2, images: [{ image_url: pngUrl }, { type: "image_url", image_url: { url: pngUrl } }] }, true);
  for (const job of [fromForm, fromJson]) {
    for (const vendor of ["openai", "server"] as const) {
      const request = imageRequest(job, vendor, "gpt-image-1");
      if (!("form" in request)) throw new Error("expected a form");
      expect(request.path).toBe("/images/edits");
      expect([request.form.get("model"), request.form.get("prompt"), request.form.get("n")]).toEqual(["gpt-image-1", "add a hat", "2"]);
      const files = request.form.getAll("image[]") as File[];
      expect(files.map(file => file.type)).toEqual(["image/png", "image/png"]);
      expect(new Uint8Array(await files[1]!.arrayBuffer())).toEqual(png);
    }
    expect(imageRequest(job, "openrouter", "m")).toMatchObject({ path: "/images", json: { model: "m", prompt: "add a hat", n: 2,
      input_references: [{ type: "image_url", image_url: { url: pngUrl } }, { type: "image_url", image_url: { url: pngUrl } }] } });
    expect(imageRequest(job, "xai", "m")).toMatchObject({ path: "/images/edits", json: { images: [{ type: "image_url", url: pngUrl }, { type: "image_url", url: pngUrl }] } });
  }
  // A prompt that is the word for yes stays a prompt.
  const yes = libraryForm();
  yes.set("prompt", "true"); yes.set("stream", "true");
  expect((await formImageJob(yes)).fields).toMatchObject({ prompt: "true", stream: true });
  // OpenRouter's own way to give a new picture something to go by.
  const references = [{ type: "image_url", image_url: { url: pngUrl } }];
  expect(imageRequest(jsonImageJob({ prompt: "p", input_references: references }, false), "openrouter", "m")).toEqual({ path: "/images", json: { model: "m", prompt: "p", input_references: references } });
  // One picture is `image`, for servers that read only that name.
  const single = imageRequest(jsonImageJob({ prompt: "p", image: pngUrl, mask: pngUrl }, true), "server", "m");
  expect("form" in single && [single.form.get("image"), single.form.get("mask")].every(file => file instanceof File)).toBe(true);
});

test("what a provider cannot take is said, not dropped", () => {
  const edit = (extra: object) => jsonImageJob({ prompt: "p", ...extra }, true);
  expect(() => edit({})).toThrow("needs a picture");
  expect(() => edit({ image: "file:///etc/passwd" })).toThrow("http(s) address");
  expect(() => edit({ images: Array(17).fill(pngUrl) })).toThrow("at most 16");
  expect(() => imageRequest(edit({ image: pngUrl, mask: pngUrl }), "openrouter", "m")).toThrow("no mask");
  expect(() => imageRequest(edit({ image: "https://example.test/a.png" }), "server", "m")).toThrow("not its address");
  expect(() => imageRequest(edit({ images: [{ file_id: "file-1" }] }), "openrouter", "m")).toThrow("kept at OpenAI");
  // OpenAI itself reads both.
  expect(imageRequest(edit({ images: [{ file_id: "file-1" }, { image_url: "https://example.test/a.png" }] }), "openai", "m"))
    .toEqual({ path: "/images/edits", json: { prompt: "p", model: "m", images: [{ file_id: "file-1" }, { image_url: "https://example.test/a.png" }] } });
});

test("pixels become the nearest usual shape", () => {
  expect(["1024x1024", "1792x1024", "1024x1536", "1920x1080", "auto", 5, "0x0"].map(size => aspectRatio(size))).toEqual(["1:1", "16:9", "2:3", "16:9", undefined, undefined, undefined]);
  expect(pictureType(new Uint8Array([1, 2, 3]))).toBeUndefined();
});

test("only addresses the caller cannot reach are fetched, and only from the connection's own address", () => {
  const app = connection("http://10.1.2.3:8080/v1");
  expect(ownFileUrl("http://10.1.2.3:8080/generated-images/a.png", app)).toBe("http://10.1.2.3:8080/generated-images/a.png");
  expect(ownFileUrl("/generated-images/a.png?x=1", app)).toBe("http://10.1.2.3:8080/generated-images/a.png?x=1");
  // The name the app knows itself by, or an address it had before.
  expect(ownFileUrl("http://localhost:9000/a.png", app)).toBe("http://10.1.2.3:8080/a.png");
  expect(ownFileUrl("http://10.9.9.9/a.png", app)).toBe("http://10.1.2.3:8080/a.png");
  expect(ownFileUrl("https://cdn.example.test/a.png", app)).toBeUndefined();
  expect(ownFileUrl("file:///etc/passwd", app)).toBeUndefined();
  const far = connection("https://api.example.test/v1", { allowPrivateNetwork: false });
  expect(ownFileUrl("http://10.1.2.3/a.png", far)).toBeUndefined();
  expect(ownFileUrl("https://api.example.test/files/a.png", far)).toBe("https://api.example.test/files/a.png");
});

test("a Market app that names its web address is asked itself; nobody else's name is", async () => {
  const names: Record<string, string[]> = { "studio.box.example": ["192.168.1.5"], "cdn.example.test": ["8.8.8.8"], "both.example.test": ["8.8.8.8", "10.0.0.1"] };
  const resolve = async (host: string) => { if (!names[host]) throw new Error("ENOTFOUND"); return names[host]; };
  const app = connection("http://10.1.2.3:8080/v1", { app: true });
  expect(await ownFile("https://studio.box.example/generated-images/a.png?x=1", app, resolve)).toBe("http://10.1.2.3:8080/generated-images/a.png?x=1");
  expect(await ownFile("/a.png", app, resolve)).toBe("http://10.1.2.3:8080/a.png");
  for (const url of ["https://cdn.example.test/a.png", "https://both.example.test/a.png", "https://nowhere.example.test/a.png", "https://8.8.8.8/a.png", "file:///etc/passwd"])
    expect(await ownFile(url, app, resolve)).toBeUndefined();
  expect(await ownFile("https://studio.box.example/a.png", connection("http://10.1.2.3:8080/v1"), resolve)).toBeUndefined();
});

test("a picture on the provider's own address is given in the answer; another address stays", async () => {
  const asked: string[] = [];
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    const path = new URL(request.url).pathname;
    asked.push(`${path} ${request.headers.get("authorization")}`);
    return path === "/ok.png" ? new Response(png) : path === "/page" ? new Response("<html>", { headers: { "content-type": "text/html" } }) : new Response("", { status: 404 });
  } });
  servers.push(server);
  const own = connection(`http://127.0.0.1:${server.port}/v1`);
  const answer = { created: 1, data: [{ url: `http://127.0.0.1:${server.port}/ok.png`, revised_prompt: "x" }, { url: "https://cdn.example.test/b.png" }, { b64_json: "aa" }] };
  expect(await withPictures(answer, own)).toEqual({ created: 1, data: [
    { b64_json: Buffer.from(png).toString("base64"), media_type: "image/png", revised_prompt: "x" }, { url: "https://cdn.example.test/b.png" }, { b64_json: "aa" }] });
  expect(asked).toEqual(["/ok.png Bearer k"]);
  await expect(withPictures({ data: [{ url: "/gone.png" }] }, own)).rejects.toThrow("404");
  await expect(withPictures({ data: [{ url: "/page" }] }, own)).rejects.toThrow("something else");
  expect(await withPictures({ error: "x" }, own)).toEqual({ error: "x" });
});
