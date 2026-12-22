//! 1D–4D peak picking, parabolic sub-point centering, canonical GDB `.tab`
//! conversion, and chemical-shift header calibration (`P2-01`).
//!
//! Pure Rust (compiles for `wasm32-unknown-unknown` without `native-io`).
//! Coordinates follow `NMRPIPE_FORMAT_SPEC.md` §3 and §5:
//! - `X_AXIS` / `Y_AXIS` / `Z_AXIS` / `A_AXIS` in `.tab` tables are **1-based**
//!   point coordinates (`0-based + 1.0`).
//! - `X_PPM` etc. are evaluated at the 0-based coordinate `axis - 1.0` using
//!   `AxisCalibration::point_to_ppm`.

use std::fmt::Write as _;

use serde::{Deserialize, Serialize};

use crate::CoreError;
use crate::axis::AxisCalibration;
use crate::dsp::noise_mad;
use crate::fdata::{FdataHeader, PhysicalAxis, dim_indices};
use crate::gdb::GdbTable;
use crate::reader::{DataLayout, PlaneRequest, PlaneSource, QuadComponent, read_plane, read_slice};

/// Default threshold as a multiple of `noise_mad` when no explicit `hi` is given.
pub const DEFAULT_PICK_NOISE_MULT: f32 = 5.0;

/// An exclusion box in ppm space. For each specified axis, `[a, b]` excludes
/// any peak whose ppm lies inside `[min(a, b), max(a, b)]`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PpmExclusion {
    pub x: [f64; 2],
    #[serde(default)]
    pub y: Option<[f64; 2]>,
    #[serde(default)]
    pub z: Option<[f64; 2]>,
    #[serde(default)]
    pub a: Option<[f64; 2]>,
}

impl PpmExclusion {
    fn contains(&self, ppm: &[f64; 4], dims: usize) -> bool {
        let inside = |v: f64, b: [f64; 2]| {
            let (lo, hi) = if b[0] <= b[1] {
                (b[0], b[1])
            } else {
                (b[1], b[0])
            };
            v >= lo && v <= hi
        };
        if !inside(ppm[0], self.x) {
            return false;
        }
        if dims >= 2
            && let Some(y) = self.y
            && !inside(ppm[1], y)
        {
            return false;
        }
        if dims >= 3
            && let Some(z) = self.z
            && !inside(ppm[2], z)
        {
            return false;
        }
        if dims >= 4
            && let Some(a) = self.a
            && !inside(ppm[3], a)
        {
            return false;
        }
        true
    }
}

/// Options for [`pick`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PickOptions {
    /// Positive height threshold; defaults to `5 * noise_mad` when `None`.
    pub hi: Option<f32>,
    /// Optional negative height threshold (positive magnitude; peaks with
    /// `v <= -lo.abs()` pass). When `None` and `pick_negative` is true, mirrors `-hi`.
    /// Passing `Some(0.0)` disables negative picking.
    pub lo: Option<f32>,
    /// Whether to pick negative extrema when `lo` is `None`. Defaults to `true`.
    pub pick_negative: bool,
    /// Minimum separation in points between accepted peaks per physical axis
    /// (`[x, y, z, a]`). Peaks are accepted greedily in descending `|height|`.
    pub min_separation: [usize; 4],
    /// Optional half-open point region `[start, end)` per axis.
    pub region: Option<[[usize; 2]; 4]>,
    /// Optional list of `[z, a]` plane indices to scan (3D/4D). `None` scans all.
    pub plane_indices: Option<Vec<[usize; 2]>>,
    /// Rectangular exclusion masks in ppm space.
    pub exclude_ppm: Vec<PpmExclusion>,
    /// Exact 0-based point coordinates `[x, y, z, a]` to exclude.
    pub exclude_points: Vec<[usize; 4]>,
    /// Whether to integrate box volumes over `±2·width`. Defaults to `true`.
    pub compute_volume: bool,
}

impl Default for PickOptions {
    fn default() -> Self {
        Self {
            hi: None,
            lo: None,
            pick_negative: true,
            min_separation: [1, 1, 1, 1],
            region: None,
            plane_indices: None,
            exclude_ppm: Vec::new(),
            exclude_points: Vec::new(),
            compute_volume: true,
        }
    }
}

/// One detected or centered peak.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Peak {
    /// 1-based peak index.
    pub index: usize,
    /// Dimensionality of the spectrum (1..=4).
    pub dims: usize,
    /// 1-based sub-point coordinates `[x, y, z, a]`.
    pub axis: [f64; 4],
    /// Parabolic sub-point offset from the nearest integer point `[dx, dy, dz, da]`.
    pub delta: [f64; 4],
    /// Chemical shift coordinates `[x_ppm, y_ppm, z_ppm, a_ppm]`.
    pub ppm: [f64; 4],
    /// Full-width at half-maximum in points `[xw, yw, zw, aw]`.
    pub width_pts: [f64; 4],
    /// Full-width at half-maximum in Hz `[xw_hz, yw_hz, zw_hz, aw_hz]`.
    pub width_hz: [f64; 4],
    /// Signed peak height at the parabolic center.
    pub height: f64,
    /// Height uncertainty (scaled MAD noise).
    pub dheight: f64,
    /// Integrated box volume (0.0 when not computed).
    pub volume: f64,
    /// Peak type code (`1` = detected/valid peak, following nmrDraw).
    pub peak_type: i64,
    /// Optional assignment label (`None` when unassigned).
    pub ass: Option<String>,
}

/// Calibration table for physical axes 0..dims.
fn axis_cals(header: &FdataHeader, layout: &DataLayout) -> Result<Vec<AxisCalibration>, CoreError> {
    let mut out = Vec::with_capacity(layout.dims);
    for ax in PhysicalAxis::ALL.into_iter().take(layout.dims) {
        let mut cal = header.axis(ax)?;
        cal.size = layout.points(ax.index());
        out.push(cal);
    }
    Ok(out)
}

fn axis_bounds(
    layout: &DataLayout,
    region: Option<[[usize; 2]; 4]>,
) -> Result<[[usize; 2]; 4], CoreError> {
    let mut bounds = [[0usize; 2]; 4];
    for (k, b) in bounds.iter_mut().enumerate() {
        let n = layout.points(k);
        if let Some(reg) = region {
            if k < layout.dims {
                let [lo, hi] = reg[k];
                if lo >= hi || hi > n {
                    return Err(CoreError::OutOfBounds(format!(
                        "peak region {lo}..{hi} out of bounds for axis {k} (0..{n})"
                    )));
                }
                *b = [lo, hi];
            } else {
                *b = [0, 1];
            }
        } else {
            *b = [0, n.max(1)];
        }
    }
    Ok(bounds)
}

