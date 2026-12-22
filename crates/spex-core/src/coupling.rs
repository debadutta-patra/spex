//! IP/AP doublet pairing, RDC computation (`ipap.tcl`), and COSY `ACME`
//! multiplet simulation/fitting (`acme2D.M`) (`docs/specs/P3_FITTING_VIEWERS.md` §`P3-03`).
//!
//! Pure Rust (WASM-compatible, zero filesystem I/O).

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::CoreError;
use crate::gdb::{GdbTable, GdbValue};
use crate::models::levenberg_marquardt;

/// Sign ordering convention for IP/AP doublet splitting.
///
/// - `SumDif` (`ipap.tcl` default): `J = (y_dif - y_sum) * y_obs_mhz`.
/// - `DifSum`: `J = (y_sum - y_dif) * y_obs_mhz`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum IpapOrder {
    SumDif,
    DifSum,
}

impl IpapOrder {
    pub fn sign(self) -> f64 {
        match self {
            IpapOrder::SumDif => 1.0,
            IpapOrder::DifSum => -1.0,
        }
    }
}

/// Combines in-phase (`ip`) and anti-phase (`ap`) 2D planes into
/// `(sum = ip + ap, dif = ip - ap)`.
pub fn combine_ip_ap(ip: &[f32], ap: &[f32]) -> Result<(Vec<f32>, Vec<f32>), CoreError> {
    if ip.len() != ap.len() {
        return Err(CoreError::OutOfBounds(format!(
            "IP ({}) and AP ({}) planes differ in length",
            ip.len(),
            ap.len()
        )));
    }
    let mut sum = Vec::with_capacity(ip.len());
    let mut dif = Vec::with_capacity(ip.len());
    for (&a, &b) in ip.iter().zip(ap) {
        sum.push(a + b);
        dif.push(a - b);
    }
    Ok((sum, dif))
}

/// Minimal 2D peak coordinate input for IP/AP pairing.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeakCoord {
    pub index: i64,
    pub x_ppm: f64,
    pub y_ppm: f64,
    pub height: f64,
    pub assignment: String,
    #[serde(default)]
    pub y_err_ppm: f64,
}

/// One paired IP/AP doublet with computed coupling `J` (Hz) and optional `RDC` (Hz).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IpapPair {
    pub id: i64,
    pub assignment: String,
    pub sum_index: i64,
    pub dif_index: i64,
    pub x_ppm: f64,
    pub y_sum_ppm: f64,
    pub y_dif_ppm: f64,
    pub y_mid_ppm: f64,
    pub j_hz: f64,
    pub dj_hz: f64,
    pub rdc_hz: Option<f64>,
    pub drdc_hz: Option<f64>,
    pub dx_ppm: f64,
    pub manual: bool,
}

/// What makes two lines a doublet.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IpapPairOptions {
    /// Largest difference in `x_ppm`.
    pub x_tol_ppm: f64,
    /// Range of `|J|`.
    pub j_min_hz: f64,
    pub j_max_hz: f64,
    pub order: IpapOrder,
    /// Largest ratio between the heights of the two lines. Peaks without a
    /// height (0) match any.
    #[serde(default = "default_height_ratio")]
    pub max_height_ratio: f64,
}

/// The lines of a doublet are equally strong but for relaxation and overlap.
pub const DEFAULT_HEIGHT_RATIO: f64 = 2.5;

fn default_height_ratio() -> f64 {
    DEFAULT_HEIGHT_RATIO
}

/// Whether a peak table's `ASS` names something ("None" is NMRPipe's word for
/// no assignment).
pub fn is_assigned(assignment: &str) -> bool {
    !assignment.is_empty() && assignment != "None"
}

/// `|ln|` of the ratio of two heights, or 0 when either is unknown.
fn height_mismatch(a: f64, b: f64) -> f64 {
    if a == 0.0 || b == 0.0 {
        0.0
    } else {
        (a.abs() / b.abs()).ln().abs()
    }
}

