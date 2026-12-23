# P1-NUS: NUS processing and NUS-style extrapolation, as nmrDraw does them

Status: **done** (2026-12-19): `P1-27` to `P1-30`. Tickets `P1-27` to `P1-30`. Follows [`P1_PROC_PARITY.md`](P1_PROC_PARITY.md), where NUS was deferred (§5.5) until basic processing worked.

Two things are in scope:

- **NUS processing:** data acquired non-uniformly (Bruker `ser` + `nuslist`), expanded to the full grid with zeros and a sampling mask, then reconstructed.
- **NUS-style extrapolation** (`-nusZF`): uniformly sampled data treated as NUS with zero-filled extra increments, which the reconstruction then fills in (an alternative to linear prediction).

User decisions (2026-12-18):
- **Engine:** run NMRPipe's own reconstruction scripts, as nmrDraw does, with spex stand-ins for the `nmrWish` scripts they call (§2). No native IST port.
- **Methods:** NMRPipe IST and RIST, and SMILE (its plugin is installed under `/softwares/nmrpipe/smile`). hmsIST, NESTA and RNMRTK MaxEnt are not installed here: list them as nmrDraw does, disabled with a "not installed" tooltip, and enable them only when their program is found.
- **UI:** match nmrDraw's NUS mode.

## 0. Observed in nmrDraw 12.6 (2026-12-18)

Run by hand on display `:99` (recipe in the `nmrdraw-headless-probe` memory) on two data sets:
- The NMRPipe NUS demo `demo/nus/bmr30722/hnca`: a 3D HNCA with 512 sampled (Y, Z) increments of 32 × 64. Its `fid.com` runs `nusExpand.tcl -mode bruker -sampleCount 512 -avg` to make `ser_full`, then `bruk2pipe … | pipe2xyz -out fid/test%03d.fid`. It then runs `nusExpand.tcl -mask -noexpand -mode pipe …` to write `mask/test%03d.fid`. The comment it ends with is the nmrDraw command line: `nmrDraw -process -in fid/test%03d.fid -fid fid/test%03d.fid -mask mask/test%03d.fid -sample nuslist -nus`.
- The drb2d1 HSQC (uniform), with `-resample`.

### 0.1 NUS mode (`-nus -mask … -sample …`)

- **Panel buttons:** Update; **Edit FT**, **Edit NUS**, **Execute FT**, **Execute NUS**; Show FID, **Show Mask**, Show FT, Show XY, Show XZ, Show YZ; **Show NUS**, **Show NUS XY**, **Show NUS XZ**, **Show NUS YZ**; Strips. The Edit/Execute buttons are drawn greyed even after Update, but they work: Edit NUS opens the macro editor on `nmr_nus.com`, and Execute NUS asks "Execute NUS Script nmr_nus.com" (Continue/Cancel). spex draws them enabled.
- **Output** defaults to `ist/test%03d.ft3`.
- **The axis sections are the normal ones** (X, Y, Z: window, zero fill, FT flags, P0/P1, X region, baseline), except that **the "Use Y-Axis Linear Prediction" section is absent**.
- **Special:** "NUS Reconstruction" menu (NMRPipe IST, NMRPipe RIST, SMILE, hmsIST, NESTA, RNMRTK MaxEnt) and an **Extrapolate** checkbox (on by default); Exchange Y and Z Axis; Other Options.
- **Settings…:** FID Name `fid/test%03d.fid`, **NUS Mask** `mask/test%03d.fid` and **NUS Schedule** `nuslist` (each with a file chooser), **Strip Options** `-ns 128`, FT Script `nmr_ft.com`, **NUS Script `nmr_nus.com`**, Read/Save Parameters, Done.
- **Update** writes both scripts and says "Created FT Script: nmr_ft.com NUS Script: nmr_nus.com Parameter Output: None".
  - `nmr_ft.com` is the normal `basicFT3.com` script (output `ft/test%03d.ft3`, ending with `proj3D.tcl … -outDir ftproj`).
  - `nmr_nus.com` is one reconstruction command, then `proj3D.tcl -in <out> -axis -outDir nusproj`. The axis settings are passed as the usual `basicFT3.com` flags (only the ones that differ from the defaults, plus `-xEXTX1/-xEXTXN`, as in `P1-23`).

