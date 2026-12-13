//! `wasm-bindgen` exports for live 1D phasing in the browser (`@spex/dsp-wasm`).
//!
//! Built with `pnpm build:wasm`:
//! `cargo build -p spex-core --release --no-default-features --features wasm
//! --target wasm32-unknown-unknown`, then `wasm-bindgen --target web`.
//!
//! Every export copies its `Float32Array` inputs into WASM memory once and
//! returns a fresh `Float32Array` owned by JavaScript. The DSP itself is
//! [`crate::dsp`], so results match the native NMRPipe parity tests.
//!
//! The plain functions below hold the logic and compile without the `wasm`
//! feature too, so `cargo test` covers them; the `js` module only adapts
//! errors for `wasm-bindgen`.

use crate::CoreError;
use crate::dsp::{PsFlags, phase_1d};

fn finite(name: &str, v: f64) -> Result<f64, CoreError> {
    if v.is_finite() {
        Ok(v)
    } else {
        Err(CoreError::OutOfBounds(format!(
            "{name} must be finite, got {v}"
        )))
    }
}

/// Phases a 1D vector and returns its real part. `p0` is the zero-order
/// phase at `pivot_point` (default 0, so `p0` is then the `PS -p0` value),
/// `p1` the first-order phase, both in degrees. Without `im`, the
/// imaginary part is rebuilt by `HT -ps0-0` (with `-zf` when `zfht`).
pub fn phase1d(
    re: &[f32],
    im: Option<&[f32]>,
    p0: f64,
    p1: f64,
    pivot_point: Option<f64>,
    zfht: bool,
) -> Result<Vec<f32>, CoreError> {
    let p0 = finite("p0", p0)?;
    let p1 = finite("p1", p1)?;
    let pivot = finite("pivotPoint", pivot_point.unwrap_or(0.0))?;
    if let Some(im) = im
        && im.len() != re.len()
    {
        return Err(CoreError::OutOfBounds(format!(
            "re and im differ in length: {} vs {}",
            re.len(),
            im.len()
        )));
    }
    Ok(phase_1d(re, im, p0, p1, pivot, zfht)?.real)
}

/// The `PS` text for `PS -p0 <p0> -p1 <p1>` phases, exactly as
/// [`PsFlags`]'s `Display` writes it (rounded to 4 decimals).
pub fn ps_flags(p0: f64, p1: f64) -> Result<String, CoreError> {
    Ok(PsFlags::new(finite("p0", p0)?, finite("p1", p1)?).to_string())
}

#[cfg(feature = "wasm")]
mod js {
    use wasm_bindgen::prelude::*;

    fn err(e: crate::CoreError) -> JsError {
        JsError::new(&e.to_string())
    }

    /// `phase1d(re, im, p0, p1, pivotPoint, zfht)`: the phased real part.
    #[wasm_bindgen(js_name = phase1d)]
    pub fn phase1d(
        re: &[f32],
        im: Option<Box<[f32]>>,
        p0: f64,
        p1: f64,
        #[wasm_bindgen(js_name = pivotPoint)] pivot_point: Option<f64>,
        zfht: bool,
    ) -> Result<Vec<f32>, JsError> {
        super::phase1d(re, im.as_deref(), p0, p1, pivot_point, zfht).map_err(err)
    }

    /// `psFlags(p0, p1)`: `"PS -p0 37.5 -p1 -112.0"`.
    #[wasm_bindgen(js_name = psFlags)]
    pub fn ps_flags(p0: f64, p1: f64) -> Result<String, JsError> {
        super::ps_flags(p0, p1).map_err(err)
    }

    /// `noiseMad(values)`: robust noise level (1.4826 × MAD).
    #[wasm_bindgen(js_name = noiseMad)]
    pub fn noise_mad(values: &[f32]) -> f32 {
        crate::dsp::noise_mad(values)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The table `@spex/dsp-wasm`'s Vitest suite also checks `psFlags`
    /// against, so the WASM text and `PsFlags`' `Display` cannot diverge.
    const CASES: &str = include_str!("../../../packages/spex-dsp-wasm/test/ps-flags-cases.json");

    #[test]
    fn ps_flags_match_the_shared_table() {
        let cases: Vec<serde_json::Value> = serde_json::from_str(CASES).unwrap();
        assert!(cases.len() >= 8);
        for c in &cases {
            let (p0, p1) = (c["p0"].as_f64().unwrap(), c["p1"].as_f64().unwrap());
            let want = c["text"].as_str().unwrap();
            assert_eq!(PsFlags::new(p0, p1).to_string(), want, "{c}");
            assert_eq!(ps_flags(p0, p1).unwrap(), want, "{c}");
        }
    }

    #[test]
    fn rejects_bad_input() {
        assert!(ps_flags(f64::NAN, 0.0).is_err());
        assert!(phase1d(&[1.0; 4], None, 0.0, f64::INFINITY, None, false).is_err());
        assert!(phase1d(&[1.0; 4], Some(&[0.0; 3]), 0.0, 0.0, None, false).is_err());
        assert!(phase1d(&[1.0; 4], None, 0.0, 0.0, Some(f64::NAN), false).is_err());
    }

    #[test]
    fn phase1d_returns_the_real_part_of_phase_1d() {
        let re: Vec<f32> = (0..64).map(|i| ((i as f32) * 0.3).sin()).collect();
        let im: Vec<f32> = (0..64).map(|i| ((i as f32) * 0.3).cos()).collect();
        let want = phase_1d(&re, Some(&im), 20.0, -45.0, 16.0, false).unwrap();
        assert_eq!(
            phase1d(&re, Some(&im), 20.0, -45.0, Some(16.0), false).unwrap(),
            want.real
        );
        let want = phase_1d(&re, None, 20.0, -45.0, 0.0, true).unwrap();
        assert_eq!(
            phase1d(&re, None, 20.0, -45.0, None, true).unwrap(),
            want.real
        );
        // p0 = 90 with no p1 turns (re, im) into (-im, re).
        let out = phase1d(&re, Some(&im), 90.0, 0.0, None, false).unwrap();
        for (o, i) in out.iter().zip(&im) {
            assert!((o + i).abs() < 1e-6);
        }
    }
}
