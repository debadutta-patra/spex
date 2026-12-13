//! Header and plane assertions against `fixtures/golden` (P0-03 acceptance).
//! Expected values come from `manifest.json`, which NMRPipe's own `showhdr`
//! has confirmed (`pnpm verify:fixtures`).

use std::path::PathBuf;

use serde_json::Value;
use spex_core::storage::{Spectrum, SpectrumRegistry};

fn golden_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/golden")
}

fn manifest(key: &str) -> Value {
    let text = std::fs::read_to_string(golden_dir().join("manifest.json")).unwrap();
    let all: Value = serde_json::from_str(&text).unwrap();
    all["fixtures"][key].clone()
}

fn close(a: f64, b: f64, tol: f64) -> bool {
    (a - b).abs() <= tol * b.abs().max(1.0)
}

fn check_2d(key: &str) {
    let m = manifest(key);
    let s = Spectrum::open(golden_dir().join(m["file"].as_str().unwrap())).unwrap();
    let expect_order = if m["endian"] == "be" {
        spex_core::fdata::ByteOrder::Big
    } else {
        spex_core::fdata::ByteOrder::Little
    };
    assert_eq!(s.header().byte_order(), expect_order);
    assert_eq!(s.header().dim_count(), 2);

    let axes = m["nmrpipe"]["axes"].as_array().unwrap();
    for (axis, want) in [s.x_axis().unwrap(), s.y_axis().unwrap()].iter().zip(axes) {
        assert_eq!(
            axis.size as u64,
            want["size"].as_u64().unwrap(),
            "{key} size"
        );
        assert!(close(axis.sw_hz, want["sw_hz"].as_f64().unwrap(), 1e-6));
        assert!(close(axis.obs_mhz, want["obs_mhz"].as_f64().unwrap(), 1e-6));
        assert!(close(axis.orig_hz, want["orig_hz"].as_f64().unwrap(), 1e-6));
        assert_eq!(axis.label, want["label"].as_str().unwrap());
        assert!(!axis.complex);
        assert!(axis.frequency_domain);
    }

    let x = s.x_axis().unwrap();
    let y = s.y_axis().unwrap();
    let xb = &m["x_ppm_bounds"];
    let yb = &m["y_ppm_bounds"];
    assert!(close(x.point_to_ppm(0.0), xb[0].as_f64().unwrap(), 1e-6));
    assert!(close(
        x.point_to_ppm((x.size - 1) as f64),
        xb[1].as_f64().unwrap(),
        1e-6
    ));
    assert!(close(y.point_to_ppm(0.0), yb[0].as_f64().unwrap(), 1e-6));
    assert!(close(
        y.point_to_ppm((y.size - 1) as f64),
        yb[1].as_f64().unwrap(),
        1e-6
    ));

    let plane = s.read_plane_2d().unwrap();
    let shape = &m["shape"];
    assert_eq!(plane.height as u64, shape[0].as_u64().unwrap());
    assert_eq!(plane.width as u64, shape[1].as_u64().unwrap());
    for (k, v) in m["sample_points"].as_object().unwrap() {
        let (yi, xi) = k.split_once('_').unwrap();
        let (yi, xi): (usize, usize) = (yi.parse().unwrap(), xi.parse().unwrap());
        assert_eq!(
            plane.data[yi * plane.width + xi],
            v.as_f64().unwrap() as f32,
            "{key} sample {k}"
        );
    }

    let (lo, hi) = s.header().data_range().expect("scale flag set");
    let min = plane.data.iter().copied().fold(f32::INFINITY, f32::min);
    let max = plane.data.iter().copied().fold(f32::NEG_INFINITY, f32::max);
    assert_eq!((lo, hi), (min, max));
}

#[test]
fn little_endian_2d_header_and_plane() {
    check_2d("2d_real");
}

#[test]
fn big_endian_2d_header_and_plane() {
    check_2d("2d_real_be");
}

#[test]
fn both_byte_orders_read_identical_planes() {
    let le = Spectrum::open(golden_dir().join("2d_real.ft2")).unwrap();
    let be = Spectrum::open(golden_dir().join("2d_real_be.ft2")).unwrap();
    assert_eq!(le.read_plane_2d().unwrap(), be.read_plane_2d().unwrap());
}

#[test]
fn non_2d_and_complex_files_are_rejected_for_planes() {
    let one_d = Spectrum::open(golden_dir().join("1d_real.ft1")).unwrap();
    assert!(one_d.read_plane_2d().is_err());
    let hyper = Spectrum::open(golden_dir().join("2d_hypercomplex.fid")).unwrap();
    assert!(hyper.x_axis().unwrap().complex);
    assert!(hyper.read_plane_2d().is_err());
}

#[test]
fn registry_reuses_handles_for_the_same_file() {
    let reg = SpectrumRegistry::new();
    let (id1, a) = reg.open(&golden_dir().join("2d_real.ft2")).unwrap();
    let (id2, b) = reg
        .open(&golden_dir().join("../golden/./2d_real.ft2"))
        .unwrap();
    assert_eq!(id1, id2);
    assert!(std::sync::Arc::ptr_eq(&a, &b));
    let (id3, _) = reg.open(&golden_dir().join("2d_real_be.ft2")).unwrap();
    assert_ne!(id1, id3);
    assert!(reg.get(&id3).is_some());
    assert!(reg.get("missing").is_none());
    assert!(reg.open(&golden_dir().join("nope.ft2")).is_err());
}
