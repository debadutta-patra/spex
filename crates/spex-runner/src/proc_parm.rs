//! nmrDraw's processing parameter file (`procParm.txt`): Settings ▸ Read
//! Parameters / Save Parameters of its processing panel (ticket `P1-23`).
//!
//! The file is one `KEY value` per line, the key padded to 15 columns
//! (`%-15s %s`): `VERSION, NUS_FLAG, ftScriptName, nusScriptName, auxArgs,
//! stripArgs, yzFlag, xSOL, xEXTX1, xEXTXN, xBASE_FT1_VAL, EXTRAP_VAL`, then
//! for each of x, y, z, a: `Q1 Q2 Q3 ELB GLB GOFF ZF ZF_AUTO P0 P1
//! LP_FLAG_VAL LP_VAL LP_ORD BASE_VAL FT_VAL`. Menu values are written as
//! `<index> <text>`; the indices were settled by saving one file per menu
//! choice in nmrDraw 12.6 (`tests/data/proc_parm/`, `P1_PROC_PARITY.md`
//! §5.3):
//!
//! | Key | Entries |
//! |---|---|
//! | `xSOL` | 0 Auto, 1 SOL, 2 POLY,time, 3 NULL |
//! | `?BASE_VAL`, `xBASE_FT1_VAL` | 0 None, 1 ord=0, 2 ord=1, 3 ord=2, 4 ord=3, 5 ord=4 |
//! | `?LP_VAL` | 0 fb, 1 f, 2 b, 3 mir |
//! | `?FT_VAL` | 0 None, 1 neg, 2 alt, 3 neg,alt |
//! | `EXTRAP_VAL` | 0 None, 1 IST, 2 RIST, 3 SMILE, 4 HMSIST, 5 NESTA, 6 MAXENT |
//!
//! **How nmrDraw turns the panel into a script.** It runs `basicFT%d.com …
//! -list -noexec` with a flag only for a field that differs from the
//! panel's own default (the values a fresh panel shows: Q1 0.5, Q2 0.95,
//! Q3 2 on X and 1 elsewhere, 0.0 for the rest, ZF 1 with rounding, SOL and
//! "Order 4" baseline on `HN*` data, Auto and None otherwise), and always
//! with `-xEXTX1/-xEXTXN`. A field at its panel default therefore means
//! `basicFT`'s own default, which can differ (`basicFT1.com` uses `-end
//! 0.5 -pow 1 -elb 1.0`; `basicFT3.com` writes `0.50`; "Order 4" on `HN*`
//! data is plain `POLY -auto`). [`params_from_parm`] and [`parm_from_params`]
//! follow that rule both ways, so a file nmrDraw saved gives the script
//! nmrDraw wrote for it, and is written back unchanged.
//!
//! Where spex differs, on purpose:
//! - `xSOL 3 NULL` removes the solvent filter. nmrDraw 12.6 passes no flag
//!   for it, so its script keeps `SOL` on `HN*` data.
//! - The menus cover less than the script model: anything the file cannot
//!   hold (another window than `SP`, `ZF -size/-pad`, `FT -auto`, an
//!   explicit first-point scale, `LP -pred`, a baseline order above 4, no
//!   `EXT`, Y/A exchange, the auto-phase options) is reported as a note by
//!   [`parm_from_params`] and left out.
//! - Keys spex does not model (`NUS_FLAG`, `nusScriptName`, `auxArgs`,
//!   `stripArgs`, `xBASE_FT1_VAL`, `EXTRAP_VAL`, the axes the data lacks)
//!   are carried over from the file being replaced; [`params_from_parm`]
//!   notes the ones that would change the script.
//!
//! nmrDraw also names the parameter file in Update Script's status line
//! ("Parameter Output: procParm.txt") once Read or Save Parameters has set
//! it, but 12.6 does not rewrite the file there.

use crate::RunnerError;
use crate::nus_script::{Extrapolation, NusMethod};
use crate::proc_script::{
    AxisProc, Baseline, Extract, FidInfo, FtOptions, LinearPrediction, LpMode, Phase, ProcParams,
    Shape, Solvent, Window, ZeroFill, ZfMode,
};

/// The format version nmrDraw 12.6 writes; spex writes it into new files.
pub const NMRDRAW_VERSION: &str = "Version 12.6 2026.002.18.29";

/// nmrDraw's default parameter file name (its Save Parameters chooser).
pub const DEFAULT_PARM_NAME: &str = "procParm.txt";

const SOL_MENU: [&str; 4] = ["Auto", "SOL", "POLY,time", "NULL"];
const BASE_MENU: [&str; 6] = ["None", "ord=0", "ord=1", "ord=2", "ord=3", "ord=4"];
const LP_MENU: [&str; 4] = ["fb", "f", "b", "mir"];
const FT_MENU: [&str; 4] = ["None", "neg", "alt", "neg,alt"];
const EXTRAP_MENU: [&str; 7] = ["None", "IST", "RIST", "SMILE", "HMSIST", "NESTA", "MAXENT"];
/// The NUS Reconstruction menu ([`NusMethod`] order). nmrDraw shows "NMRPipe
/// IST", "NMRPipe RIST", "SMILE", "hmsIST", "NESTA", "RNMRTK MaxEnt"; the
/// file's text is not observed, so spex writes `EXTRAP_VAL`'s words.
const NUS_RECON_MENU: [&str; 6] = ["IST", "RIST", "SMILE", "HMSIST", "NESTA", "MAXENT"];

