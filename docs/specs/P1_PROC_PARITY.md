# P1-PP: nmrDraw processing parity (auto-phase and native processing behaviour)

Status: **done** (2026-12-18). Tickets `P1-19` to `P1-26` are implemented and merged; each ticket's Done entry says how it was checked. `-xz/-xa` plane extraction (§5.7) followed in `P1-31` ([`P1_CLOSEOUT.md`](P1_CLOSEOUT.md), 2026-12-19). Still open: the `-sum -scale` factor of projections (§5.8: NMRPipe's documentation does not give it). NUS (§5.5) is done in [`P1_NUS.md`](P1_NUS.md). §0.1 records how the real nmrDraw behaved when it was run by hand; it overrides anything below that was read from the binary's strings.

`P1_UI_REDESIGN.md` gave spex nmrDraw's layout and a `basicFT2/3.com` processing form. This spec closes the gaps that remain between spex and what the 64-bit nmrDraw actually does when you process data, starting with automatic phase correction of the direct dimension, which spex does not have.

## 0. Sources, and what each one settles

The NMRPipe web docs alone are not enough: the tutorial (https://spin.niddk.nih.gov/NMRPipe/doc1/) and the reference pages (`ref/nmrpipe/*.html`, `ref/prog/nmrdraw.html`, last updated 2011–2016) do not mention auto-phasing at all, and describe nmrDraw's panel only in outline. The facts below come from the local NMRPipe install at `/softwares/nmrpipe` (bin `linux239_64`, NMRPipe 2026), read without running `nmrDraw`:

| Source | What it settles |
|---|---|
| Tutorial `doc1/` | Phasing On/Off, P0/P1 coarse and fine sliders, pivot set by a click on the border below a peak, `h`/`v` phasing of rows and columns, Proc menu (AutoProc, NMRPipe Command, Auto-Process 1D via `-proc proc1d.com`), Macro Edit + Execute, `SP -c` first-point rules (0.5 for no delay, 1.0 for half-dwell), `POLY -auto` usage. |
| `ref/nmrpipe/{ps,em,gm,gmb,sp,zf,poly,base,ext,sol,lp}.html` | Argument lists and defaults for every stage the panel writes. `PS` has `-p0 -p1 -inv -hdr -noup -ht -zf -exp -tc -rs -ls -sw`; **no `-auto`**. There is no `APK` function (`nmrPipe -help -fn APK`: "unknown function APK"). |
| `com/basicFT2.com -help` | Auto-phase exists only as **`-xP0 Auto`**: zero-order, direct axis only. `-apOrd` (default 0) and `-apArgs` (comma list passed to `basicAutoPhase.com`). In `-list` mode the script gets a line `set xP0 = (`` `basicAutoPhase.com -in … -apxP1 $xP1 -apyP0 $yP0 -apyP1 $yP1 -apyFTARG $yFTARG -apOrd $apOrd` ``)` and `PS -p0 $xP0`. |
| `com/basicAutoPhase.com -help` and body | The algorithm (§1). |
| `phaseNMR -help` | The search engine and its metrics (§1). |
| `com/proj3D.tcl -help` | Projections: skyline by default, `-sum`, `-abs`, `-scale`; `-axis` names `projXY.dat` etc. |
| `strings nmrdraw64.exe` | The panel's controls and the flags it passes to `basicFT%d.com … -append -list -noexec`; the phasing row's **Update Phase** and **Rephase** buttons; "Only Rephasing of 1D Data is Supported."; "Save Spectrum with New Phase?"; Proc parm file read/write ("Saved %d Entries to File %s"); `set XP0 = …; set INNAME = …` lines for the 1D macro; Show XY/XZ/XA/YZ/YA/ZA from `ftproj/proj*.dat`; Strips via `nmrDrawStrips.tcl`; the full menu letter list. |

### 0.1 Observed in nmrDraw 12.6 (2026-12-16)

nmrDraw 12.6 (Rev 2026.002.18.29, 64-bit) was run by hand on a hidden X display (Xvfb, driven by `xdotool`) on a copy of the `drb2d1` HSQC, as `nmrDraw -process -fid test.fid -rephase -in test.fid`. spex does not run it (invariant 1); this was a one-off check. Its outputs are fixtures in `crates/spex-runner/tests/data/proc_script/` (`hsqc_nmrdraw_auto.com`, `hsqc_nmrdraw_procParm.txt`).

- **The panel appears only with `-process -fid <FID>`.** It is titled "Processing Script Generation". From the top: Update Script, Edit Script, Execute Script; Show FID, Show FT; Output; **Settings…**; then per axis: Solvent Filter menu (X), Sine Offset/Endpoint/Power, Exp Hz/Gauss Hz/Gauss Offset, Zero Fill + "Round to Power of 2", FT Reverse (`-neg`)/Rotate Halves (`-alt`) (Y), **P0, P1 and a ▷ preset menu**, Region Start/End + ▷ preset menu (X), Baseline Correction menu; then "Use Y-Axis Linear Prediction" with LP order and mode; then Special: NUS-Style Extrapolation and Other Options. No Show XY/XZ buttons appear for 2D data.
- **Settings…** opens FID Name, NUS Mask, NUS Schedule (each with a file chooser), FT Script (default **`nmr_ft.com`**), NUS Script (`nmr_nus.com`), Read Parameters…, Save Parameters…, Done.
- **Auto-phase is a preset, not a button.** The X ▷ menu lists P0/P1 pairs: `0.0 0.0`, **`Auto 0.0`**, `90 0`, `-90 0`, `-90 180`, `-45 180`, `-135 180`, `-180 360`. The Y menu has the same list **without Auto**. The phasing row has no Auto control.
- The X Region ▷ menu lists `0%–100%`, `0%–50%`, `3%–47%`, `50%–100%`, `53%–97%`, `0%–5.0ppm`, `11.5ppm–5.5ppm`, `10.5ppm–5.5ppm`, `3.5ppm–0.0ppm`, `3.5ppm–-1.0ppm`, `3.5ppm–-1.5ppm`, `3.5ppm–100%` (completed for `P1-23`).
- **Update Script** wrote `nmr_ft.com`: `basicFT2.com`'s header comment, then the auto-phase block (`set xP0 = (`` `basicAutoPhase.com -in test.fid -apxP1 0.0 -apyP0 0.0 -apyP1 0.0 -apyFTARG None -apOrd 0` ``)`, with `nmrPrintf "Auto-Phase ..."` before and `nmrPrintf "Auto-Phase xP0: %.1f"` after), then the pipeline with `PS -p0 $xP0 -p1 0.0 -di`. Its status line read "Created FT Script: nmr_ft.com Parameter Output: procParm.txt". Afterwards Update Script greys out and Edit/Execute become active.
- **Execute Script** asks "Execute FT Script nmr_ft.com" (Continue/Cancel), runs it, then shows the output at once. Auto-phase found **P0 = -98.0** (the same value as the hand-phased `hsqc_phased.com`). **The panel's X P0 field changed from `Auto` to `-98.0`**: nmrDraw reads it back from the output header (`PS` records P0 there; `showhdr` gives -98.000). The script on disk keeps `Auto`.
- **The phasing row is relative to the data.** With the spectrum open, `h` on a peak, Phasing On and row P0 = 300, the panel's X P0 became **202.0** (= -98 + 300) at once. There is no separate "copy to panel" step.
- **Update Phase is the Rephase button.** `-rephase` adds one button, "Update Phase", to the right of the contour row. On 2D data it says "Only Rephasing of 1D Data is Supported." On a 1D spectrum (`1D File: ./one.ft1 (1024x2)`) it asks "Save Spectrum with New Phase?", then reports "Saved Spectrum ./one.ft1". **But the file's bytes and header were unchanged afterwards** (same md5; header P0 still -98), so either the save failed silently or it saves something other than the phased data. Unresolved, and out of scope: the user chose to skip Update Phase (2026-12-16).
- **Update Script does not write the parameter file** in 12.6, although after a Read or Save its status line names it ("Parameter Output: procParm.txt"); spex writes it on Update once a file was read or saved (`P1-23`). Read Parameters reports "Read 71 Entries", Save "Saved 72 Entries".
- **Save Parameters** writes `procParm.txt` (chooser default): one `KEY value` per line, keys `VERSION, NUS_FLAG, ftScriptName, nusScriptName, auxArgs, stripArgs, yzFlag, xSOL, xEXTX1, xEXTXN, xBASE_FT1_VAL, EXTRAP_VAL`, then for each of x, y, z, a: `Q1 Q2 Q3 ELB GLB GOFF ZF ZF_AUTO P0 P1 LP_FLAG_VAL LP_VAL LP_ORD BASE_VAL FT_VAL`. Menu values are written as `<index> <text>` (`xSOL 1 SOL`, `xBASE_VAL 5 ord=4`, `xLP_VAL 0 fb`, `xFT_VAL 0 None`). nmrDraw crashed (core dump) once on this button and worked on the next try.
- **Phase Settings (`$`)** is not about phasing values: it sets the slider ranges (P0/P1 coarse -360…360, fine ×10 -100…100).
- **Proc menu:** N) NMRPipe Command, p) Auto-Process 1D, $) Phase Settings, w) Write, o) Close Pipe, 6/7/8) Convert Bruker/Varian/Other. **File menu:** r) Read, S) Select File, R) Read Only, B) Previous Data, q) Parameters, C) Calibrate Axis, m) Macro Edit, P) Hard Copy Plot, I) Info Window, `,`) Raise Panel, !) Shell Command, Q) Quit.

