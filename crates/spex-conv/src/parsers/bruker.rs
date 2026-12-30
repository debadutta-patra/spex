//! Bruker TopSpin/XWinNMR directory parser (`acqus`, `acqu2s`..`acqu4s`,
//! `ser`/`fid`, `nuslist`, the pulse program's `aqseq`, and the delay lists
//! of a pseudo-3D series).
//!
//! Defaults mirror NMRPipe `conv.tcl`'s default mode: the 1H carrier is the
//! water shift at the sample temperature, indirect carriers follow from it by
//! frequency ratio, and intensities are scaled by `1000 * 2^NC / NS`.
//! [`ConvOptions::topspin`] switches to `-topspin` carriers (`O1/BF1`).
//!
//! `acqu2s` and `acqu3s` say nothing about which of them was the inner loop,
//! so which one goes on Y: the pulse program's `aqseq` does, or `AQSEQ` in
//! `acqus` when the program is missing or does not say. The rules are
//! `nih.tcl`'s, checked against scripts of NMRPipe's `bruker` for each case,
//! except where recorded data show them wrong (`docs/specs/P1_FOLLOWUPS.md`,
//! pseudo-3D).

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::interleave::{self, Recorded};
use super::jcamp::JcampFile;
use super::{read_text, round_up};
use crate::ConvError;
use crate::model::{
    Aq2D, AxisMode, BrukerOptions, ConvOptions, ConversionSpec, DigitalFilter, DimSpec,
    NusSchedule, ValueChoices, Vendor, VendorOptions, is_n15, is_proton, suffix_shared_labels,
    xi_ratio,
};

/// Bruker `FnMODE` (indirect acquisition mode).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum FnMode {
    Undefined,
    Qf,
    Qseq,
    Tppi,
    States,
    StatesTppi,
    EchoAntiEcho,
    /// `QF(no-frequency)`: a list of delays, powers, offsets ...
    QfNoFrequency,
    Other(i64),
}

impl FnMode {
    pub fn from_code(code: i64) -> Self {
        match code {
            0 => FnMode::Undefined,
            1 => FnMode::Qf,
            2 => FnMode::Qseq,
            3 => FnMode::Tppi,
            4 => FnMode::States,
            5 => FnMode::StatesTppi,
            6 => FnMode::EchoAntiEcho,
            7 => FnMode::QfNoFrequency,
            c => FnMode::Other(c),
        }
    }

    /// Recorded without quadrature: in a 3D, a series of 2D planes.
    pub fn is_series(self) -> bool {
        matches!(self, FnMode::Qf | FnMode::QfNoFrequency)
    }

    /// Two rows for each increment, as far as the parameters tell.
    fn has_pairs(self) -> bool {
        matches!(
            self,
            FnMode::Undefined | FnMode::States | FnMode::StatesTppi | FnMode::EchoAntiEcho
        )
    }

    /// The `-yMODE` keyword `conv.tcl` writes for data with a pulse program:
    /// Echo-AntiEcho stays explicit, single-detection (QF) data are `Real`,
    /// every other FnMODE is converted as `Complex`.
    pub fn axis_mode(self) -> AxisMode {
        match self {
            FnMode::EchoAntiEcho => AxisMode::EchoAntiEcho,
            FnMode::Qf | FnMode::QfNoFrequency => AxisMode::Real,
            _ => AxisMode::Complex,
        }
    }
}

/// Per-dimension acquisition parameters from `acqus`/`acquNs`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BrukerDim {
    pub td: usize,
    pub sw_h: f64,
    pub sfo1: f64,
    pub o1: f64,
    /// `BF1` when present; otherwise derived as `SFO1 - O1·1e-6`.
    pub bf1: f64,
    pub nucleus: String,
    pub fn_mode: FnMode,
    /// `NusTD`: the full (uniform) size of a NUS dimension, when recorded.
    pub nus_td: Option<usize>,
}

impl BrukerDim {
    pub fn carrier_ppm(&self) -> f64 {
        self.o1 / self.bf1
    }
}

/// The sample temperature (kelvin) when `acqus` has none.
const NO_TEMPERATURE: f64 = 273.0;

/// Water 1H shift (ppm) at `t` kelvin, as `conv.tcl`'s `getH2Oppm`.
pub fn h2o_ppm(t: f64) -> f64 {
    -0.009552 * (t - 273.0) + 5.011718
}

