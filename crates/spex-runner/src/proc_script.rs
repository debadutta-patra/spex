//! Processing-script model in NMRPipe's `basicFT2.com` / `basicFT3.com` form.
//!
//! [`ProcParams`] holds the options of those two generators (per axis: SOL,
//! window, first-point scale, zero fill, FT flags, phase, extract, baseline,
//! linear prediction; then the 3D layout). [`ProcParams::defaults`] derives
//! them from the FID header the way `basicFT` does, [`emit`] writes the
//! script with the same stages and flags, and [`parse`] reads back a script
//! of that form (anything else is `None`: the script was edited by hand).
//!
//! Numbers are kept as the text written in the script (`0.50` stays
//! `0.50`), so a script read with [`parse`] and written again with [`emit`]
//! is unchanged. Every number is checked before it reaches a script.
//!
//! The script runs only allowed 64-bit tools: `nmrPipe` for 2D, and
//! `xyz2pipe … | pipe2xyz` for 3D (invariant 1). An X-axis P0 of
//! [`Phase::Auto`] adds `basicFT`'s `-xP0 Auto` block: `set xP0 =
//! (`basicAutoPhase.com …`)` between two `nmrPrintf` lines, and `PS -p0
//! $xP0` (ticket `P1-20`; the runner resolves the NMRPipe scripts it calls,
//! see `env::SCRIPT_TOOLS`). Not modelled, because they need programs spex
//! does not run or a different script shape:
//! NUS reconstruction (`nusPipe` SMILE, IST, NESTA, hmsIST), `-inv` LP mode, pseudo-3D, magnitude mode
//! (`MC`), the `-xPREFT`/`-xPOSTFT`/extra-baseline hooks, `rescale.com`,
//! `sethdr.com` titles and the `/bin/rm` clean-up of the 3D intermediate
//! (spex writes `basicFT3.com -noclean`'s form and keeps it).

use crate::RunnerError;
use crate::script_ast::{ComScript, Pipeline, Stage, csh_quote};

/// Window function: `SP` (sine bell) or an `APOD -qName` window.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Window {
    /// `SP -off -end -pow` (q1, q2, q3).
    Sp,
    /// Exponential: q1 = line broadening (Hz).
    Em,
    /// Lorentz-to-Gauss: q1 = inverse exponential, q2 = Gaussian (Hz), q3 = centre.
    Gm,
    /// Modified Gaussian.
    Gmb,
    /// Trapezoid.
    Tm,
    /// Triangle.
    Tri,
    /// J-modulation.
    Jmod,
}

impl Window {
    pub const ALL: [Window; 7] = [
        Window::Sp,
        Window::Em,
        Window::Gm,
        Window::Gmb,
        Window::Tm,
        Window::Tri,
        Window::Jmod,
    ];

    /// NMRPipe's name (`SP`, `EM`, ...).
    pub fn name(self) -> &'static str {
        match self {
            Window::Sp => "SP",
            Window::Em => "EM",
            Window::Gm => "GM",
            Window::Gmb => "GMB",
            Window::Tm => "TM",
            Window::Tri => "TRI",
            Window::Jmod => "JMOD",
        }
    }

    pub fn from_name(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|w| w.name() == name)
    }
}

/// Apodization stage. `SP` writes `SP -off q1 -end q2 -pow q3`; any other
/// window writes `APOD -qName W -q1 -q2 -q3`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Apod {
    pub window: Window,
    pub q1: String,
    pub q2: String,
    pub q3: String,
    /// Extra exponential line broadening (`-elb`, Hz).
    pub elb: String,
    /// Extra Gaussian broadening (`-glb`, Hz).
    pub glb: String,
    /// Gaussian offset (`-goff`); `SP` omits it when it is `0.0`.
    pub goff: String,
    /// First-point scale (`-c`). `None` is `basicFT`'s `Auto`: 0.5, or 1.0
    /// when |P1| is 10 or more.
    pub c: Option<String>,
}

/// How `ZF` sizes the data.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ZfMode {
    /// `-zf N`: double the size N times.
    Zf,
    /// `-size N`: final complex size.
    Size,
    /// `-pad N`: add N points.
    Pad,
}

/// `ZF` stage.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ZeroFill {
    pub mode: ZfMode,
    pub count: u32,
    /// `-auto`: round up to a power of two.
    pub auto: bool,
}

/// `FT` flags.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct FtOptions {
    pub neg: bool,
    pub alt: bool,
    pub auto: bool,
}

/// `EXT -x1 -xn [-sw]` on the direct axis.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Extract {
    /// First point: a number with an optional `%`, `ppm`, `Hz` or `pts` unit.
    pub x1: String,
    pub xn: String,
    /// `-sw`: adjust the spectral width and origin.
    pub sw: bool,
}

/// `POLY -auto [-ord N]` baseline correction.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Baseline {
    pub ord: Option<u32>,
}

/// `LP [-fb] [-pred N] [-ord N]` before the window of an indirect axis.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct LinearPrediction {
    /// Forward-backward (`-fb`) instead of forward only.
    pub fb: bool,
    pub pred: Option<u32>,
    pub ord: Option<u32>,
}

/// Zero-order phase: a value, or `Auto` (`basicFT`'s `-xP0 Auto`, X only).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Phase {
    /// Degrees, as written.
    Value(String),
    /// Found by `basicAutoPhase.com` when the script runs (`PS -p0 $xP0`).
    Auto,
}

impl Phase {
    /// The panel's text: the value, or `Auto`.
    pub fn text(&self) -> &str {
        match self {
            Phase::Value(v) => v,
            Phase::Auto => AUTO,
        }
    }

    /// `Auto` (any case) is [`Phase::Auto`]; anything else is a value.
    pub fn from_text(s: &str) -> Self {
        if s.eq_ignore_ascii_case(AUTO) {
            Phase::Auto
        } else {
            Phase::Value(s.to_string())
        }
    }

    pub fn is_auto(&self) -> bool {
        matches!(self, Phase::Auto)
    }
}

impl From<&str> for Phase {
    fn from(s: &str) -> Self {
        Phase::from_text(s)
    }
}

impl From<String> for Phase {
    fn from(s: String) -> Self {
        Phase::from_text(&s)
    }
}

/// `basicAutoPhase.com -apMode`: the phase metric `phaseNMR` optimises.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AutoPhaseMode {
    /// Minimise the sum of negative values (the default).
    SumNeg,
    Sum,
    Min,
    Max,
    Rms,
    Balance,
}

impl AutoPhaseMode {
    pub const ALL: [AutoPhaseMode; 6] = [
        AutoPhaseMode::SumNeg,
        AutoPhaseMode::Sum,
        AutoPhaseMode::Min,
        AutoPhaseMode::Max,
        AutoPhaseMode::Rms,
        AutoPhaseMode::Balance,
    ];

    pub fn name(self) -> &'static str {
        match self {
            AutoPhaseMode::SumNeg => "sumNeg",
            AutoPhaseMode::Sum => "sum",
            AutoPhaseMode::Min => "min",
            AutoPhaseMode::Max => "max",
            AutoPhaseMode::Rms => "rms",
            AutoPhaseMode::Balance => "balance",
        }
    }

    pub fn from_name(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|m| m.name() == name)
    }
}

