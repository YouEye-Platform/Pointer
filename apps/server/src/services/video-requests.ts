import { aspectRatio, dataUrl, filePicture, ImageRequestError, jsonPicture, type Picture } from "./image-requests";
import { providerMessage } from "./relay-answer";

/**
 * Video requests come in two styles, and any provider that makes videos can be asked in either:
 *
 * - OpenAI's: `seconds`, `size` and one `input_reference`, as JSON or a form;
 * - OpenRouter's: `duration`, `resolution` and `aspect_ratio` or `size`, `frame_images` and `input_references`.
 *
 * A job is answered with the fields of both; only the word for a waiting job and the shape of an error follow the
 * style of the request that made it. What a provider cannot take is refused by name; a field nobody here knows goes
 * on as it is.
 */

/** Something the caller has to change; its message is the answer. */
export class VideoRequestError extends Error {}

export type VideoStyle = "openai" | "openrouter";
type Fields = Record<string, unknown>;
type Reference = { type: "audio" | "video"; url: string };
export type VideoJob = {
  style: VideoStyle; model?: string; prompt?: string; seconds?: number; size?: string; resolution?: string; ratio?: string;
  first?: Picture; last?: Picture; pictures: Picture[]; media: Reference[];
  /** The job a new one goes on from, as the caller was given it. */
  previous?: string;
  /** Everything else, as it came. */
  rest: Fields;
};

const record = (value: unknown): Fields | undefined => value && typeof value === "object" && !Array.isArray(value) ? value as Fields : undefined;
const given = (value: unknown) => value !== undefined && value !== null && value !== "";
const OPENROUTER_ONLY = ["duration", "resolution", "aspect_ratio", "frame_images", "input_references", "generate_audio", "previous_job_id"];

function text(value: unknown, name: string): string | undefined {
  if (!given(value)) return undefined;
  if (typeof value !== "string") throw new VideoRequestError(`${name} must be a text`);
  return value;
}

function videoJob(body: Fields, style: VideoStyle, first?: Picture): VideoJob {
  const { model, prompt, seconds, duration = seconds, size, resolution, aspect_ratio: ratio, frame_images: frames, input_references: references,
    input_reference: _reference, previous_job_id: previous, callback_url: callback, stream: _stream, ...rest } = body;
  if (given(callback)) throw new VideoRequestError("callback_url is not supported here; ask for the job's status instead");
  const length = given(duration) ? Number(duration) : undefined;
  if (length !== undefined && !(Number.isFinite(length) && (length > 0 || length === -1))) throw new VideoRequestError("The length must be a number of seconds");
  const job: VideoJob = { style, model: text(model, "The model"), prompt: text(prompt, "The prompt"), seconds: length, size: text(size, "size"),
    resolution: text(resolution, "resolution"), ratio: text(ratio, "aspect_ratio"), first, pictures: [], media: [], previous: text(previous, "previous_job_id"), rest };
  for (const frame of given(frames) ? [frames].flat() : []) {
    const place = record(frame)?.frame_type;
    if (place !== "first_frame" && place !== "last_frame") throw new VideoRequestError("Each of frame_images needs a frame_type: first_frame or last_frame");
    job[place === "first_frame" ? "first" : "last"] = jsonPicture(frame);
  }
  for (const reference of given(references) ? [references].flat() : []) {
    const entry = record(reference);
    const kind = entry?.type === "audio_url" ? "audio" : entry?.type === "video_url" ? "video" : undefined;
    if (!kind) { job.pictures.push(jsonPicture(reference)); continue; }
    const url = record(entry![`${kind}_url`])?.url;
    if (typeof url !== "string" || !/^(?:https?:\/\/|data:)/i.test(url)) throw new VideoRequestError(`Each ${kind} reference needs an http(s) address or a data URL`);
    job.media.push({ type: kind, url });
  }
  if (!job.prompt?.trim() && !job.first && !job.pictures.length && !job.media.length && !job.previous) throw new VideoRequestError("A prompt is required");
  return job;
}

/** A picture's own refusal is this request's too. */
function told<T>(make: () => T): T {
  try { return make(); } catch (error) { throw error instanceof ImageRequestError ? new VideoRequestError(error.message) : error; }
}

export function jsonVideoJob(body: Fields): VideoJob {
  const style = !given(body.seconds) && !given(body.input_reference) && OPENROUTER_ONLY.some(name => given(body[name])) ? "openrouter" : "openai";
  return told(() => videoJob(body, style, given(body.input_reference) ? jsonPicture(body.input_reference) : undefined));
}

