import { Hono } from "hono";
import { apiKeyMiddleware } from "../middleware/api-key";
import { DecisionRequestError, decisionForm, decisionRequest } from "../services/decision-requests";
import { connectionVendor } from "../services/provider-vendor";
import { rerankAnswer, rerankRequest, RerankRequestError } from "../services/rerank-requests";
import { searches } from "../services/usage-amount";
import type { InferenceEnv } from "./inference";
import { MiB, readJsonBody, relayAnswer, relayFail, relayJson, relayLimit, relayTarget, type RelayContext } from "./relay-core";

/** Re-ranking and decisions through the relay. */
const app = new Hono<InferenceEnv>();

export const QUESTION_BODY_LIMITS = { rerank: 32 * MiB, decision: 64 * MiB } as const;

async function rerank(c: RelayContext) {
  const body = await readJsonBody(c);
  if (body instanceof Response) return body;
  const target = await relayTarget(c, body.model, "rerank");
  if (target instanceof Response) return target;
  const vendor = connectionVendor(target.connection);
  const sent = rerankRequest(body, vendor);
  const request = relayJson(target, sent);
  return relayAnswer(c, target, "/rerank", request, { project: answer => rerankAnswer(answer, sent), quantity: searches,
    // Some servers answer it beside their /v1 routes only.
    ...(vendor === "server" ? { instead: { ...request, path: "/rerank", root: true, on: [404, 405] } } : {}) });
}

async function decisions(c: RelayContext) {
  const body = await readJsonBody(c);
  if (body instanceof Response) return body;
  decisionForm(body);
  const target = await relayTarget(c, body.model, "decision");
  if (target instanceof Response) return target;
  const request = decisionRequest(body, connectionVendor(target.connection));
  return relayAnswer(c, target, request.path, { ...relayJson(target, request.body), headers: request.headers }, { project: request.project });
}

/** A request the caller has to change is answered with why. */
const answered = (route: (c: RelayContext) => Promise<Response>) => async (c: RelayContext) => {
  try { return await route(c); } catch (error) {
    if (error instanceof DecisionRequestError || error instanceof RerankRequestError) return relayFail(c, 400, "invalid_request", error.message);
    throw error;
  }
};

// Each route checks the key itself, once (see routes/inference.ts).
app.post("/rerank", apiKeyMiddleware, relayLimit(QUESTION_BODY_LIMITS.rerank), answered(rerank));
// The body says which form it is, so both addresses take both: TypeSafe's libraries ask at the second.
app.post("/decisions", apiKeyMiddleware, relayLimit(QUESTION_BODY_LIMITS.decision), answered(decisions));
app.post("/systemone", apiKeyMiddleware, relayLimit(QUESTION_BODY_LIMITS.decision), answered(decisions));

export default app;
