//! `fid.com` generation checked against scripts written by NMRPipe's own
//! `conv.tcl`:
//! - `tests/data/*_ref`: NMRPipe 12.6, `bruker|varian -notk -auto -nosleep
//!   -topspin|-nouseH2O -noscale` (tested with [`TOPSPIN_NOSCALE`]);
//! - `bruker_2d_gb3`, `bruker_drb2d1_*`, `bruker_nus_hncocacb`: the `bruker`
//!   GUI in its default mode (water carriers, `MULT` scaling), spex's default;
//! - `bruker_t1_pseudo3d`: a pseudo-3D series, also `bruker` in that mode.
//!
//! Tests that run NMRPipe need `SPEX_NMRPIPE=1` (and `NMRBASE`, default
//! `/softwares/nmrpipe`).

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use spex_conv::parsers::bruker::BrukerDataset;
use spex_conv::{ConvOptions, spec_from_path, spec_from_path_with};
use spex_core::FdataHeader;
use spex_core::fdata::PhysicalAxis;
use spex_core::reader::{PlaneRequest, SpectrumReader};

fn data(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/data")
        .join(name)
}

fn emit_fid_com(spec: &spex_conv::ConversionSpec) -> String {
    spex_conv::emit_fid_com(spec).unwrap()
}

fn golden() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/golden")
}

struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Self {
        static N: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let n = N.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let p = std::env::temp_dir().join(format!("spex-conv-{tag}-{}-{n}", std::process::id()));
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

/// Copies parameter files of a reference dir into a temp dir, without its
/// `fid.com`.
fn stage_ref(name: &str) -> TempDir {
    let t = TempDir::new(name);
    for e in std::fs::read_dir(data(name)).unwrap() {
        let e = e.unwrap();
        if e.file_name() != "fid.com" {
            std::fs::copy(e.path(), t.0.join(e.file_name())).unwrap();
        }
    }
    t
}

fn varian_fid(path: &Path, records: i32, np: i32) {
    let mut b = Vec::new();
    for v in [records, 1, np, 4, np * 4, np * 4 + 28] {
        b.extend(v.to_be_bytes());
    }
    b.extend(0i16.to_be_bytes());
    b.extend(0x0Di16.to_be_bytes());
    b.extend(1i32.to_be_bytes());
    for _ in 0..records {
        b.extend([0u8; 28]);
        b.extend(vec![0u8; np as usize * 4]);
    }
    std::fs::write(path, b).unwrap();
}

/// The `conv.tcl -topspin -noscale` mode the `*_ref` scripts were written in.
const TOPSPIN_NOSCALE: ConvOptions = ConvOptions {
    topspin: true,
    scale: false,
    temperature: None,
};

fn topspin_spec(dir: &Path) -> spex_conv::ConversionSpec {
    spec_from_path_with(dir, &TOPSPIN_NOSCALE).unwrap()
}

fn reference(name: &str) -> String {
    std::fs::read_to_string(data(name).join("fid.com")).unwrap()
}

#[test]
fn bruker_2d_matches_conv_tcl() {
    let t = stage_ref("bruker_2d_ref");
    std::fs::copy(golden().join("bruker_2d/ser"), t.0.join("ser")).unwrap();
    let spec = topspin_spec(&t.0);
    assert!(spec.notes.is_empty(), "{:?}", spec.notes);
    assert_eq!(emit_fid_com(&spec), reference("bruker_2d_ref"));
}

#[test]
fn bruker_2d_big_endian_float64_matches_conv_tcl() {
    let t = stage_ref("bruker_2d_be_f64_ref");
    std::fs::write(t.0.join("ser"), vec![0u8; 256 * 8 * 32]).unwrap();
    let spec = topspin_spec(&t.0);
    assert_eq!(emit_fid_com(&spec), reference("bruker_2d_be_f64_ref"));
}

#[test]
fn bruker_1d_matches_conv_tcl() {
    let t = stage_ref("bruker_1d_ref");
    std::fs::write(t.0.join("fid"), vec![0u8; 1024]).unwrap();
    let spec = topspin_spec(&t.0);
    assert_eq!(emit_fid_com(&spec), reference("bruker_1d_ref"));
}

#[test]
fn varian_1d_2d_3d_match_conv_tcl() {
    for (name, records) in [
        ("varian_1d_ref", 1),
        ("varian_2d_ref", 128),
        ("varian_3d_ref", 2048),
    ] {
        let t = stage_ref(name);
        varian_fid(&t.0.join("fid"), records, 1024);
        let spec = spec_from_path(&t.0).unwrap();
        assert!(spec.notes.is_empty(), "{name}: {:?}", spec.notes);
        assert_eq!(emit_fid_com(&spec), reference(name), "{name}");
    }
}

#[test]
fn varian_aq_order_flag() {
    let t = stage_ref("varian_3d_ref");
    varian_fid(&t.0.join("fid"), 2048, 1024);
    let pp = std::fs::read_to_string(t.0.join("procpar")).unwrap();
    std::fs::write(
        t.0.join("procpar"),
        pp.replace("\"phase2,phase\"", "\"phase,phase2\""),
    )
    .unwrap();
    let script = emit_fid_com(&spec_from_path(&t.0).unwrap());
    // Line observed from conv.tcl for array='phase,phase2'.
    assert!(script.contains("\n -noaswap -aqORD 1 \\\n"), "{script}");
}

#[test]
fn golden_bruker_2d_fixture() {
    let ds = BrukerDataset::open(&golden().join("bruker_2d")).unwrap();
    assert_eq!(ds.dims.len(), 2);
    assert_eq!(ds.dims[0].td, 256);
    assert_eq!(ds.dims[1].td, 32);
    assert_eq!(ds.bytorda, 0);
    assert_eq!(ds.grpdly.as_deref(), Some("67.9841766357422"));
    let spec = ds.to_spec_with(&TOPSPIN_NOSCALE).unwrap();
    assert!(spec.notes.is_empty(), "{:?}", spec.notes);
    // No BF1 in the fixture: BF1 = SFO1 - O1·1e-6.
    let expected = "#!/bin/csh

bruk2pipe -verb -in ./ser \\
  -bad 0.0 -ext -aswap -AMX -decim 2000 -dspfvs 20 -grpdly 67.9841766357422  \\
  -xN               256  -yN                32  \\
  -xT               128  -yT                16  \\
  -xMODE            DQD  -yMODE  Echo-AntiEcho  \\
  -xSW        11160.714  -ySW         2432.794  \\
  -xOBS         800.134  -yOBS          81.086  \\
  -xCAR           4.700  -yCAR         118.005  \\
  -xLAB              HN  -yLAB             15N  \\
  -ndim               2  -aq2D         Complex  \\
  -out ./test.fid -ov

";
    assert_eq!(emit_fid_com(&spec), expected);
}

#[test]
fn bruker_nus_schedule_is_parsed() {
    let t = stage_ref("bruker_2d_ref");
    std::fs::copy(golden().join("bruker_2d/ser"), t.0.join("ser")).unwrap();
    std::fs::write(t.0.join("nuslist"), "0\n3\n5\n9\n12\n").unwrap();
    let spec = spec_from_path(&t.0).unwrap();
    let nus = spec.nus.as_ref().unwrap();
    assert_eq!(nus.sample_count(), 5);
    assert_eq!(nus.extent(0), 13);
    // No NusTD in this acqu2s: the full size comes from the schedule.
    assert_eq!((spec.dims[1].n, spec.dims[1].t), (26, 13));
    assert_eq!(spec.input, "./ser_full");
    let script = emit_fid_com(&spec);
    assert!(
        script.starts_with("#!/bin/csh\n\n# NUS: 5 sampled"),
        "{script}"
    );
    assert!(script.contains("-in ./ser_full"), "{script}");
}

/// NMRPipe demo `gb3` (2D 1H-15N, `FnMODE=5`, TopSpin, `GRPDLY=-1`), whose
/// `fid.com` `conv.tcl` wrote in its default mode: water-referenced carriers
/// and a `MULT` stage. The stored `ser` keeps the first 8 of 340 records.
#[test]
fn bruker_2d_gb3_matches_demo_script() {
    let t = stage_ref("bruker_2d_gb3");
    let spec = spec_from_path(&t.0).unwrap();
    assert_eq!(
        spec.notes,
        ["ser is 114688 bytes, expected 4874240 from TD values"]
    );
    assert_eq!(emit_fid_com(&spec), reference("bruker_2d_gb3"));
}

/// NMRPipe demo `cbcaconh`: a 3D HN/CACB/N experiment saved by XWIN-NMR as a
/// pseudo-2D. `acqus` says `PARMODE=1`, there is no `acqu3s`, and `acqu2s`
/// holds `TD=6232` (82 x 76 FIDs) with a meaningless `SW_h`. The parameter
/// files cannot describe the 3D layout, so spex (like `conv.tcl`) reads a
/// 2D; the demo's `fid.com` is written by hand. The stored `ser` keeps 8 Y
/// records of each of the first 4 Z increments.
#[test]
fn bruker_3d_cbcaconh_parameters_describe_a_2d() {
    let ds = BrukerDataset::open(&data("bruker_3d_cbcaconh")).unwrap();
    assert_eq!(ds.dims.len(), 2);
    assert_eq!((ds.dims[0].td, ds.dims[1].td), (1024, 82 * 76));
    let spec = ds.to_spec().unwrap();
    assert_eq!(
        spec.notes,
        ["ser is 131072 bytes, expected 25526272 from TD values"]
    );
    assert!(reference("bruker_3d_cbcaconh").contains("-ndim               3"));
}

/// A script without its last step, the one that orders a series' planes:
/// `sortPlanes.com` in NMRPipe's, plain commands in spex's.
fn before_plane_order(script: &str) -> &str {
    let end = ["\nsortPlanes.com", "\n# Store each plane"]
        .iter()
        .find_map(|s| script.find(s))
        .unwrap_or(script.len());
    script[..end].trim_end()
}

/// NMRPipe demo `t1`: a relaxation series. `acqu3s` holds the 10 delays, and
/// `aqseq 312` makes them the inner loop, so they are Y until the planes are
/// exchanged.
#[test]
fn bruker_pseudo3d_matches_demo_script() {
    let t = stage_ref("bruker_t1_pseudo3d");
    let spec = spec_from_path(&t.0).unwrap();
    assert_eq!(
        spec.notes,
        [
            "ser is 163840 bytes, expected 5242880 from TD values",
            "Pseudo-3D: a series of 10 planes, recorded as the inner loop; \
             their tau values are from vdlist."
        ]
    );
    assert_eq!(spec.series_axis(), Some(1));
    let script = emit_fid_com(&spec);
    let demo = reference("bruker_t1_pseudo3d");
    assert!(demo.contains("\nsortPlanes.com -in ./fid/test%03d.fid"));
    assert_eq!(before_plane_order(&script), before_plane_order(&demo));
    // Equal delays (20 ms twice, 60 ms twice ...) stay as recorded.
    assert!(
        script.contains("\nset order = (1 8 2 9 3 4 5 10 6 7)\n"),
        "{script}"
    );
    assert!(!script.contains("sortPlanes.com -in"), "{script}");
}

/// `t1` with its parameters changed: which loop goes on Y, and how each axis
/// is described, as NMRPipe 12.6's `bruker` writes them for the same files,
/// except in the two cases marked "not as NMRPipe".
#[test]
fn bruker_loop_order() {
    const N15: &str = "128 64 Echo-AntiEcho 2311.604 60.818 120.102 15N";
    const TAU: &str = "10 10 Real 10.000 1.000 0.000 Tau";
    const H1: &str = "10 5 Complex 8196.721 600.133 4.773 1H";
    // Parameter file, its text, and what replaces it.
    type Edit = (&'static str, &'static str, &'static str);
    const REAL: Edit = ("acqu3s", "##$FnMODE= 1", "##$FnMODE= 7");
    const STATES: Edit = ("acqu3s", "##$FnMODE= 1", "##$FnMODE= 5");
    const TOPSPIN2: Edit = ("acqus", "TopSpin 4.0.3", "TOPSPIN\t\tVersion 2.1");
    const XWINNMR: Edit = ("acqus", "TopSpin 4.0.3", "Version xwinnmr3.5");
    const AQSEQ0: Edit = ("acqus", "##$AQSEQ= 1", "##$AQSEQ= 0");
    const CEST: Edit = ("acqus", "trt1etf3gpsitc3d.3", "hsqc_CEST_etf3gpsitc3d");
    // `aqseq`, edits, the Y and Z rows of the script, and the series' axis.
    type Case = (
        &'static str,
        &'static [Edit],
        &'static str,
        &'static str,
        Option<usize>,
    );
    let cases: &[Case] = &[
        ("312", &[], TAU, N15, Some(1)),
        ("312", &[REAL], TAU, N15, Some(1)),
        ("321", &[], N15, TAU, Some(2)),
        // The pulse program says nothing, `AQSEQ` of acqus says 312. Not as
        // NMRPipe, which takes 321 then.
        ("", &[], TAU, N15, Some(1)),
        ("", &[AQSEQ0], N15, TAU, Some(2)),
        // The offsets of a CEST series are a frequency axis.
        (
            "312",
            &[CEST],
            "10 10 Real 8196.721 600.133 4.773 1H",
            N15,
            Some(1),
        ),
        (
            "312",
            &[("acqu3s", "##$TD= 10", "##$TD= 2")],
            "2 2 Real 2.000 1.000 0.000 ID",
            N15,
            Some(1),
        ),
        // `aqseq 321` and a series in acqu2s: NMRPipe takes it for the outer loop.
        (
            "321",
            &[
                ("acqu2s", "##$FnMODE= 6", "##$FnMODE= 1"),
                ("acqu3s", "##$FnMODE= 1", "##$FnMODE= 6"),
            ],
            "10 5 Echo-AntiEcho 8196.721 600.133 4.773 1Hy",
            "128 128 Real 128.000 1.000 0.000 Tau",
            Some(2),
        ),
        // Ordinary 3D data follow the loop order too.
        ("312", &[STATES], H1, N15, None),
        ("321", &[STATES], N15, H1, None),
        // TopSpin 2 too: `TD` belongs to the axis of its own file. Not as
        // NMRPipe, which leaves the sizes in place (128 delays of 10 rows).
        ("312", &[TOPSPIN2], TAU, N15, Some(1)),
        ("312", &[STATES, TOPSPIN2], H1, N15, None),
        // XWIN-NMR data stay as they are.
        ("312", &[STATES, XWINNMR], N15, H1, None),
    ];
    for (aqseq, edits, y, z, series) in cases {
        let t = stage_ref("bruker_t1_pseudo3d");
        for (file, from, to) in *edits {
            let text = std::fs::read_to_string(t.0.join(file)).unwrap();
            assert!(text.contains(from), "{file}: {from}");
            std::fs::write(t.0.join(file), text.replace(from, to)).unwrap();
        }
        std::fs::remove_file(t.0.join("pulseprogram")).unwrap();
        if !aqseq.is_empty() {
            // Only the compiled program is there in new data sets.
            std::fs::write(
                t.0.join("pulseprogram.precomp"),
                format!("; 3D\naqseq {aqseq}\n1 ze\n"),
            )
            .unwrap();
        }
        let spec = spec_from_path(&t.0).unwrap();
        let what = format!("aqseq {aqseq:?} with {edits:?}");
        for (d, want) in spec.dims[1..].iter().zip([y, z]) {
            let got = format!(
                "{} {} {} {:.3} {:.3} {:.3} {}",
                d.n,
                d.t,
                d.mode.keyword(),
                d.sw_hz,
                d.obs_mhz,
                d.car_ppm,
                d.label
            );
            assert_eq!(got, *want, "{what}");
        }
        assert_eq!(spec.series_axis(), *series, "{what}");
        let script = emit_fid_com(&spec);
        assert_eq!(
            script.contains("| nmrPipe -fn ZTP"),
            *series == Some(1),
            "{what}"
        );
        assert_eq!(script.contains("sethdr"), series.is_some(), "{what}");
    }
}

/// A list that does not fit the planes: NMRPipe's `sortPlanes.com` then
/// stops, spex uses what it can and says so.
#[test]
fn tau_lists_that_do_not_fit_are_noted() {
    let first3 = |s: &spex_conv::ConversionSpec| s.tau_list.as_ref().unwrap()[..3].to_vec();
    for (list, tau, note) in [
        (
            "1m 2m 3m",
            vec![1.0, 2.0, 3.0],
            "vdlist has only 3 values, so they are numbered 1 to 10.",
        ),
        (
            "5m 4m 3m 2m 1m 6m 7m 8m 9m 10m 11m",
            vec![5.0, 4.0, 3.0],
            "the first 10 of the 11 in vdlist.",
        ),
        (
            "see notebook",
            vec![1.0, 2.0, 3.0],
            "vdlist is not a list of numbers, so they are numbered 1 to 10.",
        ),
    ] {
        let t = stage_ref("bruker_t1_pseudo3d");
        std::fs::write(t.0.join("vdlist"), list).unwrap();
        let spec = spec_from_path(&t.0).unwrap();
        assert_eq!(spec.tau_list.as_ref().unwrap().len(), 10);
        assert_eq!(first3(&spec), tau, "{list}");
        assert!(spec.notes[1].ends_with(note), "{}", spec.notes[1]);
    }
}

/// 2D data without quadrature in Y, as the demo `magnitude` is converted.
#[test]
fn bruker_2d_qf_is_real_and_magnitude() {
    let t = stage_ref("bruker_2d_gb3");
    let p = t.0.join("acqu2s");
    let text = std::fs::read_to_string(&p).unwrap();
    std::fs::write(&p, text.replace("##$FnMODE= 5", "##$FnMODE= 1")).unwrap();
    let script = emit_fid_com(&spec_from_path(&t.0).unwrap());
    assert!(script.contains("-yN               340  \\\n"), "{script}");
    assert!(script.contains("-yT               340  \\\n"), "{script}");
    assert!(script.contains("-yMODE           Real  \\\n"), "{script}");
    assert!(script.contains("-aq2D       Magnitude  \\\n"), "{script}");
}

// ---------------------------------------------------------------------------
// NMRPipe-gated: run generated scripts through the local 64-bit bruk2pipe.

fn nmrpipe_enabled() -> bool {
    std::env::var("SPEX_NMRPIPE").as_deref() == Ok("1")
}

fn run_fid_com(dir: &Path, script: &str) {
    let base = std::env::var("NMRBASE").unwrap_or_else(|_| "/softwares/nmrpipe".into());
    std::fs::write(dir.join("fid.com"), script).unwrap();
    let status = Command::new("/bin/csh")
        .args([
            "-f",
            "-c",
            &format!("source {base}/com/nmrInit.linux239_64.com; csh -f ./fid.com"),
        ])
        .current_dir(dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .status()
        .unwrap();
    assert!(status.success(), "fid.com failed in {}", dir.display());
}

fn read_pipe(path: &Path) -> (FdataHeader, Vec<f32>) {
    let bytes = std::fs::read(path).unwrap();
    let h = FdataHeader::parse(&bytes).unwrap();
    let order = h.byte_order();
    let data = bytes[2048..]
        .as_chunks::<4>()
        .0
        .iter()
        .map(|c| order.read_f32(*c))
        .collect();
    (h, data)
}

#[test]
fn nmrpipe_converts_golden_bruker_2d() {
    if !nmrpipe_enabled() {
        eprintln!("skipped: set SPEX_NMRPIPE=1");
        return;
    }
    let t = TempDir::new("golden-bruk");
    for f in ["acqus", "acqu2s", "ser"] {
        std::fs::copy(golden().join("bruker_2d").join(f), t.0.join(f)).unwrap();
    }
    let spec = spec_from_path(&t.0).unwrap();
    run_fid_com(&t.0, &emit_fid_com(&spec));
    let (h, data) = read_pipe(&t.0.join("test.fid"));
    assert_eq!(h.dim_count(), 2);
    assert_eq!(h.x_size(), 128, "complex X points");
    assert_eq!(h.specnum(), 32, "Y rows (real+imag)");
    assert_eq!(data.len(), 128 * 2 * 32);
}

/// Verifies the byte-swap flag by converting known integers, for both
/// `BYTORDA` values. No digital filter, so samples pass through unchanged.
#[test]
fn nmrpipe_bruker_byte_order_roundtrip() {
    if !nmrpipe_enabled() {
        eprintln!("skipped: set SPEX_NMRPIPE=1");
        return;
    }
    for big in [false, true] {
        let t = TempDir::new("bruk-order");
        std::fs::write(
            t.0.join("acqus"),
            format!(
                "##$TD= 256\n##$SW_h= 8000\n##$SFO1= 600.13\n##$O1= 2820.6\n##$BF1= 600.13\n\
                 ##$NUC1= <1H>\n##$BYTORDA= {}\n##$DTYPA= 0\n##$DECIM= 1\n##$DSPFVS= 0\n##END=\n",
                u8::from(big)
            ),
        )
        .unwrap();
        let samples: Vec<u8> = (1..=256i32)
            .flat_map(|v| {
                if big {
                    v.to_be_bytes()
                } else {
                    v.to_le_bytes()
                }
            })
            .collect();
        std::fs::write(t.0.join("fid"), samples).unwrap();
        let spec = topspin_spec(&t.0);
        let script = emit_fid_com(&spec);
        assert!(!script.contains("-AMX"), "analog data has no filter flags");
        run_fid_com(&t.0, &script);
        let (h, data) = read_pipe(&t.0.join("test.fid"));
        assert_eq!(h.dim_count(), 1);
        let real: Vec<f32> = data[..128].to_vec();
        let expected: Vec<f32> = (0..128).map(|k| (2 * k + 1) as f32).collect();
        assert_eq!(real, expected, "big_endian={big}");
    }
}

/// Replaces the value after `flag` in a `bruk2pipe` script, keeping the
/// column width.
fn set_flag(script: &str, flag: &str, value: &str) -> String {
    let start = script
        .find(&format!("{flag} "))
        .unwrap_or_else(|| panic!("{flag}"));
    let rest = &script[start + flag.len()..];
    let digits = rest.trim_start();
    let end = start + flag.len() + (rest.len() - digits.len()) + digits.find(' ').unwrap();
    let width = end - start - flag.len();
    format!(
        "{}{flag}{value:>width$}{}",
        &script[..start],
        &script[end..]
    )
}

fn copy_ref(name: &str, tag: &str) -> TempDir {
    let t = TempDir::new(tag);
    for f in ["acqus", "acqu2s", "ser"] {
        std::fs::copy(data(name).join(f), t.0.join(f)).unwrap();
    }
    t
}

/// Converts the cut `gb3`: spex's script equals the demo's (with the cut
/// sizes), runs, and reads back.
#[test]
fn nmrpipe_converts_gb3_like_the_demo_script() {
    if !nmrpipe_enabled() {
        eprintln!("skipped: set SPEX_NMRPIPE=1");
        return;
    }
    let ours = copy_ref("bruker_2d_gb3", "gb3-spex");
    let acqu2s = std::fs::read_to_string(ours.0.join("acqu2s")).unwrap();
    std::fs::write(
        ours.0.join("acqu2s"),
        acqu2s.replace("##$TD= 340", "##$TD= 8"),
    )
    .unwrap();
    let spec = spec_from_path(&ours.0).unwrap();
    assert!(spec.notes.is_empty(), "{:?}", spec.notes);
    let script = emit_fid_com(&spec);
    let demo_script = set_flag(
        &set_flag(&reference("bruker_2d_gb3"), "-yN", "8"),
        "-yT",
        "4",
    );
    assert_eq!(script, demo_script);
    run_fid_com(&ours.0, &script);

    let (h, a) = read_pipe(&ours.0.join("test.fid"));
    assert!(a.iter().any(|v| *v != 0.0));
    let s = spex_core::storage::Spectrum::open(ours.0.join("test.fid")).unwrap();
    let (x, y) = (s.x_axis().unwrap(), s.y_axis().unwrap());
    assert_eq!(
        (x.size, x.complex, y.size, y.complex),
        (1676, true, 4, true)
    );
    assert_eq!(h.dim_count(), 2);
}

/// Runs the demo's hand-written 3D script on the cut `cbcaconh` and reads the
/// plane series back.
#[test]
fn nmrpipe_converts_cbcaconh_with_the_demo_script() {
    if !nmrpipe_enabled() {
        eprintln!("skipped: set SPEX_NMRPIPE=1");
        return;
    }
    let t = copy_ref("bruker_3d_cbcaconh", "cbcaconh");
    let mut script = reference("bruker_3d_cbcaconh");
    for (flag, v) in [("-yN", "8"), ("-yT", "4"), ("-zN", "4"), ("-zT", "2")] {
        script = set_flag(&script, flag, v);
    }
    run_fid_com(&t.0, &script);
    let s = spex_core::storage::Spectrum::open(t.0.join("fid/test%03d.fid")).unwrap();
    assert!(s.is_multi_file());
    let axes: Vec<_> = [PhysicalAxis::X, PhysicalAxis::Y, PhysicalAxis::Z]
        .into_iter()
        .map(|a| {
            let c = s.axis(a).unwrap();
            (c.size, c.complex, c.label)
        })
        .collect();
    // `-DMX` makes bruk2pipe drop the digital-filter delay: 512 -> 439.
    assert_eq!(
        axes,
        [
            (439, true, "HN".to_string()),
            (4, true, "CACB".to_string()),
            (2, true, "N".to_string()),
        ]
    );
    let plane = s.read_plane_le(&PlaneRequest::new(0, 1)).unwrap();
    assert!(plane.data.iter().any(|v| *v != 0.0));
}

// ---------------------------------------------------------------------------
// drb2d1 (TopSpin 2.1 and 4.1) and a 3D NUS HN(CO)CACB: real lab data whose
// fid.com files NMRPipe's `bruker` GUI wrote in conv.tcl's default mode.

/// The GUI script without its trailing `nmrDraw` comment and `sleep`.
fn gui_script(name: &str) -> String {
    let text = reference(name);
    match text.find("#\n# nmrDraw") {
        Some(i) => text[..i].to_string(),
        None => text,
    }
}

/// Stages a reference dir with a sparse `ser` of the original size.
fn stage_with_ser_size(name: &str, bytes: u64) -> TempDir {
    let t = stage_ref(name);
    let ser = std::fs::File::create(t.0.join("ser")).unwrap();
    ser.set_len(bytes).unwrap();
    t
}

#[test]
fn drb2d1_scripts_match_the_bruker_gui() {
    for (name, ser_bytes) in [
        ("bruker_drb2d1_hsqc", 2_097_152),
        ("bruker_drb2d1_hnco", 21_626_880),
        ("bruker_drb2d1_hncacb", 28_835_840),
        ("bruker_drb2d1_hncocacb", 26_214_400),
        ("bruker_drb2d1_hncaco", 21_626_880),
    ] {
        let t = stage_with_ser_size(name, ser_bytes);
        let spec = spec_from_path(&t.0).unwrap();
        assert!(spec.notes.is_empty(), "{name}: {:?}", spec.notes);
        assert_eq!(emit_fid_com(&spec), gui_script(name), "{name}");
    }
}

/// The GUI's other choices: a temperature typed in (310 K) and the digital
/// filter corrected during the conversion (`bruker -AUTO -dmx -t 310`).
#[test]
fn another_temperature_and_dmx_match_the_bruker_gui() {
    let name = "bruker_drb2d1_hncacb";
    let t = stage_with_ser_size(name, 28_835_840);
    let opts = ConvOptions {
        temperature: Some(310.0),
        ..ConvOptions::default()
    };
    let mut spec = spec_from_path_with(&t.0, &opts).unwrap();
    assert_eq!(spec.temperature, Some(310.0));
    let spex_conv::model::VendorOptions::Bruker(b) = &mut spec.options else {
        unreachable!()
    };
    b.dmx = true;
    let gui = std::fs::read_to_string(data(name).join("fid_310K_dmx.com")).unwrap();
    assert_eq!(emit_fid_com(&spec), gui);
}

/// `FnMODE=6` in the 15N dimension of a 3D (P1-11): spex writes the same
/// `-yMODE Echo-AntiEcho` as the GUI.
#[test]
fn drb2d1_hnco_echo_antiecho_in_3d() {
    let t = stage_with_ser_size("bruker_drb2d1_hnco", 21_626_880);
    let spec = spec_from_path(&t.0).unwrap();
    let modes: Vec<_> = spec.dims.iter().map(|d| d.mode).collect();
    assert_eq!(
        modes,
        [
            spex_conv::AxisMode::Dqd,
            spex_conv::AxisMode::EchoAntiEcho,
            spex_conv::AxisMode::Complex
        ]
    );
}

/// The GUI's NUS script, with the two `nusExpand.tcl` steps (an `nmrWish`
/// script spex never runs) replaced by spex's own expansion note.
#[test]
fn nus_hncocacb_script_matches_the_gui_without_nusexpand() {
    let t = stage_with_ser_size("bruker_nus_hncocacb", 30_277_632);
    let spec = spec_from_path(&t.0).unwrap();
    assert!(spec.notes.is_empty(), "{:?}", spec.notes);
    let sizes: Vec<_> = spec.dims.iter().map(|d| (d.n, d.t)).collect();
    assert_eq!(sizes, [(2048, 1024), (48, 24), (220, 110)]);
    let gui = gui_script("bruker_nus_hncocacb")
        .replace(
            "nusExpand.tcl -mode bruker -sampleCount 924 -avg -off 0 \\\n -in ./ser -out ./ser_full -sample ./nuslist\n",
            "# NUS: 924 sampled increments over 2 indirect dimension(s); spex expands ./ser into ./ser_full (zeros where not sampled) before this script runs.\n",
        )
        .replace(
            "\nxyz2pipe -in ./fid/test%03d.fid -noWr \\\n| nusExpand.tcl -mask -noexpand -mode pipe -sampleCount 924 -avg -off 0 \\\n  -in stdin -out ./mask/test%03d.fid -sample ./nuslist\n\n",
            "\n",
        );
    assert_eq!(emit_fid_com(&spec), gui);
}

/// Byte-for-byte parity with `nusExpand.tcl` on the full data set. The data
/// is too large to commit; the test runs where `test-data/` holds it.
#[test]
fn nus_expansion_matches_nusexpand_on_real_data() {
    let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../test-data/NUS/HNcocaCB");
    let reference = src.join("ser_full");
    if !reference.is_file() {
        eprintln!("skipped: no {}", reference.display());
        return;
    }
    let t = stage_ref("bruker_nus_hncocacb");
    std::fs::copy(src.join("ser"), t.0.join("ser")).unwrap();
    let spec = spec_from_path(&t.0).unwrap();
    let out = spex_conv::nus::expand_bruker(&t.0, &spec).unwrap();
    assert!(
        std::fs::read(out).unwrap() == std::fs::read(reference).unwrap(),
        "ser_full differs from nusExpand.tcl's"
    );
}

/// Cuts the NUS 3D to its first `zt` 13C increments: keeps the schedule rows
/// inside, sets `NusTD`, and writes a synthetic sampled `ser` whose FIDs are
/// constant `loc * 4 + q + 1`.
fn cut_nus(zt: u32) -> (TempDir, Vec<Vec<u32>>) {
    let t = stage_ref("bruker_nus_hncocacb");
    let rows: Vec<Vec<u32>> = std::fs::read_to_string(t.0.join("nuslist"))
        .unwrap()
        .lines()
        .map(|l| l.split_whitespace().map(|v| v.parse().unwrap()).collect())
        .filter(|r: &Vec<u32>| r[1] < zt)
        .collect();
    let list: String = rows
        .iter()
        .map(|r| format!("{} {}\n", r[0], r[1]))
        .collect();
    std::fs::write(t.0.join("nuslist"), list).unwrap();
    let acqu3s = std::fs::read_to_string(t.0.join("acqu3s")).unwrap();
    std::fs::write(
        t.0.join("acqu3s"),
        acqu3s.replace("##$NusTD= 220", &format!("##$NusTD= {}", 2 * zt)),
    )
    .unwrap();
    let mut ser = Vec::new();
    for loc in 0..rows.len() {
        for q in 0..4 {
            let v = (loc * 4 + q + 1) as i32;
            for _ in 0..2048 {
                ser.extend(v.to_le_bytes());
            }
        }
    }
    std::fs::write(t.0.join("ser"), ser).unwrap();
    (t, rows)
}

#[test]
fn nus_expansion_places_each_sample() {
    let (t, rows) = cut_nus(4);
    let spec = spec_from_path(&t.0).unwrap();
    assert!(spec.notes.is_empty(), "{:?}", spec.notes);
    let full = std::fs::read(spex_conv::nus::expand_bruker(&t.0, &spec).unwrap()).unwrap();
    let records: Vec<i32> = full
        .as_chunks::<{ 2048 * 4 }>()
        .0
        .iter()
        .map(|r| i32::from_le_bytes(r[..4].try_into().unwrap()))
        .collect();
    assert_eq!(records.len(), 48 * 8);
    let mut expected = vec![0; 48 * 8];
    for (loc, r) in rows.iter().enumerate() {
        let (y, z) = (r[0] as usize, r[1] as usize);
        for (yq, zq) in [(0, 0), (1, 0), (0, 1), (1, 1)] {
            expected[yq + 2 * y + 48 * (zq + 2 * z)] = (loc * 4 + yq + 2 * zq + 1) as i32;
        }
    }
    assert_eq!(records, expected);
}

/// Runs the cut HNCO through the GUI script (cut sizes) and reads it back.
#[test]
fn nmrpipe_converts_drb2d1_hnco() {
    if !nmrpipe_enabled() {
        eprintln!("skipped: set SPEX_NMRPIPE=1");
        return;
    }
    let t = stage_ref("bruker_drb2d1_hnco");
    for (file, from, to) in [
        ("acqu2s", "##$TD= 40", "##$TD= 8"),
        ("acqu3s", "##$TD= 132", "##$TD= 4"),
    ] {
        let text = std::fs::read_to_string(t.0.join(file)).unwrap();
        std::fs::write(t.0.join(file), text.replace(from, to)).unwrap();
    }
    let spec = spec_from_path(&t.0).unwrap();
    assert!(spec.notes.is_empty(), "{:?}", spec.notes);
    let script = emit_fid_com(&spec);
    let mut gui = gui_script("bruker_drb2d1_hnco");
    for (flag, v) in [("-yN", "8"), ("-yT", "4"), ("-zN", "4"), ("-zT", "2")] {
        gui = set_flag(&gui, flag, v);
    }
    assert_eq!(script, gui);
    run_fid_com(&t.0, &script);
    let s = spex_core::storage::Spectrum::open(t.0.join("fid/test%03d.fid")).unwrap();
    let axes: Vec<_> = [PhysicalAxis::X, PhysicalAxis::Y, PhysicalAxis::Z]
        .into_iter()
        .map(|a| {
            let c = s.axis(a).unwrap();
            (c.size, c.complex, c.label)
        })
        .collect();
    assert_eq!(
        axes,
        [
            (512, true, "HN".to_string()),
            (4, true, "15N".to_string()),
            (2, true, "13C".to_string()),
        ]
    );
    let plane = s.read_plane_le(&PlaneRequest::new(0, 1)).unwrap();
    assert!(plane.data.iter().any(|v| *v != 0.0));
}

/// Expands a cut NUS 3D natively, converts it with NMRPipe, and checks that
/// unsampled increments come out as zero FIDs and sampled ones do not.
#[test]
fn nmrpipe_converts_expanded_nus() {
    if !nmrpipe_enabled() {
        eprintln!("skipped: set SPEX_NMRPIPE=1");
        return;
    }
    let (t, rows) = cut_nus(2);
    let spec = spec_from_path(&t.0).unwrap();
    spex_conv::nus::expand_bruker(&t.0, &spec).unwrap();
    run_fid_com(&t.0, &emit_fid_com(&spec));
    let s = spex_core::storage::Spectrum::open(t.0.join("fid/test%03d.fid")).unwrap();
    let sizes: Vec<_> = [PhysicalAxis::Y, PhysicalAxis::Z]
        .into_iter()
        .map(|a| s.axis(a).unwrap().size)
        .collect();
    assert_eq!(sizes, [24, 2]);
    // Z increment 0 (real part): the plane holds Y rows (re, im) x 24.
    let (_, plane) = read_pipe(&t.0.join("fid/test001.fid"));
    let width = plane.len() / 48;
    for y in 0..24u32 {
        let sampled = rows.iter().any(|r| r[0] == y && r[1] == 0);
        let row = &plane[2 * y as usize * width..(2 * y as usize + 1) * width];
        assert_eq!(row.iter().any(|v| *v != 0.0), sampled, "y {y}");
    }
}

/// The menus of NMRPipe 12.6's `bruker`, printed by its own `nih.tcl`, less
/// the direct center's other names (`H2O`,x
#[test]
fn choices_match_brukers_menus() {
    let t = stage_with_ser_size("bruker_drb2d1_hncacb", 28_835_840);
    let spec = spec_from_path(&t.0).unwrap();
    let line = |v: f64, s: &str| format!("{v:.3} {s}");
    let c = &spec.choices;
    let car: Vec<_> = c.car_ppm.iter().map(|c| line(c.value, &c.source)).collect();
    assert_eq!(
        car,
        [
            "4.740 (H2O)",
            "4.740 (SFO1) 1H from 1H 4.740ppm",
            "44.695 (SFO2) 13C from 1H 4.740ppm",
            "116.541 (SFO3) 15N from 1H 4.740ppm",
            "116.541 (SFO1/acqu2s) 15N from 1H 4.740ppm",
            "44.695 (SFO1/acqu3s) 13C from 1H 4.740ppm",
            "4.705 (O1/BF1) 1H",
            "42.000 (O2/BF2) 13C",
            "116.500 (O3/BF3) 15N",
            "116.500 (O1/BF1/acqu2s) 15N",
            "42.000 (O1/BF1/acqu3s) 13C",
        ]
    );
    let obs: Vec<_> = c.obs_mhz.iter().map(|c| line(c.value, &c.source)).collect();
    assert_eq!(
        obs,
        [
            "600.237 (SFO1) 1H",
            "150.935 (SFO2) 13C",
            "60.828 (SFO3) 15N",
            "60.828 (SFO1/acqu2s) 15N",
            "150.935 (SFO1/acqu3s) 13C",
        ]
    );
    // A frequency brings its nucleus and the center that belongs to it.
    let n15 = &c.obs_mhz[2];
    assert_eq!(n15.nucleus, "15N");
    assert_eq!(n15.car_ppm, Some(c.car_ppm[3].value));
    // The centers follow the calibration.
    let o1 = topspin_spec(&t.0);
    let car: Vec<_> = (o1.choices.car_ppm[..3].iter())
        .map(|c| line(c.value, &c.source))
        .collect();
    assert_eq!(
        car,
        [
            "4.740 (H2O)",
            "4.705 (SFO1) 1H from 1H 4.705ppm",
            "44.660 (SFO2) 13C from 1H 4.705ppm",
        ]
    );
}

/// The widths come from the increments that the pulse program uses: the last
/// one of a line, as `pprog.tcl` finds them.
#[test]
fn choices_of_the_widths_use_the_pulse_program() {
    let t = stage_with_ser_size("bruker_drb2d1_hncacb", 28_835_840);
    std::fs::write(
        t.0.join("pulseprogram"),
        "; id3 in a comment\n# 1 \"id4\"\n1 ze\nLBLF2, MCWRK id10 MCWRK id29 MCWRK dd30 ; id5\n\
         \"in30=inf2/2\"\n10m ip5 id10 ipu2\nlo to 2 times id6\n3 MCWRK id0 MCWRK ip9*2\nexit\n",
    )
    .unwrap();
    let spec = spec_from_path(&t.0).unwrap();
    let sw: Vec<_> = (spec.choices.sw_hz.iter())
        .map(|c| format!("{:.3} {}", c.value, c.source))
        .collect();
    assert_eq!(
        sw,
        [
            "9661.836 1/(2*IN0)",
            "3345.601 1/(2*IN30)",
            "19323.671 1/(1*IN0)",
            "6691.201 1/(1*IN30)",
            "7500.000 acqus(SW_h)",
            "1672.777 acqu2s(SW_h)",
            "9659.859 acqu3s(SW_h)",
        ]
    );
}

/// The menus of NMRPipe's `varian` for a sample at 25 °C, less its lines for
/// channels that procpar does not have; the centers say what they come from.
#[test]
fn choices_match_varians_menus() {
    let t = stage_ref("varian_3d_ref");
    varian_fid(&t.0.join("fid"), 1, 2);
    let procpar = t.0.join("procpar");
    let mut text = std::fs::read_to_string(&procpar).unwrap();
    text.push_str("temp 1 1 200 -150 0.1 2 1 8 1 64\n1 25\n0\n");
    std::fs::write(&procpar, text).unwrap();
    let c = spec_from_path(&t.0).unwrap().choices;
    let lines = |list: &[spex_conv::model::ValueChoice]| -> Vec<String> {
        list.iter()
            .map(|c| format!("{:.3} {}", c.value, c.source))
            .collect()
    };
    assert_eq!(
        lines(&c.sw_hz),
        ["8000.000 sw", "2000.000 sw1", "3000.000 sw2"]
    );
    let obs: Vec<_> = (c.obs_mhz.iter())
        .map(|c| (c.source.as_str(), c.value, c.nucleus.as_str()))
        .collect();
    assert_eq!(
        obs,
        [
            ("(sfrq) H1", 599.8945, "H1"),
            ("(dfrq) N15", 60.7899, "N15"),
            ("(dfrq2) C13", 150.846, "C13"),
        ]
    );
    assert_eq!(
        lines(&c.car_ppm),
        [
            "4.773 (sfrq) H1/H2O",
            "56.087 (dfrq) N15 from H1 4.773ppm",
            "23.401 (dfrq2) C13 from H1 4.773ppm",
            "5.000 (tof/sfrq+5) H1",
        ]
    );
}
