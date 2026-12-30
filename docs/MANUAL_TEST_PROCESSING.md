# Manual test: Phases 1–3 (processing, NUS, peaks, overlays, strips, export, fitting & viewers)

This walkthrough verifies Phase 1, Phase 2, and Phase 3 workflows end to end on
the real Bruker datasets in `test-data/` (`drb2d1` N-HSQC, HNCO, HNcaCO, HNCACB,
HNcoCACB, `NUS/HNcocaCB`, `titr`, `t1`, `dosy`, `acme`) and the committed Phase 3
golden fixtures in `fixtures/golden/`. Each step states what you should see.

spex drives verified 64-bit NMRPipe CLI tools (`bruk2pipe`, `nmrPipe`,
`xyz2pipe`, `pipe2xyz`, `phaseNMR`, `addNMR`, `seriesTab`, `nlinLS`, `modelXY`,
`pcaNMR`, `imClassify`) and replaces `nmrWish` helpers in NUS and extraction
scripts with its own 64-bit `spex-nus` stand-in binary. Phase 2 (peaks,
chemical-shift calibration, multi-spectrum overlays, 3D/4D strip plots, 1D/2D
projections, and SVG/PDF/EPS vector export) and interactive Phase 3 viewers
(XY plotting, curve previews, DOSY, IP/AP/RDC, COSY ACME, ROI/PCA) run natively
in Rust + WASM + WebGL2/TypeScript with zero 32-bit or `nmrWish` dependencies.

## The screen

- **Menu bar:** `File`, `Draw`, `1D`, `Mouse`, `Peak`, `Proc` (each item shows
  its nmrDraw key).
- **Tab row:** **`Spectrum` | `Overlay` | `Strips` | `Table` | `Series` | `Coupling` | `Stack`**,
  with the open file at its right end.
- **Command row:** X/Y/Z/A positions with a unit menu (`pts`, `Hz`, `ppm`),
  then the contour levels, `Pos`, `Neg`, `Colours…`, `Full`, `Light` and
  `Projections`.
- **Phasing row:** `$` or `Proc ▸ Phasing row`.
- **Processing panel:** on the left (`Ctrl+Shift+P` or `Proc ▸ Processing Panel`).
- **Floating windows / dialogs:** Peak Detection (`Peak ▸ Peak Detection…`),
  Calibrate Axis (`C` or `File ▸ Calibrate Axis…`), Print/Export (`P` or
  `File ▸ Print/Export…`), and 2D/1D Settings.
- **Dock:** at the bottom, with `Script`, `1D trial`, and `Job log` tabs.
- **Status bar:** the open file, messages, job status, the mouse mode, the
  cursor's position with axis names and intensity, `? Shortcuts`, and the key
  map (`Keys`), which is remembered.

## 0. Set up a working copy

Conversion, processing, calibration, and `.tab` editing write files beside the
data, so always work on copies in `~/spex-try` and leave `test-data/` untouched:

```bash
mkdir -p ~/spex-try/hsqc ~/spex-try/hnco ~/spex-try/hncaco ~/spex-try/nus ~/spex-try/t1
```

```bash
cd ~/Documents/spex/test-data
cp drb2d1/N-HSQC/{acqus,acqu2s,ser} ~/spex-try/hsqc/
cp drb2d1/HNCO/{acqus,acqu2s,acqu3s,ser} ~/spex-try/hnco/
cp -r drb2d1/HNcaCO/{acqus,acqu2s,acqu3s,ser,ft,ftproj} ~/spex-try/hncaco/
cp NUS/HNcocaCB/{acqus,acqu2s,acqu3s,ser,nuslist} ~/spex-try/nus/
cp t1/{acqus,acqu2s,acqu3s,ser,vdlist,pulseprogram} ~/spex-try/t1/
cp -r titr ~/spex-try/
cp -r hsqc ~/spex-try/varian-hsqc
```

*(Optional, for the 7-point ligand titration overlay in §5)* Pre-convert and process `~/spex-try/titr` once with NMRPipe so `titr/ft/test001.ft2` (0 µM) through `titr/ft/test007.ft2` (1300 µM) are ready:

```bash
cd ~/spex-try/titr && ./conv.com && ./proc.com
```

*(Also copied into `test-data/` for upcoming Phase 3 & 4D verification: `methyl4d`, `t1`, `dosy`, `acme`, `blend`, `jmod`, and Varian `hsqc`.)*

Start `spex-server` on `~/spex-try` with NMRPipe connected (terminal 1), then
start the web app (terminal 2) from the repository root:

```bash
SPEX_DATA_ROOT=$HOME/spex-try SPEX_NMRBASE=/softwares/nmrpipe cargo run -p spex-server
```

```bash
pnpm dev:web
```

Open <http://localhost:5173/?workspace=conversion>. Paths typed in the app are
relative to `~/spex-try`.

---

