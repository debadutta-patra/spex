# Interface work: six steps

Agreed with the user on 2026-12-24, from their list of wishes for the interface. Each step is a pull request of its own from `main`.

**Rules for all steps.** NMRPipe script text, file handling and spectrum maths stay as they are. Every `Classic nmrDraw` key keeps its meaning. A button or checkbox that was clicked must not keep the keys from the plot. The right mouse button belongs to the mouse modes: there is no context menu.

| Step | Work | State |
| :--- | :--- | :--- |
| 1 | Script editor as nmrDraw's Edit Script ([`SCRIPT_EDITOR.md`](SCRIPT_EDITOR.md)) | done (2026-12-24) |
| 2 | Processing sidebar and hotkeys (§1) | done (2026-12-24) |
| 3 | Job log (§2) | open |
| 4 | Tab row and contour toolbar (§3) | open |
| 5 | Canvas background (§4) | open |
| 6 | Status bar, shortcuts, tooltips, saved settings (§5) | open |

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

- Live progress. `nmrPipe` rewrites one line with `\r`, which the runner passes on only when the stage ends; the runner has to split on `\r` too.
- One line per stage (`FT (HN): 512/512`), and a switch for the raw output.
- A sign on the tab: done, running or failed. The dock opens by itself only when a job fails.

## 3. Tab row and contour toolbar

- The workspace tabs get a row of their own above the plot, with the file's title at its right end. This costs about 28 px of height.
- The contour toolbar is the same in every workspace that draws contours, in groups: axes, levels, display, view.
- `(+)`, `(-)` and `Noise` stay push buttons, as in nmrDraw: the first two step the level by `Factor`, `Noise` sets `First`. They move next to `First`, which also follows the wheel (finer with Shift). Showing positive and negative contours are two new toggles.

## 4. Canvas background

- Dark or light, independent of the interface's theme.
- nmrDraw's contour colours stay the default. Cyan/magenta and blue/red are presets in Colours….

## 5. Status bar, shortcuts, tooltips, saved settings

- The cursor's position with axis names and intensity; long paths shortened in the middle.
- A Shortcuts button in place of the long hints, filled from the key map in use.
- Tooltips with the key of each command.
- The key map mode and the canvas background are saved, as sizes and theme are now.
- At the end the user's checklist on real data, at 1280×720 and 2560×1440.
