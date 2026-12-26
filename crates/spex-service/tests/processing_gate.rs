//! P1-16 gate against a local 64-bit NMRPipe: emitted processing scripts
//! run through spex's staged runner and the results open.
//!
//! Runs only with `SPEX_NMRPIPE=1`; `NMRBASE` comes from `SPEX_NMRBASE`,
//! else `NMRBASE`, else `/softwares/nmrpipe`.

use std::path::{Path, PathBuf};

use spex_core::fdata::PhysicalAxis;
use spex_core::reader::{PlaneRequest, SpectrumReader};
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
        pseudo3d: None,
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
    run(&t.0, &spex_conv::emit_fid_com(&spec).unwrap());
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

/// The cut demo `t1` (10 delays, recorded as the inner loop of 4 records):
/// spex's `fid.com`, and NMRPipe's own with its `sortPlanes.com`, leave the
/// planes NMRPipe leaves: in order of tau, with tau and title in their
/// headers. The processing defaults take the result for a pseudo-3D.
#[test]
fn t1_cut_converts_as_nmrpipes_script_does() {
    if !enabled() {
        eprintln!("skipped: set SPEX_NMRPIPE=1");
        return;
    }
    // Title, tau and data word 100 of the planes NMRPipe 12.6's own script
    // (with `sortPlanes.com`) wrote for these files.
    const PLANES: [(&str, f32, f32); 10] = [
        ("001-20.0", 20.0, 616_001_344.0),
        ("008-20.0", 20.0, 417_415_680.0),
        ("002-60.0", 60.0, -709_580_672.0),
        ("009-60.0", 60.0, -859_664_448.0),
        ("003-100.0", 100.0, -282_747_776.0),
        ("004-200.0", 200.0, -69_807_000.0),
        ("005-600.0", 600.0, 322_368_736.0),
        ("010-600.0", 600.0, 66_347_092.0),
        ("006-800.0", 800.0, -204_985_024.0),
        ("007-1200.0", 1200.0, -4_728_953.0),
    ];
    let t = TempDir::new("t1");
    let src = repo("crates/spex-conv/tests/data/bruker_t1_pseudo3d");
    for f in ["acqus", "acqu3s", "vdlist", "pulseprogram", "ser"] {
        std::fs::copy(src.join(f), t.0.join(f)).unwrap();
    }
    let acqu2s = std::fs::read_to_string(src.join("acqu2s")).unwrap();
    std::fs::write(t.0.join("acqu2s"), acqu2s.replace("##$TD= 128", "##$TD= 4")).unwrap();
    let spec = spex_conv::spec_from_path(&t.0).unwrap();
    let ours = spex_conv::emit_fid_com(&spec).unwrap();
    let theirs = std::fs::read_to_string(src.join("fid.com"))
        .unwrap()
        .replace("-zN               128", "-zN                 4")
        .replace("-zT                64", "-zT                 2");
    let table = |s: &str| s[..s.find("| pipe2xyz").unwrap()].to_string();
    assert_eq!(table(&ours), table(&theirs));
    assert!(!ours.contains("\nsortPlanes.com") && theirs.contains("\nsortPlanes.com"));

    let word = |b: &[u8], i: usize| f32::from_le_bytes(b[4 * i..4 * i + 4].try_into().unwrap());
    for script in [ours, theirs] {
        run_nus(&t.0, &script);
        assert_eq!(std::fs::read_dir(t.0.join("fid")).unwrap().count(), 10);
        for (i, (title, tau, value)) in PLANES.into_iter().enumerate() {
            let b = std::fs::read(t.0.join(format!("fid/test{:03}.fid", i + 1))).unwrap();
            // FDTITLE (60 bytes) and FDTAU, NMRPipe's fdatap.h.
            let got = std::str::from_utf8(&b[297 * 4..297 * 4 + 60]).unwrap();
            assert_eq!(got.trim_end_matches('\0'), title);
            assert_eq!(
                (word(&b, 199), word(&b, 512 + 100)),
                (tau, value),
                "{title}"
            );
        }
        std::fs::remove_dir_all(t.0.join("fid")).unwrap();
    }
    run(&t.0, &spex_conv::emit_fid_com(&spec).unwrap());

    let req = ProcessingDefaultsRequest {
        fid: "fid/test%03d.fid".into(),
        script: None,
        pseudo3d: None,
    };
    let d = processing::defaults(&t.0.join("fid/test%03d.fid"), &req).unwrap();
    assert!(d.params.pseudo3d);
    assert!(d.notes.is_empty(), "{:?}", d.notes);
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

/// The `drb2d1` HSQC FID (not in the repository): `SPEX_HSQC_FID`, else
/// `~/spex-try/hsqc/test.fid`.
fn hsqc_fid() -> Option<PathBuf> {
    let p = std::env::var_os("SPEX_HSQC_FID")
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("HOME").map(|h| Path::new(&h).join("spex-try/hsqc/test.fid"))
        })?;
    p.is_file().then_some(p)
}

