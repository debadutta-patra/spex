# Interleaved experiments recorded as 2D Bruker data

**Built 2026-12-30**, with the proposals of §8 as written. §2 and §3 were measured before the design; §4 to §6 describe what was built, §7 how it was tested.

**Goal.** Some pulse programs record two or more experiments (NOE and NONOE, in-phase and anti-phase, a list of delays) in one 2D: only `acqu2s` exists. spex, like NMRPipe's `bruker`, takes them for one 2D and combines FIDs of different experiments, without a warning. The conversion page shall find such data and split them with NMRPipe's `COADD`. Data recorded as a 3D (`acqu3s`) already work and do not change.

Out of scope: NUS, 3D data with an extra interleave, Varian and JEOL, new programs on the allow-list, copies of NMRPipe files.

## 1. Words used here

- **K**: number of experiments. **Q**: rows of one t1 point of one experiment (2 with quadrature). **Row**: one FID of `ser`.
- **Order**, for experiments A and B with quadrature steps 1 and 2:

| Order | Rows | Innermost loop |
| :--- | :--- | :--- |
| inner | A1 B1 A2 B2, next t1 | experiments |
| middle | A1 A2 B1 B2, next t1 | quadrature |
| outer | all of A, then all of B | quadrature, then t1 |

## 2. NMRPipe checks

NMRPipe 12.6, 64-bit. Synthetic `ser`: 512 complex × 32 complex points, three peaks, B/A = 0.80, 0.50 and -0.30 (and a third experiment for K = 3), without noise. Each result was compared with a `ser` that holds only that experiment, converted by the ordinary 2D route.

### 2.1 Splitting

| Order | Stages after `bruk2pipe` | K = 2, 3; Echo-AntiEcho and Complex |
| :--- | :--- | :--- |
| inner | `-yMODE Complex`, all rows in `-yN`; `COADD -axis Y -cList 1 0 -time`; for Echo-AntiEcho then `MAC -macro $NMRTXT/bruk_ranceY.M -noRd -noWr` | same bytes |
| middle | `-yMODE` as recorded; `TP`; `COADD -axis X -cList 1 0 -time`; `TP` | same values |
| outer | described as a 3D (`-zN K -zMODE Real`); exchange Y and Z; `COADD -axis Y`; exchange back; `pipe2xyz -x`; `sethdr` as in §2.2 | same values |

- "Same values": some zeros are `-0.0` (0 times a negative number) with Echo-AntiEcho. Nothing else differs.
- **Inner also equals the 3D-series route** (`-yMODE Real -zMODE Echo-AntiEcho`, Y and Z exchanged), byte for byte. There is no constant phase or sign.
- **The middle order works as proposed.**
- Exchange of Y and Z: `TP -exch -noord -nohdr`, `ZTP -exch -noord`, `TP -exch -noord -nohdr`, as in the pseudo-3D scripts of today.
- `EXT -y1 a -yn b` cuts the outer order correctly too, but cannot add experiments, and leaves the time-domain size at K times its value. The exchange does both, so the design has one way for the outer order.
- **`COADD -axis Z` must not be used**: on the same stream it returned values around 1e11 for data of at most 5.4e5.
- Sum, difference and free coefficients (`1 1`, `1 -1`, `0.5 -2.5`) are exact in the inner and middle orders; for the outer order `1 1` and, for K = 3, `1 0.5 -2` were tested.
- Control: today's 2D route shows every peak several times, at wrong 15N shifts.

### 2.2 Header of a series

After `COADD`, the plane is a plain 2D. This makes it one of a series:

```csh
sethdr `nmrPrintf ./fid/test001.fid 1` -ndim 3 -zN 2 -zT 2 -zMODE Real -zSW 2 -zOBS 1 -zCAR 0 -zLAB ID -fileCount 2 -tau 1 -title 001-NONOE
```

