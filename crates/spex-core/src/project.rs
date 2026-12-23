//! 2D projections of 3D and 4D data (`P1-24`): the files NMRPipe's
//! `proj3D.tcl` and `proj4D.tcl` write (`ftproj/projXY.dat`, ...).
//!
//! Those scripts run under `nmrWish`, which spex never runs, so this module
//! computes the same files. What they hold was read from `proj3D.tcl`'s
//! output on real data (`fixtures/golden/projections/README.md`):
//!
//! - **Skyline** (the default) keeps, for each point of the plane, the value
//!   of largest magnitude along the projected axes, with its sign (NMRPipe's
//!   `addNMR -max`). A tie keeps the first value met.
//! - **Sum** adds the values. With `scale` (the scripts' default) the sum is
//!   divided by the number of points added.
//! - **Abs** takes the absolute value of the finished projection, as the
//!   scripts do (`vAbs` on the result): of a sum, not of the points it adds.
//! - The header is the first plane's, with `FDDIMCOUNT 2`, `FDF3SIZE` and
//!   `FDF4SIZE 0`, `FDFILECOUNT 1`, the plane sizes, and `FDDIMORDER` naming
//!   the projection's axes, then the projected ones in the order the scripts
//!   pass them to `readROI`. Everything else (calibration, `FDMIN`/`FDMAX`)
//!   is kept as it is in the first plane.
//!
//! Axis names are relative to the FID's orientation: on transposed data
//! (`FDTRANSPOSED`), X is the stored Y axis, as in the scripts.
//!
//! Only real points are read; a complex axis contributes its real part.
//! The module is pure, so it also builds for `wasm32-unknown-unknown`.

use serde::{Deserialize, Serialize};

use crate::CoreError;
use crate::fdata::{
    ByteOrder, FDATA_BYTES, FDCUBEFLAG, FDDIMCOUNT, FDDIMORDER1, FDF3SIZE, FDF4SIZE, FDFILECOUNT,
    FDPIPEFLAG, FDQUADFLAG, FDSIZE, FDSLICECOUNT0, FDSLICECOUNT1, FDSPECNUM, FDTRANSPOSED,
    FdataHeader, dim_indices,
};
use crate::reader::{PlaneBuffer, PlaneSource};

/// How points along the projected axes combine.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ProjectionMode {
    /// Largest magnitude, sign kept (`-skyline`, the default).
    #[default]
    Skyline,
    /// Summation (`-sum`).
    Sum,
    /// Signed maximum along the projected axis (`max`).
    Max,
    /// Signed minimum along the projected axis (`min`).
    Min,
}

impl ProjectionMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Skyline => "skyline",
            Self::Sum => "sum",
            Self::Max => "max",
            Self::Min => "min",
        }
    }
}

/// The scripts' options: `-skyline`/`-sum`, `-abs`, `-scale`/`-noscale`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectionOptions {
    pub mode: ProjectionMode,
    /// Absolute values (`-abs`): of a finished sum, not of the points it adds.
    pub abs: bool,
    /// Divide a sum by the number of points added (`-scale`, the default).
    /// Skyline projections ignore it.
    pub scale: bool,
}

impl Default for ProjectionOptions {
    fn default() -> Self {
        Self {
            mode: ProjectionMode::Skyline,
            abs: false,
            scale: true,
        }
    }
}

/// One projection: the pair of axes it keeps.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum ProjectionPair {
    Xy,
    Xz,
    Xa,
    Yz,
    Ya,
    Za,
}

impl ProjectionPair {
    /// The projections of 3D data, in the scripts' order.
    pub const THREE_D: [ProjectionPair; 3] = [Self::Xy, Self::Xz, Self::Yz];
    /// The projections of 4D data, in the scripts' order.
    pub const FOUR_D: [ProjectionPair; 6] =
        [Self::Xy, Self::Xz, Self::Xa, Self::Yz, Self::Ya, Self::Za];

