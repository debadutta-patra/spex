# Phase 1 Completion Spec (`P1-00`, `P1-05`, `P1-08`, `P1-07a`–`P1-07c`)

Phase 1's engine work (`P1-01`–`P1-04`, `P1-06`) is merged on `main`. This spec covers the rest of Phase 1: connecting that engine to both backends, the protocol and the UI. It refines the `P1-05` and `P1-07` entries in `ROADMAP_PHASES_1_TO_3.md`. It also adds two tickets the roadmap does not have: `P1-00` (housekeeping) and `P1-08` (WASM DSP bindings), and it splits `P1-07` into three parts.

Read first, as always: `AGENTS.md`, `docs/architecture/SYSTEM_ARCHITECTURE.md`, `docs/reference/NMRPIPE_FORMAT_SPEC.md`, and the `AGENTS.md` inside any package you touch.

---

## 1. Entry State (`main` after the `spex-service` change)

| Area | Built and tested | Not connected yet |
| :--- | :--- | :--- |
| `spex-core` | FDATA header read/write; 1D–4D reader (`reader::SpectrumReader`, `PlaneRequest`, `StripRequest`, `Slice1D`, `QuadComponent`, `Region2D`); single-file and `%03d`/`%02d%03d` templates; hypercomplex unpacking; `gdb::GdbTable`; `dsp::{nmr_ft, hilbert_imag, phase_correct, phase_1d, PsFlags, noise_mad}`; NMRPipe parity vectors in `tests/data/nmrpipe/` | `spex-service` still calls the Phase 0 `Spectrum::read_plane_2d` (real 2D only) |
| `spex-conv` | Bruker, Varian and JEOL Delta parsers; `ConversionSpec`; deterministic `fid.com` emitter, byte-identical to NMRPipe 12.6 `conv.tcl` for Bruker and Varian | Used by nothing |
| `spex-runner` | `Toolchain::discover` (64-bit check); `script_ast` line-preserving `.com` patcher; `ComRunner` with staged atomic swap, log broadcast, cancellation, `FileUpdatedEvent` | Used by nothing; no jobs API |
| `spex-service` | `SpectrumService` (registry, metadata, real 2D plane), shared API types with `openapi`/`specta` derives | No jobs, slices, strips, files or conversion |
| `spex-server` | `GET /health`, `POST /spectra/open`, `GET /spectra/{id}`, `GET /spectra/{id}/plane`; `PathSandbox` | No WebSocket, no other routes |
| `apps/desktop/src-tauri` | `spex_health`, `spex_open_spectrum`, `spex_get_plane` | No events, no file watcher, no dialogs |
| `@spex/protocol` | Codec, `HttpDataProvider`, `TauriDataProvider`; drift-checked codegen | 3 of the 9 `SpectrumDataProvider` methods in architecture §3.3 |
| `@spex/canvas` | `ContextManager`, `TexturePool` (tiling), `Contour2DShader`, `Pixmap2DShader`, `Camera2D`, `Trace1DRenderer`, `HudOverlay2D`, `Plane2DPane`; harness in `packages/spex-canvas/harness/` | The UI still uses the Phase 0 `PlaneViewer` wrapper |
| `@spex/ui` | `PlaneWorkspace` (Phase 0 Hello Plane) | Everything in `P1-07` |

### Facts established in Phase 1 that later tickets rely on

- `FDF3SIZE`/`FDF4SIZE` are the sizes of **physical** Z/A, and like `FDSPECNUM` they count imaginary vectors too. In 4D `%02d%03d` masks the first field is A and the second is Z.
- `PS` applies `z · exp(+i(p0 + p1·i/N))` in degrees. `PsFlags` prints `PS -p0 37.5 -p1 -112.0`, rounded to 4 decimals. `spex-runner`'s `fmt_phase` uses the same text.
- `HT -ps0-0` matches the analytic-signal convention; `-zf` pads to the next power of two. `HT -ps90-180` is **not** implemented.
- `conv.tcl`'s NUS path needs `nmrWish`, so spex expands Bruker NUS data itself (`spex_conv::nus`, byte-identical to `nusExpand.tcl`) and never calls it (invariant 1). See `P1_FOLLOWUPS.md` `P1-12`.
- `spex-conv` follows `conv.tcl`'s default mode: water-referenced carriers and `MULT` scaling. `ConvOptions` selects `-topspin` carriers or no scaling.
- Old memory mappings stay valid across `spex-runner`'s atomic swap. This is tested.

---

## 2. Standing Rules for These Tickets

