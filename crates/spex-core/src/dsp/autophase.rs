//! Automatic zero-order phase correction: a port of NMRPipe's `phaseNMR`,
//! the search `basicAutoPhase.com` runs when a script asks for `-xP0 Auto`
//! (`docs/specs/P1_PROC_PARITY.md` §1, ticket `P1-19`).
//!
//! [`autophase`] tries every P0 from `p0_first` to `p0_last` in `p0_step`
//! increments (P1 fixed), phases the analysis rows, optionally subtracts a
//! temporary baseline from each row, scores the region with one metric and
//! keeps the best P0. It reproduces what the 64-bit `phaseNMR` binary
//! (NMRPipe 2026, `nmrbin.linux239_64`) does, read from its machine code and
//! checked against its `-verb` output:
//!
//! - **Phasing** (`phaseRI64`): point `k` (0-based) of an `N`-point row turns
//!   by `p0r + p1r k / N`, with `p0r = p0 * 6.2831853 / 360` rounded to
//!   single precision, `sincos` in double, everything else in single
//!   precision. Only points `x1 .. xn - 1` are phased: **the last point of
//!   the region keeps its unphased value** and still counts in the score.
//! - **Metrics**, accumulated in single precision over the rows `y1 ..= yn`
//!   and points `x1 ..= xn`, the best being the largest score (the first
//!   one on a tie): `SumNeg` sums the negative values; `Sum` all values;
//!   `Min`/`Max` take the smallest/largest value of all rows; `Rms` sums
//!   `-rms(row)`; `Balance` sums `-(min(left edge) - min(right edge))^2`
//!   over edges `bdx` points wide (`phaseNMR` also sums the edges, then
//!   discards the sums).
//! - **`adj180`** (default on for `Rms` and `Balance`): after the search,
//!   every row (not only the analysis rows) is phased with the best P0 over
//!   points `1 .. N - 1` and summed; if the total is negative, 180 is
//!   subtracted from a positive P0 or added to any other.
//! - **Temporary baseline**, per row and per trial phase, on the phased
//!   region only:
//!   - [`TempBaseline::Region`] (`-bx1/-bxn`): subtracts the mean of points
//!     `bx1 ..= bxn` of the row from the whole row. Points outside
//!     `x1 .. xn - 1` are unphased, so a signal-free region outside the
//!     analysis region subtracts the same constant at every P0.
//!   - [`TempBaseline::Auto`] (`-ord`, `-window`), as `baseMask2` +
//!     `polySub2`: the noise is the 33rd percentile of `|value - block
//!     mean|` (blocks of `window` points) divided by the normal quantile
//!     NMRPipe integrates numerically (0.42); a block whose standard
//!     deviation is at most 1.5 × noise marks its centre point; each mark
//!     becomes the mean of its `±(window - 1) / 2` neighbours; a polynomial
//!     of order `ord` (fewer if there are fewer marks) is fitted to them by
//!     least squares on `x = 10 i / count`, scaled so the largest positive
//!     mean is 10; the fit is subtracted from the region. No marks: nothing
//!     is subtracted.
//!
//! The windows and widths come in as points; `phaseNMR` rounds them as
//! `(int)(w + 0.5)`, clamps `window` to `1 ..= count / 2` and `bdx` to
//! `1 ..= count`. P0 advances in single precision (`p0 += step`), so a
//! fractional step drifts exactly as it does in NMRPipe.
//!
//! **Parity** (`tests/autophase_parity.rs`, references made by
//! `fixtures/golden/autophase/generate.csh`): 215 `phaseNMR` runs on a
//! 32-row band of the drb2d1 HSQC, the first 1H-15N plane of the HNCO and
//! three synthetic 1D lines, covering all six metrics (at least 20 runs each), no baseline, `-ord` 0/1/2, `-bx1/-bxn`,
//! explicit `-adj180`/`-noadj180`, steps of 0.1 to 2.5 and regions in %,
//! ppm, Hz and points. Starting from the real part alone, as
//! `basicAutoPhase.com` does, every run gives `phaseNMR`'s P0 exactly, and
//! its score to single-precision rounding (`balance` scores, squares of
//! differences of nearly equal minima, agree to rounding of those minima).
//! In 7 runs the P0 found is 360° from `phaseNMR`'s: the same correction,
//! where a search wider than 360° scores both ends equally. Those ties fall
//! the other way because [`hilbert_imag`] differs from `nmrPipe -fn HT` in
//! the last bit; given NMRPipe's own imaginaries the model picks the same
//! end. The polynomial fit is the one step not copied operation for
//! operation (`phaseNMR` uses an SVD, this a double-precision QR solve of
//! the same least-squares problem); it moves scores in the seventh digit.
//! On the whole HSQC plane with `basicAutoPhase.com`'s settings all six
//! metrics give `phaseNMR`'s P0 (`-rms`: -161 where `phaseNMR` says 199, the
//! same tie), and `-sumNeg` gives -98, the value nmrDraw found (§0.1). No
//! metric falls short of parity.

