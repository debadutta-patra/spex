#!/usr/bin/env node
// `pnpm bundle:desktop`: builds this system's packages, whose kinds are in
// src-tauri/tauri.<linux|macos|windows>.conf.json. Arguments go to
// `tauri build`, e.g. `--target x86_64-apple-darwin` on an ARM Mac.
//
// Every package gets the licences of spex and of the libraries in it
// (scripts/third-party-notices.mjs): in /usr/share/doc/spex on Linux, in
// `licenses` among the app's resources on macOS and Windows.
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { writeNotices } from "../../../scripts/third-party-notices.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const desktop = resolve(here, "..");
const node = (...args) => execFileSync(process.execPath, args, { cwd: desktop, stdio: "inherit" });

const { target } = parseArgs({ options: { target: { type: "string", short: "t" } }, strict: false }).values;

/** Tauri's settings that put `files` into the packages of this system. */
function withNotices(files) {
  const into = (dir) => Object.fromEntries(files.map((file) => [`${dir}/${basename(file)}`, file]));
  if (process.platform !== "linux") {
    return { resources: Object.fromEntries(files.map((file) => [file, `licenses/${basename(file)}`])) };
  }
  const doc = into("/usr/share/doc/spex");
  // The AppImage brings system libraries along. Their own notices, which
  // linuxdeploy adds, name the full texts in this folder of Debian and Ubuntu.
  const common = "/usr/share/common-licenses";
  const texts = existsSync(common) ? readdirSync(common).map((name) => [join(common, name), realpathSync(join(common, name))]) : [];
  return { linux: { deb: { files: doc }, rpm: { files: doc }, appimage: { files: { ...doc, ...Object.fromEntries(texts) } } } };
}

const notices = resolve(desktop, "../../target/notices");
mkdirSync(notices, { recursive: true });
const config = join(notices, "tauri.notices.conf.json");
writeFileSync(config, JSON.stringify({ bundle: withNotices(writeNotices(notices, { target })) }, null, 2));

// The `spex-nus` sidecar serves NMRPipe jobs, which Windows does not run.
const sidecar = process.platform === "win32" ? [] : ["--config", "src-tauri/tauri.bundle.conf.json"];
const cli = createRequire(import.meta.url).resolve("@tauri-apps/cli/tauri.js");
node(cli, "build", ...sidecar, "--config", config, ...process.argv.slice(2));
if (process.platform === "linux") {
  node("scripts/fix-appimage-glycin.mjs");
}
