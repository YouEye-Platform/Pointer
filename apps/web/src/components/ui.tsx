"use client";
import { usePointerTranslations } from "@/lib/i18n";
import Link from "next/link";
import { Modal } from "./Modal";

/* Outline icons drawn from Lucide (ISC; pointer/third-party/lucide-LICENSE.txt).
   Decorative: the words next to them carry the meaning. */
const PATHS = {
  chart: '<path d="M3 3v16a2 2 0 0 0 2 2h16"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/>',
  pen: '<path d="M12 20h9"/><path d="M16.376 3.622a1 1 0 0 1 3.002 3.002L7.368 18.635a2 2 0 0 1-.855.506l-2.872.838a.5.5 0 0 1-.62-.62l.838-2.872a2 2 0 0 1 .506-.854z"/>',
  plug: '<path d="M12 22v-5"/><path d="M9 8V2"/><path d="M15 8V2"/><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"/>',
  box: '<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>',
  layers: '<path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/>',
  key: '<path d="M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z"/><circle cx="16.5" cy="7.5" r=".5"/>',
  flask: '<path d="M10 2v7.527a2 2 0 0 1-.211.896L4.72 20.55a1 1 0 0 0 .9 1.45h12.76a1 1 0 0 0 .9-1.45l-5.069-10.127A2 2 0 0 1 14 9.527V2"/><path d="M8.5 2h7"/><path d="M7 16h10"/>',
  eye: '<path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/>',
  shield: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/>',
  warn: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  ok: '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
  fail: '<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/>',
  clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  alert: '<circle cx="12" cy="12" r="10"/><path d="M12 8v4"/><path d="M12 16h.01"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
  pause: '<rect x="14" y="4" width="4" height="16" rx="1"/><rect x="6" y="4" width="4" height="16" rx="1"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  refresh: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
  plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
  trash: '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>',
  up: '<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>',
  down: '<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  right: '<path d="m9 18 6-6-6-6"/>',
  left: '<path d="m15 18-6-6 6-6"/>',
  download: '<path d="M12 15V3"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/>',
  "file-up": '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M12 12v6"/><path d="m15 15-3-3-3 3"/>',
  mic: '<path d="M12 19v3"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><rect x="9" y="2" width="6" height="13" rx="3"/>',
  stop: '<rect width="14" height="14" x="5" y="5" rx="2"/>',
  copy: '<rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  ext: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  route: '<circle cx="6" cy="19" r="3"/><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15"/><circle cx="18" cy="5" r="3"/>',
  sparkles: '<path d="M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"/><path d="M20 3v4"/><path d="M22 5h-4"/>',
  settings: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
  star: '<path d="M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z"/>',
  logout: '<path d="m16 17 5-5-5-5"/><path d="M21 12H9"/><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/>',
  menu: '<path d="M4 12h16"/><path d="M4 6h16"/><path d="M4 18h16"/>',
  pending: '<path d="M10.1 2.182a10 10 0 0 1 3.8 0"/><path d="M13.9 21.818a10 10 0 0 1-3.8 0"/><path d="M17.609 3.721a10 10 0 0 1 2.69 2.7"/><path d="M2.182 13.9a10 10 0 0 1 0-3.8"/><path d="M20.279 17.609a10 10 0 0 1-2.7 2.69"/><path d="M21.818 10.1a10 10 0 0 1 0 3.8"/><path d="M3.721 6.391a10 10 0 0 1 2.7-2.69"/><path d="M6.391 20.279a10 10 0 0 1-2.69-2.7"/>',
} as const;
export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 18, className }: { name: IconName; size?: number; className?: string }) {
  return <svg className={`icon ${className ?? ""}`} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"
    dangerouslySetInnerHTML={{ __html: PATHS[name] }} />;
}

export type Tone = "success" | "warning" | "danger" | "info" | undefined;
const toneIcon: Record<string, IconName> = { success: "ok", warning: "warn", danger: "fail", info: "info" };

/** A state said in a coloured word with its mark (never colour alone). */
export function StateWord({ tone, icon, children }: { tone?: Tone; icon?: IconName; children: React.ReactNode }) {
  const mark = icon ?? (tone ? toneIcon[tone] : "pause");
  return <span className="state" data-tone={tone}><Icon name={mark} size={16} />{children}</span>;
}

/** Title, one plain sentence, and the page's own actions top right. */
export function PageHeader({ title, description, back, actions, leading, meta }: {
  title: React.ReactNode; description?: React.ReactNode; back?: { href: string; label: string };
  actions?: React.ReactNode; leading?: React.ReactNode; meta?: React.ReactNode;
}) {
  return <header className="page-head">
    <div className="page-head-text">
      {back && <Link className="back-link" href={back.href}><Icon name="left" size={16} />{back.label}</Link>}
      <div className="page-title">{leading}<div className="page-title-text"><h1>{title}</h1>{meta}</div></div>
      {description && <p className="page-lede">{description}</p>}
    </div>
    {actions && <div className="page-actions">{actions}</div>}
  </header>;
}

