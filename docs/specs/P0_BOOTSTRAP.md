# Phase 0 Bootstrap & Agent Kickoff Playbook (`P0-01` – `P0-04`)

Use this specification immediately after extracting the Phase 0 scaffold into the `spex` repository.

---

## 1. Pre-Agent Checklist (Human — 2 Minutes)

Run these commands from the repository root:

```bash
# 1. Initialize Git and commit the Phase 0 baseline
git init -b main
python3 -m pip install -r fixtures/golden/requirements.txt   # pinned NumPy keeps fixtures byte-identical
python3 fixtures/golden/generate_fixtures.py                 # fixtures are committed; CI checks they regenerate identically
bash fixtures/golden/verify_with_nmrpipe.sh   # Checks every header with 64-bit showhdr; finds NMRPipe via its csh init script, skips if absent

# 2. Verify Rust toolchain (pinned in rust-toolchain.toml: 1.100.1 + wasm32 target; minimum 1.95)
rustup toolchain install
cargo check --workspace
cargo test --workspace

# 3. Install JS dependencies and verify TypeScript workspace
pnpm install
pnpm run typecheck
pnpm run lint

# 4. Initial clean commit before launching AI agents
git add .
git commit -m "chore(phase0): bootstrap spex workspace, docs, and golden fixtures"
```

> **Linux Desktop Prerequisite (Ubuntu 24.04 / 26.04):** Ensure Tauri WebKitGTK build headers are present:
> `sudo apt-get install -y libwebkit2gtk-4.1-dev build-essential curl wget file libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev`

---

## 2. Phase 0 Agent Tickets

| Ticket | Scope | Acceptance Gate |
| :--- | :--- | :--- |
| **P0-00** | Scaffold repair: resolvable `tauri-specta`/`specta` pins, pinned toolchain, ESLint with the dependency matrix, committed lockfiles and fixtures, fixture header fixes, NMRPipe `showhdr` verifier, CI fixes, format-spec corrections. | All Rust and TypeScript gates in Prompt A pass; `pnpm verify:fixtures` passes against local 64-bit NMRPipe. |
| **P0-01** | Complete workspace wiring (`spex-server` OpenAPI export via `utoipa-axum`, `apps/web` & `apps/desktop` Vite configs, Vitest configs). | `cargo check --workspace && pnpm run typecheck && pnpm run test` pass cleanly. |
| **P0-02** | Lock `@spex/protocol` adapters (`HttpDataProvider` + `TauriDataProvider`) and verify `tauri-specta` + OpenAPI codegen outputs. | Unit test asserts byte-identical `Float32Array` decoding from HTTP `ArrayBuffer` and Tauri `ipc::Response`. |
| **P0-03** | Build the **"Hello Plane" Vertical Slice**: `spex-core` loads `fixtures/golden/2d_real.ft2` -> served via `spex-server` AND `spex-desktop` -> rendered on a minimal WebGL2 `R32F` quad inside `@spex/canvas` -> mounted in `apps/web` and `apps/desktop`. | `apps/web` renders `2d_real.ft2` in Chromium with zero WebGL errors; `cargo test` passes header/slice assertions. |
| **P0-04** | Configure Playwright with Chromium WebGL2 flags (`--use-angle=vulkan`, `--ignore-gpu-blocklist`, SwiftShader CI fallback) and add 1 smoke visual snapshot test for the Hello Plane canvas. | `pnpm exec playwright test` passes headless. `SPEX_WEBGL=gpu` (default locally: ANGLE on Vulkan) or `SPEX_WEBGL=swiftshader` (default on CI) picks the backend; both share one snapshot baseline. |

---

## 3. Ready-to-Paste Kickoff Prompts for AI Coding Agents

### Prompt A — Phase 0 Vertical Slice (Run First on `main` or `feat/p0-vertical-slice`)

```text
Read `AGENTS.md`, `docs/architecture/SYSTEM_ARCHITECTURE.md`, `docs/reference/NMRPIPE_FORMAT_SPEC.md`, and `docs/specs/P0_BOOTSTRAP.md`.

Your task is to complete Phase 0 (`P0-01` through `P0-04`) for `spex`:
1. Implement minimal `FDATA` header reading (endian detection via `FDFLTORDER == 2.345`, `FDSIZE`, `FDSPECNUM`, `FDF2SW/ORIG/OBS`, `FDF1SW/ORIG/OBS`, with per-axis parameters looked up by the dimension code in `FDDIMORDER1/2`, per the lookup rule in `NMRPIPE_FORMAT_SPEC.md`) and 2D real `mmap` plane reading in `crates/spex-core`, gated behind `native-io` so `wasm32-unknown-unknown --no-default-features` still compiles.
2. Expose `GET /api/v1/spectra/{id}/plane` (binary `application/octet-stream` with `X-Dim-X`, `X-Dim-Y`) in `crates/spex-server` AND `spex_get_plane` (`tauri::ipc::Response`) in `apps/desktop/src-tauri`.
3. Implement `HttpDataProvider` and `TauriDataProvider` in `packages/spex-protocol`.
4. Implement a minimal WebGL2 `R32F` plane viewer in `packages/spex-canvas` (using `gl.NEAREST` + manual bilinear sampling in GLSL ES 3.00 and inverted ppm axis orientation).
5. Mount it in `apps/web` (with Vite dev server) so opening `fixtures/golden/2d_real.ft2` renders the 3 synthetic peaks.
6. Add Vitest unit tests (including high-ppm-on-left coordinate inversion) and a Playwright headless WebGL2 smoke test.

Do not mark the task complete until ALL verification gates pass:
- `cargo fmt --all -- --check`
- `cargo clippy --workspace --all-targets -- -D warnings`
- `cargo test --workspace`
- `cargo check -p spex-core --target wasm32-unknown-unknown --no-default-features`
- `pnpm run typecheck && pnpm run lint && pnpm run test`
- `pnpm exec playwright test` (headless WebGL2 smoke test)
```

---

### Prompt B — Parallel Phase 1 Agent Fan-Out (After Phase 0 Merges)

Once Phase 0 is green on `main`, spawn three isolated Git worktrees for parallel agents:

```bash
git worktree add ../spex-wt-core   -b feat/p1-core-dsp
git worktree add ../spex-wt-conv   -b feat/p1-conv-runner
git worktree add ../spex-wt-canvas -b feat/p1-webgl2-canvas
```

* **Worktree 1 (`feat/p1-core-dsp`):** Tickets `P1-01` & `P1-02` (`crates/spex-core` only — full 1D–4D `mmap`, `%03d` multi-file masks, hypercomplex unpacking, GDB `.tab`, WASM-ready 1D FFT/Hilbert/phasing).
* **Worktree 2 (`feat/p1-conv-runner`):** Tickets `P1-03` & `P1-04` (`crates/spex-conv` & `crates/spex-runner` only — Bruker/Varian/Delta parsers, `fid.com` emitter, 64-bit `nmrPipe` async runner + `.com` `PS` patcher + atomic swap).
* **Worktree 3 (`feat/p1-webgl2-canvas`):** Ticket `P1-06` (`packages/spex-canvas` only — full WebGL2 `R32F` logarithmic contour shader, pixmap mode, HSV ramps, rubber-band zoom/pan, crosshair HUD, superimposed 1D slices).