/// 3-point parabolic sub-point refinement on `|v|`.
/// Returns `(delta, refined_abs_height)` with `delta` clamped to `[-0.5, 0.5]`.
fn parabolic_fit(ym: f64, y0: f64, yp: f64) -> (f64, f64) {
    let denom = ym - 2.0 * y0 + yp;
    if denom.abs() <= 1e-12 || denom >= 0.0 {
        return (0.0, y0);
    }
    let delta = (0.5 * (ym - yp) / denom).clamp(-0.5, 0.5);
    let refined = y0 - 0.25 * (ym - yp) * delta;
    (delta, refined.max(y0))
}

/// Full-width at half-maximum in points along a 1D profile around `center`.
fn fwhm_1d<F: Fn(usize) -> f32>(n: usize, center: usize, sign: f64, peak_abs: f64, at: F) -> f64 {
    if n < 2 || peak_abs <= 0.0 {
        return 0.0;
    }
    let half = 0.5 * peak_abs;
    // Walk left from center
    let mut left = center as f64;
    let mut prev = sign * at(center) as f64;
    let mut found_left = false;
    for i in (0..center).rev() {
        let cur = sign * at(i) as f64;
        if cur <= half {
            let denom = prev - cur;
            let frac = if denom.abs() > 1e-12 {
                ((prev - half) / denom).clamp(0.0, 1.0)
            } else {
                0.5
            };
            left = (i + 1) as f64 - frac;
            found_left = true;
            break;
        }
        prev = cur;
    }
    if !found_left {
        left = 0.0;
    }

    // Walk right from center
    let mut right = center as f64;
    let mut prev = sign * at(center) as f64;
    let mut found_right = false;
    for i in (center + 1)..n {
        let cur = sign * at(i) as f64;
        if cur <= half {
            let denom = prev - cur;
            let frac = if denom.abs() > 1e-12 {
                ((prev - half) / denom).clamp(0.0, 1.0)
            } else {
                0.5
            };
            right = (i - 1) as f64 + frac;
            found_right = true;
            break;
        }
        prev = cur;
    }
    if !found_right {
        right = (n - 1) as f64;
    }

    (right - left).max(0.0)
}

fn hz_per_point(cal: &AxisCalibration) -> f64 {
    if cal.size == 0 {
        0.0
    } else {
        cal.sw_hz / cal.size as f64
    }
}

fn coord_ppm(cals: &[AxisCalibration], coords_0based: [f64; 4]) -> [f64; 4] {
    let mut ppm = [0.0; 4];
    for (k, cal) in cals.iter().enumerate() {
        if cal.obs_mhz != 0.0 && cal.obs_mhz.is_finite() {
            ppm[k] = cal.point_to_ppm(coords_0based[k]);
        }
    }
    ppm
}

/// Rejects tiny noise ripples sitting on the rising shoulder of a much taller
/// peak: if a point two steps away along an axis is already strictly higher (of
/// the same sign) and the intervening point dips by less than `2 * noise`, the
/// candidate is a skirt ripple rather than a resolved peak.
fn is_shoulder_ripple(v: f32, adj: f32, far: f32, positive: bool, noise: f32) -> bool {
    if noise <= 0.0 || !adj.is_finite() || !far.is_finite() {
        return false;
    }
    let min_dip = 2.0 * noise;
    if positive {
        far > v && (v - adj) < min_dip
    } else {
        far < v && (adj - v) < min_dip
    }
}

/// Checks if a point is strictly an extremum in a 3-neighborhood (deterministic
/// tie-breaking so flat plateaus emit at most one peak).
fn is_local_extremum_val(
    v: f32,
    positive: bool,
    neighbors: impl Iterator<Item = (bool, f32)>,
) -> bool {
    if !v.is_finite() {
        return false;
    }
    for (is_prior, nb) in neighbors {
        if !nb.is_finite() {
            continue;
        }
        if positive {
            if is_prior {
                if v <= nb {
                    return false;
                }
            } else if v < nb {
                return false;
            }
        } else if is_prior {
            if v >= nb {
                return false;
            }
        } else if v > nb {
            return false;
        }
    }
    true
}

/// Detects peaks in a 1D, 2D, 3D, or 4D spectrum (`PlaneSource`).
///
/// 3D and 4D datasets are scanned one stored XY plane at a time so memory stays
/// proportional to a handful of planes rather than the whole cube.
pub fn pick<S: PlaneSource + ?Sized>(src: &S, opts: &PickOptions) -> Result<Vec<Peak>, CoreError> {
    let layout = src.layout();
    let header = src.plane_header();
    let dims = layout.dims;
    let cals = axis_cals(header, layout)?;
    let bounds = axis_bounds(layout, opts.region)?;

    // Estimate noise from the first scanned plane (or 1D vector).
    let first_za = opts
        .plane_indices
        .as_ref()
        .and_then(|v| v.first().copied())
        .unwrap_or([bounds[2][0], bounds[3][0]]);
    let noise = if dims == 1 {
        let sl = read_slice(src, 0, [0, 0, 0, 0], false)?;
        noise_mad(&sl.real)
    } else {
        let p = read_plane(
            src,
            &PlaneRequest {
                x_axis: 0,
                y_axis: 1,
                fixed_indices: [0, 0, first_za[0], first_za[1]],
                component: QuadComponent::Real,
                region: None,
            },
        )?;
        noise_mad(&p.data)
    };

    let hi = opts.hi.unwrap_or(DEFAULT_PICK_NOISE_MULT * noise).abs();
    let lo_opt: Option<f32> = match opts.lo {
        Some(0.0) => None,
        Some(v) => Some(v.abs()),
        None if opts.pick_negative => Some(hi),
        None => None,
    };

    let mut candidates: Vec<Peak> = match dims {
        1 => pick_1d(src, &cals, bounds, hi, lo_opt, noise, opts)?,
        2 => pick_2d(src, &cals, bounds, hi, lo_opt, noise, opts)?,
        3 | 4 => pick_nd(src, &cals, bounds, hi, lo_opt, noise, opts)?,
        _ => {
            return Err(CoreError::Unsupported(format!(
                "peak picking supports 1D–4D spectra, got {dims}D"
            )));
        }
    };

    // Exclusion masks (exact points and ppm rectangles).
    candidates.retain(|p| {
        let pt = [
            (p.axis[0] - 1.0).round().max(0.0) as usize,
            (p.axis[1] - 1.0).round().max(0.0) as usize,
            (p.axis[2] - 1.0).round().max(0.0) as usize,
            (p.axis[3] - 1.0).round().max(0.0) as usize,
        ];
        if opts
            .exclude_points
            .iter()
            .any(|e| (0..dims).all(|k| e[k] == pt[k]))
        {
            return false;
        }
        if opts
            .exclude_ppm
            .iter()
            .any(|box_| box_.contains(&p.ppm, dims))
        {
            return false;
        }
        true
    });

    // Sort by descending |height| for greedy min-separation NMS.
    candidates.sort_by(|a, b| {
        b.height
            .abs()
            .total_cmp(&a.height.abs())
            .then_with(|| a.axis[0].total_cmp(&b.axis[0]))
    });

    let mut accepted: Vec<Peak> = Vec::with_capacity(candidates.len());
    for cand in candidates {
        let too_close = accepted.iter().any(|kept| {
            (0..dims).all(|k| {
                let sep = opts.min_separation[k];
                sep == 0 || (cand.axis[k] - kept.axis[k]).abs() < sep as f64
            })
        });
        if !too_close {
            accepted.push(cand);
        }
    }

    // Deterministic output order: sort by (a, z, y, x) ascending, then assign 1-based INDEX.
    accepted.sort_by(|a, b| {
        a.axis[3]
            .total_cmp(&b.axis[3])
            .then_with(|| a.axis[2].total_cmp(&b.axis[2]))
            .then_with(|| a.axis[1].total_cmp(&b.axis[1]))
            .then_with(|| a.axis[0].total_cmp(&b.axis[0]))
    });
    for (i, p) in accepted.iter_mut().enumerate() {
        p.index = i + 1;
    }

    Ok(accepted)
}

