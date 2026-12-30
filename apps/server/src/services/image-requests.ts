import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { isAllowedEndpointAddress } from "./custom-endpoint";
import type { Vendor } from "./provider-vendor";
import { readAnswer, UnreadableAnswerError } from "./relay-answer";
import { publicFile, relayFetch, type RelayConnection } from "./relay";

/**
 * Pictures: one request form for callers (OpenAI's), whichever provider draws. A generation is JSON; an edit comes as
 * files in a form, which OpenAI's libraries send, or as JSON with addresses or data URLs. What a provider wants:
 * OpenAI either, OpenRouter one JSON route for both, xAI JSON only, every other server the form only.
 */

/** A picture of an edit: its bytes, an address, or a file kept at the provider. */
export type Picture = { bytes: Uint8Array<ArrayBuffer>; type: string; name: string } | { url: string } | { fileId: string };
export type ImageJob = { fields: Record<string, unknown>; pictures: Picture[]; mask?: Picture; edit: boolean };

/** Something the chosen provider cannot do with this request, as a sentence for the caller. */
export class ImageRequestError extends Error {
  constructor(message: string) { super(message); this.name = "ImageRequestError"; }
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const MAX_PICTURES = 16;

/** The type a picture's first bytes say, for one sent without its own. */
export function pictureType(bytes: Uint8Array): string | undefined {
  const text = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
  if (bytes[0] === 0x89 && text(1, 4) === "PNG") return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg";
  if (text(0, 4) === "RIFF" && text(8, 12) === "WEBP") return "image/webp";
  if (text(0, 4) === "GIF8") return "image/gif";
  return undefined;
}

export async function filePicture(file: File): Promise<Picture> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!bytes.length) throw new ImageRequestError("A picture in the request is empty");
  const type = /^image\//.test(file.type) ? file.type : pictureType(bytes) ?? "image/png";
  return { bytes, type, name: file.name || `picture.${type.slice(6)}` };
}

