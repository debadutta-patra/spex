//! Async subprocess execution with streamed logs and process-group
//! cancellation.
//!
//! Each child is the leader of a new process group, so cancelling also
//! reaches every `nmrPipe` stage of a csh pipeline: `SIGTERM` to the group,
//! then `SIGKILL` once the grace period has passed. Standard input is always
//! `/dev/null`, because `nmrPipe` reads its input from stdin.

use std::collections::VecDeque;
use std::ffi::OsString;
use std::path::PathBuf;
use std::process::{ExitStatus, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::io::{AsyncBufReadExt, AsyncRead, BufReader};
use tokio::process::Command;
use tokio::sync::{broadcast, mpsc};
use tokio::task::JoinHandle;

use crate::RunnerError;

/// One line of child output.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub enum LogLine {
    Stdout(String),
    Stderr(String),
}

/// Lines of stderr kept for error reports.
pub const STDERR_TAIL_LINES: usize = 40;
/// Default broadcast capacity for log channels.
pub const LOG_CHANNEL_CAPACITY: usize = 1024;

/// What to run. `program` must be an absolute path.
#[derive(Debug, Clone)]
pub struct CommandSpec {
    pub program: PathBuf,
    pub args: Vec<OsString>,
    pub cwd: PathBuf,
    pub env: Vec<(OsString, OsString)>,
}

/// How a process ended.
#[derive(Debug, Clone)]
pub struct ExitOutcome {
    pub status: ExitStatus,
    /// The process was stopped by [`CancelHandle::cancel`].
    pub cancelled: bool,
    pub stderr_tail: Vec<String>,
}

impl ExitOutcome {
    pub fn success(&self) -> bool {
        !self.cancelled && self.status.success()
    }
}

/// Requests cancellation of a running process; cheap to clone.
#[derive(Debug, Clone)]
pub struct CancelHandle(mpsc::UnboundedSender<Duration>);

impl CancelHandle {
    /// Sends `SIGTERM` to the process group, then `SIGKILL` after `grace`.
    pub fn cancel(&self, grace: Duration) {
        let _ = self.0.send(grace);
    }
}

/// A spawned process whose output is being streamed.
#[derive(Debug)]
pub struct RunningProcess {
    pid: u32,
    logs: broadcast::Sender<LogLine>,
    cancel: CancelHandle,
    task: JoinHandle<Result<ExitOutcome, RunnerError>>,
}

fn signal_group(pgid: u32, sig: libc::c_int) {
    // SAFETY: kill(2) with a negative pid signals the process group we
    // created for this child; it has no memory-safety preconditions.
    unsafe {
        libc::kill(-(pgid as libc::pid_t), sig);
    }
}

/// Resolves when this process is asked to end: `SIGTERM`, `SIGINT` (Ctrl-C)
/// or `SIGHUP` (its terminal closed). Children are in process groups of their
/// own, which none of these reach, so a host cancels its jobs before it
/// exits. A signal the process was started to ignore (`nohup`) stays ignored.
pub async fn shutdown_signal() {
    use tokio::signal::unix::{SignalKind, signal};
    let mut wanted = Vec::new();
    for sig in [libc::SIGTERM, libc::SIGINT, libc::SIGHUP] {
        if !is_ignored(sig)
            && let Ok(s) = signal(SignalKind::from_raw(sig))
        {
            wanted.push(s);
        }
    }
    std::future::poll_fn(|cx| {
        if wanted.iter_mut().any(|s| s.poll_recv(cx).is_ready()) {
            std::task::Poll::Ready(())
        } else {
            std::task::Poll::Pending
        }
    })
    .await;
}

fn is_ignored(sig: libc::c_int) -> bool {
    // SAFETY: with a null new action, sigaction(2) only writes the current
    // one into `current`, which is a valid, zeroed `sigaction`.
    unsafe {
        let mut current: libc::sigaction = std::mem::zeroed();
        libc::sigaction(sig, std::ptr::null(), &mut current) == 0
            && current.sa_sigaction == libc::SIG_IGN
    }
}

fn pump<R: AsyncRead + Unpin + Send + 'static>(
    reader: R,
    tx: broadcast::Sender<LogLine>,
    make: fn(String) -> LogLine,
    tail: Option<Arc<Mutex<VecDeque<String>>>>,
) -> JoinHandle<()> {
    tokio::spawn(async move {
        let mut reader = BufReader::new(reader);
        let mut bytes = Vec::new();
        // Read to the end whatever the bytes are: a pipe closed early kills
        // the child with SIGPIPE, and tools may print Latin-1.
        while let Ok(1..) = reader.read_until(b'\n', &mut bytes).await {
            let line = String::from_utf8_lossy(&bytes);
            let line = line.strip_suffix('\n').unwrap_or(&line);
            let line = line.strip_suffix('\r').unwrap_or(line).to_string();
            bytes.clear();
            if let Some(t) = &tail {
                let mut t = t.lock().unwrap();
                if t.len() == STDERR_TAIL_LINES {
                    t.pop_front();
                }
                t.push_back(line.clone());
            }
            let _ = tx.send(make(line));
        }
    })
}