fn pick_1d<S: PlaneSource + ?Sized>(
    src: &S,
    cals: &[AxisCalibration],
    bounds: [[usize; 2]; 4],
    hi: f32,
    lo_opt: Option<f32>,
    noise: f32,
    opts: &PickOptions,
) -> Result<Vec<Peak>, CoreError> {
    let sl = read_slice(src, 0, [0, 0, 0, 0], false)?;
    let data = &sl.real;
    let nx = data.len();
    let [x0, x1] = bounds[0];
    let mut out = Vec::new();
    for x in x0..x1 {
        let v = data[x];
        let pos = v >= hi && hi > 0.0;
        let neg = lo_opt.is_some_and(|lo| v <= -lo && lo > 0.0);
        if !pos && !neg {
            continue;
        }
        let mut nbs = Vec::with_capacity(2);
        if x > 0 {
            nbs.push((true, data[x - 1]));
        }
        if x + 1 < nx {
            nbs.push((false, data[x + 1]));
        }
        if !is_local_extremum_val(v, pos, nbs.into_iter()) {
            continue;
        }
        if (x >= 2 && is_shoulder_ripple(v, data[x - 1], data[x - 2], pos, noise))
            || (x + 2 < nx && is_shoulder_ripple(v, data[x + 1], data[x + 2], pos, noise))
        {
            continue;
        }
        let sign = if pos { 1.0 } else { -1.0 };
        let (dx, h_abs) = if x > 0 && x + 1 < nx {
            parabolic_fit(
                data[x - 1].abs() as f64,
                v.abs() as f64,
                data[x + 1].abs() as f64,
            )
        } else {
            (0.0, v.abs() as f64)
        };
        let xw = fwhm_1d(nx, x, sign, v.abs() as f64, |i| data[i]);
        let volume = if opts.compute_volume {
            let half = ((2.0 * xw).ceil() as usize).clamp(1, 16);
            let a = x.saturating_sub(half);
            let b = (x + half + 1).min(nx);
            data[a..b].iter().map(|&q| q as f64).sum()
        } else {
            0.0
        };
        let c0 = [x as f64 + dx, 0.0, 0.0, 0.0];
        out.push(Peak {
            index: 0,
            dims: 1,
            axis: [c0[0] + 1.0, 1.0, 1.0, 1.0],
            delta: [dx, 0.0, 0.0, 0.0],
            ppm: coord_ppm(cals, c0),
            width_pts: [xw, 0.0, 0.0, 0.0],
            width_hz: [xw * hz_per_point(&cals[0]), 0.0, 0.0, 0.0],
            height: sign * h_abs,
            dheight: noise as f64,
            volume,
            peak_type: 1,
            ass: None,
        });
    }
    Ok(out)
}

fn pick_2d<S: PlaneSource + ?Sized>(
    src: &S,
    cals: &[AxisCalibration],
    bounds: [[usize; 2]; 4],
    hi: f32,
    lo_opt: Option<f32>,
    noise: f32,
    opts: &PickOptions,
) -> Result<Vec<Peak>, CoreError> {
    let plane = read_plane(src, &PlaneRequest::new(0, 1))?;
    let nx = plane.width;
    let ny = plane.height;
    let data = &plane.data;
    let [x0, x1] = bounds[0];
    let [y0, y1] = bounds[1];
    let at = |x: usize, y: usize| data[y * nx + x];

    let mut out = Vec::new();
    for y in y0..y1 {
        for x in x0..x1 {
            let v = at(x, y);
            let pos = v >= hi && hi > 0.0;
            let neg = lo_opt.is_some_and(|lo| v <= -lo && lo > 0.0);
            if !pos && !neg {
                continue;
            }
            let mut ok = true;
            'nb: for dy in -1isize..=1 {
                let ny_i = y as isize + dy;
                if ny_i < 0 || ny_i >= ny as isize {
                    continue;
                }
                for dx in -1isize..=1 {
                    if dx == 0 && dy == 0 {
                        continue;
                    }
                    let nx_i = x as isize + dx;
                    if nx_i < 0 || nx_i >= nx as isize {
                        continue;
                    }
                    let nb = at(nx_i as usize, ny_i as usize);
                    let prior = dy < 0 || (dy == 0 && dx < 0);
                    if !is_local_extremum_val(v, pos, std::iter::once((prior, nb))) {
                        ok = false;
                        break 'nb;
                    }
                }
            }
            if !ok {
                continue;
            }
            if (x >= 2 && is_shoulder_ripple(v, at(x - 1, y), at(x - 2, y), pos, noise))
                || (x + 2 < nx && is_shoulder_ripple(v, at(x + 1, y), at(x + 2, y), pos, noise))
                || (y >= 2 && is_shoulder_ripple(v, at(x, y - 1), at(x, y - 2), pos, noise))
                || (y + 2 < ny && is_shoulder_ripple(v, at(x, y + 1), at(x, y + 2), pos, noise))
            {
                continue;
            }
            out.push(build_2d_peak(
                data,
                nx,
                ny,
                x,
                y,
                pos,
                cals,
                noise,
                opts.compute_volume,
            ));
        }
    }
    Ok(out)
}

