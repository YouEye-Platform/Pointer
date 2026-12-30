import { expect, test } from "bun:test";
import { regionalAddress } from "../routes/relay-videos";
import { formVideoJob, jsonVideoJob, localVideo, openAiVideo, openRouterVideo, pixelSize, videoAnswer, videoState, xaiJob, xaiVideo, type VideoStyle } from "./video-requests";

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]);
const pngUrl = `data:image/png;base64,${Buffer.from(png).toString("base64")}`;
const picture = (url: string) => ({ type: "image_url", image_url: { url } });

test("a request in either style becomes the one its provider reads", async () => {
  const one = jsonVideoJob({ model: "film", prompt: "a lighthouse", seconds: "4", size: "1280x720", seed: 7 });
  expect(one.style).toBe("openai");
  expect(openRouterVideo(one, "maker/film")).toEqual({ model: "maker/film", prompt: "a lighthouse", duration: 4, size: "1280x720", seed: 7 });
  expect(openAiVideo(one, "film-1")).toEqual({ json: { model: "film-1", prompt: "a lighthouse", seconds: "4", size: "1280x720", seed: 7 } });
  expect(localVideo(one, "film-1")).toEqual({ model: "film-1", prompt: "a lighthouse", seconds: "4", size: "1280x720", seed: 7, response_format: "url" });

  const two = jsonVideoJob({ model: "film", prompt: "a lighthouse", duration: 5, resolution: "720p", aspect_ratio: "9:16", generate_audio: false,
    frame_images: [{ ...picture(pngUrl), frame_type: "first_frame" }, { ...picture("https://files.example.test/end.png"), frame_type: "last_frame" }] });
  expect(two.style).toBe("openrouter");
  expect(openRouterVideo(two, "maker/film", "job-1")).toEqual({ model: "maker/film", prompt: "a lighthouse", duration: 5, resolution: "720p", aspect_ratio: "9:16",
    generate_audio: false, previous_job_id: "job-1",
    frame_images: [{ ...picture(pngUrl), frame_type: "first_frame" }, { ...picture("https://files.example.test/end.png"), frame_type: "last_frame" }] });
  expect(localVideo(two, "film-1")).toMatchObject({ seconds: "5", size: "720x1280", start_image: pngUrl, end_image: "https://files.example.test/end.png" });
  expect(() => openAiVideo(two, "film-1")).toThrow("no last frame");

  const form = new FormData();
  form.set("model", "film"); form.set("prompt", "a lighthouse"); form.set("seconds", "8"); form.set("input_reference", new File([png], "in.png", { type: "image/png" }));
  const three = await formVideoJob(form);
  const sent = openAiVideo(three, "film-1") as { form: FormData };
  expect([sent.form.get("model"), sent.form.get("seconds"), (sent.form.get("input_reference") as File).size]).toEqual(["film-1", "8", png.length]);
  expect(openRouterVideo(three, "maker/film")).toMatchObject({ duration: 8, frame_images: [{ ...picture(pngUrl), frame_type: "first_frame" }] });
});

test("sound and pictures to go by reach the providers that take them", () => {
  const audio = { type: "audio_url", audio_url: { url: "https://files.example.test/voice.mp3" } };
  const film = { type: "video_url", video_url: { url: "https://files.example.test/scene.mp4" } };
  const job = jsonVideoJob({ prompt: "x", input_references: [picture(pngUrl), audio] });
  expect(openRouterVideo(job, "m").input_references).toEqual([picture(pngUrl), audio]);
  expect(localVideo(job, "m")).toMatchObject({ ref_images: [pngUrl], ref_audios: ["https://files.example.test/voice.mp3"] });
  expect(localVideo(jsonVideoJob({ prompt: "x", input_references: [audio] }), "m").audio).toBe("https://files.example.test/voice.mp3");
  expect(() => localVideo(jsonVideoJob({ prompt: "x", input_references: [film] }), "m")).toThrow("no video reference");
});

