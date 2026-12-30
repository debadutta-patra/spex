# nmrDraw 12.6: observed behaviour

What the 64-bit nmrDraw (12.6, Rev 2026.002.18.29, `nmrdraw64.exe` from `/softwares/nmrpipe/nmrbin.linux239_64`) does, recorded on 2026-12-16 by running it by hand on a hidden X display (Xvfb `:99`, driven with `xdotool`, screenshots with ImageMagick `import`). The data were copies of the `drb2d1` HSQC (`test.fid`, `test.ft2`) and the `fixtures/golden/cube3d` cube. spex itself never runs nmrDraw (invariant 1); this file is the reference spex is compared against.

How to read it: **Observed** means seen on screen or on disk. **From files** means read from NMRPipe's own scripts or text tables, not seen running. **Not checked** is said where it applies.

Processing-panel and auto-phase findings are in [`P1_PROC_PARITY.md` §0.1](../specs/P1_PROC_PARITY.md); they are not repeated here.

## 1. Start-up

- `nmrDraw` is a csh wrapper that runs `nmrdraw64.exe` with fixed flags: `-frp 1 -peak -nozfht -text $NMRTXT -func proc.tab -nosvri -XOR always -lw1d 1 -labMode overlay -file "*.fid *.ft* *.dat *.DAT" -useTitle -nogrid -read -draw -zero -cursor -vert -clear -extranus`, then the user's arguments.
- Main window title (no mode active): `NMRDraw Version 12.6 … Mouse Wheel Enabled. Use the Right Mouse Button for Pull-Down Menus. Use 'Q' to quit the program.`
- The file title line reads `2D File: ./test.fid (512x2)(256x2)` (sizes as points × 2 for complex), `2D File: ./test.ft2 (451x1)(512x1)`, `1D File: ./one.ft1 (1024x2)`, `3D, Plane Series: ./test004.ft3 (64x1)(32x1)(8x1) N15=119.800ppm`.
- **A 3D series opens at the middle plane** (Z = 4 of 8), not plane 1.
- A FID opens with axes in points (`HN Pts X`, `15N Pts Y`) and a 2D draw; a spectrum opens in ppm.
- **How a FID opens** (2026-12-23, nmrDraw 13.0, Rev 2026.072.12.03, on five files):
  - *Levels:* Plus 10, Minus 10, Factor 1.30, and **First = the largest |value| of the shown plane / Factor^10** (real part along X). A T1 series gave 9676.08, the HSQC FID 62190.1, a 3D FID 5559.16. Processed data follow the same rule (HSQC 1.67032e+07); spex takes those levels from the noise.
  - *Drawing:* a **Dot Plot**, blue for positive and dark grey for negative points. Every stored point is a flat cell, filled with dots at random: a pixel gets one with the probability 1 − First/|value| (measured on a 3D FID, correlation 0.99). The keys `d`, `i` and `D` show contours, a PixMap in the contour colours, and the Dot Plot again.
  - *Plane:* **the first** for a 3D FID, and for a pseudo-3D series before and after processing. Only a transformed third axis opens at its middle plane (Z = 64 of 128).
  - *Rows:* every stored row, so a complex Y of 100 points has 200 rows and Y counts to 200.
  - *Partly processed* (X transformed, Y not): a PixMap in the contour colours, also of flat cells.
  - *Hidden axes:* a complex Z that is not transformed counts every stored plane too, in the title as `(64x2)`. A column of a FID picked for the 1D trial keeps its complex points.
  - spex does the same. Its dots are lighter shades of the two colours on its dark background, where nmrDraw's grey (51,51,51) cannot be seen.
- Extra windows exist from start-up but stay hidden until used: "NMRDraw Information", "Help Text", "Auxillary Frame".

## 1a. 1D files (observed 2026-12-23)

Seen with `fixtures/golden/1d_real.ft1` and with a complex 1D FID and its complex spectrum.

