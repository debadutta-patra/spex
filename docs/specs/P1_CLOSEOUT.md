# P1-CLOSEOUT: remaining Phase 1 work and parity issues before Phase 2

Status: **done** (2026-12-19): merged to `main` (`a51729a`). Tickets `P1-31` to `P1-35`. This collects what [`P1_PROC_PARITY.md`](P1_PROC_PARITY.md) (`P1-19`–`P1-26`) and [`P1_NUS.md`](P1_NUS.md) (`P1-27`–`P1-30`) left open, from their Done entries and the tickets' hand-over notes. It ends with Phase 1's exit ([`P1_COMPLETION.md`](P1_COMPLETION.md) §7) and the merge to `main`.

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
- **Done (2026-12-19, branch `claude/p1-31-runner-xz-55db9f`):**
  - **C1:** every script job runs with a job directory and the tripwires on `PATH` (`runner.rs`). A script that calls a `.com` script of `$NMRBASE/com` not on `SCRIPT_TOOLS` (by name, path, `csh` or `source`) is refused before it runs, naming it. `specStat.com` joined `SCRIPT_TOOLS`: spex's own IST-extrapolation script calls it directly, and it only reads through `readROI -vec`; `rescale.com` (which reaches `getStat.tcl`) stays refused. Tests in `crates/spex-runner/tests/script_tools.rs`: an unlisted `.com` that would start `nmrWish` is refused in four spellings, a `.tcl` script is refused, nothing reaches the fake `nmrWish`, and a user's own script that starts `nmrWish` trips the job.
  - **C2:** `spex_conv::nus::roi` serves `readROI`'s `-ndim 3 -complex` region reads. Every job gets it as `readROI` when `spex-nus` is found; without it `ext_xz.com`/`ext_xa.com` are refused and `readROI` stays a tripwire. `ext_xz.com`/`ext_xa.com` are on `SCRIPT_TOOLS`; their scratch plane goes in the job directory as `ext_xy.com`'s does. The script model writes and parses `-xz`/`-xa` (`XyPlane.axes`, `.y`; API `ProcXyPlane.axes`/`.y`, both optional). The panel's One Plane Only offers XY, XZ and XA (e2e `nmrdraw-plane-extract.spec.ts`). Parity against 64-bit-tool planes, gated with `SPEX_NMRPIPE=1`: every HNCO-cut XZ plane, and 4D XA/XZ planes from a `bruk2pipe -ndim 4` series. The layout is inferred from the macros and the 64-bit `nmrPipe` (`readROI -complex` is undocumented). Details are in `P1_PROC_PARITY.md` §5.7. `AGENTS.md` rule 1 is updated.
  - **C3:** not settled. NMRPipe's documentation (local `readROI` man page and the scripts' help, and the NMRPipe site) does not give `-scaleProj`'s factor. The question is recorded in `P1_PROC_PARITY.md` §5.8, and the factor (1/points summed) is kept. Settled on 2026-12-23 by a run of `proj3D.tcl`: the factor is right.
  - **Gates:** `AGENTS.md` §4, including `pnpm test:e2e`, and `SPEX_NMRPIPE=1 SPEX_NMRBASE=/softwares/nmrpipe cargo test -p spex-service --test processing_gate` (8 pass, the 3 new tests among them); the whole `SPEX_NMRPIPE=1 SPEX_NMRBASE=/softwares/nmrpipe cargo test --workspace` passes.

### `P1-32`: fixes from the nmrDraw probes (`spex-service`, `spex-runner`, `spex-ui`)

The probes ran by hand on 2026-12-19 (§5). Their outputs are kept in `~/spex-try/nus-ref/probes-2026-12-19/` (README there); commit the text files as fixtures. Make spex write what they show, with a test for each:

