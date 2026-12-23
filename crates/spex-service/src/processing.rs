//! `nmrproc.com` processing scripts in `basicFT1.com` to `basicFT4.com` form
//! (`spex_runner::proc_script`): defaults from a FID, emit and parse; and
//! nmrDraw's `procParm.txt` parameter files (`spex_runner::proc_parm`).
//!
//! `spex_runner::proc_script::ProcParams` is plain data without schema
//! derives, so the API mirrors it here with camelCase fields and converts
//! both ways without loss. Numbers stay the text written in the script.
//! A P0 of `Auto` (X only) is the panel's text for `Phase::Auto`, as in
//! nmrDraw's field.

use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};
use spex_core::fdata::{PhysicalAxis, dim_indices};
use spex_core::storage::Spectrum;
use spex_runner::RunnerError;
use spex_runner::nus_script::{Extrapolation, NusMethod, NusScript, ResampleCall};
use spex_runner::proc_parm as pp;
use spex_runner::proc_script as ps;

use crate::ServiceError;
use crate::paths::shown;

/// Script file name the processing panel writes.
pub const SCRIPT_NAME: &str = "nmrproc.com";

/// Window function (`SP`, or an `APOD -qName` window).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "UPPERCASE")]
pub enum ProcWindow {
    Sp,
    Em,
    Gm,
    Gmb,
    Tm,
    Tri,
    Jmod,
}

/// Apodization. `SP`: q1/q2/q3 are `-off`/`-end`/`-pow`; other windows
/// write `APOD -qName W -q1 -q2 -q3`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ProcApod {
    pub window: ProcWindow,
    pub q1: String,
    pub q2: String,
    pub q3: String,
    /// Extra exponential broadening (`-elb`, Hz).
    pub elb: String,
    /// Extra Gaussian broadening (`-glb`, Hz).
    pub glb: String,
    /// Gaussian offset (`-goff`).
    pub goff: String,
    /// First-point scale (`-c`); `null` is basicFT's `Auto` (0.5, or 1.0
    /// when |P1| ≥ 10).
    pub c: Option<String>,
}

/// `ZF` sizing flag.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "lowercase")]
pub enum ProcZfMode {
    /// `-zf N`: double N times.
    Zf,
    /// `-size N`.
    Size,
    /// `-pad N`.
    Pad,
}

/// `ZF` stage.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ProcZeroFill {
    pub mode: ProcZfMode,
    pub count: u32,
    /// `-auto`: round up to a power of two.
    pub auto: bool,
}

/// `FT` flags.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ProcFt {
    pub neg: bool,
    pub alt: bool,
    pub auto: bool,
}

/// `EXT -x1 -xn [-sw]` (direct axis).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ProcExtract {
    /// A number with an optional `%`, `ppm`, `Hz` or `pts` unit.
    pub x1: String,
    pub xn: String,
    pub sw: bool,
}

/// `POLY -auto [-ord N]`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ProcBaseline {
    pub ord: Option<u32>,
}

/// Direct-axis solvent filter (`basicFT -xSOL`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum ProcSolvent {
    /// No solvent filter (`-xSOL NULL`).
    None,
    /// `nmrPipe -fn SOL`.
    Sol,
    /// `nmrPipe -fn POLY -time` (`-xSOL POLY,time`).
    PolyTime,
}

/// `LP` mode flag.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub enum ProcLpMode {
    /// `-fb`: forward-backward.
    #[serde(rename = "fb")]
    Fb,
    /// `-f`: forward.
    #[serde(rename = "f")]
    F,
    /// `-b`: backward.
    #[serde(rename = "b")]
    B,
    /// `-ps90-180`: mirror image for data phased -90/180.
    #[serde(rename = "ps90-180")]
    Ps90_180,
    /// `-ps0-0`: mirror image for data phased 0/0.
    #[serde(rename = "ps0-0")]
    Ps0_0,
}

/// `LP [-mode] [-pred N] [-ord N]` (indirect axes).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ProcLp {
    /// Mode flag; `null` writes none (NMRPipe's forward prediction).
    pub mode: Option<ProcLpMode>,
    pub pred: Option<u32>,
    pub ord: Option<u32>,
}

/// Processing of one axis, in stage order.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ProcAxis {
    /// Solvent filter (direct axis only).
    pub sol: ProcSolvent,
    /// Linear prediction (indirect axes only).
    pub lp: Option<ProcLp>,
    pub apod: ProcApod,
    pub zf: ProcZeroFill,
    pub ft: ProcFt,
    /// `PS -p0`, degrees as written, or `Auto` (X only: `basicFT`'s
    /// `-xP0 Auto`, found by `basicAutoPhase.com` when the script runs).
    pub p0: String,
    /// `PS -p1`.
    pub p1: String,
    /// `EXT` (direct axis only).
    pub ext: Option<ProcExtract>,
    /// `POLY` baseline; on X it runs after the indirect axes.
    pub baseline: Option<ProcBaseline>,
}

/// `basicAutoPhase.com -apMode`: the metric `phaseNMR` optimises.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum ProcAutoPhaseMode {
    /// Minimise the sum of negative values (default).
    SumNeg,
    /// Maximise the sum.
    Sum,
    /// Maximise the minimum.
    Min,
    /// Maximise the maximum.
    Max,
    /// Minimise the RMS (adds 180° when the sum is negative).
    Rms,
    /// Minimise the left/right edge difference over `bdx`.
    Balance,
}

/// `basicAutoPhase.com` options for an X P0 of `Auto`. `null` leaves an
/// option at its default and out of the script. Coordinates take `pts`,
/// `Hz`, `ppm` or `%`.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ProcAutoPhase {
    /// `-apOrd`: temporary baseline order, -1 for none (default 0).
    pub ord: i32,
    /// `-apMode` (default `sumNeg`).
    pub mode: Option<ProcAutoPhaseMode>,
    /// `-apx1`/`-apxn`: X analysis region (default 15%–45% for `HN*`
    /// labels, else 55%–95%).
    pub x1: Option<String>,
    pub xn: Option<String>,
    /// `-apy1`/`-apyn`: Y analysis region (default 33%–66%).
    pub y1: Option<String>,
    pub yn: Option<String>,
    /// `-apBDX`: edge width for `balance` (default 0.1ppm).
    pub bdx: Option<String>,
    /// `-apxELB`/`-apxGLB`/`-apyELB`/`-apyGLB`: extra interim broadening, Hz.
    pub x_elb: Option<String>,
    pub x_glb: Option<String>,
    pub y_elb: Option<String>,
    pub y_glb: Option<String>,
    /// `-apWindow`: automatic baseline window (default 8 points).
    pub window: Option<String>,
    /// `-apbx1`/`-apbxn`: signal-free region for the baseline (both or none).
    pub bx1: Option<String>,
    pub bxn: Option<String>,
    /// `-apsx1`/`-apsxn`: solvent band zeroed before the search (both or none).
    pub sx1: Option<String>,
    pub sxn: Option<String>,
    /// `-apxP0First`/`-apxP0Last`/`-apxP0Step` (default -200, 200, 1).
    pub p0_first: Option<String>,
    pub p0_last: Option<String>,
    pub p0_step: Option<String>,
    /// 3D: phase on the XZ plane (`-apxz`, with Z's phase and FT flags).
    pub xz: bool,
    /// 3D/4D: plane to analyse (`-apzPlane`, or `-apyPlane` with `xz`);
    /// `null` is plane 1.
    pub plane: Option<u32>,
    /// 4D: the A coordinate of the plane (`-apaPlane`); `null` is 1.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "specta", specta(optional))]
    pub a_plane: Option<u32>,
}

