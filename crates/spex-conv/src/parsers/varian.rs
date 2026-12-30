//! Varian/Agilent VnmrJ directory parser (`procpar` + `fid`).
//!
//! `procpar` entries are: a header line (`name subtype basictype max min
//! step Ggroup Dgroup protection active intptr`), a value list (`count v1
//! v2...`, strings quoted), and an enumeration list (`count e1...`). The
//! reader tokenizes the whole file, so line wrapping does not matter.
//!
//! The `fid` file starts with a 32-byte big-endian header (`nblocks`,
//! `ntraces`, `np`, `ebytes`, `tbytes`, `bbytes`, `vers_id`, `status`,
//! `nbheaders`).

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::bruker::{h2o_ppm, ratio_carrier};
use super::read_text;
use crate::ConvError;
use crate::model::{
    Aq2D, AxisMode, ConversionSpec, DimSpec, ValueChoices, VarianOptions, Vendor, VendorOptions,
    is_proton,
};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub enum ProcparValue {
    Real(Vec<f64>),
    Str(Vec<String>),
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Procpar {
    pub params: BTreeMap<String, ProcparValue>,
}

fn tokenize(text: &str) -> Result<Vec<String>, ConvError> {
    let mut toks = Vec::new();
    let mut chars = text.chars().peekable();
    while let Some(&c) = chars.peek() {
        if c.is_whitespace() {
            chars.next();
        } else if c == '"' {
            chars.next();
            let mut s = String::from("\"");
            loop {
                match chars.next() {
                    Some('\\') => {
                        if let Some(n) = chars.next() {
                            s.push(n);
                        }
                    }
                    Some('"') => break,
                    Some(ch) => s.push(ch),
                    None => {
                        return Err(ConvError::Format {
                            format: "procpar",
                            reason: "unterminated string".into(),
                        });
                    }
                }
            }
            toks.push(s);
        } else {
            let mut s = String::new();
            while let Some(&ch) = chars.peek() {
                if ch.is_whitespace() {
                    break;
                }
                s.push(ch);
                chars.next();
            }
            toks.push(s);
        }
    }
    Ok(toks)
}

impl Procpar {
    pub fn parse(text: &str) -> Result<Self, ConvError> {
        let toks = tokenize(text)?;
        let bad = |reason: String| ConvError::Format {
            format: "procpar",
            reason,
        };
        let mut i = 0;
        let mut params = BTreeMap::new();
        let count_at = |i: usize| -> Result<usize, ConvError> {
            toks.get(i)
                .and_then(|t| t.parse::<usize>().ok())
                .ok_or_else(|| bad(format!("expected a count at token {i}")))
        };
        while i < toks.len() {
            let name = toks[i].clone();
            if toks.len() < i + 11 {
                return Err(bad(format!("truncated header for {name}")));
            }
            let basictype = toks[i + 2].as_str();
            i += 11;
            let n = count_at(i)?;
            i += 1;
            let vals = toks
                .get(i..i + n)
                .ok_or_else(|| bad(format!("truncated values for {name}")))?;
            let value = if basictype == "2" {
                ProcparValue::Str(
                    vals.iter()
                        .map(|v| v.strip_prefix('"').unwrap_or(v).to_string())
                        .collect(),
                )
            } else {
                ProcparValue::Real(
                    vals.iter()
                        .map(|v| v.parse::<f64>())
                        .collect::<Result<_, _>>()
                        .map_err(|_| bad(format!("non-numeric value for {name}")))?,
                )
            };
            i += n;
            let e = count_at(i)?;
            i += 1 + e;
            params.insert(name, value);
        }
        Ok(Procpar { params })
    }

    pub fn reals(&self, name: &str) -> Option<&[f64]> {
        match self.params.get(name)? {
            ProcparValue::Real(v) => Some(v),
            ProcparValue::Str(_) => None,
        }
    }

    pub fn real(&self, name: &str) -> Option<f64> {
        self.reals(name)?.first().copied()
    }

    pub fn string(&self, name: &str) -> Option<&str> {
        match self.params.get(name)? {
            ProcparValue::Str(v) => v.first().map(String::as_str),
            ProcparValue::Real(_) => None,
        }
    }
}

/// Varian `fid` file header (big-endian on disk).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct VarianFidHeader {
    pub nblocks: i32,
    pub ntraces: i32,
    pub np: i32,
    pub ebytes: i32,
    pub tbytes: i32,
    pub bbytes: i32,
    pub vers_id: i16,
    pub status: i16,
    pub nbheaders: i32,
}

impl VarianFidHeader {
    pub const BYTES: usize = 32;
    const S_32: i16 = 0x4;
    const S_FLOAT: i16 = 0x8;

