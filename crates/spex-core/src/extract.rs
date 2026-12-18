//! Vectors and planes cut out of a dataset as NMRPipe files (`P1-25`).
//!
//! nmrDraw writes such files for three commands:
//!
//! - **Extract 2D** (`H`, `V`, `G`, `U`, `Y`): the plane through the cursor
//!   along two axes, written to `ext.dat` (observed: the X–Z plane of a
//!   `64×32×8` series became a real `64×8` 2D file);
//! - **Auto-Process 1D** (`p`): the 1D slice on screen, written to
//!   `proc1D.dat` and piped through `proc1d.com`;
//! - **Write** (`w`): the slice or plane on screen.
//!
//! The header is the dataset's own (calibration, labels, apodization and
//! FT flags of every dimension are kept), with the dimension order set to
//! the extracted axes first, the counts and sizes of a 1D or 2D file, and
//! `FDMIN`/`FDMAX` of the values written. A vector keeps its imaginary
//! part when its axis is complex (NMRPipe stores a complex 1D as the real
//! points followed by the imaginary ones); a plane holds real values on
//! both axes, as nmrDraw's `ext.dat` does.
//!
//! Pure; builds for `wasm32-unknown-unknown`.

use crate::CoreError;
use crate::fdata::{
    ByteOrder, FDCUBEFLAG, FDDIMCOUNT, FDDIMORDER1, FDF3SIZE, FDF4SIZE, FDFILECOUNT, FDMAX, FDMIN,
    FDPIPEFLAG, FDQUADFLAG, FDSCALEFLAG, FDSIZE, FDSLICECOUNT0, FDSLICECOUNT1, FDSPECNUM,
    FDTRANSPOSED, FdataHeader, dim_indices,
};
use crate::reader::{PlaneRequest, PlaneSource, encode_file, read_plane, read_slice};

/// A 1D or 2D file cut out of a dataset, ready to write.
#[derive(Debug, Clone)]
pub struct Extracted {
    /// Little-endian header of the new file.
    pub header: FdataHeader,
    /// Points along the first axis (complex points for a complex vector).
    pub width: usize,
    /// Rows: 1 for a vector.
    pub height: usize,
    /// Every stored float: a vector's real then imaginary points, or a
    /// plane row-major.
    pub data: Vec<f32>,
}

impl Extracted {
    /// The file: header, then the data, little-endian.
    pub fn to_bytes(&self) -> Result<Vec<u8>, CoreError> {
        encode_file(&self.header, &self.data)
    }

    /// True when the vector kept an imaginary part.
    pub fn is_complex(&self) -> bool {
        self.header.get(FDQUADFLAG) == 0.0
    }
}

/// The vector along physical `axis` through `coords` (point indices; the
/// entry of `axis` is ignored) as a 1D NMRPipe file. Complex axes keep
/// their imaginary part.
pub fn extract_vector<S: PlaneSource + ?Sized>(
    src: &S,
    axis: usize,
    coords: [usize; 4],
) -> Result<Extracted, CoreError> {
    check_coords(src, coords, &[axis])?;
    let slice = read_slice(src, axis, coords, true)?;
    let width = slice.real.len();
    let complex = slice.imag.is_some();
    let mut data = slice.real;
    if let Some(im) = slice.imag {
        data.extend(im);
    }
    let mut h = base_header(src.plane_header(), &[axis])?;
    let code = order_code(src.plane_header(), axis)?;
    let idx = dim_indices(code).expect("order_code validated it");
    h.set(idx.quad_flag, if complex { 0.0 } else { 1.0 });
    h.set(FDQUADFLAG, if complex { 0.0 } else { 1.0 });
    h.set(FDDIMCOUNT, 1.0);
    h.set(FDSIZE, width as f32);
    h.set(FDSPECNUM, 1.0);
    h.set(FDSLICECOUNT0, 1.0);
    set_range(&mut h, &data);
    Ok(Extracted {
        header: h,
        width,
        height: 1,
        data,
    })
}

