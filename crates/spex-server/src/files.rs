//! File routes: GDB `.tab` tables, `.com` scripts and conversion.

use axum::Json;
use axum::extract::{Query, State};
use serde::Deserialize;
use spex_service::WriteComRequest;
use spex_service::conversion::{
    self, ConversionSpec, ExpandNusRequest, ExpandedNus, FidComText, FileSize, FileSizeRequest,
    InspectConversionRequest, NusMask,
};
use spex_service::files::{
    self, ComScriptDoc, DirectoryEntry, DirectoryListing, GdbTableDoc, PatchPsRequest,
    PatchPsResponse,
};
use utoipa::IntoParams;

use crate::AppState;
use crate::error::{ApiError, ErrorResponse, blocking};
use crate::sandbox::SandboxError;

/// A file path, relative to the first workspace root or absolute inside one.
#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct PathQuery {
    pub path: String,
}

/// Read a GDB `.tab` table.
#[utoipa::path(
    get,
    path = "/files/tab",
    tag = "files",
    params(PathQuery),
    responses(
        (status = 200, description = "The table", body = GdbTableDoc),
        (status = 403, description = "Path outside the workspace roots", body = ErrorResponse),
        (status = 404, description = "File not found", body = ErrorResponse),
        (status = 422, description = "Not a GDB table", body = ErrorResponse),
    )
)]
pub async fn read_tab(
    State(state): State<AppState>,
    Query(q): Query<PathQuery>,
) -> Result<Json<GdbTableDoc>, ApiError> {
    let path = state.sandbox.resolve(&q.path)?;
    Ok(Json(blocking(move || files::read_tab(&path)).await?))
}

/// Write a GDB `.tab` table (staged, then renamed). Unchanged rows of an
/// existing table keep their exact text.
#[utoipa::path(
    put,
    path = "/files/tab",
    tag = "files",
    params(PathQuery),
    request_body = GdbTableDoc,
    responses(
        (status = 200, description = "The table as written", body = GdbTableDoc),
        (status = 400, description = "A cell does not fit its column", body = ErrorResponse),
        (status = 403, description = "Path outside the workspace roots", body = ErrorResponse),
    )
)]
pub async fn write_tab(
    State(state): State<AppState>,
    Query(q): Query<PathQuery>,
    Json(doc): Json<GdbTableDoc>,
) -> Result<Json<GdbTableDoc>, ApiError> {
    let path = state.sandbox.resolve_new(&q.path)?;
    Ok(Json(blocking(move || files::write_tab(&path, &doc)).await?))
}

/// Read a `.com` script and its `PS` stages.
#[utoipa::path(
    get,
    path = "/files/com",
    tag = "files",
    params(PathQuery),
    responses(
        (status = 200, description = "The script", body = ComScriptDoc),
        (status = 403, description = "Path outside the workspace roots", body = ErrorResponse),
        (status = 404, description = "File not found", body = ErrorResponse),
    )
)]
pub async fn read_com(
    State(state): State<AppState>,
    Query(q): Query<PathQuery>,
) -> Result<Json<ComScriptDoc>, ApiError> {
    let path = state.sandbox.resolve(&q.path)?;
    Ok(Json(blocking(move || files::read_com(&path)).await?))
}

/// Write a `.com` script (staged, then renamed).
#[utoipa::path(
    put,
    path = "/files/com",
    tag = "files",
    params(PathQuery),
    request_body = WriteComRequest,
    responses(
        (status = 200, description = "The script as written", body = ComScriptDoc),
        (status = 403, description = "Path outside the workspace roots", body = ErrorResponse),
    )
)]
pub async fn write_com(
    State(state): State<AppState>,
    Query(q): Query<PathQuery>,
    Json(req): Json<WriteComRequest>,
) -> Result<Json<ComScriptDoc>, ApiError> {
    let path = state.sandbox.resolve_new(&q.path)?;
    Ok(Json(
        blocking(move || files::write_com(&path, &req.text)).await?,
    ))
}

/// Set `PS -p0/-p1` on every stage acting on `dim`, in the file or in the
/// given `text`; with `write`, also save the result.
#[utoipa::path(
    post,
    path = "/files/com/patch-ps",
    tag = "files",
    request_body = PatchPsRequest,
    responses(
        (status = 200, description = "Patched text and line diff", body = PatchPsResponse),
        (status = 400, description = "No PS stage acts on dim", body = ErrorResponse),
        (status = 403, description = "Path outside the workspace roots", body = ErrorResponse),
        (status = 404, description = "File not found", body = ErrorResponse),
    )
)]
pub async fn patch_ps(
    State(state): State<AppState>,
    Json(req): Json<PatchPsRequest>,
) -> Result<Json<PatchPsResponse>, ApiError> {
    let path = if req.text.is_some() {
        state.sandbox.resolve_new(&req.path)?
    } else {
        state.sandbox.resolve(&req.path)?
    };
    Ok(Json(blocking(move || files::patch_ps(&path, &req)).await?))
}

/// Parse a Bruker, Varian or JEOL Delta dataset into an editable spec.
#[utoipa::path(
    post,
    path = "/conversion/inspect",
    tag = "conversion",
    request_body = InspectConversionRequest,
    responses(
        (status = 200, description = "Conversion parameters", body = ConversionSpec),
        (status = 403, description = "Path outside the workspace roots", body = ErrorResponse),
        (status = 404, description = "Directory or parameter file not found", body = ErrorResponse),
        (status = 422, description = "Not a convertible dataset", body = ErrorResponse),
    )
)]
pub async fn inspect_conversion(
    State(state): State<AppState>,
    Json(req): Json<InspectConversionRequest>,
) -> Result<Json<ConversionSpec>, ApiError> {
    let dir = state.sandbox.resolve(&req.dir)?;
    Ok(Json(
        blocking(move || conversion::inspect_with(&dir, &req.options)).await?,
    ))
}

