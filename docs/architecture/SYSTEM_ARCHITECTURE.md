# spex — System & Module Architecture

This document defines the exact internal architecture, interfaces, wire protocols, and rendering pipeline for **spex** (64-bit NMRPipe GUI & Web Platform, Phases 1–3).

---

## 1. High-Level Data Flow

```text
┌─────────────────────────────────────────────────────────────────────────┐
│                     Shared Frontend (TypeScript)                        │
│  ┌──────────────────────────────┐   ┌────────────────────────────────┐  │
│  │      packages/spex-ui        │   │      packages/spex-canvas      │  │
│  │  React + Zustand (Cold)      │──▶│  WebGL2 R32F + 2D HUD Canvas   │  │
│  │  Imperative controllers (Hot)│   │  WASM 1D Phasing + SVG/PDF Exp │  │
│  └──────────────┬───────────────┘   └────────────────────────────────┘  │
│                 │                                                       │
│  ┌──────────────▼────────────────────────────────────────────────────┐  │
│  │                   packages/spex-protocol                          │  │
│  │              SpectrumDataProvider + BinaryFrameCodec              │  │
│  └──────────────┬──────────────────────────────────┬─────────────────┘  │
└─────────────────┼──────────────────────────────────┼────────────────────┘
                  │ Tauri IPC (ArrayBuffer)          │ HTTP Binary + WS
┌─────────────────▼──────────────┐    ┌──────────────▼────────────────────┐
│  apps/desktop/src-tauri        │    │  crates/spex-server (Axum)        │
│  tauri::ipc::Response + specta │    │  utoipa-axum + PathSandbox        │
└─────────────────┬──────────────┘    └──────────────┬────────────────────┘
                  └───────────────┬──────────────────┘
                                  ▼
┌─────────────────────────────────────────────────────────────────────────┐
│                        Shared Rust Core Crates                          │
│  ┌──────────────────┐   ┌──────────────────┐   ┌─────────────────────┐  │
│  │ crates/spex-core │   │ crates/spex-conv │   │ crates/spex-runner  │  │
│  │ FDATA, file IO,  │   │ Bruker, Varian,  │   │ 64-bit nmrPipe CLI, │  │
│  │ GDB, DSP, Fits   │   │ Delta -> fid.com │   │ .com AST, Atomic IO │  │
│  └──────────────────┘   └──────────────────┘   └─────────────────────┘  │
└─────────────────────────────────────────────────────────────────────────┘
```

---

## 2. Rust Backend Crates (`crates/`)

### 2.1 `crates/spex-core`

Pure 64-bit library with feature flag `native-io` (enabled by default for `std::fs`). With `--no-default-features`, it compiles to `wasm32-unknown-unknown` for client-side phasing and parsing in the browser.

#### Submodules
- **`fdata`**: Parses/writes the 512-float (2,048-byte) `FDATA` header, detects byte order via `FDFLTORDER` (`2.345`), and maps logical axes (`FDDIMORDER`) to physical storage axes.
- **`axis`**: Exact conversions between `pts`, `Hz`, `ppm`, and `sec`; header origin mutation for interactive chemical-shift calibration.
- **`storage`** (`#[cfg(feature = "native-io")]`):
  - Single-file reader for 1D, 2D, and single-file 3D/4D streams. It uses positioned reads, not `mmap`: `nmrPipe -ov -out` in a terminal truncates a file in place, which gives an I/O error here and would be a `SIGBUS` through a map.
  - Multi-file template reader supporting `%03d` (3D) and `%02d%03d` (4D) filemasks with bounded LRU file-handle caching.
  - Hypercomplex unpacking (separated real/imag along X; interleaved real/imag along Y/Z/A).
  - Arbitrary axis permutation (`XY`, `XZ`, `YZ`, etc.) and cropped sub-region extraction.
