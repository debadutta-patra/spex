# The script editor, as nmrDraw's Edit Script

The first part of the interface work agreed on 2026-12-24. The window it follows was observed that day: [`NMRDRAW_BEHAVIOR.md`](../reference/NMRDRAW_BEHAVIOR.md) §5a.

**Goal.** Edit Script (and Macro Edit, `m`) opens a large window with the script on the right and nmrDraw's template menus on the left, read from the user's own NMRPipe.

## 1. What it does

| nmrDraw | spex |
| :--- | :--- |
| Edit Script and Macro Edit open one window over the plot. | The same. **Dock** moves the editor to the dock's Script tab, **Window** moves it back; it opens where it was last (`layout.editor.docked`, saved). A click on the dock's Script tab moves it there too. The window stays behind the small ones and the menus. |
| Template menus from `$NMRTXT/proc.tab`. | The same table, one menu open at a time, with a search field over all of them. |
| A template goes in at the cursor, also in the middle of a line. | It goes in as lines of its own (§3). |
| Help shows the help text of the last template inserted. | Help is a pane beside the script: the template inserted last, then the function on the cursor's line. |
| Macro Header writes P0/P1 of every axis, `INNAME` and `OUTNAME`. | The same lines, with the processing form's phases and files. nmrDraw sets both names to the open file; `OUTNAME` is the form's output here, so that `-out $OUTNAME` cannot replace the FID. |
| Save asks before it replaces a file. | Save writes; a note says when the file changed on disk after the edits began. |
| Execute asks, then runs **the file**: unsaved text is ignored without a word. | Execute saves first. |
| Kill, Clear | The same. Kill stops this script, not another job. Clear can be undone. |
| Done drops unsaved text without a word. | Done keeps it for the next time (`state/drafts.ts`). |
| Command Prefix (`nmrTerm -e csh`), Wait | Left out: they are about the terminal window nmrDraw runs scripts in. |

## 2. Where the templates come from

- `spex-runner::templates` reads `proc.tab` and the files it names from `$NMRBASE/nmrtxt`, each time they are asked for. **Nothing of them is copied into this repository**: they belong to NMRPipe, and the user's version is the right one.
- `GET /api/v1/processing/templates` (level `view`) returns all menus and help texts at once. It takes no argument, so it can read nothing else. A name in the table that is not a plain file name is ignored.
- Without NMRPipe (or on Windows) the answer has no menus but the reason (`unavailable`), which the editor shows in their place. The rest of the editor works. It is not an error status, since browsers log each of those.
- A template spex cannot run is listed greyed out, with the reason: one that runs `nmrWish`, or a program of NMRPipe that is not on the allowlist (invariant 1). In NMRPipe 2026 these are the two NMRWish headers and the two parallel 3D schemes (`waitFor`, for `nmrShell`). The GE and FTNMR conversions run since `bin2pipe` joined the allowlist (2026-12-24, the user's decision). They expect big-endian data, as those spectrometers wrote it: on a PC `bin2pipe` swaps the bytes unless it gets `-noswap`, although its help calls `-noswap` the default (tried with NMRPipe's `linux239_64` build).
- Two slips of `proc.tab` are put right: "4D Input/Output" is a menu of its own (its predecessor is not closed, so nmrDraw lists it inside "3D Input/Output"), and `.hel` is read as `.help`.

## 3. Where a template goes

`script-insert.ts`. Each is one undo step.

1. After the line the cursor is on, never into it. An empty line is used up. In a script with only its `#!` line it goes below that and an empty line.
2. A pipeline stage (`| nmrPipe … \`) with the cursor on the pipeline's last line goes **before** that line, so that the output stays last. A stage after a command that ends without `\` adds the `\`.
3. A command of its own goes after the pipeline the cursor is in, not between its lines.
4. A whole script takes the place of an empty one; elsewhere only its commands go in, without the `#!` line.
5. The Macro Header goes to the top, since its variables have to come before their use, and replaces an earlier one.
6. The cursor ends on the last line put in, so the next template follows it.

## 4. Variables in file names

A script with a Macro Header writes `-in $INNAME … -out $OUTNAME`. The runner stages outputs by the words of the script, so it needs the names: `ComScript::with_file_variables` puts the value in place of `$NAME` or `${NAME}` after `-in` and `-out`, when the script sets that variable exactly once, before its use and to a plain text, and does not `source` or `eval` anything. Only the copy that runs changes. Everything else stays as it was.

`POST /api/v1/processing/macro-header` writes the header's text (level `view`): file names are quoted by `csh_quote`, and the values are checked, as for every script text.

## 5. Tests

- `spex-runner`: the table's form, the refusals, the two slips, names that leave the folder, variables.
- `spex-server/tests/routes.rs`: both routes, with a made-up NMRPipe folder and without one.
- Vitest: `script-insert.test.ts`, `script-jobs.test.ts` (Kill), `layout.test.ts`.
- `e2e/script-editor.spec.ts`: window and dock, inserting, search, help, unsaved text, Kill; with `SPEX_NMRPIPE=1` the real table, and a script built from templates that runs.
