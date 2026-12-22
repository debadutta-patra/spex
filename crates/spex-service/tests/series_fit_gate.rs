//! P3-02 gate tests:
//! 1. Offline parse & fit check on committed `fixtures/golden/series_fit/`
//! 2. `SPEX_NMRPIPE=1` live gates through the job service, as the apps run
//!    them: `seriesTab` or `nlinLS`, then `modelXY`, recover 12-peak × 8-delay
//!    relaxation rates R within < 2%; `addNMR` writes the IP/AP sum and
//!    difference.

mod common;

use std::path::PathBuf;

use serde_json::json;
use spex_core::fits::{DecayModelKind, fit_evolution_series, parse_modelxy_tab};
use spex_core::gdb::GdbTable;
use spex_core::storage::Spectrum;

fn make_2d_fdata(nx: usize, ny: usize, plane: &[f32]) -> Vec<u8> {
    let mut f = [0.0_f32; 512];
    f[1] = f32::from_bits(0xeeee_eeee);
    f[2] = 2.345;
    f[9] = 2.0;
    f[24] = 2.0;
    f[25] = 1.0;
    f[26] = 3.0;
    f[27] = 4.0;
    f[55] = 1.0;
    f[56] = 1.0;
    f[99] = nx as f32;
    f[100] = 2400.0;
    f[101] = 4200.0;
    f[106] = 1.0;
    f[119] = 600.0;
    f[218] = 60.8;
    f[219] = ny as f32;
    f[220] = 1.0;
    f[222] = 1.0;
    f[229] = 1200.0;
    f[247] = plane.iter().copied().fold(f32::NEG_INFINITY, f32::max);
    f[248] = plane.iter().copied().fold(f32::INFINITY, f32::min);
    f[249] = 6600.0;
    f[250] = 1.0;
    f[442] = 1.0;
    let mut bytes = Vec::with_capacity(2048 + plane.len() * 4);
    for v in f {
        bytes.extend_from_slice(&v.to_le_bytes());
    }
    for &v in plane {
        bytes.extend_from_slice(&v.to_le_bytes());
    }
    bytes
}

fn golden_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/golden/series_fit")
}

#[test]
fn committed_series_fit_fixture_parses_12_cards_and_dosy() {
    let dir = golden_dir();
    let nlin_text = std::fs::read_to_string(dir.join("nlin.tab")).expect("read nlin.tab");
    let delays_text = std::fs::read_to_string(dir.join("delays.txt")).expect("read delays.txt");
    let delays: Vec<f32> = delays_text
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| l.trim().parse::<f32>().unwrap())
        .collect();
    assert_eq!(delays.len(), 8);

    let table = GdbTable::parse(&nlin_text).unwrap();
    let mut overrides = Vec::new();
    for i in 1..=12 {
        let txt = std::fs::read_to_string(dir.join(format!("fit{i:03}.tab"))).unwrap();
        overrides.extend(parse_modelxy_tab(&txt).unwrap());
    }
    let cards =
        fit_evolution_series(&table, &delays, DecayModelKind::ExpDecay2p, &overrides).unwrap();
    assert_eq!(cards.len(), 12);
    assert!(cards.iter().all(|c| c.source == "modelXY" && c.rate > 0.5));
}

const DELAYS: [f64; 8] = [0.01, 0.05, 0.12, 0.25, 0.45, 0.70, 1.05, 1.50];
const RATES: [f64; 12] = [
    0.95, 1.25, 1.48, 1.12, 1.65, 0.88, 1.38, 1.72, 1.05, 1.54, 1.31, 1.85,
];