| Menu entry | `nmr_nus.com` (3D, Extrapolate on) | Output |
| --- | --- | --- |
| NMRPipe IST | `ist3D.com -in fid/test%03d.fid -mask mask/test%03d.fid -out ist/test%03d.ft3 -xEXTX1 3% -xEXTXN 47% -nusZF` | `ist/` |
| NMRPipe RIST | `ist3D.com … -out rist/test%03d.ft3 -retain … -nusZF` | `rist/` |
| SMILE | `smile3D.com -in fid/test%03d.fid -sample nuslist -out smile/test%03d.ft3 … -nusZF` | `smile/` |
| hmsIST | `hmsIST3D.com -in … -sample nuslist -out hms_ist/test%03d.ft3 … -nusZF` | `hms_ist/` |
| NESTA | `nesta3D.com -in … -mask … -sample nuslist -out nesta/test%03d.ft3 … -nusZF` | `nesta/` |
| RNMRTK MaxEnt | `maxent3D.com -in … -mask … -sample nuslist -out maxent/test%03d.ft3 … -nusZF` | `maxent/` |

- **Extrapolate off** (IST): `ist3D.com … -out ist_nonuszf/test%03d.ft3 … -nonusZF -yNUSZF zf=0 -zNUSZF zf=0`.
- **Show Mask** opens `mask/test%03d.fid`; its contour plot shows which rows were sampled. The other Show NUS buttons were not tried, because they need a finished reconstruction. From the binary's strings, Show NUS opens the reconstruction output, and Show NUS XY/XZ/YZ open the `nusproj/proj*.dat` files.

### 0.2 NUS resampling mode (`-resample`, uniform data)

- At start-up nmrDraw runs `resampleNMR.com`, which calls `nusCompress.tcl -mode pipe -nocompress`. That writes a schedule `nuslist_us` (here all 256 complex Y increments, `0` to `255`), a resampled FID `nus.fid`, a mask `mask.fid` and `resample.log`.
- The title bar reads "NUS Resampling Mode". The output defaults to `ist_us.ft2`. The panel looks like NUS mode (2D: X and Y sections, Special with NUS Reconstruction + Extrapolate). It adds a **NUS Resampling** section with NUS Schedule `nuslist_us`, FID Name `test.fid`, Resampled FID `nus.fid` and NUS Mask `mask.fid`, each with a file chooser.
- Purpose: edit the schedule to subsample good uniform data and compare the reconstruction with the full data.

- **Probed again 2026-12-19** ([`P1_CLOSEOUT.md`](P1_CLOSEOUT.md) §5.2): both scripts start with `resampleNMR.com`; **the FT script processes `nus.fid`**, not the full data; start-up also writes `profY.dat`; `ist_nonuszf_us.ft2` is confirmed.
- **Made so in spex (`P1-32`, 2026-12-19):**
  - Both scripts start with `resampleNMR.com -in test.fid -sample nuslist_us -out nus.fid -mask mask.fid`. spex's `nmr_ft.com` processes `nus.fid` into `test.ft2`, and its `nmr_nus.com` reconstructs it into `ist_us.ft2` (`ist_nonuszf_us.ft2` with Extrapolate off). Both equal nmrDraw's (fixtures `fixtures/nmrdraw-probes-2026-12-19/rs-ist*`, test `crates/spex-runner/tests/nmrdraw_probes.rs`). The 2D NUS script has no projection line.
  - The runner allows `resampleNMR.com`, with the `nusCompress.tcl` stand-in. A tripwire trace found that it calls `flagLoc`, `getArgD`, `getParm`, `nmrPrintf`, `string` and `nusCompress.tcl`, plus `fakeNUS.com`, `IMATH` and `MATH` when there is no schedule. It never reaches `nmrWish`.
  - nmrDraw has no full-data spectrum in this mode. spex runs its own full-data FT of `test.fid` with the same settings on Execute FT, writing `full_test.ft2` (`full_ft/…` in 3D). Compare puts the reconstruction beside either that or the FT script's `test.ft2`.
  - Start-up writes `resample.log` (`resampleNMR.com`'s stderr: four `resampleNMR.` lines, then `nusCompress.tcl`'s report) and `profY.dat`. Both are byte-equal to nmrDraw's for the default schedule.
    - `profY.dat` comes from `nusExpand.tcl`'s `saveProf`. Its header is what `bruk2pipe` builds from the indirect axes' `-xN -xT -xSW -xOBS -xCAR -xLAB` (all Real/Time), with `FDMIN`, `FDMAX` and `FDSCALEFLAG` set to 1. It holds one point per complex increment: 1.0 where sampled, else 0.0.
    - Checked on a subsampled schedule against `bruk2pipe` (header) and `nmrPipe -fn TP` of the mask (data).
    - 3D data writes `profYZ.dat` (a 2D profile). 4D writes none (deferred with 4D NUS).
  - In NUS mode, `procParm.txt`'s `EXTRAP_VAL` is the Extrapolate checkbox (`1`/`0`). spex's file equals nmrDraw's (`nus-ist/`, `nus-rist-noext/`) apart from `VERSION`.

