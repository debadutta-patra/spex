//! NMRPipe `FDATA` header parsing and writing (`NMRPIPE_FORMAT_SPEC.md` §1–2).
//!
//! Pure byte handling, available without `native-io`.
//!
//! Sizes of the physical axes, as checked against 64-bit NMRPipe output
//! (`tests/data/nmrpipe`, `NMRPIPE_FORMAT_SPEC.md` §4): X holds `FDSIZE`
//! points (complex points when X is complex). `FDSPECNUM` counts NMRPipe's
//! Y vectors: stored rows, except when X is real and Y complex, where one
//! vector is a real row plus its imaginary row, so Y stores
//! `2 * FDSPECNUM` rows. Z holds `FDF3SIZE` stored planes and A `FDF4SIZE`
//! stored cubes, imaginary ones included, whatever the X quadrature.
//! `FDF3SIZE`/`FDF4SIZE` give the size of physical Z/A whatever dimension
//! code is stored there (after `ZTP`, Z holding F2 still reports its size
//! in `FDF3SIZE`).

use crate::CoreError;
use crate::axis::AxisCalibration;

/// Header length in 32-bit floats.
pub const FDATA_FLOATS: usize = 512;
/// Header length in bytes.
pub const FDATA_BYTES: usize = FDATA_FLOATS * 4;
/// Value of `FDFLTORDER` in a correctly decoded header.
pub const FDFLTORDER_MAGIC: f32 = 2.345;

/// Bit pattern NMRPipe stores in `FDFLTFORMAT` for IEEE floats.
pub const FDFLTFORMAT_MAGIC_BITS: u32 = 0xeeee_eeee;

// Global indices (0-based float offsets).
pub const FDMAGIC: usize = 0;
pub const FDFLTFORMAT: usize = 1;
pub const FDFLTORDER: usize = 2;
pub const FDDIMCOUNT: usize = 9;
pub const FDF3SIZE: usize = 15;
pub const FDDIMORDER1: usize = 24;
pub const FDDIMORDER2: usize = 25;
pub const FDDIMORDER3: usize = 26;
pub const FDDIMORDER4: usize = 27;
pub const FDF4SIZE: usize = 32;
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
pub const FDSLICECOUNT0: usize = 443;
pub const FDSLICECOUNT1: usize = 446;
pub const FDCUBEFLAG: usize = 447;

/// Header float ranges that hold 8-byte ASCII axis labels (`NDLABEL`). They
/// are raw bytes and are never byte-swapped.
const LABEL_WORDS: std::ops::Range<usize> = 16..24;

/// Per-dimension parameter indices, addressed by dimension code (1..=4).
#[derive(Debug, Clone, Copy)]
pub struct DimIndices {
    pub sw: usize,
    pub orig: usize,
    pub obs: usize,
    pub car: usize,
    pub center: usize,
    pub apod: usize,
    pub ft_flag: usize,
    pub quad_flag: usize,
    pub p0: usize,
    pub p1: usize,
    pub label: usize,
    /// `NDX1`: first point kept by `EXT` (1-based; 0 when never extracted).
    pub x1: usize,
    /// `NDFTSIZE`: points the dimension had when it was Fourier transformed (0 when unset).
    pub ft_size: usize,
    /// `NDAPODCODE`: the window applied before the transform.
    pub apod_code: usize,
    /// `NDAPODQ1`–`NDAPODQ3`: its parameters.
    pub apod_q: [usize; 3],
}