/// P1-20: an `-xP0 Auto` script for the HSQC runs as a job; the job reports
/// `basicAutoPhase.com`'s P0 as an `autoPhase` event, -98.0 as in nmrDraw
/// 12.6's own run, and the output opens with that phase in its header.
#[test]
fn hsqc_auto_phase_job_reports_p0() {
    use spex_service::jobs::ResolvedJob;
    use spex_service::{JobEvent, NmrPipeConfig, ServiceEvent, SpexService};

    if !enabled() {
        eprintln!("skipped: set SPEX_NMRPIPE=1");
        return;
    }
    let Some(fid) = hsqc_fid() else {
        eprintln!("skipped: no HSQC test.fid (set SPEX_HSQC_FID)");
        return;
    };
    let t = TempDir::new("hsqc-auto");
    std::fs::copy(&fid, t.0.join("test.fid")).unwrap();

    let req = ProcessingDefaultsRequest {
        fid: "test.fid".into(),
        script: None,
        pseudo3d: None,
    };
    let mut params = processing::defaults(&t.0.join("test.fid"), &req)
        .unwrap()
        .params;
    params.x.p0 = "Auto".into();
    let text = processing::emit(&params).unwrap().text;
    assert_eq!(
        processing::parse(&text).params.unwrap().x.p0,
        "Auto",
        "{text}"
    );
    std::fs::write(t.0.join("nmrproc.com"), &text).unwrap();

    let rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .unwrap();
    let events = rt.block_on(async {
        let service = SpexService::new(Some(NmrPipeConfig::new(nmrbase())));
        let mut rx = service.subscribe();
        let job = service
            .jobs()
            .prepare(ResolvedJob::Script(t.0.join("nmrproc.com")))
            .unwrap();
        let info = service.jobs().start(job).unwrap();
        let mut events = Vec::new();
        loop {
            let ev = tokio::time::timeout(std::time::Duration::from_secs(120), rx.recv())
                .await
                .expect("job events arrive")
                .expect("channel open");
            if let ServiceEvent::Job(u) = ev
                && u.job_id == info.id
            {
                let done = u.event.is_terminal();
                events.push(u.event);
                if done {
                    return events;
                }
            }
        }
    });
    let log: Vec<String> = events
        .iter()
        .filter_map(|e| match e {
            JobEvent::Log { line, .. } => Some(line.clone()),
            _ => None,
        })
        .collect();
    assert_eq!(
        events.last(),
        Some(&JobEvent::Finished { exit_code: 0 }),
        "{log:#?}"
    );
    let auto: Vec<f64> = events
        .iter()
        .filter_map(|e| match e {
            JobEvent::AutoPhase { p0 } => Some(*p0),
            _ => None,
        })
        .collect();
    assert_eq!(auto, vec![-98.0], "{log:#?}");

    // The output opens; PS recorded the phase in the header: NDP0 of the
    // X axis's dimension, F2 (float 109; NMRPIPE_FORMAT_SPEC.md §3).
    let ft = Spectrum::open(t.0.join("test.ft2")).unwrap();
    let h = ft.header();
    assert_eq!(h.dim_count(), 2);
    assert!(!h.is_complex(PhysicalAxis::X));
    assert_eq!(h.dim_code(PhysicalAxis::X).unwrap(), 2);
    let p0 = h.get(109);
    assert!((p0 + 98.0).abs() < 1e-3, "header P0 {p0}");

    // Nothing else is left behind: no job directory, staging, or tmp_ps files.
    let mut names: Vec<String> = std::fs::read_dir(&t.0)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    assert_eq!(
        names,
        ["nmrproc.com", "spex-jobs.log", "test.fid", "test.ft2"]
    );
}

