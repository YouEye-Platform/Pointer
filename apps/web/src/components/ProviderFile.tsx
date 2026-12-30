"use client";
import { usePointerTranslations } from "@/lib/i18n";

import { useState } from "react";
import { api, ApiError } from "@/lib/api";
import { Modal } from "@/components/Modal";
import { Icon, StateWord } from "./ui";

/** One entry of a provider file as the server read it, with the engine body it would add. */
type FileEntry = {
  name: string; api: string; baseUrl: string; hasKey: boolean; models: string[] | null; defaultModel: string | null;
  privateNetwork: boolean; body: { name: string; provider: Record<string, unknown> };
};
type Read = { ok: true; providers: FileEntry[] } | { ok: false; problems: Array<{ path: string; message: string; values?: Record<string, string | number> }> };
type Outcome = { state: "added" | "replaced" | "failed"; error?: string };

const API_NAMES: Record<string, string> = {
  "openai-chat": "OpenAI Chat Completions", "openai-responses": "OpenAI Responses", anthropic: "Anthropic Messages",
};

/**
 * "Add from a file": a provider file (youeye.ai-provider.v1) chosen or pasted, what it would add shown first, then each
 * entry added through the same route as the Custom form. A provider that already has the name is replaced or skipped,
 * as the person says. The server reads the file; nothing is added before "Add".
 */
export function AddFromFile({ existing, onClose, onAdded }: {
  existing: ReadonlySet<string>; onClose: () => void; onAdded: (count: number, names: string[]) => Promise<void> | void;
}) {
  const translateInterface = usePointerTranslations();
  const [text, setText] = useState("");
  const [fileName, setFileName] = useState("");
  const [read, setRead] = useState<Read | null>(null);
  const [replace, setReplace] = useState<Record<string, boolean>>({});
  const [outcomes, setOutcomes] = useState<Record<string, Outcome>>({});
  const [busy, setBusy] = useState<"" | "read" | "add">("");
  const [error, setError] = useState("");

  async function check(source: string) {
    setBusy("read"); setError(""); setRead(null); setOutcomes({}); setReplace({});
    try { setRead(await api.post<Read>("/api/connections/provider-file/read", { text: source })); }
    catch { setError(translateInterface("The file could not be read. Try again.")); }
    finally { setBusy(""); }
  }
  async function choose(file: File | undefined) {
    if (!file) return;
    if (file.size > 512 * 1024) { setRead(null); setError(translateInterface("This file is too large for a provider file.")); return; }
    setFileName(file.name);
    const source = await file.text();
    setText(source);
    await check(source);
  }

  const entries = read?.ok ? read.providers : [];
  const wanted = entries.filter(entry => (!existing.has(entry.body.name) || replace[entry.body.name])
    && outcomes[entry.body.name]?.state !== "added" && outcomes[entry.body.name]?.state !== "replaced");
  const done = entries.filter(entry => ["added", "replaced"].includes(outcomes[entry.body.name]?.state ?? "")).length;

  async function add() {
    if (busy || !wanted.length) return;
    setBusy("add"); setError("");
    const next = { ...outcomes };
    for (const entry of wanted) {
      const there = existing.has(entry.body.name);
      try {
        // Replacing without a key in the file keeps the saved key (replacingProviderBody in @pointer/contracts).
        await api.post("/api/connections/providers", there && !entry.hasKey ? { ...entry.body, keepKey: true } : entry.body);
        next[entry.body.name] = { state: there ? "replaced" : "added" };
      } catch (failure) {
        next[entry.body.name] = { state: "failed", error: failure instanceof ApiError && failure.message ? failure.message : translateInterface("The request could not finish. Try again.") };
      }
      setOutcomes({ ...next });
    }
    const names = Object.entries(next).filter(([, outcome]) => outcome.state !== "failed").map(([name]) => name), saved = names.length;
    try {
      if (saved) await api.post("/api/connections/sync", {});
    } catch { /* the providers are saved; their models are read again with the next refresh */ }
    setBusy("");
    if (Object.values(next).some(outcome => outcome.state === "failed")) {
      setError(translateInterface("Some providers could not be added. The others are saved."));
      return;
    }
    await onAdded(saved, names);
  }

  return <Modal title={translateInterface("Add from a file")} onClose={() => { if (busy !== "add") onClose(); }}>
    <div className="form-stack provider-file">
      <p className="muted">{translateInterface("A provider file lists model servers: their address, API and, when they need one, a key. Choose the file or paste its text.")}</p>
      <div className="field">
        <label htmlFor="provider-file-input">{translateInterface("Provider file (.yaml, .yml or .json)")}</label>
        <input id="provider-file-input" type="file" accept=".yaml,.yml,.json,application/json,application/yaml,text/yaml"
          disabled={Boolean(busy)} onChange={event => {
            const file = event.target.files?.[0];
            // Cleared, so the same file chosen again after a fix is read again (Chromium fires no change for it).
            event.target.value = "";
            void choose(file);
          }} />
      </div>
      <details className="disclosure">
        <summary>{translateInterface("Paste the text instead")}<Icon name="chevron" size={16} /></summary>
        <div className="disclosure-body form-stack">
          <div className="field"><label htmlFor="provider-file-text">{translateInterface("Provider file text")}</label>
            <textarea id="provider-file-text" rows={8} spellCheck={false} autoComplete="off" value={text}
              onChange={event => { setText(event.target.value); setFileName(""); }} placeholder={"schema: youeye.ai-provider.v1\nproviders:\n  - base_url: http://ollama:11434/v1"} /></div>
          <div className="form-actions"><button type="button" disabled={Boolean(busy) || !text.trim()} onClick={() => void check(text)}>
            {busy === "read" ? translateInterface("Reading…") : translateInterface("Read the text")}</button></div>
        </div>
      </details>

      {error && <div className="notice danger" role="alert"><Icon name="fail" /><div>{error}</div></div>}
      {read && !read.ok && <div className="notice danger" role="alert"><Icon name="fail" /><div>
        <p>{fileName ? translateInterface("{file} can't be added. Fix these fields, then choose it again:", {file: fileName}) : translateInterface("This text can't be added. Fix these fields, then read it again:")}</p>
        <ul className="provider-file-problems">{read.problems.map((problem, index) => <li key={index}>
          <span className="mono">{problem.path || translateInterface("The file")}</span> {translateInterface(problem.message, problem.values)}</li>)}</ul>
      </div></div>}

      {read?.ok && <section aria-labelledby="provider-file-preview">
        <h3 id="provider-file-preview">{translateInterface("{count} providers in this file", {count: entries.length})}</h3>
        <ul className="list provider-file-entries">{entries.map(entry => {
          const there = existing.has(entry.body.name);
          const outcome = outcomes[entry.body.name];
          return <li key={entry.body.name}><div className="list-row no-lead">
            <span className="row-main">
              <strong>{entry.name}</strong>
              <span className="row-sub mono">{entry.baseUrl}</span>
              <span className="row-sub">{API_NAMES[entry.api] ?? entry.api}, {entry.hasKey ? translateInterface("with a key") : translateInterface("no key")}, {entry.models
                ? translateInterface("models: {models}", {models: entry.models.join(", ")})
                : translateInterface("models read from the server")}</span>
              <span className="row-sub">{translateInterface("Apps see it as")} <span className="mono">{entry.body.name}</span></span>
              {there && !outcome && <fieldset className="provider-file-choice">
                <legend>{translateInterface("You already have {name}.", {name: entry.body.name})}</legend>
                <label className="check"><input type="radio" name={`existing-${entry.body.name}`} checked={replace[entry.body.name] === true} disabled={Boolean(busy)}
                  onChange={() => setReplace(value => ({ ...value, [entry.body.name]: true }))} /><span>{translateInterface("Replace it")}<small>{entry.hasKey ? translateInterface("The file's key is used.") : translateInterface("Its saved key is kept.")}</small></span></label>
                <label className="check"><input type="radio" name={`existing-${entry.body.name}`} checked={replace[entry.body.name] !== true} disabled={Boolean(busy)}
                  onChange={() => setReplace(value => ({ ...value, [entry.body.name]: false }))} /><span>{translateInterface("Skip it")}</span></label>
              </fieldset>}
              {outcome?.state === "failed" && <span className="row-sub danger-text" role="alert">{outcome.error}</span>}
            </span>
            {outcome && outcome.state !== "failed" && <span className="row-meta"><StateWord tone="success">{outcome.state === "added" ? translateInterface("Added") : translateInterface("Replaced")}</StateWord></span>}
          </div></li>;
        })}</ul>
      </section>}

      <div className="form-actions">
        <button type="button" className="btn-quiet" disabled={busy === "add"} onClick={onClose}>{done ? translateInterface("Close") : translateInterface("Cancel")}</button>
        {read?.ok && <button type="button" className="btn-primary" disabled={Boolean(busy) || !wanted.length} onClick={() => void add()}>
          {busy === "add" ? translateInterface("Adding…") : wanted.length
            ? translateInterface("Add {count} providers", {count: wanted.length})
            : translateInterface("Nothing to add")}</button>}
      </div>
    </div>
  </Modal>;
}