/// Which plane `basicFT2.com` extracts: `xy` (`-xy`, `ext_xy.com`), `xz`
/// (`-xz`, `ext_xz.com`) or `xa` (`-xa`, `ext_xa.com`, 4D only).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "lowercase")]
pub enum ProcPlaneAxes {
    #[default]
    Xy,
    Xz,
    Xa,
}

/// `basicFT2.com -xy`, `-xz` or `-xa`: one plane of a 3D/4D plane-series
/// FID (`fid/test%03d.fid`, 4D `fid/test%03d%03d.fid`), extracted by
/// `ext_xy.com`, `ext_xz.com` or `ext_xa.com` and processed as 2D.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ProcXyPlane {
    /// Which plane (default `xy`).
    #[serde(default)]
    pub axes: ProcPlaneAxes,
    /// The scratch FID the extraction script writes and the pipeline reads
    /// (the runner keeps it in the job's own directory).
    pub temp: String,
    /// `-yPlane`: the Y coordinate of an XZ or XA plane, counting FID
    /// records from 1; 1 (the default) for an XY plane.
    #[serde(default = "one")]
    pub y: u32,
    /// `-zPlane`: the Z coordinate, counting FID planes from 1 (1 and 2 are
    /// the real and imaginary parts of the first increment).
    pub z: u32,
    /// `-aPlane`: the A coordinate (4D), from 1.
    pub a: u32,
    /// Remove the scratch FID at the end (`-noclean` keeps it).
    pub clean: bool,
}

fn one() -> u32 {
    1
}

impl From<ps::PlaneAxes> for ProcPlaneAxes {
    fn from(a: ps::PlaneAxes) -> Self {
        match a {
            ps::PlaneAxes::Xy => Self::Xy,
            ps::PlaneAxes::Xz => Self::Xz,
            ps::PlaneAxes::Xa => Self::Xa,
        }
    }
}

impl From<ProcPlaneAxes> for ps::PlaneAxes {
    fn from(a: ProcPlaneAxes) -> Self {
        match a {
            ProcPlaneAxes::Xy => Self::Xy,
            ProcPlaneAxes::Xz => Self::Xz,
            ProcPlaneAxes::Xa => Self::Xa,
        }
    }
}

impl From<ps::XyPlane> for ProcXyPlane {
    fn from(x: ps::XyPlane) -> Self {
        Self {
            axes: x.axes.into(),
            temp: x.temp,
            y: x.y,
            z: x.z,
            a: x.a,
            clean: x.clean,
        }
    }
}

impl From<ProcXyPlane> for ps::XyPlane {
    fn from(x: ProcXyPlane) -> Self {
        Self {
            axes: x.axes.into(),
            temp: x.temp,
            y: x.y,
            z: x.z,
            a: x.a,
            clean: x.clean,
        }
    }
}

/// A `basicFT1.com` (1D: `y` null), `basicFT2.com` (2D, or a pseudo-3D
/// series with `pseudo3d`), `basicFT3.com` (3D: `z` set) or `basicFT4.com`
/// (4D: `z` and `a` set) processing script.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ProcParams {
    /// FID file or `%03d` template, relative to the script's directory.
    pub input: String,
    /// Output file (1D/2D) or `%03d` template (pseudo-3D, 3D, 4D).
    pub output: String,
    pub x: ProcAxis,
    pub y: Option<ProcAxis>,
    pub z: Option<ProcAxis>,
    pub a: Option<ProcAxis>,
    /// 3D/4D: template the first pass writes and the last pass reads
    /// (`ft2/…`, `ft3/…`).
    pub intermediate: Option<String>,
    /// 3D/4D: write the result with Y and Z exchanged (`-yz`).
    pub exchange_yz: bool,
    /// 4D: write the result with Y and A exchanged (`basicFT4.com -ya`).
    pub exchange_ya: bool,
    /// A series of 2D planes (`basicFT2.com -pseudo3D`).
    pub pseudo3d: bool,
    /// `basicAutoPhase.com` options, used while `x.p0` is `Auto` (absent:
    /// all defaults) and ignored otherwise.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "specta", specta(optional))]
    pub autophase: Option<ProcAutoPhase>,
    /// 2D only: process one XY plane of the 3D/4D plane series `input`
    /// (`basicFT2.com -xy`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "specta", specta(optional))]
    pub xy_plane: Option<ProcXyPlane>,
    /// NUS-style extrapolation of uniform data (Special ▸ NUS-Style
    /// Extrapolation; 2D and 3D, IST and RIST): `output` is the
    /// reconstruction.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "specta", specta(optional))]
    pub extrap: Option<ProcExtrapolation>,
    /// NUS Resampling mode (2D and 3D): the script first runs
    /// `resampleNMR.com` on `input` (the uniform FID) and processes its
    /// `output` (`nus.fid`), as nmrDraw's `-resample` writes it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "specta", specta(optional))]
    pub resample: Option<ProcResample>,
}

/// `resampleNMR.com -in <input> -sample <sample> -out <output> -mask
/// <mask>`: NUS Resampling mode's first line (nmrDraw's defaults: `test.fid`,
/// `nuslist_us`, `nus.fid`, `mask.fid`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ProcResample {
    /// The uniform FID.
    pub input: String,
    /// The schedule.
    pub sample: String,
    /// The resampled FID the script then processes.
    pub output: String,
    /// The sampling mask it writes.
    pub mask: String,
}

impl From<ResampleCall> for ProcResample {
    fn from(r: ResampleCall) -> Self {
        Self {
            input: r.input,
            sample: r.sample,
            output: r.output,
            mask: r.mask,
        }
    }
}

impl From<ProcResample> for ResampleCall {
    fn from(r: ProcResample) -> Self {
        Self {
            input: r.input,
            sample: r.sample,
            output: r.output,
            mask: r.mask,
        }
    }
}

/// nmrDraw's NUS Reconstruction menu, in its order (`NUS_RECON_VAL`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum ProcNusMethod {
    Ist,
    Rist,
    Smile,
    HmsIst,
    Nesta,
    MaxEnt,
}

/// `basicFT2/3.com -nusZF -ist [-retain] [-yNUSZF zf=N] [-zNUSZF zf=N]`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ProcExtrapolation {
    pub method: ProcNusMethod,
    /// `-yNUSZF zf=N` (default 1).
    pub y_zf: Option<u32>,
    /// `-zNUSZF zf=N` (3D; default 1).
    pub z_zf: Option<u32>,
    /// The processing settings as `basicFT` flags for the `ist2D/3D.com`
    /// call (`-xEXTX1 3% -xEXTXN 47% …`): `extrapArgs` of
    /// `/processing/nus/script` for these parameters. IST and RIST only.
    pub args: Vec<String>,
    /// SMILE: `NDAPOD` of the indirect axes (Y, then Z) from the FID header
    /// (`extrapTd` of `/processing/nus/script`); `-xT`/`-yT` are these after
    /// the NUS zero fill.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(feature = "specta", specta(optional))]
    pub td: Vec<u32>,
}