/// The keys before the per-axis block, in nmrDraw's order.
const HEAD_KEYS: [&str; 12] = [
    "VERSION",
    "NUS_FLAG",
    "ftScriptName",
    "nusScriptName",
    "auxArgs",
    "stripArgs",
    "yzFlag",
    "xSOL",
    "xEXTX1",
    "xEXTXN",
    "xBASE_FT1_VAL",
    "EXTRAP_VAL",
];

/// The per-axis keys, without the axis letter, in nmrDraw's order.
const AXIS_KEYS: [&str; 15] = [
    "Q1",
    "Q2",
    "Q3",
    "ELB",
    "GLB",
    "GOFF",
    "ZF",
    "ZF_AUTO",
    "P0",
    "P1",
    "LP_FLAG_VAL",
    "LP_VAL",
    "LP_ORD",
    "BASE_VAL",
    "FT_VAL",
];

const AXES: [char; 4] = ['x', 'y', 'z', 'a'];

/// A parameter file: its `KEY value` lines in order. Values are kept as
/// written, so a file read and written again is unchanged.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProcParm {
    entries: Vec<(String, String)>,
}

impl ProcParm {
    /// Reads `KEY value` lines; blank lines are skipped. A line with a key
    /// and no value has the empty value.
    pub fn parse(text: &str) -> Result<Self, RunnerError> {
        let mut entries = Vec::new();
        for line in text.lines() {
            let line = line.trim_end();
            if line.trim().is_empty() {
                continue;
            }
            let (key, value) = match line.split_once(char::is_whitespace) {
                Some((k, v)) => (k, v.trim_start()),
                None => (line, ""),
            };
            if key.chars().any(char::is_control) || value.chars().any(char::is_control) {
                return Err(bad(format!("{key}: control characters in the line")));
            }
            entries.push((key.to_string(), value.to_string()));
        }
        if entries.is_empty() {
            return Err(bad("an empty parameter file".into()));
        }
        Ok(ProcParm { entries })
    }

    /// The file a fresh nmrDraw panel saves for this data (its defaults),
    /// with `ft_script` as the FT script name.
    pub fn nmrdraw_defaults(info: &FidInfo, ft_script: &str) -> Self {
        let mut entries: Vec<(String, String)> = Vec::new();
        let mut push = |k: String, v: String| entries.push((k, v));
        let hn = info.is_hn();
        let head: [(&str, String); 12] = [
            ("VERSION", NMRDRAW_VERSION.into()),
            ("NUS_FLAG", "0".into()),
            ("ftScriptName", ft_script.into()),
            ("nusScriptName", "nmr_nus.com".into()),
            ("auxArgs", "None".into()),
            ("stripArgs", "-ns 128".into()),
            ("yzFlag", "0".into()),
            ("xSOL", panel_sol(hn)),
            ("xEXTX1", if hn { "3%" } else { "0%" }.into()),
            ("xEXTXN", if hn { "47%" } else { "100%" }.into()),
            ("xBASE_FT1_VAL", menu(&BASE_MENU, 0)),
            ("EXTRAP_VAL", menu(&EXTRAP_MENU, 0)),
        ];
        for (k, v) in head {
            push(k.into(), v);
        }
        for axis in AXES {
            for key in AXIS_KEYS {
                push(format!("{axis}{key}"), panel_default(axis, key, hn));
            }
        }
        ProcParm { entries }
    }

    pub fn get(&self, key: &str) -> Option<&str> {
        self.entries
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v.as_str())
    }

    /// Replaces the value of `key`, or adds the line at the end.
    pub fn set(&mut self, key: &str, value: impl Into<String>) {
        let value = value.into();
        match self.entries.iter_mut().find(|(k, _)| k == key) {
            Some(e) => e.1 = value,
            None => self.entries.push((key.into(), value)),
        }
    }

    pub fn entries(&self) -> impl Iterator<Item = (&str, &str)> {
        self.entries.iter().map(|(k, v)| (k.as_str(), v.as_str()))
    }

    /// nmrDraw's text: `%-15s %s` per line.
    pub fn to_text(&self) -> String {
        self.entries
            .iter()
            .map(|(k, v)| format!("{k:<15} {v}\n"))
            .collect()
    }

    /// The FT script name (Settings ▸ FT Script), if set.
    pub fn ft_script(&self) -> Option<&str> {
        self.get("ftScriptName").filter(|v| !v.is_empty())
    }

    /// The menu index of `key` (`<index> <text>`), checked against `menu`.
    fn index(&self, key: &str, menu: &[&str]) -> Result<Option<usize>, RunnerError> {
        let Some(v) = self.get(key) else {
            return Ok(None);
        };
        let first = v.split_whitespace().next().unwrap_or("");
        match first.parse::<usize>() {
            Ok(i) if i < menu.len() => Ok(Some(i)),
            _ => Err(bad(format!(
                "{key}: {v:?} is not one of {}",
                menu.iter()
                    .enumerate()
                    .map(|(i, t)| format!("{i} {t}"))
                    .collect::<Vec<_>>()
                    .join(", ")
            ))),
        }
    }
}

fn bad(msg: String) -> RunnerError {
    RunnerError::Script(format!("procParm: {msg}"))
}

fn menu(entries: &[&str], i: usize) -> String {
    format!("{i} {}", entries[i])
}

fn panel_sol(hn: bool) -> String {
    menu(&SOL_MENU, if hn { 1 } else { 0 })
}

