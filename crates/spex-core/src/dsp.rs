//! 1D signal processing: FFT, Hilbert transform, phase correction and noise
//! statistics. Pure Rust (`rustfft`), so it compiles for WASM.
//!
//! The NMRPipe-compatible functions follow 64-bit `nmrPipe` exactly; the
//! parity tests in `tests/nmrpipe_parity.rs` check them against its output:
//!
//! - [`nmr_ft`] / [`nmr_ift`]: `nmrPipe -fn FT` / `FT -inv` on complex data.
//! - [`hilbert_imag`]: `nmrPipe -fn HT -ps0-0`, with `-zf` when `zero_fill`.
//! - [`phase_correct`]: `nmrPipe -fn PS -p0 .. -p1 ..` (and `-inv`).
//! - [`autophase()`]: `phaseNMR`, the P0 search behind `basicAutoPhase.com`
//!   (parity in `tests/autophase_parity.rs`).

pub mod autophase;

pub use autophase::{
    AutoPhaseMetric, AutoPhaseOpts, AutoPhaseResult, ComplexRow, TempBaseline, autophase,
};
use rustfft::FftPlanner;
pub use rustfft::num_complex::Complex64;

use crate::CoreError;

/// Robust noise estimate: the median absolute deviation from the median,
/// scaled by 1.4826 so it estimates the standard deviation of Gaussian noise.
/// Non-finite values are ignored; returns 0 when none remain.
pub fn noise_mad(values: &[f32]) -> f32 {
    let mut finite: Vec<f32> = values.iter().copied().filter(|v| v.is_finite()).collect();
    if finite.is_empty() {
        return 0.0;
    }
    let median = median_in_place(&mut finite);
    for v in &mut finite {
        *v = (*v - median).abs();
    }
    1.4826 * median_in_place(&mut finite)
}

/// Median of a non-empty slice (upper median for even lengths); reorders it.
fn median_in_place(values: &mut [f32]) -> f32 {
    let mid = values.len() / 2;
    *values.select_nth_unstable_by(mid, f32::total_cmp).1
}

// ---- FFT ------------------------------------------------------------------

/// In-place discrete Fourier transform of any length.
///
/// Forward: `X[k] = sum_j x[j] e^{-2 pi i jk/n}` (unscaled). Inverse:
/// `x[j] = (1/n) sum_k X[k] e^{+2 pi i jk/n}`, so the pair round-trips.
pub fn fft(data: &mut [Complex64], inverse: bool) {
    let n = data.len();
    if n == 0 {
        return;
    }
    let mut planner = FftPlanner::<f64>::new();
    if inverse {
        planner.plan_fft_inverse(n).process(data);
        let scale = 1.0 / n as f64;
        for v in data.iter_mut() {
            *v *= scale;
        }
    } else {
        planner.plan_fft_forward(n).process(data);
    }
}

fn to_complex(real: &[f32], imag: &[f32]) -> Result<Vec<Complex64>, CoreError> {
    if real.len() != imag.len() {
        return Err(CoreError::OutOfBounds(format!(
            "real and imaginary parts differ in length: {} vs {}",
            real.len(),
            imag.len()
        )));
    }
    Ok(real
        .iter()
        .zip(imag)
        .map(|(&r, &i)| Complex64::new(f64::from(r), f64::from(i)))
        .collect())
}

fn split(z: &[Complex64]) -> (Vec<f32>, Vec<f32>) {
    (
        z.iter().map(|v| v.re as f32).collect(),
        z.iter().map(|v| v.im as f32).collect(),
    )
}

/// NMRPipe's complex Fourier transform (`nmrPipe -fn FT` on complex time
/// data, no `-neg`/`-alt`): `S[k] = sum_j z[j] e^{+2 pi i jk/n}`, then the
/// halves are swapped so zero frequency lands at point `n/2`.
pub fn nmr_ft(real: &[f32], imag: &[f32]) -> Result<(Vec<f32>, Vec<f32>), CoreError> {
    let mut z = to_complex(real, imag)?;
    let n = z.len() as f64;
    fft(&mut z, true);
    for v in &mut z {
        *v *= n;
    }
    let half = z.len() / 2;
    z.rotate_right(half);
    Ok(split(&z))
}

