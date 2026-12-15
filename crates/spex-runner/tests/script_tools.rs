//! Scripts that call NMRPipe's own scripts (`SCRIPT_TOOLS`), against a fake
//! `$NMRBASE`: nothing here runs NMRPipe. Needs a C shell; skipped without.
//!
//! The fake `basicAutoPhase.com` reports what the runner gave it: its first
//! arguments (the `-prefix` the runner inserts), what the
//! `prettyPrintCmnd.tcl` stand-in prints, and `HOME`; or it calls `nmrWish`.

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
