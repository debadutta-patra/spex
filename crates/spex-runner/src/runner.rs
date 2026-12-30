//! End-to-end `.com` execution: forbid legacy tools, stage every `-out`,
//! run under `csh -f` with the NMRPipe environment, then commit atomically
//! and publish [`FileUpdatedEvent`]s.
//!
//! Every script runs with a job directory next to its outputs, removed when
//! it ends (P1-31: also scripts that call none of NMRPipe's own scripts, so
//! whatever a hand-written script reaches meets the tripwires). A script may
//! call NMRPipe's own scripts only from the allow-list
//! ([`SCRIPT_TOOLS`](crate::env::SCRIPT_TOOLS): `basicFT`'s `-xP0 Auto`
//! block runs `basicAutoPhase.com`, `basicFT2.com -xy/-xz/-xa` runs
//! `ext_xy.com`/`ext_xz.com`/`ext_xa.com`, `-pseudo3D` runs `copyTau.com`,
//! the NUS reconstruction scripts, and IST extrapolation's `specStat.com`);
//! calling any other `.com` script of
//! `$NMRBASE/com` is refused before anything runs.
//!
//! - the tools resolve to `$NMRBASE/com` (the copy that runs names the
//!   absolute path; nested calls find symlinks to the same files first on
//!   `PATH`, ahead of the `.` that `nmrInit` puts there);
//! - `basicAutoPhase.com -prefix` puts its `tmp_ps*` files there;
//! - `HOME` is an empty directory there, so the nested `#!/bin/csh` scripts
//!   do not source the user's `~/.cshrc` (which may reorder `PATH`);
//! - `basicFT2.com -list` pretty-prints its command line into a comment with
//!   `prettyPrintCmnd.tcl`, which runs under `nmrWish`. A stand-in writes the
//!   comment instead, and `nmrWish`/`nmrDraw`/`nmrProgress.tcl` are
//!   tripwires: if anything reaches them the job fails and its outputs are
//!   discarded (invariant 1);
//! - a converter (`bruk2pipe` ...) that fails while it feeds a pipe ends the
//!   job: the program after it would never end;
//! - `readROI`, the `nmrWish` script behind `ext_xz.com`, `ext_xa.com` and
//!   `ext_xy.com` on input that is not a plane series, is the `spex-nus`
//!   stand-in when that binary is found (it reads those scripts' complex
//!   regions and IST's statistics, and fails the job on anything else), and
//!   a tripwire otherwise; a script calling `ext_xz.com`/`ext_xa.com`
//!   without the stand-in is refused;
//! - `ext_xy.com`, `ext_xz.com` and `ext_xa.com` (`basicFT2.com
//!   -xy/-xz/-xa`) write their plane there, not beside the data: every
//!   mention of the plane file names the job-dir copy;
//! - `copyTau.com` (`basicFT2.com -pseudo3D`) rewrites the staged output
//!   planes' headers before they are committed; a `copyTau.com` aimed at
//!   anything but this script's own outputs is refused;
//! - a pseudo-3D `fid.com` names each plane it has written with `nmrPrintf
//!   TEMPLATE N`, to order the planes and to store their tau values
//!   (`spex_conv::emitter`): when TEMPLATE is one of the script's outputs,
//!   that is the staged plane, so the step is done before the commit;
//! - `sortPlanes.com`, which NMRPipe's own `fid.com` does that step with,
//!   writes to a staged `-out` like any program, keeps its working copies in
//!   the job directory, and stops at its first error, which fails the job
//!   ([`CHECKED_SHIM`]);
//! - a NUS reconstruction script ([`RECON_SCRIPTS`]: `ist3D.com`,
//!   `smile3D.com` …) runs in the job directory's `work/` folder, so its
//!   fixed-name temporary files (`ist_ft1.ft1`, `istmult/`, SMILE's
//!   `nmr.com`, `tmp/`, `ft1/` …) never land beside the data. Its `-in`,
//!   `-mask`, `-sample` and (staged) `-out` become absolute paths, an
//!   omitted `-in`/`-mask`/`-sample` is filled in as the script would find
//!   it beside the data, and `-noprogress` is forced. The `nmrWish` scripts
//!   it reaches are the `spex-nus` stand-ins ([`NUS_STANDINS`]); a stand-in
//!   that refuses or fails fails the job;
//! - `resampleNMR.com` (the first line of NUS Resampling mode's scripts)
//!   runs beside the data with the [`NUS_STANDINS`] on `PATH`: its
//!   `nusCompress.tcl` is `spex-nus`, which writes the mask and the profile
//!   (`profY.dat`) beside the data, each staged and renamed, and the
//!   resampled FID to the call's (staged) `-out`.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::time::Duration;

use tokio::sync::broadcast;

use crate::RunnerError;
use crate::atomic_io::{self, FileUpdatedEvent, StagedTarget};
use crate::env::{
    ALLOWED_TOOLS, FORBIDDEN_TOOLS, JOB_STANDINS, NUS_STANDINS, RECON_SCRIPTS, SCRIPT_HELPERS,
    Toolchain, find_nus_standin, require_64bit,
};
use crate::executor::{CancelHandle, CommandSpec, LOG_CHANNEL_CAPACITY, LogLine, RunningProcess};
use crate::guard::Guard;
use crate::leftovers::{self, Record};
use crate::proc_script::{SMILE_FT1_3D, SMILE_TMP_3D};
use crate::script_ast::{ComScript, Stage};
use crate::sys;

/// A script that only runs `basicAutoPhase.com`, `set`s its result and
/// prints it with `nmrPrintf`
/// (the phasing row's "Auto (NMRPipe)", P1-21): it writes no file except
/// `basicAutoPhase.com`'s temporary ones in the job directory, so it may
/// run without an `-out` target. Its result is the printed P0.
pub fn is_autophase_only(script: &ComScript) -> bool {
    let stages = script.all_stages();
    stages
        .iter()
        .any(|s| s.program_name() == "basicAutoPhase.com")
        && stages
            .iter()
            .all(|s| matches!(s.program_name(), "basicAutoPhase.com" | "nmrPrintf" | "set"))
}

