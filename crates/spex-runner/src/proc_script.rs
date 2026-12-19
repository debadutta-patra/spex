//! Processing-script model in NMRPipe's `basicFT1.com`, `basicFT2.com`,
//! `basicFT3.com` and `basicFT4.com` form.
//!
//! [`ProcParams`] holds the options of those generators (per axis: solvent
//! filter, window, first-point scale, zero fill, FT flags, phase, extract,
//! baseline, linear prediction; then the 3D/4D layout). [`ProcParams::defaults`]
//! derives them from the FID header the way `basicFT` does, [`emit`] writes
//! the script with the same stages and flags, and [`parse`] reads back a
//! script of that form (anything else is `None`: the script was edited by
//! hand). The shapes ([`Shape`]): 1D, 2D, a pseudo-3D series of 2D planes
//! (`basicFT2.com -pseudo3D`), 3D and 4D.
//!
//! Numbers are kept as the text written in the script (`0.50` stays
//! `0.50`), so a script read with [`parse`] and written again with [`emit`]
//! is unchanged. Every number is checked before it reaches a script.
//!
//! The script runs only allowed 64-bit tools: `nmrPipe` for 1D/2D, and
//! `xyz2pipe … | pipe2xyz` for pseudo-3D, 3D and 4D (invariant 1), plus the
//! NMRPipe scripts the runner resolves (see `env::SCRIPT_TOOLS`): an X-axis
//! P0 of [`Phase::Auto`] adds `basicFT`'s `-xP0 Auto` block, `set xP0 =
//! (`basicAutoPhase.com …`)` between two `nmrPrintf` lines, and `PS -p0
//! $xP0` (ticket `P1-20`); one XY, XZ or XA plane of a 3D/4D plane series
//! ([`XyPlane`], `basicFT2.com -xy/-xz/-xa`) is extracted by `ext_xy.com`,
//! `ext_xz.com` or `ext_xa.com` (P1-31); and the pseudo-3D script ends with
//! `basicFT2.com`'s `copyTau.com` header copy (spec §5.7). Not modelled,
//! because they need programs spex does not run or a different script
//! shape: NUS reconstruction (`nusPipe` SMILE, IST, NESTA, hmsIST), `-inv`
//! LP mode, magnitude mode (`MC`), the `-xPREFT`/`-xPOSTFT`/extra-baseline hooks,
//! `rescale.com`, `sethdr.com` titles and the `/bin/rm` clean-up of the
//! 3D/4D intermediate (spex writes the `-noclean` form and keeps it).

use crate::RunnerError;
use crate::nus_script::{Extrapolation, NusMethod, ResampleCall, pretty_print};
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

/// Time-domain solvent filter of the direct axis (`basicFT -xSOL`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Solvent {
    /// `-xSOL NULL`: none.
    #[default]
    None,
    /// `-xSOL SOL`: `nmrPipe -fn SOL`.
    Sol,
    /// `-xSOL POLY,time`: `nmrPipe -fn POLY -time`.
    PolyTime,
}

impl Solvent {
    /// The stage it writes, if any.
    fn stage(self) -> Option<&'static str> {
        match self {
            Solvent::None => None,
            Solvent::Sol => Some("SOL"),
            Solvent::PolyTime => Some("POLY -time"),
        }
    }
}

/// `LP` mode flag (`basicFT -yLP mode,ord=N`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LpMode {
    /// `-fb`: forward-backward.
    Fb,
    /// `-f`: forward.
    F,
    /// `-b`: backward.
    B,
    /// `-ps90-180`: mirror image, for data phased -90/180.
    Ps90_180,
    /// `-ps0-0`: mirror image, for data phased 0/0.
    Ps0_0,
}

impl LpMode {
    pub const ALL: [LpMode; 5] = [
        LpMode::Fb,
        LpMode::F,
        LpMode::B,
        LpMode::Ps90_180,
        LpMode::Ps0_0,
    ];

    /// The flag without its dash (`fb`, `ps90-180`), as `-yLP` writes it.
    pub fn name(self) -> &'static str {
        match self {
            LpMode::Fb => "fb",
            LpMode::F => "f",
            LpMode::B => "b",
            LpMode::Ps90_180 => "ps90-180",
            LpMode::Ps0_0 => "ps0-0",
        }
    }

    pub fn from_name(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|m| m.name() == name)
    }

    pub fn is_mirror(self) -> bool {
        matches!(self, LpMode::Ps90_180 | LpMode::Ps0_0)
    }
}

/// `LP [-mode] [-pred N] [-ord N]` before the window of an indirect axis.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct LinearPrediction {
    /// Mode flag; `None` writes none (NMRPipe's forward prediction).
    pub mode: Option<LpMode>,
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
    /// 3D/4D: the plane to analyse, `-apzPlane` (XY) or, in 3D with `xz`,
    /// `-apyPlane` (XZ); `None` is plane 1.
    pub plane: Option<u32>,
    /// 4D only: the A coordinate of the XY plane (`-apaPlane`); `None` is 1.
    pub a_plane: Option<u32>,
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
    fn validate(&self, shape: Shape) -> Result<(), RunnerError> {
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
        let nd = matches!(shape, Shape::ThreeD | Shape::FourD);
        if !nd && self.plane.is_some() {
            return Err(bad(
                "autophase.plane applies to 3D and 4D scripts only".into()
            ));
        }
        if self.xz && shape != Shape::ThreeD {
            return Err(bad("autophase.xz applies to 3D scripts only".into()));
        }
        if self.a_plane.is_some() && shape != Shape::FourD {
            return Err(bad("autophase.aPlane applies to 4D scripts only".into()));
        }
        if self.plane == Some(0) || self.a_plane == Some(0) {
            return Err(bad("autophase planes count from 1".into()));
        }
        if shape == Shape::OneD
            && [&self.y1, &self.yn, &self.y_elb, &self.y_glb]
                .iter()
                .any(|v| v.is_some())
        {
            return Err(bad(
                "autophase: the Y options apply to 2D and up, not 1D".into()
            ));
        }
        Ok(())
    }
}

/// Processing of one axis, in stage order.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AxisProc {
    /// Solvent filter (direct axis only).
    pub sol: Solvent,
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
    /// `POLY` baseline. On X it runs after the indirect Y axis (last in
    /// 2D, before Z in 4D); on 1D after `EXT`.
    pub baseline: Option<Baseline>,
}

/// The script's layout, from which axes [`ProcParams`] has.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Shape {
    /// `basicFT1.com`: X only.
    OneD,
    /// `basicFT2.com`: X and Y.
    TwoD,
    /// `basicFT2.com -pseudo3D`: X and Y of each plane of a 2D series.
    Pseudo3D,
    /// `basicFT3.com`: X, Y, Z.
    ThreeD,
    /// `basicFT4.com`: X, Y, Z, A.
    FourD,
}

/// Which plane `basicFT2.com` extracts: `-xy` (`ext_xy.com`), `-xz`
/// (`ext_xz.com`) or `-xa` (`ext_xa.com`, 4D only).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum PlaneAxes {
    #[default]
    Xy,
    Xz,
    Xa,
}

impl PlaneAxes {
    /// The NMRPipe script that extracts the plane.
    pub fn script(self) -> &'static str {
        match self {
            PlaneAxes::Xy => "ext_xy.com",
            PlaneAxes::Xz => "ext_xz.com",
            PlaneAxes::Xa => "ext_xa.com",
        }
    }

    /// `basicFT2.com`'s flag.
    pub fn flag(self) -> &'static str {
        match self {
            PlaneAxes::Xy => "-xy",
            PlaneAxes::Xz => "-xz",
            PlaneAxes::Xa => "-xa",
        }
    }

    fn from_script(name: &str) -> Option<Self> {
        [PlaneAxes::Xy, PlaneAxes::Xz, PlaneAxes::Xa]
            .into_iter()
            .find(|a| a.script() == name)
    }
}

/// `basicFT2.com -xy`, `-xz` or `-xa`: one plane of a 3D or 4D plane-series
/// FID (`fid/test%03d.fid`, `fid/test%03d%03d.fid`), extracted by
/// `ext_xy.com`, `ext_xz.com` or `ext_xa.com` to a scratch FID and processed
/// as 2D. (`ext_xy.com` copies the plane's file with `/bin/cp`; the others
/// read it with `readROI -complex`, which the runner's `spex-nus` stand-in
/// serves, P1-31.) The script line is `ext_xy.com IN T Z A`, `ext_xz.com IN
/// T Y A` or `ext_xa.com IN T Y Z`, as `basicFT2.com` writes it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct XyPlane {
    /// Which plane.
    pub axes: PlaneAxes,
    /// The scratch FID the script writes and the pipeline reads
    /// (`basicFT2.com`'s `tmp<pid>.fid`). The runner puts it in the job
    /// directory.
    pub temp: String,
    /// `-yPlane`: the Y coordinate of an XZ or XA plane, counting FID
    /// records from 1 (1 and 2 are the real and imaginary parts of the
    /// first increment); 1 for an XY plane.
    pub y: u32,
    /// `-zPlane`: the Z coordinate, counting FID planes from 1 (1 and 2 are
    /// the real and imaginary parts of the first increment).
    pub z: u32,
    /// `-aPlane`: the A coordinate (4D), from 1.
    pub a: u32,
    /// Remove the scratch FID at the end (`basicFT2.com`'s default;
    /// `-noclean` keeps it).
    pub clean: bool,
}

/// spex's scratch FID for [`XyPlane`] (`basicFT2.com -tmpPrefix tmp_xy`).
pub const DEFAULT_XY_TEMP: &str = "tmp_xy.fid";

impl XyPlane {
    /// The first XY plane, cleaned up afterwards.
    pub fn first() -> Self {
        XyPlane {
            axes: PlaneAxes::Xy,
            temp: DEFAULT_XY_TEMP.into(),
            y: 1,
            z: 1,
            a: 1,
            clean: true,
        }
    }
}

