//! Removes the temporary files of jobs that nobody ended: a power cut or a
//! killed container takes spex and the job's guard ([`crate::guard`]) at once.
//!
//! Every job keeps a [`Record`] in its folder: a `.spex-lock-*` file that
//! lists what the job made, locked for as long as the job runs. The kernel
//! drops the lock when spex dies, however it dies, so a record that can be
//! locked has no owner, and the next job in that folder removes what it
//! lists ([`sweep`]). A job of another spex, in another container too, holds
//! its lock and is left alone.
//!
//! Locks are only trusted between processes of one machine: a network folder
//! may not pass them on. Another machine's records stay.

use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

use crate::atomic_io::unique_tag;

const PREFIX: &str = ".spex-lock-";

/// Who wrote a record.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Origin {
    /// This run of the kernel; containers share their host's.
    boot: String,
    /// The machine across reboots; empty when it cannot be told.
    machine: String,
}

impl Origin {
    /// `None` where the system does not say: nothing is recorded or removed
    /// there.
    #[cfg(target_os = "macos")]
    fn here() -> Option<Self> {
        Some(Origin {
            boot: mac::boot_session()?,
            machine: mac::host_uuid().unwrap_or_default(),
        })
    }

    /// `None` where the system does not say (no `/proc`): nothing is
    /// recorded or removed there.
    #[cfg(not(target_os = "macos"))]
    fn here() -> Option<Self> {
        let read = |p: &str| {
            std::fs::read_to_string(p)
                .ok()
                .map(|s| s.trim().to_owned())
                .filter(|s| !s.is_empty())
        };
        let boot = read("/proc/sys/kernel/random/boot_id")?;
        // An image can bring the same machine-id to every container made from
        // it, so the host name has to match too.
        let machine = read("/etc/machine-id")
            .zip(read("/proc/sys/kernel/hostname"))
            .map(|(id, host)| format!("{id} {host}"))
            .unwrap_or_default();
        Some(Origin { boot, machine })
    }

    fn same_machine(&self, other: &Origin) -> bool {
        self.boot == other.boot || (!self.machine.is_empty() && self.machine == other.machine)
    }
}

/// What macOS has in place of `/proc` and `/etc/machine-id`.
#[cfg(target_os = "macos")]
mod mac {
    /// A new UUID at every start of the system.
    pub(super) fn boot_session() -> Option<String> {
        let mut buf = [0u8; 64];
        let mut len = buf.len();
        // SAFETY: the name is a C string, and `len` is the size of `buf`,
        // which sysctlbyname(3) does not write past.
        let ok = unsafe {
            libc::sysctlbyname(
                c"kern.bootsessionuuid".as_ptr(),
                buf.as_mut_ptr().cast(),
                &mut len,
                std::ptr::null_mut(),
                0,
            )
        } == 0;
        let text = std::ffi::CStr::from_bytes_until_nul(&buf).ok()?;
        let text = text.to_str().ok()?;
        (ok && !text.is_empty()).then(|| text.to_owned())
    }

    /// The hardware's UUID.
    pub(super) fn host_uuid() -> Option<String> {
        let mut id = [0u8; 16];
        let wait = libc::timespec {
            tv_sec: 1,
            tv_nsec: 0,
        };
        // SAFETY: gethostuuid(2) writes the 16 bytes of a `uuid_t`.
        let ok = unsafe { libc::gethostuuid(id.as_mut_ptr(), &wait) } == 0;
        ok.then(|| id.iter().map(|b| format!("{b:02x}")).collect())
    }
}

/// The record of a running job. Dropping it removes the file; the job's own
/// files are the job's to remove.
#[derive(Debug)]
pub(crate) struct Record {
    path: PathBuf,
    /// Holds the lock.
    _file: File,
}

impl Record {
    /// Records `files`, which a job running in `dir` made and nobody else
    /// uses. `None` when that fails: the job runs all the same.
    pub(crate) fn keep(dir: &Path, files: &[PathBuf]) -> Option<Self> {
        let origin = Origin::here()?;
        let path = dir.join(format!("{PREFIX}{}", unique_tag()));
        let written = (|| -> std::io::Result<File> {
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&path)?;
            file.try_lock()?;
            file.write_all(to_text(&origin, files)?.as_bytes())?;
            // It has to outlast the power cut it is for.
            file.sync_all()?;
            Ok(file)
        })();
        match written {
            Ok(file) => Some(Record { path, _file: file }),
            Err(e) => {
                tracing::debug!("no record of the job in {}: {e}", dir.display());
                let _ = std::fs::remove_file(&path);
                None
            }
        }
    }

    pub(crate) fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for Record {
    fn drop(&mut self) {
        // Before the lock goes, so nobody finds it without an owner.
        let _ = std::fs::remove_file(&self.path);
    }
}

