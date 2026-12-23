// Flat ESLint config for the spex pnpm workspace.
//
// Besides normal TypeScript linting, this enforces the module dependency
// matrix from AGENTS.md section 3, so a forbidden import fails `pnpm lint`
// instead of waiting for review.
import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

/** Build a `no-restricted-imports` rule from a list of forbidden packages. */
function forbid(paths, { typeOnly = [] } = {}) {
  return [
    "error",
    {
      paths: [
        ...paths.map((name) => ({
          name,
          message: `'${name}' is forbidden in this package by the AGENTS.md dependency matrix.`,
        })),
        ...typeOnly.map((name) => ({
          name,
          allowTypeImports: true,
          message: `Only type imports from '${name}' are allowed in this package (AGENTS.md dependency matrix).`,
        })),
      ],
      patterns: [...paths, ...typeOnly].map((name) => ({
        group: [`${name}/*`],
        message: `'${name}' is restricted in this package by the AGENTS.md dependency matrix.`,
      })),
    },
  ];
}

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/target/**",
      "**/src/generated/**",
      "apps/desktop/src-tauri/gen/**",
      "fixtures/**",
      "packages/spex-dsp-wasm/pkg/**",
      "playwright-report/**",
      "test-results/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.{ts,tsx}"],
    languageOptions: { globals: { ...globals.browser } },
    rules: {
      // The plain rule cannot see `import type`; the TS-aware one below replaces it.
      "no-restricted-imports": "off",
    },
  },
  {
    files: ["*.{js,mjs,cjs}", "**/*.config.{js,mjs,ts}", "**/scripts/**/*.{js,mjs}", "e2e/host/*.mjs"],
    languageOptions: { globals: { ...globals.node } },
  },
  {
    files: ["packages/spex-ui/**/*.{ts,tsx}", "apps/*/src/**/*.{ts,tsx}"],
    plugins: { "react-hooks": reactHooks },
    rules: reactHooks.configs.recommended.rules,
  },

  // ---- AGENTS.md section 3: module dependency matrix ----
  {
    files: ["packages/spex-protocol/**/*.ts"],
    rules: {
      // @tauri-apps/api is reached only through the lazily imported generated
      // bindings (src/generated/tauri.ts), never directly.
      "@typescript-eslint/no-restricted-imports": forbid([
        "react",
        "react-dom",
        "zustand",
        "@tauri-apps/api",
        "@spex/canvas",
        "@spex/ui",
        "@spex/dsp-wasm",
      ]),
    },
  },
  {
    files: ["packages/spex-dsp-wasm/**/*.ts"],
    rules: {
      // Pure DSP: no UI, rendering or transport packages.
      "@typescript-eslint/no-restricted-imports": forbid([
        "react",
        "react-dom",
        "zustand",
        "@tauri-apps/api",
        "@spex/protocol",
        "@spex/canvas",
        "@spex/ui",
      ]),
    },
  },
  {
    files: ["packages/spex-canvas/**/*.ts"],
    rules: {
      "@typescript-eslint/no-restricted-imports": forbid(
        ["react", "react-dom", "zustand", "@tauri-apps/api", "@spex/ui"],
        { typeOnly: ["@spex/protocol"] },
      ),
    },
  },
  {
    files: ["packages/spex-ui/**/*.{ts,tsx}"],
    rules: {
      // UI receives a SpectrumDataProvider; choosing the adapter is the app's job.
      "@typescript-eslint/no-restricted-imports": forbid([
        "@tauri-apps/api",
        "@spex/protocol/http",
        "@spex/protocol/tauri",
      ]),
      "no-restricted-globals": [
        "error",
        {
          name: "fetch",
          message: "All backend I/O must go through the injected SpectrumDataProvider.",
        },
        {
          name: "WebSocket",
          message: "All backend I/O must go through the injected SpectrumDataProvider.",
        },
      ],
    },
  },
  {
    files: ["packages/spex-viewer/src/**/*.{ts,tsx}"],
    rules: {
      // The package for other applications: re-exports only, HTTP only.
      "@typescript-eslint/no-restricted-imports": forbid(["@tauri-apps/api", "@spex/protocol/tauri", "@spex/canvas"]),
      "no-restricted-globals": ["error", "fetch", "WebSocket"],
    },
  },
  {
    files: ["apps/web/**/*.{ts,tsx}"],
    rules: {
      // The web shell uses HttpDataProvider only, and never draws with WebGL2 itself.
      "@typescript-eslint/no-restricted-imports": forbid([
        "@tauri-apps/api",
        "@spex/protocol/tauri",
        "@spex/canvas",
      ]),
    },
  },
  {
    files: ["apps/desktop/src/**/*.{ts,tsx}"],
    rules: {
      // Tauri access goes through TauriDataProvider in @spex/protocol.
      "@typescript-eslint/no-restricted-imports": forbid(["@spex/protocol/http", "@spex/canvas"]),
    },
  },
);
