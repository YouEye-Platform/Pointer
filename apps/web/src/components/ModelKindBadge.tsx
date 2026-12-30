"use client";
import { usePointerTranslations } from "@/lib/i18n";
import type { ModelKind } from "@/lib/model-kind";

/** The name of a model kind, for labels and the kind filter. */
export function useModelKindLabel() {
  const translateInterface = usePointerTranslations();
  return (kind: ModelKind) => kind === "image" ? translateInterface("Images")
    : kind === "speech" ? translateInterface("Speech to text")
    : kind === "video" ? translateInterface("Video")
    : kind === "tts" ? translateInterface("Text to speech")
    : kind === "embedding" ? translateInterface("Embeddings")
    : kind === "rerank" ? translateInterface("Re-ranking")
    : kind === "decision" ? translateInterface("Decisions")
    : translateInterface("Chat");
}

/** What a job is for, in one line. */
export function useJobPurpose() {
  const translateInterface = usePointerTranslations();
  return (kind: ModelKind) => kind === "image" ? translateInterface("Makes and edits pictures.")
    : kind === "speech" ? translateInterface("Writes down what is said in a recording.")
    : kind === "video" ? translateInterface("Makes short videos.")
    : kind === "tts" ? translateInterface("Reads text aloud.")
    : kind === "embedding" ? translateInterface("Lets apps search by meaning. Each app keeps the model it started with.")
    : kind === "rerank" ? translateInterface("Puts search results in a better order.")
    : kind === "decision" ? translateInterface("Picks one of the answers an app gives it.")
    : translateInterface("Answers, writes and summarises.");
}