/// The boot, the machine, then one absolute path per line. A name that
/// cannot be a line is left out.
fn to_text(origin: &Origin, files: &[PathBuf]) -> std::io::Result<String> {
    let mut text = format!("{}\n{}\n", origin.boot, origin.machine);
    for f in files {
        if let Some(p) = std::path::absolute(f)?
            .to_str()
            .filter(|p| !p.contains('\n'))
        {
            text.push_str(p);
            text.push('\n');
        }
    }
    Ok(text)
}

fn parse(text: &str) -> Option<(Origin, Vec<PathBuf>)> {
    let mut lines = text.lines();
    let origin = Origin {
        boot: lines.next().filter(|l| !l.is_empty())?.to_owned(),
        machine: lines.next()?.to_owned(),
    };
    Some((origin, lines.map(PathBuf::from).collect()))
}

/// Whether `path` has a name only spex gives. A record is a file in a data
/// folder, which may come from anywhere, so its word is not enough. `-old`
/// folders are never removed: they hold the user's files during a swap.
fn is_job_file(path: &Path) -> bool {
    path.is_absolute()
        && path.file_name().and_then(|n| n.to_str()).is_some_and(|n| {
            n.starts_with('.')
                && !n.ends_with("-old")
                && (n.contains("spex-stage-") || n.starts_with(".spex-run-"))
        })
}

/// Whether `staging` is a folder whose swap was cut in the middle: the user's
/// folder is out of the way under an `-old` name and this one, complete, had
/// yet to take its place. Both stay, for the user to choose from.
fn half_swapped(staging: &Path) -> bool {
    let run = staging
        .file_name()
        .and_then(|n| n.to_str())
        .and_then(|n| n.rsplit_once('-'));
    let (Some((run, _)), Some(parent)) = (run, staging.parent()) else {
        return false;
    };
    let siblings = std::fs::read_dir(parent).into_iter().flatten().flatten();
    siblings.map(|e| e.file_name()).any(|n| {
        n.to_str()
            .is_some_and(|n| n.starts_with(run) && n.ends_with("-old"))
    })
}

/// Removes what jobs without an owner left behind, as recorded in `dir`.
pub(crate) fn sweep(dir: &Path) {
    let Some(here) = Origin::here() else { return };
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        if !entry.file_name().to_string_lossy().starts_with(PREFIX) {
            continue;
        }
        let path = entry.path();
        // Write access: a network file system wants it for an exclusive lock.
        let Ok(file) = OpenOptions::new().read(true).write(true).open(&path) else {
            continue;
        };
        if file.try_lock().is_err() {
            continue;
        }
        // Read by name: a job that ended meanwhile has removed its record.
        let Some((origin, files)) = std::fs::read_to_string(&path)
            .ok()
            .as_deref()
            .and_then(parse)
        else {
            continue;
        };
        if !origin.same_machine(&here) {
            continue;
        }
        let mut all = true;
        for f in files.iter().filter(|f| is_job_file(f)) {
            if half_swapped(f) {
                tracing::warn!(
                    "{} was cut off while it was put in place; the folder it replaces is beside it",
                    f.display()
                );
                all = false;
                continue;
            }
            let removed = match f.symlink_metadata() {
                Ok(m) if m.is_dir() => std::fs::remove_dir_all(f),
                Ok(_) => std::fs::remove_file(f),
                Err(_) => continue,
            };
            match removed {
                Ok(()) => tracing::info!("removed {}, left by a job that was cut off", f.display()),
                Err(e) => {
                    tracing::warn!("could not remove {}: {e}", f.display());
                    all = false;
                }
            }
        }
        if all {
            let _ = std::fs::remove_file(&path);
        }
    }
}

// Windows runs no jobs (`crate::sys`), so there is nothing to record.
#[cfg(all(test, unix))]
mod tests {
    use super::*;