/// The `basicAutoPhase.com` options of an `-xP0 Auto` script. `None`
/// leaves an option at `basicAutoPhase.com`'s default and out of the
/// script. Coordinates take `pts`, `Hz`, `ppm` or `%`.
///
/// `basicFT` writes the `-apArgs` options in the order given; spex writes
/// them in this struct's order (that of `basicAutoPhase.com -help`), then
/// the 3D plane, then `-apxP1 -apyP0 -apyP1 -apyFTARG` (from the axes) and
/// `-apOrd`.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct AutoPhaseArgs {
    /// `-apOrd`: temporary baseline order at each trial phase, `-1` for none
    /// (`basicFT`'s `-apOrd None`). Always written; default 0.
    pub ord: i32,
    /// `-apMode` (default `sumNeg`).
    pub mode: Option<AutoPhaseMode>,
    /// `-apx1`/`-apxn`: X analysis region (default 15%–45% for `HN*` X
    /// labels, else 55%–95%).
    pub x1: Option<String>,
    pub xn: Option<String>,
    /// `-apy1`/`-apyn`: Y analysis region (default 33%–66%).
    pub y1: Option<String>,
    pub yn: Option<String>,
    /// `-apBDX`: edge width for `balance` (default 0.1ppm).
    pub bdx: Option<String>,
    /// `-apxELB -apxGLB -apyELB -apyGLB`: extra interim broadening, Hz.
    pub x_elb: Option<String>,
    pub x_glb: Option<String>,
    pub y_elb: Option<String>,
    pub y_glb: Option<String>,
    /// `-apWindow`: automatic baseline window (default 8 points).
    pub window: Option<String>,
    /// `-apbx1`/`-apbxn`: a signal-free region; the baseline becomes its mean.
    pub bx1: Option<String>,
    pub bxn: Option<String>,
    /// `-apsx1`/`-apsxn`: a solvent band zeroed before the search.
    pub sx1: Option<String>,
    pub sxn: Option<String>,
    /// `-apxP0First -apxP0Last -apxP0Step` (default -200, 200, 1).
    pub p0_first: Option<String>,
    pub p0_last: Option<String>,
    pub p0_step: Option<String>,
    /// 3D only: phase on the XZ plane (`basicFT3.com -apxz`), with the Z
    /// axis's phase and FT flags, instead of the XY plane.
    pub xz: bool,
    /// 3D only: the plane to analyse, `-apzPlane` (XY) or `-apyPlane` (XZ);
    /// `None` is plane 1.
    pub plane: Option<u32>,
}

/// `(flag, field, kind)` of every optional `basicAutoPhase.com` option, in
/// the order spex writes them: `ap_options!(&self)` or `ap_options!(&mut self)`.
macro_rules! ap_options {
    ($($r:tt)+) => {
        [
            ("-apx1", $($r)+.x1, ApKind::Coord),
            ("-apxn", $($r)+.xn, ApKind::Coord),
            ("-apy1", $($r)+.y1, ApKind::Coord),
            ("-apyn", $($r)+.yn, ApKind::Coord),
            ("-apBDX", $($r)+.bdx, ApKind::Coord),
            ("-apxELB", $($r)+.x_elb, ApKind::Num),
            ("-apxGLB", $($r)+.x_glb, ApKind::Num),
            ("-apyELB", $($r)+.y_elb, ApKind::Num),
            ("-apyGLB", $($r)+.y_glb, ApKind::Num),
            ("-apWindow", $($r)+.window, ApKind::Coord),
            ("-apbx1", $($r)+.bx1, ApKind::Coord),
            ("-apbxn", $($r)+.bxn, ApKind::Coord),
            ("-apsx1", $($r)+.sx1, ApKind::Coord),
            ("-apsxn", $($r)+.sxn, ApKind::Coord),
            ("-apxP0First", $($r)+.p0_first, ApKind::Num),
            ("-apxP0Last", $($r)+.p0_last, ApKind::Num),
            ("-apxP0Step", $($r)+.p0_step, ApKind::Num),
        ]
    };
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ApKind {
    Num,
    Coord,
}

impl ApKind {
    fn accepts(self, v: &str) -> bool {
        match self {
            ApKind::Num => is_num(v),
            ApKind::Coord => is_coord(v),
        }
    }
}

impl AutoPhaseArgs {
    fn validate(&self, is_3d: bool) -> Result<(), RunnerError> {
        if self.ord < -1 {
            return Err(bad(format!(
                "autophase.ord: {} (use -1 for no baseline, or an order of 0 or more)",
                self.ord
            )));
        }
        for (flag, v, kind) in ap_options!(&self) {
            let Some(v) = v else { continue };
            let key = format!("autophase {flag}");
            match kind {
                ApKind::Num => check_num("x", &key, v)?,
                ApKind::Coord => check_coord("x", &key, v)?,
            }
        }
        if self.bx1.is_some() != self.bxn.is_some() {
            return Err(bad("autophase: give both bx1 and bxn, or neither".into()));
        }
        if self.sx1.is_some() != self.sxn.is_some() {
            return Err(bad("autophase: give both sx1 and sxn, or neither".into()));
        }
        if !is_3d && (self.xz || self.plane.is_some()) {
            return Err(bad(
                "autophase: xz and plane apply to 3D scripts only".into()
            ));
        }
        if self.plane == Some(0) {
            return Err(bad("autophase.plane counts from 1".into()));
        }
        Ok(())
    }
}

/// Processing of one axis, in stage order.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AxisProc {
    /// `SOL` solvent filter (direct axis only).
    pub sol: bool,
    /// Linear prediction (indirect axes only).
    pub lp: Option<LinearPrediction>,
    pub apod: Apod,
    pub zf: ZeroFill,
    pub ft: FtOptions,
    /// `PS -p0`: degrees as written, or `Auto` (X only).
    pub p0: Phase,
    /// `PS -p1`.
    pub p1: String,
    /// `EXT` (direct axis only).
    pub ext: Option<Extract>,
    /// `POLY` baseline. On X it runs last, after the indirect axes.
    pub baseline: Option<Baseline>,
}

/// A `basicFT2.com` (2D) or `basicFT3.com` (3D) processing script.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProcParams {
    /// FID path or `%03d` template, as written in the script.
    pub input: String,
    /// Output file (2D) or `%03d` template (3D).
    pub output: String,
    pub x: AxisProc,
    pub y: AxisProc,
    /// Third axis; `Some` makes a 3D script.
    pub z: Option<AxisProc>,
    /// 3D only: the template the XY pass writes and the Z pass reads
    /// (`basicFT3.com -ft2`).
    pub intermediate: Option<String>,
    /// 3D only: write the result with Y and Z exchanged (`basicFT3.com -yz`,
    /// `pipe2xyz -y`).
    pub exchange_yz: bool,
    /// `basicAutoPhase.com` options, used when `x.p0` is [`Phase::Auto`]
    /// (`None` there means all defaults) and ignored otherwise.
    pub autophase: Option<AutoPhaseArgs>,
}

/// What the defaults need from the FID header.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FidInfo {
    /// `FDDIMCOUNT`.
    pub ndim: usize,
    /// `NDLABEL` of the current X axis.
    pub x_label: String,
}

/// `basicFT2.com`'s default output.
pub const DEFAULT_OUTPUT_2D: &str = "test.ft2";
/// `basicFT3.com`'s default output.
pub const DEFAULT_OUTPUT_3D: &str = "ft/test%03d.ft3";
/// `basicFT3.com`'s default intermediate (`-ft2`).
pub const DEFAULT_INTERMEDIATE_3D: &str = "ft2/test%05d.ft2";

