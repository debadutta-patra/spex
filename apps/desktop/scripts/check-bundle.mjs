#!/usr/bin/env node
// Checks what `pnpm bundle:desktop` built: the AppImage is there, and the app
// unpacked from the .deb starts, finds its `spex-nus` sidecar beside it, stays
// up and ends when asked. Needs `dpkg-deb` and a display (`xvfb-run -a` on CI).
//
// Usage: node apps/desktop/scripts/check-bundle.mjs
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const START_MS = 30_000;
const STAY_MS = 5_000;
const STOP_MS = 10_000;

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const targetDir = process.env.CARGO_TARGET_DIR ? resolve(repo, process.env.CARGO_TARGET_DIR) : join(repo, "target");
const bundles = join(targetDir, "release", "bundle");

/** The one file ending in `suffix` in `bundle/<kind>`. */
function only(kind, suffix) {
  const dir = join(bundles, kind);
  const found = readdirSync(dir).filter((n) => n.endsWith(suffix));
  if (found.length !== 1) {
    throw new Error(`expected one ${suffix} in ${dir}, found ${found.length}: ${found.join(", ")}`);
  }
  const file = join(dir, found[0]);
  console.log(`${found[0]}: ${(statSync(file).size / 1e6).toFixed(1)} MB`);
  return file;
}

const wait = (ms) => new Promise((done) => setTimeout(done, ms));

const appImage = only("appimage", ".AppImage");
if (!(statSync(appImage).mode & 0o100)) {
  throw new Error(`${appImage} is not executable`);
}
const root = realpathSync(mkdtempSync(join(tmpdir(), "spex-deb-")));
let app;
try {
  execFileSync("dpkg-deb", ["-x", only("deb", ".deb"), root]);
  const bin = join(root, "usr", "bin");
  // Without these the app would look elsewhere for its sidecar and data.
  const env = { ...process.env };
  delete env.SPEX_NUS_BIN;
  env.SPEX_DATA_ROOT = join(repo, "fixtures", "golden");
  // No session bus: GTK and the window library ask the desktop portal for its
  // settings before the window opens, and where the portal is installed but
  // cannot start (CI has no desktop) they wait 30 s for an answer.
  env.DBUS_SESSION_BUS_ADDRESS = `unix:path=${join(root, "no-session-bus")}`;
  app = spawn(join(bin, "spex"), [], { env, stdio: ["ignore", "inherit", "pipe"] });
  let log = "";
  app.stderr.setEncoding("utf8").on("data", (text) => {
    log += text;
    process.stderr.write(text);
  });
  const ended = new Promise((done) => {
    app.on("exit", (code, signal) => done(`exit code ${code}, signal ${signal}`));
    app.on("error", (e) => done(e.message));
  });
  const sidecar = `spex-nus stand-in: ${join(bin, "spex-nus")}`;
  const deadline = Date.now() + START_MS;
  while (!log.includes(sidecar)) {
    const end = await Promise.race([ended, wait(200)]);
    if (end !== undefined || Date.now() > deadline) {
      throw new Error(`the app did not report "${sidecar}" (${end ?? `within ${START_MS / 1000} s`})`);
    }
  }
  const early = await Promise.race([ended, wait(STAY_MS)]);
  if (early !== undefined) {
    throw new Error(`the app ended on its own: ${early}`);
  }
  app.kill("SIGTERM");
  if ((await Promise.race([ended, wait(STOP_MS)])) === undefined) {
    throw new Error("the app did not end on SIGTERM");
  }
  console.log("the app starts, finds its sidecar, stays up and ends when asked");
} finally {
  if (app && app.exitCode === null && app.signalCode === null) {
    app.kill("SIGKILL");
  }
  rmSync(root, { recursive: true, force: true });
}