/// The size of a file the conversion names, or `null` when there is none.
#[utoipa::path(
    post,
    path = "/conversion/file-size",
    tag = "conversion",
    request_body = FileSizeRequest,
    responses(
        (status = 200, description = "The size, if the file exists", body = FileSize),
        (status = 403, description = "Path outside the workspace roots", body = ErrorResponse),
    )
)]
pub async fn conversion_file_size(
    State(state): State<AppState>,
    Json(req): Json<FileSizeRequest>,
) -> Result<Json<FileSize>, ApiError> {
    let path = std::path::Path::new(&req.dir).join(&req.file);
    match state.sandbox.resolve(&path.to_string_lossy()) {
        Ok(path) => Ok(Json(blocking(move || conversion::file_size(&path)).await?)),
        Err(SandboxError::NotFound(_)) => Ok(Json(FileSize { bytes: None })),
        Err(e) => Err(e.into()),
    }
}

/// Expand a Bruker NUS `ser` into `ser_full` before its `fid.com` runs.
#[utoipa::path(
    post,
    path = "/conversion/expand-nus",
    tag = "conversion",
    request_body = ExpandNusRequest,
    responses(
        (status = 200, description = "The expanded file", body = ExpandedNus),
        (status = 403, description = "Path outside the workspace roots", body = ErrorResponse),
        (status = 404, description = "ser not found", body = ErrorResponse),
        (status = 422, description = "Not expandable NUS data", body = ErrorResponse),
    )
)]
pub async fn expand_nus(
    State(state): State<AppState>,
    Json(req): Json<ExpandNusRequest>,
) -> Result<Json<ExpandedNus>, ApiError> {
    let dir = state.sandbox.resolve(&req.dir)?;
    Ok(Json(
        blocking(move || conversion::expand_nus(&dir, &req.spec)).await?,
    ))
}

/// Write the sampling mask of converted NUS data after its `fid.com` ran.
#[utoipa::path(
    post,
    path = "/conversion/nus-mask",
    tag = "conversion",
    request_body = ExpandNusRequest,
    responses(
        (status = 200, description = "The mask written", body = NusMask),
        (status = 400, description = "The spec has no NUS schedule", body = ErrorResponse),
        (status = 403, description = "Path outside the workspace roots", body = ErrorResponse),
        (status = 404, description = "Converted FID not found", body = ErrorResponse),
        (status = 422, description = "The schedule does not fit the FID", body = ErrorResponse),
    )
)]
pub async fn write_nus_mask(
    State(state): State<AppState>,
    Json(req): Json<ExpandNusRequest>,
) -> Result<Json<NusMask>, ApiError> {
    let dir = state.sandbox.resolve(&req.dir)?;
    Ok(Json(
        blocking(move || conversion::write_nus_mask(&dir, &req.spec)).await?,
    ))
}

/// Render `fid.com` for an (edited) spec.
#[utoipa::path(
    post,
    path = "/conversion/emit",
    tag = "conversion",
    request_body = ConversionSpec,
    responses(
        (status = 200, description = "The script", body = FidComText),
        (status = 400, description = "Inconsistent spec", body = ErrorResponse),
    )
)]
pub async fn emit_fid_com(Json(spec): Json<ConversionSpec>) -> Result<Json<FidComText>, ApiError> {
    Ok(Json(conversion::emit(&spec)?))
}

/// A directory, relative to the first workspace root or absolute inside one
/// (empty: the first root).
#[derive(Debug, Deserialize, IntoParams)]
#[into_params(parameter_in = Query)]
pub struct DirQuery {
    #[serde(default)]
    pub path: String,
}

/// List a directory inside the workspace roots: the web's file chooser
/// (Settings' "…" buttons). Directories first, hidden entries left out.
#[utoipa::path(
    get,
    path = "/files/list",
    tag = "files",
    params(DirQuery),
    responses(
        (status = 200, description = "The directory's entries", body = DirectoryListing),
        (status = 403, description = "Path outside the workspace roots", body = ErrorResponse),
        (status = 404, description = "Directory not found", body = ErrorResponse),
    )
)]
pub async fn list_directory(
    State(state): State<AppState>,
    Query(q): Query<DirQuery>,
) -> Result<Json<DirectoryListing>, ApiError> {
    let sandbox = state.sandbox.clone();
    let dir = sandbox.resolve(q.path.trim())?;
    let names = {
        let dir = dir.clone();
        blocking(move || files::list_directory(&dir)).await?
    };
    // The parent is listed only while it stays inside the root holding `dir`.
    let parent = dir
        .parent()
        .filter(|p| sandbox.roots().iter().any(|r| p.starts_with(r)))
        .map(|p| sandbox.display_path(p));
    let entries = names
        .into_iter()
        .map(|(name, dir_flag)| DirectoryEntry {
            path: sandbox.display_path(&dir.join(&name)),
            name,
            dir: dir_flag,
        })
        .collect();
    Ok(Json(DirectoryListing {
        path: sandbox.display_path(&dir),
        parent,
        entries,
    }))
}
