//! Events both backends push to clients: job progress and file updates.

use serde::Serialize;

/// Which stream a log line came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "lowercase")]
pub enum LogStream {
    Stdout,
    Stderr,
}

/// One step in a job's life. `started` comes first; exactly one of
/// `finished`, `failed` or `cancelled` comes last.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum JobEvent {
    Started,
    Log {
        stream: LogStream,
        line: String,
    },
    /// A count that a program writes over itself, such as `FT  16 of 128
    /// 15N`: the newest one of a stage, not a line of the log. A stage's last
    /// count comes as a `log`.
    Progress {
        line: String,
    },
    /// `basicAutoPhase.com` chose the X-axis P0 of an `-xP0 Auto` script
    /// (its `Auto-Phase xP0: %.1f` line, which also comes as a `log`).
    AutoPhase {
        /// Degrees, as printed (one decimal).
        p0: f64,
    },
    /// An IST reconstruction iteration (`ist2D/3D.com`'s ` %4d. Threshold:
    /// %7.3f%%` line, which also comes as a `log`).
    IstProgress {
        /// From 1.
        iteration: u32,
        /// Percent of the first iteration's threshold.
        threshold: f64,
    },
    /// The script ran to completion. Outputs are committed only when
    /// `exitCode` is 0.
    Finished {
        #[serde(rename = "exitCode")]
        exit_code: i32,
    },
    /// spex could not run or commit the script, or it was killed.
    Failed {
        message: String,
    },
    Cancelled,
}

impl JobEvent {
    /// True for the last event of a job.
    pub fn is_terminal(&self) -> bool {
        matches!(
            self,
            JobEvent::Finished { .. } | JobEvent::Failed { .. } | JobEvent::Cancelled
        )
    }
}

/// A [`JobEvent`] of one job.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct JobUpdate {
    pub job_id: String,
    pub event: JobEvent,
}

/// A file was replaced (by a job's atomic swap, or an external edit). Open
/// spectra under `path` were reloaded under the same ids; clients refetch
/// their metadata and data.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct FileUpdated {
    /// The replaced file, or directory for a `%03d` series. Adapters may
    /// rewrite it for display.
    pub path: String,
    pub mtime_ms: u64,
    pub byte_len: u64,
    /// Open spectra that now read the new data.
    pub spectrum_ids: Vec<String>,
}

/// Everything pushed to clients (the `/ws` JSON messages).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ServiceEvent {
    Job(JobUpdate),
    FileUpdated(FileUpdated),
}
