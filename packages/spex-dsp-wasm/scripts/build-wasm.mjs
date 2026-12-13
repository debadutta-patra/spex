// Builds spex-core's `wasm` feature into packages/spex-dsp-wasm/pkg/.
//
//   node scripts/build-wasm.mjs                   build (needs wasm-bindgen-cli)
//   node scripts/build-wasm.mjs --print-version   print the pinned CLI version
//
// The wasm-bindgen CLI must be exactly the version of the `wasm-bindgen`
// crate in Cargo.lock (the two share an ABI); CI reads it with
// --print-version. pkg/ is git-ignored (docs/specs/P1_COMPLETION.md, D2).
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const pkgDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const root = join(pkgDir, "../..");
const outDir = join(pkgDir, "pkg");

function pinnedVersion() {
  const lock = readFileSync(join(root, "Cargo.lock"), "utf8");
  const m = /\[\[package\]\]\nname = "wasm-bindgen"\nversion = "([^"]+)"/.exec(lock);
  if (!m) throw new Error("wasm-bindgen is not in Cargo.lock");
  return m[1];
}

const version = pinnedVersion();
if (process.argv.includes("--print-version")) {
  console.log(version);
  process.exit(0);
}

let installed = "";
try {
  installed = execFileSync("wasm-bindgen", ["--version"], { encoding: "utf8" }).trim();
} catch {
  // Not on PATH; reported below.
}
if (installed !== `wasm-bindgen ${version}`) {
  console.error(
    `build:wasm needs wasm-bindgen-cli ${version} (Cargo.lock), found: ${installed || "none"}.\n` +
      `Install it with: cargo install wasm-bindgen-cli --version ${version} --locked`,
  );
  process.exit(1);
}

// `cargo rustc --crate-type cdylib` instead of a `[lib] crate-type` entry,
// so native builds of spex-core do not also produce a shared library.
const cargoArgs = [
  "rustc",
  "--locked",
  "-p",
  "spex-core",
  "--lib",
  "--crate-type",
  "cdylib",
  "--release",
  "--no-default-features",
  "--features",
  "wasm",
  "--target",
  "wasm32-unknown-unknown",
  "--message-format=json-render-diagnostics",
];
console.log(`cargo ${cargoArgs.join(" ")}`);
const messages = execFileSync("cargo", cargoArgs, {
  cwd: root,
  encoding: "utf8",
  stdio: ["ignore", "pipe", "inherit"],
  maxBuffer: 64 * 1024 * 1024,
});
let wasmFile;
for (const line of messages.split("\n")) {
  if (!line.startsWith("{")) continue;
  const msg = JSON.parse(line);
  if (msg.reason === "compiler-artifact" && msg.target?.name === "spex_core") {
    wasmFile = msg.filenames.find((f) => f.endsWith(".wasm")) ?? wasmFile;
  }
}
if (!wasmFile) throw new Error("cargo produced no spex_core.wasm");

rmSync(outDir, { recursive: true, force: true });
const bindgenArgs = ["--target", "web", "--out-dir", outDir, "--out-name", "spex_dsp", wasmFile];
console.log(`wasm-bindgen ${bindgenArgs.join(" ")}`);
execFileSync("wasm-bindgen", bindgenArgs, { stdio: "inherit" });
console.log(`@spex/dsp-wasm: wrote ${outDir}`);
