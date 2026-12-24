# AGENTS.md — spex (64-Bit NMRPipe GUI & Web Platform)

**spex** is a 64-bit replacement (Linux; macOS; Windows as a viewer) for `nmrDraw` and companion `nmrWish` GUI modules (Phases 1–3), sharing a single TypeScript/WebGL2 frontend across a **Tauri v2 desktop app** and a **standalone/embeddable web application** backed by **Rust**.

---

## 1. Non-Negotiable Architectural Invariants

Every agent must enforce these five rules on all PRs and tickets. Rule 1's lists are implemented in `crates/spex-runner/src/env.rs`; change the rule and the code together, and only with the user's approval.

1. **Zero 32-Bit Dependencies:** Never invoke `nmrDraw`, `nmrWish`, or any 32-bit `i386` binary. Only verified 64-bit CLI tools (`nmrPipe`, `bruk2pipe`, `var2pipe`, `delta2pipe`, `bin2pipe`, `xyz2pipe`, `pipe2xyz`, `addNMR`, `nlinLS`, `modelXY`, `phaseNMR`, `seriesTab`, `pcaNMR`, `imClassify`) may be executed by `crates/spex-runner`. A processing script may also call these NMRPipe csh scripts, resolved only under `$NMRBASE/com` (never `PATH`): `basicAutoPhase.com`, `basicFT1.com` and `basicFT2.com` for `-xP0 Auto` (P1-20), `ext_xy.com`, `ext_xz.com` and `ext_xa.com` for `basicFT2.com -xy/-xz/-xa` and `copyTau.com` for pseudo-3D (spec §5.7, P1-31), with their 64-bit helpers (`nmrPrintf`, `getParm`, `string`, `sethdr`, `M`) checked. Any other `.com` script of `$NMRBASE/com` called by a script is refused before it runs, and every script job runs with the tripwires on its `PATH` (P1-31). Those scripts reach `nmrWish` only through `prettyPrintCmnd.tcl`, which the runner replaces with a stand-in, and `readROI` (`ext_xy.com` on input that is not a plane series; `ext_xz.com`/`ext_xa.com` always), which every job gets as spex's `spex-nus` stand-in: it serves only their `-ndim 3 -complex -silent` region reads (`-x/-y/-z <AXIS> <first> <last>` in `%` or points, `-dz/-da <AXIS> <loc> 0`, `-out stdout`) and IST's `-vec` statistics, and fails the job on anything else. Without `spex-nus`, `readROI` is a tripwire and `ext_xz.com`/`ext_xa.com` are refused. A script calling `readROI` directly is refused. `nmrWish`, `nmrDraw` and `nmrProgress.tcl` are tripwires that fail the job. NUS reconstruction (P1-28, `docs/specs/P1_NUS.md` §2) adds `ist2D.com`, `ist3D.com`, `smile2D.com` and `smile3D.com` (and `hmsIST2D/3D.com`, `nesta2D/3D.com`, `maxent3D.com` only when their program is installed), run with `-noprogress` in the job's `work/` folder, with their helpers `nusZF.com`, `specStat.com` (which basicFT's IST extrapolation script also calls itself), `series.com`, `cmndExists.com`, `getZFSize.com`, `basicFT3.com`, `showhdr` and `nusPipe`. Their `nmrWish` scripts are replaced, in those jobs only, by spex's `spex-nus` stand-ins: `addPipe.tcl`, `readROI` (`-vec vEstNoise|vMaxAbs` on one real file only, besides the region reads above), `nusExpand.tcl` and `nusCompress.tcl`. NUS Resampling mode (P1-32) adds `resampleNMR.com`, whose job gets the same stand-ins (it reaches `nmrWish` only through `nusCompress.tcl`), with its helpers `flagLoc`, `getArgD`, `fakeNUS.com`, `IMATH` and `MATH` (the last three only when there is no schedule). `sortPlanes.com`, the last step of the `fid.com` NMRPipe's `bruker` writes for a pseudo-3D series, may be called too: it reaches `nmrWish` only through `sortRList.tcl`, which every job gets as a `spex-nus` stand-in. It needs an `-out` (which is staged), and its first error fails the job. spex's own `fid.com` does not call it.
2. **Binary Wire Format for Spectral Data:** All 2D planes, 1D slices, and 3D strips MUST be transferred as raw little-endian IEEE 754 `f32` bytes (`application/octet-stream` over HTTP; `tauri::ipc::Response::new(bytes)` over Tauri IPC). Never serialize spectral float arrays as JSON.
3. **Canonical NMR Axis Orientation & Math:**
   For 0-based point index $i \in [0, N-1]$:
   $$\text{Hz}(i) = \text{FDORIG} + \frac{\text{FDSW}}{N} \cdot (N - 1 - i), \qquad \text{ppm}(i) = \frac{\text{Hz}(i)}{\text{FDOBS}}$$
   High ppm MUST map to the left (X) and bottom (Y) of the viewport.
