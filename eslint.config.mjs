// @ts-check
import eslint from "@eslint/js";
import jest from "eslint-plugin-jest";
import n from "eslint-plugin-n";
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
  // eslint-plugin-jest: Jest best practices and common test mistakes.
  {
    ...jest.configs["flat/recommended"],
    files: ["test/**/*.test.ts"],
  },
  {
    ...jest.configs["flat/style"],
    files: ["test/**/*.test.ts"],
  },
  // eslint-plugin-n (Node.js): APIs and syntax missing from the oldest Node in
  // `engines` (>=22), imports of missing or unlisted packages, src/ importing
  // devDependencies (src/ is checked as the published dist/), process.exit().
  {
    ...n.configs["flat/recommended"],
    files: ["src/**/*.ts", "test/**/*.ts", "scripts/**/*.{ts,mjs,cjs}"],
    settings: {
      n: {
        tryExtensions: [".ts", ".js", ".json"],
        convertPath: { "src/**/*.ts": ["^src/(.+)\\.ts$", "dist/$1.js"] },
      },
    },
  },
  {
    // tsc resolves TypeScript imports (bundler resolution: extensionless and
    // directory imports, which the plugin's ESM resolver rejects).
    files: ["**/*.ts"],
    rules: { "n/no-missing-import": "off" },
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
  // Root scripts are plain Node (ESM .mjs, CommonJS .cjs, type-stripped .ts)
  // outside tsconfig.json: no type-aware rules.
  {
    files: ["scripts/**/*.{ts,mjs,cjs}"],
    ...tseslint.configs.disableTypeChecked,
    languageOptions: {
      sourceType: "module",
      parserOptions: { projectService: false, program: null },
    },
  },
  {
    files: ["scripts/**/*.cjs"],
    languageOptions: { sourceType: "commonjs" },
    rules: { "@typescript-eslint/no-require-imports": "off" },
  },
);
