//! Spectrum open/metadata (JSON) and plane (binary) routes.

use axum::Json;
use axum::extract::{Path, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde::Serialize;
use spex_core::CoreError;
use spex_core::wire::{HEADER_DIM_X, HEADER_DIM_Y, HEADER_NOISE_MAD, encode_f32_le};
use spex_service::{OpenSpectrumRequest, ServiceError, SpectrumMetadata};
use utoipa::ToSchema;

use crate::AppState;
use crate::sandbox::SandboxError;

/// Response header naming the sample type of a binary body.
pub const HEADER_DTYPE: &str = "X-Dtype";

/// JSON error body.
#[derive(Debug, Serialize, ToSchema)]
pub struct ErrorResponse {
    pub error: String,
}

/// An error with an HTTP status, rendered as [`ErrorResponse`].
#[derive(Debug)]
pub struct ApiError {
    status: StatusCode,
    message: String,
}

impl ApiError {
    fn new(status: StatusCode, message: impl Into<String>) -> Self {
        Self {
            status,
            message: message.into(),
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (
            self.status,
            Json(ErrorResponse {
                error: self.message,
            }),
        )
            .into_response()
    }
}

impl From<CoreError> for ApiError {
    fn from(e: CoreError) -> Self {
        let status = match e {
            CoreError::Io(_) => StatusCode::INTERNAL_SERVER_ERROR,
            _ => StatusCode::UNPROCESSABLE_ENTITY,
        };
        Self::new(status, e.to_string())
    }
}

impl From<ServiceError> for ApiError {
    fn from(e: ServiceError) -> Self {
        match e {
            ServiceError::UnknownSpectrum(_) => Self::new(StatusCode::NOT_FOUND, e.to_string()),
            ServiceError::Core(core) => core.into(),
        }
    }
}

impl From<SandboxError> for ApiError {
    fn from(e: SandboxError) -> Self {
        match e {
            SandboxError::NotFound(p) => {
                Self::new(StatusCode::NOT_FOUND, format!("no such file: {p}"))
            }
            SandboxError::Forbidden(p) => Self::new(
                StatusCode::FORBIDDEN,
                format!("{p} is outside the server's workspace roots"),
            ),
        }
    }
}

fn join_error(e: tokio::task::JoinError) -> ApiError {
    ApiError::new(
        StatusCode::INTERNAL_SERVER_ERROR,
        format!("worker failed: {e}"),
    )
}

/// `meta` with its path shown relative to the workspace root that holds it.
fn for_display(state: &AppState, mut meta: SpectrumMetadata) -> SpectrumMetadata {
    meta.path = state.sandbox.display_path(std::path::Path::new(&meta.path));
    meta
}

/// Open an NMRPipe file inside the server's workspace roots.
#[utoipa::path(
    post,
    path = "/spectra/open",
    tag = "spectra",
    request_body = OpenSpectrumRequest,
    responses(
        (status = 200, description = "Spectrum opened", body = SpectrumMetadata),
        (status = 403, description = "Path outside the workspace roots", body = ErrorResponse),
        (status = 404, description = "File not found", body = ErrorResponse),
        (status = 422, description = "Not a readable NMRPipe file", body = ErrorResponse),
    )
)]
pub async fn open_spectrum(
    State(state): State<AppState>,
    Json(req): Json<OpenSpectrumRequest>,
) -> Result<Json<SpectrumMetadata>, ApiError> {
    let path = state.sandbox.resolve(&req.path)?;
    let service = state.service.clone();
    let meta = tokio::task::spawn_blocking(move || service.open(&path))
        .await
        .map_err(join_error)??;
    Ok(Json(for_display(&state, meta)))
}

/// Metadata of an open spectrum.
#[utoipa::path(
    get,
    path = "/spectra/{id}",
    tag = "spectra",
    params(("id" = String, Path, description = "Spectrum id from `POST /spectra/open`")),
    responses(
        (status = 200, description = "Spectrum metadata", body = SpectrumMetadata),
        (status = 404, description = "Unknown id", body = ErrorResponse),
    )
)]
pub async fn get_spectrum(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<SpectrumMetadata>, ApiError> {
    let meta = state.service.metadata(&id)?;
    Ok(Json(for_display(&state, meta)))
}

/// The 2D plane of a real 2D spectrum as raw little-endian `f32` bytes,
/// row-major (Y-outer, X-inner).
#[utoipa::path(
    get,
    path = "/spectra/{id}/plane",
    tag = "spectra",
    params(("id" = String, Path, description = "Spectrum id from `POST /spectra/open`")),
    responses(
        (status = 200, description = "Plane values", content_type = "application/octet-stream",
         body = inline(String), headers(
            ("X-Dim-X" = u32, description = "Points per row"),
            ("X-Dim-Y" = u32, description = "Number of rows"),
            ("X-Noise-Mad" = f32, description = "Scaled MAD noise estimate"),
            ("X-Dtype" = String, description = "Always `float32-le`"),
        )),
        (status = 404, description = "Unknown id", body = ErrorResponse),
        (status = 422, description = "Not a real 2D spectrum", body = ErrorResponse),
    )
)]
pub async fn get_plane(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let service = state.service.clone();
    let plane = tokio::task::spawn_blocking(move || service.plane(&id))
        .await
        .map_err(join_error)??;

    let mut response = encode_f32_le(&plane.data).into_response();
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/octet-stream"),
    );
    headers.insert(HEADER_DIM_X, HeaderValue::from(plane.width));
    headers.insert(HEADER_DIM_Y, HeaderValue::from(plane.height));
    headers.insert(
        HEADER_NOISE_MAD,
        HeaderValue::from_str(&plane.noise_mad.to_string()).expect("a float formats as ASCII"),
    );
    headers.insert(HEADER_DTYPE, HeaderValue::from_static("float32-le"));
    Ok(response)
}
