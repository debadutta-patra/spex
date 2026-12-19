//! NUS mode and NUS Resampling mode against nmrDraw 12.6's own files
//! (`fixtures/nmrdraw-probes-2026-12-19`, ticket `P1-32`): the parameter
//! file Save Parameters writes in NUS mode (`C4`), and the two scripts
//! Update Script writes in each mode (`C4`, `C5`).

use std::path::PathBuf;

use spex_core::fdata::{FdataHeader, PhysicalAxis, dim_indices};
use spex_runner::nus_script::{NusMethod, NusScript, ResampleCall};
use spex_runner::proc_parm::{self, NusParm, ProcParm};
use spex_runner::proc_script::{self, FidInfo, ProcParams};

fn probe(dir: &str, name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures/nmrdraw-probes-2026-12-19")
        .join(dir)
        .join(name)
}

fn read(dir: &str, name: &str) -> String {
    std::fs::read_to_string(probe(dir, name)).unwrap()
}

fn info(dir: &str, hdr: &str) -> FidInfo {
    let bytes = std::fs::read(probe(dir, hdr)).unwrap();
    let h = FdataHeader::parse(&bytes).unwrap();
    let td = [PhysicalAxis::Y, PhysicalAxis::Z, PhysicalAxis::A]
        .into_iter()
        .take(h.dim_count() - 1)
        .map(|a| h.get(dim_indices(h.dim_code(a).unwrap()).unwrap().apod) as u32)
        .collect();
    FidInfo {
        ndim: h.dim_count(),
        x_label: h.label(PhysicalAxis::X).unwrap(),
        td,
    }
}

/// Script lines without comments, blank runs, `proj3D.tcl` (ticket
/// `P1-24`) and basicFT3's clean-up (spex keeps the intermediate).
fn code(text: &str) -> String {
    let mut out: Vec<&str> = Vec::new();
    for line in text.lines() {
        let t = line.trim();
        if t.starts_with('#') || t.starts_with("proj3D.tcl") || t.starts_with("/bin/rm") {
            continue;
        }
        if t.is_empty() && out.last().is_none_or(|l| l.trim().is_empty()) {
            continue;
        }
        out.push(line.trim_end());
    }
    while out.last().is_some_and(|l| l.is_empty()) {
        out.pop();
    }
    out.join("\n")
}

/// nmrDraw's `nmr_nus.com` without its `proj3D.tcl` line.
fn without_proj(text: &str) -> String {
    text.lines()
        .filter(|l| !l.starts_with("proj3D.tcl"))
        .map(|l| format!("{l}\n"))
        .collect()
}

fn without_version(text: &str) -> Vec<&str> {
    text.lines().filter(|l| !l.starts_with("VERSION")).collect()
}

/// NUS mode on the HNCA (IST with Extrapolate on; RIST with it off): the
/// panel loaded from nmrDraw's file writes the file again, the FT script
/// and `nmr_nus.com` nmrDraw wrote with it.
#[test]
fn nus_mode_files_are_nmrdraws() {
    let info = info("nus-ist", "test001.fid.hdr");
    assert_eq!(info.ndim, 3);
    for (dir, method, extrapolate, output) in [
        ("nus-ist", NusMethod::Ist, true, "ist/test%03d.ft3"),
        (
            "nus-rist-noext",
            NusMethod::Rist,
            false,
            "rist_nonuszf/test%03d.ft3",
        ),
    ] {
        let text = read(dir, "procParm.txt");
        let parm = ProcParm::parse(&text).unwrap();
        let nus = NusParm::read(&parm).unwrap();
        assert_eq!(
            nus,
            NusParm {
                nus: true,
                method,
                script: "nmr_nus.com".into(),
                extrapolate,
            },
            "{dir}"
        );
        let load = proc_parm::params_from_parm(&parm, &info, "fid/test%03d.fid", false).unwrap();
        // The only note: NUS mode's FT script is the plain one.
        assert_eq!(load.notes.len(), 1, "{dir}: {:?}", load.notes);
        assert!(load.notes[0].starts_with("NUS mode"), "{:?}", load.notes);
        let p = load.params;
        assert_eq!(p.x.baseline.map(|b| b.ord), Some(Some(2)), "{dir}");

        // Save Parameters, from nothing and over the file itself.
        for base in [None, Some(&parm)] {
            let (mut again, notes) =
                proc_parm::parm_from_params(&p, &info, "nmr_ft.com", base).unwrap();
            assert!(notes.is_empty(), "{dir}: {notes:?}");
            nus.write(&mut again);
            assert_eq!(
                without_version(&again.to_text()),
                without_version(&text),
                "{dir}"
            );
        }

        // The FT script (basicFT3.com's form) and nmr_nus.com.
        assert_eq!(
            code(&proc_script::emit(&p).unwrap()),
            code(&read(dir, "nmr_ft.com")),
            "{dir}"
        );
        let script = NusScript {
            method,
            ndim: 3,
            input: "fid/test%03d.fid".into(),
            mask: Some("mask/test%03d.fid".into()),
            sample: None,
            output: output.into(),
            extrapolate,
            axis_args: proc_parm::basicft_args(&parm, &info, true).unwrap(),
            resample: None,
        };
        assert_eq!(NusScript::default_output(method, 3, extrapolate), output);
        let want = without_proj(&read(dir, "nmr_nus.com"));
        assert_eq!(script.emit().unwrap(), want, "{dir}");
        assert_eq!(NusScript::parse(&want), Some(script), "{dir}");
    }
}

