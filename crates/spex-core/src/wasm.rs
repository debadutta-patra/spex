//! `wasm-bindgen` exports for live 1D phasing and auto-phase in the browser
//! (`@spex/dsp-wasm`).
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
use crate::dsp::{AutoPhaseOpts, AutoPhaseResult, ComplexRow, PsFlags, autophase, phase_1d};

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

/// `phaseNMR`'s P0 search ([`crate::dsp::autophase()`]) over `n_rows` rows
/// stored one after another in `re` (and `im`, when given; without it each
/// row's imaginary part is rebuilt by `HT`).
pub fn autophase_rows(
    re: &[f32],
    im: Option<&[f32]>,
    n_rows: usize,
    opts: &AutoPhaseOpts,
) -> Result<AutoPhaseResult, CoreError> {
    if n_rows == 0 || re.is_empty() || !re.len().is_multiple_of(n_rows) {
        return Err(CoreError::OutOfBounds(format!(
            "{} values do not split into {n_rows} rows",
            re.len()
        )));
    }
    if let Some(im) = im
        && im.len() != re.len()
    {
        return Err(CoreError::OutOfBounds(format!(
            "re and im differ in length: {} vs {}",
            re.len(),
            im.len()
        )));
    }
    let n = re.len() / n_rows;
    let rows: Vec<ComplexRow<'_>> = re
        .chunks(n)
        .enumerate()
        .map(|(j, r)| ComplexRow {
            re: r,
            im: im.map(|im| &im[j * n..(j + 1) * n]),
        })
        .collect();
    autophase(&rows, opts)
}

