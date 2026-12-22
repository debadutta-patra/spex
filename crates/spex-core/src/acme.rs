//! COSY multiplets fitted with the signal model of NMRPipe's ACME
//! (`acme2D.M`): the time-domain signal, its window, and its transform, so
//! the amplitude is on the data's own scale and can be held at the value
//! measured on the diagonal (Delaglio, Wu and Bax, J. Magn. Reson. 149, 276).

use std::f64::consts::PI;

use serde::{Deserialize, Serialize};

use crate::CoreError;
use crate::coupling::{AcmeFitResult, AcmeSignalSpec};
use crate::models::solve_linear_system;

/// How an axis was sampled and windowed before its Fourier transform, from
/// the header (`NDAPOD`, `NDSW`, `NDFTSIZE`, `NDAPODCODE`, `NDAPODQ1`–`Q3`).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimeDomain {
    /// Valid time-domain points.
    pub points: u32,
    /// Sweep width of the whole transform (Hz), before any `EXT`.
    pub sw_hz: f64,
    /// `NDAPODCODE`: 0 none, 1 SP, 2 EM, 3 GM, 7 GMB; others are refused.
    pub window: u32,
    pub q1: f64,
    pub q2: f64,
    pub q3: f64,
}

/// What to fit, and what to hold.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcmeOptions {
    pub x: TimeDomain,
    pub y: TimeDomain,
    /// Active coupling to start from (Hz).
    pub j_start: f64,
    /// Amplitude to hold; `None` fits it.
    pub amplitude: Option<f64>,
    /// Fit a diagonal peak (absorptive, no active coupling) to measure the
    /// amplitude, as `ACME -diag`.
    pub diagonal: bool,
}

const MAX_TD: u32 = 65_536;
/// Largest passive coupling tried (Hz).
const MAX_PASSIVE: f64 = 40.0;
/// Narrowest line (Hz).
const MIN_WIDTH: f64 = 0.2;
const MIN_J: f64 = 0.2;

impl TimeDomain {
    /// The window at every acquired point, as `nmrPipe` applies it.
    fn window_values(&self) -> Result<Vec<f64>, CoreError> {
        if self.points < 2 || self.points > MAX_TD || !(self.sw_hz.is_finite() && self.sw_hz > 0.0)
        {
            return Err(CoreError::Unsupported(format!(
                "cannot model {} time-domain points over {} Hz",
                self.points, self.sw_hz
            )));
        }
        let n = f64::from(self.points);
        let (q1, q2, q3, sw) = (self.q1, self.q2, self.q3, self.sw_hz);
        let f: Box<dyn Fn(f64) -> f64> = match self.window {
            0 => Box::new(|_| 1.0),
            1 => Box::new(move |t| (PI * (q1 + (q2 - q1) * t / (n - 1.0))).sin().powf(q3)),
            2 => Box::new(move |t| (-PI * q1 * t / sw).exp()),
            3 => Box::new(move |t| {
                let g = PI / (2.0 * 2f64.ln().sqrt()) * q2 * (q3 * (n - 1.0) - t) / sw;
                (PI * q1 * t / sw - g * g).exp()
            }),
            7 => Box::new(move |t| {
                let a = PI * q1 / sw;
                (-a * t + a / (2.0 * q2 * n) * t * t).exp()
            }),
            code => {
                return Err(CoreError::Unsupported(format!(
                    "the COSY model knows the windows SP, EM, GM and GMB, not code {code}"
                )));
            }
        };
        let mut w: Vec<f64> = (0..self.points).map(|t| f(f64::from(t))).collect();
        w[0] *= 0.25; // acme2D.M halves the first point twice
        if w.iter().any(|v| !v.is_finite()) {
            return Err(CoreError::Unsupported("the window is not finite".into()));
        }
        Ok(w)
    }
}

/// One axis of a multiplet: value and derivatives at each region point.
struct Profile {
    v: Vec<f64>,
    d_pos: Vec<f64>,
    d_width: Vec<f64>,
    d_j: Vec<f64>,
    d_passive: Vec<f64>,
}

