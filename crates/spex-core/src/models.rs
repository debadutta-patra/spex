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

/// 1D J-coupled doublet (in-phase `+` or anti-phase `-`) centered at `center`
/// with splitting `j_split` (in the same units as `xs`, e.g. Hz or ppm).
pub fn eval_doublet(
    xs: &[f32],
    center: f64,
    fwhm: f64,
    height: f64,
    j_split: f64,
    anti_phase: bool,
) -> Vec<f32> {
    let half_j = j_split * 0.5;
    let a = eval_lorentzian(xs, center - half_j, fwhm, height * 0.5);
    let b = eval_lorentzian(xs, center + half_j, fwhm, height * 0.5);
    let sign = if anti_phase { -1.0_f32 } else { 1.0_f32 };
    a.into_iter().zip(b).map(|(l, r)| l + sign * r).collect()
}

/// 1D simulated peak lineshape kind (`sim1D`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LineshapeKind {
    Lorentzian,
    Gaussian,
    Voigt,
    Doublet,
}

/// Specification of one simulated 1D peak (`sim1D`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SimPeakSpec {
    pub label: String,
    pub kind: LineshapeKind,
    pub center: f64,
    pub fwhm: f64,
    #[serde(default)]
    pub fwhm_g: f64,
    pub height: f64,
    #[serde(default)]
    pub j_split: f64,
    #[serde(default)]
    pub anti_phase: bool,
}

/// Output of 1D multi-component lineshape simulation (`sim1D`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Sim1DResult {
    pub x: Vec<f32>,
    pub total: Vec<f32>,
    pub components: Vec<Vec<f32>>,
    pub residual: Option<Vec<f32>>,
    pub rms: Option<f64>,
}

/// Evaluates a sum of 1D lineshape components on `xs`, optionally computing
/// the residual and RMS against a `measured` 1D trace of the same length.
pub fn simulate_1d_lineshapes(
    xs: &[f32],
    peaks: &[SimPeakSpec],
    measured: Option<&[f32]>,
) -> Result<Sim1DResult, CoreError> {
    if let Some(m) = measured
        && m.len() != xs.len()
    {
        return Err(CoreError::OutOfBounds(format!(
            "measured trace length {} differs from x length {}",
            m.len(),
            xs.len()
        )));
    }
    let mut total = vec![0.0_f32; xs.len()];
    let mut components = Vec::with_capacity(peaks.len());
    for peak in peaks {
        let comp = match peak.kind {
            LineshapeKind::Lorentzian => eval_lorentzian(xs, peak.center, peak.fwhm, peak.height),
            LineshapeKind::Gaussian => eval_gaussian(xs, peak.center, peak.fwhm, peak.height),
            LineshapeKind::Voigt => {
                let fg = if peak.fwhm_g > 0.0 {
                    peak.fwhm_g
                } else {
                    peak.fwhm
                };
                eval_voigt(xs, peak.center, peak.fwhm, fg, peak.height)
            }
            LineshapeKind::Doublet => eval_doublet(
                xs,
                peak.center,
                peak.fwhm,
                peak.height,
                peak.j_split,
                peak.anti_phase,
            ),
        };
        for (t, &c) in total.iter_mut().zip(&comp) {
            *t += c;
        }
        components.push(comp);
    }
    let (residual, rms) = if let Some(m) = measured {
        let mut res = Vec::with_capacity(xs.len());
        let mut ss = 0.0_f64;
        for (&obs, &sim) in m.iter().zip(&total) {
            let r = obs - sim;
            res.push(r);
            ss += f64::from(r) * f64::from(r);
        }
        let rms_val = if xs.is_empty() {
            0.0
        } else {
            (ss / xs.len() as f64).sqrt()
        };
        (Some(res), Some(rms_val))
    } else {
        (None, None)
    };
    Ok(Sim1DResult {
        x: xs.to_vec(),
        total,
        components,
        residual,
        rms,
    })
}

/// General nonlinear least-squares fit result with parameter standard errors.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParamFit {
    pub params: Vec<f64>,
    pub errors: Vec<f64>,
    pub chi2: f64,
    pub r_squared: f64,
    pub rmse: f64,
}

/// Solves a small dense linear system `A x = b` (`n x n`) via Gaussian
/// elimination with partial pivoting. Returns `None` if singular.
pub(crate) fn solve_linear_system(mut a: Vec<Vec<f64>>, mut b: Vec<f64>) -> Option<Vec<f64>> {
    let n = b.len();
    for col in 0..n {
        let mut pivot_row = col;
        let mut max_val = a[col][col].abs();
        for (row, row_vec) in a.iter().enumerate().skip(col + 1) {
            let v = row_vec[col].abs();
            if v > max_val {
                max_val = v;
                pivot_row = row;
            }
        }
        if max_val <= 1e-30 || !max_val.is_finite() {
            return None;
        }
        if pivot_row != col {
            a.swap(col, pivot_row);
            b.swap(col, pivot_row);
        }
        let pivot = a[col][col];
        for row in (col + 1)..n {
            let factor = a[row][col] / pivot;
            a[row][col] = 0.0;
            for k in (col + 1)..n {
                a[row][k] -= factor * a[col][k];
            }
            b[row] -= factor * b[col];
        }
    }
    let mut x = vec![0.0_f64; n];
    for i in (0..n).rev() {
        let mut sum = b[i];
        for k in (i + 1)..n {
            sum -= a[i][k] * x[k];
        }
        let v = sum / a[i][i];
        if !v.is_finite() {
            return None;
        }
        x[i] = v;
    }
    Some(x)
}

