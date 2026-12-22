# spex — Phased Implementation Roadmap & Agent Tickets (Phases 0–3)

Each ticket below is a self-contained work package designed for parallel execution by AI coding agents. An agent MUST pass the ticket's **Verification Gate** before marking it complete.

> **Detailed specs:** the tickets below are refined, with exact deliverables, gates, file ownership and open decisions, in
> [`P0_BOOTSTRAP.md`](P0_BOOTSTRAP.md) (Phase 0), [`P1_COMPLETION.md`](P1_COMPLETION.md) (`P1-05`, `P1-07`, plus new `P1-00` and `P1-08`),
> [`P1_PROC_PARITY.md`](P1_PROC_PARITY.md) (`P1-19`–`P1-26`: auto-phase and nmrDraw processing parity),
> [`P1_NUS.md`](P1_NUS.md) (`P1-27`–`P1-30`: NUS processing and NUS-style extrapolation),
> [`P1_CLOSEOUT.md`](P1_CLOSEOUT.md) (`P1-31`–`P1-35`: remaining Phase 1 work, parity issues and the merge to `main`),
> [`P2_PEAKS_OVERLAYS_STRIPS.md`](P2_PEAKS_OVERLAYS_STRIPS.md) (Phase 2) and [`P3_FITTING_VIEWERS.md`](P3_FITTING_VIEWERS.md) (Phase 3).
> Where a detailed spec and this roadmap differ, the detailed spec wins.

## Phase 0 — Monorepo Bootstrap & Golden Fixtures

### `P0-01`: Workspace Scaffold, CI & Golden Fixtures

* **Targets:** Root `Cargo.toml`, `pnpm-workspace.yaml`, `fixtures/golden/`, `.github/workflows/ci.yml`

* **Deliverables:**

  1. Initialize Rust Cargo workspace (`crates/spex-core`, `crates/spex-conv`, `crates/spex-runner`, `crates/spex-server`, `apps/desktop/src-tauri`) and pnpm workspace (`packages/spex-protocol`, `packages/spex-canvas`, `packages/spex-ui`, `apps/desktop`, `apps/web`).

  2. Add `fixtures/golden/` (< 5 MB total) containing verified 1D, 2D raw hypercomplex FID, 2D `.ft2`, small 3D multi-file `test%03d.ft3`, `.tab` peak table, `nlinLS` fit output, and sample Bruker/Varian/Delta headers, plus `expected.json` checksums.

  3. Configure Playwright with WebGL2 flags (`--use-angle=vulkan`, `--ignore-gpu-blocklist`, SwiftShader fallback in Linux CI).

* **Verification Gate:** Empty workspace builds cleanly (`cargo check --workspace`, `pnpm typecheck`, `pnpm test:e2e --smoke`).

## Phase 1 — Core Engine, `nmrDraw` MVP & Conversion (`conv.tcl`)

> **Status: done (2026-12-19).** `P1-00`–`P1-35` are merged on `main`; see `P1_COMPLETION.md` §7 for the exit (local gates stand in for GitHub CI, which was dropped) and `P1_CLOSEOUT.md` §3 for what waits until after Phase 2.

### `P1-01`: `spex-core` Binary `FDATA` & 1D–4D `mmap` Reader

* **Targets:** `crates/spex-core`

* **Deliverables:**

  * `FdataHeader` 512-float parser/writer with `FDFLTORDER` endianness detection and byte-swapping.

  * `AxisCalibration` (`pts` $\leftrightarrow$ `Hz` $\leftrightarrow$ `ppm` $\leftrightarrow$ `sec`).

  * `SpectrumReader` supporting single-file `mmap`, multi-file `%03d` / `%02d%03d` templates, hypercomplex unpacking (X-separated, Y/Z/A-interleaved), and XY/XZ/YZ axis permutation.

* **Verification Gate:** `cargo test -p spex-core` matches golden fixture headers, ppm bounds, and float checksums within $10^{-5}$.

### `P1-02`: `spex-core` GDB `.tab` Parser & WASM-Ready 1D DSP

* **Targets:** `crates/spex-core`

* **Deliverables:**

  * Lossless `GdbTable` parser/serializer (`REMARK`, `DATA`, `VARS`, `FORMAT`, typed rows).

  * In-memory 1D FFT (`rustfft`), Hilbert transform (`-zfht`), P0/P1/pivot phasing (computing exact `PS -p0/-p1` flags), and MAD noise estimation.