use serde::{Deserialize, Serialize};

use super::hilbert_imag;
use crate::CoreError;

/// One row of the analysis plane. Without `im` the imaginary part is
/// rebuilt by [`hilbert_imag`] (`zfht` = `HT -zf`), as `basicAutoPhase.com`
/// does with `nmrPipe -fn HT` before it runs `phaseNMR`.
#[derive(Debug, Clone, Copy)]
pub struct ComplexRow<'a> {
    pub re: &'a [f32],
    pub im: Option<&'a [f32]>,
}

/// `phaseNMR`'s phase-correction methods.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AutoPhaseMetric {
    /// `-sumNeg`: minimise the sum of negative values (the default).
    #[default]
    SumNeg,
    /// `-sum`: maximise the sum.
    Sum,
    /// `-min`: maximise the minimum value.
    Min,
    /// `-max`: maximise the maximum value.
    Max,
    /// `-rms`: minimise the RMS (sets `-adj180`).
    Rms,
    /// `-balance`: minimise the left/right edge difference (sets `-adj180`).
    Balance,
}

impl AutoPhaseMetric {
    pub const ALL: [Self; 6] = [
        Self::SumNeg,
        Self::Sum,
        Self::Min,
        Self::Max,
        Self::Rms,
        Self::Balance,
    ];

    /// The `phaseNMR` flag without its dash (`basicAutoPhase.com -apMode`).
    pub fn flag(self) -> &'static str {
        match self {
            Self::SumNeg => "sumNeg",
            Self::Sum => "sum",
            Self::Min => "min",
            Self::Max => "max",
            Self::Rms => "rms",
            Self::Balance => "balance",
        }
    }

    /// Whether `phaseNMR` applies `-adj180` unless told otherwise.
    pub fn default_adj180(self) -> bool {
        matches!(self, Self::Rms | Self::Balance)
    }
}

impl std::str::FromStr for AutoPhaseMetric {
    type Err = CoreError;

    fn from_str(s: &str) -> Result<Self, CoreError> {
        let s = s.trim_start_matches('-');
        Self::ALL
            .into_iter()
            .find(|m| m.flag().eq_ignore_ascii_case(s))
            .ok_or_else(|| CoreError::OutOfBounds(format!("unknown auto-phase metric {s:?}")))
    }
}

/// The temporary baseline correction applied at every trial phase.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TempBaseline {
    /// `-ord -1`.
    None,
    /// `-ord ord -window window`: automatic polynomial baseline. `window`
    /// is in points (fractional values are rounded as `phaseNMR` does).
    Auto { ord: u32, window: f64 },
    /// `-bx1 bx1 -bxn bxn` (with `-ord` ≥ 0): subtract the mean of this
    /// signal-free region, 1-based points of the row, inclusive.
    Region { bx1: usize, bxn: usize },
}

impl Default for TempBaseline {
    /// `basicAutoPhase.com`'s `-apOrd 0 -apWindow 8`.
    fn default() -> Self {
        Self::Auto {
            ord: 0,
            window: 8.0,
        }
    }
}

/// `phaseNMR`'s options, one field per flag. Points are 1-based and
/// inclusive as `phaseNMR` prints them; resolve `%`/ppm/Hz strings with
/// [`crate::axis::AxisCoord::index`] (positions) and
/// [`crate::axis::AxisCoord::width_points`] (`window`, `bdx`).
///
/// [`Default`] gives `basicAutoPhase.com`'s search (-200..200 step 1,
/// `sumNeg`, `-ord 0 -window 8`) over every point and row; `bdx` defaults
/// to `phaseNMR`'s 1 point (`basicAutoPhase.com` passes 0.1 ppm).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AutoPhaseOpts {
    /// `-x1`/`-ix1`: first point of the analysis region (clamped to the row).
    pub x1: usize,
    /// `-xn`/`-ixn`: last point of the analysis region (clamped to the row;
    /// the two are swapped if reversed).
    pub xn: usize,
    /// `-y1`/`-iy1`: first analysis row (1-based).
    pub y1: usize,
    /// `-yn`/`-iyn`: last analysis row.
    pub yn: usize,
    /// `-xP0First`, degrees.
    pub p0_first: f64,
    /// `-xP0Last`, degrees.
    pub p0_last: f64,
    /// `-xP0Step`, degrees (> 0).
    pub p0_step: f64,
    /// The fixed first-order phase (`-xP1First` = `-xP1Last`), degrees.
    pub p1: f64,
    pub metric: AutoPhaseMetric,
    /// `-adj180` / `-noadj180`; `None` takes the metric's default.
    pub adj180: Option<bool>,
    /// `-bdx`: edge width for [`AutoPhaseMetric::Balance`], in points.
    pub bdx: f64,
    pub baseline: TempBaseline,
    /// Zero-fill for the Hilbert transform of rows without an imaginary part.
    pub zfht: bool,
}