/// Runs the script at `script` as a job of a fresh service; its events.
fn run_job(script: &Path) -> Vec<spex_service::JobEvent> {
    use spex_service::jobs::ResolvedJob;
    use spex_service::{NmrPipeConfig, ServiceEvent, SpexService};

    let rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .unwrap();
    rt.block_on(async {
        let service = SpexService::new(Some(NmrPipeConfig::new(nmrbase())));
        let mut rx = service.subscribe();
        let job = service
            .jobs()
            .prepare(ResolvedJob::Script(script.to_path_buf()))
            .unwrap();
        let info = service.jobs().start(job).unwrap();
        let mut events = Vec::new();
        loop {
            let ev = tokio::time::timeout(std::time::Duration::from_secs(120), rx.recv())
                .await
                .expect("job events arrive")
                .expect("channel open");
            if let ServiceEvent::Job(u) = ev
                && u.job_id == info.id
            {
                let done = u.event.is_terminal();
                events.push(u.event);
                if done {
                    return events;
                }
            }
        }
    })
}

fn job_log(events: &[spex_service::JobEvent]) -> Vec<String> {
    events
        .iter()
        .filter_map(|e| match e {
            spex_service::JobEvent::Log { line, .. } => Some(line.clone()),
            _ => None,
        })
        .collect()
}

/// The cut `drb2d1` HNCO converted with spex's `fid.com`: `fid/test001.fid`
/// to `fid/test004.fid` (8 Y records × 4 Z increments of 1024 points).
fn hnco_cut(t: &TempDir) {
    let src = repo("crates/spex-conv/tests/data/bruker_drb2d1_hnco");
    for f in ["acqus", "acqu2s", "acqu3s", "ser"] {
        std::fs::copy(src.join(f), t.0.join(f)).unwrap();
    }
    let mut spec = spex_conv::spec_from_path(&t.0).unwrap();
    (spec.dims[1].n, spec.dims[1].t) = (8, 4);
    (spec.dims[2].n, spec.dims[2].t) = (4, 2);
    run(&t.0, &spex_conv::emit_fid_com(&spec).unwrap());
    assert!(t.0.join("fid/test004.fid").is_file());
}

/// Names in `dir`, sorted.
fn names(dir: &Path) -> Vec<String> {
    let mut n: Vec<String> = std::fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    n.sort();
    n
}