## 1. 2D HSQC: conversion, FT, and phasing

**Convert**

1. Directory: click **Browse…**, enter `hsqc/`, and click **Choose** (the parameters are read at once) — or type `hsqc` and click **Read Parameters**.
   - The table shows X `HN` DQD, `1024 / 512`, and Y `15N` Complex, `512 / 256`.
   - CAR is `4.740` for X and `116.541` for Y (water at 301.46 K).
   - The preview ends with `| nmrPipe -fn MULT -c 9.76562e-01` and `-out ./test.fid -ov`.
   - The page is laid out as NMRPipe's `bruker` window. As there, entries that were worked out from other parameters (the centers; the other axes' widths and frequencies) are yellow.
   - Type `7500.abc` into X **Spectral Width**: the entry turns red, a line below says why, and **Save Script** and **Execute Script** are grey. Give Y `1024` **Total Points**: the line names the size that fits the file. **Reset** brings everything back.
   - **Temperature** `310` moves the centers of both axes; **During Conversion** changes `-AMX` to `-DMX`.
2. Click **Execute Script**. The Job log streams `bruk2pipe` output and finishes with exit status `0`.
3. Click **Open Result**. You return to the `Spectrum` workspace with `hsqc/test.fid` open.
   - Axes are in points, and the FID is a Dot Plot (blue positive, grey negative) with nmrDraw's Plus, Minus and First (`10`, `10`, `62190.1`). Y counts to 512: both rows of each complex pair are shown. `i` shows it as a grey image, `d` as contours, `D` as dots again.
   - `Draw ▸ Light theme` changes the page and the plot, and is still set after a reload.
   - The title reads `2D, Plane: ./hsqc/test.fid (512x2)(256x2)`.

**Process**

4. The processing panel on the left starts from defaults (the pill under the buttons says **Not written yet**).
   - X axis: `SOL` on, `SP` `0.5 / 0.95 / 2`, `EXT` `3%` to `47%`, baseline on.
   - Y axis: `SP` `0.5 / 0.95 / 1`.
5. Set X Phase P0 to `-98.0`, and Y FT to `-alt`.
6. Click **Update**. `nmrproc.com` is written; **Edit** shows it in the `Script` tab.
7. Click **Execute**. The sign on the `Job log` tab turns from running to ✓; the dock stays as it is. `Ctrl+J` opens it: the log has one line for each stage, and **Raw output** shows what NMRPipe printed.
8. Click **FT** in the switch **FID | FT**. `hsqc/test.ft2` opens.
   - Axes are in `ppm`. High ppm is on the left (`1H`) and at the bottom (`15N`).
   - The cursor readout matches expected backbone amide shifts.

**Phase and rerun**

9. Press `h`, click a row with peaks, then press `$` (`Proc ▸ Phasing row`) and drag P0 and P1.
   - The phasing row reads `H-Axis: HN` and re-phases at 60 FPS without lag.
   - The phasing row is relative to the opened spectrum: the panel's X P0 displays header phase + row P0.
   - Opening another spectrum sets the row back to P0 0, P1 0 and the pivot to the first point; the panel and the script keep their P0. Reading the same file again keeps the row.
10. **Update** and **Execute** again. The 2D contour view reloads automatically when `test.ft2` is atomically replaced, preserving zoom/camera state.
11. Optional: open **1D trial** on `test.fid`, click **From script**, tweak `SP` `pow`, and click **Run trial** to overlay only that single processed row.

**Auto P0**

12. With X P0 set to `0.0` in the script (**Update**, **Execute**, **FT**), press `h`, click a row, open the phasing row, and click **Auto**.
    - A popover shows the P0 found and its objective curve; **Auto (NMRPipe)** runs `basicAutoPhase.com` on `test.fid` and agrees within one step (`~ -98°`).
13. In the panel, select `Auto 0.0` from X Phase's `▷` menu, then **Update** and **Execute**.
    - `nmrproc.com` uses ``set xP0 = (`basicAutoPhase.com …`)`` and `PS -p0 $xP0`.

### 1a. Phasing workflows (`proc1d`, columns, appended slices)

1. Open `hsqc/test.fid`, press `h`, click row `17`, and press `p` (`1D ▸ Auto-Process 1D`).
   - The raw FID trace turns into the processed `HN` spectrum (`11` to `5.5` ppm).
2. Press `$`, click the border below the plot under a peak to place the pivot (arrows mark top/bottom), and drag P0 to `-98`.
3. Click row `34` and press `p`: the new row inherits P0, P1, and pivot.
4. Switch back to `hsqc/test.ft2` (**FT** button), press `v`, click a column through a peak (`V-Axis: 15N`), press `a` (`1D ▸ Append 1D`) across 3–4 columns, and drag P0/P1:
   - All appended green traces and the active yellow trace re-phase together smoothly.
   - Press `#` (`1D ▸ Delete 1D`) to clear all slices.

