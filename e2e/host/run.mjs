// Tests <SpexViewer /> as another application gets it:
//
//   node e2e/host/run.mjs [Playwright arguments]     (after `pnpm build:wasm`)
//
// Builds the package and spex-server, installs the package into the small
// application of this folder with npm, builds that, and runs host.spec.ts.
// The application uses no source of this repository.
import { execFileSync } from "node:child_process";
import { copyFileSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const windows = process.platform === "win32";
const run = (cwd, program, ...args) =>
  execFileSync(windows && program !== "cargo" ? `${program}.cmd` : program, args, { cwd, stdio: "inherit", shell: windows });

// The package is built anew each time, so the lock file cannot hold its
// checksum: with one, `npm ci` would refuse the next build.
const lock = JSON.parse(readFileSync(path.join(here, "package-lock.json"), "utf8"));
if (lock.packages["node_modules/@spex/viewer"].integrity) {
  throw new Error('remove the "integrity" of @spex/viewer from e2e/host/package-lock.json');
}

const viewer = path.join(root, "packages/spex-viewer");
run(viewer, "node", "scripts/package.mjs");
run(root, "cargo", "build", "--quiet", "--locked", "-p", "spex-server");
const [tgz] = readdirSync(path.join(viewer, "dist")).filter((name) => name.endsWith(".tgz"));
copyFileSync(path.join(viewer, "dist", tgz), path.join(here, "spex-viewer.tgz"));

run(here, "npm", "ci", "--ignore-scripts", "--no-audit", "--no-fund");
run(here, "npx", "tsc");
run(here, "npx", "vite", "build", "--logLevel", "warn");
run(root, "npx", "playwright", "test", "-c", "e2e/host", ...process.argv.slice(2));
