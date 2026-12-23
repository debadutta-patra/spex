//! NUS reconstruction scripts in the runner (`P1-28`,
//! `docs/specs/P1_NUS.md`).
//!
//! The first tests use a fake `$NMRBASE` whose `ist3D.com` reports what the
//! runner gave it (nothing runs NMRPipe; they need a C shell). The
//! `SPEX_NMRPIPE=1` tests run NMRPipe's own `ist3D.com`, `smile3D.com` and
//! `ist2D.com` (`SPEX_NMRBASE`, default `/softwares/nmrpipe`) with spex's
//! stand-ins on the demo HNCA cut made by `tests/data/nus/make_recon_cut.py`
//! (`$SPEX_NUS_REF/ist-ref`, default `~/spex-try/nus-ref/ist-ref`), and
//! compare with the references made there by hand (`README.md`): IST under
//! `nmrWish` as NMRPipe ships it (the one approved run), SMILE with only
//! `prettyPrintCmnd.tcl`'s comment stood in.

// Jobs run on Unix only.
#![cfg(unix)]

use std::path::{Path, PathBuf};

use spex_runner::env::DEFAULT_BINTYPE;
use spex_runner::{ComRunner, ComScript, LogLine, RunnerError, Toolchain};

struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Self {
        let p = std::env::temp_dir().join(format!("spex-recon-{tag}-{}", std::process::id()));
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

fn have_csh() -> bool {
    ["/bin/csh", "/usr/bin/csh", "/bin/tcsh", "/usr/bin/tcsh"]
        .iter()
        .any(|p| Path::new(p).is_file())
}

fn exe(path: &Path, text: &str) {
    use std::os::unix::fs::PermissionsExt;
    std::fs::write(path, text).unwrap();
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
}

/// A fake NMRPipe tree with `ist3D.com` = `body`, and a fake `spex-nus`
/// that prints the name it was run as (or fails when run as `readROI`
/// with `-fail`, as the real one does for what it does not implement).
fn fake(root: &Path, body: &str) -> (PathBuf, PathBuf) {
    let base = root.join("nmrpipe");
    let bin = base.join(format!("nmrbin.{DEFAULT_BINTYPE}"));
    let com = base.join("com");
    std::fs::create_dir_all(&bin).unwrap();
    std::fs::create_dir_all(&com).unwrap();
    std::fs::write(com.join(format!("nmrInit.{DEFAULT_BINTYPE}.com")), "#\n").unwrap();
    let mut elf = vec![0x7F, b'E', b'L', b'F', 2];
    elf.resize(64, 0);
    for t in ["nmrPipe", "phaseNMR"] {
        std::fs::write(bin.join(t), &elf).unwrap();
    }
    exe(&com.join("ist3D.com"), &format!("#!/bin/csh -f\n{body}\n"));
    exe(&com.join("hmsIST3D.com"), "#!/bin/csh -f\nexit 0\n");
    let nus = root.join("spex-nus");
    exe(
        &nus,
        "#!/bin/sh\n\
         if [ \"$1\" = \"-fail\" ]; then echo \"$(basename \"$0\"): refused\" >> \"$SPEX_FAIL_LOG\"; exit 1; fi\n\
         basename \"$0\"\n",
    );
    (base, nus)
}

async fn run(
    tag: &str,
    body: &str,
    script: &str,
    with_nus: bool,
) -> (TempDir, Result<(), RunnerError>) {
    let tmp = TempDir::new(tag);
    let (base, nus) = fake(&tmp.0, body);
    let data = tmp.0.join("data");
    std::fs::create_dir_all(data.join("fid")).unwrap();
    std::fs::create_dir_all(data.join("mask")).unwrap();
    std::fs::write(data.join("fid/test001.fid"), "").unwrap();
    std::fs::write(data.join("mask/test001.fid"), "").unwrap();
    let runner = ComRunner::new(Toolchain::discover(&base, DEFAULT_BINTYPE).unwrap())
        .with_nus_standin(with_nus.then_some(nus));
    let result = runner
        .run_script(&ComScript::parse(script), &data)
        .await
        .map(|_| ());
    (tmp, result)
}

fn entries(dir: &Path) -> Vec<String> {
    let mut v: Vec<String> = std::fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    v.sort();
    v
}

/// Writes what the fake `ist3D.com` saw into its `-out` template's first
/// plane: its cwd, its arguments, and what the stand-ins print.
const REPORT: &str = r#"set out = ()
set i = 1
while ($i < $#argv)
   @ j = $i + 1
   if ("$argv[$i]" == "-out" && $#out == 0) set out = ($argv[$j])
   @ i++
end
set dir = $out:h
mkdir -p $dir
touch ist_ft1.ft1
mkdir istmult
echo "cwd `pwd`" > $dir/test001.ft3
echo "args $argv" >> $dir/test001.ft3
echo "standins `addPipe.tcl` `readROI` `nusExpand.tcl`" >> $dir/test001.ft3
"#;

#[tokio::test]
async fn recon_scripts_run_in_the_job_work_folder() {
    if !have_csh() {
        eprintln!("skipped: no C shell");
        return;
    }
    let (tmp, result) = run(
        "work",
        REPORT,
        "#!/bin/csh\nist3D.com -in fid/test%03d.fid -out ist/test%03d.ft3 -nusZF\n",
        true,
    )
    .await;
    result.unwrap();
    let data = tmp.0.join("data");
    let report = std::fs::read_to_string(data.join("ist/test001.ft3")).unwrap();
    let lines: Vec<&str> = report.lines().collect();
    // In <data>/.spex-job-*/work, not beside the data.
    let cwd = lines[0].strip_prefix("cwd ").unwrap();
    assert!(cwd.ends_with("/work"), "{cwd}");
    assert!(cwd.contains("/.spex-job-"), "{cwd}");
    let data_abs = std::path::absolute(&data).unwrap();
    let args = lines[1].strip_prefix("args ").unwrap();
    // -noprogress first, then the mask it would find by default, then the
    // caller's arguments with absolute paths (-out staged).
    let expect_head = format!(
        "-noprogress -mask {}/mask/test%03d.fid -in {}/fid/test%03d.fid -out {}/.ist.spex-stage-",
        data_abs.display(),
        data_abs.display(),
        data_abs.display()
    );
    assert!(args.starts_with(&expect_head), "{args}");
    assert!(args.ends_with("/test%03d.ft3 -nusZF"), "{args}");
    assert_eq!(lines[2], "standins addPipe.tcl readROI nusExpand.tcl");
    // The temporary files went with the job dir; the output was committed.
    assert_eq!(entries(&data), ["fid", "ist", "mask"]);
    assert_eq!(entries(&data.join("ist")), ["test001.ft3"]);
}

#[tokio::test]
async fn a_failing_standin_or_nmrwish_fails_the_job() {
    if !have_csh() {
        eprintln!("skipped: no C shell");
        return;
    }
    for (tag, body, want_forbidden) in [
        ("fail", "readROI -fail\nmkdir -p $argv[$#argv]:h\n", false),
        ("wish", "nmrWish -notk x.tcl\n", true),
        ("prog", "nmrProgress.tcl &\n", true),
    ] {
        let (tmp, result) = run(
            tag,
            &format!("{body}mkdir -p out\n"),
            "#!/bin/csh\nist3D.com -in fid/test%03d.fid -out ist/test%03d.ft3\n",
            true,
        )
        .await;
        match result {
            Err(RunnerError::ForbiddenTool(_)) if want_forbidden => {}
            Err(RunnerError::Script(m)) if !want_forbidden => {
                assert!(m.contains("readROI: refused"), "{m}")
            }
            other => panic!("{tag}: {other:?}"),
        }
        assert_eq!(entries(&tmp.0.join("data")), ["fid", "mask"], "{tag}");
    }
}

#[tokio::test]
async fn recon_scripts_are_refused_without_their_programs_or_standins() {
    if !have_csh() {
        eprintln!("skipped: no C shell");
        return;
    }
    let script = "#!/bin/csh\nist3D.com -in fid/test%03d.fid -out ist/test%03d.ft3\n";
    let (_t, r) = run("nonus", REPORT, script, false).await;
    assert!(
        matches!(r, Err(RunnerError::Toolchain(ref m)) if m.contains("spex-nus")),
        "{r:?}"
    );
    // hmsIST is not installed.
    let (_t, r) = run(
        "hms",
        REPORT,
        "#!/bin/csh\nhmsIST3D.com -in fid/test%03d.fid -out hms/test%03d.ft3\n",
        true,
    )
    .await;
    assert!(
        matches!(r, Err(RunnerError::Toolchain(ref m)) if m.contains("hmsIST")),
        "{r:?}"
    );
    // Outputs other than -out are not staged.
    let (_t, r) = run(
        "ft1",
        REPORT,
        "#!/bin/csh\nist3D.com -in fid/test%03d.fid -out ist/test%03d.ft3 -ft1 x.ft1\n",
        true,
    )
    .await;
    assert!(matches!(r, Err(RunnerError::Script(_))), "{r:?}");
}

// ---------------------------------------------------------------------------
// With NMRPipe.

fn nmrpipe() -> Option<Toolchain> {
    if std::env::var("SPEX_NMRPIPE").ok().as_deref() != Some("1") {
        return None;
    }
    let base = std::env::var("SPEX_NMRBASE").unwrap_or_else(|_| "/softwares/nmrpipe".into());
    Some(Toolchain::discover(Path::new(&base), DEFAULT_BINTYPE).expect("NMRPipe toolchain"))
}

fn ist_ref() -> Option<PathBuf> {
    let base = std::env::var_os("SPEX_NUS_REF")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join("spex-try/nus-ref")))?;
    let p = base.join("ist-ref");
    p.join("hnca_cut/nuslist").is_file().then_some(p)
}

/// `$SPEX_NUS_BIN`, else `target/<profile>/spex-nus` above this test
/// binary (`cargo test --workspace` builds it with spex-conv's tests).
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

fn copy_dir(src: &Path, dst: &Path) {
    std::fs::create_dir_all(dst).unwrap();
    for e in std::fs::read_dir(src).unwrap() {
        let e = e.unwrap();
        let to = dst.join(e.file_name());
        if e.file_type().unwrap().is_dir() {
            copy_dir(&e.path(), &to);
        } else {
            std::fs::copy(e.path(), &to).unwrap();
        }
    }
}

/// Runs `script` on a copy of `input` with NMRPipe and the stand-ins;
/// returns the data dir and the job's log lines.
async fn run_real(tc: Toolchain, tag: &str, input: &Path, script: &str) -> (TempDir, Vec<String>) {
    let tmp = TempDir::new(tag);
    let data = tmp.0.join("data");
    copy_dir(input, &data);
    let runner = ComRunner::new(tc).with_nus_standin(Some(spex_nus()));
    let mut logs = runner.subscribe_logs();
    let result = runner.run_script(&ComScript::parse(script), &data).await;
    let mut lines = Vec::new();
    while let Ok(l) = logs.try_recv() {
        lines.push(match l {
            LogLine::Stdout(s) | LogLine::Stderr(s) => s,
        });
    }
    if let Err(e) = result {
        panic!("{tag}: {e}\n{}", lines.join("\n"));
    }
    (tmp, lines)
}

fn assert_same_dir(got: &Path, want: &Path) {
    let names = entries(want);
    assert!(!names.is_empty());
    assert_eq!(entries(got), names, "{}", got.display());
    for n in &names {
        let (a, b) = (
            std::fs::read(got.join(n)).unwrap(),
            std::fs::read(want.join(n)).unwrap(),
        );
        assert!(a == b, "{n} differs from {}", want.display());
    }
}

#[tokio::test]
async fn ist3d_matches_nmrpipe_under_nmrwish() {
    let (Some(tc), Some(r)) = (nmrpipe(), ist_ref()) else {
        eprintln!("skipped: needs SPEX_NMRPIPE=1 and the ist-ref cut");
        return;
    };
    let (tmp, log) = run_real(
        tc,
        "ist3d",
        &r.join("hnca_cut"),
        "#!/bin/csh\n\
         ist3D.com -in fid/test%03d.fid -mask mask/test%03d.fid \\\n\
         \x20         -out ist/test%03d.ft3 -xEXTX1 3% -xEXTXN 47% -nusZF \\\n\
         \x20         -istIter 10\n",
    )
    .await;
    let data = tmp.0.join("data");
    // The hand run's istMaxRes estimate (readROI under nmrWish) and its
    // ten iterations.
    assert!(
        log.iter()
            .any(|l| l.contains("istMaxRes Auto Estimate: 1.0545")),
        "{}",
        log.join("\n")
    );
    assert!(log.iter().any(|l| l.contains("10. Threshold:  74.079%")));
    assert_same_dir(&data.join("ist"), &r.join("ist3d/ist"));
    // Nothing but the output was left beside the data.
    assert_eq!(entries(&data), ["fid", "ist", "mask", "nuslist"]);
}

#[tokio::test]
async fn smile3d_matches_nmrpipe() {
    let (Some(tc), Some(r)) = (nmrpipe(), ist_ref()) else {
        eprintln!("skipped: needs SPEX_NMRPIPE=1 and the ist-ref cut");
        return;
    };
    let (tmp, _log) = run_real(
        tc,
        "smile3d",
        &r.join("hnca_cut"),
        "#!/bin/csh\n\
         smile3D.com -in fid/test%03d.fid -sample nuslist -out smile/test%03d.ft3 \\\n\
         \x20           -xEXTX1 3% -xEXTXN 47% -nusZF\n",
    )
    .await;
    let data = tmp.0.join("data");
    assert_same_dir(&data.join("smile"), &r.join("smile3d/smile"));
    // SMILE's nmr.com, smile.log, tmp/, ft1/ and ft2/ stayed in the job dir.
    assert_eq!(entries(&data), ["fid", "mask", "nuslist", "smile"]);
}

#[tokio::test]
async fn ist2d_rist_and_extrapolation_off_finish_and_open() {
    let (Some(tc), Some(r)) = (nmrpipe(), ist_ref()) else {
        eprintln!("skipped: needs SPEX_NMRPIPE=1 and the ist-ref cut");
        return;
    };
    let hsqc = r.join("ist-ref-missing");
    let input = if r.join("hsqc_cut/nus.fid").is_file() {
        r.join("hsqc_cut")
    } else {
        eprintln!("skipped: no hsqc_cut/nus.fid ({})", hsqc.display());
        return;
    };
    let (tmp, log) = run_real(
        tc,
        "ist2d",
        &input,
        "#!/bin/csh\n\
         ist2D.com -in nus.fid -mask mask.fid -out ist.ft2 -nusZF -istIter 5\n\
         ist2D.com -in nus.fid -mask mask.fid -out rist.ft2 -retain -nusZF -istIter 5\n\
         ist2D.com -in nus.fid -mask mask.fid -out ist_nonuszf.ft2 -nonusZF -yNUSZF zf=0 \
         -istIter 5\n",
    )
    .await;
    let data = tmp.0.join("data");
    assert_eq!(
        entries(&data),
        [
            "ist.ft2",
            "ist_nonuszf.ft2",
            "mask.fid",
            "nus.fid",
            "nuslist",
            "rist.ft2",
            "test.fid"
        ]
    );
    let progress = log.iter().filter(|l| l.contains(". Threshold:")).count();
    assert_eq!(progress, 15, "{}", log.join("\n"));
    for name in ["ist.ft2", "rist.ft2", "ist_nonuszf.ft2"] {
        let bytes = std::fs::read(data.join(name)).unwrap();
        let h = spex_core::fdata::FdataHeader::parse(&bytes).unwrap();
        assert_eq!(h.dim_count(), 2, "{name}");
        assert!(bytes.len() > 2048, "{name}");
    }
}

/// NUS-style extrapolation of uniform data (`basicFT2.com -nusZF -ist`'s
/// form, written by `proc_script::emit`): the plain FT, the `specStat.com`
/// threshold estimate from it, and `ist2D.com -us … -istName`, which the
/// runner stages like `-out`.
#[tokio::test]
async fn ist_extrapolation_script_runs() {
    let (Some(tc), Some(r)) = (nmrpipe(), ist_ref()) else {
        eprintln!("skipped: needs SPEX_NMRPIPE=1 and the ist-ref cut");
        return;
    };
    let input = r.join("hsqc_cut");
    if !input.join("test.fid").is_file() {
        eprintln!("skipped: no hsqc_cut/test.fid");
        return;
    }
    let info = spex_runner::proc_script::FidInfo {
        ndim: 2,
        x_label: "HN".into(),
        td: Vec::new(),
    };
    let mut p = spex_runner::proc_script::ProcParams::defaults(&info, "test.fid").unwrap();
    p.output = "ist.ft2".into();
    let mut e =
        spex_runner::nus_script::Extrapolation::new(spex_runner::nus_script::NusMethod::Ist);
    e.args = spex_runner::proc_parm::extrap_args(&p, &info).unwrap();
    e.args.extend(["-istIter".to_string(), "5".to_string()]);
    p.extrap = Some(e);
    let script = spex_runner::proc_script::emit(&p).unwrap();
    let (tmp, log) = run_real(tc, "extrap", &input, &script).await;
    let data = tmp.0.join("data");
    let names = entries(&data);
    for want in ["ist.ft2", spex_runner::proc_script::IST_ESTIMATE_2D] {
        assert!(
            names.iter().any(|n| n == want),
            "{names:?}\n{}",
            log.join("\n")
        );
    }
    assert_eq!(
        log.iter().filter(|l| l.contains(". Threshold:")).count(),
        5,
        "{}",
        log.join("\n")
    );
    let bytes = std::fs::read(data.join("ist.ft2")).unwrap();
    let h = spex_core::fdata::FdataHeader::parse(&bytes).unwrap();
    assert_eq!(h.dim_count(), 2);
}

/// SMILE extrapolation of uniform data (`basicFT2/3.com -nusZF -smile`'s
/// form, written by `proc_script::emit` from parameters read back from
/// basicFT's own listing): it runs (`nusPipe -fn SMILE` in the pipeline,
/// no `nmrWish` script on the way), and its output is byte-identical to the
/// one of basicFT's listing (`tests/data/nus/basicft_list/`) run the same
/// way.
#[tokio::test]
async fn smile_extrapolation_script_runs() {
    let (Some(tc), Some(r)) = (nmrpipe(), ist_ref()) else {
        eprintln!("skipped: needs SPEX_NMRPIPE=1 and the ist-ref cut");
        return;
    };
    let listings = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/data/nus/basicft_list");
    for (cut, listing, out) in [
        ("hsqc_cut", "ft2_smile.com", "smile.ft2"),
        ("hnca_cut", "ft3_smile.com", "smile"),
    ] {
        let input = r.join(cut);
        let theirs = std::fs::read_to_string(listings.join(listing)).unwrap();
        let p = spex_runner::proc_script::parse(&theirs).expect("listing read");
        assert_eq!(
            p.extrap.as_ref().unwrap().method,
            spex_runner::nus_script::NusMethod::Smile
        );
        let ours = spex_runner::proc_script::emit(&p).unwrap();
        let (a, log) = run_real(tc.clone(), &format!("smile-ours-{cut}"), &input, &ours).await;
        let (b, _) = run_real(tc.clone(), &format!("smile-theirs-{cut}"), &input, &theirs).await;
        let (got, want) = (a.0.join("data").join(out), b.0.join("data").join(out));
        assert!(got.exists(), "{cut}: no {out}\n{}", log.join("\n"));
        if got.is_dir() {
            assert_same_dir(&got, &want);
            let first = std::fs::read(got.join("test001.ft3")).unwrap();
            let h = spex_core::fdata::FdataHeader::parse(&first).unwrap();
            assert_eq!(h.dim_count(), 3);
            // basicFT's tmp/ and ft1/ went in the job's scratch folder, which
            // is gone; the intermediate stays beside the data.
            let data = a.0.join("data");
            for gone in ["tmp", "ft1"] {
                assert!(
                    !data.join(gone).exists(),
                    "{cut}: {gone}/ left beside the data"
                );
            }
            let left: Vec<String> = std::fs::read_dir(&data)
                .unwrap()
                .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
                .filter(|n| n.starts_with(".spex"))
                .collect();
            assert!(left.is_empty(), "{cut}: left {left:?}");
            assert!(
                data.join("ft2/test00001.ft2").exists(),
                "{cut}: the intermediate is kept"
            );
        } else {
            let (x, y) = (std::fs::read(&got).unwrap(), std::fs::read(&want).unwrap());
            assert!(x == y, "{cut}: {out} differs from basicFT's");
            let h = spex_core::fdata::FdataHeader::parse(&x).unwrap();
            assert_eq!(h.dim_count(), 2);
        }
    }
}

/// The NUS references' base folder (`$SPEX_NUS_REF`, default
/// `~/spex-try/nus-ref`).
fn nus_ref() -> Option<PathBuf> {
    std::env::var_os("SPEX_NUS_REF")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join("spex-try/nus-ref")))
        .filter(|p| p.join("hsqc-resample/test.fid").is_file())
}

