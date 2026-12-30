import { expect, test } from "bun:test";
import { decisionForm, decisionRequest } from "./decision-requests";
import { rerankAnswer, rerankRequest } from "./rerank-requests";

const png = "data:image/png;base64,iVBORw0KGgo=";
const listed = {
  model: "Judge", input: "I was charged twice.", safety_identifier: "alice", prompt_cache_key: "k",
  questions: [
    { type: "predicate", name: "billing", instructions: "Is this about billing?" },
    { type: "choice", instructions: "Which team?", choices: [{ value: "sales", description: "New orders" }, { value: true }] },
    { type: "score", name: "urgency", instructions: [{ type: "input_text", text: "How" }, { type: "input_text", text: "urgent?" }], levels: [{ label: "Low" }, { label: "High", description: "Today" }] },
  ],
};
const named = {
  model: "Judge", state: "I was charged twice.", user: "alice",
  questions: {
    billing: { type: "noul", instructions: "Is this about billing?", criteria: { true: "Names a charge", false: null } },
    team: { type: "choice", instructions: "Which team?", criteria: { sales: "New orders", help: null } },
    urgency: { type: "score", criteria: ["Low", { name: "High", when: "today" }] },
  },
};

test("a body says which form it is", () => {
  expect([decisionForm(listed), decisionForm(named)]).toEqual(["listed", "named"]);
  for (const [body, message] of [[{ input: "x" }, "Questions are required"], [{ questions: [], input: "x" }, "At least one"], [{ questions: {}, state: "x" }, "At least one"],
    [{ questions: [{}] }, "An input"], [{ questions: { a: {} } }, "A state"]] as const) expect(() => decisionForm(body)).toThrow(message);
});

test("a provider that reads the caller's form gets it as it is", () => {
  expect(decisionRequest(listed, "openai")).toEqual({ path: "/decisions", body: listed });
  expect(decisionRequest(listed, "server")).toEqual({ path: "/decisions", body: listed });
  expect(decisionRequest(named, "openrouter")).toEqual({ path: "/decisions", body: named });
  expect(decisionRequest(named, "server")).toEqual({ path: "/systemone", body: named });
  // Whatever only that provider has goes on too.
  const more = { ...named, questions: { price: { type: "extract_number", instructions: "The price" }, where: { type: "box", instructions: "The cat" } } };
  expect(decisionRequest(more, "openrouter").body).toEqual(more);
  expect(decisionRequest(more, "typesafe")).toMatchObject({ path: "/systemone", body: more, headers: { "TypeSafe-Danger-Zone-Images": "true" } });
  // OpenRouter's second word for a yes-or-no question.
  expect(decisionRequest({ state: "x", questions: { a: { type: "predicate", instructions: "?" } } }, "typesafe").body.questions).toEqual({ a: { type: "noul", instructions: "?" } });
});

test("a listed request is answered by a provider of the named form", () => {
  const { path, body, project } = decisionRequest(listed, "typesafe");
  expect(path).toBe("/systemone");
  expect(body).toEqual({ model: "Judge", state: "I was charged twice.", questions: {
    q1: { type: "noul", instructions: "Is this about billing?" },
    q2: { type: "choice", instructions: "Which team?", criteria: { sales: "New orders", true: null } },
    q3: { type: "score", instructions: "How\nurgent?", criteria: ["Low", "High: Today"] },
  } });
  expect(decisionRequest(listed, "openrouter")).toMatchObject({ path: "/decisions", body: { user: "alice" } });
  const answer = { model: "jev-1", usage: { input_tokens: 12, output_tokens: 3, cost: 0.001 }, answers: {
    q1: { type: "noul", noul: 0.98 }, q2: { type: "choice", choice: "true", confidence: 0.7, probabilities: { sales: 0.2, true: 0.8 } },
    q3: { type: "score", score: 0.9, confidence: 0.6, legend: { 0: "Low", 1: "High: Today" }, probabilities: { 0: 0.1, 1: 0.9 } } } };
  expect(project!(answer)).toEqual({ model: "jev-1", answers: [
    { type: "predicate", name: "billing", probability: 0.98 },
    { type: "choice", name: null, choice: true, confidence: 0.7, probabilities: [{ value: "sales", probability: 0.2 }, { value: true, probability: 0.8 }] },
    { type: "score", name: "urgency", score: 0.9, confidence: 0.6, probabilities: [{ value: 0, label: "Low", probability: 0.1 }, { value: 1, label: "High", probability: 0.9 }] },
  ], usage: { input_tokens: 12, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 }, output_tokens: 3, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 15, cost: 0.001 } });
  expect((project!({ ...answer, answers: { ...answer.answers, q1: { type: "refusal" } } }) as any).answers[0]).toEqual({ type: "refusal", name: "billing" });
  expect(() => project!({ ...answer, answers: {} })).toThrow("could not be read");
  expect(() => project!("no")).toThrow("could not be read");
});