- Compared with the planes of the 3D-series route, the one spex's script for the T1 fixture takes. After the processing of both the data are the same. In the header only the tau value and title differ, which `sethdr` sets on purpose, and two Z fields of no effect here (`FDF3ORIG`, `FDF3TDSIZE`). Checked for all three orders.
- **The outer order also needs `-pipeFlag 0`.** `pipe2xyz` leaves 1 there, and with `-ndim 3` NMRPipe then expects the whole series in one file: it refuses the plane ("header/size mismatch"). The data alone look right, so only processing shows it.
- In the FID itself `FDF1CENTER` and `FDF1ORIG` still belong to the size before `COADD`. `FT` calculates both again: peaks are at the right ppm.
- `xyz2pipe` reads the planes as one series.
- `basicFT2.com -pseudo3D`, run by spex's runner on planes of the inner and the outer order that it had made too, gives all three peaks with ratios 0.80, 0.50 and -0.30.
- `spex-service` starts the processing panel in pseudo-3D mode when the header has three dimensions, a complex Y and a real Z (`processing.rs`). These planes have that, so nothing must change there.

### 2.3 The runner and `sethdr`

Tested with `ComRunner` itself, on a script with `-out ./fid/test001.fid` and then `sethdr`:

| Written as | No plane there before | An older plane there |
| :--- | :--- | :--- |
| ``sethdr ./fid/test001.fid`` | the job fails | **the old file is changed**, the new one is not, and the job reports success |
| ``sethdr `nmrPrintf ./fid/test001.fid 1` `` | right | right |

The runner points `nmrPrintf` at the staged file, which the pseudo-3D scripts already rely on, and plain NMRPipe prints the name as it is. The emitter therefore writes the second form. NMRPipe makes the folder `fid/` when it is missing. `spex-server` refused such a job, as the folder of a plain `-out` name had to exist; `PathSandbox::check_output` now lets one missing folder inside a data root pass.

## 3. What recorded data look like

Looked at: about 980 data sets with `acqu2s` and without `acqu3s`, from TopSpin 2.1 to 4, with stock and personal programs. Several rules of the first plan had to change.

1. **TopSpin 4 does not count the extra loop in `TD`.** `acqu2s` has `FnILOOP`, and `ser` holds `FnILOOP × TD` rows. This is so in all 39 data sets with `FnILOOP = 2`. spex converts only the first half of such data today. TopSpin 2 has no `FnILOOP`; its `TD` counts every row.
2. **TopSpin's `split` leaves the original pulse program beside data that are already split.** In 74 data sets the loops say "× 2" but the rows are those of one experiment, or a sum or difference. Checked against the originals, row by row. For TopSpin 2 data the sizes fit as well, so nothing but `audita.txt` tells: its first process is `split` (`created by split 2: dataset 1 of 2 from EXPNO …`). Splitting such data again would destroy them.
3. **Stopped experiments are common**: 67 data sets have a `ser` of the requested size (`acqu2`) and a smaller `TD` in `acqu2s`. `TD` is what was recorded.
4. **IPAP in stock programs changes a counter**, not a phase: `hsqcf3gpiaphwg.2` and `hncogpia` have `iu0`, as the hetNOE has. The form with only `ip5*2` exists too (`trosyetf3gpiasi.2`).
5. **`mc` is not written out in TopSpin 4's `pulseprogram`.** The clauses seen, each over several lines:

   ```text
   d11 mc #0 to 2
      F1I(iu0, 2)
      F1EA(calgrad(EA) & calph(ph5, +180), caldel(d0, +in0) & calph(ph31, +180))
   ```

   `F1PH(…)` has the same two parts, quadrature and t1. `F0(zd)` and a bare `mc #0 to 2` have no loop of interest.
6. **TopSpin 3 and 4 write loops out in another way**: `"ph1loop+=1"` with `ip6 + phval6` (quadrature), `"t1loop+=1"` with `"d0=d0orig + t1loop * in0 "` (t1), counts such as `max( 1 , trunc(td1 / 2))`, and an outermost `LBLAV times tdav` (averages).
7. **A counter loop can be the quadrature.** One personal program has `iu0`, × 2, then `id0`, and switches echo and antiecho with `if "l0 %2 == 0"`. By its loops alone it looks interleaved.
8. **A counter loop can be a second one**: a CPMG program has 18 values of a `vclist` (`vc.inc`, `iu4`) inside a × 2 loop with `iu8` and phases, which is its quadrature.

