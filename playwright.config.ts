// Playwright: headless Chromium WebGL2 smoke tests (P0-04).
//
// WebGL backend, chosen by SPEX_WEBGL (default: swiftshader on CI, gpu elsewhere):
//   gpu          ANGLE on Vulkan with the GPU blocklist ignored: the real driver path.
//   swiftshader  ANGLE's CPU Vulkan implementation: deterministic and needs no GPU,
//                for hosted CI runners.
// Do not add --enable-features=Vulkan: with ANGLE on Vulkan it leaves headless
// Chromium without WebGL2.
//
// The tests start their own spex-server and Vite on dedicated ports, so they
// do not collide with `pnpm dev:server` / `pnpm dev:web`.
//
// SPEX_WEB=build (`pnpm test:e2e:build`) builds apps/web as it ships and runs
// the specs below on it: minified code, hashed asset and WASM URLs. The other
// specs need the debug handles and commit counter that only dev builds have.
// The build is served with the desktop app's content security policy: it is
// the same interface, and the desktop window cannot be driven from here.
import { existsSync } from "node:fs";
import path from "node:path";

import { defineConfig } from "@playwright/test";

import tauriConf from "./apps/desktop/src-tauri/tauri.conf.json" with { type: "json" };

const WEBGL_FLAGS = {
  gpu: ["--use-angle=vulkan", "--ignore-gpu-blocklist"],
  swiftshader: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
} as const;

type Backend = keyof typeof WEBGL_FLAGS;

const backend = (process.env.SPEX_WEBGL ?? (process.env.CI ? "swiftshader" : "gpu")) as Backend;
if (!(backend in WEBGL_FLAGS)) {
  throw new Error(`SPEX_WEBGL must be one of ${Object.keys(WEBGL_FLAGS).join(", ")}; got ${backend}`);
}

// NMRPipe-backed steps (SPEX_NMRPIPE=1) need spex-server to know where
// NMRPipe lives. Fail here, not deep inside a run step.
const NMRBASE = process.env.SPEX_NMRBASE;
if (process.env.SPEX_NMRPIPE === "1" && !(NMRBASE && path.isAbsolute(NMRBASE) && existsSync(NMRBASE))) {
  throw new Error(
    `SPEX_NMRPIPE=1 needs SPEX_NMRBASE set to an absolute NMRPipe folder (e.g. /softwares/nmrpipe); got ${NMRBASE ?? "nothing"}`,
  );
}

const PRODUCTION = process.env.SPEX_WEB === "build";
/** One spec each for WebGL2 drawing, the API with jobs, WASM, and the menus with dialogs. */
const PRODUCTION_SPECS = ["hello-plane", "conversion-workspace", "coupling-hsqc-trosy", "nmrdraw-plane-extract"].map((s) => `${s}.spec.ts`);

const SERVER_PORT = 8797;
const WEB_PORT = 5197;
const SERVER_URL = `http://127.0.0.1:${SERVER_PORT}`;
const WEB_URL = `http://127.0.0.1:${WEB_PORT}`;
/** @spex/canvas engine harness (packages/spex-canvas/harness), for e2e/canvas-engine.spec.ts. */
const CANVAS_HARNESS_PORT = 5198;
const root = __dirname;

export default defineConfig({
  testDir: "e2e",
  ...(PRODUCTION ? { testMatch: PRODUCTION_SPECS } : {}),
  snapshotPathTemplate: "{testDir}/__snapshots__/{testFilePath}/{arg}{ext}",
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: 1,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  expect: {
    toHaveScreenshot: {
      // One baseline serves both backends: GPU and SwiftShader differ only in
      // anti-aliasing at colour edges.
      maxDiffPixelRatio: 0.01,
      threshold: 0.2,
    },
  },
  use: {
    baseURL: WEB_URL,
    viewport: { width: 1024, height: 700 },
    deviceScaleFactor: 1,
    colorScheme: "dark",
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: `chromium-${backend}`,
      use: {
        browserName: "chromium",
        headless: true,
        launchOptions: { args: [...WEBGL_FLAGS[backend]] },
      },
      metadata: { webglBackend: backend },
    },
  ],
  webServer: [
    {
      command: "cargo run --quiet --locked -p spex-server",
      cwd: root,
      url: `${SERVER_URL}/api/v1/health`,
      env: {
        SPEX_ADDR: `127.0.0.1:${SERVER_PORT}`,
        SPEX_DATA_ROOT: path.join(root, "fixtures/golden"),
        ...(NMRBASE ? { SPEX_NMRBASE: NMRBASE } : {}),
      },
      // The first run compiles spex-server.
      timeout: 600_000,
      reuseExistingServer: !process.env.CI,
      stdout: "ignore",
      stderr: "pipe",
    },
    {
      // `vite preview` proxies /api like the dev server.
      command: PRODUCTION
        ? `npx vite build && npx vite preview --host 127.0.0.1 --port ${WEB_PORT} --strictPort`
        : `npx vite --host 127.0.0.1 --port ${WEB_PORT} --strictPort`,
      cwd: path.join(root, "apps/web"),
      url: WEB_URL,
      env: { SPEX_SERVER_URL: SERVER_URL, ...(PRODUCTION ? { SPEX_CSP: tauriConf.app.security.csp } : {}) },
      timeout: 120_000,
      reuseExistingServer: !process.env.CI,
    },
    {
      command: `npx vite packages/spex-canvas/harness --host 127.0.0.1 --port ${CANVAS_HARNESS_PORT} --strictPort`,
      cwd: root,
      url: `http://127.0.0.1:${CANVAS_HARNESS_PORT}`,
      timeout: 120_000,
      reuseExistingServer: !process.env.CI,
    },
  ],
});
