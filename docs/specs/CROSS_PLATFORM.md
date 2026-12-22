# spex on macOS and Windows: plan

Status: **plan only, nothing here is started** (2026-12-23). spex is built, tested and shipped on x86-64 Linux. This document says what stands in the way elsewhere, in which order to do it, and what has to be decided first.

Everything in §1 was read from the code and from an NMRPipe installation. Nothing was compiled or run on macOS or Windows, so each step starts by building there and listing what fails.

## Recommendation

1. **macOS first, complete:** viewing and processing. NMRPipe ships 64-bit Mac programs, macOS has `csh`, and most of spex's process handling is POSIX.
2. **Windows second, as a viewer:** spectra, peaks, overlays, strips, fits and export, without NMRPipe jobs. NMRPipe has no current Windows build.
3. **Processing on Windows through WSL 2:** run `spex-server` inside WSL and use it from a Windows browser. This may need no new code; try it before building anything.

The web packages (`@spex/protocol`, `canvas`, `dsp-wasm`, `ui`) do not depend on the operating system. An application that embeds them and runs `spex-server` on Linux needs none of this plan.

## 1. Where spex stands

| Part | macOS | Windows |
| :--- | :--- | :--- |
| `spex-core` file access (`storage.rs`) | should build: `std::os::unix::fs::FileExt` | does not build: needs `std::os::windows::fs::FileExt::seek_read` |
| `spex-conv` | should build | should build once `spex-core` does |
| `spex-runner` scripts as text (`script_ast`, `proc_script`, `proc_parm`, `nus_script`) | should build | plain Rust, but in a crate that does not build |
| `spex-runner` jobs (`executor`, `runner`, `guard`) | should build: `libc` signals, process groups, `/bin/sh`, `/bin/csh`, symlinks | does not build, and has no NMRPipe to run |
| Clean-up after a power cut (`leftovers.rs`) | builds, does nothing: it reads `/proc` and `/etc/machine-id` | same |
| 64-bit check (`env.rs`) | reads Mach-O already | not needed without jobs |
| Default NMRPipe folder | wrong: always `linux239_64` | not needed without jobs |
| File watcher (`notify`) | FSEvents, untested | `ReadDirectoryChangesW`, untested |
| Paths in the interface | `/`, fine | many places split on `/` only (§4) |
| Window | WKWebView: WebGL2 and the security policy untested | WebView2 (Chromium): the lowest risk |
| Bundle | none: `targets` is AppImage and `.deb`, one PNG icon | none |
| CI | none | none |

**NMRPipe.** An installation holds `nmrbin.mac_arm64` and `nmrbin.mac11_64`, 64-bit Mach-O. Both hold every tool on `spex-runner`'s allow-list, and `nusPipe`, `nmrPrintf`, `getParm`, `M` and `sethdr`. They have the same names as on Linux, so **invariant 1's lists do not change**. Windows XP was the last native Windows build; NMRPipe's own advice for Windows is a Linux virtual machine ([installation page](https://www.ibbr.umd.edu/nmrpipe/install.html)).

## 2. Common steps

- **X-1 Default bin type by platform.** `DEFAULT_BINTYPE` becomes a choice by operating system and processor: `linux239_64`, `linux235_arm64`, `mac_arm64`, `mac11_64`. `spex.toml` still wins. When the folder is missing, the message names the ones that are there. This also opens ARM Linux.
- **X-2 Build and test in CI.** A `macos-15` job (ARM) and a `windows-2025` job in `ci.yml` run the Rust tests of the five backend crates, and the TypeScript tests. They start as "allowed to fail" and become required once green. Without NMRPipe they skip the same tests as Linux does.
- **X-3 Say what is supported.** One table in the README: platform, viewing, processing, how tested.

## 3. macOS

