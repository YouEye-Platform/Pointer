"use client";
import { useEffect, useId, useRef, useState } from "react";
import { Player, useBlobAddress } from "@/components/Player";
import { Icon } from "@/components/ui";
import { usePointerFormats, usePointerTranslations } from "@/lib/i18n";
import type { ModelKind } from "@/lib/model-kind";
import { MAX_CLIP_BYTES, MAX_RECORDING_MS, record, recordingState, type Recording, type RecordingState } from "@/lib/recording";
import type { TestQuestion } from "@/lib/test-model";

/** What was typed or chosen, by type; a text nobody changed is the example in the interface's language. */
export type TestInput = { prompt?: string; picture?: string; film?: string; speak?: string; voice?: string; clip?: File | null; query?: string; texts?: string; about?: string; question?: string };

function useExamples() {
  const translateInterface = usePointerTranslations();
  return {
    prompt: translateInterface("Reply with a short confirmation that the route works."),
    picture: translateInterface("A lighthouse at dusk, painted in watercolour"),
    film: translateInterface("Waves rolling onto a beach at sunset"),
    speak: translateInterface("Good evening. The washing machine is done and the lights downstairs are off."),
    query: translateInterface("How do I get back into my account?"),
    texts: [translateInterface("Our opening hours on Sunday"), translateInterface("I forgot my password"), translateInterface("A recipe for lemon cake")].join("\n"),
    about: translateInterface("The parcel arrived broken and I want my money back."),
    question: translateInterface("Is this a complaint?"),
  };
}

/** The question the fields ask, or what is still missing. */
export function useTestQuestion() {
  const translateInterface = usePointerTranslations();
  const examples = useExamples();
  return (kind: ModelKind, input: TestInput): { prompt: string } | { question: TestQuestion } | { missing: string } => {
    const value = (field: keyof typeof examples) => (input[field] ?? examples[field]).trim();
    const missing = { missing: translateInterface("Fill in every field before running the test.") };
    if (kind === "chat") return value("prompt") ? { prompt: value("prompt") } : { missing: translateInterface("Enter a prompt before running the test.") };
    if (kind === "image" || kind === "video") { const prompt = value(kind === "image" ? "picture" : "film"); return prompt ? { question: { kind, prompt } } : { missing: translateInterface("Enter a prompt before running the test.") }; }
    if (kind === "tts") return value("speak") ? { question: { kind, text: value("speak"), voice: input.voice?.trim() || undefined } } : missing;
    if (kind === "speech") return input.clip ? { question: { kind, file: input.clip } } : { missing: translateInterface("Record or choose a clip first.") };
    if (kind === "decision") return value("about") && value("question") ? { question: { kind, text: value("about"), question: value("question") } } : missing;
    const texts = value("texts").split("\n").map(line => line.trim()).filter(Boolean);
    if (texts.length < 2 || texts.length > 20) return { missing: translateInterface("Enter between 2 and 20 texts, one per line.") };
    return value("query") ? { question: { kind, query: value("query"), texts } } : missing;
  };
}

export function ModelTestInputs({ kind, input, onChange, voices, compare, disabled }: {
  kind: ModelKind; input: TestInput; onChange: (changes: TestInput) => void;
  /** The voices the chosen models list; empty when they list none. */
  voices: readonly string[]; compare: boolean; disabled: boolean;
}) {
  const translateInterface = usePointerTranslations();
  const examples = useExamples();
  const text = (field: keyof typeof examples, label: string, rows: number, help?: string) => <div className="field"><label htmlFor={`test-${field}`}>{label}</label>
    {rows > 1 ? <textarea id={`test-${field}`} rows={rows} value={input[field] ?? examples[field]} disabled={disabled} onChange={event => onChange({ [field]: event.target.value })} />
      : <input id={`test-${field}`} value={input[field] ?? examples[field]} disabled={disabled} onChange={event => onChange({ [field]: event.target.value })} />}
    {help && <span className="help">{help}</span>}</div>;

  if (kind === "image") return text("picture", translateInterface("Describe the picture"), 3);
  if (kind === "video") return text("film", translateInterface("Describe the video"), 3);
  if (kind === "speech") return <ClipField clip={input.clip ?? null} disabled={disabled} onChange={clip => onChange({ clip })} />;
  if (kind === "decision") return <>{text("about", translateInterface("Text"), 3)}{text("question", translateInterface("Yes or no question about it"), 1)}</>;
  if (kind === "embedding" || kind === "rerank") return <>
    {text("query", translateInterface("Search for"), 1)}
    {text("texts", translateInterface("Texts to search, one per line"), 4, kind === "embedding"
      ? translateInterface("A good model puts the text that means the same first, even without a word in common.")
      : translateInterface("The model puts the texts that answer it best first."))}</>;
  if (kind === "tts") return <>{text("speak", translateInterface("Text to read aloud"), 3)}
    <div className="field narrow"><label htmlFor="test-voice">{translateInterface("Voice")}</label>
      {voices.length > 0
        ? <select id="test-voice" value={input.voice && voices.includes(input.voice) ? input.voice : ""} disabled={disabled} onChange={event => onChange({ voice: event.target.value })}>
          <option value="">{translateInterface("The model's own")}</option>{voices.map(voice => <option key={voice} value={voice}>{voice}</option>)}</select>
        : <input id="test-voice" value={input.voice ?? ""} maxLength={100} placeholder={translateInterface("The model's own")} disabled={disabled} onChange={event => onChange({ voice: event.target.value })} />}
    </div></>;
  return text("prompt", translateInterface(compare ? "Prompt sent to both targets" : "Prompt sent to the target"), 5);
}

