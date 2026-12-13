// Seeds a stopped engine home with stand-in sign-ins (dummy tokens, no real sign-in) through the pinned engine's
// own credential stores, as an older Pointer release would have left them. Runs with the engine's environment.
const root = import.meta.resolve("@bitkyc08/opencodex");
const { saveCredential } = await import(new URL("./oauth/store.ts", root).href);
const { saveCodexAccountCredential } = await import(new URL("./codex/account-store.ts", root).href);
const hour = Date.now() + 3_600_000;
await saveCredential("anthropic", { access: "fixture-sign-in-access", refresh: "fixture-sign-in-refresh", expires: hour }, { preserveIdentityless: true });
saveCodexAccountCredential("fixture-chatgpt", { accessToken: "fixture-chatgpt-access", refreshToken: "fixture-chatgpt-refresh",
  expiresAt: hour, chatgptAccountId: "fixture-chatgpt-account" }, { validationPending: true });
process.exit(0);
