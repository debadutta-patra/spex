#!/usr/bin/env node
// Writes the licence notices of the libraries that a package of spex contains:
// the Rust crates linked into its programs, the npm packages in its interface
// and Rust's standard library. Most licences ask for their text and copyright
// lines to come with every copy.
//
// It reads the crates and packages of this checkout, so the notices always fit
// what is built. A licence that is not in ALLOWED stops the build: decide first
// whether spex can be passed on with it.
//
// Usage: node scripts/third-party-notices.mjs --out <folder> [--target <triple>] [--viewer]
//   --target  the system the package is for (default: this one)
//   --viewer  the notices of @spex/viewer instead of the desktop app's
//   --check   only reads and checks everything, for every system

import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export const NOTICES = "THIRD_PARTY_NOTICES.txt";
export const RUST_NOTICES = "RUST_STANDARD_LIBRARY.html";

/** Licences (SPDX) under which a library may be part of spex's packages. */
const ALLOWED = new Set([
  "0BSD",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "CC0-1.0",
  "ISC",
  "MIT",
  "MIT-0",
  // Its files stay under it; its source must be named, which every entry does.
  "MPL-2.0",
  "Unicode-3.0",
  "Unlicense",
  "Zlib",
]);
/** Crates that forgot their licence file → a crate of the same repository that has it. */
const TEXT_OF = { "alloc-stdlib": "alloc-no-stdlib" };
const WASM = "wasm32-unknown-unknown";
const SYSTEMS = [
  "x86_64-unknown-linux-gnu",
  "aarch64-apple-darwin",
  "x86_64-apple-darwin",
  "x86_64-pc-windows-msvc",
];
const LICENCE_FILE = /^(un)?licen[cs]e|^copying|^copyright|^notice/i;
const NOT_A_LICENCE = /\.(rs|js|ts|json|toml|py|sh|html)$/i;

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const run = (cmd, args) => execFileSync(cmd, args, { cwd: root, encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "inherit"] });
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.version < b.version ? -1 : 1);

/** Whether an SPDX expression leaves a choice of ALLOWED licences only. */
export function allowed(expression) {
  // Old crates write "MIT/Apache-2.0" for OR.
  const tokens = expression.replaceAll("/", " OR ").match(/[()]|[^\s()]+/g) ?? [];
  let at = 0;
  const one = () => {
    const token = tokens[at++];
    if (token === "(") {
      const inside = any();
      if (tokens[at++] !== ")") {
        throw new Error(`cannot read the licence "${expression}"`);
      }
      return inside;
    }
    if (tokens[at] === "WITH") {
      at += 2; // An exception only gives more freedom.
    }
    return ALLOWED.has(token);
  };
  const all = () => {
    let ok = one();
    while (tokens[at] === "AND") {
      at++;
      ok = one() && ok;
    }
    return ok;
  };
  const any = () => {
    let ok = all();
    while (tokens[at] === "OR") {
      at++;
      ok = all() || ok;
    }
    return ok;
  };
  const ok = any();
  if (at !== tokens.length) {
    throw new Error(`cannot read the licence "${expression}"`);
  }
  return ok;
}

/** The licence files of a package, also of code it brings along in subfolders. */
function licenceFiles(dir, depth = 3) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return depth > 0 && entry.name !== "node_modules" ? licenceFiles(file, depth - 1) : [];
    }
    return LICENCE_FILE.test(entry.name) && !NOT_A_LICENCE.test(entry.name) ? [file] : [];
  });
}

/** The crates linked into the workspace crates `names` for `target`. */
function crates(names, target, features = []) {
  const meta = JSON.parse(run("cargo", ["metadata", "--locked", "--format-version", "1", "--filter-platform", target, ...features]));
  const packages = new Map(meta.packages.map((p) => [p.id, p]));
  const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));
  const open = names.map((name) => {
    const found = meta.packages.find((p) => p.name === name && p.source === null);
    if (!found) {
      throw new Error(`no crate ${name} in the workspace`);
    }
    return found.id;
  });
  const seen = new Set();
  while (open.length > 0) {
    const id = open.pop();
    if (!seen.has(id)) {
      seen.add(id);
      // `kind: null` is a normal dependency; the others only build or test.
      open.push(...nodes.get(id).deps.filter((d) => d.dep_kinds.some((k) => k.kind === null)).map((d) => d.pkg));
    }
  }
  return [...seen]
    .map((id) => packages.get(id))
    .filter((p) => p.source !== null)
    .map((p) => ({
      name: p.name,
      version: p.version,
      licence: p.license,
      authors: p.authors,
      dir: path.dirname(p.manifest_path),
      url: `https://crates.io/crates/${p.name}/${p.version}`,
    }));
}

/** The npm packages that the package in `start` needs to run. */
function npmPackages(start) {
  const seen = new Map();
  const visit = (dir) => {
    for (const name of Object.keys(readJson(path.join(dir, "package.json")).dependencies ?? {})) {
      let at = dir;
      while (!existsSync(path.join(at, "node_modules", name, "package.json"))) {
        if (at === path.dirname(at)) {
          throw new Error(`${name}, which ${dir} needs, is not installed: run pnpm install`);
        }
        at = path.dirname(at);
      }
      const found = realpathSync(path.join(at, "node_modules", name));
      if (!seen.has(found)) {
        seen.set(found, readJson(path.join(found, "package.json")));
        visit(found);
      }
    }
  };
  visit(start);
  return [...seen]
    .filter(([, p]) => !p.name.startsWith("@spex/") && !p.name.startsWith("@types/"))
    .map(([dir, p]) => ({
      name: p.name,
      version: p.version,
      licence: p.license,
      authors: [typeof p.author === "string" ? p.author : p.author?.name].filter(Boolean),
      dir,
      url: `https://www.npmjs.com/package/${p.name}/v/${p.version}`,
    }));
}

