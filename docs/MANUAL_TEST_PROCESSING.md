# Manual test: conversion, processing, NUS, peaks, overlays, strips, and export

This walkthrough verifies Phase 1 and Phase 2 workflows end to end on the real
Bruker datasets in `test-data/` (`drb2d1` N-HSQC, HNCO, HNcaCO, HNCACB,
HNcoCACB, and `NUS/HNcocaCB`). Each step states what you should see.

spex drives verified 64-bit NMRPipe CLI tools (`bruk2pipe`, `nmrPipe`,
`xyz2pipe`, `pipe2xyz`, `phaseNMR`) and replaces `nmrWish` helpers in NUS and
extraction scripts with its own 64-bit `spex-nus` stand-in binary. Phase 2
(peaks, chemical-shift calibration, multi-spectrum overlays, 3D/4D strip plots,
1D/2D projections, and SVG/PDF/EPS vector export) runs natively in Rust +
WebGL2/TypeScript with zero NMRPipe subprocesses.

## The screen

- **Menu bar:** `File`, `Draw`, `1D`, `Mouse`, `Peak`, `Proc` (each item shows
  its nmrDraw key), plus the inline **`Spectrum` | `Overlay` | `Strips`**
  workspace switcher on the right.
- **Command row:** X/Y/Z/A positions with a unit menu (`pts`, `Hz`, `ppm`),
  then `Plus`, `Minus`, `First`, `Factor`.
- **Phasing row:** `$` or `Proc ▸ Phasing row`.
- **Processing panel:** on the left (`Ctrl+Shift+P` or `Proc ▸ Processing Panel`).
- **Floating windows / dialogs:** Peak Detection (`Peak ▸ Peak Detection…`),
  Calibrate Axis (`C` or `File ▸ Calibrate Axis…`), Print/Export (`P` or
  `File ▸ Print/Export…`), and 2D/1D Settings.
- **Dock:** at the bottom, with `Script`, `1D trial`, and `Job log` tabs.
- **Status bar:** cursor chemical-shift/intensity readout, active mouse mode,
  keymap mode, and job status.

## 0. Set up a working copy

Conversion, processing, calibration, and `.tab` editing write files beside the
data, so always work on copies in `~/spex-try` and leave `test-data/` untouched:

```bash
mkdir -p ~/spex-try/hsqc ~/spex-try/hnco ~/spex-try/hncaco ~/spex-try/nus
```

