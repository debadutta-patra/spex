# P1-UI: nmrDraw-style shell redesign and processing form

Status: **done.** Tickets `P1-13` to `P1-18` are merged on `main` (2026-12-15).

Choices the tickets made that differ from, or go beyond, this plan:
- Phasing is a row under the command row, not a dock tab (`P1-13`, `P1-15`).
- A FID opened as a greyscale PixMap of absolute values on a log scale (`P1-14`). **Changed 2026-12-23, by the user's decision:** nmrDraw does not show a FID that way (`NMRDRAW_BEHAVIOR.md` §1). It opens as contours at nmrDraw's levels, and the grey image is Draw ▸ PixMap.
- Typing in Z or A shows the plane at once, and saves it on Enter or blur (`P1-14`).
- `nmrproc.com` is written in `basicFT3.com -noclean` form: the `rm -rf ft2` cleanup is not written, because `rm` is not an allowed tool (`P1-16`).
- On processed data, the panel reads the script only when you press "Read script" (`P1-17`).
- Open question 1 (`nusPipe`) is still open: the panel's NUS option is disabled.

The user's decisions (2026-12-15):

- **Layout:** nmrDraw's layout with a modern look. Controls sit where nmrDraw puts them: the menu bar, then the X/Y/Z/A and contour row, then the phasing row, then the processing panel on the left and the spectrum filling the rest. Styling, tooltips and resizable panels are modern.
- **Processing form:** included. spex builds `nmrproc.com` from a form like nmrDraw's left panel (`basicFT2.com` / `basicFT3.com`). The macro editor stays for hand edits.
- **Time-domain axes:** shown in points, like nmrDraw. Frequency axes are in ppm, and a unit switch (pts, Hz, ppm) is available on every axis.

The rest of this spec follows `AGENTS.md`: hot/cold state (invariant 5), the provider boundary, and no `nmrDraw`/`nmrWish` (invariant 1).

---

## 1. What is wrong today

Observed on the desktop app with `hsqc/test.fid` open (screenshot of 2026-12-15):

| # | Problem | Where |
|---|---|---|
| U1 | A time-domain file is drawn with ppm axes and contours at a high threshold, so a FID looks like noise. nmrDraw shows points and a raster. | `plane-controller.ts`, `axis.ts` |
| U2 | Controls are scattered across four places: the file box at the top; Z/A sliders, drawer toggles and the contour panel on the right; the drawers at the bottom; the job log at the bottom right. | `NmrDrawWorkspace.tsx` |
| U3 | The contour panel always takes about 230 px on the right. nmrDraw keeps Plus/Minus/First/Factor in one row above the plot. | `ContourPanel.tsx` |
| U4 | There are no menus. nmrDraw users look for File, Draw, 1D, Mouse, Peak and Proc, with each command's key letter shown. | shell |
| U5 | There are no X/Y/Z/A position fields and no H-axis choice; the Z plane is a bare slider. | shell |
| U6 | Phasing is hidden in a drawer. nmrDraw keeps its phasing row always visible, with an On/Off switch. | `PhasingDrawer.tsx` |
| U7 | A new script path shows a red "not found" over an empty editor, with no way to start from a template. | `MacroEditor.tsx` |
| U8 | The 1D trial lists stages as raw argument strings. | `TrialPanel.tsx` |
| U9 | Conversion is a separate tab in the top right; in nmrDraw it is reached from File. | `apps/*/App.tsx` |
| U10 | There is no processing form. Users paste a `basicFT2` script by hand. | — |
| U11 | The "spex desktop shell v0.1.0" header line takes a row of screen. | `apps/desktop` |

## 2. Target layout

```text
┌─────────────────────────────────────────────────────────────────────────────────────┐
│ File▾ Draw▾ 1D▾ Mouse▾ Peak▾ Proc▾ │ 3D plane series: fid/test%03d.fid  HN×15N, 13C=1 │  menu bar + title
├─────────────────────────────────────────────────────────────────────────────────────┤
│ X [512 ▴▾] Y [22 ▴▾] Z [1 ▴▾] A [-]  │ Plus 10 Minus 10 First 3400.8 Factor 1.30 (+)(−) │  command row
├─────────────────────────────────────────────────────────────────────────────────────┤
│ P0 ━━●━━ ─●─  P1 ━━●━━ ─●─  P0 [0.0] P1 [0.0] Pivot [1]  Phasing [On|Off]  H-axis HN │  phasing row (collapsible)
├───────────────────────┬─────────────────────────────────────────────────────────────┤
│ Update  Edit  Execute │                                                             │
│ FID  FT  XY  XZ  YZ   │                                                             │
│ Output ft/test%03d.ft3│                    spectrum (WebGL2)                        │
│ ▸ X axis: HN          │                                                             │
│ ▸ Y axis: 15N         │                                                     axis ▸  │
│ ▸ Z axis: 13C         │                                                             │
│ ▸ Linear prediction   │                                                             │
│ ▸ Special             │                                                             │
├───────────────────────┴─────────────────────────────────────────────────────────────┤
│ [Script] [Job log] [1D trial]                          docked tabs, collapsible      │
├─────────────────────────────────────────────────────────────────────────────────────┤
│ 8.231 ppm, 118.40 ppm  (412, 77)   value 1.2e6        2D Zoom: drag a box   ● idle  │  status bar
└─────────────────────────────────────────────────────────────────────────────────────┘
```