/// `nmr_nus.com`: one reconstruction command (NUS mode).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct NusScriptParams {
    pub method: ProcNusMethod,
    /// 2 or 3.
    pub ndim: u32,
    /// The expanded FID, relative to the script's directory.
    pub input: String,
    /// The sampling mask (IST, RIST, NESTA, MaxEnt).
    pub mask: Option<String>,
    /// The schedule (SMILE, hmsIST, NESTA, MaxEnt).
    pub sample: Option<String>,
    pub output: String,
    /// Special ▸ Extrapolate: `-nusZF`, else `-nonusZF` with no indirect
    /// zero fill.
    pub extrapolate: bool,
    /// The axis settings as `basicFT` flags.
    pub axis_args: Vec<String>,
    /// NUS Resampling mode: the script resamples first; `input` and `mask`
    /// are this call's `output` and `mask`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "specta", specta(optional))]
    pub resample: Option<ProcResample>,
}

/// Body of `POST /processing/nus/script`: NUS mode's Update for the panel.
#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct NusScriptRequest {
    /// The expanded FID (file or `%03d` template).
    pub fid: String,
    /// The panel's FT script path; the FID is relative to its directory
    /// (default as for `/processing/defaults`).
    pub script: Option<String>,
    /// The panel's axis settings.
    pub params: ProcParams,
    pub method: ProcNusMethod,
    pub extrapolate: bool,
    /// Default `mask/test%03d.fid` (3D) or `mask.fid` (2D) when the method
    /// takes a mask.
    pub mask: Option<String>,
    /// Default `nuslist` when the method takes a schedule.
    pub sample: Option<String>,
    /// Default `ist/test%03d.ft3`, `ist_nonuszf/…`, `smile/…` (3D), or
    /// `ist.ft2` … (2D); in NUS Resampling mode with `_us` after the stem
    /// (`ist_us.ft2`, `ist_nonuszf_us.ft2`).
    pub output: Option<String>,
    /// NUS Resampling mode: `fid` is the uniform FID, the script resamples
    /// it first and reconstructs the call's `output` with its `mask`.
    #[serde(default)]
    #[cfg_attr(feature = "specta", specta(optional))]
    pub resample: Option<ProcResample>,
}

/// The NUS script for the panel, and the flags its parameters give an
/// extrapolation call.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct NusScriptPlan {
    pub nus: NusScriptParams,
    /// `nmr_nus.com`'s text.
    pub text: String,
    /// `ProcExtrapolation.args` for `params` on this FID.
    pub extrap_args: Vec<String>,
    /// `ProcExtrapolation.td` for this FID: `NDAPOD` of Y (and Z).
    pub extrap_td: Vec<u32>,
    /// Whether this server can run the method (its program and spex's
    /// `spex-nus` stand-ins are installed).
    pub available: bool,
}

/// Body of `POST /processing/defaults`.
#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ProcessingDefaultsRequest {
    /// The FID (file or `%03d` template).
    pub fid: String,
    /// Where the script will be written; default `nmrproc.com` next to the
    /// FID, or above a `fid/` or `data/` template directory.
    pub script: Option<String>,
    /// A 3D FID template processed as a series of 2D planes
    /// (`basicFT2.com -pseudo3D`). Default: whether the FID is one, that is,
    /// its planes are complex in Y and Z is real.
    #[serde(default)]
    #[cfg_attr(feature = "specta", specta(optional))]
    pub pseudo3d: Option<bool>,
}

/// `basicFT`'s defaults for a FID.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ProcessingDefaults {
    pub params: ProcParams,
    /// The script path, in the same form as the request's `fid`.
    pub script: String,
    /// What the defaults could not cover (a real Z axis ...).
    pub notes: Vec<String>,
    /// NUS data (a sampling mask or schedule beside the FID): NUS mode's
    /// `nmr_nus.com` for these defaults (IST with the mask, else SMILE with
    /// the schedule; Extrapolate on).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "specta", specta(optional))]
    pub nus: Option<NusScriptParams>,
    /// A resampling schedule (`nuslist_us`) beside uniform data: nmrDraw's
    /// NUS Resampling mode (`-resample`, `P1-30`), not NUS mode, though a
    /// resample left `mask.fid` there.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[cfg_attr(feature = "specta", specta(optional))]
    pub resample: bool,
}

/// The resampling schedule nmrDraw's `-resample` writes beside the data.
pub const RESAMPLE_SCHEDULE: &str = "nuslist_us";

/// Script text: the result of emit, the body of parse.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ProcScriptText {
    pub text: String,
}

/// Result of parse: `null` when the script is not in basicFT form (edited
/// by hand).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ParsedProcScript {
    pub params: Option<ProcParams>,
    /// The script read as NUS mode's `nmr_nus.com` instead.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "specta", specta(optional))]
    pub nus: Option<NusScriptParams>,
}

/// Body of `POST /processing/parm/read`: nmrDraw's Settings ▸ Read
/// Parameters.
#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ProcParmReadRequest {
    /// The parameter file (`procParm.txt`).
    pub path: String,
    /// The FID the panel processes (file or `%03d` template).
    pub fid: String,
    /// The panel's script path; the FID is relative to its directory
    /// (default as for `/processing/defaults`).
    pub script: Option<String>,
    /// Load into a pseudo-3D panel (a 3D FID template as 2D planes).
    #[serde(default)]
    #[cfg_attr(feature = "specta", specta(optional))]
    pub pseudo3d: Option<bool>,
}

/// The panel loaded from a parameter file.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ProcParmLoaded {
    /// basicFT's defaults with each field the file changes from nmrDraw's
    /// panel defaults (no auto-phase options: the file has none).
    pub params: ProcParams,
    /// Settings ▸ FT Script in the file (nmrDraw writes `nmr_ft.com`).
    pub ft_script: Option<String>,
    /// What the file asks for that the script will not do.
    pub notes: Vec<String>,
    /// The file as read.
    pub text: String,
    /// NUS mode's keys when the file was saved in NUS mode (`NUS_FLAG 1`):
    /// the NUS Reconstruction menu (`NUS_RECON_VAL`), the Extrapolate
    /// checkbox (`EXTRAP_VAL`) and the NUS Script name.
    pub nus: Option<ProcParmNus>,
}

/// Body of `POST /processing/parm/write`: Settings ▸ Save Parameters.
#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ProcParmWriteRequest {
    /// The parameter file; keys spex does not model are kept from the file
    /// it replaces.
    pub path: String,
    /// The FID the parameters are for (its X label sets the menu defaults).
    pub fid: String,
    pub params: ProcParams,
    /// Settings ▸ FT Script (`ftScriptName`).
    pub ft_script: String,
    /// NUS mode: `NUS_FLAG 1`, the reconstruction (`NUS_RECON_VAL`) and
    /// Settings ▸ NUS Script (`nusScriptName`). Absent in the normal panel,
    /// which writes `NUS_FLAG 0` over a file that had it.
    #[serde(default)]
    #[cfg_attr(feature = "specta", specta(optional))]
    pub nus: Option<ProcParmNus>,
}

