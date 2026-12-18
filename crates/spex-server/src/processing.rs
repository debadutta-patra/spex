//! Processing-script routes: `basicFT`-form `nmrproc.com` defaults, emit
//! and parse, nmrDraw's `procParm.txt` parameter files, and projections.

use axum::Json;
use axum::extract::State;
use spex_service::processing::{
    self, ParsedProcScript, ProcParams, ProcParmLoaded, ProcParmReadRequest, ProcParmWriteRequest,
    ProcParmWritten, ProcScriptText, ProcessingDefaults, ProcessingDefaultsRequest,
};
use spex_service::{ProjectionsRequest, ProjectionsWritten};

use crate::AppState;
use crate::error::{ApiError, ErrorResponse, blocking};

/// basicFT's processing defaults for a FID (file or `%03d` template).
#[utoipa::path(
    post,
    path = "/processing/defaults",
    tag = "processing",
    request_body = ProcessingDefaultsRequest,
    responses(
        (status = 200, description = "Default parameters and script path", body = ProcessingDefaults),
        (status = 400, description = "Not a 1D–4D FID, or the FID is outside the script's directory", body = ErrorResponse),
        (status = 403, description = "Path outside the workspace roots", body = ErrorResponse),
        (status = 404, description = "FID not found", body = ErrorResponse),
        (status = 422, description = "Not an NMRPipe file", body = ErrorResponse),
    )
)]
pub async fn processing_defaults(
    State(state): State<AppState>,
    Json(req): Json<ProcessingDefaultsRequest>,
) -> Result<Json<ProcessingDefaults>, ApiError> {
    let fid = state.resolve_spectrum(&req.fid)?;
    if let Some(script) = &req.script {
        state.sandbox.resolve_new(script)?;
    }
    Ok(Json(
        blocking(move || processing::defaults(&fid, &req)).await?,
    ))
}

/// Render `nmrproc.com` for (edited) parameters.
#[utoipa::path(
    post,
    path = "/processing/emit",
    tag = "processing",
    request_body = ProcParams,
    responses(
        (status = 200, description = "The script", body = ProcScriptText),
        (status = 400, description = "A value is not a number, or the axes do not fit", body = ErrorResponse),
    )
)]
pub async fn emit_proc_script(
    Json(params): Json<ProcParams>,
) -> Result<Json<ProcScriptText>, ApiError> {
    Ok(Json(processing::emit(&params)?))
}

/// Read a script back into parameters; `params` is null when the script is
/// not in basicFT form (edited by hand).
#[utoipa::path(
    post,
    path = "/processing/parse",
    tag = "processing",
    request_body = ProcScriptText,
    responses(
        (status = 200, description = "The parameters, or null", body = ParsedProcScript),
    )
)]
pub async fn parse_proc_script(Json(req): Json<ProcScriptText>) -> Json<ParsedProcScript> {
    Json(processing::parse(&req.text))
}

/// Settings ▸ Read Parameters: an nmrDraw `procParm.txt` as panel values.
#[utoipa::path(
    post,
    path = "/processing/parm/read",
    tag = "processing",
    request_body = ProcParmReadRequest,
    responses(
        (status = 200, description = "The parameters the file gives", body = ProcParmLoaded),
        (status = 400, description = "Not a parameter file, or its values do not fit the FID", body = ErrorResponse),
        (status = 403, description = "Path outside the workspace roots", body = ErrorResponse),
        (status = 404, description = "FID or parameter file not found", body = ErrorResponse),
        (status = 422, description = "The FID is not an NMRPipe file", body = ErrorResponse),
    )
)]
pub async fn read_proc_parm(
    State(state): State<AppState>,
    Json(req): Json<ProcParmReadRequest>,
) -> Result<Json<ProcParmLoaded>, ApiError> {
    let fid = state.resolve_spectrum(&req.fid)?;
    let parm = state.sandbox.resolve(&req.path)?;
    if let Some(script) = &req.script {
        state.sandbox.resolve_new(script)?;
    }
    Ok(Json(
        blocking(move || processing::read_parm(&fid, &parm, &req)).await?,
    ))
}

/// Settings ▸ Save Parameters: write the panel as an nmrDraw `procParm.txt`
/// (atomically; keys spex does not model are kept from the old file).
#[utoipa::path(
    post,
    path = "/processing/parm/write",
    tag = "processing",
    request_body = ProcParmWriteRequest,
    responses(
        (status = 200, description = "The file as written", body = ProcParmWritten),
        (status = 400, description = "A value is not a number, or the FT Script is not a file name", body = ErrorResponse),
        (status = 403, description = "Path outside the workspace roots", body = ErrorResponse),
        (status = 404, description = "FID not found", body = ErrorResponse),
    )
)]
pub async fn write_proc_parm(
    State(state): State<AppState>,
    Json(req): Json<ProcParmWriteRequest>,
) -> Result<Json<ProcParmWritten>, ApiError> {
    let fid = state.resolve_spectrum(&req.fid)?;
    let parm = state.sandbox.resolve_new(&req.path)?;
    Ok(Json(
        blocking(move || processing::write_parm(&fid, &parm, &req)).await?,
    ))
}

/// Write the 2D projections of a 3D/4D spectrum (nmrDraw's `proj3D.tcl
/// -axis -outDir ftproj`): `projXY.dat`, `projXZ.dat`, `projYZ.dat`, and the
/// A pairs for 4D, each staged and renamed.
#[utoipa::path(
    post,
    path = "/processing/projections",
    tag = "processing",
    request_body = ProjectionsRequest,
    responses(
        (status = 200, description = "The files written", body = ProjectionsWritten),
        (status = 400, description = "Not 3D or 4D data", body = ErrorResponse),
        (status = 403, description = "Path outside the workspace roots", body = ErrorResponse),
        (status = 404, description = "Spectrum not found", body = ErrorResponse),
        (status = 422, description = "Not an NMRPipe file", body = ErrorResponse),
    )
)]
pub async fn write_projections(
    State(state): State<AppState>,
    Json(req): Json<ProjectionsRequest>,
) -> Result<Json<ProjectionsWritten>, ApiError> {
    let input = state.resolve_spectrum(&req.input)?;
    let out_dir = state.sandbox.resolve_new(&req.out_dir)?;
    let service = state.service.clone();
    Ok(Json(
        blocking(move || service.write_projections(&input, &out_dir, &req)).await?,
    ))
}
