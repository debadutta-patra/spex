//! `.com` script jobs on top of `spex_runner::ComRunner`.
//!
//! Each job gets its own runner, so its log stream carries only its lines.
//! When a job commits its outputs, every `FileUpdatedEvent` reloads the
//! affected spectra (same id, new `Arc`) before it is broadcast.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use spex_runner::{
    CancelHandle, ComRunner, ComScript, JOBS_UNSUPPORTED, LogLine, RunnerError, Toolchain,
    proc_script,
};
use tokio::sync::{Notify, broadcast};

use crate::events::{FileUpdated, JobEvent, JobUpdate, LogStream, ServiceEvent};
use crate::joblog::{self, ending};
use crate::paths::shown;
use crate::spectra::SpectrumService;
use crate::{NmrPipeConfig, ServiceError};

/// Finished jobs kept for `GET /jobs`.
const KEEP_FINISHED: usize = 100;

/// Grace period between `SIGTERM` and `SIGKILL` on cancel.
const CANCEL_GRACE: Duration = Duration::from_secs(2);

/// Longest [`JobService::shutdown`] waits for cancelled jobs to clean up.
const SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(10);

/// What to run: a script file (its directory is the working directory), or
/// script text run in `cwd`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(untagged)]
pub enum JobRequest {
    Script {
        #[serde(rename = "scriptPath")]
        script_path: String,
    },
    Text {
        text: String,
        cwd: String,
    },
}

/// A [`JobRequest`] whose paths the adapter has resolved (and sandboxed).
#[derive(Debug, Clone)]
pub enum ResolvedJob {
    Script(PathBuf),
    Text { text: String, cwd: PathBuf },
}

/// A job ready to start: the adapter checks `outputs` before starting it.
#[derive(Debug, Clone)]
pub struct PreparedJob {
    pub text: String,
    pub cwd: PathBuf,
    pub script_path: Option<PathBuf>,
    /// Every path the script will replace: output files, and the directory
    /// of each `%03d` output series.
    pub outputs: Vec<PathBuf>,
}

/// Where a job is in its life.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "lowercase")]
pub enum JobState {
    Running,
    /// Ran to completion; see `exitCode`.
    Finished,
    Failed,
    Cancelled,
}

/// A running or recent job.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct JobInfo {
    pub id: String,
    pub state: JobState,
    /// The script file, for script-file jobs.
    #[cfg_attr(feature = "openapi", schema(required = true))]
    pub script_path: Option<String>,
    pub cwd: String,
    /// Paths the job replaces when it succeeds.
    pub outputs: Vec<String>,
    pub started_ms: u64,
    #[cfg_attr(feature = "openapi", schema(required = true))]
    pub finished_ms: Option<u64>,
    #[cfg_attr(feature = "openapi", schema(required = true))]
    pub exit_code: Option<i32>,
    /// Failure reason, or the stderr tail of a non-zero exit.
    #[cfg_attr(feature = "openapi", schema(required = true))]
    pub message: Option<String>,
}

struct JobRecord {
    info: JobInfo,
    cancel: Option<CancelHandle>,
}

#[derive(Default)]
struct JobTable {
    order: Vec<String>,
    jobs: HashMap<String, JobRecord>,
    next_id: u64,
    /// The process is ending: no job may start.
    closing: bool,
}

struct Shared {
    /// Changes when the user chooses another folder ([`crate::NmrPipeSetup`]).
    toolchain: RwLock<Result<Arc<Toolchain>, String>>,
    table: Mutex<JobTable>,
    /// Told after every job that ends.
    ended: Notify,
    spectra: Arc<SpectrumService>,
    events: broadcast::Sender<ServiceEvent>,
}

