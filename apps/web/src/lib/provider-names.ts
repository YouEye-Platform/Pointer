'use client';
import { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import { appProviderLooks } from "./app-provider-icons";
import { providerLabelFrom, type Preset } from "./provider-inventory";

let presets: Promise<Preset[]> | null = null;
function loadPresets() {
  // The presets come with the engine and are the same for everyone; one request serves every screen.
  presets ??= api.get<{ providers: Preset[] }>("/api/connections/provider-presets").then(result => result.providers)
    .catch(() => { presets = null; return []; });
  return presets;
}

/** Turns a provider's engine name into the name people know ("openrouter" → "OpenRouter", "app-ollama" → "Ollama").
 *  Until the presets and the apps' names arrive, and for a provider without one, known names and the name as typed
 *  are used. */
export function useProviderLabel() {
  const list = useProviderPresets();
  const [apps, setApps] = useState<Record<string, string>>({});
  useEffect(() => {
    let live = true;
    void appProviderLooks().then(looks => { if (live && looks.names) setApps(looks.names); });
    return () => { live = false; };
  }, []);
  return useCallback((name: string) => Object.hasOwn(apps, name) ? apps[name]! : providerLabelFrom(list, name), [list, apps]);
}

/** The engine's provider presets, empty until they arrive. */
export function useProviderPresets() {
  const [list, setList] = useState<Preset[]>([]);
  useEffect(() => {
    let live = true;
    void loadPresets().then(rows => { if (live) setList(rows); });
    return () => { live = false; };
  }, []);
  return list;
}
