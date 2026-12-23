//! Parity with 64-bit NMRPipe (P1-01 reader, P1-02 Hilbert/phasing).
//!
//! `tests/data/nmrpipe` holds small outputs of `nmrPipe`, `xyz2pipe`,
//! `pipe2xyz` and `simTimeND`, made by `generate.csh` there. The tests below
//! check spex against those committed files without NMRPipe. With
//! `SPEX_NMRPIPE=1`, `live_nmrpipe_regenerates_the_references` reruns the
//! script with the local install (`SPEX_NMRBASE`, default
//! `/softwares/nmrpipe`) and requires byte-identical output, so the
//! committed references cannot drift from what NMRPipe produces.
//!
//! Float comparisons allow 1e-5 of the vector's largest magnitude: NMRPipe
//! computes in single precision, spex in double.

use std::path::{Path, PathBuf};

use spex_core::dsp::{PsFlags, hilbert_imag, nmr_ft, nmr_ift, phase_1d, phase_correct};
use spex_core::fdata::{FDATA_BYTES, PhysicalAxis};
use spex_core::reader::{PlaneRequest, SpectrumReader};
use spex_core::storage::Spectrum;

fn data_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/data/nmrpipe")
}

fn golden(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures/golden")
        .join(name)
}

fn open(rel: &str) -> Spectrum {
    Spectrum::open(data_dir().join(rel)).unwrap_or_else(|e| panic!("{rel}: {e}"))
}

/// Real and imaginary parts of a 1D file (imag empty for real data).
fn vector(s: &Spectrum) -> (Vec<f32>, Vec<f32>) {
    let sl = s.read_slice_1d(0, [0; 4], true).unwrap();
    (sl.real, sl.imag.unwrap_or_default())
}

#[track_caller]
fn assert_close(got: &[f32], want: &[f32], what: &str) {
    assert_eq!(got.len(), want.len(), "{what}: length");
    let scale = want.iter().fold(1f32, |m, v| m.max(v.abs()));
    for (i, (g, w)) in got.iter().zip(want).enumerate() {
        assert!(
            (g - w).abs() <= 1e-5 * scale,
            "{what}[{i}]: got {g}, NMRPipe {w} (scale {scale})"
        );
    }
}

fn real_1d() -> Vec<f32> {
    vector(&Spectrum::open(golden("1d_real.ft1")).unwrap()).0
}

#[test]
fn hilbert_matches_ht() {
    let real = real_1d();
    for (file, n, zf) in [
        ("ht/ht.ft1", 512, false),
        ("ht/htzf.ft1", 512, true),
        ("ht/ht500.ft1", 500, false),
    ] {
        let (re, im) = vector(&open(file));
        assert_eq!(re, real[..n], "{file}: HT keeps the real part");
        assert_close(&hilbert_imag(&real[..n], zf), &im, file);
    }
}

#[test]
fn hilbert_and_phasing_match_ht_ps() {
    let real = real_1d();
    // nmrPipe -fn HT -ps0-0 | nmrPipe -fn PS -p0 37.5 -p1 -112.0
    let s = open("ht/htps.ft1");
    let (re, im) = vector(&s);
    let p = phase_1d(&real, None, 37.5, -112.0, 0.0, false).unwrap();
    assert_eq!(p.flags.to_string(), "PS -p0 37.5 -p1 -112.0");
    assert_close(&p.real, &re, "htps real");
    assert_close(&p.imag, &im, "htps imag");
    // NMRPipe records the phases in the header (NDP0/NDP1 of F2).
    assert_eq!(s.header().get(109), 37.5);
    assert_eq!(s.header().get(110), -112.0);

    // The same correction expressed about a pivot gives the same flags.
    let pivot = 256.0;
    let at_pivot = PsFlags::new(37.5, -112.0).p0_at_pivot(pivot, 512);
    let q = phase_1d(&real, None, at_pivot, -112.0, pivot, false).unwrap();
    assert_eq!(q.flags, p.flags);
    assert_eq!(q.real, p.real);

    // PS -inv
    let (mut r, mut i) = vector(&open("ht/ht.ft1"));
    phase_correct(&mut r, &mut i, PsFlags::new(37.5, -112.0), true).unwrap();
    let (re, im) = vector(&open("ht/htpsinv.ft1"));
    assert_close(&r, &re, "htpsinv real");
    assert_close(&i, &im, "htpsinv imag");

    // HT -zf on 500 points (padded to 512), then PS -p0 -61.25 -p1 245.5.
    let p = phase_1d(&real[..500], None, -61.25, 245.5, 0.0, true).unwrap();
    assert_eq!(p.flags.args(), "-p0 -61.25 -p1 245.5");
    let (re, im) = vector(&open("ht/ht500zfps.ft1"));
    assert_close(&p.real, &re, "ht500zfps real");
    assert_close(&p.imag, &im, "ht500zfps imag");
}

