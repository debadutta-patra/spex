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

// ---- Phase 1 (P1-01 / P1-02) ------------------------------------------------

use spex_core::fdata::{FDATA_BYTES, FdataHeader, PhysicalAxis};
use spex_core::reader::{PlaneRequest, QuadComponent, SpectrumReader, StripRequest};
use spex_core::{ByteOrder, GdbTable, GdbValue};

#[test]
fn every_fixture_header_serializes_byte_for_byte() {
    let mut files = vec![
        "1d_real.ft1".to_owned(),
        "2d_real.ft2".to_owned(),
        "2d_real_be.ft2".to_owned(),
        "2d_hypercomplex.fid".to_owned(),
    ];
    files.extend((1..=8).map(|i| format!("cube3d/test{i:03}.ft3")));
    for f in files {
        let bytes = std::fs::read(golden_dir().join(&f)).unwrap();
        let h = FdataHeader::parse(&bytes).unwrap();
        assert_eq!(h.to_bytes().as_slice(), &bytes[..FDATA_BYTES], "{f}");
    }
    // Converting the big-endian header gives the little-endian twin exactly.
    let be = std::fs::read(golden_dir().join("2d_real_be.ft2")).unwrap();
    let le = std::fs::read(golden_dir().join("2d_real.ft2")).unwrap();
    let h = FdataHeader::parse(&be).unwrap();
    assert_eq!(
        h.to_bytes_in(ByteOrder::Little).as_slice(),
        &le[..FDATA_BYTES]
    );
}

fn cube() -> Spectrum {
    Spectrum::open(golden_dir().join(manifest("cube3d")["template"].as_str().unwrap())).unwrap()
}

#[test]
fn cube3d_template_header_axes_and_voxels() {
    let m = manifest("cube3d");
    let s = cube();
    assert!(s.is_multi_file());
    assert_eq!(s.header().dim_count(), 3);
    let lay = s.layout();
    let shape = &m["shape"]; // [nz, ny, nx]
    assert_eq!(lay.points(0) as u64, shape[2].as_u64().unwrap());
    assert_eq!(lay.points(1) as u64, shape[1].as_u64().unwrap());
    assert_eq!(lay.points(2) as u64, shape[0].as_u64().unwrap());
    assert_eq!(lay.plane_count() as u64, m["file_count"].as_u64().unwrap());

    let axes = m["nmrpipe"]["axes"].as_array().unwrap();
    for (axis, want) in PhysicalAxis::ALL.into_iter().zip(axes) {
        let a = s.axis(axis).unwrap();
        assert_eq!(a.size as u64, want["size"].as_u64().unwrap());
        assert!(close(a.sw_hz, want["sw_hz"].as_f64().unwrap(), 1e-6));
        assert!(close(a.orig_hz, want["orig_hz"].as_f64().unwrap(), 1e-6));
        assert!(close(a.obs_mhz, want["obs_mhz"].as_f64().unwrap(), 1e-6));
        assert_eq!(a.label, want["label"].as_str().unwrap());
        // First and last points match the canonical ppm formula.
        let n = a.size as f64;
        let ppm0 = (a.orig_hz + a.sw_hz / n * (n - 1.0)) / a.obs_mhz;
        assert!(close(a.point_to_ppm(0.0), ppm0, 1e-12));
        assert!(close(a.point_to_ppm(n - 1.0), a.orig_hz / a.obs_mhz, 1e-12));
    }

    for (k, v) in m["known_voxels"].as_object().unwrap() {
        let idx: Vec<usize> = k.split('_').map(|p| p.parse().unwrap()).collect();
        let (z, y, x) = (idx[0], idx[1], idx[2]);
        let mut req = PlaneRequest::new(0, 1);
        req.fixed_indices[2] = z;
        let xy = s.read_plane_le(&req).unwrap();
        assert_eq!(xy.get(x, y), v.as_f64().unwrap() as f32, "XY {k}");
        let mut req = PlaneRequest::new(0, 2);
        req.fixed_indices[1] = y;
        assert_eq!(
            s.read_plane_le(&req).unwrap().get(x, z),
            v.as_f64().unwrap() as f32,
            "XZ {k}"
        );
        let mut req = PlaneRequest::new(1, 2);
        req.fixed_indices[0] = x;
        assert_eq!(
            s.read_plane_le(&req).unwrap().get(y, z),
            v.as_f64().unwrap() as f32,
            "YZ {k}"
        );
        let sl = s.read_slice_1d(2, [x, y, 0, 0], false).unwrap();
        assert_eq!(sl.real[z], v.as_f64().unwrap() as f32, "Z slice {k}");
    }
}

