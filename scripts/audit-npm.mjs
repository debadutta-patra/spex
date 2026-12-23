#!/usr/bin/env node
// Looks up every npm package of pnpm-lock.yaml and of the test host's
// package-lock.json (e2e/host) in the registry's advisories and fails when one
// is known to be vulnerable.
//
// `pnpm audit` would do, but it sends this repository's own package names and
// layout along. This request holds only the names and versions of the public
// packages (the endpoint `npm audit` uses).
//
// Usage: node scripts/audit-npm.mjs

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ENDPOINT = "https://registry.npmjs.org/-/npm/v1/security/advisories/bulk";
/** Advisories that do not apply here: GHSA id → why. Remove one when its package is updated. */
const IGNORED = {};

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const lock = readFileSync(path.join(root, "pnpm-lock.yaml"), "utf8");
const section = /^packages:\n([\s\S]*?)^snapshots:/m.exec(lock)?.[1] ?? "";
/** Name → versions in use. */
const packages = {};
let found = 0;
for (const [, name, version] of section.matchAll(/^ {2}'?((?:@[^/\s]+\/)?[^@\s']+)@([^\s'():]+)'?:$/gm)) {
  (packages[name] ??= []).push(version);
  found++;
}
// Every entry has one `resolution`: a changed lockfile format must not pass as "nothing found".
const expected = section.match(/^ {4}resolution:/gm)?.length ?? 0;
if (found === 0 || found !== expected) {
  throw new Error(`read ${found} of ${expected} packages from pnpm-lock.yaml: its format changed`);
}

// The built @spex/viewer is a file, not a package of the registry.
const host = JSON.parse(readFileSync(path.join(root, "e2e/host/package-lock.json"), "utf8")).packages;
for (const [place, { version, resolved }] of Object.entries(host)) {
  if (resolved?.startsWith("https://registry.npmjs.org/")) {
    const name = place.split("node_modules/").pop();
    const versions = (packages[name] ??= []);
    if (!versions.includes(version)) {
      versions.push(version);
      found++;
    }
  }
}

const res = await fetch(ENDPOINT, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(packages),
  signal: AbortSignal.timeout(60_000),
});
if (!res.ok) {
  throw new Error(`${ENDPOINT} answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
}

let open = 0;
for (const [name, advisories] of Object.entries(await res.json())) {
  for (const a of advisories) {
    const id = a.url.split("/").pop();
    const why = IGNORED[id];
    open += why ? 0 : 1;
    console.log(`${why ? "ignored" : a.severity}: ${name} ${packages[name].join(", ")} (affected: ${a.vulnerable_versions})\n  ${a.title}\n  ${a.url}${why ? `\n  ${why}` : ""}`);
  }
}
console.log(`${found} npm packages checked, ${open} open advisories`);
process.exitCode = open > 0 ? 1 : 0;