/// Estimates 1-sigma parameter standard errors from the Gauss-Newton normal
/// matrix `J^T J` and residual sum of squares `sse`.
fn parameter_errors_from_jtj(jtj: &[Vec<f64>], sse: f64, n_obs: usize) -> Vec<f64> {
    let p = jtj.len();
    let dof = n_obs.saturating_sub(p).max(1) as f64;
    let s2 = sse / dof;
    let mut errs = vec![0.0_f64; p];
    for j in 0..p {
        let mut rhs = vec![0.0_f64; p];
        rhs[j] = 1.0;
        let mut mat = jtj.to_vec();
        for (i, row) in mat.iter_mut().enumerate() {
            row[i] += 1e-18 * row[i].abs().max(1.0);
        }
        if let Some(col) = solve_linear_system(mat, rhs) {
            let var = (s2 * col[j]).max(0.0);
            errs[j] = if var.is_finite() { var.sqrt() } else { 0.0 };
        }
    }
    errs
}

/// Generic Levenberg-Marquardt nonlinear least-squares solver with analytic
/// value+Jacobian callback.
pub(crate) fn levenberg_marquardt<F>(
    pairs: &[(f64, f64)],
    mut params: Vec<f64>,
    max_iter: usize,
    eval_val_jac: F,
) -> Result<ParamFit, CoreError>
where
    F: Fn(f64, &[f64]) -> (f64, Vec<f64>),
{
    let p = params.len();
    if pairs.len() < p {
        return Err(CoreError::OutOfBounds(format!(
            "fit requires at least {p} finite points, got {}",
            pairs.len()
        )));
    }
    let eval_sse = |theta: &[f64]| -> f64 {
        let mut s = 0.0;
        for &(x, y) in pairs {
            let (pred, _) = eval_val_jac(x, theta);
            if !pred.is_finite() {
                return f64::INFINITY;
            }
            let r = y - pred;
            s += r * r;
        }
        s
    };

    let mut sse = eval_sse(&params);
    let mut lambda = 1e-3_f64;

    for _ in 0..max_iter {
        let mut h = vec![vec![0.0_f64; p]; p];
        let mut g = vec![0.0_f64; p];
        for &(x, y) in pairs {
            let (pred, jac) = eval_val_jac(x, &params);
            if !pred.is_finite() || jac.iter().any(|v| !v.is_finite()) {
                continue;
            }
            let r = y - pred;
            for i in 0..p {
                g[i] += jac[i] * r;
                for j in i..p {
                    h[i][j] += jac[i] * jac[j];
                }
            }
        }
        for i in 0..p {
            for j in 0..i {
                h[i][j] = h[j][i];
            }
        }
        let mut damped = h.clone();
        for (i, row) in damped.iter_mut().enumerate() {
            row[i] += lambda * row[i].abs().max(1e-12);
        }
        let Some(step) = solve_linear_system(damped, g) else {
            lambda = (lambda * 10.0).min(1e12);
            continue;
        };
        let cand: Vec<f64> = params.iter().zip(&step).map(|(a, d)| a + d).collect();
        let cand_sse = eval_sse(&cand);
        if cand_sse.is_finite() && cand_sse < sse {
            let rel = (sse - cand_sse) / sse.max(1e-30);
            params = cand;
            sse = cand_sse;
            lambda = (lambda * 0.3).max(1e-12);
            if rel < 1e-12 {
                break;
            }
        } else {
            lambda = (lambda * 10.0).min(1e12);
            if lambda >= 1e12 {
                break;
            }
        }
    }

    let mut jtj = vec![vec![0.0_f64; p]; p];
    let mut ys = Vec::with_capacity(pairs.len());
    let mut preds = Vec::with_capacity(pairs.len());
    for &(x, y) in pairs {
        let (pred, jac) = eval_val_jac(x, &params);
        ys.push(y);
        preds.push(pred);
        for i in 0..p {
            for j in i..p {
                jtj[i][j] += jac[i] * jac[j];
            }
        }
    }
    for i in 0..p {
        for j in 0..i {
            jtj[i][j] = jtj[j][i];
        }
    }
    let errors = parameter_errors_from_jtj(&jtj, sse, pairs.len());
    let (r_squared, rmse) = goodness_of_fit(&ys, &preds);
    Ok(ParamFit {
        params,
        errors,
        chi2: sse,
        r_squared,
        rmse,
    })
}