/// Writes `planes/t%03d.ft2` (Gaussian peaks of 3-point width) and
/// `peaks.tab`, which holds positions in ppm only, as a minimal table does.
fn write_series(root: &std::path::Path) {
    let n = 64_usize;
    let centre = |p: usize| (8.0 + (p % 4) as f64 * 14.0, 10.0 + (p / 4) as f64 * 18.0);
    std::fs::create_dir(root.join("planes")).unwrap();
    for (k, delay) in DELAYS.iter().enumerate() {
        let mut plane = vec![0.0_f32; n * n];
        for (p, rate) in RATES.iter().enumerate() {
            let (cx, cy) = centre(p);
            let amp = 1.0e5 * (-rate * delay).exp();
            for (i, v) in plane.iter_mut().enumerate() {
                let (dx, dy) = ((i % n) as f64 - cx, (i / n) as f64 - cy);
                *v += (amp * (-(dx * dx + dy * dy) * 4.0 * 2f64.ln() / 9.0).exp()) as f32;
            }
        }
        // A deterministic +/- 50 ripple stands in for noise.
        for (i, v) in plane.iter_mut().enumerate() {
            *v += if (i * 7 + i / n + k).is_multiple_of(2) {
                50.0
            } else {
                -50.0
            };
        }
        std::fs::write(
            root.join(format!("planes/t{:03}.ft2", k + 1)),
            make_2d_fdata(n, n, &plane),
        )
        .unwrap();
    }
    let mut tab =
        String::from("VARS INDEX X_PPM Y_PPM XW YW ASS\nFORMAT %5d %9.5f %9.5f %5.2f %5.2f %s\n\n");
    for p in 0..RATES.len() {
        let (cx, cy) = centre(p);
        let x = (4200.0 + 2400.0 / 64.0 * (63.0 - cx)) / 600.0;
        let y = (6600.0 + 1200.0 / 64.0 * (63.0 - cy)) / 60.8;
        tab.push_str(&format!("{} {x:.5} {y:.5} 3.0 3.0 R{}\n", p + 1, p + 1));
    }
    std::fs::write(root.join("peaks.tab"), tab).unwrap();
}

#[tokio::test]
async fn live_series_and_decay_jobs_recover_12_rates_within_2_percent() {
    let Some(service) = common::live_service() else {
        return;
    };
    let root = common::scratch("series");
    write_series(&root);
    for method in ["heights", "lineshapes"] {
        let out = format!("fit_{method}");
        let series = common::run(
            &service,
            &root,
            json!({ "kind": "series", "planes": ["planes/t%03d.ft2"], "table": "peaks.tab",
                    "method": method, "outDir": out }),
        )
        .await;
        let decay = common::run(
            &service,
            &root,
            json!({ "kind": "decay", "table": series.outputs[0], "delays": DELAYS,
                    "trials": 20, "outDir": out }),
        )
        .await;

        let read = |p: &str| std::fs::read_to_string(root.join(p)).unwrap();
        let table = GdbTable::parse(&read(&series.outputs[0])).unwrap();
        let fits = parse_modelxy_tab(&read(&decay.outputs[0])).unwrap();
        assert_eq!(fits.len(), 12, "{method}");
        let xs = DELAYS.map(|d| d as f32);
        let cards = fit_evolution_series(&table, &xs, DecayModelKind::ExpDecay2p, &fits).unwrap();
        for (card, rate) in cards.iter().zip(RATES) {
            assert_eq!(card.source, "modelXY");
            assert!(
                card.rate_err > 0.0,
                "{method} peak {}: no error bar",
                card.index
            );
            assert!(
                ((card.rate - rate) / rate).abs() < 0.02,
                "{method} peak {}: R {} vs {rate}",
                card.index,
                card.rate
            );
        }
        // Staging leaves nothing behind.
        let left: Vec<_> = std::fs::read_dir(root.join(&out))
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .filter(|n| n.starts_with('.'))
            .collect();
        assert!(left.is_empty(), "{left:?}");
    }
    std::fs::remove_dir_all(&root).unwrap();
}

#[tokio::test]
async fn live_ipap_job_writes_sum_and_difference() {
    let Some(service) = common::live_service() else {
        return;
    };
    let root = common::scratch("ipap");
    let ip: Vec<f32> = (0..256).map(|i| i as f32).collect();
    let ap: Vec<f32> = (0..256).map(|i| (i % 7) as f32).collect();
    std::fs::write(root.join("ip.ft2"), make_2d_fdata(16, 16, &ip)).unwrap();
    std::fs::write(root.join("ap.ft2"), make_2d_fdata(16, 16, &ap)).unwrap();
    let plan = common::run(
        &service,
        &root,
        json!({ "kind": "ipap", "inPhase": "ip.ft2", "antiPhase": "ap.ft2", "outDir": "." }),
    )
    .await;
    for (path, sign) in plan.outputs.iter().zip([1.0_f32, -1.0]) {
        let got = Spectrum::open(root.join(path))
            .unwrap()
            .read_plane_2d()
            .unwrap();
        for (i, v) in got.data.iter().enumerate() {
            assert!(
                (v - (ip[i] + sign * ap[i])).abs() < 1e-3,
                "{path} point {i}"
            );
        }
    }
    std::fs::remove_dir_all(&root).unwrap();
}