#[test]
fn complex_ft_matches_ft() {
    let fid = Spectrum::open(golden("2d_hypercomplex.fid")).unwrap();
    let ft = open("ht/ft.fid");
    assert!(ft.x_axis().unwrap().frequency_domain);
    for y in 0..fid.layout().points(1) {
        let a = fid.read_slice_1d(0, [0, y, 0, 0], true).unwrap();
        let b = ft.read_slice_1d(0, [0, y, 0, 0], true).unwrap();
        let (re, im) = nmr_ft(&a.real, a.imag.as_ref().unwrap()).unwrap();
        assert_close(&re, &b.real, "FT real");
        assert_close(&im, b.imag.as_ref().unwrap(), "FT imag");
        let (br, bi) = nmr_ift(&re, &im).unwrap();
        assert_close(&br, &a.real, "FT -inv real");
        assert_close(&bi, a.imag.as_ref().unwrap(), "FT -inv imag");
    }
}

/// Every value of a 3D dataset, as `[z][y][x]` real parts.
fn cube_values(s: &Spectrum) -> Vec<Vec<Vec<f32>>> {
    let lay = s.layout();
    (0..lay.points(2))
        .map(|z| {
            let mut req = PlaneRequest::new(0, 1);
            req.fixed_indices[2] = z;
            let p = s.read_plane_le(&req).unwrap();
            p.data.chunks(p.width).map(<[f32]>::to_vec).collect()
        })
        .collect()
}

#[test]
fn three_d_stream_template_and_golden_cube_agree() {
    let multi = open("cube/real/t%03d.ft3");
    let stream = open("cube/stream.ft3");
    assert!(multi.is_multi_file() && !stream.is_multi_file());
    assert!(stream.header().is_stream());
    let m = cube_values(&multi);
    assert_eq!(m, cube_values(&stream));
    // The crop is x 0..8, y 8..16 of the golden cube.
    let gold = cube_values(&Spectrum::open(golden("cube3d/test%03d.ft3")).unwrap());
    for z in 0..8 {
        for y in 0..8 {
            assert_eq!(m[z][y], gold[z][y + 8][..8], "z {z} y {y}");
        }
    }
}

#[test]
fn complex_z_planes_interleave_and_match_ht() {
    let real = open("cube/real/t%03d.ft3");
    let zc = open("cube/zcplx/t%03d.ft3");
    let lay = zc.layout();
    assert!(lay.axes[2].complex && !lay.axes[0].complex);
    assert_eq!((lay.points(2), lay.axes[2].stored()), (8, 16));
    assert_eq!(zc.axis(PhysicalAxis::Z).unwrap().size, 8);
    for (x, y) in [(0, 0), (3, 5), (7, 7)] {
        let r = real.read_slice_1d(2, [x, y, 0, 0], false).unwrap().real;
        let c = zc.read_slice_1d(2, [x, y, 0, 0], true).unwrap();
        assert_eq!(c.real, r);
        assert_close(&hilbert_imag(&r, false), c.imag.as_ref().unwrap(), "Z HT");
    }
    // File t002.ft3 is the imaginary partner of t001.ft3.
    let raw = std::fs::read(data_dir().join("cube/zcplx/t002.ft3")).unwrap();
    let first = f32::from_le_bytes(raw[FDATA_BYTES..FDATA_BYTES + 4].try_into().unwrap());
    let c = zc.read_slice_1d(2, [0, 0, 0, 0], true).unwrap();
    assert_eq!(c.imag.unwrap()[0], first);
}

#[test]
fn z_transposed_data_calibrates_by_dimension_code() {
    let real = open("cube/real/t%03d.ft3");
    let ztp = open("cube/ztp/t%03d.ft3");
    // ZTP swaps X and Z: X now holds F3 (N15), Z holds F2 (HN).
    assert_eq!(ztp.x_axis().unwrap(), real.axis(PhysicalAxis::Z).unwrap());
    assert_eq!(ztp.axis(PhysicalAxis::Z).unwrap(), real.x_axis().unwrap());
    let (a, b) = (cube_values(&real), cube_values(&ztp));
    for z in 0..8 {
        for y in 0..8 {
            for x in 0..8 {
                assert_eq!(a[z][y][x], b[x][y][z]);
            }
        }
    }
}

