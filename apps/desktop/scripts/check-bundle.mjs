#!/usr/bin/env node
// Checks what `pnpm bundle:desktop` built on this system: the packages are
// there, and the app unpacked or installed from them starts, says what it
// found, stays up and ends when asked, and its log file says so. Each holds
// the licence notices.
//
// - Linux: the AppImage is executable; the app from the .deb and from the .rpm
//   starts and finds its `spex-nus` sidecar. Needs `dpkg-deb`, `bsdtar`
//   (libarchive) and a display (`xvfb-run -a` on CI).
// - macOS: the app in the .dmg has an unbroken ad-hoc signature, starts and
//   finds its sidecar.
// - Windows: the installer installs quietly into a temporary folder, the app
//   starts as a viewer, and the uninstaller removes it. Refuses to run where
//   spex is installed already: the installer would replace that one's entries.
//
// Usage: node apps/desktop/scripts/check-bundle.mjs [--target <triple>]
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { NOTICES, RUST_NOTICES } from "../../../scripts/third-party-notices.mjs";

const START_MS = 30_000;
const STAY_MS = 5_000;
const STOP_MS = 10_000;

const { target } = parseArgs({ options: { target: { type: "string" } } }).values;
const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const targetDir = process.env.CARGO_TARGET_DIR ? resolve(repo, process.env.CARGO_TARGET_DIR) : join(repo, "target");
const bundles = join(targetDir, ...(target ? [target] : []), "release", "bundle");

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

/** The licences of spex and of the libraries in it are in `dir`. */
function hasNotices(dir) {
  const text = readFileSync(join(dir, NOTICES), "utf8");
  for (const library of ["tauri", "rustfft", "react", "@tauri-apps/api"]) {
    if (!text.includes(`\n${library} `)) {
      throw new Error(`${join(dir, NOTICES)} does not name ${library}`);
    }
  }
  for (const name of [RUST_NOTICES, "LICENSE-MIT", "LICENSE-APACHE"]) {
    if (statSync(join(dir, name)).size === 0) {
      throw new Error(`${join(dir, name)} is empty`);
    }
  }
}

/** The app's log file (`src-tauri/src/logfile.rs`) for an app started with `env`. */
function logFile(env) {
  const id = "io.spex.desktop";
  const folder = {
    linux: () => join(env.XDG_DATA_HOME, id, "logs"),
    darwin: () => join(homedir(), "Library", "Logs", id),
    win32: () => join(env.LOCALAPPDATA, id, "logs"),
  }[process.platform]();
  return join(folder, "spex.log");
}

/** The log says that the process `pid` started, and that it ended in order. */
function logged(file, pid) {
  const own = readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.startsWith(`[${pid}] `));
  if (!/ spex \S+ started on /.test(own[0] ?? "") || !own.at(-1).endsWith(" spex ended")) {
    throw new Error(`${file} does not tell how the app started and ended:\n${own.join("\n")}`);
  }
  console.log(own[0]);
}

const wait = (ms) => new Promise((done) => setTimeout(done, ms));

/** Starts `exe`, waits until it prints `line`, sees that it stays up, ends it. */
async function starts(exe, line, work) {
  // Without these the app would look elsewhere for its sidecar and data.
  const env = { ...process.env };
  delete env.SPEX_NUS_BIN;
  env.SPEX_DATA_ROOT = join(repo, "fixtures", "golden");
  if (process.platform === "linux") {
    env.XDG_DATA_HOME = join(work, "data"); // Its log and web view files.
    // No session bus: GTK and the window library ask the desktop portal for its
    // settings before the window opens, and where the portal is installed but
    // cannot start (CI has no desktop) they wait 30 s for an answer.
    env.DBUS_SESSION_BUS_ADDRESS = `unix:path=${join(work, "no-session-bus")}`;
  }
  const app = spawn(exe, [], { env, stdio: ["ignore", "inherit", "pipe"] });
  try {
    let log = "";
    app.stderr.setEncoding("utf8").on("data", (text) => {
      log += text;
      process.stderr.write(text);
    });
    const ended = new Promise((done) => {
      app.on("exit", (code, signal) => done(`exit code ${code}, signal ${signal}`));
      app.on("error", (e) => done(e.message));
    });
    const deadline = Date.now() + START_MS;
    while (!log.includes(line)) {
      const end = await Promise.race([ended, wait(200)]);
      if (end !== undefined || Date.now() > deadline) {
        throw new Error(`${exe} did not report "${line}" (${end ?? `within ${START_MS / 1000} s`})`);
      }
    }
    const early = await Promise.race([ended, wait(STAY_MS)]);
    if (early !== undefined) {
      throw new Error(`${exe} ended on its own: ${early}`);
    }
    if (process.platform === "win32") {
      // Without /F this closes the window, as its close button does.
      execFileSync("taskkill", ["/PID", String(app.pid)], { stdio: "inherit" });
    } else {
      app.kill("SIGTERM");
    }
    if ((await Promise.race([ended, wait(STOP_MS)])) === undefined) {
      throw new Error(`${exe} did not end when asked`);
    }
    logged(logFile(env), app.pid);
    console.log(`${exe} starts, stays up and ends when asked`);
  } finally {
    if (app.exitCode === null && app.signalCode === null) {
      app.kill("SIGKILL");
    }
  }
}

