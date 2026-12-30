//! spex HTTP/WebSocket server (Axum + `utoipa-axum`).
//!
//! The router lives in this library so integration tests, the `spex-server`
//! binary and the `export-openapi` tool all share one definition. Every JSON
//! route is registered through [`OpenApiRouter`], so the OpenAPI document can
//! never miss a route the server actually serves.

use std::path::PathBuf;
use std::sync::Arc;

use axum::extract::{DefaultBodyLimit, State};
use axum::{Json, Router, middleware, routing::get};
use spex_service::watch::SpectrumWatcher;
use spex_service::{Access, HealthResponse, NmrPipeConfig, ServiceEvent, SpexService};
use utoipa::OpenApi;
use utoipa_axum::{router::OpenApiRouter, routes};

pub mod access;
pub mod error;
pub mod files;
pub mod jobs;
pub mod origin;
pub mod processing;
pub mod sandbox;
pub mod spectra;

use access::Token;
use error::ApiError;
use origin::AllowedOrigins;
use sandbox::PathSandbox;

/// Prefix shared by every spex API route.
pub const API_PREFIX: &str = "/api/v1";

/// Largest request body. Peak tables and scripts travel as JSON, and a large
/// one exceeds axum's own 2 MB default.
pub const MAX_BODY_BYTES: usize = 64 * 1024 * 1024;

/// Where the running server serves its own OpenAPI document.
pub const OPENAPI_ROUTE: &str = "/api/v1/openapi.json";

/// Workspace-relative path of the committed OpenAPI document that
/// `@spex/protocol` generates its HTTP types from.
pub const OPENAPI_EXPORT_PATH: &str = "packages/spex-protocol/openapi/spex-server.openapi.json";

#[derive(OpenApi)]
#[openapi(
    info(
        title = "spex API",
        description = "HTTP API of the spex 64-bit NMRPipe GUI. Spectral data endpoints return \
                       raw little-endian f32 bytes (application/octet-stream); everything else is JSON."
    ),
    tags(
        (name = "system", description = "Server status and metadata"),
        (name = "spectra", description = "Open spectra and read their data"),
        (name = "files", description = "GDB tables and .com scripts"),
        (name = "conversion", description = "Spectrometer data conversion (conv.tcl parity)"),
        (name = "processing", description = "basicFT-form processing scripts and nmrDraw parameter files"),
        (name = "jobs", description = "NMRPipe jobs and the event stream")
    ),
    components(schemas(
        ServiceEvent,
        spex_service::PlaneComponent,
        spex_service::NusPattern,
        spex_service::PlaneRequest,
        spex_service::Slice1DRequest
    ))
)]
struct ApiDoc;

/// Report that the server is up, and its version.
#[utoipa::path(
    get,
    path = "/health",
    tag = "system",
    responses((status = 200, description = "Server is up", body = HealthResponse))
)]
async fn health(State(state): State<AppState>) -> Json<HealthResponse> {
    Json(HealthResponse::ok(env!("CARGO_PKG_VERSION"), state.access))
}

/// Server configuration.
#[derive(Debug, Clone, Default)]
pub struct ServerConfig {
    /// Directories clients may open files from. The first one resolves
    /// relative paths.
    pub data_roots: Vec<PathBuf>,
    /// The NMRPipe installation jobs run against; `None` disables jobs.
    pub nmrpipe: Option<NmrPipeConfig>,
    /// Other web origins whose pages may call the API.
    pub allowed_origins: AllowedOrigins,
    /// What every request but the one for the health report must carry.
    pub token: Option<Token>,
    /// What the server's user may do.
    pub access: Access,
}

/// Shared handler state.
#[derive(Clone)]
pub struct AppState {
    pub service: Arc<SpexService>,
    pub sandbox: Arc<PathSandbox>,
    access: Access,
    /// Reloads open spectra that another program changes; `None` when the
    /// system has no watch to give.
    watcher: Option<Arc<SpectrumWatcher>>,
}

impl AppState {
    /// Watches the folders of the spectra that are open now. Blocking.
    pub(crate) fn watch_open_spectra(&self) {
        if let Some(w) = &self.watcher {
            w.sync();
        }
    }

    /// Resolves a spectrum path: a file inside the roots, or a `%03d`
    /// template whose directory is inside them.
    pub fn resolve_spectrum(&self, requested: &str) -> Result<PathBuf, ApiError> {
        let is_template = std::path::Path::new(requested)
            .file_name()
            .is_some_and(|n| n.to_string_lossy().contains('%'));
        Ok(if is_template {
            self.sandbox.resolve_new(requested)?
        } else {
            self.sandbox.resolve(requested)?
        })
    }
}