### 0.2 The rest of nmrDraw

A second session mapped nmrDraw's menus, mouse modes, windows and actions: [`docs/reference/NMRDRAW_BEHAVIOR.md`](../reference/NMRDRAW_BEHAVIOR.md). Gaps G8–G12, the additions to `P1-25` and ticket `P1-26` come from it.

### The user's decisions (2026-12-16)

- **Engine: both.** A Rust port of `phaseNMR` in `spex-core` (and WASM) drives a live Auto button. The processing panel also writes nmrDraw's own `-xP0 Auto` script form, which runs `basicAutoPhase.com` → `phaseNMR` at execute time. Parity tests tie the two together.
- **Scope: match nmrDraw.** Auto-phase is X-axis P0 only, with all of `basicAutoPhase.com`'s settings. No P1 or indirect-axis auto-phase.
- **Also in scope:** proc parm files and the remaining panel fields; projections (and the Strips button); the missing 1D/menu commands.

## 1. How nmrDraw auto-phases (the behaviour to reproduce)

`basicAutoPhase.com` (version 2023.047.16.19), given the time-domain input:

1. **Pick the analysis plane.** 2D: the whole XY plane. 3D/4D: the XY plane at `-apzPlane`/`-apaPlane` (default 1), or XZ/XA with `-apxz`/`-apxa`. Pseudo-3D with `-pseudo3D`. 1D: the single FID.
2. **Interim processing** with the same `basicFT1/2.com` arguments as the real run (`-apProcArgs`), except: `-xEXTX1 0% -xEXTXN 100%` (no extract), X P0 = 0, `-xP1 $xP1`, Y P0/P1/FT from the real run, optional extra broadening `-apxELB/-apxGLB/-apyELB/-apyGLB` (default 0), and, if a solvent band is given (`-apsx1/-apsxn`), `-xPOSTFT SET,c=0.0,x1=…,xn=…` to zero it.
3. **Rebuild imaginaries:** `nmrPipe -fn HT` (2D+); the 1D path keeps them (`-nodi`).
4. **Search:** `phaseNMR -ix1 x1 -ixn xn -iy1 y1 -iyn yn -bx1 -bxn -xP0First -200 -xP0Last 200 -xP0Step 1 -ord apOrd -window 8 -<mode> -bdx 0.1ppm`, and print the best P0.
   - Region defaults: X 15%–45% when the X label starts with `HN`, else 55%–95%; Y 33%–66%.
   - Metrics (`-apMode`): `sumNeg` (default: minimise the sum of negative values), `sum` (maximise), `min` (maximise the minimum), `max` (maximise the maximum), `rms` (minimise RMS; sets `-adj180`), `balance` (minimise the left/right edge difference over `-bdx`; sets `-adj180`). `-adj180`: add 180° to P0 if the sum comes out negative.
   - Temporary baseline at every trial phase: `-apOrd` ≥ 0 applies a polynomial of that order, found automatically with `-apWindow` (default 8 points) like `POLY -auto`; or, when `-apbx1/-apbxn` name a signal-free region, subtracts that region's mean. `-1` turns it off.
5. The printed value becomes `$xP0` for the script's `PS -p0 $xP0`. `-store name` also writes it to a file.

What `phaseNMR` does inside steps 4's metrics and baseline is not documented beyond its help text. `P1-19` pins it down by black-box tests against the binary (§3).

## 2. Gap list

