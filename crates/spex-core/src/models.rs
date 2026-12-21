//! Native quantitative NMR curve models and quick XY overlay fitters
//! (`docs/specs/P3_FITTING_VIEWERS.md` §2 & `P3-01`).
//!
//! Pure Rust (no `std::fs` or `memmap2`) so the exact same evaluators and
//! fitters run both natively in `spex-service` and in the browser via
//! `@spex/dsp-wasm`.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::CoreError;

// ---- Dense curve evaluators -------------------------------------------------

/// Linear model: `y(x) = intercept + slope * x`.
pub fn eval_linear(xs: &[f32], intercept: f64, slope: f64) -> Vec<f32> {
    xs.iter()
        .map(|&x| (intercept + slope * f64::from(x)) as f32)
        .collect()
}

/// 2-parameter exponential decay: `y(x) = amp * exp(-rate * x)`.
pub fn eval_exp_decay_2p(xs: &[f32], amp: f64, rate: f64) -> Vec<f32> {
    xs.iter()
        .map(|&x| (amp * (-rate * f64::from(x)).exp()) as f32)
        .collect()
}

/// 3-parameter exponential decay: `y(x) = amp * exp(-rate * x) + offset`.
pub fn eval_exp_decay_3p(xs: &[f32], amp: f64, rate: f64, offset: f64) -> Vec<f32> {
    xs.iter()
        .map(|&x| (amp * (-rate * f64::from(x)).exp() + offset) as f32)
        .collect()
}

/// 3-parameter exponential recovery (saturation / inversion recovery):
/// `y(x) = plateau - amp * exp(-rate * x)`.
pub fn eval_exp_recovery_3p(xs: &[f32], amp: f64, rate: f64, plateau: f64) -> Vec<f32> {
    xs.iter()
        .map(|&x| (plateau - amp * (-rate * f64::from(x)).exp()) as f32)
        .collect()
}

/// Stejskal-Tanner DOSY diffusion decay: `y(b) = amp * exp(-diff_coeff * b)`.
pub fn eval_stejskal_tanner(bs: &[f32], amp: f64, diff_coeff: f64) -> Vec<f32> {
    eval_exp_decay_2p(bs, amp, diff_coeff)
}

/// Lorentzian lineshape peak-normalized to `height` with full-width at
/// half-maximum `fwhm`.
pub fn eval_lorentzian(xs: &[f32], center: f64, fwhm: f64, height: f64) -> Vec<f32> {
    let gamma = (fwhm.abs() * 0.5).max(1e-12);
    let g2 = gamma * gamma;
    xs.iter()
        .map(|&x| {
            let dx = f64::from(x) - center;
            (height * g2 / (dx * dx + g2)) as f32
        })
        .collect()
}

/// Gaussian lineshape peak-normalized to `height` with full-width at
/// half-maximum `fwhm`.
pub fn eval_gaussian(xs: &[f32], center: f64, fwhm: f64, height: f64) -> Vec<f32> {
    let w = fwhm.abs().max(1e-12);
    let k = -4.0 * std::f64::consts::LN_2 / (w * w);
    xs.iter()
        .map(|&x| {
            let dx = f64::from(x) - center;
            (height * (k * dx * dx).exp()) as f32
        })
        .collect()
}

/// Thompson-Cox-Hastings pseudo-Voigt lineshape peak-normalized to `height`.
pub fn eval_voigt(xs: &[f32], center: f64, fwhm_l: f64, fwhm_g: f64, height: f64) -> Vec<f32> {
    let fl = fwhm_l.abs();
    let fg = fwhm_g.abs();
    let f5 = fg.powi(5)
        + 2.69269 * fg.powi(4) * fl
        + 2.42843 * fg.powi(3) * fl.powi(2)
        + 4.47163 * fg.powi(2) * fl.powi(3)
        + 0.07842 * fg * fl.powi(4)
        + fl.powi(5);
    let f = f5.powf(0.2).max(1e-12);
    let ratio = fl / f;
    let eta = (1.36603 * ratio - 0.47719 * ratio.powi(2) + 0.11116 * ratio.powi(3)).clamp(0.0, 1.0);
    let gamma = f * 0.5;
    let g2 = gamma * gamma;
    let k_g = -4.0 * std::f64::consts::LN_2 / (f * f);
    xs.iter()
        .map(|&x| {
            let dx = f64::from(x) - center;
            let lor = g2 / (dx * dx + g2);
            let gau = (k_g * dx * dx).exp();
            (height * (eta * lor + (1.0 - eta) * gau)) as f32
        })
        .collect()
}

// ---- Quick XY overlay fitters (P3-01) ---------------------------------------

/// Result of an ordinary least-squares linear fit `y = intercept + slope * x`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinearFit {
    pub intercept: f64,
    pub slope: f64,
    pub r_squared: f64,
    pub rmse: f64,
}