- **`dsp`**:
  - In-memory 1D FFT (`rustfft`).
  - On-the-fly Hilbert transform with optional temporary zero-fill (`-zfht`) to reconstruct imaginary components when phasing spectra where imaginary data was deleted (`-di`).
  - Real-time 0th/1st-order phasing (`P0`, `P1`, `pivot`) returning both the phased 1D vector and exact NMRPipe `PS -p0 ... -p1 ...` flags.
  - Robust MAD (Median Absolute Deviation) noise estimator for contour auto-scaling.
- **`gdb`**: Lossless parser and serializer for NMRPipe `.tab` ASCII tables preserving `REMARK`, `DATA`, `VARS`, `FORMAT`, and typed columns.
- **`peaks`**: 1D–4D local-extrema peak picker with positive/negative height thresholds, exclusion masks, and parabolic sub-pixel centering; chemical-shift calibration of headers.
- **`project`** and **`extract`**: 1D and 2D projections (`max`, `min`, `sum`, `skyline`; the files of `proj3D.tcl`/`proj4D.tcl`), and vectors and planes cut out as NMRPipe files. **`showhdr`** prints a header as NMRPipe's program does.
- **`reader`** and **`wire`**: the `SpectrumReader` trait below, and the binary framing of §3.
- **Fits and image analysis** (Phase 3), without file access, so that the same code runs natively and as WASM:
  - **`models`** and **`fits`**: curve models, relaxation and evolution series (`showEvolve.tcl`), `modelXY` output, and 2D DOSY (`dosyView.tcl`).
  - **`coupling`** and **`hsqc_trosy`**: IP/AP doublet pairing, $J$ and RDC (`ipap.tcl`); the same from HSQC/TROSY pairs.
  - **`acme`**: COSY multiplets with ACME's signal model, the amplitude held or fitted.
  - **`roi`**: ROI statistics and histograms, PCA and pixel classes of a 2D stack (`imageView.tcl`).
- **`wasm`** (feature `wasm`): what `@spex/dsp-wasm` exports.

#### Core Rust Traits & Structs

```rust
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct PlaneRequest {
    pub x_axis: usize,             // Logical axis index (0..dims)
    pub y_axis: usize,
    pub fixed_indices: [usize; 4], // Z/A indices for 3D/4D cubes
    pub component: QuadComponent,  // Real, Imag, or Magnitude
    pub region: Option<Region2D>,  // Optional cropped bounding box (pts)
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct StripRequest {
    pub id: String,
    pub x_axis: usize,
    pub y_axis: usize,
    pub fixed_indices: [usize; 4],
    pub x_range: [usize; 2],
    pub y_range: [usize; 2],
}

pub trait SpectrumReader: Send + Sync {
    fn header(&self) -> &FdataHeader;
    fn read_plane_le(&self, req: &PlaneRequest) -> Result<PlaneBuffer, CoreError>;
    fn read_slice_1d(&self, axis: usize, coords: [usize; 4], complex: bool) -> Result<Slice1D, CoreError>;
    fn read_strips_batch(&self, reqs: &[StripRequest]) -> Result<PackedStripsBuffer, CoreError>;
}
```

---

### 2.2 `crates/spex-conv` (`conv.tcl` Parity)

Native spectrometer directory parsers and deterministic `fid.com` generator:
- **`parsers/bruker`**: Reads `acqus`, `acqu2s`, `acqu3s`, `acqu4s`, `pulseprogram`, the delay lists, and `nuslist`. The loop order of 3D data comes from `aqseq` in the pulse program, and a dimension without quadrature makes a 3D a pseudo-3D series (`P1_FOLLOWUPS.md`). Extracts `TD`, `SW_h`, `SFO1`, `O1`, `BYTORDA`, `DTYPA`, `FnMODE` (States, States-TPPI, Echo-AntiEcho, Rance-Kay), and digital-filter group delay (`GRPDLY` / `DECIM` / `DSPFVS`).
- **`parsers/varian`**: Parses `procpar` (`np`, `sw`, `sfrq`, `tof`, `ni`, `ni2`, `phase`, `phase2`, `array`) and detects `fid` binary format.
- **`parsers/delta`**: Reads JEOL Delta `.jdf` headers.
- **`model` & `emitter`**: Normalizes all formats into an editable `ConversionSpec` struct and renders deterministic `fid.com` scripts targeting 64-bit `bruk2pipe`, `var2pipe`, or `delta2pipe`. For a series the script also stores each plane's tau value and puts the planes in order.
- **`nus`** and the `spex-nus` program: Bruker NUS expansion, schedules and masks, and the 64-bit stand-ins for the `nmrWish` scripts that NMRPipe's own scripts call (`AGENTS.md` invariant 1).

