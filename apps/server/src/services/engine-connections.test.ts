import { describe, expect, test } from "bun:test";
import { connectionUsable, customEndpoint, ENGINE_PROVIDERS_BEFORE_OFFER_LIST, offered } from "@pointer/contracts/offered-providers";
import { offeredList } from "../routes/connections";
import type { EngineProcess } from "@pointer/engine";
import { connectionRefusal, MediaDefaultError, offeredPresets, offeredRow, offeredSignIns, releaseDefault, type EngineOffer, type EnginePreset } from "./engine-connections";

const presets: EnginePreset[] = [
  { id: "custom", auth: "key" },
  { id: "openai-apikey", auth: "key" },
  { id: "ollama", auth: "local" },
  { id: "xai", auth: "oauth", oauthProvider: "xai-grok", provider: { adapter: "openai-responses", authMode: "oauth" } },
  { id: "orcarouter-oauth", auth: "oauth", oauthProvider: "orcarouter-oauth" },
  { id: "anthropic", auth: "oauth", oauthProvider: "anthropic" },
  { id: "zai", auth: "key" },
  { id: "made-up-future-provider", auth: "key" },
  { id: "qwen-cloud", auth: "key", baseUrl: "https://token-plan.maas.qwencloudapi.com/compatible-mode/v1", note: "Pick token plan, pay as you go, or a custom compatible-mode base URL",
    baseUrlChoices: [{ id: "token-plan", label: "Token plan", baseUrl: "https://token-plan.maas.qwencloudapi.com/compatible-mode/v1" },
      { id: "payg", label: "Pay as you go", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1" }, { id: "custom", label: "Custom" }] },
];
const offer: EngineOffer = {
  presets, signIns: ["anthropic", "orcarouter-oauth", "xai-grok", "github-copilot"],
  known: new Set(["qwen-cloud", "openai", "openai-apikey", "ollama", "xai", "xai-grok", "orcarouter-oauth", "anthropic", "zai", "made-up-future-provider", "github-copilot", "omlx"]),
};
const query = (value = "") => new URLSearchParams(value);

describe("the offered provider list", () => {
  test("an engine provider that is not listed is not offered, whatever the engine says", () => {
    expect(offered("made-up-future-provider")).toBe(false);
    expect(offered("openai")).toBe(false);
    expect(offered("anthropic", "sign-in")).toBe(false);
    expect(offered("xai", "key")).toBe(true);
    expect(offered("xai", "sign-in")).toBe(false);
    expect(offered("orcarouter-oauth", "sign-in")).toBe(true);
  });
  test("a Custom endpoint is any name that is not an engine provider's", () => {
    expect(customEndpoint("custom-lab", offer.known)).toBe(true);
    expect(customEndpoint("zai", offer.known)).toBe(false);
    expect(customEndpoint("custom", offer.known)).toBe(false);
    expect(customEndpoint("meta-muse", offer.known)).toBe(false);
  });
  test("a name the engine learned after the offered list began, and that Pointer does not offer, stays a Custom endpoint", () => {
    // An owner's "omlx" endpoint, saved before the engine added an oMLX preset, is neither hidden nor removed.
    expect(customEndpoint("omlx", offer.known)).toBe(true);
    expect(offeredRow({ name: "omlx", authMode: "key" }, offer)).toBe(true);
    expect(offeredList("/api/providers", [{ name: "omlx" }, { name: "zai" }], offer)).toEqual([{ name: "omlx" }]);
    expect(connectionRefusal("PATCH", "/api/providers", query("name=omlx"), { disabled: true }, offer)).toBeUndefined();
    expect(connectionRefusal("POST", "/api/providers/keys", query("name=omlx"), { apiKey: "fixture" }, offer)).toBeUndefined();
    // A new one by that name is not added: the engine would fill it from its own (unreviewed) entry.
    expect(connectionRefusal("POST", "/api/providers", query(), { name: "omlx", provider: { baseUrl: "http://mac.example.test:8000/v1" } }, offer)).toBeString();
    expect(connectionRefusal("POST", "/api/providers", query(), { name: "made-up-future-provider", provider: { adapter: "openai-chat", baseUrl: "https://api.example.test/v1" } }, offer)).toBeString();
    // Names the engine knew before the list began keep their rule: offered or removed.
    expect(customEndpoint("zai", offer.known)).toBe(false);
    expect(customEndpoint("openai", offer.known)).toBe(false);
    expect(customEndpoint("groq", new Set(["groq"]))).toBe(false);
  });
  test("the names of before the list began leave out Custom", () => {
    expect(ENGINE_PROVIDERS_BEFORE_OFFER_LIST.has("custom")).toBe(false);
    expect(ENGINE_PROVIDERS_BEFORE_OFFER_LIST.has("zai")).toBe(true);
  });
  test("a connection speaks a Custom endpoint's APIs or its offered provider's own, never a subscription or agent adapter", () => {
    const withGoogle: EngineOffer = { ...offer, presets: [...presets, { id: "google", auth: "key", adapter: "google" }], known: new Set([...offer.known, "google"]) };
    const add = (name: string, adapter?: string) => connectionRefusal("POST", "/api/providers", query(),
      { name, provider: { apiKey: "fixture", baseUrl: "http://lab.example.test/v1", ...(adapter === undefined ? {} : { adapter }) } }, withGoogle);
    const change = (name: string, adapter: string) => connectionRefusal("PATCH", "/api/providers", query(`name=${name}`), { adapter }, withGoogle);
    for (const adapter of [undefined, "openai-chat", "openai-responses", "anthropic"]) {
      expect(add("custom-lab", adapter)).toBeUndefined();
      expect(add("groq", adapter)).toBeUndefined();
    }
    for (const adapter of ["cursor", "cursor-acp", "vibe-acp", "claude-cli", "kiro", " Cursor ", "google", ""]) {
      expect(add("custom-lab", adapter)).toBeString();
      expect(add("other-lab", adapter)).toBeString();
      expect(add("groq", adapter)).toBeString();
      expect(change("custom-lab", adapter)).toBeString();
    }
    // Gemini's API key speaks Google's API, its own preset's adapter, and nothing else of the kind.
    expect(add("google", "google")).toBeUndefined();
    expect(change("google", "google")).toBeUndefined();
    expect(add("google", "agy-acp")).toBeString();
    expect(change("custom-lab", "openai-responses")).toBeUndefined();
    expect(connectionRefusal("PATCH", "/api/providers", query("name=custom-lab"), { disabled: true }, withGoogle)).toBeUndefined();
  });
  test("presets: offered ones and Custom, xAI as a key provider, no unlisted ones", () => {
    const shown = offeredPresets(presets);
    expect(shown.map(row => row.id)).toEqual(["custom", "openai-apikey", "ollama", "xai", "orcarouter-oauth", "qwen-cloud"]);
    const xai = shown.find(row => row.id === "xai")!;
    expect(xai.auth).toBe("key");
    expect(xai.oauthProvider).toBeUndefined();
    expect(xai.provider).toEqual({ adapter: "openai-responses", authMode: "key" });
  });
  test("sign-ins: only the ones on the list", () => {
    expect(offeredSignIns(offer.signIns)).toEqual(["orcarouter-oauth"]);
  });
  test("provider rows: the ChatGPT row and unlisted ones are hidden, Custom endpoints stay", () => {
    expect(offeredRow({ name: "openai", authMode: "forward" }, offer)).toBe(false);
    expect(offeredRow({ name: "zai", authMode: "key" }, offer)).toBe(false);
    expect(offeredRow({ name: "custom-lab" }, offer)).toBe(true);
    expect(offeredRow({ name: "openai-apikey", authMode: "key" }, offer)).toBe(true);
    expect(offeredRow({ name: "xai", authMode: "key" }, offer)).toBe(true);
    expect(offeredRow({ name: "xai" }, offer)).toBe(true);
    expect(offeredRow({ name: "xai", authMode: "oauth" }, offer)).toBe(false);
  });
  test("engine lists are narrowed the same way", () => {
    expect(offeredList("/api/providers", [{ name: "openai" }, { name: "openai-apikey", authMode: "key" }, { name: "custom-lab" }, { name: "zai" }], offer))
      .toEqual([{ name: "openai-apikey", authMode: "key" }, { name: "custom-lab" }]);
    expect(offeredList("/api/oauth/providers", { providers: offer.signIns }, offer)).toEqual({ providers: ["orcarouter-oauth"] });
    expect(offeredList("/api/key-providers", { providers: [{ id: "zai" }, { id: "groq" }] }, offer)).toEqual({ providers: [{ id: "groq" }] });
    const models = [{ provider: "openai", id: "a" }, { provider: "openai-apikey", id: "b" }, { provider: "custom-lab", id: "c" }, { provider: "groq", id: "d" }];
    // Models only of usable connections: a provider's models appear once it is set up.
    expect(offeredList("/api/models", models, offer, new Set(["openai", "openai-apikey", "custom-lab"])))
      .toEqual([{ provider: "openai-apikey", id: "b" }, { provider: "custom-lab", id: "c" }]);
    expect(offeredList("/api/models", models, offer)).toEqual([]);
  });
});

describe("a provider offered only at some addresses", () => {
  const TOKEN_PLAN = "https://token-plan.maas.qwencloudapi.com/compatible-mode/v1";
  const PAY_AS_YOU_GO = "https://dashscope.aliyuncs.com/compatible-mode/v1";
  test("Qwen Cloud's preset loses its token plan and defaults to pay as you go", () => {
    const qwen = offeredPresets(presets).find(row => row.id === "qwen-cloud")!;
    expect(qwen.baseUrl).toBe(PAY_AS_YOU_GO);
    expect((qwen.baseUrlChoices as { id: string }[]).map(choice => choice.id)).toEqual(["payg", "custom"]);
    expect(qwen.note).toBeUndefined();
  });
  test("adding it at the token plan is refused (the engine refuses one without an address itself)", () => {
    expect(connectionRefusal("POST", "/api/providers", query(), { name: "qwen-cloud", provider: { apiKey: "fixture", baseUrl: " https://Token-Plan.maas.qwencloudapi.com./compatible-mode/v1" } }, offer)).toBeString();
    expect(connectionRefusal("POST", "/api/providers", query(), { name: "qwen-cloud", provider: { apiKey: "fixture", baseUrl: TOKEN_PLAN } }, offer)).toBeString();
    expect(connectionRefusal("POST", "/api/providers", query(), { name: "qwen-cloud", provider: { apiKey: "fixture", baseUrl: PAY_AS_YOU_GO } }, offer)).toBeUndefined();
    expect(connectionRefusal("PATCH", "/api/providers", query("name=qwen-cloud"), { baseUrl: TOKEN_PLAN }, offer)).toBeString();
    expect(connectionRefusal("PATCH", "/api/providers", query("name=qwen-cloud"), { baseUrl: PAY_AS_YOU_GO }, offer)).toBeUndefined();
  });
  test("a saved token-plan connection is not offered and not usable; pay as you go is", () => {
    expect(offeredRow({ name: "qwen-cloud", baseUrl: TOKEN_PLAN }, offer)).toBe(false);
    expect(offeredRow({ name: "qwen-cloud", baseUrl: PAY_AS_YOU_GO }, offer)).toBe(true);
    expect(connectionUsable({ name: "qwen-cloud", hasApiKey: true, baseUrl: TOKEN_PLAN })).toBe(false);
    expect(connectionUsable({ name: "qwen-cloud", hasApiKey: true, baseUrl: PAY_AS_YOU_GO })).toBe(true);
  });
});

describe("refusals", () => {
  test("adding, signing in to or changing an unoffered provider is refused; reading and deleting are not", () => {
    expect(connectionRefusal("POST", "/api/oauth/login", query(), { provider: "anthropic" }, offer)).toBeString();
    expect(connectionRefusal("POST", "/api/oauth/login", query(), { provider: "orcarouter-oauth" }, offer)).toBeUndefined();
    expect(connectionRefusal("POST", "/api/oauth/login/code", query(), { provider: "xai-grok" }, offer)).toBeString();
    expect(connectionRefusal("POST", "/api/providers", query(), { name: "zai", provider: { apiKey: "fixture" } }, offer)).toBeString();
    expect(connectionRefusal("POST", "/api/providers", query(), { name: "groq", provider: { apiKey: "fixture" } }, offer)).toBeUndefined();
    expect(connectionRefusal("POST", "/api/providers", query(), { name: "custom-lab", provider: { baseUrl: "http://lab.example.test/v1" } }, offer)).toBeUndefined();
    expect(connectionRefusal("POST", "/api/providers", query(), { name: "xai", provider: { apiKey: "fixture" } }, offer)).toBeUndefined();
    expect(connectionRefusal("POST", "/api/providers", query(), { name: "xai", provider: { authMode: "oauth" } }, offer)).toBeString();
    expect(connectionRefusal("PATCH", "/api/providers", query("name=openai"), { disabled: false }, offer)).toBeString();
    expect(connectionRefusal("POST", "/api/providers/keys", query("name=zai"), { apiKey: "fixture" }, offer)).toBeString();
    expect(connectionRefusal("PATCH", "/api/providers", query("name=custom-lab"), { disabled: true }, offer)).toBeUndefined();
    expect(connectionRefusal("GET", "/api/oauth/accounts", query("provider=anthropic"), undefined, offer)).toBeUndefined();
    expect(connectionRefusal("DELETE", "/api/providers", query("name=zai"), undefined, offer)).toBeUndefined();
  });
  test("names are read as the engine reads them: trimmed, a sign-in provider in lower case", () => {
    expect(connectionRefusal("PATCH", "/api/providers", query("name=openai%20"), { disabled: false }, offer)).toBeString();
    expect(connectionRefusal("PUT", "/api/oauth/accounts/active", query(), { provider: " ANTHROPIC", id: "x" }, offer)).toBeString();
    expect(connectionRefusal("POST", "/api/oauth/login", query(), { provider: " Anthropic " }, offer)).toBeString();
  });
  test("signing out and cancelling are never refused; deleting the built-in ChatGPT row is", () => {
    expect(connectionRefusal("POST", "/api/oauth/logout", query(), { provider: "anthropic" }, offer)).toBeUndefined();
    expect(connectionRefusal("POST", "/api/oauth/login/cancel", query(), { provider: "anthropic" }, offer)).toBeUndefined();
    expect(connectionRefusal("DELETE", "/api/providers", query("name=openai"), undefined, offer)).toBeString();
    expect(connectionRefusal("DELETE", "/api/providers", query("name=%20openai"), undefined, offer)).toBeString();
    expect(connectionRefusal("DELETE", "/api/providers", query("name=openai-apikey"), undefined, offer)).toBeUndefined();
  });
});

describe("whether a connection is usable", () => {
  test("a key provider once it has a key, a local server without one, a sign-in once an account is usable", () => {
    expect(connectionUsable({ name: "groq" })).toBe(false);
    expect(connectionUsable({ name: "groq", hasApiKey: true })).toBe(true);
    expect(connectionUsable({ name: "groq", hasApiKey: true, disabled: true })).toBe(false);
    expect(connectionUsable({ name: "ollama", preset: { auth: "local" } })).toBe(true);
    expect(connectionUsable({ name: "zai", hasApiKey: true })).toBe(false);
    expect(connectionUsable({ name: "custom-lab", hasApiKey: true, custom: true })).toBe(true);
    // A Custom endpoint needs no key: a server on the home network often wants none.
    expect(connectionUsable({ name: "custom-lab", custom: true })).toBe(true);
    expect(connectionUsable({ name: "custom-lab", custom: true, disabled: true })).toBe(false);
    expect(connectionUsable({ name: "orcarouter-oauth", authMode: "oauth", accounts: [] })).toBe(false);
    expect(connectionUsable({ name: "orcarouter-oauth", authMode: "oauth", accounts: [{ needsReauth: true }] })).toBe(false);
    expect(connectionUsable({ name: "orcarouter-oauth", authMode: "oauth", accounts: [{ paused: false }] })).toBe(true);
    expect(connectionUsable({ name: "anthropic", authMode: "oauth", accounts: [{}] })).toBe(false);
    expect(connectionUsable({ name: "openai", authMode: "forward", accounts: [{ hasCredential: true }] })).toBe(false);
  });
});

describe("moving the default before a connection goes or is paused", () => {
  /** A stub engine whose default provider is `current` (undefined: it cannot say). */
  const engine = (current: string | undefined, answer: (call: string) => number = () => 200) => {
    const calls: string[] = [];
    return { calls, engine: {
      defaultProvider: async () => current,
      management: async (path: string, init: RequestInit = {}) => {
        const call = `${init.method ?? "GET"} ${path} ${init.body ?? ""}`;
        calls.push(call);
        return new Response("{}", { status: answer(call) });
      },
    } as unknown as EngineProcess };
  };
  test("another enabled connection takes the default; ChatGPT stays off", async () => {
    const { calls, engine: stub } = engine("openai-apikey");
    await releaseDefault(stub, "openai-apikey", [{ name: "openai", disabled: true }, { name: "openai-apikey" }, { name: "zai", disabled: true }, { name: "home lab" }]);
    expect(calls).toEqual(['PATCH /api/providers?name=home%20lab {"setDefault":true}']);
  });
  test("with the key the last connection, ChatGPT comes back on; when the engine refuses twice the owner is told why", async () => {
    const { calls, engine: stub } = engine("openai-apikey", call => call.includes("disabled") ? 400 : 200);
    const refused = await releaseDefault(stub, "openai-apikey", [{ name: "openai", disabled: true }, { name: "openai-apikey" }]).catch(error => error);
    expect(refused).toBeInstanceOf(MediaDefaultError);
    expect(calls).toEqual(Array(2).fill('PATCH /api/providers?name=openai {"disabled":false}'));
  });
  test("pausing the default while the key is there: the key takes it", async () => {
    const { calls, engine: stub } = engine("ollama");
    await releaseDefault(stub, "ollama", [{ name: "openai", disabled: true }, { name: "ollama" }, { name: "openai-apikey" }]);
    expect(calls).toEqual(['PATCH /api/providers?name=openai-apikey {"setDefault":true}']);
  });
  test("pausing the last remaining provider after the key went: ChatGPT's row comes back as the default", async () => {
    const { calls, engine: stub } = engine("ollama");
    await releaseDefault(stub, "ollama", [{ name: "openai", disabled: true }, { name: "openai-apikey", disabled: true }, { name: "ollama" }]);
    expect(calls).toEqual(['PATCH /api/providers?name=openai {"disabled":false}', 'PATCH /api/providers?name=openai {"setDefault":true}']);
  });
  test("a connection that is not the default goes without moving anything", async () => {
    const { calls, engine: stub } = engine("openai-apikey");
    expect(await releaseDefault(stub, "ollama", [{ name: "openai", disabled: true }, { name: "ollama" }, { name: "openai-apikey" }])).toBeUndefined();
    expect(calls).toEqual([]);
  });
  test("nothing to move while ChatGPT's row is the default", async () => {
    const { calls, engine: stub } = engine("openai");
    await releaseDefault(stub, "ollama", [{ name: "openai" }, { name: "openai-apikey" }, { name: "ollama" }]);
    expect(calls).toEqual([]);
  });
  test("the key holds the default while ChatGPT's row is still on (a sync cut half-way): another connection takes it", async () => {
    const { calls, engine: stub } = engine("openai-apikey");
    await releaseDefault(stub, "openai-apikey", [{ name: "openai" }, { name: "openai-apikey" }]);
    expect(calls).toEqual(['PATCH /api/providers?name=openai {"setDefault":true}']);
  });
  test("an engine that cannot say which is its default: judged by ChatGPT's row", async () => {
    const on = engine(undefined);
    await releaseDefault(on.engine, "ollama", [{ name: "openai" }, { name: "ollama" }]);
    expect(on.calls).toEqual([]);
    const off = engine(undefined);
    await releaseDefault(off.engine, "ollama", [{ name: "openai", disabled: true }, { name: "ollama" }, { name: "openai-apikey" }]);
    expect(off.calls).toEqual(['PATCH /api/providers?name=openai-apikey {"setDefault":true}']);
  });
  test("when the engine then refuses the request, the default goes back, and ChatGPT's row off again", async () => {
    const moved = engine("ollama");
    const back = await releaseDefault(moved.engine, "ollama", [{ name: "openai", disabled: true }, { name: "ollama" }, { name: "openai-apikey" }]);
    await back!();
    expect(moved.calls.slice(1)).toEqual(['PATCH /api/providers?name=ollama {"setDefault":true}']);
    const last = engine("ollama");
    const undo = await releaseDefault(last.engine, "ollama", [{ name: "openai", disabled: true }, { name: "ollama" }]);
    await undo!();
    expect(last.calls.slice(2)).toEqual(['PATCH /api/providers?name=ollama {"setDefault":true}', 'PATCH /api/providers?name=openai {"disabled":true}']);
  });
});
