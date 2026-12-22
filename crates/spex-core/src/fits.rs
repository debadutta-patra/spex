//! Relaxation/evolution series fitting, `modelXY` output parsing, and 2D DOSY
//! Stejskal-Tanner fitting (`docs/specs/P3_FITTING_VIEWERS.md` §`P3-02`).
//!
//! Pure Rust (WASM-compatible, zero filesystem I/O).

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::CoreError;
use crate::gdb::GdbTable;
use crate::models::{
    eval_exp_decay_2p, eval_exp_decay_3p, eval_exp_recovery_3p, fit_biexp_decay_4p,
    fit_exp_decay_2p_with_errors, fit_exp_decay_3p, fit_exp_recovery_3p,
};

/// Decay/recovery model family for relaxation and DOSY series fitting.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DecayModelKind {
    ExpDecay2p,
    ExpDecay3p,
    ExpRecovery3p,
    BiExpDecay4p,
    StejskalTanner,
}

/// Authoritative fit parameters parsed from a `modelXY` output `.tab` file.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelXyOverride {
    pub index: i64,
    pub amp: f64,
    pub amp_err: f64,
    pub rate: f64,
    pub rate_err: f64,
    pub offset: Option<f64>,
    pub offset_err: Option<f64>,
    pub chi2: f64,
}

/// One peak's extracted series intensities from `seriesTab` / `nlinLS`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EvolutionPeakRow {
    pub index: i64,
    pub assignment: String,
    pub x_ppm: f64,
    pub y_ppm: f64,
    pub height: f64,
    pub ys: Vec<f32>,
}

/// Fitted evolution card displayed in `SeriesFitWorkspace` (`showEvolve`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EvolutionCard {
    pub index: i64,
    pub assignment: String,
    pub x_ppm: f64,
    pub y_ppm: f64,
    pub model: DecayModelKind,
    pub xs: Vec<f32>,
    pub ys: Vec<f32>,
    pub y_err: Vec<f32>,
    pub fit_x: Vec<f32>,
    pub fit_y: Vec<f32>,
    pub residuals: Vec<f32>,
    pub amp: f64,
    pub amp_err: f64,
    pub rate: f64,
    pub rate_err: f64,
    pub offset: Option<f64>,
    pub offset_err: Option<f64>,
    pub chi2: f64,
    pub r_squared: f64,
    pub rmse: f64,
    /// `"modelXY"` when authoritative 64-bit `modelXY` output was provided,
    /// `"native"` when fitted by `spex-core`.
    pub source: String,
}

/// Detects ordered series intensity columns (`Z_A0..`, `Y_A0..`, or `A_A0..`)
/// in a `seriesTab`/`nlinLS` GDB table.
pub fn find_series_columns(table: &GdbTable) -> Vec<usize> {
    for prefix in ["Z_A", "Y_A", "A_A"] {
        let mut indexed: Vec<(usize, usize)> = table
            .vars()
            .iter()
            .enumerate()
            .filter_map(|(col_idx, name)| {
                let suffix = name.strip_prefix(prefix)?;
                let k: usize = suffix.parse().ok()?;
                Some((k, col_idx))
            })
            .collect();
        if !indexed.is_empty() {
            indexed.sort_by_key(|(k, _)| *k);
            return indexed.into_iter().map(|(_, col)| col).collect();
        }
    }
    Vec::new()
}

/// Extracts per-peak evolution series from a `seriesTab` or `nlinLS` `.tab`.
pub fn parse_evolution_table(
    table: &GdbTable,
    scale_by_height: bool,
) -> Result<Vec<EvolutionPeakRow>, CoreError> {
    let series_cols = find_series_columns(table);
    if series_cols.is_empty() {
        return Err(CoreError::InvalidTable(
            "table has no series intensity columns (Z_A0.., Y_A0.., or A_A0..)".into(),
        ));
    }
    let idx_col = table.column("INDEX");
    let ass_col = table.column("ASS");
    let x_col = table.column("X_PPM");
    let y_col = table.column("Y_PPM");
    let h_col = table.column("HEIGHT");

    let mut out = Vec::with_capacity(table.rows().len());
    for (row_i, row) in table.rows().iter().enumerate() {
        let index = idx_col
            .and_then(|c| row.get(c))
            .and_then(|v| v.as_f64())
            .map(|v| v.round() as i64)
            .unwrap_or((row_i + 1) as i64);
        let assignment = ass_col
            .and_then(|c| row.get(c))
            .and_then(|v| v.as_str())
            .filter(|s| *s != "None" && *s != "*")
            .map(str::to_owned)
            .unwrap_or_else(|| format!("P{index}"));
        let x_ppm = x_col
            .and_then(|c| row.get(c))
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0);
        let y_ppm = y_col
            .and_then(|c| row.get(c))
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0);
        let height = h_col
            .and_then(|c| row.get(c))
            .and_then(|v| v.as_f64())
            .unwrap_or(1.0);
        let scale = if scale_by_height { height } else { 1.0 };
        let ys: Vec<f32> = series_cols
            .iter()
            .map(|&c| {
                row.get(c)
                    .and_then(|v| v.as_f64())
                    .map(|v| (v * scale) as f32)
                    .unwrap_or(f32::NAN)
            })
            .collect();
        out.push(EvolutionPeakRow {
            index,
            assignment,
            x_ppm,
            y_ppm,
            height,
            ys,
        });
    }
    Ok(out)
}

