#!/usr/bin/env node
// Post-processes Tauri's Linux AppImage (`spex.AppDir`) so it runs reliably
// on Ubuntu 25.10+ (`gdk-pixbuf 2.44+` / `libglycin-2.so.0`) and from classic
// Snap terminals (VS Code Snap, Ghostty Snap) that leak Snap GTK env vars:
//
// 1. Sanitizes leaked GTK / Pixbuf / GIO / Snap paths in
//    `apprun-hooks/linuxdeploy-plugin-gtk.sh` before `linuxdeploy`'s hook runs.
// 2. When `libglycin-*.so*` is bundled in `spex.AppDir/usr/lib`, copies
//    `glycin-image-rs` and `glycin-svg` plus rewritten `.conf` templates into
//    `spex.AppDir`, and configures `GLYCIN_DATA_DIR` + `SNAP=spex-appimage` at
//    runtime (so `libglycin` runs the bundled loaders directly without `bwrap`,
//    which cannot see the FUSE-mounted `/tmp/.mount_spex_*` directory).
// 3. Bundles `/usr/share/mime/mime.cache` and minimal `Adwaita` fallback icons.
// 4. Repacks `spex.AppDir` into `spex_<version>_<arch>.AppImage` using
//    `linuxdeploy-plugin-appimage.AppImage`.
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../../..");

const PRE_START = "# BEGIN SPEX_GLYCIN_PRE";
const PRE_END = "# END SPEX_GLYCIN_PRE";
const POST_START = "# BEGIN SPEX_GLYCIN_POST";
const POST_END = "# END SPEX_GLYCIN_POST";

const PRE_BLOCK = `${PRE_START}
# Clear GTK/Pixbuf/GIO module pointers leaked by classic Snap terminals
# (e.g. VS Code Snap, Ghostty Snap) or Conda activate hooks.
unset GDK_PIXBUF_MODULEDIR
unset GDK_PIXBUF_MODULE_FILE
unset GIO_MODULE_DIR
unset GIO_EXTRA_MODULES
unset GTK_PATH
unset GTK_EXE_PREFIX
unset GTK_IM_MODULE_FILE
unset GTK_MODULES
unset GSETTINGS_SCHEMA_DIR

_spex_strip_snap_paths() {
    local raw="$1" out="" part
    local IFS=':'
    for part in $raw; do
        case "$part" in
            /snap/*|*/snap/*/.cache*) ;;
            "") ;;
            *) out="\${out:+$out:}$part" ;;
        esac
    done
    printf '%s' "$out"
}
if [ -n "\${XDG_DATA_DIRS:-}" ]; then
    XDG_DATA_DIRS="$(_spex_strip_snap_paths "$XDG_DATA_DIRS")"
fi
if [ -z "\${XDG_DATA_DIRS:-}" ]; then
    XDG_DATA_DIRS="/usr/local/share:/usr/share"
fi
export XDG_DATA_DIRS
if [ -n "\${LD_LIBRARY_PATH:-}" ]; then
    export LD_LIBRARY_PATH="$(_spex_strip_snap_paths "$LD_LIBRARY_PATH")"
fi
unset -f _spex_strip_snap_paths
${PRE_END}`;

const POST_BLOCK = `${POST_START}
if [ -d "$APPDIR/usr/lib/gdk-pixbuf-2.0/2.10.0/loaders" ]; then
    export GDK_PIXBUF_MODULEDIR="$APPDIR/usr/lib/gdk-pixbuf-2.0/2.10.0/loaders"
fi
if [ -d "$APPDIR/usr/libexec/glycin-loaders/2+" ] && [ -d "$APPDIR/usr/share/glycin-loaders/2+/conf.d" ]; then
    _spex_uid="\${UID:-$(id -u)}"
    _spex_glycin_base="\${XDG_RUNTIME_DIR:-/tmp}/spex-glycin-\${_spex_uid}"
    mkdir -p "$_spex_glycin_base"
    chmod 700 "$_spex_glycin_base" 2>/dev/null || true
    for _spex_old in "$_spex_glycin_base"/appdir-*; do
        [ -d "$_spex_old" ] || continue
        if [ ! -e "$_spex_old/.appdir" ]; then
            rm -rf "$_spex_old"
        fi
    done
    _spex_glycin_rt="$_spex_glycin_base/appdir-$(basename "$APPDIR")"
    mkdir -p "$_spex_glycin_rt/glycin-loaders/2+/conf.d"
    ln -sfn "$APPDIR" "$_spex_glycin_rt/.appdir"
    for _spex_conf in "$APPDIR"/usr/share/glycin-loaders/2+/conf.d/*.conf; do
        [ -f "$_spex_conf" ] || continue
        sed "s|@APPDIR@|$APPDIR|g" "$_spex_conf" > "$_spex_glycin_rt/glycin-loaders/2+/conf.d/$(basename "$_spex_conf")"
    done
    export GLYCIN_DATA_DIR="$_spex_glycin_rt"
    export SPEX_APPIMAGE_CLEAN_GLYCIN=1
    # bwrap --ro-bind /usr /usr cannot see FUSE $APPDIR under /tmp/.mount_*,
    # and breaks under restricted userns; libglycin skips bwrap when SNAP is set.
    if [ -z "\${SNAP:-}" ]; then
        export SNAP="spex-appimage"
        export SPEX_APPIMAGE_CLEAN_SNAP=1
    fi
    unset _spex_uid _spex_glycin_base _spex_old _spex_glycin_rt _spex_conf
fi
${POST_END}`;

