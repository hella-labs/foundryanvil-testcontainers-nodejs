// @ts-check
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import eslint from "@eslint/js";
import n from "eslint-plugin-n";
import eslintPluginPrettierRecommended from "eslint-plugin-prettier/recommended";
import globals from "globals";
import tseslint from "typescript-eslint";

/**
 * eslint-plugin-n's rules without its languageOptions: the package has no
 * "type", so the preset would parse every file (ESM .ts/.mjs too) as CommonJS.
 */
const nRules = (preset) =>
  Object.fromEntries(
    Object.entries(n.configs[preset]).filter(
      ([key]) => key !== "languageOptions",
    ),
  );

export default tseslint.config(
  {
    ignores: ["node_modules", ".docusaurus", "build", "coverage"],
  },
  eslint.configs.recommended,
  {
    files: ["**/*.{ts,tsx,mts}"],
    extends: [...tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: path.dirname(fileURLToPath(import.meta.url)),
      },
    },
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/no-floating-promises": [
        "error",
        {
          // node:test's describe/it return promises the runner awaits itself.
          allowForKnownSafeCalls: [
            { from: "package", package: "node:test", name: ["describe", "it"] },
          ],
        },
      ],
      "@typescript-eslint/consistent-type-imports": "error",
    },
  },
  {
    languageOptions: {
      globals: { ...globals.node, ...globals.browser },
    },
  },
  // eslint-plugin-n (Node.js) for the code Node runs: build plugins, scripts,
  // tests and the site config (src/ is browser code).
  {
    ...nRules("flat/recommended-module"),
    files: [
      "plugins/**/*.{ts,mts}",
      "scripts/**/*.{ts,mts}",
      "test/**/*.{ts,mts}",
      "*.{ts,mts,mjs}",
    ],
  },
  {
    // tsc resolves TypeScript imports.
    files: ["**/*.{ts,tsx,mts}"],
    rules: { "n/no-missing-import": "off" },
  },
  eslintPluginPrettierRecommended,
);
