// @ts-check
import eslint from "@eslint/js";
import eslintPluginPrettierRecommended from "eslint-plugin-prettier/recommended";
import sonarjs from "eslint-plugin-sonarjs";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: ["eslint.config.mjs"],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  // SonarJS (bugs and code smells) for the core library and its tests only;
  // docs/ and examples/ have their own ESLint configs.
  {
    ...sonarjs.configs.recommended,
    files: ["src/**/*.ts", "test/**/*.ts"],
  },
  {
    files: ["src/**/*.ts", "test/**/*.ts"],
    rules: {
      // Public options re-validate untyped (JS) input at runtime, e.g.
      // `x === null` where the TypeScript type already excludes null.
      "sonarjs/different-types-comparison": "off",
      // `Address` and `TransactionHash` are documented aliases of `HexString`.
      "sonarjs/redundant-type-aliases": "off",
      // Covered by @typescript-eslint/no-unused-vars (with the `_` convention).
      "sonarjs/no-unused-vars": "off",
    },
  },
  {
    // Tests run local anvil nodes and fixtures: plain-HTTP localhost URLs,
    // fixed /tmp paths inside containers and test-only tools on PATH.
    files: ["test/**/*.ts"],
    rules: {
      "sonarjs/no-clear-text-protocols": "off",
      "sonarjs/publicly-writable-directories": "off",
      "sonarjs/no-os-command-from-path": "off",
      "sonarjs/file-permissions": "off",
    },
  },
  eslintPluginPrettierRecommended,
  {
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.jest,
      },
      sourceType: "commonjs",
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/no-floating-promises": "warn",
      "@typescript-eslint/no-unsafe-argument": "warn",
      "prettier/prettier": "error",
    },
  },
);
