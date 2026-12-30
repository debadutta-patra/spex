//! Spectrum routes: open/metadata/close (JSON) and plane, slice and strips
//! (binary, `SYSTEM_ARCHITECTURE.md` §3).

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use spex_core::wire::{
    HEADER_DIM_X, HEADER_DIM_Y, HEADER_FLAGS, HEADER_NOISE_MAD, StripFrameHeader, encode_f32_le,
    encode_strip_batch,
};
use spex_service::{
    CalibrateSpectrumRequest, CalibrateSpectrumResponse, CenterPeakRequest, CenteredPeak,
    GdbTableDoc, HeaderText, OpenSpectrumRequest, PickPeaksRequest, PlaneComponent, PlaneData,
    PlaneRegion, PlaneRequest, Slice1DRequest, SpectrumMetadata, SpectrumProjectionRequest,
    SpectrumVersion, StripRequest, StripsFromTableRequest,
};
use utoipa::IntoParams;

use crate::AppState;
use crate::error::blocking;
pub use crate::error::{ApiError, ErrorResponse};

/// Response header naming the sample type of a binary body.
pub const HEADER_DTYPE: &str = "X-Dtype";
/// Response header naming the projection mode (`max|min|sum|skyline`, P2-04).
pub const HEADER_PROJECTION: &str = "X-Projection";

/// `meta` with its path shown relative to the workspace root that holds it.
pub(crate) fn for_display(state: &AppState, mut meta: SpectrumMetadata) -> SpectrumMetadata {
    meta.path = state.sandbox.display_path(std::path::Path::new(&meta.path));
    meta
}

/// Open an NMRPipe file (or a `%03d` 3D/4D template) inside the server's
/// workspace roots. Opening an open file returns its id.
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
    let path = state.resolve_spectrum(&req.path)?;
    let opening = state.clone();
    let meta = blocking(move || {
        let meta = opening.service.spectra().open(&path)?;
        opening.watch_open_spectra();
        Ok(meta)
    })
    .await?;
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
    let service = state.service.clone();
    let meta = blocking(move || service.spectra().metadata(&id)).await?;
    Ok(Json(for_display(&state, meta)))
}