/// csh snippet: load the NMRPipe environment, then run the script in a
/// fresh `csh -f` that inherits it. Paths travel in environment variables,
/// so no path is ever spliced into shell text.
const CSH_DRIVER: &str = "source \"$SPEX_NMRINIT\" && exec \"$SPEX_CSH\" -f \"$SPEX_SCRIPT\"";

/// [`CSH_DRIVER`] with the job directory's shims first on `PATH`.
const CSH_DRIVER_SHIMS: &str = "source \"$SPEX_NMRINIT\" && setenv PATH \"${SPEX_SHIMS}:${PATH}\" \
     && exec \"$SPEX_CSH\" -f \"$SPEX_SCRIPT\"";

/// Stand-in for NMRPipe's `prettyPrintCmnd.tcl` (an `nmrWish` script):
/// writes the command line as one comment. `-nocomment` (IST NUS) would
/// print a command to run, so it trips instead.
const PRETTY_PRINT_SHIM: &str = r#"#!/bin/sh
# spex: stands in for NMRPipe's prettyPrintCmnd.tcl, which runs under nmrWish.
if [ "$1" = "-nocomment" ]; then
   echo "prettyPrintCmnd.tcl $*" >> "$SPEX_TRIPWIRE_LOG"
   echo "spex: prettyPrintCmnd.tcl -nocomment needs nmrWish, which spex never runs" >&2
   exit 126
fi
printf '# %s\n' "$*"
"#;

/// Runs a reconstruction script (the arguments) in the job's `work/`
/// folder.
const IN_WORK_SHIM: &str = r#"#!/bin/sh
# spex: runs an NMRPipe NUS reconstruction script in the job's work folder,
# where its temporary files go.
cd "$SPEX_JOB_WORK" || exit 1
exec "$@"
"#;

/// The name of [`IN_WORK_SHIM`] in the job's `bin/`.
const IN_WORK: &str = "spex-in-work";

/// Runs an NMRPipe csh script (the arguments) so that its first error stops
/// it and fails the job. `sortPlanes.com` alone goes on without a plane it
/// cannot write, and NMRPipe's `fid.com` goes on after it (`sleep 5`): both
/// would end with status 0.
const CHECKED_SHIM: &str = r#"#!/bin/sh
# spex: runs an NMRPipe script, stops at its first error, and fails the job then.
"$SPEX_CSH" -ef "$@"
status=$?
if [ "$status" -ne 0 ]; then
   echo "${1##*/} stopped with status $status (see the log)" >> "$SPEX_FAIL_LOG"
fi
exit "$status"
"#;

/// The name of [`CHECKED_SHIM`] in the job's `bin/`.
const CHECKED: &str = "spex-checked";

/// The programs that read a spectrometer's files.
const CONVERTERS: &[&str] = &["bruk2pipe", "var2pipe", "delta2pipe", "bin2pipe"];

/// Runs the converter it is named after. One that fails (its input is
/// missing, empty or cut off) closes the pipe it writes to, and NMRPipe's
/// programs then wait for the rest forever: `nmrPipe` and `pipe2xyz` read the
/// end of the file again and again. So a converter that fails while it feeds
/// a pipe ends the job, whose process group it is in. `delta2pipe` itself
/// never ends on some files that are not JEOL's, so it gets none of them.
///
/// Nothing is ended when the output is a file, or when whatever read the pipe
/// is gone: the byte written then fails.
const CONVERTER_SHIM: &str = r#"#!/bin/sh
# spex: runs an NMRPipe converter, and ends the job when it fails in a pipe.
name=${0##*/}
in= out= flag=
for word in "$@"; do
   case $flag in
      -in) in=$word ;;
      -out) out=$word ;;
   esac
   flag=$word
done
if [ "$name" = delta2pipe ] && [ -f "$in" ] && [ -r "$in" ] &&
   ! head -c 8 -- "$in" | LC_ALL=C grep -q '^JEOL\.NMR'; then
   echo "spex: $in is not a JEOL Delta file" >&2
   status=1
else
   "$SPEX_NMRBIN/$name" "$@"
   status=$?
fi
if [ "$status" -eq 0 ] || [ -n "$out" ] || ! [ -p /dev/stdout ]; then
   exit "$status"
fi
trap '' PIPE
{ printf ' '; } 2>/dev/null || exit "$status"
echo "$name could not read ${in:-its input} (status $status; the log says why)" >> "$SPEX_FAIL_LOG"
echo "spex: $name failed, so the script was stopped: the next program would wait for its data forever" >&2
kill -s KILL 0
"#;

const SORT_PLANES: &str = "sortPlanes.com";

/// `sortPlanes.com`'s input when a call has no `-in`.
const SORT_PLANES_INPUT: &str = "fid/test%03d.fid";

/// Path options of a reconstruction script that name its input files.
const RECON_INPUT_FLAGS: &[&str] = &["-in", "-mask", "-sample"];

/// `ist2D/3D.com -istName X` without `-out` (basicFT's NUS-style
/// extrapolation) written as their `-out X`, which `-istName` overrides:
/// spelled so, it is listed and staged like any output. `None` when the
/// script has no such call.
pub fn istname_as_out(script: &ComScript) -> Option<ComScript> {
    let stages = script.all_stages();
    let any = stages.iter().any(|s| {
        RECON_SCRIPTS.contains(&s.program_name()) && s.has_flag("-istName") && !s.has_flag("-out")
    });
    any.then(|| {
        let mut c = script.clone();
        for n in RECON_SCRIPTS {
            c.rename_call_flag(n, "-istName", "-out");
        }
        c
    })
}