/// What a fresh nmrDraw panel shows for `{axis}{key}`.
fn panel_default(axis: char, key: &str, hn: bool) -> String {
    match key {
        "Q1" => "0.5".into(),
        "Q2" => "0.95".into(),
        "Q3" => if axis == 'x' { "2" } else { "1" }.into(),
        "ZF" | "ZF_AUTO" => "1".into(),
        "LP_FLAG_VAL" => "0".into(),
        "LP_VAL" => menu(&LP_MENU, 0),
        "LP_ORD" => "8".into(),
        "BASE_VAL" => menu(&BASE_MENU, if axis == 'x' && hn { 5 } else { 0 }),
        "FT_VAL" => menu(&FT_MENU, 0),
        _ => "0.0".into(),
    }
}

/// The panel loaded from a parameter file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParmLoad {
    pub params: ProcParams,
    /// Settings ▸ FT Script from the file.
    pub ft_script: Option<String>,
    /// What the file asks for that the script will not do.
    pub notes: Vec<String>,
}

/// The axes of `p` with nmrDraw's letters.
fn axes_mut(p: &mut ProcParams) -> Vec<(char, &mut AxisProc)> {
    let ProcParams { x, y, z, a, .. } = p;
    [Some(x), y.as_mut(), z.as_mut(), a.as_mut()]
        .into_iter()
        .zip(AXES)
        .filter_map(|(ax, c)| ax.map(|ax| (c, ax)))
        .collect()
}

/// The processing parameters nmrDraw's panel holds after Read Parameters on
/// this data: basicFT's defaults (`ProcParams::defaults`, or the pseudo-3D
/// ones), with each field the file changes from the panel's default.
pub fn params_from_parm(
    parm: &ProcParm,
    info: &FidInfo,
    input: &str,
    pseudo3d: bool,
) -> Result<ParmLoad, RunnerError> {
    let mut p = if pseudo3d {
        ProcParams::pseudo3d_defaults(info, input)?
    } else {
        ProcParams::defaults(info, input)?
    };
    let defaults = p.clone();
    let hn = info.is_hn();
    let mut notes = Vec::new();
    // A value that is not the panel's default (absent keys are defaults).
    let changed = |key: &str, axis: char, short: &str| -> Option<String> {
        let v = parm.get(key)?;
        (v != panel_default(axis, short, hn)).then(|| v.to_string())
    };

    // Solvent filter: the value is used only when it is not the panel's.
    if parm.get("xSOL").is_some_and(|v| v != panel_sol(hn)) {
        p.x.sol = match parm.index("xSOL", &SOL_MENU)? {
            Some(1) => Solvent::Sol,
            Some(2) => Solvent::PolyTime,
            Some(3) => Solvent::None,
            _ => defaults.x.sol,
        };
    }
    // nmrDraw passes the region always.
    if let (Some(x1), Some(xn)) = (parm.get("xEXTX1"), parm.get("xEXTXN")) {
        p.x.ext = Some(Extract {
            x1: x1.into(),
            xn: xn.into(),
            sw: true,
        });
    }

    let mut any_lp = false;
    for (axis, a) in axes_mut(&mut p) {
        let key = |k: &str| format!("{axis}{k}");
        let ap = &mut a.apod;
        for (k, field) in [
            ("Q1", &mut ap.q1),
            ("Q2", &mut ap.q2),
            ("Q3", &mut ap.q3),
            ("ELB", &mut ap.elb),
            ("GLB", &mut ap.glb),
            ("GOFF", &mut ap.goff),
        ] {
            if let Some(v) = changed(&key(k), axis, k) {
                *field = v;
            }
        }
        if changed(&key("ZF"), axis, "ZF").is_some()
            || changed(&key("ZF_AUTO"), axis, "ZF_AUTO").is_some()
        {
            let count = parm.get(&key("ZF")).unwrap_or("1");
            a.zf = ZeroFill {
                mode: ZfMode::Zf,
                count: count
                    .parse()
                    .map_err(|_| bad(format!("{}: {count:?} is not a whole number", key("ZF"))))?,
                auto: parm.get(&key("ZF_AUTO")).unwrap_or("1") != "0",
            };
        }
        if let Some(v) = changed(&key("P0"), axis, "P0") {
            a.p0 = Phase::from_text(&v);
        }
        if let Some(v) = changed(&key("P1"), axis, "P1") {
            a.p1 = v;
        }
        if let Some(i) = parm.index(&key("FT_VAL"), &FT_MENU)?
            && i != 0
        {
            a.ft = FtOptions {
                neg: i & 1 == 1,
                alt: i & 2 == 2,
                auto: false,
            };
        }
        if axis != 'x' && changed(&key("BASE_VAL"), axis, "BASE_VAL").is_none() {
            a.baseline = basicft_baseline(axis, &a.p1, a.baseline);
        } else if changed(&key("BASE_VAL"), axis, "BASE_VAL").is_some() {
            a.baseline = match parm.index(&key("BASE_VAL"), &BASE_MENU)? {
                Some(0) | None => None,
                Some(i) => Some(Baseline {
                    ord: Some(i as u32 - 1),
                }),
            };
        }
        if axis != 'x' && parm.get(&key("LP_FLAG_VAL")).is_some_and(|v| v != "0") {
            any_lp = true;
            let ord_text = parm.get(&key("LP_ORD")).unwrap_or("8");
            let ord: u32 = ord_text.parse().map_err(|_| {
                bad(format!(
                    "{}: {ord_text:?} is not a whole number",
                    key("LP_ORD")
                ))
            })?;
            let mode = match parm.index(&key("LP_VAL"), &LP_MENU)?.unwrap_or(0) {
                0 => LpMode::Fb,
                1 => LpMode::F,
                2 => LpMode::B,
                // Mirror image: nmrDraw picks the form from P1.
                _ => mirror_mode(&a.p1),
            };
            a.lp = Some(LinearPrediction {
                mode: Some(mode),
                pred: None,
                ord: Some(ord),
            });
        }
    }

    if parm.get("yzFlag").is_some_and(|v| v != "0") {
        if matches!(p.shape()?, Shape::ThreeD | Shape::FourD) {
            p.exchange_yz = true;
        } else {
            notes.push("Exchange Y and Z Axis applies to 3D and 4D data: left off.".into());
        }
    }
    // nmrDraw renames the output when linear prediction is on.
    if any_lp {
        match p.shape()? {
            Shape::TwoD => p.output = "lp.ft2".into(),
            Shape::ThreeD => p.output = "lp/test%03d.ft3".into(),
            _ => {}
        }
    }

    // In NUS mode EXTRAP_VAL is the Extrapolate checkbox (NusParm).
    let nus_mode = parm.get("NUS_FLAG").is_some_and(|v| v != "0");
    if !nus_mode
        && let Some(i) = parm.index("EXTRAP_VAL", &EXTRAP_MENU)?
        && let Some(method) = NusMethod::from_extrap_index(i)
    {
        let shape = p.shape()?;
        if !matches!(method, NusMethod::Ist | NusMethod::Rist | NusMethod::Smile) {
            notes.push(format!(
                "NUS-Style Extrapolation {}: spex writes IST, RIST and SMILE only; the script does plain FT.",
                method.label()
            ));
        } else if !matches!(shape, Shape::TwoD | Shape::ThreeD) {
            notes.push("NUS-Style Extrapolation applies to 2D and 3D data: left off.".into());
        } else {
            if any_lp {
                notes.push(
                    "Linear prediction is not used with NUS-Style Extrapolation: left off.".into(),
                );
                for (_, a) in axes_mut(&mut p) {
                    a.lp = None;
                }
            }
            if p.exchange_yz {
                notes.push(
                    "Exchange Y and Z is not written with NUS-Style Extrapolation: left off."
                        .into(),
                );
                p.exchange_yz = false;
            }
            p.output = match shape {
                Shape::TwoD => format!("{}.ft2", method.stem()),
                _ => format!("{}/test%03d.ft3", method.stem()),
            };
            let mut e = Extrapolation::new(method);
            e.args = extrap_args_of(&basicft_args(parm, info, false)?);
            if method == NusMethod::Smile {
                e.td = info.td.clone();
            }
            p.extrap = Some(e);
        }
    }
    if parm.get("NUS_FLAG").is_some_and(|v| v != "0") {
        notes.push(
            "NUS mode: the FT script is the plain one; the reconstruction is the NUS script."
                .into(),
        );
    }
    if let Some(aux) = parm
        .get("auxArgs")
        .filter(|v| *v != "None" && !v.is_empty())
    {
        notes.push(format!(
            "Other Options ({aux}) are not applied: spex writes the script itself."
        ));
    }
    if let Some(i) = parm.index("xBASE_FT1_VAL", &BASE_MENU)?
        && i != 0
    {
        notes.push(format!(
            "The interferogram baseline correction ({}) is not supported.",
            BASE_MENU[i]
        ));
    }

    p.validate()?;
    Ok(ParmLoad {
        params: p,
        ft_script: parm.ft_script().map(str::to_string),
        notes,
    })
}