test("what cannot be done is refused with the reason", async () => {
  for (const [body, said] of [
    [{ model: "film" }, "prompt is required"], [{ prompt: "x", callback_url: "https://app.example.test" }, "callback_url"], [{ prompt: "x", seconds: "long" }, "number of seconds"],
    [{ prompt: "x", seconds: 0 }, "number of seconds"], [{ prompt: "x", frame_images: [picture(pngUrl)] }, "frame_type"], [{ prompt: "x", size: 5 }, "size must be a text"],
  ] as const) expect(() => jsonVideoJob(body)).toThrow(said);
  const form = new FormData();
  form.set("prompt", "x"); form.set("mask", new File([png], "mask.png"));
  await expect(formVideoJob(form)).rejects.toThrow("Unexpected file: mask");
  expect(() => openRouterVideo(jsonVideoJob({ prompt: "x", seconds: 2.5 }), "m")).toThrow("whole seconds");
  expect(() => pixelSize({ resolution: "huge" })).toThrow("resolution huge");
  expect(pixelSize({ resolution: "1080p" })).toBe("1920x1080");
  expect(pixelSize({ ratio: "1:1" })).toBe("720x720");
  expect(pixelSize({})).toBeUndefined();
});

test("a job reads in the caller's style, whatever the provider calls its states", () => {
  const view = (style: VideoStyle) => ({ id: "video_ptr_x", address: "https://ai.example.test/v1/videos/video_ptr_x", style, model: "Film", createdAt: 5 });
  expect(["pending", "queued", "in_progress", "completed", "cancelled", "expired", undefined].map(videoState))
    .toEqual(["waiting", "waiting", "in_progress", "completed", "failed", "failed", "waiting"]);
  expect(videoAnswer({ id: "theirs", status: "pending", model: "maker/film" }, view("openai"))).toMatchObject({ id: "video_ptr_x", model: "Film", status: "queued", error: null, created_at: 5 });
  const waiting = videoAnswer({ status: "queued" }, view("openrouter"));
  expect(waiting.status).toBe("pending");
  expect("error" in waiting || "unsigned_urls" in waiting).toBe(false);
  // The provider's own addresses stay here: they may need its key.
  const done = videoAnswer({ status: "completed", unsigned_urls: ["https://a.example.test/1", "https://a.example.test/2"], polling_url: "https://theirs.example.test", usage: { cost: 0.4 } }, view("openrouter"));
  expect(done).toMatchObject({ progress: 100, usage: { cost: 0.4 }, polling_url: view("openai").address,
    unsigned_urls: [`${view("openai").address}/content`, `${view("openai").address}/content?index=1`] });
  expect(videoAnswer({ status: "failed", error: "Not allowed" }, view("openrouter")).error).toBe("Not allowed");
  expect(videoAnswer({ status: "failed", error: { code: "policy", message: "Not allowed" } }, view("openai")).error).toEqual({ code: "policy", message: "Not allowed" });
  expect(videoAnswer({ status: "expired" }, view("openai")).error).toEqual({ code: "video_failed", message: "The video could not be made" });
});