#[test]
fn cube3d_planes_match_the_raw_files_and_header_range() {
    let s = cube();
    let (mut lo, mut hi) = (f32::INFINITY, f32::NEG_INFINITY);
    for z in 0..8 {
        let raw = std::fs::read(golden_dir().join(format!("cube3d/test{:03}.ft3", z + 1))).unwrap();
        let (words, _) = raw[FDATA_BYTES..].as_chunks::<4>();
        let want: Vec<f32> = words.iter().map(|w| f32::from_le_bytes(*w)).collect();
        let mut req = PlaneRequest::new(0, 1);
        req.fixed_indices[2] = z;
        let plane = s.read_plane_le(&req).unwrap();
        assert_eq!(plane.data, want, "plane {z}");
        let sum: f64 = plane.data.iter().map(|v| f64::from(*v)).sum();
        let want_sum: f64 = want.iter().map(|v| f64::from(*v)).sum();
        assert!((sum - want_sum).abs() <= 1e-5 * want_sum.abs().max(1.0));
        for v in plane.data {
            lo = lo.min(v);
            hi = hi.max(v);
        }
    }
    assert_eq!(s.header().data_range(), Some((lo, hi)));

    // Strips batch: two crops in different planes.
    let strips = s
        .read_strips_batch(&[
            StripRequest {
                id: "p2".into(),
                x_axis: 0,
                y_axis: 1,
                fixed_indices: [0, 0, 2, 0],
                x_range: [18, 23],
                y_range: [8, 13],
            },
            StripRequest {
                id: "p5".into(),
                x_axis: 0,
                y_axis: 2,
                fixed_indices: [0, 22, 0, 0],
                x_range: [40, 48],
                y_range: [0, 8],
            },
        ])
        .unwrap();
    assert_eq!(strips.strips[0].width * strips.strips[0].height, 25);
    let p5 = &strips.strips[1];
    let v = strips.data[p5.offset + 5 * p5.width + 4];
    assert_eq!(
        v,
        manifest("cube3d")["known_voxels"]["5_22_44"]
            .as_f64()
            .unwrap() as f32
    );
}

#[test]
fn a_single_plane_file_of_a_set_reads_only_that_plane() {
    let s = Spectrum::open(golden_dir().join("cube3d/test003.ft3")).unwrap();
    assert!(!s.is_multi_file());
    let mut req = PlaneRequest::new(0, 1);
    assert!(s.read_plane_le(&req).is_ok());
    req.fixed_indices[2] = 1;
    assert!(s.read_plane_le(&req).is_err());
    assert!(Spectrum::open(golden_dir().join("cube3d/missing%03d.ft3")).is_err());
    assert!(Spectrum::open(golden_dir().join("2d_real%03d.ft2")).is_err());
}

#[test]
fn hypercomplex_fid_unpacks_x_separated_and_y_interleaved() {
    let m = manifest("2d_hypercomplex");
    let s = Spectrum::open(golden_dir().join("2d_hypercomplex.fid")).unwrap();
    let lay = s.layout();
    let nx = m["nx_complex_pairs"].as_u64().unwrap() as usize;
    let ny = m["ny_vectors"].as_u64().unwrap() as usize;
    assert_eq!((lay.points(0), lay.points(1)), (nx, ny / 2));
    assert!(lay.axes[0].complex && lay.axes[1].complex);
    let x = s.x_axis().unwrap();
    assert!(!x.frequency_domain);
    assert!((x.point_to_sec(1.0) - 1.0 / 8000.0).abs() < 1e-15);

    let row0 = s.read_slice_1d(0, [0; 4], true).unwrap();
    assert_eq!(row0.real[0], m["row0_re0"].as_f64().unwrap() as f32);
    assert_eq!(
        row0.imag.as_ref().unwrap()[0],
        m["row0_im0"].as_f64().unwrap() as f32
    );

    // Raw storage: vector v is [nx real, nx imag]; Y-real rows are even.
    let raw = std::fs::read(golden_dir().join("2d_hypercomplex.fid")).unwrap();
    let at = |v: usize, i: usize| {
        let o = FDATA_BYTES + (v * 2 * nx + i) * 4;
        f32::from_le_bytes(raw[o..o + 4].try_into().unwrap())
    };
    for y in [0, 3, ny / 2 - 1] {
        let row = s.read_slice_1d(0, [0, y, 0, 0], true).unwrap();
        let im = row.imag.unwrap();
        for i in [0, 17, nx - 1] {
            assert_eq!(row.real[i], at(2 * y, i));
            assert_eq!(im[i], at(2 * y, nx + i));
        }
        let col = s.read_slice_1d(1, [5, 0, 0, 0], true).unwrap();
        assert_eq!(col.real[y], at(2 * y, 5));
        assert_eq!(col.imag.unwrap()[y], at(2 * y + 1, 5));
    }

    let mut req = PlaneRequest::new(0, 1);
    req.component = QuadComponent::Magnitude;
    let mag = s.read_plane_le(&req).unwrap();
    assert_eq!((mag.width, mag.height), (nx, ny / 2));
    assert!((mag.get(0, 0) - at(0, 0).hypot(at(0, nx))).abs() < 1e-7);
}