const ZERO: &str = "0.0";
const AUTO: &str = "Auto";

impl Apod {
    fn sp(off: &str, end: &str, pow: &str) -> Self {
        Apod {
            window: Window::Sp,
            q1: off.into(),
            q2: end.into(),
            q3: pow.into(),
            elb: ZERO.into(),
            glb: ZERO.into(),
            goff: ZERO.into(),
            c: None,
        }
    }
}

impl AxisProc {
    fn indirect(off: &str) -> Self {
        AxisProc {
            sol: false,
            lp: None,
            apod: Apod::sp(off, "0.95", "1"),
            zf: ZeroFill {
                mode: ZfMode::Zf,
                count: 1,
                auto: true,
            },
            ft: FtOptions::default(),
            p0: Phase::Value(ZERO.into()),
            p1: ZERO.into(),
            ext: None,
            baseline: None,
        }
    }

    /// First-point scale as written: the explicit value, or `basicFT`'s
    /// `Auto` rule on P1.
    pub fn first_point_scale(&self) -> String {
        match &self.apod.c {
            Some(c) => c.clone(),
            None => {
                let p1: f64 = self.p1.parse().unwrap_or(0.0);
                if p1.abs() < 10.0 { "0.5" } else { "1.0" }.into()
            }
        }
    }
}

impl ProcParams {
    /// `basicFT`'s defaults for a FID: SOL, `EXT -x1 3% -xn 47%` and a final
    /// `POLY -auto` only when the direct axis is 1H-detected (`HN*` label),
    /// `SP` power 2 on X and 1 on Y/Z, one zero fill with `-auto`, no phase.
    pub fn defaults(info: &FidInfo, input: &str) -> Result<Self, RunnerError> {
        let hn = info.x_label.starts_with("HN");
        let x = AxisProc {
            sol: hn,
            lp: None,
            apod: Apod::sp("0.5", "0.95", "2"),
            zf: ZeroFill {
                mode: ZfMode::Zf,
                count: 1,
                auto: true,
            },
            ft: FtOptions::default(),
            p0: Phase::Value(ZERO.into()),
            p1: ZERO.into(),
            ext: Some(Extract {
                x1: if hn { "3%" } else { "0%" }.into(),
                xn: if hn { "47%" } else { "100%" }.into(),
                sw: true,
            }),
            baseline: hn.then_some(Baseline::default()),
        };
        match info.ndim {
            2 => Ok(ProcParams {
                input: input.into(),
                output: DEFAULT_OUTPUT_2D.into(),
                x,
                y: AxisProc::indirect("0.5"),
                z: None,
                intermediate: None,
                exchange_yz: false,
                autophase: None,
            }),
            // basicFT3.com writes its indirect-axis offsets as `0.50`.
            3 => Ok(ProcParams {
                input: input.into(),
                output: DEFAULT_OUTPUT_3D.into(),
                x,
                y: AxisProc::indirect("0.50"),
                z: Some(AxisProc::indirect("0.50")),
                intermediate: Some(DEFAULT_INTERMEDIATE_3D.into()),
                exchange_yz: false,
                autophase: None,
            }),
            n => Err(RunnerError::Script(format!(
                "processing scripts cover 2D and 3D data; this FID has {n} dimension(s)"
            ))),
        }
    }

    pub fn is_3d(&self) -> bool {
        self.z.is_some()
    }

    /// Checks every value that reaches the script.
    pub fn validate(&self) -> Result<(), RunnerError> {
        check_path("input", &self.input)?;
        check_path("output", &self.output)?;
        let axes: Vec<(&str, &AxisProc)> = [("x", &self.x), ("y", &self.y)]
            .into_iter()
            .chain(self.z.as_ref().map(|z| ("z", z)))
            .collect();
        for (name, a) in axes {
            let direct = name == "x";
            if a.sol && !direct {
                return Err(bad(format!("{name}: SOL applies to the direct axis only")));
            }
            if a.ext.is_some() && !direct {
                return Err(bad(format!("{name}: EXT applies to the direct axis only")));
            }
            if a.lp.is_some() && direct {
                return Err(bad("x: LP applies to indirect axes only".into()));
            }
            match &a.p0 {
                Phase::Value(v) => check_num(name, "p0", v)?,
                Phase::Auto if direct => {}
                Phase::Auto => {
                    return Err(bad(format!(
                        "{name}.p0: Auto applies to the direct (X) axis only"
                    )));
                }
            }
            let ap = &a.apod;
            for (k, v) in [
                ("q1", &ap.q1),
                ("q2", &ap.q2),
                ("q3", &ap.q3),
                ("elb", &ap.elb),
                ("glb", &ap.glb),
                ("goff", &ap.goff),
                ("p1", &a.p1),
            ] {
                check_num(name, k, v)?;
            }
            if let Some(c) = &ap.c {
                check_num(name, "c", c)?;
            }
            if let Some(e) = &a.ext {
                check_coord(name, "x1", &e.x1)?;
                check_coord(name, "xn", &e.xn)?;
            }
        }
        match (&self.z, &self.intermediate) {
            (Some(_), Some(t)) => {
                check_path("intermediate", t)?;
                for (k, v) in [("intermediate", t), ("output", &self.output)] {
                    if !v.contains('%') {
                        return Err(bad(format!(
                            "3D {k} must be a file template such as ft/test%03d.ft3"
                        )));
                    }
                }
                if t == &self.output || t == &self.input {
                    return Err(bad(
                        "3D intermediate must differ from input and output".into()
                    ));
                }
            }
            (Some(_), None) => return Err(bad("3D scripts need an intermediate template".into())),
            (None, Some(_)) => return Err(bad("intermediate applies to 3D scripts only".into())),
            (None, None) if self.exchange_yz => {
                return Err(bad("exchangeYz applies to 3D scripts only".into()));
            }
            (None, None) => {}
        }
        if self.x.p0.is_auto()
            && let Some(ap) = &self.autophase
        {
            ap.validate(self.is_3d())?;
        }
        Ok(())
    }

    /// The `basicAutoPhase.com` options in effect (defaults when unset).
    pub fn autophase_args(&self) -> AutoPhaseArgs {
        self.autophase.clone().unwrap_or_default()
    }
}

fn bad(msg: String) -> RunnerError {
    RunnerError::Script(msg)
}

/// A decimal number (digits, sign, point, exponent only).
fn is_num(s: &str) -> bool {
    !s.is_empty()
        && s.bytes()
            .all(|c| c.is_ascii_digit() || b"+-.eE".contains(&c))
        && s.parse::<f64>().is_ok_and(f64::is_finite)
}

/// An `EXT` coordinate: a number with an optional unit.
fn is_coord(s: &str) -> bool {
    let n = ["%", "ppm", "Hz", "pts"]
        .iter()
        .find_map(|u| s.strip_suffix(u))
        .unwrap_or(s);
    is_num(n)
}

fn check_num(axis: &str, key: &str, v: &str) -> Result<(), RunnerError> {
    if is_num(v) {
        Ok(())
    } else {
        Err(bad(format!("{axis}.{key}: {v:?} is not a number")))
    }
}

fn check_coord(axis: &str, key: &str, v: &str) -> Result<(), RunnerError> {
    if is_coord(v) {
        Ok(())
    } else {
        Err(bad(format!(
            "{axis}.{key}: {v:?} is not a number with an optional %, ppm, Hz or pts unit"
        )))
    }
}

