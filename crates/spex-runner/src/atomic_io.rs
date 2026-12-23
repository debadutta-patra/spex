//! Staged output and atomic replacement (AGENTS.md invariant 4).
//!
//! NMRPipe never writes to a file spex may have open. Each `-out` target is
//! redirected to a sibling staging path; after the process exits with status
//! 0 the staging file is renamed over the target. `rename(2)` swaps the
//! directory entry only, so a reader that opened the old file keeps reading
//! the old inode, and new opens see the new file.
//!
//! `%03d`-style templates write many files into a directory; for those a new
//! directory is staged and swapped in (old directory renamed aside, new one
//! renamed in). It replaces the series, not the folder: everything in the
//! old directory that is not a plane of that series (another series, a peak
//! table, notes) moves into the new one, and only then is the old one, now
//! holding just the replaced planes, removed. Open files in the old
//! directory stay readable because unlinking does not free an open inode.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;
use spex_core::storage::FileTemplate;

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
    /// The file name template of a [`StageKind::Directory`] series.
    series: Option<String>,
}

static NONCE: AtomicU64 = AtomicU64::new(0);

/// Tells this run of spex from an earlier or another one with the same
/// process id: in a container that is often 1, and what a killed one left
/// would be in the way of the next.
static RUN: LazyLock<u32> = LazyLock::new(|| {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos() as u32)
});