### 0.3 NUS-style extrapolation of uniform data (normal mode)

From `P1-23` (§6b of `NMRDRAW_BEHAVIOR.md`): the normal panel's Special ▸ NUS-Style Extrapolation menu has the entries `0 None, 1 IST, 2 RIST, 3 SMILE, 4 HMSIST, 5 NESTA, 6 MAXENT`. They pass `-nusZF -ist`, `-ist -retain`, `-smile`, `-hmsIST`, `-nesta` and `-maxent` to `basicFT2/3.com`, and the output becomes `ist.ft2`, `rist.ft2`, `smile.ft2`, `hms_ist.ft2`, `nesta.ft2` or `maxent.ft2`. `basicFT3.com -help` adds `-yNUSZF/-zNUSZF zf=N` (default `zf=1`): how much to extend each indirect axis. LP is not used with `-nusZF`. `procParm.txt` stores this as `EXTRAP_VAL`, with `NUS_FLAG`, `NUS_RECON_VAL` and `nusScriptName` for NUS mode.

## 1. Gaps

| # | nmrDraw | spex today | Ticket |
| --- | --- | --- | --- |
| N1 | Sampling mask beside the expanded FID (`mask/test%03d.fid`, `nusExpand.tcl -mask -noexpand`) | Bruker `ser` is expanded natively (`spex-conv::nus`, byte-identical to `nusExpand.tcl`), but no mask is written | `P1-27` |
| N2 | Resampling uniform data (`nusCompress.tcl -nocompress`: `nus.fid`, `mask.fid`, schedule) | None | `P1-27` |
| N3 | The reconstruction scripts (`ist2D/3D.com`, `smile2D/3D.com`, and the others when installed) run as jobs | Not allowed by the runner | `P1-28` |
| N4 | `nmr_nus.com` and `-nusZF` in `basicFT2/3.com` scripts, written and read back | `-nusZF` is not modelled; the panel shows NUS fields disabled | `P1-28` |
| N5 | The NUS-mode panel, its Settings fields, Show Mask/NUS buttons, and `nusproj` projections | None | `P1-29` |
| N6 | The resampling-mode panel | None | `P1-30` |

## 2. The `nmrWish` scripts on these paths, and their stand-ins

`nmrWish` stays a tripwire (`AGENTS.md` rule 1). First drafted from the scripts' text, then **confirmed by tripwire runs (`P1-28`, 2026-12-18)**: `strace -f -e execve` on every path (IST, RIST and SMILE; 2D and 3D; Extrapolate on and off; and `basicFT2.com -nusZF -ist`/`-smile`), with `nmrWish`, `nmrDraw` and `nmrProgress.tcl` as tripwires and the stand-ins below. All 11 runs exited 0 with no tripwire.

