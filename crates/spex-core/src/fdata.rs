//! NMRPipe `FDATA` header parsing (`NMRPIPE_FORMAT_SPEC.md` §1–2).
//!
//! Pure byte handling, available without `native-io`.

use crate::CoreError;
use crate::axis::AxisCalibration;

/// Header length in 32-bit floats.
pub const FDATA_FLOATS: usize = 512;
/// Header length in bytes.
pub const FDATA_BYTES: usize = FDATA_FLOATS * 4;
/// Value of `FDFLTORDER` in a correctly decoded header.
pub const FDFLTORDER_MAGIC: f32 = 2.345;

// Global indices (0-based float offsets).
pub const FDFLTORDER: usize = 2;
pub const FDDIMCOUNT: usize = 9;
pub const FDDIMORDER1: usize = 24;
pub const FDPIPEFLAG: usize = 57;
pub const FDSIZE: usize = 99;
pub const FDQUADFLAG: usize = 106;
pub const FDNOISE: usize = 153;
pub const FDSPECNUM: usize = 219;
pub const FDTRANSPOSED: usize = 221;
pub const FDMAX: usize = 247;
pub const FDMIN: usize = 248;
pub const FDSCALEFLAG: usize = 250;
pub const FD2DPHASE: usize = 256;
pub const FDFILECOUNT: usize = 442;

/// Per-dimension parameter indices, addressed by dimension code (1..=4).
struct DimIndices {
    sw: usize,
    orig: usize,
    obs: usize,
    ft_flag: usize,
    quad_flag: usize,
    label: usize,
}

const fn dim_indices(code: u8) -> Option<DimIndices> {
    match code {
        2 => Some(DimIndices {
            sw: 100,
            orig: 101,
            obs: 119,
            ft_flag: 220,
            quad_flag: 56,
            label: 16,
        }),
        1 => Some(DimIndices {
            sw: 229,
            orig: 249,
            obs: 218,
            ft_flag: 222,
            quad_flag: 55,
            label: 18,
        }),
        3 => Some(DimIndices {
            sw: 11,
            orig: 12,
            obs: 10,
            ft_flag: 13,
            quad_flag: 51,
            label: 20,
        }),
        4 => Some(DimIndices {
            sw: 29,
            orig: 30,
            obs: 28,
            ft_flag: 31,
            quad_flag: 54,
            label: 22,
        }),
        _ => None,
    }
}

/// Byte order of an NMRPipe file, detected from `FDFLTORDER`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ByteOrder {
    Little,
    Big,
}

impl ByteOrder {
    /// Decodes one 4-byte float in this byte order.
    #[inline]
    pub fn read_f32(self, bytes: [u8; 4]) -> f32 {
        match self {
            ByteOrder::Little => f32::from_le_bytes(bytes),
            ByteOrder::Big => f32::from_be_bytes(bytes),
        }
    }
}

/// Physical storage axis of a file (`FDDIMORDER1..4`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PhysicalAxis {
    X,
    Y,
}

/// A decoded 512-float `FDATA` header.
#[derive(Clone)]
pub struct FdataHeader {
    values: [f32; FDATA_FLOATS],
    raw: [u8; FDATA_BYTES],
    order: ByteOrder,
}

impl std::fmt::Debug for FdataHeader {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("FdataHeader")
            .field("order", &self.order)
            .field("dims", &self.get(FDDIMCOUNT))
            .field("x_size", &self.get(FDSIZE))
            .field("specnum", &self.get(FDSPECNUM))
            .finish_non_exhaustive()
    }
}

impl FdataHeader {
    /// Parses the first 2,048 bytes of `bytes`, detecting the byte order.
    pub fn parse(bytes: &[u8]) -> Result<Self, CoreError> {
        let raw: [u8; FDATA_BYTES] = bytes
            .get(..FDATA_BYTES)
            .and_then(|b| b.try_into().ok())
            .ok_or_else(|| {
                CoreError::InvalidHeader(format!(
                    "need {FDATA_BYTES} header bytes, got {}",
                    bytes.len()
                ))
            })?;

        let order_bytes = word(&raw, FDFLTORDER);
        let order = if is_magic(f32::from_le_bytes(order_bytes)) {
            ByteOrder::Little
        } else if is_magic(f32::from_be_bytes(order_bytes)) {
            ByteOrder::Big
        } else {
            return Err(CoreError::InvalidHeader(
                "FDFLTORDER is not 2.345 in either byte order".to_owned(),
            ));
        };

        let mut values = [0f32; FDATA_FLOATS];
        for (i, v) in values.iter_mut().enumerate() {
            *v = order.read_f32(word(&raw, i));
        }
        let header = Self { values, raw, order };

        let dims = header.get(FDDIMCOUNT);
        if !(1.0..=4.0).contains(&dims) || dims.fract() != 0.0 {
            return Err(CoreError::InvalidHeader(format!(
                "FDDIMCOUNT must be 1..=4, got {dims}"
            )));
        }
        Ok(header)
    }

