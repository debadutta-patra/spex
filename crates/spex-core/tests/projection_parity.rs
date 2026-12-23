//! Parity of `project::project` with NMRPipe's projections (P1-24).
//!
//! `fixtures/golden/projections/generate.csh` built the XY, XZ and YZ
//! projections of two cubes (`fixtures/golden/cube3d` and a cut of the
//! HNCO) with 64-bit NMRPipe tools: `addNMR -max` folds for the skyline,
//! `addNMR -add` folds for an unscaled sum. Skyline values must match
//! exactly, sums to single-precision rounding, and the headers must name
//! the same axes.
//!
//! `proj3D.tcl` itself runs under nmrWish, which spex never runs. Where its
//! output from an earlier nmrDraw session exists, set `SPEX_PROJ3D_REF` to
//! the folder holding `ft/test%03d.ft3` and `ftproj/proj{XY,XZ,YZ}.dat`
//! (`SPEX_PROJ3D_IN` and `SPEX_PROJ3D_OUT` name others, relative to it):
//! `proj3d_output_matches_byte_for_byte` then requires the same files,
//! header and data.

use std::path::{Path, PathBuf};

use spex_core::fdata::FDDIMORDER1;
use spex_core::reader::MemorySpectrum;
use spex_core::storage::Spectrum;
use spex_core::{FdataHeader, Projection, ProjectionMode, ProjectionOptions, project};

fn dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/golden")
}

fn read(path: &Path) -> MemorySpectrum {
    let bytes = std::fs::read(path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    MemorySpectrum::from_bytes(bytes).unwrap()
}

/// The data of a 2D file, row-major, and its width and height.
fn data_of(path: &Path) -> (Vec<f32>, usize, usize, FdataHeader) {
    let bytes = std::fs::read(path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    let h = read(path).header().clone();
    let data = bytes[2048..]
        .as_chunks::<4>()
        .0
        .iter()
        .map(|c| f32::from_le_bytes(*c))
        .collect();
    (data, h.x_size(), h.specnum(), h)
}

fn order(h: &FdataHeader) -> Vec<f32> {
    (0..4).map(|k| h.get(FDDIMORDER1 + k)).collect()
}

fn check(set: &str, cube: &Path) {
    let src = Spectrum::open(cube).unwrap();
    let sky = project(&src, &ProjectionOptions::default()).unwrap();
    let sum = project(
        &src,
        &ProjectionOptions {
            mode: ProjectionMode::Sum,
            abs: false,
            scale: false,
        },
    )
    .unwrap();
    let refs = dir().join("projections/ref").join(set);
    for (mode, got) in [("skyline", &sky), ("sum", &sum)] {
        for p in got.iter() {
            let path = refs.join(mode).join(p.pair.file_name());
            let (want, w, h, header) = data_of(&path);
            let what = format!("{set} {mode} {}", p.pair.name());
            assert_eq!((p.width, p.height), (w, h), "{what}: size");
            assert_eq!(order(&p.header), order(&header), "{what}: axes");
            let scale = want.iter().fold(0f32, |m, v| m.max(v.abs()));
            for (i, (a, b)) in p.data.iter().zip(&want).enumerate() {
                if mode == "skyline" {
                    assert_eq!(a, b, "{what}: point {i}");
                } else {
                    assert!(
                        (a - b).abs() <= scale * 1e-6,
                        "{what}: point {i}: {a} vs {b}"
                    );
                }
            }
        }
    }
}

#[test]
fn cube3d_matches_nmrpipe() {
    check("cube3d", &dir().join("cube3d/test%03d.ft3"));
}

#[test]
fn hnco_cut_matches_nmrpipe() {
    check("hnco_cut", &dir().join("projections/hnco_cut/test%03d.ft3"));
}

/// `proj3D.tcl -sum` and `-sum -abs` themselves (their default `-scale`), run
/// by hand once: the sum is divided by the number of points added, and `-abs`
/// is the absolute value of that sum.
#[test]
fn scaled_sums_match_proj3d() {
    let src = Spectrum::open(dir().join("projections/hnco_cut/test%03d.ft3")).unwrap();
    for (set, abs) in [("proj3d-sum", false), ("proj3d-sum-abs", true)] {
        let got = project(
            &src,
            &ProjectionOptions {
                mode: ProjectionMode::Sum,
                abs,
                scale: true,
            },
        )
        .unwrap();
        assert_eq!(got.len(), 3);
        for p in &got {
            let path = dir()
                .join("projections/ref/hnco_cut")
                .join(set)
                .join(p.pair.file_name());
            let (want, w, h, header) = data_of(&path);
            let what = format!("{set} {}", p.pair.name());
            assert_eq!((p.width, p.height), (w, h), "{what}: size");
            let (mine, theirs) = (p.header.to_bytes(), header.to_bytes());
            let words: Vec<usize> = (0..512)
                .filter(|&i| mine[i * 4..i * 4 + 4] != theirs[i * 4..i * 4 + 4])
                .collect();
            assert!(words.is_empty(), "{what}: header words differ: {words:?}");
            let scale = want.iter().fold(0f32, |m, v| m.max(v.abs()));
            for (i, (a, b)) in p.data.iter().zip(&want).enumerate() {
                assert!(
                    (a - b).abs() <= scale * 1e-6,
                    "{what}: point {i}: {a} vs {b}"
                );
            }
        }
    }
}

#[test]
fn proj3d_output_matches_byte_for_byte() {
    let Some(root) = std::env::var_os("SPEX_PROJ3D_REF") else {
        eprintln!("SPEX_PROJ3D_REF not set: skipped");
        return;
    };
    let root = PathBuf::from(root);
    let var = |k: &str, d: &str| std::env::var(k).unwrap_or_else(|_| d.to_owned());
    let src = Spectrum::open(root.join(var("SPEX_PROJ3D_IN", "ft/test%03d.ft3"))).unwrap();
    let out = root.join(var("SPEX_PROJ3D_OUT", "ftproj"));
    let got: Vec<Projection> = project(&src, &ProjectionOptions::default()).unwrap();
    for p in &got {
        let path = out.join(p.pair.file_name());
        let want = std::fs::read(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
        let mine = p.to_bytes();
        assert_eq!(mine.len(), want.len(), "{}: length", path.display());
        let hdr: Vec<usize> = (0..512)
            .filter(|&i| mine[i * 4..i * 4 + 4] != want[i * 4..i * 4 + 4])
            .collect();
        assert!(
            hdr.is_empty(),
            "{}: header words differ: {hdr:?}",
            path.display()
        );
        assert!(mine == want, "{}: data differs", path.display());
    }
}
