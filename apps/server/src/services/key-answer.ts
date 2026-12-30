/** What a provider's answer says about the key it was asked with. */

export const KEY_STATES = ["refused", "no_credit"] as const;
export type KeyState = typeof KEY_STATES[number];

const REFUSED = new Set(["invalid_api_key", "authentication_error"]);
/** Some answer 400 to a wrong key, and only say so. */
const REFUSED_WORDS = /\b(?:api[ _]key not valid|(?:incorrect|invalid) api[ _]key|api_key_invalid)\b/i;

export const saysKeyRefused = (message: unknown) => typeof message === "string" && REFUSED_WORDS.test(message);

/** What an answer says about the key: null for a good one, undefined when it says nothing. */
export function keyStateOf(status: number, said: { code?: string | null; message?: string | null } = {}): KeyState | null | undefined {
  if (said.code === "insufficient_quota" || status === 402) return "no_credit";
  if (status === 401 || said.code && REFUSED.has(said.code) || status === 400 && saysKeyRefused(said.message)) return "refused";
  return status >= 200 && status < 300 ? null : undefined;
}
