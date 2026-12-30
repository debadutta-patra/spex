//! JEOL Delta `.jdf` header parser.
//!
//! Layout follows the published Delta binary format as implemented by
//! nmrglue's `jeol.py`: a fixed big-endian header (identifier `JEOL.NMR`,
//! endian flag, dimension count, per-axis sizes/types/titles/base
//! frequencies, section offsets), then a parameter section in the file's
//! own byte order made of 64-byte records (`class[4] unit_scaler:i16
//! unit[10] value[16] value_type:i32 name[28]`).

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::ConvError;
use crate::model::{
    Aq2D, AxisMode, ConversionSpec, DeltaOptions, DimSpec, ValueChoices, Vendor, VendorOptions,
};

pub const JDF_MAGIC: &[u8; 8] = b"JEOL.NMR";
/// Size of the fixed header region read by [`JdfHeader::parse`].
pub const JDF_HEADER_BYTES: usize = 1360;
const PARAM_RECORD: usize = 64;

/// Per-axis data type (`data_axis_type`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum DeltaAxisType {
    None,
    Real,
    Tppi,
    Complex,
    RealComplex,
    Envelope,
    Other(i8),
}

impl DeltaAxisType {
    fn from_code(c: i8) -> Self {
        match c {
            0 => Self::None,
            1 => Self::Real,
            2 => Self::Tppi,
            3 => Self::Complex,
            4 => Self::RealComplex,
            5 => Self::Envelope,
            o => Self::Other(o),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct JdfHeader {
    pub big_endian: bool,
    pub major_version: u8,
    pub ndim: usize,
    /// `true` for 32-bit float samples, `false` for 64-bit.
    pub float32: bool,
    pub axis_types: Vec<DeltaAxisType>,
    pub title: String,
    pub data_points: Vec<u32>,
    pub offset_start: Vec<u32>,
    pub offset_stop: Vec<u32>,
    pub axis_start: Vec<f64>,
    pub axis_stop: Vec<f64>,
    pub axis_titles: Vec<String>,
    pub base_freq_mhz: Vec<f64>,
    pub param_start: u32,
    pub param_length: u32,
    pub data_start: u32,
}

/// A Delta parameter value after applying its unit scaler.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub enum DeltaParam {
    Str(String),
    Int(i64),
    Float(f64),
}

struct Cursor<'a> {
    b: &'a [u8],
    pos: usize,
    big: bool,
}

impl Cursor<'_> {
    fn take<const N: usize>(&mut self) -> [u8; N] {
        let mut a = [0u8; N];
        a.copy_from_slice(&self.b[self.pos..self.pos + N]);
        self.pos += N;
        if !self.big {
            a.reverse();
        }
        a
    }
    fn u8(&mut self) -> u8 {
        self.pos += 1;
        self.b[self.pos - 1]
    }
    fn i16(&mut self) -> i16 {
        i16::from_be_bytes(self.take())
    }
    fn u16(&mut self) -> u16 {
        u16::from_be_bytes(self.take())
    }
    fn i32(&mut self) -> i32 {
        i32::from_be_bytes(self.take())
    }
    fn u32(&mut self) -> u32 {
        u32::from_be_bytes(self.take())
    }
    fn f64(&mut self) -> f64 {
        f64::from_be_bytes(self.take())
    }
    fn string(&mut self, n: usize) -> String {
        let s = &self.b[self.pos..self.pos + n];
        self.pos += n;
        s.iter()
            .take_while(|&&c| c != 0)
            .map(|&c| c as char)
            .collect::<String>()
            .trim()
            .to_string()
    }
    fn skip(&mut self, n: usize) {
        self.pos += n;
    }
}

fn fmt_err(reason: impl Into<String>) -> ConvError {
    ConvError::Format {
        format: "JEOL Delta",
        reason: reason.into(),
    }
}

