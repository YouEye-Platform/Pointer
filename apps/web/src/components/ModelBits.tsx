"use client";
import { usePointerTranslations } from "@/lib/i18n";
import { ModelKindBadge } from "@/components/ModelKindBadge";
import { kindOf, type ModelKind } from "@/lib/model-kind";

const CAPABILITIES: Record<string, string> = { tools: "Tools", vision: "Vision", reasoning: "Reasoning", streaming: "Streaming" };

/**
 * What a model can do, as one short line of plain words that wraps with its column. An image, speech or video model
 * is called through its own route, so chat capabilities say nothing about it: it shows what it makes instead.
 */
export function CapabilityTags({ capabilities, kind }: { capabilities: Record<string, boolean>; kind?: ModelKind | null }) {
  const translateInterface = usePointerTranslations();
  if (kindOf({ kind }) !== "chat") return <ModelKindBadge item={{ kind }} />;
  const active = Object.entries(capabilities).filter(([, enabled]) => enabled).map(([name]) => CAPABILITIES[name] ? translateInterface(CAPABILITIES[name]) : name);
  if (!active.length) return <span className="capabilities muted">{translateInterface("Standard text")}</span>;
  return <span className="capabilities">{new Intl.ListFormat(translateInterface.locale, { style: "short", type: "unit" }).format(active)}</span>;
}