#[allow(clippy::too_many_arguments)]
fn build_2d_peak(
    data: &[f32],
    nx: usize,
    ny: usize,
    x: usize,
    y: usize,
    pos: bool,
    cals: &[AxisCalibration],
    noise: f32,
    compute_volume: bool,
) -> Peak {
    let at = |ix: usize, iy: usize| data[iy * nx + ix];
    let v = at(x, y);
    let sign = if pos { 1.0 } else { -1.0 };
    let v_abs = v.abs() as f64;
    let (dx, hx) = if x > 0 && x + 1 < nx {
        parabolic_fit(at(x - 1, y).abs() as f64, v_abs, at(x + 1, y).abs() as f64)
    } else {
        (0.0, v_abs)
    };
    let (dy, hy) = if y > 0 && y + 1 < ny {
        parabolic_fit(at(x, y - 1).abs() as f64, v_abs, at(x, y + 1).abs() as f64)
    } else {
        (0.0, v_abs)
    };
    let h_abs = v_abs + (hx - v_abs) + (hy - v_abs);
    let xw = fwhm_1d(nx, x, sign, v_abs, |i| at(i, y));
    let yw = fwhm_1d(ny, y, sign, v_abs, |j| at(x, j));
    let volume = if compute_volume {
        let rx = ((2.0 * xw).ceil() as usize).clamp(1, 16);
        let ry = ((2.0 * yw).ceil() as usize).clamp(1, 16);
        let mut sum = 0.0f64;
        for iy in y.saturating_sub(ry)..(y + ry + 1).min(ny) {
            let row = iy * nx;
            for ix in x.saturating_sub(rx)..(x + rx + 1).min(nx) {
                sum += data[row + ix] as f64;
            }
        }
        sum
    } else {
        0.0
    };
    let c0 = [x as f64 + dx, y as f64 + dy, 0.0, 0.0];
    Peak {
        index: 0,
        dims: 2,
        axis: [c0[0] + 1.0, c0[1] + 1.0, 1.0, 1.0],
        delta: [dx, dy, 0.0, 0.0],
        ppm: coord_ppm(cals, c0),
        width_pts: [xw, yw, 0.0, 0.0],
        width_hz: [
            xw * hz_per_point(&cals[0]),
            yw * hz_per_point(&cals[1]),
            0.0,
            0.0,
        ],
        height: sign * h_abs,
        dheight: noise as f64,
        volume,
        peak_type: 1,
        ass: None,
    }
}