export async function formVideoJob(form: FormData): Promise<VideoJob> {
  const fields: Fields = {};
  let first: Picture | undefined;
  for (const [name, value] of form.entries()) {
    if (typeof value === "string") { fields[name] = value; continue; }
    if (name !== "input_reference") throw new VideoRequestError(`Unexpected file: ${name}`);
    first = await filePicture(value).catch(error => told(() => { throw error; }));
  }
  if (!first && given(fields.input_reference)) first = told(() => jsonPicture(fields.input_reference));
  return told(() => videoJob(fields, "openai", first));
}

// ── What each provider is sent ───────────────────────────────

const defined = (fields: Fields) => Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
const address = (picture: Picture | undefined, provider: string) => picture && told(() => dataUrl(picture, provider));

/** The shorter side of each resolution OpenRouter names. */
const SHORT_SIDE: Record<string, number> = { "360p": 360, "480p": 480, "720p": 720, "768p": 768, "1080p": 1080, "1k": 1024, "2k": 1440, "4k": 2160 };

/** A size in pixels for a provider that knows no resolution or shape by name. */
export function pixelSize({ size, resolution, ratio }: Pick<VideoJob, "size" | "resolution" | "ratio">): string | undefined {
  if (size || (!resolution && !ratio)) return size;
  const side = resolution ? SHORT_SIDE[resolution.toLowerCase()] : 720;
  const shape = /^(\d{1,2}):(\d{1,2})$/.exec(ratio ?? "16:9");
  if (!side || !shape || !Number(shape[1]) || !Number(shape[2])) throw new VideoRequestError(`This provider takes a size in pixels, and ${side ? `aspect_ratio ${ratio}` : `resolution ${resolution}`} is none we know; send size, as 1280x720`);
  const [width, height] = [Number(shape[1]), Number(shape[2])];
  const even = (value: number) => 2 * Math.round(value / 2);
  return width >= height ? `${even(side * width / height)}x${side}` : `${side}x${even(side * height / width)}`;
}

export function openRouterVideo(job: VideoJob, model: string, previous?: string): Fields {
  if (job.seconds !== undefined && !Number.isInteger(job.seconds)) throw new VideoRequestError("OpenRouter takes a length in whole seconds");
  const picture = (entry: Picture) => ({ type: "image_url", image_url: { url: address(entry, "OpenRouter")! } });
  const frames = [...(job.first ? [{ ...picture(job.first), frame_type: "first_frame" }] : []), ...(job.last ? [{ ...picture(job.last), frame_type: "last_frame" }] : [])];
  const references = [...job.pictures.map(picture), ...job.media.map(({ type, url }) => ({ type: `${type}_url`, [`${type}_url`]: { url } }))];
  return defined({ ...job.rest, model, prompt: job.prompt, duration: job.seconds, size: job.size, resolution: job.resolution, aspect_ratio: job.ratio,
    ...(frames.length ? { frame_images: frames } : {}), ...(references.length ? { input_references: references } : {}), previous_job_id: previous });
}

const XAI_RATIOS = ["16:9", "9:16", "1:1", "4:3", "3:4", "3:2", "2:3", "21:9", "5:2"];

/** The xAI models that have 1080p; the others end at 720p. */
const XAI_FULL_HD = /^grok-imagine-video-1\.5(?:-|$)/i;

/** xAI knows resolutions and shapes by name: a size in pixels becomes the nearest shape, no smaller than asked for as far as the model goes. */
function xaiSize({ size, resolution, ratio }: VideoJob, model: string): Fields {
  if (!size) return { resolution: resolution?.toLowerCase(), aspect_ratio: ratio };
  const shape = aspectRatio(size, XAI_RATIOS);
  if (!shape) throw new VideoRequestError(`xAI takes a size in pixels, as 1280x720, or resolution and aspect_ratio; size ${size} is neither`);
  const side = Math.min(...size.match(/\d+/g)!.map(Number));
  return { resolution: resolution?.toLowerCase() ?? (side <= 480 ? "480p" : side <= 720 || !XAI_FULL_HD.test(model) ? "720p" : "1080p"), aspect_ratio: ratio ?? shape };
}

export function xaiVideo(job: VideoJob, model: string): Fields {
  if (job.previous) throw new VideoRequestError("xAI cannot go on from an earlier video here");
  if (job.media.some(({ type }) => type === "video")) throw new VideoRequestError("xAI takes no video reference");
  if (job.seconds !== undefined && !Number.isInteger(job.seconds)) throw new VideoRequestError("xAI takes a length in whole seconds");
  const picture = (entry: Picture | undefined) => entry && ("fileId" in entry ? { file_id: entry.fileId } : { url: address(entry, "xAI")! });
  return defined({ ...job.rest, model, prompt: job.prompt, duration: job.seconds === -1 ? undefined : job.seconds, ...xaiSize(job, model),
    image: picture(job.first), last_frame: picture(job.last),
    ...(job.pictures.length ? { reference_images: job.pictures.map(picture) } : {}),
    ...(job.media.length ? { reference_audios: job.media.map(({ url }) => ({ url })) } : {}) });
}