/// Spec §5.7: one XY plane of the HNCO plane series (`basicFT2.com -xy
/// -zPlane 3 -xP0 Auto`) runs as a job: `ext_xy.com` copies
/// `fid/test003.fid` into the job's directory, `basicAutoPhase.com` phases
/// it there, and the 2D result opens. Nothing reaches nmrWish (the job
/// would fail) and no scratch file is left beside the data.
#[test]
fn hnco_cut_xy_plane_job() {
    use spex_runner::proc_script::{self as ps, FidInfo, Phase};
    use spex_service::JobEvent;

    if !enabled() {
        eprintln!("skipped: set SPEX_NMRPIPE=1");
        return;
    }
    let t = TempDir::new("hnco-xy");
    hnco_cut(&t);
    let first = Spectrum::open(t.0.join("fid/test001.fid")).unwrap();
    let info = FidInfo {
        ndim: first.header().dim_count(),
        x_label: first.header().label(PhysicalAxis::X).unwrap(),
        td: Vec::new(),
    };
    assert_eq!(info.ndim, 3);
    let mut p = ps::ProcParams::xy_plane_defaults(&info, "fid/test%03d.fid").unwrap();
    p.xy_plane.as_mut().unwrap().z = 3;
    p.x.p0 = Phase::Auto;
    let text = ps::emit(&p).unwrap();
    assert!(
        text.contains("\next_xy.com fid/test%03d.fid tmp_xy.fid 3 1\n"),
        "{text}"
    );
    assert!(
        text.contains("basicAutoPhase.com -in tmp_xy.fid -apzPlane 3 "),
        "{text}"
    );
    assert_eq!(ps::parse(&text).unwrap().xy_plane, p.xy_plane);
    std::fs::write(t.0.join("nmrproc.com"), &text).unwrap();

    let events = run_job(&t.0.join("nmrproc.com"));
    let log = job_log(&events);
    assert_eq!(
        events.last(),
        Some(&JobEvent::Finished { exit_code: 0 }),
        "{log:#?}"
    );
    assert!(
        events
            .iter()
            .any(|e| matches!(e, JobEvent::AutoPhase { .. })),
        "{log:#?}"
    );

    let ft = Spectrum::open(t.0.join("test.ft2")).unwrap();
    let h = ft.header();
    // NMRPipe's "2D plane" of a 3D series (ext_xy.com copies the plane
    // file as it is): FDDIMCOUNT 3, opened as that one plane.
    assert_eq!(h.dim_count(), 3);
    assert_eq!(h.label(PhysicalAxis::X).unwrap(), "HN");
    assert_eq!(ft.axis(PhysicalAxis::X).unwrap().size, 451);
    // Y: 4 complex points (8 records) doubled by zf=1.
    assert_eq!(ft.axis(PhysicalAxis::Y).unwrap().size, 8);
    assert!(!h.is_complex(PhysicalAxis::X) && !h.is_complex(PhysicalAxis::Y));
    let plane = ft.read_plane_le(&PlaneRequest::new(0, 1)).unwrap();
    assert_eq!((plane.width, plane.height), (451, 8));
    assert!(plane.data.iter().all(|v| v.is_finite()) && plane.data.iter().any(|v| *v != 0.0));
    // No tmp_xy.fid, job directory or staging beside the data.
    assert_eq!(
        names(&t.0),
        [
            "acqu2s",
            "acqu3s",
            "acqus",
            "fid",
            "nmrproc.com",
            "ser",
            "spex-jobs.log",
            "test.ft2"
        ]
    );
}

