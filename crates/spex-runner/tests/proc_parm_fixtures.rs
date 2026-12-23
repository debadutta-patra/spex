//! `proc_parm` against nmrDraw 12.6's own parameter files and scripts
//! (`tests/data/proc_parm/README.md`): one Save Parameters and one Update
//! Script per menu choice, on the `drb2d1` HSQC (as `HN` and as `H1`), its
//! first FID row (1D) and the HNCO (3D).
//!
//! For each pair: the file read and written again is byte for byte the
//! same, and the panel loaded from it emits the script nmrDraw wrote.

use std::path::PathBuf;

use spex_core::fdata::{FdataHeader, PhysicalAxis, dim_indices};
use spex_runner::proc_parm::{self, ProcParm};
use spex_runner::proc_script::{self, FidInfo, LpMode, Phase, Solvent};

fn dir(sub: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/data")
        .join(sub)
}

fn read(sub: &str, name: &str) -> String {
    std::fs::read_to_string(dir(sub).join(name)).unwrap()
}

fn info(hdr: &str) -> FidInfo {
    let bytes = std::fs::read(dir("proc_script").join(hdr)).unwrap();
    let h = FdataHeader::parse(&bytes).unwrap();
    // NDAPOD of the indirect axes, as the service reads them.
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

/// The data each probe ran on: FID header and the `-in` nmrDraw passed.
fn data_for(name: &str) -> (FidInfo, &'static str) {
    if name.starts_with("h1_") {
        (info("hsqc_h1.fid.hdr"), "test.fid")
    } else if name.starts_with("hnco_") {
        (info("hnco_test001.fid.hdr"), "fid/test%03d.fid")
    } else if name.starts_with("d1_") {
        (info("h1d_test.fid.hdr"), "test.fid")
    } else {
        (info("hsqc_test.fid.hdr"), "test.fid")
    }
}

/// Script lines without comments, blank runs, nmrDraw's `proj3D.tcl` line
/// (ticket `P1-24`) and basicFT3's clean-up (spex keeps the intermediate).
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

/// Probe names that have both a parameter file and nmrDraw's script.
fn pairs() -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(dir("proc_parm"))
        .unwrap()
        .filter_map(|e| {
            let n = e.unwrap().file_name().into_string().unwrap();
            n.strip_suffix(".procParm.txt").map(str::to_string)
        })
        .filter(|n| dir("proc_parm").join(format!("{n}.com")).is_file())
        .collect();
    names.sort();
    names
}

#[test]
fn the_probe_set_is_complete() {
    let names = pairs();
    assert!(names.len() >= 40, "{names:?}");
    for want in [
        "sol0_auto",
        "xbase5",
        "ylpm90_mode3",
        "yft_negalt",
        "extrap6",
        "hnco_yz",
    ] {
        assert!(names.iter().any(|n| n == want), "{want}");
    }
}

/// nmrDraw's own file (Save Parameters with the panel's defaults).
#[test]
fn nmrdraw_file_round_trips_byte_for_byte() {
    let text = read("proc_script", "hsqc_nmrdraw_procParm.txt");
    let parm = ProcParm::parse(&text).unwrap();
    assert_eq!(parm.to_text(), text);
    assert_eq!(parm.entries().count(), 72);

    let info = info("hsqc_test.fid.hdr");
    let load = proc_parm::params_from_parm(&parm, &info, "test.fid", false).unwrap();
    assert_eq!(load.ft_script.as_deref(), Some("nmr_ft.com"));
    assert!(load.notes.is_empty(), "{:?}", load.notes);
    // Written back over itself, and from nothing.
    let (again, notes) =
        proc_parm::parm_from_params(&load.params, &info, "nmr_ft.com", Some(&parm)).unwrap();
    assert_eq!(again.to_text(), text);
    assert!(notes.is_empty());
    let (fresh, _) = proc_parm::parm_from_params(&load.params, &info, "nmr_ft.com", None).unwrap();
    assert_eq!(fresh.to_text(), text);
}

/// The panel loaded from nmrDraw's file emits nmrDraw's script: with the
/// defaults, and with X P0 set to Auto (`hsqc_nmrdraw_auto.com`).
#[test]
fn nmrdraw_file_gives_nmrdraws_script() {
    let text = read("proc_script", "hsqc_nmrdraw_procParm.txt");
    let parm = ProcParm::parse(&text).unwrap();
    let info = info("hsqc_test.fid.hdr");
    let mut p = proc_parm::params_from_parm(&parm, &info, "test.fid", false)
        .unwrap()
        .params;
    assert_eq!(
        code(&proc_script::emit(&p).unwrap()),
        code(&read("proc_parm", "sol1_sol.com"))
    );
    p.x.p0 = Phase::Auto;
    assert_eq!(
        code(&proc_script::emit(&p).unwrap()),
        code(&read("proc_script", "hsqc_nmrdraw_auto.com"))
    );
}

