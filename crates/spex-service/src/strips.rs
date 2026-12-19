//! Table-driven strip extraction (`P2-03`: `scroll.tcl` / `stripPlot.tcl`).
//!
//! Turns rows of a root `.tab` table into clamped, constant-point-width
//! `StripRequest`s across any axis permutation (XY, XZ, YZ, XA, YA, ZA) and
//! extracts them through the single-pass batched reader (`spex-core`).

use std::path::Path;

use serde::Deserialize;
use spex_core::gdb::GdbTable;
use spex_core::storage::Spectrum;
use spex_core::{PhysicalAxis, StripRequest as CoreStripRequest};

use crate::spectra::{PlaneData, StripRequest};
use crate::{ServiceError, SpexService};

/// Request body of `POST /spectra/{id}/strips/from-table`.
#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct StripsFromTableRequest {
    /// Path to the root `.tab` peak table.
    pub tab_path: String,
    /// Horizontal strip axis (physical: `0` = X .. `3` = A).
    pub x_axis: u32,
    /// Vertical strip axis (physical: `0` = X .. `3` = A).
    pub y_axis: u32,
    /// Strip width along `xAxis` in ppm (converted to a constant point width).
    pub width_ppm: f64,
    /// Optional vertical crop `[ppmA, ppmB]` along `yAxis`.
    #[serde(default)]
    pub y_range_ppm: Option<[f64; 2]>,
    /// Optional explicit column names for physical axes 0..3 (default `X_PPM`/`X_AXIS`, ...).
    #[serde(default)]
    pub x_column: Option<String>,
    #[serde(default)]
    pub y_column: Option<String>,
    #[serde(default)]
    pub z_column: Option<String>,
    #[serde(default)]
    pub a_column: Option<String>,
    /// Optional subset of 0-based table row indices to extract (for virtual scrolling).
    #[serde(default)]
    pub row_indices: Option<Vec<u32>>,
}

/// Resolves a row's 0-based point coordinate for physical axis `ax` from `table`:
/// prefers the `*_PPM` column (or explicit override) converted via invariant 3,
/// falling back to the 1-based `*_AXIS` column (`axis - 1.0`).
fn row_point_for_axis(
    table: &GdbTable,
    row: usize,
    spec: &Spectrum,
    ax: PhysicalAxis,
    override_col: Option<&str>,
) -> Result<f64, ServiceError> {
    let default_ppm = ["X_PPM", "Y_PPM", "Z_PPM", "A_PPM"][ax.index()];
    let default_ax = ["X_AXIS", "Y_AXIS", "Z_AXIS", "A_AXIS"][ax.index()];
    let cal = spec.axis(ax)?;
    let cells = &table.rows()[row];

    let read_num = |name: &str| -> Option<f64> {
        let col = table.column(name)?;
        cells.get(col)?.as_f64().filter(|v| v.is_finite())
    };

    if let Some(col_name) = override_col
        && let Some(val) = read_num(col_name)
    {
        return Ok(if col_name.to_ascii_uppercase().contains("AXIS") {
            val - 1.0
        } else {
            cal.ppm_to_point(val)
        });
    }
    if let Some(ppm) = read_num(default_ppm)
        && cal.obs_mhz != 0.0
        && cal.sw_hz != 0.0
    {
        return Ok(cal.ppm_to_point(ppm));
    }
    if let Some(axis1) = read_num(default_ax) {
        return Ok(axis1 - 1.0);
    }
    // Default to center of axis when the table has fewer dimensions (e.g. 2D root table on 3D cube).
    Ok((cal.size.saturating_sub(1)) as f64 / 2.0)
}

/// Clamps a constant-width half-open window `[start, start + width)` inside `0..n`.
fn constant_window(center: f64, width: usize, n: usize) -> [usize; 2] {
    let w = width.clamp(1, n);
    let half = (w as f64) * 0.5;
    let max_start = n.saturating_sub(w);
    let start = (center - half).round().clamp(0.0, max_start as f64) as usize;
    [start, start + w]
}