/// Pairs `sum_peaks` and `dif_peaks` into IP/AP doublets, one to one.
///
/// Two peaks can pair when `x_ppm`, `|J|` and the heights agree within
/// `options`. Peaks sharing an assignment pair first, then the closest in
/// `x_ppm`, height and distance of `|J|` from mid-range.
///
/// A spectrum holds one line of every doublet, always on the same side, so all
/// pairs run one way: the way that explains more peak height. If it is not the
/// way of `order`, every `J` is negative.
pub fn pair_ipap_doublets(
    sum_peaks: &[PeakCoord],
    dif_peaks: &[PeakCoord],
    y_obs_mhz: f64,
    options: &IpapPairOptions,
) -> Vec<IpapPair> {
    let up = pair_one_way(sum_peaks, dif_peaks, y_obs_mhz, options, 1.0);
    let down = pair_one_way(sum_peaks, dif_peaks, y_obs_mhz, options, -1.0);
    let ahead = options.order.sign() > 0.0;
    // A tie goes to the way of `order`.
    if up.1 > down.1 || (up.1 == down.1 && ahead) {
        up.0
    } else {
        down.0
    }
}

/// The pairs whose `dif` line lies on side `way` of the `sum` line, and the
/// peak height they explain.
fn pair_one_way(
    sum_peaks: &[PeakCoord],
    dif_peaks: &[PeakCoord],
    y_obs_mhz: f64,
    options: &IpapPairOptions,
    way: f64,
) -> (Vec<IpapPair>, f64) {
    let obs = y_obs_mhz.abs().max(1e-6);
    let (j_min_hz, j_max_hz) = (options.j_min_hz, options.j_max_hz);
    let j_mid = 0.5 * (j_min_hz + j_max_hz);
    let j_span = (j_max_hz - j_min_hz).abs().max(1.0);
    let sign = options.order.sign();
    let max_mismatch = options.max_height_ratio.max(1.0).ln();

    // Build all valid candidate edges (sum_i, dif_j, score).
    let mut candidates: Vec<(usize, usize, f64)> = Vec::new();
    for (si, sp) in sum_peaks.iter().enumerate() {
        for (di, dp) in dif_peaks.iter().enumerate() {
            let dx = (sp.x_ppm - dp.x_ppm).abs();
            if dx > options.x_tol_ppm {
                continue;
            }
            let split = way * (dp.y_ppm - sp.y_ppm) * obs;
            if split < j_min_hz || split > j_max_hz {
                continue;
            }
            let same = is_assigned(&sp.assignment) && sp.assignment == dp.assignment;
            let mismatch = height_mismatch(sp.height, dp.height);
            if !same && mismatch > max_mismatch {
                continue;
            }
            let x_score = dx / options.x_tol_ppm.max(1e-6);
            let j_score = (split - j_mid).abs() / j_span;
            let first = if same { 0.0 } else { 10.0 };
            candidates.push((si, di, first + x_score * 2.0 + j_score + mismatch));
        }
    }
    candidates.sort_by(|a, b| a.2.total_cmp(&b.2));

    let mut used_sum = vec![false; sum_peaks.len()];
    let mut used_dif = vec![false; dif_peaks.len()];
    let mut pairs = Vec::new();
    let mut explained = 0.0;

    for (si, di, _) in candidates {
        if used_sum[si] || used_dif[di] {
            continue;
        }
        used_sum[si] = true;
        used_dif[di] = true;
        let sp = &sum_peaks[si];
        let dp = &dif_peaks[di];
        // Without heights each pair counts the same.
        explained += match sp.height.abs().min(dp.height.abs()) {
            0.0 => 1.0,
            h => h,
        };
        let j_hz = sign * (dp.y_ppm - sp.y_ppm) * obs;
        let dj_hz = (sp.y_err_ppm.hypot(dp.y_err_ppm)) * obs;
        let ass = if is_assigned(&sp.assignment) {
            sp.assignment.clone()
        } else if is_assigned(&dp.assignment) {
            dp.assignment.clone()
        } else {
            format!("P{}", sp.index)
        };
        pairs.push(IpapPair {
            id: sp.index,
            assignment: ass,
            sum_index: sp.index,
            dif_index: dp.index,
            x_ppm: 0.5 * (sp.x_ppm + dp.x_ppm),
            y_sum_ppm: sp.y_ppm,
            y_dif_ppm: dp.y_ppm,
            y_mid_ppm: 0.5 * (sp.y_ppm + dp.y_ppm),
            j_hz,
            dj_hz,
            rdc_hz: None,
            drdc_hz: None,
            dx_ppm: (sp.x_ppm - dp.x_ppm).abs(),
            manual: false,
        });
    }
    pairs.sort_by_key(|p| p.id);
    (pairs, explained)
}

