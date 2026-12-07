"use client";
import { usePointerTranslations } from "@/lib/i18n";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { Modal } from "./Modal";
import { ConfirmDialog, Icon, Section } from "./ui";
type Entry = { id: string; modelName: string; alias?: string | null; enabled: boolean };
type Combo = { name: string; strategy: "failover" | "round-robin"; targets: Array<{ entryId: string; weight: number }> };
export function GroupRouting({ groupId, entries }: { groupId: string; entries: Entry[] }) {
  const translateInterface = usePointerTranslations();

  const [combos, setCombos] = useState<Combo[]>([]); const [draft, setDraft] = useState<Combo | null>(null);
  const [editing, setEditing] = useState<number | null>(null); const [error, setError] = useState(""); const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState<number | null>(null);
  useEffect(() => { api.get<{ combos: Combo[] }>(`/api/groups/${encodeURIComponent(groupId)}/routing`).then(row => setCombos(row.combos)).catch(reason => setError(translateInterface("The operation failed."))); }, [groupId]);
  async function save(next: Combo[]) {
    setBusy(true); setError("");
    try { await api.put(`/api/groups/${encodeURIComponent(groupId)}/routing`, { combos: next }); setCombos(next); setDraft(null); }
    catch (reason) { setError(translateInterface("Routing could not save.")); } finally { setBusy(false); }
  }
  const nameOf = (entryId: string) => entries.find(entry => entry.id === entryId)?.modelName;
  return <Section title={translateInterface("Routing choices")} description={translateInterface("Give apps one model name with failover or weighted rotation across this group's models.")}
    actions={<button disabled={busy || !entries.some(entry => entry.enabled)} onClick={() => { setEditing(null); setDraft({ name: "", strategy: "failover", targets: [] }); }}><Icon name="plus" size={16} />{translateInterface("Add routing choice")}</button>}>
    {error && <div className="notice danger" role="alert"><Icon name="fail" /><div>{error}</div></div>}
    {combos.length === 0 ? <p className="help">{translateInterface("No routing choices. Individual group models remain available.")}</p> : <ul className="list">
      {combos.map((combo, i) => <li className="list-row no-lead" key={combo.name}>
        <span className="row-main"><strong><code>{combo.name}</code></strong>
          <span className="row-sub">{combo.strategy === "failover" ? translateInterface("Failover in order") : translateInterface("Weighted rotation")}</span>
          <span className="route-targets">{combo.targets.map((target, index) => <span className="model-pill" key={target.entryId}><span className="pill-n">{index + 1}</span>{nameOf(target.entryId) || translateInterface("Removed group entry")}{combo.strategy === "round-robin" && <span className="muted">{translateInterface(", weight {weight}", {weight: new Intl.NumberFormat(translateInterface.locale).format(target.weight)})}</span>}</span>)}</span>
        </span>
        <span className="row-end">
          <button className="btn-sm" disabled={busy} onClick={() => { setEditing(i); setDraft(structuredClone(combo)); }}>{translateInterface("Edit routing")}</button>
          <button className="icon-button danger" disabled={busy} title={translateInterface("Remove routing")} aria-label={translateInterface("Remove routing")} onClick={() => setRemoving(i)}><Icon name="trash" size={16} /></button>
        </span>
      </li>)}
    </ul>}
    {removing !== null && combos[removing] && <ConfirmDialog title={translateInterface("Remove {name}?", {name: combos[removing].name})} confirmLabel={translateInterface("Remove routing")} busy={busy} busyLabel={translateInterface("Saving…")} onCancel={() => setRemoving(null)} onConfirm={() => void save(combos.filter((_, index) => index !== removing)).then(() => setRemoving(null))}>
      <p>{translateInterface("Apps asking for this name get an error until you add it again. The models themselves stay in the group.")}</p>
    </ConfirmDialog>}
    {draft && <Modal title={editing === null ? translateInterface("Add routing choice") : translateInterface("Edit routing")} onClose={() => setDraft(null)}><form className="form-stack" onSubmit={event => { event.preventDefault(); void save(editing === null ? [...combos, draft] : combos.map((row, i) => i === editing ? draft : row)); }}>
      <div className="field"><label htmlFor="routing-name">{translateInterface("Public model name")}</label><input id="routing-name" value={draft.name} required maxLength={80} onChange={event => setDraft({ ...draft, name: event.target.value })} /><span className="help">{translateInterface("The name apps ask for.")}</span></div>
      <div className="field"><label htmlFor="routing-strategy">{translateInterface("Routing strategy")}</label><select id="routing-strategy" value={draft.strategy} onChange={event => setDraft({ ...draft, strategy: event.target.value as Combo["strategy"] })}><option value="failover">{translateInterface("Try targets in order")}</option><option value="round-robin">{translateInterface("Weighted rotation")}</option></select></div>
      <fieldset className="field"><legend>{translateInterface("Targets")}</legend>
        <p className="help">{translateInterface("Select targets in the order to try them. Disabled and unavailable targets are skipped. A choice needs at least one enabled connected target.")}</p>
        <div className="choice-list">{entries.filter(entry => entry.enabled).map(entry => { const selected = draft.targets.find(target => target.entryId === entry.id); return <div className="choice" key={entry.id}><label className="check"><input type="checkbox" checked={Boolean(selected)} onChange={event => setDraft({ ...draft, targets: event.target.checked ? [...draft.targets, { entryId: entry.id, weight: 1 }] : draft.targets.filter(target => target.entryId !== entry.id) })} /><span>{entry.modelName}</span></label>{selected && draft.strategy === "round-robin" && <span className="field narrow inline"><label htmlFor={`weight-${entry.id}`} className="sr-only">{translateInterface("Weight for")}{entry.modelName}</label><input id={`weight-${entry.id}`} type="number" min={1} max={100} value={selected.weight} onChange={event => setDraft({ ...draft, targets: draft.targets.map(target => target.entryId === entry.id ? { ...target, weight: Number(event.target.value) } : target) })} /></span>}</div>; })}</div>
      </fieldset>
      {draft.targets.length > 0 && <div className="field"><span className="label">{translateInterface("Order")}</span><ol className="list order-list">{draft.targets.map((target, index) => <li key={target.entryId}><span className="pill-n">{index + 1}</span><span className="grow">{nameOf(target.entryId) || translateInterface("Removed entry")}</span><button type="button" className="icon-button" disabled={index === 0} aria-label={translateInterface("Move target {value0} earlier", { value0: index + 1 })} title={translateInterface("Earlier")} onClick={() => { const targets = [...draft.targets]; [targets[index - 1], targets[index]] = [targets[index], targets[index - 1]]; setDraft({ ...draft, targets }); }}><Icon name="up" size={16} /></button><button type="button" className="icon-button" disabled={index === draft.targets.length - 1} aria-label={translateInterface("Move target {value0} later", { value0: index + 1 })} title={translateInterface("Later")} onClick={() => { const targets = [...draft.targets]; [targets[index + 1], targets[index]] = [targets[index], targets[index + 1]]; setDraft({ ...draft, targets }); }}><Icon name="down" size={16} /></button></li>)}</ol></div>}
      {error && <div className="notice danger" role="alert"><Icon name="fail" /><div>{error}</div></div>}
      <div className="dialog-actions"><button type="button" onClick={() => setDraft(null)}>{translateInterface("Cancel")}</button><button className="btn-primary" disabled={busy || draft.targets.length === 0}>{busy ? translateInterface("Saving…") : translateInterface("Save routing")}</button></div></form></Modal>}
  </Section>;
}