/// Runs `.com` scripts and tracks them.
#[derive(Clone)]
pub struct JobService {
    shared: Arc<Shared>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

/// Reloads the spectra under `path` and tells clients.
pub(crate) fn publish_file_update(
    spectra: &SpectrumService,
    events: &broadcast::Sender<ServiceEvent>,
    path: &Path,
    mtime_ms: u64,
    byte_len: u64,
) -> FileUpdated {
    let ids = spectra
        .refresh_path(path)
        .into_iter()
        .map(|r| r.id)
        .collect();
    let update = FileUpdated {
        path: shown(path),
        mtime_ms,
        byte_len,
        spectrum_ids: ids,
    };
    let _ = events.send(ServiceEvent::FileUpdated(update.clone()));
    update
}

/// The path a `-out` argument replaces, resolved against `cwd`.
fn output_target(cwd: &Path, out: &str) -> PathBuf {
    let p = Path::new(out);
    if out.contains('%') {
        p.parent()
            .filter(|d| !d.as_os_str().is_empty())
            .map_or_else(|| cwd.to_path_buf(), |d| cwd.join(d))
    } else {
        cwd.join(p)
    }
}

impl JobService {
    pub(crate) fn new(
        nmrpipe: Option<NmrPipeConfig>,
        spectra: Arc<SpectrumService>,
        events: broadcast::Sender<ServiceEvent>,
    ) -> Self {
        let configured = nmrpipe.is_some();
        let toolchain = match nmrpipe {
            None => Err(format!(
                "set {} or add [nmrpipe] nmrbase to {}",
                crate::config::NMRBASE_ENV,
                crate::config::CONFIG_FILE
            )),
            Some(cfg) => Toolchain::discover(&cfg.nmrbase, &cfg.bintype).map_err(|e| e.to_string()),
        };
        // Without a setting there is nothing wrong: the desktop app starts so.
        if let (true, Err(e)) = (configured, &toolchain) {
            tracing::warn!("NMRPipe jobs disabled: {e}");
        }
        Self {
            shared: Arc::new(Shared {
                toolchain: RwLock::new(toolchain.map(Arc::new)),
                table: Mutex::new(JobTable::default()),
                ended: Notify::new(),
                spectra,
                events,
            }),
        }
    }

    /// The NMRPipe that jobs started from now on use, or why there is none.
    /// Running jobs go on with the one they have.
    pub(crate) fn use_toolchain(&self, toolchain: Result<Toolchain, String>) {
        *self
            .shared
            .toolchain
            .write()
            .unwrap_or_else(|e| e.into_inner()) = toolchain.map(Arc::new);
    }

    fn table(&self) -> MutexGuard<'_, JobTable> {
        self.shared.table.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The verified toolchain, or why jobs are unavailable.
    pub fn toolchain(&self) -> Result<Arc<Toolchain>, ServiceError> {
        if let Some(why) = JOBS_UNSUPPORTED {
            return Err(ServiceError::JobsUnsupported(why));
        }
        self.shared
            .toolchain
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
            .map_err(ServiceError::NmrPipeNotConfigured)
    }

    /// Whether NUS reconstruction script `script` (`ist3D.com`, …) can run:
    /// NMRPipe is configured, the script and its program are installed, and
    /// spex's `spex-nus` stand-ins are found.
    pub fn recon_available(&self, script: &str) -> bool {
        self.toolchain().is_ok_and(|t| t.recon_available(script))
            && spex_runner::env::find_nus_standin().is_some()
    }

    /// Reads the script (for a script file) and lists its outputs, so the
    /// adapter can check them. Fails when NMRPipe is not configured, the
    /// script has no `-out`, or it runs a forbidden program. Blocking.
    pub fn prepare(&self, job: ResolvedJob) -> Result<PreparedJob, ServiceError> {
        self.check(job)
            .inspect_err(|e| tracing::warn!("a job was refused: {e}"))
    }

    fn check(&self, job: ResolvedJob) -> Result<PreparedJob, ServiceError> {
        self.toolchain()?;
        let (text, cwd, script_path) = match job {
            ResolvedJob::Script(path) => {
                let text = std::fs::read_to_string(&path).map_err(|e| match e.kind() {
                    std::io::ErrorKind::NotFound => ServiceError::NotFound(shown(&path)),
                    _ => ServiceError::Io(format!("{}: {e}", path.display())),
                })?;
                let cwd = path
                    .parent()
                    .filter(|p| !p.as_os_str().is_empty())
                    .unwrap_or(Path::new("."))
                    .to_path_buf();
                (text, cwd, Some(path))
            }
            ResolvedJob::Text { text, cwd } => (text, cwd, None),
        };
        if !cwd.is_dir() {
            return Err(ServiceError::NotFound(format!(
                "working directory {}",
                cwd.display()
            )));
        }
        let script = ComScript::parse(&text).with_file_variables();
        // IST extrapolation's output (`ist2D.com … -istName X`) is checked
        // like any -out.
        let script = spex_runner::runner::istname_as_out(&script).unwrap_or(script);
        if let Some(name) = script.forbidden_programs().first() {
            return Err(ServiceError::Runner(RunnerError::ForbiddenTool(
                name.clone(),
            )));
        }
        let mut outputs: Vec<PathBuf> = script
            .outputs()
            .iter()
            .map(|o| output_target(&cwd, &o.path))
            .collect();
        outputs.dedup();
        if outputs.is_empty() && !spex_runner::runner::is_autophase_only(&script) {
            return Err(ServiceError::BadRequest("script has no -out target".into()));
        }
        Ok(PreparedJob {
            text,
            cwd,
            script_path,
            outputs,
        })
    }