    /// The projections of `dims`-dimensional data (none below 3D).
    pub fn for_dims(dims: usize) -> &'static [ProjectionPair] {
        match dims {
            3 => &Self::THREE_D,
            4 => &Self::FOUR_D,
            _ => &[],
        }
    }

    /// `"XY"`, `"XZ"`, ...
    pub fn name(self) -> &'static str {
        match self {
            Self::Xy => "XY",
            Self::Xz => "XZ",
            Self::Xa => "XA",
            Self::Yz => "YZ",
            Self::Ya => "YA",
            Self::Za => "ZA",
        }
    }

    /// The scripts' `-axis` file name: `projXY.dat`, ...
    pub fn file_name(self) -> String {
        format!("proj{}.dat", self.name())
    }

    /// Axes of the result (0 = X .. 3 = A, in the FID's orientation): the
    /// kept pair, then the projected axes in the order `proj4D.tcl` gives
    /// them to `readROI` (`proj3D.tcl` uses the first three).
    fn axes(self) -> [usize; 4] {
        match self {
            Self::Xy => [0, 1, 2, 3],
            Self::Xz => [0, 2, 1, 3],
            Self::Xa => [0, 3, 2, 1],
            Self::Yz => [1, 2, 0, 3],
            Self::Ya => [1, 3, 0, 2],
            Self::Za => [2, 3, 0, 1],
        }
    }
}

impl std::str::FromStr for ProjectionPair {
    type Err = CoreError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        Self::FOUR_D
            .into_iter()
            .find(|p| p.name().eq_ignore_ascii_case(s))
            .ok_or_else(|| CoreError::Unsupported(format!("no projection {s:?}")))
    }
}

/// A 2D projection, ready to write as an NMRPipe file.
#[derive(Debug, Clone)]
pub struct Projection {
    pub pair: ProjectionPair,
    /// Little-endian 2D header.
    pub header: FdataHeader,
    pub width: usize,
    pub height: usize,
    /// Row-major, `width * height` values.
    pub data: Vec<f32>,
}

impl Projection {
    /// The file: header, then the data, little-endian.
    pub fn to_bytes(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(FDATA_BYTES + self.data.len() * 4);
        out.extend_from_slice(&self.header.to_bytes());
        for v in &self.data {
            out.extend_from_slice(&v.to_le_bytes());
        }
        out
    }
}

