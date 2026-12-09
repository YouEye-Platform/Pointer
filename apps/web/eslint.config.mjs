import nextCoreWebVitals from "eslint-config-next/core-web-vitals";
import nextTypeScript from "eslint-config-next/typescript";

// Next's own rules (core web vitals and TypeScript) as flat configs; TypeScript settings come from this app's
// tsconfig.json. `next build` does not lint: `pnpm lint` (part of `pnpm verify`) does.
const config = [
  { ignores: [".next/**", "out/**", "public/**", "test-results/**", "playwright-report/**", "next-env.d.ts"] },
  ...nextCoreWebVitals,
  ...nextTypeScript,
  {
    rules: {
      // A leading underscore marks a value taken out on purpose (a prop dropped before spreading the rest).
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_", ignoreRestSiblings: true }],
      // Screens load their data in effects keyed on what they show (the route's id), and leave out on purpose
      // the translator (a change of language must not reload a screen or reset a draft someone is typing) and
      // the load functions each render declares (as dependencies they would reload on every render).
      "react-hooks/exhaustive-deps": "off",
      // The same screens start each load in its effect: the effect marks the screen loading (and clears the last
      // error) before the request goes out, and resets local state (an open menu, a search box, a picked group)
      // when what the screen shows changes. That is the pattern this rule reports; without a data library to
      // take it over, moving each of those into event handlers or keyed remounts would change how every screen
      // loads, for no change anyone sees.
      "react-hooks/set-state-in-effect": "off",
    },
  },
  {
    // The modal remembers what had focus during its first render, before its own fields take focus in their
    // effects, so that closing it gives focus back; it also keeps the latest onClose in a ref for its key handler.
    // Both read or write a ref while rendering on purpose.
    files: ["src/components/Modal.tsx"],
    rules: { "react-hooks/refs": "off" },
  },
  {
    // usePointerTranslations returns the memoized translator with the locale it was made for attached; the
    // React Compiler, which this app does not use, cannot keep that memoization, which is all this rule says.
    files: ["src/lib/i18n.ts"],
    rules: { "react-hooks/preserve-manual-memoization": "off" },
  },
  {
    // Browser tests reach the fixture's hooks through `window`, which has no type for them.
    files: ["tests/**"],
    rules: { "@typescript-eslint/no-explicit-any": "off" },
  },
];

export default config;
