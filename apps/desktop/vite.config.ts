/// <reference types="vitest/config" />
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

import { commitDefine } from "../../scripts/build-commit.mjs";

// Frontend for the Tauri v2 shell. The port must match `build.devUrl` in
// src-tauri/tauri.conf.json; TAURI_DEV_HOST is set by `tauri dev` for mobile/remote targets.
const host = process.env.TAURI_DEV_HOST;

export default defineConfig({
  plugins: [react()],
  define: commitDefine(),
  // Keep Rust compiler output visible in the `tauri dev` terminal.
  clearScreen: false,
  server: {
    port: 5174,
    strictPort: true,
    host: host ?? false,
    ...(host ? { hmr: { protocol: "ws", host, port: 5175 } } : {}),
    watch: { ignored: ["**/src-tauri/**"] },
  },
  envPrefix: ["VITE_", "TAURI_ENV_*"],
  build: {
    target: "es2022",
    sourcemap: Boolean(process.env.TAURI_ENV_DEBUG),
  },
  test: {
    include: ["src/**/*.test.{ts,tsx}"],
    environment: "node",
  },
});
