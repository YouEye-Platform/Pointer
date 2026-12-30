import { getHostRuntime } from "./host-runtime";

/**
 * A short recording from the microphone, as a 16 kHz mono WAV: browsers record in different forms, and every
 * transcription server reads this one.
 */

/** What a test may upload: a host passes on 8 MiB of a request. */
export const MAX_CLIP_BYTES = 8_000_000;
export const MAX_RECORDING_MS = 60_000;
const RATE = 16_000;

/** Why recording is off: the page was not opened securely, the browser cannot, or YouEye does not let it (before 0.14). */
export type RecordingState = "ready" | "insecure" | "unsupported" | "host";
type Policy = { allowsFeature?(feature: string): boolean };

export function recordingState(): RecordingState {
  if (!window.isSecureContext) return "insecure";
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") return "unsupported";
  const policy = (document as Document & { featurePolicy?: Policy }).featurePolicy;
  if (policy?.allowsFeature?.("microphone") === false) return getHostRuntime() ? "host" : "unsupported";
  return "ready";
}

/** 16-bit samples behind a WAV header. */
export function wav(samples: Float32Array, rate = RATE): ArrayBuffer {
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const word = (at: number, text: string) => [...text].forEach((letter, index) => view.setUint8(at + index, letter.charCodeAt(0)));
  word(0, "RIFF"); view.setUint32(4, 36 + samples.length * 2, true); word(8, "WAVEfmt "); view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); word(36, "data"); view.setUint32(40, samples.length * 2, true);
  samples.forEach((sample, index) => view.setInt16(44 + index * 2, Math.max(-1, Math.min(1, sample)) * 0x7fff, true));
  return view.buffer as ArrayBuffer;
}

async function asWav(recorded: Blob): Promise<File> {
  const context = new AudioContext();
  try {
    const sound = await context.decodeAudioData(await recorded.arrayBuffer());
    const offline = new OfflineAudioContext(1, Math.max(1, Math.ceil(sound.duration * RATE)), RATE);
    const source = offline.createBufferSource();
    source.buffer = sound; source.connect(offline.destination); source.start();
    return new File([wav((await offline.startRendering()).getChannelData(0))], "recording.wav", { type: "audio/wav" });
  } finally { void context.close(); }
}

export type Recording = { stop: () => void; cancel: () => void; done: Promise<File | null> };

/** Start recording; `done` has the clip after `stop` or the longest time, null after `cancel`. Rejects when the person or the browser says no. */
export async function record(): Promise<Recording> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const release = () => stream.getTracks().forEach(track => track.stop());
  try {
    const recorder = new MediaRecorder(stream);
    const chunks: Blob[] = [];
    let cancelled = false;
    recorder.ondataavailable = event => chunks.push(event.data);
    const ended = new Promise<void>((resolve, reject) => { recorder.onstop = () => resolve(); recorder.onerror = () => reject(new Error("Recording failed")); });
    recorder.start();
    const stop = () => { if (recorder.state !== "inactive") recorder.stop(); };
    const timer = setTimeout(stop, MAX_RECORDING_MS);
    const done = ended.finally(() => { clearTimeout(timer); release(); })
      .then(() => cancelled ? null : asWav(new Blob(chunks, { type: recorder.mimeType })));
    return { stop, cancel: () => { cancelled = true; stop(); }, done };
  } catch (error) { release(); throw error; }
}