/// Fits a quick XY overlay (`"linear"` or `"exponential"`) using
/// [`crate::models::fit_xy_overlay`] and evaluates the curve at `sample_xs`.
pub fn fit_xy(
    xs: &[f32],
    ys: &[f32],
    sample_xs: &[f32],
    kind: &str,
) -> Result<crate::models::XyFitOverlay, CoreError> {
    let kind = match kind {
        "linear" => crate::models::XyFitKind::Linear,
        "exponential" => crate::models::XyFitKind::Exponential,
        other => {
            return Err(CoreError::OutOfBounds(format!(
                "unsupported fit kind {other:?} (expected \"linear\" or \"exponential\")"
            )));
        }
    };
    crate::models::fit_xy_overlay(kind, xs, ys, sample_xs)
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

    #[wasm_bindgen(typescript_custom_section)]
    const AUTOPHASE_TYPES: &'static str = r#"
/** phaseNMR's options (`@spex/dsp-wasm` `autophase`). Points are 1-based. */
export interface AutoPhaseOptions {
  x1?: number;
  xn?: number;
  y1?: number;
  yn?: number;
  p0First?: number;
  p0Last?: number;
  p0Step?: number;
  p1?: number;
  metric?: "sumNeg" | "sum" | "min" | "max" | "rms" | "balance";
  adj180?: boolean | null;
  bdx?: number;
  baseline?:
    | { kind: "none" }
    | { kind: "auto"; ord: number; window: number }
    | { kind: "region"; bx1: number; bxn: number };
  zfht?: boolean;
}
/** What `autophase` found. */
export interface AutoPhaseResult {
  p0: number;
  p1: number;
  score: number;
  adjusted180: boolean;
  curveP0: number[];
  curveScore: number[];
  region: [number, number, number, number];
  baseline:
    | { kind: "none" }
    | { kind: "auto"; ord: number; window: number }
    | { kind: "region"; bx1: number; bxn: number };
}
/** Simple XY overlay fit kind (`@spex/dsp-wasm` `fitXy`, P3-01). */
export type XyFitKind = "linear" | "exponential";
/** Fitted parameters and smooth curve returned by `fitXy`. */
export interface XyFitOverlay {
  kind: XyFitKind;
  params: Record<string, number>;
  equation: string;
  rSquared: number;
  rmse: number;
  curveY: number[];
}
"#;

    /// `autophase(re, im, nRows, opts)`: phaseNMR's P0 search.
    #[wasm_bindgen(js_name = autophase, unchecked_return_type = "AutoPhaseResult")]
    pub fn autophase(
        re: &[f32],
        im: Option<Box<[f32]>>,
        #[wasm_bindgen(js_name = nRows)] n_rows: usize,
        #[wasm_bindgen(unchecked_param_type = "AutoPhaseOptions")] opts: JsValue,
    ) -> Result<JsValue, JsError> {
        let text: String = if opts.is_undefined() || opts.is_null() {
            "{}".into()
        } else {
            js_sys::JSON::stringify(&opts)
                .map_err(|_| JsError::new("autophase options are not plain data"))?
                .into()
        };
        let opts: crate::dsp::AutoPhaseOpts = serde_json::from_str(&text)
            .map_err(|e| JsError::new(&format!("autophase options: {e}")))?;
        let result = super::autophase_rows(re, im.as_deref(), n_rows, &opts).map_err(err)?;
        let json = serde_json::to_string(&result).map_err(|e| JsError::new(&e.to_string()))?;
        js_sys::JSON::parse(&json).map_err(|_| JsError::new("autophase result"))
    }

    /// `noiseMad(values)`: robust noise level (1.4826 × MAD).
    #[wasm_bindgen(js_name = noiseMad)]
    pub fn noise_mad(values: &[f32]) -> f32 {
        crate::dsp::noise_mad(values)
    }

    /// `fitXy(xs, ys, sampleXs, kind)`: quick linear/exponential overlay fit.
    #[wasm_bindgen(js_name = fitXy, unchecked_return_type = "XyFitOverlay")]
    pub fn fit_xy(
        xs: &[f32],
        ys: &[f32],
        #[wasm_bindgen(js_name = sampleXs)] sample_xs: &[f32],
        #[wasm_bindgen(unchecked_param_type = "XyFitKind")] kind: &str,
    ) -> Result<JsValue, JsError> {
        let result = super::fit_xy(xs, ys, sample_xs, kind).map_err(err)?;
        let json = serde_json::to_string(&result).map_err(|e| JsError::new(&e.to_string()))?;
        js_sys::JSON::parse(&json).map_err(|_| JsError::new("fitXy result"))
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
    fn autophase_rows_splits_the_plane() {
        let n = 64;
        let row: Vec<f32> = (0..n)
            .map(|i| (-((i as f32 - 20.0) / 3.0).powi(2)).exp())
            .collect();
        let plane: Vec<f32> = row.iter().chain(&row).copied().collect();
        let opts = AutoPhaseOpts::default();
        let two = autophase_rows(&plane, None, 2, &opts).unwrap();
        assert_eq!(two.region, [1, n, 1, 2]);
        let one = autophase(&[ComplexRow { re: &row, im: None }], &opts).unwrap();
        assert_eq!(two.p0, one.p0);
        assert!(autophase_rows(&plane, None, 3, &opts).is_err());
        assert!(autophase_rows(&plane, Some(&row), 2, &opts).is_err());
        assert!(autophase_rows(&[], None, 1, &opts).is_err());
        // The JSON the JS wrapper reads: camelCase, partial, tagged baseline.
        let o: AutoPhaseOpts = serde_json::from_str(
            r#"{"x1":3,"metric":"rms","adj180":null,"baseline":{"kind":"region","bx1":1,"bxn":9}}"#,
        )
        .unwrap();
        assert_eq!(o.x1, 3);
        assert_eq!(o.p0_step, 1.0);
        assert_eq!(o.metric, crate::dsp::AutoPhaseMetric::Rms);
        let r = serde_json::to_value(&two).unwrap();
        for key in [
            "p0",
            "adjusted180",
            "curveP0",
            "curveScore",
            "region",
            "baseline",
        ] {
            assert!(r.get(key).is_some(), "{key}");
        }
        assert_eq!(r["baseline"]["kind"], "auto");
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

    #[test]
    fn fit_xy_linear_and_exponential() {
        let xs = [0.0_f32, 1.0, 2.0, 3.0];
        let ys = [1.0_f32, 3.0, 5.0, 7.0];
        let res = fit_xy(&xs, &ys, &[0.5, 2.5], "linear").unwrap();
        assert!((res.params["intercept"] - 1.0).abs() < 1e-6);
        assert!((res.params["slope"] - 2.0).abs() < 1e-6);
        assert_eq!(res.curve_y.len(), 2);
        assert!((res.curve_y[0] - 2.0).abs() < 1e-5);
        assert!(fit_xy(&xs, &ys, &[0.5], "bogus").is_err());
    }
}