/// Carrier (ppm) of an indirect dimension observed at `sfo` MHz, referenced
/// from the direct carrier `car_x` at `sfo_x` MHz by frequency ratio
/// (`conv.tcl`'s "Carrier according to gamma").
pub fn ratio_carrier(sfo: f64, nucleus: &str, sfo_x: f64, nucleus_x: &str, car_x: f64) -> f64 {
    let g = xi_ratio(nucleus) / xi_ratio(nucleus_x);
    (1.0e6 * sfo - (sfo_x * 1.0e6 - sfo_x * car_x) * g) / sfo
}

/// Parsed Bruker experiment directory.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BrukerDataset {
    pub dir: PathBuf,
    /// Index 0 = direct (`acqus`), then `acqu2s`, `acqu3s`, `acqu4s`.
    pub dims: Vec<BrukerDim>,
    /// `BYTORDA`: 0 little-endian, 1 big-endian.
    pub bytorda: i64,
    /// `DTYPA`: 0 int32, 2 float64.
    pub dtypa: i64,
    /// Raw text of `DECIM`, `DSPFVS`, `GRPDLY` (absent → `None`).
    pub decim: Option<String>,
    pub dspfvs: Option<String>,
    pub grpdly: Option<String>,
    pub data_file: String,
    pub data_bytes: u64,
    pub nuslist: Option<NusSchedule>,
    /// `NS` (scans) and `NC` (scaling exponent) of `acqus`.
    pub ns: Option<i64>,
    pub nc: Option<i64>,
    /// `TE`: sample temperature, kelvin.
    pub te: Option<f64>,
    /// Major TopSpin version (of `acqus`' title); 0 for XWIN-NMR.
    pub topspin: u32,
    pub pulprog: Option<String>,
    /// `aqseq` of the pulse program, the order the loops ran in (`312`);
    /// when it has none, `312` if `acqus` has `AQSEQ 1`.
    pub aqseq: Option<String>,
    /// The delay (or offset, or counter) list of an arrayed dimension.
    pub tau: Option<TauFile>,
    /// The channels of `acqus` that were on, up to eight.
    pub channels: Vec<BrukerChannel>,
    /// The increments (`IN` of `acqus`: number, seconds) that the pulse
    /// program adds to or takes from a delay.
    pub increments: Vec<(usize, f64)>,
    /// Several experiments in the rows of a 2D.
    pub interleave: interleave::Detection,
}

/// One channel (`NUC2`, `SFO2`, `O2`, `BF2`) of `acqus`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BrukerChannel {
    pub number: usize,
    pub nucleus: String,
    pub sfo: f64,
    /// `O/BF`, the center the spectrometer had.
    pub carrier_ppm: f64,
}

/// No nucleus on this channel.
fn is_off(nucleus: &str) -> bool {
    nucleus.eq_ignore_ascii_case("off") || nucleus.eq_ignore_ascii_case("none")
}

fn channels(acqus: &JcampFile) -> Vec<BrukerChannel> {
    (1..=8)
        .filter_map(|number| {
            let of = |name: &str| acqus.f64(&format!("{name}{number}")).unwrap_or(0.0);
            let nucleus = acqus.scalar(&format!("NUC{number}"))?.trim();
            let sfo = of("SFO");
            if nucleus.is_empty() || is_off(nucleus) || sfo == 0.0 {
                return None;
            }
            let bf = match of("BF") {
                0.0 => sfo - of("O") * 1.0e-6,
                bf => bf,
            };
            Some(BrukerChannel {
                number,
                nucleus: nucleus.to_ascii_uppercase(),
                sfo,
                carrier_ppm: of("O") / bf,
            })
        })
        .collect()
}

/// The numbers `k` of the `INk` that a pulse program uses (`id0`, `dd30`),
/// found as NMRPipe finds them (`pprog.tcl`): the last increment of a line.
fn used_increments(pulse_program: &str) -> Vec<usize> {
    let increment = |word: &str| -> Option<(bool, usize)> {
        let (rest, is_delay) = [("id", true), ("dd", true), ("ipu", false), ("dpu", false)]
            .iter()
            .find_map(|(p, delay)| Some((word.strip_prefix(p)?, *delay)))?;
        let end = rest
            .find(|c: char| !c.is_ascii_digit())
            .unwrap_or(rest.len());
        Some((is_delay, rest[..end].parse().ok()?))
    };
    pulse_program
        .lines()
        .filter(|line| !line.trim_start().starts_with(['#', '"']))
        .filter_map(|line| {
            let mut words = line.split(';').next()?.split_whitespace().peekable();
            words.next_if(|w| w.bytes().all(|b| b.is_ascii_digit()));
            let first = words.next()?;
            if first == "lo" {
                return None;
            }
            match words.filter_map(increment).next_back()? {
                (true, k) => Some(k),
                _ => None,
            }
        })
        .collect()
}

