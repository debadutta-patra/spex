//! spex desktop shell: a thin Tauri adapter over `spex-service`.
//!
//! Every command mirrors an HTTP route of `spex-server`. Binary results are
//! `tauri::ipc::Response` frames (`SYSTEM_ARCHITECTURE.md` §3); job and
//! file-update events are tauri-specta events. Relative paths resolve
//! against `SPEX_DATA_ROOT`, or the current directory when it is unset.

use std::ffi::OsString;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;

use serde::Serialize;
use specta_typescript::Typescript;
use spex_core::wire::{PlaneFrameHeader, StripFrameHeader, encode_plane_frame, encode_strip_batch};
use spex_service::conversion::{
    self, ConversionSpec, ExpandedNus, FidComText, FileSize, InspectOptions, NusMask,
};
use spex_service::files::{self, ComScriptDoc, GdbTableDoc, PatchPsRequest, PatchPsResponse};
use spex_service::nus;
use spex_service::paths::shown;
use spex_service::processing::{
    self, NusScriptPlan, NusScriptRequest, ParsedProcScript, ProcParams, ProcParmLoaded,
    ProcParmReadRequest, ProcParmWriteRequest, ProcParmWritten, ProcScriptText, ProcessingDefaults,
    ProcessingDefaultsRequest,
};
use spex_service::{
    Access, CalibrateSpectrumRequest, CalibrateSpectrumResponse, CenterPeakRequest, CenteredPeak,
    ExtractRequest, ExtractWritten, FileUpdated, HeaderText, HealthResponse, JobInfo, JobRequest,
    JobUpdate, MacroHeaderRequest, NmrPipeSettings, NmrPipeSetup, PickPeaksRequest, PlaneData,
    PlaneRequest, Proc1dRequest, Proc1dScript, ProjectionsRequest, ProjectionsWritten, QuantPlan,
    QuantRequest, ResampleNusRequest, ResampledNus, ResolvedJob, ScriptTemplates, ServiceError,
    ServiceEvent, Slice1DRequest, SpectrumMetadata, SpectrumProjectionRequest, SpectrumVersion,
    SpexService, StripRequest, StripsFromTableRequest, templates, watch::SpectrumWatcher,
};
use tauri::{Manager, State};
use tauri_plugin_dialog::DialogExt;
use tauri_specta::{Builder, Event, collect_commands, collect_events};

mod logfile;

/// Where the generated command bindings live, relative to the repository root.
pub const BINDINGS_EXPORT_PATH: &str = "packages/spex-protocol/src/generated/tauri.ts";

/// A job's progress (the `{"type":"job"}` messages of the server's `/ws`).
#[derive(Debug, Clone, Serialize, specta::Type, tauri_specta::Event)]
#[serde(transparent)]
pub struct SpexJobEvent(pub JobUpdate);

/// A file was replaced and open spectra reloaded (the server's
/// `{"type":"fileUpdated"}` messages).
#[derive(Debug, Clone, Serialize, specta::Type, tauri_specta::Event)]
#[serde(transparent)]
pub struct SpexFileUpdated(pub FileUpdated);

/// Directory that relative paths are resolved against: `SPEX_DATA_ROOT` if
/// set, else the current directory, or the home folder when the app was
/// started from a menu.
pub fn data_root() -> PathBuf {
    std::env::var_os("SPEX_DATA_ROOT")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            let exe = std::env::current_exe().ok();
            start_dir(
                launch_dir(),
                exe.as_deref().and_then(Path::parent),
                std::env::home_dir(),
            )
        })
}

/// The folder spex was started in.
fn launch_dir() -> Option<PathBuf> {
    let var = |name| std::env::var_os(name).filter(|v| !v.is_empty());
    outside_appimage(
        std::env::current_dir().ok(),
        var("APPDIR").map(PathBuf::from).as_deref(),
        var("OWD").map(PathBuf::from),
    )
}

/// `cwd`, or `owd` when `cwd` is inside the AppImage: its launcher changes to
/// a folder of the mounted image and leaves the user's folder in `OWD`. In a
/// terminal that is itself an AppImage both variables are that one's, and
/// `cwd` is right.
fn outside_appimage(
    cwd: Option<PathBuf>,
    appdir: Option<&Path>,
    owd: Option<PathBuf>,
) -> Option<PathBuf> {
    match (&cwd, appdir, owd) {
        (Some(dir), Some(appdir), Some(owd)) if dir.starts_with(appdir) => Some(owd),
        _ => cwd,
    }
}

/// What the command line, or something dropped on the window, asks it to show.
/// Paths are absolute.
#[derive(Debug, Clone, Default, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct StartRequest {
    /// A spectrum or FID (`spex test.ft2`).
    file: Option<String>,
    /// Spectrometer data to convert (`spex .`): a folder, or a JEOL `.jdf` file.
    conversion_dir: Option<String>,
}

/// Raw data opens on the conversion page: a folder is never a spectrum, and a
/// `.jdf` file has to be converted first.
fn start_request(path: Option<PathBuf>) -> StartRequest {
    let Some(path) = path else {
        return StartRequest::default();
    };
    let raw = path.is_dir()
        || path
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("jdf"));
    if !raw {
        return StartRequest {
            file: Some(shown(&path)),
            ..StartRequest::default()
        };
    }
    // The page shows the folder and puts scripts there: no `.` or `..` in it.
    let up = path.components().any(|c| c == Component::ParentDir);
    let plain = up.then(|| path.canonicalize().ok()).flatten();
    StartRequest {
        conversion_dir: Some(shown(&plain.unwrap_or_else(|| path.components().collect()))),
        ..StartRequest::default()
    }
}

