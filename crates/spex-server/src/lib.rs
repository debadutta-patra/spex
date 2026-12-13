//! spex HTTP/WebSocket server (Axum + `utoipa-axum`).
//!
//! The router lives in this library so integration tests, the `spex-server`
//! binary and the `export-openapi` tool all share one definition. Every JSON
//! route is registered through [`OpenApiRouter`], so the OpenAPI document can
//! never miss a route the server actually serves.

use std::path::PathBuf;
use std::sync::Arc;

use axum::{Json, Router, routing::get};
use serde::Serialize;
use spex_core::storage::SpectrumRegistry;
use tower_http::cors::CorsLayer;
use utoipa::{OpenApi, ToSchema};
use utoipa_axum::{router::OpenApiRouter, routes};

pub mod sandbox;
pub mod spectra;

use sandbox::PathSandbox;

/// Prefix shared by every spex API route.
pub const API_PREFIX: &str = "/api/v1";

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
        (name = "spectra", description = "Open spectra and read their data")
    )
)]
struct ApiDoc;

/// Liveness check returned by `GET /api/v1/health`.
#[derive(Debug, Serialize, ToSchema)]
pub struct HealthResponse {
    /// Always `"ok"` when the server is answering.
    pub status: String,
    /// `spex-server` crate version.
    pub version: String,
}

/// Report that the server is up, and its version.
#[utoipa::path(
    get,
    path = "/health",
    tag = "system",
    responses((status = 200, description = "Server is up", body = HealthResponse))
)]
async fn health() -> Json<HealthResponse> {
    Json(HealthResponse {
        status: "ok".to_owned(),
        version: env!("CARGO_PKG_VERSION").to_owned(),
    })
}

/// Server configuration.
#[derive(Debug, Clone)]
pub struct ServerConfig {
    /// Directories clients may open files from. The first one resolves
    /// relative paths.
    pub data_roots: Vec<PathBuf>,
}

/// Shared handler state.
#[derive(Clone)]
pub struct AppState {
    pub registry: Arc<SpectrumRegistry>,
    pub sandbox: Arc<PathSandbox>,
}

/// Build the API routes and the OpenAPI document that describes them.
fn api() -> (Router<AppState>, utoipa::openapi::OpenApi) {
    OpenApiRouter::with_openapi(ApiDoc::openapi())
        .nest(
            API_PREFIX,
            OpenApiRouter::new()
                .routes(routes!(health))
                .routes(routes!(spectra::open_spectrum))
                .routes(routes!(spectra::get_spectrum))
                .routes(routes!(spectra::get_plane)),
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
    let state = AppState {
        registry: Arc::new(SpectrumRegistry::new()),
        sandbox: Arc::new(PathSandbox::new(config.data_roots)?),
    };
    let (router, spec) = api();
    Ok(router
        .route(OPENAPI_ROUTE, get(move || async move { Json(spec) }))
        .with_state(state)
        .layer(CorsLayer::permissive()))
}
