# Phase 1 Follow-ups (`P1-09`–`P1-12`)

Wave B (`P1-07b`, `P1-07c`) is merged on `main` and every gate passes. Its sessions found problems outside their tickets. This spec turns them into tickets. Read `AGENTS.md`, `docs/architecture/SYSTEM_ARCHITECTURE.md`, `docs/reference/NMRPIPE_FORMAT_SPEC.md` and `P1_COMPLETION.md` §2 (standing rules and gates) first. Those gates apply to every ticket here.

---

## 1. Findings

### F1. `FDSPECNUM` does not always count stored vectors

Reproduced with NMRPipe 12.6 on `fixtures/golden/2d_hypercomplex.fid` (64 complex × 16 complex points, States):

| File | X | Y | `FDSPECNUM` | Y vectors on disk |
| :--- | :--- | :--- | ---: | ---: |
| the FID | complex | complex | 32 | 32 |
| `FT -auto` | complex | complex | 32 | 32 |
| `FT -auto -di` | **real** | complex | **16** | 32 |
| `EXT -y1 3 -yn 3` of the line above | **real** | complex | **1** | 2 |

When X is real and Y is complex, NMRPipe writes **complex Y points** to `FDSPECNUM`, not stored vectors. `spex-core` treats it as stored vectors in every case (`FdataHeader::stored_size`, then `AxisLayout` halves it). As a result:

- a real-X/complex-Y plane (the normal state after `FT -di` in the direct dimension) is rejected, because the file holds twice the data the header implies;
- a single row cut out with `EXT` has `FDSPECNUM = 1`, which the reader rejects as "an odd vector count".

`NMRPIPE_FORMAT_SPEC.md` (§2, `FDSPECNUM` row and the per-dimension note) states the wrong rule; `P1-00` wrote that note from the complex-X cases only. It is unknown whether `FDF3SIZE`/`FDF4SIZE` follow the same rule when X is real and Z/A is complex.

**Resolved by `P1-09`:** the reader and the format spec follow NMRPipe's rule. `FDF3SIZE`/`FDF4SIZE` always count stored planes.

### F2. `dataRange` reports bruk2pipe's "unset" values

`bruk2pipe` output has `FDSCALEFLAG` set, but `FDMIN = 1e17` and `FDMAX = -1e17`. `FdataHeader::data_range()` trusts the flag, so a freshly converted FID reports `dataRange: {min: 1e17, max: -1e17}`.

**Resolved by `P1-09`:** `dataRange` is `null` for the sentinel values.

### F3. The trial job processes the whole plane

`P1-07b`'s trial `Proc` menu cannot cut out one row: `EXT` gives a file F1 makes unreadable, and `sethdr` is not an allowed tool. So when Y is complex it runs the chain on every row and appends `TP | PS -p0 0.0 -p1 0.0 -di | TP` (`REAL_Y_TAIL` in `packages/spex-ui/src/workspaces/nmrdraw/com-script.ts`), then reads one row. It works, but it costs time proportional to the plane, and the extra stages show up in the job's script.

**Resolved by `P1-10`:** the trial job now cuts the row with `EXT` (`-y1 2k-1 -yn 2k` on complex-X/complex-Y input, `-y1 k -yn k` otherwise) and `REAL_Y_TAIL` is gone.

### F4. D5: Bruker 3D `FnMODE=6` mismatch is unverified

`spex-conv` maps `FnMODE=6` to `Echo-AntiEcho`. That matches `conv.tcl` for the 2D references in `crates/spex-conv/tests/data/bruker_2d*_ref`. An earlier session reported a mismatch for 3D. Nothing in the repository records the details, and there is no 3D Bruker fixture to reproduce it with.

**Resolved: there is no mismatch.** On a real TopSpin 2.1 HNCO (`drb2d1`, `FnMODE=6` in 15N) spex writes the same `-yMODE Echo-AntiEcho` as NMRPipe's `bruker` GUI, and every other flag matches once F6 is fixed (`bruker_drb2d1_hnco` in `conv_reference.rs`).

### F6. Carriers and scaling followed `conv.tcl -topspin -noscale`, not its default

`spex-conv` took every carrier from `O1/BF1` and wrote no intensity scaling. NMRPipe's `bruker` GUI, in its default mode, references the 1H carrier to water at the sample temperature (`5.011718 - 0.009552·(TE - 273)` ppm), derives the indirect carriers from it by frequency ratio, and appends `| nmrPipe -fn MULT -c 1000·2^NC/NS`. On the `drb2d1` protein data the 13C carriers differed by 2.667 ppm, the usual TMS/DSS offset.