/// A list file and its values.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TauFile {
    /// Relative to the experiment directory.
    pub name: String,
    /// `None`: the file is not a list of numbers.
    pub values: Option<Vec<f64>>,
}

/// The major version in a title such as `Parameter file, TopSpin 4.3.0` or
/// `Parameter file, TOPSPIN Version 3.2` (`nih.tcl`'s `getTopspinVersion`).
fn topspin_version(title: &str) -> u32 {
    let title = title.to_ascii_lowercase();
    let words: Vec<&str> = title.split_whitespace().collect();
    let Some(i) = words.iter().position(|w| w.contains("topspin")) else {
        return 0;
    };
    words[i + 1..]
        .iter()
        .take(2)
        .find_map(|w| w.split('.').next()?.parse().ok())
        .unwrap_or(0)
}

/// The value of a pulse program's `aqseq` statement; the last one counts.
fn aqseq(pulse_program: &str) -> Option<String> {
    pulse_program
        .lines()
        .filter_map(|line| {
            let line = line.split(';').next()?;
            let mut words = line.split_whitespace().peekable();
            words.next_if(|w| w.bytes().all(|b| b.is_ascii_digit()));
            words.next().filter(|w| w.eq_ignore_ascii_case("aqseq"))?;
            words.next().map(str::to_string)
        })
        .next_back()
}

/// A `vdlist`, `vclist` or `fq1list` as `conv.tcl`'s `setTauInfo` reads it:
/// times with a unit in ms, plain numbers as they are. The heading of a
/// frequency list (`bf ppm`) is skipped; `None` when anything else is not a
/// number.
fn parse_tau_list(text: &str) -> Option<Vec<f64>> {
    let value = |word: &str| -> Option<f64> {
        if let Ok(v) = word.parse::<f64>() {
            return v.is_finite().then_some(v);
        }
        let unit = word.chars().last()?;
        let v: f64 = word[..word.len() - unit.len_utf8()].parse().ok()?;
        let ms = match unit.to_ascii_lowercase() {
            's' => 1000.0,
            'm' => 1.0,
            'u' => 0.001,
            _ => return None,
        };
        Some(ms * v)
    };
    let values: Option<Vec<f64>> = text
        .lines()
        .flat_map(|l| l.split(';').next().unwrap_or("").split_whitespace())
        .skip_while(|w| value(w).is_none())
        .map(value)
        .collect();
    values.filter(|v| !v.is_empty())
}

/// The list file NMRPipe's `bruker` takes tau values from: the one `VDLIST`
/// names in `lists/vd`, the only one there, else `vdlist`, `vclist` or
/// `fq1list` beside the data.
fn find_tau_file(dir: &Path, acqus: &JcampFile) -> Option<TauFile> {
    let named = acqus
        .scalar("VDLIST")
        // A plain file name: the parameter must not lead out of the folder.
        .filter(|n| !n.is_empty() && !n.contains(['/', '\\']) && *n != "..")
        .map(|n| format!("lists/vd/{n}"));
    let only = || -> Option<String> {
        let mut files = std::fs::read_dir(dir.join("lists/vd")).ok()?.flatten();
        let one = files.next()?;
        files
            .next()
            .is_none()
            .then(|| format!("lists/vd/{}", one.file_name().to_string_lossy()))
    };
    let is_file = |n: &String| dir.join(n).is_file();
    let name = named.filter(is_file).or_else(|| only().filter(is_file));
    let name = name.or_else(|| {
        ["vdlist", "vclist", "fq1list"]
            .map(String::from)
            .into_iter()
            .find(is_file)
    })?;
    let values = read_text(&dir.join(&name))
        .ok()
        .and_then(|t| parse_tau_list(&t));
    Some(TauFile { name, values })
}

fn req_f64(f: &JcampFile, file: &str, name: &str) -> Result<f64, ConvError> {
    let raw = f.scalar(name).ok_or_else(|| ConvError::MissingParam {
        file: file.into(),
        param: name.into(),
    })?;
    raw.trim().parse().map_err(|_| ConvError::BadValue {
        file: file.into(),
        param: name.into(),
        value: raw.into(),
    })
}

