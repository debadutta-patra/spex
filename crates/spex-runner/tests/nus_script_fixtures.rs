//! NUS-style extrapolation scripts (ticket `P1-28`) against nmrDraw's own
//! (`tests/data/proc_parm/extrap1`, `extrap2`) and `basicFT2/3.com -list`
//! listings (`tests/data/nus/basicft_list/`).

use std::path::PathBuf;

use spex_core::fdata::{FdataHeader, PhysicalAxis};
use spex_runner::nus_script::NusMethod;
use spex_runner::proc_parm::{self, ProcParm};
use spex_runner::proc_script::{self, FidInfo, IST_ESTIMATE_2D};

fn read(rel: &str) -> String {
    std::fs::read_to_string(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("tests/data")
            .join(rel),
    )
    .unwrap()
}

fn hsqc() -> FidInfo {
    let path =
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/data/proc_script/hsqc_test.fid.hdr");
    let h = FdataHeader::parse(&std::fs::read(path).unwrap()).unwrap();
    FidInfo {
        ndim: h.dim_count(),
        x_label: h.label(PhysicalAxis::X).unwrap(),
        td: vec![HSQC_Y_TD],
    }
}

/// Code lines: no comments, blank runs, clean-up (`foreach … end`, `rm`),
/// continuation lines joined, `-append` dropped, and nmrDraw's
/// `tmp<pid>.ft2` read as spex's estimate name.
fn code(text: &str) -> String {
    let joined = text.replace("\\\n", " ");
    let mut out: Vec<String> = Vec::new();
    let mut in_loop = false;
    for line in joined.lines() {
        let t = line.trim();
        if t.starts_with("foreach") {
            in_loop = true;
        }
        let skip = in_loop || t.starts_with('#') || t.starts_with("/bin/rm") || t.is_empty();
        if t == "end" {
            in_loop = false;
        }
        if skip {
            continue;
        }
        let words: Vec<String> = t
            .split_whitespace()
            .filter(|w| *w != "-append")
            .map(|w| {
                if w.starts_with("tmp") && w.ends_with(".ft2") {
                    IST_ESTIMATE_2D.to_string()
                } else {
                    w.to_string()
                }
            })
            .collect();
        out.push(words.join(" "));
    }
    out.join("\n")
}

#[test]
fn nmrdraw_ist_and_rist_extrapolation() {
    for (name, method) in [("extrap1", NusMethod::Ist), ("extrap2", NusMethod::Rist)] {
        let parm = ProcParm::parse(&read(&format!("proc_parm/{name}.procParm.txt"))).unwrap();
        let load = proc_parm::params_from_parm(&parm, &hsqc(), "test.fid", false).unwrap();
        assert!(load.notes.is_empty(), "{name}: {:?}", load.notes);
        let p = &load.params;
        let e = p.extrap.as_ref().unwrap();
        assert_eq!(e.method, method);
        assert_eq!(e.args, ["-xEXTX1", "3%", "-xEXTXN", "47%"]);
        assert_eq!(p.output, format!("{}.ft2", method.stem()));
        assert_eq!(proc_parm::extrap_args(p, &hsqc()).unwrap(), e.args);

        let theirs = read(&format!("proc_parm/{name}.com"));
        let ours = proc_script::emit(p).unwrap();
        assert_eq!(code(&ours), code(&theirs), "{name}\n{ours}");
        // Read back (with the first-point scale made explicit): the same
        // script, and the same extrapolation.
        for text in [&theirs, &ours] {
            let back = proc_script::parse(text).unwrap();
            assert_eq!(back.extrap, p.extrap, "{name}");
            assert_eq!(proc_script::emit(&back).unwrap(), ours, "{name}");
        }

        // Saved again: the same file.
        let (again, _) =
            proc_parm::parm_from_params(p, &hsqc(), "nmr_ft.com", Some(&parm)).unwrap();
        assert_eq!(again.to_text(), parm.to_text());
    }
}

#[test]
fn other_methods_are_noted_and_left_as_plain_ft() {
    for name in ["extrap4", "extrap5", "extrap6"] {
        let parm = ProcParm::parse(&read(&format!("proc_parm/{name}.procParm.txt"))).unwrap();
        let load = proc_parm::params_from_parm(&parm, &hsqc(), "test.fid", false).unwrap();
        assert!(load.params.extrap.is_none());
        assert!(
            load.notes
                .iter()
                .any(|n| n.contains("IST, RIST and SMILE only")),
            "{name}"
        );
    }
}

