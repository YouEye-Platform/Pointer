/**
 * The providers Pointer offers, by engine provider id, and the one rule for whether a connection is usable.
 *
 * Pointer is shipped by a company to people who run it for their household, so it offers only providers
 * whose terms let a product like it offer them: metered API keys billed to their owner, plans whose terms
 * allow any tool, model servers on the owner's network, and Custom endpoints. Subscription sign-ins whose
 * terms forbid other apps (ChatGPT, Claude, Copilot, Antigravity, Cursor and the like) and coding plans that
 * forbid API or backend use are not offered.
 *
 * This is an allowlist: an engine provider that is not listed here is not offered. A provider a future engine
 * release adds stays hidden until someone reads its terms and adds one line here, with the terms page in the
 * comment. Each line was checked on 2026-12-12 unless it says otherwise.
 */

/** How a provider connects: an API key (or none, for a key-optional server), a sign-in, or a server on the owner's network. */
export type OfferedWay = "key" | "sign-in" | "local";

export const OFFERED_PROVIDERS: Readonly<Record<string, OfferedWay>> = {
  // Metered API keys, billed to the key's owner.
  "openai-apikey": "key", // openai.com/policies/services-agreement
  "anthropic-apikey": "key", // code.claude.com/docs/en/legal-and-compliance (own API keys are allowed)
  google: "key", // aistudio.google.com/docs/terms (18+, available regions)
  "google-vertex": "key", // cloud.google.com/terms
  "azure-openai": "key", // azure.microsoft.com/support/legal
  xai: "key", // spacexsi.com/legal/terms-of-service-enterprise (the API key only; the Grok sign-in is not offered)
  moonshot: "key", // platform.kimi.ai/docs/agreement/modeluse
  "kimi-code": "key", // kimi.com/en-cn/help/kimi-code/membership-guide (third-party tools use an API key)
  "meta-model": "key", // dev.meta.ai/legal/terms-of-service (18+, permitted regions)
  "zhipu-bigmodel": "key", // bigmodel.cn terms (metered, not the coding plan)
  openrouter: "key", // openrouter.ai/terms
  groq: "key", // groq.com/terms-of-use
  mistral: "key", // mistral.ai/terms
  deepseek: "key", // platform.deepseek.com terms of use
  cerebras: "key", // cerebras.ai terms
  deepinfra: "key", // deepinfra.com/terms
  together: "key", // together.ai/terms-of-service
  fireworks: "key", // fireworks.ai/terms-of-service
  sambanova: "key", // sambanova.ai terms
  huggingface: "key", // huggingface.co/terms-of-service
  nvidia: "key", // build.nvidia.com terms
  nebius: "key", // nebius.com/legal
  baseten: "key", // baseten.co/terms-and-conditions
  crusoe: "key", // crusoe.ai/legal
  digitalocean: "key", // digitalocean.com/legal/terms-of-service-agreement
  scaleway: "key", // scaleway.com/en/terms
  featherless: "key", // featherless.ai/terms
  novita: "key", // novita.ai/legal/terms-of-service
  hyperbolic: "key", // hyperbolic.xyz/terms
  nscale: "key", // nscale.com/legal
  vultr: "key", // vultr.com/legal/tos
  venice: "key", // venice.ai/legal/tos
  siliconflow: "key", // siliconflow.cn terms
  "qwen-cloud": "key", // qwencloud.com terms (pay as you go only; the token plan is not offered, see NOT_OFFERED_ENDPOINTS)
  qianfan: "key", // cloud.baidu.com terms
  volcengine: "key", // volcengine.com terms (metered Ark, not the coding or agent plans)
  stepfun: "key", // platform.stepfun.com terms (metered, not the Step Plan)
  xiaomi: "key", // xiaomimimo.com terms (metered, not the token plan)
  "xiaomi-mimo": "key", // xiaomimimo.com terms (metered, not the token plan)
  "vercel-ai-gateway": "key", // vercel.com/legal/terms
  "cloudflare-ai-gateway": "key", // cloudflare.com/website-terms
  "cloudflare-workers-ai": "key", // cloudflare.com/website-terms
  kilo: "key", // kilo.ai/terms
  cline: "key", // cline.bot/tos
  orcarouter: "key", // orcarouter.ai/terms.html (16+)
  commandcode: "key", // commandcode.ai terms (the API key; the plan sign-in is not offered)
  packycode: "key", // packyapi.com terms
  bizrouter: "key", // bizrouter.ai terms
  zenmux: "key", // zenmux.ai terms
  opper: "key", // opper.ai terms
  opengateway: "key", // opengateway.ai terms
  runapi: "key", // runapi.host terms
  tokenlab: "key", // tokenlab.sh terms
  modelflare: "key", // modelflare.dev terms
  aimlapi: "key", // aimlapi.com/terms-of-use
  aistupidlevel: "key", // aistupidlevel.info terms
  cheapaimodel: "key", // cheapaimodel.ai terms
  abliteratedllm: "key", // abliteratedllm.dev terms
  parallel: "key", // parallel.ai terms
  jev: "key", // typesafe.ai terms
  "opendesign-go": "key", // open-design.ai terms
  neuralwatt: "key", // neuralwatt.com terms
  // Plans whose terms allow any tool, used with the owner's own key.
  minimax: "key", // platform.minimax.io/docs/m-plan/faq (any OpenAI- or Anthropic-compatible tool)
  "minimax-cn": "key", // platform.minimaxi.com/docs/m-plan/faq
  "opencode-go": "key", // opencode.ai/docs/go/ (the engine sends its own user agent)
  "opencode-zen": "key", // opencode.ai/legal/terms-of-service
  firepass: "key", // docs.fireworks.ai/firepass (non-production use)
  chutes: "key", // chutes.ai/terms (interactive and low-volume API use)
  "cline-pass": "key", // docs.cline.bot/getting-started/clinepass
  umans: "key", // app.umans.ai/offers/code/docs
  synthetic: "key", // synthetic.new terms
  "ollama-cloud": "key", // ollama.com/terms
  // A sign-in that mints an ordinary metered API key.
  "orcarouter-oauth": "sign-in", // orcarouter.ai/terms.html
  // Model servers on the owner's network.
  ollama: "local", // the owner's own server
  vllm: "local", // the owner's own server
  "lm-studio": "local", // the owner's own server
  litellm: "local", // the owner's own server
};