/// The other processed versions of a cube's experiment (`ft`, `lp`, `smile`, ...), which strips compare.
#[utoipa::path(
    get,
    path = "/spectra/{id}/versions",
    tag = "spectra",
    params(("id" = String, Path, description = "Spectrum id")),
    responses(
        (status = 200, description = "The versions found beside it", body = [SpectrumVersion]),
        (status = 404, description = "Unknown id", body = ErrorResponse),
    )
)]
pub async fn get_versions(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Vec<SpectrumVersion>>, ApiError> {
    let service = state.service.clone();
    let sandbox = state.sandbox.clone();
    let found = blocking(move || service.spectrum_versions(&id)).await?;
    // The folder above may lie outside the roots, or a link lead out of them.
    let inside = found.into_iter().filter_map(|(name, path)| {
        let dir = std::fs::canonicalize(path.parent()?).ok()?;
        let path = sandbox
            .roots()
            .iter()
            .any(|r| dir.starts_with(r))
            .then(|| sandbox.display_path(&path))?;
        Some(SpectrumVersion { name, path })
    });
    Ok(Json(inside.collect()))
}

/// The header as NMRPipe's `showhdr` prints it (nmrDraw's Parameters, `q`).
#[utoipa::path(
    get,
    path = "/spectra/{id}/header",
    tag = "spectra",
    params(("id" = String, Path, description = "Spectrum id from `POST /spectra/open`")),
    responses(
        (status = 200, description = "The header summary", body = HeaderText),
        (status = 404, description = "Unknown id", body = ErrorResponse),
    )
)]
pub async fn get_header(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<HeaderText>, ApiError> {
    let service = state.service.clone();
    Ok(Json(
        blocking(move || service.spectra().header_text(&id)).await?,
    ))
}

/// Close an open spectrum.
#[utoipa::path(
    delete,
    path = "/spectra/{id}",
    tag = "spectra",
    params(("id" = String, Path, description = "Spectrum id")),
    responses(
        (status = 204, description = "Closed"),
        (status = 404, description = "Unknown id", body = ErrorResponse),
    )
)]
pub async fn close_spectrum(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    blocking(move || {
        state.service.spectra().close(&id)?;
        state.watch_open_spectra();
        Ok(())
    })
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Query of `GET /spectra/{id}/plane`. Axes are physical (0 = X .. 3 = A);
/// `x`, `y`, `z`, `a` fix the point on every axis that is not shown. The
/// region needs all of `x0`, `x1`, `y0`, `y1`.
#[derive(Debug, Default, Deserialize, IntoParams)]
#[serde(rename_all = "camelCase")]
#[into_params(parameter_in = Query)]
pub struct PlaneQuery {
    /// Horizontal axis (default 0).
    pub x_axis: Option<u32>,
    /// Vertical axis (default 1).
    pub y_axis: Option<u32>,
    pub x: Option<u32>,
    pub y: Option<u32>,
    pub z: Option<u32>,
    pub a: Option<u32>,
    /// `real` (default), `imag` or `magnitude`.
    pub component: Option<PlaneComponent>,
    pub x0: Option<u32>,
    pub x1: Option<u32>,
    pub y0: Option<u32>,
    pub y1: Option<u32>,
}

impl PlaneQuery {
    fn to_request(&self) -> Result<PlaneRequest, ApiError> {
        let region = match (self.x0, self.x1, self.y0, self.y1) {
            (None, None, None, None) => None,
            (Some(x0), Some(x1), Some(y0), Some(y1)) => Some(PlaneRegion {
                x: [x0, x1],
                y: [y0, y1],
            }),
            _ => {
                return Err(ApiError::new(
                    StatusCode::BAD_REQUEST,
                    "a region needs all of x0, x1, y0 and y1",
                ));
            }
        };
        Ok(PlaneRequest {
            x_axis: self.x_axis.unwrap_or(0),
            y_axis: self.y_axis.unwrap_or(1),
            fixed_indices: [self.x, self.y, self.z, self.a].map(|v| v.unwrap_or(0)),
            component: self.component.unwrap_or_default(),
            region,
        })
    }
}

/// A binary frame body with its §3.1 HTTP headers.
fn binary_frame(frame: PlaneData) -> Response {
    let mut response = encode_f32_le(&frame.data).into_response();
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/octet-stream"),
    );
    headers.insert(HEADER_DIM_X, HeaderValue::from(frame.width));
    headers.insert(HEADER_DIM_Y, HeaderValue::from(frame.height));
    headers.insert(
        HEADER_NOISE_MAD,
        HeaderValue::from_str(&frame.noise_mad.to_string()).expect("a float formats as ASCII"),
    );
    headers.insert(HEADER_FLAGS, HeaderValue::from(frame.flags));
    headers.insert(HEADER_DTYPE, HeaderValue::from_static("float32-le"));
    response
}

/// One 2D plane as raw little-endian `f32` bytes, row-major (Y-outer,
/// X-inner). Without a query: the real XY plane at the first Z/A point.
#[utoipa::path(
    get,
    path = "/spectra/{id}/plane",
    tag = "spectra",
    params(("id" = String, Path, description = "Spectrum id from `POST /spectra/open`"), PlaneQuery),
    responses(
        (status = 200, description = "Plane values", content_type = "application/octet-stream",
         body = inline(String), headers(
            ("X-Dim-X" = u32, description = "Points per row"),
            ("X-Dim-Y" = u32, description = "Number of rows"),
            ("X-Noise-Mad" = f32, description = "Scaled MAD noise estimate"),
            ("X-Frame-Flags" = u32, description = "Always 0 for planes"),
            ("X-Dtype" = String, description = "Always `float32-le`"),
        )),
        (status = 400, description = "Axes, indices or region outside the data", body = ErrorResponse),
        (status = 404, description = "Unknown id", body = ErrorResponse),
    )
)]
pub async fn get_plane(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Query(query): Query<PlaneQuery>,
) -> Result<Response, ApiError> {
    let req = query.to_request()?;
    let service = state.service.clone();
    let plane = blocking(move || service.spectra().plane(&id, &req)).await?;
    Ok(binary_frame(plane))
}