/// Spec §5.7: the pseudo-3D script's `copyTau.com` runs as part of the job
/// and copies each FID plane's `FDTAU` (float 199, NMRPipe's `fdatap.h`)
/// into the matching output plane, which the pipeline alone does not do.
#[test]
fn hnco_cut_pseudo3d_job_copies_tau() {
    use spex_service::JobEvent;

    if !enabled() {
        eprintln!("skipped: set SPEX_NMRPIPE=1");
        return;
    }
    const FDTAU: usize = 199;
    let t = TempDir::new("hnco-p3d");
    hnco_cut(&t);
    for i in 1..=4u8 {
        let path = t.0.join(format!("fid/test00{i}.fid"));
        let mut bytes = std::fs::read(&path).unwrap();
        let tau = 10.0f32 * f32::from(i);
        bytes[FDTAU * 4..FDTAU * 4 + 4].copy_from_slice(&tau.to_ne_bytes());
        std::fs::write(&path, bytes).unwrap();
    }

    let req = ProcessingDefaultsRequest {
        fid: "fid/test%03d.fid".into(),
        script: None,
        pseudo3d: Some(true),
    };
    let d = processing::defaults(&t.0.join("fid/test%03d.fid"), &req).unwrap();
    let text = processing::emit(&d.params).unwrap().text;
    assert!(
        text.contains("\ncopyTau.com fid/test%03d.fid ft/test%03d.ft2 -noverb -all\n"),
        "{text}"
    );
    assert!(processing::parse(&text).params.unwrap().pseudo3d);
    assert_eq!(d.script, "nmrproc.com");
    std::fs::write(t.0.join("nmrproc.com"), &text).unwrap();

    let events = run_job(&t.0.join("nmrproc.com"));
    let log = job_log(&events);
    assert_eq!(
        events.last(),
        Some(&JobEvent::Finished { exit_code: 0 }),
        "{log:#?}"
    );
    for i in 1..=4u8 {
        let ft = Spectrum::open(t.0.join(format!("ft/test00{i}.ft2"))).unwrap();
        let h = ft.header();
        assert_eq!(h.dim_count(), 3, "plane {i}");
        assert!(!h.is_complex(PhysicalAxis::X));
        let plane = ft.read_plane_le(&PlaneRequest::new(0, 1)).unwrap();
        assert_eq!((plane.width, plane.height), (451, 8), "plane {i}");
        assert_eq!(h.get(FDTAU), 10.0 * f32::from(i), "plane {i} FDTAU");
    }
    let series = Spectrum::open(t.0.join("ft/test%03d.ft2")).unwrap();
    assert_eq!(series.header().dim_count(), 3);
    assert_eq!(
        names(&t.0),
        [
            "acqu2s",
            "acqu3s",
            "acqus",
            "fid",
            "ft",
            "nmrproc.com",
            "ser",
            "spex-jobs.log"
        ]
    );
}

// ---- P1-31: -xz/-xa planes through the readROI stand-in ----

/// `$SPEX_NUS_BIN`, else `target/<profile>/spex-nus` above this test
/// binary (`cargo test --workspace` builds it; or `cargo build -p spex-conv
/// --bin spex-nus`).
fn spex_nus() -> PathBuf {
    if let Some(p) = std::env::var_os("SPEX_NUS_BIN") {
        return p.into();
    }
    let exe = std::env::current_exe().unwrap();
    exe.ancestors()
        .skip(1)
        .take(6)
        .map(|d| d.join("spex-nus"))
        .find(|p| p.is_file())
        .unwrap_or_else(|| panic!("spex-nus not built above {}", exe.display()))
}

/// Runs `text` in `dir` with the `spex-nus` stand-ins; panics on failure.
fn run_nus(dir: &Path, text: &str) {
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let r = runner().with_nus_standin(Some(spex_nus()));
    rt.block_on(r.run_script(&ComScript::parse(text), dir))
        .unwrap_or_else(|e| panic!("script failed: {e}\n{text}"));
}