fn check_path(key: &str, v: &str) -> Result<(), RunnerError> {
    if v.trim().is_empty() || v.chars().any(char::is_control) {
        Err(bad(format!("{key}: {v:?} is not a usable path")))
    } else {
        Ok(())
    }
}

// ---------------------------------------------------------------- emit

fn apod_args(a: &AxisProc) -> String {
    let ap = &a.apod;
    let c = a.first_point_scale();
    match ap.window {
        Window::Sp if ap.goff == ZERO => format!(
            "SP -off {} -end {} -pow {} -elb {} -glb {} -c {c}",
            ap.q1, ap.q2, ap.q3, ap.elb, ap.glb
        ),
        Window::Sp => format!(
            "SP -off {} -end {} -pow {} -elb {} -glb {} -goff {} -c {c}",
            ap.q1, ap.q2, ap.q3, ap.elb, ap.glb, ap.goff
        ),
        w => format!(
            "APOD -qName {} -q1 {} -q2 {} -q3 {} -elb {} -glb {} -goff {} -c {c}",
            w.name(),
            ap.q1,
            ap.q2,
            ap.q3,
            ap.elb,
            ap.glb,
            ap.goff
        ),
    }
}

fn zf_args(z: &ZeroFill) -> String {
    let flag = match z.mode {
        ZfMode::Zf => "-zf",
        ZfMode::Size => "-size",
        ZfMode::Pad => "-pad",
    };
    let auto = if z.auto { " -auto" } else { "" };
    format!("ZF {flag} {}{auto}", z.count)
}

fn ft_args(f: &FtOptions, verb: bool) -> String {
    let mut s = String::from("FT");
    for (on, flag) in [(f.neg, " -neg"), (f.alt, " -alt"), (f.auto, " -auto")] {
        if on {
            s.push_str(flag);
        }
    }
    if verb {
        s.push_str(" -verb");
    }
    s
}

/// `basicFT`'s `-yFTARG` text for `basicAutoPhase.com -apyFTARG`: `None`,
/// or the flags joined by commas (`neg,alt`).
fn ft_arg(f: &FtOptions) -> String {
    let on: Vec<&str> = [(f.neg, "neg"), (f.alt, "alt"), (f.auto, "auto")]
        .into_iter()
        .filter_map(|(on, n)| on.then_some(n))
        .collect();
    if on.is_empty() {
        "None".into()
    } else {
        on.join(",")
    }
}

fn parse_ft_arg(s: &str) -> Option<FtOptions> {
    let mut f = FtOptions::default();
    if s == "None" {
        return Some(f);
    }
    for part in s.split(',') {
        let flag = match part {
            "neg" => &mut f.neg,
            "alt" => &mut f.alt,
            "auto" => &mut f.auto,
            _ => return None,
        };
        if *flag {
            return None;
        }
        *flag = true;
    }
    Some(f)
}

/// The shell variable `basicFT` sets to the auto-phase result.
const XP0_VAR: &str = "$xP0";
/// `nmrPrintf` text before and after the auto-phase run, as written in the
/// script (with csh's `\n`). The runner reports the second line's value.
const AUTOPHASE_START: &str = "Auto-Phase ...\\n\\n";
const AUTOPHASE_RESULT: &str = "Auto-Phase xP0: %.1f\\n\\n";

/// The indirect axis whose phase and FT flags the interim processing uses:
/// Z for `-apxz`, else Y.
fn autophase_y_axis<'a>(p: &'a ProcParams, ap: &AutoPhaseArgs) -> &'a AxisProc {
    match (&p.z, ap.xz) {
        (Some(z), true) => z,
        _ => &p.y,
    }
}

/// `basicAutoPhase.com` and its arguments, as `basicFT2/3.com -xP0 Auto`
/// writes them.
fn autophase_words(p: &ProcParams) -> Vec<String> {
    let ap = p.autophase_args();
    let mut w: Vec<String> = vec![
        "basicAutoPhase.com".into(),
        "-in".into(),
        csh_quote(&p.input),
    ];
    if let Some(m) = ap.mode {
        w.extend(["-apMode".into(), m.name().into()]);
    }
    for (flag, v, _) in ap_options!(&ap) {
        if let Some(v) = v {
            w.extend([flag.to_string(), v.clone()]);
        }
    }
    if let Some(n) = ap.plane {
        let flag = if ap.xz { "-apyPlane" } else { "-apzPlane" };
        w.extend([flag.to_string(), n.to_string()]);
    }
    let y = autophase_y_axis(p, &ap);
    w.extend([
        "-apxP1".into(),
        p.x.p1.clone(),
        "-apyP0".into(),
        y.p0.text().into(),
        "-apyP1".into(),
        y.p1.clone(),
        "-apyFTARG".into(),
        ft_arg(&y.ft),
        "-apOrd".into(),
        ap.ord.to_string(),
    ]);
    if ap.xz {
        w.push("-apxz".into());
    }
    w
}

fn autophase_block(p: &ProcParams) -> String {
    format!(
        "#\n# Auto-phase determination; arguments duplicated later on the\n\
         # basicAutoPhase.com command line ignored:\n\n\
         nmrPrintf \"{AUTOPHASE_START}\"\n\n\
         set xP0 = (`{}`)\n\n\
         nmrPrintf \"{AUTOPHASE_RESULT}\" {XP0_VAR}\n\n",
        autophase_words(p).join(" ")
    )
}

fn poly_args(b: &Baseline) -> String {
    match b.ord {
        Some(n) => format!("POLY -auto -ord {n}"),
        None => "POLY -auto".into(),
    }
}

fn lp_args(lp: &LinearPrediction) -> String {
    let mut s = String::from("LP");
    if lp.fb {
        s.push_str(" -fb");
    }
    if let Some(n) = lp.pred {
        s.push_str(&format!(" -pred {n}"));
    }
    if let Some(n) = lp.ord {
        s.push_str(&format!(" -ord {n}"));
    }
    s
}

/// Pipeline text builder: one `| nmrPipe -fn …` line per stage.
struct Lines(String);

impl Lines {
    fn fun(&mut self, args: &str) {
        self.0.push_str(&format!("| nmrPipe -fn {args} \\\n"));
    }

    /// `[SOL] window ZF FT PS [EXT]` of the direct axis, or
    /// `[LP] window ZF FT PS [POLY]` of an indirect one.
    fn axis(&mut self, a: &AxisProc, ft_verb: bool, direct: bool) {
        if a.sol {
            self.fun("SOL");
        }
        if let Some(lp) = &a.lp {
            self.fun(&lp_args(lp));
        }
        self.fun(&apod_args(a));
        self.fun(&zf_args(&a.zf));
        self.fun(&ft_args(&a.ft, ft_verb));
        let p0 = match &a.p0 {
            Phase::Value(v) => v.as_str(),
            Phase::Auto => XP0_VAR,
        };
        self.fun(&format!("PS -p0 {p0} -p1 {} -di", a.p1));
        if let Some(e) = &a.ext {
            let sw = if e.sw { " -sw" } else { "" };
            self.fun(&format!("EXT -x1 {} -xn {}{sw}", e.x1, e.xn));
        }
        if !direct && let Some(b) = &a.baseline {
            self.fun(&poly_args(b));
        }
    }
}