| Called by | `nmrWish` script | Stand-in |
| --- | --- | --- |
| `ist3D.com`, every iteration (`-mult` by the mask, `-add` to the running sum). `ist2D.com` uses `addNMR` instead. | `addPipe.tcl` | `spex-nus` run as `addPipe.tcl`: `-in1`'s header bytes unchanged, then `in1 op in2` element by element in `f32` (`-add -sub -mult -div`). Not `addNMR`, which clears `FDSCALEFLAG` and so is not byte-equal. |
| `ist2D.com` and `ist3D.com` with the default `-istMaxRes Auto`, through `specStat.com -stat istMaxRes` (also basicFT's IST extrapolation, which calls `specStat.com` itself) | `readROI -vec vEstNoise` (and `vMaxAbs`) | `spex-nus` run as `readROI`. It takes only `-in -ndim -real -silent -noverb -verb -brief`, `-vec vEstNoise\|vMaxAbs` and full-axis ranges (`-x X_AXIS 0% 100%` …) on one real file, and refuses anything else (P1-31 added the plane extraction scripts' `-complex` region reads, `P1_PROC_PARITY.md` §5.7). It computes nmrWish's `vEstNoise` (`getNoise64`: running-mean centring with its edge quirk, drop \|x\| ≤ 1e-16, sort by \|x\|, the value at `trunc(m·0.33f)` divided by 0.42), and prints Tcl 8.4's `%.12g`. With it, `ist3D.com` estimates the same `istMaxRes` (1.0545 on the HNCA cut). |
| `ist2D.com`, `ist3D.com` (`-progress`), `maxent3D.com` | `nmrProgress.tcl` (a progress window) | Off: spex passes `-noprogress`; calling it trips the job. spex shows progress from the job log (`istProgress` job events). |
| `ist2D/3D.com` text, `nusCompress.tcl`, `fid.com` of NUS data | `nusExpand.tcl` | Native (`spex-conv::nus`, `P1-27`): `spex-nus` run as `nusExpand.tcl`. Not reached by any reconstruction path traced. |
| `resampleNMR.com` | `nusCompress.tcl` | Native (`P1-27`): `spex-nus` run as `nusCompress.tcl` (`-mode pipe -nocompress`). Not reached by a reconstruction. |
| `smile2D/3D.com` → `basicFT2/3.com -smile` (the header comment); `basicFT2/3.com -nusZF -ist` (the IST call, with `-nocomment`) | `prettyPrintCmnd.tcl` | Comment mode has its `P1-20` stand-in. `-nocomment` still trips: spex writes the IST extrapolation script itself (`proc_script::emit`) rather than running `basicFT -ist`. |
| `nmr_nus.com` and `nmr_ft.com` | `proj3D.tcl` | Not run: spex writes the projections natively (`P1-24`), into `nusproj/` for the NUS script. |
| `maxent3D.com` | `prettyPrintCmnd.tcl`, `getStat.tcl`, `getThreadCount.tcl`, `showMaxentProgress.tcl` | Only matters if RNMRTK is ever installed; left as tripwires until then. |

The other helpers seen in the traces are csh scripts or 64-bit binaries, all allowed:
- `ist3D.com`: `nusZF.com` (Extrapolate on), `specStat.com`, `showhdr`, `addNMR` (RIST), `xyz2pipe`, `pipe2xyz`, `nmrPipe`, `getParm`, `nmrPrintf`, `string`, `M`, and NMRPipe's csh helpers (`EMATH`, `MATH`, `IMATH`, `expandArg`, `expandArg0`, `flagLoc`, `getArgD`, `getListArgD`, `getLogArgD`).
- `ist2D.com`: the same plus `series.com` and `sethdr`; `addNMR` in place of `addPipe.tcl`.
- `smile2D/3D.com`: `basicFT2/3.com`, `cmndExists.com`, `getZFSize.com`, `getArgDNF`, `stripArgs`, `nusPipe`, and the generated `nmr.com`.
- System tools: `chmod csh cut fgrep grep ls mkdir mv rm sed tr wc`.

