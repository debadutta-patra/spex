//! Async subprocess execution with streamed logs and process-group
//! cancellation.
//!
//! Each child is the leader of a new process group, so cancelling also
//! reaches every `nmrPipe` stage of a csh pipeline: `SIGTERM` to the group,
//! then `SIGKILL` once the grace period has passed. Standard input is always
//! `/dev/null`, because `nmrPipe` reads its input from stdin.

use std::collections::{HashMap, VecDeque};
use std::ffi::OsString;
use std::path::PathBuf;
use std::process::{ExitStatus, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::io::{AsyncBufReadExt, AsyncRead, BufReader};
use tokio::process::Command;
use tokio::sync::{broadcast, mpsc};
use tokio::task::JoinHandle;
use tokio::time::Instant;

use crate::{RunnerError, sys};

/// A piece of child output.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub enum LogLine {
    Stdout(String),
    Stderr(String),
    /// A count that the program writes over itself (`FT  16 of 128  15N`),
    /// from either stream. Only the newest of each stage is passed on; the
    /// last one is followed by a newline and comes as a line.
    Progress(String),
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

/// How often the count of one stage is passed on. A 3D transform prints
/// thousands of them within a second, more than the log channel holds.
const PROGRESS_INTERVAL: Duration = Duration::from_millis(100);
/// Different texts [`Progress`] tells apart before it starts over.
const PROGRESS_KEYS: usize = 64;

/// A piece of output, as [`Splitter`] cuts it.
#[derive(Debug, PartialEq, Eq)]
enum Piece {
    /// Ended by a newline, or by the end of the output.
    Line(String),
    /// Ended by a carriage return alone, so the next text is written over it.
    Overwritten(String),
}

/// Cuts output into lines, and into the texts that `nmrPipe -verb` writes
/// over each other (`FT  16 of 128  15N \r`). Every stage of a pipe writes to
/// the same stderr, so texts of different stages alternate.
#[derive(Default)]
struct Splitter {
    text: Vec<u8>,
    /// `text` ended with a carriage return; a newline may still follow.
    returned: bool,
    /// `text` was already passed on as overwritten.
    shown: bool,
}

impl Splitter {
    fn take(&mut self) -> String {
        self.returned = false;
        self.shown = false;
        let text = String::from_utf8_lossy(&self.text).into_owned();
        self.text.clear();
        text
    }

    /// Only text with a number in it is a count that may be dropped.
    fn is_count(&self) -> bool {
        self.text.iter().any(u8::is_ascii_digit)
    }

    fn push(&mut self, chunk: &[u8], out: &mut Vec<Piece>) {
        for &b in chunk {
            if self.returned && b != b'\n' {
                let (count, shown) = (self.is_count(), self.shown);
                let text = self.take();
                if !count && !text.is_empty() {
                    out.push(Piece::Line(text));
                } else if count && !shown {
                    out.push(Piece::Overwritten(text));
                }
            }
            match b {
                b'\n' => out.push(Piece::Line(self.take())),
                b'\r' => self.returned = true,
                _ => self.text.push(b),
            }
        }
        // The next text may be minutes away: do not wait for it.
        if self.returned && !self.shown && self.is_count() {
            self.shown = true;
            out.push(Piece::Overwritten(
                String::from_utf8_lossy(&self.text).into_owned(),
            ));
        }
    }

    fn finish(&mut self) -> Option<String> {
        (!self.text.is_empty()).then(|| self.take())
    }
}

/// Thins out counts: each stage's newest one, every [`PROGRESS_INTERVAL`].
#[derive(Default)]
struct Progress(HashMap<String, (Instant, Option<String>)>);

impl Progress {
    /// What stays the same while a stage counts.
    fn key(text: &str) -> String {
        text.split(|c: char| c.is_ascii_digit() || c.is_whitespace())
            .filter(|w| !w.is_empty())
            .collect::<Vec<_>>()
            .join(" ")
    }

    /// `text` if it is due now; otherwise it is kept for [`due`](Self::due).
    fn offer(&mut self, text: String, now: Instant) -> Option<String> {
        let key = Self::key(&text);
        if self.0.len() >= PROGRESS_KEYS && !self.0.contains_key(&key) {
            self.0.clear();
        }
        match self.0.get_mut(&key) {
            Some((sent, kept)) if now < *sent + PROGRESS_INTERVAL => {
                *kept = Some(text);
                None
            }
            _ => {
                self.0.insert(key, (now, None));
                Some(text)
            }
        }
    }

    /// A finished line replaces the count kept for the same stage.
    fn line(&mut self, text: &str) {
        if let Some((_, kept)) = self.0.get_mut(&Self::key(text)) {
            *kept = None;
        }
    }

    /// When the next kept count is due.
    fn next_due(&self) -> Option<Instant> {
        self.0
            .values()
            .filter(|(_, kept)| kept.is_some())
            .map(|(sent, _)| *sent + PROGRESS_INTERVAL)
            .min()
    }

    fn due(&mut self, now: Instant) -> Vec<String> {
        let mut out = Vec::new();
        for (sent, kept) in self.0.values_mut() {
            if now >= *sent + PROGRESS_INTERVAL
                && let Some(text) = kept.take()
            {
                *sent = now;
                out.push(text);
            }
        }
        out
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
        let mut splitter = Splitter::default();
        let mut progress = Progress::default();
        let mut pieces = Vec::new();
        let send_line = |line: String| {
            if let Some(t) = &tail {
                let mut t = t.lock().unwrap();
                if t.len() == STDERR_TAIL_LINES {
                    t.pop_front();
                }
                t.push_back(line.clone());
            }
            let _ = tx.send(make(line));
        };
        // Read to the end whatever the bytes are: a pipe closed early kills
        // the child with SIGPIPE, and tools may print Latin-1.
        loop {
            let read = match progress.next_due() {
                Some(at) => match tokio::time::timeout_at(at, reader.fill_buf()).await {
                    Ok(read) => read,
                    Err(_) => {
                        for text in progress.due(Instant::now()) {
                            let _ = tx.send(LogLine::Progress(text));
                        }
                        continue;
                    }
                },
                None => reader.fill_buf().await,
            };
            let n = match read {
                Ok(chunk) if !chunk.is_empty() => {
                    splitter.push(chunk, &mut pieces);
                    chunk.len()
                }
                _ => break,
            };
            reader.consume(n);
            for piece in pieces.drain(..) {
                match piece {
                    Piece::Line(line) => {
                        progress.line(&line);
                        send_line(line);
                    }
                    Piece::Overwritten(text) => {
                        if let Some(text) = progress.offer(text, Instant::now()) {
                            let _ = tx.send(LogLine::Progress(text));
                        }
                    }
                }
            }
        }
        if let Some(line) = splitter.finish() {
            send_line(line);
        }
    })
}