/// `NDAPOD` of the HSQC's Y axis (256 complex increments).
const HSQC_Y_TD: u32 = 256;

#[test]
fn nmrdraw_smile_extrapolation() {
    let parm = ProcParm::parse(&read("proc_parm/extrap3.procParm.txt")).unwrap();
    let load = proc_parm::params_from_parm(&parm, &hsqc(), "test.fid", false).unwrap();
    assert!(load.notes.is_empty(), "{:?}", load.notes);
    let mut p = load.params;
    assert_eq!(p.output, "smile.ft2");
    let e = p.extrap.as_ref().unwrap();
    assert_eq!(
        (e.method, e.td.as_slice()),
        (NusMethod::Smile, &[HSQC_Y_TD][..])
    );
    assert_eq!(e.smile_t(), [512]);

    let theirs = read("proc_parm/extrap3.com");
    let ours = proc_script::emit(&p).unwrap();
    assert_eq!(code(&ours), code(&theirs), "\n{ours}");
    for text in [&theirs, &ours] {
        let back = proc_script::parse(text).expect("SMILE form read back");
        assert_eq!(proc_script::emit(&back).unwrap(), ours);
        assert_eq!(back.extrap.as_ref().unwrap().smile_t(), [512]);
    }
    let (again, _) = proc_parm::parm_from_params(&p, &hsqc(), "nmr_ft.com", Some(&parm)).unwrap();
    assert_eq!(again.to_text(), parm.to_text());

    // -yNUSZF zf=2 doubles SMILE's size once more.
    p.extrap.as_mut().unwrap().y_zf = Some(2);
    assert!(proc_script::emit(&p).unwrap().contains("-xT 1024 "));
}

#[test]
fn basicft_listings_read_back_and_are_written_again() {
    let cases = [
        ("ft2_ist", NusMethod::Ist, None, None, &[][..]),
        ("ft2_rist", NusMethod::Rist, None, None, &[]),
        ("ft2_ist_zf2", NusMethod::Ist, Some(2), None, &[]),
        (
            "p2_ist",
            NusMethod::Ist,
            None,
            None,
            &[
                "-xP1", "-3", "-yP0", "-90", "-yP1", "180", "-yFTARG", "neg", "-yQ1", "0.42",
            ],
        ),
        ("ft3_ist", NusMethod::Ist, None, None, &[]),
        ("ft3_rist", NusMethod::Rist, None, None, &[]),
        ("ft3_ist_zf", NusMethod::Ist, Some(2), Some(0), &[]),
    ];
    for (name, method, y_zf, z_zf, args) in cases {
        let text = read(&format!("nus/basicft_list/{name}.com"));
        let p = proc_script::parse(&text).unwrap_or_else(|| panic!("{name}: not read"));
        let e = p.extrap.as_ref().unwrap();
        assert_eq!((e.method, e.y_zf, e.z_zf), (method, y_zf, z_zf), "{name}");
        assert_eq!(e.args, args, "{name}");
        let ours = proc_script::emit(&p).unwrap();
        assert_eq!(code(&ours), code(&text), "{name}\n{ours}");
        assert_eq!(proc_script::parse(&ours).as_ref(), Some(&p), "{name}");
    }
    // The SMILE form: `-xT`/`-yT` read as NDAPOD with the default zf=1.
    for (name, td) in [("ft2_smile", &[256][..]), ("ft3_smile", &[32, 64])] {
        let text = read(&format!("nus/basicft_list/{name}.com"));
        let p = proc_script::parse(&text).unwrap_or_else(|| panic!("{name}: not read"));
        let e = p.extrap.as_ref().unwrap();
        assert_eq!(
            (e.method, e.td.as_slice()),
            (NusMethod::Smile, td),
            "{name}"
        );
        assert!(e.args.is_empty());
        let ours = proc_script::emit(&p).unwrap();
        assert_eq!(code(&ours), code(&text), "{name}\n{ours}");
        assert_eq!(proc_script::parse(&ours).as_ref(), Some(&p), "{name}");
    }
}
