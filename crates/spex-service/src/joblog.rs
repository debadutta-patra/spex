//! A job's record beside its data: `spex-jobs.log` in the folder the job
//! works in gets the output of every job, with when it ran and how it ended.
//!
//! The file is a help, never a condition: a job whose log cannot be written
//! ends as it would without one.

use std::collections::VecDeque;
use std::fs::{File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use crate::jobs::{JobInfo, JobState};

pub const FILE: &str = "spex-jobs.log";
/// The one before, replaced when [`FILE`] has grown too large.
pub const OLD_FILE: &str = "spex-jobs.old.log";

/// A file larger than this before a job is added becomes [`OLD_FILE`].
const KEEP_BYTES: u64 = 5_000_000;
/// The most output kept of one job; the end counts, so the start goes first.
const JOB_BYTES: usize = 1_000_000;
/// How much of a failed job's error output goes into the app's own log.
const LAST_LINES: usize = 4000;

/// The output lines of a running job.
#[derive(Debug, Default)]
pub(crate) struct Output {
    lines: VecDeque<String>,
    bytes: usize,
    left_out: usize,
}

impl Output {
    pub(crate) fn push(&mut self, line: &str) {
        self.bytes += line.len() + 1;
        self.lines.push_back(line.to_owned());
        while self.bytes > JOB_BYTES
            && let Some(first) = self.lines.pop_front()
        {
            self.bytes -= first.len() + 1;
            self.left_out += 1;
        }
    }
}

/// Adds the ended `job` to the log beside its data. One write for each job,
/// so that two that run at once do not mix their lines.
pub(crate) fn append(
    cwd: &Path,
    outputs: &[PathBuf],
    job: &JobInfo,
    output: &Output,
) -> io::Result<()> {
    let dir = folder(cwd, outputs);
    let mut file = open(&dir, KEEP_BYTES)?;
    file.write_all(entry(job, output).as_bytes())
}

/// The job's working folder, or that of its first output when it writes
/// nowhere below the working folder.
fn folder(cwd: &Path, outputs: &[PathBuf]) -> PathBuf {
    let Ok(work) = cwd.canonicalize() else {
        return cwd.to_path_buf();
    };
    // An output is a file, or the folder of a `%03d` series.
    let written: Vec<PathBuf> = outputs
        .iter()
        .filter_map(|o| if o.is_dir() { Some(&**o) } else { o.parent() })
        .filter_map(|d| d.canonicalize().ok())
        .collect();
    match written.first() {
        Some(first) if !written.iter().any(|d| d.starts_with(&work)) => first.clone(),
        _ => work,
    }
}

fn open(dir: &Path, keep: u64) -> io::Result<File> {
    let path = dir.join(FILE);
    match std::fs::symlink_metadata(&path) {
        // A link could lead out of the data folder, and a pipe would block.
        Ok(m) if !m.is_file() => return Err(io::Error::other("it is not a plain file")),
        Ok(m) if m.len() > keep => std::fs::rename(&path, dir.join(OLD_FILE))?,
        _ => {}
    }
    OpenOptions::new().create(true).append(true).open(&path)
}

fn entry(job: &JobInfo, output: &Output) -> String {
    let when = spex_runner::local_time(job.started_ms).unwrap_or_default();
    let what = job.script_path.as_deref().unwrap_or("a script of spex");
    let mut text = format!("=== {when}  {what}\n");
    if !job.outputs.is_empty() {
        // Scripts often name them `./test.fid`.
        let outputs = job.outputs.join(", ").replace("/./", "/");
        text += &format!("    job {}, writes {outputs}\n", job.id);
    }
    if output.left_out > 0 {
        text += &format!("[spex: {} earlier lines left out]\n", output.left_out);
    }
    for line in &output.lines {
        text += line;
        text.push('\n');
    }
    // The reason of a job that failed in spex is not in its output.
    let why = match (job.state, &job.message) {
        (JobState::Failed, Some(m)) => last_lines(m),
        _ => String::new(),
    };
    text + &format!("--- {}{why}\n\n", how_it_ended(job))
}

fn how_it_ended(job: &JobInfo) -> String {
    let ms = job.finished_ms.unwrap_or(job.started_ms);
    let took = ms.saturating_sub(job.started_ms) as f64 / 1000.0;
    match (job.state, job.exit_code) {
        (JobState::Running, _) => "is running".into(),
        (JobState::Cancelled, _) => format!("was cancelled after {took:.1} s"),
        (JobState::Finished, None | Some(0)) => format!("finished after {took:.1} s"),
        (JobState::Finished, Some(code)) => {
            format!("ended with exit code {code} after {took:.1} s")
        }
        (JobState::Failed, _) => format!("failed after {took:.1} s"),
    }
}

/// How a job ended, for the app's own log, with the end of its error output
/// when it failed.
pub(crate) fn ending(job: &JobInfo) -> String {
    let failed = job.state == JobState::Failed || job.exit_code.is_some_and(|c| c != 0);
    let said = job.message.as_deref().filter(|_| failed);
    how_it_ended(job) + &last_lines(said.unwrap_or_default())
}

/// The end of `text`, each line indented so that it cannot pass for a
/// message of its own.
fn last_lines(text: &str) -> String {
    let text = text.trim_end();
    let mut from = text.len().saturating_sub(LAST_LINES);
    while !text.is_char_boundary(from) {
        from += 1;
    }
    let mut out = String::new();
    for line in text[from..].lines() {
        out.push_str("\n    ");
        out.push_str(line);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn job(state: JobState, exit_code: Option<i32>, message: &str) -> JobInfo {
        JobInfo {
            id: "j1".into(),
            state,
            script_path: Some("/data/nmrproc.com".into()),
            cwd: "/data".into(),
            outputs: vec!["/data/./a.ft2".into()],
            started_ms: 1000,
            finished_ms: Some(4250),
            exit_code,
            message: Some(message.into()).filter(|m: &String| !m.is_empty()),
        }
    }

    fn temp(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("spex-joblog-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir.canonicalize().unwrap()
    }

    /// Not through a `tracing` subscriber: other tests of this process, run
    /// at the same time without one, can switch a message off for all.
    #[test]
    fn the_app_log_says_how_a_job_ended() {
        let says = |state, code, message| ending(&job(state, code, message));
        assert_eq!(
            says(JobState::Finished, Some(0), ""),
            "finished after 3.2 s"
        );
        assert_eq!(
            says(JobState::Cancelled, None, ""),
            "was cancelled after 3.2 s"
        );
        assert_eq!(
            says(JobState::Finished, Some(3), "no\nsuch"),
            "ended with exit code 3 after 3.2 s\n    no\n    such"
        );
        assert_eq!(
            says(JobState::Failed, None, "spawn: x"),
            "failed after 3.2 s\n    spawn: x"
        );
    }

    #[test]
    fn only_the_end_of_long_output_is_kept() {
        assert_eq!(last_lines(""), "");
        assert_eq!(last_lines("a\nb\n"), "\n    a\n    b");
        let long = "é".repeat(LAST_LINES) + "!";
        let logged = last_lines(&long);
        assert!(logged.len() <= LAST_LINES + 5 && logged.ends_with("é!"));

        let mut out = Output::default();
        for i in 0..200_000 {
            out.push(&format!("line {i:06}"));
        }
        let text = entry(&job(JobState::Finished, Some(0), ""), &out);
        assert!(text.len() < JOB_BYTES + 500);
        assert!(text.contains("earlier lines left out]\n") && !text.contains("line 000000"));
        assert!(text.ends_with("line 199999\n--- finished after 3.2 s\n\n"));
    }

    #[test]
    fn an_entry_has_the_output_and_the_end() {
        let mut out = Output::default();
        out.push("one");
        out.push("two");
        let text = entry(&job(JobState::Finished, Some(1), "two"), &out);
        let (head, rest) = text.split_once('\n').unwrap();
        assert!(head.starts_with("=== ") && head.ends_with("  /data/nmrproc.com"));
        assert_eq!(
            rest,
            "    job j1, writes /data/a.ft2\none\ntwo\n--- ended with exit code 1 after 3.2 s\n\n"
        );
        let failed = entry(&job(JobState::Failed, None, "no output"), &out);
        assert!(failed.ends_with("--- failed after 3.2 s\n    no output\n\n"));
    }

    #[test]
    fn the_log_goes_where_the_data_goes() {
        let dir = temp("folder");
        let (work, other) = (dir.join("work"), dir.join("other"));
        std::fs::create_dir_all(work.join("ft")).unwrap();
        std::fs::create_dir_all(&other).unwrap();
        let at = |outputs: &[PathBuf]| folder(&work, outputs);
        assert_eq!(at(&[]), work);
        assert_eq!(at(&[work.join("a.ft2")]), work);
        assert_eq!(at(&[work.join("ft")]), work);
        assert_eq!(at(&[other.join("a.ft2"), work.join("ft")]), work);
        assert_eq!(at(&[other.join("a.ft2")]), other);
        assert_eq!(at(&[work.join("../other")]), other);
        // A folder that the failed job did not make.
        assert_eq!(at(&[dir.join("none/a.ft2")]), work);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_large_log_is_kept_once_and_a_link_is_not_followed() {
        let dir = temp("open");
        std::fs::write(dir.join(FILE), "0123456789").unwrap();
        open(&dir, 10).unwrap().write_all(b"!").unwrap();
        assert_eq!(std::fs::read(dir.join(FILE)).unwrap(), b"0123456789!");
        open(&dir, 10).unwrap().write_all(b"new").unwrap();
        assert_eq!(std::fs::read(dir.join(FILE)).unwrap(), b"new");
        assert_eq!(std::fs::read(dir.join(OLD_FILE)).unwrap(), b"0123456789!");
        #[cfg(unix)]
        {
            std::fs::remove_file(dir.join(FILE)).unwrap();
            std::os::unix::fs::symlink(dir.join("elsewhere"), dir.join(FILE)).unwrap();
            assert!(open(&dir, 10).is_err());
            assert!(!dir.join("elsewhere").exists());
        }
        std::fs::remove_dir_all(dir).unwrap();
    }
}