pub(crate) fn unique_tag() -> String {
    format!(
        "spex-stage-{}-{:x}-{}",
        std::process::id(),
        *RUN,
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
        // A link to a folder elsewhere is followed: swapping the link itself
        // would leave the data on the wrong disk.
        let linked = std::fs::canonicalize(cwd.join(dir_rel))
            .ok()
            .filter(|_| cwd.join(dir_rel).is_symlink());
        let staging_rel = match &linked {
            Some(real) => real.with_file_name(format!(".{dir_name}.{tag}")),
            None => dir_rel.with_file_name(format!(".{dir_name}.{tag}")),
        };
        let staging = cwd.join(&staging_rel);
        std::fs::create_dir(&staging).map_err(|e| RunnerError::io(&staging, e))?;
        return Ok(StagedTarget {
            target: linked.unwrap_or_else(|| cwd.join(dir_rel)),
            staging,
            kind: StageKind::Directory,
            script_arg: staging_rel.join(&name).to_string_lossy().into_owned(),
            series: Some(name),
        });
    }

    let staging_rel = out_path.with_file_name(format!(".{tag}.{name}"));
    Ok(StagedTarget {
        target: cwd.join(out_path),
        staging: cwd.join(&staging_rel),
        kind: StageKind::File,
        script_arg: staging_rel.to_string_lossy().into_owned(),
        series: None,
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

/// Two jobs may finish into the same folder at once; their swaps take turns.
static SWAP: Mutex<()> = Mutex::new(());

/// Moves everything in `old` that `series` does not replace into `new`:
/// what is left in `old` are planes of the series, and files `new` has too.
fn keep_other_files(old: &Path, new: &Path, series: Option<&str>) -> std::io::Result<()> {
    // An unreadable template keeps every file the job did not write.
    let series = series.and_then(|s| FileTemplate::parse(Path::new(s)).ok());
    for entry in std::fs::read_dir(old)?.collect::<Result<Vec<_>, _>>()? {
        let name = entry.file_name();
        let is_plane = !entry.file_type()?.is_dir()
            && series
                .as_ref()
                .zip(name.to_str())
                .is_some_and(|(s, n)| s.matches(n));
        let dest = new.join(&name);
        if !is_plane && dest.symlink_metadata().is_err() {
            std::fs::rename(entry.path(), dest)?;
        }
    }
    Ok(())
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
            let _turn = SWAP.lock().unwrap_or_else(|e| e.into_inner());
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
            if let Some(old) = old {
                // Never delete what could not be moved: say where it is.
                keep_other_files(&old, &staged.target, staged.series.as_deref()).map_err(|e| {
                    RunnerError::Staging(format!(
                        "wrote {}, but could not move the other files of that folder back \
                         into it ({e}); they are in {}",
                        staged.target.display(),
                        old.display()
                    ))
                })?;
                let _ = std::fs::remove_dir_all(old);
            }
            sync_dir(&parent);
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

// Only jobs stage output here, and they run on Unix.
#[cfg(all(test, unix))]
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

    /// The names in `dir`, sorted.
    fn names(dir: &Path) -> Vec<String> {
        let mut v: Vec<String> = std::fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        v.sort();
        v
    }

    fn write_planes(s: &StagedTarget, prefix: &str, n: usize) {
        for i in 1..=n {
            std::fs::write(s.staging.join(format!("{prefix}{i:03}.ft3")), b"new").unwrap();
        }
    }

    #[test]
    fn directory_template_swap() {
        let cwd = tmp("dir");
        std::fs::create_dir(cwd.join("ft")).unwrap();
        for i in 1..=3 {
            std::fs::write(cwd.join(format!("ft/test{i:03}.ft3")), b"old").unwrap();
        }
        let s = stage_target(&cwd, "ft/test%03d.ft3").unwrap();
        assert_eq!(s.kind, StageKind::Directory);
        assert!(s.staging.is_dir());
        assert!(s.script_arg.ends_with("/test%03d.ft3"));
        write_planes(&s, "test", 2);
        let ev = commit(&s).unwrap();
        assert_eq!(ev.byte_len, 6);
        assert_eq!(std::fs::read(cwd.join("ft/test002.ft3")).unwrap(), b"new");
        // The longer old series leaves no stale third plane behind.
        assert_eq!(names(&cwd.join("ft")), ["test001.ft3", "test002.ft3"]);
        assert_eq!(names(&cwd), ["ft"], "old and staging dirs are gone");
        assert!(stage_target(&cwd, "test%03d.ft3").is_err());
        std::fs::remove_dir_all(cwd).unwrap();
    }

    #[test]
    fn a_series_keeps_every_other_file_of_its_folder() {
        let cwd = tmp("keep");
        let ft = cwd.join("ft");
        std::fs::create_dir_all(ft.join("sub")).unwrap();
        for f in [
            "test001.ft3",
            "notes.txt",
            "peaks.tab",
            "sub/a.ft2",
            ".hidden",
        ] {
            std::fs::write(ft.join(f), f).unwrap();
        }
        // One script, two series and a single file, all in the same folder.
        let a = stage_target(&cwd, "ft/scaled%03d.ft3").unwrap();
        let b = stage_target(&cwd, "ft/abs%03d.ft3").unwrap();
        let c = stage_target(&cwd, "ft/proj.ft2").unwrap();
        write_planes(&a, "scaled", 2);
        write_planes(&b, "abs", 1);
        std::fs::write(&c.staging, b"proj").unwrap();
        for s in [&a, &b, &c] {
            commit(s).unwrap();
        }
        assert_eq!(
            names(&ft),
            [
                ".hidden",
                "abs001.ft3",
                "notes.txt",
                "peaks.tab",
                "proj.ft2",
                "scaled001.ft3",
                "scaled002.ft3",
                "sub",
                "test001.ft3",
            ]
        );
        for f in [
            "test001.ft3",
            "notes.txt",
            "peaks.tab",
            "sub/a.ft2",
            ".hidden",
        ] {
            assert_eq!(std::fs::read_to_string(ft.join(f)).unwrap(), f);
        }
        assert_eq!(names(&cwd), ["ft"]);
        std::fs::remove_dir_all(cwd).unwrap();
    }

    #[test]
    fn a_linked_output_folder_stays_a_link() {
        let cwd = tmp("link");
        let disk = tmp("disk");
        std::fs::create_dir(disk.join("ft")).unwrap();
        std::fs::write(disk.join("ft/notes.txt"), b"mine").unwrap();
        std::os::unix::fs::symlink(disk.join("ft"), cwd.join("ft")).unwrap();
        let s = stage_target(&cwd, "ft/test%03d.ft3").unwrap();
        write_planes(&s, "test", 1);
        commit(&s).unwrap();
        assert!(cwd.join("ft").is_symlink());
        assert_eq!(names(&disk.join("ft")), ["notes.txt", "test001.ft3"]);
        assert_eq!(names(&disk), ["ft"]);
        std::fs::remove_dir_all(cwd).unwrap();
        std::fs::remove_dir_all(disk).unwrap();
    }

    #[test]
    fn series_committed_at_once_into_one_folder_all_survive() {
        let cwd = tmp("race");
        std::fs::create_dir(cwd.join("ft")).unwrap();
        std::fs::write(cwd.join("ft/notes.txt"), b"mine").unwrap();
        std::thread::scope(|scope| {
            for k in 0..8 {
                let cwd = &cwd;
                scope.spawn(move || {
                    let s = stage_target(cwd, &format!("ft/s{k}_%03d.ft3")).unwrap();
                    write_planes(&s, &format!("s{k}_"), 3);
                    commit(&s).unwrap();
                });
            }
        });
        assert_eq!(names(&cwd.join("ft")).len(), 8 * 3 + 1);
        assert_eq!(names(&cwd), ["ft"]);
        std::fs::remove_dir_all(cwd).unwrap();
    }
}
