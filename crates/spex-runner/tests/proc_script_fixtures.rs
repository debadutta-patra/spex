//! `proc_script` against scripts NMRPipe's `basicFT1.com` to `basicFT4.com`
//! wrote for the `drb2d1` HSQC and HNCO (see `tests/data/proc_script/README.md`).
//!
//! For each fixture: the defaults from the FID header, edited the way the
//! `basicFT` command line did, emit the same script apart from comments;
//! and `parse` then `emit` gives the fixture back.

use std::path::PathBuf;

use spex_core::fdata::{FdataHeader, PhysicalAxis};
use spex_runner::proc_script::{
    self, AutoPhaseArgs, AutoPhaseMode, Baseline, Extract, FidInfo, FtOptions, LinearPrediction,
    LpMode, Phase, PlaneAxes, ProcParams, Solvent, Window, XyPlane, ZfMode,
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
        td: Vec::new(),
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
        resolved.y.as_mut(),
        resolved.z.as_mut(),
        resolved.a.as_mut(),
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
            x_label: "HN".into(),
            td: Vec::new(),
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
    assert!(p.x.sol == Solvent::None && p.x.baseline.is_none());
    check("hsqc_h1.com", &p);
}

/// `-xP0 -98.0 -xZFARG zf=2,auto -yZFARG zf=2,auto -yFTARG alt`
#[test]
fn hsqc_phased() {
    let mut p = hsqc();
    p.x.p0 = Phase::Value("-98.0".into());
    p.x.zf.count = 2;
    let y = p.y.as_mut().unwrap();
    y.zf.count = 2;
    y.ft.alt = true;
    check("hsqc_phased.com", &p);
}