- **C4, NUS-mode parameters (§5.1):** Save Parameters in NUS mode writes the key order and values nmrDraw writes. `NUS_FLAG 1` comes right after `VERSION`, `nusScriptName` after `ftScriptName`, and `NUS_RECON_VAL <i> <IST|RIST|…>` after `EXTRAP_VAL`. In NUS mode, `EXTRAP_VAL` is the Extrapolate checkbox (`1` on, `0` off), not the normal panel's method index. spex's `procParm.txt` equals `nus-ist/` and `nus-rist-noext/` apart from `VERSION`. The X baseline flag is already right (`-xBASEARG_FINAL` in `nmr_nus.com`, `-xBASEARG` in `nmr_ft.com`'s comment): keep it, with the probe's scripts as fixtures.
- **C5, resampling scripts (§5.2):**
  - Both `nmr_ft.com` and `nmr_nus.com` start with `resampleNMR.com -in <fid> -sample <schedule> -out <nus.fid> -mask <mask.fid>`, so running either script resamples first. The runner allows `resampleNMR.com` with the `spex-nus` `nusCompress.tcl` stand-in. Trace its helpers with a tripwire first (`P1-27`'s note names `fakeNUS.com`) and add them to `AGENTS.md` invariant 1.
  - **The FT script processes `nus.fid`** (the resampled FID, unreconstructed), writing `test.ft2`. spex's `nmr_ft.com` currently processes the full data: change it to match. Compare then needs the full-data spectrum from somewhere else: keep a full-data FT as spex's own extra (§5.2 says how), and make Compare able to show either one.
  - `ist_nonuszf_us.ft2` (Extrapolate off) is confirmed. The 2D NUS script has no projection line.
- **C6, start-up files (§5.2):** write `resample.log` with nmrDraw's text: the four `resampleNMR.` lines, then the `NUS Compress.` block with the values for this data. Keep the `Version` line's value as NMRPipe's (`2020.311.09.12`). Also write `profY.dat`: a 1D NMRPipe file with the Y sampling profile (one point per complex Y increment, 1.0 where sampled, 0.0 elsewhere; check this against a subsampled schedule with the 64-bit tools, since the probe only saw every increment kept). Both files equal the probe's for the default schedule.
- **C7, Auto Process 1D (§5.3):** nmrDraw passes `<axis label> <Complex|Real> <Time|Freq>`, which `spex-runner/src/proc1d.rs` already does. Add the probe's four cases as a test (FID row and column, processed row and column), and fix any that differ.
- Record each finding in `P1_NUS.md` §0.2 and `NMRDRAW_BEHAVIOR.md`.
- **Gate:** `AGENTS.md` §4, including `pnpm test:e2e`, plus `SPEX_NMRPIPE=1` runs of both resampling-mode scripts through spex's runner.
- **Done (2026-12-19, branch `claude/compassionate-brattain-4f4297`):**
  - **Fixtures:** the probe's text files and FID headers are in `fixtures/nmrdraw-probes-2026-12-19/` (README there).
  - **C4:**
    - In NUS mode, `NusParm` reads and writes `EXTRAP_VAL` as the Extrapolate checkbox (`ProcParmNus.extrapolate`, optional, default on). Reading such a file no longer takes it as the normal panel's extrapolation menu. The panel passes it on Save Parameters.
    - `crates/spex-runner/tests/nmrdraw_probes.rs` covers both probes:
      - `procParm.txt` written from nothing and over itself equals `nus-ist/` and `nus-rist-noext/` apart from `VERSION`;
      - `nmr_nus.com` equals nmrDraw's, without the `proj3D.tcl` line, and parses back;
      - `nmr_ft.com` has the same commands.
    - The key order and the `-xBASEARG_FINAL`/`-xBASEARG` flags were already right.
  - **C5:**
    - The runner allows `resampleNMR.com`, and its job gets the `spex-nus` stand-ins (the stand-in for `nusCompress.tcl` among them). Without `spex-nus` the job is refused. The helpers found by the tripwire trace are in `AGENTS.md` rule 1.
    - **Script model:** `ResampleCall` is the resampling line, in `ProcParams.resample` and `NusScript.resample` (API `ProcResample`; optional on `ProcParams`, `NusScriptParams` and `NusScriptRequest`). `nusScript` with `resample` reconstructs the call's output with its mask, into `ist_us.ft2`/`ist_nonuszf_us.ft2` by default.
    - **Scripts:** both are nmrDraw's. `nmr_nus.com` matches exactly, and `nmr_ft.com` has the same commands under spex's own header comment.
    - **Panel:** Update writes both scripts with the line, and a resampling FT script read back enters the mode.
    - **Full-data FT and Compare:** Execute FT then runs spex's own full-data FT (the same settings on `test.fid`, into `full_test.ft2`, or `full_ft/…` in 3D), shown by Show Full FT. Compare has a "Compare with" menu: the full-data FT (default) or the FT script's `test.ft2`.
    - **Test:** `resampling_mode_scripts_run` in `crates/spex-runner/tests/nus_recon.rs` (`SPEX_NMRPIPE=1`) runs nmrDraw's `rs-ist` and `rs-ist-noext` scripts through `ComRunner` on the full HSQC with every second increment kept:
      - the FT script's `nus.fid` has the unsampled increments zeroed, and `test.ft2` opens;
      - IST reconstructs into `ist_us.ft2` and `ist_nonuszf_us.ft2`, with `nusCompress.tcl`'s report in the log;
      - with no schedule, `fakeNUS.com` writes one equal to nmrDraw's, and `nus.fid` is byte-equal.
  - **C6:**
    - `spex_conv::nus::report` writes `resample.log` (`resampleNMR.com`'s stderr, with `nusCompress.tcl`'s report) and the sampling profile. `nusCompress.tcl`'s stand-in now prints that report, and the native resample writes both files.
    - For the default schedule, `resample.log` and `profY.dat` are byte-equal to the probe on the full HSQC (`SPEX_NUS_REF`).
    - On subsampled schedules, `profY.dat` matches `bruk2pipe`'s header and `nmrPipe -fn TP` of the mask (`crates/spex-conv/tests/nus_resample_files.rs`, `SPEX_NMRPIPE=1`).
    - 3D writes `profYZ.dat`. 4D writes none.
  - **C7:** `proc1d_passes_nmrdraws_arguments` (`spex-service`) runs spex's `proc1d` call for the four cases through `csh` and compares them with the probe's log. They already matched; nothing needed fixing.
  - Findings recorded in `P1_NUS.md` §0.2 and `NMRDRAW_BEHAVIOR.md` §6c.
  - **Left for later** (hand-over `P1-32-handover.md`): the `nusExpand.tcl` stand-in writes no `profY.dat` in reconstruction jobs (nmrWish's would, in the job's work folder); Read Parameters does not set the panel's NUS method or Extrapolate from the file.

### `P1-33`: Settings file choosers and the compare pane (`spex-ui`, protocol if needed)

- **C8:** each file field in Settings (FID Name, NUS Mask, NUS Schedule, FT/NUS Script) and in the NUS Resampling section gets a "…" chooser, as nmrDraw has. Desktop: the native dialog through the existing provider call. Web: the server's sandboxed file browser that the Open dialog already uses. Choosing a file applies it as typing the path does.
- **C9:** the compare pane draws with the store's contour colours and levels (the nmrDraw ramps). On 3D data it follows the main view's plane, as well as its ppm region, outside React (invariant 5).
- **Gate:** `AGENTS.md` §4 with `pnpm test:e2e`: a chooser sets NUS Mask in both modes; the compare pane's colours match the main view's; stepping planes in the main view moves the pane on a 3D reconstruction.
- **Done (2026-12-19, branch `claude/p1-33-choosers-compare-689f5b`):**
  - **C8, choosers:**
    - **Changed from the ticket:** the web had no sandboxed file browser (the Open dialog had a Browse… button on the desktop only). P1-33 adds one:
      - `GET /files/list?path` (`spex_service::files::list_directory`, sandboxed in `spex-server`): directories first, hidden entries left out, paths in the client's form, `parent` only inside the root.
      - The provider's optional `listDirectory` (HTTP only; the desktop keeps `pickPath`).
      - `FileBrowser` and `FileChooserButton` in `spex-ui/src/shell/FileChooser.tsx`. The web Open dialog's Browse… now uses the same browser.
    - Settings has a "…" beside FID Name, NUS Mask, NUS Schedule, FT Script, NUS Script and the parameter file. The NUS Resampling section has one beside each of its four files.
    - The choice is made relative to the script's directory (`relativePath` in `com-script.ts`) and applied as typing it:
      - FID Name: at once.
      - NUS Mask, NUS Schedule and NUS Script: on Done.
      - FT Script: renamed, as Enter does.
      - The resampling section's files: resampled at once (`resampleNow`), as Enter does.
    - The buttons are named "Choose <field>", so e2e locators of those fields now use `{ exact: true }`.
  - **C9, compare pane:**
    - `CompareView.bind(store, provider)` subscribes to the store: the contour ramps and levels go to its shader as uniforms.
    - With Follow view on, a change of the main view's Z/A plane fetches the matching plane of the compared spectrum: the nearest by ppm (`matchPlane`), or the same index on time-domain axes. The latest request wins.
    - The pane opens at the matching plane. Its canvas carries `data-plane` (`z,a`), as the main view's does.
    - The debug handle gained `contour()`, `compare()` and `openCompare(path)`.
  - **P1-32 leftover:** `ProcParmLoaded.nus` (method, script, Extrapolate) is set when the file has `NUS_FLAG 1`. In NUS or resampling mode, Read Parameters sets NUS Reconstruction and Extrapolate from it. The service test `parameter_files_are_read_and_written` and e2e `nmrdraw-nus.spec.ts` cover it.
  - **Tests:**
    - Rust: `list_directory` (service), `directories_list_inside_the_sandbox` (routes).
    - Unit: `relativePath` and `compare-view.test.ts`.
    - e2e:
      - `nmrdraw-nus.spec.ts`: Settings ▸ NUS Mask's "…" in NUS mode, and Read Parameters.
      - `nmrdraw-nus-resample.spec.ts`: the section's mask "…" in resampling mode resamples into the chosen file, and Settings' NUS Mask follows.
      - `nmrdraw-compare.spec.ts`: colours and levels match the main view's on 2D, including after a ramp change and `+`. On the cube and on the HNCA cut's IST reconstruction beside its SMILE one (the references in `~/spex-try/nus-ref/ist-ref`), wheel steps move the pane's plane with no React commit, and Follow view off holds it.
    - In `nmrdraw-compare.spec.ts` the pane is opened through the debug handle, not the Compare button: no uniform 3D FID was at hand to run resampling mode in 3D. The Compare button itself is still covered on 2D by `nmrdraw-nus-resample.spec.ts` (`SPEX_NMRPIPE=1`).
  - **Gates:** `AGENTS.md` §4 all pass. The full `pnpm test:e2e` ran with `SPEX_NMRPIPE=1 SPEX_NMRBASE=/softwares/nmrpipe` (63 passed).
  - **Left then, done 2026-12-23:**
    - Read Parameters on a file saved in NUS mode puts the normal panel into NUS mode, with a mask beside the FID or without (nmrDraw's default names; the file names none). It also takes the file's `nusScriptName`. Test: `nmrdraw-nus.spec.ts` with nmrDraw's own file `nus-rist-noext/procParm.txt`; Update then writes nmrDraw's `nmr_nus.com`.
    - The desktop's native dialog opens in the folder of the field beside it (`pickPath`'s `start`), or the nearest one above it that exists. The Overlay, Strips, Table and peak table choosers pass their folder too, on the web as well.
    - One plane of a series chosen for a spectrum (FID Name, NUS Mask, the resampling section's files) becomes its series (`mask/test002.fid` → `mask/test%03d.fid`, `series-file.ts`), for 3D data. A typed name stays as typed.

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
- **Progress (2026-12-19):**
  - **Gates on the final tree** (`9909db7`, with `SPEX_NMRPIPE=1`, `SPEX_NMRBASE` and `SPEX_NUS_REF` set): `cargo fmt --check`, clippy, `cargo test --workspace` (39 suites), the WASM check, `pnpm build:wasm`, `typecheck`, `lint`, `pnpm test` (329 tests) and `pnpm test:e2e` (63 passed) all pass.
  - **Web app, by hand** (browser pane, server on a scratch copy of `fixtures/golden`):
    - Opened `2d_real.ft2` and `cube3d/test%03d.ft3`. The 3D opens at plane 4; PageUp and the mouse wheel step planes.
    - Opened `2d_hypercomplex.fid`, ran `nmrproc.com`, and opened `2d_processed.ft2`.
    - Took a horizontal slice, phased P0 live in the phasing row, and applied it: `PS -p0 67.8` was written into the X-axis `PS` of `nmrproc.com`, with a diff shown. Run rewrote `2d_processed.ft2`, and the view reloaded.
    - Converted `bruker_2d` (`fid.com` written and run) and opened `test.fid`. That fixture's `ser` is all zeros, so the plot is blank, as expected.
  - **Found by hand:**
    - **E1:** File ▸ Open on a single plane of a series (`cube3d/test001.ft3`, which is what the file browser offers) fails. The workspace asks for plane 4, the server answers `400 out-of-bounds`, and the view stays on the previous spectrum with only a status line. The `%03d` template opens fine.
    - **E2:** with a hand-edited script, the panel says "Script finished: Show FT opens the result", but Show FT opens the form's Output (`test.ft2`, missing: 404) instead of the script's `-out` (`2d_processed.ft2`).
    - **E1 fixed:** a single file that holds one plane of a 3D/4D set now opens its whole set. `Spectrum::series_template` turns the file's last digits before the extension into a `%0Nd` field (`test001.ft3` → `test%03d.ft3`), and `SpectrumService::open` opens that template when it opens, so the view starts at the middle plane as for the template. A plane whose set does not open still opens on its own. Tests: `spex-core` `a_single_plane_names_its_series`, `spex-service` `one_plane_of_a_set_opens_the_set`; checked by hand.
    - **E2 fixed:** for a script edited by hand, `scriptFiles` and `ownsPath` take the script's first `-in` and last `-out` (`scriptIo`; values with `$` are skipped) over the form's names. That covers Show FID/Show FT, the Auto-P0 header read and the 3D projections' input, and the form stays shown on the script's own output. Tests in `proc-form.test.ts`; checked by hand.
    - **E3 (fixed 2026-12-23):** the phasing row's values (P0 67.8) stayed when another spectrum was opened. nmrDraw resets P0, P1, the pivot and the axis and turns Phasing On for another file, and keeps them for the same file (`NMRDRAW_BEHAVIOR.md` §6a). spex now does so (`phaseForSpectrum`), without passing the reset on to the panel or the script (`phaseMoved`).
  - **Desktop:** the AppImage and `.deb` are built with `pnpm bundle:desktop`. The window checks are the user's (§2 `P1-34`): start the AppImage from a terminal, open the HNCA cut, run IST in NUS mode, and try a "…" file chooser.
  - **E1/E2 gates** (`4a99410`, with `SPEX_NMRPIPE=1`): all `AGENTS.md` §4 gates pass: 39 Rust suites, 330 TypeScript tests, 63 e2e.
  - **Merged** into `main` locally with `--no-ff` on the user's go-ahead (`a51729a`); nothing pushed. Docs marked: the roadmap, `P1_COMPLETION.md` §7, and the Phase 2 placeholders in `P2_PEAKS_OVERLAYS_STRIPS.md`.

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
  - `P1-32`'s probes, by hand (done 2026-12-19, §5).
- **Then:** `P1-32`'s fixes (after `P1-31`, since both touch the runner's allow-list), then `P1-33`. Both edit `ProcPanel.tsx` and the NUS form, so they go one after the other.
- **Last:** `P1-35`.

## 5. Probe results (nmrDraw 12.6, 2026-12-19)

Run by hand on Xvfb `:99`, with no Execute NUS. The outputs are in `~/spex-try/nus-ref/probes-2026-12-19/`.

### 5.1 NUS mode: Save Parameters and the baseline flag (demo HNCA)

- With X baseline set to Order 2, `nmr_nus.com` passes `-xBASEARG_FINAL POLY,auto,ord=2`, and `nmr_ft.com`'s `basicFT3.com` comment shows `-xBASEARG POLY,auto,ord=2`.
- Save Parameters wrote 73 entries. Its head:

  ```
  VERSION         Version 12.6 2026.002.18.29
  NUS_FLAG        1
  ftScriptName    nmr_ft.com
  nusScriptName   nmr_nus.com
  auxArgs         None
  stripArgs       -ns 128
  yzFlag          0
  xSOL            1 SOL
  xEXTX1          3%
  xEXTXN          47%
  xBASE_FT1_VAL   0 None
  EXTRAP_VAL      1
  NUS_RECON_VAL   0 IST
  ```

  The per-axis blocks follow (`xQ1` … `aFT_VAL`, with `xBASE_VAL 3 ord=2`).
- With RIST and Extrapolate off, only two lines change: `EXTRAP_VAL 0` and `NUS_RECON_VAL 1 RIST`. The output becomes `rist_nonuszf/test%03d.ft3 -retain … -nonusZF -yNUSZF zf=0 -zNUSZF zf=0`.
- Update does not rewrite `procParm.txt`; only Save Parameters does. After a save, Update's message reads "Parameter Output: procParm.txt".

### 5.2 Resampling mode (drb2d1 HSQC, `-process -fid test.fid -resample`)

- **Start-up** writes `nuslist_us`, `nus.fid`, `mask.fid`, `resample.log` and `profY.dat`. The console says "Creating 2D Schedule with Uniform Random Density … Possible Samples: 256, Samples Kept: 256 100.0%".
  - `resample.log` holds four `resampleNMR.` lines (Input FID, NUS Schedule, Resampled FID, Mask Output), then nusCompress's report: Version `2020.311.09.12`, Binary Type, Sampling Schedule, Sample Count `256`, Input Mode `pipe`, Input Type `float`, Input Word Size `4`, Input/Output Data, Compress `No`, Output Mask, Input Dimensions `2`, Quad Size `2`, X-Size `512`, Y-Size `512`, Index Offset `Y: 0`, Input/Output Vector Count `512`, Words Per Sample `2048`.
  - `profY.dat` is a 1D NMRPipe file of 256 points, all 1.0 here: the sampling profile along Y.
- **Update** (IST, Extrapolate on):

  ```
  # nmr_ft.com
  resampleNMR.com -in test.fid -sample nuslist_us -out nus.fid -mask mask.fid
  # basicFT2.com -in nus.fid -out test.ft2 -xEXTX1 3% -xEXTXN 47%
  nmrPipe -in nus.fid | … | nmrPipe -fn POLY -auto -verb -out test.ft2 -ov

  # nmr_nus.com
  resampleNMR.com -in test.fid -sample nuslist_us -out nus.fid -mask mask.fid
  ist2D.com -in nus.fid -mask mask.fid -out ist_us.ft2 -xEXTX1 3% -xEXTXN 47% -nusZF
  ```

  So **the FT script processes the resampled `nus.fid`**, not the full data. nmrDraw's own FT output is therefore the plain FT of the subsampled data, which shows the sampling artefacts the reconstruction removes. It has no full-data spectrum to compare against. spex's Compare (full data against reconstruction) is spex's own addition: keep it, and get the full-data spectrum from a separate FT of `test.fid` that spex runs itself.
- **Extrapolate off:** `ist2D.com … -out ist_nonuszf_us.ft2 … -nonusZF -yNUSZF zf=0`, with `nmr_ft.com` unchanged.

### 5.3 Auto Process 1D arguments

nmrDraw runs a local `proc1d.com` in the working folder before `$NMRTXT/proc1d.com`, which is how the arguments were logged:

| Data | `p` on a row (`h`) | `p` on a column (`v`) |
| --- | --- | --- |
| `test.fid` | `HN Complex Time` | `15N Complex Time` |
| `test.ft2` | `HN Real Freq` | `15N Real Freq` |