---

### 2.3 `crates/spex-runner`

Safe 64-bit external process execution and `.com` script manipulation:
- **`env`**: Validates `NMRBASE`, `NMRBIN`, and `csh`/`tcsh` at startup; inspects ELF/Mach-O headers to confirm 64-bit binaries and reject legacy 32-bit executables. Environment contract:
  - `NMRBASE` comes from spex's own configuration, never from the caller's shell or `PATH` search (a shell may have no NMRPipe variables, or other `nmrPipe` wrappers earlier on `PATH`).
  - Tools are called by absolute path under `NMRBIN` (e.g. `$NMRBASE/nmrbin.linux239_64`). An NMRPipe install also ships 32-bit trees such as `nmrbin.linux9`; these are rejected.
  - `.com` scripts run as `csh -f` after sourcing `$NMRBASE/com/nmrInit.<NMRBINTYPE>.com`, which sets `NMRBIN`, `NMRTXT`, `TCLPATH`, `LD_LIBRARY_PATH` and the `NMR_*` flags.
  - Integration tests that need NMRPipe run only when `SPEX_NMRPIPE=1`; hosted CI uses the committed golden fixtures.
- **`runner`**: plans and runs a script job: which programs it may call, the tripwires and stand-ins on its `PATH`, staged outputs.
- **`proc_script`**, **`nus_script`**, **`proc_parm`**, **`proc1d`**, **`quant_tools`**: the scripts spex writes and reads back: `basicFT1–4.com` form, NUS reconstruction, nmrDraw's `procParm.txt`, Auto-Process 1D, and the Phase 3 fitting and image jobs.
- **`sys`**: what differs between systems. On Windows no job runs (`JOBS_UNSUPPORTED`).
- **`script_ast`**: Line-preserving `.com` pipeline parser. Reads and patches `PS -p0 <val> -p1 <val>` flags and constructs single-vector 1D trial `Proc` chains (`SOL`, `SP`, `EM`, `GM`, `ZF`, `LP`, `FT`, `PS`, `POLY`, `CBF`) without altering user comments.
- **`executor`**: Async `tokio::process::Command` runner with process-group cancellation (`SIGTERM` $\to$ `SIGKILL`) and streaming `stdout`/`stderr` broadcast channels (bytes that are not UTF-8 are replaced, not refused). `shutdown_signal()` resolves on `SIGTERM`, `SIGINT` or `SIGHUP`; both hosts then await `JobService::shutdown()`, because scripts run in process groups of their own. For a host that dies without doing so (`SIGKILL`, a crash), each script has a `guard`: a `/bin/sh` that waits on a pipe from the host and, when it closes unasked, stops the script's process group and removes its staging and temporary files. It is dismissed before outputs are moved into place. When both die at once (a power cut), the next job in the folder removes what the record of the cut-off one lists (`leftovers`).
- **`atomic_io`**: Redirects `-out` targets to sibling staging files/directories, verifies exit status `0`, atomically renames, and emits `FileUpdatedEvent { path, mtime_ms, byte_len }`. For a `%03d` series the folder is swapped, and everything in the old one that is not a plane of that series moves into the new one.

---

### 2.4 `crates/spex-service` (Shared Backend Logic)

