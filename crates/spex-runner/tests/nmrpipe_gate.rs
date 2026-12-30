//! P1-04 verification gate against a local 64-bit NMRPipe.
//!
//! Runs only with `SPEX_NMRPIPE=1`. `NMRBASE` defaults to
//! `/softwares/nmrpipe`; the bin type is `linux239_64`.
//!
//! 1. Golden `nmrproc.com` runs through the staged/atomic runner.
//! 2. `PS -p0/-p1` is patched in place and the script reruns.
//! 3. A reader thread keeps reading its handle of the old output during the
//!    rerun's rename; it must never fault (SIGBUS would kill this test
//!    process) and must keep seeing the old bytes.
//! 4. A single-vector 1D trial chain built from the script runs.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::Duration;

use spex_core::storage::Spectrum;
use spex_runner::env::{DEFAULT_BINTYPE, require_64bit};
use spex_runner::{ComRunner, ComScript, RunnerError, Toolchain, TrialChain};

fn enabled() -> bool {
    std::env::var("SPEX_NMRPIPE").as_deref() == Ok("1")
}

fn nmrbase() -> PathBuf {
    std::env::var_os("NMRBASE")
        .map(PathBuf::from)
        .unwrap_or_else(|| "/softwares/nmrpipe".into())
}

fn golden(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures/golden")
        .join(name)
}

struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Self {
        let p = std::env::temp_dir().join(format!("spex-gate-{tag}-{}", std::process::id()));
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

#[test]
fn toolchain_rejects_32bit_tree() {
    if !enabled() {
        eprintln!("skipped: set SPEX_NMRPIPE=1");
        return;
    }
    let tc = Toolchain::discover(&nmrbase(), DEFAULT_BINTYPE).unwrap();
    assert!(tc.tool("nmrPipe").unwrap().is_absolute());
    assert!(matches!(
        tc.tool("nmrDraw"),
        Err(RunnerError::ForbiddenTool(_))
    ));
    assert!(matches!(
        tc.tool("nmrWish"),
        Err(RunnerError::ForbiddenTool(_))
    ));
    assert!(Toolchain::discover(&nmrbase(), "linux9").is_err());
    let legacy = nmrbase().join("nmrbin.linux9/nmrPipe");
    if legacy.exists() {
        assert!(matches!(
            require_64bit(&legacy),
            Err(RunnerError::Not64Bit { .. })
        ));
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn golden_nmrproc_patch_rerun_and_hot_swap() {
    if !enabled() {
        eprintln!("skipped: set SPEX_NMRPIPE=1");
        return;
    }
    let dir = TempDir::new("proc");
    std::fs::copy(
        golden("2d_hypercomplex.fid"),
        dir.0.join("2d_hypercomplex.fid"),
    )
    .unwrap();
    let original = std::fs::read_to_string(golden("nmrproc.com")).unwrap();
    std::fs::write(dir.0.join("nmrproc.com"), &original).unwrap();

    let runner = runner();
    let mut events_rx = runner.subscribe_events();

    // 1. Golden script, staged + atomic.
    let events = runner
        .run_script_file(&dir.0.join("nmrproc.com"))
        .await
        .expect("golden nmrproc.com");
    let out = dir.0.join("2d_processed.ft2");
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].path, out);
    assert_eq!(events[0].byte_len, std::fs::metadata(&out).unwrap().len());
    assert_eq!(events_rx.try_recv().unwrap(), events[0]);
    let leftovers: Vec<String> = std::fs::read_dir(&dir.0)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|n| n.starts_with('.'))
        .collect();
    assert!(
        leftovers.is_empty(),
        "staging/temp files left: {leftovers:?}"
    );

    let first = Arc::new(Spectrum::open(&out).unwrap());
    let first_plane = first.read_plane_2d().unwrap();
    assert!(first_plane.data.iter().any(|v| *v != 0.0));

    // 2. Patch PS in both dimensions, preserving all other bytes.
    let mut script = ComScript::parse(&original);
    let ps = script.ps_stages();
    assert_eq!(ps.iter().map(|p| p.dim).collect::<Vec<_>>(), vec![0, 1]);
    script.set_ps(0, 90.0, -45.0).unwrap();
    script.set_ps(1, 30.0, 0.0).unwrap();
    let expected = original
        .replacen("-fn PS -p0 0.0 -p1 0.0", "-fn PS -p0 90.0 -p1 -45.0", 1)
        .replacen("-fn PS -p0 0.0 -p1 0.0", "-fn PS -p0 30.0 -p1 0.0", 1);
    assert_eq!(script.text(), expected);
    std::fs::write(dir.0.join("nmrproc.com"), script.text()).unwrap();

    // 3. Hot reader over the old mapping while the rerun swaps the file.
    let stop = Arc::new(AtomicBool::new(false));
    let reads = Arc::new(AtomicUsize::new(0));
    let reader = {
        let (old, stop, reads) = (first.clone(), stop.clone(), reads.clone());
        let expect = first_plane.data.clone();
        std::thread::spawn(move || {
            while !stop.load(Ordering::Relaxed) {
                let plane = old.read_plane_2d().expect("old mapping stays readable");
                assert_eq!(plane.data, expect, "old mapping changed under the reader");
                reads.fetch_add(1, Ordering::Relaxed);
            }
        })
    };
    let reads_before = reads.load(Ordering::Relaxed);
    let job = runner.start_script(&script, &dir.0).unwrap();
    let staged = job.staged()[0].staging.clone();
    assert_eq!(staged.parent(), out.parent(), "staging is a sibling");
    let events = job.finish().await.expect("patched rerun");
    let reads_during = reads.load(Ordering::Relaxed) - reads_before;
    // Keep reading a little after the swap as well.
    tokio::time::sleep(Duration::from_millis(100)).await;
    stop.store(true, Ordering::Relaxed);
    reader.join().expect("reader thread must not fault");
    eprintln!(
        "old-mapping reads: {reads_during} during the rerun, {} in total",
        reads.load(Ordering::Relaxed)
    );
    assert!(reads_during > 0, "reader must overlap the rerun and swap");
    assert_eq!(events[0].path, out);
    assert!(!staged.exists());

    let second = Spectrum::open(&out).unwrap();
    let second_plane = second.read_plane_2d().unwrap();
    assert_eq!(second_plane.width, first_plane.width);
    assert_ne!(
        second_plane.data, first_plane.data,
        "PS patch had no effect"
    );
    // The old handle still sees the original output.
    assert_eq!(first.read_plane_2d().unwrap().data, first_plane.data);
}