/// basicFT's default baseline of an indirect axis: `POLY -auto -ord 0` when
/// its P1 is 360 ± 10 degrees (`basicFT2.com -help`, note 7), else `default`.
fn basicft_baseline(axis: char, p1: &str, default: Option<Baseline>) -> Option<Baseline> {
    match p1.parse::<f64>() {
        Ok(v) if axis != 'x' && (v - 360.0).abs() <= 10.0 => Some(Baseline { ord: Some(0) }),
        _ => default,
    }
}

/// nmrDraw's rule for "Mirror Image": `ps90-180` when P1 is 180, else
/// `ps0-0` (observed with P0/P1 -90/180, -45/180, 0/0, 90/0, -90/0, -180/360).
fn mirror_mode(p1: &str) -> LpMode {
    match p1.parse::<f64>() {
        Ok(v) if (v - 180.0).abs() < 1e-9 => LpMode::Ps90_180,
        _ => LpMode::Ps0_0,
    }
}

/// Settings ▸ Save Parameters: the file for `params`, starting from `base`
/// (the file being replaced: its unmodelled keys are kept) or from nmrDraw's
/// defaults. Returns the file and what it could not hold.
pub fn parm_from_params(
    params: &ProcParams,
    info: &FidInfo,
    ft_script: &str,
    base: Option<&ProcParm>,
) -> Result<(ProcParm, Vec<String>), RunnerError> {
    params.validate()?;
    let shape = params.shape()?;
    let defaults = if params.pseudo3d {
        ProcParams::pseudo3d_defaults(info, &params.input)?
    } else if params.xy_plane.is_some() {
        ProcParams::xy_plane_defaults(info, &params.input)?
    } else {
        ProcParams::defaults(info, &params.input)?
    };
    if defaults.shape()? != shape {
        return Err(bad(format!(
            "the parameters are for {shape:?} processing, the FID is {:?}",
            defaults.shape()?
        )));
    }
    let hn = info.is_hn();
    let mut parm = base
        .cloned()
        .unwrap_or_else(|| ProcParm::nmrdraw_defaults(info, ft_script));
    let mut notes: Vec<String> = Vec::new();
    // Keys a hand-made base file may lack, in nmrDraw's order.
    let fresh = ProcParm::nmrdraw_defaults(info, ft_script);
    for key in HEAD_KEYS {
        if parm.get(key).is_none() {
            parm.set(key, fresh.get(key).unwrap_or_default());
        }
    }
    parm.set("ftScriptName", ft_script);
    parm.set("yzFlag", if params.exchange_yz { "1" } else { "0" });
    parm.set(
        "EXTRAP_VAL",
        menu(
            &EXTRAP_MENU,
            params
                .extrap
                .as_ref()
                .map_or(0, |e| e.method.extrap_index()),
        ),
    );
    if let Some(e) = &params.extrap
        && (e.y_zf.is_some() || e.z_zf.is_some())
    {
        notes.push("-yNUSZF/-zNUSZF are not in the parameter file.".into());
    }
    if params.exchange_ya {
        notes.push("Exchange Y and A Axis is not in the parameter file.".into());
    }

    let x = &params.x;
    parm.set(
        "xSOL",
        if x.sol == defaults.x.sol {
            panel_sol(hn)
        } else {
            match x.sol {
                Solvent::Sol => menu(&SOL_MENU, 1),
                Solvent::PolyTime => menu(&SOL_MENU, 2),
                Solvent::None => menu(&SOL_MENU, 3),
            }
        },
    );
    match &x.ext {
        Some(e) => {
            parm.set("xEXTX1", e.x1.clone());
            parm.set("xEXTXN", e.xn.clone());
            if !e.sw {
                notes.push("EXT without -sw is not in the parameter file.".into());
            }
        }
        None => {
            parm.set("xEXTX1", "0%");
            parm.set("xEXTXN", "100%");
            notes.push("No region extract: saved as 0%–100%.".into());
        }
    }

    let given = [
        Some(&params.x),
        params.y.as_ref(),
        params.z.as_ref(),
        params.a.as_ref(),
    ];
    let basic = [
        Some(&defaults.x),
        defaults.y.as_ref(),
        defaults.z.as_ref(),
        defaults.a.as_ref(),
    ];
    for ((axis, a), d) in AXES.into_iter().zip(given).zip(basic) {
        let (Some(a), Some(d)) = (a, d) else {
            // Axes the data lacks: kept from the base file, or defaults.
            continue;
        };
        let up = axis.to_ascii_uppercase();
        let key = |k: &str| format!("{axis}{k}");
        let mut text = |k: &str, v: &str, dv: &str| {
            let value = if v == dv {
                panel_default(axis, k, hn)
            } else {
                v.to_string()
            };
            parm.set(&key(k), value);
        };
        text("Q1", &a.apod.q1, &d.apod.q1);
        text("Q2", &a.apod.q2, &d.apod.q2);
        text("Q3", &a.apod.q3, &d.apod.q3);
        text("ELB", &a.apod.elb, &d.apod.elb);
        text("GLB", &a.apod.glb, &d.apod.glb);
        text("GOFF", &a.apod.goff, &d.apod.goff);
        text("P0", a.p0.text(), d.p0.text());
        text("P1", &a.p1, &d.p1);
        if a.apod.window != Window::Sp {
            notes.push(format!(
                "{up}: the {} window is not in the parameter file (it holds sine-bell values).",
                a.apod.window.name()
            ));
        }
        if let Some(c) = &a.apod.c
            && a.apod.c != d.apod.c
        {
            let mut auto = a.clone();
            auto.apod.c = None;
            if *c != auto.first_point_scale() {
                notes.push(format!(
                    "{up}: first-point scale {c} is not in the parameter file (Auto)."
                ));
            }
        }

        if a.zf == d.zf {
            parm.set(&key("ZF"), panel_default(axis, "ZF", hn));
            parm.set(&key("ZF_AUTO"), panel_default(axis, "ZF_AUTO", hn));
        } else {
            if a.zf.mode != ZfMode::Zf {
                notes.push(format!(
                    "{up}: ZF -size/-pad is not in the parameter file (saved as -zf)."
                ));
            }
            parm.set(&key("ZF"), a.zf.count.to_string());
            parm.set(&key("ZF_AUTO"), if a.zf.auto { "1" } else { "0" });
        }

        let ft = usize::from(a.ft.neg) + 2 * usize::from(a.ft.alt);
        parm.set(&key("FT_VAL"), menu(&FT_MENU, ft));
        if a.ft.auto {
            notes.push(format!("{up}: FT -auto is not in the parameter file."));
        }

        let d_baseline = basicft_baseline(axis, &a.p1, d.baseline);
        let base_val = if a.baseline == d_baseline {
            panel_default(axis, "BASE_VAL", hn)
        } else {
            match a.baseline {
                None => menu(&BASE_MENU, 0),
                Some(Baseline { ord: Some(n) }) if n <= 4 => menu(&BASE_MENU, n as usize + 1),
                Some(b) => {
                    notes.push(format!(
                        "{up}: baseline {} is saved as order 4 (the menu's last entry).",
                        b.ord
                            .map_or("POLY -auto".to_string(), |n| format!("order {n}"))
                    ));
                    menu(&BASE_MENU, 5)
                }
            }
        };
        parm.set(&key("BASE_VAL"), base_val);

        if axis != 'x' {
            match &a.lp {
                None => parm.set(&key("LP_FLAG_VAL"), "0"),
                Some(lp) => {
                    parm.set(&key("LP_FLAG_VAL"), "1");
                    let i = match lp.mode {
                        Some(LpMode::Fb) => 0,
                        Some(LpMode::F) | None => 1,
                        Some(LpMode::B) => 2,
                        Some(m) => {
                            if m != mirror_mode(&a.p1) {
                                notes.push(format!(
                                    "{up}: LP -{} becomes -{} with P1 {} (nmrDraw picks the mirror form from P1).",
                                    m.name(),
                                    mirror_mode(&a.p1).name(),
                                    a.p1
                                ));
                            }
                            3
                        }
                    };
                    parm.set(&key("LP_VAL"), menu(&LP_MENU, i));
                    parm.set(&key("LP_ORD"), lp.ord.unwrap_or(8).to_string());
                    if lp.pred.is_some() {
                        notes.push(format!("{up}: LP -pred is not in the parameter file."));
                    }
                }
            }
        }
    }
    if params.x.p0.is_auto() && params.autophase.is_some() {
        notes.push("The auto-phase options are not in the parameter file.".into());
    }
    if params.xy_plane.is_some() {
        notes.push(
            "The XY plane (basicFT2.com -xy) is not in the parameter file: it holds the \
             X and Y settings."
                .into(),
        );
    }
    // Where the replaced file says the same thing in other words ("0 Auto"
    // for "1 SOL" on HN data, "0.50" for "0.5"), keep its words.
    if let Some(base) = base {
        let meaning = |pm: &ProcParm| {
            params_from_parm(pm, info, &params.input, params.pseudo3d)
                .ok()
                .map(|l| l.params)
        };
        if let Some(target) = meaning(&parm) {
            for (k, v) in base.entries() {
                if k == "ftScriptName" || parm.get(k) == Some(v) {
                    continue;
                }
                let mut trial = parm.clone();
                trial.set(k, v);
                if meaning(&trial).as_ref() == Some(&target) {
                    parm = trial;
                }
            }
        }
    }
    Ok((parm, notes))
}