/// What `script` reads by default (`-in Auto`, `-mask`'s default, `-sample
/// Auto`) when the call leaves it out: the scripts' own search lists, looked
/// up beside the data, as absolute paths. `None` when there is nothing to
/// add; an error when the script would find nothing.
fn recon_defaults(name: &str, stage: &Stage, cwd: &Path) -> Result<Vec<String>, RunnerError> {
    let given = |flag: &str| {
        stage
            .flag_value(flag)
            .map(|t| t.value.clone())
            .filter(|v| !v.eq_ignore_ascii_case("auto"))
    };
    let first_file = |t: &str| {
        // nmrPrintf <template> 1: the first plane of a series.
        let mut out = String::new();
        let mut rest = t;
        while let Some(i) = rest.find('%') {
            out.push_str(&rest[..i]);
            let tail = &rest[i + 1..];
            let digits: String = tail.chars().take_while(|c| c.is_ascii_digit()).collect();
            let after = &tail[digits.len()..];
            if let Some(a) = after.strip_prefix('d') {
                let width: usize = digits.trim_start_matches('0').parse().unwrap_or(0);
                out.push_str(&format!("{:0width$}", 1));
                rest = a;
            } else {
                out.push('%');
                rest = tail;
            }
        }
        out.push_str(rest);
        out
    };
    let find = |list: &[&str]| {
        list.iter()
            .find(|t| cwd.join(first_file(t)).exists())
            .map(|t| cwd.join(t).to_string_lossy().into_owned())
    };
    let base = name.trim_end_matches(".com");
    let three_d = base.ends_with("3D");
    let mut extra = Vec::new();
    let input = match given("-in") {
        Some(v) => v,
        None => {
            let list: &[&str] = match (base, three_d) {
                ("ist3D", _) => &[
                    "nuszf.fid",
                    "nuszf/test%03d.fid",
                    "nuszf/spec%03d.fid",
                    "nuszf/test%04d.fid",
                    "nuszf/spec%04d.fid",
                    "test.fid",
                    "spec.fid",
                    "fid/test%03d.fid",
                    "data/test%03d.fid",
                    "fid/spec%03d.fid",
                    "data/spec%03d.fid",
                    "fid/test%04d.fid",
                    "data/test%04d.fid",
                ],
                ("ist2D", _) => &[
                    "nuszf.fid",
                    "test.fid",
                    "spec.fid",
                    "fid/test%03d.fid",
                    "data/test%03d.fid",
                    "fid/spec%03d.fid",
                    "data/spec%03d.fid",
                    "fid/test%04d.fid",
                    "data/test%04d.fid",
                ],
                // basicFT3.com's list, then basicFT2.com's.
                (_, true) => &[
                    "fid/test%03d.fid",
                    "data/test%03d.fid",
                    "fid/spec%03d.fid",
                    "data/spec%03d.fid",
                    "fid/test%04d.fid",
                    "data/test%04d.fid",
                    "test.fid",
                    "spec.fid",
                ],
                (_, false) => &[
                    "test.fid",
                    "spec.fid",
                    "fid/test%03d.fid",
                    "data/test%03d.fid",
                    "fid/spec%03d.fid",
                    "data/spec%03d.fid",
                    "fid/test%04d.fid",
                    "data/test%04d.fid",
                ],
            };
            let found = find(list).ok_or_else(|| {
                RunnerError::Script(format!("{name}: no input FID found; give -in"))
            })?;
            extra.extend(["-in".to_string(), found.clone()]);
            found
        }
    };
    if base.starts_with("ist") && stage.flag_value("-mask").is_none() {
        let mask = if base == "ist3D" || input.contains('%') {
            "mask/test%03d.fid"
        } else {
            "mask.fid"
        };
        extra.extend([
            "-mask".to_string(),
            cwd.join(mask).to_string_lossy().into_owned(),
        ]);
    }
    if (base.starts_with("smile") || base.starts_with("nesta")) && given("-sample").is_none() {
        let mut list = vec![
            "nuslist.sort".to_string(),
            "nuslist".into(),
            "sampling.sch".into(),
        ];
        let mut found_extra: Vec<String> = std::fs::read_dir(cwd)
            .into_iter()
            .flatten()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| {
                n.strip_prefix("schedule")
                    .is_some_and(|r| r.starts_with(|c: char| c.is_ascii_digit()))
                    || n.ends_with(".hdr_3")
            })
            .collect();
        found_extra.sort();
        list.extend(found_extra);
        list.extend(["vclist".to_string(), "fake.nuslist".into()]);
        let refs: Vec<&str> = list.iter().map(String::as_str).collect();
        let sample = find(&refs).ok_or_else(|| {
            RunnerError::Script(format!("{name}: no NUS schedule found; give -sample"))
        })?;
        extra.extend(["-sample".to_string(), sample]);
    }
    Ok(extra)
}

/// A tripwire standing in for a forbidden program.
fn tripwire(name: &str) -> String {
    let why = match name {
        "readROI" => {
            " (it runs under nmrWish; spex's spex-nus stand-in, which reads the \
             plane extraction scripts' regions, was not found)"
        }
        _ => "",
    };
    format!(
        "#!/bin/sh\n\
         # spex: {name} is never run (AGENTS.md invariant 1).\n\
         echo \"{name} $*\" >> \"$SPEX_TRIPWIRE_LOG\"\n\
         echo \"spex: refused to run {name}{why}\" >&2\n\
         exit 126\n"
    )
}

/// NMRPipe scripts that read a plane with `readROI`.
const PLANE_SCRIPTS: &[&str] = &["ext_xy.com", "ext_xz.com", "ext_xa.com"];

/// `-prefix` for `basicAutoPhase.com`'s temporary files, in the job dir.
const AUTOPHASE_PREFIX: &str = "tmp_ps";

/// Per-job directory (every script job, P1-31).
#[derive(Debug)]
struct JobDir {
    root: PathBuf,
}