#[test]
fn four_d_stream_and_02d03d_files_agree() {
    let stream = open("d4/stream.fid");
    let multi = open("d4/m/t%02d%03d.fid");
    let lay = stream.layout();
    assert_eq!(lay.dims, 4);
    let pts: Vec<_> = (0..4)
        .map(|k| (lay.points(k), lay.axes[k].complex))
        .collect();
    assert_eq!(pts, [(4, true), (2, true), (3, true), (2, true)]);
    assert_eq!(stream.axis(PhysicalAxis::A).unwrap().label, "CA");

    // Counted in rows, Y, Z and A have every stored plane: Z plane 2k + 1 is
    // the imaginary part of Z point k.
    let rows = open("d4/m/t%02d%03d.fid").into_rows(None).unwrap();
    let pts: Vec<_> = (0..4).map(|k| rows.layout().points(k)).collect();
    assert_eq!(pts, [4, 4, 6, 4]);
    assert_eq!(rows.layout().plane_count(), lay.plane_count());
    for (y, z, a) in [(0, 0, 0), (1, 2, 1), (0, 1, 1)] {
        let pair = multi.read_slice_1d(2, [3, y, 0, a], true).unwrap();
        for (part, values) in [pair.real, pair.imag.unwrap()].iter().enumerate() {
            let req = PlaneRequest {
                fixed_indices: [0, 0, 2 * z + part, 2 * a],
                ..PlaneRequest::new(0, 1)
            };
            assert_eq!(rows.read_plane_le(&req).unwrap().get(3, 2 * y), values[z]);
        }
    }

    // Every plane orientation reads the same from both.
    for (p, q) in [(0, 1), (0, 2), (0, 3), (1, 2), (1, 3), (2, 3)] {
        for f in [[0, 0, 0, 0], [1, 1, 2, 1], [3, 0, 1, 1]] {
            let mut req = PlaneRequest::new(p, q);
            req.fixed_indices = f;
            assert_eq!(
                stream.read_plane_le(&req).unwrap(),
                multi.read_plane_le(&req).unwrap()
            );
        }
    }

    // Spot-check against raw stream bytes. Stored coordinates: X vectors
    // are [4 real, 4 imag]; Y/Z/A interleave real and imaginary vectors.
    let raw = std::fs::read(data_dir().join("d4/stream.fid")).unwrap();
    let word = |plane: usize, offset: usize| {
        let o = FDATA_BYTES + (plane * lay.plane_floats() + offset) * 4;
        f32::from_le_bytes(raw[o..o + 4].try_into().unwrap())
    };
    // X slice at y=1 (row 2), z=2 (stored 4), a=1 (stored 2): plane 2*6+4;
    // X-imaginary of x=2 is word 2*8 + 4 + 2. That plane is file t03005.
    let xs = multi.read_slice_1d(0, [0, 1, 2, 1], true).unwrap();
    assert_eq!(xs.imag.unwrap()[2], word(16, 22));
    assert_eq!(multi.plane_file(16).file_name().unwrap(), "t03005.fid");
    // Z slice at x=2, y=1, a=1: Z-imaginary of z=2 is stored plane z=5.
    let zs = stream.read_slice_1d(2, [2, 1, 0, 1], true).unwrap();
    assert_eq!(zs.imag.unwrap()[2], word(17, 18));
    // A slice at x=0, y=0, z=1: A-imaginary of a=1 is stored cube a=3.
    let a_s = multi.read_slice_1d(3, [0, 0, 1, 0], true).unwrap();
    assert_eq!(a_s.imag.unwrap()[1], word(3 * 6 + 2, 0));
}