| # | nmrDraw does | spex today | Ticket |
|---|---|---|---|
| G1 | `phaseNMR` grid search with six metrics, region, temporary baseline | No auto-phase anywhere (`proc_script.rs` lists `basicAutoPhase.com` as not modelled) | `P1-19` |
| G2 | Panel X P0 accepts `Auto`; script gets the `basicAutoPhase.com` block; `-apOrd`, `-apArgs` | P0 is a number only; runner refuses `basicAutoPhase.com` and `phaseNMR` | `P1-20` |
| G3 | (spex addition, per the user's "both") a live Auto button on the phasing row | — | `P1-21` |
| G4 | Phasing row adds to the data's phase and the panel follows live | PS sync from the row to the macro editor, absolute values | `P1-22` |
| G5 | Panel fields: SOL mode (`SOL`, `POLY,time`, `NULL`), `-xC1 Auto`, LP mirror modes (`ps90-180`, `ps0-0`), FT `neg`/`alt`/`neg,alt`, per-axis `BASEARG`, 1D (`basicFT1.com`) and 4D (`basicFT4.com`), pseudo-3D; proc parm file Read/Write | 2D/3D only, SOL on/off, no C1 Auto, no mirror LP, no parm files | `P1-23` |
| G6 | Script appends `proj%dD.tcl -in … -axis -outDir ftproj`; Show XZ/YZ/XA/YA/ZA read `ftproj/proj*.dat`; Strips button | Show XY/XZ/YZ pick reader planes; no projections; no Strips | `P1-24` |
| G7 | Menu commands N, a, Z, A, C, I, q, w, B, ! ; `p` Auto-Process 1D passes `set XP0 …; set INNAME …` to `proc1d.com`. nmrDraw's own `j` Adjust and `n` Choose answer "This command is not installed", so spex leaves them out | Most are listed in the keymap but do nothing; `p` runs spex's 1D trial without the phase variables | `P1-25` |
| G8 | Mouse wheel over the plot steps Z planes on 3D/4D data; over an axis it multiplies or divides First by Factor; a 3D series opens at the middle plane | Wheel zooms; series open at plane 1 | `P1-26` |
| G9 | Mouse modes (`h v b @ l . z %`, `e` exits) give each button a role inside the plot and on its border, named in the title bar; with no mode, left-drag does nothing | Fixed bindings (drag zooms); no mode line | `P1-26` |
| G10 | Estimate Noise sets First = 6 × the noise estimate and nothing else | Resets all levels from spex's own rule | `P1-26` |
| G11 | Extract 2D HZ/VZ/HA/VA/ZA write `ext.dat` in the working folder and open it | Not present | `P1-25` |
| G12 | Settings windows (`t` 2D, `s` 1D, `k` colours, `L` limits) with nmrDraw's options and defaults; `q` prints a `showhdr` block into the Information window | Colours/limits exist in another form; no `q` text | `P1-26` |
| G13 | Phasing before FT: pick a FID row, Auto-Process 1D it, phase it, and the panel's X P0/P1 take the values; the phase stays when another row is processed | Phasing acts on slices of the open data; the 1D trial result is not phased from the row and does not feed the panel | `P1-22`, `P1-25` |
| G14 | Phasing after FT on rows or columns, with the row naming the axis (`H-Axis`/`V-Axis`) and writing that axis's panel P0/P1; **Append 1D** keeps several slices that are all phased together | One slice per axis (`SliceOverlay`); no append | `P1-22` |

## 3. Tickets

### `P1-19`: native `phaseNMR` port (`spex-core`, `spex-dsp-wasm`)

- **Targets:** `crates/spex-core` (new `dsp/autophase.rs`), `packages/spex-dsp-wasm`.
- **Deliverables:**
  - `autophase(rows: &[ComplexRow], opts: &AutoPhaseOpts) -> AutoPhaseResult` where `AutoPhaseOpts` mirrors `phaseNMR`'s flags one for one: `x1, xn, y1, yn` (points, resolved from Hz/ppm/% by the caller with invariant 3's axis math), `p0_first, p0_last, p0_step`, fixed `p1`, `metric: SumNeg | Sum | Min | Max | Rms | Balance`, `adj180: Option<bool>` (default per metric), `bdx`, `baseline: None | Auto { ord, window } | Region { bx1, bxn }`. The result holds P0, the metric curve (for a plot) and the chosen baseline.
  - Region-string parsing (`15%`, `8.5ppm`, `120Hz`, `42pts`/bare points) shared with `EXT`, in `spex-core::axis`.
  - Missing imaginaries come from `hilbert_imag` (with the existing `-zfht` choice), as `nmrPipe -fn HT` does in step 3.
  - WASM: `autophase(re, im|undefined, nRows, opts)` in `@spex/dsp-wasm`.
  - **Parity:** a script under `fixtures/golden/autophase/` (run once by hand with NMRPipe, outputs committed) runs `phaseNMR` on HT'd planes from the HSQC and HNCO fixtures and on synthetic 1D lines with known phase, for every metric, with and without `-ord`/`-bx1`. Tests require the Rust result within one `-xP0Step` of `phaseNMR`'s. `SPEX_NMRPIPE=1` reruns `phaseNMR` live. Where the two disagree, the binary wins and the difference is written into the module's doc comment.
- **Gate:** §4 gates of `AGENTS.md` including the WASM check. Searching 401 steps over a 1024×128 region takes under 50 ms native (logged). Result (2026-12-18): 24–33 ms with no baseline, 130–165 ms with the default `-ord 0` baseline; the user accepted this as is for now (fine for a button, not for per-frame use).
- **Done (2026-12-15):** `spex_core::dsp::autophase` and `@spex/dsp-wasm`'s `autophase`. Over 215 `phaseNMR` runs (all six metrics, all three baseline modes, steps 0.1–2.5, regions in %, ppm, Hz and points; `fixtures/golden/autophase/`) the port gives `phaseNMR`'s P0, apart from ties in ranges wider than 360° where it picks P0 ± 360 (§5.2); the whole HSQC plane gives -98. Timing for 401 steps over 1024×128: 24–33 ms with no baseline, 130–165 ms with the default `-ord 0` baseline, over the 50 ms target; the user accepted this as is (2026-12-18).

### `P1-20`: `-xP0 Auto` in the script model and runner (`spex-runner`, service, protocol)

- **Targets:** `crates/spex-runner` (`proc_script.rs`, `env.rs`), `spex-service`, `spex-server`, `src-tauri`, `@spex/protocol`, `AGENTS.md`.
- **Deliverables:**
  - `AxisProc.p0` becomes `Phase::Value(String) | Phase::Auto` (X only; validation refuses Auto elsewhere), plus `ProcParams.autophase: Option<AutoPhaseArgs>` holding `apOrd` and every `basicAutoPhase.com` option the panel exposes (mode, regions, P0 range/step, window, `bx1/bxn`, solvent band, interim ELB/GLB, plane for 3D/4D).
  - `emit` writes the auto-phase block exactly as `basicFT2.com -list -noexec -xP0 Auto …` and `basicFT3.com …` do (comment lines, `set xP0 = (`…`)`, `PS -p0 $xP0`), and `parse` reads it back. `emit` must match nmrDraw's own `hsqc_nmrdraw_auto.com` (§0.1) apart from comments; a 3D reference is generated once with `basicFT3.com -xP0 Auto -noexec` and stored next to it.
  - **Allowlist (invariant 1 change, approved by the user):** add `phaseNMR` to `ALLOWED_TOOLS`, and a second list of NMRPipe *script* tools that a generated script may call: `basicAutoPhase.com`, `basicFT1.com`, `basicFT2.com`. They resolve only under `$NMRBASE/com` (never `PATH`), and the toolchain check confirms `phaseNMR` is 64-bit. Update `AGENTS.md` §1 rule 1 to name them. `nmrDraw`/`nmrWish` stay forbidden, and a check fails the job if the resolved scripts reference either on the path the auto-phase run takes (they do not today; `prettyPrintCmnd.tcl` is reached only by IST NUS, which spex keeps disabled).
  - Atomic output (invariant 4) is unchanged: the auto-phase temp files (`tmp_ps$$*`) go in the job's staging directory.
  - The job log picks up `Auto-Phase xP0: %.1f` (written in `-verb` mode) and reports the value as a structured job event, so the UI can show it.