/// Inverse of [`nmr_ft`] (`nmrPipe -fn FT -inv`).
pub fn nmr_ift(real: &[f32], imag: &[f32]) -> Result<(Vec<f32>, Vec<f32>), CoreError> {
    let mut z = to_complex(real, imag)?;
    let n = z.len() as f64;
    let half = z.len() / 2;
    z.rotate_left(half);
    fft(&mut z, false);
    for v in &mut z {
        *v /= n;
    }
    Ok(split(&z))
}

// ---- Hilbert transform ----------------------------------------------------

/// Reconstructs the imaginary part of a real spectrum, as `nmrPipe -fn HT
/// -ps0-0` does (the real part is unchanged). With `zero_fill` (`-zf`) the
/// data is padded to the next power of two for the transform, and the
/// result is scaled by `padded / n`.
///
/// This is the analytic-signal construction: FFT, keep DC and Nyquist, double
/// positive frequencies, zero negative ones, inverse FFT, take the
/// imaginary part of the first `n` points.
pub fn hilbert_imag(real: &[f32], zero_fill: bool) -> Vec<f32> {
    let n = real.len();
    if n == 0 {
        return Vec::new();
    }
    let size = if zero_fill { n.next_power_of_two() } else { n };
    let mut z = vec![Complex64::new(0.0, 0.0); size];
    for (v, &r) in z.iter_mut().zip(real) {
        v.re = f64::from(r);
    }
    fft(&mut z, false);
    let half = size / 2;
    for (k, v) in z.iter_mut().enumerate() {
        let h = if k == 0 || (size % 2 == 0 && k == half) {
            1.0
        } else if k <= (size - 1) / 2 {
            2.0
        } else {
            0.0
        };
        *v *= h;
    }
    fft(&mut z, true);
    let scale = size as f64 / n as f64;
    z[..n].iter().map(|v| (v.im * scale) as f32).collect()
}

// ---- Phase correction -----------------------------------------------------

/// Decimal places kept in `PS` phase values. Phasing uses the rounded
/// values, so the preview and the emitted command give the same result.
pub const PS_DECIMALS: i32 = 4;

/// The `-p0`/`-p1` arguments of an NMRPipe `PS` call, in degrees. Point `i`
/// of an `n`-point vector is multiplied by `exp(i * (p0 + p1 * i / n))`.
#[derive(Debug, Clone, Copy, PartialEq, Default, serde::Serialize, serde::Deserialize)]
pub struct PsFlags {
    pub p0: f64,
    pub p1: f64,
}

impl PsFlags {
    /// Flags for phases given directly as `PS` values, rounded to
    /// [`PS_DECIMALS`] places.
    pub fn new(p0: f64, p1: f64) -> Self {
        Self {
            p0: round_ps(p0),
            p1: round_ps(p1),
        }
    }

    /// Converts pivot-style phasing (as in nmrDraw: `p0` is the zero-order
    /// phase at point `pivot` of an `n`-point vector, and the first-order
    /// phase `p1` turns about the pivot) into `PS` flags:
    /// `PS p0 = p0 - p1 * pivot / n`.
    pub fn from_pivot(p0_at_pivot: f64, p1: f64, pivot: f64, n: usize) -> Self {
        let p1 = round_ps(p1);
        Self::new(p0_at_pivot - p1 * pivot / n as f64, p1)
    }

    /// The zero-order phase seen at `pivot` (inverse of [`Self::from_pivot`]).
    pub fn p0_at_pivot(&self, pivot: f64, n: usize) -> f64 {
        self.p0 + self.p1 * pivot / n as f64
    }

    /// Phase in degrees applied to point `i` of an `n`-point vector.
    pub fn phase_deg(&self, i: usize, n: usize) -> f64 {
        self.p0 + self.p1 * i as f64 / n as f64
    }

    /// The flags as NMRPipe arguments: `-p0 37.5 -p1 -112.0`.
    pub fn args(&self) -> String {
        format!("-p0 {} -p1 {}", fmt_ps(self.p0), fmt_ps(self.p1))
    }
}