### 1b. 2D NUS Resampling & Compare pane (`P1-30` / `P1-32` / `P1-33`)

1. Open `hsqc/test.fid`. In the Processing Panel mode selector, switch to **NUS Resampling**.
   - spex creates `nuslist_us`, `nus.fid`, `mask.fid`, `resample.log`, and `profY.dat`.
2. In the resampling schedule editor, set sampling density (e.g., `50%`), resample, then click **Update**.
   - `nmr_ft.com` and `nmr_nus.com` both start with `resampleNMR.com ...`.
3. Run **Execute FT** (produces subsampled `test.ft2` plus spex's full-data reference `full_test.ft2`) and **Execute NUS** (runs `ist2D.com` with `spex-nus` stand-ins to produce `ist_us.ft2`).
4. Open `ist_us.ft2` and click **Compare**:
   - A side-by-side compare pane opens (`full_test.ft2` vs `ist_us.ft2` or subsampled `test.ft2`), sharing contour ramps/levels and tracking pan/zoom imperatively.

### 1c. Script editor (`SCRIPT_EDITOR.md`)

1. **Edit Script** (or `m`) opens the editor over the plot with the script. On the left are nmrDraw's menus, from your NMRPipe.
2. Clear, then **Macro Header**; add **2D Input/Output ▸ Read FID**, a window, **Fourier Transform** and **Write FT2** one after another. Each goes on a line of its own below the last. **Help** follows the function on the cursor's line.
3. Change the file names to `$INNAME` and `$OUTNAME`, then **Execute**: the script is saved and runs, and the log opens below.
4. **Dock** moves the editor below the plot: phase a row and see the `PS` line change. **Window** moves it back.
5. **Done** with unsaved text, then `m`: the text is still there.

---

## 2. 3D HNCO: conversion, 3D FT, and plane extraction

1. `File ▸ Convert spectrometer data…`, Directory: `hnco`, then **Read Parameters**.
   - X `HN` `1024`, Y `15N` `40` (**Echo-AntiEcho**), Z `13C` `132`; CAR `4.740 / 116.541 / 176.167`.
2. Click **Execute Script** (`fid/test001.fid` … `fid/test132.fid`), then **Open Result**.
   - Step Z planes with `PageUp` / `PageDown`, mouse wheel, or the `Z` field.
3. In the processing panel, set X Phase P0 to `92.0`, click **Update**, then **Execute** (~1 min, exit `0`), and click **FT**.
   - `hnco/ft/test%03d.ft3` opens in ppm; `13C` CO peaks appear near `170–180` ppm as you step Z.
   - **XY**, **XZ** and **YZ** in the panel's switch open `ftproj/proj*.dat`.
   - `Draw ▸ Plane XZ` / `Plane YZ` view orthogonal slices of the 3D cube directly. The mouse wheel, `PageUp` / `PageDown` and the `Z` field then step along the axis not shown (Y for XZ, X for YZ), which the title names.
   - Optional: enable **One Plane Only** (`XY` or `XZ`) in the panel on `fid/test%03d.fid` to test fast single-plane trial processing (`ext_xy.com` / `ext_xz.com` via `spex-nus`).

---

### 2a. Pseudo-3D series: T1 relaxation (`P1_FOLLOWUPS.md`)

`t1` is a series of ten 2D planes recorded as a 3D, with the delay as the inner loop.

1. `File ▸ Convert spectrometer data…`, Directory: `t1`, then **Read Parameters**.
   - The form says `bruker → bruk2pipe, pseudo-3D`.
   - X `HN` `1024 / 512`, Y `Tau` Real `10 / 10`, Z `15N` Echo-AntiEcho `128 / 64`; CAR `4.773 / 0.000 / 120.102`.
   - **Pseudo-3D Loop** is `Inner (Y)`, and **Tau Values** has the ten delays of `vdlist` in ms: `20 60 100 200 600 800 1200 20 60 600`.
   - The preview exchanges the axes (`TP`, `ZTP`, `TP`) and ends with the loop that puts the planes in order.
2. Click **Execute Script**, then **Open Result**.
   - `fid/test001.fid` … `fid/test010.fid` are in order of delay: 20, 20, 60, 60, 100, 200, 600, 600, 800, 1200 ms.
   - The processing panel has **Pseudo-3D** ticked.
   - The FID opens at Z `1`, the shortest delay, as in nmrDraw.
3. Click **Update** and **Execute**, then **FT**. `ft/test%03d.ft2` opens, also at Z `1`: ten ¹H–¹⁵N planes. Phase X as in §1.
4. Do the same with a relaxation or CEST series of your own. Without a delay list the planes are numbered `1 … N`; type the values into **Tau Values**, one for each plane.
5. Optional: run the `fid.com` that NMRPipe's `bruker` writes for the same data in the script editor (`m`). It ends with `sortPlanes.com` and gives the same planes.

---

## 3. 3D NUS HN(CO)CACB: expansion and IST / SMILE reconstruction (`P1-28`–`P1-33`)

1. `File ▸ Convert spectrometer data…`, Directory: `nus`, then **Read Parameters**.
   - Sizes `2048 / 48 / 220`; input `./ser_full` (expanded automatically before `bruk2pipe`, with zero `nusExpand.tcl` / `nmrWish` call).
2. Click **Execute Script**, then **Open Result**.
   - `ser_full` (`86,507,520` bytes) and `fid/test001.fid` … `fid/test220.fid` (plus `mask/test%03d.fid`) are written, and the workspace opens in **NUS mode**.
3. Choose reconstruction method (**IST** or **SMILE**), adjust iteration/threshold settings if desired (e.g., fewer IST iterations for a quick smoke test), click **Update** (`nmr_nus.com`), and click **Execute NUS**.
   - Verify the job finishes with exit `0` using only 64-bit NMRPipe binaries and `spex-nus` stand-ins (`nmrWish` is never invoked).
   - Open the reconstructed `ist/test%03d.ft3` (or `smile/test%03d.ft3`) and step Z planes.
4. **Settings…** (the gear in the panel's header) ▸ "…" beside **NUS Mask**: choose any plane, such as `mask/test002.fid`. The field shows its series, `mask/test%03d.fid`. In the desktop app the system's dialog opens in the script's folder.
5. **Settings…** ▸ **Save Parameters…**, then open a FID that has no mask beside it (`hnco/fid/test%03d.fid`), set **Parameter file** to the file just saved (`nus/procParm.txt`), and click **Read Parameters…**. The panel goes to NUS mode with the saved method, and **NUS Mask** and **NUS Schedule** show the default names.

---

## 4. Peak picking, `.tab` editing, and chemical-shift calibration (`P2-01`)

1. Open `hsqc/test.ft2` in the `Spectrum` workspace.
2. Open `Peak ▸ Peak Detection…` (Peaks panel).
   - Click **Estimate** (or keep the `6–10×` noise threshold), leave `Pick negative` unchecked (or check it for folded/aliased negative peaks), and click **Pick Peaks**.
   - Crosshair markers appear on all detected HSQC peaks in WebGL2, with peak rows listed in the Peaks table.
   - Toggle **Labels** (`L` in Peak Edit mode or the checkbox) to show/hide HUD assignment labels.
3. Click **Peak Edit Mode** (or `Mouse ▸ Peak Editing`):
   - **Select:** click a peak marker on the canvas; the matching row highlights in the table (and clicking a table row highlights the marker).
   - **Move (hot path):** drag a peak marker slightly off-center and release — the marker follows the pointer at 60 FPS with zero UI lag, then snaps via parabolic sub-pixel centering to the local extremum.
   - **Insert:** click an unpicked minor peak on the canvas to insert and auto-center a new peak row.
   - **Relabel & Delete:** edit an `ASS` cell in the table (e.g., `G12HN-N`), press `Delete` on a selected noise peak, and test **Undo** / **Redo**.
4. Set path to `hsqc/peaks.tab` and click **Save `.tab`**.
   - Verify `~/spex-try/hsqc/peaks.tab` on disk has canonical NMRPipe GDB headers (`VARS`, `FORMAT` matching `INDEX X_AXIS Y_AXIS DX DY X_PPM Y_PPM X_HZ Y_HZ XW YW XW_HZ YW_HZ X1 X3 Y1 Y3 HEIGHT DHEIGHT VOL PCHI2 TYPE ASS CLUSTID MEMCNT`).
   - Click **Load `.tab`** to confirm round-trip reload.
5. **Chemical-shift calibration (`FDORIG`):**
   - Select a reference peak (or press `C` / `File ▸ Calibrate Axis…`).
   - Enter a shifted **True ppm** (e.g., add `+0.050` ppm on `HN`), observe the live `ΔORIG (Hz)` preview, and click **Apply Calibration**.
   - Confirm `hsqc/test.ft2` reloads automatically with the shifted ppm axis (the open view never fails), and the dialog displays the exact equivalent `sethdr` command (`nmrproc.com` is untouched).
   - Repeat once on 3D `hnco/ft/test%03d.ft3` (shift `13C` by `+0.10` ppm) and verify all 132 plane headers update atomically (`Updated 132 file(s)`).

---

## 5. Multi-spectrum 2D overlay (`P2-02`)

1. Switch to the **Overlay** workspace with the **`Overlay`** tab under the menu bar (or from `Spectrum`, open `hsqc/test.ft2`, choose `1D ▸ 1D Location ▸ Select Plane 1`, then open `hnco/ftproj/projXY.dat` and choose `Select Plane 2`).
2. Add layers in the left layer stack:
   - **Heterogeneous size/SW test:** `hsqc/test.ft2`, `hnco/ftproj/projXY.dat`, and `hncaco/ftproj/projXY.dat` (or `hsqc/ist_us.ft2` from §1b).
   - **Real ligand-titration CSP overlay:** `titr/ft/test001.ft2` (0 µM), `titr/ft/test004.ft2` (275 µM), and `titr/ft/test007.ft2` (1300 µM) — peaks visibly walk across the HSQC in distinct layer colors.
3. Verify ppm-space alignment & layer styling:
   - Despite different matrix sizes and sweep widths between the 2D HSQC and the 3D `projXY.dat` projections, amide peaks align in `1H` / `15N` ppm space as you pan and zoom.
   - Change each layer's color palette, positive/negative visibility, contour `First` multiplier (`×` / `÷` or slider), and opacity; drag cards in the layer list to change draw order.
   - Move the cursor across a peak: the status bar shows `(1H, 15N) ppm` alongside the intensity sampled from every visible layer.
4. Switch zoom mode from **Linked (overlaid)** to **Independent (side-by-side)**:
   - Each spectrum renders in its own viewport pane while a linked ppm crosshair tracks across panes as you move the mouse.
5. Click **Session…** to copy/save the overlay JSON configuration, remove a layer, and reload the JSON session to verify full state restoration.
6. Optional negative check: try adding a `projXZ.dat` (`1H`–`13C`) onto an `1H`–`15N` overlay and confirm spex rejects or warns on nuclei mismatch.

---

## 6. 3D/4D strip plots, two views and compared spectra (`P2-03`)

1. Open 3D `hnco/ft/test%03d.ft3` in `Spectrum` and click **Strips** in the left Processing Panel. The strips load at once, also when a projection was on the plot: for each peak of the HN/¹⁵N projection the `HN` and the `15N` strip side by side, with their ppm below. The line under the toolbar says that the peaks were written to `hnco/hn.proj.tab`, or found there.
2. Now with a table of your own. Set:
   - **Root .tab:** `hsqc/peaks.tab` (saved in §4)
   - **Axes:** `XZ` (`HN` strips × full `13C` vertical axis at each peak's `15N` plane), **HN width (ppm):** `0.4`
   - Click **Load Strips**. Empty **Root .tab** and load again: `hn.proj.tab` is back. **Pick Peaks** asks before it replaces that file.
3. Verify virtualized strip grid & navigation:
   - Scroll horizontally across all strips: scrolling stays smooth at 60 FPS with bounded GPU memory, and a zoom of the vertical axis (Ctrl+wheel) stays.
   - The wheel over a strip raises or lowers the first contour of that peak in that spectrum only; its factor shows at the name. **Same levels** undoes it.
   - Move the mouse vertically over any strip: a horizontal `13C` ppm match line spans across all visible strips so matching carbonyl chemical shifts line up visually.
   - Test **Sort** (`X_PPM`, `Y_PPM`, `ASS`, `INDEX`) and the filters (`ASS` substring or `X_PPM` range).
4. **Processed versions side by side:** process the same experiment again with linear prediction or a NUS method (`lp/`, `smile/`, `ist/`) and click **Load Strips**. Each peak shows the strips of every version, named above in its colour; the check boxes at **Compare** leave one out.
5. **Backbone walk with a second spectrum:**
   - At **Compare**, enter `hncaco/ft/test%03d.ft3` and click **Add**.
   - Confirm each amide anchor now shows interleaved `[HNCO (i−1), HNcaCO (i, i−1)]` strip columns side by side for sequential backbone comparison.
   - *(Optional)* If you also process `drb2d1/HNCACB` and `drb2d1/HNcoCACB`, repeat it with `HNCACB` + `HNcoCACB` (`Cα`/`Cβ` strips).
6. **Jump to 3D plane:** click a strip and confirm spex switches back to `Spectrum` at that peak's `Z` plane, or at the height clicked when the table has no Z.

---

## 7. 1D edge projections and publication vector export (`P2-04`)

1. In `Spectrum`, open `hsqc/test.ft2` and zoom into a crowded amide region.
2. Choose `Draw ▸ 1D Edge Projections`:
   - Top (`1H`) and left (`15N`) 1D skyline projection traces appear along the viewport edges and stay locked to the 2D ppm camera during pan and zoom.
   - Open `hnco/ft/test%03d.ft3` with `1D Edge Projections` still ticked and step `Z` with `PageUp`/`PageDown`: both edge projections update smoothly without stalling plane stepping.
3. Press `P` (`File ▸ Print/Export…`) on `hsqc/test.ft2` (with peaks from `hsqc/peaks.tab` visible and edge projections on):
   - Verify the live vector preview renders contours, axis frame, tick marks, labels, peak crosshairs/assignments, and top/left 1D edge projections.
   - Download **SVG**, **PDF**, and **EPS**:
     - Open the **PDF** in a PDF viewer (Evince / Okular / Chrome / Illustrator) at `800%` zoom: contours and text (`Helvetica`) must remain crisp vector geometry (no raster blur) with high ppm at left and bottom.
     - Open the **SVG** in a browser or Inkscape and verify clean grouped `<path>` contour polylines.
4. Switch to **Overlay** (with 2–3 spectra loaded) and click **Export…**:
   - Export a multi-layer **PDF** / **SVG** and verify every visible layer's distinct contour color ramp is preserved in vector form.

---

## 8. Table & XY Plot inspector (`P3-01`, `plotTab.tcl`)

*(§8 to §11 say which example each workspace opens by itself. That is so only in development, with `pnpm dev:web` or `tauri dev`. An installed app starts these workspaces empty: choose the files yourself.)*

*(To test Phase 3 workspaces on the committed golden datasets, you can either copy `fixtures/golden/{relaxation.tab,series_fit,ipap,imagestack}` into `~/spex-try/` or point `SPEX_DATA_ROOT=$PWD/fixtures/golden`.)*

1. Click **`Table`** in the top-right workspace switcher (or open `/?workspace=plotTab&tab=relaxation.tab`).
2. Confirm `DELAY_MS` (X), `INTENSITY_G12` (Y), and `DINT_G12` (error bars) render in the WebGL2 XY plot alongside the virtualized GDB grid and per-column summary statistics (`min`, `max`, `mean`, `std`, `median`).
3. Toggle **Fit overlay** to `Exponential`: confirm the fitted curve (`amp ≈ 1000`, `rate ≈ 0.00145`, `R²`) overlays cleanly on the scatter points.
4. Drag a brush rectangle over the first 4 points on the plot:
   - Dragging stays smooth at 60 FPS with zero React commits; releasing highlights the matching 4 rows in the grid.
   - Clicking a row in the grid highlights the corresponding point on the plot.
5. Edit a numeric cell in the grid, test **Save `.tab`**, and export the plot as **SVG / PDF / EPS** via the vector export buttons.

---

## 9. Relaxation cards, 1D lineshapes, & 2D DOSY (`P3-02`)

1. Click **`Series`** in the workspace switcher (or open `/?workspace=seriesFit`).
2. **Relaxation Cards (`showEvolve`):**
   - Loads `series_fit/nlin.tab` (12 peaks × 8 delays) and renders 6 cards per page (`Page 1 / 2`) with measured points, error bars, fitted curves, and residuals strips.
   - Click **Next ▶** (or press `ArrowRight` / `PageDown`) to step to `Page 2 / 2` (cards `#7`–`#12`).
   - Switch **Sort** to `Rate R (desc)` and confirm the fastest-decaying peak (`#12 R53`, `R ≈ 1.85 s⁻¹`) moves to the top-left of Page 1.
   - Switch **Model** between `Exp Decay (2p)`, `Exp Decay (3p)`, `Exp Recovery (3p)`, and `Bi-Exp (4p)` and verify curves re-fit live via WASM.
   - Change **Delays** to three numbers and press Enter: the status says the table has 8 series columns.
   - **On your own series:** open **Fit with NMRPipe**, give the **Planes** (`ft/test%03d.ft2`, or file names separated by spaces), a **Peaks** table, and one delay per plane; click **Measure and fit** with each **Intensities** choice. Every card should say `modelXY` and show an error bar; `nlin.tab` and `decay.tab` land in `spex_fit/` beside the peak table. **Fit this table** runs only `modelXY` on the table shown.
3. **1D Lineshapes (`sim1D`):**
   - Click **1D Lineshapes**, adjust a peak's `Center` or `FWHM`, and verify the dashed component curves and solid total spectrum update live.
4. **2D DOSY (`dosyView`):**
   - **Spectrum**, **Gradients** (one b value per row) and **D max** take your own data.
   - Click **2D DOSY**: loads `series_fit/dosy_2comp.ft2` + `series_fit/dosy_b.txt`, renders the pseudo-2D `(ppm, D)` heatmap, and lists the two recovered diffusion components (`~6.4 ppm, D ≈ 1.85` and `~2.6 ppm, D ≈ 0.42`).

---

## 10. IP/AP coupling, RDCs, & COSY ACME (`P3-03`)

1. Click **`Coupling`** in the workspace switcher (or open `/?workspace=coupling`).
2. **IP/AP & RDC (`ipap.tcl`):**
   - Loads `ipap/sum_iso.ft2` (blue) and `ipap/dif_iso.ft2` (red) with 5 auto-paired amide doublets and yellow pairing brackets (`G12`, `A18`, `L24`, `V31`, `K40`), plus computed RDCs from `sum_aln.tab`/`dif_aln.tab`.
   - Toggle **Order** between `Sum − Dif` and `Dif − Sum` and confirm $J$ signs flip cleanly.
   - On row `V31`, change the **DIF Partner** dropdown to `#6 V31_alt` (decoy peak): confirm `V31 *` updates to `J ≈ 108 Hz` and the bracket moves on the canvas.
   - Click **Export `.tab`** and verify `ipap/rdc_export.tab` is written with `INDEX ASS X_PPM Y_SUM_PPM Y_DIF_PPM Y_PPM J DJ RDC DRDC`.
   - **On your own spectra:** open **Spectra and peaks**. Either choose sum and difference spectra (leave a peak table empty to pick peaks) and click **Load and pair**, or choose the **In-phase** and **Anti-phase** spectra and click **Combine and pair** (`addNMR`). RDCs need assignments (`ASS`) in all four tables; the line at the top names residues left without one.
3. **HSQC/TROSY & RDC:**
   - Click **HSQC/TROSY & RDC** and choose `ipap/hsqc_iso.ft2`, `ipap/trosy_iso.ft2`, `ipap/hsqc_aln.ft2`, `ipap/trosy_aln.ft2`, and `ipap/hsqc_assigned.tab` as **Assigned peaks** (it is referenced 1 ppm off on purpose). Click **Load and match**: 5 RDCs, `V31 ?` in orange because a second TROSY peak fits it nearly as well.
   - Show the **Aligned sample**, click `V31` to look at it closely, and choose the other TROSY peak: J+D and RDC change, `?` becomes `*`.
   - Without the aligned spectra it gives J only. **Export .tab** writes `J`, `J_ALN`, `RDC` and `UNCERTAIN`.
4. **COSY ACME (`acme2D`):**
   - On your own COSY, set **X ppm** and **Y ppm** to the range of one cross peak (e.g. `4.35 4.15`).
   - Click **COSY ACME**: loads `ipap/cosy_acme.ft2`, fits the constrained anti-phase multiplet, renders the 2D model, and reports `J_active ≈ 8.40 Hz`.
   - On real data (`acme` demo, `P3_REAL_DATA_TESTS.md` §3): fit an isolated peak of `diag.ft2` with **Diagonal peak** ticked, press **Hold it for cross peaks**, then fit cross peaks of `test.ft2`.

---

## 11. Image stack scrubber, ROIs, & PCA (`P3-04`)

1. Click **`Stack`** in the workspace switcher (or open `/?workspace=imageStack`).
2. Loads `imagestack/frame%03d.ft3` (6 × `32×32` rank-2 frames).
3. **Hot-path frame scrubbing:** drag the frame slider across `Frame 1 / 6` … `Frame 6 / 6` and verify smooth 60 FPS canvas updates with zero UI jank.
4. **Box & Polygon ROIs:**
   - Click on the canvas in **Box ROI** mode to reposition the ROI box and watch the **ROI Intensity Trace** update immediately.
   - Switch to **Polygon ROI**, click 3+ vertices on the canvas, and click **Close Polygon** to verify concave/arbitrary polygon ROI extraction.
5. **PCA:**
   - Confirm **PCA Explained Variance** shows `PC1 + PC2 > 99.9%`.
   - Switch **Layer** to `PCA Score PC1` and `PCA Score PC2` to inspect the 2D spatial component score maps.
   - Click **Run pcaNMR**, with and without **Centre**/**Scale**: the label changes from `built in` to `pcaNMR` and PC1 changes by a few percent at most (the two define it differently).
6. **Classes:** place the ROI on each region and click **Add ROI as class**, then **Run imClassify**: the **Class map** layer colours every pixel by its nearest class. Files land in `spex_stack/` beside the stack.
7. **Stack** takes a cube or a `%03d` series of 2D files.

---

## 12. Desktop app and Linux bundle (`P1-34` + Phases 2–3)

> **Linux build prerequisite:** compiling `spex-desktop` locally requires Tauri v2's GTK/WebKit2GTK dev headers:
> ```bash
> sudo apt-get update && sudo apt-get install -y \
>   libwebkit2gtk-4.1-dev build-essential curl wget file \
>   libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev tcsh
> ```

1. **Dev mode** (from source tree):

   ```bash
   SPEX_DATA_ROOT=$HOME/spex-try SPEX_NMRBASE=/softwares/nmrpipe pnpm --filter @spex/desktop tauri dev
   ```

2. **Installed bundle (`AppImage` / `.deb`; the `.rpm` holds the same files):**

   ```bash
   pnpm build:wasm
   pnpm bundle:desktop
   ```

   `pnpm bundle:desktop` also runs `apps/desktop/scripts/fix-appimage-glycin.mjs`
   to bundle `glycin-loaders` (`gdk-pixbuf 2.44+`) and strip leaked Snap GTK
   paths, so both the `.AppImage` and `.deb` launch directly on Ubuntu 25.x+
   from any terminal (including VS Code Snap or Ghostty Snap):

   ```bash
   chmod +x target/release/bundle/appimage/spex_0.1.1_amd64.AppImage
   SPEX_NMRBASE=/softwares/nmrpipe ./target/release/bundle/appimage/spex_0.1.1_amd64.AppImage
   ```

   Or install the `.deb`:

   ```bash
   sudo apt install ./target/release/bundle/deb/spex_0.1.1_amd64.deb
   spex
   ```

   Then choose `/softwares/nmrpipe` in Proc ▸ NMRPipe folder…. Without
   `SPEX_NMRBASE` the installed app reads the folder from its own setting.

   Verify in the desktop window:
   - Terminal startup prints `spex-nus stand-in: /tmp/.mount_…/usr/bin/spex-nus` (from AppImage) or `/usr/bin/spex-nus` (from `.deb`).
   - Proc ▸ NMRPipe folder…: `/tmp` is refused with a reason and changes nothing. After `/softwares/nmrpipe` is saved, a script runs at once, and again after a restart from the menu.
   - `spex` without a file starts empty, with no error in the status bar.
   - `spex 2d_real.ft2`, typed in the folder of the file, opens it, from the `.deb` and as `…AppImage 2d_real.ft2`; so does `spex ../golden/2d_real.ft2`. A name that does not exist gives an error in the status bar.
   - `spex .` in a folder of Bruker or Varian data, and `spex <folder>` from outside it, open the conversion page with the parameters read. Execute Script converts, and the result opens from there.
   - A file dropped on the window from the file manager opens, in the Spectrum view and while Table is shown; one plane of a series opens the series.
   - A folder of Bruker or Varian data dropped on the window opens the conversion page with the parameters read, in the Spectrum view and while Table is shown. After an entry was changed, dropping another folder asks first.
   - Native OS file chooser dialogs open from `File ▸ Open…`, `Settings ▸ …`, Peaks `.tab` load/save, and Overlay/Strips path pickers.
   - The interface of 2026-12-24: change **Contours**, switch **Light** (canvas) and choose another scheme in **Colours…**; after a restart the canvas and the scheme are as you left them. `? Shortcuts` lists the keys, and `Ctrl+J` opens the dock.
   - Run one quick NUS IST job (§1b or §3) from the AppImage window to confirm the bundled `spex-nus` sidecar executes end to end.
   - Run a script that works and one that fails. `spex-jobs.log` beside them has the full output of both, with the time of your clock.
   - **File ▸ Show log file** opens `~/.local/share/io.spex.desktop/logs/`. After the window is closed, `spex.log` there says which script it was, its exit code and its last error lines, and ends with `spex ended`.
   - **File ▸ About spex** names the version, the system and the NMRPipe programs. **Copy details** puts that text on the clipboard, and **GitHub** opens the system's browser.
   - Spot-check `Spectrum` (peaks + calibration + vector export), `Overlay`, `Strips`, `Table`, `Series`, `Coupling`, and `Stack` over Tauri binary IPC. `Table`, `Series`, `Coupling` and `Stack` start empty in an installed app.

---

## 13. macOS and Windows

Install the package from a run of the "Desktop bundle" workflow ([`apps/desktop/README.md`](../apps/desktop/README.md)). The app was tested by hand with NMRPipe on an ARM Mac (2026-12-25) and as a viewer on Windows 11 (2026-12-25), on an Intel Mac not yet; [`CROSS_PLATFORM.md`](specs/CROSS_PLATFORM.md) §5 has the background.

**Windows 11 (viewer only).** Take `~/spex-try` with its processed spectra along.

1. Install it, going past SmartScreen (**More info**, **Run anyway**), and start it.
2. §4 to §11 without the steps that run NMRPipe. Paths may have `/` or `\`.
3. The menu commands that run jobs are greyed out, and buttons such as **Execute Script** and **Execute** answer with the reason.
4. Save a table over one that is open, and calibrate an open spectrum: both replace a file that spex holds open.

**ARM Mac with NMRPipe.**

1. Install it and go through **Open Anyway** (README). Choose the NMRPipe folder in Proc ▸ NMRPipe folder…: the window should name `mac_arm64`.
2. §1 to §3 with §2a: conversion, processing, IST or SMILE. Compare the phases and peak positions with those given here.
3. Cancel a running job, and quit with Cmd+Q during another: spex asks first, no `nmrPipe` is left running, and no `.spex-*` file stays in the folder.
4. §4 to §11, looking for anything the window draws differently from Linux: contours, live phasing, exports.

## What to report

- Any step where observed behavior, axis orientation, or chemical-shift math differs from `nmrDraw` or the expectations above.
- The `Job log` output of any conversion, FT, or NUS job that exits non-zero.
- Exported PDF/SVG inspection notes (tick density, label clipping, or contour fidelity).
- Any desktop window / native file-dialog rough edges, with the system and its version.
