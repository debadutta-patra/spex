//! nmrDraw's Auto-Process 1D (`p`, `P1-25`): the 1D slice on screen through
//! the `proc1d.com` macro.
//!
//! What nmrDraw 12.6 does (`NMRDRAW_BEHAVIOR.md` §6, and the strings of
//! `nmrdraw64.exe`): it writes the slice to `proc1D.dat`, runs `csh -f
//! proc1d.com axisName quadMode domain` from the working folder ("Using
//! local directory processing script"), else from `$NMRTXT` ("Using text
//! directory processing script"), with the slice on standard input, and
//! reads the processed slice back from its standard output. Macros may use
//! the variables nmrDraw defines in front of them:
//!
//! ```text
//! set XP0 = % 6.2f; set YP0 = % 6.2f; set ZP0 = % 6.2f; set AP0 = % 6.2f
//! set XP1 = % 6.2f; set YP1 = % 6.2f; set ZP1 = % 6.2f; set AP1 = % 6.2f
//! set INNAME  = %s
//! set OUTNAME = %s
//! ```
//!
//! NMRPipe's own `proc1d.com` reads `$1` (the axis label: `HN` gets `SOL`
//! and `EXT -x1 11ppm -xn 5.5ppm`) and `$3` (`Time` processes forward,
//! anything else runs the inverse chain). The values nmrDraw passes for
//! `$2` and for a frequency-domain `$3` were not observed; spex passes
//! `Complex`/`Real` and `Time`/`Freq`.
//!
//! spex's runner stages files rather than pipes, so the script it runs is
//! the macro with those `set` lines (and `set argv`) in front, and its
//! pipelines bound to `INNAME` and `OUTNAME` ([`ComScript::bind_stdio`]).
//! It runs as an ordinary job: programs are checked, the output is staged
//! and renamed (invariant 4).

use std::path::{Path, PathBuf};

use crate::RunnerError;
use crate::env::Toolchain;
use crate::script_ast::{ComScript, csh_quote};

/// The macro's name, in the working folder or NMRPipe's text directory.
pub const PROC1D_MACRO: &str = "proc1d.com";
/// The slice nmrDraw writes for the macro (its `INNAME`).
pub const PROC1D_INPUT: &str = "proc1D.dat";
/// The processed slice spex reads back (its `OUTNAME`).
pub const PROC1D_OUTPUT: &str = "proc1D.ft1";

/// NMRPipe's text directory (`$NMRTXT`): `$NMRBASE/nmrtxt`.
pub fn text_dir(tc: &Toolchain) -> PathBuf {
    tc.nmrbase().join("nmrtxt")
}

/// The macro nmrDraw would run from `folder`: a local `proc1d.com` first,
/// then the text directory's.
pub fn find_macro(folder: &Path, tc: Option<&Toolchain>) -> Option<PathBuf> {
    let local = folder.join(PROC1D_MACRO);
    if local.is_file() {
        return Some(local);
    }
    tc.map(|tc| text_dir(tc).join(PROC1D_MACRO))
        .filter(|p| p.is_file())
}

/// P0 and P1 of the X, Y, Z and A axes, as nmrDraw's phasing row holds them.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Proc1dPhases {
    pub p0: [f64; 4],
    pub p1: [f64; 4],
}

/// The macro's `$1 $2 $3`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Proc1dArgs {
    /// The slice axis's label (`HN`, `15N`, ...).
    pub axis: String,
    pub complex: bool,
    pub time_domain: bool,
}

impl Proc1dArgs {
    pub fn words(&self) -> [String; 3] {
        [
            self.axis.clone(),
            if self.complex { "Complex" } else { "Real" }.into(),
            if self.time_domain { "Time" } else { "Freq" }.into(),
        ]
    }
}

/// C's `% 6.2f`: a space for the sign of a non-negative value, width 6.
fn c_space_6_2(v: f64) -> String {
    let body = format!("{v:.2}");
    let signed = if body.starts_with('-') {
        body
    } else {
        format!(" {body}")
    };
    format!("{signed:>6}")
}

