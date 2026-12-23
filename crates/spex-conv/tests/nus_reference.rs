//! NUS masks, resampling and the `spex-nus` stand-ins, checked byte for byte
//! against NMRPipe's `nusExpand.tcl` and nmrDraw's `-resample`
//! (`nusCompress.tcl`). See `tests/data/nus/README.md`.
//!
//! - The cut fixtures always run.
//! - `SPEX_NUS_REF=~/spex-try/nus-ref` also checks the full-size references.
//! - `SPEX_NUS_DEMO=<demo/nus/bmr30722/hnca>` with `SPEX_NMRPIPE=1` expands
//!   the demo's `ser` with `spex-nus` and converts it with `bruk2pipe`.
//! - `SPEX_NMRPIPE=1` checks a subsampled resample against `addNMR -mult`.

use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use spex_conv::nus::cli::{nus_compress, nus_expand};
use spex_conv::nus::pipe::{read_header, uniform_schedule_for};
use spex_core::fdata::{FDFILECOUNT, FDPIPEFLAG};

fn data(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/data/nus")
        .join(name)
}

struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Self {
        let p = std::env::temp_dir().join(format!(
            "spex-nus-ref-{tag}-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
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

fn args(v: &str) -> Vec<String> {
    v.split_whitespace().map(str::to_owned).collect()
}

fn copy_dir(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for e in std::fs::read_dir(from).unwrap() {
        let e = e.unwrap();
        let dst = to.join(e.file_name());
        if e.path().is_dir() {
            copy_dir(&e.path(), &dst);
        } else {
            std::fs::copy(e.path(), dst).unwrap();
        }
    }
}

fn same(a: &Path, b: &Path) {
    let (x, y) = (std::fs::read(a).unwrap(), std::fs::read(b).unwrap());
    assert!(
        x == y,
        "{} differs from {} ({} vs {} bytes)",
        a.display(),
        b.display(),
        x.len(),
        y.len()
    );
}

/// The arguments `conv.tcl` writes into the HNCA's `fid.com`.
const HNCA_MASK_ARGS: &str = "-mask -noexpand -mode pipe -sampleCount 512 -avg -off 0";

fn check_hnca_mask(t: &Path, reference: &Path, planes: &[usize]) {
    let written = std::fs::read_dir(t.join("mask")).unwrap().count();
    assert_eq!(written, 128, "one mask file per plane");
    for &k in planes {
        let name = format!("mask/test{k:03}.fid");
        same(&t.join(&name), &reference.join(&name));
    }
}

const CUT_PLANES: [usize; 8] = [1, 2, 31, 32, 97, 98, 127, 128];

#[test]
fn hnca_mask_matches_nusexpand() {
    let t = TempDir::new("hnca");
    copy_dir(&data("hnca_cut"), &t.0);
    std::fs::remove_dir_all(t.0.join("mask")).unwrap();
    let (mut out, mut err) = (Vec::new(), Vec::new());
    nus_expand(
        &args(&format!(
            "{HNCA_MASK_ARGS} -in ./fid/test%03d.fid -out ./mask/test%03d.fid -sample ./nuslist -noverb"
        )),
        &t.0,
        &mut Cursor::new(Vec::new()),
        &mut out,
        &mut err,
    )
    .unwrap();
    check_hnca_mask(&t.0, &data("hnca_cut"), &CUT_PLANES);
}

/// As `fid.com` runs it: the header arrives through `xyz2pipe -noWr`, which
/// marks it as a stream (`FDPIPEFLAG 1`, `FDFILECOUNT 1`) and sends the data
/// after it.
#[test]
fn hnca_mask_from_an_xyz2pipe_stream() {
    let t = TempDir::new("hnca-stdin");
    std::fs::copy(data("hnca_cut/nuslist"), t.0.join("nuslist")).unwrap();
    let plane = std::fs::read(data("hnca_cut/fid/test001.fid")).unwrap();
    let mut h = spex_core::FdataHeader::parse(&plane).unwrap();
    h.set(FDPIPEFLAG, 1.0);
    h.set(FDFILECOUNT, 1.0);
    let mut stream = h.to_bytes().to_vec();
    stream.extend_from_slice(&vec![0u8; 1 << 16]);
    let (mut out, mut err) = (Vec::new(), Vec::new());
    nus_expand(
        &args(&format!(
            "{HNCA_MASK_ARGS} -in stdin -out ./mask/test%03d.fid -sample ./nuslist"
        )),
        &t.0,
        &mut Cursor::new(stream),
        &mut out,
        &mut err,
    )
    .unwrap();
    check_hnca_mask(&t.0, &data("hnca_cut"), &CUT_PLANES);
    assert!(String::from_utf8_lossy(&err).contains("512 of 2048"));
}

fn check_hsqc_resample(dir: &Path, reference: &Path) {
    let schedule = uniform_schedule_for(&read_header(&dir.join("test.fid")).unwrap()).unwrap();
    assert_eq!(
        schedule,
        std::fs::read_to_string(reference.join("nuslist_us")).unwrap(),
        "nuslist_us"
    );
    std::fs::write(dir.join("nuslist_us"), schedule).unwrap();
    let mut err = Vec::new();
    // resampleNMR.com's call.
    nus_compress(
        &args("-mode pipe -nocompress -in test.fid -sample nuslist_us -out nus.fid -mask mask.fid -verb"),
        dir,
        &mut err,
    )
    .unwrap();
    for f in ["nus.fid", "mask.fid"] {
        same(&dir.join(f), &reference.join(f));
    }
}

#[test]
fn hsqc_resample_matches_nmrdraw() {
    let t = TempDir::new("hsqc");
    std::fs::copy(data("hsqc_resample_cut/test.fid"), t.0.join("test.fid")).unwrap();
    check_hsqc_resample(&t.0, &data("hsqc_resample_cut"));
}

/// The binary, run through a link named after the script it stands in for.
#[cfg(unix)]
#[test]
fn spex_nus_runs_as_nuscompress() {
    let t = TempDir::new("bin");
    std::fs::copy(data("hsqc_resample_cut/test.fid"), t.0.join("test.fid")).unwrap();
    std::fs::copy(data("hsqc_resample_cut/nuslist_us"), t.0.join("nuslist_us")).unwrap();
    let link = t.0.join("nusCompress.tcl");
    std::os::unix::fs::symlink(env!("CARGO_BIN_EXE_spex-nus"), &link).unwrap();
    let ok = Command::new(&link)
        .args(args(
            "-mode pipe -nocompress -in test.fid -sample nuslist_us -noverb",
        ))
        .current_dir(&t.0)
        .status()
        .unwrap();
    assert!(ok.success());
    for f in ["nus.fid", "mask.fid"] {
        same(&t.0.join(f), &data("hsqc_resample_cut").join(f));
    }
    // An option it does not implement fails the call.
    let refused = Command::new(env!("CARGO_BIN_EXE_spex-nus"))
        .args(args(
            "nusCompress.tcl -mode pipe -in test.fid -sample nuslist_us",
        ))
        .current_dir(&t.0)
        .stderr(Stdio::null())
        .status()
        .unwrap();
    assert_eq!(refused.code(), Some(1));
}

// ---------------------------------------------------------------------------
// Full size, behind environment variables.

fn full_ref() -> Option<PathBuf> {
    let dir = PathBuf::from(std::env::var_os("SPEX_NUS_REF")?);
    dir.join("README.md").is_file().then_some(dir)
}

#[cfg(unix)]
#[test]
fn full_size_hnca_mask() {
    let Some(r) = full_ref() else {
        eprintln!("skipped: set SPEX_NUS_REF=~/spex-try/nus-ref");
        return;
    };
    let t = TempDir::new("hnca-full");
    std::fs::copy(r.join("hnca/nuslist"), t.0.join("nuslist")).unwrap();
    std::os::unix::fs::symlink(r.join("hnca/fid"), t.0.join("fid")).unwrap();
    let (mut out, mut err) = (Vec::new(), Vec::new());
    nus_expand(
        &args(&format!(
            "{HNCA_MASK_ARGS} -in ./fid/test%03d.fid -out ./mask/test%03d.fid -sample ./nuslist"
        )),
        &t.0,
        &mut Cursor::new(Vec::new()),
        &mut out,
        &mut err,
    )
    .unwrap();
    let all: Vec<usize> = (1..=128).collect();
    check_hnca_mask(&t.0, &r.join("hnca"), &all);
}

#[test]
fn full_size_hsqc_resample() {
    let Some(r) = full_ref() else {
        eprintln!("skipped: set SPEX_NUS_REF=~/spex-try/nus-ref");
        return;
    };
    let t = TempDir::new("hsqc-full");
    std::fs::copy(r.join("hsqc-resample/test.fid"), t.0.join("test.fid")).unwrap();
    check_hsqc_resample(&t.0, &r.join("hsqc-resample"));
}

// ---------------------------------------------------------------------------
// NMRPipe-gated: the local 64-bit tools.

fn nmrpipe(dir: &Path, cmd: &str) {
    let base = std::env::var("NMRBASE").unwrap_or_else(|_| "/softwares/nmrpipe".into());
    let status = Command::new("/bin/csh")
        .args([
            "-f",
            "-c",
            &format!("source {base}/com/nmrInit.linux239_64.com; {cmd}"),
        ])
        .current_dir(dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .status()
        .unwrap();
    assert!(status.success(), "{cmd} failed in {}", dir.display());
}

fn nmrpipe_enabled() -> bool {
    std::env::var("SPEX_NMRPIPE").as_deref() == Ok("1")
}

/// Every second increment: the data part is `addNMR -mult`'s, bit for bit
/// (signed zeros included).
#[test]
fn subsampled_resample_matches_addnmr() {
    if !nmrpipe_enabled() {
        eprintln!("skipped: set SPEX_NMRPIPE=1");
        return;
    }
    let t = TempDir::new("addnmr");
    std::fs::copy(data("hsqc_resample_cut/test.fid"), t.0.join("test.fid")).unwrap();
    let every2: String = (0..256).step_by(2).map(|i| format!(" {i:4}\n")).collect();
    std::fs::write(t.0.join("every2"), every2).unwrap();
    let mut err = Vec::new();
    nus_compress(
        &args("-mode pipe -nocompress -in test.fid -sample every2 -noverb"),
        &t.0,
        &mut err,
    )
    .unwrap();
    nmrpipe(
        &t.0,
        "addNMR -in1 test.fid -in2 mask.fid -mult -out ref.fid",
    );
    same(&t.0.join("nus.fid"), &t.0.join("ref.fid"));
    let mask = std::fs::read(t.0.join("mask.fid")).unwrap();
    let ones = mask[2048..]
        .chunks(4)
        .filter(|c| f32::from_le_bytes((*c).try_into().unwrap()) == 1.0)
        .count();
    assert_eq!(ones, (mask.len() - 2048) / 4 / 2);
}

/// `nusExpand.tcl -mode bruker` as the demo's `fid.com` runs it, then the
/// same `bruk2pipe | pipe2xyz`: the FID equals the reference `fid/`.
#[cfg(unix)]
#[test]
fn demo_hnca_expands_like_nusexpand() {
    let (Some(demo), Some(r)) = (std::env::var_os("SPEX_NUS_DEMO"), full_ref()) else {
        eprintln!("skipped: set SPEX_NUS_DEMO=<demo/nus/bmr30722/hnca> and SPEX_NUS_REF");
        return;
    };
    if !nmrpipe_enabled() {
        eprintln!("skipped: set SPEX_NMRPIPE=1");
        return;
    }
    let demo = PathBuf::from(demo);
    let t = TempDir::new("demo");
    for f in [
        "acqus",
        "acqu2s",
        "acqu3s",
        "acqu",
        "acqu2",
        "acqu3",
        "pulseprogram",
        "nuslist",
        "ser",
    ] {
        if demo.join(f).exists() {
            std::os::unix::fs::symlink(demo.join(f), t.0.join(f)).unwrap();
        }
    }
    let (mut out, mut err) = (Vec::new(), Vec::new());
    nus_expand(
        &args(
            "-mode bruker -sampleCount 512 -avg -off 0 -in ./ser -out ./ser_full -sample ./nuslist",
        ),
        &t.0,
        &mut Cursor::new(Vec::new()),
        &mut out,
        &mut err,
    )
    .unwrap();
    let fid_com = std::fs::read_to_string(r.join("hnca/fid.com")).unwrap();
    let start = fid_com.find("bruk2pipe").unwrap();
    let end = fid_com.find("-ov").unwrap() + 3;
    // csh ignores a last line without a newline.
    std::fs::write(t.0.join("conv.com"), format!("{}\n", &fid_com[start..end])).unwrap();
    nmrpipe(&t.0, "csh -f ./conv.com");
    for k in 1..=128 {
        let name = format!("fid/test{k:03}.fid");
        same(&t.0.join(&name), &r.join("hnca").join(&name));
    }
    // And the mask from it, through the real xyz2pipe.
    let bin = env!("CARGO_BIN_EXE_spex-nus");
    nmrpipe(
        &t.0,
        &format!(
            "xyz2pipe -in ./fid/test%03d.fid -noWr | {bin} nusExpand.tcl {HNCA_MASK_ARGS} -in stdin -out ./mask/test%03d.fid -sample ./nuslist"
        ),
    );
    check_hnca_mask(&t.0, &r.join("hnca"), &(1..=128).collect::<Vec<_>>());
}