/// The real plane along physical axes `x_axis` (horizontal) and `y_axis`
/// through `coords` (entries of the two plane axes are ignored), as a 2D
/// NMRPipe file.
pub fn extract_plane<S: PlaneSource + ?Sized>(
    src: &S,
    x_axis: usize,
    y_axis: usize,
    coords: [usize; 4],
) -> Result<Extracted, CoreError> {
    check_coords(src, coords, &[x_axis, y_axis])?;
    let plane = read_plane(
        src,
        &PlaneRequest {
            fixed_indices: coords,
            ..PlaneRequest::new(x_axis, y_axis)
        },
    )?;
    let mut h = base_header(src.plane_header(), &[x_axis, y_axis])?;
    for axis in [x_axis, y_axis] {
        let idx = dim_indices(order_code(src.plane_header(), axis)?).expect("validated");
        h.set(idx.quad_flag, 1.0);
    }
    h.set(FDQUADFLAG, 1.0);
    h.set(FDDIMCOUNT, 2.0);
    h.set(FDSIZE, plane.width as f32);
    h.set(FDSPECNUM, plane.height as f32);
    h.set(FDSLICECOUNT0, plane.height as f32);
    set_range(&mut h, &plane.data);
    Ok(Extracted {
        header: h,
        width: plane.width,
        height: plane.height,
        data: plane.data,
    })
}

/// The dimension code on physical `axis` (`FDDIMORDER`).
fn order_code(h: &FdataHeader, axis: usize) -> Result<u8, CoreError> {
    let code = h.get(FDDIMORDER1 + axis);
    if code.fract() != 0.0 || dim_indices(code as u8).is_none() {
        return Err(CoreError::InvalidHeader(format!(
            "FDDIMORDER{} holds invalid dimension code {code}",
            axis + 1
        )));
    }
    Ok(code as u8)
}

fn check_coords<S: PlaneSource + ?Sized>(
    src: &S,
    coords: [usize; 4],
    free: &[usize],
) -> Result<(), CoreError> {
    let lay = src.layout();
    for &axis in free {
        if axis >= lay.dims {
            return Err(CoreError::OutOfBounds(format!(
                "a {}D dataset has no axis {axis}",
                lay.dims
            )));
        }
    }
    for (axis, &c) in coords.iter().enumerate().take(lay.dims) {
        if !free.contains(&axis) && c >= lay.points(axis) {
            return Err(CoreError::OutOfBounds(format!(
                "point {c} is outside axis {axis} ({} points)",
                lay.points(axis)
            )));
        }
    }
    Ok(())
}

/// The dataset's header with `axes` first in the dimension order and the
/// layout flags of a single 1D/2D file.
fn base_header(src: &FdataHeader, axes: &[usize]) -> Result<FdataHeader, CoreError> {
    let mut h = src.with_byte_order(ByteOrder::Little);
    let codes: Vec<u8> = (0..4)
        .map(|k| order_code(src, k))
        .collect::<Result<_, _>>()?;
    let mut order: Vec<u8> = axes.iter().map(|&a| codes[a]).collect();
    order.extend(
        codes
            .iter()
            .enumerate()
            .filter(|(k, _)| !axes.contains(k))
            .map(|(_, &c)| c),
    );
    for (slot, code) in order.into_iter().enumerate() {
        h.set(FDDIMORDER1 + slot, f32::from(code));
    }
    h.set(FDF3SIZE, 0.0);
    h.set(FDF4SIZE, 0.0);
    h.set(FDFILECOUNT, 1.0);
    h.set(FDTRANSPOSED, 0.0);
    h.set(FDPIPEFLAG, 0.0);
    h.set(FDCUBEFLAG, 0.0);
    h.set(FDSLICECOUNT1, 0.0);
    Ok(h)
}