4. **Atomic File Replacement:** Never overwrite an open spectrum file in place. `spex-runner` must direct `-out` targets to a sibling staging file/directory, verify exit status `0`, atomically rename, and emit a `FileUpdatedEvent` so `SpectrumRegistry` swaps the `Arc<DatasetHandle>`. A `%03d` series replaces only its own planes: every other file of the output folder stays. Other programs do rewrite files in place (`nmrPipe -ov -out` in a terminal), so spectra are read with positioned reads, never through a memory map: a shortened file must be an error, not a `SIGBUS`.
5. **Hot vs. Cold UI State:** Continuous 60 FPS interactions (pan, zoom, cursor readout, P0/P1/pivot phasing sliders, contour scrolling, frame scrubbing) MUST mutate imperative refs/WebGL uniforms directly and NEVER trigger React tree re-renders per frame.

---

## 2. Monorepo Layout

```text
spex/
├── AGENTS.md                           # You are here; also read the AGENTS.md in spex-core, spex-canvas and spex-ui before editing them
├── CLAUDE.md                           # Imports @AGENTS.md
├── docs/
│   ├── architecture/SYSTEM_ARCHITECTURE.md
│   ├── reference/NMRPIPE_FORMAT_SPEC.md
│   ├── reference/NMRDRAW_BEHAVIOR.md   # What the real nmrDraw 12.6 does (observed by hand); spex's parity reference
│   ├── EMBEDDING.md                    # For developers of applications that embed spex
│   ├── MANUAL_TEST_PROCESSING.md       # Hand walkthrough on the real Bruker data in test-data/
│   └── specs/                          # ROADMAP_PHASES_1_TO_3.md + per-phase specs (P0_*, P1_*, P2_*, P3_*)
├── fixtures/
│   ├── golden/                         # Verified .fid, .ft2, %03d.ft3, .tab + P3 series_fit/ipap/imagestack fixtures
│   └── nmrdraw-probes-2026-12-19/      # Text outputs of nmrDraw probes (P1-32), read as data
├── e2e/                                # Playwright suite (`pnpm test:e2e`); NMRPipe runs need SPEX_NMRPIPE=1; real-data/ holds the nmrDraw/NMRPipe reference numbers; host/ is a small application that embeds the built @spex/viewer, with its own backend
├── scripts/                            # prune-target.mjs (§4.5), test-rust.mjs and audit-npm.mjs (§4.4)
├── .github/workflows/                  # ci.yml (every PR), desktop.yml (packages for all systems; macOS and Windows tests), desktop-retry.yml (starts its jobs again that got no machine), audit.yml (advisories, weekly)
├── test-data/                          # Real spectrometer data, git-ignored (manual tests only)
├── crates/
│   ├── spex-core/                      # FDATA, 1D–4D file access, axis math, GDB, DSP/Hilbert, P3 models/fits/coupling/roi (WASM-ready)
│   ├── spex-conv/                      # Bruker/Varian/Delta parsers, fid.com generator, NUS expansion; `spex-nus` stand-in binary
│   ├── spex-runner/                    # 64-bit nmrPipe subprocess runner, .com patcher, P3 quant tool builders
│   ├── spex-service/                   # Transport-neutral backend logic + API types (shared by server & desktop)
│   └── spex-server/                    # Axum HTTP/WS server + utoipa-axum OpenAPI
├── apps/
│   ├── desktop/src-tauri/              # Tauri v2 wrapper + tauri-specta bindings (`spex` binary); `pnpm bundle:desktop` → AppImage/.deb/.rpm, .dmg (ad-hoc signed) or NSIS installer (unsigned)
│   └── web/                            # Development shell around <SpexViewer />; running it as a website is not a goal
└── packages/
    ├── spex-protocol/                  # @spex/protocol: Generated TS types + SpectrumDataProvider
    ├── spex-dsp-wasm/                  # @spex/dsp-wasm: spex-core DSP + P3 fitters/coupling/PCA as WASM; pkg/ built by `pnpm build:wasm`
    ├── spex-canvas/                    # @spex/canvas: Pure TS + WebGL2 R32F engine, 1D traces, XYPlot, RoiLayer, SVG/PDF/EPS
    ├── spex-ui/                        # @spex/ui: Shared React + Zustand workspaces (Phases 1–3: Spectrum/Overlay/Strips/Table/Series/Coupling/Stack) and <SpexViewer />, the shell both apps and other applications show
    └── spex-viewer/                    # @spex/viewer: re-exports only; `pnpm build:viewer` makes the package other applications install
```