```bash
cd ~/Documents/spex/test-data
cp drb2d1/N-HSQC/{acqus,acqu2s,ser} ~/spex-try/hsqc/
cp drb2d1/HNCO/{acqus,acqu2s,acqu3s,ser} ~/spex-try/hnco/
cp -r drb2d1/HNcaCO/{acqus,acqu2s,acqu3s,ser,ft,ftproj} ~/spex-try/hncaco/
cp NUS/HNcocaCB/{acqus,acqu2s,acqu3s,ser,nuslist} ~/spex-try/nus/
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

1. Directory: click **Browse…**, enter `hsqc/`, and click **Choose** (scans automatically) — or type `hsqc` and click **Scan**.
   - The table shows X `HN` DQD, `1024 / 512`, and Y `15N` Complex, `512 / 256`.
   - CAR is `4.740` for X and `116.541` for Y (water at 301.46 K).
   - The preview ends with `| nmrPipe -fn MULT -c 9.76562e-01` and `-out ./test.fid -ov`.
2. Click **Write and run**. The Job log streams `bruk2pipe` output and finishes with exit status `0`.
3. Click **Open result**. You return to the `Spectrum` workspace with `hsqc/test.fid` open.
   - Axes are in points, and the FID renders as a greyscale PixMap raster.
   - The title reads `2D, Plane: ./hsqc/test.fid (512x2)(256x2)`.

**Process**

4. The processing panel on the left starts from defaults (`Not written yet: press Update`).
   - X axis: `SOL` on, `SP` `0.5 / 0.95 / 2`, `EXT` `3%` to `47%`, baseline on.
   - Y axis: `SP` `0.5 / 0.95 / 1`.
5. Set X Phase P0 to `-98.0`, and Y FT to `-alt`.
6. Click **Update**. `nmrproc.com` is written; **Edit** shows it in the `Script` tab.
7. Click **Execute**. The dock switches to `Job log`, which finishes with exit `0`.
8. Click **FT** (or **Show FT**). `hsqc/test.ft2` opens.
   - Axes are in `ppm`. High ppm is on the left (`1H`) and at the bottom (`15N`).
   - The cursor readout matches expected backbone amide shifts.

**Phase and rerun**

9. Press `h`, click a row with peaks, then press `$` (`Proc ▸ Phasing row`) and drag P0 and P1.
   - The phasing row reads `H-Axis: HN` and re-phases at 60 FPS without lag.
   - The phasing row is relative to the opened spectrum: the panel's X P0 displays header phase + row P0.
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

---

## 2. 3D HNCO: conversion, 3D FT, and plane extraction

1. `File ▸ Convert spectrometer data…`, Directory: `hnco`, then **Scan**.
   - X `HN` `1024`, Y `15N` `40` (**Echo-AntiEcho**), Z `13C` `132`; CAR `4.740 / 116.541 / 176.167`.
2. Click **Write and run** (`fid/test001.fid` … `fid/test132.fid`), then **Open result**.
   - Step Z planes with `PageUp` / `PageDown`, mouse wheel, or the `Z` field.
3. In the processing panel, set X Phase P0 to `92.0`, click **Update**, then **Execute** (~1 min, exit `0`), and click **FT**.
   - `hnco/ft/test%03d.ft3` opens in ppm; `13C` CO peaks appear near `170–180` ppm as you step Z.
   - **Show XY**, **Show XZ**, and **Show YZ** open `ftproj/proj*.dat`.
   - `Draw ▸ Plane XZ` / `Plane YZ` view orthogonal slices of the 3D cube directly.
   - Optional: enable **One Plane Only** (`XY` or `XZ`) in the panel on `fid/test%03d.fid` to test fast single-plane trial processing (`ext_xy.com` / `ext_xz.com` via `spex-nus`).

---

## 3. 3D NUS HN(CO)CACB: expansion and IST / SMILE reconstruction (`P1-28`–`P1-33`)

1. `File ▸ Convert spectrometer data…`, Directory: `nus`, then **Scan**.
   - Sizes `2048 / 48 / 220`; input `./ser_full` (expanded automatically before `bruk2pipe`, with zero `nusExpand.tcl` / `nmrWish` call).
2. Click **Write and run**, then **Open result**.
   - `ser_full` (`86,507,520` bytes) and `fid/test001.fid` … `fid/test220.fid` (plus `mask/test%03d.fid`) are written, and the workspace opens in **NUS mode**.
3. Choose reconstruction method (**IST** or **SMILE**), adjust iteration/threshold settings if desired (e.g., fewer IST iterations for a quick smoke test), click **Update** (`nmr_nus.com`), and click **Execute NUS**.
   - Verify the job finishes with exit `0` using only 64-bit NMRPipe binaries and `spex-nus` stand-ins (`nmrWish` is never invoked).
   - Open the reconstructed `ist/test%03d.ft3` (or `smile/test%03d.ft3`) and step Z planes.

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
   - Confirm `hsqc/test.ft2` reloads automatically with the shifted ppm axis (without breaking `mmap`), and the dialog displays the exact equivalent `sethdr` command (`nmrproc.com` is untouched).
   - Repeat once on 3D `hnco/ft/test%03d.ft3` (shift `13C` by `+0.10` ppm) and verify all 132 plane headers update atomically (`Updated 132 file(s)`).

---

## 5. Multi-spectrum 2D overlay (`P2-02`)

1. Switch to the **Overlay** workspace via the top-right **`Overlay`** button in the menu bar (or from `Spectrum`, open `hsqc/test.ft2`, choose `1D ▸ 1D Location ▸ Select Plane 1`, then open `hnco/ftproj/projXY.dat` and choose `Select Plane 2`).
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

## 6. 3D/4D strip plots and `-pair` backbone walk (`P2-03`)

1. Open 3D `hnco/ft/test%03d.ft3` in `Spectrum` and click **Strips** in the left Processing Panel (or click **`Strips`** in the menu-bar workspace switcher).
2. Set:
   - **3D/4D Spectrum:** `hnco/ft/test%03d.ft3`
   - **Peak Table (`.tab`):** `hsqc/peaks.tab` (saved in §4)
   - **Axes:** `XZ` (shows `HN` narrow horizontal strip × full `13C` vertical axis at each peak's `15N` plane), **Width (ppm):** `0.4`
   - Click **Load Strips**.
3. Verify virtualized strip grid & navigation:
   - Scroll horizontally across all strips: scrolling stays smooth at 60 FPS with bounded GPU memory.
   - Move the mouse vertically over any strip: a horizontal `13C` ppm match line spans across all visible strips so matching carbonyl chemical shifts line up visually.
   - Test **Sort by** (`X_PPM`, `Y_PPM`, `ASS`, `INDEX`) and **Filter** (`ASS` substring or `X_PPM` range).
4. **Backbone `-pair` interleaving:**
   - Tick **Pair (`-pair`)** and set the pair spectrum to `hncaco/ft/test%03d.ft3`, then click **Load Strips**.
   - Confirm each amide anchor now shows interleaved `[HNCO (i−1), HNcaCO (i, i−1)]` strip columns side by side for sequential backbone comparison.
   - *(Optional)* If you also process `drb2d1/HNCACB` and `drb2d1/HNcoCACB`, repeat `-pair` with `HNCACB` + `HNcoCACB` (`Cα`/`Cβ` strips).
5. **Jump to 3D plane:** double-click a strip (or click its header jump button) and confirm spex switches back to `Spectrum` (`NmrDrawWorkspace`) at that peak's `Z` plane.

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

## 8. Desktop app and Linux bundle (`P1-34` + Phase 2)

1. **Dev mode** (from source tree):

   ```bash
   SPEX_DATA_ROOT=$HOME/spex-try SPEX_NMRBASE=/softwares/nmrpipe pnpm --filter @spex/desktop tauri dev
   ```

2. **Installed bundle (`AppImage` / `.deb`):**

   ```bash
   pnpm build:wasm
   pnpm bundle:desktop
   ```

   `pnpm bundle:desktop` also runs `apps/desktop/scripts/fix-appimage-glycin.mjs`
   to bundle `glycin-loaders` (`gdk-pixbuf 2.44+`) and strip leaked Snap GTK
   paths, so both the `.AppImage` and `.deb` launch directly on Ubuntu 25.x+
   from any terminal (including VS Code Snap or Ghostty Snap):

   ```bash
   chmod +x target/release/bundle/appimage/spex_0.1.0_amd64.AppImage
   SPEX_NMRBASE=/softwares/nmrpipe ./target/release/bundle/appimage/spex_0.1.0_amd64.AppImage
   ```

   Or install the `.deb`:

   ```bash
   sudo apt install ./target/release/bundle/deb/spex_0.1.0_amd64.deb
   SPEX_NMRBASE=/softwares/nmrpipe spex
   ```

   Verify in the desktop window:
   - Terminal startup prints `spex-nus stand-in: /tmp/.mount_…/usr/bin/spex-nus` (from AppImage) or `/usr/bin/spex-nus` (from `.deb`).
   - Native OS file chooser dialogs open from `File ▸ Open…`, `Settings ▸ …`, Peaks `.tab` load/save, and Overlay/Strips path pickers.
   - Run one quick NUS IST job (§1b or §3) from the AppImage window to confirm the bundled `spex-nus` sidecar executes end to end.
   - Spot-check `Spectrum` (peaks + calibration + vector export), `Overlay`, and `Strips` over Tauri binary IPC.

## What to report

- Any step where observed behavior, axis orientation, or chemical-shift math differs from `nmrDraw` or the expectations above.
- The `Job log` output of any conversion, FT, or NUS job that exits non-zero.
- Exported PDF/SVG inspection notes (tick density, label clipping, or contour fidelity).
- Any desktop window / native file-dialog rough edges on Linux.