impl JdfHeader {
    pub fn parse(bytes: &[u8]) -> Result<Self, ConvError> {
        if bytes.len() < JDF_HEADER_BYTES {
            return Err(fmt_err(format!("file is {} bytes", bytes.len())));
        }
        if &bytes[..8] != JDF_MAGIC {
            return Err(fmt_err("missing JEOL.NMR identifier"));
        }
        let mut c = Cursor {
            b: bytes,
            pos: 8,
            big: true,
        };
        let big_endian = c.u8() == 0;
        let major_version = c.u8();
        let _minor = c.u16();
        let ndim = c.u8() as usize;
        let _exist = c.u8();
        let type_byte = c.u8();
        let _instrument = c.u8();
        c.skip(8); // translate
        let axis_types: Vec<_> = (0..8)
            .map(|_| DeltaAxisType::from_code(c.u8() as i8))
            .collect();
        c.skip(16); // units
        let title = c.string(124);
        c.skip(4); // axis ranged
        let data_points: Vec<u32> = (0..8).map(|_| c.u32()).collect();
        let offset_start: Vec<u32> = (0..8).map(|_| c.u32()).collect();
        let offset_stop: Vec<u32> = (0..8).map(|_| c.u32()).collect();
        let axis_start: Vec<f64> = (0..8).map(|_| c.f64()).collect();
        let axis_stop: Vec<f64> = (0..8).map(|_| c.f64()).collect();
        c.skip(8 + 16 + 128 * 3); // dates, node, site, author, comment
        let axis_titles: Vec<String> = (0..8).map(|_| c.string(32)).collect();
        let base_freq_mhz: Vec<f64> = (0..8).map(|_| c.f64()).collect();
        c.skip(64 + 8 + 4 + 8); // zero_point, reversed, pad+annotation, history
        let param_start = c.u32();
        let param_length = c.u32();
        c.skip(64);
        let data_start = c.u32();
        debug_assert_eq!(c.pos, 1288);

        if !(1..=8).contains(&ndim) {
            return Err(fmt_err(format!("dimension count {ndim}")));
        }
        let n = ndim;
        Ok(JdfHeader {
            big_endian,
            major_version,
            ndim,
            float32: type_byte >> 6 == 1,
            axis_types: axis_types[..n].to_vec(),
            title,
            data_points: data_points[..n].to_vec(),
            offset_start: offset_start[..n].to_vec(),
            offset_stop: offset_stop[..n].to_vec(),
            axis_start: axis_start[..n].to_vec(),
            axis_stop: axis_stop[..n].to_vec(),
            axis_titles: axis_titles[..n].to_vec(),
            base_freq_mhz: base_freq_mhz[..n].to_vec(),
            param_start,
            param_length,
            data_start,
        })
    }
}