/// Writes the script, with `basicFT2.com`'s (2D) or `basicFT3.com
/// -noclean`'s (3D) stages and flags.
pub fn emit(p: &ProcParams) -> Result<String, RunnerError> {
    p.validate()?;
    let mut l = Lines(String::from("#!/bin/csh\n\n#\n"));
    match (&p.z, &p.intermediate) {
        (None, _) => {
            l.0.push_str("# Generated by spex in basicFT2.com form.\n#\n\n");
            if p.x.p0.is_auto() {
                l.0.push_str(&autophase_block(p));
            }
            l.0.push_str(&format!("nmrPipe -in {} \\\n", csh_quote(&p.input)));
            l.axis(&p.x, true, true);
            l.fun("TP");
            l.axis(&p.y, true, false);
            l.fun("TP");
            if let Some(b) = &p.x.baseline {
                l.fun(&format!("{} -verb", poly_args(b)));
            }
            l.0.push_str(&format!("  -out {} -ov\n", csh_quote(&p.output)));
        }
        (Some(z), Some(mid)) => {
            l.0.push_str("# Generated by spex in basicFT3.com -noclean form.\n#\n\n");
            if p.x.p0.is_auto() {
                l.0.push_str(&autophase_block(p));
            }
            l.0.push_str(&format!(
                "xyz2pipe -in {} -x -verb \\\n",
                csh_quote(&p.input)
            ));
            l.axis(&p.x, false, true);
            l.fun("TP");
            l.axis(&p.y, false, false);
            l.fun("TP");
            if let Some(b) = &p.x.baseline {
                l.fun(&poly_args(b));
            }
            l.0.push_str(&format!("| pipe2xyz -out {} -x -ov\n\n", csh_quote(mid)));
            l.0.push_str(&format!("xyz2pipe -in {} -z -verb \\\n", csh_quote(mid)));
            l.axis(z, false, false);
            let dim = if p.exchange_yz { "-y" } else { "-z" };
            l.0.push_str(&format!(
                "| pipe2xyz -out {} {dim} -ov\n\n#\n# spex keeps the intermediate {}\n",
                csh_quote(&p.output),
                mid
            ));
        }
        (Some(_), None) => unreachable!("validated"),
    }
    Ok(l.0)
}

// ---------------------------------------------------------------- parse

/// Parsed `-flag value` / `-flag` arguments of one stage.
struct Args<'a> {
    pairs: Vec<(&'a str, Option<&'a str>)>,
}

impl<'a> Args<'a> {
    /// Accepts only the listed flags, each at most once.
    fn new(words: &[&'a str], valued: &[&str], boolean: &[&str]) -> Option<Self> {
        let mut pairs: Vec<(&str, Option<&str>)> = Vec::new();
        let mut it = words.iter();
        while let Some(&w) = it.next() {
            if pairs.iter().any(|(f, _)| *f == w) {
                return None;
            }
            if valued.contains(&w) {
                pairs.push((w, Some(*it.next()?)));
            } else if boolean.contains(&w) {
                pairs.push((w, None));
            } else {
                return None;
            }
        }
        Some(Args { pairs })
    }

    fn val(&self, flag: &str) -> Option<&'a str> {
        self.pairs
            .iter()
            .find(|(f, _)| *f == flag)
            .and_then(|p| p.1)
    }

    fn has(&self, flag: &str) -> bool {
        self.pairs.iter().any(|(f, _)| *f == flag)
    }

    fn num(&self, flag: &str) -> Option<String> {
        self.val(flag).filter(|v| is_num(v)).map(str::to_string)
    }

    fn num_or_zero(&self, flag: &str) -> Option<String> {
        if self.has(flag) {
            self.num(flag)
        } else {
            Some(ZERO.into())
        }
    }

    fn uint(&self, flag: &str) -> Option<Option<u32>> {
        match self.val(flag) {
            None => Some(None),
            Some(v) => v.parse().ok().map(Some),
        }
    }
}

/// An `nmrPipe -fn NAME args…` stage, with any trailing `-out`/`-ov`
/// already removed.
struct Fun<'a> {
    name: &'a str,
    args: Vec<&'a str>,
}

fn fun<'a>(stage: &'a Stage, words: &[&'a str]) -> Option<Fun<'a>> {
    if stage.program_name() != "nmrPipe" || words.first() != Some(&"-fn") {
        return None;
    }
    Some(Fun {
        name: words.get(1)?,
        args: words[2..].to_vec(),
    })
}

/// Cursor over the `-fn` stages of a pipeline.
struct Cursor<'a> {
    funs: Vec<Fun<'a>>,
    i: usize,
}