/// Removes synthetic `SNAP` / `GLYCIN_DATA_DIR` variables injected by the
/// AppImage launcher hook so child NMRPipe / `spex-nus` processes never see them.
fn scrub_appimage_env(cmd: &mut Command, clean_snap: bool, clean_glycin: bool) {
    if clean_snap {
        cmd.env_remove("SNAP");
        cmd.env_remove("SPEX_APPIMAGE_CLEAN_SNAP");
    }
    if clean_glycin {
        cmd.env_remove("GLYCIN_DATA_DIR");
        cmd.env_remove("SPEX_APPIMAGE_CLEAN_GLYCIN");
    }
}

impl RunningProcess {
    /// Spawns with a fresh log channel. Lines sent before the first
    /// [`subscribe`](Self::subscribe) are not replayed; use
    /// [`spawn_with_logs`](Self::spawn_with_logs) to subscribe first.
    pub fn spawn(spec: CommandSpec) -> Result<Self, RunnerError> {
        let (tx, _) = broadcast::channel(LOG_CHANNEL_CAPACITY);
        Self::spawn_with_logs(spec, tx)
    }

    /// Spawns, publishing output lines on `logs`.
    pub fn spawn_with_logs(
        spec: CommandSpec,
        logs: broadcast::Sender<LogLine>,
    ) -> Result<Self, RunnerError> {
        if !spec.program.is_absolute() {
            return Err(RunnerError::Spawn(format!(
                "program must be an absolute path: {}",
                spec.program.display()
            )));
        }
        let mut cmd = Command::new(&spec.program);
        scrub_appimage_env(
            &mut cmd,
            std::env::var_os("SPEX_APPIMAGE_CLEAN_SNAP").is_some(),
            std::env::var_os("SPEX_APPIMAGE_CLEAN_GLYCIN").is_some(),
        );
        cmd.args(&spec.args)
            .current_dir(&spec.cwd)
            .envs(spec.env.iter().map(|(k, v)| (k, v)))
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .process_group(0)
            .kill_on_drop(true);
        let mut child = cmd
            .spawn()
            .map_err(|e| RunnerError::Spawn(format!("{}: {e}", spec.program.display())))?;
        let pid = child
            .id()
            .ok_or_else(|| RunnerError::Spawn("child exited before its pid was read".into()))?;

        let tail = Arc::new(Mutex::new(VecDeque::new()));
        let out_task = pump(
            child.stdout.take().expect("piped stdout"),
            logs.clone(),
            LogLine::Stdout,
            None,
        );
        let err_task = pump(
            child.stderr.take().expect("piped stderr"),
            logs.clone(),
            LogLine::Stderr,
            Some(tail.clone()),
        );

        let (cancel_tx, mut cancel_rx) = mpsc::unbounded_channel::<Duration>();
        let task = tokio::spawn(async move {
            let mut cancelled = false;
            let status = tokio::select! {
                s = child.wait() => s,
                Some(grace) = cancel_rx.recv() => {
                    cancelled = true;
                    signal_group(pid, libc::SIGTERM);
                    match tokio::time::timeout(grace, child.wait()).await {
                        Ok(s) => s,
                        Err(_) => {
                            signal_group(pid, libc::SIGKILL);
                            child.wait().await
                        }
                    }
                }
            }
            .map_err(|e| RunnerError::Spawn(format!("wait failed: {e}")))?;
            if cancelled {
                // Stragglers in the group (e.g. a pipeline stage that
                // ignored SIGTERM) must not outlive the cancel.
                signal_group(pid, libc::SIGKILL);
            }
            // Readers end at EOF; a leaked grandchild holding the pipe must
            // not block us forever.
            for t in [out_task, err_task] {
                let abort = t.abort_handle();
                if tokio::time::timeout(Duration::from_secs(2), t)
                    .await
                    .is_err()
                {
                    abort.abort();
                }
            }
            let stderr_tail = tail.lock().unwrap().iter().cloned().collect();
            Ok(ExitOutcome {
                status,
                cancelled,
                stderr_tail,
            })
        });

        Ok(RunningProcess {
            pid,
            logs,
            cancel: CancelHandle(cancel_tx),
            task,
        })
    }

    /// Process id, which is also the process-group id.
    pub fn pid(&self) -> u32 {
        self.pid
    }

    pub fn subscribe(&self) -> broadcast::Receiver<LogLine> {
        self.logs.subscribe()
    }

    pub fn cancel_handle(&self) -> CancelHandle {
        self.cancel.clone()
    }

