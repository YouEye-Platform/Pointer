export type ConnectionAccount = {
  hasCredential?: boolean; isMain?: boolean; needsReauth?: boolean;
  paused?: boolean;
};

export function accountConnection(accounts: ConnectionAccount[]) {
  const configured = accounts.filter(account => account.hasCredential);
  if (!configured.length) return { setup: false, label: "Sign-in required" };
  if (configured.every(account => account.needsReauth)) return { setup: true, label: "Sign-in required" };
  if (configured.every(account => account.paused || account.needsReauth)) return { setup: true, label: "Paused" };
  return { setup: true, label: "Connected" };
}

/** How a connection label reads as state: connected is fine, paused/disabled is the owner's choice, the rest needs action. */
export function connectionTone(label?: string): "success" | "warning" | undefined {
  if (label === "Connected") return "success";
  if (label === "Paused" || label === "Disabled") return undefined;
  return "warning";
}

/** The one fix a connection label asks for, in words for a button. */
export function connectionFix(label?: string): string | undefined {
  if (label === "Sign-in required") return "Sign in";
  if (label === "Key required") return "Add a key";
  if (label === "Connection status unavailable") return "Check connection";
  return undefined;
}