impl Default for AutoPhaseOpts {
    fn default() -> Self {
        Self {
            x1: 1,
            xn: usize::MAX,
            y1: 1,
            yn: usize::MAX,
            p0_first: -200.0,
            p0_last: 200.0,
            p0_step: 1.0,
            p1: 0.0,
            metric: AutoPhaseMetric::SumNeg,
            adj180: None,
            bdx: 1.0,
            baseline: TempBaseline::default(),
            zfht: false,
        }
    }
}

/// What [`autophase`] found.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoPhaseResult {
    /// The P0 to use (`PS -p0`), after any 180° adjustment.
    pub p0: f64,
    /// The fixed P1 the search used.
    pub p1: f64,
    /// The best score (single precision, as `phaseNMR -verb` prints it).
    pub score: f64,
    /// True when `adj180` added or removed 180° from the best P0.
    pub adjusted_180: bool,
    /// Every trial P0, in search order.
    pub curve_p0: Vec<f64>,
    /// The score at each trial P0 (higher is better).
    pub curve_score: Vec<f64>,
    /// The analysis region used, 1-based inclusive: `[x1, xn, y1, yn]`.
    pub region: [usize; 4],
    /// The baseline correction used, with `window` rounded and clamped.
    pub baseline: TempBaseline,
}

/// Trial phases beyond this are refused (a 0.001° step over 360° is 360 001).
pub const MAX_STEPS: usize = 1_000_000;

