//! `PathSandbox`: confines client-supplied paths to configured workspace roots.

use std::io;
use std::path::{Path, PathBuf};

use spex_service::paths::{below, shown};

#[derive(Debug)]
pub enum SandboxError {
    /// The path does not exist (or cannot be resolved).
    NotFound(String),
    /// The path resolves outside every workspace root.
    Forbidden(String),
}

impl SandboxError {
    fn with_request(self, requested: &str) -> Self {
        match self {
            SandboxError::NotFound(_) => SandboxError::NotFound(requested.to_owned()),
            SandboxError::Forbidden(_) => SandboxError::Forbidden(requested.to_owned()),
        }
    }
}

/// Restricts filesystem access to a set of root directories. Paths are
/// canonicalized first, so `..` segments and symlinks cannot escape a root.
#[derive(Debug, Clone)]
pub struct PathSandbox {
    roots: Vec<PathBuf>,
}

impl PathSandbox {
    /// Canonicalizes each root. The first root resolves relative paths.
    pub fn new(roots: impl IntoIterator<Item = PathBuf>) -> io::Result<Self> {
        let roots = roots
            .into_iter()
            .map(|r| r.canonicalize())
            .collect::<io::Result<Vec<_>>>()?;
        if roots.is_empty() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "PathSandbox needs at least one root",
            ));
        }
        Ok(Self { roots })
    }

    pub fn roots(&self) -> &[PathBuf] {
        &self.roots
    }

    /// Resolves a client path to a canonical path inside a root.
    pub fn resolve(&self, requested: &str) -> Result<PathBuf, SandboxError> {
        let requested_path = Path::new(requested);
        let candidate = if requested_path.is_absolute() {
            requested_path.to_path_buf()
        } else {
            self.roots[0].join(requested_path)
        };
        if self.reaches_elsewhere(&candidate) {
            return Err(SandboxError::Forbidden(requested.to_owned()));
        }
        let Ok(canonical) = candidate.canonicalize() else {
            // A missing path is "not found" only if it would lie inside a
            // root; anything else is refused without probing further.
            return Err(match self.check_new(&candidate) {
                Ok(_) => SandboxError::NotFound(requested.to_owned()),
                Err(e) => e.with_request(requested),
            });
        };
        if self.roots.iter().any(|root| canonical.starts_with(root)) {
            Ok(canonical)
        } else {
            Err(SandboxError::Forbidden(requested.to_owned()))
        }
    }

    /// Resolves a path that may not exist yet (a file to write, an output
    /// directory): its parent must exist inside a root, and its last
    /// component must be a plain name. Returns the canonical parent joined
    /// with that name. An existing path resolves as in [`Self::resolve`].
    pub fn resolve_new(&self, requested: &str) -> Result<PathBuf, SandboxError> {
        let requested_path = Path::new(requested);
        let candidate = if requested_path.is_absolute() {
            requested_path.to_path_buf()
        } else {
            self.roots[0].join(requested_path)
        };
        self.check_new(&candidate)
            .map_err(|e| e.with_request(requested))
    }

    /// [`Self::resolve_new`] for an already-absolute path (e.g. a job output).
    pub fn check_new(&self, candidate: &Path) -> Result<PathBuf, SandboxError> {
        let shown = || candidate.display().to_string();
        if self.reaches_elsewhere(candidate) {
            return Err(SandboxError::Forbidden(shown()));
        }
        if candidate.exists() {
            let canonical = candidate
                .canonicalize()
                .map_err(|_| SandboxError::NotFound(shown()))?;
            return self.inside(canonical, shown);
        }
        let name = match candidate.components().next_back() {
            Some(std::path::Component::Normal(name)) => name.to_owned(),
            _ => return Err(SandboxError::Forbidden(shown())),
        };
        let parent = candidate
            .parent()
            .ok_or_else(|| SandboxError::Forbidden(shown()))?
            .canonicalize()
            .map_err(|_| SandboxError::NotFound(shown()))?;
        let parent = self.inside(parent, shown)?;
        Ok(parent.join(name))
    }

    /// [`Self::check_new`] for an output of a job: its folder may be missing,
    /// as NMRPipe makes it (`-out ./fid/test001.fid`), but that folder's
    /// parent must exist inside a root.
    pub fn check_output(&self, candidate: &Path) -> Result<(), SandboxError> {
        let named = matches!(
            candidate.components().next_back(),
            Some(std::path::Component::Normal(_))
        );
        match candidate.parent() {
            // A link to nowhere is there, but does not exist: it may point anywhere.
            Some(folder) if named && !folder.exists() && !folder.is_symlink() => {
                self.check_new(folder).map(drop)
            }
            _ => self.check_new(candidate).map(drop),
        }
    }

    /// Paths refused before anything is looked up, which on Windows is
    /// already too much: `\\host\share` logs in to that machine, unless a
    /// root is on it. `a.ft2:b` would be a stream hidden in `a.ft2`.
    #[cfg(windows)]
    fn reaches_elsewhere(&self, candidate: &Path) -> bool {
        use std::path::{Component, Prefix};
        let share = |p: &Path| match p.components().next() {
            Some(Component::Prefix(x)) => match x.kind() {
                Prefix::Disk(_) | Prefix::VerbatimDisk(_) => None,
                _ => Some(shown(Path::new(x.as_os_str())).to_lowercase()),
            },
            _ => None,
        };
        let stream = candidate
            .components()
            .any(|c| matches!(c, Component::Normal(n) if n.to_string_lossy().contains(':')));
        stream
            || share(candidate)
                .is_some_and(|s| !self.roots.iter().any(|r| share(r).as_ref() == Some(&s)))
    }

    #[cfg(not(windows))]
    fn reaches_elsewhere(&self, _candidate: &Path) -> bool {
        false
    }

    fn inside(
        &self,
        canonical: PathBuf,
        shown: impl Fn() -> String,
    ) -> Result<PathBuf, SandboxError> {
        if self.roots.iter().any(|root| canonical.starts_with(root)) {
            Ok(canonical)
        } else {
            Err(SandboxError::Forbidden(shown()))
        }
    }

    /// `path` relative to the root that contains it, for display to clients.
    pub fn display_path(&self, path: &Path) -> String {
        let inside = self.roots.iter().find_map(|root| below(root, path));
        shown(inside.as_deref().unwrap_or(path))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn golden() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/golden")
    }

    #[test]
    fn resolves_inside_and_rejects_outside() {
        let sandbox = PathSandbox::new([golden()]).unwrap();
        let ok = sandbox.resolve("2d_real.ft2").unwrap();
        assert_eq!(sandbox.display_path(&ok), "2d_real.ft2");
        assert!(sandbox.resolve(ok.to_str().unwrap()).is_ok());
        assert!(matches!(
            sandbox.resolve("../../Cargo.toml"),
            Err(SandboxError::Forbidden(_))
        ));
        assert!(matches!(
            sandbox.resolve("/etc/hostname"),
            Err(SandboxError::Forbidden(_) | SandboxError::NotFound(_))
        ));
        assert!(matches!(
            sandbox.resolve("missing.ft2"),
            Err(SandboxError::NotFound(_))
        ));
        assert!(matches!(
            sandbox.resolve("../missing.ft2"),
            Err(SandboxError::Forbidden(_))
        ));
    }

    #[cfg(windows)]
    #[test]
    fn windows_paths_stay_inside_too() {
        let sandbox = PathSandbox::new([golden()]).unwrap();
        let root = shown(&sandbox.roots()[0]);
        for inside in [
            "cube3d\\test001.ft3".to_owned(),
            format!("{root}/2d_real.ft2"),
            format!("{root}/2d_real.ft2").replace('/', "\\"),
            format!(r"{}\2d_real.ft2", sandbox.roots()[0].display()),
        ] {
            let found = sandbox.resolve(&inside);
            assert!(found.is_ok(), "{inside}: {found:?}");
        }
        for outside in [
            r"C:\Windows\win.ini",
            "C:/Windows/win.ini",
            r"..\..\Cargo.toml",
            r"cube3d\..\..\..\Cargo.toml",
            r"\\localhost\C$\Windows\win.ini",
            "//localhost/C$/Windows/win.ini",
            r"\\?\UNC\localhost\C$\Windows\win.ini",
            r"\\.\C:\Windows\win.ini",
            "2d_real.ft2:hidden",
        ] {
            for found in [sandbox.resolve(outside), sandbox.resolve_new(outside)] {
                assert!(
                    matches!(found, Err(SandboxError::Forbidden(_))),
                    "{outside}: {found:?}"
                );
            }
        }
        // Device names are plain names under a canonical folder.
        for device in ["NUL", "CON", "com1.tab"] {
            if let Ok(p) = sandbox.resolve_new(device) {
                assert_eq!(p, sandbox.roots()[0].join(device));
            }
        }
    }

    #[test]
    fn a_job_may_make_the_folder_of_its_output() {
        let sandbox = PathSandbox::new([golden()]).unwrap();
        let root = &sandbox.roots()[0];
        let check = |p: &str| sandbox.check_output(&root.join(p));
        for ok in ["new.fid", "./nodir/test001.fid", "cube3d/nodir/a.fid"] {
            assert!(check(ok).is_ok(), "{ok}");
        }
        for bad in ["nodir/nodir/a.fid", "../nodir/a.fid", "/nodir/a.fid"] {
            assert!(check(bad).is_err(), "{bad}");
        }
        // Joined to a canonical Windows root, `nodir/..` is gone at once: the
        // path is then one inside the root, whether `nodir` exists or not.
        for back in ["nodir/../a.fid", "nodir/.."] {
            assert_eq!(check(back).is_ok(), cfg!(windows), "{back}");
        }
        assert!(check("nodir/../../a.fid").is_err());
    }

    #[cfg(unix)]
    #[test]
    fn a_link_to_a_missing_folder_is_not_made_by_a_job() {
        let dir = std::env::temp_dir().join(format!("spex-sandbox-link-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::os::unix::fs::symlink("/nowhere/at/all", dir.join("fid")).unwrap();
        let sandbox = PathSandbox::new([dir.clone()]).unwrap();
        let out = sandbox.roots()[0].join("fid/test001.fid");
        assert!(sandbox.check_output(&out).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn resolves_new_paths_only_under_an_existing_parent_inside_a_root() {
        let sandbox = PathSandbox::new([golden()]).unwrap();
        let root = &sandbox.roots()[0];
        assert_eq!(
            sandbox.resolve_new("new.tab").unwrap(),
            root.join("new.tab")
        );
        assert_eq!(
            sandbox.resolve_new("cube3d/new.ft3").unwrap(),
            root.join("cube3d/new.ft3")
        );
        assert_eq!(
            sandbox.resolve_new("peaks.tab").unwrap(),
            root.join("peaks.tab")
        );
        assert!(matches!(
            sandbox.resolve_new("../new.tab"),
            Err(SandboxError::Forbidden(_))
        ));
        assert!(matches!(
            sandbox.resolve_new("cube3d/../.."),
            Err(SandboxError::Forbidden(_))
        ));
        assert!(matches!(
            sandbox.resolve_new("/tmp/new.tab"),
            Err(SandboxError::Forbidden(_) | SandboxError::NotFound(_))
        ));
        assert!(matches!(
            sandbox.resolve_new("nodir/new.tab"),
            Err(SandboxError::NotFound(_))
        ));
    }
}