- **One trace over the whole plot:** yellow, with the orange zero line at 15 % of the height. The largest |value| of the real part spans 65 % of the height, so a large negative peak runs off the bottom. There is an X axis only (`1H ppm X`, for a FID `H1 Pts X`), no Y axis.
- **Title:** `1D File: ./1d_real.ft1 (512x1)`, complex data `(16384x2)`.
- **Mode:** Horizontal 1D from the start, with its three buttons inside and outside the plot.
- **First** follows the rule of §1: the largest |value| of the real part / 1.3^10 (7.2405 for `1d_real.ft1`).
- **Phasing** starts Off for a FID and On for a spectrum. P0 re-phases complex data at once. A left click below the plot sets the pivot, marked at the top and bottom.
- **Scale and zoom:** a middle-drag outside the plot scales about the zero line. A zoom box (`.` and `z`) zooms along X and in intensity. `h` then restores the default height and keeps the X zoom.
- **Auto-Process 1D (`p`)** on a FID puts its spectrum in the FID's place, over the whole width with a ppm axis and a scale of its own: smallest to largest value over 90 % of the height, zero at 15 %. `f` shows the FID again. The title, First and Phasing stay the FID's.
- **Commands that need a plane** do nothing useful: `d` draws nothing, `i` vertical bands of colour without a meaning, `v` a line at the right edge. The wheel changes only the Z field (over the plot) or First (over an axis).
- **2D Location (`l`)** writes `Horiz(1H): 240PTS 9.082ppm Vert: 0.0000e+00 Real: 7.0457e+00 Imag: 0.0000e+00` in the title bar.
- **Not clear:** a right-drag outside the plot (Offset) had no effect that could be told apart.

spex does the same, with these differences:

- Commands that need a plane are greyed out and say why (`vectorCommandLimit` in `vector-view.ts`). The wheel over an axis does nothing.
- `f` (2D Full) also resets the 1D Scale and Offset; nmrDraw keeps the Scale. After Auto-Process 1D the FID comes back with `#` (Delete 1D) or a click of Select, not with `f`.
- Offset moves the zero line. Ctrl+wheel zooms along X only.
- A processed trace is scaled like a file: the largest |value| over 65 % of the height.

## 2. Command rows

- Row 1: File, Draw, 1D, Mouse, Peak, Proc menu buttons (right button opens; left click runs the first entry), then the file title.
- Row 2: X, Y, Z, A fields with ▲▼ spinners; Plus, Minus (contour counts, default 10 each) with spinners; First (lowest level); Factor (default 1.30); (+) and (−) buttons.
- Row 3: P0 coarse slider, P0 fine slider, P1 coarse, P1 fine, P0/P1 fields, Pivot field with spinner, Phasing On/Off (default Off), H-Axis label.
- With `-rephase`, an "Update Phase" button sits at the end of row 2 (out of scope for spex).

## 3. Menus (observed, with key letters)

| Menu | Entries |
|---|---|
| File | r) Read, S) Select File, R) Read Only, B) Previous Data, q) Parameters, C) Calibrate Axis, m) Macro Edit, P) Hard Copy Plot, I) Info Window, `,`) Raise Panel, !) Shell Command, Q) Quit the Program |
| Draw | d) Contours, i) PixMap, D) Dot Plot, c) Clear Graphics, x) Erase Screen, f) 2D Full, O) Draw All Planes, 2) 2D Toggle, k) 2D Colors, T) Estimate Noise, L) 2D Limits, t) 2D Settings |
| 1D | a) Append 1D, j) Adjust, n) Choose, #) Delete 1D, H) Extract 2D HZ, V) Extract 2D VZ, G) Extract 2D HA (4D), U) Extract 2D VA (4D), Y) Extract 2D ZA (4D), F) 1D Full, 1) 1D Toggle, /) Axis Toggle, s) 1D Settings |
| Mouse | h) 1D Horizontal, v) 1D Vertical, b) 1D Both, Z) 1D Z-Axis, A) 1D A-Axis, @) 1D Location, l) 2D Location, .) 1D Zoom, z) 2D Zoom, e) Exit Mode |
| Peak | K) Peak Detection, [) Draw Labels, ]) Erase Labels, %) Peak Edit, T) Estimate Noise |
| Proc | N) NMRPipe Command, p) Auto-Process 1D, $) Phase Settings, w) Write, o) Close Pipe, 6) Convert Bruker, 7) Convert Varian, 8) Convert Other |

- **`j` Adjust and `n` Choose answer "This command is not installed."** They do nothing in this build.
- Keys work with the pointer in the graphics area.

## 4. Mouse modes

The title bar names the three mouse buttons for the active mode, inside the plot and on the border ("outside"). `e` exits a mode.