---

## 3. Strict Module Dependency Matrix

Do NOT violate these unidirectional dependency rules:

| Module | Allowed Direct Dependencies | Forbidden Dependencies |
| :--- | :--- | :--- |
| `crates/spex-core` | Pure Rust math/IO (`std::fs` behind `native-io`, `rustfft`, `serde`) | `axum`, `tauri`, `tokio::process` |
| `crates/spex-conv` | `spex-core` | `axum`, `tauri`, `spex-runner` |
| `crates/spex-runner` | `spex-core`, `tokio` | `axum`, `tauri` |
| `crates/spex-service` | `spex-core`, `spex-conv`, `spex-runner`, `serde`, `tokio` (no `process`), `notify`, `toml`, `toml_edit`, `thiserror`, `tracing`; `utoipa`/`specta` only as optional schema derives (`openapi`/`specta` features) | `axum`, `tauri`, `spex-server` |
| `crates/spex-server` | `spex-service` (feature `openapi`), `spex-core`, `spex-conv`, `spex-runner`, `axum`, `utoipa` | `tauri` |
| `apps/desktop/src-tauri` | `spex-service` (feature `specta`), `spex-core`, `spex-conv`, `spex-runner`, `tauri`, `tauri-specta` | `axum`, `spex-server` |
| `packages/spex-protocol` | Generated TS types, lazy `@tauri-apps/api` (adapter-isolated) | `react`, `@spex/canvas`, `@spex/ui`, `@spex/dsp-wasm` |
| `packages/spex-dsp-wasm` | `spex-core` built with feature `wasm` (`wasm-bindgen`, CLI pinned to `Cargo.lock`) | `react`, `zustand`, `@tauri-apps/api`, `@spex/protocol`, `@spex/canvas`, `@spex/ui` |
| `packages/spex-canvas` | `@spex/protocol` (types only), `@spex/dsp-wasm` | `react`, `zustand`, `@tauri-apps/api`, `@spex/ui` |
| `packages/spex-ui` | `@spex/protocol`, `@spex/canvas`, `@spex/dsp-wasm`, `react`, `zustand` | `@tauri-apps/api`, direct `fetch` calls |
| `packages/spex-viewer` | `@spex/ui`, `@spex/protocol` (with `/http`), `@spex/dsp-wasm` (for `setWasmUrl`), `react` | `@tauri-apps/api`, direct `fetch` calls |
| `apps/desktop` & `apps/web` | `@spex/ui`, `@spex/protocol` (respective adapter only) | Direct WebGL2 calls or bypassing `SpectrumDataProvider` |

Backend logic that both transports need (registries, jobs, metadata, the API types) lives in `spex-service`. `spex-server` and `src-tauri` stay thin adapters: path sandboxing, status codes and headers on one side, IPC framing and native dialogs on the other.

---

## 4. Agent Workflow & Verification Gates

