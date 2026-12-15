//! Parity of `dsp::autophase` with NMRPipe's `phaseNMR` (P1-19).
//!
//! `fixtures/golden/autophase/generate.csh` ran `nmrPipe -fn HT` and
//! `phaseNMR -verb` on the committed inputs (a band of the drb2d1 HSQC, the
//! first 1H-15N plane of the HNCO and three synthetic 1D lines) for every metric, baseline mode and unit, and
//! wrote `results.tsv`: file, flags, and the `-verb` line. Each case is
//! replayed here from the real part alone (the imaginary part comes from
//! `hilbert_imag`, as `HT` makes it) and must give `phaseNMR`'s P0 within
//! one `-xP0Step`, and its score to single-precision rounding when the P0s
//! agree.
//!
//! `results_full.tsv` holds the whole HSQC plane (nmrDraw's -98.0); that
//! plane is 2 MB and git-ignored, so its test runs only where
//! `generate.csh` has written `hsqc_full.ft2`.
//!
//! With `SPEX_NMRPIPE=1`, `live_phase_nmr_regenerates_the_references`
//! reruns the script (`SPEX_NMRBASE`, default `/softwares/nmrpipe`; the
//! HSQC FID from `SPEX_HSQC_FID`, default `~/spex-try/hsqc/test.fid`; the
//! HNCO Bruker folder from `SPEX_HNCO_DIR`, default `~/spex-try/hnco`) and
//! requires the same results, then checks this port against the fresh run.

use std::path::{Path, PathBuf};
use std::time::Instant;

use spex_core::axis::{AxisCalibration, AxisCoord};
use spex_core::dsp::{
    AutoPhaseMetric, AutoPhaseOpts, AutoPhaseResult, ComplexRow, TempBaseline, autophase,
};
use spex_core::reader::SpectrumReader;
use spex_core::storage::Spectrum;

fn dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/golden/autophase")
}

