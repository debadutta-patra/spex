//! P1-16 gate against a local 64-bit NMRPipe: emitted processing scripts
//! run through spex's staged runner and the results open.
//!
//! Runs only with `SPEX_NMRPIPE=1`; `NMRBASE` comes from `SPEX_NMRBASE`,
//! else `NMRBASE`, else `/softwares/nmrpipe`.

use std::path::{Path, PathBuf};

use spex_core::fdata::PhysicalAxis;
use spex_core::storage::Spectrum;
use spex_runner::env::DEFAULT_BINTYPE;
use spex_runner::{ComRunner, ComScript, Toolchain};
use spex_service::processing::{self, ProcessingDefaultsRequest};

fn enabled() -> bool {
    std::env::var("SPEX_NMRPIPE").as_deref() == Ok("1")
}

fn nmrbase() -> PathBuf {
    std::env::var_os("SPEX_NMRBASE")
        .or_else(|| std::env::var_os("NMRBASE"))
        .map(PathBuf::from)
        .unwrap_or_else(|| "/softwares/nmrpipe".into())
}

fn repo(rel: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .join(rel)
}

struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Self {
        let p = std::env::temp_dir().join(format!("spex-proc-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&p);
        std::fs::create_dir_all(&p).unwrap();
        TempDir(p)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn runner() -> ComRunner {
    ComRunner::new(Toolchain::discover(&nmrbase(), DEFAULT_BINTYPE).expect("64-bit toolchain"))
}

fn run(dir: &Path, text: &str) {
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    rt.block_on(runner().run_script(&ComScript::parse(text), dir))
        .unwrap_or_else(|e| panic!("script failed: {e}\n{text}"));
}

/// Defaults → emit → write `nmrproc.com` → run; returns the script text.
fn process(dir: &Path, fid: &str) -> String {
    let req = ProcessingDefaultsRequest {
        fid: fid.into(),
        script: None,
    };
    let d = processing::defaults(&dir.join(fid), &req).unwrap();
    assert!(d.notes.is_empty(), "{:?}", d.notes);
    let text = processing::emit(&d.params).unwrap().text;
    assert!(processing::parse(&text).params.is_some());
    let script_dir = dir.join(Path::new(&d.script).parent().unwrap());
    std::fs::write(dir.join(&d.script), &text).unwrap();
    run(&script_dir, &text);
    text
}

/// The cut `drb2d1` HNCO (8 Y records × 4 Z increments of 1024 points):
/// converted with spex's own `fid.com`, then processed with the emitted
/// `basicFT3.com`-form script (two passes through `ft2/`).
#[test]
fn hnco_cut_processes_with_the_emitted_3d_script() {
    if !enabled() {
        eprintln!("skipped: set SPEX_NMRPIPE=1");
        return;
    }
    let t = TempDir::new("hnco");
    let src = repo("crates/spex-conv/tests/data/bruker_drb2d1_hnco");
    for f in ["acqus", "acqu2s", "acqu3s", "ser"] {
        std::fs::copy(src.join(f), t.0.join(f)).unwrap();
    }
    let mut spec = spex_conv::spec_from_path(&t.0).unwrap();
    // The cut keeps Y records 0-7 of Z increments 0-3.
    (spec.dims[1].n, spec.dims[1].t) = (8, 4);
    (spec.dims[2].n, spec.dims[2].t) = (4, 2);
    run(&t.0, &spex_conv::emit_fid_com(&spec));
    assert!(t.0.join("fid/test004.fid").is_file());

    let text = process(&t.0, "fid/test%03d.fid");
    assert!(text.contains("| pipe2xyz -out ft2/test%05d.ft2 -x -ov"));
    assert!(text.contains("xyz2pipe -in ft2/test%05d.ft2 -z -verb"));

    // The intermediate is kept (basicFT3.com -noclean) and no staging is left.
    assert!(t.0.join("ft2").is_dir());
    let leftovers: Vec<_> = std::fs::read_dir(&t.0)
        .unwrap()
        .filter_map(|e| {
            let n = e.unwrap().file_name().to_string_lossy().into_owned();
            n.contains("spex-stage").then_some(n)
        })
        .collect();
    assert!(leftovers.is_empty(), "{leftovers:?}");

    let ft = Spectrum::open(t.0.join("ft/test%03d.ft3")).unwrap();
    let h = ft.header();
    assert_eq!(h.dim_count(), 3);
    // X: 512 complex points, zero-filled to 1024, FT, then EXT 3%-47%.
    let x = ft.axis(PhysicalAxis::X).unwrap();
    assert_eq!(x.size, 451);
    assert_eq!(h.label(PhysicalAxis::X).unwrap(), "HN");
    // Y: 4 complex points (8 records) doubled by zf=1; Z: 2 complex → 4.
    assert_eq!(ft.axis(PhysicalAxis::Y).unwrap().size, 8);
    assert_eq!(ft.axis(PhysicalAxis::Z).unwrap().size, 4);
    for axis in PhysicalAxis::ALL.into_iter().take(3) {
        assert!(!h.is_complex(axis), "{axis:?} still complex");
    }
    // High ppm on the left: 1H amide region after EXT 3%-47%.
    let ppm = x.point_to_ppm(0.0);
    assert!((9.0..=13.0).contains(&ppm), "x ppm at 0: {ppm}");
}

/// The golden 2D FID processed with the emitted `basicFT2.com`-form script.
#[test]
fn golden_2d_processes_with_the_emitted_script() {
    if !enabled() {
        eprintln!("skipped: set SPEX_NMRPIPE=1");
        return;
    }
    let t = TempDir::new("2d");
    std::fs::copy(
        repo("fixtures/golden/2d_hypercomplex.fid"),
        t.0.join("2d_hypercomplex.fid"),
    )
    .unwrap();
    process(&t.0, "2d_hypercomplex.fid");
    let ft = Spectrum::open(t.0.join("test.ft2")).unwrap();
    assert_eq!(ft.header().dim_count(), 2);
    assert!(!ft.header().is_complex(PhysicalAxis::X));
}