/// Scans 3D/4D datasets plane-by-plane with a bounded sliding plane cache so
/// 3^n local-extremum checks never load the entire cube into memory.
fn pick_nd<S: PlaneSource + ?Sized>(
    src: &S,
    cals: &[AxisCalibration],
    bounds: [[usize; 2]; 4],
    hi: f32,
    lo_opt: Option<f32>,
    noise: f32,
    opts: &PickOptions,
) -> Result<Vec<Peak>, CoreError> {
    let layout = src.layout();
    let dims = layout.dims;
    let nx = layout.points(0);
    let ny = layout.points(1);
    let nz = layout.points(2);
    let na = if dims >= 4 { layout.points(3) } else { 1 };
    let [x0, x1] = bounds[0];
    let [y0, y1] = bounds[1];

    // One plane file of a set, opened alone, has no other planes to look at.
    let stored = src.stored_planes();
    let is_stored = |z: usize, a: usize| a * nz + z < stored;
    let all_stored = stored >= layout.plane_count();

    // Plane indices to inspect.
    let targets: Vec<[usize; 2]> = if let Some(list) = &opts.plane_indices {
        for &[z, a] in list {
            if z >= nz || a >= na {
                return Err(CoreError::OutOfBounds(format!(
                    "plane index ({z}, {a}) out of bounds (0..{nz}, 0..{na})"
                )));
            }
        }
        list.clone()
    } else {
        let mut v = Vec::new();
        for a in bounds[3][0]..bounds[3][1] {
            for z in bounds[2][0]..bounds[2][1] {
                if is_stored(z, a) {
                    v.push([z, a]);
                }
            }
        }
        v
    };

    // Small LRU cache of XY planes keyed by (z, a); 3D needs 3 planes, 4D up to 9.
    let mut cache: Vec<((usize, usize), Vec<f32>)> = Vec::new();
    let cap = if dims == 4 { 12 } else { 4 };
    let mut load = |z: usize, a: usize| -> Result<Vec<f32>, CoreError> {
        if let Some(pos) = cache.iter().position(|(k, _)| *k == (z, a)) {
            let entry = cache.remove(pos);
            let data = entry.1.clone();
            cache.push(entry);
            return Ok(data);
        }
        let plane = read_plane(
            src,
            &PlaneRequest {
                x_axis: 0,
                y_axis: 1,
                fixed_indices: [0, 0, z, a],
                component: QuadComponent::Real,
                region: None,
            },
        )?;
        let data = plane.data;
        if cache.len() >= cap {
            cache.remove(0);
        }
        cache.push(((z, a), data.clone()));
        Ok(data)
    };

    let mut out = Vec::new();
    for [z, a] in targets {
        let curr = load(z, a)?;
        // Load only the neighboring (z+dz, a+da) planes needed for this target.
        let mut neighbors: Vec<(isize, isize, Vec<f32>)> = Vec::new();
        let da_range = if dims == 4 { -1isize..=1 } else { 0..=0 };
        for da in da_range {
            let na_i = a as isize + da;
            if na_i < 0 || na_i >= na as isize {
                continue;
            }
            for dz in -1isize..=1 {
                let nz_i = z as isize + dz;
                if nz_i < 0 || nz_i >= nz as isize {
                    continue;
                }
                if (dz == 0 && da == 0) || !is_stored(nz_i as usize, na_i as usize) {
                    continue;
                }
                neighbors.push((dz, da, load(nz_i as usize, na_i as usize)?));
            }
        }

        let at = |buf: &[f32], x: usize, y: usize| buf[y * nx + x];
        for y in y0..y1 {
            for x in x0..x1 {
                let v = at(&curr, x, y);
                let pos = v >= hi && hi > 0.0;
                let neg = lo_opt.is_some_and(|lo| v <= -lo && lo > 0.0);
                if !pos && !neg {
                    continue;
                }
                let mut ok = true;
                // Same-plane 8-neighborhood
                'plane_nb: for dy in -1isize..=1 {
                    let ny_i = y as isize + dy;
                    if ny_i < 0 || ny_i >= ny as isize {
                        continue;
                    }
                    for dx in -1isize..=1 {
                        if dx == 0 && dy == 0 {
                            continue;
                        }
                        let nx_i = x as isize + dx;
                        if nx_i < 0 || nx_i >= nx as isize {
                            continue;
                        }
                        let prior = dy < 0 || (dy == 0 && dx < 0);
                        if !is_local_extremum_val(
                            v,
                            pos,
                            std::iter::once((prior, at(&curr, nx_i as usize, ny_i as usize))),
                        ) {
                            ok = false;
                            break 'plane_nb;
                        }
                    }
                }
                if !ok {
                    continue;
                }
                if (x >= 2
                    && is_shoulder_ripple(v, at(&curr, x - 1, y), at(&curr, x - 2, y), pos, noise))
                    || (x + 2 < nx
                        && is_shoulder_ripple(
                            v,
                            at(&curr, x + 1, y),
                            at(&curr, x + 2, y),
                            pos,
                            noise,
                        ))
                    || (y >= 2
                        && is_shoulder_ripple(
                            v,
                            at(&curr, x, y - 1),
                            at(&curr, x, y - 2),
                            pos,
                            noise,
                        ))
                    || (y + 2 < ny
                        && is_shoulder_ripple(
                            v,
                            at(&curr, x, y + 1),
                            at(&curr, x, y + 2),
                            pos,
                            noise,
                        ))
                {
                    continue;
                }
                // Cross-plane 3^n neighborhood
                'cross_nb: for (dz, da, buf) in &neighbors {
                    let prior = *da < 0 || (*da == 0 && *dz < 0);
                    for dy in -1isize..=1 {
                        let ny_i = y as isize + dy;
                        if ny_i < 0 || ny_i >= ny as isize {
                            continue;
                        }
                        for dx in -1isize..=1 {
                            let nx_i = x as isize + dx;
                            if nx_i < 0 || nx_i >= nx as isize {
                                continue;
                            }
                            if !is_local_extremum_val(
                                v,
                                pos,
                                std::iter::once((prior, at(buf, nx_i as usize, ny_i as usize))),
                            ) {
                                ok = false;
                                break 'cross_nb;
                            }
                        }
                    }
                }
                if !ok {
                    continue;
                }

                // Parabolic centering along X, Y, Z (and A for 4D).
                let sign = if pos { 1.0 } else { -1.0 };
                let v_abs = v.abs() as f64;
                let (dx, hx) = if x > 0 && x + 1 < nx {
                    parabolic_fit(
                        at(&curr, x - 1, y).abs() as f64,
                        v_abs,
                        at(&curr, x + 1, y).abs() as f64,
                    )
                } else {
                    (0.0, v_abs)
                };
                let (dy, hy) = if y > 0 && y + 1 < ny {
                    parabolic_fit(
                        at(&curr, x, y - 1).abs() as f64,
                        v_abs,
                        at(&curr, x, y + 1).abs() as f64,
                    )
                } else {
                    (0.0, v_abs)
                };
                let (dz, hz) = if z > 0 && z + 1 < nz {
                    let zm = neighbors
                        .iter()
                        .find(|(dz, da, _)| *dz == -1 && *da == 0)
                        .map(|(_, _, b)| at(b, x, y).abs() as f64);
                    let zp = neighbors
                        .iter()
                        .find(|(dz, da, _)| *dz == 1 && *da == 0)
                        .map(|(_, _, b)| at(b, x, y).abs() as f64);
                    match (zm, zp) {
                        (Some(m), Some(p)) => parabolic_fit(m, v_abs, p),
                        _ => (0.0, v_abs),
                    }
                } else {
                    (0.0, v_abs)
                };
                let (da, ha) = if dims == 4 && a > 0 && a + 1 < na {
                    let am = neighbors
                        .iter()
                        .find(|(dz, da, _)| *dz == 0 && *da == -1)
                        .map(|(_, _, b)| at(b, x, y).abs() as f64);
                    let ap = neighbors
                        .iter()
                        .find(|(dz, da, _)| *dz == 0 && *da == 1)
                        .map(|(_, _, b)| at(b, x, y).abs() as f64);
                    match (am, ap) {
                        (Some(m), Some(p)) => parabolic_fit(m, v_abs, p),
                        _ => (0.0, v_abs),
                    }
                } else {
                    (0.0, v_abs)
                };

                let h_abs = v_abs + (hx - v_abs) + (hy - v_abs) + (hz - v_abs) + (ha - v_abs);
                let xw = fwhm_1d(nx, x, sign, v_abs, |i| at(&curr, i, y));
                let yw = fwhm_1d(ny, y, sign, v_abs, |j| at(&curr, x, j));
                // Widths across planes need every plane; 0 means not measured.
                let zw = if all_stored {
                    let z_slice = read_slice(src, 2, [x, y, z, a], false)?.real;
                    fwhm_1d(nz, z, sign, v_abs, |k| z_slice[k])
                } else {
                    0.0
                };
                let aw = if dims == 4 && all_stored {
                    let a_slice = read_slice(src, 3, [x, y, z, a], false)?.real;
                    fwhm_1d(na, a, sign, v_abs, |k| a_slice[k])
                } else {
                    0.0
                };

                let volume = if opts.compute_volume {
                    // Sum in-plane box ±2·width around peak (fast, bounded).
                    let rx = ((2.0 * xw).ceil() as usize).clamp(1, 16);
                    let ry = ((2.0 * yw).ceil() as usize).clamp(1, 16);
                    let mut sum = 0.0f64;
                    for iy in y.saturating_sub(ry)..(y + ry + 1).min(ny) {
                        for ix in x.saturating_sub(rx)..(x + rx + 1).min(nx) {
                            sum += at(&curr, ix, iy) as f64;
                        }
                    }
                    sum
                } else {
                    0.0
                };

                let c0 = [
                    x as f64 + dx,
                    y as f64 + dy,
                    z as f64 + dz,
                    if dims == 4 { a as f64 + da } else { 0.0 },
                ];
                let mut width_hz = [0.0; 4];
                width_hz[0] = xw * hz_per_point(&cals[0]);
                width_hz[1] = yw * hz_per_point(&cals[1]);
                width_hz[2] = zw * hz_per_point(&cals[2]);
                if dims == 4 {
                    width_hz[3] = aw * hz_per_point(&cals[3]);
                }

                out.push(Peak {
                    index: 0,
                    dims,
                    axis: [
                        c0[0] + 1.0,
                        c0[1] + 1.0,
                        c0[2] + 1.0,
                        if dims == 4 { c0[3] + 1.0 } else { 1.0 },
                    ],
                    delta: [dx, dy, dz, da],
                    ppm: coord_ppm(cals, c0),
                    width_pts: [xw, yw, zw, aw],
                    width_hz,
                    height: sign * h_abs,
                    dheight: noise as f64,
                    volume,
                    peak_type: 1,
                    ass: None,
                });
            }
        }
    }
    Ok(out)
}