/// Header indices of the per-dimension parameters of dimension `code`
/// (2 = F2, 1 = F1, 3 = F3, 4 = F4), from the spec's §2 table.
pub const fn dim_indices(code: u8) -> Option<DimIndices> {
    match code {
        2 => Some(DimIndices {
            sw: 100,
            orig: 101,
            obs: 119,
            car: 66,
            center: 79,
            apod: 95,
            ft_flag: 220,
            quad_flag: 56,
            p0: 109,
            p1: 110,
            label: 16,
            x1: 257,
            ft_size: 96,
            apod_code: 413,
            apod_q: [415, 416, 417],
        }),
        1 => Some(DimIndices {
            sw: 229,
            orig: 249,
            obs: 218,
            car: 67,
            center: 80,
            apod: 428,
            ft_flag: 222,
            quad_flag: 55,
            p0: 245,
            p1: 246,
            label: 18,
            x1: 259,
            ft_size: 98,
            apod_code: 414,
            apod_q: [420, 421, 422],
        }),
        3 => Some(DimIndices {
            sw: 11,
            orig: 12,
            obs: 10,
            car: 68,
            center: 81,
            apod: 50,
            ft_flag: 13,
            quad_flag: 51,
            p0: 60,
            p1: 61,
            label: 20,
            x1: 261,
            ft_size: 200,
            apod_code: 400,
            apod_q: [401, 402, 403],
        }),
        4 => Some(DimIndices {
            sw: 29,
            orig: 30,
            obs: 28,
            car: 69,
            center: 82,
            apod: 53,
            ft_flag: 31,
            quad_flag: 54,
            p0: 62,
            p1: 63,
            label: 22,
            x1: 263,
            ft_size: 201,
            apod_code: 405,
            apod_q: [406, 407, 408],
        }),
        _ => None,
    }
}

/// Magnitude at and above which `FDMIN`/`FDMAX` are treated as unset.
/// `bruk2pipe` writes `±1e17` there.
pub const DATA_RANGE_SENTINEL: f32 = 1e16;

/// How the header's Y size is read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SizeReading {
    /// NMRPipe's rule: `FDSPECNUM` counts complex Y points when X is real
    /// and Y complex, stored rows otherwise.
    Nmrpipe,
    /// `FDSPECNUM` always counts stored rows (the pre-P1-09 reading). Only
    /// used as a fallback for files whose size fits this reading alone.
    StoredRows,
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

    /// Encodes one float in this byte order.
    #[inline]
    pub fn write_f32(self, v: f32) -> [u8; 4] {
        match self {
            ByteOrder::Little => v.to_le_bytes(),
            ByteOrder::Big => v.to_be_bytes(),
        }
    }
}

/// Physical storage axis of a file (`FDDIMORDER1..4`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum PhysicalAxis {
    X,
    Y,
    Z,
    A,
}

impl PhysicalAxis {
    /// All four axes in storage order.
    pub const ALL: [PhysicalAxis; 4] = [Self::X, Self::Y, Self::Z, Self::A];

    /// 0-based position: X = 0, Y = 1, Z = 2, A = 3.
    pub fn index(self) -> usize {
        self as usize
    }

    /// Inverse of [`Self::index`].
    pub fn from_index(index: usize) -> Option<Self> {
        Self::ALL.get(index).copied()
    }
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