/// `layout/`: every X/Y quadrature, before and after `TP`, `EXT` rows, and
/// 3D/4D data with real X, as (file, points X..A, complex X..A).
const LAYOUT_CASES: &[(&str, [usize; 4], [bool; 4])] = &[
    ("layout/fid.fid", [16, 8, 1, 1], [true, true, false, false]),
    ("layout/cc.ft2", [16, 8, 1, 1], [true, true, false, false]),
    ("layout/rc.ft2", [16, 8, 1, 1], [false, true, false, false]),
    ("layout/cr.ft2", [16, 8, 1, 1], [true, false, false, false]),
    ("layout/rr.ft2", [16, 8, 1, 1], [false, false, false, false]),
    (
        "layout/cc_tp.ft2",
        [8, 16, 1, 1],
        [true, true, false, false],
    ),
    (
        "layout/rc_tp.ft2",
        [8, 16, 1, 1],
        [true, false, false, false],
    ),
    (
        "layout/cr_tp.ft2",
        [8, 16, 1, 1],
        [false, true, false, false],
    ),
    (
        "layout/rr_tp.ft2",
        [8, 16, 1, 1],
        [false, false, false, false],
    ),
    (
        "layout/rc_row1.ft2",
        [16, 1, 1, 1],
        [false, true, false, false],
    ),
    (
        "layout/rc_row3.ft2",
        [16, 1, 1, 1],
        [false, true, false, false],
    ),
    (
        "layout/rc_rows2_5.ft2",
        [16, 4, 1, 1],
        [false, true, false, false],
    ),
    (
        "layout/fid_row3_di.ft2",
        [16, 1, 1, 1],
        [false, true, false, false],
    ),
    ("layout/rcc.ft3", [8, 2, 2, 1], [false, true, true, false]),
    (
        "layout/rcc/t%03d.ft3",
        [8, 2, 2, 1],
        [false, true, true, false],
    ),
    ("layout/rrc.ft3", [8, 8, 8, 1], [false, false, true, false]),
    (
        "cube/zcplx/t%03d.ft3",
        [8, 8, 8, 1],
        [false, false, true, false],
    ),
    ("layout/rccc.ft4", [4, 2, 3, 2], [false, true, true, true]),
];

#[test]
fn every_quadrature_reads_with_nmrpipes_sizing() {
    for &(file, points, complex) in LAYOUT_CASES {
        let s = open(file);
        let lay = s.layout();
        let got: Vec<_> = (0..4).map(|k| lay.points(k)).collect();
        let quad: Vec<_> = lay.axes.iter().map(|a| a.complex).collect();
        assert_eq!(
            (got.as_slice(), quad.as_slice()),
            (&points[..], &complex[..]),
            "{file}"
        );
        for (k, axis) in PhysicalAxis::ALL.into_iter().enumerate().take(lay.dims) {
            assert_eq!(s.axis(axis).unwrap().size, points[k], "{file} axis {k}");
        }
    }
    // FT -di of a single stored FID vector: NMRPipe writes FDSPECNUM 0.5,
    // a complex Y axis with one stored row. Rejected, naming the layouts.
    let err = Spectrum::open(data_dir().join("layout/fid_vec5_di.ft2"))
        .unwrap_err()
        .to_string();
    assert!(err.contains("odd stored vector count 1"), "{err}");
    assert!(err.contains("FDSPECNUM as stored rows"), "{err}");
}

/// Stored row `r` of stored plane 0 of a single file (or a set's first file).
fn raw_row(path: &Path, r: usize, width: usize) -> Vec<f32> {
    let raw = std::fs::read(path).unwrap();
    let at = FDATA_BYTES + r * width * 4;
    let (words, _) = raw[at..at + width * 4].as_chunks::<4>();
    words.iter().map(|b| f32::from_le_bytes(*b)).collect()
}

/// Complex Y point `k` of plane 0 through `SpectrumReader`: the real row (X
/// slice) and the imaginary row (assembled from Y slices).
fn complex_row(s: &Spectrum, k: usize) -> (Vec<f32>, Vec<f32>) {
    let re = s.read_slice_1d(0, [0, k, 0, 0], true).unwrap();
    assert!(re.imag.is_none(), "X is real");
    let im = (0..s.layout().points(0))
        .map(|x| {
            s.read_slice_1d(1, [x, 0, 0, 0], true)
                .unwrap()
                .imag
                .unwrap()[k]
        })
        .collect();
    (re.real, im)
}

