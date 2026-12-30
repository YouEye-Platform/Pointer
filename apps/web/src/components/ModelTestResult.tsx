"use client";
import { useEffect, useState } from "react";
import { Icon, StateWord } from "@/components/ui";
import { usePointerFormats, usePointerTranslations } from "@/lib/i18n";
import type { ModelKind } from "@/lib/model-kind";
import { Player, useBlobAddress, type PlayProblem } from "@/components/Player";
import { pictureType, type TestAnswer } from "@/lib/test-model";

export interface RunResult {
  label: string;
  route: string;
  output: string;
  reasoning: string;
  status: "Ready" | "Connecting" | "Streaming" | "Waiting" | "Complete" | "Truncated" | "Failed" | "Stopped";
  latency: number | null;
  ttfb: number | null;
  error: string | null;
  notice: string | null;
  /** Every type but chat. */
  answer?: TestAnswer;
  /** How far a video is, when the provider says. */
  progress?: number | null;
}
export const EMPTY_RESULT: RunResult = { label: "", route: "", output: "", reasoning: "", status: "Ready", latency: null, ttfb: null, error: null, notice: null };

const tone = (status: RunResult["status"]) => status === "Complete" ? "success" as const : status === "Failed" ? "danger" as const : status === "Truncated" ? "warning" as const
  : status === "Ready" || status === "Stopped" ? undefined : "info" as const;

export function ModelTestResult({ kind, result, name }: { kind: ModelKind; result: RunResult; name: string }) {
  const translateInterface = usePointerTranslations();
  const format = usePointerFormats();
  const chat = kind === "chat";
  const time = (value: number | null) => value == null ? translateInterface("Unknown")
    : chat || value < 10_000 ? translateInterface("{value} ms", { value: format.number(value) }) : translateInterface("{count} seconds", { count: Math.round(value / 1000) });
  const running = result.status === "Waiting";
  return <section className="panel test-result" aria-live="polite">
    <div className="test-result-head">
      <div className="cell-main"><strong>{result.label || name}</strong>{result.route && <code className="test-result-route" title={result.route}>{result.route}</code>}</div>
      <StateWord tone={tone(result.status)}>{translateInterface(result.status)}</StateWord>
    </div>
    {result.error && <div className="notice danger" role="alert"><Icon name="fail" /><div>{result.error}</div></div>}
    {result.notice && <div className="notice warning" role="status"><Icon name="warn" /><div>{translateInterface(result.notice)}</div></div>}
    {result.reasoning && <details className="disclosure test-reasoning">
      <summary>{translateInterface("Reasoning received ({count} characters)", { count: result.reasoning.length })}<Icon name="chevron" size={16} /></summary>
      <pre className="disclosure-body" data-testid="test-reasoning-output">{result.reasoning}</pre>
    </details>}
    {chat ? <>
      <h3 className="test-output-heading">{translateInterface("Final answer")}</h3>
      <pre className={`test-output ${result.output ? "" : "is-empty"}`}>{result.output || (
        result.status === "Failed" || result.reasoning
          ? translateInterface("No final answer was returned.")
          : translateInterface("Output will stream here.")
      )}</pre></>
      : result.answer ? <Answer answer={result.answer} />
      : !result.error && <p className="help">{!running ? translateInterface("The result will appear here.")
        : kind === "video" ? result.progress ? translateInterface("The video is being made, {value}% done. You can stay here or stop waiting.", { value: Math.round(result.progress) })
          : translateInterface("The video is being made. This can take minutes; you can stay here or stop waiting.")
        : kind === "image" ? translateInterface("The picture is being made. A computer without a graphics card may need several minutes; you can stay here or stop waiting.")
        : translateInterface("Waiting for the answer. A model on your own computer may have to load first.")}</p>}
    {!["Ready", "Waiting", "Connecting"].includes(result.status) && <dl className="facts test-metrics">
      <div><dt>{chat ? translateInterface("Latency") : translateInterface("Time taken")}</dt><dd>{time(result.latency)}</dd></div>
      {chat && <div><dt>{translateInterface("TTFB")}</dt><dd>{time(result.ttfb)}</dd></div>}
    </dl>}
  </section>;
}

function Answer({ answer }: { answer: TestAnswer }) {
  const translateInterface = usePointerTranslations();
  const format = usePointerFormats();
  if (answer.type === "text") return answer.text.trim() ? <p className="test-transcript">{answer.text.trim()}</p> : <p className="help">{translateInterface("The model heard no words.")}</p>;
  if (answer.type === "sound" || answer.type === "video") return <Media kind={answer.type} file={answer.file} />;
  if (answer.type === "pictures") return <div className="test-pictures">{answer.pictures.map((picture, index) => {
    const type = pictureType(picture), address = `data:${type};base64,${picture}`;
    // eslint-disable-next-line @next/next/no-img-element -- the picture itself, not an address
    return <figure key={index}><img src={address} alt={translateInterface("The picture the model made")} /><a className="btn btn-quiet btn-sm" href={address} download={`picture.${type.slice(6)}`}><Icon name="download" size={16} />{translateInterface("Download")}</a></figure>;
  })}</div>;
  if (answer.type === "decision") return answer.probability === null ? <p>{translateInterface("The model declined to answer this question.")}</p>
    : <div className="test-decision"><strong>{answer.probability >= 0.5 ? translateInterface("Yes") : translateInterface("No")}</strong>
      <span className="muted">{translateInterface("How likely it is a yes: {value}", { value: format.number(answer.probability, { style: "percent", maximumFractionDigits: 1 }) })}</span></div>;
  return <><h3 className="test-output-heading" id="test-order">{translateInterface("Best match first")}</h3>
    <ol className="test-order">{answer.results.map(({ index, score }) => <li key={index}><span>{answer.texts[index]}</span><span className="num" title={translateInterface("Score")}>{format.number(score, { minimumFractionDigits: 3, maximumFractionDigits: 3 })}</span></li>)}</ol>
    {answer.dimensions && <p className="help">{translateInterface("Each text became {count} numbers. The score says how alike two texts are, 1 is the same.", { count: answer.dimensions })}</p>}</>;
}

function Media({ kind, file }: { kind: "sound" | "video"; file: Blob }) {
  const translateInterface = usePointerTranslations();
  const address = useBlobAddress(file);
  const [problem, setProblem] = useState<PlayProblem | null>(null);
  useEffect(() => setProblem(null), [file]);
  const type = file.type.split(";")[0]!.split("/")[1] ?? "";
  const name = `${kind}.${({ mpeg: "mp3", "x-wav": "wav", wave: "wav", "vnd.wave": "wav" } as Record<string, string>)[type] ?? (type || (kind === "sound" ? "mp3" : "mp4"))}`;
  return <div className="test-media">
    {address && !problem && <Player kind={kind} address={address} label={translateInterface(kind === "sound" ? "The spoken text" : "The video the model made")} onProblem={setProblem} />}
    {problem && <p className="help">{problem === "host" ? translateInterface("Playing it here needs YouEye 0.14 or newer. Download it instead.") : translateInterface("This browser cannot play it. Download it instead.")}</p>}
    {address && <a className="btn btn-quiet btn-sm" href={address} download={name}><Icon name="download" size={16} />{translateInterface("Download")}</a>}
  </div>;
}