/** "Save as a file": one Custom endpoint as a provider file, its key and header values only when the person ticks it. */
export function SaveAsFile({ name, label, hasKey, hasHeaders, onClose }: { name: string; label: string; hasKey: boolean; hasHeaders: boolean; onClose: () => void }) {
  const translateInterface = usePointerTranslations();
  const [withKey, setWithKey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save() {
    setBusy(true); setError("");
    try {
      const result = await api.post<{ file: string; filename: string }>("/api/connections/provider-file", { name, withKey: (hasKey || hasHeaders) && withKey });
      const url = URL.createObjectURL(new Blob([result.file], { type: "application/yaml" }));
      const link = document.createElement("a");
      link.href = url; link.download = result.filename; link.rel = "noopener";
      document.body.appendChild(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      onClose();
    } catch { setError(translateInterface("The file could not be made. Try again.")); }
    finally { setBusy(false); }
  }
  return <Modal title={translateInterface("Save {provider} as a file", {provider: label})} onClose={() => { if (!busy) onClose(); }}>
    <div className="form-stack">
      <p className="muted">{translateInterface("The file holds this provider's address, API and model list. Add it again here or on another YouEye with Add from a file.")}</p>
      {(hasKey || hasHeaders) && <label className="check"><input type="checkbox" checked={withKey} disabled={busy} onChange={event => setWithKey(event.target.checked)} />
        <span>{hasHeaders
          ? hasKey ? translateInterface("Include the key and header values") : translateInterface("Include the header values")
          : translateInterface("Include the key")}<small>{hasHeaders
          ? translateInterface("Anyone who has the file can use them. Keep it private.")
          : translateInterface("Anyone who has the file can use this key. Keep it private.")}</small></span></label>}
      {error && <div className="notice danger" role="alert"><Icon name="fail" /><div>{error}</div></div>}
      <div className="form-actions">
        <button type="button" className="btn-quiet" disabled={busy} onClick={onClose}>{translateInterface("Cancel")}</button>
        <button type="button" className="btn-primary" disabled={busy} onClick={() => void save()}><Icon name="download" size={16} />{busy ? translateInterface("Saving…") : translateInterface("Save file")}</button>
      </div>
    </div>
  </Modal>;
}
