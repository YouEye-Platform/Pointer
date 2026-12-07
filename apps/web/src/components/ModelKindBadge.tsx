"use client";
import { usePointerTranslations } from "@/lib/i18n";
import { kindOf, type ModelKind } from "@/lib/model-kind";

/** The name of a model kind, for labels and the kind filter. */
export function useModelKindLabel() {
  const translateInterface = usePointerTranslations();
  return (kind: ModelKind) => kind === "image" ? translateInterface("Images")
    : kind === "speech" ? translateInterface("Speech to text")
    : kind === "video" ? translateInterface("Video")
    : kind === "tts" ? translateInterface("Text to speech")
    : translateInterface("Chat");
}

/** Labels what a model makes. Chat is every other model's kind, so it shows only when asked. */
export function ModelKindBadge({ item, showChat = false }: { item: { kind?: ModelKind | null }; showChat?: boolean }) {
  const label = useModelKindLabel();
  const kind = kindOf(item);
  if (kind === "chat" && !showChat) return null;
  return <span className={`badge kind-badge kind-${kind}`}>{label(kind)}</span>;
}
