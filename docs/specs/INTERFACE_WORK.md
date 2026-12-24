# Interface work: six steps

Agreed with the user on 2026-12-24, from their list of wishes for the interface. Each step is a pull request of its own from `main`.

**Rules for all steps.** NMRPipe script text, file handling and spectrum maths stay as they are. Every `Classic nmrDraw` key keeps its meaning. A button or checkbox that was clicked must not keep the keys from the plot. The right mouse button belongs to the mouse modes: there is no context menu.

| Step | Work | State |
| :--- | :--- | :--- |
| 1 | Script editor as nmrDraw's Edit Script ([`SCRIPT_EDITOR.md`](SCRIPT_EDITOR.md)) | done (2026-12-24) |
| 2 | Processing sidebar and hotkeys (§1) | done (2026-12-24) |
| 3 | Job log (§2) | done (2026-12-24) |
| 4 | Tab row and contour toolbar (§3) | done (2026-12-24) |
| 5 | Canvas background (§4) | done (2026-12-24) |
| 6 | Status bar, shortcuts, tooltips, saved settings (§5) | done (2026-12-24) |

## 1. Processing sidebar and hotkeys

First `ProcPanel.tsx` (2,975 lines) is split, without a change in behaviour, in a commit of its own:

| File in `workspaces/nmrdraw/proc/` | Holds |
| :--- | :--- |
| `use-proc-form.ts` | the form's state and everything that reads, writes or runs a script |
| `types.ts` | the form's documents and messages |
| `ProcActions.tsx`, `StatusPill.tsx`, `ScriptPath.tsx`, `run-state.ts` | what is above the form: buttons, status, path |
| `AxisSection.tsx`, `AutoPhaseSection.tsx`, `ResampleSection.tsx`, `SpecialSection.tsx` | the form's sections |
| `SettingsDialog.tsx`, `DiffDialog.tsx` | the windows |
| `fields.tsx`, `styles.ts` | small pieces and styles |

`ProcPanel.tsx` puts them together. Then:

- **Width:** 310 px at first, 280 px at least. A narrower width saved earlier becomes 310 px. Nothing scrolls sideways at 280 px.
- **Buttons:** Execute Script is the main button; Update Script and Edit Script are secondary. Settings… is a gear in the panel's header.
- **Execute with a changed form** writes the script first. If the file was edited by hand or changed on disk, it shows the difference and asks: replace and run, run without replacing, or cancel. Before, it ran the old script without saying so. A script edited by hand runs as it is while the form beside it is unchanged. Proc ▸ Execute script does the same.
- **A script saved in the editor, or by the phasing row,** updates a form that has no changes of its own.
- **`FID | FT`:** one switch in place of Show FID and Show FT, which marks what is shown. It grows with the data: projections for 3D and 4D; mask, reconstruction and its projections for NUS. The buttons keep their names for screen readers.
- **Status pill:** see the table. A click on the red one opens the Job log.
- **Path:** shortened in the middle, the whole path in the tooltip, and a button that copies it.
- **Axis cards:** a coloured left edge for each axis, window parameters two by two, the Exp/Gauss row with labels above.
- **Checkboxes** keep only Space for themselves, as buttons do; every other key goes to the plot.

| Pill | When |
| :--- | :--- |
| Modified, not written (amber) | The form has changes the script does not hold. |
| Written, not run (amber) | The script was written, and has not run since. |
| Running NMRPipe… (blue) | The script runs. |
| Up to date (green) | The last run succeeded, and neither form nor script changed since. |
| Failed, Cancelled (red) | The last run did not finish. |
| Same as the script, Script edited by hand (grey) | No run in this session. |

Whether a script ran is known only for runs in this session: spex does not guess from file dates, so the grey pill claims nothing about the FT. NUS mode has two pills, one for each script.

## 2. Job log

`nmrPipe -verb` writes its counts over each other with `\r`, and all stages of a pipe take turns on the same line. Before, they came as one long line when a stage ended.