fn parse_dim(f: &JcampFile, file: &str) -> Result<BrukerDim, ConvError> {
    let td = req_f64(f, file, "TD")?;
    if td < 1.0 || td.fract() != 0.0 {
        return Err(ConvError::BadValue {
            file: file.into(),
            param: "TD".into(),
            value: td.to_string(),
        });
    }
    let sfo1 = req_f64(f, file, "SFO1")?;
    let o1 = f.f64("O1").unwrap_or(0.0);
    let bf1 = f.f64("BF1").unwrap_or(sfo1 - o1 * 1.0e-6);
    Ok(BrukerDim {
        td: td as usize,
        sw_h: req_f64(f, file, "SW_h")?,
        sfo1,
        o1,
        bf1,
        nucleus: f.scalar("NUC1").unwrap_or("off").to_string(),
        fn_mode: FnMode::from_code(f.i64("FnMODE").unwrap_or(0)),
        nus_td: f.i64("NusTD").filter(|&n| n > 0).map(|n| n as usize),
    })
}

/// Parses a `nuslist`: one sampled increment per line, one integer column
/// per indirect NUS dimension. Blank lines and `#` comments are ignored.
pub fn parse_nuslist(text: &str) -> Result<NusSchedule, ConvError> {
    let mut rows = Vec::new();
    for line in text.lines() {
        let line = line.split('#').next().unwrap_or("").trim();
        if line.is_empty() {
            continue;
        }
        let row = line
            .split_whitespace()
            .map(|t| t.parse::<u32>())
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| ConvError::BadValue {
                file: "nuslist".into(),
                param: "row".into(),
                value: line.into(),
            })?;
        if let Some(first) = rows.first().map(Vec::len)
            && first != row.len()
        {
            return Err(ConvError::Format {
                format: "nuslist",
                reason: format!("row {:?} has {} columns, expected {first}", line, row.len()),
            });
        }
        rows.push(row);
    }
    Ok(NusSchedule { rows })
}

impl BrukerDataset {
    pub fn open(dir: &Path) -> Result<Self, ConvError> {
        let acqus = JcampFile::parse(&read_text(&dir.join("acqus"))?);
        let mut dims = vec![parse_dim(&acqus, "acqus")?];

        // Dimensions come from the acquNs files present. PARMODE is not
        // trusted: conv.tcl also ignores it when acqu2s is absent.
        let mut inner_loop = None;
        for n in 2..=4usize {
            let name = format!("acqu{n}s");
            let path = dir.join(&name);
            if !path.is_file() {
                break;
            }
            let acqu = JcampFile::parse(&read_text(&path)?);
            if n == 2 {
                inner_loop = acqu.i64("FnILOOP").and_then(|v| usize::try_from(v).ok());
            }
            dims.push(parse_dim(&acqu, &name)?);
        }

        let data_file = if dims.len() > 1 { "ser" } else { "fid" };
        let data_file = if dir.join(data_file).is_file() {
            data_file
        } else if dir.join("ser").is_file() {
            "ser"
        } else if dir.join("fid").is_file() {
            "fid"
        } else {
            return Err(ConvError::MissingFile(dir.join(data_file)));
        };
        let data_bytes = std::fs::metadata(dir.join(data_file))
            .map_err(|e| ConvError::io(dir.join(data_file), e))?
            .len();

        let nuslist = match dir.join("nuslist") {
            p if p.is_file() => Some(parse_nuslist(&read_text(&p)?)?),
            _ => None,
        };

        let program = ["pulseprogram", "pulseprogram.precomp"]
            .iter()
            .map(|n| dir.join(n))
            .find(|p| p.is_file())
            .and_then(|p| read_text(&p).ok())
            .unwrap_or_default();
        let used = used_increments(&program);
        let increments = acqus
            .array("IN")
            .unwrap_or_default()
            .iter()
            .enumerate()
            .filter(|(k, _)| used.contains(k))
            .filter_map(|(k, s)| Some((k, s.parse().ok()?)))
            .collect();

        let tau = find_tau_file(dir, &acqus);
        let mut data = BrukerDataset {
            dir: dir.to_path_buf(),
            dims,
            bytorda: acqus.i64("BYTORDA").unwrap_or(0),
            dtypa: acqus.i64("DTYPA").unwrap_or(0),
            decim: acqus.scalar("DECIM").map(str::to_string),
            dspfvs: acqus.scalar("DSPFVS").map(str::to_string),
            grpdly: acqus.scalar("GRPDLY").map(str::to_string),
            data_file: data_file.to_string(),
            data_bytes,
            nuslist,
            ns: acqus.i64("NS"),
            nc: acqus.i64("NC"),
            te: acqus.f64("TE"),
            topspin: topspin_version(acqus.scalar("TITLE").unwrap_or("")),
            pulprog: acqus.scalar("PULPROG").map(str::to_string),
            aqseq: aqseq(&program)
                .or_else(|| (acqus.i64("AQSEQ") == Some(1)).then(|| "312".into())),
            tau,
            channels: channels(&acqus),
            increments,
            interleave: Default::default(),
        };
        if data.dims.len() == 2 && data.nuslist.is_none() && data.dims[1].fn_mode.has_pairs() {
            data.interleave = data.find_interleaved(&acqus, inner_loop, &program);
        }
        Ok(data)
    }