/** For servers that answer OpenAI's route: JSON, or a form when a picture goes along as its bytes. */
export function openAiVideo(job: VideoJob, model: string): { json: Fields } | { form: FormData } {
  if (job.last) throw new VideoRequestError("This provider takes no last frame; leave last_frame out");
  if (job.media.length) throw new VideoRequestError(`This provider takes no ${job.media[0]!.type} reference`);
  if (job.previous) throw new VideoRequestError("This provider cannot go on from an earlier video");
  const pictures = [...(job.first ? [job.first] : []), ...job.pictures];
  if (pictures.length > 1) throw new VideoRequestError("This provider takes one picture");
  const [picture] = pictures;
  const fields = defined({ ...job.rest, model, prompt: job.prompt, seconds: job.seconds === undefined ? undefined : String(job.seconds), size: pixelSize(job) });
  if (!picture) return { json: fields };
  if (!("bytes" in picture)) return { json: { ...fields, input_reference: "fileId" in picture ? { file_id: picture.fileId } : { image_url: picture.url } } };
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, typeof value === "object" ? JSON.stringify(value) : String(value));
  form.set("input_reference", new File([picture.bytes], picture.name, { type: picture.type }));
  return { form };
}

/** LocalAI's own route, which answers when the video is finished. */
export function localVideo(job: VideoJob, model: string): Fields {
  if (job.previous) throw new VideoRequestError("This provider cannot go on from an earlier video");
  if (job.media.some(({ type }) => type === "video")) throw new VideoRequestError("This provider takes no video reference");
  if (job.seconds === -1) throw new VideoRequestError("This provider needs a length in seconds, or none for its own");
  const audio = job.media.map(({ url }) => url);
  const pictures = job.pictures.map(picture => address(picture, "This provider")!);
  return defined({ ...job.rest, model, prompt: job.prompt, seconds: job.seconds === undefined ? undefined : String(job.seconds), size: pixelSize(job),
    start_image: address(job.first, "This provider"), end_image: address(job.last, "This provider"),
    ...(pictures.length ? { ref_images: pictures } : {}), ...(audio.length === 1 && !pictures.length ? { audio: audio[0] } : audio.length ? { ref_audios: audio } : {}),
    response_format: "url" });
}

// ── The job as the caller reads it ───────────────────────────

export type VideoState = "waiting" | "in_progress" | "completed" | "failed";
export function videoState(status: unknown): VideoState {
  switch (String(status).toLowerCase()) {
    case "completed": case "succeeded": case "success": case "done": return "completed";
    case "failed": case "cancelled": case "canceled": case "expired": case "error": return "failed";
    case "in_progress": case "processing": case "running": case "generating": return "in_progress";
    default: return "waiting";
  }
}

/** A job as xAI tells it, in the words of the others. A finished video it withholds has no address, or says so. */
export function xaiJob(job: Fields): Fields {
  const video = record(job.video);
  const told = { ...job, ...(video && given(video.duration) ? { seconds: String(video.duration) } : {}) };
  if (videoState(job.status) !== "completed") return told;
  return typeof video?.url === "string" && video.url && video.respect_moderation !== false ? { ...told, unsigned_urls: [video.url] }
    : { ...told, status: "failed", error: record(job.error) ?? { message: "The provider withheld the finished video" } };
}

export type VideoView = { id: string; address: string; style: VideoStyle; model: string; createdAt: number };

/** `job`, in whichever provider's words, as this caller reads it. */
export function videoAnswer(job: Fields, { id, address: at, style, model, createdAt }: VideoView): Fields {
  const state = videoState(job.status);
  const said = providerMessage(job) ?? (state === "failed" ? "The video could not be made" : undefined);
  const error = state !== "failed" ? null : style === "openrouter" ? said : { code: typeof record(job.error)?.code === "string" ? record(job.error)!.code : "video_failed", message: said };
  const progress = typeof job.progress === "number" && Number.isFinite(job.progress) ? Math.min(100, Math.max(0, Math.round(job.progress))) : 0;
  const files = Array.isArray(job.unsigned_urls) && job.unsigned_urls.length ? job.unsigned_urls.length : 1;
  const kept = Object.fromEntries(["completed_at", "expires_at", "seconds", "size", "usage"].filter(name => given(job[name])).map(name => [name, job[name]]));
  return { id, object: "video", model, status: state === "waiting" ? style === "openrouter" ? "pending" : "queued" : state,
    progress: state === "completed" ? 100 : progress, created_at: typeof job.created_at === "number" ? job.created_at : createdAt, ...kept,
    ...(style === "openrouter" && error === null ? {} : { error }), polling_url: at,
    ...(state === "completed" ? { unsigned_urls: Array.from({ length: files }, (_, index) => `${at}/content${index ? `?index=${index}` : ""}`) } : {}) };
}