* **Verification Gate:** `cargo test -p spex-core` round-trips `.tab` losslessly; Hilbert+phasing matches golden 64-bit `nmrPipe -fn HT | PS` output; `cargo check -p spex-core --no-default-features --target wasm32-unknown-unknown` succeeds.

### `P1-03`: `spex-conv` Spectrometer Parsers & `fid.com` Generator (`conv.tcl`)

* **Targets:** `crates/spex-conv`

* **Deliverables:**

  * Native parsers for Bruker (`acqus`/`acqu2s`/`ser`/`nuslist`), Varian (`procpar`/`fid`), and JEOL Delta (`.jdf`).

  * Normalized `ConversionSpec` model and deterministic `fid.com` emitter targeting 64-bit `bruk2pipe`/`var2pipe`/`delta2pipe`.

* **Verification Gate:** `cargo test -p spex-conv` generates valid `fid.com` scripts matching golden spectrometer directories.

### `P1-04`: `spex-runner` 64-Bit Subprocess Orchestrator & `.com` Patcher

* **Targets:** `crates/spex-runner`

* **Deliverables:**

  * 64-bit toolchain verifier (rejects 32-bit binaries).

  * Line-preserving `.com` parser/patcher (`PS -p0/-p1` sync, 1D trial `Proc` runner).

  * Async `tokio::process` runner with streaming logs, cancellation, and atomic staging-file swap + `FileUpdatedEvent`.

* **Verification Gate:** Integration test executes golden `nmrproc.com`, patches `PS` flags, and verifies zero `SIGBUS` during hot `mmap` reload.

### `P1-05`: `spex-server`, `src-tauri`, and `@spex/protocol` Binary Streaming

* **Targets:** `crates/spex-server`, `apps/desktop/src-tauri`, `packages/spex-protocol`

* **Deliverables:**

  * Axum binary/JSON/WS server (`utoipa-axum`) + `PathSandbox`.

  * Tauri v2 command bindings (`tauri-specta`) returning `tauri::ipc::Response` for binary frames.

  * `SpectrumDataProvider` with `TauriDataProvider` and `HttpDataProvider` + `BinaryFrameCodec`.

* **Verification Gate:** `cargo test --workspace` + `pnpm --filter @spex/protocol test` confirms byte-identical `Float32Array` output from both adapters.

### `P1-06`: `@spex/canvas` WebGL2 `R32F` Contour/Pixmap Engine & 1D Traces

* **Targets:** `packages/spex-canvas`

* **Deliverables:**

  * Single-context `ContextManager` + `TexturePool` (`R32F` + manual shader bilinear interpolation).

  * `Contour2DShader` (logarithmic `fhi`/`mult`/`plev`/`nlev` + HSV ramps), `Pixmap2DShader` (`-pix`), `Camera2D` (inverted ppm axes, rubber-band zoom, limits), `Trace1DRenderer` (X/Y/Z/A slices), and `HudOverlay2D` (ticks, crosshairs, pivot line).

* **Verification Gate:** Vitest coordinate-inversion tests (high ppm $\to$ `x = 0`) + Playwright WebGL2 visual snapshots.

### `P1-07`: `@spex/ui` `nmrDraw` & `conv.tcl` Workspaces

* **Targets:** `packages/spex-ui`, `apps/desktop`, `apps/web`

* **Deliverables:**

  * `NmrDrawWorkspace`: contour/HSV controls, 3D/4D Z/A stepping, live WASM P0/P1/pivot phasing drawer (`-zfht` toggle), 1D trial `Proc` menu, CodeMirror 6 `.com` macro editor (`M`) with `PS` sync, and `KeymapEngine` (Classic `nmrDraw` + Modern modes).

  * `ConversionWorkspace`: spectrometer scanner, editable dimension table, `fid.com` preview & runner.

* **Verification Gate:** Playwright E2E loads golden `.ft2`, steps Z-plane, drags P0/P1 slider, syncs `.com`, and runs conversion wizard.

## Phase 2 — Peaks, Overlays (`view2D`), 3D/4D Strips (`scroll.tcl`) & Vector Export