/// `%` formats in a file template (`ext_xy.com`'s count).
fn format_count(t: &str) -> usize {
    t.matches('%').count()
}

/// A `basicFT1.com` to `basicFT4.com` processing script.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProcParams {
    /// FID path or `%03d` template, as written in the script.
    pub input: String,
    /// Output file (1D/2D) or `%03d` template (pseudo-3D, 3D, 4D).
    pub output: String,
    pub x: AxisProc,
    /// Second axis; `None` makes a 1D script.
    pub y: Option<AxisProc>,
    /// Third axis; `Some` makes a 3D script.
    pub z: Option<AxisProc>,
    /// Fourth axis; `Some` (with `z`) makes a 4D script.
    pub a: Option<AxisProc>,
    /// 3D/4D only: the template the first pass writes and the last pass
    /// reads (`basicFT3.com -ft2`, `basicFT4.com -ft3Dir`).
    pub intermediate: Option<String>,
    /// 3D/4D only: write the result with Y and Z exchanged (`-yz`,
    /// `pipe2xyz -y` in 3D).
    pub exchange_yz: bool,
    /// 4D only: write the result with Y and A exchanged (`basicFT4.com -ya`).
    pub exchange_ya: bool,
    /// A series of 2D planes processed one by one (`basicFT2.com
    /// -pseudo3D`): `input` and `output` are `%03d` templates.
    pub pseudo3d: bool,
    /// `basicAutoPhase.com` options, used when `x.p0` is [`Phase::Auto`]
    /// (`None` there means all defaults) and ignored otherwise.
    pub autophase: Option<AutoPhaseArgs>,
    /// 2D only: process one XY plane of the 3D/4D plane series `input`
    /// (`basicFT2.com -xy`).
    pub xy_plane: Option<XyPlane>,
    /// NUS-style extrapolation of uniform data (`basicFT2/3.com -nusZF
    /// -ist`, …; 2D and 3D, IST and RIST): `output` is the reconstruction,
    /// and the plain FT goes to [`IST_ESTIMATE_2D`] (2D) or
    /// [`IST_ESTIMATE_3D`] (3D), which spex keeps.
    pub extrap: Option<Extrapolation>,
    /// NUS Resampling mode (nmrDraw's `-resample`, 2D and 3D): the script
    /// starts with `resampleNMR.com -in <input> …` and processes the
    /// resampled FID (its `output`), as nmrDraw's does (probed 2026-12-19).
    /// `input` stays the uniform FID.
    pub resample: Option<ResampleCall>,
}

/// What the defaults need from the FID header.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FidInfo {
    /// `FDDIMCOUNT`.
    pub ndim: usize,
    /// `NDLABEL` of the current X axis.
    pub x_label: String,
    /// `NDAPOD` of each indirect axis (Y, Z, A as present): SMILE
    /// extrapolation's sizes ([`Extrapolation::td`]).
    pub td: Vec<u32>,
}

impl FidInfo {
    /// `basicFT`'s test for 1H-detected data: the X label starts with `HN`.
    pub fn is_hn(&self) -> bool {
        self.x_label.starts_with("HN")
    }
}

/// `basicFT1.com`'s default output.
pub const DEFAULT_OUTPUT_1D: &str = "test.ft1";
/// `basicFT2.com`'s default output.
pub const DEFAULT_OUTPUT_2D: &str = "test.ft2";
/// `basicFT2.com -pseudo3D`'s default output.
pub const DEFAULT_OUTPUT_PSEUDO3D: &str = "ft/test%03d.ft2";
/// `basicFT3.com`'s default output.
pub const DEFAULT_OUTPUT_3D: &str = "ft/test%03d.ft3";
/// `basicFT3.com`'s default intermediate (`-ft2`).
pub const DEFAULT_INTERMEDIATE_3D: &str = "ft2/test%05d.ft2";
/// `basicFT4.com`'s default output.
pub const DEFAULT_OUTPUT_4D: &str = "ft/test%04d.ft4";
/// `basicFT4.com`'s default intermediate (`-ft3Dir ft3`).
pub const DEFAULT_INTERMEDIATE_4D: &str = "ft3/test%05d.ft3";

