"use client";
import { usePointerTranslations } from "@/lib/i18n";
import { TableSkeleton } from "@/components/LoadingSkeleton";
import { useCallback, useEffect, useId, useState } from "react";
import { api } from "@/lib/api";
import { Modal } from "@/components/Modal";
import { ConfirmDialog, EmptyState, Icon, Section, StateWord } from "@/components/ui";
import Link from "next/link";
import { useModelKindLabel } from "@/components/ModelKindBadge";
import { appAddress } from "@/lib/app-address";
import type { ModelKind } from "@/lib/model-kind";

interface ApiKey {
  id: string;
  name: string;
  keyPreview: string;
  instanceId: string;
  requestCount: number;
  revoked: boolean;
}

/** `jobs`: what the app's group lets a key ask for. `managed`: YouEye made the key and looks after it, so it is only shown. */
export function InstanceApiKeys({ instanceId, instanceName, jobs, managed = false }: { instanceId: string; instanceName: string; jobs: readonly ModelKind[]; managed?: boolean }) {
  const translateInterface = usePointerTranslations();
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);
  const [newKey, setNewKey] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<ApiKey | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const detail = await api.get<{ keys: ApiKey[] }>(`/api/instances/${encodeURIComponent(instanceId)}`);
      setKeys(detail.keys);
    } catch {
      setError(translateInterface("Failed to load"));
    } finally {
      setLoading(false);
    }
  }, [instanceId]);

  useEffect(() => {
    load();
  }, [load]);

  async function revoke(id: string) {
    if (busy) return;
    setBusy(true);
    try {
      await api.del(`/api/keys/${encodeURIComponent(id)}`);
      setRevoking(null);
      await load();
    } catch {
      setError(translateInterface("Revoke failed"));
    } finally { setBusy(false); }
  }


  return (
    <Section id="api-keys" title={translateInterface("API keys")} description={managed ? translateInterface("YouEye made the key of this app and renews it when needed.")
      : translateInterface("The app sends its requests to {address} with one of these keys.", {address: appAddress()})}
      actions={managed ? undefined : <button className="btn-primary" onClick={() => setCreating(true)}><Icon name="plus" size={16} />{translateInterface("New key")}</button>}>
      {error && <div className="notice danger" role="alert"><Icon name="fail" /><div>{error}</div></div>}

      {loading ? (
        <TableSkeleton label={translateInterface("Loading API keys")} columns={[translateInterface("Name"), translateInterface("Key"), translateInterface("Requests"), translateInterface("Status"), ""]} />
      ) : keys.length === 0 ? (
        <EmptyState icon="key" title={translateInterface("No API keys yet.")} actions={managed ? undefined : <button className="btn-primary" onClick={() => setCreating(true)}><Icon name="plus" size={16} />{translateInterface("New key")}</button>}>
          <p>{managed ? translateInterface("YouEye makes one when the app starts using AI.") : translateInterface("Make a key, then paste it into the app's settings as its API key.")}</p>
        </EmptyState>
      ) : (
        <ul className="list" aria-label={translateInterface("API keys")}>
          {keys.map((k) => (
            <li className={`list-row wide ${k.revoked ? "off" : ""}`} key={k.id}>
              <span className="row-lead"><span className="lead-icon"><Icon name="key" /></span></span>
              <span className="row-main">
                <Link href={`/keys/${encodeURIComponent(k.id)}`}><strong>{k.name}</strong></Link>
                <code className="row-sub">{k.keyPreview}</code>
              </span>
              <span className="row-meta">
                {k.revoked ? <StateWord tone="danger">{translateInterface("Revoked")}</StateWord> : <StateWord tone="success">{translateInterface("Active")}</StateWord>}
                <span>{translateInterface("{count} requests", {count: k.requestCount})}</span>
              </span>
              <span className="row-end">
                <Link className="btn btn-sm" href={`/keys/${encodeURIComponent(k.id)}`}>{translateInterface("Details")}</Link>
                {!k.revoked && !managed && <button className="btn-sm btn-quiet danger" onClick={() => setRevoking(k)}>{translateInterface("Revoke")}</button>}
              </span>
            </li>
          ))}
        </ul>
      )}

      {creating && (
        <CreateKeyModal
          instanceId={instanceId}
          instanceName={instanceName}
          jobs={jobs}
          onClose={() => setCreating(false)}
          onCreated={(rawKey) => {
            setCreating(false);
            setNewKey(rawKey);
            load();
          }}
        />
      )}

      {newKey && (
        <Modal title={translateInterface("API key created")} onClose={() => setNewKey(null)}>
          <div className="form-stack">
            <div className="notice warning"><Icon name="warn" /><div>{translateInterface("Copy this key now — it is stored only as a hash and cannot be shown again.")}</div></div>
            <CopyLine label={translateInterface("Address")} value={appAddress()} copied={translateInterface("Address copied.")} />
            <CopyLine label={translateInterface("API key")} value={newKey} copied={translateInterface("Key copied.")} />
            <KeyJobs jobs={jobs} />
          </div>
          <div className="dialog-actions"><button className="btn-primary" onClick={() => setNewKey(null)}>{translateInterface("Done")}</button></div>
        </Modal>
      )}
      {revoking && <ConfirmDialog title={translateInterface("Revoke {name}?", {name: revoking.name})} confirmLabel={translateInterface("Revoke key")} busy={busy} busyLabel={translateInterface("Revoking…")} onCancel={() => setRevoking(null)} onConfirm={() => void revoke(revoking.id)}>
        <p>{translateInterface("This key for {app} will stop accepting requests immediately. Existing request history is kept.", {app: instanceName})}</p>
      </ConfirmDialog>}
    </Section>
  );
}