/// Manually re-pairs one doublet `pair_id` to a different `dif` peak and
/// recomputes `j_hz`, `dj_hz`, and `y_mid_ppm`.
pub fn re_pair_doublet(
    pairs: &mut [IpapPair],
    pair_id: i64,
    sum_peak: &PeakCoord,
    new_dif_peak: &PeakCoord,
    y_obs_mhz: f64,
    order: IpapOrder,
) -> bool {
    let Some(pair) = pairs.iter_mut().find(|p| p.id == pair_id) else {
        return false;
    };
    let obs = y_obs_mhz.abs().max(1e-6);
    pair.dif_index = new_dif_peak.index;
    pair.x_ppm = 0.5 * (sum_peak.x_ppm + new_dif_peak.x_ppm);
    pair.y_sum_ppm = sum_peak.y_ppm;
    pair.y_dif_ppm = new_dif_peak.y_ppm;
    pair.y_mid_ppm = 0.5 * (sum_peak.y_ppm + new_dif_peak.y_ppm);
    pair.j_hz = order.sign() * (new_dif_peak.y_ppm - sum_peak.y_ppm) * obs;
    pair.dj_hz = sum_peak.y_err_ppm.hypot(new_dif_peak.y_err_ppm) * obs;
    pair.dx_ppm = (sum_peak.x_ppm - new_dif_peak.x_ppm).abs();
    pair.manual = true;
    true
}

/// Computes `RDC = J_aligned - J_isotropic` by matching `assignment` (or `id`).
pub fn compute_rdcs(aligned: &mut [IpapPair], isotropic: &[IpapPair]) {
    let by_ass: BTreeMap<&str, &IpapPair> = isotropic
        .iter()
        .map(|p| (p.assignment.as_str(), p))
        .collect();
    let by_id: BTreeMap<i64, &IpapPair> = isotropic.iter().map(|p| (p.id, p)).collect();
    for pair in aligned.iter_mut() {
        let iso = by_ass
            .get(pair.assignment.as_str())
            .copied()
            .or_else(|| by_id.get(&pair.id).copied());
        if let Some(iso_p) = iso {
            pair.rdc_hz = Some(pair.j_hz - iso_p.j_hz);
            pair.drdc_hz = Some(pair.dj_hz.hypot(iso_p.dj_hz));
        }
    }
}

/// Exports IP/AP doublet couplings and RDCs to an NMRPipe GDB `.tab` table.
pub fn ipap_rows_to_gdb(pairs: &[IpapPair]) -> Result<GdbTable, CoreError> {
    let vars = [
        "INDEX",
        "ASS",
        "X_PPM",
        "Y_SUM_PPM",
        "Y_DIF_PPM",
        "Y_PPM",
        "J",
        "DJ",
        "RDC",
        "DRDC",
    ];
    let fmts = [
        "%5d", "%-10s", "%8.3f", "%8.3f", "%8.3f", "%8.3f", "%8.3f", "%7.3f", "%8.3f", "%7.3f",
    ];
    let mut table = GdbTable::new(&vars, &fmts)?;
    for p in pairs {
        let rdc_val = match p.rdc_hz {
            Some(v) => GdbValue::Float(v),
            None => GdbValue::Null,
        };
        let drdc_val = match p.drdc_hz {
            Some(v) => GdbValue::Float(v),
            None => GdbValue::Null,
        };
        table.push_row(vec![
            GdbValue::Int(p.id),
            GdbValue::Str(p.assignment.clone()),
            GdbValue::Float(p.x_ppm),
            GdbValue::Float(p.y_sum_ppm),
            GdbValue::Float(p.y_dif_ppm),
            GdbValue::Float(p.y_mid_ppm),
            GdbValue::Float(p.j_hz),
            GdbValue::Float(p.dj_hz),
            rdc_val,
            drdc_val,
        ])?;
    }
    Ok(table)
}

