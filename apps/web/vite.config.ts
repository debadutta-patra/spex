/// <reference types="vitest/config" />
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

import { commitDefine } from "../../scripts/build-commit.mjs";

// Standalone web shell. In dev, /api (HTTP + WebSocket) is proxied to spex-server,
// so the app always talks to its own origin, as it will when served by spex-server.
const spexServer = process.env.SPEX_SERVER_URL ?? "http://127.0.0.1:8787";

// The production-build tests set this to the desktop app's policy
// (playwright.config.ts), so what it would block fails there.
const csp = process.env.SPEX_CSP;

export default defineConfig({
  plugins: [react()],
  define: commitDefine(),
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": { target: spexServer, ws: true },
    },
  },
  preview: { port: 4173, strictPort: true, headers: csp ? { "Content-Security-Policy": csp } : {} },
  build: { target: "es2022", sourcemap: true },
  test: {
    include: ["src/**/*.test.{ts,tsx}"],
    environment: "node",
  },
});