- **Backend logic goes in `crates/spex-service`.** `spex-server` and `src-tauri` stay thin adapters (AGENTS.md §3). An API type is defined once in `spex-service`, with `#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]` and `#[cfg_attr(feature = "specta", derive(specta::Type))]`.
- **Generated files are committed and drift-checked.** `pnpm codegen` regenerates the OpenAPI spec, `src/generated/openapi.ts` and `src/generated/tauri.ts`. `cargo test` and `pnpm test` fail when any of them is stale.
- **Rust `f64` fields become `number | null` in specta output.** `spex-core` rejects non-finite values, and `@spex/protocol` narrows them back (see `toSpectrumMetadata`). Every new metadata type needs the same narrowing plus a type-level test.
- **Spectral arrays are binary only** (invariant 2). WebSocket messages carry JSON events, never float arrays.
- **NMRPipe:** set `NMRBASE` from spex configuration, call tools by absolute path, and run `.com` scripts under `csh -f` after sourcing `nmrInit.linux239_64.com`. Tests that need it run only with `SPEX_NMRPIPE=1`.
- **Tooling:** `pnpm` is not on `PATH` on the dev machine; use `npx -y pnpm@10.34.10`. Playwright picks the WebGL backend from `SPEX_WEBGL=gpu|swiftshader`, and both must pass against the same baselines.

### Gates (every ticket)

```bash
cargo fmt --check
cargo clippy --locked --workspace --all-targets -- -D warnings
cargo test --locked --workspace
cargo check --locked -p spex-core --no-default-features --target wasm32-unknown-unknown
SPEX_NMRPIPE=1 cargo test --locked --workspace            # local, with /softwares/nmrpipe
pnpm install --frozen-lockfile && pnpm typecheck && pnpm lint && pnpm test
SPEX_WEBGL=gpu pnpm test:e2e && SPEX_WEBGL=swiftshader pnpm test:e2e
```

---

## 3. Tickets

### `P1-00`: Housekeeping (do first, in one small change on `main`)

* **Targets:** `docs/reference/NMRPIPE_FORMAT_SPEC.md`, workspace and crate `Cargo.toml` files, git branches and worktrees.
* **Deliverables:**
  1. Format spec:
     - Move `FDF3SIZE` (15) and `FDF4SIZE` (32) out of the per-dimension-code table. Describe them as physical Z/A sizes that count imaginary vectors.
     - Document the 4D mask field order (A, then Z) and the single-file stream layout (`FDPIPEFLAG=1`, Z inner, A outer).
     - Add a short "Processing conventions" section for `FT`, `HT` and `PS`, as listed in §1 above.
  2. Remove dependencies nothing uses yet: the `notify` and `spex-server` workspace entries, plus `lru`, `spex-conv` and `spex-runner` in `spex-server`. Ticket `P1-05` adds them back where it uses them.
  3. Delete the merged `claude/p1-*` branches and remove the stale `.claude/worktrees/p1-*` worktrees.
  4. **Human:**
     - Launch the desktop shell once (`pnpm dev:desktop`) and confirm the Hello Plane renders in WebKitGTK.
     - Add a git remote so `.github/workflows/ci.yml` runs for the first time.
* **Gate:** all gates in §2 pass. `cargo build` prints no unused-dependency warnings.

### `P1-05`: Full Backend Surface (`spex-service` + server + desktop + protocol)

