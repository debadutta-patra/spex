//! Couplings and RDCs from HSQC and TROSY spectra
//! (`docs/specs/P3_FITTING_VIEWERS.md` §`P3-03`).
//!
//! An HSQC peak sits at the centre of the undecoupled multiplet, a TROSY peak
//! on one corner of it: J/2 away in both dimensions. `J` is read from the
//! indirect dimension, where lines are narrow; the direct dimension only helps
//! to find the partner. The same in an aligned sample gives `J + D`.
//!
//! Pure Rust (WASM-compatible, zero filesystem I/O).

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::coupling::{PeakCoord, is_assigned};

/// Peaks of one sample.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HsqcTrosySample {
    pub hsqc: Vec<PeakCoord>,
    pub trosy: Vec<PeakCoord>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HsqcTrosyInput {
    /// The assigned peaks to follow, on any referencing. Empty follows the
    /// isotropic HSQC's own peaks.
    #[serde(default)]
    pub reference: Vec<PeakCoord>,
    pub isotropic: HsqcTrosySample,
    #[serde(default)]
    pub aligned: Option<HsqcTrosySample>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HsqcTrosyOptions {
    pub x_obs_mhz: f64,
    pub y_obs_mhz: f64,
    /// Range of the isotropic `J`.
    pub j_min_hz: f64,
    pub j_max_hz: f64,
    /// Largest `|RDC|`: widens the range of `J` for the aligned sample.
    pub max_rdc_hz: f64,
}

/// One HSQC peak and its TROSY partner.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Splitting {
    pub hsqc_index: i64,
    pub trosy_index: i64,
    pub hsqc_x_ppm: f64,
    pub hsqc_y_ppm: f64,
    pub trosy_x_ppm: f64,
    pub trosy_y_ppm: f64,
    /// Twice the distance in y: the size of the splitting, always positive.
    pub j_hz: f64,
    pub dj_hz: f64,
    /// The peaks lie far from where they should, or others fit nearly as well
    /// and give another `J`.
    pub uncertain: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HsqcTrosyRow {
    pub id: i64,
    pub assignment: String,
    pub isotropic: Option<Splitting>,
    pub aligned: Option<Splitting>,
    pub rdc_hz: Option<f64>,
    pub drdc_hz: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HsqcTrosyResult {
    pub rows: Vec<HsqcTrosyRow>,
    /// Shift found from the reference to each HSQC, `[x, y]` in ppm.
    pub isotropic_shift: [f64; 2],
    pub aligned_shift: Option<[f64; 2]>,
    /// Side of the TROSY peak from the HSQC peak: `+1` for higher ppm.
    pub x_way: f64,
    pub y_way: f64,
}

/// Farthest that the referencing of two peak lists may differ, `[x, y]` ppm.
const MAX_SHIFT_PPM: [f64; 2] = [0.3, 3.0];
/// Typical distance of a peak from its place in the reference, once the shift
/// is taken out. An aligned sample has another buffer, so its peaks move.
const ISO_WIDTH_PPM: [f64; 2] = [0.015, 0.10];
const ALN_WIDTH_PPM: [f64; 2] = [0.025, 0.15];
/// Typical disagreement between the J of the two dimensions. Aligned samples
/// have broad 1H lines (unresolved 1H-1H couplings), some of them far off.
const ISO_AGREE_HZ: f64 = 15.0;
const ALN_AGREE_HZ: f64 = 20.0;
/// Typical spread of isotropic J: one-bond couplings of one kind are alike.
const ISO_J_SPREAD_HZ: f64 = 3.0;
/// Typical spread, as a logarithm, of the TROSY-to-HSQC height ratio.
const HEIGHT_SPREAD: f64 = 0.3;
/// Peaks farther than this many widths from their place are not candidates.
const MAX_WIDTHS: f64 = 4.0;
/// Two J closer than this are the same answer.
const SAME_J_HZ: f64 = 2.0;
/// Score within which another candidate makes a match uncertain.
const RIVAL_SCORE: f64 = 2.5;
/// The same for another residue with a claim on one of the peaks.
const CONTEST_SCORE: f64 = 0.5;
/// Score from which a match is uncertain even without a rival.
const POOR_SCORE: f64 = 6.0;
/// Peaks used to find the referencing shift.
const SHIFT_PEAKS: usize = 150;

fn strongest(peaks: &[PeakCoord], n: usize) -> Vec<&PeakCoord> {
    let mut v: Vec<&PeakCoord> = peaks.iter().collect();
    v.sort_by(|a, b| b.height.abs().total_cmp(&a.height.abs()));
    v.truncate(n);
    v
}

fn median(mut v: Vec<f64>) -> f64 {
    v.sort_by(f64::total_cmp);
    match v.len() {
        0 => 0.0,
        n if n % 2 == 1 => v[n / 2],
        n => 0.5 * (v[n / 2 - 1] + v[n / 2]),
    }
}

/// The one shift `[x, y]` that puts most of `reference` on `peaks`.
pub fn find_shift(reference: &[PeakCoord], peaks: &[PeakCoord], width: [f64; 2]) -> [f64; 2] {
    let refs = strongest(reference, SHIFT_PEAKS);
    // Peaks far down in the noise would fill every gap.
    let peaks = strongest(peaks, (2 * reference.len()).max(20));
    // How well the shift fits, and the offsets left of the peaks that fit.
    let fit = |sx: f64, sy: f64| {
        let mut total = 0.0;
        let mut left = Vec::new();
        for r in &refs {
            let mut best = (MAX_WIDTHS, 0.0, 0.0);
            for p in &peaks {
                let dx = p.x_ppm - r.x_ppm - sx;
                let dy = p.y_ppm - r.y_ppm - sy;
                let d2 = (dx / width[0]).powi(2) + (dy / width[1]).powi(2);
                if d2 < best.0 {
                    best = (d2, dx, dy);
                }
            }
            if best.0 < MAX_WIDTHS {
                total += (-0.5 * best.0).exp();
                left.push((best.1, best.2));
            }
        }
        (total, left)
    };
    let steps = [0, 1].map(|k| (MAX_SHIFT_PPM[k] / width[k]).ceil() as i32);
    let mut best = ([0.0, 0.0], 0.0);
    for iy in -steps[1]..=steps[1] {
        for ix in -steps[0]..=steps[0] {
            let (sx, sy) = (f64::from(ix) * width[0], f64::from(iy) * width[1]);
            // Of two equal fits, the smaller shift.
            let away = f64::from(ix.abs()) / f64::from(steps[0].max(1))
                + f64::from(iy.abs()) / f64::from(steps[1].max(1));
            let score = fit(sx, sy).0 * (1.0 - 0.02 * away);
            if score > best.1 {
                best = ([sx, sy], score);
            }
        }
    }
    let mut shift = best.0;
    for _ in 0..5 {
        let (_, left) = fit(shift[0], shift[1]);
        shift[0] += median(left.iter().map(|d| d.0).collect());
        shift[1] += median(left.iter().map(|d| d.1).collect());
    }
    shift
}

/// Logarithm of the ratio of two heights; none when either is unknown (0).
fn log_ratio(a: &PeakCoord, b: &PeakCoord) -> Option<f64> {
    let ratio = (a.height / b.height).abs();
    (ratio.is_normal()).then(|| ratio.ln())
}

/// Square of a deviation in widths, but growing slowly once it is unusual: a
/// few peaks are far off (broad 1H lines, overlap), and how far says little.
fn tolerant(widths: f64) -> f64 {
    2.0 * (0.5 * widths * widths).ln_1p()
}

/// What a first round of matches tells about a sample.
#[derive(Clone, Copy, Default)]
struct Usual {
    /// Logarithm of the TROSY-to-HSQC height ratio.
    height: Option<f64>,
    j_hz: Option<f64>,
}

struct Candidate {
    reference: usize,
    hsqc: usize,
    trosy: usize,
    j: f64,
    score: f64,
}

/// What stays the same while one sample is matched.
struct Matching<'a> {
    reference: &'a [PeakCoord],
    sample: &'a HsqcTrosySample,
    options: &'a HsqcTrosyOptions,
    shift: [f64; 2],
    width: [f64; 2],
    agree_hz: f64,
    /// Typical spread of J in the sample; none when it differs by residue.
    j_spread_hz: Option<f64>,
    /// Allowed splitting of each reference peak.
    j_range: Vec<(f64, f64)>,
}

impl Matching<'_> {
    /// The peak that carries the assignment, when exactly one does.
    fn by_name(peaks: &[PeakCoord]) -> BTreeMap<&str, Option<usize>> {
        let mut names = BTreeMap::new();
        for (i, p) in peaks.iter().enumerate() {
            if is_assigned(&p.assignment) {
                names
                    .entry(p.assignment.as_str())
                    .and_modify(|v| *v = None)
                    .or_insert(Some(i));
            }
        }
        names
    }

    /// Every possible match, best first.
    fn candidates(&self, x_way: f64, y_way: f64, usual: Usual) -> Vec<Candidate> {
        let (x_obs, y_obs) = (self.options.x_obs_mhz.abs(), self.options.y_obs_mhz.abs());
        let hsqc_names = Self::by_name(&self.sample.hsqc);
        let trosy_names = Self::by_name(&self.sample.trosy);
        let mut out = Vec::new();
        for (ri, r) in self.reference.iter().enumerate() {
            let named = |names: &BTreeMap<&str, Option<usize>>| {
                names.get(r.assignment.as_str()).copied().flatten()
            };
            let (hsqc_named, trosy_named) = (named(&hsqc_names), named(&trosy_names));
            for (hi, h) in self.sample.hsqc.iter().enumerate() {
                let dx = (h.x_ppm - r.x_ppm - self.shift[0]) / self.width[0];
                let dy = (h.y_ppm - r.y_ppm - self.shift[1]) / self.width[1];
                let place = dx * dx + dy * dy;
                // The user's assignment decides over the position.
                let at_place = match hsqc_named {
                    Some(k) => k == hi,
                    None => place <= MAX_WIDTHS * MAX_WIDTHS,
                };
                if !at_place {
                    continue;
                }
                for (ti, t) in self.sample.trosy.iter().enumerate() {
                    if trosy_named.is_some_and(|k| k != ti) {
                        continue;
                    }
                    let j = 2.0 * y_way * (t.y_ppm - h.y_ppm) * y_obs;
                    if j < self.j_range[ri].0 || j > self.j_range[ri].1 {
                        continue;
                    }
                    let j_x = 2.0 * x_way * (t.x_ppm - h.x_ppm) * x_obs;
                    let agree = (j_x - j) / self.agree_hz;
                    if trosy_named.is_none() && agree.abs() > MAX_WIDTHS {
                        continue;
                    }
                    let place = if hsqc_named.is_some() { 0.0 } else { place };
                    let odd_j = match (usual.j_hz, self.j_spread_hz) {
                        (Some(usual), Some(spread)) => (j - usual) / spread,
                        _ => 0.0,
                    };
                    let height = usual
                        .height
                        .and_then(|r| Some((log_ratio(t, h)? - r) / HEIGHT_SPREAD))
                        .unwrap_or(0.0);
                    out.push(Candidate {
                        reference: ri,
                        hsqc: hi,
                        trosy: ti,
                        j,
                        score: place + tolerant(agree) + tolerant(height) + tolerant(odd_j),
                    });
                }
            }
        }
        out.sort_by(|a, b| a.score.total_cmp(&b.score));
        out
    }

    /// The best candidates, using every peak once.
    fn choose<'c>(&self, candidates: &'c [Candidate]) -> Vec<Option<&'c Candidate>> {
        let mut chosen: Vec<Option<&Candidate>> = vec![None; self.reference.len()];
        let mut used_h = vec![false; self.sample.hsqc.len()];
        let mut used_t = vec![false; self.sample.trosy.len()];
        for c in candidates {
            if chosen[c.reference].is_none() && !used_h[c.hsqc] && !used_t[c.trosy] {
                chosen[c.reference] = Some(c);
                used_h[c.hsqc] = true;
                used_t[c.trosy] = true;
            }
        }
        chosen
    }

    /// How well one direction of the TROSY shift explains the peaks.
    fn support(&self, x_way: f64, y_way: f64) -> f64 {
        let candidates = self.candidates(x_way, y_way, Usual::default());
        self.choose(&candidates)
            .iter()
            .flatten()
            .map(|c| (-0.5 * c.score).exp())
            .sum()
    }

    fn splittings(&self, x_way: f64, y_way: f64) -> Vec<Option<Splitting>> {
        let y_obs = self.options.y_obs_mhz.abs();
        let first = self.candidates(x_way, y_way, Usual::default());
        let first: Vec<&Candidate> = self.choose(&first).into_iter().flatten().collect();
        let ratios: Vec<f64> = first
            .iter()
            .filter_map(|c| log_ratio(&self.sample.trosy[c.trosy], &self.sample.hsqc[c.hsqc]))
            .collect();
        let usual = Usual {
            height: (!ratios.is_empty()).then(|| median(ratios)),
            j_hz: (!first.is_empty()).then(|| median(first.iter().map(|c| c.j).collect())),
        };
        let candidates = self.candidates(x_way, y_way, usual);
        let chosen = self.choose(&candidates);
        let mut out: Vec<Option<Splitting>> = chosen
            .iter()
            .map(|c| {
                c.map(|c| {
                    let (h, t) = (&self.sample.hsqc[c.hsqc], &self.sample.trosy[c.trosy]);
                    Splitting {
                        hsqc_index: h.index,
                        trosy_index: t.index,
                        hsqc_x_ppm: h.x_ppm,
                        hsqc_y_ppm: h.y_ppm,
                        trosy_x_ppm: t.x_ppm,
                        trosy_y_ppm: t.y_ppm,
                        j_hz: c.j,
                        dj_hz: 2.0 * h.y_err_ppm.hypot(t.y_err_ppm) * y_obs,
                        uncertain: false,
                    }
                })
            })
            .collect();
        for c in &candidates {
            if let (Some(best), Some(s)) = (chosen[c.reference], &mut out[c.reference]) {
                let rival = (c.j - best.j).abs() > SAME_J_HZ && c.score < best.score + RIVAL_SCORE;
                s.uncertain |= rival || best.score > POOR_SCORE;
            }
        }
        // Residues on top of each other: the peak may be either's.
        for (ri, best) in chosen.iter().enumerate() {
            if let (Some(best), Some(s)) = (best, &mut out[ri]) {
                s.uncertain |= candidates.iter().any(|c| {
                    c.reference != ri
                        && (c.hsqc == best.hsqc || c.trosy == best.trosy)
                        && c.score < best.score + CONTEST_SCORE
                });
            }
        }
        out
    }
}

