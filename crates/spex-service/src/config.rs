//! Where NMRPipe lives (decision D1 in `docs/specs/P1_COMPLETION.md`).
//!
//! `NMRBASE` comes from spex's own configuration, never from `PATH`: the
//! `SPEX_NMRBASE` environment variable, else an optional `spex.toml`
//!
//! ```toml
//! [nmrpipe]
//! nmrbase = "/softwares/nmrpipe"   # relative paths resolve against the file
//! bintype = "linux239_64"          # optional, else by platform
//! ```
//!
//! The server reads `spex.toml` next to its first data root, the desktop
//! app from its config directory.

use std::ffi::OsString;
use std::path::{Path, PathBuf};

use serde::Deserialize;
use spex_runner::env::DEFAULT_BINTYPE;

/// Environment variable naming the NMRPipe installation.
pub const NMRBASE_ENV: &str = "SPEX_NMRBASE";

/// Name of the optional configuration file.
pub const CONFIG_FILE: &str = "spex.toml";

/// A configured (not yet verified) NMRPipe installation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NmrPipeConfig {
    pub nmrbase: PathBuf,
    pub bintype: String,
}

impl NmrPipeConfig {
    pub fn new(nmrbase: impl Into<PathBuf>) -> Self {
        Self {
            nmrbase: nmrbase.into(),
            bintype: DEFAULT_BINTYPE.to_owned(),
        }
    }

    /// Reads the configuration: `env_nmrbase` (the value of
    /// [`NMRBASE_ENV`]) wins over the `nmrbase` in `toml_file`; the bin type
    /// comes from the file or is [`DEFAULT_BINTYPE`]. `Ok(None)` means
    /// NMRPipe is not configured.
    pub fn load(
        env_nmrbase: Option<OsString>,
        toml_file: Option<&Path>,
    ) -> Result<Option<Self>, String> {
        #[derive(Deserialize, Default)]
        struct File {
            #[serde(default)]
            nmrpipe: Section,
        }
        #[derive(Deserialize, Default)]
        struct Section {
            nmrbase: Option<PathBuf>,
            bintype: Option<String>,
        }
        let file: File = match toml_file {
            Some(path) if path.is_file() => {
                let text = std::fs::read_to_string(path)
                    .map_err(|e| format!("{}: {e}", path.display()))?;
                toml::from_str(&text).map_err(|e| format!("{}: {e}", path.display()))?
            }
            _ => File::default(),
        };
        let from_file = file
            .nmrpipe
            .nmrbase
            .map(|p| match toml_file.and_then(Path::parent) {
                Some(dir) if p.is_relative() => dir.join(p),
                _ => p,
            });
        let nmrbase = env_nmrbase
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .or(from_file);
        Ok(nmrbase.map(|nmrbase| Self {
            nmrbase,
            bintype: file
                .nmrpipe
                .bintype
                .unwrap_or_else(|| DEFAULT_BINTYPE.to_owned()),
        }))
    }

    /// [`Self::load`] from the process environment and `dir/spex.toml`.
    pub fn from_env_and_dir(dir: Option<&Path>) -> Result<Option<Self>, String> {
        let file = dir.map(|d| d.join(CONFIG_FILE));
        Self::load(std::env::var_os(NMRBASE_ENV), file.as_deref())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn env_wins_and_file_paths_resolve_against_the_file() {
        let dir = std::env::temp_dir().join(format!("spex-config-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join(CONFIG_FILE);
        assert_eq!(NmrPipeConfig::load(None, Some(&file)).unwrap(), None);
        std::fs::write(
            &file,
            "[nmrpipe]\nnmrbase = \"pipe\"\nbintype = \"mac11_64\"\n",
        )
        .unwrap();
        let cfg = NmrPipeConfig::load(None, Some(&file)).unwrap().unwrap();
        assert_eq!(cfg.nmrbase, dir.join("pipe"));
        assert_eq!(cfg.bintype, "mac11_64");
        let cfg = NmrPipeConfig::load(Some("/opt/nmr".into()), Some(&file))
            .unwrap()
            .unwrap();
        assert_eq!(cfg.nmrbase, PathBuf::from("/opt/nmr"));
        let cfg = NmrPipeConfig::load(Some("/opt/nmr".into()), None)
            .unwrap()
            .unwrap();
        assert_eq!(cfg.bintype, DEFAULT_BINTYPE);
        std::fs::write(&file, "[nmrpipe\n").unwrap();
        assert!(NmrPipeConfig::load(None, Some(&file)).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