/** A value to put into the app's settings, with its own copy button. */
function CopyLine({ label, value, copied }: { label: string; value: string; copied: string }) {
  const translateInterface = usePointerTranslations();
  const [notice, setNotice] = useState("");
  const id = useId();
  return <div className="copy-line" role="group" aria-labelledby={id}>
    <span className="copy-label" id={id}>{label}</span>
    <div className="secret"><span>{value}</span><button type="button" className="btn-sm" aria-label={translateInterface("Copy {name}", {name: label})} onClick={() => {
      if (!navigator.clipboard) { setNotice(translateInterface("Copy is unavailable in this browser. Select the text to copy it.")); return; }
      void navigator.clipboard.writeText(value).then(() => setNotice(copied))
        .catch(() => setNotice(translateInterface("Copy failed. Select the text to copy it.")));
    }}><Icon name="copy" size={16} />{translateInterface("Copy")}</button></div>
    <p role="status" className="help">{notice}</p>
  </div>;
}

/** Which jobs a key of this app can use now: those its group has a model for. */
function KeyJobs({ jobs }: { jobs: readonly ModelKind[] }) {
  const translateInterface = usePointerTranslations();
  const kindLabel = useModelKindLabel();
  return <p className="help">{jobs.length === 0
    ? translateInterface("The app's group has no models yet. Add some, then the key can use them.")
    : translateInterface("The key can use: {jobs}. The app's group decides, so the list grows with it.", {jobs: new Intl.ListFormat(translateInterface.locale, { type: "conjunction" }).format(jobs.map(kindLabel))})}</p>;
}

function CreateKeyModal({
  instanceId,
  instanceName,
  jobs,
  onClose,
  onCreated,
}: {
  instanceId: string;
  instanceName: string;
  jobs: readonly ModelKind[];
  onClose: () => void;
  onCreated: (rawKey: string) => void;
}) {
  const translateInterface = usePointerTranslations();
  const [name, setName] = useState("");
  const [allowed, setAllowed] = useState("*");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const allowedModels = allowed
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await api.post<{ key: string }>("/api/keys", {
        name: name || "API Key",
        instanceId,
        allowedModels: allowedModels.length ? allowedModels : ["*"],
      });
      onCreated(res.key);
    } catch {
      setError(translateInterface("Failed to create key"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={translateInterface("New API key")} onClose={() => { if (!busy) onClose(); }}>
      <form className="form-stack" onSubmit={submit}>
        <p className="help">{translateInterface("For {name}", {name: instanceName})}</p>
        <div className="field">
          <label htmlFor="new-key-name">{translateInterface("Name")}</label>
          <input id="new-key-name" value={name} onChange={(e) => setName(e.target.value)} placeholder={translateInterface("e.g. laptop")} required autoFocus />
          <span className="help">{translateInterface("Where the key is used, so you know which one to revoke later.")}</span>
        </div>
        <div className="field">
          <label htmlFor="new-key-models">{translateInterface("Allowed models")}</label>
          <input id="new-key-models" value={allowed} onChange={(e) => setAllowed(e.target.value)} placeholder="*" />
          <span className="help">{translateInterface("Model names or patterns, separated by commas. * allows every model the app may use.")}</span>
        </div>
        <KeyJobs jobs={jobs} />
        {error && <div className="notice danger" role="alert"><Icon name="fail" /><div>{error}</div></div>}
        <div className="dialog-actions">
          <button type="button" disabled={busy} onClick={onClose}>
            {translateInterface("Cancel")}
          </button>
          <button className="btn-primary" type="submit" disabled={busy || !name.trim()}>
            {busy ? translateInterface("Creating…") : translateInterface("Create key")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
