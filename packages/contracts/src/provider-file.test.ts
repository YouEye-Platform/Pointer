import { describe, expect, test } from "bun:test";
import {
  engineProviderBody, formatProviderFile, fromEngineProvider, idFromAddress, parseAppProvider, parseProviderFile, privateAddress,
  problemText, replacingProviderBody, toEngineProvider,
} from "./provider-file";

const refused = (source: string) => {
  const result = parseProviderFile(source);
  if (result.ok) throw new Error("the file was accepted");
  return result.problems;
};
const accepted = (source: string) => {
  const result = parseProviderFile(source);
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  return result.file;
};

describe("the provider file", () => {
  test("a full file translates to the engine body it describes", () => {
    const file = accepted(`
schema: youeye.ai-provider.v1
providers:
  - id: litellm
    name: LiteLLM at home
    api: openai-chat
    base_url: https://litellm.example.com/v1
    key: sk-fixture
    headers:
      X-Team: kitchen
    models: [gpt-mini, claude-haiku]
    default_model: gpt-mini
    private_network: false
`);
    expect(file.providers).toHaveLength(1);
    expect(toEngineProvider(file.providers[0]!)).toEqual({
      name: "custom-litellm",
      provider: {
        adapter: "openai-chat", baseUrl: "https://litellm.example.com/v1", apiKey: "sk-fixture", headers: { "X-Team": "kitchen" },
        allowPrivateNetwork: false, models: ["gpt-mini", "claude-haiku"], liveModels: false, defaultModel: "gpt-mini",
      },
    });
  });

  test("a minimal file (an address only) gets its id, name, API and network from the address", () => {
    const file = accepted(JSON.stringify({ schema: "youeye.ai-provider.v1", providers: [{ base_url: "http://ollama.local:11434/v1" }] }));
    expect(file.providers[0]).toMatchObject({ id: "ollama-local", name: "ollama-local", api: "openai-chat", private_network: true });
    expect(toEngineProvider(file.providers[0]!)).toEqual({
      name: "custom-ollama-local",
      provider: { adapter: "openai-chat", baseUrl: "http://ollama.local:11434/v1", keyOptional: true, allowPrivateNetwork: true },
    });
  });

  test("an unknown field, a wrong API, a public http address and a repeated id are refused with their paths", () => {
    expect(refused(`
schema: youeye.ai-provider.v1
providers:
  - base_url: https://a.example.com/v1
    defualt_model: x
`)).toEqual([{ path: "providers[0].defualt_model", message: "This field is not part of a provider file" }]);
    expect(refused(`
schema: youeye.ai-provider.v1
providers:
  - base_url: https://a.example.com/v1
    api: gemini
`)[0]?.path).toBe("providers[0].api");
    expect(refused(`
schema: youeye.ai-provider.v1
providers:
  - base_url: http://models.example.com/v1
`)[0]?.path).toBe("providers[0].base_url");
    expect(refused(`
schema: youeye.ai-provider.v1
providers:
  - id: home
    base_url: http://10.0.0.5:4000/v1
  - id: home
    base_url: http://10.0.0.6:4000/v1
`)).toEqual([{ path: "providers[1].id", message: "The same id as {first} ({id})", values: { first: "providers[0]", id: "home" } }]);
    // Every problem at once: a wrong address is shown beside a wrong field of the same file.
    expect(refused(`
schema: youeye.ai-provider.v1
providers:
  - id: Bad
    base_url: ftp://models.example.com/v1
  - base_url: http://models.example.com/v1
    defualt_model: x
`)).toEqual([
      { path: "providers[0].id", message: "Lower-case letters, numbers and dashes, at most 40" },
      { path: "providers[1].defualt_model", message: "This field is not part of a provider file" },
      { path: "providers[0].base_url", message: "Use an http:// or https:// address" },
      { path: "providers[1].base_url", message: "A public address needs https://, or set private_network: true if it is on your own network" },
    ]);
    expect(refused(`
schema: youeye.ai-provider.v1
providers:
  - id: home
    base_url: http://10.0.0.5:4000/v1
    models: [a]
    default_model: b
  - id: home
    base_url: http://10.0.0.6:4000/v1
  - base_url: http://10.0.0.7:4000/v1
    api: gemini
  - 7
`).map(problem => problem.path)).toEqual([
      "providers[2].api", "providers[3]", "providers[0].default_model", "providers[1].id",
    ]);
    // Two entries without an id on one host take the same id.
    expect(refused(`
schema: youeye.ai-provider.v1
providers:
  - base_url: http://gpu:4000/v1
  - base_url: http://gpu:11434/v1
`)[0]?.path).toBe("providers[1].id");
  });

  test("each problem is a fixed text the screen translates, its values apart, and reads as one sentence in English", () => {
    const problems = refused(`
schema: youeye.ai-provider.v1
providers:
  - name: ""
    api: gemini
    models: []
    private_network: 3
  - base_url: http://10.0.0.5/v1
    headers: { "X-A": "1", "bad name": "2" }
    models: [${Array.from({ length: 501 }, (_, i) => `m${i}`).join(", ")}]
    default_model: [m1]
`);
    expect(problems).toEqual([
      { path: "providers[0].name", message: "Empty" },
      { path: "providers[0].api", message: "Use one of: {apis}", values: { apis: "openai-chat, openai-responses, anthropic" } },
      { path: "providers[0].base_url", message: "This field is required" },
      { path: "providers[0].models", message: "At least one entry" },
      { path: "providers[0].private_network", message: "true or false expected" },
      { path: "providers[1].headers.bad name", message: "Not a header name" },
      { path: "providers[1].models", message: "At most {maximum} entries", values: { maximum: 500 } },
      { path: "providers[1].default_model", message: "Text expected" },
    ]);
    expect(problems.map(problemText)).toContain("At most 500 entries");
    expect(refused("")[0]).toEqual({ path: "", message: "Named fields expected (name: value)" });
    expect(refused("schema: youeye.ai-provider.v1\nproviders: {}\n")[0]).toEqual({ path: "providers", message: "A list expected" });
    expect(problems.map(problemText)).toContain("Use one of: openai-chat, openai-responses, anthropic");
    expect(refused("schema: other\nproviders: [{base_url: 'x'}]\n")[0]).toEqual({ path: "schema", message: "This is not a {schema} file", values: { schema: "youeye.ai-provider.v1" } });
    const yaml = refused("{ not yaml: [")[0]!;
    expect(yaml.message).toBe("Not YAML or JSON: {detail}");
    expect(problemText(yaml)).toStartWith("Not YAML or JSON: ");
    expect(problemText({ path: "", message: "Kept {missing}" })).toBe("Kept {missing}");
  });

  test("a public http address is accepted when the owner says it is on their network", () => {
    expect(accepted(`
schema: youeye.ai-provider.v1
providers:
  - base_url: http://models.example.com/v1
    private_network: true
`).providers[0]?.private_network).toBe(true);
  });

  test("other files are refused at their root", () => {
    expect(refused("schema: something-else\nproviders: []")[0]?.path).toBe("schema");
    expect(refused("{ not yaml: [")[0]?.path).toBe("");
    expect(refused(`
schema: youeye.ai-provider.v1
providers:
  - base_url: https://a.example.com/v1
    models: [a]
    default_model: b
`)[0]?.path).toBe("providers[0].default_model");
    expect(refused(`
schema: youeye.ai-provider.v1
providers:
  - base_url: https://user:secret@a.example.com/v1
`)[0]?.path).toBe("providers[0].base_url");
  });

  test("private addresses", () => {
    for (const url of ["http://10.1.2.3/v1", "http://172.20.0.1/v1", "http://192.168.1.10:8080/v1", "http://127.0.0.1/v1", "http://localhost:4000",
      "http://ollama:11434/v1", "http://box.local/v1", "http://nas.home.arpa/v1", "http://[::1]:4000/v1", "http://[fd00::1]/v1", "http://100.64.0.1/v1", "http://[::ffff:10.1.2.5]:11434/v1", "http://[::ffff:a00:1]/v1"])
      expect(privateAddress(url)).toBe(true);
    for (const url of ["http://8.8.8.8/v1", "https://api.example.com/v1", "http://172.32.0.1/v1", "http://[2001:db8::1]/v1", "http://[::ffff:8.8.8.8]/v1", "nonsense"])
      expect(privateAddress(url)).toBe(false);
    expect(idFromAddress("http://LiteLLM.lan:4000/v1")).toBe("litellm-lan");
  });

  test("an app's provider has no id, uses the OpenAI chat API and may be on the box's own network", () => {
    const ok = parseAppProvider({ base_url: "http://10.20.0.5:11434/v1" });
    expect(ok.ok).toBe(true);
    const wrong = parseAppProvider({ id: "x", api: "anthropic", base_url: "http://10.20.0.5:11434/v1" });
    expect(wrong.ok ? [] : wrong.problems.map(problem => problem.path).sort()).toEqual(["provider.api", "provider.id"]);
    // An app's provider has one API: the refusal names only that one.
    expect(wrong.ok ? undefined : wrong.problems.find(problem => problem.path === "provider.api")?.values).toEqual({ apis: "openai-chat" });
    if (!ok.ok) throw new Error("refused");
    expect(engineProviderBody("app-ollama", { ...ok.entry, api: "openai-chat", private_network: true })).toEqual({
      name: "app-ollama", provider: { adapter: "openai-chat", baseUrl: "http://10.20.0.5:11434/v1", keyOptional: true, allowPrivateNetwork: true },
    });
  });

  test("replacing a provider keeps its saved key only when the file has none", () => {
    const [keyed, keyless] = accepted(`
schema: youeye.ai-provider.v1
providers:
  - id: a
    base_url: http://10.0.0.5:4000/v1
    key: sk-a
  - id: b
    base_url: http://10.0.0.6:4000/v1
`).providers.map(toEngineProvider);
    expect(replacingProviderBody(keyed!)).toEqual(keyed!);
    expect(replacingProviderBody(keyless!)).toEqual({ ...keyless!, keepKey: true });
  });

  test("a saved file reads back as the same provider, with the key only when asked", () => {
    const row = { name: "custom-litellm", adapter: "openai-chat", baseUrl: "http://litellm:4000/v1", defaultModel: "m", models: ["m"], liveModels: false, allowPrivateNetwork: true };
    const without = formatProviderFile([fromEngineProvider(row)]);
    expect(without).not.toContain("key:");
    const back = accepted(without).providers[0]!;
    expect(toEngineProvider(back)).toEqual({ name: "custom-litellm", provider: {
      adapter: "openai-chat", baseUrl: "http://litellm:4000/v1", keyOptional: true, allowPrivateNetwork: true, models: ["m"], liveModels: false, defaultModel: "m" } });
    const withKey = accepted(formatProviderFile([fromEngineProvider(row, { key: "sk-fixture" })])).providers[0]!;
    expect(withKey.key).toBe("sk-fixture");
  });
});