test("xAI is asked in its own words", () => {
  const ask = (body: object, model = "grok-imagine-video") => xaiVideo(jsonVideoJob({ prompt: "a lighthouse", ...body }), model);
  const said = { model: "grok-imagine-video", prompt: "a lighthouse" };
  expect(ask({ seconds: "4", size: "1280x720" })).toEqual({ ...said, duration: 4, resolution: "720p", aspect_ratio: "16:9" });
  expect(ask({ duration: 5, resolution: "1080P", aspect_ratio: "9:16", generate_audio: false })).toEqual({ ...said, duration: 5, resolution: "1080p", aspect_ratio: "9:16", generate_audio: false });
  // Sizes between its own: no picture gets smaller than asked for, as far as the model goes; only shapes xAI knows.
  for (const model of ["grok-imagine-video-1.5", "grok-imagine-video-1.5-lite", "grok-imagine-video-1.5-2026-05-30"])
    expect(ask({ size: "1024x1792" }, model)).toMatchObject({ resolution: "1080p", aspect_ratio: "9:16" });
  // The others have no 1080p; one the caller names is theirs to refuse.
  expect(ask({ size: "1024x1792" })).toMatchObject({ resolution: "720p", aspect_ratio: "9:16" });
  expect(ask({ size: "1024x1024" })).toMatchObject({ resolution: "720p", aspect_ratio: "1:1" });
  expect(ask({ size: "1024x1024", resolution: "1080p" })).toMatchObject({ resolution: "1080p", aspect_ratio: "1:1" });
  expect(ask({ size: "854x480" })).toMatchObject({ resolution: "480p", aspect_ratio: "16:9" });
  expect(ask({ size: "2000x1000" })).toMatchObject({ aspect_ratio: "16:9" });
  // Its own length and its own size when the caller leaves them open.
  expect(ask({ duration: -1 })).toEqual(said);
  expect(ask({ input_reference: { image_url: pngUrl }, size: "720x1280" })).toEqual({ ...said, image: { url: pngUrl }, resolution: "720p", aspect_ratio: "9:16" });
  expect(ask({ input_reference: { file_id: "file-1" } })).toEqual({ ...said, image: { file_id: "file-1" } });
  expect(ask({ frame_images: [{ ...picture(pngUrl), frame_type: "first_frame" }, { ...picture("https://files.example.test/end.png"), frame_type: "last_frame" }] }))
    .toEqual({ ...said, image: { url: pngUrl }, last_frame: { url: "https://files.example.test/end.png" } });
  expect(ask({ input_references: [picture(pngUrl), { type: "audio_url", audio_url: { url: "https://files.example.test/voice.mp3" } }] }))
    .toEqual({ ...said, reference_images: [{ url: pngUrl }], reference_audios: [{ url: "https://files.example.test/voice.mp3" }] });
  expect(() => ask({ seconds: 2.5 })).toThrow("whole seconds");
  expect(() => ask({ size: "large" })).toThrow("size large");
  expect(() => ask({ input_references: [{ type: "video_url", video_url: { url: "https://files.example.test/a.mp4" } }] })).toThrow("no video reference");
  expect(() => ask({ previous_job_id: "video_ptr_x" })).toThrow("go on from an earlier video");
});

test("an xAI job reads as any other", () => {
  const view = { id: "video_ptr_x", address: "https://ai.example.test/v1/videos/video_ptr_x", style: "openai" as const, model: "Film", createdAt: 5 };
  const read = (job: object) => videoAnswer(xaiJob(job as any), view);
  expect(read({ request_id: "r-1" })).toMatchObject({ status: "queued", error: null });
  expect(read({ status: "pending", progress: 40 })).toMatchObject({ status: "queued", progress: 40 });
  const done = { status: "done", progress: 100, model: "grok-imagine-video", video: { url: "https://files.example.test/one.mp4", duration: 4, respect_moderation: true }, usage: { cost_in_usd_ticks: 2_000_000_000 } };
  expect(xaiJob(done)).toMatchObject({ unsigned_urls: ["https://files.example.test/one.mp4"], seconds: "4" });
  expect(read(done)).toMatchObject({ status: "completed", seconds: "4", unsigned_urls: [`${view.address}/content`] });
  // The finished video is withheld: there is nothing to fetch.
  for (const video of [{ url: "", duration: 4, respect_moderation: false }, { url: "https://files.example.test/one.mp4", respect_moderation: false }, { duration: 4 }]) {
    const withheld = read({ ...done, video });
    expect([withheld.status, "unsigned_urls" in withheld, (withheld.error as any).code]).toEqual(["failed", false, "video_failed"]);
  }
  expect(read({ status: "failed", error: { code: "invalid_argument", message: "The prompt was blocked" } })).toMatchObject({ status: "failed", error: { code: "invalid_argument", message: "The prompt was blocked" } });
  expect(read({ status: "expired" }).status).toBe("failed");
});

test("only a region of OpenRouter itself is asked about its job", () => {
  expect(regionalAddress("https://eu.openrouter.ai/api/v1/videos/job-1", "job-1")).toBe("https://eu.openrouter.ai/api/v1/videos/job-1");
  for (const other of ["https://openrouter.ai/api/v1/videos/job-1", "http://eu.openrouter.ai/api/v1/videos/job-1", "https://eu.openrouter.ai.example.test/api/v1/videos/job-1",
    "https://openrouter.ai@example.test/videos/job-1", "https://eu.openrouter.ai:8443/api/v1/videos/job-1", "https://eu.openrouter.ai/api/v1/videos/job-2", "/api/v1/videos/job-1", 5])
    expect(regionalAddress(other, "job-1")).toBeUndefined();
});
