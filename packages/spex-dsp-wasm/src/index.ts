// @spex/dsp-wasm: spex-core's 1D DSP (crates/spex-core/src/wasm.rs) compiled
// to WebAssembly, for live phasing in @spex/canvas and @spex/ui.
//
// The module itself is built by `pnpm build:wasm` into pkg/ (git-ignored).
// The types below are hand-written so this package typechecks before that
// build; test/generated-types.test.ts checks them against the generated
// pkg/spex_dsp.d.ts.

/** The temporary baseline `autophase` subtracts at every trial phase:
 *  none (`-ord -1`), automatic polynomial (`-ord ord -window window`, window
 *  in points) or the mean of a signal-free region (`-bx1/-bxn`, 1-based). */
export type AutoPhaseBaseline =
  | { kind: "none" }
  | { kind: "auto"; ord: number; window: number }
  | { kind: "region"; bx1: number; bxn: number };

/** `phaseNMR`'s options, one per flag (spex-core `AutoPhaseOpts`). Points
 *  and rows are 1-based and inclusive. Missing fields take
 *  `basicAutoPhase.com`'s search: every point and row, P0 -200..200 step 1,
 *  P1 0, `sumNeg`, `{ kind: "auto", ord: 0, window: 8 }`, `bdx` 1 point. */
export interface AutoPhaseOptions {
  x1?: number;
  xn?: number;
  y1?: number;
  yn?: number;
  p0First?: number;
  p0Last?: number;
  p0Step?: number;
  /** The fixed first-order phase. */
  p1?: number;
  metric?: "sumNeg" | "sum" | "min" | "max" | "rms" | "balance";
  /** `-adj180`/`-noadj180`; unset takes the metric's default (on for
   *  `rms` and `balance`). */
  adj180?: boolean | null;
  /** Edge width for `balance`, in points. */
  bdx?: number;
  baseline?: AutoPhaseBaseline;
  /** Zero-fill the Hilbert transform of rows given without `im`. */
  zfht?: boolean;
}

/** What `autophase` found. */
export interface AutoPhaseResult {
  /** The P0 to use (`PS -p0`), after any 180° adjustment. */
  p0: number;
  p1: number;
  /** Best score (higher is better). */
  score: number;
  adjusted180: boolean;
  /** Every trial P0 and its score, for a plot of the metric. */
  curveP0: number[];
  curveScore: number[];
  /** `[x1, xn, y1, yn]` used, 1-based. */
  region: [number, number, number, number];
  /** The baseline used, with `window` rounded to whole points. */
  baseline: AutoPhaseBaseline;
}

/** Simple XY overlay fit kind (`spex-core::models::XyFitKind`, P3-01). */
export type XyFitKind = "linear" | "exponential";

/** Fitted parameters and smooth evaluated curve from `fitXy`. */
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
  /** 0 when the amplitude was held. */
  ampErr: number;
  rms: number;
  nx: number;
  ny: number;
  model2d: number[];
  residual2d: number[];
}

/** Sampling and window of a transformed axis (`AxisMetadata.timeDomain`). */
export interface AcmeTimeDomain {
  points: number;
  swHz: number;
  window: number;
  q1: number;
  q2: number;
  q3: number;
}

