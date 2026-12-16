/**
 * The provider file, `youeye.ai-provider.v1`: one or more key-based model providers in a small YAML or JSON file,
 * added in Settings → AI → Providers ("Add from a file") or with `pointer provider add --file`, and written back by
 * "Save as a file". The server, the web and the CLI share this one schema, parser and translation.
 *
 * Keys only: a file never holds a sign-in. Unknown fields are refused with their path, so a typo never silently
 * drops a setting.
 */
import { z } from "zod";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

export const PROVIDER_FILE_SCHEMA = "youeye.ai-provider.v1";

/** The adapters a provider file may name: the ones the Custom form offers. */
export const PROVIDER_FILE_APIS = ["openai-chat", "openai-responses", "anthropic"] as const;
export type ProviderFileApi = (typeof PROVIDER_FILE_APIS)[number];

/** A file entry's engine name is `custom-<id>`; an app provider's is `app-<appId>`. */
export const CUSTOM_PROVIDER_PREFIX = "custom-";
export const APP_PROVIDER_PREFIX = "app-";

const ID_PATTERN = /^[a-z0-9-]{1,40}$/;
/** Header names as HTTP allows them; values are any single line. */
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/;

const text = (max: number) => z.string().trim().min(1).max(max);
const modelId = text(300).refine(value => !/[\r\n]/.test(value), "A model name is one line");

/** The fields every provider entry has, in a file or from an app. */
const providerFields = {
  name: text(200).optional(),
  api: z.enum(PROVIDER_FILE_APIS).optional(),
  base_url: text(2000),
  key: z.string().trim().min(1).max(4000).refine(value => !/[\r\n]/.test(value), "A key is one line").optional(),
  headers: z.record(z.string().regex(HEADER_NAME, "Not a header name"), z.string().max(4000).refine(value => !/[\r\n]/.test(value), "A header value is one line"))
    .refine(value => Object.keys(value).length <= 20, "At most 20 headers").optional(),
  models: z.array(modelId).min(1).max(500).optional(),
  default_model: modelId.optional(),
  private_network: z.boolean().optional(),
};

const entrySchema = z.object({ id: z.string().regex(ID_PATTERN, "Lower-case letters, numbers and dashes, at most 40").optional(), ...providerFields }).strict();
/** An app's provider, as the Control Panel sends it: no id (Pointer names it after the app), the OpenAI chat API. */
export const appProviderSchema = z.object({ ...providerFields, api: z.literal("openai-chat").optional() }).strict();

export type ProviderFileEntry = z.infer<typeof entrySchema>;
export type AppProviderEntry = z.infer<typeof appProviderSchema>;

const fileSchema = z.object({
  schema: z.literal(PROVIDER_FILE_SCHEMA),
  providers: z.array(entrySchema).min(1).max(50),
}).strict();

/** A provider entry with its defaults filled in: the id, name, API and whether it may be on a private network. */
export type ResolvedProviderEntry = Omit<ProviderFileEntry, "id" | "name" | "api" | "private_network"> & {
  id: string; name: string; api: ProviderFileApi; private_network: boolean;
};
export type ProviderFile = { schema: typeof PROVIDER_FILE_SCHEMA; providers: ResolvedProviderEntry[] };
/**
 * One problem of a file: `message` is a fixed English text (the screen's catalogue translates it), with `{name}`
 * placeholders filled from `values`; `problemText` gives the English sentence.
 */
export type ProviderFileProblem = { path: string; message: string; values?: Record<string, string | number> };

/** A problem as one English sentence (the CLI and logs). */
export function problemText(problem: ProviderFileProblem): string {
  return problem.message.replace(/\{([A-Za-z]+)\}/g, (whole, name: string) => String(problem.values?.[name] ?? whole));
}
export type ProviderFileResult = { ok: true; file: ProviderFile } | { ok: false; problems: ProviderFileProblem[] };

/** Whether an IPv4 address (four numbers) is private, loopback, link-local or shared (CGNAT). */
function privateIpv4(host: string): boolean | undefined {
  const parts = host.split(".");
  if (parts.length !== 4 || parts.some(part => !/^\d{1,3}$/.test(part) || Number(part) > 255)) return undefined;
  const [a, b] = parts.map(Number) as [number, number, number, number];
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
    || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127) || a === 0;
}

