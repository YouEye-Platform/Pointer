import type { Vendor } from "./provider-vendor";
import { UnreadableAnswerError } from "./relay-answer";

/**
 * Decision requests come in two forms, told apart by the body, and a caller is answered in the one it used:
 *
 * - listed (OpenAI): `input`, a list of questions (`predicate`, `choice` with `choices`, `score` with `levels`), and a
 *   list of answers in the same order;
 * - named (TypeSafe, OpenRouter): `state`, questions by name (`noul`, `choice` and `score` with `criteria`), and
 *   answers by the same names.
 *
 * A provider that reads the caller's form gets it as it is. For any other the request and the answer are translated;
 * what the provider's form has no word for is refused by name, never dropped.
 */

/** Something the caller has to change; its message is the answer. */
export class DecisionRequestError extends Error {}

type Fields = Record<string, unknown>;
export type DecisionForm = "listed" | "named";
export type DecisionRequest = { path: string; body: Fields; headers?: Record<string, string>; project?: (answer: unknown) => unknown };

const record = (value: unknown): Fields | undefined => value && typeof value === "object" && !Array.isArray(value) ? value as Fields : undefined;
const missing = (value: unknown) => value === undefined || value === null;
const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : undefined;
const count = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : 0;
const defined = (fields: Fields) => Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));

/** What both forms have, and hints about the caller, which only some providers use. */
const COMMON = ["model", "questions", "user", "safety_identifier", "prompt_cache_key", "metadata"];
function onlyKnown(body: Fields, own: readonly string[]) {
  const other = Object.keys(body).find(name => !missing(body[name]) && !COMMON.includes(name) && !own.includes(name));
  if (other) throw new DecisionRequestError(`This provider does not take ${other.slice(0, 60)} in a decision request`);
}

export function decisionForm(body: Fields): DecisionForm {
  if (Array.isArray(body.questions)) {
    if (!body.questions.length) throw new DecisionRequestError("At least one question is required");
    if (missing(body.input)) throw new DecisionRequestError("An input is required: what the questions are about");
    return "listed";
  }
  if (record(body.questions)) {
    if (!Object.keys(body.questions as Fields).length) throw new DecisionRequestError("At least one question is required");
    if (missing(body.state)) throw new DecisionRequestError("A state is required: what the questions are about");
    return "named";
  }
  throw new DecisionRequestError("Questions are required: a list with input, or questions by name with state");
}

// ── Pictures ─────────────────────────────────────────────────

type Asset = { type?: string; format: string; data_base64: string };

/** The pictures of a listed request, each named by a placeholder the named form puts in its place. */
class Pictures {
  readonly assets: Record<string, Asset> = {};
  add(address: unknown): string {
    const data = typeof address === "string" ? /^data:image\/(png|jpe?g|webp);base64,([A-Za-z0-9+/=\s]+)$/i.exec(address) : null;
    if (!data) throw new DecisionRequestError("This provider takes a picture itself, not its address: send a PNG or JPEG data URL");
    const name = `picture-${Object.keys(this.assets).length + 1}-${crypto.randomUUID().slice(0, 8)}`;
    this.assets[name] = { type: "image", format: data[1]!.toLowerCase(), data_base64: data[2]!.replace(/\s/g, "") };
    return name;
  }
}

// ── Listed → named ───────────────────────────────────────────

/** A text, or the parts of a message or an instruction, as one value of the named form. */
function partsValue(content: unknown, pictures: Pictures, where: string): unknown {
  if (typeof content === "string") return content;
  if (!Array.isArray(content) || !content.length) throw new DecisionRequestError(`${where} must be a text or a list of parts`);
  const values = content.map(part => {
    const { type, text, refusal, data, image_url: image } = record(part) ?? {};
    if ((type === "input_text" || type === "output_text" || type === "text") && typeof text === "string") return text;
    if (type === "refusal" && typeof refusal === "string") return refusal;
    if (type === "input_json" && !missing(data)) return data;
    if (type === "input_image") return pictures.add(image);
    throw new DecisionRequestError(`${where} has a part of type ${String(type)}, which this provider cannot take`);
  });
  return values.length === 1 ? values[0] : content.every(part => record(part)!.type !== "input_json" && record(part)!.type !== "input_image") ? values.join("\n") : values;
}

