//! Staged output and atomic replacement (AGENTS.md invariant 4).
//!
//! NMRPipe never writes to a file spex may have mapped. Each `-out` target is
//! redirected to a sibling staging path; after the process exits with status
//! 0 the staging file is renamed over the target. `rename(2)` swaps the
//! directory entry only, so a reader that mapped the old file keeps a valid
//! mapping of the old inode (no `SIGBUS`), and new opens see the new file.
//!
//! `%03d`-style templates write many files into a directory; for those the
//! whole directory is staged and swapped (old directory renamed aside, new
//! one renamed in, old one removed). Mapped files in the old directory stay
//! valid because unlinking does not free a mapped inode.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::UNIX_EPOCH;

use serde::Serialize;

use crate::RunnerError;
use crate::executor::ExitOutcome;

/// Emitted after a target has been atomically replaced, so the spectrum
/// registry can swap its `Arc` handle.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FileUpdatedEvent {
    pub path: PathBuf,
    pub mtime_ms: u64,
    pub byte_len: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StageKind {
    File,
    /// A directory holding a `%d` file series.
    Directory,
}

/// One redirected output.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StagedTarget {
    /// Final path (file, or directory for templates).
    pub target: PathBuf,
    /// Sibling staging path of the same kind.
    pub staging: PathBuf,
    pub kind: StageKind,
    /// The `-out` argument to put in the script.
    pub script_arg: String,
}

static NONCE: AtomicU64 = AtomicU64::new(0);

pub(crate) fn unique_tag() -> String {
    format!(
        "spex-stage-{}-{}",
        std::process::id(),
        NONCE.fetch_add(1, Ordering::Relaxed)
    )
}

fn is_template(out: &str) -> bool {
    out.contains('%')
}

/// Plans a staging location for `-out out`, resolved against `cwd`.
/// Directory staging is created immediately.
pub fn stage_target(cwd: &Path, out: &str) -> Result<StagedTarget, RunnerError> {
    let out_path = Path::new(out);
    let name = out_path
        .file_name()
        .ok_or_else(|| RunnerError::Staging(format!("output {out:?} has no file name")))?
        .to_string_lossy()
        .into_owned();
    let tag = unique_tag();

    if is_template(out) {
        let dir_rel = out_path
            .parent()
            .filter(|p| !p.as_os_str().is_empty() && !p.to_string_lossy().contains('%'))
            .ok_or_else(|| {
                RunnerError::Staging(format!(
                    "template {out:?} must name its own directory (e.g. ft/test%03d.ft3)"
                ))
            })?;
        let dir_name = dir_rel
            .file_name()
            .ok_or_else(|| RunnerError::Staging(format!("bad template directory in {out:?}")))?
            .to_string_lossy()
            .into_owned();
        let staging_rel = dir_rel.with_file_name(format!(".{dir_name}.{tag}"));
        let staging = cwd.join(&staging_rel);
        std::fs::create_dir(&staging).map_err(|e| RunnerError::io(&staging, e))?;
        return Ok(StagedTarget {
            target: cwd.join(dir_rel),
            staging,
            kind: StageKind::Directory,
            script_arg: staging_rel.join(&name).to_string_lossy().into_owned(),
        });
    }

    let staging_rel = out_path.with_file_name(format!(".{tag}.{name}"));
    Ok(StagedTarget {
        target: cwd.join(out_path),
        staging: cwd.join(&staging_rel),
        kind: StageKind::File,
        script_arg: staging_rel.to_string_lossy().into_owned(),
    })
}

fn mtime_ms(meta: &std::fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_millis() as u64)
}

fn sync_dir(dir: &Path) {
    // Best effort: persist the rename. Not all filesystems allow it.
    if let Ok(d) = std::fs::File::open(dir) {
        let _ = d.sync_all();
    }
}

fn parent_of(p: &Path) -> PathBuf {
    p.parent()
        .filter(|p| !p.as_os_str().is_empty())
        .map_or_else(|| PathBuf::from("."), Path::to_path_buf)
}

/// Removes staging output (after failure or cancellation).
pub fn discard(staged: &StagedTarget) {
    let _ = match staged.kind {
        StageKind::File => std::fs::remove_file(&staged.staging),
        StageKind::Directory => std::fs::remove_dir_all(&staged.staging),
    };
}