**Resolved by `P1-12`.**

### F7. NUS data was converted unexpanded

`conv.tcl` expands Bruker NUS data with `nusExpand.tcl`, an `nmrWish` script spex never runs, so spex converted the sampled `ser` with wrong sizes (`-yN 3696 -zN 1` for a 924-sample 3D).

**Resolved by `P1-12`:** spex expands the data natively.

### F5. e2e NMRPipe runs fail confusingly without `SPEX_NMRBASE`

The NMRPipe-only Playwright tests are gated on `SPEX_NMRPIPE=1` alone. If `SPEX_NMRBASE` is not set, the servers start without NMRPipe and the tests fail inside the run step, not with a clear message.

---

## 2. Tickets

### `P1-09`: Reader layout from NMRPipe's real sizing rule (F1, F2)

* **Targets:** `crates/spex-core` (`fdata.rs`, `reader.rs`, `storage.rs` only if multi-file sizing changes, tests and test data), `docs/reference/NMRPIPE_FORMAT_SPEC.md`.
* **Deliverables:**
  1. **Pin the rule with NMRPipe output.** Extend `crates/spex-core/tests/data/nmrpipe/generate.csh` to write small files for every case below, and commit them (each is a few KB):
     - 2D: X complex/real × Y complex/real, untransposed and after `TP`;
     - `EXT` single rows and row ranges from the real-X/complex-Y plane;
     - 3D single-file stream and `%03d` set with X real and Z complex, plus Y real or complex;
     - one 4D stream with X real.

     For each file, record the header sizes and the data byte count. Write the rule down only once every case is explained.
  2. **Fix the layout.** Derive each axis's stored vector count from the rule. As a guard, also check the data byte count of single files: if neither reading fits, return a `CoreError` that names both candidate layouts. Multi-file sets check each file against the same rule.
  3. **`data_range()`** returns `None` when `FDMIN > FDMAX` or either value is non-finite or has magnitude ≥ 1e16 (the bruk2pipe sentinel). Add a unit test with bruk2pipe's values.
  4. **Format spec:** correct the `FDSPECNUM`/`FDF3SIZE`/`FDF4SIZE` rows and the §2 note, and add the rule to §4. Add a line on bruk2pipe's `FDMIN`/`FDMAX` sentinel.
* **Gate:** all `P1_COMPLETION.md` §2 gates. In addition:
  - every new file reads with the right shape;
  - one row taken through `SpectrumReader` from each real-X/complex-Y file equals the same row read with the plain layout arithmetic (real row `2k`, imaginary row `2k+1`);
  - the existing NMRPipe parity tests still pass.

### `P1-10`: Single-row trial jobs (F3)

* **Depends on:** `P1-09` merged.
* **Targets:** `packages/spex-ui/src/workspaces/nmrdraw/` (`com-script.ts`, trial panel), `crates/spex-runner` (trial chain) if the chain is built there, plus e2e specs.
* **Deliverables:**
  - The trial chain cuts the chosen row with `EXT -y1 k -yn k` before the trial stages, and drops `REAL_Y_TAIL`.
  - The result reader opens the one-row output directly. With `P1-09`, `FDSPECNUM = 1` with complex Y is valid.
  - Delete `REAL_Y_TAIL` and the comment explaining the workaround.
* **Gate:** §2 gates. The NMRPipe trial e2e test produces the same overlay trace as before (compare against the current output, saved before the change, within 1e-5), and the job script contains no `TP` stages.

### `P1-11`: Bruker 3D `FnMODE=6` (F4)

**Done with `P1-12`:** the `drb2d1` HNCO is the 3D reference (`bruker_drb2d1_hnco`), and its NMRPipe-gated conversion reads back with the expected sizes. The original plan follows.