- **Panels:** the left panel and the bottom dock can be resized and collapsed. Their sizes and open state are cold state in the store, and are kept between sessions.
- **Look:** keep the current dark theme, as one set of design tokens (colour, spacing, font sizes) in `@spex/ui`. *(2026-12-23: a light one beside it, Draw ▸ Light theme.)* Every control gets a tooltip that names its nmrDraw command and key.
- **Narrow windows:** below 1100 px the left panel collapses to a rail of icons.

### Menus (nmrDraw names and key letters)

Each item shows its key as nmrDraw does (`d) Contours`). Items that belong to later phases stay visible but disabled, with a "Phase 2" tooltip, so the menu layout doesn't change when they arrive.

| Menu | Items now | Later (disabled) |
|---|---|---|
| File | Open…, Recent, Convert spectrometer data…, Read/Edit script, Quit (desktop) | Print/Export (P2) |
| Draw | Contours, PixMap, Dot Plot (2026-12-23), Both, 2D Full, Back, Aspect lock, Colours…, Limits…, Estimate noise, Units (pts/Hz/ppm) | |
| 1D | Show X/Y slice, 1D Full, Hide slices | 1D peak marks |
| Mouse | 2D Zoom, Pan, Phase pivot, Crosshair | Peak pick |
| Peak | — | everything (P2) |
| Proc | Processing panel, Auto-process 1D (trial), Macro edit, Execute script, Cancel job | — |

The menus call the same `KeyAction`s as the keymap (`keymap/bindings.ts`), so a menu item and its key can't disagree.

## 3. Tickets

### `P1-13`: shell layout, menu bar and design tokens (U2, U4, U9, U11)

- **Targets:** `packages/spex-ui` (new `shell/`: `MenuBar`, `CommandRow`, `Dock`, `StatusBar`, `tokens.ts`), `apps/web`, `apps/desktop`.
- **Deliverables:**
  - Split `NmrDrawWorkspace.tsx` (784 lines) into the shell regions above. `PlaneController` and the hot paths are untouched; only where its widgets mount changes.
  - Build the menu bar from a table that maps `KeyAction` to label, key and enabled state.
  - Move the open-file box into File ▸ Open (path field with recent files; native file dialog on desktop).
  - Make Conversion a full-window view, reached from File ▸ Convert, with a "Back to spectrum" button. "Open result" returns to the spectrum.
  - Remove the desktop header line; the window title shows the file.
  - Store panel sizes and open state in the store and persist them.
- **Gate:** §4 gates. Existing e2e specs pass after selector updates (accessible names are kept wherever the control survives). New e2e: every menu item fires its action, and the Phase 2 items are disabled.

### `P1-14`: command row and units (U1, U3, U5)

- **Targets:** `spex-ui` shell, `ContourPanel.tsx` (contour fields move to the command row; colours move to Draw ▸ Colours…), `@spex/canvas` `axis.ts` and HUD.
- **Deliverables:**
  - X/Y/Z/A spinners showing the cursor or plane position in points (1-based, as nmrDraw shows them). Z/A edits step planes through `PlaneStepper`, as the sliders do now, with no React re-render per step (invariant 5).
  - Plus/Minus/First/Factor and (+)/(−) in one row.
  - Axis units per axis: points for time-domain axes (`AxisMetadata.domain`), ppm otherwise. Draw ▸ Units switches between pts, Hz and ppm. Ticks and the cursor readout follow the unit. The canonical ppm mapping (invariant 3) is unchanged; points use the same index orientation.
  - For a time-domain plane, default to PixMap with an absolute-value scale, so a FID looks like nmrDraw's.
  - The title string in nmrDraw's form: `3D, Plane Series: ./fid/test001.fid (512x2)(22x2)(80x2) 13C=1`.
- **Gate:** §4 gates. Unit tests for points/Hz ticks. e2e: on `test.fid` the axes are in points; after processing, `test.ft2` is in ppm; switching units changes the readout.

### `P1-15`: phasing row (U6)

- **Targets:** `PhasingDrawer.tsx` → `PhasingRow.tsx`.
- **Deliverables:** an always-available row (collapsible), with coarse and fine sliders for P0 and P1, number fields, Pivot, Phasing On/Off and H-axis. The behaviour (live WASM phasing, `PS` patching, pivot drag) is unchanged.
- **Gate:** the existing `nmrdraw-phasing.spec.ts` passes against the new row, and the phasing frame-time budget still holds.