/// nmrDraw's variable lines (see the module doc), newline-terminated.
pub fn header_lines(phases: &Proc1dPhases, input: &str, output: &str) -> String {
    let row = |name: &str, v: &[f64; 4]| {
        ["X", "Y", "Z", "A"]
            .iter()
            .zip(v)
            .map(|(a, x)| format!("set {a}{name} = {}", c_space_6_2(*x)))
            .collect::<Vec<_>>()
            .join("; ")
    };
    format!(
        "{}\n{}\nset INNAME  = {}\nset OUTNAME = {}\n",
        row("P0", &phases.p0),
        row("P1", &phases.p1),
        csh_quote(input),
        csh_quote(output)
    )
}

/// Macro Edit's Macro Header, as nmrDraw writes it: the `#!` line and the
/// variables. Refuses names that cannot stand in a script.
pub fn macro_header(
    phases: &Proc1dPhases,
    input: &str,
    output: &str,
) -> Result<String, RunnerError> {
    if [input, output]
        .iter()
        .any(|n| n.is_empty() || n.chars().any(char::is_control))
    {
        return Err(RunnerError::Script(
            "the input and output need names without control characters".into(),
        ));
    }
    let lines = header_lines(phases, input, output);
    let (values, names) = lines.split_at(lines.find("set INNAME").unwrap_or(0));
    Ok(format!("#!/bin/csh\n\n{values}\n{names}"))
}