* **Targets:** `crates/spex-service`, `crates/spex-server`, `apps/desktop/src-tauri`, `packages/spex-protocol`. Also `crates/spex-core/src/wire.rs`, for the strip-batch encoder only.
* **Deliverables:**
  1. **Spectra (service):** switch `SpectrumService` to `spex_core::reader::SpectrumReader`.
     - `SpectrumMetadata` v2:
       - all physical axes (X, Y, Z, A), each with `label`, `size`, `swHz`, `origHz`, `obsMhz`, `complex` and `domain` (`"freq" | "time"`);
       - `dims`, `fileTemplate` (null for single files), `dataRange` (null unless `FDSCALEFLAG` is set), and `noiseMad` (computed lazily and cached).
     - `plane(id, PlaneRequest)`: axis pair, fixed Z/A indices, real/imaginary/magnitude component, optional region.
     - `slice1d(id, axis, coords, complex)`.
     - `strips(id, [StripRequest])`.
     - `PlaneRequest` and `StripRequest` keep the shapes `spex-core` already defines; the service only validates them.
  2. **Wire:**
     - Add the architecture §3.2 strip-batch encoder to `spex_core::wire`, plus a strip fixture in `packages/spex-protocol/fixtures/wire/` produced by `tests/wire_golden.rs`.
     - Slices travel as raw f32 with `X-Dim-X` (HTTP), or a 16-byte frame with `height = 1` (IPC). Complex data sets flag bit 0 and interleaves real/imag.
  3. **Jobs (service):** `JobService` wraps `spex_runner::ComRunner`.
     - `run_script(path)`, `run_script_text(text, cwd)`, `cancel(job_id)`, `list()`.
     - Each job has a `JobEvent` stream: `Started`, `Log { stream, line }`, `Finished { exit_code }`, `Failed { message }`, `Cancelled`.
     - Every `FileUpdatedEvent` from the runner reopens the affected path in the registry: same id, new `Arc`. The swap is then broadcast to clients.
     - `NMRBASE` comes from configuration (see decision D1). Without it, job routes return a clear "NMRPipe not configured" error, and spectrum routes keep working.
  4. **Files (service):**
     - Read and write `.tab` through `spex_core::gdb`, staging and renaming every write.
     - Read a `.com` script; patch `PS` through `spex_runner::script_ast`, which returns the new text and a line-level diff.
     - Inspect a conversion directory (`spex_conv` → `ConversionSpec`) and emit `fid.com` from an edited spec.
  5. **Server routes** (all under `/api/v1`, all filesystem paths through `PathSandbox`, including job working directories and outputs):

     | Method & path | Body | Response |
     | :--- | :--- | :--- |
     | `GET /spectra/{id}/plane?xAxis&yAxis&z&a&component&x0&x1&y0&y1` | – | binary plane + `X-Dim-*`, `X-Noise-Mad`, `X-Dtype` |
     | `GET /spectra/{id}/slice1d?axis&x&y&z&a&complex` | – | binary slice |
     | `POST /spectra/{id}/strips` | `StripRequest[]` | binary §3.2 batch |
     | `DELETE /spectra/{id}` | – | 204 |
     | `GET /files/tab?path` / `PUT /files/tab?path` | `GdbTable` | JSON |
     | `GET /files/com?path` / `POST /files/com/patch-ps` | `{path, p0, p1, dim}` | `{text, diff}` |
     | `POST /conversion/inspect` / `POST /conversion/emit` | `{dir}` / `ConversionSpec` | `ConversionSpec` / `{text}` |
     | `POST /jobs` / `DELETE /jobs/{id}` / `GET /jobs` | `{scriptPath}` or `{text, cwd}` | `JobInfo` |
     | `GET /ws` | – | JSON event stream: `{"type":"job", ...}` and `{"type":"fileUpdated", path, mtimeMs, byteLen, spectrumIds}` |

     Every JSON route goes through `utoipa-axum`. Binary routes document their headers, as `get_plane` already does.
  6. **Desktop:**
     - The same operations as Tauri commands, with binary results as `tauri::ipc::Response` frames.
     - `JobEvent` and `FileUpdatedEvent` as tauri-specta events (`collect_events!`).
     - A `notify` watcher on every open spectrum path. External edits, for example a user running `nmrPipe` in a terminal, go through the same registry swap as runner events, debounced by 200 ms.
     - A native "Open…" dialog through `tauri-plugin-dialog`, exposed as a command that returns a path.
  7. **Protocol:**
     - Complete `SpectrumDataProvider` (architecture §3.3): `openSpectrum`, `closeSpectrum`, `fetchPlane(id, req)`, `fetchSlice1D`, `fetchStripsBatch`, `runJob(req, onEvent)` returning a handle with `cancel()`, `readGdbTable`, `writeGdbTable`, `readComScript`, `patchComPs`, `inspectConversionDir`, `emitFidCom`, `subscribeFileChanges(onChange)` returning an unsubscribe function.
     - `HttpDataProvider` owns one WebSocket, with exponential-backoff reconnection. After reconnecting it re-sends nothing; clients refetch their metadata.
     - `TauriDataProvider` uses the generated event helpers.
     - Add the strip-batch decoder to the codec.
     - Update architecture §3.3 to the final interface.
* **Gate:**
  - Route tests for every endpoint, including sandbox escapes and unknown ids.
  - Both adapters decode byte-identical `Float32Array`s from the committed plane, slice and strip wire fixtures.
  - With `SPEX_NMRPIPE=1`: an end-to-end test runs `fixtures/golden/nmrproc.com` through `POST /jobs`, sees `fileUpdated` on `/ws`, and refetches the plane to find the new data. The desktop equivalent calls the service functions directly.
  - A protocol-level test opens `fixtures/golden/cube3d/test%03d.ft3` and fetches XY planes at two Z indices, then XZ and YZ planes, all matching `spex-core` directly.
  - All gates in §2.

