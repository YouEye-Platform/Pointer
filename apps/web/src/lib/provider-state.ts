import { accountStored, accountUsable, type ConnectionAccount } from "@pointer/contracts/offered-providers";

export type { ConnectionAccount };

/** A sign-in connection's state from its accounts; "Connected" exactly when one is usable (the server's rule too). */
export function accountConnection(accounts: ConnectionAccount[]) {
  const configured = accounts.filter(accountStored);
  if (!configured.length) return { setup: false, label: "Sign-in required" };
  if (configured.some(accountUsable)) return { setup: true, label: "Connected" };
  if (configured.every(account => account.needsReauth)) return { setup: true, label: "Sign-in required" };
  return { setup: true, label: "Paused" };
}

export type KeyState = "refused" | "no_credit";

/** A key connection's state: it has what it needs, unless the provider's last answer said otherwise. */
export function keyConnection(ready: boolean, { keyState, hasApiKey }: { keyState?: KeyState | null; hasApiKey?: boolean }) {
  if (!ready) return { setup: false, label: "Key required" };
  if (keyState === "no_credit") return { setup: true, label: "Out of credit" };
  // A server that asks for a key where none is stored refuses the empty one.
  if (keyState === "refused") return { setup: true, label: hasApiKey === false ? "Key required" : "Key refused" };
  return { setup: true, label: "Connected" };
}

/** How a connection label reads as state: connected is fine, paused/disabled is the owner's choice (a stopped app is
 *  the app's), the rest needs action. */
export function connectionTone(label?: string): "success" | "warning" | undefined {
  if (label === "Connected") return "success";
  if (label === "Paused" || label === "Disabled" || label === "The app is stopped") return undefined;
  return "warning";
}

/** The one fix a connection label asks for, in words for a button. */
export function connectionFix(label?: string): string | undefined {
  if (label === "Sign-in required") return "Sign in";
  if (label === "Key required" || label === "Key refused") return "Add a key";
  if (label === "Connection status unavailable") return "Check connection";
  return undefined;
}