/// Result of a 2-parameter exponential decay fit `y = amp * exp(-rate * x)`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExpDecayFit {
    pub amp: f64,
    pub rate: f64,
    pub r_squared: f64,
    pub rmse: f64,
}

/// Simple overlay fit kind offered in `PlotTabWorkspace`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum XyFitKind {
    Linear,
    Exponential,
}

/// Fitted parameters and dense evaluated curve for an XY plot overlay.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct XyFitOverlay {
    pub kind: XyFitKind,
    pub params: BTreeMap<String, f64>,
    pub equation: String,
    pub r_squared: f64,
    pub rmse: f64,
    pub curve_y: Vec<f32>,
}

fn collect_finite_pairs(xs: &[f32], ys: &[f32]) -> Result<Vec<(f64, f64)>, CoreError> {
    if xs.len() != ys.len() {
        return Err(CoreError::OutOfBounds(format!(
            "x and y differ in length: {} vs {}",
            xs.len(),
            ys.len()
        )));
    }
    let pairs: Vec<(f64, f64)> = xs
        .iter()
        .zip(ys)
        .filter_map(|(&x, &y)| {
            let (xf, yf) = (f64::from(x), f64::from(y));
            (xf.is_finite() && yf.is_finite()).then_some((xf, yf))
        })
        .collect();
    if pairs.len() < 2 {
        return Err(CoreError::OutOfBounds(
            "fit requires at least 2 finite (x, y) pairs".into(),
        ));
    }
    Ok(pairs)
}

fn goodness_of_fit(ys: &[f64], preds: &[f64]) -> (f64, f64) {
    let n = ys.len() as f64;
    let mean_y = ys.iter().sum::<f64>() / n;
    let mut ss_res = 0.0;
    let mut ss_tot = 0.0;
    for (&y, &p) in ys.iter().zip(preds) {
        let r = y - p;
        ss_res += r * r;
        let d = y - mean_y;
        ss_tot += d * d;
    }
    let rmse = (ss_res / n).sqrt();
    let r_squared = if ss_tot > 0.0 {
        1.0 - ss_res / ss_tot
    } else if ss_res == 0.0 {
        1.0
    } else {
        0.0
    };
    (r_squared, rmse)
}

/// Fits `y = intercept + slope * x` by ordinary least squares, ignoring
/// non-finite pairs.
pub fn fit_linear(xs: &[f32], ys: &[f32]) -> Result<LinearFit, CoreError> {
    let pairs = collect_finite_pairs(xs, ys)?;
    let n = pairs.len() as f64;
    let mean_x = pairs.iter().map(|(x, _)| *x).sum::<f64>() / n;
    let mean_y = pairs.iter().map(|(_, y)| *y).sum::<f64>() / n;
    let mut sxx = 0.0;
    let mut sxy = 0.0;
    for &(x, y) in &pairs {
        let dx = x - mean_x;
        sxx += dx * dx;
        sxy += dx * (y - mean_y);
    }
    if sxx <= 0.0 || !sxx.is_finite() {
        return Err(CoreError::OutOfBounds(
            "linear fit requires at least two distinct x values".into(),
        ));
    }
    let slope = sxy / sxx;
    let intercept = mean_y - slope * mean_x;
    let ys_f64: Vec<f64> = pairs.iter().map(|(_, y)| *y).collect();
    let preds: Vec<f64> = pairs.iter().map(|(x, _)| intercept + slope * x).collect();
    let (r_squared, rmse) = goodness_of_fit(&ys_f64, &preds);
    Ok(LinearFit {
        intercept,
        slope,
        r_squared,
        rmse,
    })
}