/// nmrDraw's `basicFT%d.com` flags for the panel in `parm` (its
/// `appendAxisProcParams`), as it passes them on Update Script: `-yz`, then
/// `-xSOL` and the X region, then per axis (the ones the data has) the
/// fields that differ from the panel's defaults, in the order `Q1 Q2 Q3 ELB
/// GLB GOFF ZFARG LP FTARG P0 P1` and X's `BASEARG`, then NUS-style
/// extrapolation (`-nusZF -ist`, …). The format strings are nmrDraw 12.6's
/// (`-%cQ3 %d`, `-%cZFARG zf=%d[,auto]`, `-%cLP %s,ord=%d`, `-xBASEARG%s
/// POLY,auto,ord=%d`); `xSOL 3 NULL` passes nothing, as 12.6 does.
///
/// With `nus` (NUS mode's `nmr_nus.com`): no `-yz`, no LP (the panel hides
/// it), no extrapolation flags, and the X baseline as `-xBASEARG_FINAL`
/// (nmrDraw's `_FINAL` suffix; which mode uses it was not observed: the
/// HNCA probe kept the default baseline).
pub fn basicft_args(
    parm: &ProcParm,
    info: &FidInfo,
    nus: bool,
) -> Result<Vec<String>, RunnerError> {
    let hn = info.is_hn();
    let mut out: Vec<String> = Vec::new();
    if !nus && info.ndim >= 3 && parm.get("yzFlag").is_some_and(|v| v != "0") {
        out.push("-yz".into());
    }
    let push2 = |out: &mut Vec<String>, a: String, b: String| {
        out.push(a);
        out.push(b);
    };
    if parm.get("xSOL").is_some_and(|v| v != panel_sol(hn))
        && let Some(i @ (1 | 2)) = parm.index("xSOL", &SOL_MENU)?
    {
        push2(&mut out, "-xSOL".into(), SOL_MENU[i].into());
    }
    push2(
        &mut out,
        "-xEXTX1".into(),
        parm.get("xEXTX1").unwrap_or("0%").into(),
    );
    push2(
        &mut out,
        "-xEXTXN".into(),
        parm.get("xEXTXN").unwrap_or("100%").into(),
    );

    for axis in AXES.into_iter().take(info.ndim.clamp(1, 4)) {
        let key = |k: &str| format!("{axis}{k}");
        let changed = |k: &str| {
            parm.get(&key(k))
                .filter(|v| *v != panel_default(axis, k, hn))
                .map(str::to_string)
        };
        let flag = |k: &str| format!("-{axis}{k}");
        for k in ["Q1", "Q2", "Q3", "ELB", "GLB", "GOFF"] {
            if let Some(v) = changed(k) {
                let v = if k == "Q3" {
                    // `-%cQ3 %d`
                    let n: f64 = v
                        .parse()
                        .map_err(|_| bad(format!("{}: {v:?} is not a number", key(k))))?;
                    format!("{}", n.trunc() as i64)
                } else {
                    v
                };
                push2(&mut out, flag(k), v);
            }
        }
        if changed("ZF").is_some() || changed("ZF_AUTO").is_some() {
            let count = parm.get(&key("ZF")).unwrap_or("1");
            let n: u32 = count
                .parse()
                .map_err(|_| bad(format!("{}: {count:?} is not a whole number", key("ZF"))))?;
            let auto = parm.get(&key("ZF_AUTO")).unwrap_or("1") != "0";
            push2(
                &mut out,
                flag("ZFARG"),
                if auto {
                    format!("zf={n},auto")
                } else {
                    format!("zf={n}")
                },
            );
        }
        if !nus && axis != 'x' && parm.get(&key("LP_FLAG_VAL")).is_some_and(|v| v != "0") {
            let ord = parm.get(&key("LP_ORD")).unwrap_or("8");
            let ord: u32 = ord
                .parse()
                .map_err(|_| bad(format!("{}: {ord:?} is not a whole number", key("LP_ORD"))))?;
            let mode = match parm.index(&key("LP_VAL"), &LP_MENU)?.unwrap_or(0) {
                i @ 0..=2 => LP_MENU[i],
                _ => mirror_mode(parm.get(&key("P1")).unwrap_or("0.0")).name(),
            };
            push2(&mut out, flag("LP"), format!("{mode},ord={ord}"));
        }
        if let Some(i) = parm.index(&key("FT_VAL"), &FT_MENU)?
            && i != 0
        {
            push2(&mut out, flag("FTARG"), FT_MENU[i].into());
        }
        for k in ["P0", "P1"] {
            if let Some(v) = changed(k) {
                push2(&mut out, flag(k), v);
            }
        }
        if axis == 'x' && changed("BASE_VAL").is_some() {
            let base = if nus { "-xBASEARG_FINAL" } else { "-xBASEARG" };
            let v = match parm.index("xBASE_VAL", &BASE_MENU)? {
                Some(0) | None => "NULL".to_string(),
                Some(i) => format!("POLY,auto,ord={}", i - 1),
            };
            push2(&mut out, base.into(), v);
        }
    }
    if !nus
        && let Some(i) = parm.index("EXTRAP_VAL", &EXTRAP_MENU)?
        && let Some(m) = NusMethod::from_extrap_index(i)
    {
        out.extend(Extrapolation::new(m).flags());
    }
    Ok(out)
}