/// Removes what child NMRPipe / `spex-nus` processes must not see: the
/// server's token, and the synthetic `SNAP` / `GLYCIN_DATA_DIR` variables
/// injected by the AppImage launcher hook.
fn scrub_env(cmd: &mut Command, clean_snap: bool, clean_glycin: bool) {
    cmd.env_remove("SPEX_TOKEN");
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
        if let Some(why) = sys::JOBS_UNSUPPORTED {
            return Err(RunnerError::Spawn(why.into()));
        }
        if !spec.program.is_absolute() {
            return Err(RunnerError::Spawn(format!(
                "program must be an absolute path: {}",
                spec.program.display()
            )));
        }
        let mut cmd = Command::new(&spec.program);
        scrub_env(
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
            .kill_on_drop(true);
        sys::own_group(&mut cmd);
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
                    sys::terminate_group(pid);
                    match tokio::time::timeout(grace, child.wait()).await {
                        Ok(s) => s,
                        Err(_) => {
                            sys::kill_group(pid);
                            child.wait().await
                        }
                    }
                }
            }
            .map_err(|e| RunnerError::Spawn(format!("wait failed: {e}")))?;
            if cancelled {
                // Stragglers in the group (e.g. a pipeline stage that
                // ignored SIGTERM) must not outlive the cancel.
                sys::kill_group(pid);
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

#[cfg(all(test, unix))]
mod tests {
    use super::*;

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

    fn split(chunks: &[&str]) -> Vec<Piece> {
        let (mut s, mut out) = (Splitter::default(), Vec::new());
        for c in chunks {
            s.push(c.as_bytes(), &mut out);
        }
        out.extend(s.finish().map(Piece::Line));
        out
    }

    #[test]
    fn counts_of_a_pipe_are_split_from_lines() {
        let line = |s: &str| Piece::Line(s.into());
        let over = |s: &str| Piece::Overwritten(s.into());
        // As nmrPipe -verb writes them, two stages taking turns.
        assert_eq!(
            split(&[
                "Partition\nFT 1 of 32 1H \rPS 1 of 32 1H \rFT 32 of 32 1H \r\nPS 32 of 32 1H \r\n"
            ]),
            [
                line("Partition"),
                over("FT 1 of 32 1H "),
                over("PS 1 of 32 1H "),
                line("FT 32 of 32 1H "),
                line("PS 32 of 32 1H "),
            ]
        );
        // A count at the end of a read is passed on at once, and only once.
        assert_eq!(
            split(&["FT 1 of 2\r", "FT 2 of 2\r", "\n"]),
            [over("FT 1 of 2"), over("FT 2 of 2"), line("FT 2 of 2")]
        );
        // Text without a number is never dropped, nor is the last count.
        assert_eq!(
            split(&["Warning\r", "Plane 3 of 3\r"]),
            [line("Warning"), over("Plane 3 of 3"), line("Plane 3 of 3")]
        );
        assert_eq!(
            split(&["a 1\r", "\nb\r\n\n"]),
            [over("a 1"), line("a 1"), line("b"), line("")]
        );
    }

    #[test]
    fn counts_are_thinned_out_for_each_stage() {
        let (mut p, t0) = (Progress::default(), Instant::now());
        let at = |ms| t0 + Duration::from_millis(ms);
        assert!(p.offer("FT 1 of 9 1H".into(), at(0)).is_some());
        assert!(p.offer("PS 1 of 9 1H".into(), at(1)).is_some());
        assert!(p.offer("FT 2 of 9 1H".into(), at(2)).is_none());
        assert!(p.offer("FT 3 of 9 1H".into(), at(3)).is_none());
        assert_eq!(p.next_due(), Some(at(100)));
        assert!(p.due(at(99)).is_empty());
        assert_eq!(p.due(at(100)), ["FT 3 of 9 1H"]);
        assert_eq!(p.next_due(), None);
        // The finished line makes the kept count old news.
        assert!(p.offer("FT 8 of 9 1H".into(), at(101)).is_none());
        p.line("FT 9 of 9 1H");
        assert!(p.due(at(300)).is_empty());
    }

    #[tokio::test]
    async fn thousands_of_counts_push_no_line_out_of_the_channel() {
        let (tx, mut rx) = broadcast::channel(LOG_CHANNEL_CAPACITY);
        let p = RunningProcess::spawn_with_logs(
            sh(r#"echo first >&2; i=0; while [ $i -lt 5000 ]; do i=$((i+1)); printf "FT  $i of 5000  1H\r" >&2; done; printf '\n' >&2; echo 'an error' >&2; exit 1"#),
            tx,
        )
        .unwrap();
        let outcome = p.wait().await.unwrap();
        assert_eq!(
            outcome.stderr_tail,
            ["first", "FT  5000 of 5000  1H", "an error"]
        );
        let mut lines = Vec::new();
        let mut counts = 0;
        // Would be Err(Lagged) if the channel had overflowed.
        while let Ok(l) = rx.try_recv() {
            match l {
                LogLine::Progress(_) => counts += 1,
                l => lines.push(l),
            }
        }
        assert_eq!(lines.len(), 3);
        assert_eq!(lines[0], LogLine::Stderr("first".into()));
        assert!((1..500).contains(&counts), "{counts}");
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
    async fn scripts_see_neither_the_token_nor_appimage_variables() {
        let mut cmd = Command::new("/bin/sh");
        cmd.args([
            "-c",
            r#"printf 'TOKEN=%s SNAP=%s GLYCIN=%s CLEAN_S=%s CLEAN_G=%s' "${SPEX_TOKEN-unset}" "${SNAP-unset}" "${GLYCIN_DATA_DIR-unset}" "${SPEX_APPIMAGE_CLEAN_SNAP-unset}" "${SPEX_APPIMAGE_CLEAN_GLYCIN-unset}""#,
        ])
        .env("SPEX_TOKEN", "0123456789abcdef")
        .env("SNAP", "spex-appimage")
        .env("GLYCIN_DATA_DIR", "/tmp/spex-glycin")
        .env("SPEX_APPIMAGE_CLEAN_SNAP", "1")
        .env("SPEX_APPIMAGE_CLEAN_GLYCIN", "1");
        scrub_env(&mut cmd, true, true);
        let out = cmd.output().await.unwrap();
        assert!(out.status.success());
        assert_eq!(
            String::from_utf8_lossy(&out.stdout),
            "TOKEN=unset SNAP=unset GLYCIN=unset CLEAN_S=unset CLEAN_G=unset"
        );
    }
}