/// NUS mode's keys of `procParm.txt`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ProcParmNus {
    pub method: ProcNusMethod,
    /// The NUS Script's file name (`nmr_nus.com`).
    pub script: String,
    /// Special ▸ Extrapolate, which NUS mode writes as `EXTRAP_VAL` (`1`
    /// or `0`). Default on, as nmrDraw's.
    #[serde(default = "default_true")]
    #[cfg_attr(feature = "specta", specta(optional))]
    pub extrapolate: bool,
}

fn default_true() -> bool {
    true
}

/// The parameter file as written.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ProcParmWritten {
    pub text: String,
    /// What the file could not hold (another window, LP -pred, ...).
    pub notes: Vec<String>,
}

// ------------------------------------------------------------ conversions

macro_rules! mirror_enum {
    ($a:ty, $b:ty, [$($v:ident),*]) => {
        impl From<$a> for $b {
            fn from(v: $a) -> Self {
                match v { $(<$a>::$v => <$b>::$v),* }
            }
        }
        impl From<$b> for $a {
            fn from(v: $b) -> Self {
                match v { $(<$b>::$v => <$a>::$v),* }
            }
        }
    };
}

mirror_enum!(ps::Window, ProcWindow, [Sp, Em, Gm, Gmb, Tm, Tri, Jmod]);
mirror_enum!(ps::ZfMode, ProcZfMode, [Zf, Size, Pad]);
mirror_enum!(ps::Solvent, ProcSolvent, [None, Sol, PolyTime]);
mirror_enum!(ps::LpMode, ProcLpMode, [Fb, F, B, Ps90_180, Ps0_0]);
mirror_enum!(
    ps::AutoPhaseMode,
    ProcAutoPhaseMode,
    [SumNeg, Sum, Min, Max, Rms, Balance]
);

/// Field-for-field copy between the two auto-phase structs.
macro_rules! mirror_autophase {
    ($from:expr, $to:ident) => {{
        let a = $from;
        $to {
            ord: a.ord,
            mode: a.mode.map(Into::into),
            x1: a.x1,
            xn: a.xn,
            y1: a.y1,
            yn: a.yn,
            bdx: a.bdx,
            x_elb: a.x_elb,
            x_glb: a.x_glb,
            y_elb: a.y_elb,
            y_glb: a.y_glb,
            window: a.window,
            bx1: a.bx1,
            bxn: a.bxn,
            sx1: a.sx1,
            sxn: a.sxn,
            p0_first: a.p0_first,
            p0_last: a.p0_last,
            p0_step: a.p0_step,
            xz: a.xz,
            plane: a.plane,
            a_plane: a.a_plane,
        }
    }};
}

impl From<ps::AutoPhaseArgs> for ProcAutoPhase {
    fn from(a: ps::AutoPhaseArgs) -> Self {
        mirror_autophase!(a, ProcAutoPhase)
    }
}

impl From<ProcAutoPhase> for ps::AutoPhaseArgs {
    fn from(a: ProcAutoPhase) -> Self {
        use ps::AutoPhaseArgs;
        mirror_autophase!(a, AutoPhaseArgs)
    }
}

impl From<ps::AxisProc> for ProcAxis {
    fn from(a: ps::AxisProc) -> Self {
        Self {
            sol: a.sol.into(),
            lp: a.lp.map(|l| ProcLp {
                mode: l.mode.map(Into::into),
                pred: l.pred,
                ord: l.ord,
            }),
            apod: ProcApod {
                window: a.apod.window.into(),
                q1: a.apod.q1,
                q2: a.apod.q2,
                q3: a.apod.q3,
                elb: a.apod.elb,
                glb: a.apod.glb,
                goff: a.apod.goff,
                c: a.apod.c,
            },
            zf: ProcZeroFill {
                mode: a.zf.mode.into(),
                count: a.zf.count,
                auto: a.zf.auto,
            },
            ft: ProcFt {
                neg: a.ft.neg,
                alt: a.ft.alt,
                auto: a.ft.auto,
            },
            p0: a.p0.text().to_string(),
            p1: a.p1,
            ext: a.ext.map(|e| ProcExtract {
                x1: e.x1,
                xn: e.xn,
                sw: e.sw,
            }),
            baseline: a.baseline.map(|b| ProcBaseline { ord: b.ord }),
        }
    }
}

impl From<ProcAxis> for ps::AxisProc {
    fn from(a: ProcAxis) -> Self {
        Self {
            sol: a.sol.into(),
            lp: a.lp.map(|l| ps::LinearPrediction {
                mode: l.mode.map(Into::into),
                pred: l.pred,
                ord: l.ord,
            }),
            apod: ps::Apod {
                window: a.apod.window.into(),
                q1: a.apod.q1,
                q2: a.apod.q2,
                q3: a.apod.q3,
                elb: a.apod.elb,
                glb: a.apod.glb,
                goff: a.apod.goff,
                c: a.apod.c,
            },
            zf: ps::ZeroFill {
                mode: a.zf.mode.into(),
                count: a.zf.count,
                auto: a.zf.auto,
            },
            ft: ps::FtOptions {
                neg: a.ft.neg,
                alt: a.ft.alt,
                auto: a.ft.auto,
            },
            p0: ps::Phase::from_text(&a.p0),
            p1: a.p1,
            ext: a.ext.map(|e| ps::Extract {
                x1: e.x1,
                xn: e.xn,
                sw: e.sw,
            }),
            baseline: a.baseline.map(|b| ps::Baseline { ord: b.ord }),
        }
    }
}

impl From<ps::ProcParams> for ProcParams {
    fn from(p: ps::ProcParams) -> Self {
        Self {
            input: p.input,
            output: p.output,
            x: p.x.into(),
            y: p.y.map(Into::into),
            z: p.z.map(Into::into),
            a: p.a.map(Into::into),
            intermediate: p.intermediate,
            exchange_yz: p.exchange_yz,
            exchange_ya: p.exchange_ya,
            pseudo3d: p.pseudo3d,
            autophase: p.autophase.map(Into::into),
            xy_plane: p.xy_plane.map(Into::into),
            extrap: p.extrap.map(Into::into),
            resample: p.resample.map(Into::into),
        }
    }
}

impl From<ProcParams> for ps::ProcParams {
    fn from(p: ProcParams) -> Self {
        Self {
            input: p.input,
            output: p.output,
            x: p.x.into(),
            y: p.y.map(Into::into),
            z: p.z.map(Into::into),
            a: p.a.map(Into::into),
            intermediate: p.intermediate,
            exchange_yz: p.exchange_yz,
            exchange_ya: p.exchange_ya,
            pseudo3d: p.pseudo3d,
            autophase: p.autophase.map(Into::into),
            xy_plane: p.xy_plane.map(Into::into),
            extrap: p.extrap.map(Into::into),
            resample: p.resample.map(Into::into),
        }
    }
}

mirror_enum!(
    NusMethod,
    ProcNusMethod,
    [Ist, Rist, Smile, HmsIst, Nesta, MaxEnt]
);

impl From<Extrapolation> for ProcExtrapolation {
    fn from(e: Extrapolation) -> Self {
        Self {
            method: e.method.into(),
            y_zf: e.y_zf,
            z_zf: e.z_zf,
            args: e.args,
            td: e.td,
        }
    }
}

