"use client";
import { FormSkeleton } from "@/components/LoadingSkeleton";
import { usePointerTranslations } from "@/lib/i18n";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { Icon, PageHeader, StateWord, Switch } from "@/components/ui";
type Setting = { enabled: boolean; model: string; backend?: string | null; streamRoutedModelOutput?: boolean };
type Data = { webSearch: Setting; vision: Setting; webSearchModels: Array<{ value: string; label?: string }>; visionModels: Array<{ value: string; label?: string }> };
export default function Routing() {
  const translateInterface = usePointerTranslations();

  const [data, setData] = useState<Data | null>(null); const [saved, setSaved] = useState<Data | null>(null); const [error, setError] = useState(""); const [busy, setBusy] = useState(false); const [notice, setNotice] = useState("");
  const loaded = (next: Data) => { setData(next); setSaved(next); };
  useEffect(() => { api.get<Data>("/api/connections/sidecar-settings").then(loaded).catch(reason => setError(translateInterface("The operation failed."))); }, []);
  async function save() { if (!data) return; setBusy(true); setError(""); setNotice(""); try {
    await api.put("/api/connections/sidecar-settings", { webSearch: { enabled: data.webSearch.enabled, model: data.webSearch.model, backend: data.webSearch.backend, streamRoutedModelOutput: data.webSearch.streamRoutedModelOutput }, vision: { enabled: data.vision.enabled, model: data.vision.model, backend: data.vision.backend } });
    loaded(await api.get<Data>("/api/connections/sidecar-settings")); setNotice(translateInterface("Search and vision settings saved."));
  } catch (reason) { setError(reason instanceof Error ? reason.message : translateInterface("Settings could not save.")); } finally { setBusy(false); } }
  const changed = Boolean(data && saved && JSON.stringify(data) !== JSON.stringify(saved));
  return <div className="page">
    <PageHeader title={translateInterface("Search and vision")} description={translateInterface("Optional helper models provide web search and image descriptions for routes that need them. Helper calls use the selected provider's account and allowance.")} />
    {error && <div role="alert" className="notice danger"><Icon name="fail" /><div>{error}</div></div>}
    {notice && <div role="status" className="notice success"><Icon name="ok" /><div>{notice}</div></div>}
    {!data && !error && <div className="helper-grid"><FormSkeleton label={translateInterface("Loading web search settings")} /><FormSkeleton label={translateInterface("Loading vision settings")} /></div>}
    {data && saved && <form className="form-stack" onSubmit={event => { event.preventDefault(); void save(); }}>
      <div className="helper-grid">
      {(["webSearch", "vision"] as const).map(section => <section className="panel helper-card" key={section} aria-labelledby={`${section}-title`}>
        <div className="helper-head">
          <span className="lead-icon" data-tone={saved[section].enabled ? "primary" : undefined}><Icon name={section === "vision" ? "eye" : "search"} /></span>
          <div className="cell-main"><h2 id={`${section}-title`}>{section === "vision" ? translateInterface("Image descriptions") : translateInterface("Web search")}</h2>
            {saved[section].enabled ? <StateWord tone="success">{translateInterface("On, using {model}", {model: saved[section].model})}</StateWord> : <StateWord>{translateInterface("Off")}</StateWord>}</div>
        </div>
        <p className="help">{section === "vision" ? translateInterface("Models that cannot see images get a description written by the helper model.") : translateInterface("Models that cannot search the web ask the helper model to search for them.")}</p>
        <Switch checked={data[section].enabled} onChange={checked => setData({ ...data, [section]: { ...data[section], enabled: checked } })} label={section === "vision" ? translateInterface("Use image descriptions") : translateInterface("Use web search")} />
        {section === "webSearch" && <Switch checked={data.webSearch.streamRoutedModelOutput ?? false} onChange={checked => setData({ ...data, webSearch: { ...data.webSearch, streamRoutedModelOutput: checked } })} label={translateInterface("Stream answers while deciding whether to search")} />}
        <details className="disclosure"><summary>{translateInterface("Helper model")} <code className="muted">{data[section].model}</code><Icon name="chevron" size={16} /></summary><div className="disclosure-body form-stack">
          <div className="field"><label htmlFor={`${section}-model`}>{translateInterface("Helper model")}</label><select id={`${section}-model`} value={data[section].model} onChange={event => setData({ ...data, [section]: { ...data[section], model: event.target.value } })}><option value={data[section].model}>{data[section].model}</option>{(section === "vision" ? data.visionModels : data.webSearchModels).filter(model => model.value !== data[section].model).map(model => <option key={model.value} value={model.value}>{model.label || model.value}</option>)}</select></div>
          <div className="field"><label htmlFor={`${section}-backend`}>{translateInterface("Helper provider")}</label><select id={`${section}-backend`} value={data[section].backend ?? ""} onChange={event => setData({ ...data, [section]: { ...data[section], backend: event.target.value || null } })}><option value="">{translateInterface("Engine default")}</option>{(section === "vision" ? ["openai", "anthropic", "routed"] : ["openai", "anthropic", "xai", "gemini"]).map(value => <option key={value} value={value}>{translateInterface(value)}</option>)}</select></div>
        </div></details>
      </section>)}
      </div>
      <div className="form-actions"><button className="btn-primary" disabled={busy}>{busy ? translateInterface("Saving…") : translateInterface("Save helper settings")}</button>{changed && !busy && <span className="muted" role="status">{translateInterface("Unsaved changes")}</span>}</div>
    </form>}
  </div>;
}