/// Query of `GET /spectra/{id}/slice1d`.
#[derive(Debug, Default, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct SliceQuery {
    /// Physical axis the vector runs along.
    pub axis: u32,
    pub x: Option<u32>,
    pub y: Option<u32>,
    pub z: Option<u32>,
    pub a: Option<u32>,
    /// Also return the imaginary part, interleaved, when the axis is complex.
    pub complex: Option<bool>,
}

/// One 1D vector as raw little-endian `f32` bytes (`X-Dim-Y` = 1). A
/// complex vector sets `X-Frame-Flags` bit 0 and interleaves real and
/// imaginary values (`2 * X-Dim-X` values).
#[utoipa::path(
    get,
    path = "/spectra/{id}/slice1d",
    tag = "spectra",
    params(("id" = String, Path, description = "Spectrum id"), SliceQuery),
    responses(
        (status = 200, description = "Slice values", content_type = "application/octet-stream",
         body = inline(String), headers(
            ("X-Dim-X" = u32, description = "Points"),
            ("X-Dim-Y" = u32, description = "Always 1"),
            ("X-Noise-Mad" = f32, description = "Scaled MAD noise estimate of the real part"),
            ("X-Frame-Flags" = u32, description = "Bit 0: complex interleaved"),
            ("X-Dtype" = String, description = "Always `float32-le`"),
        )),
        (status = 400, description = "Axis or indices outside the data", body = ErrorResponse),
        (status = 404, description = "Unknown id", body = ErrorResponse),
    )
)]
pub async fn get_slice1d(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Query(query): Query<SliceQuery>,
) -> Result<Response, ApiError> {
    let req = Slice1DRequest {
        axis: query.axis,
        coords: [query.x, query.y, query.z, query.a].map(|v| v.unwrap_or(0)),
        complex: query.complex.unwrap_or(false),
    };
    let service = state.service.clone();
    let slice = blocking(move || service.spectra().slice1d(&id, &req)).await?;
    Ok(binary_frame(slice))
}

/// Several cropped real strips as one §3.2 batch frame: `u32` count, then
/// per strip `u32 width, u32 height, f32 noise_mad, u32 reserved` and its
/// little-endian `f32` values. Strips come back in request order.
#[utoipa::path(
    post,
    path = "/spectra/{id}/strips",
    tag = "spectra",
    params(("id" = String, Path, description = "Spectrum id")),
    request_body = Vec<StripRequest>,
    responses(
        (status = 200, description = "Strip batch", content_type = "application/octet-stream",
         body = inline(String)),
        (status = 400, description = "A strip lies outside the data", body = ErrorResponse),
        (status = 404, description = "Unknown id", body = ErrorResponse),
    )
)]
pub async fn post_strips(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(reqs): Json<Vec<StripRequest>>,
) -> Result<Response, ApiError> {
    let service = state.service.clone();
    let strips = blocking(move || service.spectra().strips(&id, &reqs)).await?;
    let mut response = strip_batch(&strips).into_response();
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/octet-stream"),
    );
    Ok(response)
}

/// Extracts strips indexed by a root `.tab` table (`P2-03`), returning a §3.2
/// packed binary batch.
#[utoipa::path(
    post,
    path = "/spectra/{id}/strips/from-table",
    tag = "spectra",
    params(("id" = String, Path, description = "Spectrum id")),
    request_body = StripsFromTableRequest,
    responses(
        (status = 200, description = "Strip batch", content_type = "application/octet-stream",
         body = inline(String)),
        (status = 400, description = "Invalid axes, width, or row index", body = ErrorResponse),
        (status = 403, description = "Table path outside workspace roots", body = ErrorResponse),
        (status = 404, description = "Unknown spectrum id or missing table", body = ErrorResponse),
    )
)]
pub async fn post_strips_from_table(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<StripsFromTableRequest>,
) -> Result<Response, ApiError> {
    let tab_path = state.sandbox.resolve(&req.tab_path)?;
    let service = state.service.clone();
    let strips = blocking(move || service.strips_from_table(&id, &tab_path, &req)).await?;
    let mut response = strip_batch(&strips).into_response();
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/octet-stream"),
    );
    Ok(response)
}

