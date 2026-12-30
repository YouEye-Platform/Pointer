import { wireCapabilityOverridesSchema } from "../gateway/wire-capabilities";
import { kindList, resolveModelKinds, type KindEvidence, type ModelKind } from "./model-kind";

/** The number of the rules in services/model-kind.ts: raised with every change of them. */
export const KIND_RULES = 1;

/** What is known about a model's kinds besides its name, kept in `raw_metadata` so they can be worked out again without
 *  its provider or an engine. */
export type StoredKindEvidence = Omit<KindEvidence, "id" | "typed" | "manifestKind">;

export function storedKindEvidence(raw: unknown): StoredKindEvidence {
  const value = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const corrected = kindList(value.correctedKinds), stated = kindList(value.statedKinds);
  return {
    ...(corrected?.length ? { corrected } : {}), ...(stated ? { stated } : {}),
    ...(Array.isArray(value.outputModalities) ? { outputModalities: value.outputModalities.filter((entry): entry is string => typeof entry === "string") } : {}),
  };
}

/**
 * The kind fields of `raw_metadata`: the main kind, the others, what they came from, and by which rules. A release
 * before those rules writes none of the last, so what it wrote is known by that.
 */
export function kindMetadata(kinds: readonly ModelKind[], evidence: StoredKindEvidence) {
  const [kind = "chat", ...alsoKinds] = kinds;
  return {
    kind, kindRules: KIND_RULES,
    ...(alsoKinds.length ? { alsoKinds } : {}),
    ...(evidence.corrected?.length ? { correctedKinds: evidence.corrected } : {}),
    ...(evidence.stated ? { statedKinds: evidence.stated } : {}),
    ...(evidence.outputModalities?.length ? { outputModalities: evidence.outputModalities } : {}),
  };
}

/**
 * Preserve capabilities advertised by the engine without guessing from names. The kinds follow `resolveModelKinds`; a
 * model without one is left out by the caller.
 */
export function engineModelMetadata(model: {
  id?: string; namespaced: string; supportsTools?: boolean; supportsReasoning?: boolean; reasoningEfforts?: string[];
}, reference: Partial<KindEvidence> & { ownList?: boolean; voices?: readonly string[] } = {}) {
  const efforts = model.reasoningEfforts?.filter(effort =>
    wireCapabilityOverridesSchema.safeParse({ reasoningEfforts: [effort] }).success);
  const { ownList, voices, corrected, stated, outputModalities: output, ...found } = reference;
  const outputModalities = output?.filter(value => typeof value === "string" && /^[a-z]{1,16}$/.test(value));
  const known: StoredKindEvidence = { corrected, stated, outputModalities };
  return {
    engineSelector: model.namespaced,
    ...kindMetadata(resolveModelKinds({ id: model.id ?? model.namespaced, ...found, ...known }), known),
    // Found in the provider's own list; the engine does not list it.
    ...(ownList ? { ownList: true } : {}),
    ...(voices?.length ? { voices } : {}),
    ...(model.supportsTools === undefined ? {} : { supportsTools: model.supportsTools }),
    ...(model.supportsReasoning === undefined ? {} : { supportsReasoning: model.supportsReasoning }),
    ...(model.supportsReasoning !== false && efforts?.length ? { wireCapabilities: { reasoningEfforts: efforts } } : {}),
  };
}