/// Runs the `phaseNMR` search over `rows` (the whole plane: every row takes
/// part in the `adj180` check, the rows `y1 ..= yn` in the search).
pub fn autophase(
    rows: &[ComplexRow<'_>],
    opts: &AutoPhaseOpts,
) -> Result<AutoPhaseResult, CoreError> {
    let bad = |m: String| Err(CoreError::OutOfBounds(m));
    let Some(first) = rows.first() else {
        return bad("auto-phase needs at least one row".into());
    };
    let n = first.re.len();
    if n == 0 {
        return bad("auto-phase rows are empty".into());
    }
    for (j, r) in rows.iter().enumerate() {
        if r.re.len() != n || r.im.is_some_and(|im| im.len() != n) {
            return bad(format!(
                "row {} does not have {n} real and imaginary points",
                j + 1
            ));
        }
    }
    for (name, v) in [
        ("p0First", opts.p0_first),
        ("p0Last", opts.p0_last),
        ("p0Step", opts.p0_step),
        ("p1", opts.p1),
        ("bdx", opts.bdx),
    ] {
        if !v.is_finite() {
            return bad(format!("auto-phase {name} must be finite, got {v}"));
        }
    }
    if opts.p0_step as f32 <= 0.0 {
        return bad(format!(
            "auto-phase p0Step must be positive, got {}",
            opts.p0_step
        ));
    }

    let clamp = |v: usize, len: usize| v.clamp(1, len);
    let (mut x1, mut xn) = (clamp(opts.x1, n), clamp(opts.xn, n));
    if x1 > xn {
        std::mem::swap(&mut x1, &mut xn);
    }
    let (mut y1, mut yn) = (clamp(opts.y1, rows.len()), clamp(opts.yn, rows.len()));
    if y1 > yn {
        std::mem::swap(&mut y1, &mut yn);
    }
    let count = xn + 1 - x1;
    let round = |w: f64| {
        let r = (w + 0.5).trunc();
        if r.is_finite() && r >= 1.0 {
            r as usize
        } else {
            1
        }
    };
    let bdx = round(opts.bdx).min(count);
    let baseline = match opts.baseline {
        TempBaseline::None => Baseline::None,
        TempBaseline::Auto { ord, window } => {
            if !window.is_finite() {
                return bad(format!("auto-phase window must be finite, got {window}"));
            }
            Baseline::Auto {
                ord: ord as usize,
                window: round(window).min(count / 2).max(1),
            }
        }
        TempBaseline::Region { bx1, bxn } => {
            if bx1 == 0 || bxn == 0 || bx1.max(bxn) > n {
                return bad(format!(
                    "baseline region {bx1}..{bxn} is outside the row (1..{n})"
                ));
            }
            let (a, b) = (bx1.min(bxn), bx1.max(bxn));
            Baseline::Region { bx1: a, bxn: b }
        }
    };

    let mut steps = Vec::new();
    let (last, step) = (opts.p0_last as f32, opts.p0_step as f32);
    let mut p = opts.p0_first as f32;
    while last >= p {
        if steps.len() == MAX_STEPS {
            return bad(format!("auto-phase search has more than {MAX_STEPS} steps"));
        }
        steps.push(p);
        let next = p + step;
        if next == p {
            return bad(format!(
                "auto-phase p0Step {step} is too small to advance from {p}"
            ));
        }
        p = next;
    }

    // Imaginary parts, rebuilt once per row as nmrPipe -fn HT would.
    let adj180 = opts.adj180.unwrap_or(opts.metric.default_adj180());
    let wanted = |j: usize| adj180 || (y1 - 1..yn).contains(&j);
    let imags: Vec<Option<Vec<f32>>> = rows
        .iter()
        .enumerate()
        .map(|(j, r)| (r.im.is_none() && wanted(j)).then(|| hilbert_imag(r.re, opts.zfht)))
        .collect();
    let imag = |j: usize| -> &[f32] {
        match (&imags[j], rows[j].im) {
            (Some(v), _) => v,
            (None, Some(im)) => im,
            (None, None) => unreachable!("imaginary part rebuilt for every row used"),
        }
    };
    let search_rows: Vec<(&[f32], &[f32])> = (y1 - 1..yn).map(|j| (rows[j].re, imag(j))).collect();

    let p1 = opts.p1 as f32;
    let job = Search {
        rows: &search_rows,
        n,
        x1,
        xn,
        bdx,
        p1,
        metric: opts.metric,
        baseline,
    };
    let scores = job.scores(&steps);

    let mut best = 0;
    for (i, s) in scores.iter().enumerate().skip(1) {
        if *s > scores[best] {
            best = i;
        }
    }
    let mut p0 = steps[best];
    let mut adjusted_180 = false;
    if adj180 {
        let angles = Angles::new(p0, p1, n, 1, n);
        let mut total = 0f32;
        let mut buf = vec![0f32; n];
        for (j, row) in rows.iter().enumerate() {
            angles.phase_real(row.re, imag(j), 0, n, &mut buf);
            let mut sum = 0f32;
            for v in &buf {
                sum += *v;
            }
            total += sum;
        }
        if 0.0 > total {
            p0 = if p0 > 0.0 { p0 - 180.0 } else { p0 + 180.0 };
            adjusted_180 = true;
        }
    }

    Ok(AutoPhaseResult {
        p0: f64::from(p0),
        p1: f64::from(p1),
        score: f64::from(scores[best]),
        adjusted_180,
        curve_p0: steps.iter().map(|&p| f64::from(p)).collect(),
        curve_score: scores.iter().map(|&s| f64::from(s)).collect(),
        region: [x1, xn, y1, yn],
        baseline: match baseline {
            Baseline::None => TempBaseline::None,
            Baseline::Auto { ord, window } => TempBaseline::Auto {
                ord: ord as u32,
                window: window as f64,
            },
            Baseline::Region { bx1, bxn } => TempBaseline::Region { bx1, bxn },
        },
    })
}

#[derive(Debug, Clone, Copy)]
enum Baseline {
    None,
    Auto { ord: usize, window: usize },
    Region { bx1: usize, bxn: usize },
}

/// The phase factors `phaseRI64` applies to points `first - 1 .. last - 1`
/// (0-based) of an `n`-point row.
struct Angles {
    /// `(cos, sin)` per phased point, or one pair when P1 is zero.
    cs: Vec<(f32, f32)>,
    start: usize,
    end: usize,
    identity: bool,
}

impl Angles {
    fn new(p0: f32, p1: f32, n: usize, first: usize, last: usize) -> Self {
        let (start, end) = (first - 1, last.saturating_sub(1).max(first - 1));
        if p0 == 0.0 && p1 == 0.0 {
            return Self {
                cs: Vec::new(),
                start,
                end,
                identity: true,
            };
        }
        // phaseRI64's own truncated 2 pi, kept for bit-identical angles.
        #[allow(clippy::approx_constant)]
        let rad = |deg: f32| (f64::from(deg) * 6.283_185_3 / 360.0) as f32;
        let (p0r, p1r, nf) = (rad(p0), rad(p1), n as f32);
        let factor = |k: usize| {
            let a = (k as f32 * p1r) / nf + p0r;
            let (s, c) = f64::from(a).sin_cos();
            (c as f32, s as f32)
        };
        let cs = if p1r == 0.0 {
            vec![factor(start)]
        } else {
            (start..end).map(factor).collect()
        };
        Self {
            cs,
            start,
            end,
            identity: false,
        }
    }

    /// Phased real part of points `from .. to` of a row into `out`.
    fn phase_real(&self, re: &[f32], im: &[f32], from: usize, to: usize, out: &mut [f32]) {
        let out = &mut out[..to - from];
        if self.identity {
            out.copy_from_slice(&re[from..to]);
            return;
        }
        let (a, b) = (self.start.clamp(from, to), self.end.clamp(from, to));
        out[..a - from].copy_from_slice(&re[from..a]);
        out[b - from..].copy_from_slice(&re[b..to]);
        let (o, r, m) = (&mut out[a - from..b - from], &re[a..b], &im[a..b]);
        if let [(c, s)] = self.cs[..] {
            for ((o, &r), &m) in o.iter_mut().zip(r).zip(m) {
                *o = c * r - s * m;
            }
        } else {
            let cs = &self.cs[a - self.start..b - self.start];
            for (((o, &r), &m), &(c, s)) in o.iter_mut().zip(r).zip(m).zip(cs) {
                *o = c * r - s * m;
            }
        }
    }
}

struct Search<'a> {
    rows: &'a [(&'a [f32], &'a [f32])],
    n: usize,
    x1: usize,
    xn: usize,
    bdx: usize,
    p1: f32,
    metric: AutoPhaseMetric,
    baseline: Baseline,
}