    pub fn parse(bytes: &[u8]) -> Result<Self, ConvError> {
        let b = bytes.get(..Self::BYTES).ok_or_else(|| ConvError::Format {
            format: "Varian fid",
            reason: format!("file is {} bytes, header needs 32", bytes.len()),
        })?;
        let i32_at = |o: usize| i32::from_be_bytes([b[o], b[o + 1], b[o + 2], b[o + 3]]);
        let i16_at = |o: usize| i16::from_be_bytes([b[o], b[o + 1]]);
        let h = VarianFidHeader {
            nblocks: i32_at(0),
            ntraces: i32_at(4),
            np: i32_at(8),
            ebytes: i32_at(12),
            tbytes: i32_at(16),
            bbytes: i32_at(20),
            vers_id: i16_at(24),
            status: i16_at(26),
            nbheaders: i32_at(28),
        };
        let consistent = h.nblocks > 0
            && h.ntraces > 0
            && h.np > 0
            && matches!(h.ebytes, 2 | 4)
            && h.tbytes == h.np * h.ebytes
            && h.bbytes == h.ntraces * h.tbytes + h.nbheaders * 28;
        if !consistent {
            return Err(ConvError::Format {
                format: "Varian fid",
                reason: format!("inconsistent header {h:?}"),
            });
        }
        Ok(h)
    }

    pub fn is_float(&self) -> bool {
        self.status & Self::S_FLOAT != 0
    }

    pub fn is_32bit(&self) -> bool {
        self.status & Self::S_32 != 0
    }

