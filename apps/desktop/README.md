# spex desktop

The Tauri v2 shell around `@spex/ui` (`src/`) and the Rust backend
(`src-tauri/`, cargo binary `spex-desktop`, installed as `spex` through
`mainBinaryName`). `src/bin/export-bindings.rs` is a developer tool kept out
of the bundle: `pnpm bindings:export` builds it with `--features export-bindings`.

## Run from the source tree

```bash
pnpm install
pnpm build:wasm
pnpm dev:desktop
```

`dev:desktop` opens the golden fixtures (`SPEX_DATA_ROOT`). Cargo builds the
`spex-nus` stand-in into the same `target/debug/` when you build the
workspace (`cargo build --workspace`); without it, NUS reconstruction is off.

## Build the packages

`pnpm bundle:desktop` builds the packages of the system it runs on. Tauri does
not cross-compile them, so a `.dmg` needs a Mac and the installer a Windows PC;
the "Desktop bundle" workflow (`.github/workflows/desktop.yml`) has all three.

```bash
pnpm install
```

```bash
pnpm build:wasm
```

```bash
pnpm bundle:desktop
```

### Let GitHub build them

This builds the packages of all three systems, and tests them there. It is free while the repository is public and takes about 25 minutes. On the website: Actions ▸ **Desktop bundle** ▸ **Run workflow**; the packages are under **Artifacts** of the finished run, for 14 days. From a terminal:

```bash
gh workflow run desktop.yml --ref main
```

```bash
gh run download "$(gh run list --workflow desktop.yml --event workflow_dispatch --status success --limit 1 --json databaseId -q '.[0].databaseId')" --dir ~/spex-packages
```

The second command takes the newest run that has finished. If GitHub had no free Mac, the run shows as failed at first; its Mac job is started again by itself, up to three times within about two hours. After that, use **Re-run failed jobs**.

A tag `v<version>` that matches `tauri.conf.json` builds the same packages and puts them, `@spex/viewer` and a `SHA256SUMS` file into a draft release.

### What comes out

| System | Config | Output under `target/release/bundle/` | Signed |
| :--- | :--- | :--- | :--- |
| Linux | `tauri.linux.conf.json` | `appimage/spex_<version>_amd64.AppImage`, `deb/spex_<version>_amd64.deb`, `rpm/spex-<version>-1.x86_64.rpm` | no |
| macOS | `tauri.macos.conf.json` | `dmg/spex_<version>_aarch64.dmg` or `…_x64.dmg` | ad-hoc (`signingIdentity: "-"`), not notarised |
| Windows | `tauri.windows.conf.json` | `nsis/spex_<version>_x64-setup.exe` | no |

Building needs the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/)
of that system (on Linux `libwebkit2gtk-4.1-dev`, `librsvg2-dev`, `file`), and
network access: Tauri downloads its AppImage and installer tools. A Linux
package runs only on systems whose C library is at least as new as the one it
was built with, so build packages for others on the oldest system you support
(the workflow uses Ubuntu 24.04: glibc 2.39).

On an ARM Mac, `pnpm bundle:desktop --target x86_64-apple-darwin` builds the
Intel package, after `rustup target add x86_64-apple-darwin`; its output is
under `target/x86_64-apple-darwin/release/bundle/`.

`scripts/bundle.mjs` runs `tauri build`. Tauri merges the system's own config
file over `tauri.conf.json`, and on Linux and macOS the script adds
`tauri.bundle.conf.json`, which brings:

- `bundle.externalBin: ["binaries/spex-nus"]`: the NMRPipe `nmrWish`
  stand-ins that NUS reconstruction jobs run (`crates/spex-conv/src/bin/spex-nus.rs`).
  Windows runs no jobs and does not get it.
- a `beforeBuildCommand` that also runs `scripts/build-sidecar.mjs`, which
  builds `spex-nus` in release mode and copies it to
  `src-tauri/binaries/spex-nus-<target triple>` (git-ignored), the name
  Tauri expects. It runs before the build rather than before bundling
  because tauri-build (the crate's `build.rs`) copies every `externalBin`
  while compiling and fails if it is missing. For the same reason the
  sidecar is not in `tauri.conf.json`: plain `cargo build` and `cargo test`
  must not need it.

It also gives every package the licences of spex and of the libraries in it.
`scripts/third-party-notices.mjs` of the repository collects them for each build
and stops it when a library has a licence that is not on its list.

On Linux `scripts/fix-appimage-glycin.mjs` then mends the AppImage: it
sanitizes leaked Snap/Conda GTK environment variables in `AppRun` and, on
hosts using `gdk-pixbuf 2.44+` (`libglycin-2`), bundles `glycin-image-rs`
and `glycin-svg` plus `mime.cache` and fallback `Adwaita` icons inside
`spex.AppDir` before repacking so the AppImage launches reliably from any
terminal (including VS Code Snap or Ghostty Snap).

The sidecar lands beside the app binary (`usr/bin/` in the Linux packages,
`spex.app/Contents/MacOS/` on macOS), which is where the runner looks for it
(`spex_runner::env::find_nus_standin`: `$SPEX_NUS_BIN`, else `spex-nus`
beside the running executable).

A release build of the whole tree takes several GB in `target/release/`.
`pnpm prune:target` clears old build folders.

### Check them

```bash
node apps/desktop/scripts/check-bundle.mjs
```

It starts the app from each package and ends it again (on macOS it checks the
signature too, on Windows it installs and uninstalls), so windows open.
`xvfb-run -a` hides them on Linux, where it also needs `bsdtar`
(`libarchive-tools`).

### Release

Set the version in `Cargo.toml`, `tauri.conf.json`, every `package.json`,
`packages/spex-ui/src/version.ts` and `e2e/host/package-lock.json`
(`@spex/viewer`), and with the date in `CITATION.cff`. Run `cargo check` and
`pnpm codegen`, which carry it into `Cargo.lock` and the API document, and write
`docs/releases/v<version>.md`. `version.test.ts` compares the main ones. Merge
that, wait for `desktop.yml` on `main`, and push the tag `v<version>`. The workflow
builds and checks every package and puts them, with `SHA256SUMS`, in a **draft**
release with that text, for you to look at and publish.

### Icons

`src-tauri/icons/icon.svg` is the source. After changing it run
`pnpm --filter @spex/desktop icons` and commit the files it writes.

## Install

The [README](../../README.md#install-a-package) says how to install each
package and get past the macOS and Windows warnings. From this tree:

```bash
sudo apt install ./target/release/bundle/deb/spex_0.1.2_amd64.deb
```

Remove it with `sudo apt remove spex`.

## Point it at NMRPipe

Processing and NUS jobs need a 64-bit NMRPipe install, on Linux or macOS.
Choose its folder in **Proc ▸ NMRPipe folder…** of the Spectrum view, or set
`SPEX_NMRBASE`, which overrides the choice. The window writes
`~/.config/io.spex.desktop/spex.toml` (macOS:
`~/Library/Application Support/io.spex.desktop/spex.toml`):

```toml
[nmrpipe]
nmrbase = "/softwares/nmrpipe"
bintype = "linux239_64"   # optional; the default depends on the system
```

On start the app prints where it found `spex-nus`
(`spex-nus stand-in: /tmp/.mount_…/usr/bin/spex-nus` from the AppImage,
`/usr/bin/spex-nus` from the `.deb` or `.rpm`), or that it did not and NUS
reconstruction is off. On Windows it prints `spex runs as a viewer: …`. Run it from a terminal to see that line.
