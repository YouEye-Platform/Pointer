import { describe, expect, test } from "bun:test";
import {
  buildModelIndex,
  buildProviderModelLookup,
  findModel,
  type ModelEntry,
  type ModelIndexInput,
  type ProviderModelLookupRow,
} from "./model-resolution";
import {
  isReservedModelAlias,
  normalizeManualModelAlias,
  normalizeModelLookupKey,
  POSITIONAL_MODEL_ALIASES,
} from "./model-aliases";

function providerModel(overrides: Partial<ProviderModelLookupRow> = {}): ProviderModelLookupRow {
  return {
    id: "provider-model-deepseek-v3",
    providerId: "deepinfra",
    modelId: "deepseek-ai/DeepSeek-V3",
    providerModelId: "deepseek-ai/DeepSeek-V3",
    canonicalModelId: "deepseek/deepseek-chat",
    catalogEntityId: "model/deepseek-chat",
    inputPrice: null,
    outputPrice: null,
    contextWindow: 128_000,
    maxOutput: null,
    supportsStreaming: true,
    supportsTools: true,
    supportsVision: false,
    nativeFormat: null,
    nativeEndpoint: null,
    ...overrides,
  };
}

function modelEntry(name: string, modelId: string, providerId: string, kind: ModelEntry["kind"] = "chat"): ModelEntry {
  return {
    displayName: name,
    requestName: name,
    kind,
    kinds: [kind],
    modelKinds: [kind],
    voice: null,
    voices: null,
    modelId,
    providerId,
    providerAccountId: null,
    providerModelId: `raw/${modelId}`,
    catalogEntityId: `entity/${modelId}`,
    nativeFormat: null,
    nativeEndpoint: null,
    contextWindow: 128_000,
    maxOutput: 8_192,
    inputPrice: 1,
    outputPrice: 2,
    providerMethods: [],
    capabilities: {
      streaming: true,
      tools: true,
      vision: true,
      reasoning: false,
    },
  };
}

function indexInput(name: string, modelId: string, providerId: string, kind: ModelEntry["kind"] = "chat"): ModelIndexInput {
  return {
    displayName: name,
    modelId,
    providerId,
    entry: modelEntry(name, modelId, providerId, kind),
  };
}

describe("provider model lookup", () => {
  test("resolves a canonical catalog ID to the provider's raw model ID", () => {
    const row = providerModel();
    const lookup = buildProviderModelLookup([row]);

    expect(lookup("deepinfra", "deepseek/deepseek-chat")?.providerModelId).toBe("deepseek-ai/DeepSeek-V3");
    expect(lookup("deepinfra", "deepseek/deepseek-chat")?.catalogEntityId).toBe("model/deepseek-chat");
  });

  test("continues to resolve explicit provider and raw IDs case-insensitively", () => {
    const row = providerModel();
    const lookup = buildProviderModelLookup([row]);

    expect(lookup("deepinfra", "DEEPSEEK-AI/DEEPSEEK-V3")).toBe(row);
    expect(lookup("deepinfra", "deepseek-ai/deepseek-v3")).toBe(row);
    expect(lookup("openrouter", "deepseek/deepseek-chat")).toBeNull();
  });

  test("prefers the exact provider-model key and catalog entity identity", () => {
    const first = providerModel();
    const second = providerModel({
      id: "provider-model-deepseek-r1",
      modelId: "deepseek-ai/DeepSeek-R1",
      providerModelId: "deepseek-ai/DeepSeek-R1",
      canonicalModelId: "deepseek/deepseek-reasoner",
      catalogEntityId: "model/deepseek-reasoner",
    });
    const lookup = buildProviderModelLookup([first, second]);

    expect(lookup("deepinfra", "provider-model-deepseek-r1")).toBe(second);
    expect(lookup("deepinfra", "model/deepseek-reasoner")).toBe(second);
    expect(lookup("deepinfra", "model/deepseek-chat")).toBe(first);
  });
});