test("a named request is answered by a provider of the listed form", () => {
  const { path, body, project } = decisionRequest(named, "openai");
  expect(path).toBe("/decisions");
  expect(body).toEqual({ model: "Judge", input: "I was charged twice.", safety_identifier: "alice", questions: [
    { type: "predicate", name: "billing", instructions: "Is this about billing?\nYes means: Names a charge" },
    { type: "choice", name: "team", instructions: "Which team?", choices: [{ value: "sales", description: "New orders" }, { value: "help" }] },
    { type: "score", name: "urgency", instructions: "Which level fits best?", levels: [{ label: "Low" }, { label: '{"name":"High","when":"today"}' }] },
  ] });
  expect(project!({ model: "luna", usage: { input_tokens: 42, output_tokens: 0, total_tokens: 42 }, answers: [
    { type: "predicate", name: "billing", probability: 0.95 },
    { type: "choice", name: "team", choice: "help", confidence: 0.5, probabilities: [{ value: "sales", probability: 0.3 }, { value: "help", probability: 0.7 }] },
    { type: "refusal", name: "urgency" }] })).toEqual({ model: "luna", usage: { input_tokens: 42, output_tokens: 0 }, answers: {
    billing: { type: "noul", noul: 0.95 }, team: { type: "choice", choice: "help", confidence: 0.5, probabilities: { sales: 0.3, help: 0.7 } }, urgency: { type: "refusal" } } });
  const score = decisionRequest({ state: "x", questions: { urgency: named.questions.urgency } }, "openai");
  expect((score.project!({ answers: [{ type: "score", name: "urgency", score: 0.4, confidence: 0.2, probabilities: [{ value: 0, label: "Low", probability: 0.6 }, { value: 1, label: "High", probability: 0.4 }] }] }) as any).answers.urgency)
    .toEqual({ type: "score", score: 0.4, confidence: 0.2, legend: { 0: "Low", 1: { name: "High", when: "today" } }, probabilities: { 0: 0.6, 1: 0.4 } });
});

test("pictures and structure keep their place both ways", () => {
  const withPicture = decisionRequest({ input: [
    { role: "developer", content: "Judge the photo." },
    { type: "message", role: "user", content: [{ type: "input_text", text: "The product" }, { type: "input_image", image_url: png }, { type: "input_json", data: { order: 7 } }] },
  ], questions: [{ type: "predicate", instructions: "Damaged?" }] }, "typesafe");
  const [placeholder, asset] = Object.entries(withPicture.body.assets as object)[0]!;
  expect(asset).toEqual({ type: "image", format: "png", data_base64: "iVBORw0KGgo=" });
  expect(withPicture.body.state).toEqual([{ role: "developer", content: "Judge the photo." }, { role: "user", content: ["The product", placeholder, { order: 7 }] }]);
  expect(withPicture.headers).toEqual({ "TypeSafe-Danger-Zone-Images": "true" });

  const assets = { cat: { type: "image", format: "jpg", data_base64: "QUJD" }, "cat-2": { format: "png", data_base64: "REVG" } };
  const image = (type: string, data: string) => ({ type: "input_image", image_url: `data:image/${type};base64,${data}` });
  const back = (state: unknown, instructions: unknown = "?") => decisionRequest({ state, assets, questions: { a: { type: "noul", instructions } } }, "openai").body as any;
  expect(back("First cat-2 then cat").input[0].content).toEqual([{ type: "input_text", text: "First " }, image("png", "REVG"), { type: "input_text", text: " then " }, image("jpeg", "QUJD")]);
  expect(back({ photo: "cat" }).input[0].content).toEqual([{ type: "input_json", data: { photo: "cat" } }, { type: "input_text", text: "cat:" }, image("jpeg", "QUJD")]);
  expect(back("x", "Is it cat").questions[0].instructions).toEqual([{ type: "input_text", text: "Is it " }, image("jpeg", "QUJD")]);
  expect(back(["a", 1]).input).toBe('["a",1]');
});