impl Search<'_> {
    /// The score of every trial P0. Each trial is independent, so native
    /// builds spread them over threads; the result does not depend on how.
    fn scores(&self, steps: &[f32]) -> Vec<f32> {
        #[cfg(not(target_arch = "wasm32"))]
        {
            let work = steps.len() * self.rows.len() * (self.xn + 1 - self.x1);
            let threads = std::thread::available_parallelism()
                .map_or(1, |n| n.get())
                .min(steps.len());
            if threads > 1 && work >= 1 << 18 {
                let chunk = steps.len().div_ceil(threads);
                let mut out = vec![0f32; steps.len()];
                std::thread::scope(|scope| {
                    for (part, ps) in out.chunks_mut(chunk).zip(steps.chunks(chunk)) {
                        scope.spawn(move || {
                            let mut scratch = Scratch::new(self.n);
                            for (o, &p0) in part.iter_mut().zip(ps) {
                                *o = self.score(p0, &mut scratch);
                            }
                        });
                    }
                });
                return out;
            }
        }
        let mut scratch = Scratch::new(self.n);
        steps
            .iter()
            .map(|&p0| self.score(p0, &mut scratch))
            .collect()
    }

    fn score(&self, p0: f32, s: &mut Scratch) -> f32 {
        let angles = Angles::new(p0, self.p1, self.n, self.x1, self.xn);
        let (lo, hi) = (self.x1 - 1, self.xn);
        let count = hi - lo;
        let mut score = 0f32;
        for (j, &(re, im)) in self.rows.iter().enumerate() {
            let region = &mut s.row[..count];
            match self.baseline {
                Baseline::None => angles.phase_real(re, im, lo, hi, region),
                Baseline::Region { bx1, bxn } => {
                    // Mean of the (possibly unphased) signal-free points.
                    let b = &mut s.aux[..bxn + 1 - bx1];
                    angles.phase_real(re, im, bx1 - 1, bxn, b);
                    let mut sum = 0f32;
                    for v in b.iter() {
                        sum += *v;
                    }
                    let mean = sum / b.len() as f32;
                    let region = &mut s.row[..count];
                    angles.phase_real(re, im, lo, hi, region);
                    for v in region.iter_mut() {
                        *v += -mean;
                    }
                }
                Baseline::Auto { ord, window } => {
                    angles.phase_real(re, im, lo, hi, region);
                    auto_baseline(&mut s.row[..count], ord, window, &mut s.aux, &mut s.mask);
                }
            }
            let region = &s.row[..count];
            match self.metric {
                AutoPhaseMetric::SumNeg => {
                    for &v in region {
                        if 0.0 > v {
                            score += v;
                        }
                    }
                }
                AutoPhaseMetric::Sum => {
                    for &v in region {
                        score += v;
                    }
                }
                AutoPhaseMetric::Min => {
                    let m = v_min(region);
                    score = if j == 0 || m < score { m } else { score };
                }
                AutoPhaseMetric::Max => {
                    let m = v_max(region);
                    score = if j == 0 || m > score { m } else { score };
                }
                AutoPhaseMetric::Rms => {
                    let mut ss = 0f32;
                    for &v in region {
                        ss += v * v;
                    }
                    score -= (ss / count as f32).sqrt();
                }
                AutoPhaseMetric::Balance => {
                    let d = v_min(&region[..self.bdx]) - v_min(&region[count - self.bdx..]);
                    score -= d * d;
                }
            }
        }
        score
    }
}