/** What `fitAcmeMultiplet` fits; it uses the model of NMRPipe's `acme2D.M`. */
export interface AcmeOptions {
  x: AcmeTimeDomain;
  y: AcmeTimeDomain;
  jStart: number;
  /** Amplitude to hold, on the data's own scale; `null` fits it. */
  amplitude: number | null;
  /** Fit a diagonal peak to measure the amplitude (`ACME -diag`). */
  diagonal: boolean;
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

/** The DSP functions. Each call copies its inputs into WASM memory once and
 *  returns new arrays owned by JavaScript. Bad input (non-finite phases,
 *  `re`/`im` of different lengths) throws an `Error`. */
export interface Dsp {
  /**
   * Phases a 1D vector as `nmrPipe -fn PS` does and returns the real part.
   *
   * @param re Real part.
   * @param im Imaginary part, or `undefined` for real data: it is then
   *   rebuilt by `HT -ps0-0` first (with `-zf` when `zfht`).
   * @param p0 Zero-order phase in degrees at `pivotPoint`.
   * @param p1 First-order phase in degrees across the vector.
   * @param pivotPoint 0-based point the `p0` is measured at; `undefined`
   *   means 0, where `p0` is the `PS -p0` value itself.
   * @param zfht Zero-fill to a power of two for the Hilbert transform.
   */
  phase1d(
    re: Float32Array,
    im: Float32Array | undefined,
    p0: number,
    p1: number,
    pivotPoint: number | undefined,
    zfht: boolean,
  ): Float32Array;
  /** The NMRPipe text for these `PS` phases, e.g. `PS -p0 37.5 -p1 -112.0`
   *  (rounded to 4 decimals, as the phasing itself is). */
  psFlags(p0: number, p1: number): string;
  /**
   * Automatic zero-order phasing, as NMRPipe's `phaseNMR` (the search
   * behind `basicFT2.com -xP0 Auto`); it returns the same P0 on the parity
   * set in `fixtures/golden/autophase`.
   *
   * @param re `nRows` rows of equal length, one after another.
   * @param im Their imaginary parts, or `undefined` to rebuild each row's
   *   by `HT` (as `basicAutoPhase.com` does).
   * @param nRows Number of rows in `re`.
   * @param opts Search options; `{}` for `basicAutoPhase.com`'s defaults.
   */
  autophase(
    re: Float32Array,
    im: Float32Array | undefined,
    nRows: number,
    opts: AutoPhaseOptions,
  ): AutoPhaseResult;
  /** Robust noise level: 1.4826 × the median absolute deviation, ignoring
   *  non-finite values (0 when none remain). */
  noiseMad(values: Float32Array): number;
  /** Fits a linear or 2-parameter exponential decay model to `(xs, ys)` and
   *  evaluates the curve at `sampleXs`. */
  fitXy(xs: Float32Array, ys: Float32Array, sampleXs: Float32Array, kind: XyFitKind): XyFitOverlay;
  fitEvolutionTable(
    tableText: string,
    delays: Float32Array,
    model: DecayModelKind,
    overrides: ModelXyOverride[],
  ): EvolutionCard[];
  simulate1dLineshapes(
    xs: Float32Array,
    peaks: SimPeakSpec[],
    measured?: Float32Array | null,
  ): Sim1DResult;
  fitDosyPlane(
    plane: Float32Array,
    nx: number,
    ny: number,
    ppmAxis: Float32Array,
    bValues: Float32Array,
    dMin: number,
    dMax: number,
    nd: number,
    snrThreshold: number,
  ): DosyResult;
  combineIpAp(ip: Float32Array, ap: Float32Array): IpApCombined;
  pairIpapDoublets(
    sumPeaks: PeakCoord[],
    difPeaks: PeakCoord[],
    yObsMhz: number,
    options: IpapPairOptions,
  ): IpapPair[];
  matchHsqcTrosy(input: HsqcTrosyInput, options: HsqcTrosyOptions): HsqcTrosyResult;
  fitAcmeRegion(
    region: Float32Array,
    xHz: Float64Array,
    yHz: Float64Array,
    initial: AcmeSignalSpec,
  ): AcmeFitResult;
  fitAcmeMultiplet(region: Float32Array, xHz: Float64Array, yHz: Float64Array, options: AcmeOptions): AcmeFitResult;
  analyzeImageStack(
    stack: Float32Array,
    nFrames: number,
    nx: number,
    ny: number,
    xAxis: Float32Array,
    yAxis: Float32Array,
    roi: RoiShape,
    activeFrame: number,
    nComponents: number,
    center: boolean,
    scale: boolean,
  ): ImageStackAnalysis;
}

/** Where to load the `.wasm` from. Browsers and bundlers need nothing (the
 *  module sits next to its JS glue); Node passes the bytes. */
export type WasmSource = URL | string | Response | BufferSource | WebAssembly.Module;

interface GeneratedModule extends Dsp {
  default(init?: { module_or_path: WasmSource }): Promise<unknown>;
}

let loading: Promise<Dsp> | undefined;
let wasmUrl: string | URL | undefined;

/**
 * Loads the `.wasm` from `url` instead of beside the JavaScript, for bundlers
 * that do not carry it along. Call it before the first viewer is shown: once
 * the module is loaded it stays.
 */
export function setWasmUrl(url: string | URL): void {
  wasmUrl = url;
}

async function instantiate(wasm: WasmSource | undefined): Promise<Dsp> {
  // pkg/ exists only after `pnpm build:wasm`, so this import cannot be
  // type-resolved before the first build; GeneratedModule types it instead.
  // eslint-disable-next-line @typescript-eslint/ban-ts-comment
  // @ts-ignore -- generated by `pnpm build:wasm`
  const mod = (await import("../pkg/spex_dsp.js")) as GeneratedModule;
  await mod.default(wasm === undefined ? undefined : { module_or_path: wasm });
  return {
    phase1d: mod.phase1d,
    psFlags: mod.psFlags,
    autophase: mod.autophase,
    noiseMad: mod.noiseMad,
    fitXy: mod.fitXy,
    fitEvolutionTable: mod.fitEvolutionTable,
    simulate1dLineshapes: mod.simulate1dLineshapes,
    fitDosyPlane: mod.fitDosyPlane,
    combineIpAp: mod.combineIpAp,
    pairIpapDoublets: mod.pairIpapDoublets,
    matchHsqcTrosy: mod.matchHsqcTrosy,
    fitAcmeRegion: mod.fitAcmeRegion,
    fitAcmeMultiplet: mod.fitAcmeMultiplet,
    analyzeImageStack: mod.analyzeImageStack,
  };
}

/**
 * Loads the WASM module once and returns its functions. Later calls return
 * the same instance (and ignore `wasm`); a failed load can be retried.
 */
export function loadDsp(wasm?: WasmSource): Promise<Dsp> {
  if (!loading) {
    loading = instantiate(wasm ?? wasmUrl).catch((e: unknown) => {
      loading = undefined;
      throw e;
    });
  }
  return loading;
}
