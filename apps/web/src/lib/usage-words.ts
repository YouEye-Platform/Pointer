import type { IconName, Tone } from "@/components/ui";

/** How a recorded request ended, in plain words (catalogue keys) with a tone and mark. The keys are the
 *  outcome codes the server records; the dashboard's outcome filter offers exactly these. */
export const OUTCOMES: Record<string, { text: string; tone: Tone; icon?: IconName }> = {
  success: { text: "Success", tone: "success" },
  upstream_error: { text: "Provider error", tone: "danger" },
  translation_error: { text: "Conversion failed", tone: "danger", icon: "alert" },
  timeout: { text: "Timed out", tone: "warning", icon: "clock" },
  incomplete_stream: { text: "Answer cut off", tone: "warning", icon: "alert" },
  client_abort: { text: "Cancelled", tone: undefined, icon: "x" },
};

/** An outcome code the screen does not know yet still reads as a word, never as the code. */
export function outcomeWords(code: string) {
  return OUTCOMES[code] ?? { text: "Failed", tone: "danger" as Tone };
}

const SOURCES: Record<string, string> = { proxy: "App", test: "Test" };

/** Where a request came from: an app through its key, or a test on the Test page. */
export function sourceWord(code: string) {
  return SOURCES[code] ?? "Other";
}

/** What a request through a model group's routing choice is recorded under: a choice, not a provider row. */
export const ROUTING_CHOICE_PROVIDER_ID = "group-routing";

/** Who answered a recorded request: the provider's name to show (`name`), or words (`text`, a catalogue key)
 *  for a group's routing choice and for a provider whose row is gone. A routing choice never reads as a
 *  removed provider. */
export function usageProvider(providerId: string | null | undefined, providerName: string | null | undefined): { name: string } | { text: string } {
  if (providerId === ROUTING_CHOICE_PROVIDER_ID) return { text: "Routing choice" };
  return providerName ? { name: providerName } : { text: "Removed provider" };
}
