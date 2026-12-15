//! `nmrproc.com` processing scripts in `basicFT2.com` / `basicFT3.com` form
//! (`spex_runner::proc_script`): defaults from a FID, emit and parse.
//!
//! `spex_runner::proc_script::ProcParams` is plain data without schema
//! derives, so the API mirrors it here with camelCase fields and converts
//! both ways without loss. Numbers stay the text written in the script.
//! A P0 of `Auto` (X only) is the panel's text for `Phase::Auto`, as in
//! nmrDraw's field.

use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};
use spex_core::fdata::PhysicalAxis;
use spex_core::storage::Spectrum;
use spex_runner::RunnerError;
use spex_runner::proc_script as ps;

use crate::ServiceError;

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

/// `LP [-fb] [-pred N] [-ord N]` (indirect axes).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ProcLp {
    pub fb: bool,
    pub pred: Option<u32>,
    pub ord: Option<u32>,
}

/// Processing of one axis, in stage order.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ProcAxis {
    /// `SOL` (direct axis only).
    pub sol: bool,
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
    /// 3D: plane to analyse (`-apzPlane`, or `-apyPlane` with `xz`); `null`
    /// is plane 1.
    pub plane: Option<u32>,
}

/// A `basicFT2.com` (2D) or `basicFT3.com` (3D, `z` set) processing script.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ProcParams {
    /// FID file or `%03d` template, relative to the script's directory.
    pub input: String,
    /// Output file (2D) or `%03d` template (3D).
    pub output: String,
    pub x: ProcAxis,
    pub y: ProcAxis,
    pub z: Option<ProcAxis>,
    /// 3D: template the XY pass writes and the Z pass reads (`ft2/…`).
    pub intermediate: Option<String>,
    /// 3D: write the result with Y and Z exchanged (`basicFT3.com -yz`).
    pub exchange_yz: bool,
    /// `basicAutoPhase.com` options, used while `x.p0` is `Auto` (absent:
    /// all defaults) and ignored otherwise.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "specta", specta(optional))]
    pub autophase: Option<ProcAutoPhase>,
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
}

/// `basicFT`'s defaults for a FID.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ProcessingDefaults {
    pub params: ProcParams,
    /// The script path, in the same form as the request's `fid`.
    pub script: String,
    /// What the defaults could not cover (NUS, a real Z axis ...).
    pub notes: Vec<String>,
}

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
            sol: a.sol,
            lp: a.lp.map(|l| ProcLp {
                fb: l.fb,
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
            sol: a.sol,
            lp: a.lp.map(|l| ps::LinearPrediction {
                fb: l.fb,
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
            y: p.y.into(),
            z: p.z.map(Into::into),
            intermediate: p.intermediate,
            exchange_yz: p.exchange_yz,
            autophase: p.autophase.map(Into::into),
        }
    }
}

impl From<ProcParams> for ps::ProcParams {
    fn from(p: ProcParams) -> Self {
        Self {
            input: p.input,
            output: p.output,
            x: p.x.into(),
            y: p.y.into(),
            z: p.z.map(Into::into),
            intermediate: p.intermediate,
            exchange_yz: p.exchange_yz,
            autophase: p.autophase.map(Into::into),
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
            dir.display().to_string()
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
    let info = ps::FidInfo {
        ndim: h.dim_count(),
        x_label: h.label(PhysicalAxis::X)?,
    };
    let input = input.to_string_lossy().into_owned();
    let params = ps::ProcParams::defaults(&info, &input).map_err(bad_request)?;

    let mut notes = Vec::new();
    if info.ndim == 3 && !h.is_complex(PhysicalAxis::Z) {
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
    if data_dir.join("nuslist").is_file() {
        notes.push(
            "This dataset has a nuslist: NUS reconstruction (nusPipe SMILE, IST) is not \
             supported yet, so these defaults process the zero-filled data with plain FT."
                .to_string(),
        );
    }
    Ok(ProcessingDefaults {
        params: params.into(),
        script: script.to_string_lossy().into_owned(),
        notes,
    })
}

/// Renders the script for (edited) parameters.
pub fn emit(params: &ProcParams) -> Result<ProcScriptText, ServiceError> {
    let text = ps::emit(&params.clone().into()).map_err(bad_request)?;
    Ok(ProcScriptText { text })
}

/// Reads a script back into parameters, or `null` when it is not in
/// basicFT form.
pub fn parse(text: &str) -> ParsedProcScript {
    ParsedProcScript {
        params: ps::parse(text).map(Into::into),
    }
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
            layout(fid, script).map(|(s, i)| (s.display().to_string(), i.display().to_string()))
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

    #[test]
    fn defaults_from_a_golden_fid_emit_and_parse_back() {
        let req = ProcessingDefaultsRequest {
            fid: "2d_hypercomplex.fid".into(),
            script: None,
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
        y_auto.y.p0 = "Auto".into();
        assert!(matches!(emit(&y_auto), Err(ServiceError::BadRequest(_))));
        assert_eq!(parse("nmrPipe -in a -out b\n").params, None);
    }

    #[test]
    fn defaults_refuse_a_spectrum_that_is_not_2d_or_3d() {
        let req = ProcessingDefaultsRequest {
            fid: "1d_real.ft1".into(),
            script: None,
        };
        assert!(matches!(
            defaults(&golden("1d_real.ft1"), &req),
            Err(ServiceError::BadRequest(_))
        ));
    }
}