Transport-neutral layer under both backends, so `spex-server` and `apps/desktop/src-tauri` cannot drift apart:
- **`SpectrumService`**: owns the `SpectrumRegistry` (thread-safe table of `Arc` spectrum handles keyed by `(canonical_path, mtime, byte_len)`, so a replaced file gets a new handle) and turns requests into metadata and plane buffers. Calls that read files are blocking; adapters run them on blocking-safe threads.
- **API types** (`SpectrumMetadata`, `AxisMetadata`, `HealthResponse`, requests): defined once with `serde`. The `openapi` feature adds `utoipa::ToSchema` for the server's OpenAPI document; the `specta` feature adds `specta::Type` for the desktop bindings. Both code generators therefore describe the same Rust types.
- **`ServiceError`**: transport-neutral errors that each adapter maps to HTTP status codes or IPC error strings.
- **`JobService`** (`jobs`): running jobs and the last 100 finished ones, their events and cancelling. Each job has a `ComRunner` of its own. When it commits its outputs, the open spectra they belong to are reloaded under the same id before `FileUpdated` is sent.
- **`watch`**: the same reload for files that another program writes.
- **Files and scripts:** `files` (`.tab` and `.com`, staged writes), `conversion`, `processing`, `nus`, `projections`, `extract`, `peaks`, `strips`, and `quant` (input files and scripts of the Phase 3 jobs).
- **`access`**: the levels `view`, `edit` and `full`. **`paths`**: paths as clients see them, with `/` on every system.

### 2.5 `crates/spex-server` (Axum HTTP/WebSocket Server)

- **`state`**:
  - `SpectrumService` (from `spex-service`), shared across handlers.
  - `PathSandbox`: Restricts filesystem access to configured workspace roots; relative paths resolve against the first root.
- **`origin`**: refuses requests from other sites' pages, on every route and the WebSocket. `Host` must be `localhost`, an IP address or the host of an allowed origin (against DNS rebinding); `Origin`, when sent, must match `Host` or be in `SPEX_ALLOWED_ORIGINS`. Only allowed origins get CORS headers.
- **`access`**: runs after `origin`. With `SPEX_TOKEN` set, every request but `GET /health` needs it as a bearer token (`401`), the WebSocket too. `SPEX_ACCESS` is `view`, `edit` or `full`; `ROUTES` gives the level of every route, a route missing there needs `full`, and a test compares the table with the OpenAPI document (`403`). NMRPipe is configured only for `full`. `/health` reports the level, and the interface greys out the rest (`spex-ui/src/state/limits.ts`). One server is one user: an application that embeds spex starts one for each (`docs/EMBEDDING.md`).
- **Blocking Isolation**: All file reads, peak picking, and projections run inside `tokio::task::spawn_blocking`.
- **Binary Endpoints** (`application/octet-stream` with metadata headers `X-Dim-X`, `X-Dim-Y`, `X-Noise-Mad`, `X-Frame-Flags`, `X-Dtype: float32-le`):
  - `GET /api/v1/spectra/{id}/plane`
  - `GET /api/v1/spectra/{id}/slice1d`
  - `POST /api/v1/spectra/{id}/strips` and `…/strips/from-table` (packed binary frame of N strips)
  - `POST /api/v1/spectra/{id}/projection`
- **JSON Endpoints** (documented via `utoipa-axum`):
  - Spectrum open/close/metadata, `.com` script read/patch/run, conversion directory inspection, GDB `.tab` CRUD, peak picking, chemical shift calibration, and Phase 3 quantitative endpoints.
- **WebSocket Endpoint**:
  - `GET /api/v1/ws` streaming `JobEvent` logs/progress and `FileUpdatedEvent` invalidations.

---

## 3. Binary Wire Protocol (`packages/spex-protocol` / `@spex/protocol`)