/** What needs attention, said first, with the one fix as the primary action. */
export function Banner({ tone = "warning", title, children, actions, icon, headingId }: {
  tone?: "warning" | "danger" | "info" | "success"; title: React.ReactNode; children?: React.ReactNode;
  actions?: React.ReactNode; icon?: IconName; headingId?: string;
}) {
  return <section className="banner" data-tone={tone} aria-labelledby={headingId} role={tone === "danger" ? "alert" : undefined}>
    <Icon name={icon ?? toneIcon[tone]} size={20} />
    <div className="banner-body">
      <h2 id={headingId}>{title}</h2>
      {children && <div className="banner-text">{children}</div>}
      {actions && <div className="banner-actions">{actions}</div>}
    </div>
  </section>;
}

/** A titled part of a page; it sits on the page, without a frame. */
export function Section({ title, description, actions, children, id, className }: {
  title: React.ReactNode; description?: React.ReactNode; actions?: React.ReactNode; children?: React.ReactNode; id?: string; className?: string;
}) {
  const headingId = id ? `${id}-title` : undefined;
  return <section className={`section ${className ?? ""}`} id={id} aria-labelledby={headingId}>
    <div className="section-head"><div><h2 id={headingId}>{title}</h2>{description && <p className="section-lede">{description}</p>}</div>{actions && <div className="section-actions">{actions}</div>}</div>
    {children}
  </section>;
}

/** Nothing here yet: say what this place is for and the first step. */
export function EmptyState({ icon = "info", title, children, actions }: { icon?: IconName; title: React.ReactNode; children?: React.ReactNode; actions?: React.ReactNode }) {
  return <div className="empty">
    <span className="empty-mark"><Icon name={icon} size={22} /></span>
    <h2>{title}</h2>
    {children && <div className="empty-text">{children}</div>}
    {actions && <div className="empty-actions">{actions}</div>}
  </div>;
}

/** Key numbers in one open row: the value, then what it rests on in words. */
export function Stats({ children, label }: { children: React.ReactNode; label?: string }) {
  return <div className="stats" role="group" aria-label={label}>{children}</div>;
}
export function Stat({ label, value, note }: { label: React.ReactNode; value: React.ReactNode; note?: React.ReactNode }) {
  return <div className="stat"><span className="stat-label">{label}</span><span className="stat-value">{value}</span>{note && <span className="stat-note">{note}</span>}</div>;
}

/** Sample confidence as three marks and a word. */
export function Confidence({ level }: { level: string }) {
  const translateInterface = usePointerTranslations();
  const filled = level === "high" ? 3 : level === "medium" ? 2 : 1;
  return <span className="confidence"><span className="confidence-marks" aria-hidden="true">{[1, 2, 3].map(index => <i key={index} className={index <= filled ? "on" : ""} />)}</span>
    {level === "high" ? translateInterface("High confidence") : level === "medium" ? translateInterface("Medium confidence") : translateInterface("Low confidence")}</span>;
}

/** Destructive actions are confirmed in words that say what will happen. */
export function ConfirmDialog({ title, children, confirmLabel, busy, busyLabel, onConfirm, onCancel, tone = "danger" }: {
  title: string; children: React.ReactNode; confirmLabel: string; busy?: boolean; busyLabel?: string;
  onConfirm: () => void; onCancel: () => void; tone?: "danger" | "primary";
}) {
  const translateInterface = usePointerTranslations();
  return <Modal title={title} onClose={() => { if (!busy) onCancel(); }}>
    <div className="dialog-text">{children}</div>
    <div className="dialog-actions">
      <button type="button" disabled={busy} onClick={onCancel}>{translateInterface("Cancel")}</button>
      <button type="button" className={tone === "danger" ? "btn-danger-solid" : "btn-primary"} disabled={busy} onClick={onConfirm}>{busy ? busyLabel ?? confirmLabel : confirmLabel}</button>
    </div>
  </Modal>;
}

/** An on/off switch that is a real checkbox underneath. */
export function Switch({ checked, onChange, label, disabled, hideLabel }: { checked: boolean; onChange: (checked: boolean) => void; label: string; disabled?: boolean; hideLabel?: boolean }) {
  return <label className="switch"><input type="checkbox" role="switch" checked={checked} disabled={disabled} aria-label={hideLabel ? label : undefined} onChange={event => onChange(event.target.checked)} />{!hideLabel && <span>{label}</span>}</label>;
}