/// Parses a `modelXY` fit summary `.tab` file (`VARS INDEX AMP DAMP RATE DRATE
/// CHI2` or with `OFFSET DOFFSET`).
pub fn parse_modelxy_tab(text: &str) -> Result<Vec<ModelXyOverride>, CoreError> {
    let table = GdbTable::parse(text)?;
    let idx_col = table.column("INDEX");
    let amp_col = table
        .column("AMP")
        .or_else(|| table.column("A0"))
        .ok_or_else(|| CoreError::InvalidTable("modelXY table missing AMP column".into()))?;
    let rate_col = table
        .column("RATE")
        .or_else(|| table.column("R1"))
        .or_else(|| table.column("R2"))
        .ok_or_else(|| CoreError::InvalidTable("modelXY table missing RATE column".into()))?;
    let damp_col = table.column("DAMP").or_else(|| table.column("E0"));
    let drate_col = table.column("DRATE").or_else(|| table.column("E1"));
    let off_col = table.column("OFFSET").or_else(|| table.column("C"));
    let doff_col = table.column("DOFFSET").or_else(|| table.column("E2"));
    let chi2_col = table.column("CHI2").or_else(|| table.column("RMS"));

    let mut out = Vec::with_capacity(table.rows().len());
    for (row_i, row) in table.rows().iter().enumerate() {
        let index = idx_col
            .and_then(|c| row.get(c))
            .and_then(|v| v.as_f64())
            .map(|v| v.round() as i64)
            .unwrap_or((row_i + 1) as i64);
        let amp = row
            .get(amp_col)
            .and_then(|v| v.as_f64())
            .ok_or_else(|| CoreError::InvalidTable("missing numeric AMP".into()))?;
        let rate = row
            .get(rate_col)
            .and_then(|v| v.as_f64())
            .ok_or_else(|| CoreError::InvalidTable("missing numeric RATE".into()))?;
        let amp_err = damp_col
            .and_then(|c| row.get(c))
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0);
        let rate_err = drate_col
            .and_then(|c| row.get(c))
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0);
        let offset = off_col.and_then(|c| row.get(c)).and_then(|v| v.as_f64());
        let offset_err = doff_col.and_then(|c| row.get(c)).and_then(|v| v.as_f64());
        let chi2 = chi2_col
            .and_then(|c| row.get(c))
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0);
        out.push(ModelXyOverride {
            index,
            amp,
            amp_err,
            rate,
            rate_err,
            offset,
            offset_err,
            chi2,
        });
    }
    Ok(out)
}

fn dense_grid(xs: &[f32], steps: usize) -> Vec<f32> {
    let mut lo = f32::INFINITY;
    let mut hi = f32::NEG_INFINITY;
    for &x in xs {
        if x.is_finite() {
            lo = lo.min(x);
            hi = hi.max(x);
        }
    }
    if !lo.is_finite() || !hi.is_finite() || steps < 2 {
        return xs.to_vec();
    }
    if (hi - lo).abs() < 1e-12 {
        return vec![lo; steps];
    }
    (0..steps)
        .map(|i| lo + (hi - lo) * (i as f32) / ((steps - 1) as f32))
        .collect()
}