fn probe_script(dir: &str, name: &str) -> String {
    std::fs::read_to_string(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../fixtures/nmrdraw-probes-2026-12-19")
            .join(dir)
            .join(name),
    )
    .unwrap()
}

/// NUS Resampling mode's scripts as nmrDraw writes them (`P1-32`; spex's
/// are the same, `tests/nmrdraw_probes.rs`), run through the runner on the
/// full drb2d1 HSQC with every second increment kept: `resampleNMR.com`
/// runs with the `nusCompress.tcl` stand-in, the FT script processes the
/// resampled `nus.fid`, and IST reconstructs it. Both with Extrapolate on
/// and off, and once with no schedule (`fakeNUS.com` writes one).
#[tokio::test]
async fn resampling_mode_scripts_run() {
    let (Some(tc), Some(r)) = (nmrpipe(), nus_ref()) else {
        eprintln!("skipped: needs SPEX_NMRPIPE=1 and ~/spex-try/nus-ref/hsqc-resample");
        return;
    };
    let src = TempDir::new("rs-src");
    std::fs::copy(r.join("hsqc-resample/test.fid"), src.0.join("test.fid")).unwrap();
    let every2: String = (0..256).step_by(2).map(|i| format!("{i:5}\n")).collect();
    std::fs::write(src.0.join("nuslist_us"), &every2).unwrap();

    let ft = probe_script("rs-ist", "nmr_ft.com");
    let nus = format!(
        "{} -istIter 10\n",
        probe_script("rs-ist", "nmr_nus.com").trim_end()
    );
    let noext = format!(
        "{} -istIter 10\n",
        probe_script("rs-ist-noext", "nmr_nus.com").trim_end()
    );
    let (tmp, _) = run_real(tc.clone(), "rs-ft", &src.0, &ft).await;
    let data = tmp.0.join("data");
    assert_eq!(
        entries(&data),
        [
            "mask.fid",
            "nus.fid",
            "nuslist_us",
            "profY.dat",
            "test.fid",
            "test.ft2"
        ]
    );
    // The resampled FID is the native resample's (spex-conv's parity with
    // nmrDraw), and the FT is of it: every second increment of nus.fid is
    // zero (-0.0 kept, as addNMR -mult keeps it).
    let nus_fid = std::fs::read(data.join("nus.fid")).unwrap();
    let h = spex_core::fdata::FdataHeader::parse(&nus_fid).unwrap();
    let row = h.get(spex_core::fdata::FDSIZE) as usize * 2;
    let values: Vec<f32> = nus_fid[2048..]
        .chunks(4)
        .map(|c| f32::from_le_bytes(c.try_into().unwrap()))
        .collect();
    let zero_rows: Vec<usize> = (0..values.len() / row)
        .filter(|&i| values[i * row..(i + 1) * row].iter().all(|v| *v == 0.0))
        .collect();
    let want: Vec<usize> = (0..512).filter(|i| (i / 2) % 2 == 1).collect();
    assert_eq!(zero_rows, want, "the unsampled increments are zeroed");
    let ft2 = std::fs::read(data.join("test.ft2")).unwrap();
    assert_eq!(
        spex_core::fdata::FdataHeader::parse(&ft2)
            .unwrap()
            .dim_count(),
        2
    );

    for (tag, script, out) in [
        ("rs-ist", &nus, "ist_us.ft2"),
        ("rs-noext", &noext, "ist_nonuszf_us.ft2"),
    ] {
        let (tmp, log) = run_real(tc.clone(), tag, &src.0, script).await;
        let data = tmp.0.join("data");
        assert!(data.join(out).is_file(), "{tag}: {:?}", entries(&data));
        let progress = log.iter().filter(|l| l.contains(". Threshold:")).count();
        assert_eq!(progress, 10, "{}", log.join("\n"));
        assert!(
            log.iter()
                .any(|l| l.contains("NUS Compress. Sample Count:        128")),
            "nusCompress.tcl's report: {}",
            log.join("\n")
        );
        assert!(!entries(&data).iter().any(|n| n.starts_with(".spex")));
    }

    // No schedule: resampleNMR.com writes every increment with fakeNUS.com.
    std::fs::remove_file(src.0.join("nuslist_us")).unwrap();
    let (tmp, _) = run_real(tc, "rs-fake", &src.0, &ft).await;
    let data = tmp.0.join("data");
    assert_eq!(
        std::fs::read(data.join("nuslist_us")).unwrap(),
        std::fs::read(r.join("hsqc-resample/nuslist_us")).unwrap()
    );
    assert!(
        std::fs::read(data.join("nus.fid")).unwrap()
            == std::fs::read(r.join("hsqc-resample/nus.fid")).unwrap()
    );
}