function inputState(input: unknown, pictures: Pictures): unknown {
  if (typeof input === "string") return input;
  if (!Array.isArray(input)) throw new DecisionRequestError("The input must be a text or a list of messages");
  const messages = input.map(item => {
    const { type = "message", role, content } = record(item) ?? {};
    // Tool calls and their results have no place in a state: it is what the questions are about, not a conversation.
    if (type !== "message") throw new DecisionRequestError(`The input has a ${String(type)}, which this provider cannot take`);
    return { role: typeof role === "string" ? role : "user", content: partsValue(content, pictures, "A message of the input") };
  });
  return messages.length === 1 && messages[0]!.role === "user" ? messages[0]!.content : messages;
}

type Listed = { type: "predicate" | "choice" | "score"; name: string | null; values: (string | boolean)[]; labels: string[] };

function listedToNamed(body: Fields): { questions: Listed[]; fields: Fields } {
  onlyKnown(body, ["input"]);
  const pictures = new Pictures();
  const listed: Listed[] = [];
  const questions = (body.questions as unknown[]).map((entry, index) => {
    const question = record(entry) ?? {};
    const name = typeof question.name === "string" ? question.name : null;
    const called = `Question ${name ? `"${name}"` : index + 1}`;
    const instructions = partsValue(question.instructions, pictures, `${called}: instructions`);
    const described = (list: unknown, field: string) => {
      if (!Array.isArray(list) || !list.length) throw new DecisionRequestError(`${called} needs ${field}`);
      return list.map(item => record(item) ?? {});
    };
    const known: Listed = { type: question.type as Listed["type"], name, values: [], labels: [] };
    listed.push(known);
    if (question.type === "predicate") return { type: "noul", instructions };
    if (question.type === "choice") {
      const choices = described(question.choices, "choices");
      for (const { value } of choices) {
        if (typeof value !== "string" && typeof value !== "boolean") throw new DecisionRequestError(`${called}: every choice needs a value`);
        // The named form tells options apart by their text alone.
        if (known.values.some(other => String(other) === String(value))) throw new DecisionRequestError(`${called} has the choice ${String(value)} twice`);
        known.values.push(value);
      }
      return { type: "choice", instructions, criteria: Object.fromEntries(choices.map(({ value, description }) => [String(value), description ?? null])) };
    }
    if (question.type === "score") {
      const levels = described(question.levels, "levels");
      known.labels = levels.map(({ label }) => {
        if (typeof label !== "string") throw new DecisionRequestError(`${called}: every level needs a label`);
        return label;
      });
      return { type: "score", instructions, criteria: levels.map(({ label, description }) => description ? `${label}: ${description}` : label) };
    }
    throw new DecisionRequestError(`${called} is of type ${String(question.type)}, which decision requests do not have`);
  });
  const state = inputState(body.input, pictures);
  // The names never reach the model, and a listed question may have none: its place in the list names it.
  return { questions: listed, fields: { state, questions: Object.fromEntries(questions.map((question, index) => [`q${index + 1}`, question])),
    ...(Object.keys(pictures.assets).length ? { assets: pictures.assets } : {}) } };
}

function namedAnswerAsListed(answer: unknown, questions: readonly Listed[]): unknown {
  const body = record(answer);
  const answers = record(body?.answers);
  if (!body || !answers) throw new UnreadableAnswerError();
  const usage = record(body.usage);
  const input = count(usage?.input_tokens), output = count(usage?.output_tokens);
  return defined({
    model: body.model,
    answers: questions.map((question, index) => {
      const given = record(answers[`q${index + 1}`]);
      if (!given) throw new UnreadableAnswerError();
      const { name } = question;
      if (given.type === "refusal") return { type: "refusal", name };
      const chances = record(given.probabilities) ?? {};
      if (question.type === "predicate" && number(given.noul) !== undefined) return { type: "predicate", name, probability: given.noul };
      if (question.type === "choice" && question.values.some(value => String(value) === given.choice)) return defined({
        type: "choice", name, choice: question.values.find(value => String(value) === given.choice),
        probabilities: question.values.flatMap(value => number(chances[String(value)]) === undefined ? [] : [{ value, probability: chances[String(value)] }]),
        confidence: number(given.confidence) });
      if (question.type === "score" && number(given.score) !== undefined) return defined({
        type: "score", name, score: given.score,
        probabilities: question.labels.flatMap((label, value) => number(chances[value]) === undefined ? [] : [{ value, label, probability: chances[value] }]),
        confidence: number(given.confidence) });
      throw new UnreadableAnswerError();
    }),
    usage: defined({ input_tokens: input, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0, ...record(usage?.input_tokens_details) },
      output_tokens: output, output_tokens_details: { reasoning_tokens: 0, ...record(usage?.output_tokens_details) }, total_tokens: input + output,
      cost: number(usage?.cost) }),
  });
}