/// Fits 2-parameter exponential decay `y(x) = amp * exp(-rate * x)` and returns
/// parameter standard errors and `chi2`.
pub fn fit_exp_decay_2p_with_errors(xs: &[f32], ys: &[f32]) -> Result<ParamFit, CoreError> {
    let pairs = collect_finite_pairs(xs, ys)?;
    let init = fit_exp_decay_2p(xs, ys)?;
    let x_scale = pairs
        .iter()
        .map(|(x, _)| x.abs())
        .fold(0.0_f64, f64::max)
        .max(1.0);
    let mut fit = levenberg_marquardt(&pairs, vec![init.amp, init.rate * x_scale], 40, |x, th| {
        let xn = x / x_scale;
        let e = (-th[1] * xn).exp();
        (th[0] * e, vec![e, -th[0] * xn * e])
    })?;
    fit.params[1] /= x_scale;
    fit.errors[1] /= x_scale;
    Ok(fit)
}

/// Fits 3-parameter exponential decay `y(x) = amp * exp(-rate * x) + offset`.
pub fn fit_exp_decay_3p(xs: &[f32], ys: &[f32]) -> Result<ParamFit, CoreError> {
    let pairs = collect_finite_pairs(xs, ys)?;
    if pairs.len() < 3 {
        return Err(CoreError::OutOfBounds(
            "3-parameter exponential fit requires at least 3 finite points".into(),
        ));
    }
    let x_scale = pairs
        .iter()
        .map(|(x, _)| x.abs())
        .fold(0.0_f64, f64::max)
        .max(1.0);
    let (y_first, y_last) = (pairs[0].1, pairs[pairs.len() - 1].1);
    let offset0 = y_last * 0.5;
    let amp0 = (y_first - offset0).max(1e-6);
    let rate0 = fit_exp_decay_2p(xs, ys)
        .map(|f| f.rate.clamp(1e-6 / x_scale, 20.0 / x_scale))
        .unwrap_or(1.0 / x_scale);
    let mut fit =
        levenberg_marquardt(&pairs, vec![amp0, rate0 * x_scale, offset0], 60, |x, th| {
            let xn = x / x_scale;
            let e = (-th[1] * xn).exp();
            (th[0] * e + th[2], vec![e, -th[0] * xn * e, 1.0])
        })?;
    fit.params[1] /= x_scale;
    fit.errors[1] /= x_scale;
    Ok(fit)
}

/// Fits 3-parameter exponential recovery `y(x) = plateau - amp * exp(-rate * x)`.
pub fn fit_exp_recovery_3p(xs: &[f32], ys: &[f32]) -> Result<ParamFit, CoreError> {
    let pairs = collect_finite_pairs(xs, ys)?;
    if pairs.len() < 3 {
        return Err(CoreError::OutOfBounds(
            "3-parameter recovery fit requires at least 3 finite points".into(),
        ));
    }
    let x_scale = pairs
        .iter()
        .map(|(x, _)| x.abs())
        .fold(0.0_f64, f64::max)
        .max(1.0);
    let plateau0 = pairs
        .iter()
        .map(|(_, y)| *y)
        .fold(f64::NEG_INFINITY, f64::max);
    let amp0 = (plateau0 - pairs[0].1).max(1e-6);
    let mut fit = levenberg_marquardt(&pairs, vec![amp0, 1.0, plateau0], 60, |x, th| {
        let xn = x / x_scale;
        let e = (-th[1] * xn).exp();
        (th[2] - th[0] * e, vec![-e, th[0] * xn * e, 1.0])
    })?;
    fit.params[1] /= x_scale;
    fit.errors[1] /= x_scale;
    Ok(fit)
}

/// Fits 4-parameter bi-exponential decay
/// `y(x) = amp1 * exp(-rate1 * x) + amp2 * exp(-rate2 * x)`.
pub fn fit_biexp_decay_4p(xs: &[f32], ys: &[f32]) -> Result<ParamFit, CoreError> {
    let pairs = collect_finite_pairs(xs, ys)?;
    if pairs.len() < 4 {
        return Err(CoreError::OutOfBounds(
            "4-parameter bi-exponential fit requires at least 4 finite points".into(),
        ));
    }
    let x_scale = pairs
        .iter()
        .map(|(x, _)| x.abs())
        .fold(0.0_f64, f64::max)
        .max(1.0);
    let base = fit_exp_decay_2p(xs, ys).unwrap_or(ExpDecayFit {
        amp: pairs[0].1,
        rate: 1.0 / x_scale,
        r_squared: 0.0,
        rmse: 0.0,
    });
    let r_base = (base.rate * x_scale).clamp(0.1, 10.0);
    let mut fit = levenberg_marquardt(
        &pairs,
        vec![base.amp * 0.6, r_base * 0.4, base.amp * 0.4, r_base * 2.5],
        80,
        |x, th| {
            let xn = x / x_scale;
            let e1 = (-th[1] * xn).exp();
            let e2 = (-th[3] * xn).exp();
            (
                th[0] * e1 + th[2] * e2,
                vec![e1, -th[0] * xn * e1, e2, -th[2] * xn * e2],
            )
        },
    )?;
    fit.params[1] /= x_scale;
    fit.errors[1] /= x_scale;
    fit.params[3] /= x_scale;
    fit.errors[3] /= x_scale;
    Ok(fit)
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
