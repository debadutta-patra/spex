//! `proc_script` against scripts NMRPipe's `basicFT2.com` / `basicFT3.com`
//! wrote for the `drb2d1` HSQC and HNCO (see `tests/data/proc_script/README.md`).
//!
//! For each fixture: the defaults from the FID header, edited the way the
//! `basicFT` command line did, emit the same script apart from comments;
//! and `parse` then `emit` gives the fixture back.

use std::path::PathBuf;

use spex_core::fdata::{FdataHeader, PhysicalAxis};
use spex_runner::proc_script::{
    self, AutoPhaseArgs, AutoPhaseMode, Baseline, Extract, FidInfo, FtOptions, LinearPrediction,
    Phase, ProcParams, Window, ZfMode,
};

fn data(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/data/proc_script")
        .join(name)
}

fn read(name: &str) -> String {
    std::fs::read_to_string(data(name)).unwrap()
}

/// [`FidInfo`] from a saved 2048-byte FID header.
fn info(hdr: &str) -> FidInfo {
    let bytes = std::fs::read(data(hdr)).unwrap();
    let h = FdataHeader::parse(&bytes).unwrap();
    FidInfo {
        ndim: h.dim_count(),
        x_label: h.label(PhysicalAxis::X).unwrap(),
    }
}

/// The script without comment lines, and with blank lines collapsed.
fn code(text: &str) -> String {
    let mut out: Vec<&str> = Vec::new();
    for line in text.lines() {
        if line.trim_start().starts_with('#') {
            continue;
        }
        if line.trim().is_empty() && out.last().is_none_or(|l| l.trim().is_empty()) {
            continue;
        }
        out.push(line.trim_end());
    }
    while out.last().is_some_and(|l| l.is_empty()) {
        out.pop();
    }
    out.join("\n")
}

fn check(fixture: &str, params: &ProcParams) {
    let text = read(fixture);
    let emitted = proc_script::emit(params).unwrap();
    assert_eq!(code(&emitted), code(&text), "{fixture}: emit");

    let parsed = proc_script::parse(&text).unwrap_or_else(|| panic!("{fixture}: parse"));
    let again = proc_script::emit(&parsed).unwrap();
    assert_eq!(code(&again), code(&text), "{fixture}: parse, emit");
    assert_eq!(
        proc_script::parse(&again),
        Some(parsed.clone()),
        "{fixture}"
    );

    // Same parameters apart from `Auto` first-point scales, which parse
    // reads back as the value written.
    let mut resolved = params.clone();
    for a in [
        Some(&mut resolved.x),
        Some(&mut resolved.y),
        resolved.z.as_mut(),
    ]
    .into_iter()
    .flatten()
    {
        a.apod.c = Some(a.first_point_scale());
    }
    assert_eq!(parsed, resolved, "{fixture}: parameters");
}

fn hsqc() -> ProcParams {
    ProcParams::defaults(&info("hsqc_test.fid.hdr"), "test.fid").unwrap()
}

fn hnco() -> ProcParams {
    ProcParams::defaults(&info("hnco_test001.fid.hdr"), "fid/test%03d.fid").unwrap()
}

#[test]
fn headers_describe_the_data() {
    assert_eq!(
        info("hsqc_test.fid.hdr"),
        FidInfo {
            ndim: 2,
            x_label: "HN".into()
        }
    );
    assert_eq!(info("hsqc_h1.fid.hdr").x_label, "H1");
    assert_eq!(info("hnco_test001.fid.hdr").ndim, 3);
}

/// `basicFT2.com -in test.fid -out test.ft2`
#[test]
fn hsqc_defaults() {
    check("hsqc_default.com", &hsqc());
}

/// A non-1H direct-axis label: no SOL, `EXT 0% 100%`, no final POLY.
#[test]
fn hsqc_h1_label_defaults() {
    let mut p = ProcParams::defaults(&info("hsqc_h1.fid.hdr"), "h1.fid").unwrap();
    p.output = "h1.ft2".into();
    assert!(!p.x.sol && p.x.baseline.is_none());
    check("hsqc_h1.com", &p);
}

