"use client";
import { usePointerTranslations } from "@/lib/i18n";


import { useEffect, useMemo, useRef, useState } from "react";
import { RecordedComparison } from "@/components/RecordedComparison";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ConfirmDialog, EmptyState, Icon, PageHeader, Section, Switch } from "@/components/ui";
import { ModelTestInputs, useTestQuestion, type TestInput } from "@/components/ModelTestInputs";
import { EMPTY_RESULT, ModelTestResult, type RunResult } from "@/components/ModelTestResult";
import { useJobPurpose, useModelKindLabel } from "@/components/ModelKindBadge";
import { FormSkeleton, TableSkeleton } from "@/components/LoadingSkeleton";
import { RecentActivity } from "@/components/RecentActivity";
import { TestTargetPicker } from "@/components/TestTargetPicker";
import { api, streamModelTest } from "@/lib/api";
import type { StatsResponse } from "@/lib/stats";
import type { ModelKind } from "@/lib/model-kind";
import {
  askTarget,
  defaultComparisonSelection,
  isOwnApp,
  linkedSelection,
  readTestPath,
  resolveTestSelection,
  targetsOf,
  testableKinds,
  type TestLink,
  type TestQuestion,
  type TestModelSelection,
  type TestModelTargetsResponse,
} from "@/lib/test-model";
import { useProviderLabel } from "@/lib/provider-names";

const EMPTY_SELECTION: TestModelSelection = { modelId: "", targetId: "" };
const EMPTY_TARGETS: TestModelTargetsResponse = { models: [], providers: [] };

