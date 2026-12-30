//! Transport-neutral spex backend logic.
//!
//! `spex-server` (HTTP) and `spex-desktop` (Tauri IPC) are thin adapters over
//! this crate: it owns the spectrum registry, jobs, file operations and the
//! API types both of them return, so the two backends cannot drift apart.
//! It never depends on `axum` or `tauri`; the `openapi` and `specta`
//! features only add schema derives for each adapter's code generator.
//!
//! Paths given to this crate are already resolved: adapters apply their own
//! rules (the server's `PathSandbox`, the desktop's data root) first.

pub mod access;
pub mod config;
pub mod conversion;
pub mod events;
pub mod extract;
pub mod files;
pub mod joblog;
pub mod jobs;
pub mod nus;
pub mod paths;
pub mod peaks;
pub mod processing;
pub mod projections;
pub mod quant;
pub mod spectra;
pub mod strips;
pub mod templates;
pub mod versions;
pub mod watch;

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use spex_core::CoreError;
use tokio::sync::broadcast;

pub use access::Access;
pub use config::{NmrPipeConfig, NmrPipeSettings, NmrPipeSetup};
pub use conversion::{
    ConversionSpec, ExpandNusRequest, ExpandedNus, FidComText, InspectConversionRequest, NusMask,
};
pub use events::{FileUpdated, JobEvent, JobUpdate, LogStream, ServiceEvent};
pub use extract::{ExtractRequest, ExtractWritten, Proc1dRequest, Proc1dScript};
pub use files::{
    ComScriptDoc, DiffLine, DirectoryEntry, DirectoryListing, GdbCell, GdbTableDoc, PatchPsRequest,
    PatchPsResponse, PsStage, WriteComRequest,
};
pub use jobs::{JobInfo, JobRequest, JobService, JobState, PreparedJob, ResolvedJob};
pub use nus::{NusPattern, ResampleNusRequest, ResampledNus};
pub use peaks::{
    AxisShift, CalibrateSpectrumRequest, CalibrateSpectrumResponse, CenterPeakRequest,
    CenteredPeak, PeakExclusionBox, PickPeaksRequest,
};
pub use processing::{
    ParsedProcScript, ProcParams, ProcParmLoaded, ProcParmReadRequest, ProcParmWriteRequest,
    ProcParmWritten, ProcScriptText, ProcessingDefaults, ProcessingDefaultsRequest,
};
pub use projections::{
    ProjectionFile, ProjectionKind, ProjectionsRequest, ProjectionsWritten, SpectrumProjectionKind,
    SpectrumProjectionMode, SpectrumProjectionRequest,
};
pub use quant::{FramePoint, QuantPlan, QuantRequest, SeriesMethod};
pub use spectra::{
    AxisDomain, AxisMetadata, DataRange, HeaderPhase, HeaderText, PlaneComponent, PlaneData,
    PlaneRegion, PlaneRequest, Slice1DRequest, SpectrumMetadata, SpectrumService, StripRequest,
};
pub use strips::StripsFromTableRequest;
pub use templates::{
    MacroHeaderRequest, ScriptHelp, ScriptTemplate, ScriptTemplateMenu, ScriptTemplates,
};
pub use versions::SpectrumVersion;

/// Capacity of the event broadcast channel. A client that falls further
/// behind misses events and should refetch.
pub const EVENT_CHANNEL_CAPACITY: usize = 1024;

/// Request to open a spectrum.
#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct OpenSpectrumRequest {
    /// File path (or `%03d` template), relative to the backend's data root
    /// or absolute inside it.
    pub path: String,
}

/// Liveness report, identical from both backends.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct HealthResponse {
    /// Always `"ok"` when the backend is answering.
    pub status: String,
    /// Backend crate version.
    pub version: String,
    /// Why this computer runs no NMRPipe jobs at all (Windows); null where
    /// it does, whether or not NMRPipe is configured.
    #[cfg_attr(feature = "openapi", schema(required = true))]
    pub jobs_unsupported: Option<String>,
    /// What the users of this backend may do.
    pub access: Access,
}

impl HealthResponse {
    /// `ok` with the given crate version (pass `env!("CARGO_PKG_VERSION")`).
    pub fn ok(version: &str, access: Access) -> Self {
        Self {
            status: "ok".to_owned(),
            version: version.to_owned(),
            jobs_unsupported: spex_runner::JOBS_UNSUPPORTED.map(str::to_owned),
            access,
        }
    }
}

