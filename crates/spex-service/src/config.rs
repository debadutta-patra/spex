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
//! app from its config directory. There the user chooses the folder in the
//! interface, and [`NmrPipeSetup`] writes the file. The server has no such
//! route: which programs it runs is for whoever starts it to say.

use std::ffi::OsString;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use spex_runner::env::{DEFAULT_BINTYPE, bintype_is_for_this_computer, bintypes};
use spex_runner::{JOBS_UNSUPPORTED, Toolchain};
use toml_edit::{DocumentMut, TableLike, Value};

use crate::files::write_atomic;
use crate::paths::shown;
use crate::{JobService, ServiceError};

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

/// Why no job runs in the desktop app until a folder is chosen.
const NOT_CHOSEN: &str = "choose its folder in the Spectrum view: Proc ▸ NMRPipe folder…";

/// The NMRPipe folder as the desktop app's settings window shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct NmrPipeSettings {
    /// The folder in use; null when none is chosen.
    pub nmrbase: Option<String>,
    /// Which of its programs: `linux239_64` stands for `nmrbin.linux239_64`.
    pub bintype: Option<String>,
    /// Why no job can run with it, or why the settings file cannot be read.
    pub problem: Option<String>,
    /// `SPEX_NMRBASE` names the folder: nothing can be chosen.
    pub from_environment: bool,
    /// The settings file, which need not exist yet.
    pub file: Option<String>,
}

/// The desktop app's NMRPipe setting: `spex.toml` in its config directory,
/// which `SPEX_NMRBASE` overrides.
#[derive(Debug)]
pub struct NmrPipeSetup {
    file: Option<PathBuf>,
    env: Option<OsString>,
}

impl NmrPipeSetup {
    /// `dir` is the app's config directory, which need not exist.
    pub fn new(dir: Option<&Path>) -> Self {
        Self {
            file: dir.map(|d| d.join(CONFIG_FILE)),
            env: std::env::var_os(NMRBASE_ENV).filter(|v| !v.is_empty()),
        }
    }

    /// Reads the setting and lets `jobs` use it from now on. Blocking.
    pub fn apply(&self, jobs: &JobService) -> NmrPipeSettings {
        let config = NmrPipeConfig::load(self.env.clone(), self.file.as_deref());
        let chosen = !matches!(config, Ok(None));
        let toolchain = match &config {
            Ok(Some(c)) => Toolchain::discover(&c.nmrbase, &c.bintype).map_err(|e| e.to_string()),
            Ok(None) => Err(NOT_CHOSEN.to_owned()),
            Err(e) => Err(e.clone()),
        };
        let config = config.ok().flatten();
        let settings = NmrPipeSettings {
            nmrbase: config.as_ref().map(|c| shown(&c.nmrbase)),
            bintype: config.map(|c| c.bintype),
            problem: toolchain.as_ref().err().filter(|_| chosen).cloned(),
            from_environment: self.env.is_some(),
            file: self.file.as_deref().map(shown),
        };
        if JOBS_UNSUPPORTED.is_none() {
            match (&settings.nmrbase, &settings.problem) {
                (_, Some(e)) => tracing::warn!("NMRPipe jobs are off: {e}"),
                (Some(base), None) => tracing::info!("NMRPipe jobs use {base}"),
                (None, None) => tracing::info!("NMRPipe jobs are off: no folder chosen"),
            }
        }
        jobs.use_toolchain(toolchain);
        settings
    }

    /// Writes `folder` to the settings file and uses it at once; `None`
    /// takes the setting out. A folder no job could run with is refused, and
    /// nothing changes. What else the file holds stays. Blocking.
    pub fn choose(
        &self,
        jobs: &JobService,
        folder: Option<&Path>,
    ) -> Result<NmrPipeSettings, ServiceError> {
        if let Some(why) = JOBS_UNSUPPORTED {
            return Err(ServiceError::JobsUnsupported(why));
        }
        if self.env.is_some() {
            return Err(ServiceError::BadRequest(format!(
                "{NMRBASE_ENV} is set, and its folder is used"
            )));
        }
        // A link to a file kept elsewhere stays one.
        let file = self
            .file
            .as_ref()
            .map(|f| f.canonicalize().unwrap_or_else(|_| f.clone()))
            .ok_or_else(|| ServiceError::Io("this account has no settings folder".into()))?;
        let io = |e: std::io::Error| ServiceError::Io(format!("{}: {e}", shown(&file)));
        let unreadable = |e: &str| ServiceError::BadRequest(format!("{}: {e}", shown(&file)));
        let text = match std::fs::read_to_string(&file) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
            other => other.map_err(io)?,
        };
        let mut doc: DocumentMut = text.parse().map_err(|e| unreadable(&format!("{e}")))?;
        let section = doc
            .entry("nmrpipe")
            .or_insert(toml_edit::table())
            .as_table_like_mut()
            .ok_or_else(|| unreadable("nmrpipe is not a section"))?;
        match folder {
            None => {
                section.remove("nmrbase");
                section.remove("bintype");
            }
            Some(folder) => {
                let named = section.get("bintype").and_then(|b| b.as_str());
                let found = installation(folder, named).map_err(ServiceError::BadRequest)?;
                let bintype = named.is_some() || found.bintype() != DEFAULT_BINTYPE;
                set_text(section, "nmrbase", &shown(found.nmrbase()));
                if bintype {
                    set_text(section, "bintype", found.bintype());
                }
            }
        }
        if let Some(dir) = file.parent() {
            std::fs::create_dir_all(dir).map_err(io)?;
        }
        write_atomic(&file, doc.to_string().as_bytes())?;
        Ok(self.apply(jobs))
    }
}