struct Axis<'a> {
    hz: &'a [f64],
    sw: f64,
    window: Vec<f64>,
    lo: f64,
    hi: f64,
}

impl<'a> Axis<'a> {
    fn new(hz: &'a [f64], td: &TimeDomain) -> Result<Self, CoreError> {
        let lo = hz.iter().copied().fold(f64::INFINITY, f64::min);
        let hi = hz.iter().copied().fold(f64::NEG_INFINITY, f64::max);
        if !(lo.is_finite() && hi.is_finite() && hi > lo) {
            return Err(CoreError::OutOfBounds("the region has no width".into()));
        }
        Ok(Self {
            hz,
            sw: td.sw_hz,
            window: td.window_values()?,
            lo,
            hi,
        })
    }

    /// `active`: `None` on the diagonal (absorptive), else the active J.
    fn profile(&self, pos: f64, width: f64, active: Option<f64>, passive: f64) -> Profile {
        let step = PI / self.sw;
        let n = self.window.len();
        // Signal and its derivatives by width, J and passive J, per point.
        let mut sig: Vec<[f64; 4]> = Vec::with_capacity(n);
        for (t, w) in self.window.iter().enumerate() {
            let pt = step * t as f64;
            let env = w * (-width * pt).exp();
            let (a, da) = active.map_or((1.0, 0.0), |j| {
                let (s, c) = (j * pt).sin_cos();
                (s, pt * c)
            });
            let (ps, pc) = (passive * pt).sin_cos();
            let s = env * a * pc;
            sig.push([s, -pt * s, env * da * pc, -env * a * pt * ps]);
        }
        let m = self.hz.len();
        let mut p = Profile {
            v: Vec::with_capacity(m),
            d_pos: Vec::with_capacity(m),
            d_width: Vec::with_capacity(m),
            d_j: Vec::with_capacity(m),
            d_passive: Vec::with_capacity(m),
        };
        for &hz in self.hz {
            let (ds, dc) = (2.0 * step * (hz - pos)).sin_cos();
            let (mut s, mut c) = (0.0_f64, 1.0_f64);
            let mut sum = [0.0_f64; 5];
            for (t, q) in sig.iter().enumerate() {
                // Antiphase lines are absorptive in the sine transform.
                let (k, dk) = if active.is_some() { (s, c) } else { (c, -s) };
                sum[0] += q[0] * k;
                sum[1] += q[1] * k;
                sum[2] += q[2] * k;
                sum[3] += q[3] * k;
                sum[4] -= q[0] * dk * 2.0 * step * t as f64;
                (s, c) = (s * dc + c * ds, c * dc - s * ds);
            }
            p.v.push(sum[0]);
            p.d_width.push(sum[1]);
            p.d_j.push(sum[2]);
            p.d_passive.push(sum[3]);
            p.d_pos.push(sum[4]);
        }
        p
    }
}

/// J, X position, width, passive J, Y position, width, passive J, amplitude.
type Params = [f64; 8];
const AMP: usize = 7;

struct Problem<'a> {
    data: &'a [f64],
    x: Axis<'a>,
    y: Axis<'a>,
    diagonal: bool,
    free: [bool; 8],
    lo: Params,
    hi: Params,
}

struct Eval {
    sse: f64,
    h: Vec<Vec<f64>>,
    g: Vec<f64>,
    x: Profile,
    y: Profile,
}