/// Centers an interactive peak click or drag release around 0-based `coords`
/// by finding the strongest magnitude point within `±search_radius` on X/Y
/// (and refining with the same 3-point parabolic fit).
pub fn center_peak<S: PlaneSource + ?Sized>(
    src: &S,
    coords_0based: [f64; 4],
    search_radius: usize,
) -> Result<Peak, CoreError> {
    let layout = src.layout();
    let header = src.plane_header();
    let dims = layout.dims;
    let cals = axis_cals(header, layout)?;
    let clamp = |k: usize| {
        let n = layout.points(k).max(1);
        coords_0based[k].round().clamp(0.0, (n - 1) as f64) as usize
    };
    let cx = clamp(0);
    let cy = if dims >= 2 { clamp(1) } else { 0 };
    let cz = if dims >= 3 { clamp(2) } else { 0 };
    let ca = if dims >= 4 { clamp(3) } else { 0 };

    if dims == 1 {
        let sl = read_slice(src, 0, [0, 0, 0, 0], false)?;
        let data = &sl.real;
        let nx = data.len();
        let noise = noise_mad(data);
        let mut best = cx;
        for i in cx.saturating_sub(search_radius)..(cx + search_radius + 1).min(nx) {
            if data[i].abs() > data[best].abs() {
                best = i;
            }
        }
        let v = data[best];
        let sign = if v >= 0.0 { 1.0 } else { -1.0 };
        let (dx, h_abs) = if best > 0 && best + 1 < nx {
            parabolic_fit(
                data[best - 1].abs() as f64,
                v.abs() as f64,
                data[best + 1].abs() as f64,
            )
        } else {
            (0.0, v.abs() as f64)
        };
        let xw = fwhm_1d(nx, best, sign, v.abs() as f64, |i| data[i]);
        let c0 = [best as f64 + dx, 0.0, 0.0, 0.0];
        return Ok(Peak {
            index: 1,
            dims: 1,
            axis: [c0[0] + 1.0, 1.0, 1.0, 1.0],
            delta: [dx, 0.0, 0.0, 0.0],
            ppm: coord_ppm(&cals, c0),
            width_pts: [xw, 0.0, 0.0, 0.0],
            width_hz: [xw * hz_per_point(&cals[0]), 0.0, 0.0, 0.0],
            height: sign * h_abs,
            dheight: noise as f64,
            volume: 0.0,
            peak_type: 1,
            ass: None,
        });
    }

    let plane = read_plane(
        src,
        &PlaneRequest {
            x_axis: 0,
            y_axis: 1,
            fixed_indices: [0, 0, cz, ca],
            component: QuadComponent::Real,
            region: None,
        },
    )?;
    let nx = plane.width;
    let ny = plane.height;
    let noise = noise_mad(&plane.data);
    let at = |ix: usize, iy: usize| plane.data[iy * nx + ix];
    let mut bx = cx;
    let mut by = cy;
    let mut best_abs = at(cx, cy).abs();
    for iy in cy.saturating_sub(search_radius)..(cy + search_radius + 1).min(ny) {
        for ix in cx.saturating_sub(search_radius)..(cx + search_radius + 1).min(nx) {
            let a = at(ix, iy).abs();
            if a > best_abs {
                best_abs = a;
                bx = ix;
                by = iy;
            }
        }
    }
    let pos = at(bx, by) >= 0.0;
    let mut p = build_2d_peak(&plane.data, nx, ny, bx, by, pos, &cals, noise, true);
    p.index = 1;
    p.dims = dims;
    if dims >= 3 {
        p.axis[2] = cz as f64 + 1.0;
        p.ppm[2] = cals[2].point_to_ppm(cz as f64);
    }
    if dims >= 4 {
        p.axis[3] = ca as f64 + 1.0;
        p.ppm[3] = cals[3].point_to_ppm(ca as f64);
    }
    Ok(p)
}