/// Encodes strips as a §3.2 batch.
pub fn strip_batch(strips: &[PlaneData]) -> Vec<u8> {
    encode_strip_batch(strips.iter().map(|s| {
        (
            StripFrameHeader {
                width: s.width as u32,
                height: s.height as u32,
                noise_mad: s.noise_mad,
            },
            s.data.as_slice(),
        )
    }))
    .expect("the service sizes every strip to its header")
}

/// Binary 1D or 2D projection of an open spectrum (`P2-04`), with
/// `X-Projection: max|min|sum|skyline` and standard §3.1 plane headers.
#[utoipa::path(
    post,
    path = "/spectra/{id}/projection",
    tag = "spectra",
    params(("id" = String, Path, description = "Spectrum id")),
    request_body = SpectrumProjectionRequest,
    responses(
        (status = 200, description = "Binary projection frame", content_type = "application/octet-stream",
         body = inline(String)),
        (status = 400, description = "Invalid projection request", body = ErrorResponse),
        (status = 404, description = "Unknown id", body = ErrorResponse),
    )
)]
pub async fn post_projection(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<SpectrumProjectionRequest>,
) -> Result<Response, ApiError> {
    let mode_str = req.mode.as_str();
    let service = state.service.clone();
    let frame = blocking(move || service.spectrum_projection(&id, &req)).await?;
    let mut response = binary_frame(frame);
    response
        .headers_mut()
        .insert(HEADER_PROJECTION, HeaderValue::from_static(mode_str));
    Ok(response)
}

/// Automated 1D–4D peak picker (`P2-01`), returning a canonical GDB `.tab` table.
#[utoipa::path(
    post,
    path = "/spectra/{id}/peaks/pick",
    tag = "spectra",
    params(("id" = String, Path, description = "Spectrum id")),
    request_body = PickPeaksRequest,
    responses(
        (status = 200, description = "Picked peak table", body = GdbTableDoc),
        (status = 400, description = "Invalid region or options", body = ErrorResponse),
        (status = 404, description = "Unknown id", body = ErrorResponse),
    )
)]
pub async fn post_pick_peaks(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<PickPeaksRequest>,
) -> Result<Json<GdbTableDoc>, ApiError> {
    let service = state.service.clone();
    let tab = blocking(move || service.pick_peaks(&id, &req)).await?;
    Ok(Json(tab))
}

/// Parabolically centers one interactive peak click or drag release (`P2-01`).
#[utoipa::path(
    post,
    path = "/spectra/{id}/peaks/center",
    tag = "spectra",
    params(("id" = String, Path, description = "Spectrum id")),
    request_body = CenterPeakRequest,
    responses(
        (status = 200, description = "Centered peak", body = CenteredPeak),
        (status = 400, description = "Invalid coordinates", body = ErrorResponse),
        (status = 404, description = "Unknown id", body = ErrorResponse),
    )
)]
pub async fn post_center_peak(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<CenterPeakRequest>,
) -> Result<Json<CenteredPeak>, ApiError> {
    let service = state.service.clone();
    let centered = blocking(move || service.center_peak(&id, &req)).await?;
    Ok(Json(centered))
}

/// Shifts `FDORIG` for chemical shift calibration via atomic staged writes (`P2-01`).
#[utoipa::path(
    post,
    path = "/spectra/{id}/calibrate",
    tag = "spectra",
    params(("id" = String, Path, description = "Spectrum id")),
    request_body = CalibrateSpectrumRequest,
    responses(
        (status = 200, description = "Calibrated spectrum metadata and sethdr command", body = CalibrateSpectrumResponse),
        (status = 400, description = "Invalid shift or axis", body = ErrorResponse),
        (status = 404, description = "Unknown id", body = ErrorResponse),
    )
)]
pub async fn post_calibrate_spectrum(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(req): Json<CalibrateSpectrumRequest>,
) -> Result<Json<CalibrateSpectrumResponse>, ApiError> {
    let service = state.service.clone();
    let meta = blocking({
        let service = service.clone();
        let id = id.clone();
        move || service.spectra().metadata(&id)
    })
    .await?;
    let display = state.sandbox.display_path(std::path::Path::new(&meta.path));
    let mut resp = blocking(move || service.calibrate_spectrum(&id, &req, &display)).await?;
    resp.metadata = for_display(&state, resp.metadata);
    Ok(Json(resp))
}