struct Scratch {
    row: Vec<f32>,
    aux: Vec<f32>,
    mask: Vec<usize>,
}

impl Scratch {
    fn new(n: usize) -> Self {
        Self {
            row: vec![0.0; n],
            aux: vec![0.0; n],
            mask: vec![0; n],
        }
    }
}

/// `vMin64`: `minss` semantics (the earlier value is kept on a tie or NaN).
fn v_min(v: &[f32]) -> f32 {
    let mut m = v[0];
    for &x in v {
        m = if x < m { x } else { m };
    }
    m
}

fn v_max(v: &[f32]) -> f32 {
    let mut m = v[0];
    for &x in v {
        m = if x > m { x } else { m };
    }
    m
}

// ---- Automatic temporary baseline (baseMask2 + polySub2) -------------------

/// `phaseNMR`'s `-ord`/`-window` correction of one region, in place.
fn auto_baseline(d: &mut [f32], ord: usize, window: usize, tmp: &mut [f32], mask: &mut [usize]) {
    let n = d.len();
    let mask = &mut mask[..n];
    mask.fill(0);
    let threshold = 1.5 * spec_noise(d, window, &mut tmp[..n]);
    let mut i = 0;
    while i < n {
        let len = window.min(n - i);
        if threshold >= std_dev(&d[i..i + len]) {
            let half = (len - 1) / 2;
            mask[i + half] = half;
        }
        i += len;
    }

    // Mean around each marked point, scaled so the largest positive is 10.
    let xscale = (10.0 / n as f64) as f32;
    let mut xs = Vec::new();
    let mut ys = Vec::new();
    let mut top = 0f32;
    for (i, &m) in mask.iter().enumerate() {
        if m == 0 {
            continue;
        }
        let lo = i.saturating_sub(m).min(n - 1);
        let hi = (i + m).min(n - 1);
        let mut sum = 0f32;
        for v in &d[lo..=hi] {
            sum += *v;
        }
        let mean = sum / ((hi as f32 + 1.0) - lo as f32);
        xs.push(i as f32 * xscale);
        ys.push(mean);
        if mean > top.abs() {
            top = mean;
        }
    }
    if xs.is_empty() {
        return;
    }
    let scale = if top == 0.0 { 1.0 } else { 10.0 / top };
    for y in &mut ys {
        *y *= scale;
    }
    let fit_ord = ord.min(xs.len() - 1);
    let mut coef = least_squares_poly(&xs, &ys, fit_ord);
    coef.resize(ord + 1, 0.0);
    for (i, v) in d.iter_mut().enumerate() {
        let x = i as f32 * xscale;
        let (mut b, mut acc) = (1f32, 0f32);
        for &c in &coef {
            acc += c * b;
            b *= x;
        }
        *v -= acc / scale;
    }
}

/// `getStdDev64`: single-precision mean of `x / n`, then the sample
/// deviation (a one-point block reports its own value).
fn std_dev(b: &[f32]) -> f32 {
    let n = b.len();
    if n == 1 {
        return b[0];
    }
    let inv = 1.0 / n as f32;
    let mut mean = 0f32;
    for &v in b {
        mean += v * inv;
    }
    let mut ss = 0f32;
    for &v in b {
        let d = mean - v;
        ss += d * d;
    }
    (f64::from(ss) / f64::from((n - 1) as f32)).sqrt() as f32
}

/// `getSpecNoise(..., frac = 0.33)`: the `frac` quantile of `|value - block
/// mean|` over blocks of `window`, divided by [`normal_quantile`]`(frac)`.
fn spec_noise(d: &[f32], window: usize, tmp: &mut [f32]) -> f32 {
    const FRAC: f32 = 0.33;
    let n = d.len();
    tmp.copy_from_slice(d);
    let mut i = 0;
    while i < n {
        let len = window.min(n - i);
        let block = &mut tmp[i..i + len];
        let mut sum = 0f32;
        for v in block.iter() {
            sum += *v;
        }
        let mean = sum / len as f32;
        for v in block.iter_mut() {
            *v = (*v - mean).abs();
        }
        i += len;
    }
    let idx = ((n as f32 * FRAC) as usize).min(n - 1);
    let (_, v, _) = tmp.select_nth_unstable_by(idx, f32::total_cmp);
    let dev = normal_quantile(FRAC);
    if dev > 0.0 { *v / dev } else { 0.0 }
}

