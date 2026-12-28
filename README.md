# spex

A 64-bit replacement for NMRPipe's `nmrDraw`, for Linux, macOS and Windows. One TypeScript/WebGL2 frontend runs as a **web app** (backed by `spex-server`) and as a **Tauri desktop app**. Contributor and agent rules are in [AGENTS.md](AGENTS.md).

## Platforms

| System | Viewing, peaks, fits, export | Processing with NMRPipe | Packages | Tested |
| :--- | :--- | :--- | :--- | :--- |
| Linux (x86-64) | yes | yes | AppImage, `.deb`, `.rpm` | developed on Linux: all tests pass, including those that run NMRPipe |
| macOS 13 or newer (ARM and Intel) | yes | yes | `.dmg`, ad-hoc signed | tests pass and the app starts on GitHub's Macs, ARM and Intel; used by hand with NMRPipe on an ARM Mac, **not yet on an Intel one** |
| Windows 10 and 11 (x86-64) | yes | no: NMRPipe has no Windows version | installer, unsigned | tests pass, and the installer and the app work on GitHub's Windows Server 2025; used by hand on Windows 11 |

On Windows spex opens, reads and writes spectra, tables and scripts, but does not run scripts or conversions: the menu commands for that are greyed out, and the buttons answer with the reason. Open items are listed in [CROSS_PLATFORM.md](docs/specs/CROSS_PLATFORM.md).

## Install a package