### 3.1 Single 2D Plane Frame
- **HTTP:** Raw little-endian `f32` bytes in response body (`width * height * 4` bytes, row-major Y-outer, X-inner). Dimensions and metadata passed in HTTP headers (`X-Dim-X`, `X-Dim-Y`, `X-Noise-Mad`, and `X-Frame-Flags` with the same bits as the IPC flags word; absent means 0).
- **1D slices** use the same framing with `height = 1`; a complex slice sets flag bit 0 and interleaves real and imaginary values (`2 * width` floats).
- **Tauri IPC:** `tauri::ipc::Response::new(bytes)` returning an `ArrayBuffer` directly to `invoke()`, preceded by a 16-byte little-endian binary header:
  - Bytes `0..4`: `u32` width (`x_size`)
  - Bytes `4..8`: `u32` height (`y_size`)
  - Bytes `8..12`: `f32` `noise_mad`
  - Bytes `12..16`: `u32` flags (`bit 0`: complex interleaved)
  - Bytes `16..`: `f32` payload

### 3.2 Packed Multi-Strip Batch Frame (`scroll.tcl` / `stripPlot.tcl`)
- Bytes `0..4`: `u32` strip count $K$
- For each strip $k \in [0, K-1]$:
  - `u32` `width`, `u32` `height`, `f32` `noise_mad`, `u32` `reserved`
  - `width * height * 4` bytes of little-endian `f32` data
- Identical over HTTP (whole response body) and IPC (`ipc::Response`). Encoder: `spex_core::wire::encode_strip_batch`; decoder: `decodeStripBatch`; fixture: `fixtures/wire/strips.bin`.

### 3.3 `SpectrumDataProvider` TypeScript Interface

The signatures as of 2026-12-23; `packages/spex-protocol/src/index.ts` has them with their comments and is right where the two differ. The methods marked `?` exist only where the host has them: `listDirectory` over HTTP, the others in the desktop app.

```typescript
export interface SpectrumDataProvider {
  health(): Promise<HealthResponse>;
  openSpectrum(path: string): Promise<SpectrumMetadata>;
  getSpectrum(id: string): Promise<SpectrumMetadata>;
  headerText(id: string): Promise<string>;
  closeSpectrum(id: string): Promise<void>;
  fetchPlane(id: string, req?: PlaneRequest): Promise<PlaneFrame>;
  fetchSlice1D(id: string, req: Slice1DRequest): Promise<Slice1DFrame>;
  fetchStripsBatch(id: string, reqs: StripRequest[]): Promise<StripFrame[]>;
  stripsFromTable(id: string, req: StripsFromTableRequest): Promise<StripFrame[]>;
  fetchProjection(id: string, req: SpectrumProjectionRequest): Promise<PlaneFrame>;
  pickPeaks(id: string, req?: PickPeaksRequest): Promise<GdbTable>;
  centerPeak(id: string, req: CenterPeakRequest): Promise<CenteredPeak>;
  calibrateSpectrum(id: string, req: CalibrateSpectrumRequest): Promise<CalibrateSpectrumResponse>;
  runJob(req: JobRequest, onEvent: (ev: JobEvent) => void): Promise<JobHandle>;
  listJobs(): Promise<JobInfo[]>;
  readGdbTable(path: string): Promise<GdbTable>;
  writeGdbTable(path: string, table: GdbTable): Promise<GdbTable>;
  readComScript(path: string): Promise<ComScript>;
  writeComScript(path: string, text: string): Promise<ComScript>;
  patchComPs(req: PatchPsRequest): Promise<PatchPsResponse>;
  inspectConversionDir(dir: string, options?: InspectOptions): Promise<ConversionSpec>;
  conversionFileSize(dir: string, file: string): Promise<number | null>;
  emitFidCom(spec: ConversionSpec): Promise<string>;
  expandNus(dir: string, spec: ConversionSpec): Promise<string>;
  writeNusMask(dir: string, spec: ConversionSpec): Promise<string>;
  processingDefaults(fid: string, script?: string, pseudo3d?: boolean): Promise<ProcessingDefaults>;
  readProcParm(req: ProcParmReadRequest): Promise<ProcParmLoaded>;
  writeProcParm(req: ProcParmWriteRequest): Promise<ProcParmWritten>;
  writeProjections(req: ProjectionsRequest): Promise<ProjectionsWritten>;
  extract(req: ExtractRequest): Promise<ExtractWritten>;
  proc1d(req: Proc1dRequest): Promise<Proc1dScript>;
  quantPlan(req: QuantRequest): Promise<QuantPlan>;
  emitProcScript(params: ProcParams): Promise<string>;
  parseProcScript(text: string): Promise<ProcParams | null>;
  nusScript(req: NusScriptRequest): Promise<NusScriptPlan>;
  resampleNus(req: ResampleNusRequest): Promise<ResampledNus>;
  parseNusScript(text: string): Promise<NusScriptParams | null>;
  subscribeFileChanges(onChange: (ev: FileUpdatedEvent) => void): () => void;
  pickPath?(options: { directory: boolean; start?: string }): Promise<string | null>;
  listDirectory?(path: string): Promise<DirectoryListing>;
  setWindowTitle?(title: string): Promise<void>;
  onCloseRequested?(mayClose: () => Promise<boolean>): () => void;
  onFilesDropped?(onDrop: (dropped: DroppedItem) => void): () => void;
  quit?(): Promise<void>;
  // Desktop only: the NMRPipe folder jobs use (Proc ▸ NMRPipe folder…). A server has no such route.
  nmrPipeSettings?(): Promise<NmrPipeSettings>;
  setNmrPipeFolder?(folder: string): Promise<NmrPipeSettings>;
}
```