    /// Dimension code stored on a physical axis (`FDDIMORDER1..4`): 2 = F2, 1 = F1, ...
    pub fn dim_code(&self, axis: PhysicalAxis) -> Result<u8, CoreError> {
        let index = FDDIMORDER1 + axis.index();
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

    /// `FDSPECNUM` as stored, truncated: NMRPipe's Y vector count. It
    /// counts stored rows except when X is real and Y complex; use
    /// [`Self::stored_size`] for the stored row count.
    pub fn specnum(&self) -> usize {
        self.get(FDSPECNUM) as usize
    }

    /// True when the dimension stored on physical `axis` is complex
    /// (`NDQUADFLAG == 0`). False for axes past the dimension count or with
    /// an invalid dimension code.
    pub fn is_complex(&self, axis: PhysicalAxis) -> bool {
        axis.index() < self.dim_count()
            && self
                .dim_code(axis)
                .ok()
                .and_then(dim_indices)
                .is_some_and(|idx| self.get(idx.quad_flag) == 0.0)
    }

    /// True when `FDSPECNUM` counts complex Y points rather than stored
    /// rows: X is real and Y complex (`NMRPIPE_FORMAT_SPEC.md` §4).
    pub fn specnum_counts_y_points(&self) -> bool {
        self.dim_count() >= 2
            && !self.is_complex(PhysicalAxis::X)
            && self.is_complex(PhysicalAxis::Y)
    }

    /// Stored size of a physical axis by NMRPipe's sizing rule: complex
    /// points for X, stored vectors (real and imaginary counted separately
    /// when complex) for Y, Z and A. Axes beyond the dimension count have
    /// size 1. See [`SizeReading`].
    pub fn stored_size(&self, axis: PhysicalAxis) -> usize {
        self.stored_size_as(axis, SizeReading::Nmrpipe)
    }

    /// Stored size of a physical axis under `reading`. The two readings
    /// differ only for Y when X is real and Y complex.
    pub fn stored_size_as(&self, axis: PhysicalAxis, reading: SizeReading) -> usize {
        if axis.index() >= self.dim_count() {
            return 1;
        }
        let mut raw = match axis {
            PhysicalAxis::X => self.get(FDSIZE),
            PhysicalAxis::Y => self.get(FDSPECNUM),
            PhysicalAxis::Z => self.get(FDF3SIZE),
            PhysicalAxis::A => self.get(FDF4SIZE),
        };
        if axis == PhysicalAxis::Y
            && reading == SizeReading::Nmrpipe
            && self.specnum_counts_y_points()
        {
            // NMRPipe writes 0.5 after `FT -di` of a single stored vector.
            raw *= 2.0;
        }
        if raw.is_finite() && raw >= 0.0 {
            raw as usize
        } else {
            0
        }
    }

    /// `FDPIPEFLAG` is set: a 3D/4D file holding the whole stream.
    pub fn is_stream(&self) -> bool {
        self.get(FDPIPEFLAG) != 0.0
    }

    /// `FDCUBEFLAG` is set: 3D/4D data stored as one contiguous cube.
    pub fn is_cube(&self) -> bool {
        self.get(FDCUBEFLAG) != 0.0
    }

    /// `FDFILECOUNT`.
    pub fn file_count(&self) -> usize {
        self.get(FDFILECOUNT).max(0.0) as usize
    }

    /// Cached data range (`FDMIN`, `FDMAX`), if `FDSCALEFLAG` marks it valid
    /// and the values are plausible. `None` when `FDMIN > FDMAX`, or either
    /// value is non-finite or has magnitude of at least
    /// [`DATA_RANGE_SENTINEL`]: `bruk2pipe` sets the flag but leaves
    /// `FDMIN = 1e17`, `FDMAX = -1e17` ("not computed").
    pub fn data_range(&self) -> Option<(f32, f32)> {
        if self.get(FDSCALEFLAG) == 0.0 {
            return None;
        }
        let (lo, hi) = (self.get(FDMIN), self.get(FDMAX));
        let plausible = |v: f32| v.is_finite() && v.abs() < DATA_RANGE_SENTINEL;
        (plausible(lo) && plausible(hi) && lo <= hi).then_some((lo, hi))
    }

    /// Calibration of a physical axis, looked up by the dimension code stored
    /// on it (the spec's lookup rule), so transposed data calibrates correctly.
    pub fn axis(&self, axis: PhysicalAxis) -> Result<AxisCalibration, CoreError> {
        if axis.index() >= self.dim_count() {
            return Err(CoreError::OutOfBounds(format!(
                "a {}D file has no {axis:?} axis",
                self.dim_count()
            )));
        }
        let dim_code = self.dim_code(axis)?;
        let idx = dim_indices(dim_code).expect("dim_code validated the code");
        let complex = self.get(idx.quad_flag) == 0.0;
        let stored = self.stored_size(axis);
        let size = match axis {
            PhysicalAxis::X => stored,
            // Complex Y/Z/A interleave real and imaginary vectors.
            _ if complex => stored / 2,
            _ => stored,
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

    // ---- Writing ----------------------------------------------------------

    /// A blank little-endian header for `dims` (1..=4) dimensions: magic
    /// values set, dimension order `2 1 3 4`, every axis real, time domain
    /// and size 1 (callers fill in sizes and calibration).
    pub fn new(dims: usize) -> Result<Self, CoreError> {
        if !(1..=4).contains(&dims) {
            return Err(CoreError::InvalidHeader(format!(
                "FDDIMCOUNT must be 1..=4, got {dims}"
            )));
        }
        let mut h = Self {
            values: [0.0; FDATA_FLOATS],
            raw: [0; FDATA_BYTES],
            order: ByteOrder::Little,
        };
        h.set(FDFLTFORMAT, f32::from_bits(FDFLTFORMAT_MAGIC_BITS));
        h.set(FDFLTORDER, FDFLTORDER_MAGIC);
        h.set(FDDIMCOUNT, dims as f32);
        for (k, code) in [2.0, 1.0, 3.0, 4.0].into_iter().enumerate() {
            h.set(FDDIMORDER1 + k, code);
        }
        for code in 1..=4 {
            let idx = dim_indices(code).expect("valid code");
            h.set(idx.quad_flag, 1.0);
        }
        h.set(FDQUADFLAG, 1.0);
        h.set(FDSIZE, 1.0);
        h.set(FDSPECNUM, 1.0);
        if dims >= 3 {
            h.set(FDF3SIZE, 1.0);
        }
        if dims >= 4 {
            h.set(FDF4SIZE, 1.0);
        }
        Ok(h)
    }

    /// All 512 decoded header values.
    pub fn values(&self) -> &[f32; FDATA_FLOATS] {
        &self.values
    }

    /// Sets the value at a 0-based float index. Panics if `index >= 512`.
    /// Writing into a label slot replaces those raw bytes too.
    pub fn set(&mut self, index: usize, value: f32) {
        self.values[index] = value;
        self.raw[index * 4..index * 4 + 4].copy_from_slice(&self.order.write_f32(value));
    }

    /// Label of a physical axis (`NDLABEL` of the dimension stored there).
    pub fn label(&self, axis: PhysicalAxis) -> Result<String, CoreError> {
        let idx = dim_indices(self.dim_code(axis)?).expect("validated");
        Ok(self.label_at(idx.label))
    }

    /// Sets the 8-byte ASCII label of a physical axis (raw bytes, NUL-padded).
    pub fn set_label(&mut self, axis: PhysicalAxis, label: &str) -> Result<(), CoreError> {
        if !label.is_ascii() || label.len() > 8 {
            return Err(CoreError::InvalidHeader(format!(
                "labels are at most 8 ASCII bytes, got {label:?}"
            )));
        }
        let idx = dim_indices(self.dim_code(axis)?).expect("validated");
        let at = idx.label * 4;
        self.raw[at..at + 8].fill(0);
        self.raw[at..at + label.len()].copy_from_slice(label.as_bytes());
        for i in idx.label..idx.label + 2 {
            self.values[i] = self.order.read_f32(word(&self.raw, i));
        }
        Ok(())
    }

    /// Writes the calibration of a physical axis (SW, ORIG, OBS, label,
    /// quadrature and domain flags) into the parameters of the dimension
    /// stored there. The size is not written: see [`Self::set_stored_size`].
    pub fn set_axis(&mut self, axis: PhysicalAxis, cal: &AxisCalibration) -> Result<(), CoreError> {
        let idx = dim_indices(self.dim_code(axis)?).expect("validated");
        self.set(idx.sw, cal.sw_hz as f32);
        self.set(idx.orig, cal.orig_hz as f32);
        self.set(idx.obs, cal.obs_mhz as f32);
        self.set(idx.quad_flag, if cal.complex { 0.0 } else { 1.0 });
        self.set(idx.ft_flag, if cal.frequency_domain { 1.0 } else { 0.0 });
        self.set_label(axis, &cal.label)
    }

    /// Sets the stored size of a physical axis (see [`Self::stored_size`]),
    /// writing it the way NMRPipe does: for Y with real X and complex Y,
    /// `FDSPECNUM` gets half the stored row count. Set the quadrature flags
    /// ([`Self::set_axis`]) first.
    pub fn set_stored_size(&mut self, axis: PhysicalAxis, size: usize) {
        let (index, value) = match axis {
            PhysicalAxis::X => (FDSIZE, size as f32),
            PhysicalAxis::Y if self.specnum_counts_y_points() => (FDSPECNUM, size as f32 / 2.0),
            PhysicalAxis::Y => (FDSPECNUM, size as f32),
            PhysicalAxis::Z => (FDF3SIZE, size as f32),
            PhysicalAxis::A => (FDF4SIZE, size as f32),
        };
        self.set(index, value);
    }

    /// The 2,048 header bytes in this header's byte order. A parsed header
    /// that was not modified serializes to exactly the bytes it was read from.
    pub fn to_bytes(&self) -> [u8; FDATA_BYTES] {
        self.raw
    }

    /// The header bytes in `order`. Every float is re-encoded except the
    /// `NDLABEL` slots, whose ASCII bytes are copied unchanged.
    pub fn to_bytes_in(&self, order: ByteOrder) -> [u8; FDATA_BYTES] {
        if order == self.order {
            return self.raw;
        }
        let mut out = [0u8; FDATA_BYTES];
        for (i, v) in self.values.iter().enumerate() {
            let bytes = if LABEL_WORDS.contains(&i) {
                word(&self.raw, i)
            } else {
                order.write_f32(*v)
            };
            out[i * 4..i * 4 + 4].copy_from_slice(&bytes);
        }
        out
    }

    /// This header converted to `order` (see [`Self::to_bytes_in`]).
    pub fn with_byte_order(&self, order: ByteOrder) -> Self {
        let raw = self.to_bytes_in(order);
        let mut values = [0f32; FDATA_FLOATS];
        for (i, v) in values.iter_mut().enumerate() {
            *v = order.read_f32(word(&raw, i));
        }
        Self { values, raw, order }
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
    fn complex_y_size_depends_on_x_quadrature() {
        // Y (F2) complex, X (F1) real: FDSPECNUM 256 counts complex points.
        let mut bytes = transposed_2d(ByteOrder::Little);
        bytes[56 * 4..56 * 4 + 4].copy_from_slice(&0f32.to_le_bytes());
        let h = FdataHeader::parse(&bytes).unwrap();
        assert!(h.specnum_counts_y_points());
        let y = h.axis(PhysicalAxis::Y).unwrap();
        assert!(y.complex);
        assert_eq!(y.size, 256);
        assert_eq!(h.stored_size(PhysicalAxis::Y), 512);
        assert_eq!(
            h.stored_size_as(PhysicalAxis::Y, SizeReading::StoredRows),
            256
        );

        // X complex too: FDSPECNUM 256 counts stored rows.
        bytes[55 * 4..55 * 4 + 4].copy_from_slice(&0f32.to_le_bytes());
        let h = FdataHeader::parse(&bytes).unwrap();
        assert!(!h.specnum_counts_y_points());
        assert_eq!(h.axis(PhysicalAxis::Y).unwrap().size, 128);
        assert_eq!(h.stored_size(PhysicalAxis::Y), 256);
    }

    #[test]
    fn set_stored_size_writes_nmrpipes_convention() {
        let mut h = FdataHeader::new(2).unwrap();
        h.set(56, 1.0); // F2 (X) real
        h.set(55, 0.0); // F1 (Y) complex
        h.set_stored_size(PhysicalAxis::Y, 2);
        assert_eq!(h.get(FDSPECNUM), 1.0);
        assert_eq!(h.stored_size(PhysicalAxis::Y), 2);
        h.set(56, 0.0); // X complex: FDSPECNUM is the row count
        h.set_stored_size(PhysicalAxis::Y, 2);
        assert_eq!(h.get(FDSPECNUM), 2.0);
        // FDF3SIZE counts stored planes whatever X is.
        let mut h = FdataHeader::new(3).unwrap();
        h.set(51, 0.0);
        h.set_stored_size(PhysicalAxis::Z, 4);
        assert_eq!(
            (h.get(FDF3SIZE), h.axis(PhysicalAxis::Z).unwrap().size),
            (4.0, 2)
        );
    }

    #[test]
    fn data_range_ignores_unset_and_implausible_values() {
        let range = |min: f32, max: f32, flag: f32| {
            let bytes = header(
                ByteOrder::Little,
                &[
                    (FDDIMCOUNT, 1.0),
                    (FDMIN, min),
                    (FDMAX, max),
                    (FDSCALEFLAG, flag),
                ],
                &[],
            );
            FdataHeader::parse(&bytes).unwrap().data_range()
        };
        assert_eq!(range(-3.5, 120.0, 1.0), Some((-3.5, 120.0)));
        assert_eq!(range(2.0, 2.0, 1.0), Some((2.0, 2.0)));
        assert_eq!(range(-3.5, 120.0, 0.0), None);
        // bruk2pipe: FDSCALEFLAG set, FDMIN = 1e17, FDMAX = -1e17.
        assert_eq!(range(1e17, -1e17, 1.0), None);
        assert_eq!(range(-1e17, 1e17, 1.0), None);
        assert_eq!(range(0.0, 1e16, 1.0), None);
        assert_eq!(range(5.0, 1.0, 1.0), None);
        assert_eq!(range(f32::NAN, 1.0, 1.0), None);
        assert_eq!(range(0.0, f32::INFINITY, 1.0), None);
    }

    #[test]
    fn unmodified_headers_serialize_to_their_input_bytes() {
        for order in [ByteOrder::Little, ByteOrder::Big] {
            let bytes = transposed_2d(order);
            let h = FdataHeader::parse(&bytes).unwrap();
            assert_eq!(h.to_bytes().as_slice(), bytes.as_slice());
        }
    }

    #[test]
    fn byte_order_conversion_keeps_labels_and_values() {
        let be = FdataHeader::parse(&transposed_2d(ByteOrder::Big)).unwrap();
        let le = be.with_byte_order(ByteOrder::Little);
        assert_eq!(
            le.to_bytes().as_slice(),
            transposed_2d(ByteOrder::Little).as_slice()
        );
        assert_eq!(le.axis(PhysicalAxis::X).unwrap().label, "N15");
        let back = FdataHeader::parse(&le.to_bytes_in(ByteOrder::Big)).unwrap();
        assert_eq!(back.to_bytes(), be.to_bytes());
    }

    #[test]
    fn writer_builds_a_parseable_4d_header() {
        let mut h = FdataHeader::new(4).unwrap();
        let sizes = [16, 8, 6, 4];
        for (axis, n) in PhysicalAxis::ALL.into_iter().zip(sizes) {
            h.set_stored_size(axis, n);
        }
        let z = AxisCalibration {
            dim_code: 3,
            size: 3,
            sw_hz: 2400.0,
            orig_hz: 8513.4,
            obs_mhz: 81.08,
            label: "N15".into(),
            complex: true,
            frequency_domain: false,
        };
        h.set_axis(PhysicalAxis::Z, &z).unwrap();
        let back = FdataHeader::parse(&h.to_bytes()).unwrap();
        let got = back.axis(PhysicalAxis::Z).unwrap();
        assert_eq!(got.size, 3);
        assert!(got.complex && !got.frequency_domain);
        assert_eq!(got.label, "N15");
        assert!((got.orig_hz - 8513.4).abs() < 1e-3);
        assert_eq!(back.axis(PhysicalAxis::A).unwrap().size, 4);
        assert_eq!(back.stored_size(PhysicalAxis::Y), 8);
        assert_eq!(back.get(FDFLTFORMAT).to_bits(), FDFLTFORMAT_MAGIC_BITS);
        assert!(h.set_label(PhysicalAxis::X, "TOO-LONG-LABEL").is_err());
        assert!(FdataHeader::new(5).is_err());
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