    /// Starts a prepared job and returns at once; progress arrives as
    /// [`ServiceEvent::Job`] events, `started` first. Must be called inside
    /// a Tokio runtime.
    pub fn start(&self, job: PreparedJob) -> Result<JobInfo, ServiceError> {
        let toolchain = Toolchain::clone(&*self.toolchain()?);
        let closing = || ServiceError::Io("spex is shutting down".into());
        if self.table().closing {
            return Err(closing());
        }
        let runner = ComRunner::new(toolchain);
        let mut logs = runner.subscribe_logs();
        let script = ComScript::parse(&job.text);
        let script_job = runner
            .start_script(&script, &job.cwd)
            .inspect_err(|e| tracing::warn!("a job in {} did not start: {e}", shown(&job.cwd)))
            .map_err(ServiceError::Runner)?;

        let info = {
            let mut table = self.table();
            table.next_id += 1;
            let info = JobInfo {
                id: crate::process_unique_id('j', table.next_id),
                state: JobState::Running,
                script_path: job.script_path.as_deref().map(shown),
                cwd: shown(&job.cwd),
                outputs: job.outputs.iter().map(|p| shown(p)).collect(),
                started_ms: now_ms(),
                finished_ms: None,
                exit_code: None,
                message: None,
            };
            // Shut down since the check above: `shutdown` waits for this job
            // too, so stop it at once.
            if table.closing {
                script_job.cancel_handle().cancel(CANCEL_GRACE);
            }
            table.order.push(info.id.clone());
            table.jobs.insert(
                info.id.clone(),
                JobRecord {
                    info: info.clone(),
                    cancel: Some(script_job.cancel_handle()),
                },
            );
            info
        };
        let id = info.id.clone();
        match &info.script_path {
            Some(script) => tracing::info!("job {id} started: {script}"),
            None => tracing::info!("job {id} started: a script of spex in {}", info.cwd),
        }
        self.emit(&id, JobEvent::Started);

        let this = self.clone();
        tokio::spawn(async move {
            let pump = {
                let this = this.clone();
                let id = id.clone();
                tokio::spawn(async move {
                    let mut output = joblog::Output::default();
                    loop {
                        match logs.recv().await {
                            Ok(line) => {
                                let (stream, line) = match line {
                                    LogLine::Progress(line) => {
                                        this.emit(&id, JobEvent::Progress { line });
                                        continue;
                                    }
                                    LogLine::Stdout(l) => (LogStream::Stdout, l),
                                    LogLine::Stderr(l) => (LogStream::Stderr, l),
                                };
                                output.push(&line);
                                let auto_p0 = match stream {
                                    LogStream::Stdout => proc_script::autophase_result(&line),
                                    LogStream::Stderr => None,
                                };
                                let ist = match stream {
                                    LogStream::Stdout => {
                                        spex_runner::nus_script::ist_progress(&line)
                                    }
                                    LogStream::Stderr => None,
                                };
                                this.emit(&id, JobEvent::Log { stream, line });
                                if let Some(p0) = auto_p0 {
                                    this.emit(&id, JobEvent::AutoPhase { p0 });
                                }
                                if let Some((iteration, threshold)) = ist {
                                    this.emit(
                                        &id,
                                        JobEvent::IstProgress {
                                            iteration,
                                            threshold,
                                        },
                                    );
                                }
                            }
                            Err(broadcast::error::RecvError::Lagged(n)) => {
                                let line = format!("[spex: {n} log lines dropped]");
                                output.push(&line);
                                let stream = LogStream::Stderr;
                                this.emit(&id, JobEvent::Log { stream, line });
                            }
                            Err(broadcast::error::RecvError::Closed) => break output,
                        }
                    }
                })
            };
            let result = script_job.finish().await;
            // The runner holds the last log sender; dropping it ends the pump
            // once every line has been forwarded.
            drop(runner);
            let output = pump.await.unwrap_or_default();
            this.complete(&id, result, |info| {
                if let Err(e) = joblog::append(&job.cwd, &job.outputs, info, &output) {
                    tracing::warn!("job {} has no {}: {e}", info.id, joblog::FILE);
                }
            });
        });
        Ok(info)
    }