/// Atomically moves a finished staging output into place.
pub fn commit(staged: &StagedTarget) -> Result<FileUpdatedEvent, RunnerError> {
    match staged.kind {
        StageKind::File => {
            let f = std::fs::File::open(&staged.staging).map_err(|e| {
                RunnerError::Staging(format!(
                    "process exited 0 but wrote no {}: {e}",
                    staged.staging.display()
                ))
            })?;
            let meta = f
                .metadata()
                .map_err(|e| RunnerError::io(&staged.staging, e))?;
            if meta.len() == 0 {
                return Err(RunnerError::Staging(format!(
                    "{} is empty",
                    staged.staging.display()
                )));
            }
            f.sync_all()
                .map_err(|e| RunnerError::io(&staged.staging, e))?;
            std::fs::rename(&staged.staging, &staged.target)
                .map_err(|e| RunnerError::io(&staged.target, e))?;
            sync_dir(&parent_of(&staged.target));
            let meta = std::fs::metadata(&staged.target)
                .map_err(|e| RunnerError::io(&staged.target, e))?;
            Ok(FileUpdatedEvent {
                path: staged.target.clone(),
                mtime_ms: mtime_ms(&meta),
                byte_len: meta.len(),
            })
        }
        StageKind::Directory => {
            let mut total = 0u64;
            let mut newest = 0u64;
            let mut count = 0usize;
            for e in std::fs::read_dir(&staged.staging)
                .map_err(|e| RunnerError::io(&staged.staging, e))?
            {
                let e = e.map_err(|e| RunnerError::io(&staged.staging, e))?;
                let meta = e.metadata().map_err(|err| RunnerError::io(e.path(), err))?;
                if meta.is_file() {
                    if let Ok(f) = std::fs::File::open(e.path()) {
                        let _ = f.sync_all();
                    }
                    total += meta.len();
                    newest = newest.max(mtime_ms(&meta));
                    count += 1;
                }
            }
            if count == 0 {
                return Err(RunnerError::Staging(format!(
                    "process exited 0 but {} is empty",
                    staged.staging.display()
                )));
            }
            let parent = parent_of(&staged.target);
            let old = if staged.target.exists() {
                let name = staged
                    .target
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_default();
                let old = parent.join(format!(".{name}.{}-old", unique_tag()));
                std::fs::rename(&staged.target, &old).map_err(|e| RunnerError::io(&old, e))?;
                Some(old)
            } else {
                None
            };
            if let Err(e) = std::fs::rename(&staged.staging, &staged.target) {
                if let Some(old) = &old {
                    let _ = std::fs::rename(old, &staged.target);
                }
                return Err(RunnerError::io(&staged.target, e));
            }
            sync_dir(&parent);
            if let Some(old) = old {
                let _ = std::fs::remove_dir_all(old);
            }
            Ok(FileUpdatedEvent {
                path: staged.target.clone(),
                mtime_ms: newest,
                byte_len: total,
            })
        }
    }
}

/// Commits every target if `outcome` succeeded; otherwise discards them all
/// and reports the failure.
pub fn finish(
    staged: &[StagedTarget],
    outcome: &ExitOutcome,
) -> Result<Vec<FileUpdatedEvent>, RunnerError> {
    if !outcome.success() {
        staged.iter().for_each(discard);
        if outcome.cancelled {
            return Err(RunnerError::Cancelled);
        }
        return Err(RunnerError::ProcessFailed {
            code: outcome.status.code(),
            stderr_tail: outcome.stderr_tail.join("\n"),
        });
    }
    let mut events = Vec::with_capacity(staged.len());
    for (i, s) in staged.iter().enumerate() {
        match commit(s) {
            Ok(ev) => events.push(ev),
            Err(e) => {
                staged[i + 1..].iter().for_each(discard);
                return Err(e);
            }
        }
    }
    Ok(events)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(tag: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!("spex-atomic-{tag}-{}", unique_tag()));
        std::fs::create_dir_all(&p).unwrap();
        p
    }

    #[test]
    fn file_stage_is_sibling_and_commit_replaces() {
        let cwd = tmp("file");
        std::fs::create_dir(cwd.join("out")).unwrap();
        std::fs::write(cwd.join("out/a.ft2"), b"old").unwrap();
        let s = stage_target(&cwd, "out/a.ft2").unwrap();
        assert_eq!(s.staging.parent(), s.target.parent());
        assert!(s.script_arg.starts_with("out/.spex-stage-") && s.script_arg.ends_with(".a.ft2"));
        std::fs::write(&s.staging, b"new data").unwrap();
        let ev = commit(&s).unwrap();
        assert_eq!(ev.byte_len, 8);
        assert_eq!(std::fs::read(cwd.join("out/a.ft2")).unwrap(), b"new data");
        assert!(!s.staging.exists());
        std::fs::remove_dir_all(cwd).unwrap();
    }

    #[test]
    fn empty_or_missing_output_is_an_error() {
        let cwd = tmp("empty");
        let s = stage_target(&cwd, "x.ft1").unwrap();
        assert!(commit(&s).is_err());
        std::fs::write(&s.staging, b"").unwrap();
        assert!(commit(&s).is_err());
        std::fs::remove_dir_all(cwd).unwrap();
    }

    #[test]
    fn directory_template_swap() {
        let cwd = tmp("dir");
        std::fs::create_dir(cwd.join("ft")).unwrap();
        std::fs::write(cwd.join("ft/test001.ft3"), b"old").unwrap();
        std::fs::write(cwd.join("ft/stale.ft3"), b"old").unwrap();
        let s = stage_target(&cwd, "ft/test%03d.ft3").unwrap();
        assert_eq!(s.kind, StageKind::Directory);
        assert!(s.staging.is_dir());
        assert!(s.script_arg.ends_with("/test%03d.ft3"));
        std::fs::write(s.staging.join("test001.ft3"), b"new1").unwrap();
        std::fs::write(s.staging.join("test002.ft3"), b"new2").unwrap();
        let ev = commit(&s).unwrap();
        assert_eq!(ev.byte_len, 8);
        assert_eq!(std::fs::read(cwd.join("ft/test002.ft3")).unwrap(), b"new2");
        assert!(!cwd.join("ft/stale.ft3").exists());
        let leftovers: Vec<_> = std::fs::read_dir(&cwd).unwrap().collect();
        assert_eq!(leftovers.len(), 1, "old and staging dirs are gone");
        assert!(stage_target(&cwd, "test%03d.ft3").is_err());
        std::fs::remove_dir_all(cwd).unwrap();
    }
}
