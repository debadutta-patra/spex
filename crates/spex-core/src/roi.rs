//! Image stack ROI masks (box & concave polygon), intensity statistics,
//! histograms, native Jacobi-SVD PCA (`pcaNMR`-compatible layout), and
//! Euclidean pixel classification (`imClassify`)
//! (`docs/specs/P3_FITTING_VIEWERS.md` §`P3-04`).
//!
//! Pure Rust (WASM-compatible, zero filesystem I/O).

use serde::{Deserialize, Serialize};

use crate::CoreError;
use crate::gdb::GdbTable;

/// 2D Region of Interest in axis units (ppm or pixel coordinates).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum RoiShape {
    Box { x0: f64, y0: f64, x1: f64, y1: f64 },
    Polygon { vertices: Vec<[f64; 2]> },
}

/// Summary statistics for one ROI on one frame of an image stack.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoiFrameStats {
    pub frame: usize,
    pub pixel_count: usize,
    pub mean: f64,
    pub std_dev: f64,
    pub min: f64,
    pub max: f64,
    pub sum: f64,
}

/// Intensity histogram over an ROI or full frame.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistogramResult {
    pub edges: Vec<f32>,
    pub counts: Vec<u32>,
    pub min: f64,
    pub max: f64,
    pub mean: f64,
    pub std_dev: f64,
}

/// Principal Component Analysis result matching `pcaNMR`'s convention:
/// `N_pixels = nx * ny` objects × `n_frames` variables, `X ≈ T P^T`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StackPcaResult {
    pub n_components: usize,
    pub n_frames: usize,
    pub nx: usize,
    pub ny: usize,
    pub eigenvalues: Vec<f64>,
    pub explained_variance: Vec<f64>,
    /// Row-major `(n_components × n_frames)` unit-norm per-frame loading vectors `P`.
    pub loadings: Vec<f32>,
    /// Row-major `(n_components × ny × nx)` spatial score images `T = X P`.
    pub scores: Vec<f32>,
}

/// One row of `pcaNMR` stdout summary table (`VARS COMP ITER VAR MAX CHI2 PCHI EXPL SIG`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PcaNmrSummaryRow {
    pub comp: i64,
    pub variance: f64,
    pub explained: f64,
    pub sig: f64,
}

fn point_on_segment(px: f64, py: f64, ax: f64, ay: f64, bx: f64, by: f64, eps: f64) -> bool {
    let min_x = ax.min(bx) - eps;
    let max_x = ax.max(bx) + eps;
    let min_y = ay.min(by) - eps;
    let max_y = ay.max(by) + eps;
    if px < min_x || px > max_x || py < min_y || py > max_y {
        return false;
    }
    let dx = bx - ax;
    let dy = by - ay;
    let len = dx.hypot(dy);
    if len <= eps {
        return (px - ax).hypot(py - ay) <= eps;
    }
    let cross = ((px - ax) * dy - (py - ay) * dx).abs();
    cross / len <= eps
}

fn point_in_polygon(px: f64, py: f64, verts: &[[f64; 2]]) -> bool {
    let n = verts.len();
    if n < 3 {
        return false;
    }
    let eps = 1e-9;
    let mut inside = false;
    let mut j = n - 1;
    for i in 0..n {
        let [xi, yi] = verts[i];
        let [xj, yj] = verts[j];
        if point_on_segment(px, py, xi, yi, xj, yj, eps) {
            return true;
        }
        let intersects = ((yi > py) != (yj > py)) && (px < (xj - xi) * (py - yi) / (yj - yi) + xi);
        if intersects {
            inside = !inside;
        }
        j = i;
    }
    inside
}