const DATA_URL = /^data:(image\/[\w.+-]+)?(?:;[\w=.-]+)*;base64,/i;
/** `"https://…"`, `"data:…"`, `{url}`, `{image_url: "…" | {url}}` and `{file_id}` are all in use. */
export function jsonPicture(value: unknown): Picture {
  const entry = record(value);
  if (typeof entry?.file_id === "string" && entry.file_id) return { fileId: entry.file_id };
  const url = [value, entry?.image_url, record(entry?.image_url)?.url, entry?.url].find(candidate => typeof candidate === "string" && candidate) as string | undefined;
  if (!url) throw new ImageRequestError("Each picture must be an http(s) address or a data URL");
  const data = DATA_URL.exec(url);
  if (data) {
    const bytes = new Uint8Array(Buffer.from(url.slice(data[0].length), "base64"));
    const type = data[1]?.toLowerCase() ?? pictureType(bytes);
    if (!bytes.length || !type) throw new ImageRequestError("A picture's data URL could not be read");
    return { bytes, type, name: `picture.${type.slice(6).replace(/\+.*$/, "")}` };
  }
  if (!/^https?:\/\//i.test(url)) throw new ImageRequestError("Each picture must be an http(s) address or a data URL");
  return { url };
}

/** Fields of a form are text; these are numbers or yes and no in JSON. A prompt may well be the word "true". */
const SWITCHES = new Set(["stream", "enhance_prompt", "watermark"]);
const NUMBERS = new Set(["n", "seed", "output_compression", "partial_images", "steps", "step", "guidance_scale", "cfg_scale"]);

export async function formImageJob(form: FormData): Promise<ImageJob> {
  const fields: Record<string, unknown> = {};
  const files: File[] = [];
  let mask: File | undefined;
  for (const [name, value] of form.entries()) {
    if (typeof value !== "string") {
      if (name === "mask") mask = value;
      else if (/^image(?:\[\d*\])?$/.test(name)) files.push(value);
      else throw new ImageRequestError(`Unexpected file: ${name}`);
    } else if (SWITCHES.has(name) && (value === "true" || value === "false")) fields[name] = value === "true";
    else fields[name] = NUMBERS.has(name) && value.trim() && Number.isFinite(Number(value)) ? Number(value) : value;
  }
  return checked({ fields, edit: true, pictures: await Promise.all(files.slice(0, MAX_PICTURES + 1).map(filePicture)),
    ...(mask ? { mask: await filePicture(mask) } : {}) });
}

export function jsonImageJob(body: Record<string, unknown>, edit: boolean): ImageJob {
  if (!edit) return checked({ fields: body, pictures: [], edit });
  const { image, images, input_references: references, mask, ...fields } = body;
  const given = [image, images, references].filter(value => value !== undefined && value !== null).flat();
  return checked({ fields, edit, pictures: given.slice(0, MAX_PICTURES + 1).map(jsonPicture),
    ...(mask !== undefined && mask !== null ? { mask: jsonPicture(mask) } : {}) });
}

function checked(job: ImageJob): ImageJob {
  if (typeof job.fields.prompt !== "string" || !job.fields.prompt.trim()) throw new ImageRequestError("A prompt is required");
  if (job.edit && !job.pictures.length) throw new ImageRequestError("An edit needs a picture to work on: image, or images for several");
  if (job.pictures.length > MAX_PICTURES) throw new ImageRequestError(`An edit takes at most ${MAX_PICTURES} pictures`);
  return job;
}

// ── What each provider is sent ───────────────────────────────

export type ImageRequest = { path: string; json: Record<string, unknown> } | { path: string; form: FormData };

export const dataUrl = (picture: Picture, provider: string) => {
  if ("fileId" in picture) throw new ImageRequestError(`${provider} cannot read a file kept at OpenAI; send the picture itself`);
  return "url" in picture ? picture.url : `data:${picture.type};base64,${Buffer.from(picture.bytes).toString("base64")}`;
};

const RATIOS = ["1:1", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16", "2:1", "1:2", "21:9", "9:21"] as const;
/** The nearest usual shape for a size in pixels. */
export function aspectRatio(size: unknown, ratios: readonly string[] = RATIOS): string | undefined {
  const pixels = typeof size === "string" ? /^(\d{2,5})\s*[x×]\s*(\d{2,5})$/i.exec(size.trim()) : null;
  if (!pixels) return undefined;
  const shape = Math.log(Number(pixels[1]) / Number(pixels[2]));
  const off = (ratio: string) => { const [width, height] = ratio.split(":").map(Number); return Math.abs(Math.log(width! / height!) - shape); };
  return ratios.reduce((best, ratio) => off(ratio) < off(best) ? ratio : best);
}

/** What OpenRouter's picture route takes; its own names pass, OpenAI's hints it has no word for are left out. */
const OPENROUTER_FIELDS = ["prompt", "n", "size", "aspect_ratio", "resolution", "quality", "background", "output_format", "output_compression", "seed",
  "stream", "response_format", "user", "input_references", "frame_count", "frame_duration_ms", "image_edit_details", "markup", "provider"];
/** OpenAI's older words for quality. */
const QUALITY: Record<string, string> = { standard: "auto", hd: "high" };

function openRouterRequest(job: ImageJob, model: string): ImageRequest {
  if (job.mask) throw new ImageRequestError("OpenRouter takes no mask; describe the part to change in the prompt");
  if (job.edit && job.fields.stream === true) throw new ImageRequestError("OpenRouter gives an edited picture only whole; leave stream out");
  const json: Record<string, unknown> = { model };
  for (const name of OPENROUTER_FIELDS) if (job.fields[name] !== undefined && job.fields[name] !== null) json[name] = job.fields[name];
  if (json.size === "auto") delete json.size;
  // Of the makers there, xAI refuses pixels.
  const ratio = /^x-ai\//i.test(model) && aspectRatio(json.size);
  if (ratio) { delete json.size; json.aspect_ratio ??= ratio; }
  if (typeof json.quality === "string") json.quality = QUALITY[json.quality] ?? json.quality;
  if (job.pictures.length) json.input_references = job.pictures.map(picture => ({ type: "image_url", image_url: { url: dataUrl(picture, "OpenRouter") } }));
  return { path: "/images", json };
}

function xaiRequest(job: ImageJob, model: string): ImageRequest {
  if (job.mask) throw new ImageRequestError("xAI takes no mask; describe the part to change in the prompt");
  const { size, quality, ...fields } = job.fields;
  const ratio = fields.aspect_ratio ?? aspectRatio(size);
  // "standard" is OpenAI's word for no wish.
  const json: Record<string, unknown> = { ...fields, model, ...(ratio ? { aspect_ratio: ratio } : {}), ...(quality && quality !== "standard" && quality !== "auto" ? { quality } : {}) };
  const pictures = job.pictures.map(picture => ({ type: "image_url", url: dataUrl(picture, "xAI") }));
  if (pictures.length) Object.assign(json, pictures.length === 1 ? { image: pictures[0] } : { images: pictures });
  return { path: job.edit ? "/images/edits" : "/images/generations", json };
}

/** A form as OpenAI's libraries build it: one `image`, or several `image[]`. */
function formRequest(job: ImageJob, model: string): ImageRequest {
  const form = new FormData();
  form.set("model", model);
  for (const [name, value] of Object.entries(job.fields))
    if (name !== "model" && value !== undefined && value !== null) form.set(name, typeof value === "object" ? JSON.stringify(value) : String(value));
  const file = (picture: Picture) => {
    if (!("bytes" in picture)) throw new ImageRequestError("This provider takes a picture itself, not its address; send it as a file or a data URL");
    return new File([picture.bytes], picture.name, { type: picture.type });
  };
  for (const picture of job.pictures) form.append(job.pictures.length > 1 ? "image[]" : "image", file(picture));
  if (job.mask) form.set("mask", file(job.mask));
  return { path: "/images/edits", form };
}

/** `job` as this provider wants it. OpenAI reads addresses and its own files in JSON; pictures themselves go as files. */
export function imageRequest(job: ImageJob, vendor: Vendor, model: string): ImageRequest {
  if (vendor === "openrouter") return openRouterRequest(job, model);
  if (vendor === "xai") return xaiRequest(job, model);
  if (!job.edit) return { path: "/images/generations", json: { ...job.fields, model } };
  const all = [...job.pictures, ...(job.mask ? [job.mask] : [])];
  if (vendor !== "openai" || all.every(picture => "bytes" in picture)) return formRequest(job, model);
  const reference = (picture: Picture) => "fileId" in picture ? { file_id: picture.fileId } : { image_url: dataUrl(picture, "OpenAI") };
  return { path: "/images/edits", json: { ...job.fields, model, images: job.pictures.map(reference), ...(job.mask ? { mask: reference(job.mask) } : {}) } };
}

// ── The answer ───────────────────────────────────────────────

/** An address only the box or its network knows. */
function localHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (isIP(host)) return !isAllowedEndpointAddress(host, false);
  return !host.includes(".") || /\.(?:local|localhost|lan|internal|incus|home|home\.arpa)$/.test(host);
}

/**
 * Where to fetch a file a provider's answer points at, when the caller cannot: a path, the provider's own address, or
 * one on the box's network. It is always asked of the connection's own address, whatever host the answer names.
 */
export function ownFileUrl(url: string, connection: Pick<RelayConnection, "baseUrl" | "allowPrivateNetwork">): string | undefined {
  const base = new URL(connection.baseUrl);
  let target: URL;
  try { target = new URL(url, base); } catch { return undefined; }
  if (target.protocol !== "http:" && target.protocol !== "https:") return undefined;
  if (target.origin !== base.origin && !(connection.allowPrivateNetwork && localHost(target.hostname))) return undefined;
  return base.origin + target.pathname + target.search;
}

type OwnConnection = Pick<RelayConnection, "baseUrl" | "allowPrivateNetwork" | "app">;
const addressesOf = (host: string) => lookup(host, { all: true }).then(found => found.map(({ address }) => address));

/**
 * `ownFileUrl`, also for a Market app that names its web address: that one is the box's, where people have to sign in,
 * so only the app itself can give the file.
 */
export async function ownFile(url: string, connection: OwnConnection, resolve = addressesOf): Promise<string | undefined> {
  const own = ownFileUrl(url, connection);
  if (own || !connection.app || !URL.canParse(url)) return own;
  const target = new URL(url);
  if (!/^https?:$/.test(target.protocol) || isIP(target.hostname.replace(/^\[|\]$/g, ""))) return undefined;
  const addresses = await resolve(target.hostname).catch(() => []);
  return addresses.length && addresses.every(address => !isAllowedEndpointAddress(address, false))
    ? new URL(connection.baseUrl).origin + target.pathname + target.search : undefined;
}

const MAX_PICTURE_BYTES = 64 * 1024 * 1024;
/** All pictures of one answer together: each is held in memory until the answer is whole. */
const MAX_PICTURES_BYTES = 128 * 1024 * 1024;

async function readPicture(response: Response, maximum: number): Promise<{ bytes: Uint8Array; type: string }> {
  if (!response.ok) { await response.body?.cancel().catch(() => {}); throw new UnreadableAnswerError(`The picture answered ${response.status}`); }
  const bytes = await readAnswer(response, maximum, 60_000);
  const type = pictureType(bytes) ?? response.headers.get("content-type")?.split(";")[0];
  if (!type?.startsWith("image/")) throw new UnreadableAnswerError("The address of the picture answered with something else");
  return { bytes, type };
}

/** A picture on the internet, for a page that may not load one from there. */
export async function publicPicture(url: string, signal?: AbortSignal): Promise<string> {
  return Buffer.from((await readPicture(await publicFile(url, {}, signal), MAX_PICTURE_BYTES)).bytes).toString("base64");
}

/** The provider's answer with every picture that only it can reach put in the answer itself; other addresses stay. */
export async function withPictures(answer: unknown, connection: RelayConnection, signal?: AbortSignal): Promise<unknown> {
  const body = record(answer);
  if (!body || !Array.isArray(body.data)) return answer;
  const data: unknown[] = [];
  let left = MAX_PICTURES_BYTES;
  for (const item of body.data) {
    const picture = record(item);
    const from = typeof picture?.url === "string" && !picture.b64_json ? await ownFile(picture.url, connection) : undefined;
    if (!picture || !from) { data.push(item); continue; }
    const response = await relayFetch(connection, from, { method: "GET", accept: "image/*", headerTimeoutMs: 60_000, signal });
    const { bytes, type } = await readPicture(response, Math.min(left, MAX_PICTURE_BYTES));
    left -= bytes.byteLength;
    const { url: _url, ...rest } = picture;
    data.push({ ...rest, b64_json: Buffer.from(bytes).toString("base64"), media_type: type });
  }
  return { ...body, data };
}