/// `-xAPOD GM -xQ1 5 -xQ2 10 -xQ3 0.1 -yGOFF 0.1 -yP1 -180
///  -yFTARG neg,alt -yLP fb,ord=8`
#[test]
fn hsqc_gm_window_lp_and_auto_c() {
    let mut p = hsqc();
    p.x.apod.window = Window::Gm;
    (p.x.apod.q1, p.x.apod.q2, p.x.apod.q3) = ("5".into(), "10".into(), "0.1".into());
    let y = p.y.as_mut().unwrap();
    y.apod.goff = "0.1".into();
    y.p1 = "-180".into();
    y.ft = FtOptions {
        neg: true,
        alt: true,
        auto: false,
    };
    y.lp = Some(LinearPrediction {
        mode: Some(LpMode::Fb),
        pred: None,
        ord: Some(8),
    });
    assert_eq!(y.first_point_scale(), "1.0");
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
    p.y.as_mut().unwrap().lp = Some(LinearPrediction {
        mode: Some(LpMode::Fb),
        ..Default::default()
    });
    let z = p.z.as_mut().unwrap();
    z.ft.alt = true;
    z.p1 = "360".into();
    // basicFT3.com adds `POLY -auto -ord 0` when P1 is near 360.
    z.baseline = Some(Baseline { ord: Some(0) });
    for a in [&mut p.x, p.y.as_mut().unwrap(), p.z.as_mut().unwrap()] {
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
    let y = p.y.as_mut().unwrap();
    y.p0 = Phase::Value("-90".into());
    y.p1 = "180".into();
    y.ft = FtOptions {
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

// ------------------------------------------------- 1D, 4D and pseudo-3D (P1-23)

fn one_d() -> ProcParams {
    ProcParams::defaults(&info("h1d_test.fid.hdr"), "test.fid").unwrap()
}

fn four_d() -> ProcParams {
    ProcParams::defaults(&info("h4d_test001001.fid.hdr"), "fid/test%03d%03d.fid").unwrap()
}

#[test]
fn new_headers_describe_the_data() {
    assert_eq!(info("h1d_test.fid.hdr").ndim, 1);
    assert_eq!(info("h4d_test001001.fid.hdr").ndim, 4);
}

/// `basicFT1.com -in test.fid -out test.ft1`
#[test]
fn h1d_defaults() {
    let p = one_d();
    assert!(p.y.is_none());
    assert_eq!(p.x.apod.q2, "0.5");
    check("h1d_default.com", &p);
}

/// `-xSOL POLY,time -xBASEARG NULL -xFTARG neg -xC1 1.0 -xAPOD EM -xQ1 2`
#[test]
fn h1d_options() {
    let mut p = one_d();
    p.x.sol = Solvent::PolyTime;
    p.x.baseline = None;
    p.x.ft.neg = true;
    p.x.apod.c = Some("1.0".into());
    p.x.apod.window = Window::Em;
    p.x.apod.q1 = "2".into();
    check("h1d_opts.com", &p);
}

/// `basicFT1.com -xP0 Auto`: `-apxELB` (the X ELB) and `-apWindow 2%`
/// written always, in basicFT1's order.
#[test]
fn h1d_auto() {
    check("h1d_auto.com", &auto(one_d(), AutoPhaseArgs::default()));
}

/// `-xP0 Auto -apOrd 2 -apWindow 4% -apxELB 3 -apArgs apMode=rms,
///  apx1=10ppm,apxn=6ppm`
#[test]
fn h1d_auto_args() {
    let p = auto(
        one_d(),
        AutoPhaseArgs {
            ord: 2,
            mode: Some(AutoPhaseMode::Rms),
            x1: Some("10ppm".into()),
            xn: Some("6ppm".into()),
            x_elb: Some("3".into()),
            window: Some("4%".into()),
            ..Default::default()
        },
    );
    check("h1d_auto_args.com", &p);
}

/// `basicFT4.com -in fid/test%03d%03d.fid -noclean`
#[test]
fn h4d_defaults() {
    let p = four_d();
    assert_eq!(p.intermediate.as_deref(), Some("ft3/test%05d.ft3"));
    assert_eq!(p.output, "ft/test%04d.ft4");
    check("h4d_default.com", &p);
}

/// Without `-noclean` the script ends with `/bin/rm -rf ft3`.
#[test]
fn h4d_cleanup_form_parses() {
    assert_eq!(
        proc_script::parse(&read("h4d_clean.com")),
        proc_script::parse(&read("h4d_default.com"))
    );
}

/// `-yLP fb -zLP fb,ord=8 -aLP fb`
#[test]
fn h4d_lp() {
    let mut p = four_d();
    let fb = |ord| {
        Some(LinearPrediction {
            mode: Some(LpMode::Fb),
            pred: None,
            ord,
        })
    };
    p.y.as_mut().unwrap().lp = fb(None);
    p.z.as_mut().unwrap().lp = fb(Some(8));
    p.a.as_mut().unwrap().lp = fb(None);
    check("h4d_lp.com", &p);
}

/// `-ya -yFTARG neg,alt -aP1 180`
#[test]
fn h4d_exchange_ya() {
    let mut p = four_d();
    p.exchange_ya = true;
    let y = p.y.as_mut().unwrap();
    y.ft.neg = true;
    y.ft.alt = true;
    p.a.as_mut().unwrap().p1 = "180".into();
    check("h4d_ya.com", &p);
}

/// `-yz`
#[test]
fn h4d_exchange_yz() {
    let mut p = four_d();
    p.exchange_yz = true;
    check("h4d_yz.com", &p);
}

/// `-yBASEARG POLY,auto,ord=1 -zBASEARG POLY,auto,ord=0
///  -aBASEARG POLY,auto,ord=2 -xBASEARG NULL`
#[test]
fn h4d_baselines() {
    let mut p = four_d();
    p.x.baseline = None;
    p.y.as_mut().unwrap().baseline = Some(Baseline { ord: Some(1) });
    p.z.as_mut().unwrap().baseline = Some(Baseline { ord: Some(0) });
    p.a.as_mut().unwrap().baseline = Some(Baseline { ord: Some(2) });
    check("h4d_base.com", &p);
}

/// `basicFT4.com -xP0 Auto`
#[test]
fn h4d_auto() {
    check("h4d_auto.com", &auto(four_d(), AutoPhaseArgs::default()));
}

/// `-xP0 Auto -apOrd 1 -zPlane 2 -aPlane 3 -apArgs apMode=rms -zLP fb`
#[test]
fn h4d_auto_planes() {
    let mut p = auto(
        four_d(),
        AutoPhaseArgs {
            ord: 1,
            mode: Some(AutoPhaseMode::Rms),
            plane: Some(2),
            a_plane: Some(3),
            ..Default::default()
        },
    );
    p.z.as_mut().unwrap().lp = Some(LinearPrediction {
        mode: Some(LpMode::Fb),
        ..Default::default()
    });
    check("h4d_auto_planes.com", &p);
}

/// `basicFT2.com -in fid/test%03d.fid -pseudo3D`, with the `copyTau.com`
/// header copy at the end (spec §5.7); a script without it reads the same.
#[test]
fn hnco_pseudo3d() {
    let p =
        ProcParams::pseudo3d_defaults(&info("hnco_test001.fid.hdr"), "fid/test%03d.fid").unwrap();
    assert!(p.pseudo3d && p.z.is_none());
    assert_eq!(p.output, "ft/test%03d.ft2");
    check("hnco_pseudo3d.com", &p);
    let text = read("hnco_pseudo3d.com");
    assert!(text.contains("\ncopyTau.com fid/test%03d.fid ft/test%03d.ft2 -noverb -all\n"));
    let without: String = text
        .lines()
        .filter(|l| !l.starts_with("copyTau.com"))
        .map(|l| format!("{l}\n"))
        .collect();
    assert_eq!(proc_script::parse(&text), proc_script::parse(&without));
    // Another file in the copyTau.com line is not basicFT2's form.
    let other = text.replace("copyTau.com fid/test%03d.fid", "copyTau.com fid/x%03d.fid");
    assert_eq!(proc_script::parse(&other), None);
}

/// `basicFT2.com -xy` on the HNCO plane series: the 2D defaults (from the
/// first plane's header) reading the plane `ext_xy.com` copies out. NMRPipe
/// names the scratch FID `tmp<pid>.fid`, so each check takes the fixture's.
fn hnco_xy(fixture: &str) -> ProcParams {
    let mut p =
        ProcParams::xy_plane_defaults(&info("hnco_test001.fid.hdr"), "fid/test%03d.fid").unwrap();
    let text = read(fixture);
    let temp = text
        .lines()
        .find_map(|l| l.strip_prefix("ext_xy.com fid/test%03d.fid "))
        .and_then(|l| l.split_whitespace().next())
        .unwrap();
    p.xy_plane.as_mut().unwrap().temp = temp.into();
    p
}

/// `basicFT2.com -in fid/test%03d.fid -xy`
#[test]
fn hnco_xy_defaults() {
    let p = hnco_xy("hnco_xy.com");
    assert_eq!(p.output, "test.ft2");
    assert_eq!(p.pipeline_input().len(), "tmp136156.fid".len());
    check("hnco_xy.com", &p);
    // spex's own scratch name.
    let mine =
        ProcParams::xy_plane_defaults(&info("hnco_test001.fid.hdr"), "fid/test%03d.fid").unwrap();
    let emitted = proc_script::emit(&mine).unwrap();
    assert!(emitted.contains("\next_xy.com fid/test%03d.fid tmp_xy.fid 1 1\n"));
    assert!(emitted.starts_with("#!/bin/csh\n\n#\n# Generated by spex in basicFT2.com -xy form."));
}

/// `-xy -zPlane 3 -xP0 92.0 -out xy.ft2`
#[test]
fn hnco_xy_z3() {
    let mut p = hnco_xy("hnco_xy_z3.com");
    p.output = "xy.ft2".into();
    p.xy_plane.as_mut().unwrap().z = 3;
    p.x.p0 = Phase::Value("92.0".into());
    check("hnco_xy_z3.com", &p);
}

/// `-xy -noclean`: no clean-up of the scratch FID.
#[test]
fn hnco_xy_noclean() {
    let mut p = hnco_xy("hnco_xy_noclean.com");
    p.xy_plane.as_mut().unwrap().clean = false;
    check("hnco_xy_noclean.com", &p);
}

/// `-xy -tmpPrefix xyplane -yFTARG alt`
#[test]
fn hnco_xy_tmp_prefix() {
    let mut p = hnco_xy("hnco_xy_tmp.com");
    assert_eq!(p.pipeline_input(), "xyplane.fid");
    p.y.as_mut().unwrap().ft.alt = true;
    check("hnco_xy_tmp.com", &p);
}

/// `-xy -xP0 Auto`: the auto-phase reads the scratch FID; and with
/// `-zPlane 3 -apOrd 1`, basicFT2.com passes `-apzPlane 3` on.
#[test]
fn hnco_xy_auto() {
    let p = auto(hnco_xy("hnco_xy_auto.com"), AutoPhaseArgs::default());
    check("hnco_xy_auto.com", &p);

    let mut p = auto(
        hnco_xy("hnco_xy_z3_auto.com"),
        AutoPhaseArgs {
            ord: 1,
            ..Default::default()
        },
    );
    p.xy_plane.as_mut().unwrap().z = 3;
    check("hnco_xy_z3_auto.com", &p);
    let text = read("hnco_xy_z3_auto.com");
    // The plane and the auto-phase call must agree.
    assert_eq!(proc_script::parse(&text.replace("-apzPlane 3 ", "")), None);
    assert_eq!(
        proc_script::parse(&text.replace("tmp165004.fid 3 1", "tmp165004.fid 5 1")),
        None
    );
}

/// A plane of `axes` from `hdr` and `input`, with the fixture's scratch
/// name.
fn plane(hdr: &str, input: &str, axes: PlaneAxes, fixture: &str) -> ProcParams {
    let mut p = ProcParams::plane_defaults(&info(hdr), input, axes).unwrap();
    let text = read(fixture);
    let prefix = format!("{} {input} ", axes.script());
    let temp = text
        .lines()
        .find_map(|l| l.strip_prefix(prefix.as_str()))
        .and_then(|l| l.split_whitespace().next())
        .unwrap();
    p.xy_plane.as_mut().unwrap().temp = temp.into();
    p
}

/// P1-31: `basicFT2.com -xz` and `-xa` (`ext_xz.com IN T Y A`, `ext_xa.com
/// IN T Y Z`; with `-xP0 Auto`, `-apzPlane`/`-apaPlane` as for `-xy`).
#[test]
fn hnco_xz_and_h4d_xa() {
    // basicFT2.com -in fid/test%03d.fid -xz
    let p = plane(
        "hnco_test001.fid.hdr",
        "fid/test%03d.fid",
        PlaneAxes::Xz,
        "hnco_xz.com",
    );
    check("hnco_xz.com", &p);
    // -xz -yPlane 2 -xP0 Auto
    let mut p = auto(
        plane(
            "hnco_test001.fid.hdr",
            "fid/test%03d.fid",
            PlaneAxes::Xz,
            "hnco_xz_y2_auto.com",
        ),
        AutoPhaseArgs::default(),
    );
    p.xy_plane.as_mut().unwrap().y = 2;
    check("hnco_xz_y2_auto.com", &p);
    // -xz -yPlane 3 -noclean
    let mut p = plane(
        "hnco_test001.fid.hdr",
        "fid/test%03d.fid",
        PlaneAxes::Xz,
        "hnco_xz_y3.com",
    );
    let xy = p.xy_plane.as_mut().unwrap();
    (xy.y, xy.clean) = (3, false);
    check("hnco_xz_y3.com", &p);
    // 4D: -xa -yPlane 2 -zPlane 3
    let four = "fid/test%03d%03d.fid";
    let mut p = plane("h4d_test001001.fid.hdr", four, PlaneAxes::Xa, "h4d_xa.com");
    let xy = p.xy_plane.as_mut().unwrap();
    (xy.y, xy.z) = (2, 3);
    check("h4d_xa.com", &p);
    // 4D: -xz -yPlane 3 -aPlane 2 -xP0 Auto
    let mut p = auto(
        plane(
            "h4d_test001001.fid.hdr",
            four,
            PlaneAxes::Xz,
            "h4d_xz_auto.com",
        ),
        AutoPhaseArgs::default(),
    );
    let xy = p.xy_plane.as_mut().unwrap();
    (xy.y, xy.a) = (3, 2);
    check("h4d_xz_auto.com", &p);

    // An XA plane needs 4D; a coordinate the plane does not have stays 1.
    assert!(
        ProcParams::plane_defaults(
            &info("hnco_test001.fid.hdr"),
            "fid/test%03d.fid",
            PlaneAxes::Xa
        )
        .is_err()
    );
    let mut p = plane(
        "hnco_test001.fid.hdr",
        "fid/test%03d.fid",
        PlaneAxes::Xz,
        "hnco_xz.com",
    );
    p.xy_plane.as_mut().unwrap().z = 2;
    assert!(proc_script::emit(&p).is_err());
    let mut p =
        ProcParams::xy_plane_defaults(&info("hnco_test001.fid.hdr"), "fid/test%03d.fid").unwrap();
    p.xy_plane.as_mut().unwrap().y = 2;
    assert!(proc_script::emit(&p).is_err());
}

/// What the plane model does not cover: inputs that are not plane series,
/// and broken forms.
#[test]
fn xy_plane_limits() {
    let text = read("hnco_xy.com");
    // The pipeline must read the plane ext_xy.com wrote.
    let other = text.replace("nmrPipe -in tmp136156.fid", "nmrPipe -in other.fid");
    assert_eq!(proc_script::parse(&other), None);
    // An ext_xy.com line anywhere else is not basicFT2's form.
    let late = format!("{text}\next_xy.com fid/test%03d.fid x.fid 1 1\n");
    assert_eq!(proc_script::parse(&late), None);

    let hnco = info("hnco_test001.fid.hdr");
    assert!(ProcParams::xy_plane_defaults(&hnco, "test.fid").is_err());
    assert!(ProcParams::xy_plane_defaults(&hsqc_info(), "test.fid").is_err());
    let mut p = ProcParams::xy_plane_defaults(&hnco, "fid/test%03d.fid").unwrap();
    p.xy_plane.as_mut().unwrap().a = 2; // a 4D coordinate on 3D data
    assert!(proc_script::emit(&p).is_err());
    let mut p = ProcParams::xy_plane_defaults(&hnco, "fid/test%03d.fid").unwrap();
    p.xy_plane.as_mut().unwrap().z = 0;
    assert!(proc_script::emit(&p).is_err());
    let mut p = ProcParams::xy_plane_defaults(&hnco, "fid/test%03d.fid").unwrap();
    p.input = "test.fid".into(); // single-file 3D: readROI
    assert!(proc_script::emit(&p).is_err());
    // 4D plane series: both coordinates on the ext_xy.com line.
    let four = FidInfo {
        ndim: 4,
        x_label: "HN".into(),
        td: Vec::new(),
    };
    assert!(ProcParams::xy_plane_defaults(&four, "fid/test%03d.fid").is_err());
    let mut p = ProcParams::xy_plane_defaults(&four, "fid/test%03d%03d.fid").unwrap();
    *p.xy_plane.as_mut().unwrap() = XyPlane {
        z: 2,
        a: 3,
        ..XyPlane::first()
    };
    let p = auto(p, AutoPhaseArgs::default());
    let emitted = proc_script::emit(&p).unwrap();
    assert!(emitted.contains("\next_xy.com fid/test%03d%03d.fid tmp_xy.fid 2 3\n"));
    assert!(emitted.contains("basicAutoPhase.com -in tmp_xy.fid -apzPlane 2 -apaPlane 3 "));
    assert_eq!(proc_script::parse(&emitted), Some(resolved(&p)));
}

fn hsqc_info() -> FidInfo {
    info("hsqc_test.fid.hdr")
}

/// `p` with `Auto` first-point scales written out, as `parse` reads them.
fn resolved(p: &ProcParams) -> ProcParams {
    let mut r = p.clone();
    for a in [Some(&mut r.x), r.y.as_mut(), r.z.as_mut(), r.a.as_mut()]
        .into_iter()
        .flatten()
    {
        a.apod.c = Some(a.first_point_scale());
    }
    r
}

/// `basicFT2.com -pseudo3D -xP0 Auto`: `basicAutoPhase.com -pseudo3D`.
#[test]
fn hnco_pseudo3d_auto() {
    let p = auto(
        ProcParams::pseudo3d_defaults(&info("hnco_test001.fid.hdr"), "fid/test%03d.fid").unwrap(),
        AutoPhaseArgs::default(),
    );
    let emitted = proc_script::emit(&p).unwrap();
    assert!(emitted.contains("basicAutoPhase.com -pseudo3D -in fid/test%03d.fid -apxP1"));
    let text = read("hnco_pseudo3d_auto.com");
    let parsed = proc_script::parse(&text).unwrap();
    assert!(parsed.pseudo3d && parsed.x.p0.is_auto());
    assert_eq!(code(&proc_script::emit(&parsed).unwrap()), code(&emitted));
}

/// The rest of `basicFT`'s `-xSOL` and `-yLP` modes, as nmrDraw passes them
/// (`tests/data/proc_parm/`): `POLY -time`, and `LP -f/-b/-ps90-180/-ps0-0`.
#[test]
fn nmrdraw_solvent_and_lp_modes() {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/data/proc_parm");
    let script = |name: &str| std::fs::read_to_string(dir.join(name)).unwrap();

    let p = proc_script::parse(&script("sol2_poly.com")).unwrap();
    assert_eq!(p.x.sol, Solvent::PolyTime);
    assert_eq!(
        code(&proc_script::emit(&p).unwrap()),
        code(&script("sol2_poly.com"))
    );

    for (name, mode, p0, p1) in [
        ("ylpm90_mode1.com", LpMode::F, "-90.0", "180.0"),
        ("ylpm90_mode2.com", LpMode::B, "-90.0", "180.0"),
        ("ylpm90_mode3.com", LpMode::Ps90_180, "-90.0", "180.0"),
        ("ylpmir_00.com", LpMode::Ps0_0, "0.0", "0.0"),
    ] {
        let text = script(name);
        let p = proc_script::parse(&text).unwrap_or_else(|| panic!("{name}"));
        let y = p.y.as_ref().unwrap();
        assert_eq!(y.lp.unwrap().mode, Some(mode), "{name}");
        assert_eq!(y.lp.unwrap().ord, Some(8), "{name}");
        assert_eq!((y.p0.text(), y.p1.as_str()), (p0, p1), "{name}");
        assert_eq!(code(&proc_script::emit(&p).unwrap()), code(&text), "{name}");
    }
}