/// Computes a row-major `(ny × nx)` boolean mask for `shape` using the exact
/// pixel-center rule against `x_axis[ix]` and `y_axis[iy]` (inclusive edges
/// and vertices, handles concave polygons).
pub fn roi_pixel_mask(shape: &RoiShape, x_axis: &[f32], y_axis: &[f32]) -> Vec<bool> {
    let nx = x_axis.len();
    let ny = y_axis.len();
    let mut mask = vec![false; nx * ny];
    match shape {
        RoiShape::Box { x0, y0, x1, y1 } => {
            let x_lo = x0.min(*x1) - 1e-9;
            let x_hi = x0.max(*x1) + 1e-9;
            let y_lo = y0.min(*y1) - 1e-9;
            let y_hi = y0.max(*y1) + 1e-9;
            for (iy, &yv) in y_axis.iter().enumerate() {
                let y = f64::from(yv);
                if y < y_lo || y > y_hi {
                    continue;
                }
                for (ix, &xv) in x_axis.iter().enumerate() {
                    let x = f64::from(xv);
                    if x >= x_lo && x <= x_hi {
                        mask[iy * nx + ix] = true;
                    }
                }
            }
        }
        RoiShape::Polygon { vertices } => {
            if vertices.len() < 3 {
                return mask;
            }
            for (iy, &yv) in y_axis.iter().enumerate() {
                let y = f64::from(yv);
                for (ix, &xv) in x_axis.iter().enumerate() {
                    let x = f64::from(xv);
                    if point_in_polygon(x, y, vertices) {
                        mask[iy * nx + ix] = true;
                    }
                }
            }
        }
    }
    mask
}

/// Extracts per-frame ROI statistics across a stack of `n_frames` planes
/// packed contiguously as `[frame * (nx * ny) + iy * nx + ix]`.
pub fn extract_roi_series_stats(
    stack: &[f32],
    n_frames: usize,
    nx: usize,
    ny: usize,
    x_axis: &[f32],
    y_axis: &[f32],
    shape: &RoiShape,
) -> Result<Vec<RoiFrameStats>, CoreError> {
    let plane_len = nx * ny;
    if stack.len() != n_frames * plane_len {
        return Err(CoreError::OutOfBounds(format!(
            "stack length {} != n_frames({n_frames}) * nx({nx}) * ny({ny})",
            stack.len()
        )));
    }
    let mask = roi_pixel_mask(shape, x_axis, y_axis);
    let indices: Vec<usize> = mask
        .iter()
        .enumerate()
        .filter_map(|(i, &on)| on.then_some(i))
        .collect();

    let mut out = Vec::with_capacity(n_frames);
    for frame in 0..n_frames {
        let base = frame * plane_len;
        if indices.is_empty() {
            out.push(RoiFrameStats {
                frame,
                pixel_count: 0,
                mean: 0.0,
                std_dev: 0.0,
                min: 0.0,
                max: 0.0,
                sum: 0.0,
            });
            continue;
        }
        let mut sum = 0.0_f64;
        let mut min_v = f64::INFINITY;
        let mut max_v = f64::NEG_INFINITY;
        for &idx in &indices {
            let v = f64::from(stack[base + idx]);
            sum += v;
            min_v = min_v.min(v);
            max_v = max_v.max(v);
        }
        let n = indices.len() as f64;
        let mean = sum / n;
        let var = indices
            .iter()
            .map(|&idx| {
                let d = f64::from(stack[base + idx]) - mean;
                d * d
            })
            .sum::<f64>()
            / n;
        out.push(RoiFrameStats {
            frame,
            pixel_count: indices.len(),
            mean,
            std_dev: var.sqrt(),
            min: min_v,
            max: max_v,
            sum,
        });
    }
    Ok(out)
}

