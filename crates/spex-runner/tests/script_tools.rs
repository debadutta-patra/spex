//! Scripts that call NMRPipe's own scripts (`SCRIPT_TOOLS`), against a fake
//! `$NMRBASE`: nothing here runs NMRPipe. Needs a C shell; skipped without.
//!
//! The fake `basicAutoPhase.com` reports what the runner gave it: its first
//! arguments (the `-prefix` the runner inserts), what the
//! `prettyPrintCmnd.tcl` stand-in prints, and `HOME`; or it calls `nmrWish`.

// Jobs run on Unix only.
#![cfg(unix)]

use std::path::{Path, PathBuf};

use spex_runner::env::DEFAULT_BINTYPE;
use spex_runner::{ComRunner, ComScript, RunnerError, Toolchain};

struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Self {
        let p = std::env::temp_dir().join(format!("spex-tools-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&p);
        std::fs::create_dir_all(&p).unwrap();
        TempDir(p)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn have_csh() -> bool {
    ["/bin/csh", "/usr/bin/csh", "/bin/tcsh", "/usr/bin/tcsh"]
        .iter()
        .any(|p| Path::new(p).is_file())
}

fn exe(path: &Path, text: &[u8]) {
    use std::os::unix::fs::PermissionsExt;
    std::fs::write(path, text).unwrap();
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
}

/// A fake NMRPipe tree whose `basicAutoPhase.com` has `body`. Binaries are
/// 64-bit ELF headers only: the scripts never run them.
fn fake_nmrbase(root: &Path, body: &str) -> PathBuf {
    let base = root.join("nmrpipe");
    let bin = base.join(format!("nmrbin.{DEFAULT_BINTYPE}"));
    let com = base.join("com");
    std::fs::create_dir_all(&bin).unwrap();
    std::fs::create_dir_all(&com).unwrap();
    std::fs::write(com.join(format!("nmrInit.{DEFAULT_BINTYPE}.com")), "#\n").unwrap();
    let mut elf = vec![0x7F, b'E', b'L', b'F', 2];
    elf.resize(64, 0);
    for t in ["nmrPipe", "phaseNMR"] {
        exe(&bin.join(t), &elf);
    }
    exe(
        &com.join("basicAutoPhase.com"),
        format!("#!/bin/csh -f\n{body}\n").as_bytes(),
    );
    base
}

/// Runs `set xP0 = (`basicAutoPhase.com …`)`, then writes `$xP0` to
/// `out.dat` through a staged `-out`.
async fn run(tag: &str, body: &str) -> (TempDir, Result<(), RunnerError>) {
    let tmp = TempDir::new(tag);
    let base = fake_nmrbase(&tmp.0, body);
    let data = tmp.0.join("data");
    std::fs::create_dir_all(&data).unwrap();
    let runner = ComRunner::new(Toolchain::discover(&base, DEFAULT_BINTYPE).unwrap());
    let script = ComScript::parse(
        "#!/bin/csh\n\
         set xP0 = (`basicAutoPhase.com -in test.fid -apOrd 0`)\n\
         /bin/sh -c 'echo \"$0\" > \"$2\"' \"$xP0\" -out out.dat\n",
    );
    let result = runner.run_script(&script, &data).await.map(|_| ());
    (tmp, result)
}

fn leftovers(dir: &Path) -> Vec<String> {
    std::fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|n| n != "out.dat")
        .collect()
}

#[tokio::test]
async fn script_tools_run_from_nmrbase_with_a_job_directory() {
    if !have_csh() {
        eprintln!("skipped: no C shell");
        return;
    }
    let (tmp, result) = run(
        "ok",
        "set pp = (`prettyPrintCmnd.tcl basicFT2.com -in x`)\n\
         echo \"$argv[1] $argv[2]:t $pp[1] $HOME:t -98.00\"",
    )
    .await;
    result.unwrap();
    let data = tmp.0.join("data");
    let out = std::fs::read_to_string(data.join("out.dat")).unwrap();
    // -prefix <job dir>/tmp_ps, the stand-in's comment, an empty home.
    assert_eq!(out.trim(), "-prefix tmp_ps # home -98.00");
    // The job directory and the temporary script are gone.
    assert_eq!(leftovers(&data), Vec::<String>::new());
}

#[tokio::test]
async fn reaching_nmrwish_fails_the_job() {
    if !have_csh() {
        eprintln!("skipped: no C shell");
        return;
    }
    for (tag, body) in [
        ("wish", "nmrWish -notk x.tcl\necho -98.00"),
        ("draw", "nmrDraw -in test.fid\necho -98.00"),
        // IST's use of prettyPrintCmnd.tcl prints a command to run.
        (
            "ist",
            "prettyPrintCmnd.tcl -nocomment ist2D.com\necho -98.00",
        ),
    ] {
        let (tmp, result) = run(tag, body).await;
        assert!(
            matches!(result, Err(RunnerError::ForbiddenTool(_))),
            "{tag}: {result:?}"
        );
        let data = tmp.0.join("data");
        assert!(!data.join("out.dat").exists(), "{tag}");
        assert_eq!(leftovers(&data), Vec::<String>::new(), "{tag}");
    }
}

#[tokio::test]
async fn unknown_or_missing_script_tools_are_refused() {
    let tmp = TempDir::new("missing");
    let base = fake_nmrbase(&tmp.0, "echo 0");
    std::fs::remove_file(base.join("com/basicAutoPhase.com")).unwrap();
    if !have_csh() {
        eprintln!("skipped: no C shell");
        return;
    }
    let runner = ComRunner::new(Toolchain::discover(&base, DEFAULT_BINTYPE).unwrap());
    let script = ComScript::parse(
        "set xP0 = (`basicAutoPhase.com -in test.fid`)\nnmrPipe -in a -out b.ft2\n",
    );
    assert!(matches!(
        runner.run_script(&script, &tmp.0).await,
        Err(RunnerError::Toolchain(_))
    ));
    let script = ComScript::parse("set x = (`nmrWish -f a.tcl`)\nnmrPipe -in a -out b.ft2\n");
    assert!(matches!(
        runner.run_script(&script, &tmp.0).await,
        Err(RunnerError::ForbiddenTool(_))
    ));
    assert_eq!(leftovers(&tmp.0), vec!["nmrpipe".to_string()]);
}

/// Runs `script` in a fresh `data/` directory of a fake tree whose
/// `$NMRBASE/com` also has `scripts` (name, csh body).
async fn run_with(
    tag: &str,
    scripts: &[(&str, &str)],
    script: &str,
) -> (TempDir, Result<(), RunnerError>) {
    let tmp = TempDir::new(tag);
    let base = fake_nmrbase(&tmp.0, "echo 0");
    for (name, body) in scripts {
        exe(
            &base.join("com").join(name),
            format!("#!/bin/csh -f\n{body}\n").as_bytes(),
        );
    }
    let data = tmp.0.join("data");
    std::fs::create_dir_all(&data).unwrap();
    // No spex-nus: readROI is a tripwire (see run_with_standin).
    let runner =
        ComRunner::new(Toolchain::discover(&base, DEFAULT_BINTYPE).unwrap()).with_nus_standin(None);
    let result = runner
        .run_script(&ComScript::parse(script), &data)
        .await
        .map(|_| ());
    (tmp, result)
}

/// `basicFT2.com -xy`'s form: the plane `ext_xy.com` writes, read by the
/// pipeline, then removed.
const XY_SCRIPT: &str = "#!/bin/csh\n\n\
    if (-e tmp42.fid) then\n   /bin/rm -f tmp42.fid\nendif\n\n\
    ext_xy.com fid/test%03d.fid tmp42.fid 3 1\n\n\
    /bin/sh -c 'cat \"$0\" > \"$2\"' tmp42.fid -out out.dat\n\n\
    foreach i (tmp42.fid)\n   if (-e $i) then\n      /bin/rm -f $i\n   endif\nend\n";

#[tokio::test]
async fn ext_xy_writes_its_plane_in_the_job_directory() {
    if !have_csh() {
        eprintln!("skipped: no C shell");
        return;
    }
    // The plane's path tells where the runner put it.
    let (tmp, result) = run_with(
        "xy",
        &[("ext_xy.com", "echo \"$1 $2:h:h:t $2:h:t $2:t $3 $4\" > $2")],
        XY_SCRIPT,
    )
    .await;
    result.unwrap();
    let data = tmp.0.join("data");
    let out = std::fs::read_to_string(data.join("out.dat")).unwrap();
    // <data>/.spex-job-…/xy.tmp42.fid
    let w: Vec<&str> = out.split_whitespace().collect();
    assert_eq!(w.len(), 6, "{out:?}");
    assert_eq!(
        [w[0], w[1], w[3], w[4], w[5]],
        ["fid/test%03d.fid", "data", "xy.tmp42.fid", "3", "1"]
    );
    assert!(w[2].starts_with(".spex-job-"), "{out:?}");
    assert_eq!(leftovers(&data), Vec::<String>::new());
}

#[tokio::test]
async fn ext_xy_reaching_readroi_fails_the_job() {
    if !have_csh() {
        eprintln!("skipped: no C shell");
        return;
    }
    // ext_xy.com's branch for single-file 3D or cube-series 4D input.
    let (tmp, result) = run_with(
        "roi",
        &[(
            "ext_xy.com",
            "readROI -in $1 -ndim 3 -out stdout > $2\necho plane > $2",
        )],
        XY_SCRIPT,
    )
    .await;
    assert!(
        matches!(&result, Err(RunnerError::ForbiddenTool(n)) if n == "readROI"),
        "{result:?}"
    );
    let data = tmp.0.join("data");
    assert_eq!(leftovers(&data), Vec::<String>::new());
}

/// Like [`run_with`], with `standin` as the `spex-nus` binary (`None`: not
/// found).
async fn run_with_standin(
    tag: &str,
    scripts: &[(&str, &str)],
    script: &str,
    standin: Option<&str>,
) -> (TempDir, Result<(), RunnerError>) {
    let tmp = TempDir::new(tag);
    let base = fake_nmrbase(&tmp.0, "echo 0");
    for (name, body) in scripts {
        exe(
            &base.join("com").join(name),
            format!("#!/bin/csh -f\n{body}\n").as_bytes(),
        );
    }
    let nus = standin.map(|body| {
        let p = tmp.0.join("spex-nus");
        exe(&p, format!("#!/bin/sh\n{body}\n").as_bytes());
        p
    });
    let data = tmp.0.join("data");
    std::fs::create_dir_all(&data).unwrap();
    let runner =
        ComRunner::new(Toolchain::discover(&base, DEFAULT_BINTYPE).unwrap()).with_nus_standin(nus);
    let result = runner
        .run_script(&ComScript::parse(script), &data)
        .await
        .map(|_| ());
    (tmp, result)
}

/// P1-31: `ext_xz.com` and `ext_xa.com` are allowed; the `readROI` they
/// reach is the `spex-nus` stand-in, and their plane goes in the job
/// directory as `ext_xy.com`'s does.
#[tokio::test]
async fn ext_xz_and_ext_xa_read_through_the_readroi_standin() {
    if !have_csh() {
        eprintln!("skipped: no C shell");
        return;
    }
    for (prog, input) in [
        ("ext_xz.com", "fid/test%03d.fid"),
        ("ext_xa.com", "fid/test%03d%03d.fid"),
    ] {
        let script = XY_SCRIPT.replace("ext_xy.com fid/test%03d.fid", &format!("{prog} {input}"));
        let (tmp, result) = run_with_standin(
            prog,
            &[(prog, "readROI -in $1 -ndim 3 -complex -out stdout > $2")],
            &script,
            Some("echo \"$(basename \"$0\") $*\""),
        )
        .await;
        result.unwrap();
        let data = tmp.0.join("data");
        let out = std::fs::read_to_string(data.join("out.dat")).unwrap();
        assert_eq!(
            out.trim(),
            format!("readROI -in {input} -ndim 3 -complex -out stdout"),
            "{prog}"
        );
        assert_eq!(leftovers(&data), Vec::<String>::new(), "{prog}");
    }
}

/// Without the `spex-nus` stand-in, `ext_xz.com`/`ext_xa.com` are refused
/// before running, and `readROI` called directly is always refused.
#[tokio::test]
async fn ext_xz_without_the_standin_and_readroi_are_refused_before_running() {
    if !have_csh() {
        eprintln!("skipped: no C shell");
        return;
    }
    for (line, want_forbidden) in [
        ("ext_xz.com fid/test%03d.fid tmp.fid 1 1", false),
        ("ext_xa.com fid/test%03d%03d.fid tmp.fid 1 1", false),
        ("readROI -in a.fid -out stdout", true),
    ] {
        let (tmp, result) = run_with_standin(
            "xz-none",
            &[
                ("ext_xz.com", "nmrWish x\necho > $2"),
                ("ext_xa.com", "nmrWish x\necho > $2"),
            ],
            &format!("{line}\nnmrPipe -in tmp.fid -out b.ft2\n"),
            None,
        )
        .await;
        if want_forbidden {
            assert!(
                matches!(&result, Err(RunnerError::ForbiddenTool(n)) if n == "readROI"),
                "{line}: {result:?}"
            );
        } else {
            assert!(
                matches!(&result, Err(RunnerError::Toolchain(m)) if m.contains("spex-nus")),
                "{line}: {result:?}"
            );
        }
        assert_eq!(
            leftovers(&tmp.0.join("data")),
            Vec::<String>::new(),
            "{line}"
        );
    }
}

/// The end of the `fid.com` NMRPipe's `bruker` writes for a pseudo-3D series,
/// which goes on after `sortPlanes.com`.
const SORTED_FID_COM: &str = "#!/bin/csh\n\
     /bin/sh -c 'echo plane > `dirname $1`/test001.fid' -out ./fid/test%03d.fid\n\
     sortPlanes.com -in ./fid/test%03d.fid -out ./fid/test%03d.fid -tau 2.0 1.0 -title\n\
     sleep 0\n";

/// `sortPlanes.com` works on the staged planes, keeps its working copies in
/// the job directory whatever `-tmp` the call has (it removes that folder),
/// and sorts with the `sortRList.tcl` stand-in.
#[tokio::test]
async fn sort_planes_works_on_the_staged_planes() {
    if !have_csh() {
        eprintln!("skipped: no C shell");
        return;
    }
    let no_input = SORTED_FID_COM.replace("com -in ./fid/test%03d.fid", "com");
    let own_tmp = SORTED_FID_COM.replace(" -title", " -title -tmp fid/x%03d.fid");
    for script in [SORTED_FID_COM, &no_input, &own_tmp] {
        let (tmp, result) = run_with_standin(
            "sort",
            &[(
                "sortPlanes.com",
                "if (\"$1\" != \"-tmp\") exit 3\n\
                 set tmp = $2:h\n\
                 mkdir $tmp\n\
                 set args = ($argv[3-])\n\
                 set order = `sortRList.tcl -r 2.0 1.0 -up`\n\
                 set dir = $args[2]:h\n\
                 cat $dir/test001.fid > $tmp/a\n\
                 echo \"$tmp:t $order $args[1] $args[3] $args[4]:h:t\" >> $tmp/a\n\
                 mv $tmp/a $dir/test001.fid",
            )],
            script,
            Some("echo \"$(basename \"$0\") $#\""),
        )
        .await;
        result.unwrap();
        let data = tmp.0.join("data");
        let out = std::fs::read_to_string(data.join("fid/test001.fid")).unwrap();
        let (plane, seen) = out.split_once('\n').unwrap();
        assert_eq!(plane, "plane", "{script}");
        // -in and -out are the same staged folder, beside the final one.
        assert!(
            seen.starts_with("sort sortRList.tcl 4 -in -out .fid.spex-stage-"),
            "{seen}"
        );
        assert_eq!(leftovers(&data), vec!["fid".to_string()]);
    }
}

/// An error of `sortPlanes.com` fails the job although the script goes on
/// after it; without the stand-in, without `-out`, and where its `-out`
/// cannot be staged (inside quotes) it is refused before anything runs.
#[tokio::test]
async fn sort_planes_errors_fail_the_job() {
    if !have_csh() {
        eprintln!("skipped: no C shell");
        return;
    }
    let ok = "echo sorted";
    // The first command that fails stops it, not only its own `exit 1`.
    for (body, standin, script, want) in [
        (
            "exit 1",
            Some("echo 2 1"),
            SORTED_FID_COM.to_string(),
            "sortPlanes.com stopped with status 1",
        ),
        (
            "false\necho sorted",
            Some("echo 2 1"),
            SORTED_FID_COM.to_string(),
            "sortPlanes.com stopped with status 1",
        ),
        (
            ok,
            None,
            SORTED_FID_COM.to_string(),
            "stand-in for sortRList.tcl",
        ),
        (
            ok,
            Some("echo 2 1"),
            SORTED_FID_COM.replace(" -out ./fid/test%03d.fid -tau", " -tau"),
            "needs an -out target",
        ),
        (
            ok,
            Some("echo 2 1"),
            "nmrPipe -in a -out b.fid\nset x = \"`sortPlanes.com -in c/t%03d.fid -out c/t%03d.fid -tau 1`\"\n".to_string(),
            "needs an -out target",
        ),
    ] {
        let (tmp, result) =
            run_with_standin("sort-bad", &[("sortPlanes.com", body)], &script, standin).await;
        let e = result.unwrap_err().to_string();
        assert!(e.contains(want), "{want}: {e}");
        assert_eq!(
            leftovers(&tmp.0.join("data")),
            Vec::<String>::new(),
            "{want}"
        );
    }
}

/// P1-31 (C1): a hand-written script may call only the allow-listed NMRPipe
/// scripts. Another `.com` of `$NMRBASE/com` (here one that would start
/// nmrWish, as `ext_xz.com` did before P1-31), by name, by path or through
/// `csh`, is refused before anything runs, naming it; a `.tcl` script is
/// refused as before. Nothing reaches the fake nmrWish, which would leave
/// `wish.log` behind.
#[tokio::test]
async fn unlisted_nmrpipe_scripts_are_refused_before_running() {
    if !have_csh() {
        eprintln!("skipped: no C shell");
        return;
    }
    let tmp = TempDir::new("unlisted");
    let base = fake_nmrbase(&tmp.0, "echo 0");
    let log = tmp.0.join("wish.log");
    exe(
        &base.join("com/showPlane.com"),
        format!("#!/bin/csh -f\necho ran > {}\n", log.display()).as_bytes(),
    );
    exe(
        &base.join("com/proj3D.tcl"),
        format!("#!/bin/sh\necho ran > {}\n", log.display()).as_bytes(),
    );
    let data = tmp.0.join("data");
    std::fs::create_dir_all(&data).unwrap();
    let runner = ComRunner::new(Toolchain::discover(&base, DEFAULT_BINTYPE).unwrap());
    let com = base.join("com");
    for line in [
        "showPlane.com -in test.fid".to_string(),
        format!("{}/showPlane.com -in test.fid", com.display()),
        "csh -f showPlane.com".to_string(),
        "set n = (`showPlane.com -count`)".to_string(),
    ] {
        let script = ComScript::parse(&format!("{line}\nnmrPipe -in a -out b.ft2\n"));
        let result = runner.run_script(&script, &data).await;
        assert!(
            matches!(&result, Err(RunnerError::Script(m)) if m.starts_with("showPlane.com ")),
            "{line}: {result:?}"
        );
    }
    let script = ComScript::parse("proj3D.tcl -in ft/test%03d.ft3\nnmrPipe -in a -out b.ft2\n");
    assert!(matches!(
        runner.run_script(&script, &data).await,
        Err(RunnerError::ForbiddenTool(n)) if n == "proj3D.tcl"
    ));
    assert!(!log.exists());
    assert_eq!(leftovers(&data), Vec::<String>::new());

    // The user's own .com file (outside $NMRBASE/com) is not refused for
    // its name, even when NMRPipe has one of the same name.
    exe(
        &data.join("showPlane.com"),
        b"#!/bin/sh\necho mine > \"$1\"\n",
    );
    let script = ComScript::parse("./showPlane.com x -out mine.dat\n");
    // Written by the script itself (no staging path is passed to it), so
    // only the refusal matters here.
    let result = runner.run_script(&script, &data).await;
    assert!(!matches!(&result, Err(RunnerError::Script(m)) if m.starts_with("showPlane.com ")));
    assert!(!log.exists());
}

/// P1-31 (C1): every script job has the tripwires on its `PATH`, also one
/// that calls none of NMRPipe's scripts: a script of the user's own that
/// starts nmrWish fails the job, its output is discarded, and nothing is
/// left beside the data.
#[tokio::test]
async fn every_job_has_the_tripwires() {
    if !have_csh() {
        eprintln!("skipped: no C shell");
        return;
    }
    let tmp = TempDir::new("trip");
    let base = fake_nmrbase(&tmp.0, "echo 0");
    let data = tmp.0.join("data");
    std::fs::create_dir_all(&data).unwrap();
    exe(
        &data.join("mine.csh"),
        b"#!/bin/csh -f\nnmrWish -notk x.tcl\n",
    );
    let runner = ComRunner::new(Toolchain::discover(&base, DEFAULT_BINTYPE).unwrap());
    let script = ComScript::parse("./mine.csh\n/bin/sh -c 'echo x > \"$2\"' x -out out.dat\n");
    let result = runner.run_script(&script, &data).await;
    assert!(
        matches!(&result, Err(RunnerError::ForbiddenTool(n)) if n == "nmrWish"),
        "{result:?}"
    );
    assert!(!data.join("out.dat").exists());
    let mut left = leftovers(&data);
    left.retain(|n| n != "mine.csh");
    assert_eq!(left, Vec::<String>::new());
}

/// `basicFT2.com -pseudo3D`'s tail: `copyTau.com` updates the planes the
/// pipeline wrote, in their staging directory, before they are committed.
#[tokio::test]
async fn copy_tau_updates_the_staged_planes() {
    if !have_csh() {
        eprintln!("skipped: no C shell");
        return;
    }
    let write = "/bin/sh -c 'for i in 1 2; do printf plane > \"$(printf \"$2\" $i)\"; done' \
                 x -out ft/test%03d.ft2\n\n";
    let tau = "foreach i (1 2)\n   echo \" tau $1 $2:h:e\" >> `printf $2 $i`\nend";
    let (tmp, result) = run_with(
        "tau",
        &[("copyTau.com", tau)],
        &format!("{write}copyTau.com fid/test%03d.fid ft/test%03d.ft2 -noverb -all\n"),
    )
    .await;
    result.unwrap();
    let data = tmp.0.join("data");
    for i in 1..=2 {
        let text = std::fs::read_to_string(data.join(format!("ft/test00{i}.ft2"))).unwrap();
        // Written into the staging directory (.ft.spex-stage-…), then renamed.
        assert!(
            text.starts_with("plane tau fid/test%03d.fid spex-stage-"),
            "{text:?}"
        );
    }
    let mut left = leftovers(&data);
    left.sort();
    assert_eq!(left, vec!["ft".to_string()]);

    // Aimed at files the script does not write: refused before running.
    let (tmp, result) = run_with(
        "tau-other",
        &[("copyTau.com", tau)],
        &format!("{write}copyTau.com fid/test%03d.fid old/test%03d.ft2 -noverb -all\n"),
    )
    .await;
    assert!(matches!(result, Err(RunnerError::Script(_))), "{result:?}");
    assert!(!tmp.0.join("data/ft").exists());
}