impl std::fmt::Display for PsFlags {
    /// `PS -p0 37.5 -p1 -112.0`
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "PS {}", self.args())
    }
}

fn round_ps(v: f64) -> f64 {
    let scale = 10f64.powi(PS_DECIMALS);
    let r = (v * scale).round() / scale;
    if r == 0.0 { 0.0 } else { r }
}

/// Shortest decimal that parses back to `v`, always with a decimal point.
fn fmt_ps(v: f64) -> String {
    let s = format!("{v}");
    if s.contains('.') || s.contains('e') || s.contains("inf") || s.contains("NaN") {
        s
    } else {
        format!("{s}.0")
    }
}

/// Applies `PS` phase correction in place, as `nmrPipe -fn PS` does
/// (`inverse` = `-inv`, which applies the opposite phase).
pub fn phase_correct(
    real: &mut [f32],
    imag: &mut [f32],
    flags: PsFlags,
    inverse: bool,
) -> Result<(), CoreError> {
    if real.len() != imag.len() {
        return Err(CoreError::OutOfBounds(format!(
            "real and imaginary parts differ in length: {} vs {}",
            real.len(),
            imag.len()
        )));
    }
    let n = real.len();
    let sign = if inverse { -1.0 } else { 1.0 };
    for (i, (re, im)) in real.iter_mut().zip(imag.iter_mut()).enumerate() {
        let (s, c) = (sign * flags.phase_deg(i, n).to_radians()).sin_cos();
        let (r, m) = (f64::from(*re), f64::from(*im));
        *re = (r * c - m * s) as f32;
        *im = (r * s + m * c) as f32;
    }
    Ok(())
}

/// A phased 1D vector and the `PS` flags that reproduce it in NMRPipe.
#[derive(Debug, Clone, PartialEq)]
pub struct PhasedVector {
    pub real: Vec<f32>,
    pub imag: Vec<f32>,
    pub flags: PsFlags,
}