// ---- COSY ACME constrained multiplet fitting (acme2D.M) ---------------------

/// One COSY cross-peak multiplet specification matching `acme2D.M`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcmeSignalSpec {
    pub signal: i64,
    pub j_active: f64,
    pub x_pos: f64,
    pub x_width: f64,
    pub x_passive: [f64; 3],
    pub j_hi: f64,
    pub y_pos: f64,
    pub y_width: f64,
    pub y_passive: [f64; 3],
    pub amp: f64,
}

/// Output of COSY `ACME` multiplet fitting on a 2D cross-peak ROI.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcmeFitResult {
    pub signal: AcmeSignalSpec,
    pub j_active_err: f64,
    /// 0 when the amplitude was held.
    pub amp_err: f64,
    pub rms: f64,
    pub nx: usize,
    pub ny: usize,
    pub model_2d: Vec<f32>,
    pub residual_2d: Vec<f32>,
}

/// Evaluates a 1D anti-phase doublet convolved with up to 3 in-phase passive
/// couplings (in Hz) on an axis in Hz.
fn eval_acme_1d(
    axis_hz: &[f64],
    center: f64,
    width: f64,
    j_active: f64,
    passive: &[f64; 3],
) -> Vec<f64> {
    let gamma = (width.abs() * 0.5).max(1e-6);
    let g2 = gamma * gamma;
    // Generate passive splitting offsets (8 components for 3 passive J's, weighted 1/8).
    let mut offsets = vec![0.0_f64];
    for &jp in passive {
        if jp.abs() > 1e-6 {
            let half = 0.5 * jp;
            let mut next = Vec::with_capacity(offsets.len() * 2);
            for o in offsets {
                next.push(o - half);
                next.push(o + half);
            }
            offsets = next;
        }
    }
    let norm = 1.0 / (offsets.len() as f64);
    let half_a = 0.5 * j_active;
    axis_hz
        .iter()
        .map(|&x| {
            let mut sum = 0.0;
            for &po in &offsets {
                let d_minus = x - (center - half_a + po);
                let d_plus = x - (center + half_a + po);
                sum += g2 / (d_minus * d_minus + g2) - g2 / (d_plus * d_plus + g2);
            }
            sum * norm
        })
        .collect()
}

/// Synthesizes a 2D anti-phase COSY cross-peak multiplet on `(x_hz, y_hz)`
/// (`ny × nx` row-major).
pub fn synthesize_acme_2d(x_hz: &[f64], y_hz: &[f64], spec: &AcmeSignalSpec) -> Vec<f32> {
    let fx = eval_acme_1d(
        x_hz,
        spec.x_pos,
        spec.x_width,
        spec.j_active,
        &spec.x_passive,
    );
    let fy = eval_acme_1d(
        y_hz,
        spec.y_pos,
        spec.y_width,
        spec.j_active,
        &spec.y_passive,
    );
    let mut out = Vec::with_capacity(x_hz.len() * y_hz.len());
    for &vy in &fy {
        for &vx in &fx {
            out.push((spec.amp * vx * vy) as f32);
        }
    }
    out
}

