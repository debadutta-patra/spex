#!/usr/bin/env node
// Builds the `spex-nus` stand-in (crates/spex-conv/src/bin/spex-nus.rs) in
// release mode and copies it to src-tauri/binaries/spex-nus-<target triple>,
// the name Tauri's `bundle.externalBin` expects (P1-34). Tauri installs it as
// `spex-nus` beside the app binary, where `spex_runner::env` looks for it.
//
// Run by tauri.bundle.conf.json's beforeBuildCommand, not beforeBundleCommand:
// tauri-build (the desktop crate's build.rs) copies every externalBin into
// target/<profile>/ while compiling, and fails if the file is missing, so the
// sidecar has to exist before cargo compiles spex-desktop.
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const srcTauri = resolve(here, "../src-tauri");
const repo = resolve(here, "../../..");

const host = /^host: (\S+)$/m.exec(execFileSync("rustc", ["-vV"], { encoding: "utf8" }))[1];
const triple = process.env.TAURI_ENV_TARGET_TRIPLE || host;

const args = ["build", "--release", "--locked", "-p", "spex-conv", "--bin", "spex-nus"];
if (triple !== host) args.push("--target", triple);
execFileSync("cargo", args, { cwd: repo, stdio: "inherit" });

const targetDir =
  process.env.CARGO_TARGET_DIR ? resolve(repo, process.env.CARGO_TARGET_DIR) : join(repo, "target");
const ext = triple.includes("windows") ? ".exe" : "";
const built = join(targetDir, ...(triple !== host ? [triple] : []), "release", `spex-nus${ext}`);
const dest = join(srcTauri, "binaries", `spex-nus-${triple}${ext}`);
mkdirSync(dirname(dest), { recursive: true });
copyFileSync(built, dest);
chmodSync(dest, 0o755);
console.log(`sidecar: ${dest}`);