// ── Named → listed ───────────────────────────────────────────

/** What OpenAI takes as one JSON part. */
const MAX_JSON_PART = 256 * 1024;
const text = (value: string) => ({ type: "input_text", text: value });

function jsonPart(value: unknown): Fields {
  const written = JSON.stringify(value);
  const fits = (record(value) || (Array.isArray(value) && value.length && value.every(item => record(item)))) && Buffer.byteLength(written) <= MAX_JSON_PART;
  return fits ? { type: "input_json", data: value } : text(written);
}

/** A state or an instruction as parts: a picture stands where its placeholder was, or after the structure that names it. */
function valueParts(value: unknown, assets: ReadonlyMap<string, string>): Fields[] {
  if (typeof value !== "string") {
    const written = JSON.stringify(value);
    return [jsonPart(value), ...[...assets].filter(([name]) => written.includes(JSON.stringify(name).slice(1, -1)))
      .flatMap(([name, address]) => [text(`${name}:`), { type: "input_image", image_url: address }])];
  }
  let parts: Fields[] = [text(value)];
  for (const [name, address] of assets) parts = parts.flatMap(part => {
    if (part.type !== "input_text" || !(part.text as string).includes(name)) return [part];
    return (part.text as string).split(name).flatMap((piece, index) => [...(index ? [{ type: "input_image", image_url: address }] : []), ...(piece.trim() ? [text(piece)] : [])]);
  });
  return parts;
}

const oneText = (parts: Fields[]) => parts.length === 1 && parts[0]!.type === "input_text" ? parts[0]!.text as string : undefined;
const words = (value: unknown) => typeof value === "string" ? value : JSON.stringify(value);

function assetAddresses(given: unknown): Map<string, string> {
  const addresses = new Map<string, string>();
  for (const [name, value] of Object.entries(record(given) ?? {})) {
    const { type = "image", format, data_base64: data } = record(value) ?? {};
    if (!name || typeof data !== "string" || typeof format !== "string") throw new DecisionRequestError(`The asset "${name}" needs a format and data_base64`);
    if (type !== "image" || !/^(?:png|jpe?g|webp)$/i.test(format)) throw new DecisionRequestError(`The asset "${name}" is no picture; this provider takes only pictures`);
    addresses.set(name, `data:image/${format.toLowerCase() === "jpg" ? "jpeg" : format.toLowerCase()};base64,${data}`);
  }
  // A name inside another one must not take its place.
  return new Map([...addresses].sort(([one], [other]) => other.length - one.length));
}

type Named = { key: string; type: "noul" | "choice" | "score"; levels: unknown[] };

function namedToListed(body: Fields): { questions: Named[]; fields: Fields } {
  onlyKnown(body, ["state", "assets"]);
  const assets = assetAddresses(body.assets);
  const named: Named[] = [];
  const questions = Object.entries(body.questions as Fields).map(([key, entry]) => {
    const { type, instructions, instr, criteria } = record(entry) ?? {};
    const asked = instructions ?? instr;
    if (!["noul", "predicate", "choice", "score"].includes(type as string))
      throw new DecisionRequestError(`Question "${key}" is of type ${String(type)}, which this provider does not have; it takes noul, choice and score`);
    const described = JSON.stringify(criteria ?? null);
    for (const name of assets.keys()) if (described.includes(name)) throw new DecisionRequestError(`Question "${key}" has a picture in its criteria; this provider takes pictures only in the state and the instructions`);
    const told = (fallback: string, more?: string) => {
      const parts = [...(missing(asked) ? more ? [] : [text(fallback)] : valueParts(asked, assets)), ...(more ? [text(more)] : [])];
      return parts.every(part => part.type === "input_text") ? parts.map(part => part.text).join("\n") : oneText(parts) ?? parts;
    };
    if (type === "choice") {
      const options = record(criteria);
      if (!options) throw new DecisionRequestError(`Question "${key}" needs criteria: its options by name`);
      named.push({ key, type, levels: [] });
      return { type, name: key, instructions: told("Which option fits best?"),
        choices: Object.entries(options).map(([value, description]) => ({ value, ...(missing(description) ? {} : { description: words(description) }) })) };
    }
    if (type === "score") {
      if (!Array.isArray(criteria) || !criteria.length) throw new DecisionRequestError(`Question "${key}" needs criteria: its levels in order`);
      named.push({ key, type, levels: criteria });
      return { type, name: key, instructions: told("Which level fits best?"), levels: criteria.map(level => ({ label: words(level) })) };
    }
    const sides = record(criteria);
    const meaning = [["true", "Yes means"], ["false", "No means"]].flatMap(([side, means]) => missing(sides?.[side!]) ? [] : [`${means}: ${words(sides![side!])}`]).join("\n");
    if (missing(asked) && !meaning) throw new DecisionRequestError(`Question "${key}" needs instructions`);
    named.push({ key, type: "noul", levels: [] });
    return { type: "predicate", name: key, instructions: told("", meaning || undefined) };
  });
  const parts = valueParts(body.state, assets);
  return { questions: named, fields: { input: oneText(parts) ?? [{ role: "user", content: parts }], questions } };
}

