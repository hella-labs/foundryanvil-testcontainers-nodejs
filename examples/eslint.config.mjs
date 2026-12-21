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
  { ignores: ["node_modules", ".npm-link", "coverage"] },
  eslint.configs.recommended,
  {
    files: ["**/*.ts"],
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
      "@typescript-eslint/no-floating-promises": "error",
    },
  },
  {
    languageOptions: {
      globals: { ...globals.node, ...globals.jest },
    },
  },
  // eslint-plugin-n (Node.js): APIs and syntax missing from the oldest Node in
  // `engines` (>=22), imports of missing or unlisted packages, process.exit().
  { ...nRules("flat/recommended-module"), files: ["**/*.{ts,mjs}"] },
  { ...nRules("flat/recommended-script"), files: ["**/*.cjs"] },
  {
    // tsc resolves TypeScript imports (extensionless, directories).
    files: ["**/*.ts"],
    rules: { "n/no-missing-import": "off" },
  },
  {
    files: ["**/*.cjs"],
    languageOptions: { sourceType: "commonjs" },
  },
  eslintPluginPrettierRecommended,
);