### `P1-08`: WASM DSP Bindings for Live Phasing

* **Targets:**
  - `crates/spex-core`: a new `src/wasm.rs` behind the `wasm` feature.
  - A new package, `packages/spex-dsp-wasm` (`@spex/dsp-wasm`).
  - Root `package.json` (the `build:wasm` script), `.github/workflows/ci.yml`, `AGENTS.md` §2–3 and `eslint.config.mjs`.
* **Deliverables:**
  1. `wasm-bindgen` exports:
     - `phase1d(re: Float32Array, im: Float32Array | undefined, p0, p1, pivotPoint?, zfht: boolean)`, returning the phased real part. When `im` is missing it runs `hilbert_imag` first.
     - `psFlags(p0, p1)`, returning the exact `PS` flag text.
     - `noiseMad(values)`.
     - Copy the inputs into WASM memory once per call. Return `Float32Array`s that the JS side owns.
  2. Build:
     - `cargo build -p spex-core --release --no-default-features --features wasm --target wasm32-unknown-unknown`;
     - then `wasm-bindgen --target web` using a `wasm-bindgen-cli` version pinned to match the `wasm-bindgen` crate.
     - Outputs go to `packages/spex-dsp-wasm/pkg/` and are git-ignored (see decision D2).
     - `@spex/dsp-wasm` exposes a typed `loadDsp(): Promise<Dsp>` wrapper. Typecheck must work before the first build, so the wrapper's types are hand-written and checked against the generated `.d.ts` in a test.
  3. Dependency matrix: `@spex/canvas` and `@spex/ui` may import `@spex/dsp-wasm`. `@spex/protocol` may not. Update `AGENTS.md` and `eslint.config.mjs` together.
  4. CI installs the pinned `wasm-bindgen-cli` (cached) and runs `pnpm build:wasm` before typecheck and test.
* **Gate:**
  - Vitest loads the WASM module in Node and matches the committed NMRPipe `HT`+`PS` outputs in `crates/spex-core/tests/data/nmrpipe/ht/` (e.g. `htps.ft1`, `ht500zfps.ft1`), as `tests/nmrpipe_parity.rs` does (relative 1e-5).
  - `psFlags` output equals `PsFlags` Display for a table of cases.
  - Phasing a 32,768-point slice takes under 2 ms in Node: a median of 50 runs, logged rather than asserted on CI.
  - The WASM check stays green, and all gates in §2 pass.

### `P1-07a`: UI Foundation on the New Canvas Engine

* **Targets:** `packages/spex-ui`, `apps/web`, `apps/desktop` (TS side only).
* **Deliverables:**
  1. **Zustand cold-state store** (`src/state/`):
     - open spectra and their metadata;
     - the active spectrum, view and plane selection (axis pair, Z/A indices);
     - contour settings (`fhi`, `mult`, `plev`, `nlev`, ramps), draw mode (`contour | pixmap | both`), keymap mode and recent files.
     - The store is the only place cold state lives. It is written on pointer release, never per frame (invariant 5).
  2. **Viewer:** replace `PlaneViewer` following `packages/spex-canvas` P1-06 hand-over and `harness/main.ts`.
     - Use `ContextManager`, `Plane2DPane` and `HudOverlay2D` stacked on the GL canvas, with `Camera2D.setData(nx, ny, [xCal, yCal])`.
     - Rubber-band zoom, wheel zoom, pan, `f` for full view, zoom history back, aspect lock. All of them go through the camera and HUD with no React state.
  3. **Contour and pixmap controls panel:** levels, `+`/`-` stepping via `stepContourLevels`, positive/negative HSV ramps, pixmap colour tables and scale. Every change is a uniform update.
  4. **`KeymapEngine`:** a table-driven key handler with Classic `nmrDraw` and Modern modes.
     - Take the Classic bindings from NMRPipe's own documentation: `/softwares/nmrpipe/man` and the `nmrDraw` help text in the install. **Do not guess them.** Record the source of each binding in the table.
     - Modern mode follows common viewer conventions and is documented in the same file.
  5. **`NmrDrawWorkspace` shell:** toolbar, viewer, side panels, and a status bar with the cursor readout (written to the DOM through a ref). Mount it in both apps in place of `PlaneWorkspace`.
  6. **Keep the e2e contract:** `data-testid="spex-plane-canvas"`, `data-state` and `data-gl-errors`, plus `spex-cursor-readout`.