/// Where spex differs from nmrDraw on purpose, by probe name.
fn expected_difference(name: &str) -> Option<&'static str> {
    match name {
        // nmrDraw passes no -xSOL for None, so its HN script keeps SOL.
        "sol3_none" => Some("SOL"),
        // NUS-style extrapolation: nmrDraw's IST/RIST script removes its
        // temporary tmp<pid>.ft2 (`tests/nus_script_fixtures.rs` compares
        // them without that); hmsIST, NESTA and MaxEnt are not written by
        // spex. SMILE (extrap3) is nmrDraw's script.
        "extrap1" | "extrap2" | "extrap4" | "extrap5" | "extrap6" => Some("NUS"),
        // Other Options (-scaleTo 100) add basicFT's rescale.com step.
        "aux_options" => Some("Other Options"),
        // A hand-made file with yBASE_VAL set: nmrDraw's 2D panel has no Y
        // baseline menu and ignores the key; spex applies it.
        "readback" => Some("Y baseline"),
        _ => None,
    }
}

#[test]
fn every_probe_file_round_trips_and_gives_nmrdraws_script() {
    let mut failures = Vec::new();
    for name in pairs() {
        let text = read("proc_parm", &format!("{name}.procParm.txt"));
        let parm = ProcParm::parse(&text).unwrap();
        assert_eq!(parm.to_text(), text, "{name}: text");
        let (info, input) = data_for(&name);
        let load = proc_parm::params_from_parm(&parm, &info, input, false)
            .unwrap_or_else(|e| panic!("{name}: {e}"));

        let ft = load.ft_script.clone().unwrap();
        let (again, _) =
            proc_parm::parm_from_params(&load.params, &info, &ft, Some(&parm)).unwrap();
        if again.to_text() != text {
            failures.push(format!("{name}: written back differs"));
        }

        let script = read("proc_parm", &format!("{name}.com"));
        let emitted = proc_script::emit(&load.params).unwrap();
        let same = code(&emitted) == code(&script);
        match (expected_difference(&name), same) {
            (None, false) => failures.push(format!(
                "{name}: script differs\n--- spex\n{}\n--- nmrDraw\n{}",
                code(&emitted),
                code(&script)
            )),
            (Some(why), true) => failures.push(format!("{name}: expected a {why} difference")),
            _ => {}
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n\n"));
}

/// The parts of the menu table the scripts show.
#[test]
fn menu_entries_map_to_the_script() {
    let load = |name: &str| {
        let parm = ProcParm::parse(&read("proc_parm", &format!("{name}.procParm.txt"))).unwrap();
        let (info, input) = data_for(name);
        proc_parm::params_from_parm(&parm, &info, input, false).unwrap()
    };
    assert_eq!(load("sol2_poly").params.x.sol, Solvent::PolyTime);
    assert_eq!(load("sol3_none").params.x.sol, Solvent::None);
    assert_eq!(load("h1_sol").params.x.sol, Solvent::Sol);
    assert_eq!(load("xbase0").params.x.baseline, None);
    assert_eq!(load("xbase3").params.x.baseline.unwrap().ord, Some(2));
    // "Order 4" is plain POLY -auto on HN data, -ord 4 otherwise.
    assert_eq!(load("xbase5").params.x.baseline.unwrap().ord, None);
    assert_eq!(load("h1_base5").params.x.baseline.unwrap().ord, Some(4));
    let lp = |n: &str| load(n).params.y.unwrap().lp.unwrap().mode.unwrap();
    assert_eq!(lp("ylpm90_mode3"), LpMode::Ps90_180);
    assert_eq!(lp("ylpmir_900"), LpMode::Ps0_0);
    assert_eq!(load("ylp_fb").params.output, "lp.ft2");
    assert_eq!(load("hnco_zlp").params.output, "lp/test%03d.ft3");
    assert!(load("hnco_yz").params.exchange_yz);
    assert!(load("hnco_xauto").params.x.p0.is_auto());
    assert_eq!(load("readback").ft_script.as_deref(), Some("my_ft.com"));
    assert_eq!(load("extrap2").params.output, "rist.ft2");
    let smile = load("extrap3");
    assert!(smile.notes.is_empty(), "{:?}", smile.notes);
    assert_eq!(smile.params.output, "smile.ft2");
    assert_eq!(smile.params.extrap.unwrap().td, [256]);
    assert!(load("aux_options").notes[0].contains("-scaleTo 100"));
}

/// nmrDraw's `basicFT%d.com` command for each probe (`NAME.args`, without
/// Other Options, `-in/-out` and `-append -list -noexec`) is what `basicft_args` gives for
/// its parameter file.
#[test]
fn every_probe_gives_nmrdraws_basicft_flags() {
    let mut failures = Vec::new();
    for name in pairs() {
        let parm = ProcParm::parse(&read("proc_parm", &format!("{name}.procParm.txt"))).unwrap();
        let (info, _) = data_for(&name);
        let args = read("proc_parm", &format!("{name}.args"));
        let words: Vec<&str> = args.split_whitespace().collect();
        // Other Options come first (`basicFT2.com -scaleTo 100 -in …`).
        let after_out = words.iter().position(|w| *w == "-out").unwrap() + 2;
        let flags: Vec<String> = words[after_out..words.len() - 3]
            .iter()
            .map(|s| s.to_string())
            .collect();
        assert_eq!(&words[words.len() - 3..], ["-append", "-list", "-noexec"]);
        let ours = proc_parm::basicft_args(&parm, &info, false).unwrap();
        if ours != flags {
            failures.push(format!(
                "{name}:\n  spex    {}\n  nmrDraw {}",
                ours.join(" "),
                flags.join(" ")
            ));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