/// Converts a slice of [`Peak`]s into a canonical NMRPipe GDB `.tab` table
/// (`NMRPIPE_FORMAT_SPEC.md` §5, `P2_PEAKS_OVERLAYS_STRIPS.md` §2).
pub fn peaks_to_gdb(
    peaks: &[Peak],
    header: &FdataHeader,
    layout: &DataLayout,
) -> Result<GdbTable, CoreError> {
    let dims = layout.dims;
    let cals = axis_cals(header, layout)?;
    let mut text = String::new();
    writeln!(text, "REMARK Peak list generated by spex").unwrap();
    let names = ["X_AXIS", "Y_AXIS", "Z_AXIS", "A_AXIS"];
    for (k, cal) in cals.iter().enumerate() {
        let hi_ppm = if cal.obs_mhz != 0.0 {
            cal.point_to_ppm(0.0)
        } else {
            0.0
        };
        let lo_ppm = if cal.obs_mhz != 0.0 && cal.size > 0 {
            cal.point_to_ppm((cal.size - 1) as f64)
        } else {
            0.0
        };
        let label = if cal.label.is_empty() {
            names[k]
        } else {
            cal.label.as_str()
        };
        writeln!(
            text,
            "DATA {} {} 1 {} {:.3}ppm {:.3}ppm",
            names[k], label, cal.size, hi_ppm, lo_ppm
        )
        .unwrap();
    }
    writeln!(text).unwrap();

    // Canonical column set (`P2_PEAKS_OVERLAYS_STRIPS.md` §2):
    // INDEX X_AXIS [Y_AXIS Z_AXIS A_AXIS] DX [DY DZ DA] X_PPM [Y_PPM Z_PPM A_PPM]
    // XW [YW ZW AW] XW_HZ [YW_HZ ZW_HZ AW_HZ] HEIGHT DHEIGHT VOL TYPE ASS
    let (vars, fmt) = match dims {
        1 => (
            "INDEX X_AXIS DX X_PPM XW XW_HZ HEIGHT DHEIGHT VOL TYPE ASS",
            "%5d %8.3f %6.3f %8.3f %7.3f %8.3f %+e %+e %+e %2d %s",
        ),
        2 => (
            "INDEX X_AXIS Y_AXIS DX DY X_PPM Y_PPM XW YW XW_HZ YW_HZ HEIGHT DHEIGHT VOL TYPE ASS",
            "%5d %8.3f %8.3f %6.3f %6.3f %8.3f %8.3f %7.3f %7.3f %8.3f %8.3f %+e %+e %+e %2d %s",
        ),
        3 => (
            "INDEX X_AXIS Y_AXIS Z_AXIS DX DY DZ X_PPM Y_PPM Z_PPM XW YW ZW XW_HZ YW_HZ ZW_HZ HEIGHT DHEIGHT VOL TYPE ASS",
            "%5d %8.3f %8.3f %8.3f %6.3f %6.3f %6.3f %8.3f %8.3f %8.3f %7.3f %7.3f %7.3f %8.3f %8.3f %8.3f %+e %+e %+e %2d %s",
        ),
        4 => (
            "INDEX X_AXIS Y_AXIS Z_AXIS A_AXIS DX DY DZ DA X_PPM Y_PPM Z_PPM A_PPM XW YW ZW AW XW_HZ YW_HZ ZW_HZ AW_HZ HEIGHT DHEIGHT VOL TYPE ASS",
            "%5d %8.3f %8.3f %8.3f %8.3f %6.3f %6.3f %6.3f %6.3f %8.3f %8.3f %8.3f %8.3f %7.3f %7.3f %7.3f %7.3f %8.3f %8.3f %8.3f %8.3f %+e %+e %+e %2d %s",
        ),
        _ => {
            return Err(CoreError::Unsupported(format!(
                "unsupported peak table dimensionality {dims}"
            )));
        }
    };
    writeln!(text, "VARS   {vars}").unwrap();
    writeln!(text, "FORMAT {fmt}").unwrap();
    writeln!(text).unwrap();

    for (i, p) in peaks.iter().enumerate() {
        let idx = if p.index > 0 { p.index } else { i + 1 };
        let ass = p.ass.as_deref().unwrap_or("None");
        write!(text, "{idx:5}").unwrap();
        for v in p.axis.iter().take(dims) {
            write!(text, " {v:8.3}").unwrap();
        }
        for v in p.delta.iter().take(dims) {
            write!(text, " {v:6.3}").unwrap();
        }
        for v in p.ppm.iter().take(dims) {
            write!(text, " {v:8.3}").unwrap();
        }
        for v in p.width_pts.iter().take(dims) {
            write!(text, " {v:7.3}").unwrap();
        }
        for v in p.width_hz.iter().take(dims) {
            write!(text, " {v:8.3}").unwrap();
        }
        writeln!(
            text,
            " {:+e} {:+e} {:+e} {:2} {}",
            p.height, p.dheight, p.volume, p.peak_type, ass
        )
        .unwrap();
    }

    GdbTable::parse(&text)
}