    /// Looks for several experiments in the rows of this 2D.
    fn find_interleaved(
        &self,
        acqus: &JcampFile,
        inner_loop: Option<usize>,
        program: &str,
    ) -> interleave::Detection {
        let text = |name: &str| read_text(&self.dir.join(name)).unwrap_or_default();
        let count = |name: &str| acqus.i64(name).and_then(|v| usize::try_from(v).ok());
        let row = (self.padded_td() * self.word_size()) as u64;
        let recorded = Recorded {
            td: self.dims[1].td,
            requested: JcampFile::parse(&text("acqu2"))
                .i64("TD")
                .and_then(|v| usize::try_from(v).ok()),
            inner_loop,
            ser_rows: (self.data_bytes / row) as usize,
            nbl: count("NBL").unwrap_or(1),
            averages: count("TDav").unwrap_or(0),
            counters: acqus
                .array("L")
                .unwrap_or_default()
                .iter()
                .map(|v| v.parse().unwrap_or(0))
                .collect(),
            list: self.tau.as_ref().and_then(|t| t.values.clone()),
        };
        interleave::detect(program, &text("audita.txt"), &recorded)
    }

    /// Whether `acqu3s`, not `acqu2s`, belongs on Y in a 3D, as in
    /// `nih.tcl`: with `aqseq 312` the `acqu3s` loop ran inside the `acqu2s`
    /// one. With `aqseq 321` NMRPipe takes a series in `acqu2s` for the
    /// outer loop.
    fn swaps_y_and_z(&self) -> bool {
        self.dims.len() == 3
            && match self.aqseq.as_deref() {
                Some("312") => self.topspin >= 2,
                Some("321") => self.dims[1].fn_mode.is_series(),
                _ => false,
            }
    }

    pub fn word_size(&self) -> usize {
        if self.dtypa == 2 { 8 } else { 4 }
    }

    /// Stored points per direct-dimension record: `TD` padded to 1024-byte
    /// blocks, as `bruk2pipe -xN` expects.
    pub fn padded_td(&self) -> usize {
        round_up(self.dims[0].td, 1024 / self.word_size())
    }

    /// Digital filter is present when `DECIM > 1` (TopSpin writes
    /// `DECIM = 1` and `DSPFVS = 0` for analog data).
    pub fn digital_filter(&self) -> Option<DigitalFilter> {
        let decim = self.decim.as_deref()?;
        let value: f64 = decim.trim().parse().ok()?;
        if !value.is_finite() || value <= 1.0 {
            return None;
        }
        Some(DigitalFilter {
            decim: decim.trim().to_string(),
            dspfvs: self.dspfvs.as_deref().unwrap_or("10").trim().to_string(),
            grpdly: self.grpdly.as_deref().unwrap_or("0").trim().to_string(),
        })
    }

    /// `conv.tcl`'s default-mode spec (see [`ConvOptions::default`]).
    pub fn to_spec(&self) -> Result<ConversionSpec, ConvError> {
        self.to_spec_with(&ConvOptions::default())
    }

    /// Carrier of dimension `i` (0 = direct). In the default mode the direct
    /// 1H carrier is the water shift at `TE` (273 K when absent) and each
    /// indirect carrier follows by frequency ratio; non-1H direct dimensions
    /// use `O1/BF1`. Indirect dimensions with `FnMODE = 0` keep `O1/BF1`
    /// (`conv.tcl` takes those from the `acqus` channel list instead).
    fn carrier(&self, i: usize, opts: &ConvOptions) -> f64 {
        let x = &self.dims[0];
        let d = &self.dims[i];
        if opts.topspin {
            return d.carrier_ppm();
        }
        let car_x = match self.temperature(opts) {
            Some(t) => h2o_ppm(t),
            None => x.carrier_ppm(),
        };
        if i == 0 {
            return car_x;
        }
        if d.fn_mode == FnMode::Undefined || d.sfo1 == 0.0 || is_off(&d.nucleus) {
            return d.carrier_ppm();
        }
        ratio_carrier(d.sfo1, &d.nucleus, x.sfo1, &x.nucleus, car_x)
    }

    /// The temperature the direct ¹H carrier is calculated from, if it is.
    fn temperature(&self, opts: &ConvOptions) -> Option<f64> {
        let direct_is_1h = matches!(
            self.dims[0].nucleus.to_ascii_uppercase().as_str(),
            "1H" | "H1"
        );
        (direct_is_1h && !opts.topspin).then(|| self.sample_temperature(opts))
    }