- **M-1 Backend.** Get the five crates and their tests green. Expected trouble: tests that compare paths under `/tmp` (a link to `/private/tmp` there), and file names that differ only in case.
- **M-2 Jobs with the Mac NMRPipe.** Run the `SPEX_NMRPIPE=1` gates on a real Mac: conversion, processing, IST and SMILE, `seriesTab`, `pcaNMR`. Compare the output with the Linux reference numbers, allowing for the last digits on ARM. Check that the job's environment reaches the tools: macOS removes `DYLD_*` variables when a system program such as `/bin/csh` starts.
- **M-3 Ending jobs.** Cancel, quit, and `kill -9` of spex must leave no process and no `.spex-*` file, as on Linux. `leftovers.rs` needs the Mac's boot and machine identity in place of `/proc`.
- **M-4 The window.** Go through every workspace in WKWebView: `R32F` textures, contours, live phasing, exports, and the content security policy (the way it was checked on Linux: a build whose policy reports to a local listener, and a stricter one to prove that reports arrive). Set the minimum macOS version from what WebGL2 and `'wasm-unsafe-eval'` need; Tauri's default of 10.13 is too old.
- **M-5 Mac habits.** Cmd+Q must ask about unsaved work and running jobs, as closing the window does. Right click with a trackpad, Cmd shortcuts, and copy and paste in text fields. An app started from the Finder has a short `PATH`: NMRPipe comes from `spex.toml`, and the README has to say where that file goes on a Mac.
- **M-6 Bundle.** `.app` and `.dmg`, an `.icns` icon, the `spex-nus` sidecar for each processor, and a Mac version of `check-bundle.mjs`. ARM and Intel as separate downloads. `fix-appimage-glycin.mjs` must not run there.
- **M-7 Signing without paying** (§6). Tauri's ad-hoc signature (`signingIdentity: "-"`), which ARM Macs need to run the app at all. It covers the sidecar too. The first start still needs "Open Anyway"; the README shows how.

**Done when** `docs/MANUAL_TEST_PROCESSING.md` passes on an ARM Mac with NMRPipe, the CI job is required, and the `.dmg` opens on a Mac that never had the source.

## 4. Windows, as a viewer

