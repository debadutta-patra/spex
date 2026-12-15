# Manual test: 2D and 3D conversion and processing

This walkthrough converts and processes real Bruker data in the web app, using
the `drb2d1` HSQC and HNCO and the NUS HN(CO)CACB in `test-data/`. Each step says
what you should see.

spex drives NMRPipe: conversion and processing run the 64-bit `bruk2pipe`,
`nmrPipe`, `xyz2pipe` and `pipe2xyz`. spex writes the conversion script. It does
not yet build processing scripts (there is no `basicFT2`/`basicFT3` form), so you
write or paste those in the macro editor.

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
2. Click **Write and run**. The job log streams `bruk2pipe` output and finishes with exit status 0.
3. Click **Open result**. The nmrDraw tab shows `hsqc/test.fid`, the time-domain data.

**Process**

4. In the nmrDraw tab, open the macro editor (**Macro Edit** button or `m`).
   Script path: `hsqc/nmrproc.com`, then **Load**. A file that does not exist
   yet gives an error; that is fine.
5. Paste this script (the one NMRPipe's `basicFT2.com` wrote for this data),
   then **Save**:

   ```csh
   #!/bin/csh

   nmrPipe -in test.fid \
   | nmrPipe -fn SOL \
   | nmrPipe -fn SP -off 0.5 -end 0.95 -pow 2 -elb 0.0 -glb 0.0 -c 0.5 \
   | nmrPipe -fn ZF -zf 2 -auto \
   | nmrPipe -fn FT -verb \
   | nmrPipe -fn PS -p0 -98.0 -p1 0.0 -di \
   | nmrPipe -fn EXT -x1 3% -xn 47% -sw \
   | nmrPipe -fn TP \
   | nmrPipe -fn SP -off 0.5 -end 0.95 -pow 1 -elb 0.0 -glb 0.0 -c 0.5 \
   | nmrPipe -fn ZF -zf 2 -auto \
   | nmrPipe -fn FT -alt -verb \
   | nmrPipe -fn PS -p0 0.0 -p1 0.0 -di \
   | nmrPipe -fn TP \
   | nmrPipe -fn POLY -auto -verb \
     -out test.ft2 -ov
   ```

   If **Save** refuses a new file, create `~/spex-try/hsqc/nmrproc.com` with a
   text editor, then **Load** it.
6. **Run**. The job log streams `nmrPipe` output and ends with exit 0.
7. Type `hsqc/test.ft2` in the toolbar's spectrum path and press Enter.
   - You see the HSQC.
   - High ppm is on the left (1H) and at the bottom (15N).
   - The cursor readout shows ppm values that match the BMRB shifts.

**Phase and rerun**

8. Open **Phase Settings** (`$`), choose the X slice, and drag P0 and P1.
   - The trace updates live, without lag.
   - The macro editor's first `PS` line follows the sliders.
9. **Save** and **Run** again. The view reloads on its own when `test.ft2` is replaced.
10. Optional: open **Auto-Process 1D** (`p`) on `test.fid`, pick a row, and try
    processing stages on that one row. It runs as a job with no `TP` stages.

## 2. 3D HNCO

**Convert**

1. Conversion tab, Directory: `hnco`, then **Scan**.
   - X `HN` 1024, Y `15N` 40 with **Echo-AntiEcho**, Z `13C` 132.
   - CAR is 4.740 / 116.541 / 176.167.
   - The preview ends with `| nmrPipe -fn MULT ...` and `| pipe2xyz -x -out ./fid/test%03d.fid -ov`.
2. Click **Write and run**. The job writes 132 planes, `fid/test001.fid` to `fid/test132.fid`.

**Process**

3. In the macro editor, use script path `hnco/nmrproc.com` and paste this script
   (checked with NMRPipe on this data; the X phase comes from your own
   `nmr_ft.com`):

   ```csh
   #!/bin/csh

   xyz2pipe -in fid/test%03d.fid -x -verb \
   | nmrPipe -fn SOL \
   | nmrPipe -fn SP -off 0.5 -end 0.95 -pow 2 -c 0.5 \
   | nmrPipe -fn ZF -zf 2 -auto \
   | nmrPipe -fn FT \
   | nmrPipe -fn PS -p0 92.0 -p1 0.0 -di \
   | nmrPipe -fn EXT -x1 3% -xn 47% -sw \
   | nmrPipe -fn TP \
   | nmrPipe -fn SP -off 0.5 -end 0.95 -pow 1 -c 0.5 \
   | nmrPipe -fn ZF -zf 2 -auto \
   | nmrPipe -fn FT \
   | nmrPipe -fn PS -p0 0.0 -p1 0.0 -di \
   | nmrPipe -fn TP \
   | nmrPipe -fn ZTP \
   | nmrPipe -fn SP -off 0.5 -end 0.95 -pow 1 -c 0.5 \
   | nmrPipe -fn ZF -zf 2 -auto \
   | nmrPipe -fn FT -alt \
   | nmrPipe -fn PS -p0 0.0 -p1 0.0 -di \
   | nmrPipe -fn ZTP \
   | pipe2xyz -out ft/test%03d.ft3 -x -ov
   ```

4. **Save** and **Run**. This takes about a minute and writes 512 planes, `ft/test001.ft3` and up.
5. Open `hnco/ft/test%03d.ft3`.
   - Sizes are HN 902 × 15N 128 × 13C 512. The Z slider and PageUp / PageDown step through the 13C planes.
   - Each plane shows HN/15N peaks that appear and fade as you step.
   - The CO shifts in the readout are near 170–180 ppm.
   - If the 15N or 13C axis looks reversed or folded, try `FT -neg` or remove `-alt` in that dimension, and rerun.

## 3. 3D NUS HN(CO)CACB: conversion only

1. Conversion tab, Directory: `nus`, then **Scan**.
   - Sizes are 2048 / 48 / 220. The input is `./ser_full`.
   - An info message says that **Write and run** expands `ser` into `ser_full` first.
   - The preview has no `nusExpand.tcl` line.
2. Click **Write and run**.
   - `ser_full` appears next to `ser`, 86,507,520 bytes.
   - The job then writes `fid/test001.fid` to `fid/test220.fid`.
3. Reconstruction (SMILE or IST) is not part of spex yet. Run it with NMRPipe
   outside spex (for example your `nmr_nus.com`), then open the result in
   spex to view it.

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