- **Gate:** §4 gates. Emit/parse round-trip for the new fixtures. `SPEX_NMRPIPE=1`: Execute an `-xP0 Auto` HSQC script; the reported P0 is -98.0 as in nmrDraw's run, and the result opens.
- **Done (2026-12-15):** `Phase::Value|Auto` (X only) and `AutoPhaseArgs` in `proc_script.rs`; nmrDraw's `hsqc_nmrdraw_auto.com` round-trips apart from comments, plus NMRPipe-made 3D references (`hnco_auto*.com`, `hsqc_auto_args.com`). The runner allows `phaseNMR` and resolves `basicAutoPhase.com`/`basicFT1.com`/`basicFT2.com` only under `$NMRBASE/com`, in a per-job folder with a stand-in for `prettyPrintCmnd.tcl` (the one place these scripts reach `nmrWish`) and `nmrWish`/`nmrDraw` tripwires; `AGENTS.md` rule 1 says so. The job reports `{kind: 'autoPhase', p0}`. With `SPEX_NMRPIPE=1` the HSQC `-xP0 Auto` job reports -98.0 and its output opens.

### `P1-21`: Auto in the phasing row and the processing panel (`spex-ui`)

- **Targets:** `PhasingRow.tsx`, `ProcPanel.tsx`, `proc-form.ts`, `slice-overlay.ts`, `state/nmrdraw`.
- **Deliverables:**
  - **Panel:** the X-axis P0 field takes `Auto`, chosen from the P0/P1 preset menu as in nmrDraw (`Auto 0.0`, §0.1). After Execute, the field shows the P0 found, read from the output header, while the script keeps `Auto`. spex adds an "Auto-phase" subsection (nmrDraw has none; it exposes these only through `-apArgs`) with the `P1-20` options, defaulted from the X label as in §1. Y/Z P0 never offer Auto.
  - **Phasing row:** an **Auto** button (a spex addition: nmrDraw's row has no auto control), enabled when the phased slice is frequency-domain and the H-axis is X. It runs `@spex/dsp-wasm` `autophase` on the current row, or on the rows of the Y analysis region when a 2D plane is shown (matching step 1 of §1 for the data on screen), with the panel's auto-phase settings and the row's current P1. It sets P0 once (a cold action), then the row behaves as if the user had dragged there. A small popover shows the metric curve.
  - **Run with NMRPipe:** next to Auto, "Auto (NMRPipe)" runs `basicAutoPhase.com` on the script's input through the runner (a job) and puts the returned value into P0. This is the answer the script will get at execute time.
  - Hot/cold (invariant 5): only the button press and the result commit to the store; the curve popover is drawn imperatively.
- **Gate:** §4 gates. e2e: on the HSQC trial slice, Auto lands within 2° of the `P1-19` fixture value and causes one React commit. `SPEX_NMRPIPE=1`: "Auto (NMRPipe)" and Auto agree within one step.
- **Done (2026-12-18):** `e2e/nmrdraw-autophase.spec.ts`. On `autophase/hsqc_band.ft2` the row's Auto finds -98 (fixture -97 over the whole band; the default Y region 33%–66% is rows 11–21) in one React commit (the result popover). With `SPEX_NMRPIPE=1` on the drb2d1 HSQC FID (`SPEX_HSQC_FID`, default `~/spex-try/hsqc/test.fid`; skipped when absent) Execute of the `Auto` script finds -98 and the field shows it; Auto and Auto (NMRPipe) both give -98 on the X P0 0 result (the synthetic FID: -34 for all three). How it is built:
  - The output header's phase comes from a new optional `AxisMetadata.phase` (`NDP0`/`NDP1`, `spex-service`); the job's `autoPhase` event is the fallback. The field shows the value while the script keeps `Auto`; that difference alone does not mark the form changed, and Update Script then writes the number, as nmrDraw would.
  - "Auto (NMRPipe)" runs only the emitted script's auto-phase block (up to its `nmrPrintf "Auto-Phase xP0…"` line) as a text job in the script's folder. Such a script has no `-out`, so the runner and service accept a script with no output when its only programs are `basicAutoPhase.com`, `set` and `nmrPrintf` (`runner::is_autophase_only`); the allowlist is unchanged. The row shows its value less the X P0 already in the shown data's header (the row is relative to the data).
  - The native Auto takes the panel's Auto-phase options when the panel shows a form, else `basicAutoPhase.com`'s defaults; interim broadening (`-apxELB` etc.) cannot apply to processed data and is reported as script-only. Compare the two on data processed with X P0 0: a search over -200…200 of already-phased data covers a shifted range and may land on the other side of 180° (`phaseNMR` does the same).

### `P1-22`: nmrDraw's phasing workflows (`spex-ui`, `spex-canvas`)

Both workflows are in [`NMRDRAW_BEHAVIOR.md` §6a](../reference/NMRDRAW_BEHAVIOR.md); this ticket reproduces them.

- **Targets:** `PhasingRow.tsx`, `ProcPanel.tsx`, `slice-overlay.ts`, `TrialPanel.tsx` (the 1D trial path), `state/nmrdraw`.
- **Deliverables:**
  - **Before FT (FID row → Auto-Process 1D → phase):** on a FID, `h` + left click picks a row and shows it raw; `p` runs Auto-Process 1D on that row (`P1-25`) and shows the unphased spectrum in its place. With Phasing On, P0/P1 phase it live and **write the panel's X-axis P0/P1**, so Update Script carries the phase into the script. Picking another row and pressing `p` again keeps P0/P1 and the pivot.
  - **After FT (rows and columns):** `h`/`v` + click take a row or a column of the spectrum; the row's end label reads `H-Axis: <label>` or `V-Axis: <label>`, and phase changes go to that axis's panel P0/P1 as header phase + row correction (−98 + 300 → 202). A file written with `-di` is phased through `hilbert_imag`, as today.
  - **Pivot:** left click on the border below the plot (or beside it for a column) in a slice mode sets the pivot, shown as arrows at both edges, as nmrDraw does (`P1-26` adds the mouse modes).
  - **Append (`a`):** keeps the current slice drawn in the inactive colour (green by default, from 1D Settings) and makes the next picked slice the active one (yellow). Any number of slices of the same axis can be kept; **all of them are phased together** by the one P0/P1/pivot, each through its own buffers in the hot path (invariant 5). `#` Delete 1D removes them. spex does not copy nmrDraw's quirk of needing Phasing Off/On after an append: appended slices follow at once.
  - A panel field holding `Auto` is replaced by the header value once the script has run (§0.1).
  - nmrDraw's **Update Phase** button (`-rephase`) is **out of scope** (the user's decision, 2026-12-16).
