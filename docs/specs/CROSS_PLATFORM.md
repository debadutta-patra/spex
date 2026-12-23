# spex on macOS and Windows

Status (2026-12-23): **the code, the packaging and the CI jobs are written; nothing has run on a real Mac or Windows PC yet.** §1 says what was checked and how, §5 what is left. The step names (X-1, M-1, W-1, …) are kept so that commits and notes can refer to them.

Decided by the maintainer (2026-12-23): all three systems; no money for signing; on Linux an AppImage, a `.deb` and an `.rpm`; on macOS an ad-hoc signed `.dmg`; on Windows an unsigned installer.

## Approach

1. **macOS, complete:** viewing and processing. NMRPipe ships 64-bit Mac programs, macOS has `csh`, and most of spex's process handling is POSIX.
2. **Windows, as a viewer:** spectra, peaks, overlays, strips, fits and export, without NMRPipe jobs. NMRPipe has no current Windows build.
3. **Processing on Windows through WSL 2:** run `spex-server` inside WSL and use it from a Windows browser. This may need no new code; try it before building anything.

The web packages (`@spex/protocol`, `canvas`, `dsp-wasm`, `ui`) do not depend on the operating system. An application that embeds them and runs `spex-server` on Linux needs none of this plan.

## 1. Where spex stands

| Part | macOS | Windows |
| :--- | :--- | :--- |
| Backend crates | compile, clippy clean | compile, clippy clean; run under Wine 10: all tests of `core`, `conv`, `runner` and `server` pass, 5 of `service`'s fail (below) |
| Desktop crate | compiles (with stand-ins for the C compiler) | compiles (with stand-ins for the C and resource compilers) |
| File access | `read_exact_at` | `seek_read` in a loop; a shortened file is an error |
| Jobs | as on Linux, **untested**; clean-up after a power cut uses the Mac's boot and host identity | refused with a reason (`spex_runner::sys::JOBS_UNSUPPORTED`); the interface greys the commands out |
| Default bin type | `mac_arm64`, `mac11_64` | not needed |
| Paths in the interface | `/` | the backend shows `C:/data/a.ft2` and takes either slash (`spex-service::paths`, `spex-ui/src/state/paths.ts`) |
| File watcher (`notify`) | FSEvents, **untested** | `ReadDirectoryChangesW`; events arrive under Wine |
| Window | WKWebView: WebGL2 and the security policy **untested** | WebView2 (Chromium), **untested** |
| Package | `.dmg`, never built | NSIS installer, never built |

**The Linux packages** were built and started (2026-12-23): the AppImage and the `.deb` on Ubuntu 26.04, the `.rpm` there and, installed with `dnf`, on Fedora 42. The `.rpm` names the libraries it needs by file, not by package, so it should also install on openSUSE; not tried.