function stripBlock(text, startMarker, endMarker) {
  const re = new RegExp(`\\n?${startMarker}[\\s\\S]*?${endMarker}\\n?`, "g");
  return text.replace(re, "\n");
}

function hasBundledGlycin(appDir) {
  const libDir = join(appDir, "usr", "lib");
  if (!existsSync(libDir)) return false;
  return readdirSync(libDir).some((name) => name.startsWith("libglycin-") && name.includes(".so"));
}

function patchHook(hookPath) {
  if (!existsSync(hookPath)) {
    throw new Error(`Expected AppRun hook not found: ${hookPath}`);
  }
  let text = readFileSync(hookPath, "utf8");
  text = stripBlock(text, PRE_START, PRE_END);
  text = stripBlock(text, POST_START, POST_END).trim();

  const lines = text.split("\n");
  let next;
  if (lines[0]?.startsWith("#!")) {
    const shebang = lines.shift();
    next = `${shebang}\n\n${PRE_BLOCK}\n\n${lines.join("\n").trimStart()}\n\n${POST_BLOCK}\n`;
  } else {
    next = `${PRE_BLOCK}\n\n${text}\n\n${POST_BLOCK}\n`;
  }
  writeFileSync(hookPath, next, "utf8");
}

function bundleGlycinAndFallbacks(appDir, hostRoot) {
  const bundledGlycin = hasBundledGlycin(appDir);
  if (bundledGlycin) {
    const loaders = ["glycin-image-rs", "glycin-svg"];
    const srcExecDir = join(hostRoot, "usr", "libexec", "glycin-loaders", "2+");
    const srcConfDir = join(hostRoot, "usr", "share", "glycin-loaders", "2+", "conf.d");
    const dstExecDir = join(appDir, "usr", "libexec", "glycin-loaders", "2+");
    const dstConfDir = join(appDir, "usr", "share", "glycin-loaders", "2+", "conf.d");

    for (const name of loaders) {
      const srcBin = join(srcExecDir, name);
      const srcConf = join(srcConfDir, `${name}.conf`);
      if (!existsSync(srcBin) || !existsSync(srcConf)) {
        continue;
      }
      mkdirSync(dstExecDir, { recursive: true });
      mkdirSync(dstConfDir, { recursive: true });

      const dstBin = join(dstExecDir, name);
      copyFileSync(srcBin, dstBin);
      chmodSync(dstBin, 0o755);

      const rawConf = readFileSync(srcConf, "utf8");
      const rewritten = rawConf.replace(
        /^Exec\s*=\s*\/usr\/libexec\/glycin-loaders\/2\+\/([^\s]+)$/gm,
        "Exec=@APPDIR@/usr/libexec/glycin-loaders/2+/$1",
      );
      writeFileSync(join(dstConfDir, `${name}.conf`), rewritten, "utf8");
    }
  }

  // Copy MIME cache and minimal Adwaita fallback icons if present on host.
  const srcMime = join(hostRoot, "usr", "share", "mime", "mime.cache");
  if (existsSync(srcMime)) {
    const dstMime = join(appDir, "usr", "share", "mime", "mime.cache");
    mkdirSync(dirname(dstMime), { recursive: true });
    copyFileSync(srcMime, dstMime);
  }

  const iconEntries = [
    ["usr", "share", "icons", "Adwaita", "index.theme"],
    ["usr", "share", "icons", "Adwaita", "symbolic", "status"],
    ["usr", "share", "icons", "Adwaita", "symbolic", "ui"],
    ["usr", "share", "icons", "Adwaita", "scalable", "status"],
  ];
  for (const parts of iconEntries) {
    const src = join(hostRoot, ...parts);
    if (!existsSync(src)) continue;
    const dst = join(appDir, ...parts);
    mkdirSync(dirname(dst), { recursive: true });
    cpSync(src, dst, { recursive: true, force: true });
  }
}

