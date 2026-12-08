import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { FlatCompat } from "@eslint/eslintrc";

// Next's own rules (core web vitals and TypeScript), read through the compatibility layer that
// eslint-config-next 15 still needs; TypeScript settings come from this app's tsconfig.json.
const compat = new FlatCompat({ baseDirectory: dirname(fileURLToPath(import.meta.url)) });

const config = [
  { ignores: [".next/**", "out/**", "public/**", "test-results/**", "playwright-report/**", "next-env.d.ts"] },
  ...compat.extends("next/core-web-vitals", "next/typescript"),
  {
    rules: {
      // A leading underscore marks a value taken out on purpose (a prop dropped before spreading the rest).
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_", ignoreRestSiblings: true }],
      // Screens load their data in effects keyed on what they show (the route's id), and leave out on purpose
      // the translator (a change of language must not reload a screen or reset a draft someone is typing) and
      // the load functions each render declares (as dependencies they would reload on every render).
      "react-hooks/exhaustive-deps": "off",
    },
  },
  {
    // Browser tests reach the fixture's hooks through `window`, which has no type for them.
    files: ["tests/**"],
    rules: { "@typescript-eslint/no-explicit-any": "off" },
  },
];

export default config;
