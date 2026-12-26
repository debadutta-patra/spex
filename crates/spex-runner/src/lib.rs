//! Async 64-bit NMRPipe CLI orchestrator, `.com` AST patcher, and atomic file swapper.
//!
//! - [`env`]: toolchain discovery under `$NMRBASE`, ELF/Mach-O 64-bit checks.
//! - [`script_ast`]: line-preserving `.com` parser, `PS` patching, 1D trial chains.
//! - [`executor`]: `tokio::process` runner with log streaming and group cancel.
//! - `guard`: ends a script when spex dies without ending it.
//! - `leftovers`: removes the files of jobs that ended with their guard.
//! - `sys`: what differs between operating systems; no jobs on Windows.
//! - [`atomic_io`]: staging, exit check, atomic rename, [`FileUpdatedEvent`].
//! - [`runner`]: runs a `.com` script end to end through those pieces.
//! - [`proc_script`]: `basicFT1/2/3/4.com`-form processing scripts: model,
//!   defaults, emit and parse.
//! - [`proc1d`]: nmrDraw's Auto-Process 1D (`proc1d.com`) as a staged job.
//! - [`proc_parm`]: nmrDraw's `procParm.txt` parameter files, read and
//!   written against that model.

pub mod atomic_io;
pub mod env;
pub mod executor;
mod guard;
mod leftovers;
pub mod nus_script;
pub mod proc1d;
pub mod proc_parm;
pub mod proc_script;
pub mod quant_tools;
pub mod runner;
pub mod script_ast;
mod sys;
pub mod templates;

pub use atomic_io::FileUpdatedEvent;
pub use env::{BinaryClass, Toolchain};
pub use executor::{CancelHandle, LogLine};
pub use proc_script::{FidInfo, ProcParams};
pub use runner::{ComRunner, ScriptJob};
pub use script_ast::{ComScript, ProcStep, TrialChain};
pub use sys::{JOBS_UNSUPPORTED, local_time, shutdown_signal};

use std::path::{Path, PathBuf};

#[derive(Debug, thiserror::Error)]
pub enum RunnerError {
    #[error("I/O error on {path}: {source}")]
    Io {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },
    #[error("{path} is not a 64-bit executable ({class:?})")]
    Not64Bit { path: PathBuf, class: BinaryClass },
    #[error("NMRPipe toolchain: {0}")]
    Toolchain(String),
    #[error("refusing to run {0}: not an allowed 64-bit NMRPipe tool")]
    ForbiddenTool(String),
    #[error("script: {0}")]
    Script(String),
    #[error("spawn: {0}")]
    Spawn(String),
    #[error("staging: {0}")]
    Staging(String),
    #[error("process exited with {code:?}: {stderr_tail}")]
    ProcessFailed {
        code: Option<i32>,
        stderr_tail: String,
    },
    #[error("cancelled")]
    Cancelled,
}

impl RunnerError {
    pub(crate) fn io(path: impl AsRef<Path>, source: std::io::Error) -> Self {
        RunnerError::Io {
            path: path.as_ref().to_path_buf(),
            source,
        }
    }
}