impl JobDir {
    fn shims(&self) -> PathBuf {
        self.root.join("bin")
    }

    fn home(&self) -> PathBuf {
        self.root.join("home")
    }

    fn tripwire_log(&self) -> PathBuf {
        self.root.join("forbidden.log")
    }

    /// Where reconstruction scripts run.
    fn work(&self) -> PathBuf {
        self.root.join("work")
    }

    /// Failures of the `spex-nus` stand-ins, of scripts run through
    /// [`CHECKED_SHIM`] and of converters in a pipe (`SPEX_FAIL_LOG`).
    fn fail_log(&self) -> PathBuf {
        self.root.join("standin-failures.log")
    }

    /// Creates the directory in `cwd`: shims, symlinks to the resolved
    /// tools, an empty home, a work folder, and the `spex-nus` stand-ins in
    /// place of their tripwires: with `nus` (a reconstruction job) all of
    /// [`NUS_STANDINS`] too, else with `standin` only [`JOB_STANDINS`]
    /// (P1-31).
    fn create(
        cwd: &Path,
        tc: &Toolchain,
        tools: &[(String, PathBuf)],
        nus: Option<&Path>,
        standin: Option<&Path>,
    ) -> Result<Self, RunnerError> {
        let root = cwd.join(format!(".spex-job-{}", atomic_io::unique_tag()));
        std::fs::create_dir(&root).map_err(|e| RunnerError::io(&root, e))?;
        let dir = JobDir { root };
        let build = || -> Result<(), RunnerError> {
            let bin = dir.shims();
            for d in [bin.clone(), dir.home(), dir.work()] {
                std::fs::create_dir(&d).map_err(|e| RunnerError::io(&d, e))?;
            }
            let write_exe = |name: &str, text: &str| -> Result<(), RunnerError> {
                let p = bin.join(name);
                std::fs::write(&p, text).map_err(|e| RunnerError::io(&p, e))?;
                sys::make_executable(&p).map_err(|e| RunnerError::io(&p, e))
            };
            write_exe("prettyPrintCmnd.tcl", PRETTY_PRINT_SHIM)?;
            write_exe(IN_WORK, IN_WORK_SHIM)?;
            write_exe(CHECKED, CHECKED_SHIM)?;
            let mut links: Vec<(String, PathBuf)> = tools.to_vec();
            let mut standins: Vec<(&str, &Path)> = Vec::new();
            for (names, binary) in [(NUS_STANDINS, nus), (JOB_STANDINS, nus.or(standin))] {
                for name in names {
                    if let Some(b) = binary
                        && !standins.iter().any(|(n, _)| n == name)
                    {
                        standins.push((*name, b));
                    }
                }
            }
            for name in FORBIDDEN_TOOLS {
                if standins.iter().any(|(s, _)| s == name) {
                    continue;
                }
                write_exe(name, &tripwire(name))?;
            }
            links.extend(
                standins
                    .iter()
                    .map(|(n, p)| (n.to_string(), p.to_path_buf())),
            );
            for name in ALLOWED_TOOLS.iter().chain(SCRIPT_HELPERS) {
                let p = tc.nmrbin().join(name);
                if p.is_file() && CONVERTERS.contains(name) {
                    write_exe(name, CONVERTER_SHIM)?;
                } else if p.is_file() {
                    links.push((name.to_string(), p));
                }
            }
            for (name, target) in links {
                let link = bin.join(&name);
                sys::symlink(&target, &link).map_err(|e| RunnerError::io(&link, e))?;
            }
            Ok(())
        };
        match build() {
            Ok(()) => Ok(dir),
            Err(e) => {
                dir.remove();
                Err(e)
            }
        }
    }

    /// What the stand-ins, [`CHECKED_SHIM`] and [`CONVERTER_SHIM`] reported as failed, if anything.
    fn failed(&self) -> Option<String> {
        let text = std::fs::read_to_string(self.fail_log()).ok()?;
        let lines: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
        (!lines.is_empty()).then(|| lines.join("; "))
    }

    /// What reached a tripwire, if anything.
    fn tripped(&self) -> Option<String> {
        let text = std::fs::read_to_string(self.tripwire_log()).ok()?;
        let first = text.lines().next()?.split_whitespace().next()?.to_string();
        Some(first)
    }