* **Gate:**
  - Vitest for store reducers and keymap resolution.
  - Playwright on both backends:
    - Hello Plane still passes. Its baseline may change only deliberately, and then it is reviewed by eye.
    - Rubber-band zoom followed by history-back restores the image.
    - Stepping the contour level changes the image without any React commit (count commits through a test-only `React.Profiler` hook exposed in dev builds).
    - Keymap mode switching works.

### `P1-07b`: Plane Stepping, Live Phasing, Trial Processing and `.com` Editor

* **Depends on:** `P1-05`, `P1-08`, `P1-07a` merged.
* **Targets:** `packages/spex-ui` (`src/workspaces/nmrdraw/` and the store slices it owns), `apps/*` only if wiring changes.
* **Deliverables:**
  1. **Z/A stepping:** keys from the keymap and a slider. Prefetch the neighbouring planes through `fetchPlane` and keep at most 8 in an LRU of textures (`TexturePool` keys).
  2. **Slices:** X/Y slices at the cursor through `fetchSlice1D`, drawn with `Trace1DRenderer` either over the plane or in edge panes in the same `ContextManager`.
  3. **Phasing drawer:**
     - P0, P1 and pivot (`hud.setPivot`, `hud.dragPivotTo`) sliders phase the current slice with `@spex/dsp-wasm` and update it through `setTraceData` at 60 FPS with no React render.
     - A `-zfht` toggle, and the live `PS -p0 … -p1 …` text.
     - "Apply" calls `patchComPs` on the active `.com` script, shows the diff, and offers "Run".
  4. **1D trial `Proc` menu:** choose `SOL`, `SP`, `EM`, `GM`, `ZF`, `LP`, `FT`, `PS`, `POLY` or `CBF` with parameters, run it as a single-vector trial job (`spex-runner` trial chain through `runJob`), and overlay the result trace.
  5. **`.com` macro editor** (`M` key):
     - CodeMirror 6 with a small `.com` language mode: comments, `nmrPipe -fn` stages, flags.
     - Two-way `PS` sync: slider changes update the text through `patchComPs`; editing the `PS` line updates the sliders.
     - Save is staged and renamed.
     - "Run" streams job logs into a panel. The `fileUpdated` event reloads the view and keeps the camera.
* **Gate:** the roadmap's `P1-07` gate. Playwright loads the golden `.ft2`, steps a Z-plane (on `cube3d`), drags P0/P1, checks the `.com` text has the new `PS` flags, and runs the script.
  - The run step needs `SPEX_NMRPIPE=1`; in CI it is skipped with an explicit annotation.
  - Phasing-slider drags cause no React commits.

### `P1-07c`: Conversion Workspace (`conv.tcl` parity)

* **Depends on:** `P1-05` and `P1-07a` merged. Runs in parallel with `P1-07b`.
* **Targets:** `packages/spex-ui` (`src/workspaces/conversion/` and its own store slice).
* **Deliverables:**
  - A directory scanner (desktop: native dialog; web: a path inside the sandbox) that calls `inspectConversionDir`.
  - An editable dimension table bound to `ConversionSpec`: sizes, modes, SW, OBS, CAR, labels, byte order and the filter flags.
  - A live `fid.com` preview through `emitFidCom`, read-only and diffable against the file on disk.
  - "Write and run" (staged write, then `runJob`) and "Open result", which opens the output in `NmrDrawWorkspace`.
  - Messages for the cases the converter cannot handle: JEOL Delta output has not been checked against `delta2pipe`. (NUS data was converted unexpanded until `P1-12`; it is now expanded before the script runs.)
* **Gate:**
  - Playwright on `fixtures/golden/bruker_2d`: scan, edit one field, and confirm the preview equals the service's emitter output.
  - With `SPEX_NMRPIPE=1`, write and run, then open the result and check its header against `bruk2pipe` expectations.

---

## 4. Sequencing and File Ownership