/// Interactive 1D phasing. `imag` is the vector's imaginary part; pass
/// `None` for real data (e.g. processed with `PS -di`) and the imaginary
/// part is rebuilt by [`hilbert_imag`] first (`zero_fill` = HT `-zf`), as
/// `nmrPipe -fn HT -ps0-0 [-zf] | nmrPipe -fn PS ...` would.
///
/// `p0_at_pivot` is the zero-order phase at point `pivot`, `p1` the
/// first-order phase across the vector (see [`PsFlags::from_pivot`]).
pub fn phase_1d(
    real: &[f32],
    imag: Option<&[f32]>,
    p0_at_pivot: f64,
    p1: f64,
    pivot: f64,
    zero_fill: bool,
) -> Result<PhasedVector, CoreError> {
    let mut imag = match imag {
        Some(i) => i.to_vec(),
        None => hilbert_imag(real, zero_fill),
    };
    let mut real = real.to_vec();
    let flags = PsFlags::from_pivot(p0_at_pivot, p1, pivot, real.len());
    phase_correct(&mut real, &mut imag, flags, false)?;
    Ok(PhasedVector { real, imag, flags })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ignores_outliers_and_non_finite_values() {
        // Median 4; deviations sorted [0, 1, 1, 2, 3, 996] -> 2.
        let v = [1.0, 2.0, 3.0, 4.0, 5.0, 1000.0, f32::NAN, f32::INFINITY];
        assert!((noise_mad(&v) - 1.4826 * 2.0).abs() < 1e-5);
        assert!((noise_mad(&[0.0, 1.0, 2.0, 3.0, 4.0]) - 1.4826).abs() < 1e-5);
        assert_eq!(noise_mad(&[]), 0.0);
    }

    #[test]
    fn fft_round_trips_any_length() {
        for n in [1, 7, 16, 30] {
            let orig: Vec<Complex64> = (0..n)
                .map(|i| Complex64::new(i as f64 * 0.5, (i * i) as f64 * -0.25))
                .collect();
            let mut z = orig.clone();
            fft(&mut z, false);
            fft(&mut z, true);
            for (a, b) in z.iter().zip(&orig) {
                assert!((a - b).norm() < 1e-9);
            }
        }
        let mut empty: [Complex64; 0] = [];
        fft(&mut empty, false);
    }

    #[test]
    fn nmr_ft_puts_a_tone_at_the_expected_point() {
        // e^{+2 pi i 3 j / 16} lands at 8 - 3: positive offsets sit left of
        // centre (lower index = higher ppm).
        let n = 16;
        let (re, im): (Vec<f32>, Vec<f32>) = (0..n)
            .map(|j| {
                let a = 2.0 * std::f64::consts::PI * 3.0 * j as f64 / n as f64;
                (a.cos() as f32, a.sin() as f32)
            })
            .unzip();
        let (fr, fi) = nmr_ft(&re, &im).unwrap();
        for k in 0..n {
            let want = if k == 5 { n as f32 } else { 0.0 };
            assert!(
                (fr[k] - want).abs() < 1e-4 && fi[k].abs() < 1e-4,
                "point {k}"
            );
        }
        let (br, bi) = nmr_ift(&fr, &fi).unwrap();
        for j in 0..n {
            assert!((br[j] - re[j]).abs() < 1e-5 && (bi[j] - im[j]).abs() < 1e-5);
        }
        assert!(nmr_ft(&re, &im[1..]).is_err());
    }

    #[test]
    fn hilbert_of_cosine_is_sine() {
        let n = 64;
        let re: Vec<f32> = (0..n)
            .map(|j| (2.0 * std::f64::consts::PI * 5.0 * j as f64 / n as f64).cos() as f32)
            .collect();
        let im = hilbert_imag(&re, false);
        for (j, v) in im.iter().enumerate() {
            let want = (2.0 * std::f64::consts::PI * 5.0 * j as f64 / n as f64).sin() as f32;
            assert!((v - want).abs() < 1e-5);
        }
        assert!(hilbert_imag(&[], true).is_empty());
        assert_eq!(hilbert_imag(&[3.0], false), vec![0.0]);
        assert_eq!(hilbert_imag(&re[..50], true).len(), 50);
    }

    #[test]
    fn ps_flags_from_pivot_and_formatting() {
        let f = PsFlags::from_pivot(10.0, 90.0, 128.0, 512);
        assert_eq!(
            f,
            PsFlags {
                p0: -12.5,
                p1: 90.0
            }
        );
        assert!((f.p0_at_pivot(128.0, 512) - 10.0).abs() < 1e-12);
        assert_eq!(f.to_string(), "PS -p0 -12.5 -p1 90.0");
        assert_eq!(PsFlags::new(37.5, -112.0).args(), "-p0 37.5 -p1 -112.0");
        assert_eq!(
            PsFlags::new(1.0 / 3.0, -0.00001).args(),
            "-p0 0.3333 -p1 0.0"
        );
        assert_eq!(PsFlags::new(-0.0, 0.0).p0.to_bits(), 0f64.to_bits());
    }

    #[test]
    fn phasing_rotates_and_inverts() {
        let mut re = vec![1.0f32, 1.0, 1.0, 1.0];
        let mut im = vec![0.0f32; 4];
        let flags = PsFlags::new(90.0, 360.0);
        phase_correct(&mut re, &mut im, flags, false).unwrap();
        // Point i gets 90 + 90 i degrees.
        let want = [(0.0, 1.0), (-1.0, 0.0), (0.0, -1.0), (1.0, 0.0)];
        for (i, (r, m)) in want.into_iter().enumerate() {
            assert!((re[i] - r).abs() < 1e-6 && (im[i] - m).abs() < 1e-6);
        }
        phase_correct(&mut re, &mut im, flags, true).unwrap();
        assert!(re.iter().all(|v| (v - 1.0).abs() < 1e-6));
        assert!(phase_correct(&mut re, &mut im[1..], flags, false).is_err());

        let p = phase_1d(&[1.0, 0.0, -1.0, 0.0], None, 0.0, 0.0, 0.0, false).unwrap();
        assert_eq!(p.real, vec![1.0, 0.0, -1.0, 0.0]);
        assert!((p.imag[1] - 1.0).abs() < 1e-6);
    }
}