/// The file or folder of `spex [options] <path>`, as an absolute path: `cwd` is
/// the folder the command was typed in, which `SPEX_DATA_ROOT` does not
/// change. Only the first file counts, so `spex ft/test*.ft3` opens the series
/// its first plane belongs to. Words with a `-` in front are not files.
fn file_argument(args: impl IntoIterator<Item = OsString>, cwd: &Path) -> Option<PathBuf> {
    args.into_iter()
        .skip(1)
        .find(|a| !a.is_empty() && !a.as_encoded_bytes().starts_with(b"-"))
        .map(|a| cwd.join(a))
}

/// `cwd`, unless it is where a menu starts an app rather than a folder the
/// user chose: the Mac's Finder gives `/`, a Windows shortcut the folder the
/// app is installed in.
fn start_dir(cwd: Option<PathBuf>, app_dir: Option<&Path>, home: Option<PathBuf>) -> PathBuf {
    let from_menu = |d: &Path| d.parent().is_none() || (cfg!(windows) && Some(d) == app_dir);
    match (cwd, home) {
        (Some(cwd), Some(home)) if from_menu(&cwd) => home,
        (Some(cwd), _) => cwd,
        (None, home) => home.unwrap_or_default(),
    }
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// Opens `path` (relative paths resolve against `base`) and describes it.
pub fn open_spectrum(
    service: &SpexService,
    base: &Path,
    path: &str,
) -> Result<SpectrumMetadata, ServiceError> {
    service.spectra().open(&base.join(path))
}

/// A plane or slice as a §3.1 IPC frame.
pub fn ipc_frame(frame: &PlaneData) -> Result<Vec<u8>, String> {
    let header = PlaneFrameHeader {
        width: frame.width as u32,
        height: frame.height as u32,
        noise_mad: frame.noise_mad,
        flags: frame.flags,
    };
    encode_plane_frame(&header, &frame.data).map_err(err)
}

/// Reads a plane of an open spectrum as a §3.1 IPC frame.
pub fn plane_frame(
    service: &SpexService,
    id: &str,
    req: Option<&PlaneRequest>,
) -> Result<Vec<u8>, String> {
    let plane = service
        .spectra()
        .plane(id, req.unwrap_or(&PlaneRequest::default()))
        .map_err(err)?;
    ipc_frame(&plane)
}

/// Reads a 1D slice as a §3.1 IPC frame (`height = 1`).
pub fn slice_frame(
    service: &SpexService,
    id: &str,
    req: &Slice1DRequest,
) -> Result<Vec<u8>, String> {
    ipc_frame(&service.spectra().slice1d(id, req).map_err(err)?)
}

/// Reads strips as a §3.2 batch frame.
pub fn strips_frame(
    service: &SpexService,
    id: &str,
    reqs: &[StripRequest],
) -> Result<Vec<u8>, String> {
    let strips = service.spectra().strips(id, reqs).map_err(err)?;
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
    .map_err(err)
}

/// Resolves a job request against `base` and starts it. Must run inside a
/// Tokio runtime.
pub fn run_job(
    service: &SpexService,
    base: &Path,
    req: JobRequest,
) -> Result<JobInfo, ServiceError> {
    let resolved = match req {
        JobRequest::Script { script_path } => ResolvedJob::Script(base.join(script_path)),
        JobRequest::Text { text, cwd } => ResolvedJob::Text {
            text,
            cwd: base.join(cwd),
        },
    };
    let prepared = service.jobs().prepare(resolved)?;
    service.jobs().start(prepared)
}

type Svc<'a> = State<'a, Arc<SpexService>>;

async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(err)?
}

#[tauri::command]
fn spex_health() -> HealthResponse {
    HealthResponse::ok(env!("CARGO_PKG_VERSION"), Access::Full)
}

/// The file or folder named on the command line (`spex test.ft2`, `spex .`).
#[tauri::command]
async fn spex_start_request() -> Result<StartRequest, String> {
    blocking(|| {
        let cwd = launch_dir().unwrap_or_default();
        Ok(start_request(file_argument(std::env::args_os(), &cwd)))
    })
    .await
}

/// What to show for `path`, dropped on the window: the same as for that path on
/// the command line.
#[tauri::command]
async fn spex_dropped(path: String) -> Result<StartRequest, String> {
    blocking(move || Ok(start_request(Some(path.into())))).await
}

/// Opens an NMRPipe file or `%03d` template. Relative paths resolve
/// against `SPEX_DATA_ROOT`, or the current directory when it is unset.
#[tauri::command]
async fn spex_open_spectrum(
    service: Svc<'_>,
    watcher: State<'_, Option<Arc<SpectrumWatcher>>>,
    path: String,
) -> Result<SpectrumMetadata, String> {
    let service = Arc::clone(&service);
    let meta = blocking(move || open_spectrum(&service, &data_root(), &path).map_err(err)).await?;
    if let Some(w) = watcher.as_ref() {
        w.sync();
    }
    Ok(meta)
}

/// Metadata of an open spectrum.
#[tauri::command]
async fn spex_get_spectrum(service: Svc<'_>, id: String) -> Result<SpectrumMetadata, String> {
    let service = Arc::clone(&service);
    blocking(move || service.spectra().metadata(&id).map_err(err)).await
}

/// The header as NMRPipe's `showhdr` prints it (Parameters, `q`).
#[tauri::command]
async fn spex_get_header(service: Svc<'_>, id: String) -> Result<HeaderText, String> {
    let service = Arc::clone(&service);
    blocking(move || service.spectra().header_text(&id).map_err(err)).await
}

/// The other processed versions of a cube's experiment, which strips compare.
#[tauri::command]
async fn spex_spectrum_versions(
    service: Svc<'_>,
    id: String,
) -> Result<Vec<SpectrumVersion>, String> {
    let service = Arc::clone(&service);
    blocking(move || {
        let found = service.spectrum_versions(&id).map_err(err)?;
        Ok(found
            .into_iter()
            .map(|(name, path)| SpectrumVersion {
                name,
                path: spex_service::paths::shown(&path),
            })
            .collect())
    })
    .await
}