describe("hidden positional model aliases", () => {
  test("maps all role vocabularies onto the first three group entries without advertising them", () => {
    const inputs = [
      indexInput("GPT 5.5", "gpt-5.5", "openai"),
      indexInput("Grok 4.5", "grok-4.5", "xai"),
      indexInput("Claude Utility", "claude-utility", "openrouter"),
    ];
    const index = buildModelIndex(inputs, inputs);

    expect(index.advertisedModels.map((entry) => entry.displayName)).toEqual([
      "GPT 5.5",
      "Grok 4.5",
      "Claude Utility",
    ]);
    expect(index.advertisedModels.map((entry) => normalizeModelLookupKey(entry.displayName)))
      .not.toContain("default");

    for (const [slot, aliases] of POSITIONAL_MODEL_ALIASES.entries()) {
      for (const alias of aliases) {
        expect(index.routesByName.get(alias)?.modelId).toBe(inputs[slot]?.modelId);
      }
    }
  });

  test("role aliases skip image, speech and video entries; those keep their own names", () => {
    const image = indexInput("Image Maker", "gpt-image-1", "openai", "image");
    const chat = indexInput("Chat", "gpt-5.5", "openai");
    const voice = indexInput("Voice", "whisper-1", "openai", "speech");
    const small = indexInput("Mini Chat", "gpt-5.5-mini", "openai");
    const index = buildModelIndex([image, chat, voice, small], [image, chat, voice, small]);
    expect(index.routesByName.get("default")?.modelId).toBe("gpt-5.5");
    expect(index.routesByName.get("secondary")?.modelId).toBe("gpt-5.5-mini");
    // Two chat models: the empty utility slot answers with the default model.
    expect(index.routesByName.get("utility")?.modelId).toBe("gpt-5.5");
    expect(index.routesByName.get("image maker")?.kind).toBe("image");
    expect(index.advertisedModels.map(entry => entry.kind)).toEqual(["image", "chat", "speech", "chat"]);
  });

  test("a slot the group has no model for answers with the default model", () => {
    const first = indexInput("First", "first", "provider-a");
    const second = indexInput("Second", "second", "provider-b");
    const third = indexInput("Third", "third", "provider-c");

    const empty = buildModelIndex([], []);
    expect(empty.routesByName.size).toBe(0);

    const one = buildModelIndex([first], [first]);
    for (const alias of ["opus", "default", "sonnet", "secondary", "haiku", "utility"])
      expect(one.routesByName.get(alias)?.modelId).toBe("first");

    const two = buildModelIndex([first, second], [first, second]);
    expect(two.routesByName.get("default")?.modelId).toBe("first");
    expect(two.routesByName.get("sonnet")?.modelId).toBe("second");
    expect(two.routesByName.get("secondary")?.modelId).toBe("second");
    expect(two.routesByName.get("haiku")?.modelId).toBe("first");
    expect(two.routesByName.get("utility")?.modelId).toBe("first");

    const three = buildModelIndex([first, second, third], [first, second, third]);
    expect(["default", "secondary", "utility"].map(alias => three.routesByName.get(alias)?.modelId)).toEqual(["first", "second", "third"]);
  });

  test("an unadvertised first slot leaves the empty slots empty too", () => {
    const first = indexInput("First", "first", "provider-a");
    const second = indexInput("Second", "second", "provider-b");
    const index = buildModelIndex([second], [first, second]);
    expect(index.routesByName.has("default")).toBe(false);
    expect(index.routesByName.get("secondary")?.modelId).toBe("second");
    expect(index.routesByName.has("utility")).toBe(false);
  });

  test("does not assign role aliases to custom or provider-toggled advertised models", () => {
    const group = indexInput("Group model", "group", "provider-a");
    const custom = indexInput("Custom", "custom", "provider-b");
    const toggled = indexInput("provider-c/toggled", "toggled", "provider-c");
    const index = buildModelIndex([group, custom, toggled], [group]);

    expect(index.routesByName.get("default")?.modelId).toBe("group");
    // The one group model answers the empty slots; custom and toggled models never take one.
    expect(index.routesByName.get("secondary")?.modelId).toBe("group");
    expect(index.routesByName.get("custom")?.modelId).toBe("custom");
    expect(index.routesByName.get("provider-c/toggled")?.modelId).toBe("toggled");
  });

  test("fails closed when a public model name is reserved", () => {
    const catalogCollision = indexInput("Default", "model-named-default", "provider-a");
    const first = indexInput("Actual first", "first", "provider-b");

    expect(() => buildModelIndex([catalogCollision, first], [first]))
      .toThrow("Public model name is reserved");
  });

  test("fails closed when public model names collide", () => {
    const first = indexInput("Same", "model-a", "provider-a");
    const second = indexInput("Same", "model-b", "provider-a");

    expect(() => buildModelIndex([first, second], [first, second]))
      .toThrow("Duplicate public model name");
  });

  test("a direct model whose name is taken is offered under its label, or left out; the others keep routing", () => {
    const group = indexInput("Qwen3 Coder", "qwen3-coder", "provider-a");
    const home = { ...indexInput("Qwen3 Coder", "qwen3-coder", "custom-openai-compatible"), providerAccountId: "home", clashLabel: "Home GPU" };
    const work = { ...indexInput("Qwen3 Coder", "qwen3-coder", "custom-openai-compatible"), providerAccountId: "work", clashLabel: "Work server" };
    const again = { ...indexInput("Qwen3 Coder", "qwen3-coder-next", "custom-openai-compatible"), providerAccountId: "work", clashLabel: "Work server" };
    const reserved = { ...indexInput("Default", "model-named-default", "provider-b"), clashLabel: "" };
    const other = { ...indexInput("Other", "other", "provider-b"), clashLabel: "Provider B" };
    const index = buildModelIndex([group, home, work, again, reserved, other], [group]);

    expect(index.advertisedModels.map(entry => entry.displayName))
      .toEqual(["Qwen3 Coder", "Qwen3 Coder (Home GPU)", "Qwen3 Coder (Work server)", "Other"]);
    expect(index.routesByName.get("qwen3 coder (work server)")?.modelId).toBe("qwen3-coder");
    expect(index.routesByName.get("default")?.modelId).toBe("qwen3-coder");
    expect(index.routesByName.get("other")?.modelId).toBe("other");
  });

  test("keeps the same model from multiple accounts requestable through explicit aliases", () => {
    const first = indexInput("Same", "model-a", "provider-a");
    const second = indexInput("Same Backup", "model-a", "provider-a");
    second.entry.providerAccountId = "account-b";
    const index = buildModelIndex([first, second], [first, second]);

    expect(index.advertisedModels.map((entry) => entry.displayName)).toEqual(["Same", "Same Backup"]);
    expect(index.routesByName.get("same backup")?.providerAccountId).toBe("account-b");
  });

  test("normalizes lookup keys and manual aliases without accepting reserved aliases", () => {
    expect(normalizeModelLookupKey("  OpUs ")).toBe("opus");
    expect(normalizeManualModelAlias("  My Alias  ")).toBe("My Alias");
    expect(normalizeManualModelAlias("   ")).toBeNull();
    expect(isReservedModelAlias("  Utility ")).toBe(true);
    expect(isReservedModelAlias("My Utility")).toBe(false);
  });
});

