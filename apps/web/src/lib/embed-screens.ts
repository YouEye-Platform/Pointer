/**
 * The screens Pointer's embedded UI offers a host (YouEye's Settings → AI), and the management API path prefixes those
 * screens call. `scripts/build-embed.mjs` writes both into the UI's `manifest.json` (`sections`, `api`), so a host
 * builds its menu and allows API paths from Pointer's own release instead of lists of its own. The embed's route table
 * (`src/embed/entry.tsx`) and the screens' `/api/…` calls are checked against this file (`embed-screens.test.ts`).
 * Contract: docs/shared-ui.md "Screens and API paths in the manifest".
 */

/** Icon names a host draws for a section: a fixed set (a host shows its default icon for a name it doesn't know). */
export const EMBED_ICONS = [
  "box", "chart", "clock", "eye", "flask", "key", "layers", "plug", "route", "search", "settings", "shield", "sparkles", "star",
] as const;
export type EmbedIcon = (typeof EMBED_ICONS)[number];

export type EmbedSection = {
  /** Stable id: lower case, digits and dashes. */
  id: string;
  /** The screen's path in the embed (one segment, `/<segment>`): a route of `entry.tsx`. */
  path: string;
  /** English message of the label; the manifest carries it in every interface language from Pointer's catalogues. */
  label: string;
  icon: EmbedIcon;
  /** Shown to administrators only. */
  admin?: boolean;
  /** Ascending; the host lists sections in this order. */
  order: number;
  /** Other paths whose screens belong to this section (a host marks the section current there). */
  also?: string[];
};

export const EMBED_SECTIONS: readonly EmbedSection[] = [
  { id: "models", path: "/models", label: "Models", icon: "box", order: 10 },
  { id: "providers", path: "/providers", label: "Providers", icon: "plug", order: 20, also: ["/connections"] },
  { id: "instances", path: "/instances", label: "Instances and keys", icon: "key", order: 30, also: ["/keys"] },
  { id: "groups", path: "/groups", label: "Model groups", icon: "layers", order: 40 },
  { id: "routing", path: "/routing", label: "Search and vision", icon: "eye", order: 50 },
  { id: "dashboard", path: "/dashboard", label: "Overview", icon: "chart", order: 60 },
  { id: "test-model", path: "/test-model", label: "Test model", icon: "flask", order: 70 },
  { id: "admin", path: "/admin", label: "AI administration", icon: "shield", admin: true, order: 80 },
];

/**
 * Management API path prefixes the embedded screens call through the host (`/api/<name>`). Never `/api/auth` (the
 * standalone sign-in; the host signs people in) or `/api/platform` (the host's own credential): hosts refuse both.
 */
export const EMBED_API: readonly string[] = [
  "/api/admin",
  "/api/catalog",
  "/api/connections",
  "/api/groups",
  "/api/instances",
  "/api/keys",
  "/api/provider-accounts",
  "/api/sources",
  "/api/stats",
  "/api/test-model",
];

export type ManifestSection = Omit<EmbedSection, "label"> & { label: Record<string, string> };

/** `sections` and `api` of the UI manifest, labels in every catalogue's language (English for a missing message). */
export function embedManifestScreens(catalogues: Record<string, Record<string, string>>) {
  const english = catalogues.en ?? {};
  const sections: ManifestSection[] = [...EMBED_SECTIONS].sort((a, b) => a.order - b.order).map(section => ({
    ...section,
    label: Object.fromEntries(Object.entries(catalogues).map(([locale, messages]) =>
      [locale, Object.hasOwn(messages, section.label) ? messages[section.label]
        : Object.hasOwn(english, section.label) ? english[section.label] : section.label])),
  }));
  return { sections, api: [...EMBED_API] };
}