async function linux(work) {
  const appImage = only("appimage", ".AppImage");
  if (!(statSync(appImage).mode & 0o100)) {
    throw new Error(`${appImage} is not executable`);
  }
  execFileSync(appImage, ["--appimage-extract", "usr/share/doc/spex/*"], { cwd: work, stdio: "ignore" });
  hasNotices(join(work, "squashfs-root", "usr", "share", "doc", "spex"));
  const unpack = {
    deb: (file, dir) => execFileSync("dpkg-deb", ["-x", file, dir]),
    rpm: (file, dir) => execFileSync("bsdtar", ["-xf", file, "-C", dir]),
  };
  for (const kind of ["deb", "rpm"]) {
    const root = join(work, kind);
    mkdirSync(root);
    unpack[kind](only(kind, `.${kind}`), root);
    hasNotices(join(root, "usr", "share", "doc", "spex"));
    const bin = join(root, "usr", "bin");
    await starts(join(bin, "spex"), `spex-nus stand-in: ${join(bin, "spex-nus")}`, work);
  }
}

async function macos(work) {
  const mount = join(work, "dmg");
  const app = join(work, "spex.app");
  mkdirSync(mount);
  execFileSync("hdiutil", ["attach", only("dmg", ".dmg"), "-nobrowse", "-readonly", "-mountpoint", mount]);
  try {
    execFileSync("ditto", [join(mount, "spex.app"), app]);
  } finally {
    execFileSync("hdiutil", ["detach", mount, "-force"]);
  }
  execFileSync("codesign", ["--verify", "--deep", "--strict", "--verbose=2", app], { stdio: "inherit" });
  hasNotices(join(app, "Contents", "Resources", "licenses"));
  const bin = join(app, "Contents", "MacOS");
  for (const signed of [app, join(bin, "spex-nus")]) {
    // codesign prints what it knows on stderr.
    const { stderr } = spawnSync("codesign", ["-dv", signed], { encoding: "utf8" });
    if (!stderr.includes("Signature=adhoc")) {
      throw new Error(`${signed} has no ad-hoc signature:\n${stderr}`);
    }
  }
  await starts(join(bin, "spex"), `spex-nus stand-in: ${join(bin, "spex-nus")}`, work);
}

async function windows(work) {
  const installed = join(process.env.LOCALAPPDATA, "spex");
  if (existsSync(installed)) {
    throw new Error(`spex is installed in ${installed}: uninstall it first, or this check would replace its entries`);
  }
  const dir = join(work, "spex");
  // NSIS wants its folder options last and without quotes.
  const nsis = (exe, ...args) =>
    execFileSync(exe, args, { stdio: "inherit", windowsVerbatimArguments: true, timeout: 300_000 });
  nsis(only("nsis", "-setup.exe"), "/S", `/D=${dir}`);
  const exe = join(dir, "spex.exe");
  try {
    hasNotices(join(dir, "licenses"));
    await starts(exe, "spex runs as a viewer: ", work);
  } finally {
    // `_?=` makes the uninstaller work in place, so that this waits for it.
    nsis(join(dir, "uninstall.exe"), "/S", `_?=${dir}`);
  }
  if (existsSync(exe)) {
    throw new Error(`the uninstaller left ${exe}`);
  }
}

const check = { linux, darwin: macos, win32: windows }[process.platform];
const work = realpathSync.native(mkdtempSync(join(tmpdir(), "spex-bundle-")));
try {
  await check(work);
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