fn set_range(h: &mut FdataHeader, data: &[f32]) {
    let (lo, hi) = data
        .iter()
        .filter(|v| v.is_finite())
        .fold((f32::INFINITY, f32::NEG_INFINITY), |(lo, hi), &v| {
            (lo.min(v), hi.max(v))
        });
    if lo <= hi {
        h.set(FDMIN, lo);
        h.set(FDMAX, hi);
        h.set(FDSCALEFLAG, 1.0);
    } else {
        h.set(FDSCALEFLAG, 0.0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fdata::PhysicalAxis;
    use crate::reader::MemorySpectrum;
    use crate::reader::SpectrumReader;

    /// A real 3D cube with `value(x, y, z)` at each point; Z holds F3.
    fn cube(n: [usize; 3], value: impl Fn(usize, usize, usize) -> f32) -> MemorySpectrum {
        let mut h = FdataHeader::new(3).unwrap();
        h.set(FDSIZE, n[0] as f32);
        h.set(FDSPECNUM, n[1] as f32);
        h.set(FDF3SIZE, n[2] as f32);
        h.set(FDCUBEFLAG, 1.0);
        h.set(FDFILECOUNT, 1.0);
        let mut data = Vec::new();
        for z in 0..n[2] {
            for y in 0..n[1] {
                for x in 0..n[0] {
                    data.push(value(x, y, z));
                }
            }
        }
        MemorySpectrum::from_bytes(encode_file(&h, &data).unwrap()).unwrap()
    }

    #[test]
    fn plane_through_the_cursor_is_a_real_2d_file() {
        let src = cube([6, 4, 3], |x, y, z| (100 * z + 10 * y + x) as f32);
        // Extract 2D HZ at Y = 2: X across, Z down.
        let ext = extract_plane(&src, 0, 2, [0, 2, 0, 0]).unwrap();
        assert_eq!((ext.width, ext.height), (6, 3));
        let file = MemorySpectrum::from_bytes(ext.to_bytes().unwrap()).unwrap();
        let h = file.header();
        assert_eq!(h.dim_count(), 2);
        assert_eq!(h.dim_code(PhysicalAxis::X).unwrap(), 2);
        assert_eq!(h.dim_code(PhysicalAxis::Y).unwrap(), 3);
        assert_eq!(h.dim_code(PhysicalAxis::Z).unwrap(), 1);
        let plane = file.read_plane_le(&PlaneRequest::new(0, 1)).unwrap();
        assert_eq!(plane.get(4, 1), 124.0);
        assert_eq!(h.data_range(), Some((20.0, 225.0)));
    }

    #[test]
    fn a_complex_row_keeps_its_imaginary_part() {
        // A 2D FID: X complex (4 points), Y complex (2 points = 4 rows).
        let mut h = FdataHeader::new(2).unwrap();
        for code in [1, 2] {
            h.set(dim_indices(code).unwrap().quad_flag, 0.0);
        }
        h.set(FDQUADFLAG, 0.0);
        h.set(FDSIZE, 4.0);
        h.set(FDSPECNUM, 4.0);
        // Row r: real r*10 + x, imaginary -(r*10 + x).
        let mut data = Vec::new();
        for r in 0..4 {
            data.extend((0..4).map(|x| (r * 10 + x) as f32));
            data.extend((0..4).map(|x| -((r * 10 + x) as f32)));
        }
        let src = MemorySpectrum::from_bytes(encode_file(&h, &data).unwrap()).unwrap();
        // Y point 1 is stored row 2 (its real part).
        let ext = extract_vector(&src, 0, [0, 1, 0, 0]).unwrap();
        assert!(ext.is_complex());
        assert_eq!(
            ext.data,
            [20.0, 21.0, 22.0, 23.0, -20.0, -21.0, -22.0, -23.0]
        );
        let file = MemorySpectrum::from_bytes(ext.to_bytes().unwrap()).unwrap();
        let s = file.read_slice_1d(0, [0; 4], true).unwrap();
        assert_eq!(s.real, [20.0, 21.0, 22.0, 23.0]);
        assert_eq!(s.imag.unwrap(), [-20.0, -21.0, -22.0, -23.0]);

        // A column: along Y (code 1) at X = 3, first in the new order.
        let col = extract_vector(&src, 1, [3, 0, 0, 0]).unwrap();
        assert_eq!(col.header.get(FDDIMORDER1), 1.0);
        assert_eq!(col.data, [3.0, 23.0, 13.0, 33.0]);
    }

    #[test]
    fn coordinates_outside_the_data_are_refused() {
        let src = cube([6, 4, 3], |_, _, _| 0.0);
        assert!(extract_plane(&src, 0, 2, [0, 4, 0, 0]).is_err());
        assert!(extract_vector(&src, 3, [0, 0, 0, 0]).is_err());
    }
}