    /// A data folder with a job's files and the user's own.
    fn folder(tag: &str) -> (PathBuf, Vec<PathBuf>) {
        let d = std::env::temp_dir().join(format!("spex-leftovers-{tag}-{}", unique_tag()));
        std::fs::create_dir_all(d.join(".ft.spex-stage-1-a-0/sub")).unwrap();
        std::fs::create_dir_all(d.join(".ft.spex-stage-1-b-1-old")).unwrap();
        for f in [
            ".ft.spex-stage-1-a-0/test001.ft3",
            ".ft.spex-stage-1-b-1-old/test001.ft3",
            ".spex-run-1-x.com",
            "test.fid",
            ".notes",
        ] {
            std::fs::write(d.join(f), "x").unwrap();
        }
        let files = vec![d.join(".ft.spex-stage-1-a-0"), d.join(".spex-run-1-x.com")];
        (d, files)
    }

    fn names(dir: &Path) -> Vec<String> {
        let mut v: Vec<String> = std::fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        v.sort();
        v
    }

    /// The record as a power cut leaves it: the file without its lock.
    fn cut_off(record: Record) -> PathBuf {
        let (path, text) = (
            record.path().to_owned(),
            std::fs::read(record.path()).unwrap(),
        );
        drop(record);
        std::fs::write(&path, text).unwrap();
        path
    }

    /// Sweeps until `done`, for at most 2 s. Other tests of this process
    /// start programs meanwhile, and a new process holds a copy of every open
    /// record, with its lock, until it runs its program: a sweep in that
    /// moment leaves the record to the next one.
    fn sweep_until(dir: &Path, done: impl Fn() -> bool) {
        for _ in 0..200 {
            sweep(dir);
            if done() {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
    }

    const MINE: [&str; 3] = [".ft.spex-stage-1-b-1-old", ".notes", "test.fid"];

    #[test]
    fn a_running_job_is_left_alone_and_a_cut_off_one_is_cleared() {
        let (dir, files) = folder("cut");
        let record = Record::keep(&dir, &files).unwrap();
        let before = names(&dir);
        assert_eq!(before.len(), 6);
        sweep(&dir);
        assert_eq!(names(&dir), before, "a running job lost files");

        cut_off(record);
        sweep_until(&dir, || names(&dir) == MINE);
        assert_eq!(names(&dir), MINE);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn an_ended_job_leaves_no_record() {
        let (dir, files) = folder("ended");
        drop(Record::keep(&dir, &files).unwrap());
        assert!(!names(&dir).iter().any(|n| n.starts_with(PREFIX)));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_record_cannot_name_the_users_files() {
        let (dir, _) = folder("hostile");
        let victims = MINE.map(|n| dir.join(n));
        let record = cut_off(Record::keep(&dir, &victims).unwrap());
        assert!(
            std::fs::read_to_string(&record)
                .unwrap()
                .contains("test.fid")
        );
        let before = names(&dir).len();
        sweep_until(&dir, || names(&dir).len() < before);
        assert_eq!(names(&dir).len(), before - 1, "more than the record went");
        assert!(MINE.iter().all(|n| dir.join(n).exists()));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_folder_cut_off_in_its_swap_stays() {
        let (dir, files) = folder("swap");
        let old = dir.join(".ft.spex-stage-1-a-1-old");
        std::fs::create_dir(&old).unwrap();
        cut_off(Record::keep(&dir, &files).unwrap());
        sweep_until(&dir, || !files[1].exists());
        assert!(files[0].join("test001.ft3").exists() && old.exists());
        assert!(!files[1].exists());

        // Once the user has dealt with the old folder, the rest goes too.
        std::fs::rename(&old, dir.join("ft")).unwrap();
        sweep_until(&dir, || !files[0].exists());
        assert!(!files[0].exists());
        assert!(!names(&dir).iter().any(|n| n.starts_with(PREFIX)));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn records_of_other_machines_and_half_written_ones_stay() {
        let (dir, files) = folder("other");
        let other = Origin {
            boot: "another-boot".into(),
            machine: "another-machine host".into(),
        };
        std::fs::write(
            dir.join(".spex-lock-other"),
            to_text(&other, &files).unwrap(),
        )
        .unwrap();
        std::fs::write(dir.join(".spex-lock-empty"), "").unwrap();
        let before = names(&dir);
        sweep(&dir);
        assert_eq!(names(&dir), before);

        // The same machine after a reboot.
        let here = Origin::here().unwrap();
        if !here.machine.is_empty() {
            let rebooted = Origin {
                boot: "before-the-power-cut".into(),
                ..here
            };
            std::fs::write(
                dir.join(".spex-lock-mine"),
                to_text(&rebooted, &files).unwrap(),
            )
            .unwrap();
            sweep_until(&dir, || files.iter().all(|f| !f.exists()));
            assert!(files.iter().all(|f| !f.exists()));
        }
        std::fs::remove_dir_all(dir).unwrap();
    }
}