    /// Waits for exit and for the output streams to drain.
    pub async fn wait(self) -> Result<ExitOutcome, RunnerError> {
        self.task
            .await
            .map_err(|e| RunnerError::Spawn(format!("executor task failed: {e}")))?
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    fn sh(script: &str) -> CommandSpec {
        CommandSpec {
            program: "/bin/sh".into(),
            args: vec!["-c".into(), script.into()],
            cwd: std::env::temp_dir(),
            env: vec![],
        }
    }

    #[tokio::test]
    async fn streams_stdout_and_stderr() {
        let (tx, mut rx) = broadcast::channel(64);
        let p =
            RunningProcess::spawn_with_logs(sh("echo out1; echo err1 >&2; echo out2; exit 3"), tx)
                .unwrap();
        let outcome = p.wait().await.unwrap();
        assert_eq!(outcome.status.code(), Some(3));
        assert!(!outcome.success());
        assert_eq!(outcome.stderr_tail, vec!["err1"]);
        let mut lines = Vec::new();
        while let Ok(l) = rx.try_recv() {
            lines.push(l);
        }
        assert!(lines.contains(&LogLine::Stdout("out1".into())));
        assert!(lines.contains(&LogLine::Stdout("out2".into())));
        assert!(lines.contains(&LogLine::Stderr("err1".into())));
    }

    #[tokio::test]
    async fn output_that_is_not_utf8_does_not_stop_the_process() {
        let (tx, mut rx) = broadcast::channel(64);
        // 0xE9 is é in Latin-1. The second line is only written if the pipe
        // is still open; the last one has no newline.
        let p = RunningProcess::spawn_with_logs(
            sh(r"printf 'caf\351\r\n'; sleep 0.2; echo after || exit 9; printf 'err\351' >&2; printf end"),
            tx,
        )
        .unwrap();
        let outcome = p.wait().await.unwrap();
        assert!(outcome.success(), "{:?}", outcome.status);
        assert_eq!(outcome.stderr_tail, ["err\u{fffd}"]);
        let mut out = Vec::new();
        while let Ok(l) = rx.try_recv() {
            if let LogLine::Stdout(l) = l {
                out.push(l);
            }
        }
        assert_eq!(out, ["caf\u{fffd}", "after", "end"]);
    }

    #[tokio::test]
    async fn stdin_is_null() {
        // `cat` with no file reads stdin; with /dev/null it exits at once.
        let p = RunningProcess::spawn(sh("cat; echo done")).unwrap();
        let o = tokio::time::timeout(Duration::from_secs(5), p.wait())
            .await
            .expect("cat must not block on stdin")
            .unwrap();
        assert!(o.success());
    }

    #[tokio::test]
    async fn cancel_kills_whole_group_with_sigkill_fallback() {
        let marker = std::env::temp_dir().join(format!("spex-exec-grp-{}", std::process::id()));
        let _ = std::fs::remove_file(&marker);
        // The leader ignores TERM; a grandchild pipeline would write the
        // marker after 3 s unless it is killed with the group.
        let script = format!(
            "trap '' TERM; (sleep 3; touch {}) | cat & wait",
            marker.display()
        );
        let p = RunningProcess::spawn(sh(&script)).unwrap();
        let handle = p.cancel_handle();
        tokio::time::sleep(Duration::from_millis(200)).await;
        let t0 = Instant::now();
        handle.cancel(Duration::from_millis(300));
        let o = p.wait().await.unwrap();
        assert!(o.cancelled && !o.success());
        assert!(t0.elapsed() < Duration::from_secs(3));
        tokio::time::sleep(Duration::from_millis(3500)).await;
        assert!(!marker.exists(), "grandchild survived cancellation");
    }

    #[tokio::test]
    async fn rejects_relative_program() {
        let mut s = sh("true");
        s.program = "sh".into();
        assert!(RunningProcess::spawn(s).is_err());
    }

    #[tokio::test]
    async fn scrubs_synthetic_appimage_env_vars() {
        let mut cmd = Command::new("/bin/sh");
        cmd.args([
            "-c",
            r#"printf 'SNAP=%s GLYCIN=%s CLEAN_S=%s CLEAN_G=%s' "${SNAP-unset}" "${GLYCIN_DATA_DIR-unset}" "${SPEX_APPIMAGE_CLEAN_SNAP-unset}" "${SPEX_APPIMAGE_CLEAN_GLYCIN-unset}""#,
        ])
        .env("SNAP", "spex-appimage")
        .env("GLYCIN_DATA_DIR", "/tmp/spex-glycin")
        .env("SPEX_APPIMAGE_CLEAN_SNAP", "1")
        .env("SPEX_APPIMAGE_CLEAN_GLYCIN", "1");
        scrub_appimage_env(&mut cmd, true, true);
        let out = cmd.output().await.unwrap();
        assert!(out.status.success());
        assert_eq!(
            String::from_utf8_lossy(&out.stdout),
            "SNAP=unset GLYCIN=unset CLEAN_S=unset CLEAN_G=unset"
        );
    }
}