impl<'a> Cursor<'a> {
    fn peek(&self) -> Option<&Fun<'a>> {
        self.funs.get(self.i)
    }

    fn next_if(&mut self, name: &str) -> Option<&Fun<'a>> {
        if self.peek()?.name == name {
            self.i += 1;
            self.funs.get(self.i - 1)
        } else {
            None
        }
    }

    fn expect(&mut self, name: &str) -> Option<&Fun<'a>> {
        self.next_if(name)
    }

    fn done(&self) -> bool {
        self.i == self.funs.len()
    }

    fn bare(&mut self, name: &str) -> Option<()> {
        self.expect(name).filter(|f| f.args.is_empty()).map(|_| ())
    }

    fn optional_bare(&mut self, name: &str) -> Option<bool> {
        match self.peek() {
            Some(f) if f.name == name => self.bare(name).map(|_| true),
            _ => Some(false),
        }
    }

    fn apod(&mut self) -> Option<Apod> {
        let f = self.peek()?;
        let (window, a) = match f.name {
            "SP" => {
                let a = Args::new(
                    &f.args,
                    &["-off", "-end", "-pow", "-elb", "-glb", "-goff", "-c"],
                    &[],
                )?;
                let q = [a.num("-off")?, a.num("-end")?, a.num("-pow")?];
                (Window::Sp, (q, a))
            }
            "APOD" => {
                let a = Args::new(
                    &f.args,
                    &["-qName", "-q1", "-q2", "-q3", "-elb", "-glb", "-goff", "-c"],
                    &[],
                )?;
                let w = Window::from_name(a.val("-qName")?)?;
                let q = [a.num("-q1")?, a.num("-q2")?, a.num("-q3")?];
                (w, (q, a))
            }
            _ => return None,
        };
        let ([q1, q2, q3], a) = a;
        let apod = Apod {
            window,
            q1,
            q2,
            q3,
            elb: a.num_or_zero("-elb")?,
            glb: a.num_or_zero("-glb")?,
            goff: a.num_or_zero("-goff")?,
            c: Some(a.num("-c")?),
        };
        self.i += 1;
        Some(apod)
    }

    fn zf(&mut self) -> Option<ZeroFill> {
        let f = self.expect("ZF")?;
        let a = Args::new(&f.args, &["-zf", "-size", "-pad"], &["-auto"])?;
        let modes: Vec<(ZfMode, &str)> = [
            (ZfMode::Zf, "-zf"),
            (ZfMode::Size, "-size"),
            (ZfMode::Pad, "-pad"),
        ]
        .into_iter()
        .filter_map(|(m, flag)| a.val(flag).map(|v| (m, v)))
        .collect();
        let [(mode, v)] = modes[..] else {
            return None;
        };
        Some(ZeroFill {
            mode,
            count: v.parse().ok()?,
            auto: a.has("-auto"),
        })
    }

    fn ft(&mut self) -> Option<FtOptions> {
        let f = self.expect("FT")?;
        let a = Args::new(&f.args, &[], &["-neg", "-alt", "-auto", "-verb"])?;
        Some(FtOptions {
            neg: a.has("-neg"),
            alt: a.has("-alt"),
            auto: a.has("-auto"),
        })
    }

    /// `PS -p0 P0 -p1 P1 -di`; `-p0 $xP0` is `Auto`, on the direct axis only.
    fn ps(&mut self, direct: bool) -> Option<(Phase, String)> {
        let f = self.expect("PS")?;
        let a = Args::new(&f.args, &["-p0", "-p1"], &["-di"])?;
        a.has("-di").then_some(())?;
        let p0 = match a.val("-p0")? {
            XP0_VAR if direct => Phase::Auto,
            _ => Phase::Value(a.num("-p0")?),
        };
        Some((p0, a.num("-p1")?))
    }

    fn ext(&mut self) -> Option<Option<Extract>> {
        let Some(f) = self.next_if("EXT") else {
            return Some(None);
        };
        let a = Args::new(&f.args, &["-x1", "-xn"], &["-sw"])?;
        let (x1, xn) = (a.val("-x1")?, a.val("-xn")?);
        (is_coord(x1) && is_coord(xn)).then_some(())?;
        Some(Some(Extract {
            x1: x1.into(),
            xn: xn.into(),
            sw: a.has("-sw"),
        }))
    }

    fn poly(&mut self) -> Option<Option<Baseline>> {
        let Some(f) = self.next_if("POLY") else {
            return Some(None);
        };
        let a = Args::new(&f.args, &["-ord"], &["-auto", "-verb"])?;
        a.has("-auto").then_some(())?;
        Some(Some(Baseline {
            ord: a.uint("-ord")?,
        }))
    }

    fn lp(&mut self) -> Option<Option<LinearPrediction>> {
        let Some(f) = self.next_if("LP") else {
            return Some(None);
        };
        let a = Args::new(&f.args, &["-pred", "-ord"], &["-fb"])?;
        Some(Some(LinearPrediction {
            fb: a.has("-fb"),
            pred: a.uint("-pred")?,
            ord: a.uint("-ord")?,
        }))
    }

    fn direct_axis(&mut self) -> Option<AxisProc> {
        let sol = self.optional_bare("SOL")?;
        let apod = self.apod()?;
        let zf = self.zf()?;
        let ft = self.ft()?;
        let (p0, p1) = self.ps(true)?;
        let ext = self.ext()?;
        Some(AxisProc {
            sol,
            lp: None,
            apod,
            zf,
            ft,
            p0,
            p1,
            ext,
            baseline: None,
        })
    }

    fn indirect_axis(&mut self) -> Option<AxisProc> {
        let lp = self.lp()?;
        let apod = self.apod()?;
        let zf = self.zf()?;
        let ft = self.ft()?;
        let (p0, p1) = self.ps(false)?;
        let baseline = self.poly()?;
        Some(AxisProc {
            sol: false,
            lp,
            apod,
            zf,
            ft,
            p0,
            p1,
            ext: None,
            baseline,
        })
    }
}

fn words(stage: &Stage) -> Vec<&str> {
    stage.args.iter().map(|t| t.value.as_str()).collect()
}

/// Splits `… -out PATH [-ov]` off the end of a stage's words.
fn split_out<'a>(w: &[&'a str]) -> Option<(Vec<&'a str>, &'a str)> {
    let i = w.iter().position(|a| *a == "-out")?;
    let out = *w.get(i + 1)?;
    match &w[i + 2..] {
        [] | ["-ov"] => Some((w[..i].to_vec(), out)),
        _ => None,
    }
}

/// `xyz2pipe -in PATH -x|-z [-verb]` → PATH.
fn xyz_in<'a>(stage: &'a Stage, dim: &str) -> Option<&'a str> {
    if stage.program_name() != "xyz2pipe" {
        return None;
    }
    let w = words(stage);
    let a = Args::new(&w, &["-in"], &[dim, "-verb"])?;
    a.has(dim).then_some(())?;
    a.val("-in")
}

/// `pipe2xyz -out PATH -x|-y|-z [-ov]` → (PATH, dim flag).
fn xyz_out(stage: &Stage) -> Option<(&str, &str)> {
    if stage.program_name() != "pipe2xyz" {
        return None;
    }
    let w = words(stage);
    let a = Args::new(&w, &["-out"], &["-x", "-y", "-z", "-ov"])?;
    let dims: Vec<&str> = ["-x", "-y", "-z"]
        .into_iter()
        .filter(|d| a.has(d))
        .collect();
    let [dim] = dims[..] else { return None };
    Some((a.val("-out")?, dim))
}

fn cursor<'a>(stages: &'a [Stage], last_words: Option<Vec<&'a str>>) -> Option<Cursor<'a>> {
    let n = stages.len();
    let mut funs = Vec::with_capacity(n);
    for (i, s) in stages.iter().enumerate() {
        let w = match (&last_words, i + 1 == n) {
            (Some(lw), true) => lw.clone(),
            _ => words(s),
        };
        funs.push(fun(s, &w)?);
    }
    Some(Cursor { funs, i: 0 })
}

fn parse_2d(pipes: &[Pipeline]) -> Option<ProcParams> {
    let [p] = pipes else {
        return None;
    };
    let (head, rest) = p.stages.split_first()?;
    if head.program_name() != "nmrPipe" {
        return None;
    }
    let input = match &words(head)[..] {
        ["-in", path] => path.to_string(),
        _ => return None,
    };
    let last = rest.last()?;
    let (last_words, output) = split_out(&words(last))?;
    let mut c = cursor(rest, Some(last_words))?;
    let mut x = c.direct_axis()?;
    c.bare("TP")?;
    let y = c.indirect_axis()?;
    c.bare("TP")?;
    x.baseline = c.poly()?;
    c.done().then_some(())?;
    Some(ProcParams {
        input,
        output: output.to_string(),
        x,
        y,
        z: None,
        intermediate: None,
        exchange_yz: false,
        autophase: None,
    })
}

/// `/bin/rm -rf DIR` removing the intermediate's directory (`basicFT3.com`
/// without `-noclean`).
fn is_cleanup(stages: &[Stage], intermediate: &str) -> bool {
    let [s] = stages else { return false };
    let dir = intermediate.rsplit_once('/').map_or("", |(d, _)| d);
    matches!(s.program.value.as_str(), "/bin/rm" | "rm")
        && !dir.is_empty()
        && words(s) == ["-rf", dir]
}

fn parse_3d(pipes: &[Pipeline]) -> Option<ProcParams> {
    let (xy, z) = match pipes {
        [a, b] => (a, b),
        [a, b, c] => {
            let mid = xyz_out(a.stages.last()?)?.0;
            is_cleanup(&c.stages, mid).then_some((a, b))?
        }
        _ => return None,
    };

    let (head, rest) = xy.stages.split_first()?;
    let input = xyz_in(head, "-x")?;
    let (tail, mid_stages) = rest.split_last()?;
    let (mid, "-x") = xyz_out(tail)? else {
        return None;
    };
    let mut c = cursor(mid_stages, None)?;
    let mut x = c.direct_axis()?;
    c.bare("TP")?;
    let y = c.indirect_axis()?;
    c.bare("TP")?;
    x.baseline = c.poly()?;
    c.done().then_some(())?;

    let (head, rest) = z.stages.split_first()?;
    (xyz_in(head, "-z")? == mid).then_some(())?;
    let (tail, z_stages) = rest.split_last()?;
    let (output, dim) = xyz_out(tail)?;
    let exchange_yz = match dim {
        "-z" => false,
        "-y" => true,
        _ => return None,
    };
    let mut c = cursor(z_stages, None)?;
    let zp = c.indirect_axis()?;
    c.done().then_some(())?;

    Some(ProcParams {
        input: input.into(),
        output: output.into(),
        x,
        y,
        z: Some(zp),
        intermediate: Some(mid.into()),
        exchange_yz,
        autophase: None,
    })
}