impl Problem<'_> {
    fn profiles(&self, q: &Params) -> (Profile, Profile) {
        let j = (!self.diagonal).then_some(q[0]);
        (
            self.x.profile(q[1], q[2], j, q[3]),
            self.y.profile(q[4], q[5], j, q[6]),
        )
    }

    fn eval(&self, q: &Params) -> Eval {
        let (x, y) = self.profiles(q);
        let a = q[AMP];
        let mut h = vec![vec![0.0; 8]; 8];
        let mut g = vec![0.0; 8];
        let mut sse = 0.0;
        let nx = x.v.len();
        for (iy, row) in self.data.chunks_exact(nx).enumerate() {
            for (ix, &d) in row.iter().enumerate() {
                let (vx, vy) = (x.v[ix], y.v[iy]);
                let r = d - a * vx * vy;
                sse += r * r;
                let jac = [
                    a * (x.d_j[ix] * vy + vx * y.d_j[iy]),
                    a * x.d_pos[ix] * vy,
                    a * x.d_width[ix] * vy,
                    a * x.d_passive[ix] * vy,
                    a * vx * y.d_pos[iy],
                    a * vx * y.d_width[iy],
                    a * vx * y.d_passive[iy],
                    vx * vy,
                ];
                for i in 0..8 {
                    g[i] += jac[i] * r;
                    for k in i..8 {
                        h[i][k] += jac[i] * jac[k];
                    }
                }
            }
        }
        for i in 0..8 {
            for k in 0..i {
                h[i][k] = h[k][i];
            }
        }
        Eval { sse, h, g, x, y }
    }

    /// Parameters the data can move from `q`: free, not pushed against a
    /// limit, and with an effect (a passive J of exactly 0 has none).
    fn movable(&self, q: &Params, e: &Eval) -> Vec<usize> {
        (0..8)
            .filter(|&i| {
                self.free[i]
                    && e.h[i][i] > 0.0
                    && !(q[i] <= self.lo[i] && e.g[i] <= 0.0)
                    && !(q[i] >= self.hi[i] && e.g[i] >= 0.0)
            })
            .collect()
    }

    /// Bounded Levenberg–Marquardt.
    fn minimize(&self, mut q: Params, iterations: usize) -> (Params, Eval) {
        let mut e = self.eval(&q);
        let mut lambda = 1e-2_f64;
        for _ in 0..iterations {
            let set = self.movable(&q, &e);
            let sub: Vec<Vec<f64>> = set
                .iter()
                .map(|&i| {
                    set.iter()
                        .map(|&k| e.h[i][k] * if i == k { 1.0 + lambda } else { 1.0 })
                        .collect()
                })
                .collect();
            // Scaled to a unit diagonal: amplitude and Hz differ by 1e6.
            let scale: Vec<f64> = set.iter().map(|&i| e.h[i][i].sqrt()).collect();
            let sub = sub
                .iter()
                .enumerate()
                .map(|(i, r)| {
                    r.iter()
                        .enumerate()
                        .map(|(k, v)| v / (scale[i] * scale[k]))
                        .collect()
                })
                .collect();
            let rhs = set.iter().zip(&scale).map(|(&i, s)| e.g[i] / s).collect();
            let next = solve_linear_system(sub, rhs).map(|step| {
                let mut c = q;
                for ((&i, d), s) in set.iter().zip(&step).zip(&scale) {
                    c[i] = (q[i] + d / s).clamp(self.lo[i], self.hi[i]);
                }
                c
            });
            let better = next.and_then(|c| {
                let t = self.eval(&c);
                (t.sse < e.sse).then_some((c, t))
            });
            if let Some((c, t)) = better {
                let gain = (e.sse - t.sse) / e.sse.max(f64::MIN_POSITIVE);
                (q, e) = (c, t);
                lambda = (lambda * 0.2).max(1e-12);
                if gain < 1e-10 {
                    break;
                }
            } else {
                lambda *= 10.0;
                if lambda > 1e10 {
                    break;
                }
            }
        }
        (q, e)
    }

    /// Best amplitude for the shape at `q`: the model is linear in it.
    fn set_amplitude(&self, q: &mut Params) {
        let (x, y) = self.profiles(q);
        let (mut num, mut den) = (0.0, 0.0);
        for (row, vy) in self.data.chunks_exact(x.v.len()).zip(&y.v) {
            for (d, vx) in row.iter().zip(&x.v) {
                num += d * vx * vy;
                den += (vx * vy).powi(2);
            }
        }
        if den > 0.0 {
            q[AMP] = num / den;
        }
    }
}

