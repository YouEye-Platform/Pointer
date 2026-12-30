import { useEffect, useState } from "react";
import { api } from "./api";

type AppProviderLooks = { icons: Record<string, string>; names?: Record<string, string> };

/** How long one answer serves every row and list of a screen. An app installed since shows after it. */
const FRESH = 30_000;
let held: { at: number; looks: Promise<AppProviderLooks> } | null = null;

/** The icons and names of the providers that apps bring, for the signed-in person. */
export function appProviderLooks(): Promise<AppProviderLooks> {
  if (held && Date.now() - held.at < FRESH) return held.looks;
  const looks = api.get<AppProviderLooks>("/api/catalog/provider-icons")
    .catch(() => { held = null; return { icons: {} }; });
  held = { at: Date.now(), looks };
  return looks;
}

export function useAppProviderIcons(detail: object | null): ReadonlyMap<string, string> {
  const [icons, setIcons] = useState<ReadonlyMap<string, string>>(() => new Map());
  useEffect(() => {
    if (!detail) return;
    let active = true;
    void appProviderLooks().then(looks => { if (active) setIcons(new Map(Object.entries(looks.icons))); });
    return () => { active = false; };
  }, [detail]);
  return icons;
}