> **Status: done (2026-12-21).** `P2-01`–`P2-04` are merged on `main` (PR #1, `3fff211`).

### `P2-01`: Peak Picking, `.tab` Editing & Chemical Shift Calibration

* **Targets:** `crates/spex-core`, `packages/spex-canvas`, `packages/spex-ui`

* **Deliverables:**

  * 1D–4D automated peak picker (pos/neg thresholds, exclusion masks, parabolic centering).

  * Interactive canvas peak add/delete/center/label synced to `.tab` files.

  * Interactive chemical shift calibration (reference known peak $\to$ update `FDORIG`).

* **Verification Gate:** Unit tests match golden `.tab` peak coordinates; Playwright verifies peak add/edit/save round-trip.

### `P2-02`: Multi-Spectrum 2D Overlay Engine (`view2D.tcl` / `specView.tcl`)

* **Targets:** `packages/spex-canvas`, `packages/spex-ui`

* **Deliverables:**

  * `MultiOverlayCompositor` supporting $N$ overlaid textures with independent palettes, threshold multipliers, visibility toggles, and linked vs. independent zoom.

  * `OverlayWorkspace` layer stack UI.

* **Verification Gate:** Playwright multi-spectrum snapshot test verifying 3 overlaid spectra with independent scales and synchronized pan/zoom.

### `P2-03`: 3D/4D Strip-Plot Browser (`scroll.tcl` / `stripPlot.tcl`)

* **Targets:** `crates/spex-core`, `packages/spex-canvas`, `packages/spex-ui`

* **Deliverables:**

  * Packed multi-strip batch endpoint (`read_strips_batch`) extracting strips from `%03d.ft3` cubes indexed by a root `.tab` table.

  * `StripWorkspace` with single and `-pair` backbone-walk layouts, XY/XZ/YZ axis permutation, and strip sorting/filtering.

* **Verification Gate:** Rust benchmark confirms XZ/YZ plane extraction < 5 ms/plane; Playwright verifies multi-strip grid rendering and scrolling.

### `P2-04`: Projections & Publication Vector Export (`P`, `plot1D2D`, `plot3D`)

* **Targets:** `crates/spex-core`, `packages/spex-canvas`, `packages/spex-ui`

* **Deliverables:**

  * 1D max/sum/skyline edge projections and 2D projections of 3D cubes (`proj3D`).

  * `VectorExporter` generating SVG, PDF, and PostScript preserving exact active contour levels, colors, ticks, and annotations.

* **Verification Gate:** Automated tests validate SVG/PDF geometry, tick labels, and contour parity with active viewport state.

## Phase 3 — Quantitative Fitting & Specialized `nmrWish` Viewers (Done on `feat/phase-3`)

### `P3-01`: Shared XY Plot Engine & GDB Table Inspector (`plotTab.tcl`)

* **Targets:** `packages/spex-canvas`, `packages/spex-ui`

* **Deliverables:**

  * `PlotTabWorkspace`: interactive GDB `.tab` data grid paired with multi-column XY scatter/line plotter, error bars, brush zoom, and summary statistics.

* **Verification Gate:** Vitest stats tests + Playwright XY plot snapshot with error bars.

### `P3-02`: Relaxation, Lineshape & DOSY Inspectors (`showEvolve`, `showSim1D`, `dosyView`)

* **Targets:** `crates/spex-core`, `packages/spex-ui`

* **Deliverables:**

  * Parsers for `autoFit.tcl` / `nlinLS` / `modelXY` series and 2D DOSY interferograms.

  * `SeriesFitWorkspace`: paginated multi-curve card grid with experimental points, fitted curves, individual simulated components, residuals, and Monte Carlo error bars.

* **Verification Gate:** Golden fixture tests parsing real `nlinLS`/`autoFit` outputs; Playwright verifies stepping across residue fit cards.

### `P3-03`: Coupling & Multiplet Workflows (`ipap.tcl`, `ACME`)

* **Targets:** `crates/spex-core`, `packages/spex-ui`

* **Deliverables:**

  * `CouplingWorkspace`: IP/AP doublet pairing against reference amide `.tab` lists with RDC/$J$-splitting export; COSY multiplet overlay and amplitude-constrained fitting UI.

* **Verification Gate:** Rust unit tests verify $J$-splitting/RDC math; Playwright verifies doublet pairing and `.tab` export.

### `P3-04`: Multi-Frame 2D Image Stack & PCA Inspector (`imageView.tcl`)

* **Targets:** `crates/spex-core`, `packages/spex-canvas`, `packages/spex-ui`

* **Deliverables:**

  * `ImageStackWorkspace`: multi-frame 2D stack scrubber, box/polygon ROI extraction, frame intensity histograms, and PCA/`imClassify` score & loading scatter plots.

* **Verification Gate:** Rust ROI extraction tests + Playwright multi-frame scrub and ROI overlay check.