describe("the model of a route besides chat", () => {
  const input = (name: string, id: string, kinds: ModelEntry["kinds"]): ModelIndexInput => {
    const made = indexInput(name, id, "provider-a", kinds[0]);
    return { ...made, entry: { ...made.entry, kinds, modelKinds: kinds } };
  };
  const inputs = [
    input("Writer", "writer", ["chat"]), input("Granite Embedding", "granite", ["embedding"]), input("My vectors", "bge-m3", ["embedding"]),
    input("Luna", "luna", ["chat", "decision"]), input("Painter", "painter", ["image"]), input("Second painter", "painter-2", ["image"]),
  ];
  const index = buildModelIndex(inputs, inputs);
  const find = (name: string | undefined, kind: ModelEntry["kind"], allowed = (_: ModelEntry) => true) => findModel(index, name, kind, allowed)?.modelId ?? null;

  test("default, or no name, is the group's first model of that job", () => {
    for (const name of ["default", " Default ", "", undefined]) expect(find(name, "image")).toBe("painter");
    expect(find("default", "decision")).toBe("luna");
    expect(find("default", "chat")).toBe("writer");
    expect(find("default", "rerank")).toBeNull();
    expect(find("default", "image", entry => entry.modelId === "painter-2")).toBe("painter-2");
  });

  test("a model that can answer now goes before one whose connection is gone", () => {
    const gone = (made: ModelIndexInput) => ({ ...made, entry: { ...made.entry, live: false } });
    const twice = [gone(input("Vectors", "vectors", ["embedding"])), input("Vectors elsewhere", "vectors", ["embedding"]), gone(input("Painter", "painter", ["image"])), input("Second painter", "painter-2", ["image"]),
      gone(input("Old voice", "old-voice", ["tts"]))];
    const mixed = buildModelIndex(twice, twice);
    const named = (name: string, kind: ModelEntry["kind"]) => findModel(mixed, name, kind, () => true);
    expect(named("default", "image")?.modelId).toBe("painter-2");
    expect(named("raw/vectors", "embedding")).toMatchObject({ displayName: "Vectors elsewhere" });
    // Named by its own name, or without another one, it is given for its error.
    expect(named("Painter", "image")?.modelId).toBe("painter");
    expect(named("default", "tts")?.modelId).toBe("old-voice");
  });

  test("embeddings have no default and are named by the provider's own id", () => {
    expect(find("default", "embedding")).toBeNull();
    expect(find("raw/granite", "embedding")).toBe("granite");
    expect(find("RAW/bge-m3", "embedding")).toBe("bge-m3");
    // The name on the screens answers as well.
    expect(find("my vectors", "embedding")).toBe("bge-m3");
    expect(index.advertisedModels.map(entry => entry.requestName)).toEqual(["Writer", "raw/granite", "raw/bge-m3", "Luna", "Painter", "Second painter"]);
  });

  test("other jobs answer to the provider's id too, and a model of another job is given for its refusal", () => {
    expect(find("raw/painter-2", "image")).toBe("painter-2");
    expect(find("Painter", "decision")).toBe("painter");
    expect(find("nobody", "image")).toBeNull();
    // A chat route knows public names only, as before.
    expect(find("raw/writer", "chat")).toBeNull();
  });
});