    /// Detected byte order of the file.
    pub fn byte_order(&self) -> ByteOrder {
        self.order
    }

    /// Raw header value at a 0-based float index.
    pub fn get(&self, index: usize) -> f32 {
        self.values[index]
    }

    /// Number of dimensions (`FDDIMCOUNT`), 1..=4.
    pub fn dim_count(&self) -> usize {
        self.get(FDDIMCOUNT) as usize
    }

    /// Dimension code stored on a physical axis (`FDDIMORDER1/2`): 2 = F2, 1 = F1.
    pub fn dim_code(&self, axis: PhysicalAxis) -> Result<u8, CoreError> {
        let index = match axis {
            PhysicalAxis::X => FDDIMORDER1,
            PhysicalAxis::Y => FDDIMORDER1 + 1,
        };
        let code = self.get(index);
        if dim_indices(code as u8).is_none() || code.fract() != 0.0 {
            return Err(CoreError::InvalidHeader(format!(
                "FDDIMORDER{} holds invalid dimension code {code}",
                index - FDDIMORDER1 + 1
            )));
        }
        Ok(code as u8)
    }

    /// Number of stored 1D vectors along physical X: `FDSIZE`.
    pub fn x_size(&self) -> usize {
        self.get(FDSIZE) as usize
    }

    /// Number of stored 1D vectors along physical Y (real and imaginary rows
    /// counted together): `FDSPECNUM`.
    pub fn specnum(&self) -> usize {
        self.get(FDSPECNUM) as usize
    }

    /// Cached data range (`FDMIN`, `FDMAX`), if `FDSCALEFLAG` marks it valid.
    pub fn data_range(&self) -> Option<(f32, f32)> {
        (self.get(FDSCALEFLAG) != 0.0).then(|| (self.get(FDMIN), self.get(FDMAX)))
    }

    /// Calibration of a physical axis, looked up by the dimension code stored
    /// on it (the spec's lookup rule), so transposed data calibrates correctly.
    pub fn axis(&self, axis: PhysicalAxis) -> Result<AxisCalibration, CoreError> {
        if axis == PhysicalAxis::Y && self.dim_count() < 2 {
            return Err(CoreError::OutOfBounds("a 1D file has no Y axis".to_owned()));
        }
        let dim_code = self.dim_code(axis)?;
        let idx = dim_indices(dim_code).expect("dim_code validated the code");
        let complex = self.get(idx.quad_flag) == 0.0;
        let size = match axis {
            PhysicalAxis::X => self.x_size(),
            // Complex Y interleaves real and imaginary rows.
            PhysicalAxis::Y if complex => self.specnum() / 2,
            PhysicalAxis::Y => self.specnum(),
        };
        if size == 0 {
            return Err(CoreError::InvalidHeader(format!(
                "physical {axis:?} axis has zero points"
            )));
        }
        let (sw, orig, obs) = (self.get(idx.sw), self.get(idx.orig), self.get(idx.obs));
        if !(sw.is_finite() && orig.is_finite() && obs.is_finite()) {
            return Err(CoreError::InvalidHeader(format!(
                "non-finite calibration on physical {axis:?}: SW={sw} ORIG={orig} OBS={obs}"
            )));
        }
        Ok(AxisCalibration {
            dim_code,
            size,
            sw_hz: f64::from(sw),
            orig_hz: f64::from(orig),
            obs_mhz: f64::from(obs),
            label: self.label_at(idx.label),
            complex,
            frequency_domain: self.get(idx.ft_flag) != 0.0,
        })
    }

    /// 8-byte ASCII label. Labels are raw bytes, never byte-swapped.
    fn label_at(&self, index: usize) -> String {
        let bytes = &self.raw[index * 4..index * 4 + 8];
        let end = bytes.iter().position(|&b| b == 0).unwrap_or(bytes.len());
        String::from_utf8_lossy(&bytes[..end]).trim().to_owned()
    }
}