/// Fits `y = amp * exp(-rate * x)` using `y^2`-weighted log-linear
/// initialization followed by damped Gauss-Newton / Levenberg-Marquardt
/// nonlinear least squares directly on `(x, y)`.
pub fn fit_exp_decay_2p(xs: &[f32], ys: &[f32]) -> Result<ExpDecayFit, CoreError> {
    let pairs = collect_finite_pairs(xs, ys)?;
    let pos_count = pairs.iter().filter(|(_, y)| *y > 0.0).count();
    let neg_count = pairs.iter().filter(|(_, y)| *y < 0.0).count();
    let sign = if pos_count >= neg_count { 1.0 } else { -1.0 };

    let same_sign: Vec<(f64, f64)> = pairs
        .iter()
        .filter_map(|&(x, y)| {
            let ys_val = sign * y;
            (ys_val > 0.0).then_some((x, ys_val))
        })
        .collect();
    if same_sign.len() < 2 {
        return Err(CoreError::OutOfBounds(
            "exponential fit requires at least 2 same-sign non-zero y values".into(),
        ));
    }

    // Weighted log-linear initial guess (weights = y^2 to avoid noise bias at small y).
    let mut sw = 0.0;
    let mut swx = 0.0;
    let mut swl = 0.0;
    let mut swxx = 0.0;
    let mut swxl = 0.0;
    for &(x, y) in &same_sign {
        let w = y * y;
        let ly = y.ln();
        sw += w;
        swx += w * x;
        swl += w * ly;
        swxx += w * x * x;
        swxl += w * x * ly;
    }
    let denom = sw * swxx - swx * swx;
    if denom.abs() <= 1e-30 || !denom.is_finite() {
        return Err(CoreError::OutOfBounds(
            "exponential fit requires at least two distinct x values".into(),
        ));
    }
    let mut rate = -(sw * swxl - swx * swl) / denom;
    let ln_a = (swl + rate * swx) / sw;
    let mut amp = sign * ln_a.exp();

    // Scale x by x_scale for numerical conditioning during Levenberg-Marquardt.
    let x_scale = pairs
        .iter()
        .map(|(x, _)| x.abs())
        .fold(0.0_f64, f64::max)
        .max(1.0);
    let mut rate_s = rate * x_scale;

    let eval_sse = |a: f64, rs: f64| -> f64 {
        let mut s = 0.0;
        for &(x, y) in &pairs {
            let e = (-rs * (x / x_scale)).exp();
            let r = y - a * e;
            s += r * r;
        }
        s
    };

    let mut sse = eval_sse(amp, rate_s);
    let mut lambda = 1e-3_f64;

    for _ in 0..40 {
        let mut h00 = 0.0;
        let mut h01 = 0.0;
        let mut h11 = 0.0;
        let mut g0 = 0.0;
        let mut g1 = 0.0;
        for &(x, y) in &pairs {
            let xs_norm = x / x_scale;
            let e = (-rate_s * xs_norm).exp();
            if !e.is_finite() {
                continue;
            }
            let r = y - amp * e;
            // J = [df/da, df/d(rate_s)] = [e, -amp * xs_norm * e]
            let j0 = e;
            let j1 = -amp * xs_norm * e;
            h00 += j0 * j0;
            h01 += j0 * j1;
            h11 += j1 * j1;
            g0 += j0 * r;
            g1 += j1 * r;
        }
        let d00 = h00 + lambda * h00.max(1e-12);
        let d11 = h11 + lambda * h11.max(1e-12);
        let det = d00 * d11 - h01 * h01;
        if det.abs() <= 1e-30 || !det.is_finite() {
            break;
        }
        let da = (d11 * g0 - h01 * g1) / det;
        let drs = (d00 * g1 - h01 * g0) / det;
        let cand_a = amp + da;
        let cand_rs = rate_s + drs;
        let cand_sse = eval_sse(cand_a, cand_rs);
        if cand_sse.is_finite() && cand_sse < sse {
            let rel = (sse - cand_sse) / sse.max(1e-30);
            amp = cand_a;
            rate_s = cand_rs;
            sse = cand_sse;
            lambda = (lambda * 0.3).max(1e-12);
            if rel < 1e-12 && da.abs() <= 1e-10 * amp.abs().max(1.0) {
                break;
            }
        } else {
            lambda = (lambda * 10.0).min(1e12);
        }
    }

    rate = rate_s / x_scale;
    if !amp.is_finite() || !rate.is_finite() {
        return Err(CoreError::OutOfBounds(
            "exponential fit failed to converge to finite parameters".into(),
        ));
    }

    let ys_f64: Vec<f64> = pairs.iter().map(|(_, y)| *y).collect();
    let preds: Vec<f64> = pairs.iter().map(|(x, _)| amp * (-rate * x).exp()).collect();
    let (r_squared, rmse) = goodness_of_fit(&ys_f64, &preds);
    Ok(ExpDecayFit {
        amp,
        rate,
        r_squared,
        rmse,
    })
}