/// Writes a single-vector 1D file from the first row of the golden 2D FID.
fn first_row_as_1d(src: &Path, dst: &Path) {
    let bytes = std::fs::read(src).unwrap();
    let mut hdr = bytes[..2048].to_vec();
    let f = |v: f32| v.to_le_bytes();
    hdr[9 * 4..10 * 4].copy_from_slice(&f(1.0)); // FDDIMCOUNT
    hdr[219 * 4..220 * 4].copy_from_slice(&f(1.0)); // FDSPECNUM
    let x = f32::from_le_bytes(bytes[99 * 4..100 * 4].try_into().unwrap()) as usize;
    let row = &bytes[2048..2048 + 2 * x * 4]; // complex X: reals then imags
    let mut out = hdr;
    out.extend_from_slice(row);
    std::fs::write(dst, out).unwrap();
}

#[tokio::test]
async fn trial_chain_1d_runs() {
    if !enabled() {
        eprintln!("skipped: set SPEX_NMRPIPE=1");
        return;
    }
    let dir = TempDir::new("trial");
    first_row_as_1d(&golden("2d_hypercomplex.fid"), &dir.0.join("vec.fid"));
    let script = ComScript::parse(&std::fs::read_to_string(golden("nmrproc.com")).unwrap());
    let mut chain = TrialChain::from_script(&script, 0);
    let names: Vec<_> = chain.steps.iter().map(|s| s.fn_name.clone()).collect();
    assert_eq!(names, ["SP", "ZF", "FT", "PS"]);

    let runner = runner();
    let mut results = Vec::new();
    for p0 in [0.0, 90.0] {
        chain.set_ps(p0, 0.0);
        let text = chain.render("vec.fid", "vec.ft1");
        let events = runner
            .run_script(&ComScript::parse(&text), &dir.0)
            .await
            .expect("trial chain");
        assert_eq!(events[0].path, dir.0.join("vec.ft1"));
        let bytes = std::fs::read(dir.0.join("vec.ft1")).unwrap();
        let dims = f32::from_le_bytes(bytes[36..40].try_into().unwrap());
        assert_eq!(dims, 1.0);
        results.push(bytes[2048..].to_vec());
    }
    assert_ne!(results[0], results[1], "p0 changed the phased vector");
}

