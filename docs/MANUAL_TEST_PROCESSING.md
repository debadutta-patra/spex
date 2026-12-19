# Manual test: 2D and 3D conversion and processing

This walkthrough converts and processes real Bruker data in the web app, using
the `drb2d1` HSQC and HNCO and the NUS HN(CO)CACB in `test-data/`. Each step says
what you should see.

spex drives NMRPipe: conversion and processing run the 64-bit `bruk2pipe`,
`nmrPipe`, `xyz2pipe` and `pipe2xyz`. spex writes both scripts: `fid.com` from
the Conversion view and `nmrproc.com` from the processing panel, in the forms
NMRPipe's `bruker` GUI and `basicFT2.com` / `basicFT3.com` write.

## The screen

- **Menu bar:** File, Draw, 1D, Mouse, Peak, Proc. Each item shows its nmrDraw key.
- **Command row:** X/Y/Z/A positions with a unit menu (pts, Hz, ppm), then Plus, Minus, First, Factor.
- **Phasing row:** `$` or Proc ▸ Phasing row.
- **Processing panel:** on the left.
- **Dock:** at the bottom, with Script, 1D trial and Job log tabs.
- **Status bar:** the cursor readout, mouse mode and job status.

## 0. Set up a working copy

The conversion writes `fid.com`, `test.fid` and `fid/` next to the data, so work
on copies and leave `test-data/` as it is.

```bash
mkdir -p ~/spex-try/hsqc ~/spex-try/hnco ~/spex-try/nus
```

```bash
cd ~/Documents/spex/test-data && cp drb2d1/N-HSQC/{acqus,acqu2s,ser} ~/spex-try/hsqc/ && cp drb2d1/HNCO/{acqus,acqu2s,acqu3s,ser} ~/spex-try/hnco/ && cp NUS/HNcocaCB/{acqus,acqu2s,acqu3s,ser,nuslist} ~/spex-try/nus/
```

Start the server on that folder with NMRPipe connected (terminal 1), then the
web app (terminal 2), from the repository root:

```bash
SPEX_DATA_ROOT=$HOME/spex-try SPEX_NMRBASE=/softwares/nmrpipe cargo run -p spex-server
```

```bash
pnpm dev:web
```

Open <http://localhost:5173/?workspace=conversion>. Paths you type in the app are
relative to `~/spex-try`.

## 1. 2D HSQC

**Convert**

1. Directory: `hsqc`, then **Scan**.
   - The table shows X `HN` DQD, 1024 / 512, and Y `15N` Complex, 512 / 256.
   - CAR is 4.740 for X and 116.541 for Y (water at 301.46 K).
   - The preview ends with `| nmrPipe -fn MULT -c 9.76562e-01` and `-out ./test.fid -ov`.
2. Click **Write and run**. The Job log streams `bruk2pipe` output and finishes with exit status 0.
3. Click **Open result**. You are back at the spectrum, with `hsqc/test.fid` open.
   - The axes are in points, and the FID is a greyscale raster.
   - The title reads `2D, Plane: ./hsqc/test.fid (512x2)(256x2)`.

**Process**

4. The processing panel on the left starts from defaults, because there is no
   `nmrproc.com` yet ("Not written yet: press Update").
   - X axis: SOL on, SP 0.5 / 0.95 / 2, EXT 3% to 47%, baseline on.
   - Y axis: SP 0.5 / 0.95 / 1.
5. Set the values your own `basicFT2` script used: X Phase P0 `-98.0`, and Y FT `-alt`.
6. Click **Update**. `nmrproc.com` is written; **Edit** shows it in the Script tab.
7. Click **Execute**. The dock switches to the Job log, which ends with exit 0.
8. Click **FT**. `test.ft2` opens.
   - The axes are in ppm. High ppm is on the left (1H) and at the bottom (15N).
   - The cursor readout matches the BMRB shifts.

**Phase and rerun**

9. Press `h`, click a row with peaks, then press `$` (or Proc ▸ Phasing row) and drag P0 and P1.
   - The phasing row reads `H-Axis: HN`.
   - The trace updates live, without lag. The fine sliders move in steps of up to ±10° and ±20°.
   - The row is relative to the data: the panel's X P0 shows the phase already
     in `test.ft2` plus the row's P0 (with X P0 `-98.0` in the script, row P0 `300` gives `202.0`).
10. **Update** and **Execute** again. The view reloads on its own when `test.ft2` is replaced.
11. Optional: open the **1D trial** tab on `test.fid`, click **From script**, change
    one field (for example SP `pow`) and **Run trial**. Only that row is processed.

**Auto P0**

12. On `test.ft2` with X P0 set to `0.0` in the script (**Update**, **Execute**, **FT**),
    press `h`, click a row, open the phasing row and click **Auto**.
    - A small window shows the P0 found and its search curve; the row's P0 is set once.
    - **Auto (NMRPipe)** runs `basicAutoPhase.com` on `test.fid` and gives the same value, within one step (-98).
13. In the panel, choose `Auto 0.0` from X Phase's ▷ menu, then **Update** and **Execute**.
    - `nmrproc.com` has the ``set xP0 = (`basicAutoPhase.com …`)`` block and `PS -p0 $xP0`.
    - The Job log prints `Auto-Phase xP0: -98.0`, and after the run the X P0 field shows `-98.0`
      while the script keeps `Auto`.