function listedAnswerAsNamed(answer: unknown, questions: readonly Named[]): unknown {
  const body = record(answer);
  if (!body || !Array.isArray(body.answers)) throw new UnreadableAnswerError();
  const given = body.answers.map(entry => record(entry));
  const usage = record(body.usage);
  return defined({
    model: body.model,
    answers: Object.fromEntries(questions.map(({ key, type, levels }, index) => {
      const said = given.find(entry => entry?.name === key) ?? given[index];
      const chances = Array.isArray(said?.probabilities) ? said.probabilities.map(entry => record(entry) ?? {}) : [];
      const probabilities = Object.fromEntries(chances.map(({ value, probability }) => [String(value), probability]));
      const confidence = number(said?.confidence);
      if (said?.type === "refusal") return [key, { type: "refusal" }];
      if (type === "noul" && number(said?.probability) !== undefined) return [key, { type, noul: said!.probability }];
      if (type === "choice" && !missing(said?.choice)) return [key, defined({ type, choice: String(said!.choice), confidence, probabilities })];
      if (type === "score" && number(said?.score) !== undefined) return [key, defined({ type, score: said!.score, confidence,
        legend: Object.fromEntries(levels.map((level, value) => [String(value), level])), probabilities })];
      throw new UnreadableAnswerError();
    })),
    usage: defined({ input_tokens: count(usage?.input_tokens), output_tokens: count(usage?.output_tokens), cost: number(usage?.cost) }),
  });
}

// ── What each provider is sent ───────────────────────────────

/** The forms each provider reads. A server that speaks for itself (LocalAI) has a route for each. */
const FORMS: Record<Vendor, readonly DecisionForm[]> = {
  openai: ["listed"], openrouter: ["named"], typesafe: ["named"], xai: ["listed", "named"], server: ["listed", "named"],
};

/** TypeSafe's one word for a yes-or-no question; OpenRouter has two. */
function asNoul(questions: unknown): Fields {
  return Object.fromEntries(Object.entries(record(questions) ?? {}).map(([key, question]) =>
    [key, record(question)?.type === "predicate" ? { ...record(question), type: "noul" } : question]));
}

/** `body` as this provider reads it, and how its answer becomes the caller's form again. */
export function decisionRequest(body: Fields, vendor: Vendor): DecisionRequest {
  const form = decisionForm(body);
  const same = FORMS[vendor].includes(form);
  const upstream = same ? form : FORMS[vendor][0]!;
  let sent = body;
  let project: DecisionRequest["project"];
  if (!same && form === "listed") {
    const { questions, fields } = listedToNamed(body);
    // OpenRouter's word for the person behind a request; TypeSafe has none.
    sent = { model: body.model, ...fields, ...(vendor === "openrouter" && typeof body.safety_identifier === "string" ? { user: body.safety_identifier } : {}) };
    project = answer => namedAnswerAsListed(answer, questions);
  } else if (!same) {
    const { questions, fields } = namedToListed(body);
    sent = { model: body.model, ...fields, ...(typeof body.user === "string" ? { safety_identifier: body.user } : {}) };
    project = answer => listedAnswerAsNamed(answer, questions);
  }
  if (upstream === "named" && vendor !== "openrouter") sent = { ...sent, questions: asNoul(sent.questions) };
  // TypeSafe reads pictures only from a caller that says so.
  const pictures = vendor === "typesafe" && (record(sent.assets) || Object.values(record(sent.questions) ?? {}).some(question => record(question)?.type === "box"));
  return { path: upstream === "named" && vendor !== "openrouter" ? "/systemone" : "/decisions", body: sent,
    ...(pictures ? { headers: { "TypeSafe-Danger-Zone-Images": "true" } } : {}), ...(project ? { project } : {}) };
}