/**
 * Engine provider ids that are known but not offered, kept here only so that a Custom endpoint can never take
 * one of their names, and so that a box that stored one of them before deletes it. Ids the engine still lists
 * (presets and sign-ins) are known from its answers; these are the ones it hides or retired.
 */
export const KNOWN_UNLISTED_PROVIDERS: readonly string[] = ["meta-muse", "mimo-free"];

/**
 * Addresses of an offered provider that belong to a plan Pointer does not offer: the provider is offered only at its
 * other addresses. Qwen Cloud's token plan is the same kind of plan as Alibaba's token plans (not offered); its
 * metered pay-as-you-go API is. Hosts, matched exactly.
 */
export const NOT_OFFERED_ENDPOINTS: Readonly<Record<string, readonly string[]>> = {
  "qwen-cloud": ["token-plan.maas.qwencloudapi.com"], // docs.qwencloud.com/token-plan
};

/** Whether `baseUrl` is an address Pointer offers for provider `id` (an unknown or missing address is the engine's default, judged by the caller). */
export function offeredEndpoint(id: string, baseUrl: string | undefined): boolean {
  const hosts = Object.hasOwn(NOT_OFFERED_ENDPOINTS, id) ? NOT_OFFERED_ENDPOINTS[id]! : [];
  if (!hosts.length || !baseUrl) return true;
  let host: string;
  try { host = new URL(baseUrl.trim()).hostname.toLowerCase().replace(/\.$/, ""); } catch { return true; }
  return !hosts.includes(host);
}