- Types come from the generated OpenAPI schemas (`spex-service` is the single source for both transports). `SpectrumMetadata` lists every physical axis (`label`, `size`, `swHz`, `origHz`, `obsMhz`, `complex`, `domain: "freq" | "time"`) plus `dims`, `fileTemplate` (for `%03d` series), `dataRange` and `noiseMad` (both computed lazily, so `null` until a plane was read).
- **Events.** `JobEvent` is `started | log{stream,line} | finished{exitCode} | failed{message} | cancelled`; `FileUpdatedEvent` is `{path, mtimeMs, byteLen, spectrumIds}` and is sent after the open spectra in `spectrumIds` were swapped to the new data (same id, new `Arc<DatasetHandle>`). A job's `fileUpdated` events precede its terminal event. Over HTTP they arrive on `/api/v1/ws` as `{"type":"job", jobId, event}` and `{"type":"fileUpdated", ...}`; over IPC as the tauri-specta events `spexJobEvent` and `spexFileUpdated`. Events may arrive before `runJob`'s start request returns; both adapters buffer them by job id (`JobEventRouter`).
- **`TauriDataProvider`**: Wraps the `tauri-specta` generated commands and events and decodes `ArrayBuffer` responses with the §3.1/§3.2 codec. specta types Rust `f64` as `number | null`; the adapter narrows metadata and conversion specs back to the OpenAPI types and rejects nulls.
- **`HttpDataProvider`**: `fetch` for JSON and binary routes plus one shared `WebSocket`, open while anything listens, reconnecting with exponential backoff (500 ms doubling to 10 s by default). The server re-sends nothing after a reconnect, so the provider catches up: jobs that ended meanwhile get their last event from `GET /jobs` (a job the server no longer knows ends as `failed`), and open spectra are announced as updated. A spectrum the server forgot in a restart is opened again under the id the client already has. For embedded use `headers` may be a function, asked before each request, and `webSocketUrl` may fetch a ticket before each connection.

### 3.4 Package Entry Points & Codegen