export default function TestModelPage() {
  const translateInterface = usePointerTranslations();
  const providerLabel = useProviderLabel();

  const kindLabel = useModelKindLabel();
  const purpose = useJobPurpose();
  const questionOf = useTestQuestion();
  const params = useParams<{ id?: string }>();
  const [link] = useState<TestLink | null>(() => readTestPath(params?.id));

  const [all, setAll] = useState<TestModelTargetsResponse>(EMPTY_TARGETS);
  const [kind, setKind] = useState<ModelKind>(link?.kind ?? "chat");
  const [primary, setPrimary] = useState<TestModelSelection>(EMPTY_SELECTION);
  const [secondary, setSecondary] = useState<TestModelSelection>(EMPTY_SELECTION);
  const [compare, setCompare] = useState(false);
  const [input, setInput] = useState<TestInput>({});
  const [maxTokens, setMaxTokens] = useState(512);
  const [results, setResults] = useState<RunResult[]>([EMPTY_RESULT, EMPTY_RESULT]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [history, setHistory] = useState<StatsResponse["recent"]>([]);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);

  const kinds = useMemo(() => testableKinds(all), [all]);
  const targets = useMemo(() => targetsOf(all, kind), [all, kind]);

  const refreshHistory = () => api.get<StatsResponse>("/api/stats/summary?days=30")
    .then((data) => setHistory(data.recent.filter((row) => row.source === "test")))
    .catch(() => {})
    .finally(() => setHistoryLoading(false));

  function begin(data: TestModelTargetsResponse, chosen: TestLink) {
    const { models } = targetsOf(data, chosen.kind);
    const first = linkedSelection(models, chosen);
    setKind(chosen.kind);
    setPrimary(first);
    setSecondary(defaultComparisonSelection(models, first));
    setResults([EMPTY_RESULT, EMPTY_RESULT]);
    setError("");
  }

  useEffect(() => {
    api.get<TestModelTargetsResponse>("/api/test-model/targets").then((data) => {
      const offered = testableKinds(data);
      setAll(data);
      begin(data, link ?? { kind: offered.includes("chat") ? "chat" : offered[0] ?? "chat" });
      if (link && !offered.includes(link.kind) || link?.model && !linkedSelection(targetsOf(data, link.kind).models, link).modelId)
        setError(translateInterface("This model cannot be tried right now: its provider is not connected, or does not offer it for this."));
    }).catch(() => setError(translateInterface("Failed to load testable models")))
      .finally(() => setLoading(false));
    refreshHistory();
    return () => active.current?.abort();
  }, []);

  function updateResult(index: number, update: (result: RunResult) => RunResult) {
    setResults((current) => current.map((result, resultIndex) => resultIndex === index ? update(result) : result));
  }

  async function askOne(index: number, resolved: NonNullable<ReturnType<typeof resolveTestSelection>>, question: TestQuestion, signal: AbortSignal) {
    const started = performance.now();
    const took = () => Math.round(performance.now() - started);
    try {
      const answer = await askTarget(resolved.target, question, signal, progress => updateResult(index, result => ({ ...result, progress })));
      updateResult(index, result => ({ ...result, status: "Complete", latency: took(), answer }));
    } catch (reason) {
      if (signal.aborted) return updateResult(index, result => ({ ...result, status: "Stopped", latency: took() }));
      updateResult(index, result => ({ ...result, status: "Failed", latency: took(), error: reason instanceof Error && reason.message || translateInterface("Model test failed") }));
    }
  }

  async function executeTarget(
    index: number,
    resolved: NonNullable<ReturnType<typeof resolveTestSelection>>,
    prompt: string,
    signal: AbortSignal,
  ) {
    const started = performance.now();
    let firstToken: number | null = null;
    try {
      await streamModelTest({
        providerId: resolved.target.providerId,
        providerAccountId: resolved.target.providerAccountId,
        modelId: resolved.target.rawModelId,
        prompt,
        maxTokens,
      }, {
        onReasoningDelta(delta) {
          if (firstToken === null) firstToken = performance.now();
          updateResult(index, (result) => ({
            ...result,
            reasoning: result.reasoning + delta,
            status: "Streaming",
          }));
        },
        onDelta(delta) {
          if (firstToken === null) firstToken = performance.now();
          updateResult(index, (result) => ({ ...result, output: result.output + delta, status: "Streaming" }));
        },
        onDone(finishReason) {
          const truncated = finishReason === "length";
          updateResult(index, (result) => ({
            ...result,
            status: truncated ? "Truncated" : "Complete",
            latency: Math.round(performance.now() - started),
            ttfb: firstToken === null ? null : Math.round(firstToken - started),
            notice: truncated
              ? "The provider reached the output limit before completing. Increase max output tokens and retry."
              : null,
          }));
        },
        onError(message) {
          updateResult(index, (result) => ({
            ...result,
            status: "Failed",
            error: message,
            latency: Math.round(performance.now() - started),
            ttfb: firstToken === null ? null : Math.round(firstToken - started),
          }));
        },
      }, signal);
    } catch (reason) {
      if (signal.aborted) return updateResult(index, (result) => ({ ...result, status: "Stopped", latency: Math.round(performance.now() - started) }));
      updateResult(index, (result) => ({
        ...result,
        status: "Failed",
        error: reason instanceof Error ? reason.message : "Model test failed",
      }));
    }
  }

  async function run(agreed = false) {
    const selected = [resolveTestSelection(targets.models, primary)];
    if (compare) selected.push(resolveTestSelection(targets.models, secondary));
    const asked = questionOf(kind, input);
    if ("missing" in asked) return setError(asked.missing);
    if (kind === "chat" && (!Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > 4096)) return setError(translateInterface("Max output tokens must be between 1 and 4096."));
    if (selected.some((item) => !item)) return setError(translateInterface("Select a model and provider for every target."));
    if (compare && primary.modelId === secondary.modelId && primary.targetId === secondary.targetId) {
      return setError(translateInterface("Choose a different model or provider for the second target."));
    }
    // A video costs far more than any other test.
    if (kind === "video" && !agreed && selected.some(item => !isOwnApp(item!.target))) return setAsking(true);
    setAsking(false);

    const resolved = selected as Array<NonNullable<(typeof selected)[number]>>;
    setError("");
    setRunning(true);
    setResults([0, 1].map((index) => {
      const item = resolved[index];
      return item ? {
        label: item.model.name,
        route: `${providerLabel(item.target.providerName)}${item.target.providerAccountNickname ? `, ${item.target.providerAccountNickname}` : ""} / ${item.target.rawModelId}`,
        output: "",
        reasoning: "",
        status: kind === "chat" ? "Connecting" as const : "Waiting" as const,
        latency: null,
        ttfb: null,
        error: null,
        notice: null,
      } : EMPTY_RESULT;
    }));
    const abort = active.current = new AbortController();
    await Promise.all(resolved.map((item, index) => "prompt" in asked ? executeTarget(index, item, asked.prompt, abort.signal) : askOne(index, item, asked.question, abort.signal)));
    setRunning(false);
    refreshHistory();
  }

  function toggleCompare(enabled: boolean) {
    setCompare(enabled);
    if (enabled) setSecondary(defaultComparisonSelection(targets.models, primary));
  }

  const visibleResults = results.slice(0, compare ? 2 : 1);
  const canRun = !loading && !running && Boolean(resolveTestSelection(targets.models, primary))
    && (!compare || Boolean(resolveTestSelection(targets.models, secondary)));

  const chosen = [primary, ...(compare ? [secondary] : [])].map(selection => resolveTestSelection(targets.models, selection)?.target).filter(target => target !== undefined);
  const voices = [...new Set(chosen.flatMap(target => target.voices ?? []))];
  const paid = [...new Set(chosen.filter(target => !isOwnApp(target)).map(target => providerLabel(target.providerName)))];

  return <div className="page">
    <PageHeader title={translateInterface("Test model")} description={translateInterface("Try a model the way your apps would use it, or give two of them the same task side by side.")} />

    {error && <div className="notice danger" role="alert"><Icon name="fail" /><div>{error}</div></div>}
    {loading ? <FormSkeleton label={translateInterface("Loading test targets")} fields={4} />
      : all.models.length === 0 ? <EmptyState icon="flask" title={translateInterface("No testable models")} actions={<Link className="btn btn-primary" href="/providers">{translateInterface("Open providers")}</Link>}><p>{translateInterface("Add a credential to an active provider and sync its models first.")}</p></EmptyState>
      : <section className="section test-workbench" aria-label={translateInterface("Test model")}>
        <div className="test-type-row">
          <div className="field"><label htmlFor="test-type">{translateInterface("Type")}</label>
            <select id="test-type" value={kind} disabled={running} onChange={(event) => begin(all, { kind: event.target.value as ModelKind })}>{(kinds.includes(kind) ? kinds : [kind, ...kinds]).map(row => <option key={row} value={row}>{kindLabel(row)}</option>)}</select>
            <span className="help">{purpose(kind)}</span></div>
          <Switch checked={compare} disabled={running} onChange={toggleCompare} label={translateInterface("Compare two targets")} />
        </div>
        <div className={`test-target-grid ${compare ? "compare" : ""}`}>
          <TestTargetPicker key={`a-${kind}`} label={compare ? translateInterface("Target A") : translateInterface("Target")} targets={targets} value={primary} onChange={setPrimary} disabled={running} />
          {compare && <TestTargetPicker key={`b-${kind}`} label={translateInterface("Target B")} targets={targets} value={secondary} onChange={setSecondary} disabled={running} />}
        </div>
        <ModelTestInputs kind={kind} input={input} onChange={changes => setInput(current => ({ ...current, ...changes }))} voices={voices} compare={compare} disabled={running} />
        <div className="test-run-row">
          {kind === "chat" && <div className="field"><label htmlFor="test-tokens">{translateInterface("Max output tokens")}</label><input id="test-tokens" type="number" min={1} max={4096} value={maxTokens} disabled={running} onChange={(event) => setMaxTokens(Number(event.target.value))} /></div>}
          {running && <button type="button" onClick={() => active.current?.abort()}>{translateInterface("Stop")}</button>}
          <button className="btn-primary" disabled={!canRun} onClick={() => void run()}><Icon name={running ? "pending" : "flask"} size={16} />{running ? translateInterface("Running...") : compare ? translateInterface("Run comparison") : translateInterface("Run test")}</button>
        </div>
        {kind === "chat" && <details className="disclosure"><summary>{translateInterface("What a passing test shows")}<Icon name="chevron" size={16} /></summary><p className="disclosure-body help">{translateInterface("Basic inference test: verifies one prompt on the selected account and model. Success does not establish worker compatibility with tools, history, reasoning replay or streaming tool calls. Worker conformance requires a separate protocol test.")}</p></details>}
      </section>}

    {!loading && all.models.length > 0 && <div className={`test-results-grid ${compare ? "compare" : ""}`}>
      {visibleResults.map((result, index) => <ModelTestResult key={index} kind={kind} result={result} name={compare ? translateInterface(index === 0 ? "Target A" : "Target B") : translateInterface("Output")} />)}
    </div>}

    {asking && <ConfirmDialog title={translateInterface(paid.length > 1 || chosen.length > 1 ? "Make two videos?" : "Make a video?")} tone="primary" confirmLabel={translateInterface("Make it")} onConfirm={() => void run(true)} onCancel={() => setAsking(false)}>
      <p>{translateInterface("{provider} charges for each video, usually much more than for any other test. What it costs is on its price list.", { provider: new Intl.ListFormat(translateInterface.locale).format(paid) })}</p>
    </ConfirmDialog>}

    <Section title={translateInterface("Recent model tests")} description={translateInterface("Tests from this page in the last 30 days. They count in the overview as Test requests.")}>
      {historyLoading ? <TableSkeleton label={translateInterface("Loading recent model tests")} columns={[translateInterface("Time"), translateInterface("Model"), translateInterface("Provider"), translateInterface("Source"), translateInterface("Tokens"), translateInterface("Cost"), translateInterface("Latency / TTFB"), translateInterface("Throughput"), translateInterface("Outcome")]} />
        : history.length === 0 ? <p className="help">{translateInterface("No tests yet. Run one above.")}</p> : <RecentActivity rows={history} />}
    </Section>
    <RecordedComparison targets={all} />
  </div>;
}
