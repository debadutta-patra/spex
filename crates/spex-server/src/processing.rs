//! Processing-script routes: `basicFT`-form `nmrproc.com` defaults, emit
//! and parse, nmrDraw's `procParm.txt` parameter files, projections,
//! extracted slices and planes, and Auto-Process 1D.

use axum::Json;
use axum::extract::State;
use spex_service::processing::{
    self, NusScriptPlan, NusScriptRequest, ParsedProcScript, ProcParams, ProcParmLoaded,
    ProcParmReadRequest, ProcParmWriteRequest, ProcParmWritten, ProcScriptText, ProcessingDefaults,
    ProcessingDefaultsRequest,
};
use spex_service::{
    ExtractRequest, ExtractWritten, MacroHeaderRequest, Proc1dRequest, Proc1dScript,
    ProjectionsRequest, ProjectionsWritten, QuantPlan, QuantRequest, ScriptTemplates, templates,
};
use spex_service::{ResampleNusRequest, ResampledNus, nus};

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

/// NUS mode's Update: `nmr_nus.com` for the panel (its axis settings as
/// nmrDraw passes them), and the parameters' NUS-style extrapolation flags.
#[utoipa::path(
    post,
    path = "/processing/nus/script",
    tag = "processing",
    request_body = NusScriptRequest,
    responses(
        (status = 200, description = "The NUS script", body = NusScriptPlan),
        (status = 400, description = "A value does not fit the method or the FID", body = ErrorResponse),
        (status = 403, description = "Path outside the workspace roots", body = ErrorResponse),
        (status = 404, description = "FID not found", body = ErrorResponse),
        (status = 422, description = "The FID is not an NMRPipe file", body = ErrorResponse),
    )
)]
pub async fn nus_script(
    State(state): State<AppState>,
    Json(req): Json<NusScriptRequest>,
) -> Result<Json<NusScriptPlan>, ApiError> {
    let fid = state.resolve_spectrum(&req.fid)?;
    if let Some(script) = &req.script {
        state.sandbox.resolve_new(script)?;
    }
    let service = state.service.clone();
    Ok(Json(
        blocking(move || processing::nus_script(&fid, &req, |s| service.jobs().recon_available(s)))
            .await?,
    ))
}

/// NUS Resampling mode: write the schedule (from a pattern, or every
/// increment when there is none), then the resampled FID and its mask
/// (`resampleNMR.com`, natively).
#[utoipa::path(
    post,
    path = "/processing/nus/resample",
    tag = "processing",
    request_body = ResampleNusRequest,
    responses(
        (status = 200, description = "The files written", body = ResampledNus),
        (status = 400, description = "A path or pattern does not fit, or the schedule does not fit the FID", body = ErrorResponse),
        (status = 403, description = "Path outside the workspace roots", body = ErrorResponse),
        (status = 404, description = "FID not found", body = ErrorResponse),
        (status = 422, description = "The FID is not uniform NMRPipe data", body = ErrorResponse),
    )
)]
pub async fn resample_nus(
    State(state): State<AppState>,
    Json(req): Json<ResampleNusRequest>,
) -> Result<Json<ResampledNus>, ApiError> {
    let dir = state.sandbox.resolve(&req.dir)?;
    Ok(Json(blocking(move || nus::resample(&dir, &req)).await?))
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

/// Write the vector or plane through a point as an NMRPipe file: nmrDraw's
/// Extract 2D (`ext.dat` in the working folder) and Write. Staged and
/// renamed; open spectra under the path are reloaded.
#[utoipa::path(
    post,
    path = "/processing/extract",
    tag = "processing",
    request_body = ExtractRequest,
    responses(
        (status = 200, description = "The file written", body = ExtractWritten),
        (status = 400, description = "The axes or point do not fit the data", body = ErrorResponse),
        (status = 403, description = "Path outside the workspace roots", body = ErrorResponse),
        (status = 404, description = "Spectrum not found", body = ErrorResponse),
        (status = 422, description = "Not an NMRPipe file", body = ErrorResponse),
    )
)]
pub async fn extract(
    State(state): State<AppState>,
    Json(req): Json<ExtractRequest>,
) -> Result<Json<ExtractWritten>, ApiError> {
    let input = state.resolve_spectrum(&req.input)?;
    let output = state.sandbox.resolve_new(&req.output)?;
    let service = state.service.clone();
    Ok(Json(
        blocking(move || service.extract(&input, &output, &req)).await?,
    ))
}