/** The preset id of a Custom endpoint; the owner names each one, and any name that is not an engine provider's is theirs (see customEndpoint). */
export const CUSTOM_PRESET = "custom";

/** Whether Pointer offers `id` connected the way `way` says ("key" also covers a key-optional local server). */
export function offered(id: string, way?: OfferedWay): boolean {
  const listed = Object.hasOwn(OFFERED_PROVIDERS, id) ? OFFERED_PROVIDERS[id] : undefined;
  if (!listed) return false;
  if (!way) return true;
  return way === "sign-in" ? listed === "sign-in" : listed !== "sign-in";
}

/**
 * Every provider id the engine named (presets and their sign-ins, sign-ins, key providers) when Pointer began
 * offering only the providers above, with OpenCodex 2.100.21. Until then a box could store a connection for any of
 * them; since then Pointer stores one only for a provider it offers. So a stored name that a later engine learned,
 * and that Pointer does not offer, can only be a Custom endpoint the owner named before the engine knew it (an
 * "omlx" endpoint for a local server stays the owner's when the engine adds an oMLX preset): it is kept and shown as
 * one, never deleted. An id taken off the offered list later that is not in this set goes to KNOWN_UNLISTED_PROVIDERS,
 * so that its connections are still removed.
 */
export const ENGINE_PROVIDERS_BEFORE_OFFER_LIST: ReadonlySet<string> = new Set([
  "abliteratedllm", "aimlapi", "aistupidlevel", "alibaba", "alibaba-token-plan", "alibaba-token-plan-intl",
  "anthropic", "anthropic-apikey", "anthropic2", "antigravity-acp", "azure-openai", "baseten", "bizrouter",
  "cerebras", "cheapaimodel", "chutes", "claude-cli", "cline", "cline-pass", "cloudflare-ai-gateway",
  "cloudflare-workers-ai", "codebuddy", "codebuddy-cn", "command-code", "commandcode", "crusoe", "cursor",
  "deepinfra", "deepseek", "devin", "digitalocean", "dsh-account", "featherless", "firepass", "fireworks",
  "github-copilot", "gitlab-duo", "google", "google-antigravity", "google-vertex", "groq", "huggingface",
  "hyperbolic", "jev", "kilo", "kimi", "kimi-code", "kimi-responses", "kiro", "litellm", "lm-studio",
  "m365-copilot", "meta-model", "mimo", "minimax", "minimax-cn", "mistral", "modelflare", "moonshot", "morph",
  "nanogpt", "nebius", "neuralwatt", "nous", "novita", "nscale", "nvidia", "ollama", "ollama-cloud", "openai",
  "openai-apikey", "opencode-go", "opencode-zen", "opendesign-go", "opengateway", "openrouter", "opper",
  "orcarouter", "orcarouter-oauth", "packycode", "parallel", "qianfan", "qoder", "qoder-cn", "qwen-cloud",
  "runapi", "sambanova", "scaleway", "siliconflow", "step-cli", "stepfun", "synthetic", "tencent-coding-plan",
  "together", "tokenlab", "umans", "venice", "vercel-ai-gateway", "vllm", "volcengine", "volcengine-agent-plan",
  "volcengine-coding-plan", "vultr", "workbuddy-ai", "xai", "xiaomi", "xiaomi-mimo", "zai", "zed", "zenmux",
  "zhipu-bigmodel", "zhipu-bigmodel-coding", "zhipu-bigmodel-responses",
]);

/**
 * Whether a provider name belongs to a Custom endpoint the owner added: a name that is not one of the
 * engine's providers. `known` is every provider id the engine named (its presets, sign-ins and key
 * providers); the retired and hidden ids above count as known too. A name the engine learned after
 * Pointer's list began, and that Pointer does not offer, stays a Custom endpoint
 * (ENGINE_PROVIDERS_BEFORE_OFFER_LIST); the server still refuses a new connection by such a name.
 */
