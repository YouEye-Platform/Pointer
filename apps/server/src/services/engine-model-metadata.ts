import { wireCapabilityOverridesSchema } from "../gateway/wire-capabilities";
import { resolveModelKind } from "./model-kind";

/**
 * Preserve capabilities advertised by the engine without guessing from names.
 * The kind (chat, image, speech, video) follows `resolveModelKind`: the reference
 * catalog's output modalities decide before the engine's id families.
 */
export function engineModelMetadata(model: {
  id?: string; namespaced: string; supportsTools?: boolean; supportsReasoning?: boolean; reasoningEfforts?: string[];
}, reference: { outputModalities?: readonly string[] } = {}) {
  const efforts = model.reasoningEfforts?.filter(effort =>
    wireCapabilityOverridesSchema.safeParse({ reasoningEfforts: [effort] }).success);
  const outputModalities = reference.outputModalities?.filter(value => typeof value === "string" && /^[a-z]{1,16}$/.test(value));
  return {
    engineSelector: model.namespaced,
    kind: resolveModelKind({ id: model.id ?? model.namespaced, outputModalities }),
    ...(outputModalities?.length ? { outputModalities } : {}),
    ...(model.supportsTools === undefined ? {} : { supportsTools: model.supportsTools }),
    ...(model.supportsReasoning === undefined ? {} : { supportsReasoning: model.supportsReasoning }),
    ...(model.supportsReasoning !== false && efforts?.length ? { wireCapabilities: { reasoningEfforts: efforts } } : {}),
  };
}