/// `-xP0 -98.0 -xZFARG zf=2,auto -yZFARG zf=2,auto -yFTARG alt`
#[test]
fn hsqc_phased() {
    let mut p = hsqc();
    p.x.p0 = Phase::Value("-98.0".into());
    p.x.zf.count = 2;
    p.y.zf.count = 2;
    p.y.ft.alt = true;
    check("hsqc_phased.com", &p);
}

/// `-xAPOD GM -xQ1 5 -xQ2 10 -xQ3 0.1 -yGOFF 0.1 -yP1 -180
///  -yFTARG neg,alt -yLP fb,ord=8`
#[test]
fn hsqc_gm_window_lp_and_auto_c() {
    let mut p = hsqc();
    p.x.apod.window = Window::Gm;
    (p.x.apod.q1, p.x.apod.q2, p.x.apod.q3) = ("5".into(), "10".into(), "0.1".into());
    p.y.apod.goff = "0.1".into();
    p.y.p1 = "-180".into();
    p.y.ft = FtOptions {
        neg: true,
        alt: true,
        auto: false,
    };
    p.y.lp = Some(LinearPrediction {
        fb: true,
        pred: None,
        ord: Some(8),
    });
    assert_eq!(p.y.first_point_scale(), "1.0");
    check("hsqc_gm.com", &p);
}

/// `basicFT3.com -in fid/test%03d.fid -noclean`
#[test]
fn hnco_defaults() {
    let p = hnco();
    assert_eq!(p.intermediate.as_deref(), Some("ft2/test%05d.ft2"));
    check("hnco_default.com", &p);
}

/// `-xP0 92.0 -x/y/zZFARG zf=2,auto -zFTARG alt -yLP fb -zP1 360 -yz
///  -xEXTX1 5% -noclean`
#[test]
fn hnco_lp_exchange_and_z_baseline() {
    let mut p = hnco();
    p.x.p0 = Phase::Value("92.0".into());
    p.x.ext = Some(Extract {
        x1: "5%".into(),
        xn: "47%".into(),
        sw: true,
    });
    p.y.lp = Some(LinearPrediction {
        fb: true,
        ..Default::default()
    });
    let z = p.z.as_mut().unwrap();
    z.ft.alt = true;
    z.p1 = "360".into();
    // basicFT3.com adds `POLY -auto -ord 0` when P1 is near 360.
    z.baseline = Some(Baseline { ord: Some(0) });
    for a in [&mut p.x, &mut p.y, p.z.as_mut().unwrap()] {
        assert_eq!(a.zf.mode, ZfMode::Zf);
        a.zf.count = 2;
    }
    p.exchange_yz = true;
    check("hnco_lp.com", &p);
}

/// basicFT3.com without `-noclean` ends with `/bin/rm -rf ft2`; spex reads
/// that form too, and writes the `-noclean` form.
#[test]
fn hnco_cleanup_form_parses() {
    let text = read("hnco_default.com").replace("#\n# /bin/rm -rf ft2", "/bin/rm -rf ft2");
    assert!(text.contains("\n/bin/rm -rf ft2"));
    assert_eq!(
        proc_script::parse(&text).unwrap(),
        proc_script::parse(&read("hnco_default.com")).unwrap()
    );
    let other = text.replace("/bin/rm -rf ft2", "/bin/rm -rf ft");
    assert_eq!(proc_script::parse(&other), None);
}

// ------------------------------------------------------------ -xP0 Auto

/// What `parse` gives for an `-xP0 Auto` script: the options it read, all
/// defaults when the script wrote none.
fn auto(mut p: ProcParams, args: AutoPhaseArgs) -> ProcParams {
    p.x.p0 = Phase::Auto;
    p.autophase = Some(args);
    p
}

/// nmrDraw 12.6's own `nmr_ft.com` (Update Script with X P0 = Auto).
#[test]
fn hsqc_nmrdraw_auto() {
    let p = auto(hsqc(), AutoPhaseArgs::default());
    check("hsqc_nmrdraw_auto.com", &p);
    // `None` and all-default options write the same script.
    let mut bare = p.clone();
    bare.autophase = None;
    assert_eq!(
        proc_script::emit(&bare).unwrap(),
        proc_script::emit(&p).unwrap()
    );
}

