//! Watches the directories of open spectra for outside edits (e.g. a user
//! running `nmrPipe` in a terminal). Events are debounced by
//! [`DEBOUNCE`]; then every open spectrum whose files changed is reloaded
//! through the same registry swap as runner events, which broadcasts
//! `FileUpdated`.
//!
//! Directories are watched rather than files, because an atomic rename
//! replaces the inode a file watch would follow.
//!
//! The kernel reports changes made on this machine. On a network folder,
//! what another machine writes is seen when the spectrum is opened again.

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use notify::{RecommendedWatcher, RecursiveMode, Watcher};

use crate::SpexService;

/// Quiet period after the last filesystem event before reloading.
pub const DEBOUNCE: Duration = Duration::from_millis(200);

/// A `notify` watcher over the directories of every open spectrum.
pub struct SpectrumWatcher {
    service: Arc<SpexService>,
    inner: Mutex<(RecommendedWatcher, HashSet<PathBuf>)>,
}

impl SpectrumWatcher {
    /// Starts the watcher and its debounce thread.
    pub fn new(service: Arc<SpexService>) -> notify::Result<Self> {
        let (tx, rx) = mpsc::channel::<()>();
        let watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
            if let Ok(ev) = res
                && !matches!(ev.kind, notify::EventKind::Access(_))
            {
                let _ = tx.send(());
            }
        })?;
        let worker = Arc::clone(&service);
        std::thread::Builder::new()
            .name("spex-watch".into())
            .spawn(move || {
                while rx.recv().is_ok() {
                    // Wait until the directory has been quiet for DEBOUNCE.
                    loop {
                        match rx.recv_timeout(DEBOUNCE) {
                            Ok(()) => continue,
                            Err(RecvTimeoutError::Timeout) => break,
                            Err(RecvTimeoutError::Disconnected) => return,
                        }
                    }
                    worker.refresh_changed();
                }
            })
            .map_err(|e| notify::Error::generic(&e.to_string()))?;
        Ok(Self {
            service,
            inner: Mutex::new((watcher, HashSet::new())),
        })
    }

    /// Watches the directories of every open spectrum and stops watching
    /// the rest. For a `%03d` set this is its directory and that
    /// directory's parent (where a swapped output directory is renamed).
    pub fn sync(&self) {
        let mut wanted = HashSet::new();
        for path in self.service.spectra().open_paths() {
            if let Some(dir) = path.parent() {
                wanted.insert(dir.to_path_buf());
                let is_template = path
                    .file_name()
                    .is_some_and(|n| n.to_string_lossy().contains('%'));
                if is_template && let Some(up) = dir.parent() {
                    wanted.insert(up.to_path_buf());
                }
            }
        }
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let (watcher, watched) = &mut *guard;
        for gone in watched.difference(&wanted).cloned().collect::<Vec<_>>() {
            let _ = watcher.unwatch(&gone);
            watched.remove(&gone);
        }
        for dir in wanted {
            if !watched.contains(&dir) && watcher.watch(&dir, RecursiveMode::NonRecursive).is_ok() {
                watched.insert(dir);
            }
        }
    }

    /// Directories currently watched.
    pub fn watched(&self) -> Vec<PathBuf> {
        let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let mut out: Vec<PathBuf> = guard.1.iter().cloned().collect();
        out.sort();
        out
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path;
    use std::time::Instant;

    use super::*;
    use crate::ServiceEvent;

    #[test]
    fn an_outside_replacement_reloads_the_spectrum_after_the_debounce() {
        let golden = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/golden");
        let dir = std::env::temp_dir().join(format!("spex-watch-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let dir = dir.canonicalize().unwrap();
        let path = dir.join("a.ft2");
        std::fs::copy(golden.join("2d_real.ft2"), &path).unwrap();

        let service = Arc::new(SpexService::new(None));
        let meta = service.spectra().open(&path).unwrap();
        let watcher = SpectrumWatcher::new(Arc::clone(&service)).unwrap();
        watcher.sync();
        assert_eq!(watcher.watched(), vec![dir.clone()]);
        let mut rx = service.subscribe();

        crate::tests::rewrite(&golden.join("2d_real_be.ft2"), &dir.join(".a.tmp"));
        std::fs::rename(dir.join(".a.tmp"), &path).unwrap();
        let start = Instant::now();
        let update = loop {
            match rx.try_recv() {
                Ok(ServiceEvent::FileUpdated(u)) => break u,
                _ if start.elapsed() > Duration::from_secs(10) => panic!("no fileUpdated"),
                _ => std::thread::sleep(Duration::from_millis(20)),
            }
        };
        assert!(start.elapsed() >= DEBOUNCE);
        assert_eq!(update.spectrum_ids, vec![meta.id.clone()]);

        service.spectra().close(&meta.id).unwrap();
        watcher.sync();
        assert!(watcher.watched().is_empty());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