fn eval_model(
    model: DecayModelKind,
    xs: &[f32],
    amp: f64,
    rate: f64,
    offset: Option<f64>,
) -> Vec<f32> {
    match model {
        DecayModelKind::ExpDecay2p | DecayModelKind::StejskalTanner => {
            eval_exp_decay_2p(xs, amp, rate)
        }
        DecayModelKind::ExpDecay3p => eval_exp_decay_3p(xs, amp, rate, offset.unwrap_or(0.0)),
        DecayModelKind::ExpRecovery3p => eval_exp_recovery_3p(xs, amp, rate, offset.unwrap_or(amp)),
        DecayModelKind::BiExpDecay4p => eval_exp_decay_2p(xs, amp, rate),
    }
}

/// Fits every peak in a `seriesTab` / `nlinLS` evolution table against `delays`.
/// When `overrides` contains an entry for a peak's `INDEX` (from 64-bit
/// `modelXY`), its authoritative parameters and MC errors are used directly.
pub fn fit_evolution_series(
    table: &GdbTable,
    delays: &[f32],
    model: DecayModelKind,
    overrides: &[ModelXyOverride],
) -> Result<Vec<EvolutionCard>, CoreError> {
    let rows = parse_evolution_table(table, false)?;
    let override_map: BTreeMap<i64, &ModelXyOverride> =
        overrides.iter().map(|o| (o.index, o)).collect();
    let fit_x = dense_grid(delays, 48);

    let mut cards = Vec::with_capacity(rows.len());
    for row in rows {
        let n = row.ys.len().min(delays.len());
        if n < 2 {
            continue;
        }
        let xs = delays[..n].to_vec();
        let ys = row.ys[..n].to_vec();

        if let Some(ov) = override_map.get(&row.index) {
            let pred_at_x = eval_model(model, &xs, ov.amp, ov.rate, ov.offset);
            let fit_y = eval_model(model, &fit_x, ov.amp, ov.rate, ov.offset);
            let residuals: Vec<f32> = ys.iter().zip(&pred_at_x).map(|(y, p)| y - p).collect();
            let ss_res: f64 = residuals.iter().map(|&r| f64::from(r) * f64::from(r)).sum();
            let mean_y: f64 = ys.iter().map(|&y| f64::from(y)).sum::<f64>() / (n as f64);
            let ss_tot: f64 = ys
                .iter()
                .map(|&y| {
                    let d = f64::from(y) - mean_y;
                    d * d
                })
                .sum();
            let rmse = (ss_res / (n as f64)).sqrt();
            let r_squared = if ss_tot > 0.0 {
                1.0 - ss_res / ss_tot
            } else {
                1.0
            };
            let y_err = vec![rmse.max(1e-4) as f32; n];
            cards.push(EvolutionCard {
                index: row.index,
                assignment: row.assignment,
                x_ppm: row.x_ppm,
                y_ppm: row.y_ppm,
                model,
                xs,
                ys,
                y_err,
                fit_x: fit_x.clone(),
                fit_y,
                residuals,
                amp: ov.amp,
                amp_err: ov.amp_err,
                rate: ov.rate,
                rate_err: ov.rate_err,
                offset: ov.offset,
                offset_err: ov.offset_err,
                chi2: ov.chi2,
                r_squared,
                rmse,
                source: "modelXY".into(),
            });
            continue;
        }

        let fit = match model {
            DecayModelKind::ExpDecay2p | DecayModelKind::StejskalTanner => {
                fit_exp_decay_2p_with_errors(&xs, &ys)?
            }
            DecayModelKind::ExpDecay3p => fit_exp_decay_3p(&xs, &ys)?,
            DecayModelKind::ExpRecovery3p => fit_exp_recovery_3p(&xs, &ys)?,
            DecayModelKind::BiExpDecay4p => fit_biexp_decay_4p(&xs, &ys)?,
        };
        let amp = fit.params[0];
        let amp_err = fit.errors[0];
        let rate = fit.params[1];
        let rate_err = fit.errors[1];
        let offset = fit.params.get(2).copied();
        let offset_err = fit.errors.get(2).copied();

        let (pred_at_x, fit_y) = if model == DecayModelKind::BiExpDecay4p && fit.params.len() == 4 {
            let eval_bi = |grid: &[f32]| -> Vec<f32> {
                grid.iter()
                    .map(|&x| {
                        let xf = f64::from(x);
                        (fit.params[0] * (-fit.params[1] * xf).exp()
                            + fit.params[2] * (-fit.params[3] * xf).exp())
                            as f32
                    })
                    .collect()
            };
            (eval_bi(&xs), eval_bi(&fit_x))
        } else {
            (
                eval_model(model, &xs, amp, rate, offset),
                eval_model(model, &fit_x, amp, rate, offset),
            )
        };
        let residuals: Vec<f32> = ys.iter().zip(&pred_at_x).map(|(y, p)| y - p).collect();
        let y_err = vec![fit.rmse.max(1e-4) as f32; n];
        cards.push(EvolutionCard {
            index: row.index,
            assignment: row.assignment,
            x_ppm: row.x_ppm,
            y_ppm: row.y_ppm,
            model,
            xs,
            ys,
            y_err,
            fit_x: fit_x.clone(),
            fit_y,
            residuals,
            amp,
            amp_err,
            rate,
            rate_err,
            offset,
            offset_err,
            chi2: fit.chi2,
            r_squared: fit.r_squared,
            rmse: fit.rmse,
            source: "native".into(),
        });
    }
    Ok(cards)
}