/// The real rows of a 1D or 2D file and its X calibration.
fn load(path: &Path) -> (Vec<Vec<f32>>, AxisCalibration) {
    let s = Spectrum::open(path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    let ny = if s.layout().dims > 1 {
        s.layout().points(1)
    } else {
        1
    };
    let rows = (0..ny)
        .map(|y| s.read_slice_1d(0, [0, y, 0, 0], false).unwrap().real)
        .collect();
    (rows, s.x_axis().unwrap())
}

/// One `phaseNMR -verb` result.
#[derive(Debug)]
struct Want {
    p0: f64,
    region: [usize; 4],
    score: f64,
}

fn parse_verb(line: &str) -> Want {
    let t: Vec<&str> = line.split_whitespace().collect();
    let num = |key: &str| -> &str { t[t.iter().position(|w| *w == key).unwrap() + 1] };
    Want {
        p0: t[0].parse().unwrap(),
        region: ["ix1", "ixn", "iy1", "iyn"].map(|k| num(k).parse().unwrap()),
        score: num("score").parse().unwrap(),
    }
}

/// `phaseNMR` flags to options, with its defaults (regions "0", `-ord -1`,
/// `-window 8`, `-bdx 1`, `-bx1/-bxn None`) and its fall-back to the
/// automatic baseline when the signal-free region is unusable.
fn opts_from_flags(flags: &str, x: &AxisCalibration, ny: usize) -> (AutoPhaseOpts, f64) {
    let y = AxisCalibration {
        size: ny,
        ..x.clone()
    };
    let mut o = AutoPhaseOpts {
        p0_first: 0.0,
        p0_last: 0.0,
        ..Default::default()
    };
    let (mut x1, mut xn, mut y1, mut yn) = ("0", "0", "0", "0");
    let (mut ord, mut window, mut bdx) = (-1i32, "8", "1");
    let (mut bx1, mut bxn) = (None, None);
    let mut adj = None;
    let t: Vec<&str> = flags.split_whitespace().collect();
    let mut seen: Vec<&str> = Vec::new();
    let mut i = 0;
    while i < t.len() {
        let next = || t[i + 1];
        let mut takes = true;
        // A repeated flag counts at its first place, as NMRPipe's flagLoc.
        let flag = t[i];
        let first = !seen.contains(&flag);
        seen.push(flag);
        if !first {
            let value = flag.starts_with("-x")
                || flag.starts_with("-i")
                || flag.starts_with("-b")
                || matches!(flag, "-ord" | "-window");
            i += if value { 2 } else { 1 };
            continue;
        }
        match flag {
            "-ix1" | "-x1" => x1 = next(),
            "-ixn" | "-xn" => xn = next(),
            "-iy1" | "-y1" => y1 = next(),
            "-iyn" | "-yn" => yn = next(),
            "-xP0First" => o.p0_first = next().parse().unwrap(),
            "-xP0Last" => o.p0_last = next().parse().unwrap(),
            "-xP0Step" => o.p0_step = next().parse().unwrap(),
            "-ord" => ord = next().parse().unwrap(),
            "-window" => window = next(),
            "-bdx" => bdx = next(),
            "-bx1" => bx1 = Some(next()),
            "-bxn" => bxn = Some(next()),
            "-adj180" => (adj, takes) = (Some(true), false),
            "-noadj180" => (adj, takes) = (Some(false), false),
            f => {
                o.metric = f.parse().unwrap_or_else(|_| panic!("unknown flag {f}"));
                takes = false;
            }
        }
        i += if takes { 2 } else { 1 };
    }
    let c = |s: &str| s.parse::<AxisCoord>().unwrap();
    (o.x1, o.xn) = (c(x1).index(x), c(xn).index(x));
    (o.y1, o.yn) = (c(y1).index(&y), c(yn).index(&y));
    o.adj180 = adj;
    o.bdx = c(bdx).width_points(x);
    o.baseline = if ord < 0 {
        TempBaseline::None
    } else {
        let region = match (bx1, bxn) {
            (Some(a), Some(b)) => {
                let (a, b) = (c(a).index(x), c(b).index(x));
                Some(TempBaseline::Region {
                    bx1: a.min(b),
                    bxn: a.max(b),
                })
            }
            _ => None,
        };
        region.unwrap_or(TempBaseline::Auto {
            ord: ord as u32,
            window: c(window).width_points(x),
        })
    };
    let step = f64::from(o.p0_step as f32);
    (o, step)
}

struct Case {
    file: String,
    flags: String,
    want: Want,
}

fn read_cases(path: &Path) -> Vec<Case> {
    std::fs::read_to_string(path)
        .unwrap_or_else(|e| panic!("{}: {e}", path.display()))
        .lines()
        .map(|l| {
            let f: Vec<&str> = l.split('\t').collect();
            Case {
                file: f[0].to_owned(),
                flags: f[1].to_owned(),
                want: parse_verb(f[2]),
            }
        })
        .collect()
}

fn run(rows: &[Vec<f32>], x: &AxisCalibration, flags: &str) -> (AutoPhaseResult, f64) {
    let (opts, step) = opts_from_flags(flags, x, rows.len());
    let rows: Vec<ComplexRow<'_>> = rows
        .iter()
        .map(|r| ComplexRow { re: r, im: None })
        .collect();
    (autophase(&rows, &opts).unwrap(), step)
}

/// Replays every case; returns (cases, exact P0 matches) and panics on any
/// case outside one step.
fn check(cases: &[Case], files: &Path) -> (usize, usize) {
    let mut cache: Vec<(String, Vec<Vec<f32>>, AxisCalibration)> = Vec::new();
    let mut exact = 0;
    let mut failures = Vec::new();
    for c in cases {
        if !cache.iter().any(|(f, ..)| *f == c.file) {
            let (rows, x) = load(&files.join(&c.file));
            cache.push((c.file.clone(), rows, x));
        }
        let (_, rows, x) = cache.iter().find(|(f, ..)| *f == c.file).unwrap();
        let (got, step) = run(rows, x, &c.flags);
        assert_eq!(got.region, c.want.region, "{} {}: region", c.file, c.flags);
        // P0 and P0 ± 360 are the same correction; a search spanning more
        // than 360° scores both, and which one wins is a rounding tie.
        let raw = (got.p0 - c.want.p0).abs();
        let dp0 = raw.min((raw - 360.0).abs());
        if dp0 < 0.005 && raw >= 0.005 {
            eprintln!(
                "P0 360 apart: {} {}: {} vs {}",
                c.file, c.flags, got.p0, c.want.p0
            );
        }
        // Balance scores are squared differences of nearly equal edge
        // minima, so compare them as the difference, on the data's scale.
        let (g, w, scale) = if c.flags.contains("-balance") {
            let rows = &rows[got.region[2] - 1..got.region[3]];
            let top = rows
                .iter()
                .flatten()
                .fold(0f64, |m, v| m.max(f64::from(v.abs())));
            ((-got.score).sqrt(), (-c.want.score).sqrt(), top)
        } else {
            (got.score, c.want.score, c.want.score.abs())
        };
        if dp0 < 0.005 {
            exact += 1;
            let tol = 2e-5 * scale + 1e-30;
            if (g - w).abs() > tol {
                failures.push(format!(
                    "{} {}: score {} vs phaseNMR {}",
                    c.file, c.flags, got.score, c.want.score
                ));
            }
        } else if dp0 > step + 0.005 {
            failures.push(format!(
                "{} {}: P0 {} vs phaseNMR {}",
                c.file, c.flags, got.p0, c.want.p0
            ));
        } else {
            eprintln!(
                "within one step: {} {}: {} vs {}",
                c.file, c.flags, got.p0, c.want.p0
            );
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
    (cases.len(), exact)
}

#[test]
fn every_phase_nmr_case_matches() {
    let cases = read_cases(&dir().join("results.tsv"));
    assert!(cases.len() >= 210, "{} cases", cases.len());
    assert!(cases.iter().filter(|c| c.file == "hnco_plane.ft2").count() >= 40);
    for m in AutoPhaseMetric::ALL {
        let flag = format!("-{}", m.flag());
        assert!(
            cases
                .iter()
                .filter(|c| c.flags.split_whitespace().any(|f| f == flag))
                .count()
                >= 20,
            "{flag} is under-tested"
        );
    }
    let (n, exact) = check(&cases, &dir());
    eprintln!("phaseNMR parity: {exact}/{n} cases give the identical P0");
}

#[test]
fn whole_hsqc_plane_gives_nmrdraws_p0() {
    let cases = read_cases(&dir().join("results_full.tsv"));
    // basicAutoPhase.com's own search, as nmrDraw ran it (§0.1).
    let anchor = cases.iter().find(|c| c.flags.contains("-sumNeg")).unwrap();
    assert_eq!(anchor.want.p0, -98.0);
    if !dir().join("hsqc_full.ft2").exists() {
        eprintln!("skipped: run generate.csh with the HSQC FID to write hsqc_full.ft2");
        return;
    }
    let (n, exact) = check(&cases, &dir());
    eprintln!("whole HSQC plane: {exact}/{n} identical");
}

/// The P1-19 gate: 401 steps over a 1024 x 128 region, logged.
#[test]
fn search_timing() {
    let (band, x) = load(&dir().join("hsqc_band.ft2"));
    let rows: Vec<Vec<f32>> = (0..128).map(|j| band[j % band.len()].clone()).collect();
    let rows: Vec<ComplexRow<'_>> = rows
        .iter()
        .map(|r| ComplexRow { re: r, im: None })
        .collect();
    assert_eq!(x.size, 1024);
    for baseline in [
        TempBaseline::None,
        TempBaseline::Auto {
            ord: 0,
            window: 8.0,
        },
    ] {
        let opts = AutoPhaseOpts {
            baseline,
            ..Default::default()
        };
        let t = Instant::now();
        let r = autophase(&rows, &opts).unwrap();
        let ms = t.elapsed().as_secs_f64() * 1e3;
        assert_eq!(r.curve_p0.len(), 401);
        assert_eq!(r.region, [1, 1024, 1, 128]);
        eprintln!(
            "autophase 401 steps x 1024 x 128, baseline {baseline:?}: {ms:.1} ms ({} build)",
            if cfg!(debug_assertions) {
                "debug"
            } else {
                "release"
            }
        );
    }
}

#[test]
fn live_phase_nmr_regenerates_the_references() {
    if std::env::var("SPEX_NMRPIPE").as_deref() != Ok("1") {
        eprintln!("skipped: set SPEX_NMRPIPE=1 to rerun phaseNMR");
        return;
    }
    let base = std::env::var("SPEX_NMRBASE").unwrap_or_else(|_| "/softwares/nmrpipe".into());
    let fid = std::env::var("SPEX_HSQC_FID").unwrap_or_else(|_| {
        format!(
            "{}/spex-try/hsqc/test.fid",
            std::env::var("HOME").unwrap_or_default()
        )
    });
    let fid = if Path::new(&fid).exists() {
        fid
    } else {
        "None".into()
    };
    let hnco = std::env::var("SPEX_HNCO_DIR").unwrap_or_else(|_| {
        format!(
            "{}/spex-try/hnco",
            std::env::var("HOME").unwrap_or_default()
        )
    });
    let hnco = if Path::new(&hnco).join("ser").exists() {
        hnco
    } else {
        "None".into()
    };
    let out = std::env::temp_dir().join(format!("spex-autophase-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&out);
    std::fs::create_dir_all(&out).unwrap();
    let status = std::process::Command::new("csh")
        .arg("-f")
        .arg(dir().join("generate.csh"))
        .arg(&out)
        .arg(dir().canonicalize().unwrap())
        .arg(&fid)
        .arg(&base)
        .arg(&hnco)
        .status()
        .expect("csh runs");
    assert!(status.success(), "generate.csh failed: {status}");
    let read = |p: &Path| std::fs::read_to_string(p).unwrap();
    assert_eq!(
        read(&out.join("results.tsv")),
        read(&dir().join("results.tsv")),
        "phaseNMR now gives different results"
    );
    check(&read_cases(&out.join("results.tsv")), &out);
    if hnco != "None" {
        assert_eq!(
            std::fs::read(out.join("hnco_plane.ft2")).unwrap(),
            std::fs::read(dir().join("hnco_plane.ft2")).unwrap(),
            "the HNCO plane changed"
        );
    }
    if fid != "None" {
        assert_eq!(
            std::fs::read(out.join("hsqc_band.ft2")).unwrap(),
            std::fs::read(dir().join("hsqc_band.ft2")).unwrap(),
            "the HSQC band changed"
        );
        assert_eq!(
            read(&out.join("results_full.tsv")),
            read(&dir().join("results_full.tsv"))
        );
        check(&read_cases(&out.join("results_full.tsv")), &out);
    }
    let _ = std::fs::remove_dir_all(&out);
}