/// A one-stage `nmrPrintf "TEXT" [ARGS…]` command.
fn is_printf(p: &Pipeline, text: &str, rest: &[&str]) -> bool {
    let [s] = &p.stages[..] else { return false };
    s.program_name() == "nmrPrintf" && words(s).split_first() == Some((&text, rest))
}

/// What the `set xP0 = (`basicAutoPhase.com …`)` line says.
struct AutoPhaseCall {
    input: String,
    args: AutoPhaseArgs,
    x_p1: String,
    y_p0: String,
    y_p1: String,
    y_ft: FtOptions,
}

/// Reads `set xP0 = (`basicAutoPhase.com ARGS…`)`.
fn autophase_call(p: &Pipeline) -> Option<AutoPhaseCall> {
    let [s] = &p.stages[..] else { return None };
    if s.program.value != "set" {
        return None;
    }
    let w = words(s);
    let ["xP0", "=", inner @ ..] = &w[..] else {
        return None;
    };
    let mut inner: Vec<&str> = inner.to_vec();
    let first = inner.first_mut()?;
    *first = first.strip_prefix("(`")?;
    let last = inner.last_mut()?;
    *last = last.strip_suffix("`)")?;
    let inner: Vec<&str> = inner.into_iter().filter(|w| !w.is_empty()).collect();
    let ["basicAutoPhase.com", rest @ ..] = &inner[..] else {
        return None;
    };

    let mut args = AutoPhaseArgs::default();
    let mut valued = vec![
        "-in",
        "-apMode",
        "-apzPlane",
        "-apyPlane",
        "-apxP1",
        "-apyP0",
        "-apyP1",
        "-apyFTARG",
        "-apOrd",
    ];
    valued.extend(ap_options!(&args).map(|(f, _, _)| f));
    let a = Args::new(rest, &valued, &["-apxz"])?;
    args.ord = a.val("-apOrd")?.parse().ok()?;
    args.mode = match a.val("-apMode") {
        Some(m) => Some(AutoPhaseMode::from_name(m)?),
        None => None,
    };
    args.xz = a.has("-apxz");
    let (plane_flag, other) = if args.xz {
        ("-apyPlane", "-apzPlane")
    } else {
        ("-apzPlane", "-apyPlane")
    };
    (!a.has(other)).then_some(())?;
    args.plane = match a.val(plane_flag) {
        Some(v) => Some(v.parse().ok()?),
        None => None,
    };
    for (flag, field, kind) in ap_options!(&mut args) {
        if let Some(v) = a.val(flag) {
            kind.accepts(v).then_some(())?;
            *field = Some(v.to_string());
        }
    }
    Some(AutoPhaseCall {
        input: a.val("-in")?.into(),
        x_p1: a.val("-apxP1")?.into(),
        y_p0: a.val("-apyP0")?.into(),
        y_p1: a.val("-apyP1")?.into(),
        y_ft: parse_ft_arg(a.val("-apyFTARG")?)?,
        args,
    })
}

/// Splits `basicFT`'s auto-phase block off the front of a script: the
/// `set xP0` line, with or without its two `nmrPrintf` lines.
fn split_autophase(pipes: &[Pipeline]) -> Option<(Option<AutoPhaseCall>, &[Pipeline])> {
    let mut rest = pipes;
    let started = rest
        .first()
        .is_some_and(|p| is_printf(p, AUTOPHASE_START, &[]));
    if started {
        rest = &rest[1..];
    }
    let Some(call) = rest.first().and_then(autophase_call) else {
        return (!started).then_some((None, pipes));
    };
    rest = &rest[1..];
    let reported = rest
        .first()
        .is_some_and(|p| is_printf(p, AUTOPHASE_RESULT, &[XP0_VAR]));
    if reported {
        rest = &rest[1..];
    }
    // Both lines or neither (`basicFT -noverb` writes neither).
    (started == reported).then_some((Some(call), rest))
}

/// Ties the `basicAutoPhase.com` call to the parsed pipeline: `$xP0` and
/// the call go together, and the arguments `basicFT` copies from the axes
/// must match them.
fn attach_autophase(mut p: ProcParams, call: Option<AutoPhaseCall>) -> Option<ProcParams> {
    let Some(call) = call else {
        return (!p.x.p0.is_auto()).then_some(p);
    };
    p.x.p0.is_auto().then_some(())?;
    let y = autophase_y_axis(&p, &call.args);
    let matches = call.input == p.input
        && call.x_p1 == p.x.p1
        && call.y_p0 == y.p0.text()
        && call.y_p1 == y.p1
        && call.y_ft == y.ft
        && (!call.args.xz || p.is_3d());
    matches.then_some(())?;
    p.autophase = Some(call.args);
    Some(p)
}

/// The P0 in a job log line `Auto-Phase xP0: -98.0`, the auto-phase
/// block's second `nmrPrintf` (written when the script runs).
pub fn autophase_result(line: &str) -> Option<f64> {
    let v = line.trim().strip_prefix("Auto-Phase xP0:")?.trim();
    v.parse::<f64>().ok().filter(|p| p.is_finite())
}