## 4. Detection (`crates/spex-conv/src/parsers/interleave.rs`)

Runs for Bruker data with `acqu2s`, without `acqu3s` and `nuslist`, where `FnMODE` of `acqu2s` has two rows for each t1 point (States, States-TPPI, Echo-AntiEcho) or is 0, undefined, as in older data.

1. **Already split:** `audita.txt` names the process `split`: nothing is found, and a note says why.
2. **Text:** comments, preprocessor lines and quoted lines are removed, except the `loopN` statements and definitions of loop counters. A commented-out `mc` line is thus gone.
3. **Loops:** those after `wr #0`, innermost first; the commands before each `lo to X times N` belong to it. `LBLAV … tdav` is left out when `TDav` is 0 or 1. If there are none, the `F1I`, `F1EA` and `F1PH` clauses of `mc`. Any other clause: unclear.
4. **Counts:** a number, `td1`, `l<k>`, `nbl`, or a defined counter with `+ - * /`, `trunc`, `min` and `max`. One unknown count follows from the number of rows.
5. **Class of each loop:**

   | What it changes | Class |
   | :--- | :--- |
   | the t1 delay (`id0`, `dd0`, `caldel(d0 …)`, `t1loop`) | t1; it wins over all else |
   | `igrad`/`calgrad` of EA, one phase by 90°, `ph1loop` | quadrature |
   | a counter, or a delay, power or counter list; `NBL > 1` | experiments |
   | only phases, by 180° | unclear: possibly IPAP |
   | anything else, or two of these | unclear |

   A × 2 phase step of 180° beside a gradient step is part of Echo-AntiEcho.
6. **Rows:** `TD × FnILOOP` when `FnILOOP` is there, else `TD`. The product of the loops must equal it, and `ser` must hold it. A stopped experiment is cut to whole groups of `K × Q` rows, and the note gives the numbers.
7. **Result:** *nothing*, *certain* or *unclear*. Certain needs exactly one loop of each class. An experiments loop without a quadrature loop is unclear, and the text says that the loop may be the quadrature (§3, 7).

It returns K, the order, the tau values, a sentence (`x2 loop changes l0, inside igrad EA; 512 = 2 x 2 x 128`), and the text of the loops as a key.

**Names:** the hetNOE is named only if the program shows it: `l0` starts at an odd value and `if "l0 %2 == 1"` holds the branch without a loop of pulses. Then plane 1 is NONOE and plane 2 NOE. All others are `Exp1`, `Exp2`.

**Tau values:** from the list file for `ivd`, `ivc` and `vc.inc` loops, by the rule of the 3D route. Else the planes are numbered.

## 5. Script (`emitter.rs`)

`ConversionSpec` has `interleave: Option<Interleave>`: names (their number is K), order, total rows, output, coefficients, tau values. What was found stays beside it in `interleave_found`; the reader fills in `interleave` itself only when the result is certain. `None` gives today's script, byte for byte; `dims` stay those of the plain 2D.

- One pipeline for each plane: converter, `MULT` as today, the stages of §2.1, `-out ./fid/test001.fid -ov`, then the `sethdr` of §2.2 (with `-pipeFlag 0` for the outer order). `if ($status) exit 1` follows each command.
- Plain names, no `foreach`: `output` stays a template (`./fid/test%03d.fid`) and the emitter fills in the numbers.
- Output: *separate*, *sum and difference* (K = 2 only), or *custom*, one list of coefficients for each plane.
- With tau values the planes are written in their order, as a series fit expects; the title keeps the number and name of the experiment as recorded (`002-Exp2`).
- It runs in plain NMRPipe: only `bruk2pipe`, `nmrPipe`, `pipe2xyz`, `sethdr` and `nmrPrintf`.
- Refused, here and in `check.ts`, with shared cases in `entries.json`: K outside 2 to 512; rows not a multiple of `K × Q`; names that are not one plain word (as axis labels); coefficients that are not finite, above 1e6, all zero, or not K of them; fewer than 2 custom planes; an output without exactly one number field, or whose first planes would replace a file of the data; a Y mode without pairs; a 3D or NUS spec.