/// The script spex runs for Auto-Process 1D: nmrDraw's variables, the
/// macro's arguments, then the macro with its standard input and output
/// bound to `input` and `output`. Refuses a macro that runs a forbidden
/// program or has no `nmrPipe` pipeline to bind.
pub fn bind_macro(
    macro_text: &str,
    macro_name: &str,
    phases: &Proc1dPhases,
    args: &Proc1dArgs,
    input: &str,
    output: &str,
) -> Result<String, RunnerError> {
    let mut script = ComScript::parse(macro_text);
    if let Some(name) = script.forbidden_programs().first() {
        return Err(RunnerError::ForbiddenTool(name.clone()));
    }
    let (ins, outs) = script.bind_stdio(input, output);
    if ins == 0 || outs == 0 {
        return Err(RunnerError::Script(format!(
            "{macro_name} has no nmrPipe pipeline reading standard input and writing standard output"
        )));
    }
    let words: Vec<String> = args.words().iter().map(|w| csh_quote(w)).collect();
    Ok(format!(
        "#!/bin/csh -f\n\
         # spex Auto-Process 1D: {macro_name} {}\n\
         {}set argv = ( {} )\n\n{}",
        words.join(" "),
        header_lines(phases, input, output),
        words.join(" "),
        script.text()
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// NMRPipe's `$NMRTXT/proc1d.com` (2026), body as shipped.
    const NMRPIPE_PROC1D: &str = r#"#!/bin/csh -f

if ($3 == Time) then
   if ($1 == HN || $1 == HNx) then
      nmrPipe    -fn SOL -tty \
      | nmrPipe  -fn SP -off 0.5 -end 0.98 -pow 2 -c 0.5 \
      | nmrPipe  -fn ZF -auto \
      | nmrPipe  -fn FT -auto \
      | nmrPipe  -fn PS -hdr  \
      | nmrPipe  -fn EXT -x1 11ppm -xn 5.5ppm -sw \
        -tty -verb -inc 1
   else
      nmrPipe    -fn SP -off 0.5 -end 0.98 -pow 2 -c 1.0 -tty \
      | nmrPipe  -fn ZF -auto \
      | nmrPipe  -fn FT -auto \
      | nmrPipe  -fn PS -hdr  -tty -verb -inc 1
   endif
else
   nmrPipe    -fn HT -auto -tty    \
   | nmrPipe  -fn PS   -inv -hdr   \
   | nmrPipe  -fn FT   -inv        \
   | nmrPipe  -fn ZF   -inv        \
   | nmrPipe  -fn APOD -inv -hdr   \
     -tty -verb -inc 1
endif
"#;

    #[test]
    fn macro_header_is_nmrdraws() {
        let mut phases = Proc1dPhases::default();
        phases.p0[0] = -98.0;
        assert_eq!(
            macro_header(&phases, "./test.fid", "my out.ft2").unwrap(),
            "#!/bin/csh\n\n\
             set XP0 = -98.00; set YP0 =   0.00; set ZP0 =   0.00; set AP0 =   0.00\n\
             set XP1 =   0.00; set YP1 =   0.00; set ZP1 =   0.00; set AP1 =   0.00\n\n\
             set INNAME  = ./test.fid\nset OUTNAME = 'my out.ft2'\n"
        );
        assert!(macro_header(&phases, "a\nrm b", "c").is_err());
        assert!(macro_header(&phases, "a", "").is_err());
    }

    #[test]
    fn header_matches_nmrdraws_format() {
        let phases = Proc1dPhases {
            p0: [-98.0, 0.0, 180.0, 0.004],
            p1: [0.0, -1234.5, 0.0, 0.0],
        };
        assert_eq!(
            header_lines(&phases, "proc1D.dat", "proc1D.ft1"),
            "set XP0 = -98.00; set YP0 =   0.00; set ZP0 =  180.00; set AP0 =   0.00\n\
             set XP1 =   0.00; set YP1 = -1234.50; set ZP1 =   0.00; set AP1 =   0.00\n\
             set INNAME  = proc1D.dat\n\
             set OUTNAME = proc1D.ft1\n"
        );
    }

    #[test]
    fn binds_every_branch_of_nmrpipes_macro() {
        let args = Proc1dArgs {
            axis: "HN".into(),
            complex: true,
            time_domain: true,
        };
        let text = bind_macro(
            NMRPIPE_PROC1D,
            "proc1d.com",
            &Proc1dPhases::default(),
            &args,
            "proc1D.dat",
            "proc1D.ft1",
        )
        .unwrap();
        assert!(text.contains("set argv = ( HN Complex Time )\n"), "{text}");
        let script = ComScript::parse(&text);
        assert_eq!(script.outputs().len(), 3, "{text}");
        assert!(script.outputs().iter().all(|o| o.path == "proc1D.ft1"));
        assert!(
            text.contains("nmrPipe -in proc1D.dat    -fn SOL -tty"),
            "{text}"
        );
        assert!(
            text.contains("-tty -verb -inc 1 -ov -out proc1D.ft1\n   else"),
            "{text}"
        );
        // Comments and the rest of the macro are kept.
        assert!(text.contains(
            "-fn APOD -inv -hdr   \\\n     -tty -verb -inc 1 -ov -out proc1D.ft1\nendif\n"
        ));
    }

    #[test]
    fn refuses_macros_spex_cannot_run() {
        let args = Proc1dArgs {
            axis: "H1".into(),
            complex: false,
            time_domain: false,
        };
        let run = |m: &str| bind_macro(m, "proc1d.com", &Proc1dPhases::default(), &args, "a", "b");
        assert!(matches!(
            run("nmrWish -f x.tcl\nnmrPipe -fn FT\n"),
            Err(RunnerError::ForbiddenTool(_))
        ));
        assert!(matches!(run("echo hello\n"), Err(RunnerError::Script(_))));
    }

    #[test]
    fn a_local_macro_comes_first() {
        let dir = std::env::temp_dir().join(format!("spex-proc1d-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(find_macro(&dir, None), None);
        std::fs::write(dir.join(PROC1D_MACRO), "nmrPipe -fn FT\n").unwrap();
        assert_eq!(find_macro(&dir, None), Some(dir.join(PROC1D_MACRO)));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