function patchAppDir(appDir, hostRoot = "/") {
  bundleGlycinAndFallbacks(appDir, hostRoot);
  patchHook(join(appDir, "apprun-hooks", "linuxdeploy-plugin-gtk.sh"));
}

function findPlugin(appimageDir) {
  const candidates = [
    join(appimageDir, "tools", "linuxdeploy-plugin-appimage.AppImage"),
    join(homedir(), ".cache", "tauri", "linuxdeploy-plugin-appimage.AppImage"),
  ];
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  throw new Error(
    `Could not find linuxdeploy-plugin-appimage.AppImage in:\n  ${candidates.join("\n  ")}`,
  );
}

function extractExistingRuntime(appimagePath, outPath) {
  const offsetStr = execFileSync(appimagePath, ["--appimage-offset"], { encoding: "utf8" }).trim();
  const offset = Number.parseInt(offsetStr, 10);
  if (!Number.isFinite(offset) || offset <= 0) {
    throw new Error(`Unexpected --appimage-offset from ${appimagePath}: ${offsetStr}`);
  }
  const buf = Buffer.allocUnsafe(offset);
  const fd = openSync(appimagePath, "r");
  try {
    let pos = 0;
    while (pos < offset) {
      const n = readSync(fd, buf, pos, offset - pos, pos);
      if (n <= 0) throw new Error(`Short read extracting AppImage runtime from ${appimagePath}`);
      pos += n;
    }
  } finally {
    closeSync(fd);
  }
  writeFileSync(outPath, buf);
}

function repackAppImage(appimageDir, appDir) {
  const matches = readdirSync(appimageDir).filter(
    (name) => /^spex_.*\.AppImage$/.test(name) && !name.endsWith(".tmp"),
  );
  if (matches.length === 0) {
    throw new Error(`No spex_*.AppImage found in ${appimageDir}`);
  }
  const appimagePath = join(appimageDir, matches[0]);
  const tmpAppImage = `${appimagePath}.tmp`;
  const runtimeTmp = `${appimagePath}.runtime.tmp`;
  const plugin = findPlugin(appimageDir);

  extractExistingRuntime(appimagePath, runtimeTmp);
  try {
    execFileSync(plugin, [`--appdir=${appDir}`], {
      cwd: appimageDir,
      stdio: "inherit",
      env: {
        ...process.env,
        APPIMAGE_EXTRACT_AND_RUN: "1",
        LDAI_OUTPUT: tmpAppImage,
        LDAI_RUNTIME_FILE: runtimeTmp,
        LDAI_NO_APPSTREAM: "1",
      },
    });
    chmodSync(tmpAppImage, 0o755);
    renameSync(tmpAppImage, appimagePath);
    console.log(`appimage (glycin-fixed): ${appimagePath}`);
  } finally {
    if (existsSync(runtimeTmp)) unlinkSync(runtimeTmp);
  }
}

function main() {
  const argv = process.argv.slice(2);
  let patchOnlyDir = null;
  let hostRoot = "/";

  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--patch-appdir-only" && argv[i + 1]) {
      patchOnlyDir = resolve(argv[++i]);
    } else if (argv[i] === "--host-root" && argv[i + 1]) {
      hostRoot = resolve(argv[++i]);
    } else {
      throw new Error(`Unknown argument: ${argv[i]}`);
    }
  }

  if (patchOnlyDir) {
    patchAppDir(patchOnlyDir, hostRoot);
    return;
  }

  if (process.platform !== "linux") {
    console.log("skipping AppImage glycin fix (non-Linux)");
    return;
  }

  const host = /^host: (\S+)$/m.exec(execFileSync("rustc", ["-vV"], { encoding: "utf8" }))[1];
  const triple = process.env.TAURI_ENV_TARGET_TRIPLE || host;
  const targetDir = process.env.CARGO_TARGET_DIR
    ? resolve(repo, process.env.CARGO_TARGET_DIR)
    : join(repo, "target");
  const appimageDir = join(
    targetDir,
    ...(triple !== host ? [triple] : []),
    "release",
    "bundle",
    "appimage",
  );
  const appDir = join(appimageDir, "spex.AppDir");
  if (!existsSync(appDir)) {
    throw new Error(`AppDir not found: ${appDir}`);
  }

  patchAppDir(appDir, hostRoot);
  repackAppImage(appimageDir, appDir);
}

main();