/// Where an IST extrapolation script writes the plain 2D FT that
/// `specStat.com` estimates `-istMaxRes` from (`basicFT2.com`: `tmp<pid>.ft2`,
/// removed at the end).
pub const IST_ESTIMATE_2D: &str = "ist_estimate.ft2";
/// The same for 3D (`basicFT3.com`: `ft3/test%05d.ft3`, removed).
pub const IST_ESTIMATE_3D: &str = "ft3/test%05d.ft3";
/// SMILE extrapolation in 3D: the X-processed planes SMILE reads
/// (`basicFT3.com`'s `tmp/test%05d.ft1`, removed there; spex's runner puts
/// it in the job's scratch folder).
pub const SMILE_TMP_3D: &str = "tmp/test%05d.ft1";
/// SMILE extrapolation in 3D: SMILE's result, which the Y pass reads
/// (`basicFT3.com`'s `ft1/test%05d.ft1`, removed there; spex's runner puts
/// it in the job's scratch folder).
pub const SMILE_FT1_3D: &str = "ft1/test%05d.ft1";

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
            sol: Solvent::None,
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
    /// `SP` power 2 on X and 1 on the other axes, one zero fill with
    /// `-auto`, no phase. 1D (`basicFT1.com`) has its own window: `SP -off
    /// 0.5 -end 0.5 -pow 1 -elb 1.0`.
    pub fn defaults(info: &FidInfo, input: &str) -> Result<Self, RunnerError> {
        let hn = info.is_hn();
        let mut x = AxisProc {
            sol: if hn { Solvent::Sol } else { Solvent::None },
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
        let base = ProcParams {
            input: input.into(),
            output: DEFAULT_OUTPUT_2D.into(),
            x: x.clone(),
            y: None,
            z: None,
            a: None,
            intermediate: None,
            exchange_yz: false,
            exchange_ya: false,
            pseudo3d: false,
            autophase: None,
            xy_plane: None,
            extrap: None,
            resample: None,
        };
        // basicFT3/4.com write their indirect-axis offsets as `0.50`.
        let nd = || Some(AxisProc::indirect("0.50"));
        match info.ndim {
            1 => {
                x.apod = Apod::sp("0.5", "0.5", "1");
                x.apod.elb = "1.0".into();
                Ok(ProcParams {
                    output: DEFAULT_OUTPUT_1D.into(),
                    x,
                    ..base
                })
            }
            2 => Ok(ProcParams {
                y: Some(AxisProc::indirect("0.5")),
                ..base
            }),
            3 => Ok(ProcParams {
                output: DEFAULT_OUTPUT_3D.into(),
                y: nd(),
                z: nd(),
                intermediate: Some(DEFAULT_INTERMEDIATE_3D.into()),
                ..base
            }),
            4 => Ok(ProcParams {
                output: DEFAULT_OUTPUT_4D.into(),
                y: nd(),
                z: nd(),
                a: nd(),
                intermediate: Some(DEFAULT_INTERMEDIATE_4D.into()),
                ..base
            }),
            n => Err(RunnerError::Script(format!(
                "processing scripts cover 1D to 4D data; this FID has {n} dimension(s)"
            ))),
        }
    }

    /// `basicFT2.com -pseudo3D`'s defaults for a series of 2D FIDs (a 3D
    /// FID template): the 2D defaults, with template input and output.
    pub fn pseudo3d_defaults(info: &FidInfo, input: &str) -> Result<Self, RunnerError> {
        let two = FidInfo {
            ndim: 2,
            x_label: info.x_label.clone(),
            td: info.td.iter().take(1).copied().collect(),
        };
        Ok(ProcParams {
            output: DEFAULT_OUTPUT_PSEUDO3D.into(),
            pseudo3d: true,
            ..Self::defaults(&two, input)?
        })
    }

    /// `basicFT2.com -xy`'s defaults for one XY plane of a 3D or 4D
    /// plane-series FID: the 2D defaults (from the X label of the FID's
    /// first plane), reading the first plane.
    pub fn xy_plane_defaults(info: &FidInfo, input: &str) -> Result<Self, RunnerError> {
        Self::plane_defaults(info, input, PlaneAxes::Xy)
    }

    /// `basicFT2.com -xy`, `-xz` or `-xa`'s defaults for one plane of a 3D
    /// or 4D plane-series FID: the 2D defaults (from the X label of the
    /// FID's first plane), reading the first plane. An XA plane needs 4D
    /// data.
    pub fn plane_defaults(
        info: &FidInfo,
        input: &str,
        axes: PlaneAxes,
    ) -> Result<Self, RunnerError> {
        if !(3..=4).contains(&info.ndim) {
            return Err(bad(format!(
                "a plane comes from 3D or 4D data; this FID has {} dimension(s)",
                info.ndim
            )));
        }
        if axes == PlaneAxes::Xa && info.ndim != 4 {
            return Err(bad("an XA plane comes from 4D data".into()));
        }
        if format_count(input) != info.ndim - 2 {
            let example = if info.ndim == 3 {
                "fid/test%03d.fid"
            } else {
                "fid/test%03d%03d.fid"
            };
            return Err(bad(format!(
                "a plane needs a plane-series FID such as {example} (got {input})"
            )));
        }
        let two = FidInfo {
            ndim: 2,
            x_label: info.x_label.clone(),
            td: info.td.iter().take(1).copied().collect(),
        };
        Ok(ProcParams {
            xy_plane: Some(XyPlane {
                axes,
                ..XyPlane::first()
            }),
            ..Self::defaults(&two, input)?
        })
    }

    /// The file the processing pipeline reads: `input`, or the extracted
    /// plane's scratch FID.
    pub fn pipeline_input(&self) -> &str {
        match (&self.xy_plane, &self.resample) {
            (Some(xy), _) => &xy.temp,
            (None, Some(r)) => &r.output,
            (None, None) => &self.input,
        }
    }

    /// The layout, or why the axes do not make one.
    pub fn shape(&self) -> Result<Shape, RunnerError> {
        match (&self.y, &self.z, &self.a, self.pseudo3d) {
            (None, None, None, false) => Ok(Shape::OneD),
            (Some(_), None, None, false) => Ok(Shape::TwoD),
            (Some(_), None, None, true) => Ok(Shape::Pseudo3D),
            (Some(_), Some(_), None, false) => Ok(Shape::ThreeD),
            (Some(_), Some(_), Some(_), false) => Ok(Shape::FourD),
            (_, _, _, true) => Err(bad("pseudo3D applies to 2D processing only".into())),
            _ => Err(bad("the axes must be X; X Y; X Y Z; or X Y Z A".into())),
        }
    }

    pub fn is_3d(&self) -> bool {
        self.z.is_some() && self.a.is_none()
    }

    /// The axes present, with their names, in order.
    pub fn axes(&self) -> Vec<(&'static str, &AxisProc)> {
        [
            ("x", Some(&self.x)),
            ("y", self.y.as_ref()),
            ("z", self.z.as_ref()),
            ("a", self.a.as_ref()),
        ]
        .into_iter()
        .filter_map(|(n, a)| a.map(|a| (n, a)))
        .collect()
    }

    /// Checks every value that reaches the script.
    pub fn validate(&self) -> Result<(), RunnerError> {
        let shape = self.shape()?;
        check_path("input", &self.input)?;
        check_path("output", &self.output)?;
        for (name, a) in self.axes() {
            let direct = name == "x";
            if a.sol != Solvent::None && !direct {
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
        let nd = matches!(shape, Shape::ThreeD | Shape::FourD);
        if self.exchange_yz && !nd {
            return Err(bad("exchangeYz applies to 3D and 4D scripts only".into()));
        }
        if self.exchange_ya && shape != Shape::FourD {
            return Err(bad("exchangeYa applies to 4D scripts only".into()));
        }
        if self.exchange_yz && self.exchange_ya {
            return Err(bad("exchange Y with Z or with A, not both".into()));
        }
        match (nd, &self.intermediate) {
            (true, Some(t)) => {
                check_path("intermediate", t)?;
                let example = if shape == Shape::FourD {
                    "ft/test%04d.ft4"
                } else {
                    "ft/test%03d.ft3"
                };
                for (k, v) in [("intermediate", t), ("output", &self.output)] {
                    if !v.contains('%') {
                        return Err(bad(format!(
                            "{k} must be a file template such as {example}"
                        )));
                    }
                }
                if t == &self.output || t == &self.input {
                    return Err(bad(
                        "the intermediate must differ from input and output".into()
                    ));
                }
            }
            (true, None) => {
                return Err(bad("3D and 4D scripts need an intermediate template".into()));
            }
            (false, Some(_)) => {
                return Err(bad("intermediate applies to 3D and 4D scripts only".into()));
            }
            (false, None) => {}
        }
        if shape == Shape::Pseudo3D {
            for (k, v) in [("input", &self.input), ("output", &self.output)] {
                if !v.contains('%') {
                    return Err(bad(format!(
                        "pseudo-3D {k} must be a file template such as ft/test%03d.ft2"
                    )));
                }
            }
        }
        if let Some(xy) = &self.xy_plane {
            if shape != Shape::TwoD {
                return Err(bad("xyPlane applies to 2D processing only".into()));
            }
            check_path("xyPlane.temp", &xy.temp)?;
            if xy.temp.contains('%') || xy.temp == self.input || xy.temp == self.output {
                return Err(bad(
                    "xyPlane.temp must be one file, apart from input and output".into(),
                ));
            }
            match format_count(&self.input) {
                1 if xy.axes == PlaneAxes::Xa => {
                    return Err(bad(
                        "an XA plane needs a 4D plane series such as fid/test%03d%03d.fid".into(),
                    ));
                }
                1 if xy.a != 1 => {
                    return Err(bad(
                        "xyPlane.a needs a 4D plane series such as fid/test%03d%03d.fid".into(),
                    ));
                }
                1 | 2 => {}
                _ => {
                    return Err(bad(
                        "xyPlane: the input must be a plane series such as fid/test%03d.fid \
                         (or fid/test%03d%03d.fid in 4D)"
                            .into(),
                    ));
                }
            }
            if xy.y == 0 || xy.z == 0 || xy.a == 0 {
                return Err(bad("xyPlane planes count from 1".into()));
            }
            let unused = match xy.axes {
                PlaneAxes::Xy => ("y", xy.y),
                PlaneAxes::Xz => ("z", xy.z),
                PlaneAxes::Xa => ("a", xy.a),
            };
            if unused.1 != 1 {
                return Err(bad(format!(
                    "xyPlane.{} is not a coordinate of a {} plane; leave it 1",
                    unused.0,
                    xy.axes.flag()
                )));
            }
        }
        if self.x.p0.is_auto()
            && let Some(ap) = &self.autophase
        {
            ap.validate(shape)?;
        }
        if let Some(e) = &self.extrap {
            self.validate_extrap(shape, e)?;
        }
        if let Some(r) = &self.resample {
            r.validate()?;
            if !matches!(shape, Shape::TwoD | Shape::ThreeD) || self.xy_plane.is_some() {
                return Err(bad(
                    "resample: NUS Resampling applies to 2D and 3D processing".into(),
                ));
            }
            if self.extrap.is_some() {
                return Err(bad(
                    "resample: NUS-style extrapolation is not written with it".into(),
                ));
            }
            if r.input != self.input {
                return Err(bad(format!(
                    "resample: resampleNMR.com reads {}, the FID is {}",
                    r.input, self.input
                )));
            }
            let mut written = vec![&self.output];
            written.extend(self.intermediate.as_ref());
            if written.iter().any(|w| **w == r.output || **w == r.mask) {
                return Err(bad(format!(
                    "resample: {} and {} are resampleNMR.com's",
                    r.output, r.mask
                )));
            }
        }
        Ok(())
    }

    fn validate_extrap(&self, shape: Shape, e: &Extrapolation) -> Result<(), RunnerError> {
        let what = format!("NUS-style extrapolation {}", e.method.label());
        let smile = e.method == NusMethod::Smile;
        if !matches!(
            e.method,
            NusMethod::Ist | NusMethod::Rist | NusMethod::Smile
        ) {
            return Err(bad(format!(
                "{what}: spex writes IST, RIST and SMILE extrapolation only"
            )));
        }
        let scratch: &[&str] = match shape {
            Shape::TwoD if self.xy_plane.is_none() && smile => &[],
            Shape::TwoD if self.xy_plane.is_none() => &[IST_ESTIMATE_2D],
            Shape::ThreeD if smile => &[SMILE_TMP_3D, SMILE_FT1_3D],
            Shape::ThreeD => &[IST_ESTIMATE_3D],
            _ => return Err(bad(format!("{what} applies to 2D and 3D processing"))),
        };
        for t in scratch {
            if [&self.input, &self.output].contains(&&t.to_string())
                || self.intermediate.as_deref() == Some(*t)
            {
                return Err(bad(format!(
                    "{what}: {t} is the reconstruction's working file"
                )));
            }
        }
        if smile {
            let n = if shape == Shape::ThreeD { 2 } else { 1 };
            if e.td.len() != n || e.td.contains(&0) {
                return Err(bad(format!(
                    "{what}: needs the time-domain size (NDAPOD) of the {} from the FID header",
                    if n == 2 { "Y and Z axes" } else { "Y axis" }
                )));
            }
            if e.y_zf.is_some_and(|z| z > 16) || e.z_zf.is_some_and(|z| z > 16) {
                return Err(bad(format!("{what}: NUS zero fill zf=N up to 16")));
            }
        }
        if self.exchange_yz {
            return Err(bad(format!(
                "{what}: Exchange Y and Z is not written with it"
            )));
        }
        if self.x.p0.is_auto() {
            return Err(bad(format!("{what}: X P0 Auto is not written with it")));
        }
        if self.axes().iter().any(|(_, a)| a.lp.is_some()) {
            return Err(bad(format!("{what}: LP is not used with -nusZF")));
        }
        if e.z_zf.is_some() && shape != Shape::ThreeD {
            return Err(bad(format!("{what}: -zNUSZF applies to 3D")));
        }
        for a in &e.args {
            if Extrapolation::RESERVED.contains(&a.as_str()) {
                return Err(bad(format!(
                    "{what}: {a} is written by spex, not given in args"
                )));
            }
            if a.contains('\n') || a.contains('`') {
                return Err(bad(format!("{what}: {a:?} is not a flag or value")));
            }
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
/// `basicFT1.com`'s default `-apWindow`.
const AP_WINDOW_1D: &str = "2%";

/// The indirect axis whose phase and FT flags the interim processing uses:
/// Z for `-apxz`, else Y. `None` in 1D.
fn autophase_y_axis<'a>(p: &'a ProcParams, ap: &AutoPhaseArgs) -> Option<&'a AxisProc> {
    match (&p.z, ap.xz) {
        (Some(z), true) => Some(z),
        _ => p.y.as_ref(),
    }
}

/// `basicAutoPhase.com` and its arguments, as `basicFT1/2/3/4.com -xP0
/// Auto` writes them. `basicFT1.com` always writes `-apxELB` (default: the
/// X axis's ELB) and `-apWindow` (default 2%), in its own places.
fn autophase_words(p: &ProcParams) -> Vec<String> {
    let ap = p.autophase_args();
    let one_d = p.y.is_none();
    let mut w: Vec<String> = vec!["basicAutoPhase.com".into()];
    if p.pseudo3d {
        w.push("-pseudo3D".into());
    }
    w.extend(["-in".into(), csh_quote(p.pipeline_input())]);
    if let Some(m) = ap.mode {
        w.extend(["-apMode".into(), m.name().into()]);
    }
    for (flag, v, _) in ap_options!(&ap) {
        if one_d && (flag == "-apxELB" || flag == "-apWindow") {
            continue;
        }
        if let Some(v) = v {
            w.extend([flag.to_string(), v.clone()]);
        }
    }
    if let Some(n) = ap.plane {
        let flag = if ap.xz { "-apyPlane" } else { "-apzPlane" };
        w.extend([flag.to_string(), n.to_string()]);
    }
    if let Some(n) = ap.a_plane {
        w.extend(["-apaPlane".to_string(), n.to_string()]);
    }
    // basicFT2.com -xy passes its plane on, though the scratch FID is 2D.
    if let Some(xy) = &p.xy_plane {
        for (flag, n) in [("-apzPlane", xy.z), ("-apaPlane", xy.a)] {
            if n != 1 {
                w.extend([flag.to_string(), n.to_string()]);
            }
        }
    }
    match autophase_y_axis(p, &ap) {
        None => w.extend([
            "-apxELB".into(),
            ap.x_elb.clone().unwrap_or_else(|| p.x.apod.elb.clone()),
            "-apxP1".into(),
            p.x.p1.clone(),
            "-apOrd".into(),
            ap.ord.to_string(),
            "-apWindow".into(),
            ap.window.clone().unwrap_or_else(|| AP_WINDOW_1D.into()),
        ]),
        Some(y) => w.extend([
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
        ]),
    }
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
    if let Some(m) = lp.mode {
        s.push_str(&format!(" -{}", m.name()));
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

    fn funs(&mut self, names: &[&str]) {
        for n in names {
            self.fun(n);
        }
    }

    /// `[SOL] window ZF FT PS [EXT]` of the direct axis, or
    /// `[LP] window ZF FT PS [POLY]` of an indirect one.
    fn axis(&mut self, a: &AxisProc, ft_verb: bool, direct: bool) {
        if let Some(s) = a.sol.stage() {
            self.fun(s);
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

    /// An indirect axis after SMILE, which applied its window: `ZF FT PS
    /// [POLY]`.
    fn indirect_after_smile(&mut self, a: &AxisProc, ft_verb: bool) {
        self.fun(&zf_args(&a.zf));
        self.fun(&ft_args(&a.ft, ft_verb));
        self.fun(&format!("PS -p0 {} -p1 {} -di", a.p0.text(), a.p1));
        if let Some(b) = &a.baseline {
            self.fun(&poly_args(b));
        }
    }

    /// X, TP, Y, TP and X's baseline: the XY part of 2D, 3D and 4D.
    fn xy(&mut self, p: &ProcParams, y: &AxisProc, ft_verb: bool, poly_verb: bool) {
        self.axis(&p.x, ft_verb, true);
        self.fun("TP");
        self.axis(y, ft_verb, false);
        self.fun("TP");
        if let Some(b) = &p.x.baseline {
            let verb = if poly_verb { " -verb" } else { "" };
            self.fun(&format!("{}{verb}", poly_args(b)));
        }
    }
}

/// Writes the script in `basicFT1.com`, `basicFT2.com` (also `-pseudo3D`),
/// `basicFT3.com -noclean` or `basicFT4.com -noclean` form.
pub fn emit(p: &ProcParams) -> Result<String, RunnerError> {
    p.validate()?;
    let shape = p.shape()?;
    let generator = match shape {
        Shape::OneD => "basicFT1.com",
        Shape::TwoD => match &p.xy_plane {
            Some(xy) => match xy.axes {
                PlaneAxes::Xy => "basicFT2.com -xy",
                PlaneAxes::Xz => "basicFT2.com -xz",
                PlaneAxes::Xa => "basicFT2.com -xa",
            },
            None => "basicFT2.com",
        },
        Shape::Pseudo3D => "basicFT2.com -pseudo3D",
        Shape::ThreeD => "basicFT3.com -noclean",
        Shape::FourD => "basicFT4.com -noclean",
    };
    if let Some(e) = p.extrap.as_ref().filter(|e| e.method == NusMethod::Smile) {
        return Ok(smile_script(p, e, shape));
    }
    let resample = p
        .resample
        .as_ref()
        .map(ResampleCall::line)
        .unwrap_or_default();
    let mut l = Lines(format!(
        "#!/bin/csh\n{resample}\n#\n# Generated by spex in {generator} form.\n#\n\n"
    ));
    if let Some(xy) = &p.xy_plane {
        let t = csh_quote(&xy.temp);
        let (c1, c2) = match xy.axes {
            PlaneAxes::Xy => (xy.z, xy.a),
            PlaneAxes::Xz => (xy.y, xy.a),
            PlaneAxes::Xa => (xy.y, xy.z),
        };
        l.0.push_str(&format!(
            "if (-e {t}) then\n   /bin/rm -f {t}\nendif\n\n{} {} {t} {c1} {c2}\n\n",
            xy.axes.script(),
            csh_quote(&p.input),
        ));
    }
    if p.x.p0.is_auto() {
        l.0.push_str(&autophase_block(p));
    }
    let input = csh_quote(p.pipeline_input());
    // With extrapolation the pipeline writes the plain FT the threshold is
    // estimated from; the reconstruction call writes the output.
    let output = csh_quote(match (&p.extrap, shape) {
        (None, _) => &p.output,
        (Some(_), Shape::ThreeD) => IST_ESTIMATE_3D,
        (Some(_), _) => IST_ESTIMATE_2D,
    });
    match (shape, &p.y, &p.z, &p.a, &p.intermediate) {
        (Shape::OneD, ..) => {
            l.0.push_str(&format!("nmrPipe -in {input} \\\n"));
            l.axis(&p.x, false, true);
            if let Some(b) = &p.x.baseline {
                l.fun(&poly_args(b));
            }
            l.0.push_str(&format!("  -out {output} -ov\n"));
        }
        (Shape::TwoD, Some(y), ..) => {
            l.0.push_str(&format!("nmrPipe -in {input} \\\n"));
            l.xy(p, y, true, true);
            l.0.push_str(&format!("  -out {output} -ov\n"));
            if let Some(xy) = p.xy_plane.as_ref().filter(|xy| xy.clean) {
                l.0.push_str(&format!(
                    "\nforeach i ({})\n   if (-e $i) then\n      /bin/rm -f $i\n   endif\nend\n",
                    csh_quote(&xy.temp)
                ));
            }
        }
        (Shape::Pseudo3D, Some(y), ..) => {
            l.0.push_str(&format!("xyz2pipe -in {input} \\\n"));
            l.xy(p, y, true, true);
            l.0.push_str(&format!(
                "| pipe2xyz -out {output} -ov\n\ncopyTau.com {input} {output} -noverb -all\n"
            ));
        }
        (Shape::ThreeD, Some(y), Some(z), _, Some(mid)) => {
            l.0.push_str(&format!("xyz2pipe -in {input} -x -verb \\\n"));
            l.xy(p, y, false, false);
            l.0.push_str(&format!("| pipe2xyz -out {} -x -ov\n\n", csh_quote(mid)));
            l.0.push_str(&format!("xyz2pipe -in {} -z -verb \\\n", csh_quote(mid)));
            l.axis(z, false, false);
            let dim = if p.exchange_yz { "-y" } else { "-z" };
            l.0.push_str(&format!(
                "| pipe2xyz -out {output} {dim} -ov\n\n#\n# spex keeps the intermediate {mid}\n"
            ));
        }
        (Shape::FourD, Some(y), Some(z), Some(a), Some(mid)) => {
            l.0.push_str(&format!("xyz2pipe -in {input} -x -verb \\\n"));
            l.xy(p, y, false, false);
            l.fun("ZTP");
            l.axis(z, false, false);
            let mid_q = csh_quote(mid);
            let (z_tail, mid_out, mid_in): (&[&str], &str, &str) =
                match (p.exchange_yz, p.exchange_ya) {
                    (true, _) => (&["TP"], "-a", "-z"),
                    (_, true) => (&["TP", "ZTP"], "-x", "-a"),
                    _ => (&["ZTP"], "-x", "-a"),
                };
            l.funs(z_tail);
            l.0.push_str(&format!("| pipe2xyz -out {mid_q} {mid_out} -ov\n\n"));
            l.0.push_str(&format!("xyz2pipe -in {mid_q} {mid_in} -verb \\\n"));
            l.axis(a, false, false);
            if p.exchange_yz {
                l.funs(&["TP", "ZTP", "TP"]);
            }
            let dim = if p.exchange_ya { "-y" } else { "-a" };
            l.0.push_str(&format!(
                "| pipe2xyz -out {output} {dim} -ov\n\n#\n# spex keeps the intermediate {mid}\n"
            ));
        }
        _ => unreachable!("validated"),
    }
    if let Some(e) = &p.extrap {
        l.0.push_str(&ist_block(p, e, shape));
    }
    Ok(l.0)
}

/// The `nusPipe -fn SMILE` stage of `basicFT2/3.com -nusZF -smile`: the
/// indirect axes' windows, sizes and phases go to SMILE, which reconstructs
/// (and extrapolates) the indirect time domain of the X-processed data.
fn smile_stage(p: &ProcParams, e: &Extrapolation, three_d: bool) -> String {
    const INDENT: &str = "                    ";
    let indirect: Vec<&AxisProc> = [p.y.as_ref(), p.z.as_ref()]
        .into_iter()
        .flatten()
        .take(if three_d { 2 } else { 1 })
        .collect();
    let mut out = if three_d {
        "| nusPipe -fn SMILE -nDim 3 -maxIter 2048 -report 1 -sample None \\\n".to_string()
    } else {
        "| nusPipe -fn SMILE -nDim 2 -maxIter 2048 -nSigma 2.5 -report 1 -sample None \\\n"
            .to_string()
    };
    for (k, a) in ["x", "y"].iter().zip(&indirect) {
        let ap = &a.apod;
        let goff = if ap.goff == ZERO {
            String::new()
        } else {
            format!(" -{k}GOFF {}", ap.goff)
        };
        out.push_str(&format!(
            "{INDENT}-{k}Apod {} -{k}Q1 {} -{k}Q2 {} -{k}Q3 {} -{k}ELB {} -{k}GLB {}{goff} \\\n",
            ap.window.name(),
            ap.q1,
            ap.q2,
            ap.q3,
            ap.elb,
            ap.glb
        ));
    }
    // basicFT2.com computes its -xAlt/-xNeg but does not write them.
    let mut ft_flags = String::new();
    if three_d {
        for (k, a) in ["x", "y"].iter().zip(&indirect) {
            if a.ft.alt {
                ft_flags.push_str(&format!(" -{k}Alt"));
            }
            if a.ft.neg {
                ft_flags.push_str(&format!(" -{k}Neg"));
            }
        }
    }
    let t = e.smile_t();
    for (i, (k, a)) in ["x", "y"].iter().zip(&indirect).enumerate() {
        let last = i + 1 == indirect.len();
        out.push_str(&format!(
            "{INDENT}-{k}T {} -{k}P0 {} -{k}P1 {}{} \\\n",
            t[i],
            a.p0.text(),
            a.p1,
            if last { ft_flags.as_str() } else { "" }
        ));
    }
    out
}

/// `basicFT2/3.com -nusZF -smile` (nmrDraw's Special ▸ NUS-Style
/// Extrapolation ▸ SMILE), as `basicFT` lists it but for the header and the
/// clean-up: spex keeps the 3D form's intermediate; its runner writes `tmp/`
/// and `ft1/` in the job's scratch folder.
fn smile_script(p: &ProcParams, e: &Extrapolation, shape: Shape) -> String {
    let three_d = shape == Shape::ThreeD;
    let generator = if three_d {
        "basicFT3.com -noclean -nusZF -smile"
    } else {
        "basicFT2.com -nusZF -smile"
    };
    let mut l = Lines(format!(
        "#!/bin/csh\n\n#\n# Generated by spex in {generator} form.\n#\n\n"
    ));
    let input = csh_quote(p.pipeline_input());
    let output = csh_quote(&p.output);
    let y = p.y.as_ref().expect("validated");
    if !three_d {
        l.0.push_str(&format!("nmrPipe -in {input} \\\n"));
        l.axis(&p.x, false, true);
        l.fun("TP");
        l.0.push_str(&smile_stage(p, e, false));
        l.indirect_after_smile(y, true);
        l.fun("TP");
        if let Some(b) = &p.x.baseline {
            l.fun(&format!("{} -verb", poly_args(b)));
        }
        l.0.push_str(&format!("  -out {output} -ov\n"));
        return l.0;
    }
    let z = p.z.as_ref().expect("validated");
    let mid = csh_quote(p.intermediate.as_deref().expect("validated"));
    l.0.push_str(&format!("xyz2pipe -in {input} -x -verb \\\n"));
    l.axis(&p.x, false, true);
    l.0.push_str(&format!(
        "| pipe2xyz -out {SMILE_TMP_3D} -z -ov\n\nxyz2pipe -in {SMILE_TMP_3D} -x -verb \\\n"
    ));
    l.0.push_str(&smile_stage(p, e, true));
    l.0.push_str(&format!(
        "| pipe2xyz -out {SMILE_FT1_3D} -x -ov\n\nxyz2pipe -in {SMILE_FT1_3D} -x -verb \\\n"
    ));
    l.indirect_after_smile(y, false);
    l.funs(&["TP", "ZTP"]);
    if let Some(b) = &p.x.baseline {
        l.fun(&poly_args(b));
    }
    l.0.push_str(&format!(
        "| pipe2xyz -out {mid} -x -ov\n\nxyz2pipe -in {mid} -z -verb \\\n"
    ));
    l.indirect_after_smile(z, false);
    l.0.push_str(&format!(
        "| pipe2xyz -out {output} -z -ov\n\n#\n# spex keeps the intermediate {}; {SMILE_TMP_3D} and {SMILE_FT1_3D}\n\
         # go in the job's scratch folder\n",
        p.intermediate.as_deref().unwrap_or_default()
    ));
    l.0
}

/// `basicFT2/3.com -nusZF -ist`'s lines after the plain FT: the threshold
/// estimate and the IST call (nmrDraw's text but for the estimate's name;
/// spex keeps the estimate).
fn ist_block(p: &ProcParams, e: &Extrapolation, shape: Shape) -> String {
    let three_d = shape == Shape::ThreeD;
    let estimate = if three_d {
        IST_ESTIMATE_3D
    } else {
        IST_ESTIMATE_2D
    };
    let mut words: Vec<String> = [
        if three_d { "ist3D.com" } else { "ist2D.com" },
        "-us",
        "-istMaxRes",
        "$istMaxRes",
        "-nusZF",
        "-in",
    ]
    .map(String::from)
    .to_vec();
    words.push(csh_quote(&p.input));
    words.extend(["-istName".into(), csh_quote(&p.output)]);
    words.extend([
        "-mask".into(),
        "Auto".into(),
        "-xP0".into(),
        csh_quote(p.x.p0.text()),
    ]);
    if !three_d {
        words.push("-origArgs".into());
    }
    words.extend(e.args.iter().map(|a| csh_quote(a)));
    if e.method == NusMethod::Rist {
        words.push("-retain".into());
    }
    words.extend(e.zf_flags());
    format!(
        "\nset istMaxRes = (`specStat.com -in {} -brief -stat istMaxRes`)\n\n\
         #\n# spex keeps {estimate}, the plain FT the threshold is estimated from.\n\n{}",
        csh_quote(estimate),
        pretty_print("", &words)
    )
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
        let flags: Vec<String> = LpMode::ALL
            .iter()
            .map(|m| format!("-{}", m.name()))
            .collect();
        let flags: Vec<&str> = flags.iter().map(String::as_str).collect();
        let a = Args::new(&f.args, &["-pred", "-ord"], &flags)?;
        let modes: Vec<LpMode> = LpMode::ALL
            .into_iter()
            .filter(|m| a.has(&format!("-{}", m.name())))
            .collect();
        let mode = match modes[..] {
            [] => None,
            [m] => Some(m),
            _ => return None,
        };
        Some(Some(LinearPrediction {
            mode,
            pred: a.uint("-pred")?,
            ord: a.uint("-ord")?,
        }))
    }

    /// `SOL` or `POLY -time` at the start of the direct axis.
    fn solvent(&mut self) -> Option<Solvent> {
        match self.peek() {
            Some(f) if f.name == "SOL" => self.bare("SOL").map(|_| Solvent::Sol),
            Some(f) if f.name == "POLY" && f.args == ["-time"] => {
                self.i += 1;
                Some(Solvent::PolyTime)
            }
            _ => Some(Solvent::None),
        }
    }

    fn direct_axis(&mut self) -> Option<AxisProc> {
        let sol = self.solvent()?;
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
            sol: Solvent::None,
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

/// `xyz2pipe -in PATH -x|-z|-a [-verb]` → PATH; with `dim` empty,
/// `xyz2pipe -in PATH` (pseudo-3D).
fn xyz_in<'a>(stage: &'a Stage, dim: &str) -> Option<&'a str> {
    if stage.program_name() != "xyz2pipe" {
        return None;
    }
    let w = words(stage);
    if dim.is_empty() {
        let a = Args::new(&w, &["-in"], &[])?;
        return a.val("-in");
    }
    let a = Args::new(&w, &["-in"], &[dim, "-verb"])?;
    a.has(dim).then_some(())?;
    a.val("-in")
}

/// `pipe2xyz -out PATH [-x|-y|-z|-a] [-ov]` → (PATH, dim flag or "").
fn xyz_out(stage: &Stage) -> Option<(&str, &str)> {
    if stage.program_name() != "pipe2xyz" {
        return None;
    }
    let w = words(stage);
    let a = Args::new(&w, &["-out"], &["-x", "-y", "-z", "-a", "-ov"])?;
    let dims: Vec<&str> = ["-x", "-y", "-z", "-a"]
        .into_iter()
        .filter(|d| a.has(d))
        .collect();
    let dim = match dims[..] {
        [] => "",
        [d] => d,
        _ => return None,
    };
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

impl Cursor<'_> {
    /// X, TP, Y, TP, then X's baseline.
    fn xy(&mut self) -> Option<(AxisProc, AxisProc)> {
        let mut x = self.direct_axis()?;
        self.bare("TP")?;
        let y = self.indirect_axis()?;
        self.bare("TP")?;
        x.baseline = self.poly()?;
        Some((x, y))
    }

    fn bares(&mut self, names: &[&str]) -> Option<()> {
        for n in names {
            self.bare(n)?;
        }
        Some(())
    }
}

/// `nmrPipe -in PATH` → PATH.
fn nmrpipe_in(stage: &Stage) -> Option<String> {
    if stage.program_name() != "nmrPipe" {
        return None;
    }
    match &words(stage)[..] {
        ["-in", path] => Some(path.to_string()),
        _ => None,
    }
}

fn params(input: &str, output: &str, x: AxisProc) -> ProcParams {
    ProcParams {
        input: input.into(),
        output: output.into(),
        x,
        y: None,
        z: None,
        a: None,
        intermediate: None,
        exchange_yz: false,
        exchange_ya: false,
        pseudo3d: false,
        autophase: None,
        xy_plane: None,
        extrap: None,
        resample: None,
    }
}

/// `basicFT1.com`: one pipeline, the direct axis and its baseline.
fn parse_1d(pipes: &[Pipeline]) -> Option<ProcParams> {
    let [p] = pipes else {
        return None;
    };
    let (head, rest) = p.stages.split_first()?;
    let input = nmrpipe_in(head)?;
    let (last_words, output) = split_out(&words(rest.last()?))?;
    let mut c = cursor(rest, Some(last_words))?;
    let mut x = c.direct_axis()?;
    x.baseline = c.poly()?;
    c.done().then_some(())?;
    Some(params(&input, output, x))
}

fn parse_2d(pipes: &[Pipeline]) -> Option<ProcParams> {
    let [p] = pipes else {
        return None;
    };
    let (head, rest) = p.stages.split_first()?;
    let input = nmrpipe_in(head)?;
    let (last_words, output) = split_out(&words(rest.last()?))?;
    let mut c = cursor(rest, Some(last_words))?;
    let (x, y) = c.xy()?;
    c.done().then_some(())?;
    Some(ProcParams {
        y: Some(y),
        ..params(&input, output, x)
    })
}

/// `copyTau.com IN OUT -noverb -all`, the header copy that follows
/// `basicFT2.com -pseudo3D`'s pipeline.
fn is_copy_tau(p: &Pipeline, input: &str, output: &str) -> bool {
    let [s] = &p.stages[..] else { return false };
    s.program_name() == "copyTau.com" && words(s) == [input, output, "-noverb", "-all"]
}

/// `basicFT2.com -pseudo3D`: `xyz2pipe -in IN | … | pipe2xyz -out OUT`,
/// with or without the `copyTau.com` line after it.
fn parse_pseudo3d(pipes: &[Pipeline]) -> Option<ProcParams> {
    let p = match pipes {
        [p] => p,
        [p, tau] => {
            let input = xyz_in(p.stages.first()?, "")?;
            let output = xyz_out(p.stages.last()?)?.0;
            is_copy_tau(tau, input, output).then_some(p)?
        }
        _ => return None,
    };
    let (head, rest) = p.stages.split_first()?;
    let input = xyz_in(head, "")?;
    let (tail, mid) = rest.split_last()?;
    let (output, "") = xyz_out(tail)? else {
        return None;
    };
    let mut c = cursor(mid, None)?;
    let (x, y) = c.xy()?;
    c.done().then_some(())?;
    Some(ProcParams {
        y: Some(y),
        pseudo3d: true,
        ..params(input, output, x)
    })
}

/// `/bin/rm -rf DIR` removing the intermediate's directory (`basicFT3/4.com`
/// without `-noclean`).
fn is_cleanup(stages: &[Stage], intermediate: &str) -> bool {
    let [s] = stages else { return false };
    let dir = intermediate.rsplit_once('/').map_or("", |(d, _)| d);
    matches!(s.program.value.as_str(), "/bin/rm" | "rm")
        && !dir.is_empty()
        && words(s) == ["-rf", dir]
}

/// The two passes of a 3D/4D script, with the clean-up line dropped.
fn two_passes(pipes: &[Pipeline]) -> Option<(&Pipeline, &Pipeline)> {
    match pipes {
        [a, b] => Some((a, b)),
        [a, b, c] => {
            let mid = xyz_out(a.stages.last()?)?.0;
            is_cleanup(&c.stages, mid).then_some((a, b))
        }
        _ => None,
    }
}

fn parse_3d(pipes: &[Pipeline]) -> Option<ProcParams> {
    let (xy, z) = two_passes(pipes)?;

    let (head, rest) = xy.stages.split_first()?;
    let input = xyz_in(head, "-x")?;
    let (tail, mid_stages) = rest.split_last()?;
    let (mid, "-x") = xyz_out(tail)? else {
        return None;
    };
    let mut c = cursor(mid_stages, None)?;
    let (x, y) = c.xy()?;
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
        y: Some(y),
        z: Some(zp),
        intermediate: Some(mid.into()),
        exchange_yz,
        ..params(input, output, x)
    })
}

/// `basicFT4.com`: X, Y, Z in the first pass and A in the second, with
/// `-yz` and `-ya` moving the transposes and the output axis.
fn parse_4d(pipes: &[Pipeline]) -> Option<ProcParams> {
    let (first, second) = two_passes(pipes)?;

    let (head, rest) = first.stages.split_first()?;
    let input = xyz_in(head, "-x")?;
    let (tail, mid_stages) = rest.split_last()?;
    let (mid, mid_out) = xyz_out(tail)?;
    let mut c = cursor(mid_stages, None)?;
    let (x, y) = c.xy()?;
    c.bare("ZTP")?;
    let z = c.indirect_axis()?;
    let (exchange_yz, exchange_ya) = match (mid_out, c.peek()?.name) {
        ("-a", "TP") => {
            c.bare("TP")?;
            (true, false)
        }
        ("-x", "ZTP") => {
            c.bare("ZTP")?;
            (false, false)
        }
        ("-x", "TP") => {
            c.bares(&["TP", "ZTP"])?;
            (false, true)
        }
        _ => return None,
    };
    c.done().then_some(())?;

    let (head, rest) = second.stages.split_first()?;
    let mid_in = if exchange_yz { "-z" } else { "-a" };
    (xyz_in(head, mid_in)? == mid).then_some(())?;
    let (tail, a_stages) = rest.split_last()?;
    let (output, dim) = xyz_out(tail)?;
    let want = if exchange_ya { "-y" } else { "-a" };
    (dim == want).then_some(())?;
    let mut c = cursor(a_stages, None)?;
    let a = c.indirect_axis()?;
    if exchange_yz {
        c.bares(&["TP", "ZTP", "TP"])?;
    }
    c.done().then_some(())?;

    Some(ProcParams {
        y: Some(y),
        z: Some(z),
        a: Some(a),
        intermediate: Some(mid.into()),
        exchange_yz,
        exchange_ya,
        ..params(input, output, x)
    })
}

/// A one-stage `nmrPrintf "TEXT" [ARGS…]` command.
fn is_printf(p: &Pipeline, text: &str, rest: &[&str]) -> bool {
    let [s] = &p.stages[..] else { return false };
    s.program_name() == "nmrPrintf" && words(s).split_first() == Some((&text, rest))
}

/// What the `set xP0 = (`basicAutoPhase.com …`)` line says. The Y values
/// are absent in `basicFT1.com`'s form.
struct AutoPhaseCall {
    input: String,
    args: AutoPhaseArgs,
    pseudo3d: bool,
    x_p1: String,
    y: Option<(String, String, FtOptions)>,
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
        "-apaPlane",
        "-apxP1",
        "-apyP0",
        "-apyP1",
        "-apyFTARG",
        "-apOrd",
    ];
    valued.extend(ap_options!(&args).map(|(f, _, _)| f));
    let a = Args::new(rest, &valued, &["-apxz", "-pseudo3D"])?;
    args.ord = a.val("-apOrd")?.parse().ok()?;
    args.mode = match a.val("-apMode") {
        Some(m) => Some(AutoPhaseMode::from_name(m)?),
        None => None,
    };
    args.xz = a.has("-apxz");
    let plane = |flag: &str| -> Option<Option<u32>> {
        match a.val(flag) {
            Some(v) => Some(Some(v.parse().ok()?)),
            None => Some(None),
        }
    };
    let (plane_flag, other) = if args.xz {
        ("-apyPlane", "-apzPlane")
    } else {
        ("-apzPlane", "-apyPlane")
    };
    (!a.has(other)).then_some(())?;
    args.plane = plane(plane_flag)?;
    args.a_plane = plane("-apaPlane")?;
    for (flag, field, kind) in ap_options!(&mut args) {
        if let Some(v) = a.val(flag) {
            kind.accepts(v).then_some(())?;
            *field = Some(v.to_string());
        }
    }
    let y = match (a.val("-apyP0"), a.val("-apyP1"), a.val("-apyFTARG")) {
        (Some(p0), Some(p1), Some(ft)) => Some((p0.into(), p1.into(), parse_ft_arg(ft)?)),
        (None, None, None) => None,
        _ => return None,
    };
    Some(AutoPhaseCall {
        input: a.val("-in")?.into(),
        pseudo3d: a.has("-pseudo3D"),
        x_p1: a.val("-apxP1")?.into(),
        y,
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
    let Some(mut call) = call else {
        return (!p.x.p0.is_auto()).then_some(p);
    };
    p.x.p0.is_auto().then_some(())?;
    let shape = p.shape().ok()?;
    let copied = match (autophase_y_axis(&p, &call.args), &call.y) {
        (Some(y), Some((p0, p1, ft))) => *p0 == y.p0.text() && *p1 == y.p1 && *ft == y.ft,
        (None, None) => {
            // basicFT1.com writes -apxELB and -apWindow always: drop the defaults.
            let ap = &mut call.args;
            ap.x_elb.as_ref()?;
            ap.window.as_ref()?;
            if ap.x_elb.as_deref() == Some(p.x.apod.elb.as_str()) {
                ap.x_elb = None;
            }
            if ap.window.as_deref() == Some(AP_WINDOW_1D) {
                ap.window = None;
            }
            true
        }
        _ => false,
    };
    let matches = copied
        && call.input == p.pipeline_input()
        && call.x_p1 == p.x.p1
        && call.pseudo3d == p.pseudo3d
        && call.args.validate(shape).is_ok();
    matches.then_some(())?;
    p.autophase = Some(call.args);
    Some(p)
}

/// A one-stage pipeline's words, program first.
fn line_words(p: &Pipeline) -> Option<Vec<&str>> {
    let [s] = &p.stages[..] else { return None };
    let mut w = vec![s.program.value.as_str()];
    w.extend(words(s));
    Some(w)
}

/// The input template and plane of `basicFT2.com -xy`'s head.
type XyHead = (String, XyPlane);

/// `basicFT2.com -xy`'s head, `if (-e T) then`, `/bin/rm -f T`, `endif`,
/// `ext_xy.com IN T Z A` (`ext_xz.com IN T Y A`, `ext_xa.com IN T Y Z`): the
/// input template and the plane (`clean` still to be settled from the
/// tail), and the pipelines after it. A script without the head must not
/// call any of the three anywhere.
fn split_xy(pipes: &[Pipeline]) -> Option<(Option<XyHead>, &[Pipeline])> {
    let head: Option<Vec<Vec<&str>>> = pipes.iter().take(4).map(line_words).collect();
    let head = head.filter(|h| h.len() == 4);
    let Some(h) = head else {
        return no_ext_xy(pipes).then_some((None, pipes));
    };
    let (["if", "(-e", temp_paren, "then"], [rm, "-f", temp_rm], ["endif"]) =
        (&h[0][..], &h[1][..], &h[2][..])
    else {
        return no_ext_xy(pipes).then_some((None, pipes));
    };
    let [prog, input, temp, c1, c2] = &h[3][..] else {
        return None;
    };
    let axes = PlaneAxes::from_script(prog)?;
    let ok = temp_paren.strip_suffix(')') == Some(*temp)
        && matches!(*rm, "/bin/rm" | "rm")
        && temp_rm == temp;
    ok.then_some(())?;
    let (c1, c2): (u32, u32) = (c1.parse().ok()?, c2.parse().ok()?);
    let (y, z, a) = match axes {
        PlaneAxes::Xy => (1, c1, c2),
        PlaneAxes::Xz => (c1, 1, c2),
        PlaneAxes::Xa => (c1, c2, 1),
    };
    let plane = XyPlane {
        axes,
        temp: temp.to_string(),
        y,
        z,
        a,
        clean: false,
    };
    Some((Some((input.to_string(), plane)), &pipes[4..]))
}

fn no_ext_xy(pipes: &[Pipeline]) -> bool {
    !pipes
        .iter()
        .flat_map(|p| &p.stages)
        .any(|s| PlaneAxes::from_script(s.program_name()).is_some())
}

/// `basicFT2.com -xy`'s tail: `foreach i (T)`, `if (-e $i) then`, `/bin/rm
/// -f $i`, `endif`, `end`. The pipelines before it, if it is there.
fn strip_xy_cleanup<'a>(pipes: &'a [Pipeline], temp: &str) -> Option<&'a [Pipeline]> {
    let n = pipes.len().checked_sub(5)?;
    let tail: Option<Vec<Vec<&str>>> = pipes[n..].iter().map(line_words).collect();
    let tail = tail?;
    let list = format!("({temp})");
    let ok = tail[0] == ["foreach", "i", list.as_str()]
        && tail[1] == ["if", "(-e", "$i)", "then"]
        && (tail[2] == ["/bin/rm", "-f", "$i"] || tail[2] == ["rm", "-f", "$i"])
        && tail[3] == ["endif"]
        && tail[4] == ["end"];
    ok.then_some(&pipes[..n])
}

/// Ties `basicFT2.com -xy`'s plane to the 2D script read from the rest: the
/// pipeline reads the scratch FID, and an auto-phase call carries the
/// plane as `-apzPlane`/`-apaPlane` (when not 1).
fn attach_xy(
    mut p: ProcParams,
    xy: Option<XyHead>,
    call: &mut Option<AutoPhaseCall>,
) -> Option<ProcParams> {
    let Some((input, plane)) = xy else {
        return Some(p);
    };
    (p.shape().ok()? == Shape::TwoD && p.input == plane.temp).then_some(())?;
    if let Some(call) = call {
        let ap = &mut call.args;
        let want = |n: u32| (n != 1).then_some(n);
        (ap.plane == want(plane.z) && ap.a_plane == want(plane.a) && !ap.xz).then_some(())?;
        ap.plane = None;
        ap.a_plane = None;
    }
    p.input = input;
    p.xy_plane = Some(plane);
    Some(p)
}

/// The P0 in a job log line `Auto-Phase xP0: -98.0`, the auto-phase
/// block's second `nmrPrintf` (written when the script runs).
pub fn autophase_result(line: &str) -> Option<f64> {
    let v = line.trim().strip_prefix("Auto-Phase xP0:")?.trim();
    v.parse::<f64>().ok().filter(|p| p.is_finite())
}

/// `basicFT2/3.com -nusZF -ist [-retain]` (nmrDraw's listing or
/// [`emit`]'s): the plain FT pipelines, `set istMaxRes = (`specStat.com -in
/// ESTIMATE …`)`, the `ist2D/3D.com -us` call and, in nmrDraw's, the
/// estimate's removal.
fn parse_ist_extrap(pipes: &[Pipeline]) -> Option<ProcParams> {
    let program = |p: &Pipeline| p.stages.first().map(|s| s.program_name().to_string());
    let is_call = |p: &Pipeline| matches!(program(p).as_deref(), Some("ist2D.com" | "ist3D.com"));
    let calls: Vec<&Pipeline> = pipes.iter().filter(|p| is_call(p)).collect();
    let [call_pipe] = &calls[..] else {
        return None;
    };
    let [call] = &call_pipe.stages[..] else {
        return None;
    };
    let three_d = call.program_name() == "ist3D.com";
    let is_estimate = |p: &Pipeline| {
        program(p).as_deref() == Some("set")
            && p.stages[0]
                .args
                .first()
                .is_some_and(|t| t.value == "istMaxRes")
    };
    let estimate = pipes.iter().find(|p| is_estimate(p))?.stages[0]
        .flag_value("-in")?
        .value
        .clone();
    // nmrDraw's clean-up: `foreach i (TMP) / if (-e $i) then / /bin/rm -f
    // $i / endif / end` (2D) or `/bin/rm -rf ft2 ft3` (3D).
    let is_cleanup = |p: &Pipeline| {
        let w = words(&p.stages[0]);
        match program(p).as_deref() {
            Some("foreach" | "if" | "endif" | "end") => true,
            Some("/bin/rm" | "rm") => w == ["-f", "$i"] || w.first() == Some(&"-rf"),
            _ => false,
        }
    };
    let rest: Vec<Pipeline> = pipes
        .iter()
        .filter(|p| !is_call(p) && !is_estimate(p) && !is_cleanup(p))
        .cloned()
        .collect();
    let mut p = if three_d {
        parse_3d(&rest)?
    } else {
        parse_2d(&rest)?
    };
    (p.output == estimate).then_some(())?;

    let w = words(call);
    let head: [&str; 12] = [
        "-us",
        "-istMaxRes",
        "$istMaxRes",
        "-nusZF",
        "-in",
        &p.input,
        "-istName",
        w.get(7)?,
        "-mask",
        "Auto",
        "-xP0",
        p.x.p0.text(),
    ];
    (w.get(..12)? == head).then_some(())?;
    let output = w[7].to_string();
    let mut tail = &w[12..];
    if !three_d {
        tail = tail.strip_prefix(&["-origArgs"][..])?;
    }
    let mut e = Extrapolation::new(NusMethod::Ist);
    let mut i = 0;
    while i < tail.len() {
        match tail[i] {
            "-append" => {}
            "-retain" => e.method = NusMethod::Rist,
            f @ ("-yNUSZF" | "-zNUSZF") => {
                let n: u32 = tail.get(i + 1)?.strip_prefix("zf=")?.parse().ok()?;
                if f == "-yNUSZF" {
                    e.y_zf = Some(n);
                } else {
                    e.z_zf = Some(n);
                }
                i += 1;
            }
            a => e.args.push(a.to_string()),
        }
        i += 1;
    }
    p.output = output;
    p.extrap = Some(e);
    Some(p)
}

/// The `nusPipe -fn SMILE` stage: the indirect axes' windows (`-c` is not
/// SMILE's, so it stays Auto), and each axis' `-xT`/`-yT` and phase. The
/// fixed arguments must be `basicFT`'s.
struct SmileAxis {
    apod: Apod,
    t: u32,
    p0: String,
    p1: String,
    alt: bool,
    neg: bool,
}

fn smile_axes(stage: &Stage, ndim: usize) -> Option<Vec<SmileAxis>> {
    if stage.program_name() != "nusPipe" {
        return None;
    }
    let keys = if ndim == 3 {
        &["x", "y"][..]
    } else {
        &["x"][..]
    };
    let mut valued: Vec<String> = ["-fn", "-nDim", "-maxIter", "-report", "-sample"]
        .map(String::from)
        .to_vec();
    if ndim == 2 {
        valued.push("-nSigma".into());
    }
    let mut boolean: Vec<String> = Vec::new();
    for k in keys {
        for f in [
            "Apod", "Q1", "Q2", "Q3", "ELB", "GLB", "GOFF", "T", "P0", "P1",
        ] {
            valued.push(format!("-{k}{f}"));
        }
        if ndim == 3 {
            boolean.extend([format!("-{k}Alt"), format!("-{k}Neg")]);
        }
    }
    let valued: Vec<&str> = valued.iter().map(String::as_str).collect();
    let boolean: Vec<&str> = boolean.iter().map(String::as_str).collect();
    let w = words(stage);
    let a = Args::new(&w, &valued, &boolean)?;
    let fixed = [
        ("-fn", "SMILE"),
        ("-nDim", if ndim == 3 { "3" } else { "2" }),
        ("-maxIter", "2048"),
        ("-report", "1"),
        ("-sample", "None"),
    ];
    for (f, v) in fixed {
        (a.val(f)? == v).then_some(())?;
    }
    if ndim == 2 {
        (a.val("-nSigma")? == "2.5").then_some(())?;
    }
    keys.iter()
        .map(|k| {
            let f = |n: &str| format!("-{k}{n}");
            Some(SmileAxis {
                apod: Apod {
                    window: Window::from_name(a.val(&f("Apod"))?)?,
                    q1: a.num(&f("Q1"))?,
                    q2: a.num(&f("Q2"))?,
                    q3: a.num(&f("Q3"))?,
                    elb: a.num_or_zero(&f("ELB"))?,
                    glb: a.num_or_zero(&f("GLB"))?,
                    goff: a.num_or_zero(&f("GOFF"))?,
                    c: None,
                },
                t: a.val(&f("T"))?.parse().ok().filter(|t| *t > 0)?,
                p0: a.num(&f("P0"))?,
                p1: a.num(&f("P1"))?,
                alt: a.has(&f("Alt")),
                neg: a.has(&f("Neg")),
            })
        })
        .collect()
}

impl Cursor<'_> {
    /// An indirect axis after SMILE: `ZF FT PS [POLY]`, with SMILE's window.
    fn after_smile(&mut self, s: &SmileAxis) -> Option<AxisProc> {
        let zf = self.zf()?;
        let ft = self.ft()?;
        let (p0, p1) = self.ps(false)?;
        // SMILE phases with the same values the PS stage writes.
        (p0.text() == s.p0 && p1 == s.p1).then_some(())?;
        let baseline = self.poly()?;
        Some(AxisProc {
            sol: Solvent::None,
            lp: None,
            apod: s.apod.clone(),
            zf,
            ft,
            p0,
            p1,
            ext: None,
            baseline,
        })
    }
}

/// `-xT`/`-yT` as `NDAPOD` and NUS zero fill: the default `zf=1` when the
/// size is even, else `zf=0`. The script reads back the same either way.
fn smile_td(e: &mut Extrapolation, axes: &[SmileAxis]) {
    for (i, a) in axes.iter().enumerate() {
        let (td, zf) = if a.t % 2 == 0 {
            (a.t / 2, None)
        } else {
            (a.t, Some(0))
        };
        e.td.push(td);
        if i == 0 {
            e.y_zf = zf;
        } else {
            e.z_zf = zf;
        }
    }
}

/// `basicFT2/3.com -nusZF -smile` (nmrDraw's listing or [`emit`]'s);
/// `basicFT3.com`'s clean-up line is skipped.
fn parse_smile_extrap(pipes: &[Pipeline]) -> Option<ProcParams> {
    let has_smile = pipes
        .iter()
        .any(|p| p.stages.iter().any(|s| s.program_name() == "nusPipe"));
    if !has_smile {
        return None;
    }
    let pipes: Vec<&Pipeline> = pipes
        .iter()
        .filter(|p| {
            !p.stages
                .first()
                .is_some_and(|s| matches!(s.program_name(), "/bin/rm" | "rm"))
        })
        .collect();
    let mut e = Extrapolation::new(NusMethod::Smile);
    match pipes[..] {
        [p] => {
            let (head, rest) = p.stages.split_first()?;
            let input = nmrpipe_in(head)?;
            let k = rest.iter().position(|s| s.program_name() == "nusPipe")?;
            let axes = smile_axes(&rest[k], 2)?;
            let mut c = cursor(&rest[..k], None)?;
            let mut x = c.direct_axis()?;
            c.bare("TP")?;
            c.done().then_some(())?;
            let (last_words, output) = split_out(&words(rest[k + 1..].last()?))?;
            let mut c = cursor(&rest[k + 1..], Some(last_words))?;
            let y = c.after_smile(&axes[0])?;
            c.bare("TP")?;
            x.baseline = c.poly()?;
            c.done().then_some(())?;
            smile_td(&mut e, &axes);
            Some(ProcParams {
                y: Some(y),
                extrap: Some(e),
                ..params(&input, output, x)
            })
        }
        [a, b, c, d] => {
            let input = xyz_in(a.stages.first()?, "-x")?;
            let (tail, mid) = a.stages[1..].split_last()?;
            (xyz_out(tail)? == (SMILE_TMP_3D, "-z")).then_some(())?;
            let mut cur = cursor(mid, None)?;
            let mut x = cur.direct_axis()?;
            cur.done().then_some(())?;

            (xyz_in(b.stages.first()?, "-x")? == SMILE_TMP_3D).then_some(())?;
            let [_, smile, tail] = &b.stages[..] else {
                return None;
            };
            let axes = smile_axes(smile, 3)?;
            (xyz_out(tail)? == (SMILE_FT1_3D, "-x")).then_some(())?;

            (xyz_in(c.stages.first()?, "-x")? == SMILE_FT1_3D).then_some(())?;
            let (tail, mid) = c.stages[1..].split_last()?;
            let (inter, "-x") = xyz_out(tail)? else {
                return None;
            };
            let mut cur = cursor(mid, None)?;
            let y = cur.after_smile(&axes[0])?;
            cur.bares(&["TP", "ZTP"])?;
            x.baseline = cur.poly()?;
            cur.done().then_some(())?;

            (xyz_in(d.stages.first()?, "-z")? == inter).then_some(())?;
            let (tail, mid) = d.stages[1..].split_last()?;
            let (output, "-z") = xyz_out(tail)? else {
                return None;
            };
            let mut cur = cursor(mid, None)?;
            let z = cur.after_smile(&axes[1])?;
            cur.done().then_some(())?;
            // SMILE's FT flags are the FT stages' own.
            for (s, a) in axes.iter().zip([&y, &z]) {
                (s.alt == a.ft.alt && s.neg == a.ft.neg).then_some(())?;
            }
            smile_td(&mut e, &axes);
            Some(ProcParams {
                y: Some(y),
                z: Some(z),
                intermediate: Some(inter.into()),
                extrap: Some(e),
                ..params(input, output, x)
            })
        }
        _ => None,
    }
}

/// Reads a script of [`emit`]'s (or `basicFT1/2/3/4.com`'s) form back into
/// its parameters; `None` for anything else.
pub fn parse(text: &str) -> Option<ProcParams> {
    let script = ComScript::parse(text);
    let (resample, pipelines) = ResampleCall::split(script.pipelines());
    if resample.is_some() {
        // NUS Resampling: the rest processes the resampled FID.
        let mut p = parse_pipelines(pipelines)?;
        let r = resample?;
        if p.input != r.output {
            return None;
        }
        p.input = r.input.clone();
        p.resample = Some(r);
        return p.validate().ok().map(|_| p);
    }
    parse_pipelines(pipelines)
}

fn parse_pipelines(pipelines: &[crate::script_ast::Pipeline]) -> Option<ProcParams> {
    if let Some(p) = parse_smile_extrap(pipelines) {
        return p.validate().ok().map(|_| p);
    }
    if let Some(p) = parse_ist_extrap(pipelines) {
        return p.validate().ok().map(|_| p);
    }
    let (mut xy, pipes) = split_xy(pipelines)?;
    let (mut call, mut pipes) = split_autophase(pipes)?;
    if let Some((_, plane)) = &mut xy
        && let Some(rest) = strip_xy_cleanup(pipes, &plane.temp)
    {
        plane.clean = true;
        pipes = rest;
    }
    let first = pipes.first()?.stages.first()?;
    let p = match first.program_name() {
        "nmrPipe" if xy.is_some() => parse_2d(pipes)?,
        "nmrPipe" => parse_2d(pipes).or_else(|| parse_1d(pipes))?,
        "xyz2pipe" if xy.is_none() => parse_3d(pipes)
            .or_else(|| parse_4d(pipes))
            .or_else(|| parse_pseudo3d(pipes))?,
        _ => return None,
    };
    let p = attach_xy(p, xy, &mut call)?;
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
                td: Vec::new(),
            },
            "test.fid",
        )
        .unwrap()
    }

    #[test]
    fn defaults_follow_the_direct_axis_label() {
        let p = hn2d();
        assert_eq!(p.x.sol, Solvent::Sol);
        assert_eq!(p.x.ext.as_ref().unwrap().x1, "3%");
        assert_eq!(p.x.baseline, Some(Baseline::default()));
        assert_eq!(p.x.apod.q3, "2");
        assert_eq!(p.y.as_ref().unwrap().apod.q3, "1");

        let h1 = ProcParams::defaults(
            &FidInfo {
                ndim: 3,
                x_label: "H1".into(),
                td: Vec::new(),
            },
            "fid/test%03d.fid",
        )
        .unwrap();
        assert_eq!(h1.x.sol, Solvent::None);
        assert_eq!(h1.x.ext.as_ref().unwrap().xn, "100%");
        assert_eq!(h1.x.baseline, None);
        assert_eq!(h1.z.as_ref().unwrap().apod.q1, "0.50");
        assert_eq!(h1.output, DEFAULT_OUTPUT_3D);

        for ndim in [0, 5] {
            let info = FidInfo {
                ndim,
                x_label: "HN".into(),
                td: Vec::new(),
            };
            assert!(ProcParams::defaults(&info, "x").is_err());
        }
    }

    #[test]
    fn first_point_scale_auto_follows_p1() {
        let mut p = hn2d();
        assert_eq!(p.y.as_mut().unwrap().first_point_scale(), "0.5");
        p.y.as_mut().unwrap().p1 = "-180".into();
        assert_eq!(p.y.as_mut().unwrap().first_point_scale(), "1.0");
        p.y.as_mut().unwrap().apod.c = Some("0.7".into());
        assert_eq!(p.y.as_mut().unwrap().first_point_scale(), "0.7");
    }

    #[test]
    fn emit_parse_round_trip() {
        let mut p = hn2d();
        p.y.as_mut().unwrap().lp = Some(LinearPrediction {
            mode: Some(LpMode::Fb),
            pred: Some(32),
            ord: Some(8),
        });
        p.y.as_mut().unwrap().apod.window = Window::Em;
        p.y.as_mut().unwrap().ft = FtOptions {
            neg: true,
            alt: true,
            auto: false,
        };
        p.y.as_mut().unwrap().zf = ZeroFill {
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
        assert_eq!(back.y.as_mut().unwrap().apod.c.take(), Some("0.5".into()));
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
        p.y.as_mut().unwrap().sol = Solvent::Sol;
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
        y.y.as_mut().unwrap().p0 = Phase::Auto;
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
