//! P3-02 gate tests:
//! 1. Offline parse & fit check on committed `fixtures/golden/series_fit/`
//! 2. `SPEX_NMRPIPE=1` live 64-bit `seriesTab` + `modelXY` gate recovering
//!    12-peak × 8-delay relaxation rates R within < 2%.

use std::path::PathBuf;

use spex_core::fits::{DecayModelKind, fit_evolution_series, parse_modelxy_tab};
use spex_core::gdb::GdbTable;
use spex_runner::{ComRunner, Toolchain};
use spex_service::series_fit::run_seriestab_and_modelxy;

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

#[tokio::test]
async fn live_nmrpipe_seriestab_modelxy_recovers_12_rates_within_2_percent() {
    if std::env::var("SPEX_NMRPIPE").as_deref() != Ok("1") {
        return;
    }
    let nmrbase = std::env::var("SPEX_NMRBASE").unwrap_or_else(|_| "/softwares/nmrpipe".into());
    let bintype = std::env::var("SPEX_NMRBINTYPE").unwrap_or_else(|_| "linux239_64".into());
    let tc = Toolchain::discover(std::path::Path::new(&nmrbase), &bintype)
        .expect("discover 64-bit NMRPipe toolchain");
    let runner = ComRunner::new(tc);

    let tmp = std::env::temp_dir().join(format!("spex_p3_series_gate_{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp);
    std::fs::create_dir_all(&tmp).unwrap();

    let delays: [f32; 8] = [0.01, 0.05, 0.12, 0.25, 0.45, 0.70, 1.05, 1.50];
    let rates: [f64; 12] = [
        0.95, 1.25, 1.48, 1.12, 1.65, 0.88, 1.38, 1.72, 1.05, 1.54, 1.31, 1.85,
    ];
    let nx = 64usize;
    let ny = 64usize;

    // Peak centers well-separated on the 64x64 grid (1-based coordinates).
    let coords: Vec<(usize, usize)> = (0..12)
        .map(|i| (8 + (i % 4) * 14, 10 + (i / 4) * 18))
        .collect();

    let mut list_lines = Vec::new();
    for (k, &delay) in delays.iter().enumerate() {
        let mut plane = vec![0.0_f32; nx * ny];
        for (p_idx, &(cx, cy)) in coords.iter().enumerate() {
            let amp = 1.0e5 * (-rates[p_idx] * f64::from(delay)).exp();
            for iy in 0..ny {
                let dy = (iy as f64) - (cy as f64);
                let gy = 2.25 / (dy * dy + 2.25);
                for ix in 0..nx {
                    let dx = (ix as f64) - (cx as f64);
                    let gx = 2.25 / (dx * dx + 2.25);
                    plane[iy * nx + ix] += (amp * gx * gy) as f32;
                }
            }
        }
        let name = format!("t{:03}.ft2", k + 1);
        std::fs::write(tmp.join(&name), make_2d_fdata(nx, ny, &plane)).unwrap();
        list_lines.push(name);
    }
    std::fs::write(tmp.join("list.txt"), list_lines.join("\n") + "\n").unwrap();

    // Write full 25-column peak table required by seriesTab.
    let mut tab = String::from(
        "VARS   INDEX X_AXIS DX X_PPM X_HZ XW XW_HZ X1 X3 Y_AXIS DY Y_PPM Y_HZ YW YW_HZ Y1 Y3 HEIGHT DHEIGHT VOL PCHI2 TYPE ASS CLUSTID MEMCNT\n\
         FORMAT %5d %9.3f %6.3f %8.3f %9.3f %7.3f %8.3f %4d %4d %9.3f %6.3f %8.3f %9.3f %7.3f %8.3f %4d %4d %+e %+e %+e %5.3f %2d %s %4d %4d\n\n",
    );
    for (i, &(cx, cy)) in coords.iter().enumerate() {
        let idx = i + 1;
        let x1 = cx + 1; // 1-based
        let y1 = cy + 1;
        tab.push_str(&format!(
            "{idx:5} {x1:9.3} 0.000 8.000 4800.000 2.000 12.000 {xlo:4} {xhi:4} {y1:9.3} 0.000 120.000 7296.000 2.000 10.000 {ylo:4} {yhi:4} +1.000000e+05 +1.000000e+02 +1.000000e+05 0.000  1 P{idx} {idx:4}    1\n",
            x1 = x1 as f64,
            y1 = y1 as f64,
            xlo = x1 - 1,
            xhi = x1 + 1,
            ylo = y1 - 1,
            yhi = y1 + 1,
        ));
    }
    std::fs::write(tmp.join("peaks.tab"), tab).unwrap();

    let cards = run_seriestab_and_modelxy(&runner, &tmp, "peaks.tab", "list.txt", &delays, 20)
        .await
        .expect("seriesTab + modelXY run");
    assert_eq!(cards.len(), 12);
    for (card, &true_r) in cards.iter().zip(&rates) {
        let rel_err = ((card.rate - true_r) / true_r).abs();
        assert!(
            rel_err < 0.02,
            "peak {} rate={} vs true={true_r} (rel_err={rel_err:.4})",
            card.index,
            card.rate
        );
    }

    let _ = std::fs::remove_dir_all(&tmp);
}
