//! Processing-script routes: `basicFT2/3.com`-form `nmrproc.com` defaults,
//! emit and parse.

use axum::Json;
use axum::extract::State;
use spex_service::processing::{
    self, ParsedProcScript, ProcParams, ProcScriptText, ProcessingDefaults,
    ProcessingDefaultsRequest,
};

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
        (status = 400, description = "Not a 2D or 3D FID, or the FID is outside the script's directory", body = ErrorResponse),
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