- `@spex/protocol` exports types and the binary codec only, so it never loads a transport. Adapters live in subpaths: `@spex/protocol/http` (`HttpDataProvider`) and `@spex/protocol/tauri` (`TauriDataProvider`, which imports the generated bindings, and with them `@tauri-apps/api`, lazily). `apps/web` may import only the HTTP adapter and `apps/desktop` only the Tauri one; `@spex/ui` imports neither. ESLint enforces all three.
- The Rust encoder for both framings is `spex_core::wire`. Committed fixtures in `packages/spex-protocol/fixtures/wire/` are checked against it by `cargo test -p spex-core --test wire_golden` and decoded by the TS tests, which assert byte-identical results over HTTP and IPC.
- Generated files are committed and checked for drift:
  - `packages/spex-protocol/openapi/spex-server.openapi.json` from `spex-server` (`pnpm openapi:export`; checked by `cargo test -p spex-server`), and `src/generated/openapi.ts` from that spec via `openapi-typescript` (checked by `pnpm --filter @spex/protocol test`).
  - `src/generated/tauri.ts` from the desktop crate's `specta_builder()`, which is also its invoke handler (`pnpm bindings:export`; checked by `cargo test -p spex-desktop`).
  - `pnpm codegen` regenerates all three.

---

## 4. WebGL2 Rendering Engine (`packages/spex-canvas` / `@spex/canvas`)

Pure TypeScript, zero React/Zustand/Tauri imports.

1. **`ContextManager`**: Owns a **single WebGL2 context** per canvas. Multi-pane layouts (main 2D + X/Y projections + 24+ 3D strips) render via `gl.viewport()` and `gl.scissor()`.
2. **`TexturePool`**: Uploads 2D planes as `gl.R32F` (`gl.RED`, `gl.FLOAT`) with `gl.NEAREST` filtering. Performs **manual bilinear interpolation in the fragment shader** so rendering works identically on Linux/Mesa drivers without `OES_texture_float_linear`. Automatically tiles planes exceeding `MAX_TEXTURE_SIZE`.
3. **`Contour2DShader`**: Evaluates logarithmic contour levels per pixel:
   $$L(v) = \left\lfloor \frac{\ln(|v| / \text{fhi})}{\ln(\text{mult})} \right\rfloor$$
   Compares $L(v)$ across screen-space neighbors (`dFdx`/`dFdy` or 2×2 texel taps) to draw crisp, anti-aliased iso-contours. Adjusting `fhi`, `mult`, `plev`, `nlev`, or HSV color ramps updates shader uniforms only—zero CPU recalculation.
4. **`Pixmap2DShader`**: Continuous raster intensity rendering (`-pix` mode) via 1D HSV/diverging color LUT textures.
5. **`MultiOverlayCompositor`**: Renders $N$ overlaid spectrum textures with independent palettes, thresholds, and visibility toggles (`view2D.tcl` / `specView.tcl`).
6. **`Trace1DRenderer`**: Instanced WebGL2 polyline renderer for superimposed X/Y/Z/A slices, live WASM-phased 1D traces and edge projections.
7. **`Camera2D`**: Manages inverted NMR chemical-shift matrices, zoom history stack, square aspect-ratio lock, rubber-band zoom box, and linked-camera groups.
8. **`HudOverlay2D`**: Crisp 2D Canvas overlay for axis ticks, unit labels, crosshairs, peak markers/boxes/labels, IP/AP doublet connectors, and interactive pivot-line drag handles.
9. **`XYPlotPane`** (`xy/`): scatter and line plots with error bars, brushing and hit tests (`plotTab`).
10. **`StripGridPane`**, **`PeakLayer`** and `drawRoiOverlay`: the virtualized strip grid, instanced peak markers, and ROI outlines.
11. **Vector export** (`export/`): marching-squares contours, axes and annotations of the view as **SVG**, **PDF** and **EPS** (`exportSvg`, `exportPdf`, `exportEps`).

---

## 5. Shared UI Workspaces (`packages/spex-ui` / `@spex/ui`) & App Shells (`apps/`)