impl From<ProcExtrapolation> for Extrapolation {
    fn from(e: ProcExtrapolation) -> Self {
        Self {
            method: e.method.into(),
            y_zf: e.y_zf,
            z_zf: e.z_zf,
            args: e.args,
            td: e.td,
        }
    }
}

impl From<NusScript> for NusScriptParams {
    fn from(n: NusScript) -> Self {
        Self {
            method: n.method.into(),
            ndim: n.ndim as u32,
            input: n.input,
            mask: n.mask,
            sample: n.sample,
            output: n.output,
            extrapolate: n.extrapolate,
            axis_args: n.axis_args,
            resample: n.resample.map(Into::into),
        }
    }
}

impl From<NusScriptParams> for NusScript {
    fn from(n: NusScriptParams) -> Self {
        Self {
            method: n.method.into(),
            ndim: n.ndim as usize,
            input: n.input,
            mask: n.mask,
            sample: n.sample,
            output: n.output,
            extrapolate: n.extrapolate,
            axis_args: n.axis_args,
            resample: n.resample.map(Into::into),
        }
    }
}

// ------------------------------------------------------------ operations

fn bad_request(e: RunnerError) -> ServiceError {
    match e {
        RunnerError::Script(m) => ServiceError::BadRequest(m),
        other => ServiceError::Runner(other),
    }
}

fn is_template_dir(dir: &Path) -> bool {
    dir.file_name().is_some_and(|n| n == "fid" || n == "data")
}

/// `(script, input)`: the script path and the FID relative to its directory.
fn layout(fid: &str, script: Option<&str>) -> Result<(PathBuf, PathBuf), ServiceError> {
    let fid_path = Path::new(fid);
    if fid_path.file_name().is_none() {
        return Err(ServiceError::BadRequest(format!(
            "{fid:?} names no FID file"
        )));
    }
    if fid_path.components().any(|c| c == Component::ParentDir) {
        return Err(ServiceError::BadRequest(format!(
            "{fid:?}: write the FID path without '..'"
        )));
    }
    let script = match script {
        Some(s) => PathBuf::from(s),
        None => {
            let mut dir = fid_path.parent().unwrap_or(Path::new(""));
            if fid.contains('%') && is_template_dir(dir) {
                dir = dir.parent().unwrap_or(Path::new(""));
            }
            dir.join(SCRIPT_NAME)
        }
    };
    let dir = script.parent().unwrap_or(Path::new(""));
    let input = fid_path.strip_prefix(dir).map_err(|_| {
        ServiceError::BadRequest(format!(
            "the FID {fid:?} must be inside the script's directory {:?}",
            shown(dir)
        ))
    })?;
    if input.as_os_str().is_empty() {
        return Err(ServiceError::BadRequest(format!(
            "{fid:?} names no FID file"
        )));
    }
    Ok((script, input.to_path_buf()))
}

/// `basicFT`'s defaults for the FID at `fid_path` (the request's `fid`,
/// already resolved by the adapter). Blocking.
pub fn defaults(
    fid_path: &Path,
    req: &ProcessingDefaultsRequest,
) -> Result<ProcessingDefaults, ServiceError> {
    let (script, input) = layout(&req.fid, req.script.as_deref())?;
    let spectrum = Spectrum::open(fid_path)?;
    let h = spectrum.header();
    let info = fid_info(&spectrum)?;
    let input = shown(&input);
    let pseudo3d = req.pseudo3d.unwrap_or_else(|| {
        info.ndim == 3 && h.is_complex(PhysicalAxis::Y) && !h.is_complex(PhysicalAxis::Z)
    });
    let params = if pseudo3d {
        if info.ndim != 3 {
            return Err(ServiceError::BadRequest(format!(
                "pseudo-3D processing needs a 3D FID template; this FID has {} dimension(s)",
                info.ndim
            )));
        }
        ps::ProcParams::pseudo3d_defaults(&info, &input)
    } else {
        ps::ProcParams::defaults(&info, &input)
    }
    .map_err(bad_request)?;

    let mut notes = Vec::new();
    if info.ndim == 3 && !pseudo3d && !h.is_complex(PhysicalAxis::Z) {
        notes.push(
            "The Z axis is real, not complex: check the conversion (basicFT3.com warns here)."
                .to_string(),
        );
    }
    // The dataset directory: the script's directory on disk.
    let mut data_dir = fid_path.to_path_buf();
    for _ in 0..Path::new(&input).components().count() {
        data_dir.pop();
    }
    // Uniform data that was resampled (not the resampled FID itself).
    let resampled_input = Path::new(&input)
        .components()
        .next()
        .is_some_and(|c| c.as_os_str().to_string_lossy().starts_with("nus"));
    let resample = !pseudo3d
        && matches!(info.ndim, 2 | 3)
        && !resampled_input
        && data_dir.join(RESAMPLE_SCHEDULE).is_file();
    let nus = if resample || pseudo3d || !matches!(info.ndim, 2 | 3) {
        None
    } else {
        let mask = if info.ndim == 3 {
            "mask/test%03d.fid"
        } else {
            "mask.fid"
        };
        let has_mask = data_dir
            .join(if info.ndim == 3 {
                "mask/test001.fid"
            } else {
                mask
            })
            .is_file();
        let has_sample = data_dir.join("nuslist").is_file();
        let method = match (has_mask, has_sample) {
            (true, _) => Some(NusMethod::Ist),
            (false, true) => Some(NusMethod::Smile),
            _ => None,
        };
        match method {
            Some(m) => Some(
                build_nus(
                    &info,
                    &input,
                    &params,
                    m,
                    true,
                    Some(mask.into()),
                    None,
                    None,
                    None,
                )?
                .into(),
            ),
            None => None,
        }
    };
    if nus.is_some() {
        notes.push(
            "NUS data: the FT script processes the zero-filled data with plain FT; the NUS \
             script (nmr_nus.com) reconstructs it."
                .to_string(),
        );
    }
    Ok(ProcessingDefaults {
        params: params.into(),
        script: shown(&script),
        notes,
        nus,
        resample,
    })
}

fn fid_info(spectrum: &Spectrum) -> Result<ps::FidInfo, ServiceError> {
    let h = spectrum.header();
    let ndim = h.dim_count();
    let mut td = Vec::new();
    for axis in [PhysicalAxis::Y, PhysicalAxis::Z, PhysicalAxis::A]
        .into_iter()
        .take(ndim.saturating_sub(1))
    {
        let apod = dim_indices(h.dim_code(axis)?).map_or(0.0, |i| h.get(i.apod));
        td.push(apod.max(0.0) as u32);
    }
    Ok(ps::FidInfo {
        ndim,
        x_label: h.label(PhysicalAxis::X)?,
        td,
    })
}

fn parm_error(e: RunnerError) -> ServiceError {
    bad_request(e)
}