/// Computes an equal-width histogram of `values` with `bins` buckets.
pub fn compute_histogram(values: &[f32], bins: usize) -> HistogramResult {
    let bins = bins.max(1);
    let finite: Vec<f64> = values
        .iter()
        .map(|&v| f64::from(v))
        .filter(|v| v.is_finite())
        .collect();
    if finite.is_empty() {
        return HistogramResult {
            edges: vec![0.0; bins + 1],
            counts: vec![0; bins],
            min: 0.0,
            max: 0.0,
            mean: 0.0,
            std_dev: 0.0,
        };
    }
    let min = finite.iter().copied().fold(f64::INFINITY, f64::min);
    let max = finite.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    let mean = finite.iter().sum::<f64>() / (finite.len() as f64);
    let var = finite.iter().map(|&v| (v - mean) * (v - mean)).sum::<f64>() / (finite.len() as f64);
    let span = (max - min).max(1e-12);
    let edges: Vec<f32> = (0..=bins)
        .map(|i| (min + span * (i as f64) / (bins as f64)) as f32)
        .collect();
    let mut counts = vec![0_u32; bins];
    for v in finite {
        let idx = (((v - min) / span) * (bins as f64)).floor() as isize;
        let clamped = idx.clamp(0, (bins - 1) as isize) as usize;
        counts[clamped] += 1;
    }
    HistogramResult {
        edges,
        counts,
        min,
        max,
        mean,
        std_dev: var.sqrt(),
    }
}

/// Cyclic Jacobi eigendecomposition of a real symmetric `n × n` matrix.
/// Returns `(eigenvalues, eigenvectors_col_major)` sorted in descending
/// eigenvalue order.
fn jacobi_symmetric_eigen(mut a: Vec<Vec<f64>>) -> (Vec<f64>, Vec<Vec<f64>>) {
    let n = a.len();
    let mut v = vec![vec![0.0_f64; n]; n];
    for (i, row) in v.iter_mut().enumerate() {
        row[i] = 1.0;
    }
    for _sweep in 0..80 {
        let mut max_off = 0.0_f64;
        for p in 0..n {
            for q in (p + 1)..n {
                let apq = a[p][q];
                max_off = max_off.max(apq.abs());
                if apq.abs() <= 1e-15 {
                    continue;
                }
                let app = a[p][p];
                let aqq = a[q][q];
                let tau = (aqq - app) / (2.0 * apq);
                let t = if tau >= 0.0 {
                    1.0 / (tau + (1.0 + tau * tau).sqrt())
                } else {
                    -1.0 / (-tau + (1.0 + tau * tau).sqrt())
                };
                let c = 1.0 / (1.0 + t * t).sqrt();
                let s = t * c;

                a[p][p] = app - t * apq;
                a[q][q] = aqq + t * apq;
                a[p][q] = 0.0;
                a[q][p] = 0.0;

                for r in 0..n {
                    if r != p && r != q {
                        let arp = a[r][p];
                        let arq = a[r][q];
                        a[r][p] = c * arp - s * arq;
                        a[p][r] = a[r][p];
                        a[r][q] = s * arp + c * arq;
                        a[q][r] = a[r][q];
                    }
                }
                for row in v.iter_mut() {
                    let vrp = row[p];
                    let vrq = row[q];
                    row[p] = c * vrp - s * vrq;
                    row[q] = s * vrp + c * vrq;
                }
            }
        }
        if max_off <= 1e-13 {
            break;
        }
    }
    let mut order: Vec<usize> = (0..n).collect();
    order.sort_by(|&i, &j| a[j][j].total_cmp(&a[i][i]));
    let evals: Vec<f64> = order.iter().map(|&i| a[i][i].max(0.0)).collect();
    let evecs: Vec<Vec<f64>> = order
        .iter()
        .map(|&col| (0..n).map(|row| v[row][col]).collect())
        .collect();
    (evals, evecs)
}