- **W-1 Files.** `seek_read` behind the same `read_at` in `storage.rs`. It may return fewer bytes than asked, so it needs the loop that `read_exact_at` has. A shortened file must stay an error (invariant 4). Test replacing a file while spex has it open: Windows has other rules for that than Linux.
- **W-2 Jobs off, cleanly.** `executor`, `runner`, `guard` and `leftovers` only on Unix. On Windows the job service answers "processing needs NMRPipe, which does not run on Windows", and the interface shows that once, not as a failed job. The Proc menu's items are disabled, and scripts can still be read and written.
- **W-3 Paths.** `canonicalize` gives `\\?\C:\…` on Windows, and `com-script.ts`, `PathField.tsx`, `OpenDialog.tsx`, `title.ts`, `quant-job.ts`, `proc-form.ts` and `StripWorkspace.tsx` split on `/`. Fix it in one place: the backend hands out `C:/data/a.ft2` (Windows accepts it) and takes either form. `sandbox.rs` needs tests with drive letters, `..\`, network shares and reserved names before the server runs on Windows.
- **W-4 The window and the bundle.** WebView2 is Chromium, so the browser tests cover most of it. An NSIS installer, an `.ico` icon, the WebView2 bootstrapper (Tauri's default), and no `spex-nus`, which only jobs use.
- **W-5 Signing without paying** (§6). Testers get an unsigned installer, which shows a SmartScreen warning. A public release goes through the Microsoft Store, SignPath, or both.

**Done when** the viewer parts of the hand walkthrough pass on Windows 11, and the CI job is required.

### Processing through WSL 2

- **W-6 Try it first.** NMRPipe and `spex-server` inside WSL 2, the web app in a Windows browser on `localhost`. The server stays on `127.0.0.1` and `origin.rs` stays as it is. Keep the data in the WSL file system: under `/mnt/c` it is slower, and changes made by Windows programs may not be reported to the file watcher.
- **W-7 Write down what worked** as a README section. Letting the Windows app start jobs through `wsl.exe` would be a new program to run, so a change of invariant 1; not planned.

## 5. Order

1. X-1, X-2 with macOS, M-1.
2. W-6 (independent of the rest; needs only a Windows PC).
3. M-2 to M-5 on a real Mac, then M-6 and X-3. A first Mac download for testers.
4. X-2 with Windows, W-1 to W-4.
5. W-5 with the first public release. M-7 comes with M-6.

X-1 and the code part of M-1 can be written on Linux. M-2 to M-5 cannot be checked there.

## 6. Releases without a signing budget

Decided 2026-12-23: **spex does not pay for signing.** What that leaves:

| Platform | Way | What the user sees | What it asks of the project |
| :--- | :--- | :--- | :--- |
| Linux | AppImage and `.deb`, as now | no warning | nothing; publish SHA-256 sums with each release |
| macOS | ad-hoc signed `.dmg` (M-7) | blocked once; System Settings ▸ Privacy & Security ▸ Open Anyway, then the password | nothing |
| macOS | an institution's Apple membership | no warning once notarised | Apple waives the fee for nonprofits, accredited educational institutions and government bodies that sell nothing in their apps. Individuals are excluded, so a university would have to be the publisher |
| Windows | unsigned NSIS installer | SmartScreen warning; More info ▸ Run anyway | nothing |
| Windows | Microsoft Store as MSIX | no warning; the Store signs it | free registration for individuals. Tauri does not write MSIX, so a packaging step has to be built. The Store reviews the app |
| Windows | [SignPath Foundation](https://signpath.org/terms) | publisher "SignPath Foundation"; SmartScreen may warn until the file is known | free. An OSI licence without commercial dual licensing, no proprietary parts, an automated build, a project that is already released and has some reputation, and approval by hand for each release |
| macOS, Windows | the web app: `spex-server` built from source, opened in a browser | no warning | build instructions, or a package later |

Suggested order: the ad-hoc `.dmg` and the unsigned installer for testers; the Microsoft Store for the first public Windows release; SignPath once spex has public releases to show. On a Mac, ask the university or institute whether it already has an Apple membership.

Not an option: the official Homebrew cask list, whose apps must pass Gatekeeper. A self-made certificate only helps on machines where the user installs it, and nobody should be asked to do that.

SignPath, the Store and a public release all come after the open questions about publishing the source: the routines ported from NMRPipe's programs, and the laboratory data in the test files.

## 7. Decisions for the maintainer

| | Question | Suggestion |
| :--- | :--- | :--- |
| D-1 | macOS before Windows? | Yes: it is the only one where NMRPipe runs |
| D-2 | Windows as a viewer, with processing through WSL? | Yes |
| D-3 | Pay for Apple signing (99 USD a year)? | **Decided: no** (§6) |
| D-4 | Pay for a Windows certificate (about 300–500 USD a year)? | **Decided: no** (§6). The Microsoft Store first, then SignPath |
| D-5 | Which Mac and which Windows PC for the hand checks? | An ARM Mac with NMRPipe, and Windows 11 |

CI minutes: standard GitHub runners are billed for private repositories, and Mac minutes cost the most. Check the current price before X-2, or run those jobs only on `main` until the repository is public.

## 8. Sources for the outside facts (read 2026-12-23)

- NMRPipe platforms: <https://www.ibbr.umd.edu/nmrpipe/install.html>
- Mac signing: <https://v2.tauri.app/distribute/sign/macos/>, <https://support.apple.com/guide/mac-help/open-a-mac-app-from-an-unknown-developer-mh40616/mac>, <https://developer.apple.com/support/fee-waiver>, <https://docs.brew.sh/Acceptable-Casks>
- Windows signing: <https://v2.tauri.app/distribute/sign/windows/>, <https://learn.microsoft.com/windows/apps/package-and-deploy/code-signing-options>, <https://signpath.org/terms>
- Microsoft Store: <https://learn.microsoft.com/en-us/windows/apps/publish/faq/get-started-with-the-microsoft-store>
- GitHub runners: <https://docs.github.com/en/actions/reference/runners/github-hosted-runners>
