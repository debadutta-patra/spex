//! A converter that fails in a pipe ends the job: NMRPipe's programs wait
//! forever for the rest of the data. Runs with programs made here, which
//! behave as NMRPipe's do; `nmrpipe_gate.rs` has the real ones.
#![cfg(unix)]

use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::time::Duration;

use spex_runner::env::DEFAULT_BINTYPE;
use spex_runner::{ComRunner, ComScript, RunnerError, Toolchain};

struct TempDir(PathBuf);

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn exe(path: &Path, text: &str) {
    std::fs::write(path, text).unwrap();
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
}

/// Reads to the end of the data, then goes on forever unless that was `done`.
const WAITS: &str = "#!/bin/sh\ngrep -q done && exit 0\nwhile :; do sleep 0.05; done\n";

/// Runs `script` with the input `text` in `raw data`. `None` when there is no
/// C shell here.
async fn run(
    tag: &str,
    text: &str,
    script: &str,
) -> Option<(Result<(), RunnerError>, Vec<String>)> {
    if !["/bin/csh", "/usr/bin/csh", "/bin/tcsh", "/usr/bin/tcsh"]
        .iter()
        .any(|p| Path::new(p).exists())
    {
        eprintln!("skipped: no C shell");
        return None;
    }
    let tmp =
        TempDir(std::env::temp_dir().join(format!("spex-converters-{tag}-{}", std::process::id())));
    let _ = std::fs::remove_dir_all(&tmp.0);
    let base = tmp.0.join("nmrpipe");
    let bin = base.join(format!("nmrbin.{DEFAULT_BINTYPE}"));
    std::fs::create_dir_all(&bin).unwrap();
    std::fs::create_dir_all(base.join("com")).unwrap();
    let init = format!("com/nmrInit.{DEFAULT_BINTYPE}.com");
    std::fs::write(base.join(init), "#\n").unwrap();
    let mut elf = vec![0x7F, b'E', b'L', b'F', 2];
    elf.resize(64, 0);
    std::fs::write(bin.join("nmrPipe"), &elf).unwrap();
    // The programs come after the look at them, which takes only 64-bit ones.
    let runner = ComRunner::new(Toolchain::discover(&base, DEFAULT_BINTYPE).unwrap());
    // Prints its input, and fails unless that has `done` in it.
    let converter = "#!/bin/sh\ncat \"$2\" || exit 1\ngrep -q done \"$2\" && exit 0\n\
                     sleep 0.3\necho \"read error\" >&2\nexit 7\n";
    exe(&bin.join("bruk2pipe"), converter);
    // Never ends on what is not its own.
    exe(&bin.join("delta2pipe"), WAITS);

    let data = tmp.0.join("data");
    std::fs::create_dir_all(&data).unwrap();
    std::fs::write(data.join("raw data"), text).unwrap();
    exe(&data.join("waits"), WAITS);
    exe(&data.join("ends"), "#!/bin/sh\nexit 0\n");
    // Every script needs an output.
    exe(&data.join("makes"), "#!/bin/sh\necho made > \"$2\"\n");
    let script = ComScript::parse(&format!("#!/bin/csh\n{script}\n"));
    let result = tokio::time::timeout(Duration::from_secs(20), runner.run_script(&script, &data))
        .await
        .unwrap_or_else(|_| panic!("{tag}: the job did not end"))
        .map(|_| ());
    let mut left: Vec<String> = std::fs::read_dir(&data)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|n| !["raw data", "waits", "ends", "makes"].contains(&n.as_str()))
        .collect();
    left.sort();
    Some((result, left))
}

#[tokio::test]
async fn a_converter_that_fails_in_a_pipe_ends_the_job() {
    for (tag, input) in [("short", "raw data"), ("missing", "no such file")] {
        let script = format!("bruk2pipe -in '{input}' -x | ./waits\n./makes -out later");
        let Some((result, left)) = run(tag, "half", &script).await else {
            return;
        };
        let why = result.unwrap_err().to_string();
        let status = if tag == "short" { 7 } else { 1 };
        assert!(
            why.contains(&format!(
                "bruk2pipe could not read {input} (status {status};"
            )),
            "{why}"
        );
        assert!(left.is_empty(), "{left:?}");
    }
}

#[tokio::test]
async fn a_converter_that_works_is_left_alone() {
    let script = "bruk2pipe -in 'raw data' | ./waits\nif ($status) exit 1\n./makes -out later";
    if let Some((result, left)) = run("works", "all done", script).await {
        result.unwrap();
        assert_eq!(left, ["later"]);
    }
}

#[tokio::test]
async fn a_failure_that_nothing_waits_for_does_not_stop_the_script() {
    for (tag, step) in [
        ("file", "bruk2pipe -in 'raw data' > part"),
        // Whatever read the pipe has ended.
        ("gone", "bruk2pipe -in 'raw data' | ./ends"),
    ] {
        let Some((result, left)) = run(tag, "half", &format!("{step}\n./makes -out later")).await
        else {
            return;
        };
        result.unwrap();
        assert!(left.contains(&"later".to_owned()), "{tag}: {left:?}");
    }
}

#[tokio::test]
async fn delta2pipe_gets_only_jeol_files() {
    let script = "delta2pipe -in 'raw data' -out test.fid -ov";
    if let Some((result, left)) = run("delta", "not one", script).await {
        let why = result.unwrap_err().to_string();
        assert!(why.contains("raw data is not a JEOL Delta file"), "{why}");
        assert!(left.is_empty(), "{left:?}");
    }
    let script = "delta2pipe -in 'raw data' < 'raw data'\n./makes -out later";
    if let Some((result, left)) = run("jeol", "JEOL.NMR done", script).await {
        result.unwrap();
        assert_eq!(left, ["later"]);
    }
}