/// Settings ▸ Read Parameters: the panel for the FID at `fid_path`, loaded
/// from the parameter file at `parm_path` (both resolved by the adapter).
/// Blocking.
pub fn read_parm(
    fid_path: &Path,
    parm_path: &Path,
    req: &ProcParmReadRequest,
) -> Result<ProcParmLoaded, ServiceError> {
    let (_, input) = layout(&req.fid, req.script.as_deref())?;
    let info = fid_info(&Spectrum::open(fid_path)?)?;
    let text = std::fs::read_to_string(parm_path).map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => ServiceError::NotFound(shown(parm_path)),
        _ => ServiceError::Io(format!("{}: {e}", parm_path.display())),
    })?;
    let parm = pp::ProcParm::parse(&text).map_err(parm_error)?;
    let load = pp::params_from_parm(&parm, &info, &shown(&input), req.pseudo3d.unwrap_or(false))
        .map_err(parm_error)?;
    let nus = pp::NusParm::read(&parm).map_err(parm_error)?;
    Ok(ProcParmLoaded {
        params: load.params.into(),
        ft_script: load.ft_script,
        notes: load.notes,
        text,
        nus: nus.nus.then(|| ProcParmNus {
            method: nus.method.into(),
            script: nus.script,
            extrapolate: nus.extrapolate,
        }),
    })
}

/// Settings ▸ Save Parameters: writes the parameter file at `parm_path`
/// (staged and renamed), keeping the keys spex does not model from the file
/// it replaces. Blocking.
pub fn write_parm(
    fid_path: &Path,
    parm_path: &Path,
    req: &ProcParmWriteRequest,
) -> Result<ProcParmWritten, ServiceError> {
    let info = fid_info(&Spectrum::open(fid_path)?)?;
    let name = req.ft_script.trim();
    if name.is_empty() || name.chars().any(char::is_control) || name.contains('/') {
        return Err(ServiceError::BadRequest(format!(
            "FT Script {name:?}: give a file name, such as nmrproc.com"
        )));
    }
    let base = std::fs::read_to_string(parm_path)
        .ok()
        .and_then(|t| pp::ProcParm::parse(&t).ok());
    let params: ps::ProcParams = req.params.clone().into();
    let (mut parm, notes) =
        pp::parm_from_params(&params, &info, name, base.as_ref()).map_err(parm_error)?;
    match &req.nus {
        Some(n) => {
            let script = n.script.trim();
            if script.is_empty() || script.chars().any(char::is_control) || script.contains('/') {
                return Err(ServiceError::BadRequest(format!(
                    "NUS Script {script:?}: give a file name, such as nmr_nus.com"
                )));
            }
            pp::NusParm {
                nus: true,
                method: n.method.into(),
                script: script.into(),
                extrapolate: n.extrapolate,
            }
            .write(&mut parm);
        }
        None if parm.get("NUS_FLAG").is_some_and(|v| v != "0") => parm.set("NUS_FLAG", "0"),
        None => {}
    }
    let text = parm.to_text();
    crate::files::write_atomic(parm_path, text.as_bytes())?;
    Ok(ProcParmWritten { text, notes })
}

/// NUS mode's script for the panel `params` on this FID, with nmrDraw's
/// defaults for what is not given.
#[allow(clippy::too_many_arguments)]
fn build_nus(
    info: &ps::FidInfo,
    input: &str,
    params: &ps::ProcParams,
    method: NusMethod,
    extrapolate: bool,
    mask: Option<String>,
    sample: Option<String>,
    output: Option<String>,
    resample: Option<ResampleCall>,
) -> Result<NusScript, ServiceError> {
    let ndim = info.ndim;
    // Resampling: the reconstruction reads the call's output and mask.
    let (input, mask) = match &resample {
        Some(r) => (r.output.as_str(), mask.or_else(|| Some(r.mask.clone()))),
        None => (input, mask),
    };
    let mut plain = params.clone();
    plain.extrap = None;
    plain.resample = None;
    let (parm, _) = pp::parm_from_params(&plain, info, "nmr_ft.com", None).map_err(bad_request)?;
    let script = NusScript {
        method,
        ndim,
        input: input.to_string(),
        mask: method.uses_mask().then(|| {
            mask.unwrap_or_else(|| {
                if ndim == 3 {
                    "mask/test%03d.fid"
                } else {
                    "mask.fid"
                }
                .into()
            })
        }),
        sample: method
            .uses_sample()
            .then(|| sample.unwrap_or_else(|| "nuslist".into())),
        output: output.unwrap_or_else(|| {
            if resample.is_some() {
                NusScript::resampled_output(method, ndim, extrapolate)
            } else {
                NusScript::default_output(method, ndim, extrapolate)
            }
        }),
        extrapolate,
        axis_args: pp::basicft_args(&parm, info, true).map_err(bad_request)?,
        resample,
    };
    script.validate().map_err(bad_request)?;
    Ok(script)
}

/// NUS mode's Update: `nmr_nus.com` for the panel (axis settings as
/// nmrDraw passes them), and the extrapolation flags of `params`. Blocking.
/// `available` tells whether a reconstruction script can run here
/// ([`crate::jobs::JobService::recon_available`]).
pub fn nus_script(
    fid_path: &Path,
    req: &NusScriptRequest,
    available: impl Fn(&str) -> bool,
) -> Result<NusScriptPlan, ServiceError> {
    let (_, input) = layout(&req.fid, req.script.as_deref())?;
    let info = fid_info(&Spectrum::open(fid_path)?)?;
    let mut params: ps::ProcParams = req.params.clone().into();
    params.extrap = None;
    let method: NusMethod = req.method.into();
    let ndim = info.ndim;
    let script = build_nus(
        &info,
        &shown(&input),
        &params,
        method,
        req.extrapolate,
        req.mask.clone(),
        req.sample.clone(),
        req.output.clone(),
        req.resample.clone().map(Into::into),
    )?;
    let text = script.emit().map_err(bad_request)?;
    let available = method.script(ndim).is_some_and(|s| available(&s));
    Ok(NusScriptPlan {
        nus: script.into(),
        text,
        extrap_args: pp::extrap_args(&params, &info).map_err(bad_request)?,
        extrap_td: info
            .td
            .iter()
            .take(ndim.saturating_sub(1))
            .copied()
            .collect(),
        available,
    })
}

/// Renders `nmr_nus.com` for edited NUS parameters.
pub fn emit_nus(nus: &NusScriptParams) -> Result<ProcScriptText, ServiceError> {
    let text = NusScript::from(nus.clone()).emit().map_err(bad_request)?;
    Ok(ProcScriptText { text })
}

/// Renders the script for (edited) parameters.
pub fn emit(params: &ProcParams) -> Result<ProcScriptText, ServiceError> {
    let text = ps::emit(&params.clone().into()).map_err(bad_request)?;
    Ok(ProcScriptText { text })
}