- **Gate:** §4 gates. e2e (`SPEX_NMRPIPE=1` for the FID part): pick FID row 17, `p`, set P0 −98: panel X P0 = −98; pick row 34, `p`: P0 still −98. On `test.ft2`: `v` at a column, P0 180: panel Y P0 = 180 and the label reads `V-Axis: 15N`. Append three columns, drag P0: all three re-phase in the same frame, with no React commit per frame.
- **Done (2026-12-18):** `e2e/nmrdraw-phasing-workflows.spec.ts`. With `SPEX_NMRPIPE=1` on the drb2d1 HSQC FID: row 17, `p`, a pivot clicked on the border, P0 −98 → panel X P0 −98.0; row 34, `p`: the same P0, P1 and pivot, and Update Script writes `PS -p0 -98.0`. On its `test.ft2` (opened with Show FT, so the panel stays on `nmrproc.com`; skipped when the HSQC is absent): `v` at a column reads `V-Axis: 15N`, P0 180 → panel Y P0 180.0 while X P0 keeps `Auto`; three appended columns and the active one all hold new data after each slider `input` event, read in that same event, with no React commit. The same runs on `2d_real.ft2` without the HSQC. How it is built:
  - `phase-sync.ts`: the panel, the macro editor and the row's Apply take header phase (`AxisMetadata.phase`) + row correction, and a panel or script value typed back becomes value − header (G4).
  - A single `h`/`v` pick moves the row to that axis (`b` keeps it); the row then starts from that axis' panel (or script) phase less the header, pivot at point 0. The H-axis menu does the same and reads `H-Axis: <label>` / `V-Axis: <label>`.
  - `SliceOverlay` phases each slice through its own pivot point: a processed FID row drawn point for point takes the pivot from the plot's points (nmrDraw's Pivot 377 of the processed row), and with no active slice the newest appended one of that axis sets the pivot and size. `a` keeps only the slice picked last (P1-25 kept both axes' slices, which appended the row the phasing row opens on); appended slices follow every change at once.

### `P1-23`: full panel and proc parm files (`spex-runner`, `spex-ui`)

- **Targets:** `proc_script.rs`, `ProcPanel.tsx`, `proc-form.ts`, service and protocol for parm files.
- **Deliverables:**
  - `ProcParams` and `emit/parse` gain: SOL mode `SOL | POLY,time | NULL` (`-xSOL`); first-point scale `Auto` (`-xC1 Auto`, which `basicFT` resolves from the delay); LP mirror modes `ps90-180`/`ps0-0` and order; FT `neg`/`alt`/both on every axis; `BASEARG POLY,auto,ord=N | NULL` per axis; 1D scripts (`basicFT1.com` form) and 4D (`basicFT4.com` form, `-xy/-xz/-xa` planes); pseudo-3D. Each with a reference script from NMRPipe, as in `P1-16`.
  - **Settings window** as nmrDraw's (§0.1): FID, NUS mask/schedule, FT and NUS script names (nmrDraw's default is `nmr_ft.com`; spex keeps `nmrproc.com`, §5.6), Read Parameters, Save Parameters.
  - **P0/P1 and Region preset menus** with nmrDraw's lists (§0.1); `Auto` appears only in the X list.
  - **Proc parm files:** nmrDraw's `procParm.txt` format, read and written (§0.1, fixture `hsqc_nmrdraw_procParm.txt`). Update Script also writes it, as nmrDraw reports. Round-trip test against the fixture.
  - Panel order and labels follow nmrDraw's extra panel (`Update Script, Edit FT, Edit Script, Execute FT, Execute Script, Show FID, Show FT, Show XY…`).
- **Gate:** §4 gates; round-trip for every new fixture.
- **Done (2026-12-16):** `proc_script.rs` covers 1D, 2D, pseudo-3D, 3D and 4D; `proc_parm.rs` reads and writes `procParm.txt` (nmrDraw's file round-trips byte for byte, and every probe file gives nmrDraw's script apart from the differences in §5.3); `POST /processing/parm/read|write` and the Tauri commands; the panel's Settings window, menus and presets. The 3D panel's Strips button and projections stay with `P1-24`. `basicFT2.com -xy` and the pseudo-3D script's `copyTau.com` line followed on 2026-12-18 (§5.7); `-xz/-xa` followed with `P1-31` (2026-12-19, §5.7).

### `P1-24`: projections and the Strips button (`spex-core`, service, `spex-ui`)

- **Targets:** `spex-core` (new `project.rs`), `spex-service`, `ProcPanel.tsx`; `P2-04` reuses the code.
- **Deliverables:**
  - `proj3D.tcl` is an `nmrWish` script, so spex computes the same files itself: after a 3D/4D Execute succeeds, the service writes `ftproj/projXY.dat`, `projXZ.dat`, `projYZ.dat` (and the A pairs for 4D) in NMRPipe format: skyline by default, `-sum`, `-abs`, `-scale` as options, headers set the way `proj3D.tcl` sets them, each file written to staging and renamed (invariant 4).
  - Show XY/XZ/YZ/XA/YA/ZA open those projections, as nmrDraw does; the current behaviour (choose the plane axes of the cube) moves to Draw ▸ plane axes.
  - **Strips** is shown and disabled with the tooltip "Phase 2 (`P2-03`)".
- **Gate:** §4 gates. Each projection of the HNCO cut equals `proj3D.tcl`'s output (generated once by hand and committed).
- **Done (2026-12-18):** `spex_core::project` (skyline, `-sum`, `-abs`, `-scale`; 3D and 4D) writes the files `proj3D.tcl`/`proj4D.tcl` write; `POST /processing/projections` and `spex_write_projections` stage and rename them into `ftproj/`. The panel calls it after a 3D/4D Execute succeeds; Show XY/XZ/YZ (XA/YA/ZA for 4D) open `ftproj/proj*.dat`; Strips is disabled ("Phase 2 (P2-03)"); Draw ▸ Plane XY/XZ/YZ chooses the cube's plane axes. Parity: `proj3D.tcl` runs under nmrWish, so the committed references (`fixtures/golden/projections`, HNCO cut and `cube3d`) were built with `addNMR -max`/`-add` folds instead; spex's files were also byte-identical to `proj3D.tcl`'s own output from earlier nmrDraw sessions on six local data sets (README there). Not observed: the `-sum -scale` factor (taken as dividing by the number of points added; §5.8).