/// Fits a constrained COSY `ACME` anti-phase multiplet `(amp, j_active, x_pos,
/// y_pos, x_width, y_width)` to a 2D ROI (`ny × nx` row-major) using
/// Levenberg-Marquardt with finite-difference Jacobian. Lines are plain
/// Lorentzians: for spectra whose header does not say how they were
/// transformed. Otherwise use [`crate::acme::fit_acme_multiplet`].
pub fn fit_acme_region(
    region: &[f32],
    x_hz: &[f64],
    y_hz: &[f64],
    initial: &AcmeSignalSpec,
) -> Result<AcmeFitResult, CoreError> {
    let nx = x_hz.len();
    let ny = y_hz.len();
    if region.len() != nx * ny || nx < 3 || ny < 3 {
        return Err(CoreError::OutOfBounds(format!(
            "ACME region length {} != nx({nx}) * ny({ny})",
            region.len()
        )));
    }
    let pairs: Vec<(f64, f64)> = region
        .iter()
        .enumerate()
        .map(|(idx, &v)| (idx as f64, f64::from(v)))
        .collect();
    let passive_x = initial.x_passive;
    let passive_y = initial.y_passive;

    let eval_at = |idx: usize, th: &[f64]| -> f64 {
        let iy = idx / nx;
        let ix = idx % nx;
        let spec = AcmeSignalSpec {
            signal: initial.signal,
            amp: th[0],
            j_active: th[1].abs().max(0.2),
            x_pos: th[2],
            y_pos: th[3],
            x_width: th[4].abs().max(0.2),
            y_width: th[5].abs().max(0.2),
            x_passive: passive_x,
            y_passive: passive_y,
            j_hi: initial.j_hi,
        };
        let fx = eval_acme_1d(
            &[x_hz[ix]],
            spec.x_pos,
            spec.x_width,
            spec.j_active,
            &spec.x_passive,
        )[0];
        let fy = eval_acme_1d(
            &[y_hz[iy]],
            spec.y_pos,
            spec.y_width,
            spec.j_active,
            &spec.y_passive,
        )[0];
        spec.amp * fx * fy
    };

    // The cross peak must lie in the region and its lines must fit in it.
    // Without this a noisy region can send J and the widths to infinity.
    let limits = |hz: &[f64]| {
        let lo = hz.iter().copied().fold(f64::INFINITY, f64::min);
        let hi = hz.iter().copied().fold(f64::NEG_INFINITY, f64::max);
        (lo, hi, hi - lo)
    };
    let (x_lo, x_hi, x_span) = limits(x_hz);
    let (y_lo, y_hi, y_span) = limits(y_hz);
    let in_region = |th: &[f64]| {
        th[1].abs() <= x_span.min(y_span)
            && (x_lo..=x_hi).contains(&th[2])
            && (y_lo..=y_hi).contains(&th[3])
            && th[4].abs() <= x_span
            && th[5].abs() <= y_span
    };

    let init_th = vec![
        initial.amp,
        initial.j_active.max(1.0),
        initial.x_pos,
        initial.y_pos,
        initial.x_width.max(1.0),
        initial.y_width.max(1.0),
    ];
    let eps = [1e-3, 1e-3, 1e-3, 1e-3, 1e-3, 1e-3];
    let fit = levenberg_marquardt(&pairs, init_th, 40, |idx_f, th| {
        if !in_region(th) {
            return (f64::NAN, vec![0.0; 6]); // the fitter refuses this step
        }
        let idx = idx_f as usize;
        let base = eval_at(idx, th);
        let mut jac = vec![0.0_f64; 6];
        let mut perturbed = th.to_vec();
        for k in 0..6 {
            let h = eps[k] * th[k].abs().max(1.0);
            perturbed[k] = th[k] + h;
            jac[k] = (eval_at(idx, &perturbed) - base) / h;
            perturbed[k] = th[k];
        }
        (base, jac)
    })?;

    let fitted = AcmeSignalSpec {
        signal: initial.signal,
        amp: fit.params[0],
        j_active: fit.params[1].abs(),
        x_pos: fit.params[2],
        y_pos: fit.params[3],
        x_width: fit.params[4].abs(),
        y_width: fit.params[5].abs(),
        x_passive: passive_x,
        y_passive: passive_y,
        j_hi: initial.j_hi,
    };
    let model_2d = synthesize_acme_2d(x_hz, y_hz, &fitted);
    let residual_2d: Vec<f32> = region.iter().zip(&model_2d).map(|(o, m)| o - m).collect();
    Ok(AcmeFitResult {
        signal: fitted,
        j_active_err: fit.errors[1],
        amp_err: fit.errors[0],
        rms: fit.rmse,
        nx,
        ny,
        model_2d,
        residual_2d,
    })
}

