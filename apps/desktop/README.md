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

## Build the Linux bundle (AppImage and `.deb`)

Needs the Tauri Linux prerequisites (`libwebkit2gtk-4.1-dev`,
`librsvg2-dev`, `file`), and network access the first time: Tauri downloads its
AppImage tools into `~/.cache/tauri`.

```bash
pnpm install
pnpm build:wasm
pnpm bundle:desktop
```

`bundle:desktop` runs `tauri build --config src-tauri/tauri.bundle.conf.json`.
That config adds two things to `tauri.conf.json`:

- `bundle.externalBin: ["binaries/spex-nus"]`: the NMRPipe `nmrWish`
  stand-ins that NUS reconstruction jobs run (`crates/spex-conv/src/bin/spex-nus.rs`).
- a `beforeBuildCommand` that also runs `scripts/build-sidecar.mjs`, which
  builds `spex-nus` in release mode and copies it to
  `src-tauri/binaries/spex-nus-<target triple>` (git-ignored), the name
  Tauri expects. It runs before the build rather than before bundling
  because tauri-build (the crate's `build.rs`) copies every `externalBin`
  while compiling and fails if it is missing. For the same reason the
  sidecar is not in `tauri.conf.json`: plain `cargo build` and `cargo test`
  must not need it.
- a post-bundle AppImage step (`scripts/fix-appimage-glycin.mjs`) that
  sanitizes leaked Snap/Conda GTK environment variables in `AppRun` and, on
  hosts using `gdk-pixbuf 2.44+` (`libglycin-2`), bundles `glycin-image-rs`
  and `glycin-svg` plus `mime.cache` and fallback `Adwaita` icons inside
  `spex.AppDir` before repacking so the AppImage launches reliably from any
  terminal (including VS Code Snap or Ghostty Snap).

Output, under the workspace `target/release/bundle/`:

- `appimage/spex_<version>_amd64.AppImage`
- `deb/spex_<version>_amd64.deb`

Both install the sidecar as `usr/bin/spex-nus`, beside the app binary
`usr/bin/spex`, which is where the runner looks for it
(`spex_runner::env::find_nus_standin`: `$SPEX_NUS_BIN`, else `spex-nus`
beside the running executable).

A release build of the whole tree takes several GB in `target/release/`.
`pnpm prune:target` clears old build folders.

## Install

AppImage (no install; runs from anywhere):

```bash
chmod +x target/release/bundle/appimage/spex_0.1.0_amd64.AppImage
```

```bash
./target/release/bundle/appimage/spex_0.1.0_amd64.AppImage
```

`.deb` (installs `/usr/bin/spex`, `/usr/bin/spex-nus` and a desktop entry):

```bash
sudo apt install ./target/release/bundle/deb/spex_0.1.0_amd64.deb
```

Remove it with `sudo apt remove spex`.

## Point it at NMRPipe

Processing and NUS jobs need a 64-bit NMRPipe install. Set `SPEX_NMRBASE`,
or write `~/.config/io.spex.desktop/spex.toml`:

```toml
[nmrpipe]
nmrbase = "/softwares/nmrpipe"
bintype = "linux239_64"   # optional
```

On start the app prints where it found `spex-nus`
(`spex-nus stand-in: /tmp/.mount_…/usr/bin/spex-nus` from the AppImage,
`/usr/bin/spex-nus` from the `.deb`), or that it did not and NUS
reconstruction is off. Run it from a terminal to see that line.