The scripts write fixed-name temporary files in their working folder (`ist_*.ft1`, `istmult/`, `istres/`, `ist.stop`; SMILE's `nmr.com`, `smile.log`, `tmp/`, `ft1/`, `ft2/`), so spex runs them in the job folder's `work/`, with their paths made absolute.

## 3. Tickets

### `P1-27`: NUS mask and resampling, native (`spex-conv`, `spex-core`, service)

- **Mask:** write the sampling mask as `nusExpand.tcl -mask -noexpand -mode pipe -sampleCount N [-avg] -off 0` does: the same plane series as the expanded FID, 1 where a (Y, Z) increment was sampled and 0 elsewhere, in the same layout. The Bruker NUS conversion writes `fid/test%03d.fid` and `mask/test%03d.fid` (2D: `test.fid` and `mask.fid`). Parity: byte-identical to the demo's `mask/`, made by its `fid.com` (`nusExpand.tcl`) by hand on 2026-12-18 and kept in `~/spex-try/nus-ref/hnca/` (README there). Commit small cuts plus the script that cuts them.
- **Resample:** `nusCompress.tcl -mode pipe -nocompress -in … -sample … -out … -mask …`. For uniform pipe-format data and a schedule, write the resampled FID (unsampled increments zeroed) and the mask. Also write the default schedule nmrDraw writes for `-resample` (every increment, `nuslist_us`). Parity: byte-identical to nmrDraw's `-resample` output on the HSQC (`nus.fid`, `mask.fid`, `nuslist_us`, kept in `~/spex-try/nus-ref/hsqc-resample/`).
- **Schedules:** read `nuslist` in Bruker form (one row per sample, 0-based increments per indirect axis) and the forms NMRPipe reads (`getNUSInfo.tcl`). Varian NUS (`sampling.sch`) if `spex-conv` reads Varian; otherwise list it as a follow-up.
- **Stand-ins:** small executables (a `spex-nus` binary in `spex-runner` or `spex-conv`) with `nusExpand.tcl` and `nusCompress.tcl`'s argument lists, for the NMRPipe scripts that call them (`P1-28` wires them in).
- **Gate:** §4 gates of `AGENTS.md`, the parity tests above, and the WASM check if `spex-core` changes.
- **Done (2026-12-18):** `spex_conv::nus` (`schedule`, `pipe`, `expand`, `cli`), the `spex-nus` binary (`crates/spex-conv/src/bin/spex-nus.rs`), `spex_service::conversion::write_nus_mask` (`POST /conversion/nus-mask`, `spex_write_nus_mask`, `writeNusMask`; the conversion run writes the mask after `fid.com` succeeds) and `spex_service::nus::resample` (no transport yet; `P1-30`). `spex-core` is unchanged.
  - Parity (`crates/spex-conv/tests/nus_reference.rs`, cuts made by `tests/data/nus/make_cuts.py`): the HNCA mask (file and `xyz2pipe` stdin input) and the HSQC `nus.fid`, `mask.fid` and `nuslist_us` are byte-identical to the references; with `SPEX_NUS_REF` the full-size files too. With `SPEX_NUS_DEMO` and `SPEX_NMRPIPE=1`, `spex-nus nusExpand.tcl -mode bruker` on the demo `ser`, then the demo's `bruk2pipe | pipe2xyz`, gives `fid/` byte-identical to `nusExpand.tcl`'s; a subsampled resample equals `addNMR -mult` bit for bit.
  - Learned from the scripts and the references: the mask header is the FID's with `FDDIMCOUNT`, the Y/Z/A sizes, `NDAPOD`, quadrature flags, `NDCENTER` and `NDORIG` rewritten (`updateOrig`: `obs*car - sw*(T - (1 + T/2))/T` in double from the header's floats, which moves `NDORIG` by one float step), plus `FDPIPEFLAG`/`FDCUBEFLAG`/`FDFILECOUNT` per output file; `FDMIN`/`FDMAX` are kept. In `-mask` mode `nusExpand.tcl` reads only the header, so the `xyz2pipe` stream header (which differs from a plane's only in `FDPIPEFLAG` and `FDFILECOUNT`) gives the same mask. `nusCompress.tcl -nocompress` is the mask plus `addNMR -mult`: an `f32` product (negative values times 0 give `-0.0`), with `-in1`'s header and `FDSCALEFLAG` set to 0. `fakeNUS.com -nus 1.0` (`nuslist_us`, `" %4d"` per increment from `NDAPOD`) calls no `nmrWish` script.
  - `spex-nus` refuses, with exit status 1, what it does not implement: `nusExpand.tcl -mode varian`, data expansion in `-mode pipe`, `-prof`/`-rpd`, and `nusCompress.tcl` without `-nocompress`.

### `P1-28`: reconstruction scripts in the runner and the script model (`spex-runner`, service, protocol)

- **Runner:** add the reconstruction scripts (`ist2D.com`, `ist3D.com`, `smile2D.com`, `smile3D.com`, plus `hmsIST2D/3D.com`, `nesta2D/3D.com`, `maxent3D.com`, allowed only when their external program is found) to the scripts resolved under `$NMRBASE/com`. Use the `P1-20` per-job folder, with the §2 stand-ins linked in, `-noprogress` forced, and `nmrWish`/`nmrDraw` as tripwires. Trace every path with a tripwire first (IST, RIST, SMILE; 2D and 3D; Extrapolate on and off) and record the result in §2. `AGENTS.md` rule 1 is extended to name the new scripts, helpers and stand-ins. The scripts' temporary files (`ist_inv.ft1`, `ist_tmp*`, …) go in the job folder, and outputs follow invariant 4.
- **Script model:** `proc_script.rs` models `-nusZF` with `-yNUSZF/-zNUSZF` and the method flags for `basicFT2/3.com` (§0.3), plus a separate `nmr_nus.com` (`NusScript`: method, mask, schedule, output, Extrapolate on/off, the axis flags) that `emit` writes and `parse` reads back. `emit` must match the scripts in §0.1 apart from comments. Reference scripts: make them with `ist3D.com/smile3D.com … -noexec` if those take it, otherwise save nmrDraw's own `nmr_nus.com` for each menu entry (as recorded in §0.1) as fixtures. `procParm.txt` gains `NUS_FLAG`, `NUS_RECON_VAL`, `nusScriptName` and `EXTRAP_VAL` with nmrDraw's indices.
- **API:** the NUS script on the processing parameters, and job events for IST progress (iteration count from the log).
- **Gate:** §4 gates. `SPEX_NMRPIPE=1` jobs: IST on a cut of the demo HNCA (a few planes, few iterations), and SMILE on the same. Both finish without reaching a tripwire, and the output opens. Each also matches a reference made by running NMRPipe's own script once by hand (approved: one hand run under `nmrWish`, §5.1).

- **Done (2026-12-18):**
  - **Runner** (`spex-runner`):
    - `env::RECON_SCRIPTS` lists the scripts. hmsIST, NESTA and MaxEnt are refused with "needs X, which is not installed" unless their program (`hmsIST`, `nestanmr`, `msa2d`/`rnmrtk`) is found.
    - `ComRunner` links the `spex-nus` stand-ins (`addPipe.tcl`, `readROI`, `nusExpand.tcl`, `nusCompress.tcl`) into the job's `bin/`. It finds `spex-nus` beside the running binary or at `$SPEX_NUS_BIN`. A failed stand-in fails the job through `$SPEX_FAIL_LOG`.
    - The scripts run in `work/` through an in-work shim, with `-noprogress`, absolute `-in`/`-mask`/`-sample`/`-out`, and the defaults they would find themselves (`-mask mask/test%03d.fid`, `-sample nuslist`, …) added.
    - `-istName` alone is taken as `-out`, so basicFT's IST extrapolation stages its output.
    - The desktop bundle must ship `spex-nus` next to the `spex` binary (a Tauri `externalBin`, still to add when packaging).
  - **Script model:**
    - `nus_script::NusScript` is `nmr_nus.com`. It is written as `cmnd2com.com`/`prettyPrintCmnd` format it, and byte-identical to the demo's `nmr_nus.com` apart from the `proj3D.tcl` line.
    - `nus_script::Extrapolation` is `ProcParams::extrap`. `emit`/`parse` handle basicFT's IST and RIST form in 2D and 3D, checked against nmrDraw's `extrap1`/`extrap2` and the `basicFT -list` listings in `tests/data/nus/basicft_list/`. spex keeps the estimate (`ist_estimate.ft2`, `ft3/test%05d.ft3`).
    - SMILE/hmsIST/NESTA/MaxEnt extrapolation are noted and left as plain FT. SMILE's form needs the indirect `NDAPOD` for `-xT`; that is a follow-up.
    - `proc_parm::basicft_args` is nmrDraw's `appendAxisProcParams`: it gives every probe's `.args` exactly. `NusParm` holds `NUS_FLAG`, `NUS_RECON_VAL` (0 IST … 5 MaxEnt, from the binary's menu order) and `nusScriptName`. `EXTRAP_VAL` loads and saves.
  - **API:**
    - `ProcParams.extrap`.
    - `ProcessingDefaults.nus` (when a mask or `nuslist` is beside the FID).
    - `POST /processing/nus/script` (`spex_nus_script`; `nusScript` in `@spex/protocol`).
    - `ParsedProcScript.nus` (`parseNusScript`).
    - The `istProgress` job event.
  - **Parity** (`crates/spex-runner/tests/nus_recon.rs`, `SPEX_NMRPIPE=1`):
    - spex's job with the stand-ins gives `ist/` byte-identical to NMRPipe's own `ist3D.com` under `nmrWish` (the approved hand run, `~/spex-try/nus-ref/ist-ref/`). `smile3D.com` is byte-identical to its reference.
    - `ist2D.com` (IST, RIST, Extrapolate off) and the IST extrapolation script finish and open.
  - **Not observed:**
    - where nmrDraw writes `NUS_RECON_VAL` in the file, and its text;
    - whether NUS mode's X baseline flag is `-xBASEARG_FINAL`, which spex writes (the probe kept the default).

### `P1-29`: NUS mode in the processing panel (`spex-ui`)

- Opening an expanded NUS FID with a mask and schedule beside it (or choosing them in Settings) switches the panel to NUS mode (§0.1):
  - Edit/Execute FT and Edit/Execute NUS.
  - Show Mask, Show NUS, and Show NUS XY/XZ/YZ from `nusproj/` (written natively after Execute NUS succeeds, as `P1-24` does for `ftproj/`).
  - The NUS Reconstruction menu with Extrapolate; no LP section.
  - Settings with NUS Mask, NUS Schedule, Strip Options and NUS Script.
  - Disabled methods show "not installed".
- The normal panel's NUS-Style Extrapolation menu turns on (§0.3), with `-yNUSZF/-zNUSZF`, and the output renames as nmrDraw does.
- Conversion: the conversion workspace's NUS path writes the mask too (`P1-27`), and offers to open the panel in NUS mode.
- **Gate:** e2e: the demo HNCA cut opens in NUS mode; Update writes `nmr_nus.com` equal to §0.1's for IST and SMILE; Show Mask shows the mask. With `SPEX_NMRPIPE=1`: Execute NUS (IST, few iterations) finishes, and Show NUS and Show NUS XY open the results.

- **Done (2026-12-18):**
  - **SMILE extrapolation** (`spex-runner`): `proc_script` writes and reads basicFT2/3's `-nusZF -smile` form (the `nusPipe -fn SMILE` pass with `-xT`/`-yT` = `getZFSize.com`, i.e. the indirect `NDAPOD` × 2^`NUSZF`). It matches nmrDraw's `extrap3` and the `basicFT -list` listings, and with `SPEX_NMRPIPE=1` its output is byte-identical to basicFT's own (`nus_recon::smile_extrapolation_script_runs`, HSQC and HNCA cuts). `FidInfo.td` / `ProcExtrapolation.td` / `NusScriptPlan.extrapTd` carry the sizes. In 3D spex keeps `tmp/`, `ft1/` and the intermediate (no `rm`). hmsIST, NESTA and MaxEnt extrapolation stay shown but not written.
  - **Panel** (`spex-ui`, `nus-form.ts`, `ProcPanel.tsx`): NUS mode as above. Update writes both scripts (with one diff dialog for both when either was edited by hand); Execute NUS asks first, shows `istProgress` as "IST iteration N, threshold T%", and then writes `nusproj/proj{XY,XZ,YZ}.dat` natively; Settings' NUS Mask / NUS Schedule enter or leave NUS mode; the normal panel's NUS-Style Extrapolation menu with Y/Z NUS zero fill turns LP and Exchange Y/Z off and renames a default output (`ist.ft2`, `smile/test%03d.ft3`, …).
  - **Conversion:** "Open in NUS mode" after a conversion that wrote a mask opens the result with the processing panel shown.
  - **Gate:** `e2e/nmrdraw-nus.spec.ts` (a 128-plane HNCA cut built from the repo fixture; the `SPEX_NMRPIPE=1` run uses `~/spex-try/nus-ref/ist-ref/hnca_cut` with `-istIter 5` added to `nmr_nus.com`).
  - **Left over:** Settings has no file choosers; Strip Options is kept for the Strips button (Phase 2). Closed in `P1-30` (2026-12-19): Save Parameters in NUS mode writes `NUS_FLAG 1`, `NUS_RECON_VAL` and `nusScriptName` (`ProcParmWriteRequest.nus`; the normal panel writes `NUS_FLAG 0` over a file that had it); Edit NUS shows `nmr_nus.com` in the Script tab through the store's new `editPath`, so phasing and Trial keep the FT script (`comPath`); 3D SMILE extrapolation's `tmp/` and `ft1/` go in a per-job scratch folder (`.spex-scratch-*`, removed when the job ends), and only the intermediate stays beside the data.

### `P1-30`: resampling mode (`spex-ui`, service)

- §0.2: a "NUS Resampling" mode for uniform data. Resample (native, `P1-27`) with an editable schedule, the NUS Resampling section's four fields, and reconstruction as in NUS mode. Output `ist_us.ft2`.
- **Gate:** e2e on the HSQC: resample with every second increment, then reconstruct with IST (`SPEX_NMRPIPE=1`). The output opens next to the full-data spectrum.
- **Done (2026-12-19):**
  - **Transport:** `spex_service::nus::resample` takes `dir` and an optional `pattern` (`NusPattern`: `all`, `every {step, offset}`, `random {count, seed}` with row 0 always kept and a splitmix64 shuffle, or `text`), and returns the schedule's text and the increment count. Paths must stay inside `dir`. `POST /processing/nus/resample`, Tauri `spex_resample_nus`, provider `resampleNus`. `ProcessingDefaults.resample` is set when `nuslist_us` is beside uniform 2D/3D data that is not itself the resampled FID: that data opens in resampling mode, not NUS mode, though a resample left `mask.fid` there.
  - **Panel** (`nus-form.ts`, `ProcPanel.tsx`): Special ▸ NUS Resampling (or a `nuslist_us` beside the FID) enters "NUS Resampling Mode". As `resampleNMR.com` at start-up, it writes `nuslist_us` (every increment) when missing, then `nus.fid` and `mask.fid`. The panel is then NUS mode's, with `nus.fid` as the NUS script's `-in` and the outputs named `…_us` (`ist_us.ft2`, `ist_nonuszf_us.ft2`, `smile_us/…`). The NUS Resampling section has nmrDraw's four files (NUS Schedule, FID Name, Resampled FID, NUS Mask) and spex's schedule editor: every increment, every n-th (from a first increment), random with a seed, or the text itself. A pattern change resamples at once, typed numbers after 400 ms, and the text on Resample. The FT script keeps processing the full data. Show Resampled opens `nus.fid`.
  - **Compare:** opens the reconstruction in the view and the full-data FT (the FT script's output) in a pane beside it (`ComparePane`, `compare-view.ts`: its own WebGL2 context, read-only). Follow view maps the main camera's view through ppm onto it, outside React.
  - **Parity:** the default resample through the service equals nmrDraw's `hsqc-resample` byte for byte: `nus::full_size` with `SPEX_NUS_REF`, and the e2e, which compares the files the panel wrote with the full reference when it is on disk (the repo cut otherwise).
  - **Gate:** `e2e/nmrdraw-nus-resample.spec.ts`. With `SPEX_NMRPIPE=1`: every second increment, Execute FT, Execute NUS (`ist2D.com`, `-istIter 5`), then Compare shows `ist_us.ft2` with `test.ft2` beside it.
  - **Not observed or not done:** nmrDraw also writes `resample.log`; spex does since `P1-32`. Which file nmrDraw's FT script processes in this mode was not checked; spex processes the full data, which is what Compare needs. Whether nmrDraw names Extrapolate-off output `ist_nonuszf_us.ft2` is spex's guess. Settings' NUS Mask and NUS Schedule edit the section's files in this mode.

## 4. Order

`P1-27` first: `P1-28`'s stand-ins call it. Then `P1-28`, then `P1-29` and `P1-30` one after the other, since both edit the processing panel.

## 5. Open questions and hand checks

The items still open here and in the tickets' Not-done notes are planned or deferred in [`P1_CLOSEOUT.md`](P1_CLOSEOUT.md) (2026-12-19).

1. **Reference runs under `nmrWish`:** to prove the stand-ins (`addPipe.tcl` → `addNMR`, the native `nusCompress`), NMRPipe's own `ist3D.com`/`resampleNMR.com` must run once as NMRPipe ships them, which runs `nmrWish`. That is a hand run, like the nmrDraw probes, never from spex. **Approved 2026-12-18:** `P1-28` may run NMRPipe's own `ist3D.com` once by hand under `nmrWish` to make the reference output (and keep it beside the other references in `~/spex-try/nus-ref/`).
2. **Varian NUS** (`sampling.sch`): `spex-conv` reads Varian, and `P1-27` reads `sampling.sch` (and every schedule `findNUSInput` lists) as `nusExpand.tcl` does. Expanding Varian NUS data (`nusExpand.tcl -mode varian`, `vj2pipe.tcl`'s path) is a follow-up: no reference data here.
3. **4D NUS** (`ist4D.com`, `hmsIST4D.com`, `nesta4D.com`): not covered by these tickets.