/// The flags of an IST extrapolation call from `basicFT`'s: without
/// `-xP0 V` (written apart) and the extrapolation flags.
fn extrap_args_of(flags: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < flags.len() {
        match flags[i].as_str() {
            "-xP0" | "-yNUSZF" | "-zNUSZF" => i += 1,
            f if Extrapolation::RESERVED.contains(&f) => {}
            "-ist" | "-smile" | "-hmsIST" | "-nesta" | "-maxent" => {}
            f => out.push(f.to_string()),
        }
        i += 1;
    }
    out
}

/// [`crate::nus_script::Extrapolation::args`] for `params` on this data, as
/// nmrDraw passes them: the panel's changed fields as `basicFT` flags.
/// Call it before writing a script whose extrapolation settings or axes
/// changed.
pub fn extrap_args(params: &ProcParams, info: &FidInfo) -> Result<Vec<String>, RunnerError> {
    let mut plain = params.clone();
    plain.extrap = None;
    let (parm, _) = parm_from_params(&plain, info, "nmr_ft.com", None)?;
    Ok(extrap_args_of(&basicft_args(&parm, info, false)?))
}

/// NUS mode's keys: `NUS_FLAG` (1 in NUS mode), `NUS_RECON_VAL` (the
/// NUS Reconstruction menu, [`NusMethod::recon_index`]), `nusScriptName`,
/// and, in NUS mode, `EXTRAP_VAL` as the Special ▸ Extrapolate checkbox
/// (`1` or `0`, no menu text), not the normal panel's NUS-Style
/// Extrapolation menu. nmrDraw 12.6 writes them so (probed 2026-12-19,
/// `P1_CLOSEOUT.md` §5.1): `NUS_FLAG` after `VERSION`, `nusScriptName` after
/// `ftScriptName`, `NUS_RECON_VAL <i> <IST|RIST|…>` after `EXTRAP_VAL`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NusParm {
    pub nus: bool,
    pub method: NusMethod,
    pub script: String,
    /// Special ▸ Extrapolate (`-nusZF`); written only in NUS mode.
    pub extrapolate: bool,
}