    /// `write_log` runs before the job counts as ended, so that a client
    /// which hears of the end finds the log, and [`shutdown`](Self::shutdown)
    /// waits for it.
    fn complete(
        &self,
        id: &str,
        result: Result<Vec<spex_runner::FileUpdatedEvent>, RunnerError>,
        write_log: impl FnOnce(&JobInfo),
    ) {
        let (state, exit_code, message, event) = match result {
            Ok(updates) => {
                for u in updates {
                    publish_file_update(
                        &self.shared.spectra,
                        &self.shared.events,
                        &u.path,
                        u.mtime_ms,
                        u.byte_len,
                    );
                }
                (
                    JobState::Finished,
                    Some(0),
                    None,
                    JobEvent::Finished { exit_code: 0 },
                )
            }
            Err(RunnerError::Cancelled) => (JobState::Cancelled, None, None, JobEvent::Cancelled),
            Err(RunnerError::ProcessFailed {
                code: Some(code),
                stderr_tail,
            }) => (
                JobState::Finished,
                Some(code),
                Some(stderr_tail),
                JobEvent::Finished { exit_code: code },
            ),
            Err(e) => {
                let message = e.to_string();
                (
                    JobState::Failed,
                    None,
                    Some(message.clone()),
                    JobEvent::Failed { message },
                )
            }
        };
        let ended = self.get(id).ok().map(|info| JobInfo {
            state,
            exit_code,
            message,
            finished_ms: Some(now_ms()),
            ..info
        });
        if let Some(info) = &ended {
            if state == JobState::Failed || exit_code.is_some_and(|c| c != 0) {
                tracing::warn!("job {id} {}", ending(info));
            } else {
                tracing::info!("job {id} {}", ending(info));
            }
            write_log(info);
        }
        {
            let mut table = self.table();
            if let (Some(rec), Some(info)) = (table.jobs.get_mut(id), ended) {
                *rec = JobRecord { info, cancel: None };
            }
            let finished: Vec<String> = table
                .order
                .iter()
                .filter(|j| table.jobs[*j].info.state != JobState::Running)
                .cloned()
                .collect();
            for old in finished
                .iter()
                .take(finished.len().saturating_sub(KEEP_FINISHED))
            {
                table.jobs.remove(old);
            }
            let JobTable { order, jobs, .. } = &mut *table;
            order.retain(|j| jobs.contains_key(j));
        }
        self.emit(id, event);
        self.shared.ended.notify_waiters();
    }

    /// Cancels every running job, refuses new ones, and waits until the
    /// cancelled ones have removed their staging and temporary files. A host
    /// calls this before it exits: scripts run in process groups of their
    /// own and would otherwise go on without it.
    pub async fn shutdown(&self) {
        let running = |table: &JobTable| {
            table
                .jobs
                .values()
                .filter(|r| r.info.state == JobState::Running)
                .count()
        };
        {
            let mut table = self.table();
            table.closing = true;
            for rec in table.jobs.values() {
                if let Some(cancel) = &rec.cancel {
                    cancel.cancel(CANCEL_GRACE);
                }
            }
        }
        let all_ended = async {
            loop {
                let mut ended = std::pin::pin!(self.shared.ended.notified());
                // Listen before looking, so no job ends unnoticed in between.
                ended.as_mut().enable();
                if running(&self.table()) == 0 {
                    break;
                }
                ended.await;
            }
        };
        if tokio::time::timeout(SHUTDOWN_TIMEOUT, all_ended)
            .await
            .is_err()
        {
            tracing::warn!("{} jobs did not stop in time", running(&self.table()));
        }
    }

    fn emit(&self, id: &str, event: JobEvent) {
        let _ = self.shared.events.send(ServiceEvent::Job(JobUpdate {
            job_id: id.to_owned(),
            event,
        }));
    }