| Wave | Tickets (parallel) | Owns | Must not touch |
| :--- | :--- | :--- | :--- |
| 0 | `P1-00` (here, on `main`) | docs, `Cargo.toml` files, branches | – |
| A | `P1-05` | `crates/spex-service`, `crates/spex-server`, `apps/desktop/src-tauri`, `packages/spex-protocol`, `spex-core/src/wire.rs` + `tests/wire_golden.rs` | `packages/spex-ui`, `apps/*/src` |
| A | `P1-08` | `spex-core/src/wasm.rs` (+ the `lib.rs` module line), `packages/spex-dsp-wasm`, root `package.json` scripts, `ci.yml`, `AGENTS.md`, `eslint.config.mjs` | protocol, server, UI |
| A | `P1-07a` | `packages/spex-ui`, `apps/*/src`, `e2e/` new specs | Rust crates, protocol |
| B | `P1-07b` | `spex-ui/src/workspaces/nmrdraw/`, the `nmrdraw` store slice, `e2e/` new specs | `src/workspaces/conversion/` |
| B | `P1-07c` | `spex-ui/src/workspaces/conversion/`, the `conversion` store slice, `e2e/` new specs | `src/workspaces/nmrdraw/` |

- **`pnpm-lock.yaml` and `Cargo.lock`:** several tickets add dependencies, so expect lockfile conflicts. Resolve them by regenerating, not by hand-merging.
- **Merge procedure for each wave:**
  1. Merge the branches into `main` one at a time.
  2. Run `pnpm codegen` and commit if anything changed.
  3. Run all of §2, including `SPEX_NMRPIPE=1` and both WebGL backends.
- **Wave A's `P1-07a`** uses only today's `fetchPlane(id)`. After `P1-05` merges, the Wave B tickets move to `fetchPlane(id, req)`.

---

## 5. Kickoff Prompts

### Wave A (three sessions, one worktree each, from `main` after `P1-00`)

```text
Read AGENTS.md, docs/architecture/SYSTEM_ARCHITECTURE.md, docs/reference/NMRPIPE_FORMAT_SPEC.md,
docs/specs/P1_COMPLETION.md and the AGENTS.md of every package you touch.
Implement ticket <P1-05 | P1-08 | P1-07a> exactly as specified in docs/specs/P1_COMPLETION.md §3.
Stay inside the "Owns" column of §4 for your ticket; report anything you needed outside it instead of editing it.
Do not finish until every gate in §2 and your ticket's Gate pass. Commit on your branch
(message ending "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"); do not push or merge.
Report: what was built, test counts, API changes other tickets will notice, anything left out.
```

### Wave B (two sessions, after Wave A is merged and green)

Use the same prompt with `P1-07b` or `P1-07c`.

---

## 6. Open Decisions

| # | Question | Recommendation |
| :--- | :--- | :--- |
| D1 | Where does `NMRBASE` come from? | An `SPEX_NMRBASE` environment variable plus an optional `spex.toml` (server: next to the data root; desktop: the app config dir), with `bintype` defaulting to `linux239_64`. Never inferred from `PATH`. Since 2026-12-23 the desktop app writes its `spex.toml` itself: Proc ▸ NMRPipe folder…. |
| D2 | Commit WASM build outputs, or build them? | Build them (`pnpm build:wasm`, with a pinned `wasm-bindgen-cli`) and git-ignore them. Committed `.wasm` files are not byte-reproducible across machines, so a drift check would be noisy. |
| D3 | WebSocket message format | JSON with a `type` tag, one shared socket per client, no binary frames (invariant 2). |
| D4 | Delta converter validation | Get one real JEOL `.jdf` dataset and run the emitted script through `delta2pipe`, under `SPEX_NMRPIPE=1`. Until then, the UI labels Delta conversion "unverified". |
| D5 | Bruker 3D `FnMODE=6` mismatch | **Resolved:** no mismatch on a real 3D HNCO; see `P1_FOLLOWUPS.md` F4 and `P1-12`. |

## 7. Phase 1 Exit Criteria

> **Phase 1 done (2026-12-19),** merged to `main` in `P1-35` ([`P1_CLOSEOUT.md`](P1_CLOSEOUT.md)). The GitHub-CI criterion is dropped by the user's decision: there is no GitHub remote, so the local `AGENTS.md` §4 gates (all passing on the merged tree, with `SPEX_NMRPIPE=1`) stand in for it. (Since then the repository is on GitHub, and `ci.yml` runs on every pull request.) The checklist below passed by hand in the web app; the desktop window checks are the user's.

- All `P1-*` gates pass on `main`, CI is green on GitHub (requires the remote from `P1-00`), and the desktop shell has been run by hand on Linux.
- A user can do all of this in both apps:
  - open any golden 2D or 3D spectrum and step planes;
  - phase a slice live and write `PS` back to the `.com` file;
  - run the script and see the view reload;
  - convert the golden Bruker directory.