/// Computes native PCA on an image stack matching `pcaNMR`'s convention:
/// `N_pixels = nx * ny` rows × `n_frames` columns, `X ≈ T P^T`.
pub fn compute_stack_pca(
    stack: &[f32],
    n_frames: usize,
    nx: usize,
    ny: usize,
    n_components: usize,
    center: bool,
    scale: bool,
) -> Result<StackPcaResult, CoreError> {
    let m = nx * ny;
    if stack.len() != n_frames * m || n_frames < 2 || m == 0 {
        return Err(CoreError::OutOfBounds(format!(
            "invalid stack shape: len={}, n_frames={n_frames}, nx={nx}, ny={ny}",
            stack.len()
        )));
    }
    let nc = n_components.clamp(1, n_frames);

    // Build column-normalized data matrix X (stored column-major: x[frame][pixel]).
    let mut cols: Vec<Vec<f64>> = Vec::with_capacity(n_frames);
    for f in 0..n_frames {
        let slice = &stack[f * m..(f + 1) * m];
        let mut col: Vec<f64> = slice.iter().map(|&v| f64::from(v)).collect();
        if center {
            let mean = col.iter().sum::<f64>() / (m as f64);
            for v in &mut col {
                *v -= mean;
            }
        }
        if scale {
            let ss: f64 = col.iter().map(|&v| v * v).sum();
            let sd = (ss / (m as f64)).sqrt();
            if sd > 1e-12 {
                for v in &mut col {
                    *v /= sd;
                }
            }
        }
        cols.push(col);
    }

    // Symmetric Gram matrix G = X^T X (n_frames × n_frames).
    let mut gram = vec![vec![0.0_f64; n_frames]; n_frames];
    for i in 0..n_frames {
        for j in i..n_frames {
            let dot: f64 = cols[i].iter().zip(&cols[j]).map(|(a, b)| a * b).sum();
            gram[i][j] = dot;
            gram[j][i] = dot;
        }
    }

    let (all_evals, evecs) = jacobi_symmetric_eigen(gram);
    let total_var: f64 = all_evals.iter().sum::<f64>().max(1e-30);

    let mut eigenvalues = Vec::with_capacity(nc);
    let mut explained_variance = Vec::with_capacity(nc);
    let mut loadings = Vec::with_capacity(nc * n_frames);
    let mut scores = Vec::with_capacity(nc * m);

    for c in 0..nc {
        eigenvalues.push(all_evals[c]);
        explained_variance.push(all_evals[c] / total_var);
        let p_vec = &evecs[c];
        for &w in p_vec {
            loadings.push(w as f32);
        }
        // Spatial score plane t_c = X p_c.
        let mut score_plane = vec![0.0_f64; m];
        for (col, &w) in cols.iter().zip(p_vec) {
            for (dst, &val) in score_plane.iter_mut().zip(col) {
                *dst += val * w;
            }
        }
        scores.extend(score_plane.into_iter().map(|v| v as f32));
    }

    Ok(StackPcaResult {
        n_components: nc,
        n_frames,
        nx,
        ny,
        eigenvalues,
        explained_variance,
        loadings,
        scores,
    })
}

/// Parses `pcaNMR` stdout GDB table (`VARS COMP ITER VAR MAX CHI2 PCHI EXPL SIG`).
pub fn parse_pcanmr_stdout(text: &str) -> Result<Vec<PcaNmrSummaryRow>, CoreError> {
    let table = GdbTable::parse(text)?;
    let comp_col = table
        .column("COMP")
        .ok_or_else(|| CoreError::InvalidTable("pcaNMR stdout missing COMP".into()))?;
    let var_col = table.column("VAR");
    let expl_col = table.column("EXPL");
    let sig_col = table.column("SIG");

    let mut rows = Vec::with_capacity(table.rows().len());
    for row in table.rows() {
        let comp = row
            .get(comp_col)
            .and_then(|v| v.as_f64())
            .map(|v| v.round() as i64)
            .unwrap_or(0);
        let variance = var_col
            .and_then(|c| row.get(c))
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0);
        let explained = expl_col
            .and_then(|c| row.get(c))
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0);
        let sig = sig_col
            .and_then(|c| row.get(c))
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0);
        rows.push(PcaNmrSummaryRow {
            comp,
            variance,
            explained,
            sig,
        });
    }
    Ok(rows)
}