    fn sample_temperature(&self, opts: &ConvOptions) -> f64 {
        opts.temperature.or(self.te).unwrap_or(NO_TEMPERATURE)
    }

    /// What `bruker` offers for the widths, frequencies and centers
    /// (`nih.tcl`, "Update the menus associated with the ambiguous values").
    /// Left out: the direct center under a second name (`(User)`, `H2O`).
    /// Unlike there, `acqu4s` has its frequency in the list, too.
    fn choices(&self, opts: &ConvOptions) -> ValueChoices {
        let mut c = ValueChoices::default();
        let file = |i: usize| {
            format!(
                "acqu{}s",
                if i == 0 {
                    "".into()
                } else {
                    (i + 1).to_string()
                }
            )
        };
        for scale in [2.0, 1.0] {
            for &(k, seconds) in &self.increments {
                c.sw(1.0 / (scale * seconds), format!("1/({scale}*IN{k})"));
            }
        }
        for (i, d) in self.dims.iter().enumerate() {
            c.sw(d.sw_h, format!("{}(SW_h)", file(i)));
        }

        let x = &self.dims[0];
        let nuc_x = x.nucleus.to_ascii_uppercase();
        let car_x = self.carrier(0, opts);
        let ratio = |sfo: f64, nucleus: &str| ratio_carrier(sfo, nucleus, x.sfo1, &nuc_x, car_x);
        let from = |nucleus: &str| format!("{nucleus} from {nuc_x} {car_x:.3}ppm");
        // Where an indirect axis says itself which nucleus it is.
        let indirect: Vec<(String, String, &BrukerDim)> = (self.dims.iter().enumerate().skip(1))
            .filter(|(_, d)| d.fn_mode != FnMode::Undefined && d.sfo1 != 0.0 && !is_off(&d.nucleus))
            .map(|(i, d)| (file(i), d.nucleus.to_ascii_uppercase(), d))
            .collect();

        if matches!(nuc_x.as_str(), "1H" | "H1") {
            c.car(h2o_ppm(self.sample_temperature(opts)), "(H2O)");
        }
        for ch in &self.channels {
            let (n, nucleus) = (ch.number, &ch.nucleus);
            let car = ratio(ch.sfo, nucleus);
            c.obs(ch.sfo, format!("(SFO{n}) {nucleus}"), nucleus, Some(car));
            c.car(car, format!("(SFO{n}) {}", from(nucleus)));
        }
        for (file, nucleus, d) in &indirect {
            let car = ratio(d.sfo1, nucleus);
            let source = format!("(SFO1/{file}) {nucleus}");
            c.obs(d.sfo1, source, nucleus, Some(car));
            c.car(car, format!("(SFO1/{file}) {}", from(nucleus)));
        }
        for ch in self.channels.iter().filter(|ch| ch.carrier_ppm != 0.0) {
            c.car(
                ch.carrier_ppm,
                format!("(O{0}/BF{0}) {1}", ch.number, ch.nucleus),
            );
        }
        for (file, nucleus, d) in indirect.iter().filter(|(_, _, d)| d.o1 != 0.0) {
            c.car(d.carrier_ppm(), format!("(O1/BF1/{file}) {nucleus}"));
        }
        c
    }

    /// `1000 * 2^NC / NS`, or `None` when it is 1 or scaling is off.
    fn scale(&self, opts: &ConvOptions) -> Option<f64> {
        if !opts.scale {
            return None;
        }
        let ns = self.ns.filter(|&n| n > 0).unwrap_or(1) as f64;
        let nc = self.nc.unwrap_or(0) as i32;
        let scale = 1000.0 * 2f64.powi(nc) / ns;
        (scale != 1.0).then_some(scale)
    }