**The five failures under Wine** all replace a file that spex holds open (invariant 4's atomic rename) and get "Access denied". Rust uses a Windows 10 call for this (`FileRenameInfoEx` with POSIX semantics) that Wine 10 does not have, so they say nothing about Windows itself. If they fail on Windows too, the reader has to close the file before the swap.

**One file name kept Git from checking the repository out on Windows:** `aux` is reserved there. The test data in `crates/spex-runner/tests/data/proc_parm/` is now `aux_options.*`. `.gitattributes` (`* -text`) keeps Git from changing line ends in files that tests compare byte by byte.

**NMRPipe.** An installation holds `nmrbin.mac_arm64` and `nmrbin.mac11_64`, 64-bit Mach-O. Both hold every tool on `spex-runner`'s allow-list, and `nusPipe`, `nmrPrintf`, `getParm`, `M` and `sethdr`. They have the same names as on Linux, so **invariant 1's lists do not change**. Windows XP was the last native Windows build; NMRPipe's own advice for Windows is a Linux virtual machine ([installation page](https://www.ibbr.umd.edu/nmrpipe/install.html)).

## 2. Common steps

- **X-1 Default bin type by platform. Done.** `DEFAULT_BINTYPE` is a choice by operating system and processor: `linux239_64`, `linux235_arm64`, `mac_arm64`, `mac11_64`. `spex.toml` still wins. When the folder is missing, the message names the ones that are there. This also opens ARM Linux, untested.
- **X-2 Build and test in CI. Written, not run yet.** Every pull request compiles the backend for both systems on Linux (`ci.yml`). `desktop.yml` runs the Rust and TypeScript tests on `macos-15` (ARM) and `windows-2025` after a merge to `main`, and builds and checks every package, Intel Macs included, when started by hand or by a version tag. Without NMRPipe they skip the same tests as Linux does.
- **X-3 Say what is supported. Done:** the table in the README. Change its last column as the hand checks pass.

## 3. macOS

- **M-1 Backend. Compiles; the tests wait for the CI job.** Expected trouble: tests that compare paths under `/tmp` (a link to `/private/tmp` there), and file names that differ only in case.
- **M-2 Jobs with the Mac NMRPipe.** Run the `SPEX_NMRPIPE=1` gates on a real Mac: conversion, processing, IST and SMILE, `seriesTab`, `pcaNMR`. Compare the output with the Linux reference numbers, allowing for the last digits on ARM. Check that the job's environment reaches the tools: macOS removes `DYLD_*` variables when a system program such as `/bin/csh` starts.
- **M-3 Ending jobs.** Cancel, quit, and `kill -9` of spex must leave no process and no `.spex-*` file, as on Linux. `leftovers.rs` has the Mac's boot and host identity now; to be tried there.
- **M-4 The window.** Go through every workspace in WKWebView: `R32F` textures, contours, live phasing, exports, and the content security policy (the way it was checked on Linux: a build whose policy reports to a local listener, and a stricter one to prove that reports arrive). The minimum is macOS 13: `'wasm-unsafe-eval'` needs Safari 16 (§8).
- **M-5 Mac habits.** Cmd+Q closes the window, which asks about unsaved work and running jobs (written, to be tried). Right click with a trackpad, Cmd shortcuts, and copy and paste in text fields. An app started from the Finder has a short `PATH`: NMRPipe comes from `spex.toml`; the README says where that file goes.
- **M-6 Bundle. Written** (`tauri.macos.conf.json`, `bundle.mjs`, `check-bundle.mjs`)**, never built.** `.app` and `.dmg`, an `.icns` icon, the `spex-nus` sidecar for each processor, and a check of the signature and the start. ARM and Intel are separate downloads.
- **M-7 Signing without paying** (§6)**. Written.** Tauri's ad-hoc signature (`signingIdentity: "-"`), which ARM Macs need to run the app at all. It covers the sidecar too. The first start still needs "Open Anyway"; the README shows how.

**Done when** `docs/MANUAL_TEST_PROCESSING.md` passes on an ARM Mac with NMRPipe, the CI job is required, and the `.dmg` opens on a Mac that never had the source.

## 4. Windows, as a viewer

- **W-1 Files. Done**, except that replacing a file while spex has it open must be seen to work on Windows (§1).
- **W-2 Jobs off, cleanly. Done.** The job service answers "processing needs NMRPipe, which does not run on Windows" (`503` over HTTP), `/health` carries the reason, and the menu commands that run jobs are greyed out with it; `e2e/viewer-only.spec.ts` shows it on any system. Scripts can still be read and written.
- **W-3 Paths. Done.** The backend hands out `C:/data/a.ft2` and takes either form. `sandbox.rs` also refuses network shares outside the data roots, device paths and `file:stream` names, before it looks at the disk.
- **W-4 The window and the bundle. Written** (`tauri.windows.conf.json`)**, never built.** WebView2 is Chromium, so the browser tests cover most of it. An NSIS installer, an `.ico` icon, the WebView2 bootstrapper (Tauri's default), and no `spex-nus`, which only jobs use.
- **W-5 Signing without paying** (§6). Testers get an unsigned installer, which shows a SmartScreen warning. A public release goes through the Microsoft Store, SignPath, or both.

**Done when** the viewer parts of the hand walkthrough pass on Windows 11, and the CI job is required.

### Processing through WSL 2

- **W-6 Try it first.** NMRPipe and `spex-server` inside WSL 2, the web app in a Windows browser on `localhost`. The server stays on `127.0.0.1` and `origin.rs` stays as it is. Keep the data in the WSL file system: under `/mnt/c` it is slower, and changes made by Windows programs may not be reported to the file watcher.
- **W-7 Write down what worked** as a README section. Letting the Windows app start jobs through `wsl.exe` would be a new program to run, so a change of invariant 1; not planned.

## 5. What is left

1. **Run the "Desktop bundle" workflow by hand** on this branch. It is the first time anything here runs on macOS and Windows; expect a round or two of fixes.
2. **Windows 11 PC:** install the `.exe` from that run and go through the viewer parts of `docs/MANUAL_TEST_PROCESSING.md` (W-4).
3. **ARM Mac with NMRPipe:** M-2 to M-5, then the whole walkthrough.
4. **WSL 2** (W-6, W-7), independent of the rest.
5. Change the README's table and this status, and tag a version.

## 6. Releases without a signing budget

Decided 2026-12-23: **spex does not pay for signing.** What that leaves:

| Platform | Way | What the user sees | What it asks of the project |
| :--- | :--- | :--- | :--- |
| Linux | AppImage, `.deb` and `.rpm`, unsigned | no warning (`dnf` may note the missing signature) | nothing; the release job adds SHA-256 sums |
| macOS | ad-hoc signed `.dmg` (M-7) | blocked once; System Settings ▸ Privacy & Security ▸ Open Anyway, then the password | nothing |
| macOS | an institution's Apple membership | no warning once notarised | Apple waives the fee for nonprofits, accredited educational institutions and government bodies that sell nothing in their apps. Individuals are excluded, so a university would have to be the publisher |
| Windows | unsigned NSIS installer | SmartScreen warning; More info ▸ Run anyway | nothing |
| Windows | Microsoft Store as MSIX | no warning; the Store signs it | free registration for individuals. Tauri does not write MSIX, so a packaging step has to be built. The Store reviews the app |
| Windows | [SignPath Foundation](https://signpath.org/terms) | publisher "SignPath Foundation"; SmartScreen may warn until the file is known | free. An OSI licence without commercial dual licensing, no proprietary parts, an automated build, a project that is already released and has some reputation, and approval by hand for each release |
| macOS, Windows | the web app: `spex-server` built from source, opened in a browser | no warning | build instructions, or a package later |

Suggested order: the ad-hoc `.dmg` and the unsigned installer for testers; the Microsoft Store for the first public Windows release; SignPath once spex has public releases to show. On a Mac, ask the university or institute whether it already has an Apple membership.

Not an option: the official Homebrew cask list, whose apps must pass Gatekeeper. A self-made certificate only helps on machines where the user installs it, and nobody should be asked to do that.

Publishing the source is cleared (the maintainer, 2026-12-23): NMRPipe's author agreed to the routines ported from its programs, and the laboratory to its data in the test files. SignPath, the Store and a public release can follow.

## 7. Decisions for the maintainer

| | Question | Suggestion |
| :--- | :--- | :--- |
| D-1 | macOS before Windows? | **Decided: both now** |
| D-2 | Windows as a viewer, with processing through WSL? | Built that way; NMRPipe leaves no other choice |
| D-3 | Pay for Apple signing (99 USD a year)? | **Decided: no** (§6) |
| D-4 | Pay for a Windows certificate (about 300–500 USD a year)? | **Decided: no** (§6). The Microsoft Store first, then SignPath |
| D-5 | Which Mac and which Windows PC for the hand checks? | An ARM Mac with NMRPipe, and Windows 11 |

**CI minutes** (read 2026-12-23). The repository is public since 2026-12-23, so GitHub's standard runners are free. If it is ever private again: Linux costs 0.006 USD a minute, Windows 0.010, macOS 0.062, and GitHub Free includes 12 USD a month.

## 8. Sources for the outside facts (read 2026-12-23)

- NMRPipe platforms: <https://www.ibbr.umd.edu/nmrpipe/install.html>
- Mac signing: <https://v2.tauri.app/distribute/sign/macos/>, <https://support.apple.com/guide/mac-help/open-a-mac-app-from-an-unknown-developer-mh40616/mac>, <https://developer.apple.com/support/fee-waiver>, <https://docs.brew.sh/Acceptable-Casks>
- Windows signing: <https://v2.tauri.app/distribute/sign/windows/>, <https://learn.microsoft.com/windows/apps/package-and-deploy/code-signing-options>, <https://signpath.org/terms>
- Microsoft Store: <https://learn.microsoft.com/en-us/windows/apps/publish/faq/get-started-with-the-microsoft-store>
- GitHub runners and prices: <https://docs.github.com/en/actions/reference/runners/github-hosted-runners>, <https://docs.github.com/en/billing/reference/actions-runner-pricing>, <https://docs.github.com/en/billing/reference/product-usage-included>
- Safari and `'wasm-unsafe-eval'`: <https://caniuse.com/mdn-http_headers_content-security-policy_script-src_wasm-unsafe-eval>