/// Classifies each pixel in an image stack to the nearest reference class
/// signature (1-based class ID, matching `imClassify`).
pub fn classify_euclidean(
    stack: &[f32],
    n_frames: usize,
    nx: usize,
    ny: usize,
    class_signatures: &[Vec<f64>],
) -> Result<Vec<u32>, CoreError> {
    let m = nx * ny;
    if stack.len() != n_frames * m {
        return Err(CoreError::OutOfBounds(format!(
            "stack length {} != n_frames({n_frames}) * nx({nx}) * ny({ny})",
            stack.len()
        )));
    }
    if class_signatures.is_empty() {
        return Ok(vec![0; m]);
    }
    for sig in class_signatures {
        if sig.len() != n_frames {
            return Err(CoreError::OutOfBounds(format!(
                "class signature length {} != n_frames({n_frames})",
                sig.len()
            )));
        }
    }
    let mut out = vec![0_u32; m];
    for px in 0..m {
        let mut best_class = 1_u32;
        let mut best_dist = f64::INFINITY;
        for (ci, sig) in class_signatures.iter().enumerate() {
            let mut d2 = 0.0_f64;
            for (f, &s) in sig.iter().enumerate() {
                let diff = f64::from(stack[f * m + px]) - s;
                d2 += diff * diff;
            }
            if d2 < best_dist {
                best_dist = d2;
                best_class = (ci + 1) as u32;
            }
        }
        out[px] = best_class;
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn concave_l_polygon_mask_handles_edges_vertices_and_concavity() {
        // 5x5 pixel grid at coordinates 0..=4.
        let axis: Vec<f32> = (0..5).map(|i| i as f32).collect();
        // L-shaped concave polygon: covers [0..=4, 0..=1] and [0..=1, 0..=4],
        // excluding the upper-right cutout [2..=4, 2..=4].
        let poly = RoiShape::Polygon {
            vertices: vec![
                [0.0, 0.0],
                [4.0, 0.0],
                [4.0, 1.0],
                [1.0, 1.0],
                [1.0, 4.0],
                [0.0, 4.0],
            ],
        };
        let mask = roi_pixel_mask(&poly, &axis, &axis);
        // Vertices and edges are included.
        assert!(mask[0]); // (0,0) vertex
        assert!(mask[4]); // (4,0) vertex
        assert!(mask[4 * 5]); // (0,4) vertex
        assert!(mask[5 + 1]); // (1,1) concave reflex vertex
        // Cutout interior is excluded.
        assert!(!mask[2 * 5 + 2]); // (2,2)
        assert!(!mask[4 * 5 + 4]); // (4,4)
        // Exact pixel count: 2*5 + 3*2 = 16 pixels.
        assert_eq!(mask.iter().filter(|&&b| b).count(), 16);
    }

    #[test]
    fn rank2_stack_pca_captures_over_99_9_percent_variance() {
        let nx = 16;
        let ny = 16;
        let m = nx * ny;
        let n_frames = 6;
        let mut stack = vec![0.0_f32; n_frames * m];
        let w1 = [1.0, 0.8, 0.6, 0.4, 0.2, 0.05];
        let w2 = [0.1, 0.3, 0.7, 1.0, 0.7, 0.3];
        for f in 0..n_frames {
            for iy in 0..ny {
                for ix in 0..nx {
                    let s1 = if ix < 8 { 10.0 } else { 0.0 };
                    let s2 = if iy >= 8 { 6.0 } else { 0.0 };
                    stack[f * m + iy * nx + ix] = (s1 * w1[f] + s2 * w2[f]) as f32;
                }
            }
        }
        let pca = compute_stack_pca(&stack, n_frames, nx, ny, 3, false, false).unwrap();
        let top2 = pca.explained_variance[0] + pca.explained_variance[1];
        assert!(top2 > 0.999, "top2 explained={top2}");
        assert!(pca.explained_variance[2] < 1e-6);
    }
}