function readText(file) {
  const bytes = readFileSync(file);
  const text = new TextDecoder("utf-8").decode(bytes);
  return (text.includes("\ufffd") ? new TextDecoder("latin1").decode(bytes) : text).replaceAll("\r\n", "\n").trim();
}

/** The licence texts of `library`. Some packages name a licence without its text. */
function texts(library, libraries) {
  const sibling = libraries.find((l) => l.name === TEXT_OF[library.name]);
  const files = licenceFiles((sibling ?? library).dir);
  if (files.length > 0) {
    return files.map(readText).filter(Boolean);
  }
  const who = library.authors.length > 0 ? library.authors.join(", ") : `the authors of ${library.name}`;
  if (/\bMIT\b/.test(library.licence)) {
    const [, permission] = readText(path.join(root, "LICENSE-MIT")).split(/^Copyright .*$/m);
    return [`MIT License\n\nCopyright (c) ${who}${permission.replace(/^\n?/, "\n")}`];
  }
  if (/\bMPL-2\.0\b/.test(library.licence)) {
    return [`Copyright (c) ${who}\n\nThis library is under the Mozilla Public License 2.0:\nhttps://www.mozilla.org/MPL/2.0/`];
  }
  if (/\bApache-2\.0\b/.test(library.licence)) {
    return [readText(path.join(root, "LICENSE-APACHE"))];
  }
  throw new Error(`${library.name} ${library.version} (${library.licence}) comes without a licence text`);
}

function check(libraries) {
  const refused = libraries.filter((l) => typeof l.licence !== "string" || !allowed(l.licence));
  if (refused.length > 0) {
    throw new Error(`not in ALLOWED: ${refused.map((l) => `${l.name} ${l.version} (${l.licence ?? "no licence"})`).join(", ")}`);
  }
}

/** The notices as text: first every library, then each licence text once. */
function format(what, libraries) {
  const rule = "=".repeat(78);
  /** Same text up to line breaks → the text and the libraries that carry it. */
  const groups = new Map();
  for (const library of libraries) {
    for (const text of texts(library, libraries)) {
      const key = text.replace(/\s+/g, " ");
      const group = groups.get(key) ?? { text, of: new Set() };
      group.of.add(`${library.name} ${library.version}`);
      groups.set(key, group);
    }
  }
  return [
    `Libraries in ${what}`,
    "",
    "spex itself is under the MIT licence or the Apache License 2.0, at your option.",
    "It contains the libraries below, each under its own licence. The address of",
    "each one leads to its source. The licence texts follow the list.",
    `Rust's standard library has its notices in ${RUST_NOTICES}.`,
    "",
    ...libraries.map((l) => `${l.name} ${l.version}\n    ${l.licence}\n    ${l.url}`),
    ...[...groups.values()].flatMap(({ text, of }) => ["", rule, [...of].join(", "), rule, "", text]),
    "",
  ].join("\n");
}

function collect(target, viewer) {
  const wasm = crates(["spex-core"], WASM, ["--manifest-path", "crates/spex-core/Cargo.toml", "--no-default-features", "--features", "wasm"]);
  const native = viewer ? [] : crates(["spex-desktop", "spex-conv"], target);
  // @spex/viewer leaves its npm packages to the application that installs it.
  const npm = viewer ? [] : npmPackages(path.join(root, "apps/desktop"));
  const unique = new Map([...native, ...wasm].map((c) => [c.url, c]));
  const libraries = [...[...unique.values()].sort(byName), ...npm.sort(byName)];
  check(libraries);
  return libraries;
}

/** Writes the notices into `out` and returns the paths of the files. */
export function writeNotices(out, { target, viewer = false } = {}) {
  const system = target ?? /^host: (.+)$/m.exec(run("rustc", ["-vV"]))[1];
  const libraries = collect(system, viewer);
  mkdirSync(out, { recursive: true });
  const files = [NOTICES, RUST_NOTICES, "LICENSE-MIT", "LICENSE-APACHE"].map((name) => path.join(out, name));
  writeFileSync(files[0], format(viewer ? "@spex/viewer" : `the spex app (${system})`, libraries));
  copyFileSync(path.join(run("rustc", ["--print", "sysroot"]).trim(), "share/doc/rust/COPYRIGHT-library.html"), files[1]);
  copyFileSync(path.join(root, "LICENSE-MIT"), files[2]);
  copyFileSync(path.join(root, "LICENSE-APACHE"), files[3]);
  console.log(`${path.relative(root, files[0])}: ${libraries.length} libraries`);
  return files;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: { out: { type: "string" }, target: { type: "string" }, viewer: { type: "boolean" }, check: { type: "boolean" } },
  });
  if (values.check) {
    for (const [what, target, viewer] of [...SYSTEMS.map((s) => [s, s, false]), ["@spex/viewer", undefined, true]]) {
      const libraries = collect(target, viewer);
      console.log(`${what}: ${libraries.length} libraries, ${format(what, libraries).length} characters`);
    }
  } else if (values.out) {
    writeNotices(path.resolve(values.out), values);
  } else {
    throw new Error("--out <folder> or --check is missing");
  }
}