## 6. Conversion page

A section "Interleaved" for 2D Bruker data, filled in by the detection and open to editing:

- number of experiments and their names;
- FID order, drawn as `A1 B1 A2 B2 | A1 …` with those names;
- output: separate, sum and difference, custom coefficients;
- the sentence of the detection;
- for an unclear result, a question that must be answered (split, or keep as one 2D) before Save Script and Execute Script work;
- off, for today's script.

The Y column of the table shows the size of one experiment and cannot be edited while the section is on: the rows to split set it.

"Remember this choice" keeps the setting under the text of the loops, white space evened out, in `PersistedState.interleave` (at most 50, the oldest go). It is never applied to data that `split` made. Rows and tau values are not kept: they belong to the data. A remembered choice follows later changes, and Reset goes back to it.

After the conversion the result opens by its template, and the processing panel starts in pseudo-3D mode, which has one set of phases for all planes. The planes are written one by one, so `SpectrumService::refresh_path` takes a changed file for a plane of an open series, too. Planes of an earlier, longer series stay in `fid/` but are not shown or processed: the header gives the number of planes.

## 7. Tests

- **Detection** (fixtures with only the needed lines): the hetNOE loops; loops without `mc`; a commented-out `mc`; TopSpin 4 clauses; TopSpin 3 `ph1loop`/`t1loop`; counts from `l<k>` and `nbl`; the three orders; IPAP by counter and by phase; a counter that is the quadrature; a `split` copy; `FnILOOP`; a stopped experiment; a plain HSQC; a size that does not fit.
- **Emitter:** all reference scripts byte-identical; each order × output; refused values.
- **With NMRPipe:** the synthetic data of §2 through the job service: positions and ratios in every plane, no mirror images; today's route must show them.
- **Interface:** `e2e/interleaved.spec.ts`: what is found, every setting, off, an unclear result, the remembered choice; with NMRPipe the conversion, the panel and the peaks.
- **Real hetNOE** (500 rows, TopSpin 2.1), converted and processed in spex with the phases of an independent script that splits the same data by hand: the 60 strongest peaks are in both results, and the NOE/NONOE ratios differ by 0.010 on average and 0.10 at most (the two scripts use other windows and regions). The detection ran over 1089 recorded 2D folders: 32 certain, 2 unclear, 52 `split` copies left alone.
- **Not tested on real data:** the middle and outer orders, sums and custom coefficients with peaks, and tau lists; the synthetic data cover them.

## 8. Decisions

All approved by the user on 2026-12-30.

| | Question | Proposal |
| :--- | :--- | :--- |
| D-1 | Data that `split` made | Never offered for splitting; a note says why. |
| D-2 | TopSpin 4 data with `FnILOOP` | Rows are `FnILOOP × TD`. With the section off, today's script stays as it is and reads only `TD` rows; a note says so. |
| D-3 | IPAP recorded with a counter (`iu0`) | Certain, 2 experiments, separate planes. The first plan expected IPAP to be unclear; that stays so for phase-only loops. |
| D-4 | A stopped experiment, where `ser` is larger than `TD` | Not unclear if `ser` has the requested size; the note gives the numbers. The first plan called every mismatch unclear. |
| D-5 | TRACT and other series without quadrature (`FnMODE` 1 or 7) | Not part of this work. |
| D-6 | A plain `sethdr FILE` in any script changes the old file (§2.3) | Point it at the staged file as `nmrPrintf` is, a small change in `runner.rs`. The generated script does not need it, scripts edited by hand do. |