/// `basicFT2.com -xP0 Auto -apOrd 1 -apArgs apMode=balance,apy1=120.0ppm,
///  apyn=114.0ppm,apBDX=0.2ppm,apxELB=2,apWindow=4%,apsx1=4.9ppm,
///  apsxn=4.6ppm,apxP0First=-180,apxP0Last=180 -yFTARG neg,alt -yP0 -90
///  -yP1 180`: Y's phase and FT flags reach `-apyP0 -apyP1 -apyFTARG`.
#[test]
fn hsqc_auto_args() {
    let mut p = auto(
        hsqc(),
        AutoPhaseArgs {
            ord: 1,
            mode: Some(AutoPhaseMode::Balance),
            y1: Some("120.0ppm".into()),
            yn: Some("114.0ppm".into()),
            bdx: Some("0.2ppm".into()),
            x_elb: Some("2".into()),
            window: Some("4%".into()),
            sx1: Some("4.9ppm".into()),
            sxn: Some("4.6ppm".into()),
            p0_first: Some("-180".into()),
            p0_last: Some("180".into()),
            ..Default::default()
        },
    );
    p.y.p0 = Phase::Value("-90".into());
    p.y.p1 = "180".into();
    p.y.ft = FtOptions {
        neg: true,
        alt: true,
        auto: false,
    };
    check("hsqc_auto_args.com", &p);
}

/// `basicFT3.com -in fid/test%03d.fid -xP0 Auto -noclean`: the 3D reference.
#[test]
fn hnco_auto() {
    check("hnco_auto.com", &auto(hnco(), AutoPhaseArgs::default()));
}

/// `-xP0 Auto -apOrd None -apzPlane 3 -noclean`: no temporary baseline
/// (`-apOrd -1`), XY plane 3.
#[test]
fn hnco_auto_plane() {
    let p = auto(
        hnco(),
        AutoPhaseArgs {
            ord: -1,
            plane: Some(3),
            ..Default::default()
        },
    );
    check("hnco_auto_z.com", &p);
}

/// `-xP0 Auto -apOrd 2 -apxz -apyPlane 7 -apArgs apMode=rms,apx1=10%,
///  apxn=40%,apbx1=9.5ppm,apbxn=9.0ppm,apxP0Step=0.5 -zFTARG alt -zP0 -90
///  -zP1 180 -xP1 10 -noclean`: the XZ plane, with Z's phase and FT flags.
#[test]
fn hnco_auto_xz() {
    let mut p = auto(
        hnco(),
        AutoPhaseArgs {
            ord: 2,
            mode: Some(AutoPhaseMode::Rms),
            x1: Some("10%".into()),
            xn: Some("40%".into()),
            bx1: Some("9.5ppm".into()),
            bxn: Some("9.0ppm".into()),
            p0_step: Some("0.5".into()),
            xz: true,
            plane: Some(7),
            ..Default::default()
        },
    );
    p.x.p1 = "10".into();
    let z = p.z.as_mut().unwrap();
    z.ft.alt = true;
    z.p0 = Phase::Value("-90".into());
    z.p1 = "180".into();
    check("hnco_auto_xz.com", &p);
}

/// `basicFT2.com -noverb` writes the `set xP0` line without the two
/// `nmrPrintf` lines; spex reads it, and writes them back.
#[test]
fn auto_without_printf_lines_parses() {
    let text = read("hsqc_nmrdraw_auto.com");
    let quiet: String = text
        .lines()
        .filter(|l| !l.starts_with("nmrPrintf"))
        .map(|l| format!("{l}\n"))
        .collect();
    assert_ne!(quiet, text);
    assert_eq!(proc_script::parse(&quiet), proc_script::parse(&text));
    // One line without the other is not basicFT's form.
    let half = text.replacen("nmrPrintf \"Auto-Phase ...\\n\\n\"", "", 1);
    assert_eq!(proc_script::parse(&half), None);
}