    pub fn to_spec_with(&self, opts: &ConvOptions) -> Result<ConversionSpec, ConvError> {
        let ndim = self.dims.len();
        let mut notes = Vec::new();

        let mut out_dims = Vec::with_capacity(ndim);
        for (i, d) in self.dims.iter().enumerate() {
            let (n, t, mode) = if i == 0 {
                (self.padded_td(), d.td / 2, AxisMode::Dqd)
            } else {
                (d.td, d.td, d.fn_mode.axis_mode())
            };
            out_dims.push(DimSpec {
                n,
                t,
                mode,
                sw_hz: d.sw_h,
                obs_mhz: d.sfo1,
                car_ppm: self.carrier(i, opts),
                label: d.nucleus.clone(),
            });
        }

        let expanded = |nus: &NusSchedule| ndim >= 2 && nus.dim_count() == ndim - 1;
        if self.swaps_y_and_z() {
            out_dims.swap(1, 2);
            // The sizes go with their axes: `TD` of `acqu3s` counts the loop
            // that `acqu3s` describes. `nih.tcl` leaves the sizes of TopSpin 2
            // data in place, which exchanges them: 200 delays of 11 rows for
            // 11 delays of 200. Only the columns of a NUS schedule are in
            // loop order already.
            if self.nuslist.as_ref().is_some_and(expanded) {
                let y = out_dims[1].n;
                out_dims[1].n = out_dims[2].n;
                out_dims[2].n = y;
            }
        }

        let mut input = format!("./{}", self.data_file);
        if let Some(nus) = &self.nuslist {
            if expanded(nus) {
                // spex expands the sampled `ser` into a uniform `ser_full`
                // (`crate::nus::expand_bruker`), as conv.tcl does with
                // nusExpand.tcl, and converts that.
                for (k, d) in out_dims.iter_mut().enumerate().skip(1) {
                    let q = if d.mode.is_complex() { 2 } else { 1 };
                    let full = self.dims[k].nus_td.unwrap_or(q * nus.extent(k - 1));
                    d.n = full;
                }
                let quad: usize = out_dims[1..]
                    .iter()
                    .map(|d| if d.mode.is_complex() { 2 } else { 1 })
                    .product();
                let expected =
                    (self.padded_td() * self.word_size() * quad * nus.sample_count()) as u64;
                if expected != self.data_bytes {
                    notes.push(format!(
                        "{} is {} bytes, expected {expected} for {} NUS samples",
                        self.data_file,
                        self.data_bytes,
                        nus.sample_count()
                    ));
                }
                input = "./ser_full".into();
            } else {
                notes.push(format!(
                    "nuslist has {} columns for {} indirect dimension(s); sizes not adjusted",
                    nus.dim_count(),
                    ndim - 1
                ));
            }
        } else {
            let records: usize = out_dims[1..].iter().map(|d| d.n).product();
            let expected = (self.padded_td() * self.word_size() * records) as u64;
            if expected != self.data_bytes {
                notes.push(format!(
                    "{} is {} bytes, expected {expected} from TD values",
                    self.data_file, self.data_bytes
                ));
            }
        }

        for d in &mut out_dims[1..] {
            d.t = if d.mode.is_complex() { d.n / 2 } else { d.n };
        }
        if let Some(decim) = &self.decim
            && !decim.trim().parse().is_ok_and(f64::is_finite)
        {
            notes.push(format!(
                "DECIM in acqus is not a number ({decim:?}), so the digital filter settings are left out: \
                 enter them if the data was recorded with a digital filter"
            ));
        }
        if self.te.is_none() && opts.temperature.is_none() && self.temperature(opts).is_some() {
            notes.push(format!(
                "acqus has no sample temperature, so the 1H carrier is that of water at {NO_TEMPERATURE} K: \
                 enter the right temperature"
            ));
        }
        let tau_list = self.series(&mut out_dims, &mut notes);
        if ndim > 1
            && is_proton(&out_dims[0].label)
            && out_dims[1..].iter().any(|d| is_n15(&d.label))
        {
            out_dims[0].label = "HN".into();
        }
        suffix_shared_labels(&mut out_dims);
        let aq2d = if ndim == 2 && out_dims[1].mode == AxisMode::Real {
            Aq2D::Magnitude
        } else {
            Aq2D::Complex
        };

        notes.extend(self.interleave.notes.iter().cloned());
        let found = self.interleave.found.clone();
        let interleave = found
            .as_ref()
            .filter(|f| f.certain)
            .map(|f| f.proposal.clone());
        let output = match ndim {
            2 if interleave.is_some() => "./fid/test%03d.fid",
            1 | 2 => "./test.fid",
            3 => "./fid/test%03d.fid",
            _ => "./fid/test%02d%03d.fid",
        };

        Ok(ConversionSpec {
            vendor: Vendor::Bruker,
            input,
            output: output.into(),
            dims: out_dims,
            aq2d,
            options: VendorOptions::Bruker(BrukerOptions {
                big_endian: self.bytorda == 1,
                digital_filter: self.digital_filter(),
                float64: self.dtypa == 2,
                dmx: false,
            }),
            nus: self.nuslist.clone(),
            scale: self.scale(opts),
            tau_list,
            temperature: self.temperature(opts),
            notes,
            choices: self.choices(opts),
            interleave,
            interleave_found: found,
        })
    }

