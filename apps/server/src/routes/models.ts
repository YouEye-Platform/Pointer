import { registry } from "../providers/registry";
import { resolveWireCapabilities } from "../gateway/wire-capabilities";
import { resolveProviderGatewayOperation } from "../gateway/provider-operation";
import { Hono } from "hono";
import { apiKeyMiddleware, type ApiKeyContext } from "../middleware/api-key";
import type { ModelKind } from "../services/model-kind";
import { listModelsForApiKey, type ModelEntry } from "../services/model-resolution";

const app = new Hono<{ Variables: ApiKeyContext }>();

/** The models of a list by the names requests send. One embedding model through two connections has one name; the
 *  first in the group answers it. */
function listed(entries: ModelEntry[]): ModelEntry[] {
  const names = new Set<string>();
  return entries.filter(entry => entry.kind !== "embedding" || (!names.has(entry.requestName) && Boolean(names.add(entry.requestName))));
}

// Per route, not "*": see routes/inference.ts.
app.get("/models", apiKeyMiddleware, async (c) => {
  const apiKey = c.get("apiKey");
  const models = await Promise.all(listed(await listModelsForApiKey(apiKey)).map(async (entry) => {
    const provider = entry.providerAccountId ? await registry.getProviderForAccount(entry.providerId, entry.providerAccountId, apiKey.userId) : registry.getProvider(entry.providerId);
    const format = entry.nativeFormat ?? (provider ? resolveProviderGatewayOperation(provider.manifest, "generate").format : "chat-completions");
    return {
      id: entry.requestName,
      object: "model",
      created: Math.floor(Date.now() / 1000),
      owned_by: "pointer",
      kind: entry.kind,
      also_kinds: entry.kinds.slice(1),
      context_window: entry.contextWindow,
      max_output: entry.maxOutput,
      pricing: {
        input_per_million: entry.inputPrice,
        output_per_million: entry.outputPrice,
      },
      capabilities: entry.capabilities,
      capability_evidence: entry.capabilityEvidence,
      wire_capabilities: resolveWireCapabilities(format, provider?.manifest.gateway?.wire, entry.wireCapabilities, provider?.endpointWireCapabilities),
    };
  }));

  return c.json({ object: "list", data: models });
});

/** The words LiteLLM's proxy uses for what a model does. */
const LITELLM_MODE: Record<ModelKind, string> = {
  chat: "chat", embedding: "embedding", rerank: "rerank", image: "image_generation", speech: "audio_transcription",
  tts: "audio_speech", video: "video_generation", decision: "decisions",
};
const perToken = (perMillion: number | null) => perMillion === null ? null : perMillion / 1_000_000;

/**
 * The same models as LiteLLM's proxy lists them, for tools that ask there what a model does: Home Assistant's
 * LiteLLM integration reads `model_name` and `model_info.mode`. A model with more than one job has its main one.
 */
export const modelInfoRoutes = new Hono<{ Variables: ApiKeyContext }>();
modelInfoRoutes.get("/model/info", apiKeyMiddleware, async (c) => c.json({
  data: listed(await listModelsForApiKey(c.get("apiKey"))).map(entry => ({
    model_name: entry.requestName,
    litellm_params: { model: entry.requestName },
    model_info: {
      id: entry.requestName,
      mode: LITELLM_MODE[entry.kind],
      max_tokens: entry.maxOutput,
      max_input_tokens: entry.contextWindow,
      max_output_tokens: entry.maxOutput,
      input_cost_per_token: perToken(entry.inputPrice),
      output_cost_per_token: perToken(entry.outputPrice),
      supports_vision: entry.capabilities.vision,
      supports_function_calling: entry.capabilities.tools,
    },
  })),
}));

export default app;