/// Build the API routes and the OpenAPI document that describes them.
fn api() -> (Router<AppState>, utoipa::openapi::OpenApi) {
    OpenApiRouter::with_openapi(ApiDoc::openapi())
        .nest(
            API_PREFIX,
            OpenApiRouter::new()
                .routes(routes!(health))
                .routes(routes!(spectra::open_spectrum))
                .routes(routes!(spectra::get_spectrum, spectra::close_spectrum))
                .routes(routes!(spectra::get_header))
                .routes(routes!(spectra::get_versions))
                .routes(routes!(spectra::get_plane))
                .routes(routes!(spectra::get_slice1d))
                .routes(routes!(spectra::post_strips))
                .routes(routes!(spectra::post_strips_from_table))
                .routes(routes!(spectra::post_projection))
                .routes(routes!(spectra::post_pick_peaks))
                .routes(routes!(spectra::post_center_peak))
                .routes(routes!(spectra::post_calibrate_spectrum))
                .routes(routes!(files::read_tab, files::write_tab))
                .routes(routes!(files::read_com, files::write_com))
                .routes(routes!(files::patch_ps))
                .routes(routes!(files::list_directory))
                .routes(routes!(files::inspect_conversion))
                .routes(routes!(files::conversion_file_size))
                .routes(routes!(files::emit_fid_com))
                .routes(routes!(files::expand_nus))
                .routes(routes!(files::write_nus_mask))
                .routes(routes!(processing::processing_defaults))
                .routes(routes!(processing::nus_script))
                .routes(routes!(processing::resample_nus))
                .routes(routes!(processing::emit_proc_script))
                .routes(routes!(processing::parse_proc_script))
                .routes(routes!(processing::read_proc_parm))
                .routes(routes!(processing::write_proc_parm))
                .routes(routes!(processing::write_projections))
                .routes(routes!(processing::extract))
                .routes(routes!(processing::proc1d))
                .routes(routes!(processing::script_templates))
                .routes(routes!(processing::macro_header))
                .routes(routes!(processing::quant))
                .routes(routes!(jobs::start_job, jobs::list_jobs))
                .routes(routes!(jobs::cancel_job))
                .routes(routes!(jobs::ws)),
        )
        .split_for_parts()
}

/// The OpenAPI document for every route in [`build_router`].
pub fn openapi() -> utoipa::openapi::OpenApi {
    api().1
}

/// [`openapi`] as pretty-printed JSON with a trailing newline, exactly as
/// committed at [`OPENAPI_EXPORT_PATH`].
pub fn openapi_json() -> String {
    let mut json = openapi()
        .to_pretty_json()
        .expect("OpenAPI document always serializes");
    json.push('\n');
    json
}

/// The complete spex HTTP router, including `GET /api/v1/openapi.json`.
///
/// Fails if a data root cannot be canonicalized (for example, it does not exist).
pub fn build_router(config: ServerConfig) -> std::io::Result<Router> {
    Ok(build(config)?.0)
}

/// [`build_router`], and the service behind it: call its
/// `jobs().shutdown()` before the process exits, or running scripts go on
/// without it.
pub fn build(config: ServerConfig) -> std::io::Result<(Router, Arc<SpexService>)> {
    // A server that runs no jobs needs no NMRPipe.
    let nmrpipe = config.nmrpipe.filter(|_| config.access == Access::Full);
    let service = Arc::new(SpexService::new(nmrpipe));
    let watcher = SpectrumWatcher::new(Arc::clone(&service))
        .map(Arc::new)
        .inspect_err(|e| tracing::warn!("changes other programs make will not show: {e}"))
        .ok();
    let state = AppState {
        service: Arc::clone(&service),
        sandbox: Arc::new(PathSandbox::new(config.data_roots)?),
        access: config.access,
        watcher,
    };
    let (router, spec) = api();
    let router = router
        .route(OPENAPI_ROUTE, get(move || async move { Json(spec) }))
        .with_state(state)
        .layer(DefaultBodyLimit::max(MAX_BODY_BYTES))
        .layer(middleware::from_fn_with_state(
            Arc::new(access::Policy {
                token: config.token,
                access: config.access,
            }),
            access::guard,
        ))
        // Answers preflights, which never carry the token.
        .layer(config.allowed_origins.cors_layer())
        // Outermost, so refused pages never reach a route or get CORS headers.
        .layer(middleware::from_fn_with_state(
            Arc::new(config.allowed_origins),
            origin::guard,
        ));
    Ok((router, service))
}