fn word(raw: &[u8; FDATA_BYTES], index: usize) -> [u8; 4] {
    raw[index * 4..index * 4 + 4]
        .try_into()
        .expect("4-byte slice")
}

fn is_magic(v: f32) -> bool {
    (v - FDFLTORDER_MAGIC).abs() < 1e-3
}

#[cfg(test)]
mod tests {
    use super::*;

    fn header(order: ByteOrder, set: &[(usize, f32)], labels: &[(usize, &str)]) -> Vec<u8> {
        let mut values = [0f32; FDATA_FLOATS];
        values[FDFLTORDER] = FDFLTORDER_MAGIC;
        for &(i, v) in set {
            values[i] = v;
        }
        let mut out: Vec<u8> = values
            .iter()
            .flat_map(|v| match order {
                ByteOrder::Little => v.to_le_bytes(),
                ByteOrder::Big => v.to_be_bytes(),
            })
            .collect();
        for &(i, text) in labels {
            out[i * 4..i * 4 + 8].fill(0);
            out[i * 4..i * 4 + text.len()].copy_from_slice(text.as_bytes());
        }
        out
    }

    fn transposed_2d(order: ByteOrder) -> Vec<u8> {
        header(
            order,
            &[
                (FDDIMCOUNT, 2.0),
                (FDDIMORDER1, 1.0), // X holds F1 after TP
                (FDDIMORDER1 + 1, 2.0),
                (FDSIZE, 32.0),
                (FDSPECNUM, 256.0),
                (100, 6000.0), // F2 SW
                (229, 2000.0), // F1 SW
                (56, 1.0),
                (55, 1.0),
            ],
            &[(16, "HN"), (18, "N15")],
        )
    }

    #[test]
    fn detects_both_byte_orders() {
        for order in [ByteOrder::Little, ByteOrder::Big] {
            let h = FdataHeader::parse(&transposed_2d(order)).unwrap();
            assert_eq!(h.byte_order(), order);
            assert_eq!(h.dim_count(), 2);
            assert_eq!(h.x_size(), 32);
        }
    }

    #[test]
    fn calibrates_axes_by_dimension_code() {
        let h = FdataHeader::parse(&transposed_2d(ByteOrder::Big)).unwrap();
        let x = h.axis(PhysicalAxis::X).unwrap();
        let y = h.axis(PhysicalAxis::Y).unwrap();
        assert_eq!((x.dim_code, x.sw_hz, x.label.as_str()), (1, 2000.0, "N15"));
        assert_eq!((y.dim_code, y.sw_hz, y.label.as_str()), (2, 6000.0, "HN"));
        assert_eq!((x.size, y.size), (32, 256));
    }

    #[test]
    fn complex_y_counts_point_pairs() {
        let mut bytes = transposed_2d(ByteOrder::Little);
        bytes[56 * 4..56 * 4 + 4].copy_from_slice(&0f32.to_le_bytes()); // F2 complex
        let h = FdataHeader::parse(&bytes).unwrap();
        let y = h.axis(PhysicalAxis::Y).unwrap();
        assert!(y.complex);
        assert_eq!(y.size, 128);
    }

    #[test]
    fn rejects_bad_headers() {
        assert!(FdataHeader::parse(&[0u8; 100]).is_err());
        assert!(FdataHeader::parse(&[0u8; FDATA_BYTES]).is_err());
        let no_dims = header(ByteOrder::Little, &[], &[]);
        assert!(FdataHeader::parse(&no_dims).is_err());
        let bad_order = header(
            ByteOrder::Little,
            &[(FDDIMCOUNT, 2.0), (FDDIMORDER1, 7.0)],
            &[],
        );
        let h = FdataHeader::parse(&bad_order).unwrap();
        assert!(h.axis(PhysicalAxis::X).is_err());
        let nan_sw = header(
            ByteOrder::Little,
            &[
                (FDDIMCOUNT, 1.0),
                (FDDIMORDER1, 2.0),
                (FDSIZE, 8.0),
                (100, f32::NAN),
            ],
            &[],
        );
        let h = FdataHeader::parse(&nan_sw).unwrap();
        assert!(h.axis(PhysicalAxis::X).is_err());
    }
}