/// Every projection of a 3D or 4D dataset (3 or 6), in the scripts' order.
/// Reads each stored plane once.
pub fn project<S: PlaneSource + ?Sized>(
    src: &S,
    opts: &ProjectionOptions,
) -> Result<Vec<Projection>, CoreError> {
    let lay = src.layout();
    let pairs = ProjectionPair::for_dims(lay.dims);
    if pairs.is_empty() {
        return Err(CoreError::Unsupported(format!(
            "projections need 3D or 4D data, this is {}D",
            lay.dims
        )));
    }
    let header = src.plane_header();
    // stored[k]: the stored axis holding axis k of the FID's orientation.
    let stored: [usize; 4] = if header.get(FDTRANSPOSED) != 0.0 {
        [1, 0, 2, 3]
    } else {
        [0, 1, 2, 3]
    };
    let points: [usize; 4] = std::array::from_fn(|k| lay.points(stored[k]));
    if points.contains(&0) {
        return Err(CoreError::InvalidHeader("an axis has no points".into()));
    }

    let init_val = match opts.mode {
        ProjectionMode::Max => f32::NEG_INFINITY,
        ProjectionMode::Min => f32::INFINITY,
        ProjectionMode::Skyline | ProjectionMode::Sum => 0.0f32,
    };
    let mut acc: Vec<Vec<f32>> = pairs
        .iter()
        .map(|p| {
            let [x, y, ..] = p.axes();
            vec![init_val; points[x] * points[y]]
        })
        .collect();
    // For each pair: (row stride owner, column owner) in FID axes.
    let kept: Vec<(usize, usize)> = pairs
        .iter()
        .map(|p| {
            let [x, y, ..] = p.axes();
            (x, y)
        })
        .collect();

    let order: ByteOrder = header.byte_order();
    let x_stored = lay.axes[0].stored();
    let nx = lay.axes[0].points;
    let rows = lay.axes[1].stored();
    let y_complex = lay.axes[1].complex;
    let z_stored = lay.axes[2].stored();
    let (z_complex, a_complex) = (lay.axes[2].complex, lay.axes[3].complex);
    let mode = opts.mode;

    let mut bytes = vec![0u8; lay.plane_bytes()];
    for plane in 0..lay.plane_count() {
        let (zs, a_s) = (plane % z_stored, plane / z_stored);
        if (z_complex && zs % 2 == 1) || (a_complex && a_s % 2 == 1) {
            continue;
        }
        let zp = if z_complex { zs / 2 } else { zs };
        let ap = if a_complex { a_s / 2 } else { a_s };
        src.visit_plane(plane, &mut |data| {
            data.read_at(0, &mut bytes)?;
            for row in 0..rows {
                if y_complex && row % 2 == 1 {
                    continue;
                }
                let yp = if y_complex { row / 2 } else { row };
                let base = row * x_stored * 4;
                for xp in 0..nx {
                    let at = base + xp * 4;
                    let word: [u8; 4] = bytes[at..at + 4].try_into().expect("4 bytes");
                    let mut v = order.read_f32(word);
                    // A sum's absolute value is taken once it is complete.
                    if opts.abs && mode != ProjectionMode::Sum {
                        v = v.abs();
                    }
                    let s = [xp, yp, zp, ap];
                    let fid = [s[stored[0]], s[stored[1]], s[stored[2]], s[stored[3]]];
                    for (out, &(kx, ky)) in acc.iter_mut().zip(&kept) {
                        let cell = &mut out[fid[ky] * points[kx] + fid[kx]];
                        match mode {
                            ProjectionMode::Skyline => {
                                if v.abs() > cell.abs() {
                                    *cell = v;
                                }
                            }
                            ProjectionMode::Sum => *cell += v,
                            ProjectionMode::Max => {
                                if v > *cell {
                                    *cell = v;
                                }
                            }
                            ProjectionMode::Min => {
                                if v < *cell {
                                    *cell = v;
                                }
                            }
                        }
                    }
                }
            }
            Ok(())
        })?;
    }

    let total: usize = points.iter().product();
    pairs
        .iter()
        .zip(acc)
        .map(|(&pair, mut data)| {
            let [x, y, ..] = pair.axes();
            if mode == ProjectionMode::Sum && opts.scale {
                let n = (total / (points[x] * points[y])) as f32;
                for v in &mut data {
                    *v /= n;
                }
            }
            if mode == ProjectionMode::Sum && opts.abs {
                for v in &mut data {
                    *v = v.abs();
                }
            }
            Ok(Projection {
                pair,
                header: projection_header(header, pair, &stored, points[x], points[y])?,
                width: points[x],
                height: points[y],
                data,
            })
        })
        .collect()
}

/// Computes a 1D edge projection of a 2D `plane` (`P2-04`):
/// - `axis == 0`: returns a `plane.width`-length projection along X (collapsing Y).
/// - `axis == 1`: returns a `plane.height`-length projection along Y (collapsing X).
pub fn project_plane_1d(
    plane: &PlaneBuffer,
    axis: usize,
    mode: ProjectionMode,
) -> Result<Vec<f32>, CoreError> {
    if plane.width == 0 || plane.height == 0 {
        return Err(CoreError::InvalidHeader(
            "cannot project an empty plane".into(),
        ));
    }
    let nx = plane.width;
    let ny = plane.height;
    let init = match mode {
        ProjectionMode::Max => f32::NEG_INFINITY,
        ProjectionMode::Min => f32::INFINITY,
        ProjectionMode::Skyline | ProjectionMode::Sum => 0.0f32,
    };
    match axis {
        0 => {
            let mut out = vec![init; nx];
            for y in 0..ny {
                let row = &plane.data[y * nx..(y + 1) * nx];
                for (cell, &v) in out.iter_mut().zip(row) {
                    combine_projection(cell, v, mode);
                }
            }
            Ok(out)
        }
        1 => {
            let mut out = vec![init; ny];
            for (y, cell) in out.iter_mut().enumerate() {
                let row = &plane.data[y * nx..(y + 1) * nx];
                for &v in row {
                    combine_projection(cell, v, mode);
                }
            }
            Ok(out)
        }
        _ => Err(CoreError::OutOfBounds(format!(
            "1D plane projection axis must be 0 (X) or 1 (Y), got {axis}"
        ))),
    }
}