    fn remove(&self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

/// Runs `.com` scripts against a verified [`Toolchain`].
#[derive(Debug, Clone)]
pub struct ComRunner {
    toolchain: Toolchain,
    nus_standin: Option<PathBuf>,
    events: broadcast::Sender<FileUpdatedEvent>,
    logs: broadcast::Sender<LogLine>,
}

/// A started script; finish it with [`ScriptJob::finish`].
#[derive(Debug)]
pub struct ScriptJob {
    process: RunningProcess,
    staged: Vec<StagedTarget>,
    temp_script: PathBuf,
    job_dir: Option<JobDir>,
    /// Working files only this script reads (3D SMILE extrapolation's
    /// `tmp/` and `ft1/`), removed when it ends.
    scratch: Option<JobDir>,
    guard: Option<Guard>,
    /// Kept until the last of the job's files is dealt with.
    _record: Option<Record>,
    events: broadcast::Sender<FileUpdatedEvent>,
}

/// Whether `name` is one of the files of a series: `fid/test001.fid` of
/// `fid/test%03d.fid`.
fn is_plane_of(name: &str, template: &str) -> bool {
    let Some((before, field)) = template.split_once('%') else {
        return false;
    };
    let Some((width, after)) = field.split_once('d') else {
        return false;
    };
    let number = name
        .strip_prefix(before)
        .and_then(|n| n.strip_suffix(after));
    width.bytes().all(|b| b.is_ascii_digit())
        && number.is_some_and(|n| {
            !n.is_empty()
                && n.len() >= width.parse().unwrap_or(1)
                && n.bytes().all(|b| b.is_ascii_digit())
        })
}

impl ComRunner {
    pub fn new(toolchain: Toolchain) -> Self {
        ComRunner {
            toolchain,
            nus_standin: find_nus_standin(),
            events: broadcast::channel(256).0,
            logs: broadcast::channel(LOG_CHANNEL_CAPACITY).0,
        }
    }

    pub fn toolchain(&self) -> &Toolchain {
        &self.toolchain
    }

    /// Uses `path` as the `spex-nus` stand-in binary (default:
    /// [`find_nus_standin`]); `None` refuses reconstruction scripts.
    pub fn with_nus_standin(mut self, path: Option<PathBuf>) -> Self {
        self.nus_standin = path;
        self
    }

    /// The `spex-nus` stand-in binary, if found.
    pub fn nus_standin(&self) -> Option<&Path> {
        self.nus_standin.as_deref()
    }

    /// Atomic-swap notifications for every committed output.
    pub fn subscribe_events(&self) -> broadcast::Receiver<FileUpdatedEvent> {
        self.events.subscribe()
    }

    /// stdout/stderr lines of every script this runner starts.
    pub fn subscribe_logs(&self) -> broadcast::Receiver<LogLine> {
        self.logs.subscribe()
    }

    /// The command that runs `script_path` (in `cwd`) under the NMRPipe
    /// environment.
    pub fn csh_command(&self, script_path: &Path, cwd: &Path) -> CommandSpec {
        let tc = &self.toolchain;
        CommandSpec {
            program: tc.csh().to_path_buf(),
            args: vec!["-f".into(), "-c".into(), CSH_DRIVER.into()],
            cwd: cwd.to_path_buf(),
            env: vec![
                ("SPEX_NMRINIT".into(), tc.init_script().into()),
                ("SPEX_CSH".into(), tc.csh().into()),
                ("SPEX_SCRIPT".into(), script_path.into()),
                (OsString::from("NMRBASE"), tc.nmrbase().into()),
            ],
        }
    }

    /// The first NMRPipe `.com` script of `$NMRBASE/com` that `script`
    /// calls (by name, by a path into that folder, or through `csh`/`sh`/
    /// `source`) and that is not on [`SCRIPT_TOOLS`](crate::env::SCRIPT_TOOLS)
    /// (P1-31). A `.com` file of the user's own, named by a path outside
    /// `$NMRBASE/com`, is not one.
    fn unlisted_nmrpipe_script(&self, script: &ComScript, cwd: &Path) -> Option<String> {
        let com = self.toolchain.com_dir();
        let com_real = std::fs::canonicalize(&com).unwrap_or_else(|_| com.clone());
        let is_nmrpipe_com = |word: &str| -> Option<String> {
            let name = Path::new(word).file_name()?.to_string_lossy().into_owned();
            if !name.ends_with(".com") || crate::env::SCRIPT_TOOLS.contains(&name.as_str()) {
                return None;
            }
            if !com.join(&name).is_file() {
                return None;
            }
            if word.contains('/') {
                let p = if Path::new(word).is_absolute() {
                    PathBuf::from(word)
                } else {
                    cwd.join(word)
                };
                let p = std::fs::canonicalize(&p).ok()?;
                if p.parent() != Some(com_real.as_path()) {
                    return None;
                }
            }
            Some(name)
        };
        for stage in script.all_stages() {
            if let Some(n) = is_nmrpipe_com(&stage.program.value) {
                return Some(n);
            }
            if matches!(
                stage.program_name(),
                "csh" | "tcsh" | "sh" | "bash" | "source" | "exec" | "nice" | "time"
            ) && let Some(a) = stage.args.iter().find(|a| !a.value.starts_with('-'))
                && let Some(n) = is_nmrpipe_com(&a.value)
            {
                return Some(n);
            }
        }
        None
    }

    /// [`csh_command`](Self::csh_command) for a script with a job directory.
    fn csh_command_in(&self, script_path: &Path, cwd: &Path, dir: &JobDir) -> CommandSpec {
        let mut spec = self.csh_command(script_path, cwd);
        spec.args[2] = CSH_DRIVER_SHIMS.into();
        spec.env.extend([
            ("SPEX_SHIMS".into(), dir.shims().into()),
            ("SPEX_NMRBIN".into(), self.toolchain.nmrbin().into()),
            ("SPEX_TRIPWIRE_LOG".into(), dir.tripwire_log().into()),
            ("SPEX_FAIL_LOG".into(), dir.fail_log().into()),
            ("SPEX_JOB_WORK".into(), dir.work().into()),
            (OsString::from("HOME"), dir.home().into()),
        ]);
        spec
    }

    /// Validates and stages `script`, writes the patched copy next to the
    /// data in `cwd`, and starts it.
    pub fn start_script(&self, script: &ComScript, cwd: &Path) -> Result<ScriptJob, RunnerError> {
        let script = &script.with_file_variables();
        let renamed = istname_as_out(script);
        let script = renamed.as_ref().unwrap_or(script);
        // Written out, so that it is the staged copy when this script made it.
        let mut with_input = script.clone();
        let named = with_input.insert_call_args(SORT_PLANES, |s| match s.has_flag("-in") {
            true => Vec::new(),
            false => vec!["-in".into(), SORT_PLANES_INPUT.into()],
        });
        let script = if named > 0 { &with_input } else { script };
        let forbidden = script.forbidden_programs();
        if let Some(name) = forbidden.first() {
            return Err(RunnerError::ForbiddenTool(name.clone()));
        }
        if let Some(name) = self.unlisted_nmrpipe_script(script, cwd) {
            return Err(RunnerError::Script(format!(
                "{name} is one of NMRPipe's scripts ($NMRBASE/com) and is not on spex's \
                 allow-list; spex runs only {} from there (AGENTS.md invariant 1)",
                crate::env::SCRIPT_TOOLS.join(", ")
            )));
        }
        // The helpers a script calls itself (`sethdr` in a pseudo-3D fid.com).
        for stage in script.all_stages() {
            let name = stage.program_name();
            let helper = self.toolchain.nmrbin().join(name);
            if SCRIPT_HELPERS.contains(&name) && helper.is_file() {
                require_64bit(&helper)?;
            }
        }
        let outputs = script.outputs();
        if outputs.is_empty() && !is_autophase_only(script) {
            return Err(RunnerError::Script("script has no -out target".into()));
        }

        // basicFT3.com -nusZF -smile's working files (spex's script keeps
        // basicFT's names): written and read only by this script, so they go
        // in a scratch folder of the job, not beside the data, and are not
        // committed.
        let norm = |p: &str| p.trim_start_matches("./").to_string();
        let reads: Vec<String> = script
            .all_stages()
            .iter()
            .filter_map(|s| s.flag_value("-in").map(|t| norm(&t.value)))
            .collect();
        let scratch_names: Vec<&str> = [SMILE_TMP_3D, SMILE_FT1_3D]
            .into_iter()
            .filter(|n| outputs.iter().any(|o| norm(&o.path) == *n) && reads.iter().any(|r| r == n))
            .collect();
        let scratch_root = (!scratch_names.is_empty())
            .then(|| cwd.join(format!(".spex-scratch-{}", atomic_io::unique_tag())));
        let abs_scratch = match &scratch_root {
            Some(r) => Some(std::path::absolute(r).map_err(|e| RunnerError::io(r, e))?),
            None => None,
        };

        // (path as written, staging) for every output, so a later pipeline
        // that reads an output (a 3D script's `ft2/` pass) reads the staged
        // copy, and both targets share one staging location.
        let mut keyed: Vec<(String, StagedTarget)> = Vec::new();
        let mut failure = None;
        let mut stage = |out: &str| -> Option<String> {
            if failure.is_some()
                || abs_scratch
                    .as_ref()
                    .is_some_and(|r| Path::new(out).starts_with(r))
            {
                return None;
            }
            let key = out.trim_start_matches("./").to_string();
            if let Some((_, s)) = keyed
                .iter()
                .find(|(k, s)| *k == key || s.target == cwd.join(out))
            {
                return Some(s.script_arg.clone());
            }
            match atomic_io::stage_target(cwd, out) {
                Ok(s) => {
                    let arg = s.script_arg.clone();
                    keyed.push((key, s));
                    Some(arg)
                }
                Err(e) => {
                    failure = Some(e);
                    None
                }
            }
        };
        // NMRPipe scripts, resolved under $NMRBASE/com before anything is
        // staged.
        let mut tools: Vec<(String, PathBuf)> = Vec::new();
        for call in script.script_tool_calls() {
            let name = call.program_name().to_string();
            if !tools.iter().any(|(n, _)| *n == name) {
                let path = self.toolchain.script_tool(&name)?;
                tools.push((name, path));
            }
        }

        // copyTau.com rewrites headers in place with sethdr: only this
        // script's own (staged) outputs may be its target (invariant 4).
        let written: Vec<String> = outputs
            .iter()
            .map(|o| o.path.trim_start_matches("./").to_string())
            .collect();
        for t in script.call_args("copyTau.com", 1) {
            if !written.contains(&t.value.trim_start_matches("./").to_string()) {
                return Err(RunnerError::Script(format!(
                    "copyTau.com would rewrite {} in place; it may only update this \
                     script's own -out files",
                    t.value
                )));
            }
        }

        // sortPlanes.com writes sort/test%03d.fid when it has no -out, and
        // inside "`…`" its -out is not one of the script's staged outputs.
        for s in script.all_stages() {
            if s.program_name() == SORT_PLANES
                && !s.flag_value("-out").is_some_and(|t| {
                    written.contains(&t.value.trim_start_matches("./").to_string())
                })
            {
                return Err(RunnerError::Script(format!(
                    "{SORT_PLANES} needs an -out target, in a command of its own"
                )));
            }
        }

        // Reconstruction scripts: the stand-ins must exist, and only -out
        // (which is staged) may name an output.
        let recon: Vec<&str> = tools
            .iter()
            .map(|(n, _)| n.as_str())
            .filter(|n| RECON_SCRIPTS.contains(n))
            .collect();
        // resampleNMR.com (NUS Resampling mode) calls nusCompress.tcl.
        let needs_nus = recon.first().copied().or_else(|| {
            tools
                .iter()
                .map(|(n, _)| n.as_str())
                .find(|n| *n == "resampleNMR.com")
        });
        let nus = match needs_nus {
            None => None,
            Some(name) => Some(self.nus_standin.clone().ok_or_else(|| {
                RunnerError::Toolchain(format!(
                    "{name} needs spex's spex-nus stand-ins (beside the spex binary, or \
                     $SPEX_NUS_BIN), which were not found"
                ))
            })?),
        };
        let abs_cwd = std::path::absolute(cwd).map_err(|e| RunnerError::io(cwd, e))?;
        leftovers::sweep(&abs_cwd);
        let mut recon_extra: Vec<(String, Vec<Vec<String>>)> = Vec::new();
        for name in &recon {
            let mut per_call = Vec::new();
            for s in script
                .all_stages()
                .iter()
                .filter(|s| s.program_name() == *name)
            {
                for flag in ["-istName", "-ft1"] {
                    if s.has_flag(flag) {
                        return Err(RunnerError::Script(format!(
                            "{name} {flag}: spex stages only the -out output of a \
                             reconstruction script (-istName alone is taken as -out)"
                        )));
                    }
                }
                if !s.has_flag("-out") {
                    return Err(RunnerError::Script(format!("{name} needs an -out target")));
                }
                per_call.push(recon_defaults(name, s, &abs_cwd)?);
            }
            recon_extra.push((name.to_string(), per_call));
        }

        let mut patched = script.clone();
        if let Some(root) = &abs_scratch {
            for name in &scratch_names {
                patched.replace_word(name, &root.join(name).to_string_lossy());
            }
        }
        patched.redirect_chained_inputs(&mut stage);
        patched.redirect_call_args("copyTau.com", 1, &mut stage);
        patched.redirect_call_args("nmrPrintf", 0, |t| {
            written
                .iter()
                .any(|w| w == t.trim_start_matches("./"))
                .then(|| stage(t))?
        });
        // A header changed in place is that of the new file, not of the one
        // that the last run left.
        patched.redirect_call_args("sethdr", 0, |t| {
            let name = t.trim_start_matches("./");
            if written.iter().any(|w| w == name) {
                return stage(t);
            }
            let template = written.iter().find(|w| is_plane_of(name, w))?;
            let file = Path::new(name).file_name()?;
            let staged = PathBuf::from(stage(template)?);
            Some(staged.with_file_name(file).to_string_lossy().into_owned())
        });
        patched.redirect_outputs(&mut stage);
        let staged: Vec<StagedTarget> = keyed.into_iter().map(|(_, s)| s).collect();
        if let Some(e) = failure {
            staged.iter().for_each(atomic_io::discard);
            return Err(e);
        }
        // They run in the job's work folder: every path they are given
        // becomes absolute, and what they would find by default is added.
        for (name, per_call) in &recon_extra {
            patched.map_call_flag_values(name, &[RECON_INPUT_FLAGS, &["-out"]].concat(), |_, v| {
                (!v.eq_ignore_ascii_case("auto")
                    && !v.eq_ignore_ascii_case("none")
                    && Path::new(v).is_relative())
                .then(|| abs_cwd.join(v).to_string_lossy().into_owned())
            });
            let mut calls = per_call.iter();
            patched.insert_call_args(name, |_| calls.next().cloned().unwrap_or_default());
        }

        // ext_xz.com and ext_xa.com always read the plane with readROI, and
        // sortPlanes.com always sorts with sortRList.tcl.
        let standin = self.nus_standin.clone();
        let needs = |name: &str| match name {
            "ext_xz.com" | "ext_xa.com" => Some("readROI"),
            SORT_PLANES => Some("sortRList.tcl"),
            _ => None,
        };
        if standin.is_none()
            && let Some((name, replaced)) = tools.iter().find_map(|(n, _)| Some((n, needs(n)?)))
        {
            staged.iter().for_each(atomic_io::discard);
            return Err(RunnerError::Toolchain(format!(
                "{name} needs spex's spex-nus stand-in for {replaced} (beside the spex \
                 binary, or $SPEX_NUS_BIN), which was not found"
            )));
        }
        let job_dir = match JobDir::create(
            cwd,
            &self.toolchain,
            &tools,
            nus.as_deref(),
            standin.as_deref(),
        ) {
            Ok(d) => {
                // The extracted plane: a scratch FID in the job dir, not
                // beside the data (where another job may use the name).
                for prog in PLANE_SCRIPTS {
                    for t in patched.call_args(prog, 1) {
                        let name = Path::new(&t.value)
                            .file_name()
                            .map(|n| n.to_string_lossy().into_owned())
                            .unwrap_or_else(|| "plane.fid".into());
                        let tag = &prog[4..6];
                        let scratch = d.root.join(format!("{tag}.{name}"));
                        patched.replace_word(&t.value, &scratch.to_string_lossy());
                    }
                }
                let prefix = d.root.join(AUTOPHASE_PREFIX).to_string_lossy().into_owned();
                let script_path = |name: &str| {
                    let (_, p) = tools.iter().find(|(n, _)| n == name).expect("resolved");
                    p.to_string_lossy().into_owned()
                };
                let in_work = d.shims().join(IN_WORK).to_string_lossy().into_owned();
                let checked = d.shims().join(CHECKED).to_string_lossy().into_owned();
                // sortPlanes.com's own way of naming files (unquoted
                // csh words) needs a path without spaces: this one is
                // relative to the script's folder. It removes the folder
                // of its -tmp, so a call's own -tmp is overridden.
                let sort_tmp = d.root.file_name().map_or_else(String::new, |n| {
                    format!("./{}/work/sort/test%03d.fid", n.to_string_lossy())
                });
                patched.resolve_script_tools(
                    |name| {
                        if RECON_SCRIPTS.contains(&name) {
                            in_work.clone()
                        } else if name == SORT_PLANES {
                            checked.clone()
                        } else {
                            script_path(name)
                        }
                    },
                    |name| match name {
                        "basicAutoPhase.com" => vec!["-prefix".into(), prefix.clone()],
                        SORT_PLANES => {
                            vec![script_path(name), "-tmp".into(), sort_tmp.clone()]
                        }
                        n if RECON_SCRIPTS.contains(&n) => {
                            vec![script_path(n), "-noprogress".into()]
                        }
                        _ => Vec::new(),
                    },
                );
                Some(d)
            }
            Err(e) => {
                staged.iter().for_each(atomic_io::discard);
                return Err(e);
            }
        };
        let scratch = match &abs_scratch {
            Some(root) => {
                let dir = JobDir { root: root.clone() };
                let made = scratch_names.iter().try_for_each(|n| {
                    let d = root.join(n);
                    let d = d.parent().unwrap_or(root);
                    std::fs::create_dir_all(d).map_err(|e| RunnerError::io(d, e))
                });
                if let Err(e) = made {
                    dir.remove();
                    staged.iter().for_each(atomic_io::discard);
                    if let Some(d) = &job_dir {
                        d.remove();
                    }
                    return Err(e);
                }
                Some(dir)
            }
            None => None,
        };
        let cleanup = |staged: &[StagedTarget]| {
            staged.iter().for_each(atomic_io::discard);
            for d in job_dir.iter().chain(&scratch) {
                d.remove();
            }
        };

        let temp_script = cwd.join(format!(
            ".spex-run-{}-{}.com",
            std::process::id(),
            staged
                .first()
                .and_then(|s| s.staging.file_name())
                .or_else(|| job_dir.as_ref().and_then(|d| d.root.file_name()))
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default()
        ));
        // csh skips a last line that has no newline, and still exits 0.
        let mut text = patched.text().to_string();
        if !text.ends_with('\n') {
            text.push('\n');
        }
        let mut leftovers = vec![temp_script.clone()];
        leftovers.extend(staged.iter().map(|s| s.staging.clone()));
        leftovers.extend(job_dir.iter().chain(&scratch).map(|d| d.root.clone()));
        let record = Record::keep(cwd, &leftovers);
        if let Err(e) = std::fs::write(&temp_script, text) {
            cleanup(&staged);
            return Err(RunnerError::io(&temp_script, e));
        }

        let command = match &job_dir {
            Some(d) => self.csh_command_in(&temp_script, cwd, d),
            None => self.csh_command(&temp_script, cwd),
        };
        let process = match RunningProcess::spawn_with_logs(command, self.logs.clone()) {
            Ok(p) => p,
            Err(e) => {
                cleanup(&staged);
                let _ = std::fs::remove_file(&temp_script);
                return Err(e);
            }
        };
        leftovers.extend(record.iter().map(|r| r.path().to_owned()));
        let guard = Guard::watch(process.pid(), &leftovers);
        tracing::debug!(pid = process.pid(), script = %temp_script.display(), "started .com script");
        Ok(ScriptJob {
            process,
            staged,
            temp_script,
            job_dir,
            scratch,
            guard,
            _record: record,
            events: self.events.clone(),
        })
    }

    /// Runs `script` in `cwd` to completion.
    pub async fn run_script(
        &self,
        script: &ComScript,
        cwd: &Path,
    ) -> Result<Vec<FileUpdatedEvent>, RunnerError> {
        self.start_script(script, cwd)?.finish().await
    }

    /// Reads, then runs, the script at `path` (its directory is the cwd).
    pub async fn run_script_file(&self, path: &Path) -> Result<Vec<FileUpdatedEvent>, RunnerError> {
        let text = std::fs::read_to_string(path).map_err(|e| RunnerError::io(path, e))?;
        let cwd = path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(Path::new("."));
        self.run_script(&ComScript::parse(&text), cwd).await
    }
}

impl ScriptJob {
    pub fn cancel_handle(&self) -> CancelHandle {
        self.process.cancel_handle()
    }

    pub fn subscribe_logs(&self) -> broadcast::Receiver<LogLine> {
        self.process.subscribe()
    }

    pub fn staged(&self) -> &[StagedTarget] {
        &self.staged
    }

    /// Cancels with the default 2 s grace period.
    pub fn cancel(&self) {
        self.cancel_handle().cancel(Duration::from_secs(2));
    }

    /// Waits for exit, then commits (status 0) or discards (anything else)
    /// the staged outputs and publishes one event per committed target.
    pub async fn finish(self) -> Result<Vec<FileUpdatedEvent>, RunnerError> {
        let outcome = self.process.wait().await;
        // Before anything is put in place: from here on no file is the guard's.
        if let Some(guard) = self.guard {
            guard.dismiss().await;
        }
        let _ = std::fs::remove_file(&self.temp_script);
        let tripped = self.job_dir.as_ref().and_then(JobDir::tripped);
        let failed = self.job_dir.as_ref().and_then(JobDir::failed);
        for d in self.job_dir.iter().chain(&self.scratch) {
            d.remove();
        }
        let outcome = match outcome {
            Ok(o) => o,
            Err(e) => {
                self.staged.iter().for_each(atomic_io::discard);
                return Err(e);
            }
        };
        if let Some(name) = tripped {
            tracing::warn!(%name, "script reached a forbidden program; outputs discarded");
            self.staged.iter().for_each(atomic_io::discard);
            return Err(RunnerError::ForbiddenTool(name));
        }
        if let Some(msg) = failed {
            tracing::warn!(%msg, "a step of the script failed; outputs discarded");
            self.staged.iter().for_each(atomic_io::discard);
            return Err(RunnerError::Script(format!(
                "a step of the script failed: {msg}"
            )));
        }
        tracing::debug!(status = ?outcome.status, cancelled = outcome.cancelled, "script exited");
        let events = atomic_io::finish(&self.staged, &outcome)?;
        for ev in &events {
            let _ = self.events.send(ev.clone());
        }
        Ok(events)
    }
}

#[cfg(test)]
mod autophase_only_tests {
    use super::*;

    #[test]
    fn only_the_auto_phase_block_may_go_without_an_out_target() {
        let block = "set xP0 = (`basicAutoPhase.com -in test.fid -apOrd 0`)\n\
                     nmrPrintf \"Auto-Phase xP0: %.1f\\n\" $xP0\n";
        assert!(is_autophase_only(&ComScript::parse(block)));
        for other in [
            "nmrPrintf \"hello\\n\"\n",
            "set x = 1\n",
            &format!("{block}nmrPipe -in test.fid -fn FT\n"),
            &format!("{block}set y = (`basicFT2.com -in test.fid`)\n"),
            &format!("{block}set y = (`cat test.fid`)\n"),
        ] {
            assert!(!is_autophase_only(&ComScript::parse(other)), "{other}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::is_plane_of;

    #[test]
    fn planes_of_a_series() {
        let t = "fid/test%03d.fid";
        assert!(is_plane_of("fid/test001.fid", t));
        assert!(is_plane_of("fid/test1200.fid", t));
        for other in [
            "fid/test1.fid",
            "fid/test.fid",
            "fid/testabc.fid",
            "test001.fid",
        ] {
            assert!(!is_plane_of(other, t), "{other}");
        }
        assert!(!is_plane_of("test.fid", "test.fid"));
    }
}