- **Live progress.** The runner (`spex-runner/src/executor.rs`) tells counts from lines. A count comes as the job event `progress`: the newest of each stage, at most ten times a second, because a 3D transform prints thousands within a second and would push real lines out of the log. A stage's last count is followed by a newline and is a line of the log as before. Counts no longer fill the error text of a failed job.
- **One row for each stage** (`FT (HN): 512/512`), which counts on in place, between the other lines (`nmrdraw/job-stages.ts`). **Raw output** shows what the programs printed, as a terminal would. The Convert view shows the rows too, without the switch.
- **A sign on the tab:** running, done (✓), failed (!), cancelled (×).
- **A thin bar on the dock's edge** while a job runs, also when the dock is collapsed. It shows the slowest stage that counts now, so it starts again with the next stage: spex does not guess how long the whole script takes. When nothing counts, it only moves.
- **The dock** opens by itself only when a job fails, on the Job log. Ctrl+J opens and collapses it.

## 3. Tab row and contour toolbar

- **Tabs:** a row of their own (`shell/TabRow.tsx`), 28 px high, under the menu bar and under the header of the other workspaces, so the tabs stay in place when another one is shown. In the Spectrum workspace the open file stands at the right end, with the whole path in its tooltip. An embedded viewer with one workspace has no tabs, and its title stays in the menu bar.
- **One contour toolbar** (`shell/ContourToolbar.tsx`) for Spectrum, Overlay and Strips, in groups with a line between them:

| Group | Spectrum | Overlay | Strips |
| :--- | :--- | :--- | :--- |
| Axes | X, Y, Z, A and units | the layer the toolbar works on | strip axes and width |
| Levels | Contours, Plus, Minus, First, `(+)`, `(-)`, Noise, Factor | the same, for the chosen layer | the same, for all strips |
| Display | Pos, Neg, Colours… | Pos, Neg | Pos, Neg |
| View | Full, Projections | Full | Full (the Y axis) |

- **Contours** (2026-12-24) is the number of contours between `First` and the highest level. It keeps both and changes Plus, Minus and `Factor`, so more contours lie closer together. nmrDraw has no such field: there Plus adds levels on top, and the levels a spectrum opens with already reach its highest peak. Changed several times in a row, it counts from the levels before the first change.
- **`(+)`, `(-)` and `Noise`** stay push buttons, as in nmrDraw: the first two step the level by `Factor`, `Noise` sets `First`. They stand next to `First`.
- **The wheel over `First`** steps it by `Factor`, with Shift by a tenth of that step. It is drawn at once and kept when the wheel rests.
- **Pos and Neg** show or hide the positive and the negative contours. Plus and Minus keep their numbers, and an export leaves out what is hidden.
- **Overlay:** a click on a layer's card chooses it too. `First` is the height that is drawn: the layer's own times its multiplier. A saved session keeps Pos and Neg.
- **Strips:** the first strip of a spectrum sets the levels, and they stay. Before, every strip that scrolled in set them anew for all.
- The groups fit in one line from about 1,365 px of width (Spectrum); in a narrower window they go on in a second line.

## 4. Canvas background