#[tokio::test]
async fn failing_script_discards_staging_and_keeps_target() {
    if !enabled() {
        eprintln!("skipped: set SPEX_NMRPIPE=1");
        return;
    }
    let dir = TempDir::new("fail");
    std::fs::write(dir.0.join("keep.ft2"), b"previous").unwrap();
    let script = ComScript::parse("nmrPipe -in missing.fid | nmrPipe -fn FT -out keep.ft2 -ov\n");
    let err = runner().run_script(&script, &dir.0).await.unwrap_err();
    assert!(matches!(err, RunnerError::ProcessFailed { .. }), "{err}");
    assert_eq!(std::fs::read(dir.0.join("keep.ft2")).unwrap(), b"previous");
    let names: Vec<_> = std::fs::read_dir(&dir.0).unwrap().collect();
    assert_eq!(names.len(), 1, "staging and temp script removed");
}

/// `nmrPipe` and `pipe2xyz` never end when the converter before them stops
/// early, and `delta2pipe` not on data of others.
#[tokio::test]
async fn conversions_of_unreadable_data_end() {
    if !enabled() {
        eprintln!("skipped: set SPEX_NMRPIPE=1");
        return;
    }
    let dir = TempDir::new("unreadable");
    let ser = std::fs::read(golden("bruker_2d/ser")).unwrap();
    std::fs::write(dir.0.join("ser"), &ser).unwrap();
    std::fs::write(dir.0.join("half"), &ser[..ser.len() / 2]).unwrap();
    std::fs::write(dir.0.join("empty"), b"").unwrap();
    let axes = "-xN 512 -xT 256 -xMODE Complex -xSW 8000 -xOBS 600 -xCAR 4.7 -xLAB HN \\\n\
                -yN 16 -yT 8 -yMODE Complex -ySW 2000 -yOBS 60 -yCAR 118 -yLAB N15 \\\n\
                -ndim 2 -aq2D States";
    let run = async |program: &str, input: &str, tail: &str| {
        let text = format!("#!/bin/csh\n{program} -in ./{input} -noaswap {axes} {tail}\n");
        let (runner, script) = (runner(), ComScript::parse(&text));
        tokio::time::timeout(Duration::from_secs(20), runner.run_script(&script, &dir.0))
            .await
            .unwrap_or_else(|_| panic!("{program} on {input}: the job did not end"))
    };
    let scaled = "| nmrPipe -fn MULT -c 2.0 -out test.fid -ov";
    let planes = "| pipe2xyz -x -out fid/test%03d.fid -ov";
    for (program, input, tail) in [
        ("bruk2pipe", "half", scaled),
        ("bruk2pipe", "empty", planes),
        ("bruk2pipe", "missing", scaled),
        ("var2pipe", "empty", scaled),
        ("bin2pipe", "empty", scaled),
    ] {
        let why = run(program, input, tail).await.unwrap_err().to_string();
        let wanted = format!("{program} could not read ./{input} ");
        assert!(why.contains(&wanted), "{why}");
    }
    let why = run("delta2pipe", "ser", "-out test.fid -ov").await;
    let why = why.unwrap_err().to_string();
    assert!(why.contains("not a JEOL Delta file"), "{why}");
    let names = std::fs::read_dir(&dir.0).unwrap().count();
    assert_eq!(names, 3, "nothing is left beside the data");
    run("bruk2pipe", "ser", scaled).await.unwrap();
    assert!(dir.0.join("test.fid").is_file());
}

#[tokio::test]
async fn forbidden_scripts_are_refused() {
    let script = ComScript::parse("nmrDraw -in x.ft2\nnmrPipe -in x -out y\n");
    let base = nmrbase();
    let Ok(tc) = Toolchain::discover(&base, DEFAULT_BINTYPE) else {
        eprintln!("skipped: no NMRPipe at {}", base.display());
        return;
    };
    let err = ComRunner::new(tc)
        .run_script(&script, &std::env::temp_dir())
        .await
        .unwrap_err();
    assert!(matches!(err, RunnerError::ForbiddenTool(ref n) if n == "nmrDraw"));
}