/** A clip for speech to text: recorded here, or a file. */
function ClipField({ clip, disabled, onChange }: { clip: File | null; disabled: boolean; onChange: (clip: File | null) => void }) {
  const translateInterface = usePointerTranslations();
  const format = usePointerFormats();
  const labelId = useId();
  const file = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<RecordingState>("ready");
  const [recording, setRecording] = useState<Recording | null>(null);
  const [starting, setStarting] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState("");
  const address = useBlobAddress(clip);
  const [silent, setSilent] = useState(false);
  const running = useRef<Recording | null>(null);
  const gone = useRef(false);

  useEffect(() => { setState(recordingState()); gone.current = false; return () => { gone.current = true; running.current?.cancel(); }; }, []);
  useEffect(() => setSilent(false), [clip]);
  useEffect(() => {
    if (!recording) return;
    setSeconds(0);
    const started = Date.now();
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 250);
    return () => clearInterval(timer);
  }, [recording]);

  async function start() {
    setError(""); setStarting(true);
    let now: Recording;
    try { now = await record(); } catch (reason) {
      setStarting(false);
      return setError(reason instanceof DOMException && reason.name === "NotFoundError" ? translateInterface("No microphone was found. Choose a file instead.")
        : translateInterface("The microphone could not be used. Allow it for this page in your browser, or choose a file."));
    }
    if (gone.current) return now.cancel();
    running.current = now; setStarting(false); setRecording(now);
    try { const made = await now.done; if (made && !gone.current) onChange(made); } catch { if (!gone.current) setError(translateInterface("The recording could not be read. Try again, or choose a file.")); }
    running.current = null;
    if (!gone.current) setRecording(null);
  }
  function choose(chosen: File | undefined) {
    setError("");
    if (!chosen) return;
    if (chosen.size > MAX_CLIP_BYTES) return setError(translateInterface("The file is too large: a test takes at most {size} MB.", { size: MAX_CLIP_BYTES / 1_000_000 }));
    onChange(chosen);
  }
  const off = state === "host" ? translateInterface("Recording needs YouEye 0.14 or newer. You can choose a file.")
    : state === "insecure" ? translateInterface("Recording needs a secure (https) address. You can choose a file.")
    : state === "unsupported" ? translateInterface("This browser cannot record here. You can choose a file.") : "";

  return <div className="field" role="group" aria-labelledby={labelId}>
    <span className="field-label" id={labelId}>{translateInterface("Clip")}</span>
    <div className="clip-actions">
      {!off && (recording
        ? <button type="button" onClick={recording.stop}><Icon name="stop" size={16} />{translateInterface("Stop recording")}</button>
        : <button type="button" disabled={disabled || starting} onClick={() => void start()}><Icon name="mic" size={16} />{clip ? translateInterface("Record again") : translateInterface("Record")}</button>)}
      <button type="button" disabled={disabled || !!recording} onClick={() => file.current?.click()}><Icon name="file-up" size={16} />{translateInterface("Choose a file")}</button>
      <input ref={file} hidden aria-label={translateInterface("Clip")} type="file" accept="audio/*,video/mp4,video/webm" disabled={disabled || !!recording} onChange={event => { choose(event.target.files?.[0]); event.target.value = ""; }} />
      {recording && <span role="status">{translateInterface("Recording, {seconds} of {limit} seconds", { seconds, limit: MAX_RECORDING_MS / 1000 })}</span>}
    </div>
    {clip && !recording && <div className="clip-chosen"><span>{clip.name === "recording.wav" ? translateInterface("Your recording") : clip.name}</span><span className="muted">{translateInterface("{size} MB", { size: format.number(clip.size / 1_000_000, { maximumFractionDigits: 1 }) })}</span>{address && !silent && <Player kind="sound" address={address} label={translateInterface("Listen to the clip")} onProblem={() => setSilent(true)} />}</div>}
    {off && <span className="help">{off}</span>}
    {error && <div className="notice danger" role="alert"><Icon name="fail" /><div>{error}</div></div>}
  </div>;
}