/// Reads a script of [`emit`]'s (or `basicFT2/3.com`'s) form back into its
/// parameters; `None` for anything else.
pub fn parse(text: &str) -> Option<ProcParams> {
    let script = ComScript::parse(text);
    let (call, pipes) = split_autophase(script.pipelines())?;
    let first = pipes.first()?.stages.first()?;
    let p = match first.program_name() {
        "nmrPipe" => parse_2d(pipes)?,
        "xyz2pipe" => parse_3d(pipes)?,
        _ => return None,
    };
    let p = attach_autophase(p, call)?;
    p.validate().ok()?;
    Some(p)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hn2d() -> ProcParams {
        ProcParams::defaults(
            &FidInfo {
                ndim: 2,
                x_label: "HN".into(),
            },
            "test.fid",
        )
        .unwrap()
    }

    #[test]
    fn defaults_follow_the_direct_axis_label() {
        let p = hn2d();
        assert!(p.x.sol);
        assert_eq!(p.x.ext.as_ref().unwrap().x1, "3%");
        assert_eq!(p.x.baseline, Some(Baseline::default()));
        assert_eq!(p.x.apod.q3, "2");
        assert_eq!(p.y.apod.q3, "1");

        let h1 = ProcParams::defaults(
            &FidInfo {
                ndim: 3,
                x_label: "H1".into(),
            },
            "fid/test%03d.fid",
        )
        .unwrap();
        assert!(!h1.x.sol);
        assert_eq!(h1.x.ext.as_ref().unwrap().xn, "100%");
        assert_eq!(h1.x.baseline, None);
        assert_eq!(h1.z.as_ref().unwrap().apod.q1, "0.50");
        assert_eq!(h1.output, DEFAULT_OUTPUT_3D);

        for ndim in [1, 4] {
            let info = FidInfo {
                ndim,
                x_label: "HN".into(),
            };
            assert!(ProcParams::defaults(&info, "x").is_err());
        }
    }

    #[test]
    fn first_point_scale_auto_follows_p1() {
        let mut p = hn2d();
        assert_eq!(p.y.first_point_scale(), "0.5");
        p.y.p1 = "-180".into();
        assert_eq!(p.y.first_point_scale(), "1.0");
        p.y.apod.c = Some("0.7".into());
        assert_eq!(p.y.first_point_scale(), "0.7");
    }

    #[test]
    fn emit_parse_round_trip() {
        let mut p = hn2d();
        p.y.lp = Some(LinearPrediction {
            fb: true,
            pred: Some(32),
            ord: Some(8),
        });
        p.y.apod.window = Window::Em;
        p.y.ft = FtOptions {
            neg: true,
            alt: true,
            auto: false,
        };
        p.y.zf = ZeroFill {
            mode: ZfMode::Size,
            count: 512,
            auto: false,
        };
        p.x.baseline = Some(Baseline { ord: Some(2) });
        p.x.apod.goff = "0.1".into();
        let text = emit(&p).unwrap();
        let mut back = parse(&text).unwrap();
        // `Auto` first-point scales come back as the value written.
        assert_eq!(back.x.apod.c.take(), Some("0.5".into()));
        assert_eq!(back.y.apod.c.take(), Some("0.5".into()));
        assert_eq!(back, p);
        assert_eq!(emit(&parse(&text).unwrap()).unwrap(), text);
    }

    #[test]
    fn emit_rejects_values_that_are_not_numbers() {
        let mut p = hn2d();
        p.x.p0 = "1; rm -rf ~".into();
        assert!(emit(&p).is_err());
        let mut p = hn2d();
        p.x.ext.as_mut().unwrap().x1 = "3%`id`".into();
        assert!(emit(&p).is_err());
        let mut p = hn2d();
        p.y.sol = true;
        assert!(emit(&p).is_err());
        let mut p = hn2d();
        p.exchange_yz = true;
        assert!(emit(&p).is_err());
        let mut p = hn2d();
        p.output = "my out.ft2".into();
        assert!(emit(&p).unwrap().contains("-out 'my out.ft2' -ov"));
        assert_eq!(parse(&emit(&p).unwrap()).unwrap().output, "my out.ft2");
    }

    #[test]
    fn parse_refuses_other_scripts() {
        let golden = "#!/bin/csh\n\nnmrPipe -in a.fid | nmrPipe -fn SP -off 0.5 -end 0.98 -pow 2 -c 0.5 \
             | nmrPipe -fn ZF -auto | nmrPipe -fn FT -auto | nmrPipe -fn PS -p0 0.0 -p1 0.0 -di \
             | nmrPipe -fn TP -ov -out b.ft2\n";
        assert_eq!(parse(golden), None);
        let text = emit(&hn2d()).unwrap();
        assert!(parse(&text).is_some());
        for (from, to) in [
            ("-fn SOL", "-fn SOL -fl 16"),
            ("FT -verb", "FT -real -verb"),
            ("nmrPipe -in", "set x = 1\nnmrPipe -in"),
            ("-p0 0.0", "-p0 abc"),
            (
                "| nmrPipe -fn TP \\\n| nmrPipe -fn POLY",
                "| nmrPipe -fn POLY",
            ),
        ] {
            assert_eq!(parse(&text.replacen(from, to, 1)), None, "{to}");
        }
        assert_eq!(parse(""), None);
        assert_eq!(parse("ls -l\n"), None);
    }

    #[test]
    fn auto_p0_is_x_only_and_checked() {
        let mut p = hn2d();
        p.x.p0 = Phase::Auto;
        let text = emit(&p).unwrap();
        assert!(text.contains("PS -p0 $xP0 -p1 0.0 -di"));
        assert!(text.contains(
            "set xP0 = (`basicAutoPhase.com -in test.fid -apxP1 0.0 -apyP0 0.0 -apyP1 0.0 \
             -apyFTARG None -apOrd 0`)"
        ));
        assert!(text.contains("nmrPrintf \"Auto-Phase xP0: %.1f\\n\\n\" $xP0"));
        assert_eq!(
            parse(&text).unwrap().autophase,
            Some(AutoPhaseArgs::default())
        );

        let mut y = hn2d();
        y.y.p0 = Phase::Auto;
        assert!(emit(&y).is_err());
        assert_eq!(Phase::from("auto"), Phase::Auto);
        assert_eq!(Phase::from("-98.0").text(), "-98.0");

        for bad in [
            AutoPhaseArgs {
                ord: -2,
                ..Default::default()
            },
            AutoPhaseArgs {
                xz: true,
                ..Default::default()
            },
            AutoPhaseArgs {
                plane: Some(2),
                ..Default::default()
            },
            AutoPhaseArgs {
                bx1: Some("9ppm".into()),
                ..Default::default()
            },
            AutoPhaseArgs {
                x1: Some("15%`id`".into()),
                ..Default::default()
            },
            AutoPhaseArgs {
                p0_step: Some("1%".into()),
                ..Default::default()
            },
        ] {
            let mut q = p.clone();
            q.autophase = Some(bad.clone());
            assert!(emit(&q).is_err(), "{bad:?}");
            // Ignored while P0 is a value.
            q.x.p0 = Phase::Value("0.0".into());
            assert!(emit(&q).is_ok());
        }
    }

    #[test]
    fn parse_refuses_auto_blocks_that_disagree() {
        let mut p = hn2d();
        p.x.p0 = Phase::Auto;
        let text = emit(&p).unwrap();
        for (from, to) in [
            // The copied axis values must match the pipeline.
            ("-apxP1 0.0", "-apxP1 5.0"),
            ("-apyFTARG None", "-apyFTARG alt"),
            ("-in test.fid -apxP1", "-in other.fid -apxP1"),
            // Unknown or repeated options, a bad mode, a 3D option in 2D.
            ("-apOrd 0", "-apOrd 0 -apFoo 1"),
            ("-apOrd 0", "-apOrd 0 -apOrd 1"),
            ("-apxP1", "-apMode best -apxP1"),
            ("-apxP1", "-apzPlane 2 -apxP1"),
            ("-apxP1", "-apx1 1;2 -apxP1"),
            // `$xP0` without the block, or on Y.
            ("set xP0", "set yP0"),
            ("-p0 0.0 -p1 0.0 -di", "-p0 $xP0 -p1 0.0 -di"),
        ] {
            assert!(text.contains(from), "{from}");
            assert_eq!(parse(&text.replacen(from, to, 1)), None, "{to}");
        }
        // The block with a value P0 is not basicFT's form either.
        let value = text.replace("PS -p0 $xP0", "PS -p0 1.0");
        assert_eq!(parse(&value), None);
    }

    #[test]
    fn autophase_result_reads_the_log_line() {
        assert_eq!(autophase_result("Auto-Phase xP0: -98.0"), Some(-98.0));
        assert_eq!(autophase_result("  Auto-Phase xP0: 12.5 "), Some(12.5));
        assert_eq!(autophase_result("Auto-Phase ..."), None);
        assert_eq!(autophase_result("Auto-Phase xP0: "), None);
        assert_eq!(autophase_result("Auto-Phase xP0: nan"), None);
    }
}
