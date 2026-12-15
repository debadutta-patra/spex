//! End-to-end `.com` execution: forbid legacy tools, stage every `-out`,
//! run under `csh -f` with the NMRPipe environment, then commit atomically
//! and publish [`FileUpdatedEvent`]s.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::time::Duration;

use tokio::sync::broadcast;

use crate::RunnerError;
use crate::atomic_io::{self, FileUpdatedEvent, StagedTarget};
use crate::env::Toolchain;
use crate::executor::{CancelHandle, CommandSpec, LOG_CHANNEL_CAPACITY, LogLine, RunningProcess};
use crate::script_ast::ComScript;

/// csh snippet: load the NMRPipe environment, then run the script in a
/// fresh `csh -f` that inherits it. Paths travel in environment variables,
/// so no path is ever spliced into shell text.
const CSH_DRIVER: &str = "source \"$SPEX_NMRINIT\" && exec \"$SPEX_CSH\" -f \"$SPEX_SCRIPT\"";

/// Runs `.com` scripts against a verified [`Toolchain`].
#[derive(Debug, Clone)]
pub struct ComRunner {
    toolchain: Toolchain,
    events: broadcast::Sender<FileUpdatedEvent>,
    logs: broadcast::Sender<LogLine>,
}

/// A started script; finish it with [`ScriptJob::finish`].
#[derive(Debug)]
pub struct ScriptJob {
    process: RunningProcess,
    staged: Vec<StagedTarget>,
    temp_script: PathBuf,
    events: broadcast::Sender<FileUpdatedEvent>,
}

impl ComRunner {
    pub fn new(toolchain: Toolchain) -> Self {
        ComRunner {
            toolchain,
            events: broadcast::channel(256).0,
            logs: broadcast::channel(LOG_CHANNEL_CAPACITY).0,
        }
    }

    pub fn toolchain(&self) -> &Toolchain {
        &self.toolchain
    }

    /// Atomic-swap notifications for every committed output.
    pub fn subscribe_events(&self) -> broadcast::Receiver<FileUpdatedEvent> {
        self.events.subscribe()
    }

    /// stdout/stderr lines of every script this runner starts.
    pub fn subscribe_logs(&self) -> broadcast::Receiver<LogLine> {
        self.logs.subscribe()
    }

    /// The command that runs `script_path` (in `cwd`) under the NMRPipe
    /// environment.
    pub fn csh_command(&self, script_path: &Path, cwd: &Path) -> CommandSpec {
        let tc = &self.toolchain;
        CommandSpec {
            program: tc.csh().to_path_buf(),
            args: vec!["-f".into(), "-c".into(), CSH_DRIVER.into()],
            cwd: cwd.to_path_buf(),
            env: vec![
                ("SPEX_NMRINIT".into(), tc.init_script().into()),
                ("SPEX_CSH".into(), tc.csh().into()),
                ("SPEX_SCRIPT".into(), script_path.into()),
                (OsString::from("NMRBASE"), tc.nmrbase().into()),
            ],
        }
    }

    /// Validates and stages `script`, writes the patched copy next to the
    /// data in `cwd`, and starts it.
    pub fn start_script(&self, script: &ComScript, cwd: &Path) -> Result<ScriptJob, RunnerError> {
        let forbidden = script.forbidden_programs();
        if let Some(name) = forbidden.first() {
            return Err(RunnerError::ForbiddenTool(name.clone()));
        }
        let outputs = script.outputs();
        if outputs.is_empty() {
            return Err(RunnerError::Script("script has no -out target".into()));
        }

        // (path as written, staging) for every output, so a later pipeline
        // that reads an output (a 3D script's `ft2/` pass) reads the staged
        // copy, and both targets share one staging location.
        let mut keyed: Vec<(String, StagedTarget)> = Vec::new();
        let mut failure = None;
        let mut stage = |out: &str| -> Option<String> {
            if failure.is_some() {
                return None;
            }
            let key = out.trim_start_matches("./").to_string();
            if let Some((_, s)) = keyed
                .iter()
                .find(|(k, s)| *k == key || s.target == cwd.join(out))
            {
                return Some(s.script_arg.clone());
            }
            match atomic_io::stage_target(cwd, out) {
                Ok(s) => {
                    let arg = s.script_arg.clone();
                    keyed.push((key, s));
                    Some(arg)
                }
                Err(e) => {
                    failure = Some(e);
                    None
                }
            }
        };
        let mut patched = script.clone();
        patched.redirect_chained_inputs(&mut stage);
        patched.redirect_outputs(&mut stage);
        let staged: Vec<StagedTarget> = keyed.into_iter().map(|(_, s)| s).collect();
        if let Some(e) = failure {
            staged.iter().for_each(atomic_io::discard);
            return Err(e);
        }

        let temp_script = cwd.join(format!(
            ".spex-run-{}-{}.com",
            std::process::id(),
            staged
                .first()
                .and_then(|s| s.staging.file_name())
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default()
        ));
        if let Err(e) = std::fs::write(&temp_script, patched.text()) {
            staged.iter().for_each(atomic_io::discard);
            return Err(RunnerError::io(&temp_script, e));
        }

        let process = match RunningProcess::spawn_with_logs(
            self.csh_command(&temp_script, cwd),
            self.logs.clone(),
        ) {
            Ok(p) => p,
            Err(e) => {
                staged.iter().for_each(atomic_io::discard);
                let _ = std::fs::remove_file(&temp_script);
                return Err(e);
            }
        };
        tracing::debug!(pid = process.pid(), script = %temp_script.display(), "started .com script");
        Ok(ScriptJob {
            process,
            staged,
            temp_script,
            events: self.events.clone(),
        })
    }

    /// Runs `script` in `cwd` to completion.
    pub async fn run_script(
        &self,
        script: &ComScript,
        cwd: &Path,
    ) -> Result<Vec<FileUpdatedEvent>, RunnerError> {
        self.start_script(script, cwd)?.finish().await
    }

    /// Reads, then runs, the script at `path` (its directory is the cwd).
    pub async fn run_script_file(&self, path: &Path) -> Result<Vec<FileUpdatedEvent>, RunnerError> {
        let text = std::fs::read_to_string(path).map_err(|e| RunnerError::io(path, e))?;
        let cwd = path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(Path::new("."));
        self.run_script(&ComScript::parse(&text), cwd).await
    }
}

impl ScriptJob {
    pub fn cancel_handle(&self) -> CancelHandle {
        self.process.cancel_handle()
    }

    pub fn subscribe_logs(&self) -> broadcast::Receiver<LogLine> {
        self.process.subscribe()
    }

    pub fn staged(&self) -> &[StagedTarget] {
        &self.staged
    }

    /// Cancels with the default 2 s grace period.
    pub fn cancel(&self) {
        self.cancel_handle().cancel(Duration::from_secs(2));
    }

    /// Waits for exit, then commits (status 0) or discards (anything else)
    /// the staged outputs and publishes one event per committed target.
    pub async fn finish(self) -> Result<Vec<FileUpdatedEvent>, RunnerError> {
        let outcome = self.process.wait().await;
        let _ = std::fs::remove_file(&self.temp_script);
        let outcome = match outcome {
            Ok(o) => o,
            Err(e) => {
                self.staged.iter().for_each(atomic_io::discard);
                return Err(e);
            }
        };
        tracing::debug!(status = ?outcome.status, cancelled = outcome.cancelled, "script exited");
        let events = atomic_io::finish(&self.staged, &outcome)?;
        for ev in &events {
            let _ = self.events.send(ev.clone());
        }
        Ok(events)
    }
}