- **Dark or light, independent of the interface's theme:** **Light** in the toolbar of Spectrum, Overlay and Strips, and Draw ▸ Light canvas. All three draw on the same background, and so does the compare pane.
- **Until it is set apart, the canvas follows the theme,** as before. Switched back to the theme's own background, it follows again. It is saved with the theme.
- **The plots of Table, Series, Coupling and Stack** stay with the theme.
- **Contour colours** (Colours…, `k`; `state/canvas-theme.ts`). The chosen set is remembered.
  - **Ten schemes** of the user's "Dual-Theme NMR Contour Color Specification" (2026-12-24): one colour for each sign. Levels differ in opacity, from 0.6 at the lowest (0.75 on a dark canvas) to solid at the highest; a single level is solid. **Okabe-Ito is the default** (the user's decision; nmrDraw's colours were until then).
  - The specification starts the fade at 0.35. That leaves the lowest level a contrast of 1.4 to 1.8, where weak peaks disappear; 0.6 gives 1.9 to 2.9 on a light canvas. Its four canvas backgrounds were not taken over either.
  - It has one colour for both canvases, and thinner lines on a dark one. That is dim there, so spex has **lighter shades of the same hues** and lines of the usual width on a dark canvas (the user's decision). They are about as bright as nmrDraw's colours: solid lines have a contrast of 8 (less for the negative contours of two schemes, more for Sapphire), the lowest level more than 4. Lighter still, the two signs come too close together for colour-blind readers.
  - Three schemes it calls safe or partly safe for colour-blind readers are not, by the calculation in `canvas-theme.test.ts`; their hint says so.
  - **Three sets of shades**, whose colour changes with the level: nmrDraw's own, Cyan and magenta, Blue and red. Each has shades for both backgrounds, and changes to the others with the canvas; at every level the last two have a contrast of at least 4.5.
  - Colours of the user's own stay as they are.
  - Used in Spectrum, its compare pane and exports, and in Strips (the second strip of a pair stays green and orange). Overlay's layers have colours of their own. PixMap's HSV colours come out of the background with a scheme.
- **An export** keeps its own choice of background (Export dialog), and draws contours in the colours on screen.

## 5. Status bar, shortcuts, tooltips, saved settings

- **The cursor's position** with axis names and intensity: `HN: 8.142 ppm | N15: 121.38 ppm | Int: 2.41e+6`, in the units chosen for the axes. It has a fixed place in the status bar, so nothing moves with it. The intensity is the plane's value at the nearest point; a 1D file shows its drawn trace's. Overlay names the axes too.
- **Long paths** lose the folders before the last one first, in the status bar and in the title above the plot; the tooltip has all of it (`shell/path-text.ts`).
- **`? Shortcuts`** in the status bar, or the Help key `?` (nmrDraw's Help, which did nothing before), opens a window with the keys of the key map in use, by menu, and what the mouse buttons do in the current mode. The plot keeps the keys while it is open. The status bar itself shows only the mode's name, with nmrDraw's whole text as its tooltip.
- **Tooltips** take their key from the key map in use (`useKeyHint`), so in Modern none names a Classic key. Every control of the toolbar, the processing panel, the phasing row and the status bar has one (`e2e/status-shortcuts.spec.ts` checks it).
- **The key map is saved,** as sizes, theme and canvas background are.
- At the end the user's checklist on real data, at 1280×720 and 2560×1440.

## 6. Conversion page (after the six steps, 2026-12-24)

- **Laid out as `bruker`** (`NMRDRAW_BEHAVIOR.md` §6d): the same names, rows, buttons and value menus, yellow entries included. The next step's button has the accent colour. New with it: `-DMX`, the temperature, From O1/BF1, Dimension Count, Swap YZ and YA, Save Script, and opening the result in Process Mode. The scripts are the same as before for the same values.
- **The value menus** beside Spectral Width, Observe Freq and Center Position have `bruker`'s entries, each with the parameter it comes from: `44.695 (SFO2) 13C from 1H 4.740ppm`. The readers collect them (`ConversionSpec.choices`, `spex-conv`'s `ValueChoices`); the centers follow the calibration and the temperature. An Observe Freq brings its center and label along. Compared with NMRPipe's own lists for 149 Bruker and 92 Varian folders: the same values in the same order. Left out are the direct center's second and third name (`H2O`, `(User)`) and `varian`'s copies for channels that `procpar` does not have; the value as read is added when no parameter gives it. JEOL data has conv.tcl's general values, as in NMRPipe.
- **Different on purpose:** no free text for Other Options (each option has a control of its own, so that it can be checked); no Input and Output Protocol, Use SW_h, Clear Script or Update Script (the script follows the entries at once).
- **The checker** (`conversion/check.ts`): an entry whose text is not a value of its type keeps the text and is marked, instead of silently going back. Errors stop Save Script and Execute Script, each with a reason that leads to its entry; unusual values are warnings.
  - Errors: numbers, ranges, labels, names that would replace recorded data, sizes beyond the end of the data file, a NUS schedule that does not fit, tau values that do not match the planes, a missing input.
  - Warnings: part of the file not converted, an odd size of a complex axis, equal labels, a center or frequency that does not fit the nucleus, an unusual temperature.
- **Two checkers, one list:** `emit_fid_com` refuses the same values, whoever asks. `crates/spex-conv/tests/data/entries.json` is read by the tests of both; add a case there when a rule changes.
- **A script that this page did not write** is replaced only after a question.