#[test]
fn real_x_complex_y_rows_match_plain_layout_arithmetic() {
    let mut checked = 0;
    for &(file, points, complex) in LAYOUT_CASES {
        if complex[0] || !complex[1] {
            continue;
        }
        let s = open(file);
        let first = s.plane_file(0);
        for k in 0..points[1] {
            let (re, im) = complex_row(&s, k);
            assert_eq!(re, raw_row(&first, 2 * k, points[0]), "{file} real row {k}");
            assert_eq!(
                im,
                raw_row(&first, 2 * k + 1, points[0]),
                "{file} imag row {k}"
            );
        }
        checked += 1;
    }
    assert_eq!(checked, 9);

    // EXT counts complex Y points when X is real: row 3 is point 2.
    let rc = open("layout/rc.ft2");
    let row = |f: &str, k| complex_row(&open(f), k);
    assert_eq!(row("layout/rc_row3.ft2", 0), complex_row(&rc, 2));
    assert_eq!(row("layout/rc_row1.ft2", 0), complex_row(&rc, 0));
    for k in 0..4 {
        assert_eq!(row("layout/rc_rows2_5.ft2", k), complex_row(&rc, k + 1));
    }
    // A complex FID row (stored rows 5-6) through FT -di equals point 2 of
    // the full FT -di plane: the path single-row trial jobs take.
    let (re, im) = row("layout/fid_row3_di.ft2", 0);
    let (want_re, want_im) = complex_row(&rc, 2);
    assert_close(&re, &want_re, "fid_row3_di real");
    assert_close(&im, &want_im, "fid_row3_di imag");

    // TP of real-X/complex-Y swaps into complex-X/real-Y and back.
    let (cr, cr_tp) = (open("layout/cr.ft2"), open("layout/cr_tp.ft2"));
    for k in [0, 5, 15] {
        let (re, im) = complex_row(&cr_tp, k);
        let col = cr.read_slice_1d(1, [k, 0, 0, 0], false).unwrap().real;
        assert_eq!(re, col, "cr_tp real row {k}");
        let col_im: Vec<f32> = (0..8)
            .map(|y| {
                cr.read_slice_1d(0, [0, y, 0, 0], true)
                    .unwrap()
                    .imag
                    .unwrap()[k]
            })
            .collect();
        assert_eq!(im, col_im, "cr_tp imag row {k}");
    }
}

#[test]
fn real_x_streams_and_sets_agree() {
    let (stream, multi) = (open("layout/rcc.ft3"), open("layout/rcc/t%03d.ft3"));
    assert_eq!(cube_values(&stream), cube_values(&multi));
    let zc = open("cube/zcplx/t%03d.ft3");
    assert_eq!(cube_values(&open("layout/rrc.ft3")), cube_values(&zc));
    // The 4D FT -di stream holds every stored vector of the FID's X FT.
    let d4 = open("layout/rccc.ft4");
    let fid = open("d4/stream.fid");
    let lay = d4.layout();
    for (y, z, a) in [(0, 0, 0), (1, 2, 1), (0, 1, 1)] {
        let src = fid.read_slice_1d(0, [0, y, z, a], true).unwrap();
        let (re, _) = nmr_ft(&src.real, src.imag.as_ref().unwrap()).unwrap();
        let got = d4.read_slice_1d(0, [0, y, z, a], true).unwrap();
        assert_eq!(got.real.len(), lay.points(0));
        assert_close(&got.real, &re, "4D FT -di");
    }
}

#[test]
fn live_nmrpipe_regenerates_the_references() {
    if std::env::var("SPEX_NMRPIPE").as_deref() != Ok("1") {
        eprintln!("skipped: set SPEX_NMRPIPE=1 to rerun NMRPipe");
        return;
    }
    let base = std::env::var("SPEX_NMRBASE").unwrap_or_else(|_| "/softwares/nmrpipe".to_owned());
    let out = std::env::temp_dir().join(format!("spex-nmrpipe-parity-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&out);
    let status = std::process::Command::new("csh")
        .arg("-f")
        .arg(data_dir().join("generate.csh"))
        .arg(&out)
        .arg(golden("").canonicalize().unwrap())
        .arg(&base)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .expect("csh runs");
    assert!(status.success(), "generate.csh failed: {status}");
    let mut fresh = Vec::new();
    list_files(&out, &out, &mut fresh);
    let mut committed = Vec::new();
    list_files(&data_dir(), &data_dir(), &mut committed);
    committed.retain(|p| {
        p.extension().is_none_or(|e| e != "csh" && e != "md") && !p.ends_with(".gitattributes")
    });
    fresh.sort();
    committed.sort();
    assert_eq!(fresh, committed, "file lists differ");
    for rel in &fresh {
        let a = std::fs::read(out.join(rel)).unwrap();
        let b = std::fs::read(data_dir().join(rel)).unwrap();
        assert!(
            a == b,
            "{} differs from NMRPipe's fresh output",
            rel.display()
        );
    }
    let _ = std::fs::remove_dir_all(&out);
}

fn list_files(root: &Path, dir: &Path, out: &mut Vec<PathBuf>) {
    for e in std::fs::read_dir(dir).unwrap() {
        let p = e.unwrap().path();
        if p.is_dir() {
            list_files(root, &p, out);
        } else {
            out.push(p.strip_prefix(root).unwrap().to_path_buf());
        }
    }
}
