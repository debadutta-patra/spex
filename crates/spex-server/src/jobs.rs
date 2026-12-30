//! Job routes and the `/ws` event stream.

use axum::Json;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path, State};
use axum::response::Response;
use futures_util::{SinkExt, StreamExt};
use spex_service::{JobInfo, JobRequest, ResolvedJob, ServiceEvent};
use tokio::sync::broadcast;

use crate::AppState;
use crate::error::{ApiError, ErrorResponse, blocking};

/// `info` with its paths shown relative to their workspace roots.
fn for_display(state: &AppState, mut info: JobInfo) -> JobInfo {
    let show = |p: &str| state.sandbox.display_path(std::path::Path::new(p));
    info.script_path = info.script_path.as_deref().map(show);
    info.cwd = show(&info.cwd);
    info.outputs = info.outputs.iter().map(|p| show(p)).collect();
    info
}

/// Run a `.com` script: `{scriptPath}` runs a file in its own directory,
/// `{text, cwd}` runs script text in `cwd`. Every `-out` target must lie
/// inside the workspace roots. Progress arrives on `/ws`.
#[utoipa::path(
    post,
    path = "/jobs",
    tag = "jobs",
    request_body = JobRequest,
    responses(
        (status = 200, description = "Job started", body = JobInfo),
        (status = 400, description = "Script has no -out target", body = ErrorResponse),
        (status = 403, description = "A path is outside the workspace roots", body = ErrorResponse),
        (status = 404, description = "Script or working directory not found", body = ErrorResponse),
        (status = 422, description = "Script runs a forbidden program", body = ErrorResponse),
        (status = 503, description = "NMRPipe not configured", body = ErrorResponse),
    )
)]
pub async fn start_job(
    State(state): State<AppState>,
    Json(req): Json<JobRequest>,
) -> Result<Json<JobInfo>, ApiError> {
    state.service.jobs().toolchain()?;
    let resolved = match req {
        JobRequest::Script { script_path } => {
            ResolvedJob::Script(state.sandbox.resolve(&script_path)?)
        }
        JobRequest::Text { text, cwd } => ResolvedJob::Text {
            text,
            cwd: state.sandbox.resolve(&cwd)?,
        },
    };
    let service = state.service.clone();
    let prepared = blocking(move || service.jobs().prepare(resolved)).await?;
    for out in &prepared.outputs {
        state.sandbox.check_output(out)?;
    }
    let info = state.service.jobs().start(prepared)?;
    Ok(Json(for_display(&state, info)))
}

/// Cancel a running job (`SIGTERM`, then `SIGKILL`).
#[utoipa::path(
    delete,
    path = "/jobs/{id}",
    tag = "jobs",
    params(("id" = String, Path, description = "Job id")),
    responses(
        (status = 200, description = "The job; a cancelled event follows if it was running", body = JobInfo),
        (status = 404, description = "Unknown id", body = ErrorResponse),
    )
)]
pub async fn cancel_job(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<JobInfo>, ApiError> {
    let info = state.service.jobs().cancel(&id)?;
    Ok(Json(for_display(&state, info)))
}

/// Running and recent jobs, oldest first.
#[utoipa::path(
    get,
    path = "/jobs",
    tag = "jobs",
    responses((status = 200, description = "Jobs", body = Vec<JobInfo>))
)]
pub async fn list_jobs(State(state): State<AppState>) -> Json<Vec<JobInfo>> {
    Json(
        state
            .service
            .jobs()
            .list()
            .into_iter()
            .map(|j| for_display(&state, j))
            .collect(),
    )
}

/// WebSocket of JSON [`ServiceEvent`] text messages:
/// `{"type":"job","jobId",...,"event":{"kind":...}}` and
/// `{"type":"fileUpdated","path","mtimeMs","byteLen","spectrumIds"}`.
/// Nothing is replayed on connect; clients refetch after reconnecting.
#[utoipa::path(
    get,
    path = "/ws",
    tag = "jobs",
    responses(
        (status = 101, description = "WebSocket upgrade; each text message is a ServiceEvent", body = ServiceEvent),
    )
)]
pub async fn ws(State(state): State<AppState>, upgrade: WebSocketUpgrade) -> Response {
    let rx = state.service.subscribe();
    upgrade.on_upgrade(move |socket| pump_events(state, socket, rx))
}

/// `event` with its path shown relative to its workspace root.
pub(crate) fn event_for_display(state: &AppState, event: ServiceEvent) -> ServiceEvent {
    match event {
        ServiceEvent::FileUpdated(mut f) => {
            f.path = state.sandbox.display_path(std::path::Path::new(&f.path));
            ServiceEvent::FileUpdated(f)
        }
        other => other,
    }
}

async fn pump_events(
    state: AppState,
    socket: WebSocket,
    mut rx: broadcast::Receiver<ServiceEvent>,
) {
    let (mut sink, mut stream) = socket.split();
    loop {
        tokio::select! {
            ev = rx.recv() => match ev {
                Ok(ev) => {
                    let json = serde_json::to_string(&event_for_display(&state, ev))
                        .expect("events serialize");
                    if sink.send(Message::Text(json.into())).await.is_err() {
                        break;
                    }
                }
                Err(broadcast::error::RecvError::Lagged(n)) => {
                    tracing::warn!("websocket client lagged; {n} events dropped");
                }
                Err(broadcast::error::RecvError::Closed) => break,
            },
            msg = stream.next() => match msg {
                Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                Some(Ok(_)) => {}
            },
        }
    }
}