## 1a. Phasing as in nmrDraw

**Before FT: one FID row**

1. Open `hsqc/test.fid` (File ▸ Open). Press `h` and click row 17 (the Y field shows 17).
   - The raw FID row is drawn in yellow.
2. Press `p` (1D ▸ Auto-Process 1D). After a moment the row is replaced by its
   spectrum from `proc1d.com` (HN: 11 to 5.5 ppm), unphased.
3. Press `$`. Click the border below the plot under a peak to set the pivot.
   - Arrows mark the pivot at the top and bottom of the plot.
   - The Pivot slider shows a point of the processed row.
4. Drag P0 (or type `-98` in the P0 field and press Enter).
   - The spectrum re-phases as you drag.
   - The panel's X P0 follows (`-98.0`).
5. Press `h` and click row 34, then `p`.
   - The new row comes out with the same P0, P1 and pivot.
6. Click **Update**. `nmrproc.com` now has `PS -p0 -98.0 -p1 0.0` on X.

**After FT: rows and columns**

7. Open `hsqc/test.ft2` through the panel's **FT** button (so the panel stays on its script).
8. Press `v` and click a column through a peak.
   - The column is drawn upright at that column, and the phasing row reads `V-Axis: 15N`.
9. Set P0 to `180`.
   - The peaks flip, and the panel's Y P0 shows `180.0` (the header's Y phase, 0, plus the row's 180).
10. Press `h` and click a row: the phasing row reads `H-Axis: HN` again and
    starts from the panel's X phase.

**Several slices at once**

11. Press `v`, click a column, then `a` (1D ▸ Append 1D). The column turns green.
12. Click two more columns, pressing `a` after each, then a fourth one (yellow).
13. Drag P0 and P1.
    - All four columns re-phase together, smoothly, as you drag.
    - nmrDraw needs Phasing switched Off and On after an append before the kept
      slices follow; spex does not.
14. Press `#` (1D ▸ Delete 1D): every slice goes.

## 2. 3D HNCO

**Convert**

1. File ▸ Convert spectrometer data…, Directory: `hnco`, then **Scan**.
   - X `HN` 1024, Y `15N` 40 with **Echo-AntiEcho**, Z `13C` 132.
   - CAR is 4.740 / 116.541 / 176.167.
   - The preview ends with `| nmrPipe -fn MULT ...` and `| pipe2xyz -x -out ./fid/test%03d.fid -ov`.
2. Click **Write and run**. The job writes 132 planes, `fid/test001.fid` to `fid/test132.fid`.
3. Click **Open result**.
   - The title reads `3D, Plane Series: ./hnco/fid/test001.fid (512x2)(20x2)(66x2) 13C=1`.
   - Z steps through the planes. Use PageUp / PageDown, or type a number in Z and press Enter.

**Process**

4. The panel shows X, Y and Z sections, Output `ft/test%03d.ft3` and Interm. `ft2/test%05d.ft2`.
5. Set X Phase P0 `92.0` (from your own `nmr_ft.com`). Leave the rest at the defaults.
6. Click **Update**, then **Execute**. This takes about a minute, and the Job log ends with exit 0.
7. Click **FT**. The processed planes open.
   - Axes are in ppm, and the Z planes step through 13C.
   - Each plane shows HN/15N peaks that appear and fade as you step. The CO shifts are near 170–180 ppm.
   - **Show XZ** opens the XZ projection, `ftproj/projXZ.dat`, written after the
     run (as nmrDraw's `proj3D.tcl` would). **Show XY** and **Show YZ** open the other two.
   - Draw ▸ Plane XZ / Plane YZ show the cube's other plane orientations.
   - If the 15N or 13C axis looks reversed or folded, tick `-neg` or `-alt` for that axis in the panel, then **Update** and **Execute** again.

## 3. 3D NUS HN(CO)CACB: conversion only

1. File ▸ Convert spectrometer data…, Directory: `nus`, then **Scan**.
   - Sizes are 2048 / 48 / 220. The input is `./ser_full`.
   - An info message says that **Write and run** expands `ser` into `ser_full` first.
   - The preview has no `nusExpand.tcl` line.
2. Click **Write and run**.
   - `ser_full` appears next to `ser`, 86,507,520 bytes.
   - The job then writes `fid/test001.fid` to `fid/test220.fid`.
3. Reconstruction (SMILE or IST) is not part of spex yet: the panel's NUS
   option is disabled, because `nusPipe` is not on the list of tools spex may
   run. Run it with NMRPipe outside spex (for example your `nmr_nus.com`),
   then open the result with File ▸ Open.

## 4. Desktop app

Repeat any of the sections above in the desktop shell. Phase 1 still needs this
check run by hand on Linux.

```bash
SPEX_DATA_ROOT=$HOME/spex-try SPEX_NMRBASE=/softwares/nmrpipe pnpm --filter @spex/desktop tauri dev
```

## What to report

- Any step where the result differs from what is described here.
- The job log of any run that exits with a status other than 0.
- Screenshots of the HSQC and of one HNCO plane, compared with what nmrDraw shows for the same file.
- Anything in the menus, panel or dock that an nmrDraw user would look for somewhere else.