/// Errors every adapter maps to its own transport.
#[derive(Debug, thiserror::Error)]
pub enum ServiceError {
    /// No open spectrum has this id.
    #[error("unknown spectrum id: {0}")]
    UnknownSpectrum(String),
    /// No job has this id.
    #[error("unknown job id: {0}")]
    UnknownJob(String),
    /// A file or directory does not exist.
    #[error("not found: {0}")]
    NotFound(String),
    /// The request does not fit the data (axes, ranges, table cells ...).
    #[error("bad request: {0}")]
    BadRequest(String),
    /// Jobs need an NMRPipe installation (decision D1).
    #[error("NMRPipe not configured: {0}")]
    NmrPipeNotConfigured(String),
    /// This operating system runs no jobs, whatever is configured.
    #[error("{0}")]
    JobsUnsupported(&'static str),
    /// Reading or decoding a file failed.
    #[error(transparent)]
    Core(#[from] CoreError),
    /// Starting a script failed.
    #[error(transparent)]
    Runner(spex_runner::RunnerError),
    /// The directory is not a convertible spectrometer dataset.
    #[error(transparent)]
    Conversion(#[from] spex_conv::ConvError),
    /// Writing a file failed.
    #[error("I/O error: {0}")]
    Io(String),
}

/// An id no other backend process hands out: a client that outlives a server
/// restart must get "unknown id" for its old ids, not somebody else's
/// spectrum or job.
pub(crate) fn process_unique_id(kind: char, n: u64) -> String {
    static STARTED: std::sync::LazyLock<u128> = std::sync::LazyLock::new(|| {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_millis())
    });
    format!("{kind}{:x}-{n}", *STARTED)
}

/// Everything one backend process serves: spectra, jobs and file updates.
pub struct SpexService {
    spectra: Arc<SpectrumService>,
    jobs: JobService,
    events: broadcast::Sender<ServiceEvent>,
    projections_cache: Mutex<HashMap<String, PlaneData>>,
}

impl SpexService {
    /// A service; `nmrpipe` enables jobs (see [`NmrPipeConfig`]).
    pub fn new(nmrpipe: Option<NmrPipeConfig>) -> Self {
        let spectra = Arc::new(SpectrumService::new());
        let events = broadcast::channel(EVENT_CHANNEL_CAPACITY).0;
        let jobs = JobService::new(nmrpipe, Arc::clone(&spectra), events.clone());
        Self {
            spectra,
            jobs,
            events,
            projections_cache: Mutex::new(HashMap::new()),
        }
    }

    pub fn spectra(&self) -> &SpectrumService {
        &self.spectra
    }

    pub fn jobs(&self) -> &JobService {
        &self.jobs
    }

    /// Job and file-update events, from now on.
    pub fn subscribe(&self) -> broadcast::Receiver<ServiceEvent> {
        self.events.subscribe()
    }

    /// Reloads every open spectrum whose files changed outside spex (e.g. a
    /// user running `nmrPipe` in a terminal) and broadcasts one
    /// [`FileUpdated`] per reloaded spectrum. Blocking.
    pub fn refresh_changed(&self) -> Vec<FileUpdated> {
        self.spectra
            .refresh_all()
            .into_iter()
            .map(|r| {
                let (mtime_ms, byte_len) = file_stamp(&r.path);
                let update = FileUpdated {
                    path: paths::shown(&r.path),
                    mtime_ms,
                    byte_len,
                    spectrum_ids: vec![r.id],
                };
                let _ = self.events.send(ServiceEvent::FileUpdated(update.clone()));
                update
            })
            .collect()
    }

    /// Reloads the spectra at or under `path` after an outside change and
    /// broadcasts a [`FileUpdated`] if any were reloaded. Blocking.
    pub fn file_changed(&self, path: &Path) -> Option<FileUpdated> {
        let ids: Vec<String> = self
            .spectra
            .refresh_path(path)
            .into_iter()
            .map(|r| r.id)
            .collect();
        if ids.is_empty() {
            return None;
        }
        let (mtime_ms, byte_len) = file_stamp(path);
        let update = FileUpdated {
            path: paths::shown(path),
            mtime_ms,
            byte_len,
            spectrum_ids: ids,
        };
        let _ = self.events.send(ServiceEvent::FileUpdated(update.clone()));
        Some(update)
    }

    /// Reloads the spectra under `path` after spex itself replaced it and
    /// always broadcasts a [`FileUpdated`]. Blocking.
    pub fn file_replaced(&self, path: &Path, mtime_ms: u64, byte_len: u64) -> FileUpdated {
        jobs::publish_file_update(&self.spectra, &self.events, path, mtime_ms, byte_len)
    }
}

/// mtime (ms) and length of a file; for a `%03d` template, of its directory.
pub(crate) fn file_stamp(path: &Path) -> (u64, u64) {
    let probe = if path
        .file_name()
        .is_some_and(|n| n.to_string_lossy().contains('%'))
    {
        path.parent().unwrap_or(path)
    } else {
        path
    };
    std::fs::metadata(probe).map_or((0, 0), |m| {
        let mtime = m
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map_or(0, |d| d.as_millis() as u64);
        (mtime, m.len())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn events_serialize_with_a_type_tag() {
        let job = ServiceEvent::Job(JobUpdate {
            job_id: "j1".into(),
            event: JobEvent::Finished { exit_code: 0 },
        });
        let json = serde_json::to_value(&job).unwrap();
        assert_eq!(
            json,
            serde_json::json!({"type": "job", "jobId": "j1", "event": {"kind": "finished", "exitCode": 0}})
        );
        let file = ServiceEvent::FileUpdated(FileUpdated {
            path: "a.ft2".into(),
            mtime_ms: 5,
            byte_len: 7,
            spectrum_ids: vec!["s1".into()],
        });
        let json = serde_json::to_value(&file).unwrap();
        assert_eq!(
            json,
            serde_json::json!({"type": "fileUpdated", "path": "a.ft2", "mtimeMs": 5, "byteLen": 7, "spectrumIds": ["s1"]})
        );
        let log = serde_json::to_value(JobEvent::Log {
            stream: LogStream::Stderr,
            line: "x".into(),
        })
        .unwrap();
        assert_eq!(
            log,
            serde_json::json!({"kind": "log", "stream": "stderr", "line": "x"})
        );
        assert_eq!(
            serde_json::to_value(JobEvent::AutoPhase { p0: -98.0 }).unwrap(),
            serde_json::json!({"kind": "autoPhase", "p0": -98.0})
        );
    }

    #[test]
    fn requests_deserialize_from_camel_case_json() {
        let r: JobRequest = serde_json::from_str(r#"{"scriptPath":"a.com"}"#).unwrap();
        assert_eq!(
            r,
            JobRequest::Script {
                script_path: "a.com".into()
            }
        );
        let r: JobRequest = serde_json::from_str(r#"{"text":"x","cwd":"."}"#).unwrap();
        assert!(matches!(r, JobRequest::Text { .. }));
        let p: PlaneRequest =
            serde_json::from_str(r#"{"xAxis":0,"yAxis":2,"fixedIndices":[0,3,0,0],"component":"magnitude","region":{"x":[0,4],"y":[1,2]}}"#)
                .unwrap();
        assert_eq!(p.component, PlaneComponent::Magnitude);
        assert_eq!(p.region.unwrap().y, [1, 2]);
        let s: Vec<StripRequest> = serde_json::from_str(
            r#"[{"id":"a","xAxis":0,"yAxis":1,"xRange":[0,2],"yRange":[0,1]}]"#,
        )
        .unwrap();
        assert_eq!(s[0].fixed_indices, [0; 4]);
        let cells: Vec<GdbCell> = serde_json::from_str(r#"[1, 2.5, "G12", null]"#).unwrap();
        assert_eq!(
            cells,
            vec![
                GdbCell::Int(1),
                GdbCell::Float(2.5),
                GdbCell::Text("G12".into()),
                GdbCell::Null
            ]
        );
    }

    /// Writes `from`'s bytes to `to`, as another program would, dated later
    /// than every file written before. A copied file can have its source's
    /// date (`fs::copy` on Windows), and two files written within one tick of
    /// the system's file clock (up to 4 ms on Linux) have the same: then a
    /// replacement of the same length looks unchanged.
    pub(crate) fn rewrite(from: &std::path::Path, to: &std::path::Path) {
        std::fs::write(to, std::fs::read(from).unwrap()).unwrap();
        let later = std::time::SystemTime::now() + std::time::Duration::from_secs(10);
        let file = std::fs::File::options().write(true).open(to).unwrap();
        file.set_modified(later).unwrap();
    }

    #[test]
    fn outside_changes_reload_and_broadcast() {
        let dir = std::env::temp_dir().join(format!("spex-svc-ext-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let golden =
            std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/golden");
        let path = dir.join("a.ft2");
        std::fs::copy(golden.join("2d_real.ft2"), &path).unwrap();
        let service = SpexService::new(None);
        let meta = service.spectra().open(&path).unwrap();
        let mut rx = service.subscribe();
        assert!(service.refresh_changed().is_empty());
        assert!(service.file_changed(&path).is_none());
        rewrite(&golden.join("2d_real_be.ft2"), &dir.join("b"));
        std::fs::rename(dir.join("b"), &path).unwrap();
        let updates = service.refresh_changed();
        assert_eq!(updates.len(), 1);
        assert_eq!(updates[0].spectrum_ids, vec![meta.id]);
        assert!(matches!(rx.try_recv(), Ok(ServiceEvent::FileUpdated(_))));
        std::fs::remove_dir_all(dir).unwrap();
    }
}