/// Fits one COSY cross peak (or, with `diagonal`, one diagonal peak) in a
/// region (`ny × nx`, row-major) with one passive coupling per axis. Widths
/// are in true Hz; `acme2D.M` prints them multiplied by `NDFTSIZE / NDAPOD`.
pub fn fit_acme_multiplet(
    region: &[f32],
    x_hz: &[f64],
    y_hz: &[f64],
    options: &AcmeOptions,
) -> Result<AcmeFitResult, CoreError> {
    let (nx, ny) = (x_hz.len(), y_hz.len());
    if region.len() != nx * ny || nx < 3 || ny < 3 || region.len() < 10 {
        return Err(CoreError::OutOfBounds(format!(
            "a region of {} points does not fill {nx} × {ny}",
            region.len()
        )));
    }
    if !(options.j_start.is_finite() && options.j_start > 0.0) {
        return Err(CoreError::OutOfBounds("J start must be positive".into()));
    }
    if options
        .amplitude
        .is_some_and(|a| !a.is_finite() || a == 0.0)
    {
        return Err(CoreError::OutOfBounds(
            "the held amplitude must be a number other than 0".into(),
        ));
    }
    let data: Vec<f64> = region.iter().map(|&v| f64::from(v)).collect();
    let energy: f64 = data.iter().map(|v| v * v).sum();
    if !(energy.is_finite() && energy > 0.0) {
        return Err(CoreError::OutOfBounds("the region is empty".into()));
    }
    let x = Axis::new(x_hz, &options.x)?;
    let y = Axis::new(y_hz, &options.y)?;
    let (span_x, span_y) = (x.hi - x.lo, y.hi - y.lo);
    // A multiplet is symmetric: its centre is where its energy is.
    let centre = |hz: &[f64], index: &dyn Fn(usize) -> usize| {
        data.iter()
            .enumerate()
            .map(|(i, v)| v * v * hz[index(i)])
            .sum::<f64>()
            / energy
    };
    let (cx, cy) = (centre(x_hz, &|i| i % nx), centre(y_hz, &|i| i / nx));

    let problem = Problem {
        lo: [
            MIN_J,
            x.lo,
            MIN_WIDTH,
            0.0,
            y.lo,
            MIN_WIDTH,
            0.0,
            f64::NEG_INFINITY,
        ],
        hi: [
            span_x.min(span_y),
            x.hi,
            span_x,
            MAX_PASSIVE.min(span_x),
            y.hi,
            span_y,
            MAX_PASSIVE.min(span_y),
            f64::INFINITY,
        ],
        free: [
            !options.diagonal,
            true,
            true,
            true,
            true,
            true,
            true,
            options.amplitude.is_none(),
        ],
        data: &data,
        x,
        y,
        diagonal: options.diagonal,
    };

    // Several starts: from one alone, `acme2D.com` too can stop in a wrong
    // minimum. A few steps each, then the best three to the end.
    let js: &[f64] = if options.diagonal {
        &[1.0]
    } else {
        &[1.0, 1.8]
    };
    let mut runs: Vec<(Params, Eval)> = Vec::new();
    for j in js {
        for width in [6.0, 12.0] {
            for passive in [3.0, 9.0] {
                let mut q = [
                    options.j_start * j,
                    cx,
                    width,
                    passive,
                    cy,
                    width * 1.3,
                    passive,
                    options.amplitude.unwrap_or(1.0),
                ];
                for (v, (lo, hi)) in q.iter_mut().zip(problem.lo.iter().zip(&problem.hi)) {
                    *v = v.clamp(*lo, *hi);
                }
                if options.amplitude.is_none() {
                    problem.set_amplitude(&mut q);
                }
                runs.push(problem.minimize(q, 8));
            }
        }
    }
    runs.sort_by(|a, b| a.1.sse.total_cmp(&b.1.sse));
    let (q, e) = runs
        .into_iter()
        .take(3)
        .map(|(q, _)| problem.minimize(q, 100))
        .min_by(|a, b| a.1.sse.total_cmp(&b.1.sse))
        .ok_or_else(|| CoreError::OutOfBounds("no fit".into()))?;

    let set = problem.movable(&q, &e);
    let error = |i: usize| -> f64 {
        let Some(at) = set.iter().position(|&k| k == i) else {
            return 0.0;
        };
        let scale: Vec<f64> = set.iter().map(|&k| e.h[k][k].sqrt()).collect();
        let sub = set
            .iter()
            .zip(&scale)
            .map(|(&r, sr)| {
                set.iter()
                    .zip(&scale)
                    .map(|(&k, sk)| e.h[r][k] / (sr * sk))
                    .collect()
            })
            .collect();
        let mut unit = vec![0.0; set.len()];
        unit[at] = 1.0;
        let dof = data.len().saturating_sub(set.len()).max(1) as f64;
        solve_linear_system(sub, unit)
            .map_or(0.0, |c| (c[at].max(0.0) * e.sse / dof).sqrt() / scale[at])
    };
    let mut model_2d = Vec::with_capacity(data.len());
    for vy in &e.y.v {
        model_2d.extend(e.x.v.iter().map(|vx| (q[AMP] * vx * vy) as f32));
    }
    let residual_2d = region.iter().zip(&model_2d).map(|(d, m)| d - m).collect();
    Ok(AcmeFitResult {
        signal: AcmeSignalSpec {
            signal: 1,
            j_active: if options.diagonal { 0.0 } else { q[0] },
            x_pos: q[1],
            x_width: q[2],
            x_passive: [q[3], 0.0, 0.0],
            j_hi: q[AMP],
            y_pos: q[4],
            y_width: q[5],
            y_passive: [q[6], 0.0, 0.0],
            amp: q[AMP],
        },
        j_active_err: error(0),
        amp_err: error(AMP),
        rms: (e.sse / data.len() as f64).sqrt(),
        nx,
        ny,
        model_2d,
        residual_2d,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::coupling::parse_acme_tab;

    const SW: f64 = 8992.806;

    fn cosy_axes() -> (TimeDomain, TimeDomain) {
        let x = TimeDomain {
            points: 1975,
            sw_hz: SW,
            window: 1,
            q1: 0.5,
            q2: 0.98,
            q3: 1.0,
        };
        (x, TimeDomain { points: 512, ..x })
    }

    /// Hz of region points, with point 1 at 0 as `acme2D.M` counts them.
    fn hz(n: usize, size: f64) -> Vec<f64> {
        (0..n).map(|i| -(i as f64) * SW / size).collect()
    }

    /// `acme.sim.dat` that NMRPipe's `acme2D.com` wrote, and its `acme.tab`.
    fn nmrpipe_simulation() -> (Vec<f32>, AcmeSignalSpec) {
        let dir =
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/golden/ipap");
        let sim = std::fs::read(dir.join("acme2d_sim.f32"))
            .unwrap()
            .as_chunks::<4>()
            .0
            .iter()
            .map(|b| f32::from_le_bytes(*b))
            .collect();
        let tab = std::fs::read_to_string(dir.join("acme2d_sim.tab")).unwrap();
        (sim, parse_acme_tab(&tab).unwrap().0.remove(0))
    }

    #[test]
    fn model_is_that_of_acme2d() {
        let (sim, s) = nmrpipe_simulation();
        let (tx, ty) = cosy_axes();
        let (hx, hy) = (hz(41, 4096.0), hz(30, 2048.0));
        let x = Axis::new(&hx, &tx).unwrap().profile(
            -(s.x_pos - 1.0) * SW / 4096.0,
            s.x_width * 1975.0 / 4096.0,
            Some(s.j_active),
            s.x_passive[0],
        );
        let y = Axis::new(&hy, &ty).unwrap().profile(
            -(s.y_pos - 1.0) * SW / 2048.0,
            s.y_width * 512.0 / 2048.0,
            Some(s.j_active),
            s.y_passive[0],
        );
        let top = sim.iter().fold(0.0_f32, |m, v| m.max(v.abs()));
        for (i, v) in sim.iter().enumerate() {
            let model = s.j_hi * x.v[i % 41] * y.v[i / 41];
            assert!(
                (model - f64::from(*v)).abs() < 1e-4 * f64::from(top),
                "point {i}: {model} against {v}"
            );
        }
    }

    #[test]
    fn fit_returns_the_parameters_of_acme2d() {
        let (sim, s) = nmrpipe_simulation();
        let (x, y) = cosy_axes();
        for amplitude in [None, Some(s.j_hi)] {
            let fit = fit_acme_multiplet(
                &sim,
                &hz(41, 4096.0),
                &hz(30, 2048.0),
                &AcmeOptions {
                    x,
                    y,
                    j_start: 7.0,
                    amplitude,
                    diagonal: false,
                },
            )
            .unwrap();
            assert!((fit.signal.j_active - s.j_active).abs() < 0.02, "{fit:?}");
            assert!((fit.signal.amp / s.j_hi - 1.0).abs() < 0.005);
            assert!((fit.signal.x_width - s.x_width * 1975.0 / 4096.0).abs() < 0.05);
            assert_eq!(amplitude.is_some(), fit.amp_err == 0.0);
        }
    }

    #[test]
    fn derivatives_match_differences() {
        let (x, _) = cosy_axes();
        let grid = hz(9, 4096.0);
        let axis = Axis::new(&grid, &x).unwrap();
        let at = |q: [f64; 4], active: bool| axis.profile(q[0], q[1], active.then_some(q[2]), q[3]);
        for active in [true, false] {
            let q = [-7.3, 8.0, 11.0, 5.0];
            let p = at(q, active);
            for (k, d) in [&p.d_pos, &p.d_width, &p.d_j, &p.d_passive]
                .iter()
                .enumerate()
            {
                let (mut lo, mut hi) = (q, q);
                lo[k] -= 1e-4;
                hi[k] += 1e-4;
                let (lo, hi) = (at(lo, active), at(hi, active));
                let top = d.iter().fold(1.0_f64, |m, v| m.max(v.abs()));
                for i in 0..grid.len() {
                    let diff = (hi.v[i] - lo.v[i]) / 2e-4;
                    assert!((diff - d[i]).abs() < 1e-5 * top, "{active} {k} {i}");
                }
            }
        }
    }

    #[test]
    fn a_diagonal_peak_gives_the_amplitude() {
        let (tx, ty) = cosy_axes();
        let (hx, hy) = (hz(45, 4096.0), hz(27, 2048.0));
        let x = Axis::new(&hx, &tx).unwrap().profile(-48.0, 9.0, None, 9.4);
        let y = Axis::new(&hy, &ty).unwrap().profile(-57.0, 12.0, None, 9.4);
        let data: Vec<f32> =
            y.v.iter()
                .flat_map(|vy| x.v.iter().map(move |vx| (1340.0 * vx * vy) as f32))
                .collect();
        let options = AcmeOptions {
            x: tx,
            y: ty,
            j_start: 7.0,
            amplitude: None,
            diagonal: true,
        };
        let fit = fit_acme_multiplet(&data, &hx, &hy, &options).unwrap();
        assert!((fit.signal.amp - 1340.0).abs() < 2.0, "{:?}", fit.signal);
    }

    /// Values read from `nmrPipe -fn GM|GMB|EM -c 1` output of a constant.
    #[test]
    fn windows_match_nmrpipe_and_others_are_refused() {
        let td = |window, q1, q2, q3| TimeDomain {
            points: 1975,
            sw_hz: SW,
            window,
            q1,
            q2,
            q3,
        };
        for (t, first) in [
            (td(3, 10.0, 15.0, 0.1), 0.684_867_8),
            (td(7, -8.0, 0.2, 0.0), 1.002_795_1),
            (td(2, 7.0, 0.0, 0.0), 0.997_557_58),
            (td(1, 0.4, 0.9, 2.0), 0.904_975_71),
        ] {
            let w = t.window_values().unwrap();
            assert!((w[1] - first).abs() < 1e-6, "{t:?}: {}", w[1]);
        }
        assert!(td(8, 0.5, 9.0, 0.0).window_values().is_err());
    }
}