test("what a provider has no word for is refused by name", () => {
  const list = (extra: object, question: object = {}) => () => decisionRequest({ input: "x", questions: [{ type: "predicate", name: "a", instructions: "?", ...question }], ...extra }, "typesafe");
  expect(list({ input: [{ type: "function_call", name: "f", arguments: "{}", call_id: "1" }] })).toThrow("function_call");
  expect(list({ input: [{ role: "user", content: [{ type: "input_image", image_url: "https://example.test/a.png" }] }] })).toThrow("not its address");
  expect(list({ input: [{ role: "user", content: [{ type: "input_audio" }] }] })).toThrow("input_audio");
  expect(list({ reasoning: { effort: "low" } })).toThrow("does not take reasoning");
  expect(list({ metadata: { a: "b" }, prompt_cache_key: "k", reasoning: null })).not.toThrow();
  expect(list({}, { type: "essay" })).toThrow('Question "a" is of type essay');
  expect(list({}, { type: "choice", choices: [{ value: "true" }, { value: true }] })).toThrow("true twice");
  expect(list({}, { type: "score", levels: [] })).toThrow("needs levels");
  const names = (question: object, extra: object = {}) => () => decisionRequest({ state: "x", questions: { a: question }, ...extra }, "openai");
  for (const type of ["box", "extract_text", "multi_choice"]) expect(names({ type, instructions: "?" })).toThrow(`Question "a" is of type ${type}`);
  expect(names({ type: "noul" })).toThrow("needs instructions");
  expect(names({ type: "choice", instructions: "?" })).toThrow("needs criteria");
  expect(names({ type: "noul", instructions: "?" }, { explain: true })).toThrow("does not take explain");
  const pdf = { doc: { type: "document", format: "pdf", data_base64: "QUJD" } };
  expect(names({ type: "noul", instructions: "?" }, { assets: pdf })).toThrow("no picture");
  const cat = { cat: { type: "image", format: "png", data_base64: "QUJD" } };
  expect(names({ type: "score", instructions: "?", criteria: ["cat", "dog"] }, { assets: cat })).toThrow("picture in its criteria");
});

test("re-ranking takes texts and gives places, best first", () => {
  const body = { model: "m", query: "cats", documents: ["a", { text: "b" }, "c"], top_n: 2, return_documents: false };
  const sent = rerankRequest(body, "server");
  expect(sent).toEqual({ ...body, documents: ["a", "b", "c"] });
  expect(rerankRequest(body, "openrouter").documents).toEqual(body.documents);
  const results = [{ index: 0, relevance_score: 0.1 }, { index: 2, relevance_score: 0.9, document: { text: "c" } }, { index: 1, relevance_score: 0.5 }];
  const wanted = { results: [results[1], results[2]] };
  expect(rerankAnswer({ model: "m", results }, sent)).toEqual({ model: "m", ...wanted });
  // Servers that name it otherwise.
  expect(rerankAnswer({ data: results.map(({ relevance_score: score, ...rest }) => ({ ...rest, score })) }, sent)).toEqual(wanted);
  expect(() => rerankAnswer({ results: [{ index: 3, relevance_score: 1 }] }, sent)).toThrow("could not be read");
  expect(() => rerankAnswer({}, sent)).toThrow("could not be read");
  for (const wrong of [{ query: "" }, { documents: [] }, { documents: [5] }, { top_n: 0 }, { top_n: 1.5 }]) expect(() => rerankRequest({ ...body, ...wrong }, "server")).toThrow();
});