### 5.1 State Architecture
- **Cold Store (Zustand):** one store per viewer (`createSpexStore`, `state/store.ts`): open spectra, plane and view, contours and pixmap, units, keymap, recent files, and the settings of the nmrDraw, conversion and shell panels. What has to outlive a workspace that is not shown (unsaved peaks, scripts and tables, running jobs) is kept per store by `state/drafts.ts`.
- **Hot path (imperative controllers, such as `nmrdraw/plane-controller.ts`):** Cursor tracking, zoom-box dragging, P0/P1/pivot sliders, contour wheel stepping, and frame scrubbing bypass React and drive `@spex/canvas` uniforms + WASM phasing directly at 60 FPS; final values commit to Zustand on pointer release.
- **`KeymapEngine`**: Supports **Classic `nmrDraw` Mode** (`r` redraw, `f` full view, `z` zoom, `h`/`v` slices, `m` macro editor, `e` exit mode, `P` hard-copy plot, `+`/`-` contour height, 3-button mouse actions) and **Modern Mode**.

### 5.2 Workspaces (Phases 1–3)
1. **`NmrDrawWorkspace`** (`nmrDraw`): 2D contour/pixmap viewport, 3D/4D Z/A stepping, X/Y/Z/A slice overlays, live WASM P0/P1/pivot phasing + `-zfht` Hilbert toggle, 1D trial `Proc` runner, CodeMirror 6 `.com` script editor (a window or the dock) with `PS` sync and NMRPipe's own templates and help (`docs/specs/SCRIPT_EDITOR.md`), 2D Limits/Calibration modal, Peak Picker & `.tab` editor, Vector Export dialog.
2. **`ConversionWorkspace`** (`conv.tcl`): Bruker/Varian/Delta scanner in the layout of NMRPipe's `bruker` window, with calibration, digital filter, pseudo-3D loop and tau list, live `fid.com` preview & runner. Every entry is checked (`conversion/check.ts`); a script with an invalid one is neither saved nor run.
3. **`OverlayWorkspace`** (`view2D.tcl`, `specView.tcl`): Multi-spectrum layer stack, per-layer palette/scale/visibility, linked vs. independent zoom.
4. **`StripWorkspace`** (`scroll.tcl`, `stripPlot.tcl`): Root `.tab` navigator, multi-strip WebGL2 grid (single or `-pair` backbone walks), XY/XZ/YZ axis permutation, strip sorting & export.
5. **`PlotTabWorkspace`** (`plotTab.tcl`): GDB `.tab` data grid + multi-column XY scatter/line plotter with error bars and summary stats.
6. **`SeriesFitWorkspace`** (`showEvolve.tcl`, `showSim1D.tcl`, `dosyView.tcl`): Paginated curve grids for `autoFit`/`nlinLS`/`modelXY` evolution curves, 1D lineshape component/residual overlays, and DOSY decays.
7. **`CouplingWorkspace`** (`ipap.tcl`, `ACME`): IP/AP doublet linker against reference `.tab` lists with RDC/$J$-splitting export; the same from HSQC/TROSY pairs; COSY multiplet overlay & fitting UI.
8. **`ImageStackWorkspace`** (`imageView.tcl`): Multi-frame 2D stack scrubber, ROI selector, intensity histograms, and PCA/`imClassify` score & loading plots.

### 5.3 App Shells
- **`apps/desktop` (Tauri v2 — `spex` binary):** `<SpexViewer />` over its window, native OS file dialogs, and `tauri-specta` build-time binding generation. Planned, not built: detaching a workspace into a second window (e.g., strips on a second monitor).
- **`<SpexViewer />` (`@spex/ui`):** the shell itself: the workspaces, their switcher, the error screen and the question about unsaved work. Everything that reaches outside its element is a prop, off by default except the question on closing the page. It undoes a host page's element styles, keeps its windows inside its element, and takes the keyboard only from itself.
- **`packages/spex-viewer` (`@spex/viewer`):** the component as other web applications install it: plain ES modules, types in one file per entry, and the WASM file beside them (`scripts/package.mjs`). `e2e/host` is such an application.
- **`apps/web` (Vite + React):** `<SpexViewer />` over the whole window with `HttpDataProvider`, for development.
- **Both apps** show what another program writes to an open file (`nmrPipe` in a terminal): `spex-service::watch` watches its folder with `notify` and reloads it.
