//! Spectrum open/metadata (JSON) and plane (binary) routes.

use std::sync::Arc;

use axum::Json;
use axum::extract::{Path, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use spex_core::wire::{HEADER_DIM_X, HEADER_DIM_Y, HEADER_NOISE_MAD, encode_f32_le};
use spex_core::{AxisCalibration, CoreError, storage::Spectrum};
use utoipa::ToSchema;

use crate::AppState;
use crate::sandbox::SandboxError;

/// Response header naming the sample type of a binary body.
pub const HEADER_DTYPE: &str = "X-Dtype";

/// Request body of `POST /api/v1/spectra/open`.
#[derive(Debug, Deserialize, ToSchema)]
pub struct OpenSpectrumRequest {
    /// File path, relative to the server's first workspace root or absolute
    /// inside one of its roots.
    pub path: String,
}

/// Calibration of one physical axis (`NMRPIPE_FORMAT_SPEC.md` §3).
#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct AxisMetadata {
    /// Nucleus label, e.g. `HN`.
    pub label: String,
    /// Points along the axis.
    pub size: u32,
    /// Sweep width (Hz).
    pub sw_hz: f64,
    /// Frequency of the last point (Hz).
    pub orig_hz: f64,
    /// Observe frequency (MHz).
    pub obs_mhz: f64,
}

/// An open spectrum.
#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct SpectrumMetadata {
    /// Session-scoped id used by the other spectrum routes.
    pub id: String,
    /// Path as the client should display it.
    pub path: String,
    /// Number of dimensions.
    pub dims: u32,
    /// Physical axes in storage order: X first, then Y.
    pub axes: Vec<AxisMetadata>,
}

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

fn axis_metadata(a: AxisCalibration) -> AxisMetadata {
    AxisMetadata {
        label: a.label,
        size: a.size as u32,
        sw_hz: a.sw_hz,
        orig_hz: a.orig_hz,
        obs_mhz: a.obs_mhz,
    }
}

fn metadata(state: &AppState, id: String, s: &Spectrum) -> Result<SpectrumMetadata, CoreError> {
    let dims = s.header().dim_count();
    let mut axes = vec![axis_metadata(s.x_axis()?)];
    if dims >= 2 {
        axes.push(axis_metadata(s.y_axis()?));
    }
    Ok(SpectrumMetadata {
        id,
        path: state.sandbox.display_path(s.path()),
        dims: dims as u32,
        axes,
    })
}

fn lookup(state: &AppState, id: &str) -> Result<Arc<Spectrum>, ApiError> {
    state
        .registry
        .get(id)
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, format!("unknown spectrum id: {id}")))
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
    let st = state.clone();
    let meta = tokio::task::spawn_blocking(move || {
        let (id, spectrum) = st.registry.open(&path)?;
        metadata(&st, id, &spectrum)
    })
    .await
    .map_err(join_error)??;
    Ok(Json(meta))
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
    let spectrum = lookup(&state, &id)?;
    Ok(Json(metadata(&state, id, &spectrum)?))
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
    let spectrum = lookup(&state, &id)?;
    let (plane, noise) = tokio::task::spawn_blocking(move || {
        let plane = spectrum.read_plane_2d()?;
        let noise = spex_core::dsp::noise_mad(&plane.data);
        Ok::<_, CoreError>((plane, noise))
    })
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
        HeaderValue::from_str(&noise.to_string()).expect("a float formats as ASCII"),
    );
    headers.insert(HEADER_DTYPE, HeaderValue::from_static("float32-le"));
    Ok(response)
}