* **Blocked on a human step:** a real 3D Bruker dataset with `FnMODE=6` in an indirect dimension (an HNCO or HSQC-NOESY-HSQC is fine; truncate the `ser` to a few planes), plus the `fid.com` that NMRPipe's `bruker` / `conv.tcl` GUI writes for it. That GUI needs `nmrWish`, so generate the script once, on a machine where NMRPipe's own GUI runs, outside spex. spex itself never calls it (invariant 1).
* **Checked and not suitable:** the NMRPipe demo sets `gb3` (2D, `FnMODE=5`) and `cbcaconh` (3D, XWIN-NMR, no `FnMODE`, parameter files describe a pseudo-2D). Both are now conversion fixtures (`bruker_2d_gb3`, `bruker_3d_cbcaconh`), but neither covers `FnMODE=6` in 3D.
* **Targets:** `crates/spex-conv` (Bruker parser and emitter), `crates/spex-conv/tests/data/bruker_3d_ref/`.
* **Deliverables:**
  - Add the dataset as `bruker_3d_ref` with the reference script, in the same form as the 2D references.
  - Find where spex's emitted script differs. Decide which is correct by converting both with `bruk2pipe` (`SPEX_NMRPIPE=1`), processing with a standard 3D script, and checking that the peaks land at the same ppm in every dimension.
  - Fix the emitter, or document why `conv.tcl` is wrong, in the test and in `P1_COMPLETION.md` §6.
* **Gate:** §2 gates. `conv_reference.rs` matches the 3D reference (or the documented exception), and the `SPEX_NMRPIPE=1` conversion of the fixture reads in spex with the expected sizes.

### `P1-12`: `conv.tcl` default carriers, scaling and native NUS expansion (F6, F7)

**Done.**

* **Carriers:** in the default mode the direct 1H carrier is the water shift at `TE` (273 K when absent), and each indirect carrier is `(1e6·SFO − (SFOx·1e6 − SFOx·CARx)·Ξ/Ξx) / SFO`. Indirect dimensions with `FnMODE = 0` keep `O1/BF1`. `ConvOptions { topspin: true, .. }` restores `O1/BF1` everywhere.
* **Scaling:** `ConversionSpec.scale` is `1000·2^NC/NS` (written `%.5e`), or none when it is 1 or `ConvOptions.scale` is off. A 3D script then writes through `pipe2xyz -x`, and a 4D script always does, as `conv.tcl` does.
* **NUS:** `spex_conv::nus::expand_bruker` writes `ser_full` (staged, then renamed): zeros where not sampled, repeated increments averaged. Sizes come from `NusTD`, or from the schedule when `NusTD` is missing. The script reads `./ser_full`, and the UI's "Write and run" calls the new `expandNus` (`POST /conversion/expand-nus`, Tauri `spex_expand_nus`) before running it. On the real 3D NUS data the output equals `nusExpand.tcl`'s byte for byte. spex does not write `nusExpand.tcl`'s `mask/` planes, which only `nmrDraw` uses.
* **References:** the `drb2d1` HSQC, HNCO, HNCACB, HN(CO)CACB and HN(CA)CO scripts, and the gb3 demo script, match the GUI's output exactly apart from its trailing `nmrDraw` comment and `sleep`. The NUS HN(CO)CACB script matches apart from the two `nusExpand.tcl` steps.

### Pseudo-3D series and loop order of Bruker 3D data (2026-12-23)

**Done.** spex converted a CEST series as an ordinary 3D, with Y and Z the wrong way round. NMRPipe's `bruker` takes the loop order from the pulse program; spex read only the `acqu*s` files. The rules below are `nih.tcl`'s and `conv.tcl`'s. They were compared with the scripts `bruker -AUTO` (NMRPipe 12.6) writes for about 50 parameter sets, and are kept in `conv_reference.rs`.

