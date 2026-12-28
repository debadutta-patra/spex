# A log file for the desktop app

Planned 2026-12-26. **Built:** all of §4 (the file, panics, job results, the errors of the interface, File ▸ Show log file) and the job log beside the data (§2a). On 2026-12-28 also L-3, the About window and the issue template (§6).

**Goal.** When something goes wrong on a user's computer, there is one file to look at or send, on every system, without starting spex from a terminal.

## 1. What happened before

- The desktop app installs no `tracing` subscriber. Every `tracing::warn!` of `spex-runner` and `spex-service` is dropped there: a script that reached a forbidden program, files a cut-off job left that could not be removed, jobs that did not stop. (`spex-server` prints them only with `RUST_LOG` set, for example `RUST_LOG=warn`; that has not changed.)
- The app itself writes four start-up messages with `eprintln!` (`src-tauri/src/lib.rs`, `run`). Started from a menu, nobody sees them; a Windows release has no console at all (`windows_subsystem`).
- A Rust panic goes to the same place.
- A workspace that fails to render shows the error's message (`shell/ErrorScreen.tsx`), without where it happened. Other script errors only reach the web view's console, which a release build does not show.
- The output of a job was gone when the app closed (now: §2a).

## 2. The file

| | |
| :--- | :--- |
| Folder | Tauri's `app_log_dir()`: `~/.local/share/io.spex.desktop/logs/` (Linux), `~/Library/Logs/io.spex.desktop/` (macOS), `%LOCALAPPDATA%\io.spex.desktop\logs\` (Windows) |
| Name | `spex.log`, and `spex.old.log` for the one before |
| Size | At start, a `spex.log` above 2 MB becomes `spex.old.log`. One run writes at most 5 MB, then a last line saying so. |
| Line | process id, time in UTC, level, module, message: `[4711] 2026-12-26T10:00:00.123456Z  INFO spex_service::jobs: …`. The id tells two running copies of spex apart: both append to the same file. |
| Level | `info` for the spex crates, `warn` for all others; `SPEX_LOG` changes it: a level alone for all of spex (`SPEX_LOG=debug`), or one crate (`SPEX_LOG=spex_runner=debug`) |

When the file cannot be written, spex runs without it. When it cannot be renamed because another copy has it open (Windows), spex goes on in the same file.

**What is written**

- Start: spex version, system and version, processor, the web view's version, the NMRPipe folder or why no job can run, whether `spex-nus` was found. End: `spex ended` when the app closes normally, so a missing one shows a crash.
- Each job: its script or folder, start, end state, exit code, duration, and jobs that were refused. When one fails, also the end of its error output (at most 40 lines and 4 kB), never the whole log.
- All `tracing` messages of the crates, and Rust panics with their place.
- Errors of the interface with their stack: of a workspace that failed to render with its components, and what nothing caught. Also what draws WebGL2 (once, a moment after the start) and a lost WebGL context. An installed app names functions by short made-up names; the file and position are right for that build.

**What is not written:** the text of scripts, spectral data, environment variables, anything on every frame or every progress count (invariant 5).

The file stays on the computer; spex sends it nowhere. The home folder is written as `~`, but other paths and error messages can still hold user and sample names. The README says so.

## 2a. The job log beside the data

Added on 2026-12-26 at the user's wish, after looking for the log in the data folder: the app's own file is in a hidden folder and has only two lines for a job that worked.

| | |
| :--- | :--- |
| File | `spex-jobs.log`, and `spex-jobs.old.log` for the one before. Another name than `spex.log`, so that the two are not mixed up |
| Folder | The one the job works in, which is the script's. When no output is in it or below it, the folder of the first output |
| Contents | For each job: the time by the computer's clock with its offset, the script, the outputs, the full output (of more than 1 MB, the end), and how it ended. Not the counts a program writes over itself (`progress`) |
| Size | Above 5 MB before a job is added, the file becomes the old one |
| Who writes | `spex-service/src/joblog.rs`, so the web server too. It is written in one piece when the job ends, before clients hear of the end. A spex that is killed leaves no entry for the job that ran |

