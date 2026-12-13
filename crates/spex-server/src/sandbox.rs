//! `PathSandbox`: confines client-supplied paths to configured workspace roots.

use std::io;
use std::path::{Path, PathBuf};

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
        self.roots
            .iter()
            .find_map(|root| path.strip_prefix(root).ok())
            .unwrap_or(path)
            .display()
            .to_string()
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
            Err(SandboxError::Forbidden(_))
        ));
        assert!(matches!(
            sandbox.resolve_new("nodir/new.tab"),
            Err(SandboxError::NotFound(_))
        ));
    }
}