* **Loop order:** `aqseq` in `pulseprogram` (or `pulseprogram.precomp`). With `312` the `acqu3s` loop is the inner one and goes on Y, for every kind of 3D. The sizes (`TD`) move with the rest of the row. XWIN-NMR data and any other `aqseq` stay as they are. When the pulse program is missing or has no `aqseq`, `AQSEQ 1` in `acqus` means `312`. `321` with a series in `acqu2s` puts the series on Z.
* **Series:** `FnMODE` 1 (QF) and 7 (QF, no frequency) are `Real`, with `T = N`. One such dimension in a 3D makes it a pseudo-3D. Its axis gets `SW = N`, `OBS 1`, `CAR 0` and the label `Tau` (`ID` for two planes); a pulse program with `cest` in its name keeps the nucleus' values. In 2D data the script says `-aq2D Magnitude`.
* **Tau values:** the list `VDLIST` names in `lists/vd`, the only file there, `vdlist`, `vclist` or `fq1list`; else the planes are numbered. Times with a unit are in ms.
* **Script:** `set tauList`; the `TP`, `ZTP`, `TP` exchange when the series is on Y; then each plane's tau and title go in its header and the planes are put in order of tau. NMRPipe does that last step with `sortPlanes.com`; spex writes it out with `nmrPrintf`, `sethdr` and `mv`. The runner points `nmrPrintf` at the staged planes.
* **NMRPipe's own `fid.com`:** runs too. `sortPlanes.com` is on the allowed list (the user's decision, 2026-12-23): everything it starts is a 64-bit program or a csh script (traced with `strace`), except `sortRList.tcl`, which runs under `nmrWish` and is replaced by a `spex-nus` stand-in that gives the same order. Its `-out` is staged, its working copies go in the job folder, and its first error fails the job: alone it leaves out a plane it cannot read and still ends with status 0. For both data sets below, every byte equals NMRPipe's own run.
* **Labels:** equal labels get an axis letter (`15Ny`, `15Nz`; `1Hx`, `1Hy` in 2D).
* **Interface:** the conversion form has "Pseudo-3D series" (none, inner loop, outer loop; the other loop swaps Y and Z) and an editable tau list. Processing defaults start in Pseudo-3D mode when a 3D FID has complex Y and real Z.
* **Checked:** `t1` of the NMRPipe demo (10 delays) and a real 66-plane CEST series give the planes NMRPipe's own scripts give. Only the header's data range (`FDMIN`, `FDMAX` and their flags) differs: spex's script leaves it unset.
* **Two rules of NMRPipe that recorded data contradict** (found on a TopSpin 2.1 T1 series that `bruker` and spex both misread; corrected in spex the same day):
  * *TopSpin 2 with `aqseq 312`:* `nih.tcl` exchanges everything but the sizes, as if TopSpin 2 listed them in loop order. For 11 delays of 200 rows `bruker` writes `-yN 200 -zN 200`, and spex wrote 200 planes of 11 rows. The pulse programs (`ST1CNT = td2/2` counts the outer loop), `NBL`, the delay list and the signal itself agree that `acqu3s`'s `TD` is the inner loop. Checked by folding the power of the recorded rows at both lengths: in all 22 TopSpin 2.1 data sets long enough to tell, 18 series and 4 ordinary 3Ds, the old sizes were wrong and the new ones are right.
  * *No `aqseq` in the pulse program:* `nih.tcl` then assumes `321`, though `acqus` says otherwise. In the data sets with `AQSEQ 1` that could be tested, `312` is right.
  * To convert such data with `bruker`, correct the sizes in its script: `-yN` and `-yT` (and `-ySW` for a series) are the number of delays, `-zN` the other `TD`, `-zT` half of it for complex data. With that, NMRPipe's script gives the same planes as spex's, bit for bit.
* **Different from NMRPipe on purpose:** without a pulse program NMRPipe writes `Complex` for QF data, spex `Real`. `FnMODE 7` in `acqu2s` counts as a series too. A tau list with a heading, or longer or shorter than the series, is trimmed or replaced by numbers with a note; NMRPipe's script then stops. `FnMODE 0` never counts as a series.
* **Not done:** NUS data with a series axis are converted unexpanded, as before.

### Small fix on `main` (F5)

`playwright.config.ts`: when `SPEX_NMRPIPE=1`, require `SPEX_NMRBASE`. Stop with a one-line message naming the variable, and pass it to the `spex-server` web server. Note it in `README.md` under Checks.

---

## 3. Sequencing

| Order | Work | Owns | Runs |
| :--- | :--- | :--- | :--- |
| 1 | F5 small fix | `playwright.config.ts`, `README.md` | here, on `main` |
| 2 | `P1-09` | `crates/spex-core`, format spec | its own session |
| 2 | `P1-11` | `crates/spex-conv` | its own session, once the human step is done |
| 3 | `P1-10` | `spex-ui/src/workspaces/nmrdraw/`, trial chain | after `P1-09` merges |
| 4 | `P1-12` (closes `P1-11`) | `crates/spex-conv`, conversion service, routes and UI run step | here, on `main` |

`P1-09` and `P1-11` touch different crates and can run in parallel. `P1-10` needs `P1-09`'s reader.

The two human steps of `P1-00`: the git remote and CI are there. The desktop window still has to be checked by hand (`MANUAL_TEST_PROCESSING.md` §12).