/// Header and data of an NMRPipe file.
fn read_pipe(path: &Path) -> (spex_core::fdata::FdataHeader, Vec<f32>) {
    let b = std::fs::read(path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    let h = spex_core::fdata::FdataHeader::parse(&b).unwrap();
    let v = b[2048..]
        .as_chunks::<4>()
        .0
        .iter()
        .map(|c| f32::from_le_bytes(*c))
        .collect();
    (h, v)
}

/// The processed plane equals the reference processed the same way: data
/// value for value, and the header values a 2D reader uses (sizes, axis
/// order, quadrature, extraction, transposition, calibration and labels).
fn assert_same_2d(out: &Path, reference: &Path) {
    use spex_core::fdata::*;
    let (h, v) = read_pipe(out);
    let (r, w) = read_pipe(reference);
    assert_eq!(v.len(), w.len(), "data size");
    let differ = v.iter().zip(&w).filter(|(a, b)| a != b).count();
    assert_eq!(
        differ, 0,
        "{differ} values differ from the 64-bit-tool reference"
    );
    let mut fields = vec![
        ("FDSIZE", FDSIZE),
        ("FDSPECNUM", FDSPECNUM),
        ("FDDIMORDER1", FDDIMORDER1),
        ("FDDIMORDER2", FDDIMORDER2),
        ("FDQUADFLAG", FDQUADFLAG),
        ("FDTRANSPOSED", FDTRANSPOSED),
        ("FD2DPHASE", FD2DPHASE),
    ];
    for ax in [PhysicalAxis::X, PhysicalAxis::Y] {
        let idx = dim_indices(h.dim_code(ax).unwrap()).unwrap();
        fields.extend([
            ("NDQUADFLAG", idx.quad_flag),
            ("NDSW", idx.sw),
            ("NDOBS", idx.obs),
            ("NDORIG", idx.orig),
            ("NDCAR", idx.car),
            ("NDX1", idx.x1),
            ("NDX1+1 (NDXN)", idx.x1 + 1),
            ("NDFTSIZE", idx.ft_size),
            ("NDAPOD", idx.apod),
        ]);
        assert_eq!(h.label(ax).unwrap(), r.label(ax).unwrap(), "{ax:?} label");
        assert_eq!(h.is_complex(ax), r.is_complex(ax), "{ax:?} quad");
    }
    for (name, i) in fields {
        assert_eq!(h.get(i), r.get(i), "{name} (float {i})");
    }
}

/// `plane` of the plane series `input` (in `t`) as a processed 2D job, then
/// the same script on `reference` (a plane file built with 64-bit tools,
/// copied in place of the extraction): both results must agree.
fn plane_job_matches(
    t: &TempDir,
    info: &spex_runner::FidInfo,
    input: &str,
    plane: spex_runner::proc_script::XyPlane,
    reference: &str,
    auto: bool,
) {
    use spex_runner::proc_script::{self as ps, Phase};
    let mut p = ps::ProcParams::plane_defaults(info, input, plane.axes).unwrap();
    p.xy_plane = Some(plane.clone());
    if auto {
        p.x.p0 = Phase::Auto;
    }
    let text = ps::emit(&p).unwrap();
    let ext = text
        .lines()
        .find(|l| l.starts_with(plane.axes.script()))
        .unwrap_or_else(|| panic!("{text}"))
        .to_string();
    assert_eq!(ps::parse(&text).unwrap().xy_plane, Some(plane.clone()));
    run_nus(&t.0, &text);
    // The reference: the plane file, as a plain 2D file (nmrPipe reads a
    // plane of a 4D series given as one file as nothing), copied where the
    // extraction would put it. The data are not touched.
    let mut bytes = std::fs::read(t.0.join(reference)).unwrap();
    for (i, v) in [
        (spex_core::fdata::FDDIMCOUNT, 2.0f32),
        (spex_core::fdata::FDFILECOUNT, 1.0),
    ] {
        bytes[i * 4..i * 4 + 4].copy_from_slice(&v.to_le_bytes());
    }
    std::fs::write(t.0.join("ref_plane.fid"), bytes).unwrap();
    let ref_text = text
        .replace(&ext, &format!("/bin/cp ref_plane.fid {}", plane.temp))
        .replace(&format!("-out {}", p.output), "-out ref.ft2");
    run(&t.0, &ref_text);
    assert_same_2d(&t.0.join(&p.output), &t.0.join("ref.ft2"));
    for f in [p.output.as_str(), "ref.ft2", "ref_plane.fid"] {
        std::fs::remove_file(t.0.join(f)).unwrap();
    }
}

fn plane(
    axes: spex_runner::proc_script::PlaneAxes,
    y: u32,
    z: u32,
    a: u32,
) -> spex_runner::proc_script::XyPlane {
    spex_runner::proc_script::XyPlane {
        axes,
        y,
        z,
        a,
        ..spex_runner::proc_script::XyPlane::first()
    }
}

/// P1-31: `basicFT2.com -xz` on the HNCO cut. `ext_xz.com` runs NMRPipe's
/// own script with spex's `readROI`: (1) the stand-in's stream is the
/// source's floats bit for bit, laid out as the plane built with 64-bit
/// tools (`xyz2pipe -z | nmrPipe -fn TP | pipe2xyz`) says; (2) every Y
/// record's XZ plane, processed as a job (with `-xP0 Auto` once), equals
/// that reference processed the same way; nothing is left beside the data.
#[test]
fn hnco_cut_xz_planes_match_64bit_tools() {
    use spex_runner::proc_script::{FidInfo, PlaneAxes};

    if !enabled() {
        eprintln!("skipped: set SPEX_NMRPIPE=1");
        return;
    }
    let t = TempDir::new("hnco-xz");
    hnco_cut(&t);
    run(
        &t.0,
        "xyz2pipe -in fid/test%03d.fid -z | nmrPipe -fn TP | pipe2xyz -out ref/xz%03d.fid -ov\n",
    );

    // (1) The stream for ext_xz.com's yLoc 2 (Y records 3 and 4: the real
    // and imaginary parts of X at Y record 2).
    let args: Vec<String> = "-in fid/test%03d.fid -ndim 3 -complex -silent -x X_AXIS 0% 100% \
                             -y Z_AXIS 0% 100% -z Y_AXIS 3 4 -out stdout"
        .split_whitespace()
        .map(String::from)
        .collect();
    let req = spex_conv::nus::roi::RoiRead::parse(&args).unwrap();
    let mut stream = Vec::new();
    spex_conv::nus::roi::read_region(&req, &t.0, &mut stream).unwrap();
    let plane_bytes = std::fs::read(t.0.join("ref/xz002.fid")).unwrap();
    let (rows, n) = (4, 512);
    let s = &stream[2048..];
    assert_eq!(s.len(), rows * 2 * n * 4);
    for r in 0..rows {
        let row = &plane_bytes[2048 + r * 2 * n * 4..][..2 * n * 4];
        assert_eq!(
            &s[r * n * 4..][..n * 4],
            &row[..n * 4],
            "real part, Z row {r}"
        );
        assert_eq!(
            &s[(rows + r) * n * 4..][..n * 4],
            &row[n * 4..],
            "imaginary part, Z row {r}"
        );
    }

    // (2) Processed planes.
    let first = Spectrum::open(t.0.join("fid/test001.fid")).unwrap();
    let info = FidInfo {
        ndim: 3,
        x_label: first.header().label(PhysicalAxis::X).unwrap(),
        td: Vec::new(),
    };
    for y in 1..=8 {
        plane_job_matches(
            &t,
            &info,
            "fid/test%03d.fid",
            plane(PlaneAxes::Xz, y, 1, 1),
            &format!("ref/xz{y:03}.fid"),
            y == 2,
        );
    }
    assert_eq!(
        names(&t.0),
        ["acqu2s", "acqu3s", "acqus", "fid", "ref", "ser"]
    );
}

/// P1-31: a small 4D plane series (the HNCO cut's records read as 4 Y × 4 Z
/// × 2 A by `bruk2pipe -ndim 4`): `basicFT2.com -xa` and `-xz` planes,
/// processed as jobs through `ext_xa.com`/`ext_xz.com` and the stand-in,
/// equal the planes built with `xyz2pipe -a`/`-z | nmrPipe -fn TP |
/// pipe2xyz`, processed the same way.
#[test]
fn h4d_xa_and_xz_planes_match_64bit_tools() {
    use spex_runner::proc_script::{FidInfo, PlaneAxes};

    if !enabled() {
        eprintln!("skipped: set SPEX_NMRPIPE=1");
        return;
    }
    let t = TempDir::new("h4d-xa");
    let src = repo("crates/spex-conv/tests/data/bruker_drb2d1_hnco");
    std::fs::copy(src.join("ser"), t.0.join("ser")).unwrap();
    run(
        &t.0,
        "bruk2pipe -in ./ser -bad 0.0 -ext -aswap -AMX -decim 2666.66666666667 -dspfvs 20 \
         -grpdly 67.9861755371094 -xN 1024 -yN 4 -zN 4 -aN 2 -xT 512 -yT 2 -zT 2 -aT 1 \
         -xMODE DQD -yMODE Complex -zMODE Complex -aMODE Complex -xSW 7500 -ySW 1672.777 \
         -zSW 1660.507 -aSW 1500 -xOBS 600.237 -yOBS 60.828 -zOBS 150.955 -aOBS 150.955 \
         -xCAR 4.74 -yCAR 116.541 -zCAR 176.167 -aCAR 56 -xLAB HN -yLAB 15N -zLAB 13C \
         -aLAB CA -ndim 4 -aq2D Complex | pipe2xyz -x -out fid/test%03d%03d.fid -ov\n\
         xyz2pipe -in fid/test%03d%03d.fid -a | nmrPipe -fn TP | pipe2xyz -out refa/xa%03d%03d.fid -ov\n\
         xyz2pipe -in fid/test%03d%03d.fid -z | nmrPipe -fn TP | pipe2xyz -out refz/xz%03d%03d.fid -ov\n",
    );
    let info = FidInfo {
        ndim: 4,
        x_label: "HN".into(),
        td: Vec::new(),
    };
    let input = "fid/test%03d%03d.fid";
    // The references' files: xa<Z><Y> (axis order X A Y Z), xz<A><Y>. (Two
    // folders: the runner replaces a template output's whole folder.)
    for (y, z) in [(1, 1), (2, 3), (4, 4)] {
        plane_job_matches(
            &t,
            &info,
            input,
            plane(PlaneAxes::Xa, y, z, 1),
            &format!("refa/xa{z:03}{y:03}.fid"),
            (y, z) == (2, 3),
        );
    }
    for (y, a) in [(1, 1), (3, 2)] {
        plane_job_matches(
            &t,
            &info,
            input,
            plane(PlaneAxes::Xz, y, 1, a),
            &format!("refz/xz{a:03}{y:03}.fid"),
            false,
        );
    }
    assert_eq!(names(&t.0), ["fid", "refa", "refz", "ser"]);
}

/// P1-31: a 3D script whose auto-phase works on the XZ plane
/// (`basicFT3.com -apxz`): `basicAutoPhase.com` runs `basicFT2.com -xz`,
/// whose `ext_xz.com` now reads the plane through the stand-in, so the job
/// finishes and reports a P0.
#[test]
fn hnco_cut_apxz_auto_phase_job() {
    use spex_runner::proc_script::{self as ps, AutoPhaseArgs, FidInfo, Phase};

    if !enabled() {
        eprintln!("skipped: set SPEX_NMRPIPE=1");
        return;
    }
    let t = TempDir::new("hnco-apxz");
    hnco_cut(&t);
    let first = Spectrum::open(t.0.join("fid/test001.fid")).unwrap();
    let info = FidInfo {
        ndim: 3,
        x_label: first.header().label(PhysicalAxis::X).unwrap(),
        td: Vec::new(),
    };
    let mut p = ps::ProcParams::defaults(&info, "fid/test%03d.fid").unwrap();
    p.x.p0 = Phase::Auto;
    p.autophase = Some(AutoPhaseArgs {
        xz: true,
        ..Default::default()
    });
    let text = ps::emit(&p).unwrap();
    assert!(text.contains(" -apxz"), "{text}");
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let r = runner().with_nus_standin(Some(spex_nus()));
    let mut logs = r.subscribe_logs();
    rt.block_on(r.run_script(&ComScript::parse(&text), &t.0))
        .unwrap_or_else(|e| panic!("script failed: {e}\n{text}"));
    let mut p0 = None;
    while let Ok(l) = logs.try_recv() {
        if let spex_runner::LogLine::Stdout(line) = l {
            p0 = p0.or(ps::autophase_result(&line));
        }
    }
    assert!(p0.is_some(), "no Auto-Phase xP0 line");
    let ft = Spectrum::open(t.0.join(&p.output)).unwrap();
    assert_eq!(ft.header().dim_count(), 3);
}