    /// The tau values of a pseudo-3D series, when one (only) of the indirect
    /// dimensions of a 3D is a series; its axis is described as `nih.tcl`
    /// does. The planes are numbered when there is no list for them.
    fn series(&self, dims: &mut [DimSpec], notes: &mut Vec<String>) -> Option<Vec<f64>> {
        let real = |d: &DimSpec| d.mode == AxisMode::Real;
        if dims.len() != 3 || real(&dims[1]) == real(&dims[2]) {
            return None;
        }
        let axis = if real(&dims[1]) { 1 } else { 2 };
        let planes = dims[axis].n;
        // The axis of a CEST series is a frequency; any other is a plain count.
        let pulprog = self.pulprog.as_deref().unwrap_or("").to_ascii_lowercase();
        if !pulprog.contains("cest") {
            let d = &mut dims[axis];
            d.sw_hz = planes as f64;
            d.obs_mhz = 1.0;
            d.car_ppm = 0.0;
            d.label = if planes > 2 { "Tau" } else { "ID" }.into();
        }
        let numbered = || (1..=planes).map(|i| i as f64).collect();
        let (tau, source) = match &self.tau {
            None => (
                numbered(),
                format!("no list of delays was found, so they are numbered 1 to {planes}"),
            ),
            Some(TauFile { name, values: None }) => (
                numbered(),
                format!("{name} is not a list of numbers, so they are numbered 1 to {planes}"),
            ),
            Some(TauFile {
                name,
                values: Some(v),
            }) if v.len() < planes => (
                numbered(),
                format!(
                    "{name} has only {} values, so they are numbered 1 to {planes}",
                    v.len()
                ),
            ),
            Some(TauFile {
                name,
                values: Some(v),
            }) if v.len() > planes => (
                v[..planes].to_vec(),
                format!(
                    "their tau values are the first {planes} of the {} in {name}",
                    v.len()
                ),
            ),
            Some(TauFile {
                name,
                values: Some(v),
            }) => (v.clone(), format!("their tau values are from {name}")),
        };
        let which = if axis == 1 { "inner" } else { "outer" };
        notes.push(format!(
            "Pseudo-3D: a series of {planes} planes, recorded as the {which} loop; {source}."
        ));
        Some(tau)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nuslist_rows() {
        let s = parse_nuslist("0\n3\n\n5 # c\n").unwrap();
        assert_eq!(s.sample_count(), 3);
        assert_eq!(s.extent(0), 6);
        assert!(parse_nuslist("0 1\n2\n").is_err());
    }

    #[test]
    fn fnmode_mapping() {
        assert_eq!(FnMode::from_code(6).axis_mode(), AxisMode::EchoAntiEcho);
        assert_eq!(FnMode::from_code(5), FnMode::StatesTppi);
        assert_eq!(FnMode::from_code(4).axis_mode(), AxisMode::Complex);
        for series in [1, 7] {
            assert_eq!(FnMode::from_code(series).axis_mode(), AxisMode::Real);
        }
    }

    #[test]
    fn topspin_versions() {
        for (title, v) in [
            ("Parameter file, TopSpin 4.3.0", 4),
            ("Parameter file, TOPSPIN\t\tVersion 2.1", 2),
            ("Parameter file, TopSpin 3.5 pl 6", 3),
            ("Parameter file, TopSpin 4.0.b.20161214 pl 0", 4),
            ("Parameter file,  Version xwinnmr1.1", 0),
            ("Parameter file", 0),
        ] {
            assert_eq!(topspin_version(title), v, "{title}");
        }
    }

    #[test]
    fn aqseq_of_a_pulse_program() {
        assert_eq!(
            aqseq("; aqseq 321\n\naqseq 312\n1 ze\n").as_deref(),
            Some("312")
        );
        assert_eq!(aqseq("  AQSEQ 321 ; order\r\n").as_deref(), Some("321"));
        assert_eq!(aqseq("1 ze\n  \"d11=30m\"\n"), None);
    }

    #[test]
    fn tau_lists() {
        // The values conv.tcl gives (`vd_units`), then a CEST offset list.
        let t = parse_tau_list("10m\n0.3\n1.5s\n300u\n20m\n").unwrap();
        assert_eq!(format!("{t:?}"), "[10.0, 0.3, 1500.0, 0.3, 20.0]");
        let t = parse_tau_list("bf ppm\n101\n102.5\n\n");
        assert_eq!(t, Some(vec![101.0, 102.5]));
        for not_a_list in ["", "bf ppm\n", "1\ntwo\n3\n"] {
            assert_eq!(parse_tau_list(not_a_list), None, "{not_a_list:?}");
        }
    }
}
