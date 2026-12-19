//! What a resample writes besides the data (`P1-32`): `nusCompress.tcl`'s
//! report, which nmrDraw keeps in `resample.log`, and the sampling profile
//! `profY.dat`, against nmrDraw 12.6's probe of 2026-12-19
//! (`fixtures/nmrdraw-probes-2026-12-19/rs-start/`).
//!
//! The probe kept every increment, so its `profY.dat` is all 1.0.
//! `SPEX_NMRPIPE=1` checks subsampled profiles against the 64-bit tools:
//! the header against `bruk2pipe`'s (NMRPipe's header builder, which
//! `nusExpand.tcl`'s `buildHdr` shares), the data against the resampled
//! mask read through `nmrPipe -fn TP`.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use spex_conv::nus::cli::nus_compress;
use spex_conv::nus::pipe::{MaskOptions, plan_mask, read_header, uniform_schedule_for};
use spex_conv::nus::report::{CompressNames, compress_report, resample_log, sampling_profile};
use spex_conv::nus::schedule::{Schedule, ScheduleOptions, parse_schedule};
use spex_core::fdata::{FDMAX, FDMIN, FDSCALEFLAG, FdataHeader, PhysicalAxis, dim_indices};

fn probe(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures/nmrdraw-probes-2026-12-19")
        .join(name)
}

fn cut(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/data/nus/hsqc_resample_cut")
        .join(name)
}

fn hsqc_header() -> FdataHeader {
    FdataHeader::parse(&std::fs::read(probe("rs-start/test.fid.hdr")).unwrap()).unwrap()
}

struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Self {
        let p = std::env::temp_dir().join(format!(
            "spex-nus-files-{tag}-{}-{:?}",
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

fn names<'a>(bin_type: &'a str) -> CompressNames<'a> {
    CompressNames {
        input: "test.fid",
        sample: "nuslist_us",
        out: "nus.fid",
        mask: "mask.fid",
        bin_type,
    }
}

fn schedule(h: &FdataHeader, text: &str) -> Schedule {
    let opts = ScheduleOptions {
        dim_count: Some(h.dim_count()),
        ..ScheduleOptions::default()
    };
    parse_schedule(text, &opts).unwrap()
}

fn profile_of(h: &FdataHeader, text: &str) -> Vec<u8> {
    let s = schedule(h, text);
    let plan = plan_mask(h, &s, &MaskOptions::default()).unwrap();
    sampling_profile(h, &s, plan.sizes())
        .unwrap()
        .unwrap()
        .bytes
}

fn data_of(bytes: &[u8]) -> Vec<f32> {
    bytes[2048..]
        .chunks(4)
        .map(|c| f32::from_le_bytes(c.try_into().unwrap()))
        .collect()
}

#[test]
fn resample_log_is_nmrdraws() {
    let log = resample_log(&hsqc_header(), &names("linux239_64"), 256).unwrap();
    assert_eq!(
        log,
        std::fs::read_to_string(probe("rs-start/resample.log")).unwrap()
    );
}

#[test]
fn profile_of_the_default_schedule_is_nmrdraws() {
    let h = hsqc_header();
    let uniform = uniform_schedule_for(&h).unwrap();
    assert_eq!(
        uniform,
        std::fs::read_to_string(probe("rs-start/nuslist_us")).unwrap()
    );
    let ours = profile_of(&h, &uniform);
    let theirs = std::fs::read(probe("rs-start/profY.dat")).unwrap();
    assert_eq!(ours.len(), theirs.len());
    for i in 0..512 {
        assert_eq!(
            ours[i * 4..i * 4 + 4],
            theirs[i * 4..i * 4 + 4],
            "header word {i}"
        );
    }
    assert!(ours == theirs, "data differ");
}

/// Through the stand-in, as `resampleNMR.com` calls it: the report on the
/// error output, and `profY.dat` beside the data. The cut keeps the HSQC's
/// Y axis, so its profile is the probe's.
#[test]
fn the_nuscompress_standin_reports_and_writes_the_profile() {
    let t = TempDir::new("cut");
    std::fs::copy(cut("test.fid"), t.0.join("test.fid")).unwrap();
    std::fs::copy(cut("nuslist_us"), t.0.join("nuslist_us")).unwrap();
    let mut err = Vec::new();
    let args: Vec<String> =
        "-mode pipe -nocompress -in test.fid -sample nuslist_us -out nus.fid -mask mask.fid -verb"
            .split(' ')
            .map(String::from)
            .collect();
    nus_compress(&args, &t.0, &mut err).unwrap();
    let h = read_header(&t.0.join("test.fid")).unwrap();
    let bin = spex_conv::nus::report::nmr_bin_type("Unknown");
    assert_eq!(
        String::from_utf8(err).unwrap(),
        compress_report(&h, &names(&bin), 256).unwrap()
    );
    assert!(
        std::fs::read(t.0.join("profY.dat")).unwrap()
            == std::fs::read(probe("rs-start/profY.dat")).unwrap()
    );
    // -noverb: nothing on the error output.
    let mut err = Vec::new();
    let quiet: Vec<String> = "-mode pipe -nocompress -in test.fid -sample nuslist_us -noverb"
        .split(' ')
        .map(String::from)
        .collect();
    nus_compress(&quiet, &t.0, &mut err).unwrap();
    assert!(err.is_empty());
}

#[test]
fn a_subsampled_profile_marks_the_sampled_increments() {
    let h = hsqc_header();
    let every3: String = (0..256).step_by(3).map(|i| format!(" {i:4}\n")).collect();
    let ours = profile_of(&h, &every3);
    let default = std::fs::read(probe("rs-start/profY.dat")).unwrap();
    assert!(
        ours[..2048] == default[..2048],
        "the header does not depend on the schedule"
    );
    let d = data_of(&ours);
    assert_eq!(d.len(), 256);
    for (i, v) in d.iter().enumerate() {
        assert_eq!(*v, if i % 3 == 0 { 1.0 } else { 0.0 }, "increment {i}");
    }
    // A short schedule keeps NDAPOD's size.
    let few = profile_of(&h, "    0\n   10\n");
    assert_eq!(data_of(&few).len(), 256);
    assert_eq!(data_of(&few).iter().filter(|v| **v == 1.0).count(), 2);
}

/// 3D data: `profYZ.dat`, Y fastest, one row per Z increment.
#[test]
fn a_3d_profile_has_a_row_per_z_increment() {
    let h = FdataHeader::parse(&std::fs::read(probe("nus-ist/test001.fid.hdr")).unwrap()).unwrap();
    let s = schedule(&h, "0 0\n2 0\n1 3\n");
    let plan = plan_mask(&h, &s, &MaskOptions::default()).unwrap();
    let [yt, zt, _] = plan.sizes();
    let p = sampling_profile(&h, &s, plan.sizes()).unwrap().unwrap();
    assert_eq!(p.name, "profYZ.dat");
    let d = data_of(&p.bytes);
    assert_eq!(d.len(), yt * zt);
    let ones: Vec<usize> = (0..d.len()).filter(|&i| d[i] == 1.0).collect();
    assert_eq!(ones, vec![0, 2, 3 * yt + 1]);
}

// ---------------------------------------------------------------------------
// NMRPipe-gated: the local 64-bit tools.

fn nmrpipe_enabled() -> bool {
    std::env::var("SPEX_NMRPIPE").as_deref() == Ok("1")
}

fn csh(dir: &Path, cmd: &str) {
    let base = std::env::var("SPEX_NMRBASE")
        .or_else(|_| std::env::var("NMRBASE"))
        .unwrap_or_else(|_| "/softwares/nmrpipe".into());
    let status = Command::new("/bin/csh")
        .args([
            "-f",
            "-c",
            &format!("source {base}/com/nmrInit.linux239_64.com; {cmd}"),
        ])
        .current_dir(dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .unwrap();
    assert!(status.success(), "{cmd} failed in {}", dir.display());
}

/// `bruk2pipe`'s header for the profile of input `h` with increments
/// `sizes`, with the weights' range set as `saveProf` sets it.
fn bruk2pipe_header(dir: &Path, h: &FdataHeader, sizes: &[usize]) -> Vec<u8> {
    let axes = [PhysicalAxis::Y, PhysicalAxis::Z];
    let mut cmd = format!(
        "bruk2pipe -in raw -bad 0.0 -noaswap -AMX -decim 1 -ndim {} -aq2D Real",
        sizes.len()
    );
    let mut points = 1;
    for (k, &n) in sizes.iter().enumerate() {
        let d = dim_indices(h.dim_code(axes[k]).unwrap()).unwrap();
        let a = ["x", "y"][k];
        cmd.push_str(&format!(
            " -{a}N {n} -{a}T {n} -{a}MODE Real -{a}SW {} -{a}OBS {} -{a}CAR {} -{a}LAB {}",
            h.get(d.sw),
            h.get(d.obs),
            h.get(d.car),
            h.label(axes[k]).unwrap()
        ));
        points *= n;
    }
    cmd.push_str(" -out b.dat -ov");
    std::fs::write(dir.join("raw"), vec![0u8; points * 4]).unwrap();
    csh(dir, &cmd);
    let mut b = FdataHeader::parse(&std::fs::read(dir.join("b.dat")).unwrap()).unwrap();
    b.set(FDMIN, 1.0);
    b.set(FDMAX, 1.0);
    b.set(FDSCALEFLAG, 1.0);
    b.to_bytes().to_vec()
}

fn same_header(ours: &[u8], theirs: &[u8]) {
    for i in 0..512 {
        assert_eq!(
            ours[i * 4..i * 4 + 4],
            theirs[i * 4..i * 4 + 4],
            "header word {i}"
        );
    }
}

#[test]
fn subsampled_profiles_match_the_64bit_tools() {
    if !nmrpipe_enabled() {
        eprintln!("skipped: set SPEX_NMRPIPE=1");
        return;
    }
    let t = TempDir::new("nmrpipe");
    std::fs::copy(cut("test.fid"), t.0.join("test.fid")).unwrap();
    // An irregular schedule: some runs, some gaps, the last increment.
    let rows: Vec<usize> = (0..256)
        .filter(|i| i % 5 == 0 || i % 7 == 3 || *i == 255)
        .collect();
    let text: String = rows.iter().map(|i| format!(" {i:4}\n")).collect();
    std::fs::write(t.0.join("sched"), &text).unwrap();
    let args: Vec<String> = "-mode pipe -nocompress -in test.fid -sample sched -noverb"
        .split(' ')
        .map(String::from)
        .collect();
    nus_compress(&args, &t.0, &mut Vec::new()).unwrap();
    let ours = std::fs::read(t.0.join("profY.dat")).unwrap();
    let h = read_header(&t.0.join("test.fid")).unwrap();
    same_header(&ours, &bruk2pipe_header(&t.0, &h, &[256]));
    // The mask's first X point of each real Y row: after TP, the real
    // half of the first vector (NMRPipe keeps reals then imaginaries).
    csh(
        &t.0,
        "nmrPipe -in mask.fid | nmrPipe -fn TP -out tp.dat -ov",
    );
    let tp = std::fs::read(t.0.join("tp.dat")).unwrap();
    let tp = data_of(&tp);
    let ours = data_of(&ours);
    assert_eq!(&tp[..256], &ours[..], "data");
    assert_eq!(ours.iter().filter(|v| **v == 1.0).count(), rows.len());

    // 3D: profYZ.dat's header against bruk2pipe -ndim 2.
    let h3 = FdataHeader::parse(&std::fs::read(probe("nus-ist/test001.fid.hdr")).unwrap()).unwrap();
    let s = schedule(&h3, "0 0\n2 0\n1 3\n");
    let plan = plan_mask(&h3, &s, &MaskOptions::default()).unwrap();
    let [yt, zt, _] = plan.sizes();
    let p = sampling_profile(&h3, &s, plan.sizes()).unwrap().unwrap();
    same_header(&p.bytes, &bruk2pipe_header(&t.0, &h3, &[yt, zt]));
}