Paths are written in full there: the file belongs to the data. A link or anything else that is no plain file under this name is left alone, and a log that cannot be written is a warning in the app's log; the job itself is not affected.

## 3. How to get to it

- **File ▸ Show log file** opens the folder with the file selected (`tauri-plugin-opener`, command `spex_show_log`). **Done.** When no file manager opens, the status bar says where the file is.
- The error screen of a workspace has a **Show log file** button, and says to look through the file before sending it. **Done.**
- Both show only where the provider has the call, as the NMRPipe folder window does. The web app has neither: its server prints to the terminal already.

## 4. How to build it

1. **Backend. Done** (`apps/desktop/src-tauri/src/logfile.rs`): the writer, the subscriber, the panic hook. The writer is our own: `tracing-appender` splits by time, not size, and `tauri-plugin-log` is built on `log`, not `tracing`. `tracing` and `tracing-subscriber` are in the workspace already, so no new library comes in; the same holds for `windows-version`, which reads the version of Windows. The start-up messages are `tracing` calls and still go to stderr too: `check-bundle.mjs` waits for two of them.
2. **Jobs. Done** (`spex-service/src/jobs.rs`): one `info` line at start and at the end, `warn` on failure. `spex-server` shows only its own lines by default, so its output is the same.
3. **Interface errors. Done:** an optional call on `SpectrumDataProvider`, `writeLog(level, message, detail)`, with the command `spex_write_log` (at most 8 kB each and 50 in a run). `ErrorScreen` reports with `componentDidCatch`. The listeners for `error`, `unhandledrejection` and `webglcontextlost` are in `apps/desktop/src/problems.ts`, not in `spex-ui`, which does not own the page; each different error is written once. There is no HTTP route: a client could fill the server's disk.
4. **Texts. Done:** where the file is, in the README; `MANUAL_TEST_PROCESSING.md` §12.

**Done when**

- Unit tests cover the size limits, two writers at once, a folder that cannot be written, and the panic hook. **Done.**
- `check-bundle.mjs` finds the first and the last line of its run in the file. **Done on Linux;** on macOS and Windows with the next run of `desktop.yml`.
- A Playwright test sees the menu item and the error screen's button only with the provider calls present. **Done** (`e2e/log-file.spec.ts`).
- A failed script, started from the packaged app, leaves its last error lines in the file.

## 5. Decisions

| | Question | Answer |
| :--- | :--- | :--- |
| L-1 | Write full paths, or shorten the home folder to `~`? | Built as proposed: `~`. The user name is then gone from most lines, and the file is as useful |
| L-2 | Output of a failed job in the file? | Built as proposed: its last lines only |
| L-3 | An About window (version, system, **Copy details**, **Show log file**) and an issue template that asks for the log? | Yes (the user's decision, 2026-12-28): §6 |

## 6. About window and issue template

- **File ▸ About spex**, in the desktop and the web app (`AboutWindow.tsx`). It shows the text that **Copy details** copies (`about-text.ts`): the version with the commit it was built from (`0.1.0 (a406a3c)`, or `a406a3c with changes`), the server's version when it is another one, and what draws WebGL2. The desktop app adds the system, the web view, whether it is an AppImage, and which NMRPipe programs it uses or why none (the provider's `systemDetails`, command `spex_system_details`); the web app adds the browser.
- The text is made for a public page: it leaves out the NMRPipe folder, and an error message has the home folder as `~`.
- The commit tells a test build from a release, as both have the version of the last release. `scripts/build-commit.mjs` puts it into the interface when Vite builds it; without git it is left out, and `SPEX_COMMIT` sets it.
- **Show log file** is there where the provider has the call. The link to GitHub opens in the system's browser: `tauri-plugin-opener` takes over links with `target="_blank"`.
- `.github/ISSUE_TEMPLATE/`: `problem.yml` asks for the copied details and the log, `idea.yml` for a suggestion. A blank issue stays possible.
