import { Hono } from "hono";
import { apiKeyMiddleware } from "../middleware/api-key";
import { formImageJob, ImageRequestError, imageRequest, jsonImageJob, withPictures, type ImageJob } from "../services/image-requests";
import { connectionVendor } from "../services/provider-vendor";
import { madePictures } from "../services/usage-amount";
import type { InferenceEnv } from "./inference";
import { MiB, readJsonBody, relayAnswer, relayFail, relayForm, relayJson, relayLimit, relayTarget, type RelayContext } from "./relay-core";

/** Pictures from any provider that draws, through the relay (services/image-requests.ts has the providers' forms). */
const app = new Hono<InferenceEnv>();

export const IMAGE_BODY_LIMIT = 64 * MiB;

async function readJob(c: RelayContext, edit: boolean): Promise<{ job: ImageJob; model?: string } | Response> {
  if (edit && /^multipart\/form-data\b/i.test(c.req.header("content-type") ?? "")) {
    let form: FormData;
    try { form = await c.req.formData(); } catch { return relayFail(c, 400, "invalid_request", "The multipart body could not be read"); }
    const model = form.get("model") ?? undefined;
    if (model instanceof File) return relayFail(c, 400, "invalid_request", "The model must be a name");
    return { job: await formImageJob(form), model };
  }
  const body = await readJsonBody(c);
  return body instanceof Response ? body : { job: jsonImageJob(body, edit), model: body.model };
}

const images = (edit: boolean) => async (c: RelayContext) => {
  try {
    const read = await readJob(c, edit);
    if (read instanceof Response) return read;
    const target = await relayTarget(c, read.model, "image");
    if (target instanceof Response) return target;
    const request = imageRequest(read.job, connectionVendor(target.connection), target.model);
    return await relayAnswer(c, target, request.path, "json" in request ? relayJson(target, request.json) : await relayForm(target, request.form),
      { project: answer => withPictures(answer, target.connection, c.req.raw.signal), quantity: answer => madePictures(answer, read.job.fields.n) });
  } catch (error) {
    if (error instanceof ImageRequestError) return relayFail(c, 400, "invalid_request", error.message);
    throw error;
  }
};

// Each route checks the key itself, once (see routes/inference.ts).
app.post("/images/generations", apiKeyMiddleware, relayLimit(IMAGE_BODY_LIMIT), images(false));
app.post("/images/edits", apiKeyMiddleware, relayLimit(IMAGE_BODY_LIMIT), images(true));

export default app;
