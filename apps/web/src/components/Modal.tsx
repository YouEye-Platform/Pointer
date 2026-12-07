"use client";
import { usePointerTranslations } from "@/lib/i18n";


import { useEffect, useRef } from "react";
import { Icon } from "./ui";

export function Modal({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const translateInterface = usePointerTranslations();

  const layerRef = useRef<HTMLDialogElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const capturedFocus = useRef(false);
  if (!capturedFocus.current && typeof document !== "undefined") {
    let focused = document.activeElement;
    while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
    previousFocus.current = focused as HTMLElement | null;
    capturedFocus.current = true;
  }
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    // A modal <dialog> opens in the browser's top layer: above the page that embeds Pointer (its header
    // included), whatever stacking context or containment the embedding host sets around Pointer.
    const layer = layerRef.current;
    if (layer && !layer.open) layer.showModal();
    const dialog = dialogRef.current;
    const scope = dialog?.getRootNode() as Document | ShadowRoot;
    const previous = previousFocus.current;
    const focusable = () => Array.from(dialog?.querySelectorAll<HTMLElement>(
      'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    ) ?? []);
    focusable()[0]?.focus();

    function onKeyDown(event: KeyboardEvent) {
      if (dialog && !event.composedPath().includes(dialog)) return;
      if (event.key === "Escape") {
        event.preventDefault(); // the dialog closes through onClose, not on its own
        onCloseRef.current();
      }
      if (event.key !== "Tab") return;
      const elements = focusable();
      if (elements.length === 0) return;
      const first = elements[0];
      const last = elements[elements.length - 1];
      if (event.shiftKey && scope?.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && scope?.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      if (layer?.open) layer.close();
      previous?.focus();
    };
  }, []);

  return (
    <dialog ref={layerRef} className="modal-layer" aria-labelledby="modal-title"
      onCancel={(event) => { event.preventDefault(); onCloseRef.current(); }}>
    <div className="modal-backdrop" onClick={onClose}>
      <div
        ref={dialogRef}
        className="modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <h2 id="modal-title">{title}</h2>
          <button type="button" className="icon-button" onClick={onClose} aria-label={translateInterface("Close dialog")}>
            <Icon name="x" /></button>
        </div>
        {children}
      </div>
    </div>
    </dialog>
  );
}