/// Applies chemical-shift offsets (`delta_ppm = ppm_true - ppm_current`) to
/// `NDORIG` in `header`, leaving every other float bit-identical.
///
/// Returns the updated header and the equivalent NMRPipe `sethdr` command text
/// for the user's records (`P2-01` deliverable 5, decision D2-2).
pub fn calibrate_header(
    header: &FdataHeader,
    path_display: &str,
    shifts_ppm: &[(PhysicalAxis, f64)],
) -> Result<(FdataHeader, String), CoreError> {
    if shifts_ppm.is_empty() {
        return Err(CoreError::InvalidHeader(
            "at least one axis shift is required".into(),
        ));
    }
    let mut updated = header.clone();
    let axis_flags = ["x", "y", "z", "a"];
    let mut flags = Vec::new();
    for &(axis, delta_ppm) in shifts_ppm {
        if !delta_ppm.is_finite() {
            return Err(CoreError::InvalidHeader(format!(
                "non-finite shift for axis {axis:?}"
            )));
        }
        let code = updated.dim_code(axis)?;
        let idx = dim_indices(code)
            .ok_or_else(|| CoreError::InvalidHeader(format!("invalid dimension code {code}")))?;
        let obs = updated.get(idx.obs) as f64;
        if obs == 0.0 || !obs.is_finite() {
            return Err(CoreError::InvalidHeader(format!(
                "axis {axis:?} has no valid observe frequency (OBS = {obs})"
            )));
        }
        let old_orig = updated.get(idx.orig) as f64;
        let new_orig = (old_orig + delta_ppm * obs) as f32;
        updated.set(idx.orig, new_orig);
        flags.push(format!("-{}ORIG {:.4}", axis_flags[axis.index()], new_orig));
    }
    let cmd = format!("sethdr {path_display} {}", flags.join(" "));
    Ok((updated, cmd))
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;
    use crate::fdata::{FDATA_BYTES, FDATA_FLOATS};
    use crate::storage::Spectrum;

    fn golden(rel: &str) -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../fixtures/golden")
            .join(rel)
    }

    #[test]
    fn picks_exact_three_golden_2d_peaks_and_matches_peaks_tab() {
        let spec = Spectrum::open(golden("2d_real.ft2")).unwrap();
        let plane = read_plane(&spec, &PlaneRequest::new(0, 1)).unwrap();
        let noise = noise_mad(&plane.data);
        let peaks = pick(
            &spec,
            &PickOptions {
                hi: Some(10.0 * noise),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(peaks.len(), 3, "peaks: {peaks:?}");

        let expected =
            GdbTable::parse(&std::fs::read_to_string(golden("peaks.tab")).unwrap()).unwrap();
        let table = peaks_to_gdb(&peaks, spec.header(), spec.layout()).unwrap();
        assert_eq!(table.rows().len(), 3);

        // Compare against golden peaks.tab (same order: (33,17), (65,33), (97,49)).
        let col = |t: &GdbTable, name: &str| t.column(name).unwrap();
        for i in 0..3 {
            let ex_x = expected.rows()[i][col(&expected, "X_AXIS")]
                .as_f64()
                .unwrap();
            let ex_y = expected.rows()[i][col(&expected, "Y_AXIS")]
                .as_f64()
                .unwrap();
            let ex_xppm = expected.rows()[i][col(&expected, "X_PPM")]
                .as_f64()
                .unwrap();
            let ex_yppm = expected.rows()[i][col(&expected, "Y_PPM")]
                .as_f64()
                .unwrap();
            let ex_h = expected.rows()[i][col(&expected, "HEIGHT")]
                .as_f64()
                .unwrap();

            let got_x = table.rows()[i][col(&table, "X_AXIS")].as_f64().unwrap();
            let got_y = table.rows()[i][col(&table, "Y_AXIS")].as_f64().unwrap();
            let got_xppm = table.rows()[i][col(&table, "X_PPM")].as_f64().unwrap();
            let got_yppm = table.rows()[i][col(&table, "Y_PPM")].as_f64().unwrap();
            let got_h = table.rows()[i][col(&table, "HEIGHT")].as_f64().unwrap();

            assert!((got_x - ex_x).abs() <= 0.05, "row {i} X: {got_x} vs {ex_x}");
            assert!((got_y - ex_y).abs() <= 0.05, "row {i} Y: {got_y} vs {ex_y}");
            assert!(
                (got_xppm - ex_xppm).abs() <= 0.005,
                "row {i} X_PPM: {got_xppm} vs {ex_xppm}"
            );
            assert!(
                (got_yppm - ex_yppm).abs() <= 0.05,
                "row {i} Y_PPM: {got_yppm} vs {ex_yppm}"
            );
            assert_eq!(got_h.signum(), ex_h.signum(), "row {i} sign mismatch");
        }
    }

    #[test]
    fn picks_two_known_peaks_in_golden_cube3d() {
        let spec = Spectrum::open(golden("cube3d/test%03d.ft3")).unwrap();
        let peaks = pick(
            &spec,
            &PickOptions {
                hi: Some(25.0),
                min_separation: [2, 2, 1, 1],
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(peaks.len(), 2, "3D peaks: {peaks:?}");
        // Golden cube3d generator places two peaks at distinct Z planes (0-based 2 and 5 -> 1-based 3 and 6).
        let zs: Vec<usize> = peaks.iter().map(|p| p.axis[2].round() as usize).collect();
        assert_ne!(
            zs[0], zs[1],
            "3D peaks should sit on distinct Z planes: {peaks:?}"
        );
        let gdb = peaks_to_gdb(&peaks, spec.header(), spec.layout()).unwrap();
        assert!(gdb.column("Z_AXIS").is_some());
        assert!(gdb.column("Z_PPM").is_some());
    }

    /// One plane file of a series keeps its 3D header (so does any 2D result
    /// computed from it); picking it must not look for the other planes.
    #[test]
    fn picks_one_plane_file_of_a_set_opened_alone() {
        let spec = Spectrum::open(golden("cube3d/test003.ft3")).unwrap();
        assert!(spec.is_one_plane_of_set());
        let opts = PickOptions {
            hi: Some(25.0),
            ..Default::default()
        };
        let peaks = pick(&spec, &opts).unwrap();
        assert!(!peaks.is_empty());
        let absent = PickOptions {
            plane_indices: Some(vec![[1, 0]]),
            ..opts
        };
        assert!(pick(&spec, &absent).is_err());
    }

    #[test]
    fn picks_1d_spectrum_and_respects_exclusions() {
        let spec = Spectrum::open(golden("1d_real.ft1")).unwrap();
        let all = pick(&spec, &PickOptions::default()).unwrap();
        assert!(!all.is_empty());
        let first_ppm = all[0].ppm[0];
        let filtered = pick(
            &spec,
            &PickOptions {
                exclude_ppm: vec![PpmExclusion {
                    x: [first_ppm - 0.05, first_ppm + 0.05],
                    y: None,
                    z: None,
                    a: None,
                }],
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(filtered.len(), all.len() - 1);
    }

    #[test]
    fn calibrate_header_shifts_only_orig_bit_identically() {
        let spec = Spectrum::open(golden("2d_real.ft2")).unwrap();
        let orig_hdr = spec.header();
        let old_x = orig_hdr.axis(PhysicalAxis::X).unwrap();
        let (new_hdr, cmd) =
            calibrate_header(orig_hdr, "2d_real.ft2", &[(PhysicalAxis::X, 0.100)]).unwrap();
        let new_x = new_hdr.axis(PhysicalAxis::X).unwrap();
        let expected_orig = (old_x.orig_hz + 0.100 * old_x.obs_mhz) as f32;
        assert_eq!(new_x.orig_hz as f32, expected_orig);
        assert!(cmd.contains("sethdr 2d_real.ft2 -xORIG"));

        // Every other float in the 512-float header must be bit-identical.
        let orig_bytes = orig_hdr.to_bytes();
        let new_bytes = new_hdr.to_bytes();
        assert_eq!(orig_bytes.len(), FDATA_BYTES);
        let x_orig_idx = dim_indices(orig_hdr.dim_code(PhysicalAxis::X).unwrap())
            .unwrap()
            .orig;
        for i in 0..FDATA_FLOATS {
            let a = &orig_bytes[i * 4..i * 4 + 4];
            let b = &new_bytes[i * 4..i * 4 + 4];
            if i == x_orig_idx {
                assert_ne!(a, b);
            } else {
                assert_eq!(a, b, "header float {i} changed unexpectedly");
            }
        }
    }

    #[test]
    fn center_peak_refines_near_golden_peak() {
        let spec = Spectrum::open(golden("2d_real.ft2")).unwrap();
        // Peak 1 sits at 0-based (32, 16). Click 1 point away -> snaps to (32, 16).
        let p = center_peak(&spec, [33.0, 15.0, 0.0, 0.0], 2).unwrap();
        assert!(
            (p.axis[0] - 33.0).abs() <= 0.05,
            "centered X: {}",
            p.axis[0]
        );
        assert!(
            (p.axis[1] - 17.0).abs() <= 0.05,
            "centered Y: {}",
            p.axis[1]
        );
    }
}