/// Fitted diffusion component at one chemical-shift column in a 2D DOSY spectrum.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DosyPeakFit {
    pub col: usize,
    pub ppm: f64,
    pub amp: f64,
    pub diff_coeff: f64,
    pub diff_err: f64,
    pub r_squared: f64,
}

/// Result of 2D DOSY Stejskal-Tanner fitting and pseudo-2D `(ppm, D)` projection.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DosyResult {
    pub nx: usize,
    pub nd: usize,
    pub ppm_axis: Vec<f32>,
    pub d_axis: Vec<f32>,
    /// Row-major `(nd rows × nx cols)` pseudo-2D DOSY intensity map.
    pub map_2d: Vec<f32>,
    pub peaks: Vec<DosyPeakFit>,
}

/// Fits Stejskal-Tanner decays `I(b) = I0 * exp(-D * b)` across local 1D peak
/// columns in a pseudo-2D DOSY plane (`ny` gradient steps × `nx` ppm points)
/// and projects fitted `(ppm, D)` peaks onto a pseudo-2D `(nd × nx)` map.
#[allow(clippy::too_many_arguments)]
pub fn fit_dosy_plane(
    plane: &[f32],
    nx: usize,
    ny: usize,
    ppm_axis: &[f32],
    b_values: &[f32],
    d_min: f64,
    d_max: f64,
    nd: usize,
    snr_threshold: f64,
) -> Result<DosyResult, CoreError> {
    if plane.len() != nx * ny {
        return Err(CoreError::OutOfBounds(format!(
            "DOSY plane length {} != nx({nx}) * ny({ny})",
            plane.len()
        )));
    }
    if ppm_axis.len() != nx {
        return Err(CoreError::OutOfBounds(format!(
            "ppm_axis length {} != nx({nx})",
            ppm_axis.len()
        )));
    }
    if b_values.len() != ny || ny < 2 {
        return Err(CoreError::OutOfBounds(format!(
            "b_values length {} must equal ny({ny}) >= 2",
            b_values.len()
        )));
    }
    if nd < 2 || d_max <= d_min {
        return Err(CoreError::OutOfBounds(
            "DOSY output grid requires nd >= 2 and d_max > d_min".into(),
        ));
    }

    // Estimate noise from first gradient slice via MAD.
    let row0 = &plane[..nx];
    let mut abs0: Vec<f64> = row0.iter().map(|&v| f64::from(v.abs())).collect();
    abs0.sort_by(|a, b| a.total_cmp(b));
    let mad = abs0[abs0.len() / 2];
    let sigma = (mad * 1.4826).max(abs0[abs0.len() - 1] * 1e-4).max(1e-9);
    let threshold = sigma * snr_threshold.max(1.0);

    let d_axis: Vec<f32> = (0..nd)
        .map(|i| (d_min + (d_max - d_min) * (i as f64) / ((nd - 1) as f64)) as f32)
        .collect();
    let d_step = (d_max - d_min) / ((nd - 1) as f64);
    let mut map_2d = vec![0.0_f32; nd * nx];
    let mut peaks = Vec::new();

    for col in 0..nx {
        let h0 = f64::from(row0[col]);
        if h0 < threshold {
            continue;
        }
        let col_trace: Vec<f32> = (0..ny).map(|r| plane[r * nx + col]).collect();
        let Ok(fit) = fit_exp_decay_2p_with_errors(b_values, &col_trace) else {
            continue;
        };
        let amp = fit.params[0];
        let d = fit.params[1];
        let d_err = fit.errors[1];
        if !d.is_finite() || d < d_min * 0.5 || d > d_max * 1.5 {
            continue;
        }
        let width = d_err.max(d_step * 1.25);
        for (di, &d_val) in d_axis.iter().enumerate() {
            let delta = (f64::from(d_val) - d) / width;
            let g = (-0.5 * delta * delta).exp();
            map_2d[di * nx + col] += (amp * g) as f32;
        }

        // Record local maxima in row0 as named DOSY peaks.
        let left = if col > 0 {
            f64::from(row0[col - 1])
        } else {
            f64::NEG_INFINITY
        };
        let right = if col + 1 < nx {
            f64::from(row0[col + 1])
        } else {
            f64::NEG_INFINITY
        };
        if h0 >= left && h0 >= right {
            peaks.push(DosyPeakFit {
                col,
                ppm: f64::from(ppm_axis[col]),
                amp,
                diff_coeff: d,
                diff_err: d_err,
                r_squared: fit.r_squared,
            });
        }
    }

    Ok(DosyResult {
        nx,
        nd,
        ppm_axis: ppm_axis.to_vec(),
        d_axis,
        map_2d,
        peaks,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::eval_lorentzian;

    #[test]
    fn dosy_recovers_two_diffusion_components_within_3_percent() {
        let nx = 128;
        let ny = 12;
        let ppm_axis: Vec<f32> = (0..nx)
            .map(|i| 8.0 - 7.0 * (i as f32) / ((nx - 1) as f32))
            .collect();
        let b_values: Vec<f32> = (0..ny).map(|k| (k as f32) * 0.25).collect();
        let d_fast = 1.85_f64;
        let d_slow = 0.42_f64;

        let shape_a = eval_lorentzian(&ppm_axis, 6.2, 0.14, 100.0);
        let shape_b = eval_lorentzian(&ppm_axis, 2.4, 0.14, 80.0);
        let mut plane = vec![0.0_f32; nx * ny];
        for (r, &b) in b_values.iter().enumerate() {
            let ea = (-d_fast * f64::from(b)).exp() as f32;
            let eb = (-d_slow * f64::from(b)).exp() as f32;
            for c in 0..nx {
                plane[r * nx + c] = shape_a[c] * ea + shape_b[c] * eb;
            }
        }

        let res = fit_dosy_plane(&plane, nx, ny, &ppm_axis, &b_values, 0.0, 3.0, 64, 5.0).unwrap();
        assert!(
            res.peaks.len() >= 2,
            "expected 2 peaks, got {:?}",
            res.peaks
        );
        let fast = res
            .peaks
            .iter()
            .min_by(|a, b| (a.ppm - 6.2).abs().total_cmp(&(b.ppm - 6.2).abs()))
            .unwrap();
        let slow = res
            .peaks
            .iter()
            .min_by(|a, b| (a.ppm - 2.4).abs().total_cmp(&(b.ppm - 2.4).abs()))
            .unwrap();
        assert!(
            ((fast.diff_coeff - d_fast) / d_fast).abs() < 0.03,
            "fast D={} vs {d_fast}",
            fast.diff_coeff
        );
        assert!(
            ((slow.diff_coeff - d_slow) / d_slow).abs() < 0.03,
            "slow D={} vs {d_slow}",
            slow.diff_coeff
        );
    }

    #[test]
    fn modelxy_override_takes_precedence() {
        let tab = "\
VARS   INDEX ASS X_PPM Y_PPM HEIGHT Z_A0 Z_A1 Z_A2 Z_A3
FORMAT %5d %s %8.3f %8.3f %+e %7.4f %7.4f %7.4f %7.4f

    1 G12 8.200 118.500 +1.000000e+05 1.0000 0.7408 0.5488 0.3012
";
        let table = GdbTable::parse(tab).unwrap();
        let delays = [0.0_f32, 0.1, 0.2, 0.4];
        let ov = ModelXyOverride {
            index: 1,
            amp: 1.001,
            amp_err: 0.005,
            rate: 3.002,
            rate_err: 0.015,
            offset: None,
            offset_err: None,
            chi2: 0.0002,
        };
        let cards =
            fit_evolution_series(&table, &delays, DecayModelKind::ExpDecay2p, &[ov]).unwrap();
        assert_eq!(cards.len(), 1);
        assert_eq!(cards[0].source, "modelXY");
        assert!((cards[0].rate - 3.002).abs() < 1e-6);
        assert!((cards[0].rate_err - 0.015).abs() < 1e-6);
    }
}
