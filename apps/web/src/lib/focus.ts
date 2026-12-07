/** A ref that focuses a field on desktop only: on touch screens focusing opens the keyboard over the page. */
export function focusOnFinePointer(element: HTMLElement | null) {
  if (element && typeof window !== "undefined" && window.matchMedia("(pointer: fine)").matches) element.focus();
}
