"use client";
import { usePointerTranslations } from "@/lib/i18n";
import { TableSkeleton } from "@/components/LoadingSkeleton";
import { useCallback, useEffect, useState } from "react";
import { api, ApiError } from "@/lib/api";
import { Modal } from "@/components/Modal";
import { ConfirmDialog, EmptyState, Icon, Section, StateWord } from "@/components/ui";
import Link from "next/link";

interface ApiKey {
  id: string;
  name: string;
  keyPreview: string;
  instanceId: string;
  requestCount: number;
  revoked: boolean;
}

export function InstanceApiKeys({ instanceId, instanceName }: { instanceId: string; instanceName: string }) {
  const translateInterface = usePointerTranslations();
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);
  const [newKey, setNewKey] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<ApiKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [copyNotice, setCopyNotice] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const detail = await api.get<{ keys: ApiKey[] }>(`/api/instances/${encodeURIComponent(instanceId)}`);
      setKeys(detail.keys);
    } catch (err) {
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
    } catch (err) {
      setError(translateInterface("Revoke failed"));
    } finally { setBusy(false); }
  }


  return (
    <Section id="api-keys" title={translateInterface("API keys")} description={translateInterface("Keys for {instance}. Use them to authenticate requests to {endpoint}.", {instance: instanceName, endpoint: "/v1/*"})}
      actions={<button className="btn-primary" onClick={() => setCreating(true)}><Icon name="plus" size={16} />{translateInterface("New key")}</button>}>
      {error && <div className="notice danger" role="alert"><Icon name="fail" /><div>{error}</div></div>}

      {loading ? (
        <TableSkeleton label={translateInterface("Loading instance API keys")} bare columns={[translateInterface("Name"), translateInterface("Key"), translateInterface("Requests"), translateInterface("Status"), ""]} />
      ) : keys.length === 0 ? (
        <EmptyState icon="key" title={translateInterface("No API keys yet.")} actions={<button className="btn-primary" onClick={() => setCreating(true)}><Icon name="plus" size={16} />{translateInterface("New key")}</button>}>
          <p>{translateInterface("Make a key, then paste it into the app's settings as its API key.")}</p>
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
                {!k.revoked && <button className="btn-sm btn-quiet danger" onClick={() => setRevoking(k)}>{translateInterface("Revoke")}</button>}
              </span>
            </li>
          ))}
        </ul>
      )}

      {creating && (
        <CreateKeyModal
          instanceId={instanceId}
          instanceName={instanceName}
          onClose={() => setCreating(false)}
          onCreated={(rawKey) => {
            setCreating(false);
            setNewKey(rawKey);
            setCopyNotice("");
            load();
          }}
        />
      )}

      {newKey && (
        <Modal title={translateInterface("API key created")} onClose={() => setNewKey(null)}>
          <div className="form-stack">
            <div className="notice warning"><Icon name="warn" /><div>{translateInterface("Copy this key now — it is stored only as a hash and cannot be shown again.")}</div></div>
            <div className="secret"><span>{newKey}</span><button className="btn-sm" onClick={() => {
              if (!navigator.clipboard) { setCopyNotice(translateInterface("Copy is unavailable in this browser. Select the key to copy it.")); return; }
              void navigator.clipboard.writeText(newKey).then(() => setCopyNotice(translateInterface("Key copied.")))
                .catch(() => setCopyNotice(translateInterface("Copy failed. Select the key to copy it.")));
            }}><Icon name="copy" size={16} />{translateInterface("Copy")}</button></div>
            <p role="status" className="help">{copyNotice}</p>
          </div>
          <div className="dialog-actions"><button className="btn-primary" onClick={() => setNewKey(null)}>{translateInterface("Done")}</button></div>
        </Modal>
      )}
      {revoking && <ConfirmDialog title={translateInterface("Revoke {name}?", {name: revoking.name})} confirmLabel={translateInterface("Revoke key")} busy={busy} busyLabel={translateInterface("Revoking…")} onCancel={() => setRevoking(null)} onConfirm={() => void revoke(revoking.id)}>
        <p>{translateInterface("This key for {instance} will stop accepting requests immediately. Existing request history is kept.", {instance: instanceName})}</p>
      </ConfirmDialog>}
    </Section>
  );
}

function CreateKeyModal({
  instanceId,
  instanceName,
  onClose,
  onCreated,
}: {
  instanceId: string;
  instanceName: string;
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
    } catch (err) {
      setError(translateInterface("Failed to create key"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={translateInterface("New API key")} onClose={() => { if (!busy) onClose(); }}>
      <form className="form-stack" onSubmit={submit}>
        <p className="help">{translateInterface("Instance: {name}", {name: instanceName})}</p>
        <div className="field">
          <label htmlFor="new-key-name">{translateInterface("Name")}</label>
          <input id="new-key-name" value={name} onChange={(e) => setName(e.target.value)} placeholder={translateInterface("e.g. laptop")} required autoFocus />
          <span className="help">{translateInterface("Where the key is used, so you know which one to revoke later.")}</span>
        </div>
        <div className="field">
          <label htmlFor="new-key-models">{translateInterface("Allowed models")}</label>
          <input id="new-key-models" value={allowed} onChange={(e) => setAllowed(e.target.value)} placeholder="*" />
          <span className="help">{translateInterface("Model names or patterns, separated by commas. * allows every model in the instance.")}</span>
        </div>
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
