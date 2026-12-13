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
        let canonical = candidate
            .canonicalize()
            .map_err(|_| SandboxError::NotFound(requested.to_owned()))?;
        if self.roots.iter().any(|root| canonical.starts_with(root)) {
            Ok(canonical)
        } else {
            Err(SandboxError::Forbidden(requested.to_owned()))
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
    }
}