/// The `x` at which `P(|Z| < x)` first reaches `frac`, integrated the way
/// `getSpecNoise` does: steps of 0.01 (single precision), at most 500.
fn normal_quantile(frac: f32) -> f32 {
    let target = frac.min(1.0);
    let (mut x, mut acc) = (0f32, 0f32);
    for _ in 0..500 {
        let xd = f64::from(x);
        acc = (f64::from(acc)
            + (-0.5 * xd * xd).exp() * f64::from(0.02f32) / 2.506_591_310_924_060_5)
            as f32;
        if acc >= target {
            break;
        }
        x += 0.01;
    }
    x
}

/// Least-squares polynomial coefficients (lowest order first) through
/// `(xs, ys)`, with the design matrix built in single precision as
/// NMRPipe's `powerOfX` does and solved by Householder QR in double.
fn least_squares_poly(xs: &[f32], ys: &[f32], ord: usize) -> Vec<f32> {
    let (m, k) = (xs.len(), ord + 1);
    let mut a = vec![0f64; m * k];
    for (r, &x) in xs.iter().enumerate() {
        let mut p = 1f32;
        for c in 0..k {
            a[r * k + c] = f64::from(p);
            p *= x;
        }
    }
    let mut b: Vec<f64> = ys.iter().map(|&y| f64::from(y)).collect();
    for c in 0..k {
        let norm = (c..m).map(|r| a[r * k + c].powi(2)).sum::<f64>().sqrt();
        if norm == 0.0 {
            continue;
        }
        let alpha = if a[c * k + c] > 0.0 { -norm } else { norm };
        let mut v: Vec<f64> = (c..m).map(|r| a[r * k + c]).collect();
        v[0] -= alpha;
        let vv: f64 = v.iter().map(|x| x * x).sum();
        if vv == 0.0 {
            continue;
        }
        for cc in c..k {
            let dot: f64 = (c..m).map(|r| v[r - c] * a[r * k + cc]).sum();
            let f = 2.0 * dot / vv;
            for r in c..m {
                a[r * k + cc] -= f * v[r - c];
            }
        }
        let dot: f64 = (c..m).map(|r| v[r - c] * b[r]).sum();
        let f = 2.0 * dot / vv;
        for r in c..m {
            b[r] -= f * v[r - c];
        }
    }
    let mut coef = vec![0f64; k];
    for c in (0..k).rev() {
        let diag = a[c * k + c];
        let rest: f64 = (c + 1..k).map(|cc| a[c * k + cc] * coef[cc]).sum();
        coef[c] = if diag.abs() > 1e-12 * a[0].abs().max(1.0) {
            (b[c] - rest) / diag
        } else {
            0.0
        };
    }
    coef.into_iter().map(|c| c as f32).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Absorptive Lorentzians (imaginary part from [`hilbert_imag`], as
    /// NMRPipe's `HT` makes it) turned by `-phase`.
    fn lines(n: usize, phase: f64) -> (Vec<f32>, Vec<f32>) {
        let mut ab = vec![0f32; n];
        for (c, w, a) in [(0.2, 3.0, 100.0), (0.5, 5.0, 60.0), (0.8, 2.0, 80.0)] {
            let c = c * n as f64;
            for (i, v) in ab.iter_mut().enumerate() {
                let d = (i as f64 - c) / w;
                *v += (a / (1.0 + d * d)) as f32;
            }
        }
        let di = hilbert_imag(&ab, false);
        let (s, co) = (-phase.to_radians()).sin_cos();
        let re = ab
            .iter()
            .zip(&di)
            .map(|(&r, &m)| (f64::from(r) * co - f64::from(m) * s) as f32);
        let im = ab
            .iter()
            .zip(&di)
            .map(|(&r, &m)| (f64::from(r) * s + f64::from(m) * co) as f32);
        (re.collect(), im.collect())
    }

    #[test]
    fn finds_a_known_phase() {
        let (re, im) = lines(512, 37.0);
        let rows = [ComplexRow {
            re: &re,
            im: Some(&im),
        }];
        let metric = AutoPhaseMetric::SumNeg;
        {
            let opts = AutoPhaseOpts {
                metric,
                baseline: TempBaseline::None,
                ..Default::default()
            };
            let r = autophase(&rows, &opts).unwrap();
            assert!((r.p0 - 37.0).abs() <= 5.0, "{metric:?}: {}", r.p0);
            assert_eq!(r.curve_p0.len(), 401);
            assert_eq!(r.region, [1, 512, 1, 1]);
        }
    }

    #[test]
    fn the_curve_peaks_at_the_result() {
        let (re, im) = lines(256, -120.0);
        let rows = [ComplexRow {
            re: &re,
            im: Some(&im),
        }];
        let opts = AutoPhaseOpts {
            baseline: TempBaseline::None,
            ..Default::default()
        };
        let r = autophase(&rows, &opts).unwrap();
        let best = r.curve_score.iter().cloned().fold(f64::MIN, f64::max);
        assert_eq!(best, r.score);
        let at = r.curve_score.iter().position(|&s| s == best).unwrap();
        assert_eq!(r.curve_p0[at], r.p0);
        // sumNeg is biased by the overlapping dispersive wings.
        assert!((r.p0 + 120.0).abs() <= 8.0, "{}", r.p0);
    }

    #[test]
    fn rebuilds_missing_imaginaries() {
        let (re, im) = lines(512, 60.0);
        let with = autophase(
            &[ComplexRow {
                re: &re,
                im: Some(&im),
            }],
            &AutoPhaseOpts::default(),
        )
        .unwrap();
        let without = autophase(
            &[ComplexRow { re: &re, im: None }],
            &AutoPhaseOpts::default(),
        )
        .unwrap();
        assert!(
            (with.p0 - without.p0).abs() <= 1.0,
            "{} vs {}",
            with.p0,
            without.p0
        );
    }

    #[test]
    fn adj180_flips_a_negative_answer() {
        // At P0 = 20 these lines are absorptive but upside down (they need
        // 200); a search confined to 10..30 lands there and adj180 flips it.
        let (re, im) = lines(256, 200.0);
        let rows = [ComplexRow {
            re: &re,
            im: Some(&im),
        }];
        let opts = AutoPhaseOpts {
            metric: AutoPhaseMetric::Rms,
            p0_first: 10.0,
            p0_last: 30.0,
            baseline: TempBaseline::None,
            ..Default::default()
        };
        let r = autophase(&rows, &opts).unwrap();
        let plain = autophase(
            &rows,
            &AutoPhaseOpts {
                adj180: Some(false),
                ..opts.clone()
            },
        )
        .unwrap();
        assert!(!plain.adjusted_180);
        assert!(r.adjusted_180);
        assert_eq!(r.p0, plain.p0 - 180.0);
        assert_eq!(r.score, plain.score);
    }

    #[test]
    fn rejects_bad_options() {
        let re = vec![1f32; 16];
        let rows = [ComplexRow { re: &re, im: None }];
        let with = |o: AutoPhaseOpts| autophase(&rows, &o);
        assert!(autophase(&[], &AutoPhaseOpts::default()).is_err());
        assert!(
            with(AutoPhaseOpts {
                p0_step: 0.0,
                ..Default::default()
            })
            .is_err()
        );
        assert!(
            with(AutoPhaseOpts {
                p0_step: -1.0,
                ..Default::default()
            })
            .is_err()
        );
        assert!(
            with(AutoPhaseOpts {
                p1: f64::NAN,
                ..Default::default()
            })
            .is_err()
        );
        assert!(
            with(AutoPhaseOpts {
                p0_step: 1e-9,
                ..Default::default()
            })
            .is_err()
        );
        let region = TempBaseline::Region { bx1: 3, bxn: 40 };
        assert!(
            with(AutoPhaseOpts {
                baseline: region,
                ..Default::default()
            })
            .is_err()
        );
        let short = [ComplexRow {
            re: &re,
            im: Some(&re[..8]),
        }];
        assert!(autophase(&short, &AutoPhaseOpts::default()).is_err());
    }

    #[test]
    fn regions_are_clamped_and_swapped() {
        let (re, im) = lines(128, 0.0);
        let rows = [ComplexRow {
            re: &re,
            im: Some(&im),
        }];
        let opts = AutoPhaseOpts {
            x1: 500,
            xn: 0,
            y1: 3,
            yn: 1,
            ..Default::default()
        };
        assert_eq!(autophase(&rows, &opts).unwrap().region, [1, 128, 1, 1]);
    }

    #[test]
    fn normal_quantile_matches_phase_nmr_integration() {
        // Left-rectangle sums of the normal density pass 0.33 at x = 0.42
        // (the exact quantile is 0.4261).
        assert!((normal_quantile(0.33) - 0.42).abs() < 1e-5);
    }

    #[test]
    fn least_squares_recovers_a_polynomial() {
        let xs: Vec<f32> = (0..20).map(|i| i as f32 * 0.5).collect();
        let ys: Vec<f32> = xs.iter().map(|x| 2.0 - 0.5 * x + 0.25 * x * x).collect();
        let c = least_squares_poly(&xs, &ys, 2);
        assert!(
            (c[0] - 2.0).abs() < 1e-4 && (c[1] + 0.5).abs() < 1e-4 && (c[2] - 0.25).abs() < 1e-5
        );
        assert!((least_squares_poly(&xs, &ys, 0)[0] - ys.iter().sum::<f32>() / 20.0).abs() < 1e-4);
    }
}