Packages for all systems are on the [releases page](https://github.com/debadutta-patra/spex/releases). For a newer state than the last release, build them yourself (`pnpm bundle:desktop`, see [apps/desktop/README.md](apps/desktop/README.md)) or [let GitHub build them](apps/desktop/README.md#let-github-build-them). A release also has a `SHA256SUMS` file; `sha256sum -c SHA256SUMS --ignore-missing` (macOS: `shasum -a 256 -c SHA256SUMS --ignore-missing`) checks your download against it.

spex has no paid signing certificate, so macOS and Windows warn before the first start. Continue only if you built the file yourself or downloaded it from the releases page.

- **Linux:** `sudo apt install ./spex_<version>_amd64.deb` on Debian and Ubuntu, `sudo dnf install ./spex-<version>-1.x86_64.rpm` on Fedora. The AppImage needs no installation: make it executable (`chmod +x`) and start it. All three need glibc 2.39 or newer: Ubuntu 24.04, Debian 13, Fedora 40 or later.
- **macOS:** open the `.dmg` (`aarch64` for Apple chips, `x64` for Intel) and drag spex to Applications. The first start is blocked. Open System Settings ▸ Privacy & Security, scroll down to the message about spex, click **Open Anyway** and enter your password. This is needed once per version.
- **Windows:** start `spex_<version>_x64-setup.exe`. When SmartScreen says "Windows protected your PC", click **More info**, then **Run anyway**. It installs for your user only and needs no administrator.

**Open a file:** use **File ▸ Open…**, drop the file on the window, or name it in a terminal:

```bash
spex test.ft2
```

One plane of a series (`spex ft/test001.ft3`) opens the whole series. Of several files, the first is opened. The AppImage takes a file the same way: `./spex_<version>_amd64.AppImage test.ft2`.

**Convert spectrometer data:** name its folder instead, and the conversion page opens with the parameters read, as NMRPipe's `bruker` and `varian` do. In the folder itself:

```bash
spex .
```

You can also drop the folder on the window. A JEOL `.jdf` file opens there too, dropped or named (`spex data.jdf`). Check the values, then **Save Script** or **Execute Script**.

macOS and Windows do not put `spex` on the `PATH`: type the program's own path, on a Mac `/Applications/spex.app/Contents/MacOS/spex test.ft2`.

To run scripts and conversions, [tell spex where NMRPipe is](#connecting-nmrpipe-optional) once.

**Uninstall:** `sudo apt remove spex` or `sudo dnf remove spex` on Linux (an AppImage is one file: delete it), move spex from Applications to the Trash on macOS, and Settings ▸ Apps on Windows. Your spectra, scripts and tables stay. So do spex's own settings, on Linux in `~/.config/io.spex.desktop` and `~/.local/share/io.spex.desktop`; delete these two folders to remove them too.

## Prerequisites

| Tool | Version | Notes |
| :--- | :--- | :--- |
| Rust | pinned by `rust-toolchain.toml` (1.100.1, with the `wasm32-unknown-unknown` target) | `rustup` installs it on first use |
| Node.js | 22.13 or newer | |
| pnpm | 10.34.10 | If `pnpm` is not on your `PATH`, use `npx -y pnpm@10.34.10` in the commands below |
| `wasm-bindgen-cli` | the version locked in `Cargo.lock` (0.2.130) | `cargo install wasm-bindgen-cli --version 0.2.130 --locked` |
| Desktop only | Tauri v2 system libraries | Linux: WebKitGTK 4.1 and related libraries; macOS: the Xcode command line tools; Windows: the Visual Studio C++ build tools and WebView2. See <https://v2.tauri.app/start/prerequisites/> |
| NMRPipe (optional) | 64-bit build | Needed only to run conversions, processing scripts and NMRPipe's fitting programs, not to view spectra |

## Log files

**Beside your data:** `spex-jobs.log` gets the full output of every conversion, script and fit, with when it ran and how it ended. It is in the folder of the script, or in the output folder when the script writes somewhere else. New jobs are added at the end; above 5 MB the file becomes `spex-jobs.old.log` and a new one starts. You can delete either at any time.

**Of the desktop app itself:** `spex.log` says what went wrong in spex, its window included, and how each job ended. **File ▸ Show log file** opens its folder:

| System | Folder |
| :--- | :--- |
| Linux | `~/.local/share/io.spex.desktop/logs/` |
| macOS | `~/Library/Logs/io.spex.desktop/` |
| Windows | `%LOCALAPPDATA%\io.spex.desktop\logs\` |

spex sends it nowhere. Before you send it to someone, look through it: your home folder is written as `~`, but other paths and error messages can still name samples or people. A `spex.log` above 2 MB becomes `spex.old.log` at the next start. Starting spex with `SPEX_LOG=debug` writes more.

## Reporting a problem

[Open an issue](https://github.com/debadutta-patra/spex/issues/new/choose). **File ▸ About spex** has the version and system details it asks for, with a button to copy them. Issues are public: leave out names of samples and people.

## First-time setup

```bash
pnpm install
```

```bash
pnpm build:wasm
```

`build:wasm` builds `@spex/dsp-wasm` (live phasing). Run it again after changing `crates/spex-core`.

## Run the web app

The web app needs two processes: `spex-server` (the Rust backend) and the Vite dev server. Start each in its own terminal.

```bash
pnpm dev:server
```

```bash
pnpm dev:web
```

Then open <http://localhost:5173>. It opens `2d_real.ft2` from `fixtures/golden/`. To open another file, use **File ▸ Open…**, or add `?file=` to the URL, for example <http://localhost:5173/?file=cube3d/test%2503d.ft3> for the 3D cube.

- `pnpm dev:server` serves `fixtures/golden/` on `127.0.0.1:8787`. The first run compiles the server, which takes a few minutes. The server only serves the API under `/api/v1`, so opening `localhost:8787` itself shows a 404; check it with <http://localhost:8787/api/v1/health>.
- Vite proxies `/api` (HTTP and WebSocket) to the server, so the browser only talks to `localhost:5173`.

### Your own data

The server only opens files under its data roots. Run it directly to point it elsewhere:

```bash
SPEX_DATA_ROOT=/path/to/data cargo run -p spex-server
```

| Variable | Default | Meaning |
| :--- | :--- | :--- |
| `SPEX_DATA_ROOT` | current directory | Folders clients may open files from, separated like `PATH` |
| `SPEX_ADDR` | `127.0.0.1:8787` | Listen address. If you change it, start Vite with `SPEX_SERVER_URL=http://<addr> pnpm dev:web` |
| `SPEX_NMRBASE` | unset | NMRPipe installation folder (see below) |
| `SPEX_ALLOWED_ORIGINS` | unset | Other web origins whose pages may call the server, separated by commas, for example `https://spex.example.org` |
| `SPEX_TOKEN` | unset | A secret of 16 characters or more. Every request except the health check must then carry it as `Authorization: Bearer <secret>`. The web app of this repository does not send one |
| `SPEX_ACCESS` | `full` | `view`: open files only; `edit`: also save tables, scripts and extracted data; `full`: also run jobs |

Paths typed in the app are relative to the first data root.

`spex-server` can run `.com` scripts on request. Keep it bound to `127.0.0.1`, and never expose it to untrusted users: it has no user accounts, and unless `SPEX_TOKEN` is set, anyone who can reach the port can use it.

Pages from other sites are refused (`403`), so a web page you visit cannot use the server through your browser. The web app needs no setting. Set `SPEX_ALLOWED_ORIGINS` only if a page on another origin calls the server directly, or if a reverse proxy serves it under a domain name.

To show spex inside a web application of your own, with your own login and users, see [docs/EMBEDDING.md](docs/EMBEDDING.md).

## Run the desktop app

```bash
pnpm dev:desktop
```

This starts Vite on port 5174 and opens the Tauri window. It reads files from `fixtures/golden/` (`SPEX_DATA_ROOT`) and opens `2d_real.ft2`. The first run compiles the Tauri shell, which takes several minutes.

To open your own data:

```bash
SPEX_DATA_ROOT=/path/to/data pnpm --filter @spex/desktop tauri dev
```

## Connecting NMRPipe (optional)

spex never looks for NMRPipe on `PATH`. It needs the folder that holds NMRPipe's `com` and `nmrbin.…` folders.

**Desktop app:** in the Spectrum view, open **Proc ▸ NMRPipe folder…**, choose the folder and click **Save**. spex checks the folder, uses it at once and remembers it. It picks the programs built for your system.

**Server, or without the window:**

- set `SPEX_NMRBASE=/path/to/nmrpipe` before starting the server or the desktop app. It overrides the other ways. An app started from the macOS Finder or a Linux menu does not see variables set in your shell; or
- write a `spex.toml` file in the server's first data root, which is read only with `SPEX_ACCESS=full` (the default). The desktop app keeps the same file in `~/.config/io.spex.desktop/` on Linux and `~/Library/Application Support/io.spex.desktop/` on macOS:

  ```toml
  [nmrpipe]
  nmrbase = "/path/to/nmrpipe"
  bintype = "linux239_64"   # optional
  ```

  Without `bintype`, spex uses `linux239_64` (Linux), `linux235_arm64` (ARM Linux), `mac_arm64` (Apple chips) or `mac11_64` (Intel Macs). If your installation does not have it, the error message lists those it has.

NMRPipe's scripts need a C shell: on Debian and Ubuntu, `sudo apt install tcsh` if `/bin/csh` is missing.

Only 64-bit NMRPipe tools are used. `nmrDraw` and `nmrWish` are never called.

## Checks

```bash
pnpm verify:all
```

This runs every gate: Rust format, lint and tests, the WASM build, TypeScript typecheck, lint and tests, and the Playwright suites on the dev server, on the production web build and inside a test application that embeds spex. [AGENTS.md](AGENTS.md) §4 lists them individually. Notes:

- Run Playwright with `CI=1` so it starts its own servers on ports 8797, 5197 and 5198 instead of reusing ones already running.
- NMRPipe-backed tests run only with `SPEX_NMRPIPE=1`. `pnpm test:rust` ends with a list of the Rust tests that were skipped and why. Playwright also needs `SPEX_NMRBASE`, and stops at start-up if it is missing:

  ```bash
  CI=1 SPEX_NMRPIPE=1 SPEX_NMRBASE=/path/to/nmrpipe pnpm test:e2e
  ```
- `pnpm audit:deps` checks the Rust and npm dependencies for known vulnerabilities. It needs `cargo install cargo-audit --locked` and is not part of `verify:all`.
- Cargo never deletes old build output. `pnpm prune:target` keeps `target/` under 20 GB, and `verify:all` runs it first.

## License

Copyright © 2026 Debadutta Patra.

spex is licensed under either of

- the MIT License ([LICENSE-MIT](LICENSE-MIT)), or
- the Apache License, Version 2.0 ([LICENSE-APACHE](LICENSE-APACHE)),

at your option.

### Test data

Some of the test data in `fixtures/`, `crates/*/tests/data/` and `e2e/real-data/` is third-party material: NMR data recorded in laboratories, excerpts of the NMRPipe demo data, and files written by NMRPipe and nmrDraw. It is not covered by the licenses above and remains with its owners. It is not part of any spex package.

### Third-party software

The spex packages include third-party libraries, each under its own license: mostly MIT and Apache-2.0, and some BSD, ISC, Zlib, Unicode-3.0 and MPL-2.0. The AppImage also includes system libraries, many of them under the LGPL. Every package contains the license texts and notices:

| Package | Location |
| :--- | :--- |
| Linux (`.deb`, `.rpm`, AppImage) | `/usr/share/doc/spex/`; for the AppImage's system libraries, the other folders of its `usr/share/doc/` |
| macOS | `spex.app/Contents/Resources/licenses/` |
| Windows | the `licenses` folder next to `spex.exe` |
| `@spex/viewer` | the top folder of the npm package |

NMRPipe is separate software with its own terms and is not included.

### Contributions

Unless you explicitly state otherwise, any contribution intentionally submitted for inclusion in spex by you, as defined in the Apache-2.0 license, shall be dual licensed as above, without any additional terms or conditions.