/// Parses an `acme2D.M` `acme.tab` file (`VARS SIGNAL VARNAME ADJUSTABLE VALUE`)
/// into `AcmeSignalSpec` entries and optional summary RMS.
pub fn parse_acme_tab(text: &str) -> Result<(Vec<AcmeSignalSpec>, Option<f64>), CoreError> {
    let table = GdbTable::parse(text)?;
    let sig_col = table
        .column("SIGNAL")
        .ok_or_else(|| CoreError::InvalidTable("acme.tab missing SIGNAL".into()))?;
    let var_col = table
        .column("VARNAME")
        .ok_or_else(|| CoreError::InvalidTable("acme.tab missing VARNAME".into()))?;
    let val_col = table
        .column("VALUE")
        .ok_or_else(|| CoreError::InvalidTable("acme.tab missing VALUE".into()))?;

    let mut by_sig: BTreeMap<i64, AcmeSignalSpec> = BTreeMap::new();
    let mut rms: Option<f64> = None;
    for row in table.rows() {
        let sig = row
            .get(sig_col)
            .and_then(|v| v.as_f64())
            .map(|v| v.round() as i64)
            .unwrap_or(0);
        let name = row.get(var_col).and_then(|v| v.as_str()).unwrap_or("");
        let val = row.get(val_col).and_then(|v| v.as_f64()).unwrap_or(0.0);
        if sig == 0 {
            if name == "rms" {
                rms = Some(val);
            }
            continue;
        }
        let entry = by_sig.entry(sig).or_insert_with(|| AcmeSignalSpec {
            signal: sig,
            j_active: 0.0,
            x_pos: 0.0,
            x_width: 4.0,
            x_passive: [0.0; 3],
            j_hi: 0.0,
            y_pos: 0.0,
            y_width: 4.0,
            y_passive: [0.0; 3],
            amp: 1.0,
        });
        match name {
            "jActive" => entry.j_active = val,
            "xPos" => entry.x_pos = val,
            "xWidth" => entry.x_width = val,
            "xPassive1" => entry.x_passive[0] = val,
            "xPassive2" => entry.x_passive[1] = val,
            "xPassive3" => entry.x_passive[2] = val,
            "jHi" => entry.j_hi = val,
            "yPos" => entry.y_pos = val,
            "yWidth" => entry.y_width = val,
            "yPassive1" => entry.y_passive[0] = val,
            "yPassive2" => entry.y_passive[1] = val,
            "yPassive3" => entry.y_passive[2] = val,
            "amp" => entry.amp = val,
            _ => {}
        }
    }
    Ok((by_sig.into_values().collect(), rms))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_peak(index: i64, ass: &str, x_ppm: f64, y_ppm: f64) -> PeakCoord {
        PeakCoord {
            index,
            x_ppm,
            y_ppm,
            height: 1e5,
            assignment: ass.into(),
            y_err_ppm: 0.001,
        }
    }

    fn options(j_min_hz: f64, j_max_hz: f64, order: IpapOrder) -> IpapPairOptions {
        IpapPairOptions {
            x_tol_ppm: 0.05,
            j_min_hz,
            j_max_hz,
            order,
            max_height_ratio: DEFAULT_HEIGHT_RATIO,
        }
    }

    /// A neighbour 93 Hz on the wrong side was once as good as the partner.
    #[test]
    fn ipap_pairs_all_run_one_way() {
        let obs = 60.818;
        let line = |i, x, y_hz: f64, height| PeakCoord {
            height,
            ..make_peak(i, "None", x, y_hz / obs)
        };
        let sum = [
            line(1, 8.0, 7000.0, 1e5),
            line(2, 8.5, 7100.0, 1e5),
            line(3, 9.0, 7200.0, 1e5),
        ];
        // Peak 2's partner is off in x; a neighbour below it is not.
        let dif = [
            line(1, 8.0, 7095.0, 1e5),
            line(2, 8.51, 7190.0, 1e5),
            line(3, 9.0, 7293.0, 1e5),
            line(4, 8.5, 7005.0, 1e5),
        ];
        for (order, sign) in [(IpapOrder::SumDif, 1.0), (IpapOrder::DifSum, -1.0)] {
            let pairs = pair_ipap_doublets(&sum, &dif, obs, &options(60.0, 130.0, order));
            let got: Vec<_> = pairs.iter().map(|p| (p.sum_index, p.dif_index)).collect();
            assert_eq!(got, [(1, 1), (2, 2), (3, 3)]);
            assert!(pairs.iter().all(|p| p.j_hz * sign > 0.0));
        }
    }

    #[test]
    fn ipap_lines_have_like_heights_unless_assigned_together() {
        let obs = 60.818;
        let sum = [make_peak(1, "None", 8.0, 115.0)];
        let mut dif = [
            PeakCoord {
                height: 5e3,
                ..make_peak(1, "None", 8.0, 115.0 + 95.0 / obs)
            },
            make_peak(2, "None", 8.02, 115.0 + 92.0 / obs),
        ];
        let opts = options(60.0, 130.0, IpapOrder::SumDif);
        // The noise peak fits best in x and J.
        assert_eq!(pair_ipap_doublets(&sum, &dif, obs, &opts)[0].dif_index, 2);
        // Unknown heights exclude nothing.
        dif[0].height = 0.0;
        assert_eq!(pair_ipap_doublets(&sum, &dif, obs, &opts)[0].dif_index, 1);
        // The user's assignment decides over both.
        let sum = [make_peak(1, "A5", 8.0, 115.0)];
        dif[0].height = 1e5;
        dif[1].assignment = "A5".into();
        dif[1].height = 1e4;
        assert_eq!(pair_ipap_doublets(&sum, &dif, obs, &opts)[0].dif_index, 2);
    }

    #[test]
    fn ipap_recovers_j_within_0_01_hz_noise_free_and_both_sign_orders() {
        let obs = 60.818_f64; // 15N at 600 MHz
        let true_js = [91.5, 93.2, 94.8, 92.1, 90.4];
        let mut sum_peaks = Vec::new();
        let mut dif_peaks = Vec::new();
        for (i, &j) in true_js.iter().enumerate() {
            let x = 7.8 + (i as f64) * 0.25;
            let y_mid = 115.0 + (i as f64) * 2.1;
            let half_ppm = (0.5 * j) / obs;
            sum_peaks.push(make_peak(
                i as i64 + 1,
                &format!("A{}", i + 10),
                x,
                y_mid - half_ppm,
            ));
            dif_peaks.push(make_peak(
                i as i64 + 1,
                &format!("A{}", i + 10),
                x,
                y_mid + half_ppm,
            ));
        }

        let pairs_sd = pair_ipap_doublets(
            &sum_peaks,
            &dif_peaks,
            obs,
            &options(70.0, 120.0, IpapOrder::SumDif),
        );
        assert_eq!(pairs_sd.len(), true_js.len());
        for (p, &j) in pairs_sd.iter().zip(&true_js) {
            assert!((p.j_hz - j).abs() < 0.01, "SumDif J={} vs {j}", p.j_hz);
        }

        let pairs_ds = pair_ipap_doublets(
            &sum_peaks,
            &dif_peaks,
            obs,
            &options(70.0, 120.0, IpapOrder::DifSum),
        );
        for (p, &j) in pairs_ds.iter().zip(&true_js) {
            assert!((p.j_hz + j).abs() < 0.01, "DifSum J={} vs -{j}", p.j_hz);
        }
    }

    #[test]
    fn ipap_recovers_j_within_0_5_hz_with_noise_and_computes_rdc() {
        let obs = 60.818_f64;
        let iso_sum = vec![make_peak(1, "V31", 8.42, 118.0 - 46.0 / obs)];
        let iso_dif = vec![make_peak(1, "V31", 8.422, 118.0 + 46.0 / obs + 0.002)];
        let iso = pair_ipap_doublets(
            &iso_sum,
            &iso_dif,
            obs,
            &options(70.0, 120.0, IpapOrder::SumDif),
        );
        assert!((iso[0].j_hz - 92.0).abs() < 0.5);

        let aln_sum = vec![make_peak(1, "V31", 8.42, 118.0 - 52.5 / obs)];
        let aln_dif = vec![make_peak(1, "V31", 8.421, 118.0 + 52.5 / obs)];
        let mut aln = pair_ipap_doublets(
            &aln_sum,
            &aln_dif,
            obs,
            &options(70.0, 130.0, IpapOrder::SumDif),
        );
        compute_rdcs(&mut aln, &iso);
        let rdc = aln[0].rdc_hz.unwrap();
        assert!((rdc - 13.0).abs() < 0.5, "rdc={rdc}");

        let gdb = ipap_rows_to_gdb(&aln).unwrap();
        assert_eq!(gdb.rows().len(), 1);
        assert!(gdb.column("RDC").is_some());
    }

    /// A multiplet split by large passive couplings, fitted from the app's
    /// start values, once sent J and the widths to 1e5 Hz and beyond.
    #[test]
    fn acme_fit_never_leaves_its_region() {
        let x_hz: Vec<f64> = (-20..=20).map(|k| f64::from(k) * 2.2).collect();
        let y_hz: Vec<f64> = (-14..=15).map(|k| f64::from(k) * 4.4).collect();
        for step in 10..20 {
            let truth = AcmeSignalSpec {
                signal: 1,
                j_active: 12.3,
                x_pos: 1.3 * f64::from(step % 5) - 2.6,
                x_width: 10.0 + f64::from(step % 4) * 3.0,
                x_passive: [f64::from(step % 3) * 5.0, 0.0, 0.0],
                j_hi: 12.3,
                y_pos: 2.1 * f64::from(step % 7) - 6.3,
                y_width: 30.0,
                y_passive: [17.0 + f64::from(step % 6) * 3.0, 0.0, 0.0],
                amp: 5.5e6,
            };
            let region = synthesize_acme_2d(&x_hz, &y_hz, &truth);
            let start = AcmeSignalSpec {
                j_active: 7.0,
                x_pos: 0.0,
                y_pos: 0.0,
                x_width: 3.5,
                y_width: 3.5,
                x_passive: [0.0; 3],
                y_passive: [0.0; 3],
                amp: if step % 2 == 0 { 5.5e6 } else { -5.5e6 },
                ..truth
            };
            let s = fit_acme_region(&region, &x_hz, &y_hz, &start)
                .unwrap()
                .signal;
            assert!(s.j_active <= 88.0, "step {step}: {s:?}");
            assert!(
                s.x_width <= 88.0 && s.y_width <= 127.6,
                "step {step}: {s:?}"
            );
        }
    }

    #[test]
    fn acme_cosy_fit_recovers_active_coupling() {
        let x_hz: Vec<f64> = (-12..=12).map(|k| k as f64 * 1.5).collect();
        let y_hz: Vec<f64> = (-12..=12).map(|k| k as f64 * 1.5).collect();
        let truth = AcmeSignalSpec {
            signal: 1,
            j_active: 8.4,
            x_pos: 0.5,
            x_width: 3.2,
            x_passive: [0.0, 0.0, 0.0],
            j_hi: 8.4,
            y_pos: -0.4,
            y_width: 3.2,
            y_passive: [0.0, 0.0, 0.0],
            amp: 120.0,
        };
        let region = synthesize_acme_2d(&x_hz, &y_hz, &truth);
        let guess = AcmeSignalSpec {
            j_active: 7.0,
            x_pos: 0.0,
            y_pos: 0.0,
            x_width: 4.0,
            y_width: 4.0,
            amp: 100.0,
            ..truth.clone()
        };
        let fit = fit_acme_region(&region, &x_hz, &y_hz, &guess).unwrap();
        assert!(
            (fit.signal.j_active - 8.4).abs() < 0.05,
            "j_active={}",
            fit.signal.j_active
        );
        assert!(fit.rms < 1e-2, "rms={}", fit.rms);
    }
}