### `P1-16`: processing script model and generator (U10, backend)

- **Targets:** `crates/spex-runner` (new `proc_script.rs`, next to `script_ast.rs`), `spex-service`, `spex-server`, `src-tauri`, `@spex/protocol`.
- **Deliverables:**
  - A `ProcParams` model with the fields of `basicFT2.com` / `basicFT3.com`. Per axis: SOL, apodisation (SP with offset, end and power, or EM/GM with lb/gb/goff), first-point scale, zero fill (`zf`, auto), FT options (`-neg`, `-alt`, `-auto`), P0/P1, extract (`x1`, `xn`, `-sw`) and baseline (POLY order). Then LP for Y and Z, exchange Y/Z, and the output template.
  - Defaults from the FID header in the same way as `basicFT`: SOL and EXT 3%–47% only on a 1H direct axis, and power 2 on X and 1 on Y/Z.
  - `emit(params) -> text`: the same stage order and flags as `basicFT2/3`, writing `nmrPipe` for 2D and `xyz2pipe … | pipe2xyz` for 3D. It uses only allowed tools (invariant 1).
  - `parse(text) -> Option<ProcParams>`: reads back scripts that spex wrote or that match `basicFT`'s form. Anything else returns `None`, and the UI says the script was edited by hand.
  - Service calls `POST /processing/defaults` (from a FID path), `POST /processing/emit` and `POST /processing/parse`, plus matching Tauri commands and protocol methods.
  - **References:** for the `drb2d1` HSQC and HNCO, `basicFT2.com` and `basicFT3.com` scripts generated once with NMRPipe, outside spex, and stored as fixtures. Tests check that `emit` matches them, apart from comments. `SPEX_NMRPIPE=1` tests run the emitted script on the HNCO cut and open the result.
- **Gate:** §4 gates. Emit and parse round-trip for every fixture.

### `P1-17`: processing panel (U10, UI)

- **Targets:** `spex-ui` new `workspaces/nmrdraw/ProcPanel.tsx`.
- **Deliverables:**
  - The left panel in nmrDraw's order:
    - **Update Script** writes `nmrproc.com` through the existing staged write. If the file on disk was hand-edited, it first shows a diff, using `line-diff.ts` from the conversion workspace.
    - **Edit Script** opens the Script dock tab.
    - **Execute Script** runs it, and the view reloads when the output is replaced.
  - Show FID / Show FT open the input or the output. Show XY / XZ / YZ choose the plane axes (`PlaneRequest.x_axis` and `y_axis` already allow any pair).
  - Per-axis sections are built from `ProcParams`. Phase fields stay in sync with the phasing row, as the macro editor does today.
  - On a FID with no `nmrproc.com`, the panel starts from defaults instead of showing "not found" (fixes U7 for this path).
- **Gate:** §4 gates. e2e (`SPEX_NMRPIPE=1`): open `hsqc/test.fid`, change one setting, Update, Execute, Show FT, and check that the spectrum is in ppm with the expected size.

### `P1-18`: dock: script, job log, 1D trial (U7, U8)

- **Targets:** `MacroEditor.tsx`, `TrialPanel.tsx`, `job-log.ts`.
- **Deliverables:**
  - A bottom dock with tabs for Script, Job log and 1D trial. A job that starts opens the Job log tab, and its status also shows in the status bar.
  - Script: a missing file offers "Create from processing panel" or "Create empty", not an error.
  - 1D trial: each stage gets fields named after its arguments (from the same `ProcParams` model), with a raw-arguments field for anything else.
- **Gate:** §4 gates; the existing trial and macro e2e specs pass against the dock.

## 4. Order and parallel work

| Wave | Tickets | Notes |
|---|---|---|
| 1 | `P1-13` | Everything else mounts into the new shell. |
| 2 | `P1-14`, `P1-15`, `P1-16` | Separate files: command row, phasing row, backend. They can run at the same time in separate sessions. |
| 3 | `P1-17`, `P1-18` | Both need `P1-16`'s model; the panel and the dock touch different files. |

After wave 3, rerun `docs/MANUAL_TEST_PROCESSING.md`, rewritten for the panel (no pasting).

## 5. Open questions

1. **NUS reconstruction:** nmrDraw's "NUS-style extrapolation" runs `nusPipe` (SMILE), which is not on the runner's allowlist. Options: add `nusPipe` to the allowlist (it is a 64-bit NMRPipe tool), or keep the option disabled.
2. **Right-click menus:** nmrDraw opens its menus with the right mouse button over the plot. Should spex also offer the menu bar there, or keep right-click for a context menu (copy ppm, centre here)?
3. **Pixel-level faithfulness of key letters:** the Classic keymap already follows nmrDraw's binary; the menus will show those letters. The Modern keymap's menus would show Modern keys.
