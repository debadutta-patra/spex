#!/usr/bin/env node
// `pnpm bundle:desktop`: builds this system's packages, whose kinds are in
// src-tauri/tauri.<linux|macos|windows>.conf.json. Arguments go to
// `tauri build`, e.g. `--target x86_64-apple-darwin` on an ARM Mac.
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const desktop = resolve(here, "..");
const node = (...args) => execFileSync(process.execPath, args, { cwd: desktop, stdio: "inherit" });

// The `spex-nus` sidecar serves NMRPipe jobs, which Windows does not run.
const sidecar = process.platform === "win32" ? [] : ["--config", "src-tauri/tauri.bundle.conf.json"];
const cli = createRequire(import.meta.url).resolve("@tauri-apps/cli/tauri.js");
node(cli, "build", ...sidecar, ...process.argv.slice(2));
if (process.platform === "linux") {
  node("scripts/fix-appimage-glycin.mjs");
}