#[inline]
fn combine_projection(cell: &mut f32, v: f32, mode: ProjectionMode) {
    match mode {
        ProjectionMode::Skyline => {
            if v.abs() > cell.abs() {
                *cell = v;
            }
        }
        ProjectionMode::Sum => *cell += v,
        ProjectionMode::Max => {
            if v > *cell {
                *cell = v;
            }
        }
        ProjectionMode::Min => {
            if v < *cell {
                *cell = v;
            }
        }
    }
}

/// Computes a single 2D projection (`pair`) of a 3D or 4D dataset by streaming
/// planes once without loading the full cube (`P2-04`).
pub fn project_pair<S: PlaneSource + ?Sized>(
    src: &S,
    pair: ProjectionPair,
    opts: &ProjectionOptions,
) -> Result<Projection, CoreError> {
    let all = project(src, opts)?;
    all.into_iter().find(|p| p.pair == pair).ok_or_else(|| {
        CoreError::Unsupported(format!(
            "projection {} is not valid for {}D data",
            pair.name(),
            src.layout().dims
        ))
    })
}

/// The first plane's header made into the projection's 2D header.
fn projection_header(
    plane: &FdataHeader,
    pair: ProjectionPair,
    stored: &[usize; 4],
    width: usize,
    height: usize,
) -> Result<FdataHeader, CoreError> {
    let mut h = plane.with_byte_order(ByteOrder::Little);
    let codes: [f32; 4] = std::array::from_fn(|k| plane.get(FDDIMORDER1 + stored[k]));
    for (slot, axis) in pair.axes().into_iter().enumerate() {
        h.set(FDDIMORDER1 + slot, codes[axis]);
    }
    // The projection holds real values on both axes.
    for slot in 0..2 {
        let code = h.get(FDDIMORDER1 + slot) as u8;
        let idx = dim_indices(code).ok_or_else(|| {
            CoreError::InvalidHeader(format!("FDDIMORDER holds invalid dimension code {code}"))
        })?;
        h.set(idx.quad_flag, 1.0);
    }
    h.set(FDQUADFLAG, 1.0);
    h.set(FDDIMCOUNT, 2.0);
    h.set(FDSIZE, width as f32);
    h.set(FDSPECNUM, height as f32);
    h.set(FDF3SIZE, 0.0);
    h.set(FDF4SIZE, 0.0);
    h.set(FDFILECOUNT, 1.0);
    if plane.get(FDTRANSPOSED) != 0.0 {
        // The data is in the FID's orientation now.
        h.set(FDTRANSPOSED, 0.0);
    }
    if plane.is_stream() || plane.is_cube() {
        h.set(FDPIPEFLAG, 0.0);
        h.set(FDCUBEFLAG, 0.0);
        h.set(FDSLICECOUNT0, height as f32);
        h.set(FDSLICECOUNT1, 0.0);
    }
    Ok(h)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::reader::{MemorySpectrum, encode_file};

    /// A real 3D cube (single file) with `value(x, y, z)` at each point.
    fn cube(n: [usize; 3], tp: bool, value: impl Fn(usize, usize, usize) -> f32) -> Vec<u8> {
        let mut h = FdataHeader::new(3).unwrap();
        // Stored X/Y swap on transposed data; `value` takes FID coordinates.
        let (sx, sy) = if tp { (n[1], n[0]) } else { (n[0], n[1]) };
        if tp {
            h.set(FDDIMORDER1, 1.0);
            h.set(FDDIMORDER1 + 1, 2.0);
            h.set(FDTRANSPOSED, 1.0);
        }
        h.set(FDSIZE, sx as f32);
        h.set(FDSPECNUM, sy as f32);
        h.set(FDF3SIZE, n[2] as f32);
        h.set(FDPIPEFLAG, 2.0);
        let mut data = Vec::new();
        for z in 0..n[2] {
            for ys in 0..sy {
                for xs in 0..sx {
                    let (x, y) = if tp { (ys, xs) } else { (xs, ys) };
                    data.push(value(x, y, z));
                }
            }
        }
        encode_file(&h, &data).unwrap()
    }

    fn f(x: usize, y: usize, z: usize) -> f32 {
        // Signs and magnitudes vary along every axis.
        let v = (x * 7 + y * 13 + z * 5) as f32 % 11.0 - 5.0;
        if (x + z).is_multiple_of(3) {
            -2.0 * v
        } else {
            v
        }
    }

    #[test]
    fn skyline_keeps_the_largest_magnitude_with_its_sign() {
        let n = [5, 4, 3];
        let src = MemorySpectrum::from_bytes(cube(n, false, f)).unwrap();
        let p = project(&src, &ProjectionOptions::default()).unwrap();
        assert_eq!(
            p.iter().map(|p| p.pair).collect::<Vec<_>>(),
            ProjectionPair::THREE_D
        );
        let pick = |vals: Vec<f32>| {
            vals.into_iter()
                .fold(0.0f32, |m, v| if v.abs() > m.abs() { v } else { m })
        };
        for y in 0..4 {
            for x in 0..5 {
                assert_eq!(
                    p[0].data[y * 5 + x],
                    pick((0..3).map(|z| f(x, y, z)).collect())
                );
            }
        }
        for z in 0..3 {
            for x in 0..5 {
                assert_eq!(
                    p[1].data[z * 5 + x],
                    pick((0..4).map(|y| f(x, y, z)).collect())
                );
            }
            for y in 0..4 {
                assert_eq!(
                    p[2].data[z * 4 + y],
                    pick((0..5).map(|x| f(x, y, z)).collect())
                );
            }
        }
        assert_eq!((p[2].width, p[2].height), (4, 3));
    }

    #[test]
    fn sum_abs_and_scale() {
        let n = [3, 2, 4];
        let src = MemorySpectrum::from_bytes(cube(n, false, f)).unwrap();
        let opts = |abs, scale| ProjectionOptions {
            mode: ProjectionMode::Sum,
            abs,
            scale,
        };
        let raw = project(&src, &opts(false, false)).unwrap();
        let scaled = project(&src, &opts(false, true)).unwrap();
        let abs = project(&src, &opts(true, true)).unwrap();
        let sky_abs = project(
            &src,
            &ProjectionOptions {
                abs: true,
                ..Default::default()
            },
        )
        .unwrap();
        for y in 0..2 {
            for x in 0..3 {
                let s: f32 = (0..4).map(|z| f(x, y, z)).sum();
                let m = (0..4).map(|z| f(x, y, z).abs()).fold(0.0, f32::max);
                assert_eq!(raw[0].data[y * 3 + x], s);
                assert_eq!(scaled[0].data[y * 3 + x], s / 4.0);
                // The sum's absolute value, not a sum of absolute values.
                assert_eq!(abs[0].data[y * 3 + x], (s / 4.0).abs());
                assert_eq!(sky_abs[0].data[y * 3 + x], m);
            }
        }
        // YZ sums over X (3 points).
        let s: f32 = (0..3).map(|x| f(x, 1, 2)).sum();
        assert_eq!(scaled[2].data[2 * 2 + 1], s / 3.0);
    }

    #[test]
    fn headers_follow_proj3d() {
        let src = MemorySpectrum::from_bytes(cube([5, 4, 3], false, f)).unwrap();
        let p = project(&src, &ProjectionOptions::default()).unwrap();
        let order =
            |h: &FdataHeader| -> Vec<f32> { (0..4).map(|k| h.get(FDDIMORDER1 + k)).collect() };
        assert_eq!(order(&p[0].header), [2.0, 1.0, 3.0, 4.0]);
        assert_eq!(order(&p[1].header), [2.0, 3.0, 1.0, 4.0]);
        assert_eq!(order(&p[2].header), [1.0, 3.0, 2.0, 4.0]);
        for q in &p {
            let h = &q.header;
            assert_eq!(h.dim_count(), 2);
            assert_eq!(h.x_size(), q.width);
            assert_eq!(h.specnum(), q.height);
            assert_eq!(h.get(FDF3SIZE), 0.0);
            assert_eq!(h.get(FDFILECOUNT), 1.0);
            assert_eq!(h.get(FDPIPEFLAG), 0.0);
            // It reads back as the 2D file it is.
            let back = MemorySpectrum::from_bytes(q.to_bytes()).unwrap();
            assert_eq!(back.header().dim_count(), 2);
        }
    }

    #[test]
    fn transposed_data_projects_in_the_fid_orientation() {
        let n = [5, 4, 3];
        let a = project(
            &MemorySpectrum::from_bytes(cube(n, false, f)).unwrap(),
            &ProjectionOptions::default(),
        )
        .unwrap();
        let b = project(
            &MemorySpectrum::from_bytes(cube(n, true, f)).unwrap(),
            &ProjectionOptions::default(),
        )
        .unwrap();
        for (a, b) in a.iter().zip(&b) {
            assert_eq!(a.data, b.data);
            assert_eq!((a.width, a.height), (b.width, b.height));
            assert_eq!(b.header.get(FDTRANSPOSED), 0.0);
            assert_eq!(
                (0..4)
                    .map(|k| a.header.get(FDDIMORDER1 + k))
                    .collect::<Vec<_>>(),
                (0..4)
                    .map(|k| b.header.get(FDDIMORDER1 + k))
                    .collect::<Vec<_>>()
            );
        }
    }

    #[test]
    fn four_d_gives_six_projections() {
        let mut h = FdataHeader::new(4).unwrap();
        h.set(FDSIZE, 3.0);
        h.set(FDSPECNUM, 2.0);
        h.set(FDF3SIZE, 2.0);
        h.set(FDF4SIZE, 2.0);
        h.set(FDPIPEFLAG, 2.0);
        let g = |x: usize, y: usize, z: usize, a: usize| (x + 3 * y + 6 * z + 12 * a) as f32;
        let mut data = Vec::new();
        for a in 0..2 {
            for z in 0..2 {
                for y in 0..2 {
                    for x in 0..3 {
                        data.push(g(x, y, z, a));
                    }
                }
            }
        }
        let src = MemorySpectrum::from_bytes(encode_file(&h, &data).unwrap()).unwrap();
        let p = project(&src, &ProjectionOptions::default()).unwrap();
        let names: Vec<_> = p.iter().map(|p| p.pair.file_name()).collect();
        assert_eq!(
            names,
            [
                "projXY.dat",
                "projXZ.dat",
                "projXA.dat",
                "projYZ.dat",
                "projYA.dat",
                "projZA.dat"
            ]
        );
        // Values grow with every index: the skyline is the last point.
        assert_eq!(p[0].data[3 + 2], g(2, 1, 1, 1));
        assert_eq!(p[5].data[2 + 1], g(2, 1, 1, 1));
        assert_eq!((p[5].width, p[5].height), (2, 2));
        let order: Vec<f32> = (0..4).map(|k| p[2].header.get(FDDIMORDER1 + k)).collect();
        assert_eq!(order, [2.0, 4.0, 3.0, 1.0]);
        assert_eq!(p[2].header.get(FDF4SIZE), 0.0);
    }

    #[test]
    fn two_d_data_has_no_projections() {
        let mut h = FdataHeader::new(2).unwrap();
        h.set(FDSIZE, 2.0);
        h.set(FDSPECNUM, 2.0);
        let src = MemorySpectrum::from_bytes(encode_file(&h, &[1.0; 4]).unwrap()).unwrap();
        assert!(project(&src, &ProjectionOptions::default()).is_err());
        assert_eq!("xz".parse::<ProjectionPair>().unwrap(), ProjectionPair::Xz);
    }

    #[test]
    fn one_d_projections_of_golden_2d_peak_at_generator_positions() {
        let path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../fixtures/golden/2d_real.ft2");
        let spec = crate::storage::Spectrum::open(path).unwrap();
        let plane = spec.read_plane_2d().unwrap();

        let px_max = project_plane_1d(&plane, 0, ProjectionMode::Max).unwrap();
        let py_max = project_plane_1d(&plane, 1, ProjectionMode::Max).unwrap();
        let px_sky = project_plane_1d(&plane, 0, ProjectionMode::Skyline).unwrap();
        let px_min = project_plane_1d(&plane, 0, ProjectionMode::Min).unwrap();

        assert_eq!(px_max.len(), 128);
        assert_eq!(py_max.len(), 64);
        // Strongest positive peak G12 is at (x=32, y=16); negative peak L47 is at (x=96, y=48).
        let argmax = |v: &[f32]| {
            v.iter()
                .enumerate()
                .max_by(|a, b| a.1.total_cmp(b.1))
                .unwrap()
                .0
        };
        let argmin = |v: &[f32]| {
            v.iter()
                .enumerate()
                .min_by(|a, b| a.1.total_cmp(b.1))
                .unwrap()
                .0
        };
        assert_eq!(argmax(&px_max), 32);
        assert_eq!(argmax(&py_max), 16);
        assert_eq!(argmin(&px_min), 96);
        // Skyline keeps negative sign at x=96!
        assert!(px_sky[96] < -70.0, "skyline at x=96: {}", px_sky[96]);
    }

    #[test]
    fn cube3d_max_sum_skyline_match_brute_force_over_read_plane() {
        use crate::reader::{PlaneRequest, QuadComponent, SpectrumReader};
        let path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../fixtures/golden/cube3d/test%03d.ft3");
        let spec = crate::storage::Spectrum::open(path).unwrap();
        let nx = spec.layout().points(0);
        let ny = spec.layout().points(1);
        let nz = spec.layout().points(2);

        let mut brute_max = vec![f32::NEG_INFINITY; nx * ny];
        let mut brute_sum = vec![0.0f32; nx * ny];
        let mut brute_sky = vec![0.0f32; nx * ny];
        for z in 0..nz {
            let p = spec
                .read_plane_le(&PlaneRequest {
                    x_axis: 0,
                    y_axis: 1,
                    fixed_indices: [0, 0, z, 0],
                    component: QuadComponent::Real,
                    region: None,
                })
                .unwrap();
            for i in 0..nx * ny {
                let v = p.data[i];
                if v > brute_max[i] {
                    brute_max[i] = v;
                }
                brute_sum[i] += v;
                if v.abs() > brute_sky[i].abs() {
                    brute_sky[i] = v;
                }
            }
        }

        let got_max = project_pair(
            &spec,
            ProjectionPair::Xy,
            &ProjectionOptions {
                mode: ProjectionMode::Max,
                abs: false,
                scale: false,
            },
        )
        .unwrap();
        let got_sum = project_pair(
            &spec,
            ProjectionPair::Xy,
            &ProjectionOptions {
                mode: ProjectionMode::Sum,
                abs: false,
                scale: false,
            },
        )
        .unwrap();
        let got_sky =
            project_pair(&spec, ProjectionPair::Xy, &ProjectionOptions::default()).unwrap();

        assert_eq!(got_max.data, brute_max);
        assert_eq!(got_sum.data, brute_sum);
        assert_eq!(got_sky.data, brute_sky);
    }
}