/// Closes an open spectrum.
#[tauri::command]
fn spex_close_spectrum(
    service: Svc<'_>,
    watcher: State<'_, Option<Arc<SpectrumWatcher>>>,
    id: String,
) -> Result<(), String> {
    service.spectra().close(&id).map_err(err)?;
    if let Some(w) = watcher.as_ref() {
        w.sync();
    }
    Ok(())
}

/// Returns a plane of an open spectrum as a binary frame: the 16-byte
/// header from `SYSTEM_ARCHITECTURE.md` §3.1, then little-endian `f32`
/// values. Without `req`: the real XY plane at the first Z/A point.
#[tauri::command]
async fn spex_get_plane(
    service: Svc<'_>,
    id: String,
    req: Option<PlaneRequest>,
) -> Result<tauri::ipc::Response, String> {
    let service = Arc::clone(&service);
    let bytes = blocking(move || plane_frame(&service, &id, req.as_ref())).await?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// Returns a 1D slice as a §3.1 binary frame with `height = 1`; complex
/// slices set flag bit 0 and interleave real and imaginary values.
#[tauri::command]
async fn spex_get_slice1d(
    service: Svc<'_>,
    id: String,
    req: Slice1DRequest,
) -> Result<tauri::ipc::Response, String> {
    let service = Arc::clone(&service);
    let bytes = blocking(move || slice_frame(&service, &id, &req)).await?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// Returns strips as one §3.2 batch frame, in request order.
#[tauri::command]
async fn spex_get_strips(
    service: Svc<'_>,
    id: String,
    reqs: Vec<StripRequest>,
) -> Result<tauri::ipc::Response, String> {
    let service = Arc::clone(&service);
    let bytes = blocking(move || strips_frame(&service, &id, &reqs)).await?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// Returns table-driven strips as one §3.2 batch frame (`P2-03`).
#[tauri::command]
async fn spex_strips_from_table(
    service: Svc<'_>,
    id: String,
    req: StripsFromTableRequest,
) -> Result<tauri::ipc::Response, String> {
    let service = Arc::clone(&service);
    let bytes = blocking(move || {
        let tab = data_root().join(&req.tab_path);
        let strips = service.strips_from_table(&id, &tab, &req).map_err(err)?;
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
        .map_err(err)
    })
    .await?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// Binary 1D or 2D projection as a §3.1 IPC frame (`P2-04`).
#[tauri::command]
async fn spex_get_projection(
    service: Svc<'_>,
    id: String,
    req: SpectrumProjectionRequest,
) -> Result<tauri::ipc::Response, String> {
    let service = Arc::clone(&service);
    let bytes = blocking(move || {
        let frame = service.spectrum_projection(&id, &req).map_err(err)?;
        ipc_frame(&frame)
    })
    .await?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// Automated 1D–4D peak picker (`P2-01`).
#[tauri::command]
async fn spex_pick_peaks(
    service: Svc<'_>,
    id: String,
    req: PickPeaksRequest,
) -> Result<GdbTableDoc, String> {
    let service = Arc::clone(&service);
    blocking(move || service.pick_peaks(&id, &req).map_err(err)).await
}

/// Parabolically centers one interactive peak click or drag release (`P2-01`).
#[tauri::command]
async fn spex_center_peak(
    service: Svc<'_>,
    id: String,
    req: CenterPeakRequest,
) -> Result<CenteredPeak, String> {
    let service = Arc::clone(&service);
    blocking(move || service.center_peak(&id, &req).map_err(err)).await
}

/// Atomic chemical-shift calibration (`FDORIG` update, `P2-01`).
#[tauri::command]
async fn spex_calibrate_spectrum(
    service: Svc<'_>,
    id: String,
    req: CalibrateSpectrumRequest,
) -> Result<CalibrateSpectrumResponse, String> {
    let service = Arc::clone(&service);
    blocking(move || {
        let meta = service.spectra().metadata(&id).map_err(err)?;
        service
            .calibrate_spectrum(&id, &req, &meta.path)
            .map_err(err)
    })
    .await
}

/// Reads a GDB `.tab` table.
#[tauri::command]
async fn spex_read_tab(path: String) -> Result<GdbTableDoc, String> {
    blocking(move || files::read_tab(&data_root().join(path)).map_err(err)).await
}

/// Writes a GDB `.tab` table (staged, then renamed).
#[tauri::command]
async fn spex_write_tab(path: String, table: GdbTableDoc) -> Result<GdbTableDoc, String> {
    blocking(move || files::write_tab(&data_root().join(path), &table).map_err(err)).await
}

/// Reads a `.com` script and its `PS` stages.
#[tauri::command]
async fn spex_read_com(path: String) -> Result<ComScriptDoc, String> {
    blocking(move || files::read_com(&data_root().join(path)).map_err(err)).await
}

/// Writes a `.com` script (staged, then renamed).
#[tauri::command]
async fn spex_write_com(path: String, text: String) -> Result<ComScriptDoc, String> {
    blocking(move || files::write_com(&data_root().join(path), &text).map_err(err)).await
}

/// Sets `PS -p0/-p1` on every stage acting on `req.dim`.
#[tauri::command]
async fn spex_patch_com_ps(req: PatchPsRequest) -> Result<PatchPsResponse, String> {
    blocking(move || files::patch_ps(&data_root().join(&req.path), &req).map_err(err)).await
}

/// Parses a spectrometer directory into an editable conversion spec.
#[tauri::command]
async fn spex_inspect_conversion(
    dir: String,
    options: InspectOptions,
) -> Result<ConversionSpec, String> {
    blocking(move || conversion::inspect_with(&data_root().join(dir), &options).map_err(err)).await
}

/// The size of a file the conversion names, or null when there is none.
#[tauri::command]
async fn spex_conversion_file_size(dir: String, file: String) -> Result<FileSize, String> {
    blocking(move || conversion::file_size(&data_root().join(dir).join(file)).map_err(err)).await
}

/// Expands a Bruker NUS `ser` into `ser_full` before its `fid.com` runs.
#[tauri::command]
async fn spex_expand_nus(dir: String, spec: ConversionSpec) -> Result<ExpandedNus, String> {
    blocking(move || conversion::expand_nus(&data_root().join(dir), &spec).map_err(err)).await
}

/// Writes the sampling mask of converted NUS data after its `fid.com` ran.
#[tauri::command]
async fn spex_write_nus_mask(dir: String, spec: ConversionSpec) -> Result<NusMask, String> {
    blocking(move || conversion::write_nus_mask(&data_root().join(dir), &spec).map_err(err)).await
}

/// Renders `fid.com` for a conversion spec.
#[tauri::command]
fn spex_emit_fid_com(spec: ConversionSpec) -> Result<FidComText, String> {
    conversion::emit(&spec).map_err(err)
}

/// basicFT's processing defaults for a FID (file or `%03d` template).
#[tauri::command]
async fn spex_processing_defaults(
    req: ProcessingDefaultsRequest,
) -> Result<ProcessingDefaults, String> {
    blocking(move || processing::defaults(&data_root().join(&req.fid), &req).map_err(err)).await
}

/// NUS mode's Update: `nmr_nus.com` for the panel, and its parameters'
/// NUS-style extrapolation flags.
#[tauri::command]
async fn spex_nus_script(service: Svc<'_>, req: NusScriptRequest) -> Result<NusScriptPlan, String> {
    let service = Arc::clone(&service);
    blocking(move || {
        processing::nus_script(&data_root().join(&req.fid), &req, |s| {
            service.jobs().recon_available(s)
        })
        .map_err(err)
    })
    .await
}

/// NUS Resampling mode: writes the schedule, the resampled FID and its mask.
#[tauri::command]
async fn spex_resample_nus(req: ResampleNusRequest) -> Result<ResampledNus, String> {
    blocking(move || nus::resample(&data_root().join(&req.dir), &req).map_err(err)).await
}

/// Renders `nmrproc.com` for processing parameters.
#[tauri::command]
fn spex_emit_proc_script(params: ProcParams) -> Result<ProcScriptText, String> {
    processing::emit(&params).map_err(err)
}

/// Reads a script back into processing parameters (`params` null when it
/// is not in basicFT form).
#[tauri::command]
fn spex_parse_proc_script(text: String) -> ParsedProcScript {
    processing::parse(&text)
}

/// Settings ▸ Read Parameters: an nmrDraw `procParm.txt` as panel values.
#[tauri::command]
async fn spex_read_proc_parm(req: ProcParmReadRequest) -> Result<ProcParmLoaded, String> {
    blocking(move || {
        let root = data_root();
        processing::read_parm(&root.join(&req.fid), &root.join(&req.path), &req).map_err(err)
    })
    .await
}

/// Settings ▸ Save Parameters: writes the panel as an nmrDraw `procParm.txt`.
#[tauri::command]
async fn spex_write_proc_parm(req: ProcParmWriteRequest) -> Result<ProcParmWritten, String> {
    blocking(move || {
        let root = data_root();
        processing::write_parm(&root.join(&req.fid), &root.join(&req.path), &req).map_err(err)
    })
    .await
}

/// Writes the 2D projections of a 3D/4D spectrum (`ftproj/projXY.dat`, ...).
#[tauri::command]
async fn spex_write_projections(
    service: Svc<'_>,
    req: ProjectionsRequest,
) -> Result<ProjectionsWritten, String> {
    let service = Arc::clone(&service);
    blocking(move || {
        let root = data_root();
        service
            .write_projections(&root.join(&req.input), &root.join(&req.out_dir), &req)
            .map_err(err)
    })
    .await
}

/// Writes the vector or plane through a point as an NMRPipe file (Extract
/// 2D's `ext.dat`, Write).
#[tauri::command]
async fn spex_extract(service: Svc<'_>, req: ExtractRequest) -> Result<ExtractWritten, String> {
    let service = Arc::clone(&service);
    blocking(move || {
        let root = data_root();
        service
            .extract(&root.join(&req.input), &root.join(&req.output), &req)
            .map_err(err)
    })
    .await
}

/// Auto-Process 1D: writes the slice to `proc1D.dat` and returns the job
/// that runs `proc1d.com` on it.
#[tauri::command]
async fn spex_proc1d(service: Svc<'_>, req: Proc1dRequest) -> Result<Proc1dScript, String> {
    let service = Arc::clone(&service);
    blocking(move || {
        service
            .proc1d_script(&data_root().join(&req.input), &req)
            .map_err(err)
    })
    .await
}

/// The script editor's menus and help texts, from the NMRPipe installation.
#[tauri::command]
async fn spex_script_templates(service: Svc<'_>) -> Result<ScriptTemplates, String> {
    let service = Arc::clone(&service);
    blocking(move || Ok(service.script_templates())).await
}

/// nmrDraw's Macro Header: the phases and file names as script variables.
#[tauri::command]
async fn spex_macro_header(req: MacroHeaderRequest) -> Result<ProcScriptText, String> {
    templates::macro_header(&req).map_err(err)
}

/// Phase 3 fitting and image jobs: writes the job's input files into its
/// output folder and returns the script to run.
#[tauri::command]
async fn spex_quant(service: Svc<'_>, req: QuantRequest) -> Result<QuantPlan, String> {
    let service = Arc::clone(&service);
    blocking(move || {
        let root = data_root();
        let inputs: Vec<PathBuf> = req.inputs().into_iter().map(|p| root.join(p)).collect();
        service
            .quant_plan(&req, &inputs, &root.join(req.out_dir()))
            .map_err(err)
    })
    .await
}

/// Starts a `.com` job; progress arrives as `spexJobEvent` events.
#[tauri::command]
async fn spex_run_job(service: Svc<'_>, req: JobRequest) -> Result<JobInfo, String> {
    run_job(&service, &data_root(), req).map_err(err)
}

/// Cancels a running job.
#[tauri::command]
fn spex_cancel_job(service: Svc<'_>, id: String) -> Result<JobInfo, String> {
    service.jobs().cancel(&id).map_err(err)
}

/// Running and recent jobs, oldest first.
#[tauri::command]
fn spex_list_jobs(service: Svc<'_>) -> Vec<JobInfo> {
    service.jobs().list()
}

/// Shows the native "Open…" dialog and returns the chosen path, or null
/// when cancelled. `directory` picks a folder (e.g. a Bruker dataset);
/// `start` is the folder it opens in.
#[tauri::command]
async fn spex_pick_path(
    app: tauri::AppHandle,
    directory: bool,
    start: Option<String>,
) -> Result<Option<String>, String> {
    blocking(move || {
        let start = dialog_dir(&data_root(), start.as_deref().unwrap_or_default());
        let dialog = app.dialog().file().set_directory(start);
        let picked = if directory {
            dialog.blocking_pick_folder()
        } else {
            dialog.blocking_pick_file()
        };
        Ok(match picked {
            None => None,
            Some(p) => Some(shown(&p.into_path().map_err(err)?)),
        })
    })
    .await
}

/// The NMRPipe folder in use. Reads the settings file again, so an edit of it
/// by hand counts from now on too.
#[tauri::command]
async fn spex_nmrpipe_settings(
    service: State<'_, Arc<SpexService>>,
    setup: State<'_, Arc<NmrPipeSetup>>,
) -> Result<NmrPipeSettings, String> {
    let (service, setup) = (Arc::clone(&service), Arc::clone(&setup));
    blocking(move || Ok(setup.apply(service.jobs()))).await
}

/// Checks `folder`, writes it to the settings file and uses it at once; an
/// empty one takes the setting out.
#[tauri::command]
async fn spex_set_nmrpipe_folder(
    service: State<'_, Arc<SpexService>>,
    setup: State<'_, Arc<NmrPipeSetup>>,
    folder: String,
) -> Result<NmrPipeSettings, String> {
    let (service, setup) = (Arc::clone(&service), Arc::clone(&setup));
    blocking(move || {
        let folder = Some(folder.trim()).filter(|f| !f.is_empty());
        setup
            .choose(service.jobs(), folder.map(Path::new))
            .map_err(|e| match e {
                // The window shows the reason as it is.
                ServiceError::BadRequest(why) => why,
                e => err(e),
            })
    })
    .await
}

/// What the About window says about this computer. Users copy it into public
/// reports, so it leaves out the NMRPipe folder and the name of the home folder.
#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SystemDetails {
    /// The system with its version, and the processor.
    system: String,
    /// The version of the web view that shows the interface.
    web_view: String,
    /// spex runs from an AppImage.
    app_image: bool,
    /// Which NMRPipe programs run the jobs, or why none can.
    nmr_pipe: String,
}

/// The web view's version, or why it is not known.
fn web_view() -> String {
    tauri::webview_version().unwrap_or_else(|e| format!("unknown ({e})"))
}

fn is_app_image() -> bool {
    std::env::var_os("APPIMAGE").is_some()
}

/// NMRPipe in one line, without its folder. `unsupported` says why this
/// system runs no job.
fn nmrpipe_line(settings: &NmrPipeSettings, unsupported: Option<&str>, nus: bool) -> String {
    let line = match (unsupported, &settings.problem, &settings.bintype) {
        (Some(why), ..) => return format!("not used: {why}"),
        (_, Some(problem), _) => format!("not usable: {problem}"),
        (_, None, Some(bintype)) => format!("nmrbin.{bintype}"),
        (_, None, None) => "no folder chosen".to_owned(),
    };
    // A mistake in the settings file is reported in several lines.
    let line = line.split_whitespace().collect::<Vec<_>>().join(" ");
    let line = logfile::without_home(&line);
    if nus {
        line
    } else {
        format!("{line}; spex-nus is missing")
    }
}

/// What to say about this computer in a report.
#[tauri::command]
async fn spex_system_details(
    service: State<'_, Arc<SpexService>>,
    setup: State<'_, Arc<NmrPipeSetup>>,
) -> Result<SystemDetails, String> {
    let (service, setup) = (Arc::clone(&service), Arc::clone(&setup));
    blocking(move || {
        Ok(SystemDetails {
            system: logfile::system(),
            web_view: web_view(),
            app_image: is_app_image(),
            nmr_pipe: nmrpipe_line(
                &setup.apply(service.jobs()),
                spex_runner::JOBS_UNSUPPORTED,
                spex_runner::env::find_nus_standin().is_some(),
            ),
        })
    })
    .await
}

/// Writes a message of the interface to the app's log file.
#[tauri::command]
fn spex_write_log(level: logfile::InterfaceLevel, message: String, detail: String) {
    logfile::from_interface(level, &message, &detail);
}

/// Opens the folder of the app's log file, with the file selected.
#[tauri::command]
async fn spex_show_log(app: tauri::AppHandle) -> Result<(), String> {
    blocking(move || {
        let log = app.path().app_log_dir().map_err(err)?.join(logfile::FILE);
        if !log.is_file() {
            return Err(format!("There is no log file at {}", shown(&log)));
        }
        // The file manager may be missing or not know how to select a file.
        tauri_plugin_opener::reveal_item_in_dir(&log).map_err(|e| {
            tracing::warn!("the log file's folder did not open: {e}");
            format!("No file manager opened. The log file is {}", shown(&log))
        })
    })
    .await
}

/// The folder a dialog opens in: `start`, relative to `root`, or the nearest
/// folder above it (an output folder may not exist yet). `root` when only the
/// top of the file system is left, or `start` is empty.
fn dialog_dir(root: &Path, start: &str) -> PathBuf {
    let wanted = root.join(start.trim());
    let dir = wanted
        .ancestors()
        .find(|d| d.is_dir())
        .filter(|d| d.parent().is_some())
        .unwrap_or(root);
    // With `\` between folders on Windows: its dialog ignores a path with `/`.
    dir.components().collect()
}

/// The single list of IPC commands and events: it drives both the invoke
/// handler and the generated TypeScript bindings, so they cannot drift apart.
pub fn specta_builder() -> Builder<tauri::Wry> {
    Builder::<tauri::Wry>::new()
        .commands(collect_commands![
            spex_health,
            spex_start_request,
            spex_dropped,
            spex_open_spectrum,
            spex_get_spectrum,
            spex_close_spectrum,
            spex_get_header,
            spex_spectrum_versions,
            spex_get_plane,
            spex_get_slice1d,
            spex_get_strips,
            spex_strips_from_table,
            spex_get_projection,
            spex_pick_peaks,
            spex_center_peak,
            spex_calibrate_spectrum,
            spex_read_tab,
            spex_write_tab,
            spex_read_com,
            spex_write_com,
            spex_patch_com_ps,
            spex_inspect_conversion,
            spex_conversion_file_size,
            spex_emit_fid_com,
            spex_expand_nus,
            spex_write_nus_mask,
            spex_processing_defaults,
            spex_nus_script,
            spex_resample_nus,
            spex_read_proc_parm,
            spex_write_proc_parm,
            spex_emit_proc_script,
            spex_parse_proc_script,
            spex_write_projections,
            spex_extract,
            spex_proc1d,
            spex_script_templates,
            spex_macro_header,
            spex_quant,
            spex_run_job,
            spex_cancel_job,
            spex_list_jobs,
            spex_pick_path,
            spex_nmrpipe_settings,
            spex_set_nmrpipe_folder,
            spex_system_details,
            spex_write_log,
            spex_show_log,
        ])
        .events(collect_events![SpexJobEvent, SpexFileUpdated])
        // Job timestamps and file sizes are u64; JS numbers hold them exactly
        // up to 2^53 (285,000 years of milliseconds, 8 PiB of bytes).
        .dangerously_cast_bigints_to_number()
}

/// Default location of the bindings file, resolved from this crate's manifest
/// directory so the result does not depend on the current working directory.
pub fn default_bindings_path() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../..")
        .join(BINDINGS_EXPORT_PATH)
}

/// Writes the TypeScript command bindings to `path`.
pub fn export_bindings(path: &Path) -> Result<(), Box<dyn std::error::Error>> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    specta_builder().export(Typescript::default(), path)?;
    Ok(())
}

/// The Quit item of [`mac_menu`].
#[cfg(target_os = "macos")]
const QUIT: &str = "quit";

/// The Mac's menu bar: Tauri's default one, but its Quit (Cmd+Q) closes the
/// window, which asks about unsaved work and running jobs. The system's own
/// Quit item ends the app without asking. The Edit menu is what makes Cmd+C
/// and Cmd+V work in text fields.
#[cfg(target_os = "macos")]
fn mac_menu(app: &tauri::AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem as Item, Submenu};
    Menu::with_items(
        app,
        &[
            &Submenu::with_items(
                app,
                "spex",
                true,
                &[
                    &Item::about(app, None, None)?,
                    &Item::separator(app)?,
                    &Item::services(app, None)?,
                    &Item::separator(app)?,
                    &Item::hide(app, None)?,
                    &Item::hide_others(app, None)?,
                    &Item::show_all(app, None)?,
                    &Item::separator(app)?,
                    &MenuItem::with_id(app, QUIT, "Quit spex", true, Some("Cmd+Q"))?,
                ],
            )?,
            &Submenu::with_items(
                app,
                "Edit",
                true,
                &[
                    &Item::undo(app, None)?,
                    &Item::redo(app, None)?,
                    &Item::separator(app)?,
                    &Item::cut(app, None)?,
                    &Item::copy(app, None)?,
                    &Item::paste(app, None)?,
                    &Item::select_all(app, None)?,
                ],
            )?,
            &Submenu::with_items(
                app,
                "Window",
                true,
                &[
                    &Item::minimize(app, None)?,
                    &Item::maximize(app, None)?,
                    &Item::fullscreen(app, None)?,
                    &Item::separator(app)?,
                    &Item::close_window(app, None)?,
                ],
            )?,
        ],
    )
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = specta_builder();

    let app = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let app = app.menu(mac_menu).on_menu_event(|app, event| {
        if event.id() == QUIT {
            match app.get_webview_window("main") {
                Some(window) => {
                    let _ = window.close();
                }
                None => app.exit(0),
            }
        }
    });
    app.plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(builder.invoke_handler())
        .setup(move |app| {
            builder.mount_events(app)?;
            logfile::start(app.path().app_log_dir().ok().as_deref());
            tracing::info!(
                "spex {} started on {}, web view {}{}",
                app.package_info().version,
                logfile::system(),
                web_view(),
                if is_app_image() { ", AppImage" } else { "" },
            );
            // NUS reconstruction needs the bundled `spex-nus` sidecar (P1-34).
            // scripts/check-bundle.mjs waits for one of these lines.
            match (
                spex_runner::JOBS_UNSUPPORTED,
                spex_runner::env::find_nus_standin(),
            ) {
                (Some(why), _) => tracing::info!("spex runs as a viewer: {why}"),
                (None, Some(p)) => tracing::info!("spex-nus stand-in: {}", p.display()),
                (None, None) => {
                    tracing::warn!("spex-nus stand-in not found: NUS reconstruction is off");
                }
            }
            let service = Arc::new(SpexService::new(None));
            // NMRBASE: SPEX_NMRBASE, else spex.toml in the app config dir.
            let setup = NmrPipeSetup::new(app.path().app_config_dir().ok().as_deref());
            setup.apply(service.jobs());
            app.manage(Arc::new(setup));
            let watcher = SpectrumWatcher::new(Arc::clone(&service))
                .map(Arc::new)
                .map_err(|e| tracing::warn!("file watcher disabled: {e}"))
                .ok();
            let mut events = service.subscribe();
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                use tokio::sync::broadcast::error::RecvError;
                loop {
                    match events.recv().await {
                        Ok(ServiceEvent::Job(u)) => {
                            let _ = SpexJobEvent(u).emit(&handle);
                        }
                        Ok(ServiceEvent::FileUpdated(u)) => {
                            let _ = SpexFileUpdated(u).emit(&handle);
                        }
                        Err(RecvError::Lagged(_)) => {}
                        Err(RecvError::Closed) => break,
                    }
                }
            });
            app.manage(service);
            app.manage(watcher);
            // Log-out and Ctrl-C end the app the way closing its window does.
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                spex_runner::shutdown_signal().await;
                handle.exit(0);
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building spex desktop application")
        .run(|app, event| {
            // Scripts run in process groups of their own: stop them, or they
            // go on after the window is gone.
            if let tauri::RunEvent::Exit = event
                && let Some(service) = app.try_state::<Arc<SpexService>>()
            {
                tauri::async_runtime::block_on(service.jobs().shutdown());
                // A run without this line crashed or was killed.
                tracing::info!("spex ended");
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_app_started_from_a_menu_begins_in_the_home_folder() {
        let root = Path::new(if cfg!(windows) { r"C:\" } else { "/" });
        let (home, data) = (root.join("home"), root.join("data"));
        let app = root.join("app");
        let start = |cwd: &Path| start_dir(Some(cwd.into()), Some(&app), Some(home.clone()));
        assert_eq!(start(root), home);
        assert_eq!(start(&data), data);
        assert_eq!(
            start(&app),
            if cfg!(windows) { &home } else { &app }.clone()
        );
        assert_eq!(start_dir(Some(root.into()), None, None), root);
        assert_eq!(start_dir(None, None, Some(home.clone())), home);
    }

    #[test]
    fn nmrpipe_is_described_in_one_line_without_the_home_folder() {
        let settings = |bintype: Option<&str>, problem: Option<&str>| NmrPipeSettings {
            nmrbase: bintype.map(|_| "/home/ann/nmrpipe".to_owned()),
            bintype: bintype.map(str::to_owned),
            problem: problem.map(str::to_owned),
            from_environment: false,
            file: None,
        };
        let found = settings(Some("mac_arm64"), None);
        assert_eq!(nmrpipe_line(&found, None, true), "nmrbin.mac_arm64");
        assert_eq!(
            nmrpipe_line(&found, None, false),
            "nmrbin.mac_arm64; spex-nus is missing"
        );
        assert_eq!(
            nmrpipe_line(&found, Some("a viewer"), false),
            "not used: a viewer"
        );
        let none = settings(None, None);
        assert_eq!(nmrpipe_line(&none, None, true), "no folder chosen");
        let home = std::env::home_dir().unwrap();
        let problem = format!("no programs in\n  {}", shown(&home.join("nmr")));
        assert_eq!(
            nmrpipe_line(&settings(Some("x"), Some(&problem)), None, true),
            "not usable: no programs in ~/nmr"
        );
    }

    #[test]
    fn a_file_on_the_command_line_is_found_from_where_it_was_typed() {
        let cwd = golden().canonicalize().unwrap();
        let file = |args: &[&str]| {
            let args = ["spex"].iter().chain(args).map(OsString::from);
            file_argument(args.collect::<Vec<_>>(), &cwd)
        };
        assert_eq!(file(&[]), None);
        assert_eq!(file(&["", "-psn_0_1"]), None);
        assert_eq!(file(&["2d_real.ft2"]), Some(cwd.join("2d_real.ft2")));
        // As nmrDraw takes it, and a series the shell spelled out.
        let plane = cwd.join("cube3d/test001.ft3");
        assert_eq!(file(&["-in", "cube3d/test001.ft3"]), Some(plane.clone()));
        assert_eq!(
            file(&["cube3d/test001.ft3", "cube3d/test002.ft3"]),
            Some(plane.clone())
        );
        let absolute = plane.to_str().unwrap();
        assert_eq!(file(&[absolute]), Some(plane.clone()));

        let service = SpexService::new(None);
        let elsewhere = std::env::temp_dir();
        let meta = open_spectrum(&service, &elsewhere, &shown(&plane)).unwrap();
        assert!(meta.path.ends_with("cube3d/test%03d.ft3"), "{}", meta.path);
    }

    #[test]
    fn a_folder_or_raw_file_on_the_command_line_is_converted() {
        let bruker = golden().canonicalize().unwrap().join("bruker_2d");
        let start =
            |cwd: &Path, arg: &str| start_request(file_argument(["spex".into(), arg.into()], cwd));
        let convert = |path: &Path| StartRequest {
            file: None,
            conversion_dir: Some(shown(path)),
        };
        for arg in [".", "./", "../bruker_2d"] {
            assert_eq!(start(&bruker, arg), convert(&bruker), "{arg}");
        }
        assert_eq!(
            start(bruker.parent().unwrap(), "bruker_2d/"),
            convert(&bruker)
        );
        assert_eq!(start(&bruker, "a.JDF"), convert(&bruker.join("a.JDF")));

        let spectrum = start(bruker.parent().unwrap(), "2d_real.ft2");
        assert!(spectrum.file.unwrap().ends_with("/golden/2d_real.ft2"));
        assert_eq!(spectrum.conversion_dir, None);
        // A name that does not exist is taken for a spectrum, which says so.
        assert!(start(&bruker, "missing").file.is_some());
        assert_eq!(start_request(None), StartRequest::default());
    }

    #[test]
    fn a_dropped_folder_is_converted_and_a_dropped_file_opened() {
        let golden = golden().canonicalize().unwrap();
        let dropped = |name: &str| {
            let path = golden.join(name).to_str().unwrap().to_owned();
            tauri::async_runtime::block_on(spex_dropped(path)).unwrap()
        };
        let folder = dropped("bruker_2d");
        assert_eq!(
            folder.conversion_dir,
            Some(shown(&golden.join("bruker_2d")))
        );
        assert_eq!(folder.file, None);
        assert_eq!(
            dropped("2d_real.ft2").file,
            Some(shown(&golden.join("2d_real.ft2")))
        );
    }

    #[test]
    fn an_appimage_works_in_the_folder_it_was_started_in() {
        let (data, image) = (PathBuf::from("/data"), Path::new("/tmp/.mount_spexAb"));
        let started =
            |cwd: &Path| outside_appimage(Some(cwd.into()), Some(image), Some(data.clone()));
        assert_eq!(started(&image.join("usr")), Some(data.clone()));
        // The variables of a terminal that runs from an AppImage.
        assert_eq!(started(Path::new("/other")), Some("/other".into()));
        assert_eq!(outside_appimage(Some(data.clone()), None, None), Some(data));
    }

    #[test]
    fn a_dialog_opens_in_the_folder_of_its_field() {
        let root = golden().canonicalize().unwrap();
        let cube = root.join("cube3d");
        assert_eq!(dialog_dir(&root, "cube3d"), cube);
        // The form the interface has paths in: `/` on Windows too.
        assert_eq!(
            Path::new(&shown(&dialog_dir(&root, &shown(&cube)))),
            Path::new(&shown(&cube))
        );
        // A folder that a script has yet to make.
        assert_eq!(dialog_dir(&root, "cube3d/ist/new"), cube);
        for nowhere in ["", " ", "not/there", "/no-such-folder/x"] {
            assert_eq!(dialog_dir(&root, nowhere), root, "{nowhere:?}");
        }
    }

    fn golden() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../fixtures/golden")
    }

    #[test]
    fn opens_and_frames_the_golden_plane() {
        let service = SpexService::new(None);
        let meta = open_spectrum(&service, &golden(), "2d_real.ft2").unwrap();
        assert_eq!(meta.dims, 2);
        assert_eq!(
            (meta.axes[0].label.as_str(), meta.axes[0].size),
            ("HN", 128)
        );

        let frame = plane_frame(&service, &meta.id, None).unwrap();
        assert_eq!(&frame[0..4], &128u32.to_le_bytes());
        assert_eq!(&frame[4..8], &64u32.to_le_bytes());
        let expected = spex_core::storage::Spectrum::open(golden().join("2d_real.ft2"))
            .unwrap()
            .read_plane_2d()
            .unwrap();
        assert_eq!(
            &frame[16..],
            spex_core::wire::encode_f32_le(&expected.data).as_slice()
        );
    }

    #[test]
    fn cube_planes_slices_and_strips_match_spex_core() {
        use spex_core::reader::SpectrumReader;
        let service = SpexService::new(None);
        let meta = open_spectrum(&service, &golden(), "cube3d/test%03d.ft3").unwrap();
        let core =
            spex_core::storage::Spectrum::open(golden().join("cube3d/test%03d.ft3")).unwrap();
        for (x, y, fixed) in [
            (0u32, 1u32, [0u32, 0, 2, 0]),
            (0, 1, [0, 0, 6, 0]),
            (0, 2, [0, 1, 0, 0]),
            (1, 2, [3, 0, 0, 0]),
        ] {
            let req = PlaneRequest {
                x_axis: x,
                y_axis: y,
                fixed_indices: fixed,
                ..PlaneRequest::default()
            };
            let frame = plane_frame(&service, &meta.id, Some(&req)).unwrap();
            let mut core_req = spex_core::PlaneRequest::new(x as usize, y as usize);
            core_req.fixed_indices = fixed.map(|v| v as usize);
            let expected = core.read_plane_le(&core_req).unwrap();
            assert_eq!(&frame[0..4], &(expected.width as u32).to_le_bytes());
            assert_eq!(
                &frame[16..],
                spex_core::wire::encode_f32_le(&expected.data).as_slice()
            );
        }
        let slice = slice_frame(
            &service,
            &meta.id,
            &Slice1DRequest {
                axis: 2,
                coords: [1, 1, 0, 0],
                complex: false,
            },
        )
        .unwrap();
        assert_eq!(&frame_dims(&slice), &(core.layout().points(2) as u32, 1));
        let strips = strips_frame(
            &service,
            &meta.id,
            &[StripRequest {
                id: "s".into(),
                x_axis: 0,
                y_axis: 1,
                fixed_indices: [0, 0, 3, 0],
                x_range: [0, 2],
                y_range: [0, 2],
            }],
        )
        .unwrap();
        assert_eq!(&strips[0..4], &1u32.to_le_bytes());
        assert_eq!(strips.len(), 4 + 16 + 16);
    }

    fn frame_dims(frame: &[u8]) -> (u32, u32) {
        (
            u32::from_le_bytes(frame[0..4].try_into().unwrap()),
            u32::from_le_bytes(frame[4..8].try_into().unwrap()),
        )
    }

    #[test]
    fn reports_unknown_ids_unreadable_files_and_missing_nmrpipe() {
        let service = SpexService::new(None);
        assert!(plane_frame(&service, "s99", None).is_err());
        assert!(open_spectrum(&service, &golden(), "peaks.tab").is_err());
        let e = run_job(
            &service,
            &golden(),
            JobRequest::Script {
                script_path: "nmrproc.com".into(),
            },
        )
        .unwrap_err();
        let want = spex_runner::JOBS_UNSUPPORTED.unwrap_or("NMRPipe not configured");
        assert!(e.to_string().contains(want), "{e}");
    }
}
