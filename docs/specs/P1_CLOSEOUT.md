# P1-CLOSEOUT: remaining Phase 1 work and parity issues before Phase 2

Status: **planned** (2026-12-19). Tickets `P1-31` to `P1-35`. This collects what [`P1_PROC_PARITY.md`](P1_PROC_PARITY.md) (`P1-19`–`P1-26`) and [`P1_NUS.md`](P1_NUS.md) (`P1-27`–`P1-30`) left open, from their Done entries and the tickets' hand-over notes. It ends with Phase 1's exit ([`P1_COMPLETION.md`](P1_COMPLETION.md) §7) and the merge to `main`.

User decisions (2026-12-19):
- **`-xz`/`-xa` plane extraction:** extend the `readROI` stand-in that `P1-28` added, so NMRPipe's `ext_xz.com` and `ext_xa.com` run with it, and allow both scripts.
- **NUS items with no reference output** (Varian NUS expansion, `nusCompress.tcl` compress mode, averaging a duplicate Bruker increment, 4D NUS): deferred until after Phase 2 (§3). No `nmrWish` runs for them.
- **Exit criteria:** local gates only. There is no git remote, so the "CI green on GitHub" part of `P1_COMPLETION.md` §7 is dropped for now. `main` gets the work by a local merge once every local gate passes and both apps have been run by hand.

## 1. Open items, and where each goes