/// A power cut takes spex and the job's guard at once; the next job in the
/// folder removes what the cut-off one made, and nothing else.
#[tokio::test]
async fn the_next_job_clears_what_a_cut_off_one_left() {
    if !enabled() {
        eprintln!("skipped: needs NMRPipe (SPEX_NMRPIPE=1)");
        return;
    }
    let dir = TempDir::new("cut-off");
    let kept = TempDir::new("cut-off-copy");
    std::fs::copy(golden("2d_hypercomplex.fid"), dir.0.join("test.fid")).unwrap();
    std::fs::write(dir.0.join(".notes"), "mine").unwrap();
    let pipe = "nmrPipe -in test.fid -fn MULT -c 2 -ov -out";
    let names = || {
        let mut v: Vec<String> = std::fs::read_dir(&dir.0)
            .unwrap()
            .map(|e| e.unwrap().file_name().into_string().unwrap())
            .collect();
        v.sort();
        v
    };
    let runner = runner();
    let slow = ComScript::parse(&format!(
        "#!/bin/csh\n{pipe} a.fid\n{pipe} ft/a%03d.fid\ntouch ready\nsleep 60\n"
    ));
    let job = runner.start_script(&slow, &dir.0).unwrap();
    for _ in 0..200 {
        if dir.0.join("ready").exists() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    std::fs::remove_file(dir.0.join("ready")).expect("the script never got to its end");
    let running = names();

    // The folder as a cut would leave it, put back after an orderly end.
    let copy = |from: &Path, to: &Path| {
        let ok = std::process::Command::new("cp")
            .arg("-a")
            .arg(from.join("."))
            .arg(to)
            .status()
            .unwrap();
        assert!(ok.success());
    };
    copy(&dir.0, &kept.0);
    job.cancel();
    assert!(matches!(job.finish().await, Err(RunnerError::Cancelled)));
    assert_eq!(names(), [".notes", "test.fid"]);
    copy(&kept.0, &dir.0);
    assert_eq!(names(), running);
    assert!(running.len() >= 5, "{running:?}");

    let quick = ComScript::parse(&format!("#!/bin/csh\n{pipe} b.fid\n"));
    runner.run_script(&quick, &dir.0).await.unwrap();
    assert_eq!(names(), [".notes", "b.fid", "test.fid"]);
}

/// The real `proc.tab`: every menu, and the templates that cannot run.
#[test]
fn script_templates_of_the_installation() {
    if !enabled() {
        eprintln!("skipped: set SPEX_NMRPIPE=1");
        return;
    }
    let tc = Toolchain::discover(&nmrbase(), DEFAULT_BINTYPE).unwrap();
    let t = spex_runner::templates::read_templates(&tc).unwrap();
    let labels: Vec<&str> = t.menus.iter().map(|m| m.label.as_str()).collect();
    assert_eq!(labels.len(), 15, "{labels:?}");
    assert!(labels.contains(&"4D Input/Output"));
    for e in t.menus.iter().flat_map(|m| &m.entries) {
        println!("{}: {:?} {:?}", e.label, e.help, e.unavailable);
        assert!(!e.text.trim().is_empty(), "{}", e.label);
    }
    let refused: Vec<&str> = t
        .menus
        .iter()
        .flat_map(|m| &m.entries)
        .filter(|e| e.unavailable.is_some())
        .map(|e| e.label.as_str())
        .collect();
    assert_eq!(
        refused,
        [
            "NMRWish Header",
            "NMRWish, No Graphics",
            "3D Parallel",
            "3D LP Parallel"
        ]
    );
}

/// A script as Macro Edit's templates and Macro Header make it.
#[tokio::test]
async fn macro_header_script_runs() {
    if !enabled() {
        eprintln!("skipped: set SPEX_NMRPIPE=1");
        return;
    }
    let dir = TempDir::new("header");
    std::fs::copy(golden("2d_hypercomplex.fid"), dir.0.join("test.fid")).unwrap();
    let header =
        spex_runner::proc1d::macro_header(&Default::default(), "./test.fid", "test.ft2").unwrap();
    let text = format!(
        "{header}\nnmrPipe -in $INNAME \\\n| nmrPipe -fn PS -p0 $XP0 -p1 $XP1 \\\n\
         | nmrPipe -out $OUTNAME -ov\n"
    );
    let events = runner()
        .run_script(&ComScript::parse(&text), &dir.0)
        .await
        .expect("the script runs");
    assert_eq!(events[0].path, dir.0.join("test.ft2"));
    Spectrum::open(dir.0.join("test.ft2")).unwrap();
}

/// The data after the 512-word header.
fn points(path: &Path) -> Vec<f32> {
    let b = std::fs::read(path).unwrap();
    b[2048..]
        .as_chunks::<4>()
        .0
        .iter()
        .map(|c| f32::from_le_bytes(*c))
        .collect()
}

/// The GE and FTNMR templates (`bin2pipe`) as NMRPipe has them, on made-up
/// raw data of the size they name: every point arrives, and in its place.
/// The raw data are big-endian: on a PC `bin2pipe` swaps the bytes unless it
/// gets `-noswap`, although its help calls that the default.
#[tokio::test]
async fn bin2pipe_templates_convert_raw_data() {
    if !enabled() {
        eprintln!("skipped: set SPEX_NMRPIPE=1");
        return;
    }
    let tc = Toolchain::discover(&nmrbase(), DEFAULT_BINTYPE).unwrap();
    let templates = spex_runner::templates::read_templates(&tc).unwrap();
    let text = |label: &str| {
        let mut all = templates.menus.iter().flat_map(|m| &m.entries);
        all.find(|e| e.label == label).unwrap().text.clone()
    };
    let raw = |n: usize| (0..n).map(|i| i as f32).collect::<Vec<f32>>();
    let bytes = |v: &[f32]| v.iter().flat_map(|x| x.to_be_bytes()).collect::<Vec<u8>>();
    // GE: 2048 × 256 values, copied as they are.
    let dir = TempDir::new("ge");
    let data = raw(2048 * 256);
    std::fs::write(dir.0.join("gedata.bin"), bytes(&data)).unwrap();
    runner()
        .run_script(&ComScript::parse(&text("GE 2D Float TPPI")), &dir.0)
        .await
        .expect("the GE template");
    assert_eq!(points(&dir.0.join("test.fid")), data);
    let s = Spectrum::open(dir.0.join("test.fid")).unwrap();
    assert_eq!(s.axis(spex_core::PhysicalAxis::X).unwrap().label, "F2");

    // FTNMR: 1036 bytes first, then rows of 2048 values with 4 bytes between
    // them. X is Sequential, real points only, so -ri changes nothing.
    let dir = TempDir::new("ftnmr");
    let data = raw(2048 * 650);
    let mut file = vec![0u8; 1036];
    for row in data.chunks(2048) {
        file.extend(bytes(row));
        file.extend([0u8; 4]);
    }
    std::fs::write(dir.0.join("tttt5.dat"), file).unwrap();
    runner()
        .run_script(&ComScript::parse(&text("FTNMR Bruker AM")), &dir.0)
        .await
        .expect("the FTNMR template");
    assert!(points(&dir.0.join("test.fid")) == data, "FTNMR points");
}

/// `sethdr` changes a file in place: it must be the one this run wrote, not
/// the one an earlier run left under the name.
#[tokio::test]
async fn sethdr_changes_the_new_file_only() {
    if !enabled() {
        eprintln!("skipped: set SPEX_NMRPIPE=1");
        return;
    }
    let dir = TempDir::new("sethdr");
    std::fs::copy(golden("bruker_2d/ser"), dir.0.join("ser")).unwrap();
    let convert = "bruk2pipe -in ./ser -noaswap -xN 256 -xT 128 -xMODE Complex -xSW 8000 \\\n\
                   -xOBS 600 -xCAR 4.7 -xLAB HN -yN 32 -yT 16 -yMODE Complex -ySW 2000 \\\n\
                   -yOBS 60 -yCAR 118 -yLAB N15 -ndim 2 -aq2D Complex";
    let tau = |path: &Path| {
        let tool = nmrbase().join("nmrbin.linux239_64/getParm");
        let out = std::process::Command::new(tool)
            .arg("-in")
            .arg(path)
            .args(["-parm", "FDTAU"])
            .output()
            .unwrap();
        let text = String::from_utf8(out.stdout).unwrap();
        text.trim().parse::<f32>().unwrap()
    };
    let run = async |text: String| runner().run_script(&ComScript::parse(&text), &dir.0).await;
    let (one, two) = (dir.0.join("fid/test001.fid"), dir.0.join("fid/test002.fid"));
    // Without an older file, then over one.
    for value in [7, 8] {
        let text = format!(
            "#!/bin/csh\n{convert} \\\n-out ./fid/test001.fid -ov\n\
             sethdr ./fid/test001.fid -tau {value}\n"
        );
        run(text).await.unwrap();
        assert_eq!(tau(&one), value as f32);
    }
    // A plane of a series.
    run(format!(
        "#!/bin/csh\n{convert} \\\n| pipe2xyz -x -out ./fid/test%03d.fid -ov\n\
         sethdr fid/test001.fid -tau 9\n"
    ))
    .await
    .unwrap();
    assert_eq!(tau(&one), 9.0);
    // Not one of the script's outputs: what the script says.
    std::fs::copy(&one, &two).unwrap();
    run(format!(
        "#!/bin/csh\n{convert} \\\n-out ./fid/test001.fid -ov\n\
         sethdr ./fid/test002.fid -tau 4\n"
    ))
    .await
    .unwrap();
    assert_eq!((tau(&one), tau(&two)), (0.0, 4.0));
}