/// Builds clamped, constant-width [`StripRequest`]s from `table` for `spec`.
pub fn plan_strips_from_table(
    spec: &Spectrum,
    table: &GdbTable,
    req: &StripsFromTableRequest,
) -> Result<Vec<StripRequest>, ServiceError> {
    let dims = spec.layout().dims;
    let x_ax = req.x_axis as usize;
    let y_ax = req.y_axis as usize;
    if x_ax >= dims || y_ax >= dims || x_ax == y_ax {
        return Err(ServiceError::BadRequest(format!(
            "invalid strip axes ({x_ax}, {y_ax}) for {dims}D spectrum"
        )));
    }
    if !(req.width_ppm > 0.0 && req.width_ppm.is_finite()) {
        return Err(ServiceError::BadRequest(
            "widthPpm must be positive and finite".into(),
        ));
    }
    let x_cal = spec.axis(PhysicalAxis::from_index(x_ax).unwrap())?;
    let y_cal = spec.axis(PhysicalAxis::from_index(y_ax).unwrap())?;
    let nx = spec.layout().points(x_ax);
    let ny = spec.layout().points(y_ax);

    let width_pts = if x_cal.sw_hz != 0.0 && x_cal.obs_mhz != 0.0 {
        ((req.width_ppm * x_cal.obs_mhz * (nx as f64) / x_cal.sw_hz.abs()).round() as usize)
            .clamp(3.min(nx), nx)
    } else {
        (req.width_ppm.round() as usize).clamp(3.min(nx), nx)
    };

    let y_range = if let Some([p0, p1]) = req.y_range_ppm {
        let a = y_cal.ppm_to_point(p0);
        let b = y_cal.ppm_to_point(p1);
        let lo = (a.min(b).floor().max(0.0) as usize).min(ny.saturating_sub(1));
        let hi = (a.max(b).ceil().max(lo as f64 + 1.0) as usize).min(ny);
        [lo, hi]
    } else {
        [0, ny]
    };

    let overrides = [
        req.x_column.as_deref(),
        req.y_column.as_deref(),
        req.z_column.as_deref(),
        req.a_column.as_deref(),
    ];

    let rows: Vec<usize> = match &req.row_indices {
        Some(list) => {
            let mut out = Vec::with_capacity(list.len());
            for &r in list {
                let ri = r as usize;
                if ri >= table.rows().len() {
                    return Err(ServiceError::BadRequest(format!(
                        "row index {ri} out of bounds (table has {} rows)",
                        table.rows().len()
                    )));
                }
                out.push(ri);
            }
            out
        }
        None => (0..table.rows().len()).collect(),
    };

    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        let mut pts = [0.0f64; 4];
        for (k, slot) in pts.iter_mut().enumerate().take(dims) {
            let ax = PhysicalAxis::from_index(k).unwrap();
            *slot = row_point_for_axis(table, row, spec, ax, overrides[k])?;
        }
        let x_range = constant_window(pts[x_ax], width_pts, nx);
        let mut fixed = [0u32; 4];
        for (k, f) in fixed.iter_mut().enumerate().take(dims) {
            if k == x_ax || k == y_ax {
                continue;
            }
            let n = spec.layout().points(k);
            *f = pts[k].round().clamp(0.0, n.saturating_sub(1) as f64) as u32;
        }
        out.push(StripRequest {
            id: format!("row-{row}"),
            x_axis: req.x_axis,
            y_axis: req.y_axis,
            fixed_indices: fixed,
            x_range: [x_range[0] as u32, x_range[1] as u32],
            y_range: [y_range[0] as u32, y_range[1] as u32],
        });
    }
    Ok(out)
}

impl SpexService {
    /// Extracts table-driven strips from open spectrum `id` using the resolved
    /// `.tab` file at `tab_file`. Returns one [`PlaneData`] per strip in row order.
    pub fn strips_from_table(
        &self,
        id: &str,
        tab_file: &Path,
        req: &StripsFromTableRequest,
    ) -> Result<Vec<PlaneData>, ServiceError> {
        let text = std::fs::read_to_string(tab_file).map_err(|e| match e.kind() {
            std::io::ErrorKind::NotFound => ServiceError::NotFound(tab_file.display().to_string()),
            _ => ServiceError::Io(format!("{}: {e}", tab_file.display())),
        })?;
        let table = GdbTable::parse(&text)?;
        let planned = self
            .spectra()
            .with_spectrum(id, |_path, spec| plan_strips_from_table(spec, &table, req))?;
        // Convert to core strip requests directly through SpectrumService::strips.
        let _keep_import: Option<CoreStripRequest> = None;
        self.spectra().strips(id, &planned)
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;
    use spex_core::reader::{PlaneRequest, QuadComponent, Region2D, SpectrumReader};

    fn golden(rel: &str) -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../fixtures/golden")
            .join(rel)
    }

    #[test]
    fn strips_from_table_equals_read_plane_crops_bit_exact_on_cube3d() {
        let svc = SpexService::new(None);
        let meta = svc.spectra().open(&golden("cube3d/test%03d.ft3")).unwrap();
        let tab_path = golden("peaks.tab");
        let req = StripsFromTableRequest {
            tab_path: "peaks.tab".into(),
            x_axis: 0,
            y_axis: 2,
            width_ppm: 0.6,
            y_range_ppm: None,
            x_column: None,
            y_column: None,
            z_column: None,
            a_column: None,
            row_indices: None,
        };
        let strips = svc.strips_from_table(&meta.id, &tab_path, &req).unwrap();
        assert_eq!(strips.len(), 3);
        // Constant point width across all strips!
        assert_eq!(strips[0].width, strips[1].width);
        assert_eq!(strips[1].width, strips[2].width);

        // Bit-exact against read_plane crops at the planned coordinates.
        let spec = Spectrum::open(golden("cube3d/test%03d.ft3")).unwrap();
        let table = GdbTable::parse(&std::fs::read_to_string(&tab_path).unwrap()).unwrap();
        let planned = plan_strips_from_table(&spec, &table, &req).unwrap();
        for (strip, p) in strips.iter().zip(&planned) {
            let crop = spec
                .read_plane_le(&PlaneRequest {
                    x_axis: p.x_axis as usize,
                    y_axis: p.y_axis as usize,
                    fixed_indices: p.fixed_indices.map(|v| v as usize),
                    component: QuadComponent::Real,
                    region: Some(Region2D {
                        x: p.x_range.map(|v| v as usize),
                        y: p.y_range.map(|v| v as usize),
                    }),
                })
                .unwrap();
            assert_eq!(strip.width, crop.width);
            assert_eq!(strip.height, crop.height);
            assert_eq!(strip.data, crop.data);
        }
    }
}