| # | Item | Source | Goes to |
| --- | --- | --- | --- |
| C1 | Hand-written scripts can call NMRPipe `.com` scripts that reach `nmrWish` with no tripwires in place, when no allowed script made a job folder | `p1-ext-scripts` hand-over | `P1-31` |
| C2 | `-xz`/`-xa` refused (`ext_xz.com`, `ext_xa.com` call `readROI`) | `P1_PROC_PARITY.md` §5.7 | `P1-31` |
| C3 | The factor `-sum -scale` projections use is a guess (÷ points summed) | `P1-24` | `P1-31` |
| C4 | Not observed in nmrDraw: where Save Parameters writes `NUS_RECON_VAL` and its text; whether NUS mode writes `-xBASEARG_FINAL` or `-xBASEARG` | `P1-28` | `P1-32` |
| C5 | Not observed: which file the FT script processes in resampling mode; the Extrapolate-off output name there (`ist_nonuszf_us.ft2` is a guess); what `resample.log` holds | `P1-30` | `P1-32` |
| C6 | spex writes no `resample.log` | `P1-30` | `P1-32` |
| C7 | Not observed: the values nmrDraw passes to Auto Process 1D's `proc1d` as `$2`/`$3` | `P1-25` | `P1-32` |
| C8 | Settings has no file choosers (FID Name, NUS Mask, NUS Schedule, and the resampling section's files) | `P1-29` | `P1-33` |
| C9 | The compare pane uses default contour colours, not the store's nmrDraw ramps, and shows only the first plane of 3D data | `P1-30` | `P1-33` |
| C10 | The desktop bundle is off (`bundle.active: false`) and does not ship `spex-nus`; NUS jobs from an installed app fail with "stand-ins not found" | `P1-28` | `P1-34` |
| C11 | Phase 1 exit: §7's checklist run in both apps, the desktop shell run by hand on Linux, docs marked, merge to `main` | `P1_COMPLETION.md` §7 | `P1-35` |

**Moved to Phase 2** (they belong to Phase 2 features; their buttons already say so): Peak Editing mode (`P2-01`), 1D Location's Select Plane 1/2 (`P2-02`), the Strips button and Strip Options (`P2-03`).

**Accepted as is** (no ticket):
- Native auto-phase timing: 130–165 ms with the default baseline, over the 50 ms target (accepted 2026-12-18).
- Auto-phase on data that is already phased may land on the other side of 180°. `phaseNMR` does the same (`P1_PROC_PARITY.md` §5.2), so this is parity.

## 2. Tickets

### `P1-31`: runner safety, `-xz`/`-xa`, and the projection scale (`spex-runner`, `spex-conv`, service, `spex-ui`)

- **C1 (script safety):** every job that runs a script gets a job folder with the tripwires on its `PATH` (`nmrWish`, `nmrDraw`, `readROI` where no stand-in applies, `nmrProgress.tcl`, `ext_xz.com`/`ext_xa.com` until this ticket allows them), whether or not the script calls one of the allowed NMRPipe `.com` scripts. A hand-written script that calls any other NMRPipe `.com` script found under `$NMRBASE/com` is refused before it runs, naming the script, unless that script is on the allow-list. Test: a hand-written script calling `ext_xz.com` from before this ticket, and one calling a `.tcl` script, both fail cleanly without starting `nmrWish`.
- **C2 (`-xz`/`-xa`):** the `readROI` stand-in in `spex-nus` learns the reads `ext_xz.com` and `ext_xa.com` make: `-ndim 3 -complex -silent`, with `-x/-y/-z <AXIS> <first> <last>` in `%` or points, `-da <AXIS> <loc> 0` for 4D, and `-out stdout`. It writes the selected region as an NMRPipe stream with the header `readROI` would write. Anything outside that form still fails the job. Allow `ext_xz.com` and `ext_xa.com` (and `ext_xy.com`'s `readROI` path on input that is not a plane series), and turn the `-xz`/`-xa` panel options on.
  - **Parity, without `nmrWish`:** compare the stand-in's stream with the same region built from 64-bit tools (for example `xyz2pipe -z` or `-a` on the 3D/4D golden data, then `nmrPipe -fn TP`), and the final `ext_xz.com` output with the plane the same tools give. Check the header values a downstream reader uses: sizes, `FDDIMORDER`, quad flags, `NDX1`/`NDXN`, `FDTRANSPOSED`.
  - Update `AGENTS.md` invariant 1: `ext_xz.com`/`ext_xa.com` move from tripwires to allowed scripts, with the stand-in's new reads named.
- **C3 (projection scale):** settle the `-sum -scale` factor from NMRPipe's own documentation of `readROI`/`proj3D.tcl` (the `ref/` pages under `/softwares/nmrpipe` or the NMRPipe site). If it says, match it, with a test. If it doesn't, record the question in `P1_PROC_PARITY.md` and leave the current factor. No `nmrWish` run.
- **Gate:** `AGENTS.md` §4 (including `pnpm test:e2e` for the panel change). `SPEX_NMRPIPE=1`: `basicFT3.com -xz` and `-xa`-style runs on the golden 3D (and 4D if a golden 4D exists) finish, open, and match the 64-bit-tool reference.

### `P1-32`: nmrDraw probes and the fixes they lead to (`spex-service`, `spex-ui`)

- **Probes, by hand,** as before (Xvfb `:99`, recipe in the `nmrdraw-headless-probe` memory). Never press Execute NUS: that starts IST under `nmrWish`.
  - **C4:** demo HNCA in NUS mode. Set NMRPipe IST and a non-default X baseline, Update, then Save Parameters. Record the whole `procParm.txt`, and the baseline flag in `nmr_nus.com`.
  - **C5:** HSQC with `-resample`. Untick Extrapolate, Update. Record `nmr_ft.com` (which `-in` the FT script reads), `nmr_nus.com` (the output name), and `resample.log`.
  - **C7:** `nmrDraw -process` on an FID. Click an FID row, run Auto Process 1D, and record the `proc1d` command line. Use a wrapper earlier on `PATH` that logs its arguments, or read nmrDraw's console output.
- **Fixes:** make spex write what the probes show, with a test for each:
  - The `procParm.txt` NUS lines, and the baseline flag.
  - The FT script's input and the Extrapolate-off name in resampling mode.
  - `resample.log`, written natively with the same content. Use a fixed date if the log has one, and match the rest.
  - `proc1d`'s `$2`/`$3`.
  - Record each observation in `P1_NUS.md` §0 or `NMRDRAW_BEHAVIOR.md`.
- **Gate:** `AGENTS.md` §4, including `pnpm test:e2e`. Save the probe outputs as fixtures; spex's files equal them apart from comments.

### `P1-33`: Settings file choosers and the compare pane (`spex-ui`, protocol if needed)

- **C8:** each file field in Settings (FID Name, NUS Mask, NUS Schedule, FT/NUS Script) and in the NUS Resampling section gets a "…" chooser, as nmrDraw has. Desktop: the native dialog through the existing provider call. Web: the server's sandboxed file browser that the Open dialog already uses. Choosing a file applies it as typing the path does.
- **C9:** the compare pane draws with the store's contour colours and levels (the nmrDraw ramps). On 3D data it follows the main view's plane, as well as its ppm region, outside React (invariant 5).
- **Gate:** `AGENTS.md` §4 with `pnpm test:e2e`: a chooser sets NUS Mask in both modes; the compare pane's colours match the main view's; stepping planes in the main view moves the pane on a 3D reconstruction.

### `P1-34`: desktop packaging (`apps/desktop/src-tauri`, `spex-runner`)

- **C10:** turn the Linux bundle on (AppImage and `.deb`), and ship `spex-nus` as a Tauri sidecar (`bundle.externalBin`, with the target-triple file names Tauri expects, built by a `beforeBundleCommand`). The runner's lookup (`spex_runner::env`: `$SPEX_NUS_BIN`, else beside the current executable) must find it in the installed layout. Add a test that the lookup resolves for the bundle's layout. Keep the build costs `AGENTS.md` §4.5 warns about: no `staticlib`/`cdylib`, no full debug info.
- Document how to build and install the bundle in `apps/desktop/README.md` (create it if missing).
- **Gate:** `AGENTS.md` §4; `pnpm tauri build` (or the repo's bundle script) produces the AppImage and `.deb`. The installed app, run once from the AppImage, finds `spex-nus`; a small NUS job (the demo HNCA cut, IST with few iterations) succeeds from it. The user runs that check by hand if the session can't drive the desktop window.
- **Done (2026-12-19):**
  - **Bundle:** `tauri.conf.json` has `bundle.active: true`, targets `appimage` and `deb`, and `mainBinaryName: "spex"`. `pnpm bundle:desktop` (`tauri build --config src-tauri/tauri.bundle.conf.json`) writes `target/release/bundle/appimage/spex_0.1.0_amd64.AppImage` (88 MiB) and `deb/spex_0.1.0_amd64.deb` (6.6 MiB). Both install `usr/bin/spex` and `usr/bin/spex-nus`, and nothing else in `usr/bin`. `export-bindings` now needs `--features export-bindings` (`pnpm bindings:export` passes it), because the bundler ships every binary target it can build. How to build and install: `apps/desktop/README.md`.
  - **Sidecar:** `tauri.bundle.conf.json` adds `bundle.externalBin: ["binaries/spex-nus"]` and a `beforeBuildCommand` that runs `apps/desktop/scripts/build-sidecar.mjs`. That script builds `spex-nus` in release mode and copies it to `src-tauri/binaries/spex-nus-<target triple>` (git-ignored). **Changed from the ticket:** the sidecar is built in a `beforeBuildCommand`, not a `beforeBundleCommand`, because tauri-build (`build.rs`) copies every `externalBin` into `target/<profile>/` while compiling, and fails if the file is missing. For the same reason the sidecar is in the bundle-only config: in `tauri.conf.json` it would break `cargo build`/`cargo test` on a clean checkout, and would overwrite cargo's own `target/debug/spex-nus` with whatever stale copy sat in `binaries/`.
  - **Lookup:** `spex_runner::env::nus_standin_beside(exe)` is the beside-the-executable half of `find_nus_standin`, with no change in behaviour. `crates/spex-runner/tests/nus_standin_lookup.rs` checks it against the `usr/bin/spex` + `usr/bin/spex-nus` layout. `apps/desktop/src-tauri/tests/bundle_config.rs` checks that the bundle config installs the sidecar under that name, and that `tauri.conf.json` leaves it out. On start, the desktop app prints where it found `spex-nus`, or that NUS reconstruction is off.
  - **Gate:** `AGENTS.md` §4 (Rust and TypeScript; no `spex-canvas`/`spex-ui` change, so no e2e run). The AppImage, run once under Xvfb (`:98`, `SPEX_NUS_BIN` unset), printed `spex-nus stand-in: /tmp/.mount_spex_…/usr/bin/spex-nus`. The NUS job ran headless: the session couldn't click through the app window, so `spex-server` (the same `SpexService` and runner) went into the extracted AppImage's `usr/bin/` beside the bundled `spex-nus`, with `SPEX_NUS_BIN` unset. Through `POST /api/v1/jobs` it ran `ist3D.com … -nusZF -istIter 10` on the demo HNCA cut (`~/spex-try/nus-ref/ist-ref/hnca_cut`). The job finished with exit 0, and its 256 planes are byte-identical to the IST reference made under `nmrWish` (`ist-ref/ist3d/ist`). `nus_recon`'s `ist3d_matches_nmrpipe_under_nmrwish` also passes with `SPEX_NUS_BIN` set to the bundled binary. **Still to do by hand (the user):** NUS mode with IST from the AppImage's own window; steps in `P1-34-handover.md` and `P1-35`.

### `P1-35`: Phase 1 exit and merge to `main` (docs, git)

- Run `P1_COMPLETION.md` §7's checklist in **both apps**, by hand in the browser pane (web) and in the desktop app from `P1-34`'s bundle (the user, or the session if it can drive the window):
  - Open a golden 2D and a 3D spectrum and step planes.
  - Phase a slice live and write `PS` back.
  - Run the script and see the view reload.
  - Convert the golden Bruker directory.
  - Also: NUS mode (IST on the demo cut) and resampling mode.
- Run all `AGENTS.md` §4 gates on the final tree, with `SPEX_NMRPIPE=1`.
- Update the docs:
  - `ROADMAP_PHASES_1_TO_3.md` and `P1_COMPLETION.md` §7: Phase 1 done, with the dropped GitHub-CI criterion noted (2026-12-19).
  - `P1_PROC_PARITY.md` and `P1_NUS.md`: their open items point here.
  - `P2_PEAKS_OVERLAYS_STRIPS.md`: the three placeholders from §1 added to its tickets.
- **Merge:** merge `claude/p1-proc-parity-spec` into `main` locally (`--no-ff`), only on the user's go-ahead at that point. Nothing is pushed.

## 3. Deferred until after Phase 2

These need reference data that isn't here, or `nmrWish` runs the user chose not to make (2026-12-19):
- Varian NUS expansion (`nusExpand.tcl -mode varian`). Schedules are already read.
- `nusCompress.tcl` compress mode.
- Averaging a duplicate increment in a Bruker schedule (`-avg`) on integer data: rounding may differ from NMRPipe's.
- 4D NUS (`ist4D.com`, `hmsIST4D.com`, `nesta4D.com`).
- hmsIST, NESTA and MaxEnt runs: listed and refused as "not installed" until their programs are.

## 4. Order

- **Wave 1, in parallel:**
  - `P1-31`: runner, `spex-conv` stand-in, one panel option.
  - `P1-34`: desktop crate and config, plus the runner's lookup test. If `P1-31` touches `env.rs`, `P1-34` keeps its change to a new test file.
  - `P1-32`'s probes, by hand, run here.
- **Then:** `P1-32`'s fixes, then `P1-33`. Both edit `ProcPanel.tsx` and the NUS form, so they go one after the other.
- **Last:** `P1-35`.
