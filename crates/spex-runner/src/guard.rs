//! Ends a script when spex dies without ending it (`SIGKILL`, a crash).
//!
//! Scripts run in process groups of their own, so nothing stops them with
//! spex, and nobody is left to remove their staging files. Each job
//! therefore has a guard: a small `/bin/sh` that waits on a pipe only spex
//! holds the other end of. [`Guard::dismiss`] sends a line and the guard
//! leaves; when the pipe closes without one, spex is gone and the guard
//! stops the script's process group and removes the files it was given.

use std::path::{Path, PathBuf};
use std::process::Stdio;

use tokio::io::AsyncWriteExt;
use tokio::process::{Child, ChildStdin, Command};

use crate::sys;

/// `$1` is the process group, the rest are files and folders to remove.
/// The group gets two seconds to end, as on a cancel.
const SCRIPT: &str = r#"trap '' HUP INT TERM
read -r _ && exit 0
group=$1; shift
kill -s TERM -- "-$group" 2>/dev/null
n=0
while [ $n -lt 20 ] && kill -s 0 -- "-$group" 2>/dev/null; do sleep 0.1; n=$((n + 1)); done
kill -s KILL -- "-$group" 2>/dev/null
rm -rf -- "$@"
"#;

/// The guard of one running script. Dropping it counts as spex dying: the
/// script is stopped and its files are removed.
#[derive(Debug)]
pub(crate) struct Guard {
    child: Child,
    pipe: ChildStdin,
}

impl Guard {
    /// Watches over process group `group`. `leftovers` are paths this job
    /// made and nobody else uses. A job runs without a guard when it cannot
    /// start (`None`).
    pub(crate) fn watch(group: u32, leftovers: &[PathBuf]) -> Option<Self> {
        let spawned = leftovers
            .iter()
            .map(std::path::absolute)
            .collect::<std::io::Result<Vec<_>>>()
            .and_then(|paths| {
                let mut cmd = Command::new("/bin/sh");
                cmd.args(["-c", SCRIPT, "spex-guard"])
                    .arg(group.to_string())
                    .args(paths)
                    .env_clear()
                    .env("PATH", "/usr/bin:/bin")
                    .current_dir(Path::new("/"))
                    .stdin(Stdio::piped())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null());
                // Out of reach of what ends spex's own group.
                sys::own_group(&mut cmd);
                cmd.spawn()
            });
        match spawned {
            Ok(mut child) => {
                let pipe = child.stdin.take()?;
                Some(Guard { child, pipe })
            }
            Err(e) => {
                tracing::warn!("no guard for script group {group}: {e}");
                None
            }
        }
    }

    /// The script has ended and its files are spex's to handle. Once this
    /// returns, the guard touches nothing, whatever happens to spex.
    pub(crate) async fn dismiss(mut self) {
        let _ = self.pipe.write_all(b"\n").await;
        let _ = self.pipe.flush().await;
        let _ = self.child.wait().await;
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::executor::{CommandSpec, RunningProcess};
    use std::time::Duration;

    fn tmp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("spex-guard-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("stage")).unwrap();
        for f in ["stage/a.ft2", "run.com", "data.fid"] {
            std::fs::write(d.join(f), "x").unwrap();
        }
        d
    }

    /// Long enough for a busy machine; a test that passes does not wait for it.
    const PATIENCE: Duration = Duration::from_secs(20);

    /// A script whose grandchild makes a file `ready` when it runs, and leaves a
    /// mark once there is a file `go`. It gives up after about a minute, so that
    /// a failed test leaves nothing running.
    fn script(dir: &Path) -> RunningProcess {
        const GRANDCHILD: &str = "(echo x > ready; n=0; while [ ! -e go ] && [ $n -lt 600 ]; do \
            sleep 0.1; n=$((n + 1)); done; echo x > mark) & sleep 60";
        RunningProcess::spawn(CommandSpec {
            program: "/bin/sh".into(),
            args: vec!["-c".into(), GRANDCHILD.into()],
            cwd: dir.to_path_buf(),
            env: vec![],
        })
        .unwrap()
    }

    /// Waits until `path` exists, or until it does not.
    async fn until(path: &Path, exists: bool) {
        let start = std::time::Instant::now();
        while path.exists() != exists {
            assert!(start.elapsed() < PATIENCE, "{path:?}: still not {exists}");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    #[tokio::test]
    async fn without_spex_the_script_stops_and_its_files_go() {
        let dir = tmp("lost");
        let p = script(&dir);
        let guard = Guard::watch(p.pid(), &[dir.join("stage"), dir.join("run.com")]).unwrap();
        until(&dir.join("ready"), true).await;
        // What the kernel does to the pipe when spex is killed.
        drop(guard);
        let ended = tokio::time::timeout(PATIENCE, p.wait()).await;
        assert!(!ended.expect("the script goes on").unwrap().success());
        // The guard removes the files last, when it has stopped the whole group:
        // only then may a grandchild that is still there leave its mark.
        until(&dir.join("stage"), false).await;
        until(&dir.join("run.com"), false).await;
        std::fs::write(dir.join("go"), "").unwrap();
        tokio::time::sleep(Duration::from_millis(1000)).await;
        for f in ["go", "ready"] {
            std::fs::remove_file(dir.join(f)).unwrap();
        }
        let left: Vec<_> = std::fs::read_dir(&dir)
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert_eq!(left, ["data.fid"], "a grandchild went on");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn a_dismissed_guard_touches_nothing() {
        let dir = tmp("dismissed");
        let p = script(&dir);
        let guard = Guard::watch(p.pid(), &[dir.join("stage"), dir.join("run.com")]).unwrap();
        guard.dismiss().await;
        // The script is still running: its grandchild answers.
        std::fs::write(dir.join("go"), "").unwrap();
        until(&dir.join("mark"), true).await;
        assert!(dir.join("stage/a.ft2").exists() && dir.join("run.com").exists());
        p.cancel_handle().cancel(Duration::ZERO);
        p.wait().await.unwrap();
        std::fs::remove_dir_all(dir).unwrap();
    }
}