export function customEndpoint(name: string, known: Iterable<string>): boolean {
  if (KNOWN_UNLISTED_PROVIDERS.includes(name) || name === CUSTOM_PRESET) return false;
  if (!Object.hasOwn(OFFERED_PROVIDERS, name) && !ENGINE_PROVIDERS_BEFORE_OFFER_LIST.has(name)) return true;
  for (const id of known) if (id === name) return false;
  return true;
}

/**
 * A signed-in account as the engine reports it. OAuth account lists carry no `hasCredential` (every listed
 * account holds one); placeholder rows say `hasCredential: false`.
 */
export type ConnectionAccount = { hasCredential?: boolean; isMain?: boolean; needsReauth?: boolean; paused?: boolean };

/** Whether an account holds a credential: only a placeholder row says it has none. */
export function accountStored(account: ConnectionAccount): boolean {
  return account.hasCredential !== false;
}

/** Whether an account can serve requests now: it has a credential, it is not paused and needs no new sign-in. */
export function accountUsable(account: ConnectionAccount): boolean {
  return accountStored(account) && account.needsReauth !== true && account.paused !== true;
}

/** An engine provider row, the preset it came from, and (for a sign-in) its accounts. */
export type ConnectionState = {
  name: string;
  /** Where the connection sends requests; a plan's address Pointer does not offer makes it unusable (NOT_OFFERED_ENDPOINTS). */
  baseUrl?: string;
  disabled?: boolean;
  hasApiKey?: boolean;
  hasHeaders?: boolean;
  authMode?: string;
  /** The engine preset of the same id: how it connects ("key", "oauth", "forward", "local") and whether a key is optional. */
  preset?: { auth?: string; keyOptional?: boolean };
  /** For a sign-in: the accounts the engine has for it. */
  accounts?: readonly ConnectionAccount[];
  /** Whether the name is a Custom endpoint the owner added (see customEndpoint). */
  custom?: boolean;
};

/** How the engine says a provider signs in to an account: OAuth, or its ChatGPT connection ("forward"). */
const SIGN_IN_AUTH: ReadonlySet<string> = new Set(["oauth", "forward"]);

/** Whether the row signs in to an account rather than using a key. */
export function signInConnection(row: Pick<ConnectionState, "authMode" | "preset">): boolean {
  if (row.authMode !== undefined) return SIGN_IN_AUTH.has(row.authMode);
  return SIGN_IN_AUTH.has(row.preset?.auth ?? "");
}

/**
 * Whether a key connection is set up: it has a key or headers, needs none, is a server where a key is optional, or
 * is a Custom endpoint (its owner knows whether their server wants a key; many on a home network do not).
 */
export function keyConnectionReady(row: Pick<ConnectionState, "hasApiKey" | "hasHeaders" | "authMode" | "preset" | "custom">): boolean {
  return Boolean(row.custom || row.hasApiKey || row.hasHeaders || row.authMode === "none"
    || row.preset?.auth === "local" || row.preset?.keyOptional);
}

/**
 * The one rule for whether a connection can serve models, shared by the server's catalog and the web:
 * a provider Pointer does not offer (or at an address it does not offer) never; a disabled one never; a sign-in when at least one of its accounts is
 * usable; a key provider when it is set up; a Custom endpoint always (a key is its owner's choice).
 */
export function connectionUsable(row: ConnectionState): boolean {
  if (row.disabled) return false;
  const signIn = signInConnection(row);
  if (!row.custom && (!offered(row.name, signIn ? "sign-in" : "key") || !offeredEndpoint(row.name, row.baseUrl))) return false;
  if (signIn) return (row.accounts ?? []).some(accountUsable);
  return keyConnectionReady(row);
}
