"use client";
import { usePointerTranslations } from "@/lib/i18n";

const CAPABILITIES: Record<string, string> = { tools: "Tools", vision: "Vision", reasoning: "Reasoning", streaming: "Streaming" };

/** What a chat model can do, as one short line of plain words that wraps with its column. */
export function CapabilityTags({ capabilities }: { capabilities: Record<string, boolean> }) {
  const translateInterface = usePointerTranslations();
  const active = Object.entries(capabilities).filter(([, enabled]) => enabled).map(([name]) => CAPABILITIES[name] ? translateInterface(CAPABILITIES[name]) : name);
  if (!active.length) return <span className="capabilities muted">{translateInterface("Standard text")}</span>;
  return <span className="capabilities">{new Intl.ListFormat(translateInterface.locale, { style: "short", type: "unit" }).format(active)}</span>;
}