/// Sets `key`, keeping a comment behind the old value.
fn set_text(section: &mut dyn TableLike, key: &str, text: &str) {
    let mut value = Value::from(text);
    if let Some(old) = section.get(key).and_then(|i| i.as_value()) {
        *value.decor_mut() = old.decor().clone();
    }
    section.insert(key, toml_edit::Item::Value(value));
}

/// The NMRPipe in `folder`, or around it when the folder of its programs or
/// scripts was chosen. Of its programs for this computer it takes `named`,
/// else the usual ones, else the newest.
fn installation(folder: &Path, named: Option<&str>) -> Result<Toolchain, String> {
    if !folder.is_absolute() {
        return Err(format!(
            "give the whole path of the folder, not {}",
            shown(folder)
        ));
    }
    let part = folder
        .file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|n| n == "com" || n.starts_with("nmrbin."));
    let base = folder.parent().filter(|_| part).unwrap_or(folder);
    let found = bintypes(base);
    if found.is_empty() {
        return Err(format!(
            "no 64-bit NMRPipe in {}: choose the folder that holds com and nmrbin.{DEFAULT_BINTYPE}",
            shown(base)
        ));
    }
    let discover = |b: &str| Toolchain::discover(base, b).map_err(|e| e.to_string());
    let newest = found.iter().rev().map(String::as_str);
    let mut problem = None;
    for bintype in named
        .into_iter()
        .chain([DEFAULT_BINTYPE])
        .chain(newest.filter(|b| bintype_is_for_this_computer(b)))
        .filter(|b| found.iter().any(|f| f == b))
    {
        match discover(bintype) {
            Ok(toolchain) => return Ok(toolchain),
            Err(e) => {
                problem.get_or_insert(e);
            }
        }
    }
    problem.map_or_else(|| discover(DEFAULT_BINTYPE), Err)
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

    /// A folder with a config directory `app` and a stand-in NMRPipe `nmr`
    /// that has the given bin types: its `nmrPipe` is `/bin/sh`.
    #[cfg(unix)]
    struct Home(PathBuf);

    #[cfg(unix)]
    impl Home {
        fn new(tag: &str, bintypes: &[&str]) -> Self {
            let root =
                std::env::temp_dir().join(format!("spex-setup-{tag}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&root);
            std::fs::create_dir_all(root.join("nmr/com")).unwrap();
            for b in bintypes {
                let bin = root.join(format!("nmr/nmrbin.{b}"));
                std::fs::create_dir_all(&bin).unwrap();
                std::fs::copy("/bin/sh", bin.join("nmrPipe")).unwrap();
                std::fs::write(root.join(format!("nmr/com/nmrInit.{b}.com")), "").unwrap();
            }
            Self(root)
        }

        fn nmr(&self) -> PathBuf {
            self.0.join("nmr")
        }

        fn file(&self) -> PathBuf {
            self.0.join("app").join(CONFIG_FILE)
        }

        /// The setup without the `SPEX_NMRBASE` the tests may run with.
        fn setup(&self) -> NmrPipeSetup {
            NmrPipeSetup {
                file: Some(self.file()),
                env: None,
            }
        }
    }

    #[cfg(unix)]
    impl Drop for Home {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// A bin type for this computer that sorts before the usual one.
    #[cfg(unix)]
    fn older_bintype() -> String {
        let system = if cfg!(target_os = "macos") {
            "mac"
        } else {
            "linux"
        };
        let processor = if cfg!(target_arch = "aarch64") {
            "arm64"
        } else {
            "64"
        };
        format!("{system}1_{processor}")
    }

    #[cfg(unix)]
    #[test]
    fn a_chosen_folder_is_used_at_once_and_after_a_restart() {
        let home = Home::new("choose", &[DEFAULT_BINTYPE]);
        let service = crate::SpexService::new(None);
        let jobs = service.jobs();
        let setup = home.setup();

        let before = setup.apply(jobs);
        assert_eq!((before.nmrbase, before.problem), (None, None));
        assert_eq!(before.file, Some(shown(&home.file())));
        let e = jobs.toolchain().unwrap_err().to_string();
        assert!(e.contains("Proc ▸ NMRPipe folder"), "{e}");

        let now = setup.choose(jobs, Some(&home.nmr())).unwrap();
        assert_eq!(now.nmrbase, Some(shown(&home.nmr())));
        assert_eq!(now.bintype.as_deref(), Some(DEFAULT_BINTYPE));
        assert_eq!((now.problem.clone(), now.from_environment), (None, false));
        assert_eq!(jobs.toolchain().unwrap().nmrbase(), home.nmr());

        let restarted = crate::SpexService::new(None);
        assert_eq!(home.setup().apply(restarted.jobs()), now);
        assert!(restarted.jobs().toolchain().is_ok());

        // Without a folder again.
        let none = setup.choose(jobs, None).unwrap();
        assert_eq!((none.nmrbase, none.problem), (None, None));
        assert!(jobs.toolchain().is_err());
    }

    #[cfg(unix)]
    #[test]
    fn a_folder_without_a_working_nmrpipe_changes_nothing() {
        let home = Home::new("refuse", &[DEFAULT_BINTYPE]);
        let service = crate::SpexService::new(None);
        let jobs = service.jobs();
        let setup = home.setup();
        setup.choose(jobs, Some(&home.nmr())).unwrap();
        let text = std::fs::read_to_string(home.file()).unwrap();

        let foreign = Home::new("foreign", &["sgi6x_64"]);
        for (folder, want) in [
            (home.0.join("app"), "no 64-bit NMRPipe in"),
            (home.0.join("nowhere"), "no 64-bit NMRPipe in"),
            (PathBuf::from("nmr"), "give the whole path"),
            (foreign.nmr(), "this NMRPipe has sgi6x_64"),
        ] {
            let e = setup.choose(jobs, Some(&folder)).unwrap_err().to_string();
            assert!(e.contains(want), "{}: {e}", folder.display());
        }
        assert_eq!(std::fs::read_to_string(home.file()).unwrap(), text);
        assert_eq!(jobs.toolchain().unwrap().nmrbase(), home.nmr());
    }

    #[cfg(unix)]
    #[test]
    fn the_programs_for_this_computer_are_found() {
        let older = older_bintype();
        let home = Home::new("bintype", &["sgi6x_64", &older]);
        let service = crate::SpexService::new(None);
        let setup = home.setup();
        // The folder of the programs, or of the scripts, stands for the one around it.
        for folder in [
            home.nmr(),
            home.nmr().join("com"),
            home.nmr().join(format!("nmrbin.{older}")),
        ] {
            let now = setup.choose(service.jobs(), Some(&folder)).unwrap();
            assert_eq!(now.nmrbase, Some(shown(&home.nmr())));
            assert_eq!(now.bintype.as_deref(), Some(older.as_str()));
        }
        // A folder with the usual programs: the older ones are named no longer.
        let usual = Home::new("usual", &[DEFAULT_BINTYPE]);
        let now = setup.choose(service.jobs(), Some(&usual.nmr())).unwrap();
        assert_eq!(now.bintype.as_deref(), Some(DEFAULT_BINTYPE));
        assert_eq!(now.problem, None);
    }

    #[cfg(unix)]
    #[test]
    fn the_rest_of_the_settings_file_stays() {
        let home = Home::new("file", &[DEFAULT_BINTYPE]);
        let service = crate::SpexService::new(None);
        let jobs = service.jobs();
        let setup = home.setup();
        std::fs::create_dir_all(home.file().parent().unwrap()).unwrap();
        let dotfile = home.0.join("dotfiles.toml");
        std::fs::write(
            &dotfile,
            "# mine\n[nmrpipe]\nnmrbase = \"/old\"   # the lab's\n\n[other]\nkey = 1\n",
        )
        .unwrap();
        std::os::unix::fs::symlink(&dotfile, home.file()).unwrap();

        // The folder of the file is gone: the reason is shown.
        let gone = setup.apply(jobs);
        assert_eq!(gone.nmrbase.as_deref(), Some("/old"));
        assert!(gone.problem.unwrap().contains("not a directory"));

        setup.choose(jobs, Some(&home.nmr())).unwrap();
        assert_eq!(
            std::fs::read_to_string(&dotfile).unwrap(),
            format!(
                "# mine\n[nmrpipe]\nnmrbase = \"{}\"   # the lab's\n\n[other]\nkey = 1\n",
                home.nmr().display()
            )
        );
        assert!(home.file().is_symlink());

        // A file that cannot be read is left alone.
        std::fs::write(&dotfile, "[nmrpipe\n").unwrap();
        assert!(setup.apply(jobs).problem.unwrap().contains(CONFIG_FILE));
        let e = setup.choose(jobs, Some(&home.nmr())).unwrap_err();
        assert!(matches!(e, ServiceError::BadRequest(_)), "{e}");
        assert_eq!(std::fs::read_to_string(&dotfile).unwrap(), "[nmrpipe\n");
    }

    #[cfg(unix)]
    #[test]
    fn the_environment_variable_decides() {
        let home = Home::new("env", &[DEFAULT_BINTYPE]);
        let service = crate::SpexService::new(None);
        let setup = NmrPipeSetup {
            env: Some(home.nmr().into()),
            ..home.setup()
        };
        let now = setup.apply(service.jobs());
        assert_eq!(now.nmrbase, Some(shown(&home.nmr())));
        assert!(now.from_environment && now.problem.is_none());
        let e = setup.choose(service.jobs(), None).unwrap_err().to_string();
        assert!(e.contains(NMRBASE_ENV), "{e}");
        assert!(!home.file().exists());
    }
}
