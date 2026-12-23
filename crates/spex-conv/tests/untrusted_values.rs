//! Text from data files, the form or the API must not add a command or an
//! argument to `fid.com`.
//!
//! The scripts that spex does write are run with csh, on converters that
//! only record their arguments; with `SPEX_NMRPIPE=1` (and `NMRBASE`,
//! default `/softwares/nmrpipe`) also on NMRPipe's own. The exit status says
//! nothing here: a job with a command hidden in it can succeed. The tests
//! look for the file such a command would leave.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use spex_conv::model::VendorOptions;
use spex_conv::parsers::delta::{DeltaParam, synthetic_jdf};
use spex_conv::{ConvError, ConversionSpec, emit_fid_com, spec_from_path};

/// What a hidden command would create.
const MARKER: &str = "MARKER";

/// Values that mean something to csh, or that a converter would take for an
/// option.
const HOSTILE: &[&str] = &[
    "a;touch MARKER;b",
    "a|touch MARKER",
    "a&touch MARKER&",
    "a<MARKER",
    "a>MARKER",
    "a`touch MARKER`",
    "a$HOME",
    "a$status",
    "a!b",
    "!touch",
    "a*",
    "a?",
    "a[b]",
    "a{b,c}",
    "~root",
    "a'b",
    "a\"b",
    "a\\",
    "a\\\ntouch MARKER",
    "a\ntouch MARKER\n",
    "a\rb",
    "a\0b",
    "a b",
    "a\tb",
    "a#b",
    "a(b)",
    "-a",
    "",
];

struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Self {
        let p = std::env::temp_dir().join(format!("spex-untrusted-{tag}-{}", std::process::id()));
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

fn data(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/data")
        .join(name)
}

/// The pseudo-3D series: its script also has the output name in backticks.
fn series() -> ConversionSpec {
    let spec = spec_from_path(&data("bruker_t1_pseudo3d")).unwrap();
    assert!(spec.tau_list.is_some());
    emit_fid_com(&spec).unwrap();
    spec
}

/// The field and value of a refusal.
fn refused(spec: &ConversionSpec) -> (String, String) {
    match emit_fid_com(spec) {
        Err(ConvError::Refused { field, value, .. }) => (field, value),
        other => panic!("not refused: {other:?}"),
    }
}

#[test]
fn labels_filter_values_and_output_are_refused_by_name() {
    for bad in HOSTILE {
        for (i, axis) in ["X", "Y", "Z"].iter().enumerate() {
            let mut spec = series();
            spec.dims[i].label = bad.to_string();
            assert_eq!(
                refused(&spec),
                (format!("{axis} axis label"), bad.to_string())
            );
        }
        for field in ["DECIM", "DSPFVS", "GRPDLY"] {
            let mut spec = series();
            let VendorOptions::Bruker(o) = &mut spec.options else {
                unreachable!()
            };
            let df = o.digital_filter.as_mut().unwrap();
            *match field {
                "DECIM" => &mut df.decim,
                "DSPFVS" => &mut df.dspfvs,
                _ => &mut df.grpdly,
            } = bad.to_string();
            assert_eq!(refused(&spec), (field.into(), bad.to_string()));
        }
        let mut spec = series();
        spec.output = bad.to_string();
        assert_eq!(refused(&spec), ("Output name".into(), bad.to_string()));
    }
}

#[test]
fn filter_values_are_finite_numbers_kept_as_written() {
    let with = |v: &str| {
        let mut spec = series();
        let VendorOptions::Bruker(o) = &mut spec.options else {
            unreachable!()
        };
        o.digital_filter.as_mut().unwrap().grpdly = v.into();
        spec
    };
    for good in ["-1", "0", "67.9841766357422", "6.80E+01", "+3."] {
        let script = emit_fid_com(&with(good)).unwrap();
        assert!(
            script.contains(&format!(" -grpdly {good}  \\\n")),
            "{script}"
        );
    }
    for bad in ["nan", "inf", "-infinity", "1e999", "0x10", "1 2"] {
        assert_eq!(refused(&with(bad)).1, bad);
    }
}

#[test]
fn output_is_a_plain_path_with_number_fields() {
    let with = |v: &str| {
        let mut spec = series();
        spec.output = v.into();
        spec
    };
    for good in [
        "./fid/test%03d.fid",
        "./fid/test%02d%03d.fid",
        "/data/2026-12-23/a_b+c%d.fid",
        "./données/t%03d.fid",
    ] {
        let script = emit_fid_com(&with(good)).unwrap();
        assert!(
            script.contains(&format!("nmrPrintf {good} $i`")),
            "{script}"
        );
    }
    for bad in [
        "%s.fid", "%n", "%", "%%", "a%3d", "a%-3d", "a%0999d", "a%03", "a%03d;b", "a%0*d",
    ] {
        assert_eq!(refused(&with(bad)).1, bad);
    }
}

#[test]
fn a_long_value_is_cut_in_the_message() {
    let mut spec = series();
    spec.dims[1].label = ";".repeat(100_000);
    let message = emit_fid_com(&spec).unwrap_err().to_string();
    assert!(message.starts_with("Y axis label \";;;"), "{message}");
    assert!(message.len() < 400, "{}", message.len());
}

// ---------------------------------------------------------------------------
// Crafted data files. The parsers write a proton-like label, one with an `h`
// in it, as HN: the commands here have none.

/// A copy of a reference data set with one text replaced in one file.
fn crafted(t: &TempDir, name: &str, file: &str, from: &str, to: &str) -> ConversionSpec {
    for e in std::fs::read_dir(data(name)).unwrap() {
        let e = e.unwrap();
        std::fs::copy(e.path(), t.0.join(e.file_name())).unwrap();
    }
    let text = std::fs::read_to_string(t.0.join(file)).unwrap();
    assert!(text.contains(from), "{file} has no {from:?}");
    std::fs::write(t.0.join(file), text.replacen(from, to, 1)).unwrap();
    spec_from_path(&t.0).unwrap()
}

/// The line of a JCAMP file that starts with `##$name=`.
fn jcamp_line(name: &str, file: &str, param: &str) -> String {
    let text = std::fs::read_to_string(data(name).join(file)).unwrap();
    text.lines()
        .find(|l| l.starts_with(&format!("##${param}=")))
        .unwrap()
        .to_string()
}

#[test]
fn bruker_files_cannot_add_commands() {
    let name = "bruker_t1_pseudo3d";
    let t = TempDir::new("bruker");
    for (file, param, field) in [
        ("acqus", "NUC1", "X axis label"),
        ("acqus", "DSPFVS", "DSPFVS"),
        ("acqus", "GRPDLY", "GRPDLY"),
    ] {
        let line = jcamp_line(name, file, param);
        for bad in [
            "1`cp acqus MARKER`",
            "1;cp acqus MARKER;",
            "1 -out x",
            "$cwd",
            "a!b",
        ] {
            let value = if param == "NUC1" {
                format!("<{bad}>")
            } else {
                bad.to_string()
            };
            let spec = crafted(&t, name, file, &line, &format!("##${param}= {value}"));
            let (f, v) = refused(&spec);
            assert_eq!(f, field);
            assert!(v.starts_with(bad), "{v}");
        }
    }
    // DECIM is read as a number, so other text never gets as far as the
    // script. The filter settings then go missing, which the notes say.
    let line = jcamp_line(name, "acqus", "DECIM");
    for bad in ["1`cp acqus MARKER`", "nan", "inf"] {
        let spec = crafted(&t, name, "acqus", &line, &format!("##$DECIM= {bad}"));
        let script = emit_fid_com(&spec).unwrap();
        assert!(
            !script.contains("-AMX") && !script.contains(MARKER),
            "{script}"
        );
        assert!(
            spec.notes
                .iter()
                .any(|n| n.contains("DECIM") && n.contains(bad)),
            "{:?}",
            spec.notes
        );
    }
}

/// A Varian `fid` of `records` empty traces.
fn varian_fid(path: &Path, records: i32, np: i32) {
    let mut b = Vec::new();
    for v in [records, 1, np, 4, np * 4, np * 4 + 28] {
        b.extend(v.to_be_bytes());
    }
    b.extend([0, 0, 0, 0x0D, 0, 0, 0, 1]);
    b.resize(32 + records as usize * (28 + np as usize * 4), 0);
    std::fs::write(path, b).unwrap();
}

#[test]
fn varian_files_cannot_add_commands() {
    let name = "varian_3d_ref";
    let t = TempDir::new("varian");
    varian_fid(&t.0.join("fid"), 2048, 1024);
    let procpar = std::fs::read_to_string(data(name).join("procpar")).unwrap();
    for (param, field) in [
        ("tn", "X axis label"),
        ("dn", "Y axis label"),
        ("dn2", "Z axis label"),
    ] {
        let at = procpar
            .lines()
            .position(|l| l.starts_with(&format!("{param} ")))
            .unwrap();
        for bad in ["`cp fid MARKER`", ";cp fid MARKER;", "$cwd", "N -out x"] {
            // The value is on the line after the parameter's name.
            let lines: Vec<String> = procpar
                .lines()
                .enumerate()
                .map(|(i, l)| match i == at + 1 {
                    true => format!("1 \"{bad}\""),
                    false => l.to_string(),
                })
                .collect();
            std::fs::write(t.0.join("procpar"), lines.join("\n") + "\n").unwrap();
            let spec = spec_from_path(&t.0).unwrap();
            assert_eq!(refused(&spec), (field.into(), bad.into()));
        }
    }
}

const JDF_AXIS: (u32, i8, &str, f64) = (1024, 3, "1H", 399.78);

/// A 1D JEOL file with a ramp for data.
fn jdf(title: &str, domain: Option<&str>) -> Vec<u8> {
    let mut params = vec![
        ("X_SWEEP", DeltaParam::Float(6000.0)),
        ("X_FREQ", DeltaParam::Float(399.78e6)),
        ("X_OFFSET", DeltaParam::Float(5.0)),
    ];
    if let Some(d) = domain {
        params.push(("X_DOMAIN", DeltaParam::Str(d.into())));
    }
    let mut b = synthetic_jdf(
        false,
        &[(JDF_AXIS.0, JDF_AXIS.1, title, JDF_AXIS.3)],
        &params,
    );
    // The length of the data and of the file, which delta2pipe needs.
    let (start, data) = (b.len() as u64, 8 * u64::from(JDF_AXIS.0));
    b[1288..1296].copy_from_slice(&data.to_be_bytes());
    b[1320..1328].copy_from_slice(&(start + data).to_be_bytes());
    b.extend((0..2 * JDF_AXIS.0).flat_map(|i| (i as f32).to_le_bytes()));
    b
}

#[test]
fn jeol_files_cannot_add_commands() {
    let t = TempDir::new("jeol");
    let file = t.0.join("a.jdf");
    for bad in [
        "`touch MARKER`",
        ";touch MARKER;",
        "1H -out x",
        "$HOME",
        "a!b",
    ] {
        for (title, domain) in [(bad, None), ("1H", Some(bad))] {
            std::fs::write(&file, jdf(title, domain)).unwrap();
            let spec = spec_from_path(&file).unwrap();
            assert_eq!(refused(&spec), ("X axis label".into(), bad.into()));
        }
    }
}

// ---------------------------------------------------------------------------
// File names, which are quoted, not refused.

/// Names that a folder can hold.
const FILE_NAMES: &[&str] = &[
    "my data.jdf",
    "a;touch MARKER;.jdf",
    "a`touch MARKER`.jdf",
    "a|touch MARKER.jdf",
    "a&touch MARKER&.jdf",
    "a>MARKER.jdf",
    "$HOME $x.jdf",
    "it's \"b\".jdf",
    "a!b !! !t.jdf",
    "a*?[b]{c,d}.jdf",
    "back\\slash\\!.jdf",
    "end.jdf\\",
    "données #1 (2).jdf",
];

/// Runs `fid.com` in `dir` with csh; `setup` goes before it.
fn run(dir: &Path, script: &str, setup: &str) -> bool {
    std::fs::write(dir.join("fid.com"), script).unwrap();
    let status = Command::new("/bin/csh")
        .args(["-f", "-c", &format!("{setup}; csh -f ./fid.com")])
        .current_dir(dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .unwrap();
    status.success()
}

#[cfg(unix)]
#[test]
fn any_file_name_reaches_the_converter_as_one_argument() {
    use std::os::unix::fs::PermissionsExt;
    if !Path::new("/bin/csh").exists() {
        eprintln!("skipped: no /bin/csh");
        return;
    }
    let t = TempDir::new("argv");
    let bin = t.0.join("bin");
    std::fs::create_dir(&bin).unwrap();
    let tool = bin.join("delta2pipe");
    std::fs::write(&tool, "#!/bin/sh\nprintf '%s\\0' \"$@\" > argv\n").unwrap();
    std::fs::set_permissions(&tool, std::fs::Permissions::from_mode(0o755)).unwrap();
    let setup = format!("setenv PATH {}:/usr/bin:/bin", bin.display());

    let argv = |name: &str| -> Vec<String> {
        let file = t.0.join(name);
        std::fs::write(&file, jdf("1H", None)).unwrap();
        let script = emit_fid_com(&spec_from_path(&file).unwrap()).unwrap();
        assert!(run(&t.0, &script, &setup), "{name}: {script}");
        assert!(!t.0.join(MARKER).exists(), "{name}: a command ran");
        let argv = std::fs::read_to_string(t.0.join("argv")).unwrap();
        std::fs::remove_file(t.0.join("argv")).unwrap();
        argv.split_terminator('\0').map(String::from).collect()
    };
    let plain = argv("plain.jdf");
    assert_eq!(plain[..3], ["-verb", "-in", "./plain.jdf"]);
    for name in FILE_NAMES {
        let mut expected = plain.clone();
        expected[2] = format!("./{name}");
        assert_eq!(argv(name), expected);
    }

    let mut spec = spec_from_path(&t.0.join("plain.jdf")).unwrap();
    for bad in ["a\nb.jdf", "a\rb.jdf", "-a.jdf", ""] {
        spec.input = bad.into();
        assert_eq!(refused(&spec), ("Input name".into(), bad.into()));
    }
}

/// The same with `delta2pipe`: a file converts whatever its name, to the
/// same FID.
#[test]
fn nmrpipe_converts_jeol_files_with_any_name() {
    if std::env::var("SPEX_NMRPIPE").as_deref() != Ok("1") {
        eprintln!("skipped: set SPEX_NMRPIPE=1");
        return;
    }
    let base = std::env::var("NMRBASE").unwrap_or_else(|_| "/softwares/nmrpipe".into());
    let setup = format!("source {base}/com/nmrInit.linux239_64.com");
    let t = TempDir::new("delta2pipe");
    let convert = |name: &str| {
        let file = t.0.join(name);
        std::fs::write(&file, jdf("1H", None)).unwrap();
        let script = emit_fid_com(&spec_from_path(&file).unwrap()).unwrap();
        assert!(run(&t.0, &script, &setup), "{name}: {script}");
        assert!(!t.0.join(MARKER).exists(), "{name}: a command ran");
        let fid = std::fs::read(t.0.join("test.fid")).unwrap_or_else(|e| panic!("{name}: {e}"));
        std::fs::remove_file(t.0.join("test.fid")).unwrap();
        fid
    };
    let plain = convert("plain.jdf");
    assert!(plain.len() > 2048, "{} bytes", plain.len());
    for name in FILE_NAMES {
        assert!(convert(name) == plain, "{name} converts differently");
    }
}