/// nmrDraw's Auto-Process 1D: write the slice to `proc1D.dat` beside the
/// data and return the job that pipes it through `proc1d.com` (the
/// folder's, else NMRPipe's) into `proc1D.ft1`. Run it with `POST /jobs`.
#[utoipa::path(
    post,
    path = "/processing/proc1d",
    tag = "processing",
    request_body = Proc1dRequest,
    responses(
        (status = 200, description = "The job to run", body = Proc1dScript),
        (status = 400, description = "The axis or point do not fit the data", body = ErrorResponse),
        (status = 403, description = "Path outside the workspace roots", body = ErrorResponse),
        (status = 404, description = "Spectrum or proc1d.com not found", body = ErrorResponse),
        (status = 422, description = "Not an NMRPipe file, or the macro runs a forbidden program or has no pipeline to bind", body = ErrorResponse),
        (status = 503, description = "NMRPipe is not configured and the folder has no proc1d.com", body = ErrorResponse),
    )
)]
pub async fn proc1d(
    State(state): State<AppState>,
    Json(req): Json<Proc1dRequest>,
) -> Result<Json<Proc1dScript>, ApiError> {
    let input = state.resolve_spectrum(&req.input)?;
    let service = state.service.clone();
    Ok(Json(
        blocking(move || service.proc1d_script(&input, &req)).await?,
    ))
}

/// The script editor's menus and help: the templates of nmrDraw's Macro Edit,
/// read from the NMRPipe installation.
#[utoipa::path(
    get,
    path = "/processing/templates",
    tag = "processing",
    responses(
        (status = 200, description = "The menus and help texts", body = ScriptTemplates),
        (status = 404, description = "This NMRPipe has no templates", body = ErrorResponse),
        (status = 503, description = "NMRPipe is not configured", body = ErrorResponse),
    )
)]
pub async fn script_templates(
    State(state): State<AppState>,
) -> Result<Json<ScriptTemplates>, ApiError> {
    let service = state.service.clone();
    Ok(Json(blocking(move || service.script_templates()).await?))
}

/// nmrDraw's Macro Header: script text that sets the phases and the file
/// names as variables.
#[utoipa::path(
    post,
    path = "/processing/macro-header",
    tag = "processing",
    request_body = MacroHeaderRequest,
    responses(
        (status = 200, description = "The header", body = ProcScriptText),
        (status = 400, description = "A value is not a number, or a name cannot stand in a script", body = ErrorResponse),
    )
)]
pub async fn macro_header(
    Json(req): Json<MacroHeaderRequest>,
) -> Result<Json<ProcScriptText>, ApiError> {
    Ok(Json(templates::macro_header(&req)?))
}

/// Phase 3 fitting and image jobs (`seriesTab`/`nlinLS`, `modelXY`,
/// `addNMR`, `pcaNMR`, `imClassify`): write the job's input files into
/// `outDir` and return its script. Run it with `POST /jobs`.
#[utoipa::path(
    post,
    path = "/processing/quant",
    tag = "processing",
    request_body = QuantRequest,
    responses(
        (status = 200, description = "The job to run", body = QuantPlan),
        (status = 400, description = "The request does not fit the data", body = ErrorResponse),
        (status = 403, description = "Path outside the workspace roots", body = ErrorResponse),
        (status = 404, description = "An input file was not found", body = ErrorResponse),
        (status = 422, description = "An input is not an NMRPipe file or `.tab` table", body = ErrorResponse),
        (status = 503, description = "NMRPipe not configured", body = ErrorResponse),
    )
)]
pub async fn quant(
    State(state): State<AppState>,
    Json(req): Json<QuantRequest>,
) -> Result<Json<QuantPlan>, ApiError> {
    let inputs = req
        .inputs()
        .into_iter()
        .map(|p| state.resolve_spectrum(p))
        .collect::<Result<Vec<_>, _>>()?;
    let out_dir = state.sandbox.resolve_new(req.out_dir())?;
    let service = state.service.clone();
    Ok(Json(
        blocking(move || service.quant_plan(&req, &inputs, &out_dir)).await?,
    ))
}