/// Reads a script back into parameters, or `null` when it is not in
/// basicFT form.
pub fn parse(text: &str) -> ParsedProcScript {
    let params = ps::parse(text).map(Into::into);
    let nus = match params {
        Some(_) => None,
        None => NusScript::parse(text).map(Into::into),
    };
    ParsedProcScript { params, nus }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn golden(name: &str) -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../fixtures/golden")
            .join(name)
    }

    #[test]
    fn layout_puts_the_script_above_template_directories() {
        let l = |fid: &str, script: Option<&str>| {
            layout(fid, script).map(|(s, i)| (shown(&s), shown(&i)))
        };
        assert_eq!(
            l("hsqc/test.fid", None).unwrap(),
            ("hsqc/nmrproc.com".into(), "test.fid".into())
        );
        assert_eq!(
            l("hnco/fid/test%03d.fid", None).unwrap(),
            ("hnco/nmrproc.com".into(), "fid/test%03d.fid".into())
        );
        assert_eq!(
            l("test.fid", None).unwrap(),
            ("nmrproc.com".into(), "test.fid".into())
        );
        assert_eq!(
            l("a/b/test.fid", Some("a/proc.com")).unwrap(),
            ("a/proc.com".into(), "b/test.fid".into())
        );
        assert!(l("a/test.fid", Some("b/proc.com")).is_err());
        assert!(l("../x/test.fid", None).is_err());
    }

    /// After a resample (`nuslist_us`, `nus.fid`, `mask.fid` beside the
    /// uniform `test.fid`) the FID opens in NUS Resampling mode, not NUS
    /// mode; `nus.fid` itself opens in NUS mode.
    #[test]
    fn resampled_data_opens_in_resampling_mode() {
        let src = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../spex-conv/tests/data/nus/hsqc_resample_cut");
        let dir =
            std::env::temp_dir().join(format!("spex-resample-defaults-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::copy(src.join("test.fid"), dir.join("test.fid")).unwrap();
        let req = |fid: &str| ProcessingDefaultsRequest {
            fid: fid.into(),
            script: None,
            pseudo3d: None,
        };
        let d = defaults(&dir.join("test.fid"), &req("test.fid")).unwrap();
        assert!(!d.resample && d.nus.is_none(), "uniform data: normal panel");
        crate::nus::resample(
            &dir,
            &crate::nus::ResampleNusRequest {
                dir: String::new(),
                input: "test.fid".into(),
                schedule: RESAMPLE_SCHEDULE.into(),
                output: None,
                mask: None,
                pattern: None,
            },
        )
        .unwrap();
        let d = defaults(&dir.join("test.fid"), &req("test.fid")).unwrap();
        assert!(d.resample && d.nus.is_none());
        let d = defaults(&dir.join("nus.fid"), &req("nus.fid")).unwrap();
        assert!(!d.resample && d.nus.is_some());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// The NUS demo's HNCA cut (`spex-conv`'s test data: `fid/`, `mask/`,
    /// `nuslist`) gets NUS mode's `nmr_nus.com`, as nmrDraw writes it.
    #[test]
    fn nus_data_gets_its_nus_script() {
        let dir =
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../spex-conv/tests/data/nus/hnca_cut");
        let fid = dir.join("fid/test%03d.fid");
        let req = ProcessingDefaultsRequest {
            fid: "fid/test%03d.fid".into(),
            script: None,
            pseudo3d: None,
        };
        let d = defaults(&fid, &req).unwrap();
        let nus = d.nus.clone().expect("NUS script");
        assert_eq!(nus.method, ProcNusMethod::Ist);
        let text = emit_nus(&nus).unwrap().text;
        assert_eq!(
            text,
            "#!/bin/csh\nist3D.com -in fid/test%03d.fid -mask mask/test%03d.fid \\\n          \
             -out ist/test%03d.ft3 -xEXTX1 3% -xEXTXN 47% -nusZF \n"
        );
        let back = parse(&text);
        assert_eq!((back.params, back.nus), (None, Some(nus)));

        // Extrapolate off: nmrDraw's own nmr_nus.com for the demo, without
        // its proj3D.tcl line.
        let plan = nus_script(
            &fid,
            &NusScriptRequest {
                fid: "fid/test%03d.fid".into(),
                script: None,
                params: d.params.clone(),
                method: ProcNusMethod::Ist,
                extrapolate: false,
                mask: None,
                sample: None,
                output: None,
                resample: None,
            },
            |s| s == "ist3D.com",
        )
        .unwrap();
        assert_eq!(
            plan.text,
            "#!/bin/csh\nist3D.com -in fid/test%03d.fid -mask mask/test%03d.fid \\\n          \
             -out ist_nonuszf/test%03d.ft3 -xEXTX1 3% -xEXTXN 47% \\\n          \
             -nonusZF -yNUSZF zf=0 -zNUSZF zf=0 \n"
        );
        assert!(plan.available);
        assert_eq!(plan.extrap_args, ["-xEXTX1", "3%", "-xEXTXN", "47%"]);

        // The extrapolation flags make an IST extrapolation script.
        let mut p = d.params.clone();
        p.output = "ist/test%03d.ft3".into();
        p.extrap = Some(ProcExtrapolation {
            method: ProcNusMethod::Rist,
            y_zf: None,
            z_zf: None,
            args: plan.extrap_args.clone(),
            td: Vec::new(),
        });
        let text = emit(&p).unwrap().text;
        assert!(text.contains("ist3D.com -us"), "{text}");
        assert_eq!(parse(&text).params.unwrap().extrap, p.extrap);

        // SMILE takes the header's indirect sizes instead (HNCA: 32 and 64
        // complex increments).
        assert_eq!(plan.extrap_td, [32, 64]);
        p.output = "smile/test%03d.ft3".into();
        p.extrap = Some(ProcExtrapolation {
            method: ProcNusMethod::Smile,
            y_zf: None,
            z_zf: None,
            args: Vec::new(),
            td: plan.extrap_td.clone(),
        });
        let text = emit(&p).unwrap().text;
        assert!(
            text.contains("-xT 64 ") && text.contains("-yT 128 "),
            "{text}"
        );
        assert_eq!(parse(&text).params.unwrap().extrap, p.extrap);
    }

    #[test]
    fn defaults_from_a_golden_fid_emit_and_parse_back() {
        let req = ProcessingDefaultsRequest {
            fid: "2d_hypercomplex.fid".into(),
            script: None,
            pseudo3d: None,
        };
        let d = defaults(&golden("2d_hypercomplex.fid"), &req).unwrap();
        assert_eq!(d.script, "nmrproc.com");
        assert_eq!(d.params.input, "2d_hypercomplex.fid");
        assert!(d.params.z.is_none());
        let text = emit(&d.params).unwrap().text;
        assert!(text.contains("nmrPipe -in 2d_hypercomplex.fid"));
        let back = parse(&text).params.unwrap();
        assert_eq!(back.output, "test.ft2");
        assert_eq!(emit(&back).unwrap().text, text);

        let json = serde_json::to_value(&d).unwrap();
        assert_eq!(json["params"]["x"]["apod"]["window"], "SP");
        assert_eq!(json["params"]["x"]["zf"]["mode"], "zf");
        assert!(json["params"]["exchangeYz"].is_boolean());
        assert!(json["params"]["x"]["apod"]["c"].is_null());

        assert!(json["params"].get("autophase").is_none());

        let mut edited = d.params.clone();
        edited.x.p0 = "not a number".into();
        assert!(matches!(emit(&edited), Err(ServiceError::BadRequest(_))));

        // X P0 `Auto` writes basicFT's -xP0 Auto block and reads back with
        // its options; Auto on Y is refused.
        let mut auto = d.params.clone();
        auto.x.p0 = "Auto".into();
        auto.autophase = Some(ProcAutoPhase {
            mode: Some(ProcAutoPhaseMode::Rms),
            x1: Some("10%".into()),
            ..Default::default()
        });
        let text = emit(&auto).unwrap().text;
        assert!(text.contains("PS -p0 $xP0"));
        assert!(text.contains("basicAutoPhase.com -in 2d_hypercomplex.fid -apMode rms -apx1 10%"));
        let back = parse(&text).params.unwrap();
        assert_eq!(back.x.p0, "Auto");
        assert_eq!(back.autophase, auto.autophase);
        let json = serde_json::to_value(&back).unwrap();
        assert_eq!(json["autophase"]["mode"], "rms");
        assert_eq!(json["autophase"]["x1"], "10%");
        assert!(json["autophase"]["p0First"].is_null());
        let from_json: ProcParams = serde_json::from_value(json).unwrap();
        assert_eq!(from_json, back);
        let mut y_auto = d.params.clone();
        y_auto.y.as_mut().unwrap().p0 = "Auto".into();
        assert!(matches!(emit(&y_auto), Err(ServiceError::BadRequest(_))));
        assert_eq!(parse("nmrPipe -in a -out b\n").params, None);
    }

    #[test]
    fn defaults_cover_1d_and_refuse_pseudo3d_of_2d_data() {
        let req = ProcessingDefaultsRequest {
            fid: "1d_real.ft1".into(),
            script: None,
            pseudo3d: None,
        };
        let d = defaults(&golden("1d_real.ft1"), &req).unwrap();
        assert!(d.params.y.is_none());
        assert_eq!(d.params.output, "test.ft1");
        let json = serde_json::to_value(&d).unwrap();
        assert!(json["params"]["y"].is_null());
        assert_eq!(json["params"]["x"]["sol"], "none");
        let text = emit(&d.params).unwrap().text;
        assert_eq!(parse(&text).params.unwrap().y, None);

        let req = ProcessingDefaultsRequest {
            fid: "2d_hypercomplex.fid".into(),
            script: None,
            pseudo3d: Some(true),
        };
        assert!(matches!(
            defaults(&golden("2d_hypercomplex.fid"), &req),
            Err(ServiceError::BadRequest(_))
        ));
    }

    #[test]
    fn parameter_files_are_read_and_written() {
        let dir = std::env::temp_dir().join(format!("spex-parm-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let fid = golden("2d_hypercomplex.fid");
        let parm = dir.join("procParm.txt");

        let req = ProcessingDefaultsRequest {
            fid: "2d_hypercomplex.fid".into(),
            script: None,
            pseudo3d: None,
        };
        let mut params = defaults(&fid, &req).unwrap().params;
        params.y.as_mut().unwrap().ft.neg = true;
        params.y.as_mut().unwrap().lp = Some(ProcLp {
            mode: Some(ProcLpMode::B),
            pred: None,
            ord: Some(12),
        });
        let written = write_parm(
            &fid,
            &parm,
            &ProcParmWriteRequest {
                path: "procParm.txt".into(),
                fid: "2d_hypercomplex.fid".into(),
                params: params.clone(),
                ft_script: "nmrproc.com".into(),
                nus: None,
            },
        )
        .unwrap();
        assert!(written.notes.is_empty(), "{:?}", written.notes);
        assert!(written.text.contains("yLP_VAL         2 b\n"));
        assert_eq!(std::fs::read_to_string(&parm).unwrap(), written.text);

        let loaded = read_parm(
            &fid,
            &parm,
            &ProcParmReadRequest {
                path: "procParm.txt".into(),
                fid: "2d_hypercomplex.fid".into(),
                script: None,
                pseudo3d: None,
            },
        )
        .unwrap();
        assert_eq!(loaded.ft_script.as_deref(), Some("nmrproc.com"));
        // nmrDraw renames the output when LP is on.
        assert_eq!(loaded.params.output, "lp.ft2");
        let mut want = params.clone();
        want.output = "lp.ft2".into();
        assert_eq!(loaded.params, want);
        let json = serde_json::to_value(&loaded).unwrap();
        assert_eq!(json["params"]["y"]["lp"]["mode"], "b");
        assert_eq!(json["ftScript"], "nmrproc.com");
        assert!(
            loaded.nus.is_none(),
            "a normal panel's file has no NUS keys"
        );

        let bad = ProcParmWriteRequest {
            path: "procParm.txt".into(),
            fid: "2d_hypercomplex.fid".into(),
            params: params.clone(),
            ft_script: "../x.com".into(),
            nus: None,
        };
        assert!(matches!(
            write_parm(&fid, &parm, &bad),
            Err(ServiceError::BadRequest(_))
        ));
        std::fs::write(&parm, "xSOL 7 What\n").unwrap();
        let err = read_parm(
            &fid,
            &parm,
            &ProcParmReadRequest {
                path: "procParm.txt".into(),
                fid: "2d_hypercomplex.fid".into(),
                script: None,
                pseudo3d: None,
            },
        );
        assert!(matches!(err, Err(ServiceError::BadRequest(_))));

        // NUS mode's Save Parameters: NUS_FLAG, NUS_RECON_VAL, nusScriptName;
        // the normal panel then turns NUS_FLAG off again.
        std::fs::remove_file(&parm).unwrap();
        let nus = |nus| ProcParmWriteRequest {
            path: "procParm.txt".into(),
            fid: "2d_hypercomplex.fid".into(),
            params: params.clone(),
            ft_script: "nmr_ft.com".into(),
            nus,
        };
        let w = write_parm(
            &fid,
            &parm,
            &nus(Some(ProcParmNus {
                method: ProcNusMethod::Smile,
                script: "my_nus.com".into(),
                extrapolate: false,
            })),
        )
        .unwrap();
        let back = pp::NusParm::read(&pp::ProcParm::parse(&w.text).unwrap()).unwrap();
        assert!(back.nus);
        assert_eq!(back.method, NusMethod::Smile);
        assert_eq!(back.script, "my_nus.com");
        assert!(w.text.contains("NUS_RECON_VAL"));
        // Read Parameters gives them back (P1-33): method, Extrapolate, script.
        let read_req = ProcParmReadRequest {
            path: "procParm.txt".into(),
            fid: "2d_hypercomplex.fid".into(),
            script: None,
            pseudo3d: None,
        };
        let loaded = read_parm(&fid, &parm, &read_req).unwrap();
        assert_eq!(
            loaded.nus,
            Some(ProcParmNus {
                method: ProcNusMethod::Smile,
                script: "my_nus.com".into(),
                extrapolate: false,
            })
        );
        let json = serde_json::to_value(&loaded).unwrap();
        assert_eq!(
            json["nus"],
            serde_json::json!({"method": "smile", "script": "my_nus.com", "extrapolate": false})
        );
        let w = write_parm(&fid, &parm, &nus(None)).unwrap();
        let back = pp::NusParm::read(&pp::ProcParm::parse(&w.text).unwrap()).unwrap();
        assert!(!back.nus);
        assert!(read_parm(&fid, &parm, &read_req).unwrap().nus.is_none());
        assert_eq!(back.script, "my_nus.com", "kept from the file");
        let bad = nus(Some(ProcParmNus {
            method: ProcNusMethod::Ist,
            script: "a/b.com".into(),
            extrapolate: true,
        }));
        assert!(matches!(
            write_parm(&fid, &parm, &bad),
            Err(ServiceError::BadRequest(_))
        ));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