/// Reads the parameter section. Names are lower-cased with spaces removed.
pub fn parse_params(
    bytes: &[u8],
    header: &JdfHeader,
) -> Result<BTreeMap<String, DeltaParam>, ConvError> {
    let start = header.param_start as usize;
    let end = start + header.param_length as usize;
    if header.param_length < 16 || end > bytes.len() {
        return Err(fmt_err("parameter section out of range"));
    }
    let mut c = Cursor {
        b: &bytes[..end],
        pos: start,
        big: header.big_endian,
    };
    let _size = c.u32();
    let low = c.u32();
    let high = c.u32();
    let _total = c.u32();
    let fits = (end - c.pos) / PARAM_RECORD;
    let count = (high.saturating_sub(low) as usize + 1).min(fits);

    let mut out = BTreeMap::new();
    for _ in 0..count {
        let rec = c.pos;
        c.skip(4);
        let scaler = c.i16();
        c.pos = rec + 32;
        let vtype = c.i32();
        c.pos = rec + 16;
        let factor = 10f64.powi(scaler as i32);
        let value = match vtype {
            0 => DeltaParam::Str(c.string(16)),
            1 | 4 => DeltaParam::Int(c.i32() as i64),
            2 => DeltaParam::Float(c.f64() * factor),
            // complex: keep the real part
            3 => DeltaParam::Float(c.f64() * factor),
            _ => DeltaParam::Int(0),
        };
        c.pos = rec + 36;
        let name = c.string(28).to_ascii_lowercase().replace(' ', "");
        c.pos = rec + PARAM_RECORD;
        let value = match value {
            DeltaParam::Int(v) if scaler != 0 => DeltaParam::Float(v as f64 * factor),
            v => v,
        };
        out.insert(name, value);
    }
    Ok(out)
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DeltaFile {
    pub path: PathBuf,
    pub header: JdfHeader,
    pub params: BTreeMap<String, DeltaParam>,
}

impl DeltaFile {
    pub fn open(path: &Path) -> Result<Self, ConvError> {
        let bytes = std::fs::read(path).map_err(|e| ConvError::io(path, e))?;
        Self::from_bytes(path, &bytes)
    }

    pub fn from_bytes(path: &Path, bytes: &[u8]) -> Result<Self, ConvError> {
        let header = JdfHeader::parse(bytes)?;
        let params = parse_params(bytes, &header).unwrap_or_default();
        Ok(DeltaFile {
            path: path.to_path_buf(),
            header,
            params,
        })
    }

    fn num(&self, name: &str) -> Option<f64> {
        match self.params.get(name)? {
            DeltaParam::Float(f) => Some(*f),
            DeltaParam::Int(i) => Some(*i as f64),
            DeltaParam::Str(_) => None,
        }
    }

    fn text(&self, name: &str) -> Option<&str> {
        match self.params.get(name)? {
            DeltaParam::Str(s) if !s.is_empty() => Some(s),
            _ => None,
        }
    }

    pub fn to_spec(&self) -> Result<ConversionSpec, ConvError> {
        let h = &self.header;
        let mut notes = Vec::new();
        let names = ["x", "y", "z", "a", "b", "c", "d", "e"];
        let mut dims = Vec::new();
        for i in 0..h.ndim.min(4) {
            let p = names[i];
            let pts = h.data_points[i] as usize;
            let valid = (h.offset_stop[i].saturating_sub(h.offset_start[i]) + 1) as usize;
            let mode = match h.axis_types[i] {
                DeltaAxisType::Complex | DeltaAxisType::RealComplex => AxisMode::Complex,
                DeltaAxisType::Tppi => AxisMode::Tppi,
                _ => AxisMode::Real,
            };
            let sw = self.num(&format!("{p}_sweep")).unwrap_or_else(|| {
                notes.push(format!("{p}_sweep missing; SW from header axis range"));
                let span = (h.axis_stop[i] - h.axis_start[i]).abs();
                if span > 0.0 {
                    (valid.max(2) - 1) as f64 / span
                } else {
                    0.0
                }
            });
            let obs = self
                .num(&format!("{p}_freq"))
                .map(|f| f / 1.0e6)
                .unwrap_or(h.base_freq_mhz[i]);
            let car = self.num(&format!("{p}_offset")).unwrap_or_else(|| {
                notes.push(format!("{p}_offset missing; carrier 0.0 ppm"));
                0.0
            });
            let label = self
                .text(&format!("{p}_domain"))
                .unwrap_or(&h.axis_titles[i])
                .to_string();
            dims.push(DimSpec {
                n: if mode.is_complex() { 2 * pts } else { pts },
                t: valid,
                mode,
                sw_hz: sw,
                obs_mhz: obs,
                car_ppm: car,
                label,
            });
        }
        if h.ndim > 4 {
            notes.push(format!(
                "{}D data: only the first 4 axes are converted",
                h.ndim
            ));
        }
        let file = self
            .path
            .file_name()
            .map(|f| f.to_string_lossy().into_owned())
            .unwrap_or_else(|| "data.jdf".into());
        let output = match dims.len() {
            1 | 2 => "./test.fid",
            3 => "./fid/test%03d.fid",
            _ => "./fid/test%02d%03d.fid",
        };
        Ok(ConversionSpec {
            vendor: Vendor::Delta,
            input: format!("./{file}"),
            output: output.into(),
            dims,
            aq2d: Aq2D::Complex,
            options: VendorOptions::Delta(DeltaOptions {
                digital_filter: true,
            }),
            nus: None,
            scale: None,
            tau_list: None,
            temperature: None,
            notes,
            choices: ValueChoices::default(),
            interleave: None,
            interleave_found: None,
        })
    }
}

/// Builds a minimal synthetic `.jdf` (header + parameter section, no data)
/// for tests. `params` are `(name, value)`; floats use unit scaler 0.
#[doc(hidden)]
pub fn synthetic_jdf(
    big_endian: bool,
    axes: &[(u32, i8, &str, f64)],
    params: &[(&str, DeltaParam)],
) -> Vec<u8> {
    let mut b = vec![0u8; JDF_HEADER_BYTES];
    b[..8].copy_from_slice(JDF_MAGIC);
    b[8] = if big_endian { 0 } else { 1 };
    b[9] = 1;
    b[12] = axes.len() as u8;
    b[14] = (1 << 6) | axes.len() as u8; // float32, n-D format
    let put = |b: &mut Vec<u8>, off: usize, bytes: &[u8]| {
        b[off..off + bytes.len()].copy_from_slice(bytes)
    };
    for (i, (pts, ty, title, base)) in axes.iter().enumerate() {
        b[24 + i] = *ty as u8;
        put(&mut b, 176 + 4 * i, &pts.to_be_bytes());
        put(&mut b, 208 + 4 * i, &0u32.to_be_bytes());
        put(&mut b, 240 + 4 * i, &(pts - 1).to_be_bytes());
        put(&mut b, 808 + 32 * i, title.as_bytes());
        put(&mut b, 1064 + 8 * i, &base.to_be_bytes());
    }
    let param_start = b.len() as u32;
    let mut sec = Vec::new();
    let w32 = |v: u32| {
        if big_endian {
            v.to_be_bytes()
        } else {
            v.to_le_bytes()
        }
    };
    sec.extend(w32((params.len() * PARAM_RECORD) as u32));
    sec.extend(w32(0));
    sec.extend(w32(params.len().saturating_sub(1) as u32));
    sec.extend(w32((params.len() * PARAM_RECORD) as u32));
    for (name, value) in params {
        let mut rec = [0u8; PARAM_RECORD];
        let (vt, val): (i32, [u8; 16]) = match value {
            DeltaParam::Str(s) => {
                let mut v = [b' '; 16];
                v[..s.len()].copy_from_slice(s.as_bytes());
                (0, v)
            }
            DeltaParam::Int(i) => {
                let mut v = [0u8; 16];
                let x = *i as i32;
                v[..4].copy_from_slice(&if big_endian {
                    x.to_be_bytes()
                } else {
                    x.to_le_bytes()
                });
                (1, v)
            }
            DeltaParam::Float(f) => {
                let mut v = [0u8; 16];
                v[..8].copy_from_slice(&if big_endian {
                    f.to_be_bytes()
                } else {
                    f.to_le_bytes()
                });
                (2, v)
            }
        };
        rec[16..32].copy_from_slice(&val);
        rec[32..36].copy_from_slice(&if big_endian {
            vt.to_be_bytes()
        } else {
            vt.to_le_bytes()
        });
        rec[36..36 + name.len()].copy_from_slice(name.as_bytes());
        sec.extend(rec);
    }
    put(&mut b, 1212, &param_start.to_be_bytes());
    put(&mut b, 1216, &(sec.len() as u32).to_be_bytes());
    let data_start = param_start + sec.len() as u32;
    put(&mut b, 1284, &data_start.to_be_bytes());
    b.extend(sec);
    b
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(big: bool) -> Vec<u8> {
        synthetic_jdf(
            big,
            &[(1024, 3, "1H", 399.78), (128, 3, "13C", 100.53)],
            &[
                ("X_SWEEP", DeltaParam::Float(6002.4)),
                ("X_FREQ", DeltaParam::Float(399.78e6)),
                ("X_OFFSET", DeltaParam::Float(5.0)),
                ("X_DOMAIN", DeltaParam::Str("Proton".into())),
                ("Y_SWEEP", DeltaParam::Float(20100.0)),
                ("Y_FREQ", DeltaParam::Float(100.53e6)),
                ("Y_OFFSET", DeltaParam::Float(100.0)),
                ("SCANS", DeltaParam::Int(16)),
            ],
        )
    }

    #[test]
    fn header_and_params_both_endians() {
        for big in [true, false] {
            let bytes = sample(big);
            let f = DeltaFile::from_bytes(Path::new("/x/hsqc.jdf"), &bytes).unwrap();
            assert_eq!(f.header.ndim, 2);
            assert_eq!(f.header.big_endian, big);
            assert!(f.header.float32);
            assert_eq!(f.header.data_points, vec![1024, 128]);
            assert_eq!(f.header.axis_titles, vec!["1H", "13C"]);
            assert_eq!(f.params["scans"], DeltaParam::Int(16));
            assert_eq!(f.params["x_domain"], DeltaParam::Str("Proton".into()));
            let spec = f.to_spec().unwrap();
            assert_eq!(spec.input, "./hsqc.jdf");
            assert_eq!(spec.dims[0].n, 2048);
            assert_eq!(spec.dims[0].t, 1024);
            assert!((spec.dims[0].obs_mhz - 399.78).abs() < 1e-9);
            assert_eq!(spec.dims[0].car_ppm, 5.0);
            assert_eq!(spec.dims[1].label, "13C");
            assert!(spec.notes.is_empty(), "{:?}", spec.notes);
        }
    }

    #[test]
    fn rejects_non_jdf() {
        let mut b = sample(true);
        b[0] = b'X';
        assert!(JdfHeader::parse(&b).is_err());
        assert!(JdfHeader::parse(&b[..100]).is_err());
    }
}