#[test]
fn the_rows_of_a_fid_count_one_by_one() {
    let path = golden_dir().join("2d_hypercomplex.fid");
    let pairs = Spectrum::open(&path).unwrap();
    let ny = pairs.layout().points(1);
    let rows = Spectrum::open(&path).unwrap().into_rows(None).unwrap();
    assert_eq!(rows.layout().points(1), 2 * ny);
    assert!(rows.layout().axes[0].complex && !rows.layout().axes[1].complex);
    let y_axis = rows.y_axis().unwrap();
    assert_eq!((y_axis.size, y_axis.complex), (2 * ny, false));

    // Rows 2k and 2k + 1 are the real and imaginary parts of point k.
    let plane = rows.read_plane_le(&PlaneRequest::new(0, 1)).unwrap();
    assert_eq!(plane.height, 2 * ny);
    for x in [0, 17, plane.width - 1] {
        let col = pairs.read_slice_1d(1, [x, 0, 0, 0], true).unwrap();
        let im = col.imag.unwrap();
        for k in 0..ny {
            assert_eq!(plane.get(x, 2 * k), col.real[k]);
            assert_eq!(plane.get(x, 2 * k + 1), im[k]);
        }
    }

    // A vector along Y can keep its complex points; a spectrum does not change.
    let kept = Spectrum::open(&path).unwrap().into_rows(Some(1)).unwrap();
    assert_eq!(kept.layout(), pairs.layout());
    let ft2 = Spectrum::open(golden_dir().join("2d_real.ft2")).unwrap();
    let layout = ft2.layout().clone();
    assert_eq!(ft2.into_rows(None).unwrap().layout(), &layout);
}

#[test]
fn one_d_slice_reads_the_spectrum() {
    let m = manifest("1d_real");
    let s = Spectrum::open(golden_dir().join("1d_real.ft1")).unwrap();
    let sl = s.read_slice_1d(0, [0; 4], true).unwrap();
    assert_eq!(sl.real.len(), 512);
    assert!(sl.imag.is_none());
    assert_eq!(sl.real[128], m["peak_at_128"].as_f64().unwrap() as f32);
}

#[test]
fn registry_opens_templates() {
    let reg = SpectrumRegistry::new();
    let (id1, a) = reg.open(&golden_dir().join("cube3d/test%03d.ft3")).unwrap();
    let (id2, _) = reg
        .open(&golden_dir().join("../golden/cube3d/test%03d.ft3"))
        .unwrap();
    assert_eq!(id1, id2);
    assert!(a.is_multi_file());
}

#[test]
fn peaks_tab_round_trips_byte_for_byte() {
    let m = manifest("peaks_tab");
    let text = std::fs::read_to_string(golden_dir().join(m["file"].as_str().unwrap())).unwrap();
    let t = GdbTable::parse(&text).unwrap();
    assert_eq!(t.to_string(), text);
    assert_eq!(t.rows().len() as u64, m["rows"].as_u64().unwrap());
    assert_eq!(
        t.vars(),
        [
            "INDEX", "X_AXIS", "Y_AXIS", "X_PPM", "Y_PPM", "HEIGHT", "ASS"
        ]
    );
    // Every row re-renders from its typed values to the same text.
    let rows: Vec<&str> = text.lines().skip(7).collect();
    for (i, line) in rows.iter().enumerate() {
        assert_eq!(t.render_row(i).unwrap(), *line);
    }
    assert_eq!(t.value(0, "ASS"), Some(&GdbValue::Str("G12".into())));
    assert_eq!(t.value(2, "INDEX"), Some(&GdbValue::Int(3)));
    // HEIGHT matches the plane value at the peak (as %+e keeps 7 digits).
    let plane = Spectrum::open(golden_dir().join("2d_real.ft2"))
        .unwrap()
        .read_plane_2d()
        .unwrap();
    let samples = manifest("2d_real")["sample_points"].clone();
    for (row, key) in ["16_32", "32_64", "48_96"].into_iter().enumerate() {
        let h = t.value(row, "HEIGHT").unwrap().as_f64().unwrap();
        let want = samples[key].as_f64().unwrap();
        assert!((h - want).abs() <= 1e-5 * want.abs(), "row {row}");
        let (_, x) = key.split_once('_').unwrap();
        let x_pt = t.value(row, "X_AXIS").unwrap().as_f64().unwrap();
        assert_eq!(x_pt, x.parse::<f64>().unwrap() + 1.0);
        let y_pt = t.value(row, "Y_AXIS").unwrap().as_f64().unwrap();
        assert_eq!(plane.get(x_pt as usize - 1, y_pt as usize - 1), want as f32);
    }
}

#[test]
fn relaxation_tab_round_trips_byte_for_byte() {
    let m = manifest("relaxation_tab");
    let text = std::fs::read_to_string(golden_dir().join(m["file"].as_str().unwrap())).unwrap();
    let t = GdbTable::parse(&text).unwrap();
    assert_eq!(t.to_string(), text);
    assert_eq!(t.rows().len() as u64, m["rows"].as_u64().unwrap());
    assert_eq!(
        t.vars(),
        [
            "INDEX",
            "DELAY_MS",
            "INTENSITY_G12",
            "DINT_G12",
            "INTENSITY_A24",
            "DINT_A24",
            "NOTE"
        ]
    );
    assert_eq!(t.value(0, "NOTE"), Some(&GdbValue::Str("ok".into())));
    assert_eq!(t.value(3, "NOTE"), Some(&GdbValue::Null));
    assert_eq!(t.value(7, "NOTE"), Some(&GdbValue::Null));
}
