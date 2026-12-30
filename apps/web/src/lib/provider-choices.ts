import { knownProvider, providerLabelFrom, type Preset } from "./provider-inventory";

/** One choice of where a direct model is served: a provider, or for an endpoint the person added, that one
 *  account (its address is the account's, so the account goes with the model). `value` tells choices apart. */
export type ProviderChoice = { value: string; providerId: string; providerAccountId?: string; label: string; custom: boolean };
/** A row of GET /api/provider-accounts, as far as the choices need it. */
export type ProviderAccountRow = {
  id: string; providerId: string; providerName: string; isBuiltin?: boolean | null; status?: string;
  displayName?: string; endpoint?: { mode?: string } | null;
};
type Presets = Array<Pick<Preset, "id" | "label" | "oauthProvider">>;

/** The places a model can be added from, from the person's active accounts: each known provider once, by its
 *  name; then custom endpoints, each account on its own by the name the person gave it (an OpenAI-, Anthropic-
 *  or Gemini-compatible endpoint has its own address per account), and any provider no preset knows. Each part
 *  in name order. `label` turns a provider's engine name into the name people know. */
export function providerChoices(accounts: ProviderAccountRow[], presets: Presets, locale = "en",
  label: (name: string) => string = (name) => providerLabelFrom(presets, name)): ProviderChoice[] {
  const choices = new Map<string, ProviderChoice>();
  for (const account of accounts) {
    // Only an active account routes requests.
    if (account.status && account.status !== "active") continue;
    if (account.endpoint?.mode === "required") {
      const value = `${account.providerId}\u0000${account.id}`;
      choices.set(value, { value, providerId: account.providerId, providerAccountId: account.id,
        label: account.displayName || label(account.providerName), custom: true });
      continue;
    }
    if (choices.has(account.providerId)) continue;
    // A provider added from one of Pointer's own provider definitions is known by its id; one the engine
    // found is known when a preset names it, or when an app on the box brings it.
    const custom = account.providerId.startsWith("custom-")
      || !(account.isBuiltin || account.providerName.startsWith("app-") || knownProvider(presets, account.providerName));
    choices.set(account.providerId, { value: account.providerId, providerId: account.providerId,
      label: label(account.providerName), custom });
  }
  const byName = new Intl.Collator(locale, { sensitivity: "base", numeric: true });
  return [...choices.values()].sort((left, right) =>
    Number(left.custom) - Number(right.custom) || byName.compare(left.label, right.label) || left.value.localeCompare(right.value));
}

/** How a saved model or group entry names where it is served: through an endpoint the person added, by that
 *  account's name (the address is the account's); else by the provider's name, followed by the account's when
 *  one is set. */
export function servedByLabel(row: { providerId: string; providerName?: string | null; providerAccountId?: string | null; providerAccountName?: string | null },
  accounts: ProviderAccountRow[], label: (name: string) => string): string {
  const provider = row.providerName ? label(row.providerName) : row.providerId;
  if (!row.providerAccountName) return provider;
  const account = accounts.find((candidate) => candidate.id === row.providerAccountId);
  const endpoint = account ? account.endpoint?.mode === "required" : row.providerId.startsWith("custom-");
  return endpoint ? row.providerAccountName : `${provider}, ${row.providerAccountName}`;
}
