import type { MouseEvent } from "react";

/**
 * Go to a section of the page the click was in. A plain "#id" link does nothing inside YouEye, where the page lives in
 * a shadow root. `open` names a closed part of the section to open; the first field there gets the focus.
 */
export function jumpTo(event: MouseEvent<HTMLElement>, id: string, open?: string) {
  const root = event.currentTarget.getRootNode() as Document | ShadowRoot;
  const target = root.getElementById(id);
  if (!target) return;
  const part = open ? root.getElementById(open) : null;
  if (part instanceof HTMLDetailsElement) part.open = true;
  target.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  (part ?? target).querySelector<HTMLElement>("input, select, button, summary, a[href]")?.focus({ preventScroll: true });
}
