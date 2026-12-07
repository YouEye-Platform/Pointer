"use client";
import { usePointerTranslations } from "@/lib/i18n";

import { useState } from "react";
import { api } from "@/lib/api";
import { Icon } from "./ui";
export function ProviderSettings({ name, models, onChanged }: { name: string; models: Array<{ id: string }>; onChanged: () => Promise<void> }) {
  const translateInterface = usePointerTranslations();

  const [model, setModel] = useState(""); const [effort, setEffort] = useState(""); const [modality, setModality] = useState("");
  const [busy, setBusy] = useState(false); const [error, setError] = useState(""); const [notice, setNotice] = useState("");
  async function save() { setBusy(true); setError(""); setNotice(""); try {
    await api.patch(`/api/connections/providers?name=${encodeURIComponent(name)}`, {
      modelPinnedReasoningEfforts: { [model]: effort || null },
      ...(modality ? { modelCapabilities: { [model]: { inputModalities: modality.split(",") } } } : {}),
    }); await onChanged(); setNotice(translateInterface("Model settings saved."));
  } catch { setError(translateInterface("Settings could not save.")); } finally { setBusy(false); } }
  return <details className="panel"><summary><Icon name="settings" /><span><strong>{translateInterface("Model effort and capabilities")}</strong><small>{translateInterface("Pin a reasoning effort, or say which inputs a model takes.")}</small></span><Icon name="chevron" /></summary>
    <form className="panel-body" onSubmit={event => { event.preventDefault(); void save(); }}>
      <p className="help">{translateInterface("Exact model settings, validated by the provider engine. Declare image support only when this endpoint supports it.")}</p>
      {error && <div className="notice danger" role="alert"><Icon name="fail" /><div>{error}</div></div>}{notice && <div className="notice success" role="status"><Icon name="ok" /><div>{notice}</div></div>}
      <div className="form-grid three">
        <div className="field"><label htmlFor="settings-model">{translateInterface("Model")}</label><select id="settings-model" required value={model} onChange={event => setModel(event.target.value)}><option value="">{translateInterface("Choose a model")}</option>{models.map(row => <option key={row.id}>{row.id}</option>)}</select></div>
        <div className="field"><label htmlFor="settings-effort">{translateInterface("Pinned reasoning effort")}</label><select id="settings-effort" value={effort} onChange={event => setEffort(event.target.value)}><option value="">{translateInterface("Use client/provider default")}</option>{["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"].map(value => <option key={value} value={value}>{translateInterface(value)}</option>)}</select></div>
        <div className="field"><label htmlFor="settings-modality">{translateInterface("Input capabilities")}</label><select id="settings-modality" value={modality} onChange={event => setModality(event.target.value)}><option value="">{translateInterface("Keep discovered capabilities")}</option><option value="text">{translateInterface("Text only")}</option><option value="text,image">{translateInterface("Text and images")}</option><option value="text,image,audio,video">{translateInterface("Text, images, audio and video")}</option></select></div>
      </div>
      <div className="form-actions"><button disabled={busy || !model} className="btn-primary">{busy ? translateInterface("Saving…") : translateInterface("Save model settings")}</button></div>
    </form></details>;
}