/**
 * Whether `baseUrl` names a place on the owner's own network: a private, loopback or link-local address, `localhost`,
 * a `.local` or `.home.arpa` name, or a single-label name (a container or a machine on the LAN).
 */
export function privateAddress(baseUrl: string): boolean {
  let host: string;
  try { host = new URL(baseUrl).hostname.toLowerCase().replace(/\.$/, ""); } catch { return false; }
  if (host.startsWith("[") && host.endsWith("]")) {
    const v6 = host.slice(1, -1);
    if (v6 === "::1" || /^f[cd][0-9a-f]{2}:/.test(v6) || /^fe[89ab][0-9a-f]:/.test(v6)) return true;
    // An IPv4 address in IPv6 form: URL writes [::ffff:10.1.2.5] as [::ffff:a01:205].
    const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(v6);
    if (!mapped) return false;
    const [high, low] = [parseInt(mapped[1]!, 16), parseInt(mapped[2]!, 16)];
    return privateIpv4(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`) === true;
  }
  const v4 = privateIpv4(host);
  if (v4 !== undefined) return v4;
  return host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".home.arpa") || !host.includes(".");
}

/** An id made from an address's host when an entry names none: `http://litellm.lan:4000/v1` → `litellm-lan`. */
export function idFromAddress(baseUrl: string): string {
  let host = "";
  try { host = new URL(baseUrl).hostname.toLowerCase(); } catch { /* the address is refused on its own */ }
  return host.replace(/^\[|\]$/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "") || "provider";
}

/** The messages this module gives zod; any other zod message is replaced by a fixed one for its kind. */
const OWN_MESSAGES = new Set(["A model name is one line", "A key is one line", "Not a header name", "A header value is one line",
  "At most 20 headers", "Lower-case letters, numbers and dashes, at most 40"]);

/** A value of the wrong kind, said in plain words for what was expected. */
const EXPECTED: Record<string, string> = {
  string: "Text expected", number: "A number expected", boolean: "true or false expected", array: "A list expected",
  object: "Named fields expected (name: value)", record: "Named fields expected (name: value)",
};

function zodMessage(issue: z.core.$ZodIssue): Pick<ProviderFileProblem, "message" | "values"> {
  if (OWN_MESSAGES.has(issue.message)) return { message: issue.message };
  switch (issue.code) {
    case "invalid_type":
      if (issue.input === undefined) return { message: "This field is required" };
      return { message: EXPECTED[String(issue.expected)] ?? "Not the right kind of value" };
    case "too_small": {
      // Counts go as numbers: the screen picks each language's plural form.
      const minimum = Number(issue.minimum);
      if (issue.origin === "string") return minimum <= 1 ? { message: "Empty" } : { message: "At least {minimum} characters", values: { minimum } };
      return minimum <= 1 ? { message: "At least one entry" } : { message: "At least {minimum} entries", values: { minimum } };
    }
    case "too_big": {
      const maximum = Number(issue.maximum);
      return issue.origin === "string" ? { message: "At most {maximum} characters", values: { maximum } }
        : { message: "At most {maximum} entries", values: { maximum } };
    }
    case "invalid_key":
      // The only record in a provider file is headers: a key that fails is a header name.
      return { message: "Not a header name" };
    default:
      return { message: "Not a valid value" };
  }
}

const zodPath = (prefix: (string | number)[], path: readonly PropertyKey[]) =>
  [...prefix, ...path].reduce<string>((out, part) => typeof part === "number" ? `${out}[${part}]` : out ? `${out}.${String(part)}` : String(part), "");

function zodProblems(error: z.ZodError, prefix: (string | number)[] = []): ProviderFileProblem[] {
  return error.issues.flatMap(issue => {
    if (issue.code === "unrecognized_keys")
      return issue.keys.map(key => ({ path: zodPath(prefix, [...issue.path, key]), message: "This field is not part of a provider file" }));
    if (issue.code === "invalid_value" && issue.path.at(-1) === "api")
      return [{ path: zodPath(prefix, issue.path), message: "Use one of: {apis}", values: { apis: issue.values.map(String).join(", ") } }];
    if (issue.code === "invalid_value" && issue.path.length === 1 && issue.path[0] === "schema")
      return [{ path: "schema", message: "This is not a {schema} file", values: { schema: PROVIDER_FILE_SCHEMA } }];
    return [{ path: zodPath(prefix, issue.path), ...zodMessage(issue) }];
  });
}

/** The address checks every entry has: http or https, no credentials in it, and a public http address only on purpose. */
function addressProblems(entry: { base_url: string; private_network?: boolean }, prefix: string): ProviderFileProblem[] {
  let url: URL;
  try { url = new URL(entry.base_url); } catch { return [{ path: `${prefix}base_url`, message: "Not an address (http:// or https://)" }]; }
  if (url.protocol !== "http:" && url.protocol !== "https:") return [{ path: `${prefix}base_url`, message: "Use an http:// or https:// address" }];
  if (url.username || url.password) return [{ path: `${prefix}base_url`, message: "Put the key in key, not in the address" }];
  if (url.protocol === "http:" && !privateAddress(entry.base_url) && entry.private_network !== true)
    return [{ path: `${prefix}base_url`, message: "A public address needs https://, or set private_network: true if it is on your own network" }];
  return [];
}

function resolve(entry: ProviderFileEntry): ResolvedProviderEntry {
  const id = entry.id ?? idFromAddress(entry.base_url);
  return { ...entry, id, name: entry.name ?? id, api: entry.api ?? "openai-chat", private_network: entry.private_network ?? privateAddress(entry.base_url) };
}

const sameId = (prefix: string, first: number, id: string): ProviderFileProblem =>
  ({ path: `${prefix}id`, message: "The same id as {first} ({id})", values: { first: `providers[${first}]`, id } });

/** Read a provider file (YAML or JSON): its entries with defaults, or every problem with its path. */
export function parseProviderFile(source: string): ProviderFileResult {
  let value: unknown;
  try { value = parseYaml(source, { prettyErrors: false, maxAliasCount: 0 }); } catch (error) {
    return { ok: false, problems: [{ path: "", message: "Not YAML or JSON: {detail}",
      values: { detail: error instanceof Error ? error.message.split("\n")[0]! : "unreadable" } }] };
  }
  const parsed = fileSchema.safeParse(value, { reportInput: true });
  if (!parsed.success) {
    // Every problem at once: an entry's address is checked too when another field of the file is wrong.
    const problems = zodProblems(parsed.error);
    const entries = value && typeof value === "object" ? (value as { providers?: unknown }).providers : undefined;
    const reported = (path: string) => problems.some(problem => problem.path === path);
    const seen = new Map<string, number>();
    if (Array.isArray(entries)) entries.slice(0, 50).forEach((entry: unknown, index) => {
      const fields = entry && typeof entry === "object" && !Array.isArray(entry)
        ? entry as { id?: unknown; base_url?: unknown; private_network?: unknown; models?: unknown; default_model?: unknown } : {};
      const prefix = `providers[${index}].`;
      if (typeof fields.base_url === "string" && !reported(`${prefix}base_url`)) {
        problems.push(...addressProblems({ base_url: fields.base_url,
          ...(typeof fields.private_network === "boolean" ? { private_network: fields.private_network } : {}) }, prefix));
      }
      if (typeof fields.default_model === "string" && Array.isArray(fields.models) && !reported(`${prefix}default_model`)
        && !reported(`${prefix}models`) && !fields.models.includes(fields.default_model))
        problems.push({ path: `${prefix}default_model`, message: "Not one of models" });
      const id = fields.id === undefined ? typeof fields.base_url === "string" ? idFromAddress(fields.base_url) : undefined
        : typeof fields.id === "string" && ID_PATTERN.test(fields.id) ? fields.id : undefined;
      if (id === undefined) return;
      const first = seen.get(id);
      if (first !== undefined) problems.push(sameId(prefix, first, id));
      else seen.set(id, index);
    });
    return { ok: false, problems };
  }
  const problems: ProviderFileProblem[] = [];
  const seen = new Map<string, number>();
  const providers = parsed.data.providers.map((entry, index) => {
    problems.push(...addressProblems(entry, `providers[${index}].`));
    if (entry.default_model && entry.models && !entry.models.includes(entry.default_model))
      problems.push({ path: `providers[${index}].default_model`, message: "Not one of models" });
    const resolved = resolve(entry);
    const first = seen.get(resolved.id);
    if (first !== undefined) problems.push(sameId(`providers[${index}].`, first, resolved.id));
    else seen.set(resolved.id, index);
    return resolved;
  });
  return problems.length ? { ok: false, problems } : { ok: true, file: { schema: PROVIDER_FILE_SCHEMA, providers } };
}

/** Check an app's provider entry; its problems have their paths under `provider`. */
export function parseAppProvider(value: unknown): { ok: true; entry: AppProviderEntry } | { ok: false; problems: ProviderFileProblem[] } {
  const parsed = appProviderSchema.safeParse(value, { reportInput: true });
  if (!parsed.success) return { ok: false, problems: zodProblems(parsed.error, ["provider"]) };
  // An app is always on the box's own network.
  const problems = addressProblems({ ...parsed.data, private_network: true }, "provider.");
  return problems.length ? { ok: false, problems } : { ok: true, entry: parsed.data };
}

/** The engine's `POST /api/providers` body for a provider entry. */
export type EngineProviderBody = {
  name: string;
  provider: {
    adapter: ProviderFileApi; baseUrl: string; apiKey?: string; headers?: Record<string, string>; keyOptional?: true;
    allowPrivateNetwork: boolean; models?: string[]; liveModels?: false; defaultModel?: string; disabled?: boolean;
  };
};

/**
 * The body that replaces a provider of the same name: an entry without a key keeps the provider's saved key (the
 * server reads it back before the engine writes the whole row again); an entry with one uses it.
 */
export function replacingProviderBody(body: EngineProviderBody): EngineProviderBody & { keepKey?: true } {
  return body.provider.apiKey ? body : { ...body, keepKey: true };
}

/** How the engine is told about an entry, under `name`: a static model list turns off the engine's own `/models` reading. */
export function engineProviderBody(name: string, entry: Omit<ResolvedProviderEntry, "id" | "name">): EngineProviderBody {
  return {
    name,
    provider: {
      adapter: entry.api, baseUrl: entry.base_url,
      ...(entry.key ? { apiKey: entry.key } : { keyOptional: true as const }),
      ...(entry.headers && Object.keys(entry.headers).length ? { headers: entry.headers } : {}),
      allowPrivateNetwork: entry.private_network,
      ...(entry.models ? { models: entry.models, liveModels: false as const } : {}),
      ...(entry.default_model ? { defaultModel: entry.default_model } : {}),
    },
  };
}

/** A file entry's engine body: the engine name is `custom-<id>`. */
export function toEngineProvider(entry: ResolvedProviderEntry): EngineProviderBody {
  return engineProviderBody(CUSTOM_PROVIDER_PREFIX + entry.id, entry);
}

/** The engine's provider row (GET /api/providers) as far as a file needs it. */
export type EngineProviderRow = {
  name: string; adapter?: string; baseUrl?: string; defaultModel?: string; models?: string[]; liveModels?: boolean;
  allowPrivateNetwork?: boolean;
};

/** A provider file entry for an engine row, with the key and headers when the caller has them. */
export function fromEngineProvider(row: EngineProviderRow, secrets: { key?: string; headers?: Record<string, string> } = {}): ResolvedProviderEntry {
  const id = (row.name.startsWith(CUSTOM_PROVIDER_PREFIX) ? row.name.slice(CUSTOM_PROVIDER_PREFIX.length) : row.name)
    .toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "provider";
  const api = (PROVIDER_FILE_APIS as readonly string[]).includes(row.adapter ?? "") ? row.adapter as ProviderFileApi : "openai-chat";
  const baseUrl = row.baseUrl ?? "";
  return {
    id, name: row.name, api, base_url: baseUrl,
    ...(secrets.key ? { key: secrets.key } : {}),
    ...(secrets.headers && Object.keys(secrets.headers).length ? { headers: secrets.headers } : {}),
    ...(row.liveModels === false && row.models?.length ? { models: row.models } : {}),
    ...(row.defaultModel ? { default_model: row.defaultModel } : {}),
    private_network: row.allowPrivateNetwork === true,
  };
}

/** A provider file as YAML text, fields in the order people read them. */
export function formatProviderFile(providers: readonly ResolvedProviderEntry[]): string {
  const ordered = providers.map(entry => Object.fromEntries(
    (["id", "name", "api", "base_url", "key", "headers", "models", "default_model", "private_network"] as const)
      .filter(field => entry[field] !== undefined).map(field => [field, entry[field]])));
  return stringifyYaml({ schema: PROVIDER_FILE_SCHEMA, providers: ordered }, { lineWidth: 0 });
}
