#!/usr/bin/env node
// Makes the icon files the bundles need (tauri.conf.json's `bundle.icon`)
// from src-tauri/icons/icon.svg, and leaves out the phone and Microsoft Store
// ones `tauri icon` makes too. Run it after changing the SVG and commit the result.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const srcTauri = resolve(dirname(fileURLToPath(import.meta.url)), "../src-tauri");
const cli = createRequire(import.meta.url).resolve("@tauri-apps/cli/tauri.js");
const out = mkdtempSync(join(tmpdir(), "spex-icons-"));
try {
  execFileSync(process.execPath, [cli, "icon", join(srcTauri, "icons", "icon.svg"), "-o", out], { stdio: "inherit" });
  const { bundle } = JSON.parse(readFileSync(join(srcTauri, "tauri.conf.json"), "utf8"));
  for (const icon of bundle.icon) {
    copyFileSync(join(out, icon.replace(/^icons\//, "")), join(srcTauri, icon));
  }
} finally {
  rmSync(out, { recursive: true, force: true });
}