| Mode (key) | Inside: left / middle / right | Outside: left / middle / right |
|---|---|---|
| Horizontal 1D (`h`), Vertical 1D (`v`), Both (`b`) | Select / Pan / Zoom | Phase Pivot / Scale / Offset |
| 1D Location (`@`, needs a 1D shown) | Move Point 1 / Move Both / Move Point 2 | Select Plane 1 / None / Select Plane 2 |
| 2D Location (`l`) | Select / Select / Save as Info | — |
| 1D Zoom (`.`, needs a 1D) | Corner/Edge / Center / Click to Zoom | Exit / Click for Statistics / Click for Full 1D |
| 2D Zoom (`z`) | Corner/Edge / Center / Click to Zoom | Exit / Click for Statistics / Click for Full 2D |
| Peak Editing (`%`) | Insert Peak / Modify Peak / Delete Peak | Exit / 2D Zoom / Change Edit Mode |

- **With no mode active, a left-drag in the plot does nothing** (no zoom box).
- **Mouse wheel over the plot** steps planes: on a 3D series wheel up shows the next Z plane and wheel down the previous one (4 → 5, then 5 → 3 after two steps down). On 2D data a step changed the Z field from 1 to 2 with no visible effect (a quirk, not to copy). spex steps along the axis that is not on the plot: Y for an XZ plane, X for YZ (Draw ▸ Plane XZ/YZ is spex's own).
- **Mouse wheel over an axis** (the right Y-axis strip or the bottom X-axis strip) changes the threshold: wheel up multiplies First by Factor, wheel down divides it (1.681e+07 → 2.1853e+07 → 2.84089e+07 → back to 2.1853e+07 with Factor 1.30). Plus, Minus and Factor stay the same. (Pointed out by the user; confirmed on the hidden display.)
- `h` on a FID draws the row under the pointer in yellow across the plot (the Y field follows), with a magenta cursor line.

## 5. Windows

- **2D Settings (`t`, "2D Drawing"):** On/Off for Auto Read (On), Auto Clear (On), Auto Draw (On), Grid Lines (Off), Transpose (Off), Auto Scale (Off); Freeze Zoom and Freeze Levels menus (Sometimes); X/Y/Z/A-Axis Units menus (ppm).
- **1D Settings (`s`, "1D Drawing"):** Vertical 1D Plots (On), Relative Scaling (Off), Cursor Bars (On), Zero Line (On), Phase Pivot Bar (Off), 1D Compression (Off). Colours: Cursor Bar magenta, Active 1D yellow, Zero Line orange, X-Axis 1D green, Grid Line dimGrey, Y-Axis 1D green, Axis Label yellow, Z-Axis 1D violet, Erase black, A-Axis 1D magenta, Peak Label 1D white, Peak Label 2D white.
- **2D Colors (`k`):** hue/saturation/value sliders for the positive colour origin (H 50, S 100, V 80) and endpoint (H 69, S 100, V 100), and the negative origin (H 0, S 100, V 80) and endpoint (H 20, S 100, V 100).
- **2D Limits (`L`, "Display Limits H(1->451) V(1->512)"):** Horiz and Vert first/last with a unit menu (Hz shown), Z and A fields, Draw, Reset, Done.
- **Parameters (`q`):** prints a header summary into the Information window (yellow text area with Clear and Done): `CWD`, `Input`, then a `showhdr`-style block: file, DIM, QUAD, 2DMODE, bytes, MIN/MAX, ORDER, FILES, then per axis DATA SIZE, APOD SIZE, SW Hz, OBS MHz, ORIG Hz, DOMAIN, MODE, NAME.
- **Info Window (`I`):** the same Information window, empty until a command writes to it (for example 2D Location's "Save as Info").
- **Help (`?`):** the Help Text window opened empty in this install.
- **Phase Settings (`$`):** slider ranges only (P0/P1 coarse −360…360, fine ×10 −100…100).
- **Calibrate Axis (`C`, "Spectral Calibration"):** shows `Center: 4.74 ppm Origin: 3072.17 Hz`; Calibrate Axis checkboxes X (on), Y, Z, A; Axis Label, Frequency Size, Point Location, New ppm Value (10.609 at point 1), Spectral Width Hz, Observe Freq MHz; Apply, Save, Done. Not run.
- **Hard Copy (`P`):** Paper Type (A, 8.50 × 11.00 in), Tray, Page Width/Height, Portrait/Landscape, Black/White, Grayscale (on), Color, Plot X1/Y1/X3/Y3 (0.25, 1.00, 9.50, 8.25), Plot File `nmrDraw.ps`, Font Helvetica, Plot Command `echo`, Plot Title (file name); Execute, Done. Not run.
- **Select File (`S`):** a file chooser titled with the current folder.
- **Write (`w`):** opened no window in this test (with no 1D shown). Not explored further.
- **Macro Edit (`m`):** buttons Save, Execute, Kill, Clear, Done; Command Prefix `nmrTerm -e csh`; **Macro Name `nmrproc.com`** (loaded and shown); Wait Yes/No; Help. On the left, insert menus from `$NMRTXT/proc.tab` (from files): Macro Header, Script Headers (C-Shell, NMRWish, NMRWish no graphics), Bruker/Varian/Other Conversions, 2D/3D(/4D) Input/Output (Read/Write FID, FT1, FT2, X, Y, Z, A), Process 2D (XY/XZ planes of 3D, XY/XZ/XA planes of 4D, Basic 2D, 2D with 1D MEM, 2D MEM of Extract, DQCOSY, 2DNOE), Process 3D (HN Detected, HN In-Place, HN with LP, Parallel, LP Parallel, with 2D MEM), Process 4D (HCCH, Convert/FT), Transforms (Null, FT, Bruker FT, Inverse, Real, Hilbert, Phase Correction, Modulus, Transpose, Z-Transpose, Extract, Zero Fill, LP, MEM, Reverse, gradient shuffles), Windows (Sinusoid, Exponential, Gaussian, Trapezoid, Triangle), Corrections (SOL, POLY solvent, DC, Linear/Polynomial/Median Baseline, Smooth), Shifting (Freq, Circular, Right, Left, Time-Domain), Other (Execute Macro, Set/Add/Multiply Constant, Zero Diagonal, Mirror Image, Derivative, Integral, Shuffle, Sign Changes, Co-Addition, Data Mixing, Save as 1D, shuffles). Each entry inserts a template from a file in `$NMRTXT` and has a `?` help file.
- **NMRPipe Command (`N`):** a Command field, a Functions menu, Execute, Done. Functions insert (texts from the binary): Solvent Filter SOL → `SOL`, Solvent Filter POLY → `POLY -time`, Cosine Bell → `SP -off 0.5 -end 1.0 -pow 1`, Zero Fill → `ZF -auto`, Fourier Transform → `FT -auto`, Extract Left → `EXT -left -sw`, Linear Prediction → `LP -fb`, Phase Correction → `PS -p0 0.0 -p1 0.0`, Hilbert Transform → `HT`, Baseline Correction → `POLY -auto -ord 1`. Execute on a slice was not checked.
- **Peak Detection (`K`):** Peak Table `test.tab` (…), Labels `INDEX` with a Variables menu and Reset; Read, Save, Clear, Edit, Draw, UnDraw; "Current settings require 3.5 Mb of memory."; Dimensions 2; Settings…, Detect, Done. **Detect** ran the built-in ROI detector ("PkROI") and wrote `test.tab` (86 peaks, GDB columns `INDEX X_AXIS Y_AXIS DX DY X_PPM Y_PPM X_HZ Y_HZ XW YW XW_HZ YW_HZ X1 X3 Y1 Y3 HEIGHT DHEIGHT VOL PCHI2 TYPE ASS CLUSTID MEMCNT`, REMARK lines with the settings).
- **Peak Detection Settings:** Filter Command (None), Other Flags (None), Noise (381162, the estimate), Chi2 Threshold 0.0001, High/Low (±1.681e+07, ± First), Contour 1; DDX/DDY/DDZ/DDA and IDX/IDY/IDZ/IDA = 1; IncX…IncA = 0 (full region); Local Noise X/Y/Z/A (off); Sinc Detect (on), Reject Noise Peaks (off); X/Y/Z/A Adj 1.20/1.80/1.80/1.80, Tol 2.00 each, LW 15.00/0.00/5.00/5.00; Save Script, Done.

## 5a. Edit Script and Macro Edit (observed 2026-12-24)

Run with `nmrDraw -process -fid test.fid -in test.fid` on a copy of the `drb2d1` HSQC.

- **Edit Script** is greyed out until Update Script has written the file. It then opens the "Processing Macro" window of Macro Edit (§5) with that script, `nmr_ft.com`, over the panel and half of the plot. Update Script is greyed out while the form is as written.
- **Template menus** (left, from `$NMRTXT/proc.tab`): a right click opens one; a click on an entry puts its text in **exactly at the cursor**, also in the middle of a line, which breaks the script. "4D Input/Output" has no button: its entries, and its name as an entry, are in the menu "3D Input/Output", because the table does not close that one with `<`.
- **Help** opens a window with the help file of the entry inserted last (`nmrPipe.HT.help` after Hilbert Transform).
- **Macro Header** inserts, at the cursor:

  ```text
  #!/bin/csh

  set XP0 =   0.00; set YP0 =   0.00; set ZP0 =   0.00; set AP0 =   0.00
  set XP1 =   0.00; set YP1 =   0.00; set ZP1 =   0.00; set AP1 =   0.00

  set INNAME  = ./test.fid
  set OUTNAME = ./test.fid
  ```

  Both names are the open file.
- **Execute** asks ("nmrTerm -e csh nmr_ft.com", Continue / Cancel) and runs the file on disk in an `xterm`. Unsaved text is neither saved nor mentioned. The plot does not change when the script ends.
- **Save** asks when the file exists ("Please confirm Store as New File … That file exists and has data in it").
- **Clear** empties the text at once. **Done** closes the window; unsaved text is gone without a question, and Edit Script reads the file again.
- Not checked: Kill, Wait Yes, another Command Prefix.

## 6. Actions

- **Estimate Noise (`T`):** sets First to 6 × the noise estimate (1.681e+07 → 2.28697e+06 on `test.ft2`, noise 381162). No window opens.
- **Auto-Process 1D (`p`):** with a FID row shown (`h`), replaces the yellow trace with the processed row, drawn on the same point axis. It pipes the slice through `$NMRTXT/proc1d.com axisName quadMode domain` (or a local `proc1d.com`, or `-proc`), which for a time-domain HN axis runs `SOL | SP -off 0.5 -end 0.98 -pow 2 -c 0.5 | ZF -auto | FT -auto | PS -hdr | EXT -x1 11ppm -xn 5.5ppm -sw`; for other time-domain axes `SP … -c 1.0 | ZF -auto | FT -auto | PS -hdr`; for frequency-domain data the inverse (`HT -auto | PS -inv -hdr | FT -inv | ZF -inv | APOD -inv -hdr`). The log printed `EXT 1 HN`. Arguments, logged 2026-12-19 through a local `proc1d.com` (which nmrDraw prefers to `$NMRTXT`'s): `HN Complex Time` and `15N Complex Time` on a FID row and column, `HN Real Freq` and `15N Real Freq` on a processed `.ft2` (`P1_CLOSEOUT.md` §5.3).
- **Extract 2D HZ (`H`) on a 3D series:** writes the X–Z plane at the current Y to **`ext.dat` in the working folder** (`64x8`, real) and opens it ("2D File: ./ext.dat (64x1)(8x1)"). VZ/HA/VA/ZA are the same for other axis pairs (not run).
- **Peak Detect:** see §5.

## 6a. Phasing workflows (observed)

The user pointed out the two ways nmrDraw is used for phasing; both were then run on the hidden display with `nmrDraw -process -fid test.fid -in …`.

**Before FT: one FID row through Auto-Process 1D**

1. Open the FID (`-in test.fid`). Press `h` (Horizontal 1D) and **left-click a row** of the interferogram: the Y field shows the row (Y = 17) and the raw FID row is drawn in yellow.
2. Press `p` (Auto-Process 1D). The row is replaced by its spectrum from `proc1d.com` (for HN: SOL, SP, ZF, FT, `PS -hdr`, EXT 11–5.5 ppm), still drawn on the plot's point axis. It is unphased.
3. Click **Phasing On**. Set the **pivot** with a left click on the border below the plot (the "Outside: [Phase Pivot]" button): the Pivot field showed 377 (a point of the processed row), and arrows mark the pivot at the top and bottom of the plot.
4. Change P0/P1 with the sliders or fields. The trace re-phases at once, and **the panel's X-axis P0 follows** (row P0 −98 → panel X P0 −98.0). Update Script then writes it into `nmr_ft.com`.
5. Picking another row (left click) shows that row's raw FID; `p` again processes it, and it comes out **with the same P0/P1 and pivot**, so a phase can be checked on several increments.

**After FT: horizontal and vertical slices of the spectrum**

- On the processed 2D (`-in test.ft2`, real data written with `-di`), `h` + click takes a row and `v` + click takes a column. A column is drawn vertically at the right of the plot ("Vertical 1D Plots" is on by default).
- The label at the end of the phasing row names the axis being phased: `H-Axis: HN` for a row, **`V-Axis: 15N`** for a column.
- Phase changes go to **that axis's panel P0/P1**: a column at X = 281 with row P0 = 900 set the panel's **Y-axis** P0 to 900.0 (the peaks flipped, 900 ≡ 180°). A row on the same data set X P0 to header P0 + row P0 (−98 + 300 = 202, §0.1 of the spec).
- The imaginary part is missing in this file (`-di`), yet phasing worked, so nmrDraw rebuilds it for the slice (the wrapper runs with `-nozfht`, so without the temporary zero fill).

**Several slices at once: Append 1D (`a`)**

- `a` keeps the current slice on screen in **green** (the "X-Axis 1D" / "Y-Axis 1D" colour) and the next row or column picked becomes the active **yellow** slice. Worked for FID rows after Auto-Process 1D and for spectrum columns.
- All shown slices share one P0/P1 and pivot: after a change, the green and yellow slices were both re-phased (FID rows at P0 −98 → −88; columns at P0 45).
- **Quirk:** right after an append, P0/P1 changes re-phased neither slice until **Phasing was switched Off and On again**; from then on both followed every change. Seen in both workflows.

**Opening a spectrum with a phase in the row** (2026-12-23, `nmrDraw -in 2d_real.ft2` and `2d_overlay_shift.ft2`, no processing panel)

| Row before | Then | Row after |
| --- | --- | --- |
| P0 60, P1 30, pivot 64, H-Axis | Select File, **another** file, Read/Draw | **0.0, 0.0, 1**, Phasing On; the 1D slice is gone |
| P0 45, P1 20, pivot 50, Phasing Off | Select File, another file | 0.0, 0.0, 1, Phasing **On** |
| P0 45 on a column (`Y-Axis: N15`) | Select File, another file | 0.0, back to **`H-Axis: HN`** |
| P0 60, P1 30, pivot 64 | `r` Read or `R` Read Only, the **same** file | unchanged, slice still shown |
| P0 45, P1 20, pivot 50 | the same file, meanwhile rewritten by a script with `PS -p0 45 -p1 20`, `r` Read | unchanged |
| P0 45, P1 20, Phasing Off | `r` Read, the same file | values unchanged, Phasing On |

So the phase belongs to the file name. spex does the same, except that a re-read of the same file leaves Phasing Off as it is: spex re-reads by itself when a file changes, and that should not re-phase a slice shown raw.

## 6b. Processing panel menus and parameter files (observed for `P1-23`)

Run on 2026-12-16 with `nmrDraw -process -fid test.fid -in test.fid` on the HSQC, an H1-relabelled copy, a 1D FID and the HNCO; one parameter file and script per menu entry, kept as fixtures in `crates/spex-runner/tests/data/proc_parm/` (README there).

- **Only changed fields are passed.** nmrDraw runs `basicFT%d.com -in … -out … [flags] -append -list -noexec`, passing a flag only for a field that differs from **its own panel default**, plus `-xEXTX1/-xEXTXN` always. Other Options go first on the command line.
- **Panel defaults depend on the X label.** HN data: Solvent Filter `1 SOL`, Baseline `5 ord=4`, Region 3%–47%. Other data (H1): Solvent `0 Auto`, Baseline `0 None`, Region 0%–100%. Entry 5 on HN data passes nothing (so the script has `POLY -auto`), on H1 data `-xBASEARG POLY,auto,ord=4`.
- **Menu indices** (written `<index> <text>` in `procParm.txt`): Solvent `0 Auto, 1 SOL, 2 POLY,time, 3 NULL`; Baseline (every axis, and `xBASE_FT1_VAL`) `0 None, 1 ord=0, 2 ord=1, 3 ord=2, 4 ord=3, 5 ord=4`; LP mode `0 fb, 1 f, 2 b, 3 mir`; FT `0 None, 1 neg, 2 alt, 3 neg,alt`; NUS-Style Extrapolation `0 None, 1 IST, 2 RIST, 3 SMILE, 4 HMSIST, 5 NESTA, 6 MAXENT` (flags `-nusZF -ist`, `-ist -retain`, `-smile`, `-hmsIST`, `-nesta`, `-maxent`; the output becomes `ist.ft2`, `rist.ft2`, `smile.ft2`, `hms_ist.ft2`, `nesta.ft2`, `maxent.ft2`).
- **Solvent `3 NULL` passes nothing**, so on HN data the script keeps basicFT's `SOL` (a quirk; spex writes `-xSOL NULL`'s meaning, no filter).
- **LP `mir`** passes `ps90-180` when that axis's P1 is 180 (seen with P0/P1 -90 180 and -45 180), else `ps0-0` (0 0, 90 0, -90 0, -180 360). LP is always passed as `-yLP mode,ord=N` (order default 8). With LP on, the output becomes `lp.ft2` (2D) or `lp/test%03d.ft3` (3D).
- **Labels:** FT checkboxes are "Reverse (-neg)" and "Rotate Halves (-alt)". The 2D panel has no Y baseline menu; a `yBASE_VAL` in a file read is ignored. The 3D panel adds Show XY/XZ/YZ/Strips, the Z axis, Z LP and "Exchange Y and Z Axis" (`yzFlag 1` → `-yz`); its script ends with `/bin/rm -rf ft2` and `proj3D.tcl -in ft/test%03d.ft3 -axis -outDir ftproj`.
- **1D panel** shows SP 0.95/2 and first point 0.0 but passes none of them, so basicFT1's own defaults (0.5/1, `-c 1.0`) apply.
- **Region ▷ presets** (12): 0%–100%, 0%–50%, 3%–47%, 50%–100%, 53%–97%, 0%–5.0ppm, 11.5ppm–5.5ppm, 10.5ppm–5.5ppm, 3.5ppm–0.0ppm, 3.5ppm–-1.0ppm, 3.5ppm–-1.5ppm, 3.5ppm–100%. **P0/P1 ▷ presets:** X `0 0, Auto 0, 90 0, -90 0, -90 180, -45 180, -135 180, -180 360`; Y the same without Auto. X P0 Auto is saved as `xP0 Auto`.
- **Parameter files:** Save Parameters reports "Saved 72 Entries", Read Parameters "Read 71 Entries" (VERSION is not counted). The Read chooser has no file-name field (typing the folder path and Return refreshes its list). After Read or Save, the status line says "Parameter Output: procParm.txt", but **Update Script does not rewrite the file** in 12.6 (spex writes it on Update once a file is set, as the status line promises). Settings ▸ FT Script renamed the script Update writes (`my_ft.com`). spex takes a file's `ftScriptName` on Read, except nmrDraw's default `nmr_ft.com` (spex keeps `nmrproc.com`).
- One child process core-dumped once during the probes; nmrDraw itself kept running.

## 6c. NUS modes and Auto Process 1D (probed for `P1-32`, 2026-12-19)

Fixtures are in `fixtures/nmrdraw-probes-2026-12-19/` (README there). spex writes the same files; the tests are named in `P1_NUS.md` §0.2.

- **NUS mode, Save Parameters:** `NUS_FLAG 1` comes right after `VERSION`, `nusScriptName` after `ftScriptName`, and `NUS_RECON_VAL <i> <IST|RIST|…>` after `EXTRAP_VAL`. In this mode `EXTRAP_VAL` is the Extrapolate checkbox (`1`/`0`), not the normal panel's method index. Update does not rewrite the file.
- **NUS mode, X baseline:** `nmr_nus.com` passes `-xBASEARG_FINAL POLY,auto,ord=N`, while `nmr_ft.com`'s comment has `-xBASEARG`.
- **Resampling mode (`-resample`):**
  - Both scripts start with `resampleNMR.com -in test.fid -sample nuslist_us -out nus.fid -mask mask.fid`. The FT script processes `nus.fid` (the subsampled data, not reconstructed) into `test.ft2`.
  - Start-up writes `resample.log` (`resampleNMR.com`'s stderr) and `profY.dat` (`nusExpand.tcl`'s sampling profile; see `P1_NUS.md` §0.2).
  - With Extrapolate off, the output is `ist_nonuszf_us.ft2`.
- **Auto Process 1D:** before `$NMRTXT/proc1d.com`, nmrDraw runs a `proc1d.com` from the working folder, with `<axis label> <Complex|Real> <Time|Freq>`. For example, `HN Complex Time` on a FID row and `15N Real Freq` on a processed column. spex passes the same (test `proc1d_passes_nmrdraws_arguments` in `spex-service`).

## 6d. The `bruker` window and bad values (observed 2026-12-24, NMRPipe 12.6)

- **Layout:** Spectrometer Input, Output Template, Output Script and Other Options on the left; protocols, Dimension Count, 2D Mode, Intensity Scale and Temperature on the right; rows of choices for Digital Oversampling Correction (During Conversion `-DMX`, During Processing `-AMX`, the default), Chemical Shift Calibration (From H2O and Temperature, the default, or From O1/BF1) and, for a series, Pseudo-ND Loop; then the table of axis parameters, each entry with a menu of common values. The button of the next step is green.
- **Yellow entries** after Read Parameters: the centers of all axes, and Spectral Width and Observe Freq of all but X.
- **The value menus** (`nih.tcl`, printed from its lists; the same list for every axis). They start with general values and are filled from the parameter files by Read Parameters:
  - Spectral Width: `1/(2*INk)`, then `1/(1*INk)`, for each increment the pulse program uses (only the last one of a line); then `SW_h` of `acqus`, `acqu2s`, …
  - Observe Freq: `SFO1`–`SFO8` of the channels that are on, then `SFO1` of `acqu2s` and `acqu3s` when their `FnMODE` is not 0 (`acqu4s` is left out, by an oversight in the file). Choosing one also sets the center that belongs to it and the label.
  - Center Position: `H2O`; the direct center `(User)`; water at the temperature; the center of each of those frequencies calculated from the direct one; then `O/BF` as the spectrometer had it.
  - `varian` does the same with `sw…`, `sfrq`/`dfrq…` and `tof/sfrq+5`, and fills in channels that `procpar` does not have with copies of others.
- **`bruker` checks nothing.** With `7500.abc` as a spectral width its script stops after the MODE row, and can be saved and run.
- **`bruk2pipe` checks little.** Exit status 0 and a wrong header: a spectral width of `0` or `7500.abc`, an observe frequency of 0, `H2O` as center, a filter value that is no number. More valid points than half the total: X is padded with zeros. Sizes beyond the end of the file: `Error Reading Input` and status 1; at the head of a pipeline (3D data, or with an intensity scale) the pipeline then waits for ever. A missing input or a size that is no number: the same.

## 6e. The strip window (observed 2026-12-30, `nmrDrawStrips.tcl`, `scroll.tcl` 2025.346)

- **What it opens.** `scrollMaster.com` takes every cube `test%03d.ft3`, `spec%03d.ft3` or `%04d` in the folders beside the script, picks `hn.proj.tab` in the first one's projection, and shows for each peak the HN and 15N strip of every spectrum, each with a first level of 10%.
- **The wheel is the first contour level**, ×1.3 up and ÷1.3 down, of the *selected* peak in the *selected* spectrum: both views of it, nothing else. It counts anywhere over the selected peak, also over the axis below the strips, and does nothing over another peak or the scroll bar. The height is kept for each peak and spectrum. There is no vertical zoom.
- **Selecting.** A click on the axis names under a strip (`HN`, `15N`) selects its peak and spectrum: the names turn green, the bar below white.
- **Layout.** Strips of 40 pixels with 3 between views, 9 between spectra and about 45 between peaks. Each peak has a base line of its own; there are no lines at the sides.

## 7. Related NMRPipe files (from files, not nmrDraw features)

- `$NMRTXT/aph.M`, `aph1D.M`, `autoP0.M`, `aph1DRMS.M`, `aphP1_1D.M`, … are nmrPipe `MAC` macros for per-slice auto-phase (P0 grid search maximising sum or minimum). They are used by `ezProc1D.tcl`, `autoProc.tcl` and other Tcl tools, **not by nmrDraw**.

## 8. Not checked

1D Location and 2D Location output, P1 with a pivot on a vertical slice, `#` Delete 1D with appended slices, 1D/2D Toggle, Axis Toggle, Draw All Planes, Write with a 1D shown, Close Pipe, Shell Command, Calibrate Apply/Save, Hard Copy Execute, Peak Edit, Read Only, Previous Data, Raise Panel, mouse buttons on the border in 1D modes (scale, offset, pivot), and 4D data (the 4D processing panel included: spex's 4D form follows `basicFT4.com` itself).