/// Fits a quick XY overlay (`linear` or `exponential`) to `(xs, ys)` and
/// evaluates the smooth curve at `sample_xs`.
pub fn fit_xy_overlay(
    kind: XyFitKind,
    xs: &[f32],
    ys: &[f32],
    sample_xs: &[f32],
) -> Result<XyFitOverlay, CoreError> {
    match kind {
        XyFitKind::Linear => {
            let fit = fit_linear(xs, ys)?;
            let mut params = BTreeMap::new();
            params.insert("intercept".into(), fit.intercept);
            params.insert("slope".into(), fit.slope);
            let equation = format!("y = {:.4} + {:.4}·x", fit.intercept, fit.slope);
            let curve_y = eval_linear(sample_xs, fit.intercept, fit.slope);
            Ok(XyFitOverlay {
                kind,
                params,
                equation,
                r_squared: fit.r_squared,
                rmse: fit.rmse,
                curve_y,
            })
        }
        XyFitKind::Exponential => {
            let fit = fit_exp_decay_2p(xs, ys)?;
            let mut params = BTreeMap::new();
            params.insert("amp".into(), fit.amp);
            params.insert("rate".into(), fit.rate);
            let equation = format!("y = {:.4}·exp(-{:.5}·x)", fit.amp, fit.rate);
            let curve_y = eval_exp_decay_2p(sample_xs, fit.amp, fit.rate);
            Ok(XyFitOverlay {
                kind,
                params,
                equation,
                r_squared: fit.r_squared,
                rmse: fit.rmse,
                curve_y,
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn evaluators_match_closed_forms() {
        let xs = [0.0_f32, 1.0, 2.0];
        let lin = eval_linear(&xs, 2.5, -1.5);
        assert!((lin[0] - 2.5).abs() < 1e-6);
        assert!((lin[2] - (-0.5)).abs() < 1e-6);

        let exp2 = eval_exp_decay_2p(&xs, 100.0, 0.5);
        assert!((exp2[0] - 100.0).abs() < 1e-5);
        assert!((exp2[2] - (100.0 * (-1.0_f64).exp()) as f32).abs() < 1e-4);

        let exp3 = eval_exp_decay_3p(&xs, 80.0, 1.0, 20.0);
        assert!((exp3[0] - 100.0).abs() < 1e-5);

        let rec = eval_exp_recovery_3p(&xs, 100.0, 1.0, 100.0);
        assert!(rec[0].abs() < 1e-5);
        assert!((rec[1] - (100.0 * (1.0 - (-1.0_f64).exp())) as f32).abs() < 1e-4);

        let st = eval_stejskal_tanner(&xs, 50.0, 0.25);
        assert_eq!(st, eval_exp_decay_2p(&xs, 50.0, 0.25));

        let lor = eval_lorentzian(&[5.0, 6.0], 5.0, 2.0, 10.0);
        assert!((lor[0] - 10.0).abs() < 1e-5);
        assert!((lor[1] - 5.0).abs() < 1e-5);

        let gau = eval_gaussian(&[5.0, 6.0], 5.0, 2.0, 10.0);
        assert!((gau[0] - 10.0).abs() < 1e-5);
        assert!((gau[1] - 5.0).abs() < 1e-5);

        let voigt = eval_voigt(&[5.0, 6.0], 5.0, 2.0, 2.0, 10.0);
        assert!((voigt[0] - 10.0).abs() < 1e-5);
        assert!(voigt[1] > 5.0 && voigt[1] < 10.0);
        // Pure limits match Lorentzian and Gaussian closed forms.
        let v_lor = eval_voigt(&[5.0, 6.0], 5.0, 2.0, 0.0, 10.0);
        assert!((v_lor[1] - 5.0).abs() < 1e-4);
        let v_gau = eval_voigt(&[5.0, 6.0], 5.0, 0.0, 2.0, 10.0);
        assert!((v_gau[1] - 5.0).abs() < 1e-4);
    }

    #[test]
    fn linear_fit_recovers_line_and_skips_nans() {
        let xs = [0.0, 1.0, 2.0, 3.0, f32::NAN, 4.0];
        let ys = [3.0, 5.5, 8.0, 10.5, 99.0, 13.0];
        let fit = fit_linear(&xs, &ys).unwrap();
        assert!((fit.intercept - 3.0).abs() < 1e-6);
        assert!((fit.slope - 2.5).abs() < 1e-6);
        assert!((fit.r_squared - 1.0).abs() < 1e-12);
        assert!(fit.rmse < 1e-6);
    }

    #[test]
    fn exponential_fit_recovers_decay_parameters() {
        let xs: Vec<f32> = [10.0, 40.0, 80.0, 150.0, 250.0, 400.0, 600.0, 850.0, 1150.0]
            .into_iter()
            .collect();
        let ys = eval_exp_decay_2p(&xs, 1000.0, 0.00145);
        let fit = fit_exp_decay_2p(&xs, &ys).unwrap();
        assert!((fit.amp - 1000.0).abs() < 1e-2, "amp={}", fit.amp);
        assert!((fit.rate - 0.00145).abs() < 1e-6, "rate={}", fit.rate);
        assert!(fit.r_squared > 0.999999);
    }

    #[test]
    fn fit_xy_overlay_rejects_degenerate_inputs() {
        assert!(fit_xy_overlay(XyFitKind::Linear, &[1.0], &[2.0], &[1.0]).is_err());
        assert!(fit_xy_overlay(XyFitKind::Linear, &[1.0, 1.0], &[2.0, 3.0], &[1.0]).is_err());
        assert!(fit_xy_overlay(XyFitKind::Exponential, &[0.0, 1.0], &[0.0, 0.0], &[0.5]).is_err());
    }
}