1. **Read Before Coding:** Before implementing any ticket, read `docs/architecture/SYSTEM_ARCHITECTURE.md`, `docs/reference/NMRPIPE_FORMAT_SPEC.md`, and the specific ticket in `docs/specs/ROADMAP_PHASES_1_TO_3.md` together with its detailed per-phase spec in `docs/specs/` (which wins where they differ).
2. **Never Guess Binary Offsets:** Always reference `docs/reference/NMRPIPE_FORMAT_SPEC.md` for `FDATA` float indices and GDB `.tab` formats.
3. **Scope Discipline:** Only modify files within your assigned ticket's target packages unless updating shared contracts in `packages/spex-protocol`.
4. **Mandatory Local Verification Before Completing Any Ticket:**
   - **Rust:** `cargo fmt --check && cargo clippy --workspace --all-targets -- -D warnings && pnpm test:rust` (`cargo test --workspace`, then the list of tests that skipped themselves; on Linux hosts without Tauri's `libwebkit2gtk-4.1-dev` / `libgtk-3-dev` installed, target the 5 backend crates `-p spex-core -p spex-conv -p spex-runner -p spex-service -p spex-server` and keep `apps/desktop/src-tauri` + OpenAPI/Tauri bindings untouched so GitHub CI stays green)
   - **WASM check (when touching `spex-core`):** `cargo check -p spex-core --no-default-features --target wasm32-unknown-unknown`
   - **TypeScript:** `pnpm build:wasm && pnpm typecheck && pnpm lint && pnpm test` (`build:wasm` needs the `wasm-bindgen-cli` version locked in `Cargo.lock`)
   - **Visual/E2E (when touching `spex-canvas` or `spex-ui`):** `pnpm test:e2e` (Playwright WebGL2 snapshot & interaction suite, tested on both `SPEX_WEBGL=gpu` and `SPEX_WEBGL=swiftshader`), then `pnpm test:e2e:build`: four specs on the production web build, served with the desktop app's content security policy. Specs that use a debug handle or the commit counter (`window.__SPEX_DEV__.commits`) run only on the dev server.
   - **Embedded viewer (when touching `spex-ui`, `spex-viewer`, `spex-protocol/src/http.ts`, `spex-dsp-wasm`, or the server's `access.rs`/`origin.rs`):** `pnpm test:e2e:host` builds `@spex/viewer`, installs it with npm into `e2e/host` and tests it there, with one `spex-server` per user. The host may use nothing else of this repository.
   - **Desktop bundle (when touching `apps/desktop` packaging):** `pnpm bundle:desktop && node apps/desktop/scripts/check-bundle.mjs`, which starts the app from the `.deb` and the `.rpm` and checks its `spex-nus` sidecar (needs `bsdtar`; it opens a window, which `xvfb-run -a` hides). The package kinds are in `tauri.<linux|macos|windows>.conf.json`.
   - **Dependencies (when touching `Cargo.lock` or `pnpm-lock.yaml`):** `pnpm audit:deps` (needs `cargo install cargo-audit --locked`). Do not use `pnpm audit`: it sends this repository's own package names to the npm registry.
   - **API types or routes (when touching `spex-service`, `spex-server` or `src-tauri`):** `pnpm codegen` and commit the result. Tests fail when the committed OpenAPI document or Tauri bindings are stale. Never edit `packages/spex-protocol/src/generated/` by hand.
   - **NMRPipe gates (when touching `spex-runner`, `spex-conv`, script generation or `quant`):** `SPEX_NMRPIPE=1 SPEX_NMRBASE=/path/to/nmrpipe NMRBASE=/path/to/nmrpipe` (some Rust tests read only `NMRBASE`) with `pnpm test:rust` and `pnpm test:e2e`. Hosted CI has no NMRPipe and skips these, so a green CI does not cover them: say in the PR whether they ran. Without the variables the Rust tests skip themselves and `cargo test` counts them as passed; `pnpm test:rust` lists them. A test that cannot run must print `skipped: <reason>` before it returns, or it is counted as run.
   - **Real data (when touching peak picking, fits, coupling or `acme.rs`):** `e2e/real-data.spec.ts` with the same variables, on the NMRPipe demo data (`~/Downloads/demo` or `SPEX_NMRPIPE_DEMO`). It skips itself when the data is missing.
   - `pnpm verify:all` runs the Rust, WASM, TypeScript and E2E gates. If `pnpm` is not on `PATH`, use `npx -y pnpm@10.34.10`.
5. **Disk Hygiene:** Cargo never deletes old build output, and one `target/` is 10–30 GB. `pnpm prune:target` deletes build folders untouched for 7 days and runs `cargo clean` above 20 GB; `pnpm verify:rust` runs it first, and a Claude Code `SessionStart` hook prunes old folders. Each worktree has its own `target/`: once its branch is merged, remove the worktree (`git worktree remove`) and delete the branch. Do not re-add `staticlib`/`cdylib` to `spex-desktop` or full debug info to `[profile.dev]` without a reason; each costs gigabytes per build.

---

## 5. Project Status (update when a phase or wave lands)

- **Phase 0 and Phase 1: done** (2026-12-19, `P0-01`, `P1-00`–`P1-35` merged on `main`). Exit record: `docs/specs/P1_COMPLETION.md` §7 and `P1_CLOSEOUT.md`. GitHub remote (`origin`) and `.github/workflows/ci.yml` are active alongside the local §4 gates.
- **Phase 2: done** (2026-12-21, `P2-01`–`P2-04` merged on `main` in PR #1 / `3fff211` per `docs/specs/P2_PEAKS_OVERLAYS_STRIPS.md`): multi-workspace shell (`Spectrum` / `Overlay` / `Strips` inline in `MenuBar`), 1D–4D peak picking + parabolic centering + `.tab` editing + instanced WebGL2 `PeakLayer` + atomic `FDORIG` calibration (`P2-01`), multi-spectrum ppm-aligned `MultiOverlayCompositor` + `OverlayWorkspace` (`P2-02`), single-pass batched `read_strips` (`256×128×128` release benchmark: `XZ=3.23 ms/plane`, `YZ=3.76 ms/plane`, 40-strip batch=`3.92 ms`) + virtualized `StripGridPane` + `StripWorkspace` (`P2-03`), cached 1D/2D binary projections + toggleable edge projections + marching-squares SVG/PDF 1.4/EPS Level 2 `VectorExporter` + `ExportDialog` (`P2-04`). Adds zero NMRPipe subprocesses.
- **Phase 3: done** (2026-12-22, `P3-01`–`P3-04` merged on `main` in PR #2 / `6668721` per `docs/specs/P3_FITTING_VIEWERS.md`): WebGL2 `XYPlot`, `GdbGrid` and `PlotTabWorkspace` (`P3-01`); `SeriesFitWorkspace` relaxation cards, 1D lineshapes and 2D DOSY (`P3-02`); `CouplingWorkspace` IP/AP, RDC and COSY ACME (`P3-03`); `ImageStackWorkspace` frame scrubbing, ROIs and PCA (`P3-04`). Fits live in `spex-core` (native and WASM). `seriesTab`, `pcaNMR` and `imClassify` joined the 64-bit allowlist (`D3-1`).
- **Phase 3 jobs wired to both apps** (2026-12-22): `spex-service::quant` plans `seriesTab`/`nlinLS`, `modelXY`, `addNMR`, `pcaNMR` and `imClassify` jobs for the job service; the live gates (`series_fit_gate`, `pca_gate`, `e2e/quant-jobs.spec.ts`) pass with `SPEX_NMRPIPE=1`.
- **Real-data comparison** (2026-12-22, `docs/specs/P3_REAL_DATA_TESTS.md`): relaxation, IPAP and COSY against nmrDraw/NMRPipe on the public demo data, `e2e/real-data.spec.ts` (needs `SPEX_NMRPIPE=1` and the data). COSY uses ACME's signal model (`spex-core::acme`) with the amplitude held from the diagonal and matches `acme2D.com` within 0.02 Hz.
- **HSQC/TROSY RDCs** (2026-12-22): `spex-core::hsqc_trosy` and the Coupling view's third tab; stricter IP/AP pairing rules (`P3_FITTING_VIEWERS.md` `P3-03`).
- **Data-loss and robustness fixes** (2026-12-22): a `%03d` job keeps the other files of its output folder; files rewritten in place no longer crash the process; scripts without a final newline and non-UTF-8 tool output run correctly; server and desktop cancel their jobs on exit; the web client recovers jobs and open spectra after a reconnect or server restart (ids are unique per server process); request bodies up to 64 MB; unsaved peaks, scripts, processing forms and tables survive switching workspaces (`packages/spex-ui/src/state/drafts.ts`, `e2e/unsaved-work.spec.ts`); a Series, Coupling or Stack job goes on while another workspace is shown (`QuantTask`), and so do a Spectrum script (`ScriptJobs`) and a conversion (`ConversionRun`), whose log, status and Cancel are there on return; closing the desktop window asks about unsaved work and running jobs, and loading a table asks before it replaces unsaved edits; a killed spex leaves no script or temporary files behind (`spex-runner/src/guard.rs`); a workspace that fails to render shows an error screen instead of blanking the page.
- **CI covers what ships** (2026-12-22): `ci.yml` also runs four Playwright specs on the production web build and lists the Rust tests that skipped; `desktop.yml` builds the packages and starts the app; `audit.yml` scans the Rust and npm dependencies on every change to them and weekly. Vitest went to 4.1 for the advisories on 3.x. `cargo audit` still shows four "unmaintained" notices with no replacement (`zbus_names`, `zvariant` and `zvariant_derive` through `tauri-plugin-opener`; `chrono`, an optional dependency of `serde_with` that is never compiled).
- **Small fixes** (2026-12-23): the processing panel says how a script ended while another workspace was shown; a cut-off job's files are removed by the next job in its folder; the web app reloads a spectrum that another program rewrites, as the desktop app did (`spex-service::watch`, `e2e/outside-edits.spec.ts`); the desktop window has a content security policy (`tauri.conf.json`); the Keys selector stays whole in a narrow window.
- **macOS and Windows** (2026-12-23, `docs/specs/CROSS_PLATFORM.md`): tests pass and the packages build and start on GitHub's ARM and Intel Macs and on Windows; **not yet used by hand, and NMRPipe jobs not yet run on a Mac**. No paid signing (the user's decision): `.dmg` ad-hoc signed, Windows installer unsigned. Windows is a viewer: `spex_runner::sys::JOBS_UNSUPPORTED` refuses every job with a reason, which `/health` passes to the interface. Keep code that differs by system in `spex-runner/src/sys.rs`, `spex-core/src/storage.rs` and `spex-service/src/paths.rs`; paths shown to users and clients go through `spex_service::paths`, and the interface splits paths only with `spex-ui/src/state/paths.ts`. `ci.yml` compiles the backend for both systems on every PR; `desktop.yml` tests there after merges, and builds all packages by hand or on a `v*` tag (draft release). Runners are free while the repository is public; in a private one a Mac minute costs ten Linux ones.
- **Bruker pseudo-3D and loop order** (2026-12-23, `docs/specs/P1_FOLLOWUPS.md`): the conversion reads `aqseq`, recognises a series (relaxation, CEST) and writes NMRPipe's `fid.com` for it, with `sortPlanes.com`'s step written out. Two size and order rules of `nih.tcl` are wrong for recorded data and are not followed (TopSpin 2 with `aqseq 312`; no `aqseq` in the pulse program). A `fid.com` made by NMRPipe itself for a series runs too (`sortPlanes.com`, rule 1).
- **`<SpexViewer />`, spex inside another web application** (2026-12-23, `docs/specs/EMBED_VIEWER.md`; guide: `docs/EMBEDDING.md`): one React component that both apps use too, built as `@spex/viewer`, a `.tgz` that the release job attaches; `SPEX_TOKEN` and `SPEX_ACCESS` in `spex-server`; the interface greys out what a server does not allow. Code in `spex-ui` must not assume that it owns the page: no fixed element ids (`useId`), no listeners on `window` for keys, no `document.title`, nothing outside `[data-spex-root]`.
- **FIDs as in nmrDraw, and a light theme** (2026-12-23): a FID opens as nmrDraw's Dot Plot and shows every stored row (`Spectrum::into_rows`: a complex Y, Z or A in the time domain becomes a real axis of 2N rows, `interleaved` in the metadata; `docs/reference/NMRDRAW_BEHAVIOR.md` §1). Draw ▸ Light theme, or the `theme` prop of `<SpexViewer />`: styles use the CSS variables of `spex-ui/src/shell/tokens.ts`, canvases `manager.theme` or `PALETTE[theme]`; no colour is written anywhere else. Overlay layers and the second strip of a pair are drawn in the colours chosen for them, not in shifted hues.
- **1D files in the Spectrum view** (2026-12-23, `docs/reference/NMRDRAW_BEHAVIOR.md` §1a, `e2e/nmrdraw-1d-files.spec.ts`): a 1D FID or spectrum is one trace over the whole plot, drawn as the X slice; the camera's rows stand for the plot's height (`workspaces/nmrdraw/vector-view.ts`), so zoom, pan and history work on intensity. A new command that needs a plane goes into `vectorCommandLimit` with its reason. Overlay and Strips still need 2D data.
- **NMRPipe folder in the desktop app** (2026-12-23): Proc ▸ NMRPipe folder… checks the folder, writes `spex.toml` in the app's config directory and uses it at once (`spex-service/src/config.rs`, `NmrPipeSetup`; `NmrPipeFolderWindow.tsx`). `SPEX_NMRBASE` overrides it. The server has no route for this, on purpose: whoever starts it says which programs it runs. The menu item shows only where the provider has the calls (`e2e/nmrpipe-folder.spec.ts` adds them to the web's provider).
- **Text in `fid.com`** (2026-12-24): data files are untrusted input. `spex-conv::emit_fid_com` checks or quotes every text value of a spec and refuses the rest (`ConvError::Refused`, status 400); no other code may put unchecked text into a script. Quote with `spex_core::csh::csh_quote` only: csh expands `!` even in single quotes. An output name also stands in backticks, where quotes are not enough, so it is limited to a plain path or `%03d` template. Tests: `crates/spex-conv/tests/untrusted_values.rs`; look for a marker file, as an injected job can succeed.
- **Script editor as nmrDraw's Macro Edit** (2026-12-24, `docs/specs/SCRIPT_EDITOR.md`; first of the six steps of the interface work): Edit Script and `m` open it over the plot, or in the dock. Template menus, help and Macro Header come from the user's own `$NMRBASE/nmrtxt` at run time (`spex-runner::templates`): never copy NMRPipe's files into this repository. A script may name its files by variables (`-out $OUTNAME`, `ComScript::with_file_variables`).
- **Processing sidebar** (2026-12-24, `docs/specs/INTERFACE_WORK.md` §1; step 2 of the interface work): the panel's logic is the hook `nmrdraw/proc/use-proc-form.ts`, its parts are in `nmrdraw/proc/`. Execute writes a changed form first, and asks when the script was edited by hand. `ScriptJobs.lastRun` knows how a script's last run in this session ended: code that writes a script file must call `tools.scriptWritten` (or `jobs.written`), or the status pill is wrong.
- **Job log** (2026-12-24, `docs/specs/INTERFACE_WORK.md` §2; step 3 of the interface work): counts that a program writes over itself (`\r`) are the job event `progress`, thinned out in `spex-runner/src/executor.rs` so that they cannot push lines out of the log channel; never pass them on one by one. The log shows one row for each stage, the dock opens by itself only when a job fails.
- **What is left** (checked against the code 2026-12-23; remove each when done):
  - **By hand, the user's** (`docs/MANUAL_TEST_PROCESSING.md`): the Phase 3 workspaces in web and desktop (§8–§11), the installed desktop app (§12), Windows 11 as a viewer and an ARM Mac with NMRPipe (§13).
  - **First release:** no version is tagged yet. The last packages for all systems (2026-12-23, commit `b26af78`) lack only the NMRPipe folder window (`CROSS_PLATFORM.md` §5).
  - **Embedding:** the work in the host application itself (its route, login and one server for each user: `docs/EMBEDDING.md` §3) is not in this repository. Here: the npm registry (left for later, the user's decision), ready-made `spex-server` downloads.
  - **Processing on Windows through WSL 2:** not tried (`CROSS_PLATFORM.md` W-6, W-7).
  - **Data spex does not convert or reconstruct:** NUS data with a series axis (converted unexpanded), Varian NUS (its schedules are read), 4D NUS, `nusCompress.tcl`'s compress mode; hmsIST, NESTA and MaxEnt only where they are installed. Averaging a duplicate increment of integer Bruker data may round differently from NMRPipe (`P1_CLOSEOUT.md` §3).
  - **Planned, not built:** a workspace in a window of its own (`SYSTEM_ARCHITECTURE.md` §5.3).
- **Known limits** (to keep in mind; no work planned):
  - `spex-server` does not know users: one server is one user. `SPEX_TOKEN` (unset by default) lets in only who has the secret, `SPEX_ACCESS=view|edit|full` limits what they may do (`full` by default), and `origin.rs` refuses other sites' pages (`Host` and `Origin` checks, `SPEX_ALLOWED_ORIGINS`). Without a token any program that can reach the port can use it: keep it on `127.0.0.1`. With `full`, `POST /api/v1/jobs` runs script text that nothing confines to the data roots. Never loosen those checks or go back to `CorsLayer::permissive()`; a new route needs its level in `crates/spex-server/src/access.rs`.
  - After a power cut or a killed container, the next job in the same folder removes what the cut-off job left (`spex-runner/src/leftovers.rs`). Not removed: files left by an older spex, by another machine, or by a write of a table, script or expanded NUS file cut off in the middle; and an `-old` folder, which may hold the user's files.
  - A file changed by another machine on a network folder shows only when it is opened again.
  - Crowded aligned HSQC/TROSY peaks can swap partners; COSY fits one cross peak at a time with one passive coupling per axis (`P3_REAL_DATA_TESTS.md` §3).