### `P1-25`: missing 1D and menu commands (`spex-ui`, service)

- **Targets:** `keymap/`, `shell/MenuBar`, `slice-overlay.ts`, service.
- **Deliverables**, one per nmrDraw letter (the Classic keymap already uses these letters):
  - `p` **Auto-Process 1D**: runs the `-proc` macro (`proc1d.com`, from the dataset folder, then NMRPipe's text directory, as nmrDraw looks) with nmrDraw's header lines `set XP0 = …; set YP0 = …; … set INNAME = …; set OUTNAME = …` filled from the phasing row. It processes the FID row picked with `h` + click and shows the result in its place, as the slice that `P1-22` phases. spex's form-based 1D trial stays, under its own menu item.
  - `N` **NMRPipe Command**: one `nmrPipe -fn …` stage on the current slice, through the 1D trial endpoint (functions limited to the trial list in `script_ast.rs`).
  - `a` **Append 1D** (keep the slice and overlay the next), `#` Delete 1D (exists), `Z`/`A` **1D along Z/A** (vectors through the cube at the cursor).
  - `H`/`V`/`G`/`U`/`Y` **Extract 2D** (HZ, VZ, HA, VA, ZA): write the plane through the cursor to `ext.dat` in the dataset folder (staged and renamed, invariant 4) and open it, as nmrDraw does (§0.2).
  - `C` **Calibrate Axis**: moved to `P2-01`, which owns calibration; the menu item links there.
  - `I` **Info** and `q` **Parameters**: one Information window (text, Clear, Done). `q` appends the `showhdr`-style block nmrDraw prints (CWD, Input, FILE/DIM/QUAD/2DMODE, BYTES/MIN/MAX, ORDER/FILES, then per axis DATA SIZE, APOD SIZE, SW Hz, OBS MHz, ORIG Hz, DOMAIN, MODE, NAME); `I` only shows the window.
  - `N` **Functions** menu with nmrDraw's ten presets: `SOL`, `POLY -time`, `SP -off 0.5 -end 1.0 -pow 1`, `ZF -auto`, `FT -auto`, `EXT -left -sw`, `LP -fb`, `PS -p0 0.0 -p1 0.0`, `HT`, `POLY -auto -ord 1`.
  - `w` **Write**: save the current 1D slice or 2D plane as an NMRPipe file.
  - `B` **Previous Data**: reopen the previous file.
  - `!` **Shell Command**: shown disabled with a tooltip (§5.4).
- **Gate:** §4 gates; e2e per command.
- **Done (2026-12-18):** `e2e/nmrdraw-menu-commands.spec.ts`, one test per command (with `SPEX_NMRPIPE=1` on the HSQC FID; Auto-Process 1D gives the 451 points `proc1d.com` gives by hand). `p` runs `proc1d.com` on the picked FID row; `N` with the ten Functions presets; `a` Append 1D (any number of slices; since `P1-22` it keeps only the slice picked last); `Z`/`A` vectors; `H`/`V`/`G`/`U`/`Y` write `ext.dat` (staged, then renamed); `I`/`q` (the showhdr block matches `showhdr` on a golden fixture); `w`, `B`; `C` and `!` disabled with tooltips. New: `POST /processing/extract`, `POST /processing/proc1d`, `GET /spectra/{id}/header`. Not observed: the `$2`/`$3` values nmrDraw passes to `proc1d.com` (spex passes Complex/Real and Time/Freq).

### `P1-26`: mouse modes, wheel, noise and settings windows (`spex-ui`, `spex-canvas`)

- **Targets:** `plane-controller.ts`, `keymap/`, `shell/` (status line), command row, new settings windows.
- **Deliverables** (all as observed, §0.2):
  - **Mouse modes** in the Classic keymap: `h`, `v`, `b`, `@`, `l`, `.`, `z`, `%` set a mode and `e` exits. The status line shows the mode's text in nmrDraw's form (`Horizontal 1D. Inside: [Select] [Pan] [Zoom] Outside: [Phase Pivot] [Scale] [Offset]`), and the three buttons do what it says, inside the plot and on its border. With no mode, a left-drag does nothing. The Modern keymap keeps today's drag-to-zoom.
  - **Wheel** in Classic mode: over the plot it steps Z planes on 3D/4D data; over an axis strip it multiplies First by Factor (up) or divides it (down), leaving Plus, Minus and Factor alone. Zoom moves to Ctrl+wheel in Classic; Modern is unchanged. A 3D/4D series opens at the middle plane (nmrDraw showed plane 4 of 8). Each wheel step is one level change or one plane change, applied through the existing hot paths (contour uniforms, `PlaneStepper`), with no React render per step (invariant 5).
  - **Estimate Noise** (`T`): estimate the noise, then set only First = 6 × noise; Plus, Minus and Factor are kept.
  - **Settings windows:** 2D Settings (Auto Read/Clear/Draw, Grid, Transpose, Auto Scale, Freeze Zoom/Levels, per-axis units), 1D Settings (vertical 1D, relative scaling, cursor bars, zero line, phase pivot bar, compression, and the twelve 1D colours with nmrDraw's defaults), 2D Colors (HSV origin and endpoint for positive and negative levels, nmrDraw's defaults), 2D Limits (horizontal and vertical ranges with a unit menu, Z, A, Draw, Reset). Options spex cannot honour are shown disabled with a tooltip, not left out.
  - Everything here is cold state except the drag and wheel paths (invariant 5).
- **Gate:** §4 gates. e2e: each mode's status text; the wheel on the cube changes Z, and on an axis it changes First by ×1.3 per step; `T` changes only First, to 6 × the reported noise.
- **Done (2026-12-18):** `e2e/nmrdraw-mouse-modes.spec.ts`. The titles were read off nmrDraw 12.6's title bar (Xvfb probe) and are kept word for word in `mouse-modes.ts`; in 2D Zoom the left button draws a box that stays, the middle button moves it and the right button zooms to it, and outside the right button gives Full 2D, as observed. One wheel notch is one step. The default Factor is now nmrDraw's 1.30 and the default contour colours are nmrDraw's HSV ramps (2D Colors window, H on a 0–100 scale). Peak Editing's buttons and 1D Location's Select Plane buttons only report that they come later (Phase 2, `P1-22`).

## 4. Order and parallel work

| Wave | Tickets | Notes |
|---|---|---|
| 1 | `P1-19`, `P1-20`, `P1-23` | Core, runner model, more runner model. `P1-20` and `P1-23` both edit `proc_script.rs`: run them one after the other, or give `P1-23` the file after `P1-20` merges. |
| 2 | `P1-21`, `P1-24` | `P1-21` needs `P1-19` and `P1-20`. `P1-24` is independent. |
| 3 | `P1-25`, then `P1-26`, then `P1-22` | All touch the shell, keymap and slice overlay; one after the other. `P1-22` needs `p` from `P1-25` and the slice modes and pivot click from `P1-26`. |

Afterwards, extend `docs/MANUAL_TEST_PROCESSING.md` with: phase a FID row through Auto-Process 1D and Update Script; phase appended columns of the spectrum; Auto P0 on the HSQC, Execute an `-xP0 Auto` script, Show XZ projection. Done 2026-12-18 (§1 steps 9–13, §1a, and §2 Show XZ there).

## 5. Open questions and hand checks

1. ~~Update Phase's result~~: settled, Update Phase is skipped (2026-12-16).
2. **`phaseNMR` internals** — settled 2026-12-15 by `P1-19`: all six metrics and all three baseline modes reach parity, so none needs to stay NMRPipe-only. The algorithm (read from the 64-bit binary and checked against its `-verb` scores) is written up in `crates/spex-core/src/dsp/autophase.rs`. Over 215 `phaseNMR` runs (HSQC band, HNCO plane, synthetic lines; `fixtures/golden/autophase/`) the port gives the same P0 every time, except that in 8 runs whose range spans more than 360° it picks the other end of an equal-score pair (P0 ± 360, the same correction), because `hilbert_imag` and `nmrPipe -fn HT` differ in the last bit. The whole HSQC plane gives -98, as nmrDraw does.
3. **Proc parm file format** — settled (§0.1), and the menu indices settled 2026-12-16 by saving one file per menu entry in nmrDraw 12.6 (fixtures `crates/spex-runner/tests/data/proc_parm/`, details in [`NMRDRAW_BEHAVIOR.md`](../reference/NMRDRAW_BEHAVIOR.md) §6b):

   | Key | Entries |
   |---|---|
   | `xSOL` | `0 Auto`, `1 SOL`, `2 POLY,time`, `3 NULL` |
   | `?BASE_VAL`, `xBASE_FT1_VAL` | `0 None`, `1 ord=0`, `2 ord=1`, `3 ord=2`, `4 ord=3`, `5 ord=4` |
   | `?LP_VAL` | `0 fb`, `1 f`, `2 b`, `3 mir` (`ps90-180` when that axis's P1 is 180, else `ps0-0`) |
   | `?FT_VAL` | `0 None`, `1 neg`, `2 alt`, `3 neg,alt` |
   | `EXTRAP_VAL` | `0 None`, `1 IST`, `2 RIST`, `3 SMILE`, `4 HMSIST`, `5 NESTA`, `6 MAXENT` |

   nmrDraw passes a flag only where a field differs from its own panel default, which depends on the X label (HN: `1 SOL`, `5 ord=4` = plain `POLY -auto`, region 3%–47%; otherwise `0 Auto`, `0 None`, 0%–100%). spex follows that, with one deliberate difference: `xSOL 3 NULL` means no solvent filter in spex, while nmrDraw passes nothing and so keeps basicFT's `SOL` on HN data. NUS extrapolation and Other Options are read and kept in the file but not run (notes say so).
4. **`!) Shell Command`** — settled 2026-12-16: **left disabled**, with a tooltip saying why. It runs any shell line, which would let a user run `nmrDraw`/`nmrWish` or any 32-bit tool and so break invariant 1. Options: leave it disabled with an explanation, or offer it on desktop only, outside the runner's guarantees. The spec leaves it disabled until decided.
5. **NUS** (`P1_UI_REDESIGN.md` question 1): planned in [`P1_NUS.md`](P1_NUS.md) (2026-12-18). Before that it was deferred until the basic processing features worked; auto-phase with NUS (`istP0 = $xP0` path in `basicFT2.com`) waits on it.
6. **Script name** — settled 2026-12-16: spex keeps **`nmrproc.com`** (nmrDraw's panel writes `nmr_ft.com`, but its Macro Edit opens `nmrproc.com`). Settings can rename it per dataset, as nmrDraw's does.
7. **Plane extraction and `copyTau.com`** — settled 2026-12-18: the user approved adding the NMRPipe csh scripts that `basicFT2.com -xy/-xz/-xa` (`ext_xy.com` and kin) and the pseudo-3D script's `copyTau.com` need, on the same terms as P1-20's scripts (resolved only under `$NMRBASE/com`, helpers checked 64-bit, `nmrWish`/`nmrDraw` tripwires). `AGENTS.md` rule 1 is extended to match. Done 2026-12-18 (branch `claude/p1-ext-scripts-81dcc2`), with what tracing the scripts found:

   - **`-xy` is supported, `-xz`/`-xa` are not.** `ext_xy.com` copies one plane file of a plane series with `/bin/cp` (3D `fid/test%03d.fid`, 4D `fid/test%03d%03d.fid`); for a single-file 3D or a cube-series 4D it calls `readROI`, and `ext_xz.com`/`ext_xa.com` always do. `readROI` is a Tcl script that restarts itself with `exec nmrWish`, so those paths cannot run under invariant 1. `readROI`, `ext_xz.com` and `ext_xa.com` join `nmrWish`/`nmrDraw` as refused programs and job-directory tripwires; a stand-in like `prettyPrintCmnd.tcl`'s would mean reimplementing `readROI`'s region reading, so it was not attempted.
   - **What the two scripts call** (all checked 64-bit before a job runs): `ext_xy.com` uses `nmrPrintf`, `getParm`, `string` and system `sed`/`grep`/`wc`/`/bin/cp`; `copyTau.com` uses `flagLoc`, `getListArgD`, `MATH` (csh scripts in `$NMRBASE/com`; `MATH` runs `M`), `nmrPrintf`, `getParm`, `string` and `sethdr`. `env::SCRIPT_TOOLS` gains `ext_xy.com` and `copyTau.com`; `SCRIPT_HELPERS` gains `sethdr` and `M`. Both scripts start `#!/bin/csh` (without `-f`), so the job directory's empty `HOME` matters as for P1-20.
   - **The runner** puts `ext_xy.com`'s plane (basicFT2's `tmp<pid>.fid`) in the job directory: every mention of that file (the `rm`, the pipeline's `-in`, `basicAutoPhase.com -in`, the clean-up list) names the job-dir copy, so nothing is written beside the data. `copyTau.com` rewrites headers in place with `sethdr`, so its target must be one of the script's own `-out` templates: the runner points it at the staged copy (the headers are fixed before the atomic rename, invariant 4) and refuses a `copyTau.com` aimed at anything else.
   - **Script model:** `ProcParams.xy_plane` (`XyPlane`: scratch FID, Z and A plane, clean-up) is the `basicFT2.com -xy` form: the `if/rm/endif` and `ext_xy.com IN TMP Z A` head, the 2D pipeline reading `TMP`, and the `foreach` clean-up (absent with `-noclean`). With `-xP0 Auto`, `basicAutoPhase.com` reads `TMP` and gets `-apzPlane`/`-apaPlane` when the plane is not 1, as basicFT2 writes it. The pseudo-3D script now ends with `copyTau.com IN OUT -noverb -all`. Reference scripts `hnco_xy*.com` and `hnco_xz.com` (which must not parse) are in `crates/spex-runner/tests/data/proc_script/`.
   - **Results:** a `-xy` plane (and each plane of a pseudo-3D result) keeps NMRPipe's "2D plane of a 3D series" header (`FDDIMCOUNT 3`, `FDFILECOUNT` of the series); spex opens such a file as that one plane. The `SPEX_NMRPIPE=1` gate (`crates/spex-service/tests/processing_gate.rs`) runs `-xy -zPlane 3 -xP0 Auto` and a pseudo-3D script as jobs on the cut HNCO; `copyTau.com` restores each plane's `FDTAU`, which the pipeline alone loses.
   - **API and panel:** `ProcParams.xyPlane` (optional); the panel's Special section shows **XY Plane Only** (with Z Plane, and A Plane for 4D) for 3D/4D plane-series data. Turning it on keeps the X and Y settings; turning it off starts from the defaults, as Pseudo-3D does. `procParm.txt` has no field for it (Save notes so; Read keeps the panel on the plane).

   - **`P1-31` (2026-12-19): `-xz` and `-xa` are supported.** The user chose to extend the `readROI` stand-in rather than run `nmrWish`. `ext_xz.com` and `ext_xa.com` join the allowed scripts. The `readROI` that `ext_xy.com`, `ext_xz.com` and `ext_xa.com` reach is spex's `spex-nus` stand-in (`spex_conv::nus::roi`), given to every job when `spex-nus` is found. It serves only their `-ndim 3 -complex -silent` region reads, as listed in `AGENTS.md` rule 1.
     - **The layout.** `readROI` is an `nmrWish` built-in whose man page has no `-complex` option, so the layout comes from what the 64-bit `nmrPipe -fn MAC` does with the three macros. In a macro, `size` is the stream's X size and `specnum` its Y size (probed with a macro that prints both). `xy_ri.M` copies `specnum` vectors of `size` floats as `specnum/2` complex rows. `xz_ri.M`/`xa_ri.M` read `2·size·specnum` floats: the first half are the real parts of `specnum` complex rows, the second half the imaginary parts. One model fits both: with `-complex`, X's real and imaginary parts lie along the source Y axis, so Y coordinate `2r-1` is the real part of stored row `r` and `2r` its imaginary part. That is also why `ext_xz.com` asks for Y `2·(yLoc-1)+1` to `+2`, and why its notes call `yLoc` 1 or 2 "the first real or first imaginary point".
     - **The stream.** The source's header with the ROI's sizes (X in complex points) and `FDDIMORDER` following the ROI's axes, so the 2D result carries the Z (or A) axis's parameters in Y. The source's quadrature flags stay as they are: with X marked real, nmrPipe would take the result's X as half as many complex points and move its time origin. `FDPIPEFLAG` is set.
     - **Parity, without `nmrWish`** (gate `crates/spex-service/tests/processing_gate.rs`, `SPEX_NMRPIPE=1`). On the cut HNCO, the stand-in's stream is the source's floats bit for bit, laid out as the plane from `xyz2pipe -z | nmrPipe -fn TP | pipe2xyz` says. All 8 XZ planes, extracted by NMRPipe's own `ext_xz.com` through the stand-in and processed as jobs (one with `-xP0 Auto`), equal that reference processed the same way: data value for value, and the sizes, `FDDIMORDER`, quadrature flags, `NDX1`/`NDXN`, `FDTRANSPOSED`, calibration and labels. A 4D plane series made from the same records (`bruk2pipe -ndim 4`, 4 Y × 4 Z × 2 A) does the same for `-xa` and 4D `-xz` against `xyz2pipe -a`/`-z | nmrPipe -fn TP`. By hand: `ext_xy.com`'s `readROI` branch on a single-file 3D stream and a 4D cube series gives the plane files exactly. `basicFT3.com -apxz` auto-phase, which reaches `ext_xz.com` through `basicAutoPhase.com` and `basicFT2.com -xz`, now runs too (gate `hnco_cut_apxz_auto_phase_job`).
     - **What differs from the reference.** The macro's `vvCopyOff` turns `-0.0` into `0.0`, so a byte comparison of the final FID would differ where the source holds negative zeros. Values compare equal. The 2D result's third axis (unused) and its `FDDIMCOUNT`/`FDFILECOUNT` differ from a plane-of-series file, as they must.
     - **Script model and panel.** `XyPlane` gained `axes` (`xy`/`xz`/`xa`) and `y` (`-yPlane`). `ext_xz.com IN T Y A` and `ext_xa.com IN T Y Z` are written and parsed as `basicFT2.com` writes them (fixtures `hnco_xz*.com`, `h4d_xa.com`, `h4d_xz_auto.com`). The panel's Special section has **One Plane Only** with a Plane choice (XY, XZ, and XA for 4D) and the plane's coordinates. An XZ plane's second axis takes the 3D Z settings.
     - **Runner safety (C1).** Every script job now runs with a job directory and the tripwires on `PATH`, including scripts that call no NMRPipe script. A script that calls any other `.com` script of `$NMRBASE/com` (by name, by a path into that folder, or through `csh`/`source`) is refused before it runs, naming it.

8. **`-sum -scale` projections: factor not documented** (`P1-24`; checked for `P1-31`, 2026-12-19). `proj3D.tcl`/`proj2D.tcl` pass `-scaleProj` (their `-scale`, "Scale Summation Projections (Default)") or `-noscaleProj` to `readROI`. Neither `readROI`'s man page (`$NMRBASE/nmrtxt/readROI.html`, `man_txt/readROI.1`, last changed 1998), the scripts' help text, nor the NMRPipe site (`ibbr.umd.edu/nmrpipe`; its `ref/` pages and the old NIH `ref/nmrwish/` pages are gone) says what `-scaleProj` multiplies by. spex keeps its factor, 1/(number of points summed). **Open question:** what factor does `readROI -sum -scaleProj` apply? Settling it needs a `proj3D.tcl -sum` output from an earlier nmrDraw session, or the user's go-ahead for one `nmrWish` run. No `nmrWish` was run.