/// Follows every reference peak through the HSQC and TROSY of the isotropic
/// and aligned samples. `RDC` is the aligned splitting minus the isotropic.
pub fn match_hsqc_trosy(input: &HsqcTrosyInput, options: &HsqcTrosyOptions) -> HsqcTrosyResult {
    let own = input.reference.is_empty();
    let reference = if own {
        &input.isotropic.hsqc
    } else {
        &input.reference
    };
    let isotropic = Matching {
        reference,
        sample: &input.isotropic,
        options,
        shift: if own {
            [0.0; 2]
        } else {
            find_shift(reference, &input.isotropic.hsqc, ISO_WIDTH_PPM)
        },
        width: ISO_WIDTH_PPM,
        agree_hz: ISO_AGREE_HZ,
        j_spread_hz: Some(ISO_J_SPREAD_HZ),
        j_range: vec![(options.j_min_hz, options.j_max_hz); reference.len()],
    };
    // Which corner of the multiplet the TROSY shows depends on the pulse
    // sequence, and is the same for all peaks.
    let mut ways = (-1.0, 1.0);
    let mut most = f64::NEG_INFINITY;
    for way in [(-1.0, 1.0), (1.0, -1.0), (1.0, 1.0), (-1.0, -1.0)] {
        let support = isotropic.support(way.0, way.1);
        if support > most {
            (ways, most) = (way, support);
        }
    }
    let iso = isotropic.splittings(ways.0, ways.1);

    let aligned = input.aligned.as_ref().map(|sample| Matching {
        reference,
        sample,
        options,
        shift: find_shift(reference, &sample.hsqc, ALN_WIDTH_PPM),
        width: ALN_WIDTH_PPM,
        agree_hz: ALN_AGREE_HZ,
        j_spread_hz: None,
        j_range: iso
            .iter()
            .map(|i| {
                let (lo, hi) = i.map_or((options.j_min_hz, options.j_max_hz), |i| (i.j_hz, i.j_hz));
                (lo - options.max_rdc_hz, hi + options.max_rdc_hz)
            })
            .collect(),
    });
    let aln = aligned.as_ref().map_or_else(
        || vec![None; reference.len()],
        |m| m.splittings(ways.0, ways.1),
    );

    let rows = reference
        .iter()
        .zip(iso.into_iter().zip(aln))
        .filter(|(_, (i, a))| !own || i.is_some() || a.is_some())
        .map(|(r, (isotropic, aligned))| {
            let both = isotropic.zip(aligned);
            HsqcTrosyRow {
                id: r.index,
                assignment: if is_assigned(&r.assignment) {
                    r.assignment.clone()
                } else {
                    format!("P{}", r.index)
                },
                rdc_hz: both.map(|(i, a)| a.j_hz - i.j_hz),
                drdc_hz: both.map(|(i, a)| a.dj_hz.hypot(i.dj_hz)),
                isotropic,
                aligned,
            }
        })
        .collect();
    HsqcTrosyResult {
        rows,
        isotropic_shift: isotropic.shift,
        aligned_shift: aligned.map(|m| m.shift),
        x_way: ways.0,
        y_way: ways.1,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const X_OBS: f64 = 600.13;
    const Y_OBS: f64 = 60.818;

    fn options() -> HsqcTrosyOptions {
        HsqcTrosyOptions {
            x_obs_mhz: X_OBS,
            y_obs_mhz: Y_OBS,
            j_min_hz: 60.0,
            j_max_hz: 130.0,
            max_rdc_hz: 40.0,
        }
    }

    fn peak(index: i64, name: &str, x_ppm: f64, y_ppm: f64, height: f64) -> PeakCoord {
        PeakCoord {
            index,
            x_ppm,
            y_ppm,
            height,
            assignment: name.into(),
            y_err_ppm: 0.002,
        }
    }

    /// Made-up amides: `(name, x, y, J, D)`, spread like a small protein's.
    fn amides() -> Vec<(String, f64, f64, f64, f64)> {
        (0..40)
            .map(|k| {
                let u = |step: f64| (f64::from(k) * step).fract();
                (
                    format!("R{}", k + 1),
                    7.0 + 2.5 * u(0.618_034),
                    106.0 + 22.0 * u(0.414_214),
                    92.0 + 3.0 * u(0.732_051),
                    -32.0 + 64.0 * u(0.236_068),
                )
            })
            .collect()
    }

    /// The unassigned peaks of a sample, its referencing off by `shift` and
    /// its TROSY on the corner `(x_way, y_way)`.
    fn sample(aligned: bool, shift: [f64; 2], way: (f64, f64)) -> HsqcTrosySample {
        let mut s = HsqcTrosySample::default();
        for (k, (_, x, y, j, d)) in amides().into_iter().enumerate() {
            let split = if aligned { j + d } else { j };
            // Aligned peaks move a little, each its own way.
            let own = if aligned {
                0.05 * (k as f64).sin()
            } else {
                0.0
            };
            let (x, y) = (x + shift[0] + 0.1 * own, y + shift[1] + own);
            let i = k as i64 + 1;
            s.hsqc.push(peak(i, "None", x, y, 1e6));
            s.trosy.push(peak(
                100 - i,
                "None",
                x + way.0 * 0.5 * split / X_OBS,
                y + way.1 * 0.5 * split / Y_OBS,
                8e5,
            ));
        }
        s
    }

    fn reference() -> Vec<PeakCoord> {
        amides()
            .iter()
            .enumerate()
            .map(|(k, (name, x, y, ..))| peak(k as i64 + 1, name, *x, *y, 0.0))
            .collect()
    }

    #[test]
    fn follows_assignments_through_shifts_and_finds_the_corner() {
        for way in [(-1.0, 1.0), (1.0, -1.0), (1.0, 1.0), (-1.0, -1.0)] {
            let res = match_hsqc_trosy(
                &HsqcTrosyInput {
                    reference: reference(),
                    isotropic: sample(false, [0.01, -1.0], way),
                    aligned: Some(sample(true, [-0.03, -1.04], way)),
                },
                &options(),
            );
            assert_eq!((res.x_way, res.y_way), way);
            assert!((res.isotropic_shift[1] + 1.0).abs() < 0.01);
            assert!((res.isotropic_shift[0] - 0.01).abs() < 0.002);
            assert!((res.aligned_shift.unwrap()[1] + 1.04).abs() < 0.05);
            assert_eq!(res.rows.len(), 40);
            for (row, (name, _, _, j, d)) in res.rows.iter().zip(amides()) {
                assert_eq!(row.assignment, name);
                let iso = row.isotropic.unwrap();
                assert!((iso.j_hz - j).abs() < 1e-6, "{name}: {iso:?}");
                assert!((row.rdc_hz.unwrap() - d).abs() < 1e-6, "{name}");
                let expect = 2.0 * 0.002 * 2.0 * Y_OBS;
                assert!((row.drdc_hz.unwrap() - expect).abs() < 1e-9);
            }
        }
    }

    #[test]
    fn without_a_reference_or_aligned_sample_gives_couplings() {
        let res = match_hsqc_trosy(
            &HsqcTrosyInput {
                isotropic: sample(false, [0.0; 2], (-1.0, 1.0)),
                ..HsqcTrosyInput::default()
            },
            &options(),
        );
        assert_eq!(res.rows.len(), 40);
        assert_eq!(res.rows[4].assignment, "P5");
        assert!(res.rows.iter().all(|r| r.rdc_hz.is_none()));
        assert_eq!(res.aligned_shift, None);
        let none = match_hsqc_trosy(&HsqcTrosyInput::default(), &options());
        assert!(none.rows.is_empty());
        assert_eq!(find_shift(&reference(), &[], ISO_WIDTH_PPM), [0.0, 0.0]);
    }

    /// Two residues on one HSQC peak share it by chance, so neither J is sure.
    #[test]
    fn says_when_a_match_is_uncertain() {
        let mut reference = reference();
        let twin = PeakCoord {
            index: 41,
            assignment: "Twin".into(),
            ..reference[0].clone()
        };
        reference.push(twin);
        let isotropic = sample(false, [0.0; 2], (-1.0, 1.0));
        let res = match_hsqc_trosy(
            &HsqcTrosyInput {
                reference,
                isotropic: isotropic.clone(),
                aligned: None,
            },
            &options(),
        );
        let sure = |k: usize| res.rows[k].isotropic.map(|s| !s.uncertain);
        assert_eq!(sure(0), Some(false));
        assert_eq!(sure(1), Some(true));
        assert!(res.rows[40].isotropic.is_none());
    }

    #[test]
    fn a_partner_of_like_height_beats_a_weak_one_in_a_better_place() {
        let mut isotropic = sample(false, [0.0; 2], (-1.0, 1.0));
        let first = isotropic.trosy[0].clone();
        isotropic.trosy[0].x_ppm += 0.012;
        isotropic.trosy.push(PeakCoord {
            index: 500,
            y_ppm: first.y_ppm + 0.1,
            x_ppm: first.x_ppm - 0.01,
            height: 5e4,
            ..first
        });
        let res = match_hsqc_trosy(
            &HsqcTrosyInput {
                reference: reference(),
                isotropic,
                aligned: None,
            },
            &options(),
        );
        assert_eq!(res.rows[0].isotropic.unwrap().trosy_index, 99);
    }

    /// Neighbours along the direction of the TROSY shift: each TROSY peak fits
    /// both HSQC peaks, but only one way round are both couplings the usual.
    #[test]
    fn isotropic_couplings_are_alike() {
        let mut reference = reference();
        let mut isotropic = sample(false, [0.0; 2], (-1.0, 1.0));
        // Two residues 12 Hz apart in both dimensions, away from the others.
        // Errors of 5 Hz in 1H make the swapped partners look better.
        for (index, step, error) in [(41, 0.0, 5.0), (42, 12.0, -5.0)] {
            let at =
                |along: f64, x_error: f64| (6.0 - (along - x_error) / X_OBS, 100.0 + along / Y_OBS);
            let (x, y) = at(step, 0.0);
            reference.push(peak(index, &format!("R{index}"), x, y, 0.0));
            let (x, y) = at(step, error);
            isotropic.hsqc.push(peak(index, "None", x, y, 1e6));
            let (x, y) = at(step + 46.0, -error);
            isotropic.trosy.push(peak(index, "None", x, y, 8e5));
        }
        let input = HsqcTrosyInput {
            reference,
            isotropic,
            aligned: None,
        };
        let res = match_hsqc_trosy(&input, &options());
        for row in &res.rows[40..] {
            let s = row.isotropic.unwrap();
            assert_eq!((s.hsqc_index, s.trosy_index), (row.id, row.id));
            assert!((s.j_hz - 92.0).abs() < 1e-6);
        }
    }

    /// Assigned tables are followed by name, wherever the peaks are.
    #[test]
    fn assigned_tables_decide_over_position() {
        let name = |mut s: HsqcTrosySample| {
            for list in [&mut s.hsqc, &mut s.trosy] {
                for (p, a) in list.iter_mut().zip(amides()) {
                    p.assignment = a.0;
                }
            }
            // Swap two names: only the assignment can tell.
            for list in [&mut s.hsqc, &mut s.trosy] {
                list[2].assignment = "R4".into();
                list[3].assignment = "R3".into();
            }
            s
        };
        let way = (-1.0, 1.0);
        let res = match_hsqc_trosy(
            &HsqcTrosyInput {
                reference: reference(),
                isotropic: name(sample(false, [0.0; 2], way)),
                aligned: Some(name(sample(true, [0.0; 2], way))),
            },
            &options(),
        );
        assert_eq!(res.rows[2].isotropic.unwrap().hsqc_index, 4);
        assert_eq!(res.rows[2].aligned.unwrap().hsqc_index, 4);
        assert!((res.rows[2].rdc_hz.unwrap() - amides()[3].4).abs() < 1e-6);
    }
}