impl NusParm {
    /// What `parm` holds (absent keys: nmrDraw's defaults, IST and
    /// `nmr_nus.com`).
    pub fn read(parm: &ProcParm) -> Result<Self, RunnerError> {
        let i = parm.index("NUS_RECON_VAL", &NUS_RECON_MENU)?.unwrap_or(0);
        let nus = parm.get("NUS_FLAG").is_some_and(|v| v != "0");
        Ok(NusParm {
            nus,
            // Outside NUS mode the key is the extrapolation menu.
            extrapolate: !nus
                || parm
                    .get("EXTRAP_VAL")
                    .and_then(|v| v.split_whitespace().next())
                    .is_none_or(|v| v != "0"),
            method: NusMethod::from_recon_index(i).unwrap_or(NusMethod::Ist),
            script: parm
                .get("nusScriptName")
                .filter(|v| !v.is_empty())
                .unwrap_or("nmr_nus.com")
                .into(),
        })
    }

    /// Writes the keys, after [`parm_from_params`] (whose `EXTRAP_VAL` this
    /// replaces in NUS mode). `NUS_RECON_VAL` goes after `EXTRAP_VAL` when
    /// the file lacks it (normal-mode files do not have it).
    pub fn write(&self, parm: &mut ProcParm) {
        parm.set("NUS_FLAG", if self.nus { "1" } else { "0" });
        parm.set("nusScriptName", self.script.clone());
        if self.nus {
            parm.set("EXTRAP_VAL", if self.extrapolate { "1" } else { "0" });
        }
        let value = menu(&NUS_RECON_MENU, self.method.recon_index());
        if parm.get("NUS_RECON_VAL").is_some() {
            parm.set("NUS_RECON_VAL", value);
        } else {
            let at = parm
                .entries
                .iter()
                .position(|(k, _)| k == "EXTRAP_VAL")
                .map_or(parm.entries.len(), |i| i + 1);
            parm.entries.insert(at, ("NUS_RECON_VAL".into(), value));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hn2d() -> FidInfo {
        FidInfo {
            ndim: 2,
            x_label: "HN".into(),
            td: Vec::new(),
        }
    }

    #[test]
    fn parse_keeps_values_and_writes_nmrdraws_columns() {
        let p = ProcParm::parse("VERSION  Version 1\nxSOL 1 SOL\n\nauxArgs\n").unwrap();
        assert_eq!(p.get("VERSION"), Some("Version 1"));
        assert_eq!(p.get("xSOL"), Some("1 SOL"));
        assert_eq!(p.get("auxArgs"), Some(""));
        assert_eq!(
            p.to_text(),
            "VERSION         Version 1\nxSOL            1 SOL\nauxArgs         \n"
        );
        assert!(ProcParm::parse("\n\n").is_err());
        assert!(ProcParm::parse("xSOL 1\u{7}SOL").is_err());
    }

    #[test]
    fn nus_keys_read_and_write() {
        let mut parm = ProcParm::nmrdraw_defaults(&hn2d(), "nmr_ft.com");
        let none = NusParm::read(&parm).unwrap();
        assert_eq!(
            none,
            NusParm {
                nus: false,
                method: NusMethod::Ist,
                script: "nmr_nus.com".into(),
                extrapolate: true,
            }
        );
        let mut smile = NusParm {
            nus: true,
            method: NusMethod::Smile,
            script: "my_nus.com".into(),
            extrapolate: true,
        };
        smile.write(&mut parm);
        assert_eq!(NusParm::read(&parm).unwrap(), smile);
        assert_eq!(parm.get("EXTRAP_VAL"), Some("1"));
        smile.extrapolate = false;
        smile.write(&mut parm);
        assert_eq!(parm.get("EXTRAP_VAL"), Some("0"));
        assert_eq!(NusParm::read(&parm).unwrap(), smile);
        let keys: Vec<&str> = parm.entries().map(|(k, _)| k).take(14).collect();
        assert_eq!(&keys[11..13], ["EXTRAP_VAL", "NUS_RECON_VAL"]);
        assert_eq!(parm.get("NUS_RECON_VAL"), Some("2 SMILE"));
        assert_eq!(parm.get("NUS_FLAG"), Some("1"));
        parm.set("NUS_RECON_VAL", "9 X");
        assert!(NusParm::read(&parm).is_err());
    }

    #[test]
    fn defaults_round_trip() {
        let info = hn2d();
        let parm = ProcParm::nmrdraw_defaults(&info, "nmr_ft.com");
        assert_eq!(parm.entries().count(), 72);
        let load = params_from_parm(&parm, &info, "test.fid", false).unwrap();
        assert_eq!(
            load.params,
            ProcParams::defaults(&info, "test.fid").unwrap()
        );
        assert!(load.notes.is_empty());
        let (back, notes) = parm_from_params(&load.params, &info, "nmr_ft.com", None).unwrap();
        assert_eq!(back, parm);
        assert!(notes.is_empty());
    }

    #[test]
    fn bad_menu_values_are_refused() {
        let info = hn2d();
        let mut parm = ProcParm::nmrdraw_defaults(&info, "nmr_ft.com");
        parm.set("xBASE_VAL", "9 ord=8");
        assert!(params_from_parm(&parm, &info, "test.fid", false).is_err());
        let mut parm = ProcParm::nmrdraw_defaults(&info, "nmr_ft.com");
        parm.set("yZF", "two");
        assert!(params_from_parm(&parm, &info, "test.fid", false).is_err());
        let mut parm = ProcParm::nmrdraw_defaults(&info, "nmr_ft.com");
        parm.set("xQ1", "0.5;rm");
        assert!(params_from_parm(&parm, &info, "test.fid", false).is_err());
    }

    #[test]
    fn lossy_fields_are_noted() {
        let info = hn2d();
        let mut p = ProcParams::defaults(&info, "test.fid").unwrap();
        let y = p.y.as_mut().unwrap();
        y.apod.window = Window::Em;
        y.ft.auto = true;
        y.lp = Some(LinearPrediction {
            mode: Some(LpMode::Ps0_0),
            pred: Some(32),
            ord: None,
        });
        y.p1 = "180".into();
        p.x.baseline = Some(Baseline { ord: Some(7) });
        let (parm, notes) = parm_from_params(&p, &info, "nmrproc.com", None).unwrap();
        assert_eq!(parm.get("yLP_VAL"), Some("3 mir"));
        assert_eq!(parm.get("yLP_ORD"), Some("8"));
        assert_eq!(parm.get("xBASE_VAL"), Some("5 ord=4"));
        assert_eq!(parm.get("ftScriptName"), Some("nmrproc.com"));
        assert_eq!(notes.len(), 5, "{notes:?}");
    }

    #[test]
    fn xy_plane_saves_its_x_and_y_settings() {
        let info = FidInfo {
            ndim: 3,
            x_label: "HN".into(),
            td: Vec::new(),
        };
        let mut p = ProcParams::xy_plane_defaults(&info, "fid/test%03d.fid").unwrap();
        p.y.as_mut().unwrap().p1 = "180".into();
        let (parm, notes) = parm_from_params(&p, &info, "nmrproc.com", None).unwrap();
        assert_eq!(parm.get("yP1"), Some("180"));
        assert!(notes.iter().any(|n| n.contains("-xy")), "{notes:?}");
    }
}
