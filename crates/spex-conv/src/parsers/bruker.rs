//! Bruker TopSpin/XWinNMR directory parser (`acqus`, `acqu2s`..`acqu4s`,
//! `ser`/`fid`, `nuslist`).
//!
//! Defaults mirror NMRPipe `conv.tcl` in `-topspin` mode (carrier from
//! `O1/BF1`, spectral width from `SW_h`, no intensity scaling).

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::jcamp::JcampFile;
use super::{read_text, round_up};
use crate::ConvError;
use crate::model::{
    Aq2D, AxisMode, BrukerOptions, ConversionSpec, DigitalFilter, DimSpec, NusSchedule, Vendor,
    VendorOptions, is_n15, is_proton,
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
            c => FnMode::Other(c),
        }
    }

    /// The `-yMODE` keyword `conv.tcl` writes: Echo-AntiEcho stays explicit,
    /// every other FnMODE is converted as `Complex` (observed with NMRPipe
    /// 12.6 for FnMODE 1–5).
    pub fn axis_mode(self) -> AxisMode {
        match self {
            FnMode::EchoAntiEcho => AxisMode::EchoAntiEcho,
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
}

impl BrukerDim {
    pub fn carrier_ppm(&self) -> f64 {
        self.o1 / self.bf1
    }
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
        for n in 2..=4usize {
            let name = format!("acqu{n}s");
            let path = dir.join(&name);
            if !path.is_file() {
                break;
            }
            dims.push(parse_dim(&JcampFile::parse(&read_text(&path)?), &name)?);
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

        Ok(BrukerDataset {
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
        })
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
        if value <= 1.0 {
            return None;
        }
        Some(DigitalFilter {
            decim: decim.trim().to_string(),
            dspfvs: self.dspfvs.as_deref().unwrap_or("10").trim().to_string(),
            grpdly: self.grpdly.as_deref().unwrap_or("0").trim().to_string(),
        })
    }

    pub fn to_spec(&self) -> Result<ConversionSpec, ConvError> {
        let ndim = self.dims.len();
        let mut notes = Vec::new();
        let has_n15 = self.dims[1..].iter().any(|d| is_n15(&d.nucleus));

        let mut out_dims = Vec::with_capacity(ndim);
        for (i, d) in self.dims.iter().enumerate() {
            let (n, t, mode) = if i == 0 {
                (self.padded_td(), d.td / 2, AxisMode::Dqd)
            } else {
                let mode = d.fn_mode.axis_mode();
                let t = if mode.is_complex() { d.td / 2 } else { d.td };
                (d.td, t, mode)
            };
            let label = if i == 0 && ndim > 1 && is_proton(&d.nucleus) && has_n15 {
                "HN".to_string()
            } else {
                d.nucleus.clone()
            };
            out_dims.push(DimSpec {
                n,
                t,
                mode,
                sw_hz: d.sw_h,
                obs_mhz: d.sfo1,
                car_ppm: d.carrier_ppm(),
                label,
            });
        }

        if let Some(nus) = &self.nuslist {
            if ndim == 2 && nus.dim_count() == 1 {
                // Unexpanded NUS: the ser holds one complex pair per sample.
                out_dims[1].n = 2 * nus.sample_count();
                notes.push(format!(
                    "NUS: {} of {} increments sampled; Y converted unexpanded",
                    nus.sample_count(),
                    self.dims[1].td / 2
                ));
            } else {
                notes.push("NUS schedule recorded; sizes not adjusted for >2D NUS".into());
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

        let output = match ndim {
            1 | 2 => "./test.fid",
            3 => "./fid/test%03d.fid",
            _ => "./fid/test%02d%03d.fid",
        };

        Ok(ConversionSpec {
            vendor: Vendor::Bruker,
            input: format!("./{}", self.data_file),
            output: output.into(),
            dims: out_dims,
            aq2d: Aq2D::Complex,
            options: VendorOptions::Bruker(BrukerOptions {
                big_endian: self.bytorda == 1,
                digital_filter: self.digital_filter(),
                float64: self.dtypa == 2,
            }),
            nus: self.nuslist.clone(),
            notes,
        })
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
    }
}