    /// Asks a running job to stop (`SIGTERM`, then `SIGKILL`); a `cancelled`
    /// event follows. Cancelling a job that has ended changes nothing.
    pub fn cancel(&self, id: &str) -> Result<JobInfo, ServiceError> {
        let table = self.table();
        let rec = table
            .jobs
            .get(id)
            .ok_or_else(|| ServiceError::UnknownJob(id.to_owned()))?;
        if let Some(cancel) = &rec.cancel {
            cancel.cancel(CANCEL_GRACE);
        }
        Ok(rec.info.clone())
    }

    /// One job.
    pub fn get(&self, id: &str) -> Result<JobInfo, ServiceError> {
        self.table()
            .jobs
            .get(id)
            .map(|r| r.info.clone())
            .ok_or_else(|| ServiceError::UnknownJob(id.to_owned()))
    }

    /// Running and recent jobs, oldest first.
    pub fn list(&self) -> Vec<JobInfo> {
        let table = self.table();
        table
            .order
            .iter()
            .filter_map(|id| table.jobs.get(id).map(|r| r.info.clone()))
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::SpexService;

    /// A stand-in NMRPipe tree: `nmrPipe` is a copy of `/bin/sh` (a 64-bit
    /// executable), and the init script is empty. Scripts call `/bin/sh` to
    /// copy files, so no NMRPipe is needed.
    #[cfg(unix)]
    struct FakeNmrPipe(PathBuf);

    #[cfg(unix)]
    impl FakeNmrPipe {
        fn new(tag: &str) -> Self {
            let root = std::env::temp_dir().join(format!("spex-jobs-{tag}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&root);
            let bintype = spex_runner::env::DEFAULT_BINTYPE;
            let bin = root.join(format!("nmr/nmrbin.{bintype}"));
            std::fs::create_dir_all(&bin).unwrap();
            std::fs::create_dir_all(root.join("nmr/com")).unwrap();
            std::fs::copy("/bin/sh", bin.join("nmrPipe")).unwrap();
            std::fs::write(root.join(format!("nmr/com/nmrInit.{bintype}.com")), "").unwrap();
            std::fs::create_dir_all(root.join("data")).unwrap();
            Self(root)
        }

        fn service(&self) -> SpexService {
            SpexService::new(Some(NmrPipeConfig::new(self.0.join("nmr"))))
        }

        fn data(&self) -> PathBuf {
            self.0.join("data").canonicalize().unwrap()
        }
    }

    #[cfg(unix)]
    impl Drop for FakeNmrPipe {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn golden(name: &str) -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../fixtures/golden")
            .join(name)
    }

    #[cfg(unix)]
    async fn until_terminal(
        rx: &mut broadcast::Receiver<ServiceEvent>,
        id: &str,
    ) -> Vec<ServiceEvent> {
        let mut seen = Vec::new();
        loop {
            let ev = tokio::time::timeout(Duration::from_secs(20), rx.recv())
                .await
                .expect("job events arrive")
                .expect("channel open");
            let done =
                matches!(&ev, ServiceEvent::Job(u) if u.job_id == id && u.event.is_terminal());
            seen.push(ev);
            if done {
                return seen;
            }
        }
    }

    #[test]
    fn jobs_need_a_configured_nmrpipe() {
        let service = SpexService::new(None);
        let err = service
            .jobs()
            .prepare(ResolvedJob::Script(golden("nmrproc.com")))
            .unwrap_err();
        let want = JOBS_UNSUPPORTED.unwrap_or("NMRPipe not configured");
        assert!(err.to_string().contains(want), "{err}");
        assert!(service.jobs().list().is_empty());
        assert!(matches!(
            service.jobs().cancel("j1"),
            Err(ServiceError::UnknownJob(_))
        ));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_job_streams_logs_swaps_its_output_and_reloads_spectra() {
        let fake = FakeNmrPipe::new("run");
        let service = fake.service();
        let data = fake.data();
        std::fs::copy(golden("2d_real.ft2"), data.join("out.ft2")).unwrap();
        let meta = service.spectra().open(&data.join("out.ft2")).unwrap();
        let mut rx = service.subscribe();

        let text = format!(
            "#!/bin/csh\necho converting\necho 'Auto-Phase xP0: -98.0'\necho '    2. Threshold:  74.079%'\n/bin/sh -c 'cp {} \"$2\"' sh -out out.ft2\n",
            golden("2d_real_be.ft2").display()
        );
        let job = service
            .jobs()
            .prepare(ResolvedJob::Text {
                text,
                cwd: data.clone(),
            })
            .unwrap();
        assert_eq!(job.outputs, vec![data.join("out.ft2")]);
        let info = service.jobs().start(job).unwrap();
        assert_eq!(info.state, JobState::Running);
        let events = until_terminal(&mut rx, &info.id).await;

        let job_events: Vec<&JobEvent> = events
            .iter()
            .filter_map(|e| match e {
                ServiceEvent::Job(u) => Some(&u.event),
                _ => None,
            })
            .collect();
        assert_eq!(job_events.first(), Some(&&JobEvent::Started));
        assert!(job_events.contains(&&JobEvent::Log {
            stream: LogStream::Stdout,
            line: "converting".into()
        }));
        // The auto-phase result follows its log line as its own event.
        let auto = job_events
            .iter()
            .position(|e| **e == JobEvent::AutoPhase { p0: -98.0 })
            .expect("autoPhase event");
        assert_eq!(
            job_events[auto - 1],
            &JobEvent::Log {
                stream: LogStream::Stdout,
                line: "Auto-Phase xP0: -98.0".into()
            }
        );
        // So does an IST iteration.
        let ist = job_events
            .iter()
            .position(|e| {
                **e == JobEvent::IstProgress {
                    iteration: 2,
                    threshold: 74.079,
                }
            })
            .expect("istProgress event");
        assert!(
            matches!(job_events[ist - 1], JobEvent::Log { line, .. } if line.contains("Threshold"))
        );
        assert_eq!(
            job_events.last(),
            Some(&&JobEvent::Finished { exit_code: 0 })
        );
        let updated = events
            .iter()
            .find_map(|e| match e {
                ServiceEvent::FileUpdated(f) => Some(f),
                _ => None,
            })
            .expect("fileUpdated before finished");
        let log = std::fs::read_to_string(data.join(joblog::FILE)).unwrap();
        assert!(
            log.contains("\nconverting\nAuto-Phase xP0: -98.0\n")
                && log.contains("--- finished after"),
            "{log}"
        );
        assert_eq!(updated.spectrum_ids, vec![meta.id.clone()]);
        assert_eq!(
            std::fs::read(data.join("out.ft2")).unwrap(),
            std::fs::read(golden("2d_real_be.ft2")).unwrap()
        );
        let done = service.jobs().get(&info.id).unwrap();
        assert_eq!((done.state, done.exit_code), (JobState::Finished, Some(0)));
        assert_eq!(service.jobs().list().len(), 1);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn failures_and_cancellation_end_the_job() {
        let fake = FakeNmrPipe::new("fail");
        let service = fake.service();
        let data = fake.data();
        let mut rx = service.subscribe();

        let failing = service
            .jobs()
            .prepare(ResolvedJob::Text {
                text: "/bin/sh -c 'echo bad >&2; exit 3' sh -out x.ft2\n".into(),
                cwd: data.clone(),
            })
            .unwrap();
        let info = service.jobs().start(failing).unwrap();
        let events = until_terminal(&mut rx, &info.id).await;
        assert!(matches!(
            events.last(),
            Some(ServiceEvent::Job(JobUpdate {
                event: JobEvent::Finished { exit_code: 3 },
                ..
            }))
        ));
        let done = service.jobs().get(&info.id).unwrap();
        assert_eq!(done.message.as_deref(), Some("bad"));
        assert!(!data.join("x.ft2").exists());

        let slow = service
            .jobs()
            .prepare(ResolvedJob::Text {
                text: "/bin/sh -c 'sleep 30' sh -out y.ft2\n".into(),
                cwd: data.clone(),
            })
            .unwrap();
        let info = service.jobs().start(slow).unwrap();
        tokio::time::sleep(Duration::from_millis(200)).await;
        service.jobs().cancel(&info.id).unwrap();
        let events = until_terminal(&mut rx, &info.id).await;
        assert!(matches!(
            events.last(),
            Some(ServiceEvent::Job(JobUpdate {
                event: JobEvent::Cancelled,
                ..
            }))
        ));
        assert_eq!(
            service.jobs().get(&info.id).unwrap().state,
            JobState::Cancelled
        );

        let forbidden = service.jobs().prepare(ResolvedJob::Text {
            text: "nmrDraw -in a -out b\n".into(),
            cwd: data.clone(),
        });
        assert!(matches!(
            forbidden,
            Err(ServiceError::Runner(RunnerError::ForbiddenTool(_)))
        ));
        let no_out = service.jobs().prepare(ResolvedJob::Text {
            text: "echo hi\n".into(),
            cwd: data.clone(),
        });
        assert!(matches!(no_out, Err(ServiceError::BadRequest(_))));
        // "Auto (NMRPipe)": only the auto-phase block, which writes no file.
        let auto_only = service
            .jobs()
            .prepare(ResolvedJob::Text {
                text: "set xP0 = (`basicAutoPhase.com -in test.fid -apOrd 0`)\n\
                       nmrPrintf \"Auto-Phase xP0: %.1f\\n\" $xP0\n"
                    .into(),
                cwd: data.clone(),
            })
            .unwrap();
        assert!(auto_only.outputs.is_empty());
        let auto_and_more = service.jobs().prepare(ResolvedJob::Text {
            text: "set xP0 = (`basicAutoPhase.com -in test.fid`)\nnmrPipe -in test.fid\n".into(),
            cwd: data,
        });
        assert!(matches!(auto_and_more, Err(ServiceError::BadRequest(_))));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn shutdown_stops_running_jobs_and_leaves_no_files() {
        let fake = FakeNmrPipe::new("shutdown");
        let service = fake.service();
        let data = fake.data();
        std::fs::create_dir(data.join("ft")).unwrap();
        std::fs::write(data.join("ft/notes.txt"), "mine").unwrap();
        let mut rx = service.subscribe();
        let prepare = |text: &str| {
            service.jobs().prepare(ResolvedJob::Text {
                text: text.into(),
                cwd: data.clone(),
            })
        };
        // A grandchild that would leave a mark if it outlived the shutdown.
        let mark = data.join("mark");
        let slow = format!(
            "/bin/sh -c '(sleep 2; touch {}) & sleep 30' sh -out y.ft2\n",
            mark.display()
        );
        let mut ids = Vec::new();
        for text in [&*slow, "/bin/sh -c 'sleep 30' sh -out ft/t%03d.ft3\n"] {
            let job = prepare(text).unwrap();
            ids.push(service.jobs().start(job).unwrap().id);
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert!(std::fs::read_dir(&data).unwrap().count() > 1);

        let t0 = std::time::Instant::now();
        service.jobs().shutdown().await;
        assert!(t0.elapsed() < Duration::from_secs(5));
        for id in &ids {
            assert_eq!(service.jobs().get(id).unwrap().state, JobState::Cancelled);
        }
        until_terminal(&mut rx, &ids[0]).await;
        let mut left: Vec<_> = std::fs::read_dir(&data)
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        left.sort();
        let kept = ["ft", joblog::FILE];
        assert_eq!(left, kept, "no staging, job or script files");
        let log = std::fs::read_to_string(data.join(joblog::FILE)).unwrap();
        assert_eq!(log.matches("--- was cancelled after").count(), 2, "{log}");
        assert!(data.join("ft/notes.txt").exists());

        let late = prepare("/bin/sh -c 'true' sh -out z.ft2\n").unwrap();
        assert!(service.jobs().start(late).is_err());
        // Nothing to stop: returns at once.
        service.jobs().shutdown().await;
        tokio::time::sleep(Duration::from_millis(2300)).await;
        assert!(!mark.exists(), "a grandchild survived the shutdown");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_script_without_a_final_newline_runs_its_last_line() {
        let fake = FakeNmrPipe::new("newline");
        let service = fake.service();
        let data = fake.data();
        let mut rx = service.subscribe();
        let job = service
            .jobs()
            .prepare(ResolvedJob::Text {
                text: "#!/bin/csh\n/bin/sh -c 'echo data > \"$2\"' sh -out a.ft2\n\
                       touch last.txt"
                    .into(),
                cwd: data.clone(),
            })
            .unwrap();
        let info = service.jobs().start(job).unwrap();
        until_terminal(&mut rx, &info.id).await;
        let done = service.jobs().get(&info.id).unwrap();
        assert_eq!(done.exit_code, Some(0), "{:?}", done.message);
        assert!(data.join("last.txt").exists());
    }

    #[test]
    fn template_outputs_name_their_directory() {
        let cwd = Path::new("/data");
        assert_eq!(
            output_target(cwd, "ft/test%03d.ft3"),
            PathBuf::from("/data/ft")
        );
        assert_eq!(output_target(cwd, "a.ft2"), PathBuf::from("/data/a.ft2"));
    }
}