fn resample() -> ResampleCall {
    ResampleCall {
        input: "test.fid".into(),
        sample: "nuslist_us".into(),
        output: "nus.fid".into(),
        mask: "mask.fid".into(),
    }
}

/// NUS Resampling mode on the drb2d1 HSQC with the panel's defaults: both
/// scripts start with nmrDraw's `resampleNMR.com` line, the FT script
/// processes `nus.fid`, and IST reconstructs it with the mask.
#[test]
fn resampling_mode_scripts_are_nmrdraws() {
    let info = info("rs-start", "test.fid.hdr");
    assert_eq!(info.ndim, 2);
    let mut p = ProcParams::defaults(&info, "test.fid").unwrap();
    p.output = "test.ft2".into();
    p.resample = Some(resample());
    let text = proc_script::emit(&p).unwrap();
    let want = read("rs-ist", "nmr_ft.com");
    assert_eq!(
        text.lines().take(2).collect::<Vec<_>>(),
        want.lines().take(2).collect::<Vec<_>>()
    );
    assert_eq!(code(&text), code(&want));
    assert_eq!(read("rs-ist-noext", "nmr_ft.com"), want);
    // Read back (the parsed form's `SP -c` is spelled out either way).
    let back = proc_script::parse(&want).unwrap();
    assert_eq!(proc_script::parse(&text), Some(back.clone()));
    assert_eq!(back.resample, p.resample);
    assert_eq!(back.input, "test.fid");

    let (parm, _) = proc_parm::parm_from_params(
        &ProcParams {
            resample: None,
            ..p.clone()
        },
        &info,
        "nmr_ft.com",
        None,
    )
    .unwrap();
    for (dir, extrapolate, output) in [
        ("rs-ist", true, "ist_us.ft2"),
        ("rs-ist-noext", false, "ist_nonuszf_us.ft2"),
    ] {
        assert_eq!(
            NusScript::resampled_output(NusMethod::Ist, 2, extrapolate),
            output
        );
        let script = NusScript {
            method: NusMethod::Ist,
            ndim: 2,
            input: "nus.fid".into(),
            mask: Some("mask.fid".into()),
            sample: None,
            output: output.into(),
            extrapolate,
            axis_args: proc_parm::basicft_args(&parm, &info, true).unwrap(),
            resample: Some(resample()),
        };
        let want = read(dir, "nmr_nus.com");
        assert_eq!(script.emit().unwrap(), want, "{dir}");
        assert_eq!(NusScript::parse(&want), Some(script), "{dir}");
    }
}

/// What the resampling line accepts.
#[test]
fn resampling_line_is_checked() {
    let info = info("rs-start", "test.fid.hdr");
    let mut p = ProcParams::defaults(&info, "test.fid").unwrap();
    p.output = "test.ft2".into();
    for bad in [
        ResampleCall {
            input: "other.fid".into(),
            ..resample()
        },
        ResampleCall {
            output: "test.ft2".into(),
            ..resample()
        },
        ResampleCall {
            mask: "nus.fid".into(),
            ..resample()
        },
        ResampleCall {
            sample: "-x".into(),
            ..resample()
        },
    ] {
        p.resample = Some(bad.clone());
        assert!(proc_script::emit(&p).is_err(), "{bad:?}");
    }
    // A 3D example of the 3D default, by the same rule.
    assert_eq!(
        NusScript::resampled_output(NusMethod::Ist, 3, false),
        "ist_nonuszf_us/test%03d.ft3"
    );
}
