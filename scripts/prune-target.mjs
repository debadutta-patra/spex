#!/usr/bin/env node
// Keeps the Cargo target directory from growing without bound.
//
// Cargo writes one folder per build unit, named by a hash of its features,
// flags and dependency versions (target/<profile>/build/<crate>/<hash>/ and
// target/<profile>/incremental/<crate>-<hash>/). When any of those change, a
// new folder appears and the old one is never deleted. This script:
//   1. deletes unit folders nothing has written to for --days (default 7);
//   2. runs `cargo clean` if target/ is still bigger than --max-gb (default 20;
//      0 turns this off, for callers that may race a running build).
// Deleting a folder Cargo still wants only costs a rebuild of that unit.
//
// Usage: node scripts/prune-target.mjs [--days N] [--max-gb N] [--dry-run]

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  if (i === -1) return fallback;
  const v = Number(args[i + 1]);
  if (!Number.isFinite(v) || v < 0) throw new Error(`${name} needs a non-negative number`);
  return v;
};
const days = opt("--days", 7);
const maxGb = opt("--max-gb", 20);
const dryRun = args.includes("--dry-run");

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const target = process.env.CARGO_TARGET_DIR
  ? path.resolve(process.env.CARGO_TARGET_DIR)
  : path.join(root, "target");
const cutoff = Date.now() - days * 86_400_000;

const dirs = (p) => {
  try {
    return readdirSync(p, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => path.join(p, d.name));
  } catch {
    return [];
  }
};

// Newest mtime of a folder and its direct children (Cargo rewrites files in
// out/ and in the folder itself, not deeper).
const lastWrite = (p) => {
  let t = statSync(p).mtimeMs;
  for (const e of readdirSync(p, { withFileTypes: true })) {
    try {
      t = Math.max(t, statSync(path.join(p, e.name)).mtimeMs);
    } catch {
      // vanished mid-scan
    }
  }
  return t;
};

const sizeBytes = (p) => {
  if (!existsSync(p)) return 0;
  // `du` is far faster than walking millions of files from Node.
  const out = execFileSync("du", ["-sk", p], { encoding: "utf8" });
  return Number(out.split(/\s/)[0]) * 1024;
};

// Profile folders: target/debug, target/release, target/<triple>/<profile>.
const profiles = [];
for (const d of dirs(target)) {
  if (existsSync(path.join(d, "build")) || existsSync(path.join(d, "incremental"))) {
    profiles.push(d);
  } else {
    for (const sub of dirs(d)) {
      if (existsSync(path.join(sub, "build")) || existsSync(path.join(sub, "incremental"))) {
        profiles.push(sub);
      }
    }
  }
}

const stale = [];
for (const prof of profiles) {
  for (const crate of dirs(path.join(prof, "build"))) {
    for (const unit of dirs(crate)) if (lastWrite(unit) < cutoff) stale.push(unit);
  }
  for (const unit of dirs(path.join(prof, "incremental"))) {
    if (lastWrite(unit) < cutoff) stale.push(unit);
  }
}

const gb = (b) => (b / 1024 ** 3).toFixed(1);
const before = sizeBytes(target);
for (const p of stale) {
  if (dryRun) console.log(`would remove ${path.relative(root, p)}`);
  else rmSync(p, { recursive: true, force: true });
}
const after = dryRun ? before : sizeBytes(target);
console.log(
  `prune-target: ${dryRun ? "would remove" : "removed"} ${stale.length} unit folder(s) older than ${days} day(s); target/ ${gb(before)} GB -> ${gb(after)} GB`,
);

if (maxGb > 0 && after > maxGb * 1024 ** 3) {
  if (dryRun) {
    console.log(`prune-target: target/ is over ${maxGb} GB; would run cargo clean`);
  } else {
    console.log(`prune-target: target/ is over ${maxGb} GB; running cargo clean`);
    execFileSync("cargo", ["clean"], { cwd: root, stdio: "inherit" });
  }
}
