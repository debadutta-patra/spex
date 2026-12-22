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

/// Fits every peak in a `seriesTab` / `nlinLS` GDB table against `delays`.
pub fn fit_evolution_table(
    table_text: &str,
    delays: &[f32],
    model: crate::fits::DecayModelKind,
    overrides: &[crate::fits::ModelXyOverride],
) -> Result<Vec<crate::fits::EvolutionCard>, CoreError> {
    let table = crate::gdb::GdbTable::parse(table_text)?;
    crate::fits::fit_evolution_series(&table, delays, model, overrides)
}

/// Combined image-stack ROI + histogram + PCA analysis payload returned to UI.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageStackAnalysis {
    pub roi_stats: Vec<crate::roi::RoiFrameStats>,
    pub histogram: crate::roi::HistogramResult,
    pub pca: crate::roi::StackPcaResult,
}

/// Runs ROI series statistics, active-frame histogram, and native PCA on a
/// contiguous `(n_frames × ny × nx)` stack.
#[allow(clippy::too_many_arguments)]
pub fn analyze_image_stack(
    stack: &[f32],
    n_frames: usize,
    nx: usize,
    ny: usize,
    x_axis: &[f32],
    y_axis: &[f32],
    roi: &crate::roi::RoiShape,
    active_frame: usize,
    n_components: usize,
    center: bool,
    scale: bool,
) -> Result<ImageStackAnalysis, CoreError> {
    let roi_stats =
        crate::roi::extract_roi_series_stats(stack, n_frames, nx, ny, x_axis, y_axis, roi)?;
    let frame_idx = active_frame.min(n_frames.saturating_sub(1));
    let plane_len = nx * ny;
    let mask = crate::roi::roi_pixel_mask(roi, x_axis, y_axis);
    let base = frame_idx * plane_len;
    let roi_vals: Vec<f32> = mask
        .iter()
        .enumerate()
        .filter(|&(_, &on)| on)
        .map(|(i, _)| stack[base + i])
        .collect();
    let histogram = crate::roi::compute_histogram(
        if roi_vals.is_empty() {
            &stack[base..base + plane_len]
        } else {
            &roi_vals
        },
        24,
    );
    let pca = crate::roi::compute_stack_pca(stack, n_frames, nx, ny, n_components, center, scale)?;
    Ok(ImageStackAnalysis {
        roi_stats,
        histogram,
        pca,
    })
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
export type DecayModelKind = "expDecay2p" | "expDecay3p" | "expRecovery3p" | "biExpDecay4p" | "stejskalTanner";
export interface ModelXyOverride {
  index: number;
  amp: number;
  ampErr: number;
  rate: number;
  rateErr: number;
  offset?: number | null;
  offsetErr?: number | null;
  chi2: number;
}
export interface EvolutionCard {
  index: number;
  assignment: string;
  xPpm: number;
  yPpm: number;
  model: DecayModelKind;
  xs: number[];
  ys: number[];
  yErr: number[];
  fitX: number[];
  fitY: number[];
  residuals: number[];
  amp: number;
  ampErr: number;
  rate: number;
  rateErr: number;
  offset?: number | null;
  offsetErr?: number | null;
  chi2: number;
  rSquared: number;
  rmse: number;
  source: string;
}
export type LineshapeKind = "lorentzian" | "gaussian" | "voigt" | "doublet";
export interface SimPeakSpec {
  label: string;
  kind: LineshapeKind;
  center: number;
  fwhm: number;
  fwhmG?: number;
  height: number;
  jSplit?: number;
  antiPhase?: boolean;
}
export interface Sim1DResult {
  x: number[];
  total: number[];
  components: number[][];
  residual?: number[] | null;
  rms?: number | null;
}
export interface DosyPeakFit {
  col: number;
  ppm: number;
  amp: number;
  diffCoeff: number;
  diffErr: number;
  rSquared: number;
}
export interface DosyResult {
  nx: number;
  nd: number;
  ppmAxis: number[];
  dAxis: number[];
  map2d: number[];
  peaks: DosyPeakFit[];
}
export type IpapOrder = "sumDif" | "difSum";
export interface PeakCoord {
  index: number;
  xPpm: number;
  yPpm: number;
  height: number;
  assignment: string;
  yErrPpm?: number;
}
export interface IpapPair {
  id: number;
  assignment: string;
  sumIndex: number;
  difIndex: number;
  xPpm: number;
  ySumPpm: number;
  yDifPpm: number;
  yMidPpm: number;
  jHz: number;
  djHz: number;
  rdcHz?: number | null;
  drdcHz?: number | null;
  dxPpm: number;
  manual: boolean;
}
export interface IpapPairOptions {
  xTolPpm: number;
  jMinHz: number;
  jMaxHz: number;
  order: IpapOrder;
  /** Largest ratio between the heights of the two lines (default 2.5). */
  maxHeightRatio?: number;
}
export interface HsqcTrosySample {
  hsqc: PeakCoord[];
  trosy: PeakCoord[];
}
export interface HsqcTrosyInput {
  /** The assigned peaks to follow; empty follows the isotropic HSQC's own. */
  reference: PeakCoord[];
  isotropic: HsqcTrosySample;
  aligned?: HsqcTrosySample | null;
}
export interface HsqcTrosyOptions {
  xObsMhz: number;
  yObsMhz: number;
  /** Range of the isotropic J. */
  jMinHz: number;
  jMaxHz: number;
  /** Largest |RDC|: widens the range of J for the aligned sample. */
  maxRdcHz: number;
}
export interface HsqcTrosySplitting {
  hsqcIndex: number;
  trosyIndex: number;
  hsqcXPpm: number;
  hsqcYPpm: number;
  trosyXPpm: number;
  trosyYPpm: number;
  jHz: number;
  djHz: number;
  /** The peaks lie far from where they should, or others fit nearly as well. */
  uncertain: boolean;
}
export interface HsqcTrosyRow {
  id: number;
  assignment: string;
  isotropic?: HsqcTrosySplitting | null;
  aligned?: HsqcTrosySplitting | null;
  rdcHz?: number | null;
  drdcHz?: number | null;
}
export interface HsqcTrosyResult {
  rows: HsqcTrosyRow[];
  /** Shift found from the reference to each HSQC, `[x, y]` in ppm. */
  isotropicShift: [number, number];
  alignedShift?: [number, number] | null;
  /** Side of the TROSY peak from the HSQC peak: +1 for higher ppm. */
  xWay: number;
  yWay: number;
}
export interface IpApCombined {
  sum: number[];
  dif: number[];
}
export interface AcmeTimeDomain {
  points: number;
  swHz: number;
  window: number;
  q1: number;
  q2: number;
  q3: number;
}

export interface AcmeOptions {
  x: AcmeTimeDomain;
  y: AcmeTimeDomain;
  jStart: number;
  amplitude: number | null;
  diagonal: boolean;
}

export interface AcmeSignalSpec {
  signal: number;
  jActive: number;
  xPos: number;
  xWidth: number;
  xPassive: [number, number, number];
  jHi: number;
  yPos: number;
  yWidth: number;
  yPassive: [number, number, number];
  amp: number;
}
export interface AcmeFitResult {
  signal: AcmeSignalSpec;
  jActiveErr: number;
  ampErr: number;
  rms: number;
  nx: number;
  ny: number;
  model2d: number[];
  residual2d: number[];
}
export type RoiShape =
  | { kind: "box"; x0: number; y0: number; x1: number; y1: number }
  | { kind: "polygon"; vertices: [number, number][] };
export interface RoiFrameStats {
  frame: number;
  pixelCount: number;
  mean: number;
  stdDev: number;
  min: number;
  max: number;
  sum: number;
}
export interface HistogramResult {
  edges: number[];
  counts: number[];
  min: number;
  max: number;
  mean: number;
  stdDev: number;
}
export interface StackPcaResult {
  nComponents: number;
  nFrames: number;
  nx: number;
  ny: number;
  eigenvalues: number[];
  explainedVariance: number[];
  loadings: number[];
  scores: number[];
}
export interface ImageStackAnalysis {
  roiStats: RoiFrameStats[];
  histogram: HistogramResult;
  pca: StackPcaResult;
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

    fn parse_json<T: serde::de::DeserializeOwned>(val: JsValue, label: &str) -> Result<T, JsError> {
        let text: String = js_sys::JSON::stringify(&val)
            .map_err(|_| JsError::new(&format!("{label}: not plain JSON data")))?
            .into();
        serde_json::from_str(&text).map_err(|e| JsError::new(&format!("{label}: {e}")))
    }

    fn to_js_json<T: serde::Serialize>(val: &T, label: &str) -> Result<JsValue, JsError> {
        let json = serde_json::to_string(val).map_err(|e| JsError::new(&e.to_string()))?;
        js_sys::JSON::parse(&json).map_err(|_| JsError::new(label))
    }

    #[wasm_bindgen(js_name = fitEvolutionTable, unchecked_return_type = "EvolutionCard[]")]
    pub fn fit_evolution_table(
        #[wasm_bindgen(js_name = tableText)] table_text: &str,
        delays: &[f32],
        #[wasm_bindgen(unchecked_param_type = "DecayModelKind")] model: &str,
        #[wasm_bindgen(unchecked_param_type = "ModelXyOverride[]")] overrides: JsValue,
    ) -> Result<JsValue, JsError> {
        let model: crate::fits::DecayModelKind = serde_json::from_str(&format!("\"{model}\""))
            .map_err(|e| JsError::new(&format!("model: {e}")))?;
        let ovs: Vec<crate::fits::ModelXyOverride> =
            if overrides.is_undefined() || overrides.is_null() {
                Vec::new()
            } else {
                parse_json(overrides, "overrides")?
            };
        let cards = super::fit_evolution_table(table_text, delays, model, &ovs).map_err(err)?;
        to_js_json(&cards, "fitEvolutionTable result")
    }

    #[wasm_bindgen(js_name = simulate1dLineshapes, unchecked_return_type = "Sim1DResult")]
    pub fn simulate_1d_lineshapes(
        xs: &[f32],
        #[wasm_bindgen(unchecked_param_type = "SimPeakSpec[]")] peaks: JsValue,
        measured: Option<Box<[f32]>>,
    ) -> Result<JsValue, JsError> {
        let peaks: Vec<crate::models::SimPeakSpec> = parse_json(peaks, "peaks")?;
        let res =
            crate::models::simulate_1d_lineshapes(xs, &peaks, measured.as_deref()).map_err(err)?;
        to_js_json(&res, "simulate1dLineshapes result")
    }

    #[allow(clippy::too_many_arguments)]
    #[wasm_bindgen(js_name = fitDosyPlane, unchecked_return_type = "DosyResult")]
    pub fn fit_dosy_plane(
        plane: &[f32],
        nx: usize,
        ny: usize,
        #[wasm_bindgen(js_name = ppmAxis)] ppm_axis: &[f32],
        #[wasm_bindgen(js_name = bValues)] b_values: &[f32],
        #[wasm_bindgen(js_name = dMin)] d_min: f64,
        #[wasm_bindgen(js_name = dMax)] d_max: f64,
        nd: usize,
        #[wasm_bindgen(js_name = snrThreshold)] snr_threshold: f64,
    ) -> Result<JsValue, JsError> {
        let res = crate::fits::fit_dosy_plane(
            plane,
            nx,
            ny,
            ppm_axis,
            b_values,
            d_min,
            d_max,
            nd,
            snr_threshold,
        )
        .map_err(err)?;
        to_js_json(&res, "fitDosyPlane result")
    }

    #[wasm_bindgen(js_name = combineIpAp, unchecked_return_type = "IpApCombined")]
    pub fn combine_ip_ap(ip: &[f32], ap: &[f32]) -> Result<JsValue, JsError> {
        let (sum, dif) = crate::coupling::combine_ip_ap(ip, ap).map_err(err)?;
        #[derive(serde::Serialize)]
        struct Out {
            sum: Vec<f32>,
            dif: Vec<f32>,
        }
        to_js_json(&Out { sum, dif }, "combineIpAp result")
    }

    #[wasm_bindgen(js_name = pairIpapDoublets, unchecked_return_type = "IpapPair[]")]
    pub fn pair_ipap_doublets(
        #[wasm_bindgen(js_name = sumPeaks, unchecked_param_type = "PeakCoord[]")]
        sum_peaks: JsValue,
        #[wasm_bindgen(js_name = difPeaks, unchecked_param_type = "PeakCoord[]")]
        dif_peaks: JsValue,
        #[wasm_bindgen(js_name = yObsMhz)] y_obs_mhz: f64,
        #[wasm_bindgen(unchecked_param_type = "IpapPairOptions")] options: JsValue,
    ) -> Result<JsValue, JsError> {
        let sum_p: Vec<crate::coupling::PeakCoord> = parse_json(sum_peaks, "sumPeaks")?;
        let dif_p: Vec<crate::coupling::PeakCoord> = parse_json(dif_peaks, "difPeaks")?;
        let options: crate::coupling::IpapPairOptions = parse_json(options, "options")?;
        let pairs = crate::coupling::pair_ipap_doublets(&sum_p, &dif_p, y_obs_mhz, &options);
        to_js_json(&pairs, "pairIpapDoublets result")
    }

    #[wasm_bindgen(js_name = matchHsqcTrosy, unchecked_return_type = "HsqcTrosyResult")]
    pub fn match_hsqc_trosy(
        #[wasm_bindgen(unchecked_param_type = "HsqcTrosyInput")] input: JsValue,
        #[wasm_bindgen(unchecked_param_type = "HsqcTrosyOptions")] options: JsValue,
    ) -> Result<JsValue, JsError> {
        let input: crate::hsqc_trosy::HsqcTrosyInput = parse_json(input, "input")?;
        let options: crate::hsqc_trosy::HsqcTrosyOptions = parse_json(options, "options")?;
        let res = crate::hsqc_trosy::match_hsqc_trosy(&input, &options);
        to_js_json(&res, "matchHsqcTrosy result")
    }

    #[wasm_bindgen(js_name = fitAcmeRegion, unchecked_return_type = "AcmeFitResult")]
    pub fn fit_acme_region(
        region: &[f32],
        #[wasm_bindgen(js_name = xHz)] x_hz: &[f64],
        #[wasm_bindgen(js_name = yHz)] y_hz: &[f64],
        #[wasm_bindgen(unchecked_param_type = "AcmeSignalSpec")] initial: JsValue,
    ) -> Result<JsValue, JsError> {
        let init: crate::coupling::AcmeSignalSpec = parse_json(initial, "initial")?;
        let res = crate::coupling::fit_acme_region(region, x_hz, y_hz, &init).map_err(err)?;
        to_js_json(&res, "fitAcmeRegion result")
    }

    #[wasm_bindgen(js_name = fitAcmeMultiplet, unchecked_return_type = "AcmeFitResult")]
    pub fn fit_acme_multiplet(
        region: &[f32],
        #[wasm_bindgen(js_name = xHz)] x_hz: &[f64],
        #[wasm_bindgen(js_name = yHz)] y_hz: &[f64],
        #[wasm_bindgen(unchecked_param_type = "AcmeOptions")] options: JsValue,
    ) -> Result<JsValue, JsError> {
        let options: crate::acme::AcmeOptions = parse_json(options, "options")?;
        let res = crate::acme::fit_acme_multiplet(region, x_hz, y_hz, &options).map_err(err)?;
        to_js_json(&res, "fitAcmeMultiplet result")
    }

    #[allow(clippy::too_many_arguments)]
    #[wasm_bindgen(js_name = analyzeImageStack, unchecked_return_type = "ImageStackAnalysis")]
    pub fn analyze_image_stack(
        stack: &[f32],
        #[wasm_bindgen(js_name = nFrames)] n_frames: usize,
        nx: usize,
        ny: usize,
        #[wasm_bindgen(js_name = xAxis)] x_axis: &[f32],
        #[wasm_bindgen(js_name = yAxis)] y_axis: &[f32],
        #[wasm_bindgen(unchecked_param_type = "RoiShape")] roi: JsValue,
        #[wasm_bindgen(js_name = activeFrame)] active_frame: usize,
        #[wasm_bindgen(js_name = nComponents)] n_components: usize,
        center: bool,
        scale: bool,
    ) -> Result<JsValue, JsError> {
        let roi_shape: crate::roi::RoiShape = parse_json(roi, "roi")?;
        let res = super::analyze_image_stack(
            stack,
            n_frames,
            nx,
            ny,
            x_axis,
            y_axis,
            &roi_shape,
            active_frame,
            n_components,
            center,
            scale,
        )
        .map_err(err)?;
        to_js_json(&res, "analyzeImageStack result")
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