    /// Expected file size from the header.
    pub fn file_bytes(&self) -> u64 {
        Self::BYTES as u64 + self.nblocks as u64 * self.bbytes as u64
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct VarianDataset {
    pub dir: PathBuf,
    pub procpar: Procpar,
    pub fid: VarianFidHeader,
    pub fid_bytes: u64,
}

/// Default ¹H carrier `conv.tcl` uses without temperature-based H2O
/// referencing (`-nouseH2O`).
pub const DEFAULT_PROTON_CARRIER_PPM: f64 = 4.7;

impl VarianDataset {
    pub fn open(dir: &Path) -> Result<Self, ConvError> {
        let procpar = Procpar::parse(&read_text(&dir.join("procpar"))?)?;
        let fid_path = dir.join("fid");
        let mut head = vec![0u8; VarianFidHeader::BYTES];
        let mut f = std::fs::File::open(&fid_path).map_err(|e| ConvError::io(&fid_path, e))?;
        std::io::Read::read_exact(&mut f, &mut head).map_err(|e| ConvError::io(&fid_path, e))?;
        let fid_bytes = f.metadata().map_err(|e| ConvError::io(&fid_path, e))?.len();
        Ok(VarianDataset {
            dir: dir.to_path_buf(),
            procpar,
            fid: VarianFidHeader::parse(&head)?,
            fid_bytes,
        })
    }

    fn req(&self, name: &str) -> Result<f64, ConvError> {
        self.procpar
            .real(name)
            .ok_or_else(|| ConvError::MissingParam {
                file: "procpar".into(),
                param: name.into(),
            })
    }

    /// What `varian` offers for the widths, frequencies and centers
    /// (`varian.tcl`). The centers follow from water at the recorded
    /// temperature, which the entries themselves do not (`to_spec`).
    fn choices(&self, sfrq: f64, tn: &str) -> ValueChoices {
        let p = &self.procpar;
        let mut c = ValueChoices::default();
        for name in ["sw", "sw1", "sw2", "sw3", "sw4", "sw5"] {
            c.sw(p.real(name).unwrap_or(0.0), name);
        }
        let water = is_proton(tn).then(|| match p.real("temp") {
            Some(celsius) => h2o_ppm(celsius + 273.0),
            None => DEFAULT_PROTON_CARRIER_PPM,
        });
        if let Some(x) = water {
            c.car(x, format!("(sfrq) {tn}/H2O"));
        }
        let channels = [
            ("sfrq", "tn"),
            ("dfrq", "dn"),
            ("dfrq1", "dn1"),
            ("dfrq2", "dn2"),
            ("dfrq3", "dn3"),
            ("dfrq4", "dn4"),
            ("dfrq5", "dn5"),
            ("dfrq6", "dn6"),
        ];
        for (frq, nuc) in channels {
            let obs = p.real(frq).unwrap_or(0.0);
            let nucleus = p.string(nuc).unwrap_or("").trim();
            if obs == 0.0 || nucleus.is_empty() || nucleus.eq_ignore_ascii_case("none") {
                continue;
            }
            let car = water
                .map(|x| (x, ratio_carrier(obs, nucleus, sfrq, tn, x)))
                .filter(|&(_, car)| car > 0.0);
            let source = format!("({frq}) {nucleus}");
            c.obs(obs, source.as_str(), nucleus, car.map(|(_, car)| car));
            if let Some((x, car)) = car.filter(|_| frq != "sfrq") {
                c.car(car, format!("{source} from {tn} {x:.3}ppm"));
            }
        }
        if let (Some(_), Some(tof)) = (water, p.real("tof")) {
            c.car(5.0 + tof / sfrq, format!("(tof/sfrq+5) {tn}"));
        }
        c
    }

    pub fn to_spec(&self) -> Result<ConversionSpec, ConvError> {
        let p = &self.procpar;
        let mut notes = Vec::new();
        let np = self.req("np")? as usize;
        let sfrq = self.req("sfrq")?;
        let tn = p.string("tn").unwrap_or("H1").to_string();
        let proton = is_proton(&tn);
        let x_car = if proton {
            DEFAULT_PROTON_CARRIER_PPM
        } else {
            notes.push("non-proton observe: X carrier left at 0.0 ppm".into());
            0.0
        };

        let mut dims = vec![DimSpec {
            n: np,
            t: np / 2,
            mode: AxisMode::Complex,
            sw_hz: self.req("sw")?,
            obs_mhz: sfrq,
            car_ppm: x_car,
            label: if proton { "HN".into() } else { tn.clone() },
        }];

        // (increments, phase list, sw, decoupler nucleus, decoupler freq)
        let indirect = [
            ("ni", "phase", "sw1", "dn", "dfrq"),
            ("ni2", "phase2", "sw2", "dn2", "dfrq2"),
            ("ni3", "phase3", "sw3", "dn3", "dfrq3"),
        ];
        for (ni, phase, sw, dn, dfrq) in indirect {
            let count = p.real(ni).unwrap_or(1.0) as usize;
            if count <= 1 {
                break;
            }
            let complex = p.reals(phase).is_some_and(|v| v.len() == 2);
            let obs = self.req(dfrq)?;
            let nuc = p.string(dn).unwrap_or("").to_string();
            let mut car = 0.0;
            if proton && obs != 0.0 {
                // conv.tcl: indirect carrier from the ¹H carrier via Ξ ratios.
                let c = ratio_carrier(obs, &nuc, sfrq, &tn, x_car);
                if c > 0.0 {
                    car = c;
                }
            }
            dims.push(DimSpec {
                n: if complex { 2 * count } else { count },
                t: count,
                mode: if complex {
                    AxisMode::Complex
                } else {
                    AxisMode::Real
                },
                sw_hz: self.req(sw)?,
                obs_mhz: obs,
                car_ppm: car,
                label: nuc,
            });
        }

        let records: usize = dims[1..].iter().map(|d| d.n).product();
        let traces = self.fid.nblocks as usize * self.fid.ntraces as usize;
        if traces != records || self.fid.np as usize != np {
            notes.push(format!(
                "fid holds {traces} traces of {} points; procpar implies {records} of {np}",
                self.fid.np
            ));
        }
        if self.fid.file_bytes() != self.fid_bytes {
            notes.push(format!(
                "fid is {} bytes, header implies {}",
                self.fid_bytes,
                self.fid.file_bytes()
            ));
        }

        let array = p.string("array").unwrap_or("");
        let items: Vec<&str> = array.split(',').map(str::trim).collect();
        let pos = |n: &str| items.iter().position(|i| *i == n);
        let aq_order = match (pos("phase"), pos("phase2")) {
            (Some(a), Some(b)) if a < b => 1,
            _ => 0,
        };

        let output = match dims.len() {
            1 | 2 => "./test.fid",
            3 => "./data/test%03d.fid",
            _ => "./data/test%02d%03d.fid",
        };

        Ok(ConversionSpec {
            vendor: Vendor::Varian,
            input: "./fid".into(),
            output: output.into(),
            dims,
            aq2d: Aq2D::Complex,
            options: VendorOptions::Varian(VarianOptions { aq_order }),
            nus: None,
            scale: None,
            tau_list: None,
            temperature: None,
            notes,
            choices: self.choices(sfrq, &tn),
            interleave: None,
            interleave_found: None,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn procpar_tokens_and_types() {
        let text = "np 7 1 1e9 0 0 2 1 0 1 64\n1 2048\n0\n\
                    tn 2 2 8 0 0 2 1 0 1 64\n1 \"H1\"\n0\n\
                    phase 1 1 9 0 0 2 1 0 1 64\n2 1 2\n0\n\
                    seqfil 2 2 8 0 0 2 1 0 1 64\n2 \"a b\"\n\"c\\\"d\"\n2 \"x\" \"y\"\n";
        let p = Procpar::parse(text).unwrap();
        assert_eq!(p.real("np"), Some(2048.0));
        assert_eq!(p.string("tn"), Some("H1"));
        assert_eq!(p.reals("phase"), Some(&[1.0, 2.0][..]));
        assert_eq!(
            p.params["seqfil"],
            ProcparValue::Str(vec!["a b".into(), "c\"d".into()])
        );
    }

    #[test]
    fn fid_header_roundtrip() {
        let mut b = Vec::new();
        for v in [2i32, 1, 4, 4, 16, 44] {
            b.extend(v.to_be_bytes());
        }
        b.extend(0i16.to_be_bytes());
        b.extend(0x0Di16.to_be_bytes());
        b.extend(1i32.to_be_bytes());
        let h = VarianFidHeader::parse(&b).unwrap();
        assert!(h.is_float() && h.is_32bit());
        assert_eq!(h.file_bytes(), 32 + 2 * 44);
        b[12..16].copy_from_slice(&3i32.to_be_bytes());
        assert!(VarianFidHeader::parse(&b).is_err());
    }
}
