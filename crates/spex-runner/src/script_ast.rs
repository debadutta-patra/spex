//! Line-preserving `.com` (csh) pipeline parser and patcher.
//!
//! The script is kept as its original text. Parsing records each word's
//! byte range, and every edit splices only the ranges it changes, so
//! comments, indentation, continuation backslashes and untouched commands
//! survive byte-for-byte.

pub use spex_core::csh::csh_quote;

use crate::RunnerError;
use crate::env::{FORBIDDEN_TOOLS, SCRIPT_TOOLS};

/// One shell word with its byte range in the script text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Token {
    /// Word value with quotes removed.
    pub value: String,
    pub start: usize,
    pub end: usize,
}

/// One program invocation in a pipeline.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Stage {
    pub program: Token,
    pub args: Vec<Token>,
}

impl Stage {
    /// Program name without directories.
    pub fn program_name(&self) -> &str {
        self.program
            .value
            .rsplit('/')
            .next()
            .unwrap_or(&self.program.value)
    }

    /// The word following `flag`, if any.
    pub fn flag_value(&self, flag: &str) -> Option<&Token> {
        let i = self.args.iter().position(|a| a.value == flag)?;
        self.args.get(i + 1)
    }

    /// Every argument that names a file this stage writes: `-out`, and for
    /// the Phase 3 tools that write without it (checked against their
    /// `-help`), `pcaNMR -score/-load/-pca/-res`, the redirect target of
    /// `pcaNMR` and `modelXY` (which report on stdout and stderr), and `imClassify`'s
    /// last argument.
    pub fn output_tokens(&self) -> Vec<&Token> {
        let mut out: Vec<&Token> = self.flag_value("-out").into_iter().collect();
        let program = self.program_name();
        if program == "pcaNMR" {
            out.extend(
                ["-score", "-load", "-pca", "-res"]
                    .iter()
                    .filter_map(|f| self.flag_value(f)),
            );
        }
        if matches!(program, "pcaNMR" | "modelXY") {
            out.extend(
                [">", ">>", ">&", ">>&"]
                    .iter()
                    .filter_map(|f| self.flag_value(f)),
            );
        }
        if program == "imClassify" {
            out.extend(self.args.last());
        }
        out
    }

    pub fn has_flag(&self, flag: &str) -> bool {
        self.args.iter().any(|a| a.value == flag)
    }

    /// `-fn` name for `nmrPipe` stages.
    pub fn fn_name(&self) -> Option<&str> {
        if self.program_name() != "nmrPipe" {
            return None;
        }
        self.flag_value("-fn").map(|t| t.value.as_str())
    }
}

/// Stages joined by `|`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pipeline {
    pub stages: Vec<Stage>,
}

/// A `PS` stage and the original dimension it phases.
#[derive(Debug, Clone, PartialEq)]
pub struct PsRef {
    pub pipeline: usize,
    pub stage: usize,
    /// Original data dimension (0 = X as acquired, 1 = Y, ...), tracked
    /// through `TP`/`YTP`/`ZTP`/`ATP` transposes and `xyz2pipe -x|-y|-z|-a`.
    pub dim: usize,
    pub p0: Option<f64>,
    pub p1: Option<f64>,
}

/// An `-out` target.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OutputRef {
    pub pipeline: usize,
    pub stage: usize,
    pub path: String,
}

/// Parsed `.com` script.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ComScript {
    text: String,
    pipelines: Vec<Pipeline>,
}

#[derive(Debug, PartialEq)]
enum Lex {
    Word(Token),
    Pipe,
    Sep,
}

fn lex(text: &str) -> Vec<Lex> {
    let b = text.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < b.len() {
        let c = b[i];
        match c {
            b'\\' if b.get(i + 1) == Some(&b'\n') => i += 2,
            b'\\' if b.get(i + 1) == Some(&b'\r') && b.get(i + 2) == Some(&b'\n') => i += 3,
            b' ' | b'\t' | b'\r' => i += 1,
            b'\n' | b';' => {
                out.push(Lex::Sep);
                i += 1;
            }
            b'#' => {
                while i < b.len() && b[i] != b'\n' {
                    i += 1;
                }
            }
            b'|' => {
                if b.get(i + 1) == Some(&b'|') {
                    out.push(Lex::Sep);
                    i += 2;
                } else {
                    out.push(Lex::Pipe);
                    i += if b.get(i + 1) == Some(&b'&') { 2 } else { 1 };
                }
            }
            b'&' if b.get(i + 1) == Some(&b'&') => {
                out.push(Lex::Sep);
                i += 2;
            }
            _ => {
                let start = i;
                let mut value = Vec::new();
                while i < b.len() {
                    let c = b[i];
                    if matches!(c, b' ' | b'\t' | b'\r' | b'\n' | b';' | b'|') {
                        break;
                    }
                    if c == b'\\' && matches!(b.get(i + 1), Some(b'\n')) {
                        break;
                    }
                    if c == b'\'' || c == b'"' {
                        let q = c;
                        i += 1;
                        while i < b.len() && b[i] != q {
                            value.push(b[i]);
                            i += 1;
                        }
                        i += 1;
                        continue;
                    }
                    if c == b'\\' && i + 1 < b.len() {
                        value.push(b[i + 1]);
                        i += 2;
                        continue;
                    }
                    value.push(c);
                    i += 1;
                }
                let end = i.min(b.len());
                out.push(Lex::Word(Token {
                    value: String::from_utf8_lossy(&value).into_owned(),
                    start,
                    end,
                }));
            }
        }
    }
    out
}

fn parse_pipelines(text: &str) -> Vec<Pipeline> {
    let mut pipelines = Vec::new();
    let mut stages: Vec<Stage> = Vec::new();
    let mut words: Vec<Token> = Vec::new();
    let end_stage = |words: &mut Vec<Token>, stages: &mut Vec<Stage>| {
        if !words.is_empty() {
            let mut it = words.drain(..);
            let program = it.next().unwrap();
            stages.push(Stage {
                program,
                args: it.collect(),
            });
        }
    };
    for l in lex(text) {
        match l {
            Lex::Word(t) => words.push(t),
            Lex::Pipe => end_stage(&mut words, &mut stages),
            Lex::Sep => {
                end_stage(&mut words, &mut stages);
                if !stages.is_empty() {
                    pipelines.push(Pipeline {
                        stages: std::mem::take(&mut stages),
                    });
                }
            }
        }
    }
    end_stage(&mut words, &mut stages);
    if !stages.is_empty() {
        pipelines.push(Pipeline { stages });
    }
    pipelines
}

/// Formats a phase value the way `spex_core::dsp::PsFlags` prints it:
/// rounded to 4 decimals, then the shortest decimal with at least one
/// fractional digit (`37.5`, `-112.0`, `0.1235`). `-0` prints as `0.0`.
pub fn fmt_phase(v: f64) -> String {
    const DECIMALS: i32 = 4; // spex_core::dsp::PS_DECIMALS
    let scale = 10f64.powi(DECIMALS);
    let r = (v * scale).round() / scale;
    let r = if r == 0.0 { 0.0 } else { r };
    let s = format!("{r}");
    if s.contains('.') || s.contains('e') || s.contains("inf") || s.contains("NaN") {
        s
    } else {
        format!("{s}.0")
    }
}

struct Splice {
    start: usize,
    end: usize,
    text: String,
}

/// Byte ranges of the commands inside `` `…` `` substitutions (outside
/// single quotes and comments), without the backticks.
fn backtick_spans(text: &str) -> Vec<(usize, usize)> {
    let b = text.as_bytes();
    let mut spans = Vec::new();
    let mut i = 0;
    let mut single = false;
    while i < b.len() {
        let c = b[i];
        match c {
            b'\\' => i += 1,
            b'\'' => single = !single,
            b'#' if !single && (i == 0 || b[i - 1].is_ascii_whitespace()) => {
                while i < b.len() && b[i] != b'\n' {
                    i += 1;
                }
            }
            b'`' if !single => {
                let start = i + 1;
                let mut j = start;
                while j < b.len() && b[j] != b'`' {
                    j += if b[j] == b'\\' { 2 } else { 1 };
                }
                if j >= b.len() {
                    break;
                }
                spans.push((start, j));
                i = j;
            }
            b'\n' => single = false,
            _ => {}
        }
        i += 1;
    }
    spans
}

fn shift(t: &mut Token, by: usize) {
    t.start += by;
    t.end += by;
}

impl ComScript {
    pub fn parse(text: &str) -> Self {
        ComScript {
            text: text.to_string(),
            pipelines: parse_pipelines(text),
        }
    }

    pub fn text(&self) -> &str {
        &self.text
    }

    pub fn pipelines(&self) -> &[Pipeline] {
        &self.pipelines
    }

    fn apply(&mut self, mut splices: Vec<Splice>) {
        splices.sort_by_key(|s| std::cmp::Reverse(s.start));
        for s in splices {
            self.text.replace_range(s.start..s.end, &s.text);
        }
        self.pipelines = parse_pipelines(&self.text);
    }

    /// Stages of the commands inside `` `…` `` substitutions (such as
    /// `set xP0 = (`basicAutoPhase.com …`)`), with byte ranges in this
    /// script's text.
    pub fn substituted_stages(&self) -> Vec<Stage> {
        let mut out = Vec::new();
        for (start, end) in backtick_spans(&self.text) {
            for p in parse_pipelines(&self.text[start..end]) {
                for mut s in p.stages {
                    shift(&mut s.program, start);
                    s.args.iter_mut().for_each(|t| shift(t, start));
                    out.push(s);
                }
            }
        }
        out
    }

    /// Every stage the script runs: its pipelines' and those inside
    /// substitutions.
    pub fn all_stages(&self) -> Vec<Stage> {
        let mut out: Vec<Stage> = self
            .pipelines
            .iter()
            .flat_map(|p| p.stages.iter().cloned())
            .collect();
        out.extend(self.substituted_stages());
        out
    }

    /// The stages that call one of NMRPipe's scripts in
    /// [`SCRIPT_TOOLS`] (`basicAutoPhase.com` …), by name or by path.
    pub fn script_tool_calls(&self) -> Vec<Stage> {
        self.all_stages()
            .into_iter()
            .filter(|s| SCRIPT_TOOLS.contains(&s.program_name()))
            .collect()
    }

    /// Replaces each [`script_tool_calls`](Self::script_tool_calls)
    /// program with `resolve(name)`, and inserts `extra(name)` arguments
    /// right after it (where `getArgD` takes them over any later copy).
    pub fn resolve_script_tools(
        &mut self,
        mut resolve: impl FnMut(&str) -> String,
        mut extra: impl FnMut(&str) -> Vec<String>,
    ) {
        let splices = self
            .script_tool_calls()
            .iter()
            .map(|s| {
                let name = s.program_name();
                let mut text = csh_quote(&resolve(name));
                for a in extra(name) {
                    text.push(' ');
                    text.push_str(&csh_quote(&a));
                }
                Splice {
                    start: s.program.start,
                    end: s.program.end,
                    text,
                }
            })
            .collect();
        self.apply(splices);
    }

    /// Argument `index` (0-based, after the program) of every call to
    /// `program` (by name or path, also inside substitutions).
    pub fn call_args(&self, program: &str, index: usize) -> Vec<Token> {
        self.all_stages()
            .into_iter()
            .filter(|s| s.program_name() == program)
            .filter_map(|s| s.args.get(index).cloned())
            .collect()
    }

    /// Rewrites argument `index` of every call to `program`: `map` returns
    /// the replacement or `None` to keep it. Returns `(old, new)` pairs.
    pub fn redirect_call_args(
        &mut self,
        program: &str,
        index: usize,
        mut map: impl FnMut(&str) -> Option<String>,
    ) -> Vec<(String, String)> {
        let mut pairs = Vec::new();
        let mut splices = Vec::new();
        for t in self.call_args(program, index) {
            if let Some(new) = map(&t.value) {
                splices.push(Splice {
                    start: t.start,
                    end: t.end,
                    text: csh_quote(&new),
                });
                pairs.push((t.value, new));
            }
        }
        self.apply(splices);
        pairs
    }

    /// Rewrites the value after each of `flags` in every call to `program`
    /// (by name or path, also inside substitutions): `map(flag, value)`
    /// returns the replacement or `None` to keep it. Returns `(old, new)`
    /// pairs.
    pub fn map_call_flag_values(
        &mut self,
        program: &str,
        flags: &[&str],
        mut map: impl FnMut(&str, &str) -> Option<String>,
    ) -> Vec<(String, String)> {
        let mut pairs = Vec::new();
        let mut splices = Vec::new();
        for s in self
            .all_stages()
            .into_iter()
            .filter(|s| s.program_name() == program)
        {
            for flag in flags {
                if let Some(t) = s.flag_value(flag)
                    && let Some(new) = map(flag, &t.value)
                {
                    splices.push(Splice {
                        start: t.start,
                        end: t.end,
                        text: csh_quote(&new),
                    });
                    pairs.push((t.value.clone(), new));
                }
            }
        }
        self.apply(splices);
        pairs
    }

    /// Inserts `args(stage)` right after the program of every call to
    /// `program` (where `getArgD` takes them over any later copy). Returns
    /// how many calls got arguments.
    pub fn insert_call_args(
        &mut self,
        program: &str,
        mut args: impl FnMut(&Stage) -> Vec<String>,
    ) -> usize {
        let splices: Vec<Splice> = self
            .all_stages()
            .into_iter()
            .filter(|s| s.program_name() == program)
            .filter_map(|s| {
                let a = args(&s);
                (!a.is_empty()).then(|| Splice {
                    start: s.program.end,
                    end: s.program.end,
                    text: a.iter().map(|x| format!(" {}", csh_quote(x))).collect(),
                })
            })
            .collect();
        let n = splices.len();
        self.apply(splices);
        n
    }

    /// Renames the flag `from` to `to` in every call to `program` that has
    /// `from` and not `to`. Returns how many calls changed.
    pub fn rename_call_flag(&mut self, program: &str, from: &str, to: &str) -> usize {
        let splices: Vec<Splice> = self
            .all_stages()
            .into_iter()
            .filter(|s| s.program_name() == program && !s.has_flag(to))
            .flat_map(|s| {
                s.args
                    .iter()
                    .filter(|t| t.value == from)
                    .map(|t| Splice {
                        start: t.start,
                        end: t.end,
                        text: to.to_string(),
                    })
                    .collect::<Vec<_>>()
            })
            .collect();
        let n = splices.len();
        self.apply(splices);
        n
    }

    /// Replaces every occurrence of the path `old` as a whole word (not
    /// part of a longer name; in commands, `if (-e …)` tests and `foreach`
    /// lists alike) with `new`, quoted for csh. Returns the count.
    pub fn replace_word(&mut self, old: &str, new: &str) -> usize {
        fn name_char(c: u8) -> bool {
            c.is_ascii_alphanumeric() || b"/._-+%,:=@$".contains(&c)
        }
        if old.is_empty() {
            return 0;
        }
        let b = self.text.as_bytes();
        let mut splices = Vec::new();
        let mut from = 0;
        while let Some(i) = self.text[from..].find(old).map(|i| i + from) {
            let end = i + old.len();
            let before = i.checked_sub(1).map(|j| b[j]);
            let after = b.get(end).copied();
            if !before.is_some_and(name_char) && !after.is_some_and(name_char) {
                splices.push(Splice {
                    start: i,
                    end,
                    text: csh_quote(new),
                });
            }
            from = end;
        }
        let n = splices.len();
        self.apply(splices);
        n
    }

    /// Binds a filter macro's standard input and output to files (nmrDraw
    /// pipes the 1D slice through `proc1d.com`; spex's runner stages files
    /// instead): every pipeline that starts with an `nmrPipe` without
    /// `-in` reads `input`, and every one that ends with an `nmrPipe`
    /// without `-out` writes `output` (`-ov`). Returns how many inputs and
    /// outputs were bound.
    pub fn bind_stdio(&mut self, input: &str, output: &str) -> (usize, usize) {
        let mut splices = Vec::new();
        let (mut ins, mut outs) = (0, 0);
        for p in &self.pipelines {
            let (Some(first), Some(last)) = (p.stages.first(), p.stages.last()) else {
                continue;
            };
            if first.program_name() == "nmrPipe" && !first.has_flag("-in") {
                splices.push(Splice {
                    start: first.program.end,
                    end: first.program.end,
                    text: format!(" -in {}", csh_quote(input)),
                });
                ins += 1;
            }
            if last.program_name() == "nmrPipe" && !last.has_flag("-out") {
                let end = last.args.last().unwrap_or(&last.program).end;
                splices.push(Splice {
                    start: end,
                    end,
                    text: format!(" -ov -out {}", csh_quote(output)),
                });
                outs += 1;
            }
        }
        self.apply(splices);
        (ins, outs)
    }

    /// Programs this script would run that spex refuses to execute:
    /// [`FORBIDDEN_TOOLS`] (`nmrDraw`, `nmrWish`, and NMRPipe scripts that
    /// always run under it) and `.tcl` scripts (which run under `nmrWish`),
    /// including those inside `` `…` `` substitutions.
    pub fn forbidden_programs(&self) -> Vec<String> {
        let mut out: Vec<String> = self
            .all_stages()
            .iter()
            .map(|s| s.program_name().to_string())
            .filter(|n| FORBIDDEN_TOOLS.contains(&n.as_str()) || n.ends_with(".tcl"))
            .collect();
        out.dedup();
        out
    }

    /// Every `PS` stage with the original dimension it acts on.
    pub fn ps_stages(&self) -> Vec<PsRef> {
        let mut out = Vec::new();
        for (pi, p) in self.pipelines.iter().enumerate() {
            let mut perm = [0usize, 1, 2, 3];
            for (si, s) in p.stages.iter().enumerate() {
                if s.program_name() == "xyz2pipe" {
                    for (k, f) in ["-x", "-y", "-z", "-a"].iter().enumerate() {
                        if s.has_flag(f) {
                            perm = [0, 1, 2, 3];
                            perm.swap(0, k);
                        }
                    }
                }
                match s.fn_name() {
                    Some("TP" | "YTP" | "XY2YX") => perm.swap(0, 1),
                    Some("ZTP" | "XYZ2ZYX") => perm.swap(0, 2),
                    Some("ATP" | "XYZA2AYZX") => perm.swap(0, 3),
                    Some("PS") => {
                        let num = |f: &str| s.flag_value(f).and_then(|t| t.value.parse().ok());
                        out.push(PsRef {
                            pipeline: pi,
                            stage: si,
                            dim: perm[0],
                            p0: num("-p0"),
                            p1: num("-p1"),
                        })
                    }
                    _ => {}
                }
            }
        }
        out
    }

    fn ps_splices(stage: &Stage, p0: f64, p1: f64) -> Vec<Splice> {
        let mut splices = Vec::new();
        let mut inserts = String::new();
        for (flag, v) in [("-p0", p0), ("-p1", p1)] {
            match stage.flag_value(flag) {
                Some(t) => splices.push(Splice {
                    start: t.start,
                    end: t.end,
                    text: fmt_phase(v),
                }),
                None => inserts.push_str(&format!(" {flag} {}", fmt_phase(v))),
            }
        }
        if !inserts.is_empty() {
            let after = stage.flag_value("-fn").map_or(stage.program.end, |t| t.end);
            splices.push(Splice {
                start: after,
                end: after,
                text: inserts,
            });
        }
        splices
    }

    /// Sets `-p0`/`-p1` on every `PS` stage acting on `dim`. Existing values
    /// are replaced in place; missing flags are inserted after `-fn PS`.
    /// Returns the number of stages patched.
    pub fn set_ps(&mut self, dim: usize, p0: f64, p1: f64) -> Result<usize, RunnerError> {
        if !p0.is_finite() || !p1.is_finite() {
            return Err(RunnerError::Script("phase values must be finite".into()));
        }
        let targets: Vec<_> = self
            .ps_stages()
            .into_iter()
            .filter(|r| r.dim == dim)
            .collect();
        if targets.is_empty() {
            return Err(RunnerError::Script(format!(
                "no PS stage acts on dimension {dim}"
            )));
        }
        let splices = targets
            .iter()
            .flat_map(|r| Self::ps_splices(&self.pipelines[r.pipeline].stages[r.stage], p0, p1))
            .collect();
        self.apply(splices);
        Ok(targets.len())
    }

    /// The script with file names in place of variables: `-in $INNAME` and
    /// `-out ${OUTNAME}`, as scripts with nmrDraw's Macro Header have them.
    /// Outputs are staged by the words of the script, so the names are needed.
    ///
    /// Only a variable that the script sets once, before its use and to a
    /// plain text, is replaced; a script that runs others in its own shell
    /// (`source`, `eval`) stays as it is.
    pub fn with_file_variables(&self) -> ComScript {
        let mut names: Vec<(&str, Option<(&str, usize)>)> = Vec::new();
        let name = |w: &&'_ str| -> usize {
            w.find(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
                .unwrap_or(w.len())
        };
        for s in self.pipelines.iter().flat_map(|p| &p.stages) {
            let args: Vec<&str> = s.args.iter().map(|t| t.value.as_str()).collect();
            match (s.program_name(), args.as_slice()) {
                ("source" | "eval", _) => return self.clone(),
                ("set", [name, "=", value]) => {
                    names.push((name, Some((value, s.program.start))));
                }
                ("set", [one]) if one.contains('=') => {
                    let (name, value) = one.split_once('=').unwrap_or((one, ""));
                    names.push((name, Some((value, s.program.start))));
                }
                // Anything else that may set a variable, whichever.
                ("set" | "setenv" | "unset" | "foreach" | "shift" | "@", words) => {
                    names.extend(words.iter().map(|w| (&w[..name(w)], None)));
                }
                // `if (…) set X = …`
                (_, words) if words.contains(&"set") => {
                    names.extend(words.iter().map(|w| (&w[..name(w)], None)));
                }
                _ => {}
            }
        }
        let plain = |v: &str| {
            !v.is_empty()
                && !v.contains(|c: char| c.is_control() || "$`!*?[]{}~()'\"\\<>&|;".contains(c))
        };
        let value_of = |t: &Token| -> Option<&str> {
            let raw = self.text.get(t.start..t.end)?;
            let raw = raw
                .strip_prefix('"')
                .and_then(|r| r.strip_suffix('"'))
                .unwrap_or(raw)
                .strip_prefix('$')?;
            let name = raw
                .strip_prefix('{')
                .and_then(|r| r.strip_suffix('}'))
                .unwrap_or(raw);
            let mut sets = names.iter().filter(|(n, _)| *n == name);
            match (sets.next(), sets.next()) {
                (Some((_, Some((value, at)))), None) if *at < t.start && plain(value) => {
                    Some(value)
                }
                _ => None,
            }
        };
        let splices = self
            .all_stages()
            .iter()
            .flat_map(|s| {
                ["-in", "-out"]
                    .iter()
                    .filter_map(|f| {
                        let t = s.flag_value(f)?;
                        Some(Splice {
                            start: t.start,
                            end: t.end,
                            text: csh_quote(value_of(t)?),
                        })
                    })
                    .collect::<Vec<_>>()
            })
            .collect();
        let mut out = self.clone();
        out.apply(splices);
        out
    }

    /// Every `-out` target, in script order.
    pub fn outputs(&self) -> Vec<OutputRef> {
        let mut out = Vec::new();
        for (pi, p) in self.pipelines.iter().enumerate() {
            for (si, s) in p.stages.iter().enumerate() {
                for t in s.output_tokens() {
                    out.push(OutputRef {
                        pipeline: pi,
                        stage: si,
                        path: t.value.clone(),
                    });
                }
            }
        }
        out
    }

    /// Rewrites `-out` targets: `map` returns the replacement for a target or
    /// `None` to keep it. Returns `(old, new)` pairs.
    pub fn redirect_outputs(
        &mut self,
        mut map: impl FnMut(&str) -> Option<String>,
    ) -> Vec<(String, String)> {
        let mut pairs = Vec::new();
        let mut splices = Vec::new();
        for p in &self.pipelines {
            for s in &p.stages {
                for t in s.output_tokens() {
                    if let Some(new) = map(&t.value) {
                        splices.push(Splice {
                            start: t.start,
                            end: t.end,
                            text: csh_quote(&new),
                        });
                        pairs.push((t.value.clone(), new));
                    }
                }
            }
        }
        self.apply(splices);
        pairs
    }

    /// Rewrites `-in` arguments that read what an earlier pipeline of this
    /// script wrote with `-out` (for example the `ft2/` pass of a 3D
    /// script): `map` gets the path and returns the replacement, or `None`
    /// to keep it. Paths compare after removing leading `./`.
    pub fn redirect_chained_inputs(
        &mut self,
        mut map: impl FnMut(&str) -> Option<String>,
    ) -> Vec<(String, String)> {
        fn norm(p: &str) -> &str {
            let mut p = p;
            while let Some(r) = p.strip_prefix("./") {
                p = r;
            }
            p
        }
        let mut written: Vec<&str> = Vec::new();
        let mut pairs = Vec::new();
        let mut splices = Vec::new();
        for p in &self.pipelines {
            for s in &p.stages {
                if let Some(t) = s.flag_value("-in")
                    && written.contains(&norm(&t.value))
                    && let Some(new) = map(&t.value)
                {
                    splices.push(Splice {
                        start: t.start,
                        end: t.end,
                        text: csh_quote(&new),
                    });
                    pairs.push((t.value.clone(), new));
                }
            }
            for s in &p.stages {
                if let Some(t) = s.flag_value("-out") {
                    written.push(norm(&t.value));
                }
            }
        }
        self.apply(splices);
        pairs
    }

    /// The `nmrPipe -fn` steps applied to original dimension `dim` in the
    /// first pipeline that processes it, restricted to [`TRIAL_FUNCTIONS`].
    pub fn dim_chain(&self, dim: usize) -> Vec<ProcStep> {
        for p in &self.pipelines {
            let mut perm = [0usize, 1, 2, 3];
            let mut steps = Vec::new();
            for s in &p.stages {
                if s.program_name() == "xyz2pipe" {
                    for (k, f) in ["-x", "-y", "-z", "-a"].iter().enumerate() {
                        if s.has_flag(f) {
                            perm = [0, 1, 2, 3];
                            perm.swap(0, k);
                        }
                    }
                }
                match s.fn_name() {
                    Some("TP" | "YTP" | "XY2YX") => perm.swap(0, 1),
                    Some("ZTP" | "XYZ2ZYX") => perm.swap(0, 2),
                    Some("ATP" | "XYZA2AYZX") => perm.swap(0, 3),
                    Some(f) if perm[0] == dim && TRIAL_FUNCTIONS.contains(&f) => {
                        steps.push(ProcStep::from_stage(s));
                    }
                    _ => {}
                }
            }
            if !steps.is_empty() {
                return steps;
            }
        }
        Vec::new()
    }
}

impl std::fmt::Display for ComScript {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.text)
    }
}

/// Functions allowed in a single-vector 1D trial chain (and in nmrDraw's
/// NMRPipe Command, `N`, whose presets add `EXT -left -sw` and `HT`).
pub const TRIAL_FUNCTIONS: &[&str] = &[
    "SOL", "SP", "EM", "GM", "ZF", "LP", "FT", "PS", "POLY", "CBF", "EXT", "HT",
];

/// One `nmrPipe -fn NAME args...` step.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProcStep {
    pub fn_name: String,
    /// Arguments after the function name, excluding I/O flags.
    pub args: Vec<String>,
}

impl ProcStep {
    pub fn new(fn_name: &str, args: &[&str]) -> Self {
        ProcStep {
            fn_name: fn_name.to_string(),
            args: args.iter().map(|s| s.to_string()).collect(),
        }
    }

    fn from_stage(s: &Stage) -> Self {
        let mut args = Vec::new();
        let mut it = s.args.iter().peekable();
        let mut fn_name = String::new();
        while let Some(a) = it.next() {
            match a.value.as_str() {
                "-fn" => fn_name = it.next().map(|t| t.value.clone()).unwrap_or_default(),
                "-in" | "-out" => {
                    it.next();
                }
                "-ov" | "-verb" => {}
                v => args.push(v.to_string()),
            }
        }
        ProcStep { fn_name, args }
    }

    fn set_flag(&mut self, flag: &str, value: String) {
        if let Some(i) = self.args.iter().position(|a| a == flag) {
            if i + 1 < self.args.len() {
                self.args[i + 1] = value;
            } else {
                self.args.push(value);
            }
        } else {
            self.args.insert(0, value);
            self.args.insert(0, flag.to_string());
        }
    }
}

/// A single-vector 1D trial processing chain.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TrialChain {
    pub steps: Vec<ProcStep>,
}

impl TrialChain {
    pub fn new(steps: Vec<ProcStep>) -> Result<Self, RunnerError> {
        if let Some(bad) = steps
            .iter()
            .find(|s| !TRIAL_FUNCTIONS.contains(&s.fn_name.as_str()))
        {
            return Err(RunnerError::Script(format!(
                "function {} is not allowed in a 1D trial chain",
                bad.fn_name
            )));
        }
        Ok(TrialChain { steps })
    }

    /// Chain for `dim` taken from a processing script.
    pub fn from_script(script: &ComScript, dim: usize) -> Self {
        TrialChain {
            steps: script.dim_chain(dim),
        }
    }

    /// Sets `-p0`/`-p1` on every PS step, or appends a PS step after the
    /// last FT when there is none.
    pub fn set_ps(&mut self, p0: f64, p1: f64) {
        let mut found = false;
        for s in self.steps.iter_mut().filter(|s| s.fn_name == "PS") {
            s.set_flag("-p1", fmt_phase(p1));
            s.set_flag("-p0", fmt_phase(p0));
            found = true;
        }
        if !found {
            let at = self
                .steps
                .iter()
                .rposition(|s| s.fn_name == "FT")
                .map_or(self.steps.len(), |i| i + 1);
            self.steps.insert(
                at,
                ProcStep::new("PS", &["-p0", &fmt_phase(p0), "-p1", &fmt_phase(p1)]),
            );
        }
    }

    /// Renders a csh script reading `input` (a single-vector NMRPipe file)
    /// and writing `output`.
    pub fn render(&self, input: &str, output: &str) -> String {
        let mut s = format!("#!/bin/csh\n\nnmrPipe -in {} \\\n", csh_quote(input));
        for st in &self.steps {
            s.push_str("| nmrPipe -fn ");
            s.push_str(&st.fn_name);
            for a in &st.args {
                s.push(' ');
                s.push_str(&csh_quote(a));
            }
            s.push_str(" \\\n");
        }
        s.push_str(&format!("   -ov -out {}\n", csh_quote(output)));
        s
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCRIPT: &str = "#!/bin/csh\n\
# user comment: keep me  -fn PS -p0 1\n\
nmrPipe -in test.fid \\\n\
| nmrPipe  -fn SP -off 0.5 -end 0.98 -pow 2 -c 0.5 \\\n\
| nmrPipe  -fn ZF -auto \\\n\
| nmrPipe  -fn FT -auto \\\n\
| nmrPipe  -fn PS -p0 43.0  -p1 0.0 -di \\\n\
| nmrPipe  -fn TP \\\n\
| nmrPipe  -fn FT -auto \\\n\
| nmrPipe  -fn PS -di \\\n\
| nmrPipe  -fn TP \\\n\
   -ov -out \"test.ft2\"   # inline comment\n";

    #[test]
    fn file_variables_become_names() {
        let resolved = |text: &str| ComScript::parse(text).with_file_variables();
        let s = resolved(
            "set INNAME  = ./test.fid\nset OUTNAME = 'my out.ft2'; set tmp=a.dat\n\
             nmrPipe -in $INNAME | nmrPipe -out $tmp -ov\n\
             nmrPipe -in \"$tmp\" -fn FT -out ${OUTNAME} -ov\n",
        );
        assert_eq!(
            s.outputs()
                .iter()
                .map(|o| o.path.as_str())
                .collect::<Vec<_>>(),
            ["a.dat", "my out.ft2"]
        );
        assert!(s.text().contains("nmrPipe -in ./test.fid |"));
        assert!(
            s.text()
                .contains("nmrPipe -in a.dat -fn FT -out 'my out.ft2'")
        );

        // Not known for certain: left alone.
        for text in [
            "nmrPipe -in a -out $X\n",
            "nmrPipe -in a -out $X\nset X = b\n",
            "set X = b\nset X = c\nnmrPipe -in a -out $X\n",
            "set X = b\nif (1) set X=c\nnmrPipe -in a -out $X\n",
            "set X = b\n@ X = 3\nnmrPipe -in a -out $X\n",
            "set X = b\nforeach X (c d)\nnmrPipe -in a -out $X\nend\n",
            "set X = b\nsource other.com\nnmrPipe -in a -out $X\n",
            "set X = `ls`\nnmrPipe -in a -out $X\n",
            "set X = $1\nnmrPipe -in a -out $X\n",
            "set X = b\nnmrPipe -in a -out '$X'\n",
            "set X = b\nnmrPipe -in a -out $X.ft2\n",
        ] {
            assert_eq!(resolved(text).text(), text);
        }
    }

    #[test]
    fn parses_pipelines_and_comments() {
        let s = ComScript::parse("# a | b\nfoo -x 'a b' | bar ; baz\n");
        assert_eq!(s.pipelines().len(), 2);
        assert_eq!(s.pipelines()[0].stages[0].args[1].value, "a b");
        assert_eq!(s.pipelines()[0].stages[1].program.value, "bar");
        assert_eq!(s.to_string(), "# a | b\nfoo -x 'a b' | bar ; baz\n");
    }

    #[test]
    fn quoted_names_are_read_back_as_they_were() {
        for name in [
            "my data.jdf",
            "it's",
            "a!b",
            "!!",
            "a;b|c`d`$e",
            "a\\",
            "#1",
        ] {
            let s = ComScript::parse(&format!("nmrPipe -in {} -ov\n", csh_quote(name)));
            let args = &s.pipelines()[0].stages[0].args;
            let values: Vec<&str> = args.iter().map(|a| a.value.as_str()).collect();
            assert_eq!(values, ["-in", name, "-ov"]);
        }
    }

    #[test]
    fn ps_dims_follow_transposes() {
        let s = ComScript::parse(SCRIPT);
        let ps = s.ps_stages();
        assert_eq!(ps.len(), 2);
        assert_eq!((ps[0].dim, ps[0].p0, ps[0].p1), (0, Some(43.0), Some(0.0)));
        assert_eq!((ps[1].dim, ps[1].p0), (1, None));
    }

    #[test]
    fn set_ps_preserves_everything_else() {
        let mut s = ComScript::parse(SCRIPT);
        assert_eq!(s.set_ps(0, -12.345, 90.0).unwrap(), 1);
        let expected = SCRIPT.replace("-p0 43.0  -p1 0.0", "-p0 -12.345  -p1 90.0");
        assert_eq!(s.text(), expected);

        assert_eq!(s.set_ps(1, 180.0, 0.0).unwrap(), 1);
        let expected = expected.replace("-fn PS -di", "-fn PS -p0 180.0 -p1 0.0 -di");
        assert_eq!(s.text(), expected);
        assert!(s.set_ps(2, 0.0, 0.0).is_err());
        assert!(s.set_ps(0, f64::NAN, 0.0).is_err());
    }

    #[test]
    fn quant_tools_outputs_without_out_flags_are_found_and_redirected() {
        let mut s = ComScript::parse(
            "pcaNMR -in f%03d.dat -load l.dat -score sc/s%03d.dat -nc 2 > sum.tab\n\
             modelXY -macro m.M -x 1 2 -y 1 2 >& fit.tab\n\
             modelXY -macro m.M -x 1 2 -y 1 2 >>& fit.tab\n\
             imClassify d1.dat d2.dat class.dat\n",
        );
        let names: Vec<String> = s.outputs().into_iter().map(|o| o.path).collect();
        assert_eq!(
            names,
            [
                "sc/s%03d.dat",
                "l.dat",
                "sum.tab",
                "fit.tab",
                "fit.tab",
                "class.dat"
            ]
        );
        s.redirect_outputs(|p| Some(format!("STAGE_{}", p.replace('/', "_"))));
        assert!(s.text().contains("> STAGE_sum.tab"));
        assert!(s.text().contains(">>& STAGE_fit.tab"));
        assert!(
            s.text()
                .contains("imClassify d1.dat d2.dat STAGE_class.dat")
        );
    }

    #[test]
    fn redirects_outputs_only() {
        let mut s = ComScript::parse(SCRIPT);
        assert_eq!(s.outputs()[0].path, "test.ft2");
        let pairs = s.redirect_outputs(|p| Some(format!(".{p}.staging")));
        assert_eq!(pairs, vec![("test.ft2".into(), ".test.ft2.staging".into())]);
        assert_eq!(
            s.text(),
            SCRIPT.replace("-out \"test.ft2\"", "-out .test.ft2.staging")
        );
    }

    #[test]
    fn chained_inputs_follow_earlier_outputs_only() {
        let mut s = ComScript::parse(
            "xyz2pipe -in fid/t%03d.fid -x | pipe2xyz -out ./ft2/t%05d.ft2 -x\n\
             xyz2pipe -in ft2/t%05d.ft2 -z | pipe2xyz -out ft/t%03d.ft3 -z\n\
             nmrPipe -in ft/t%03d.ft3 -out x.ft3\n",
        );
        let pairs = s.redirect_chained_inputs(|p| Some(format!(".stage/{p}")));
        assert_eq!(
            pairs,
            vec![
                ("ft2/t%05d.ft2".into(), ".stage/ft2/t%05d.ft2".into()),
                ("ft/t%03d.ft3".into(), ".stage/ft/t%03d.ft3".into()),
            ]
        );
        assert!(s.text().starts_with("xyz2pipe -in fid/t%03d.fid -x"));
        assert!(s.text().contains("xyz2pipe -in .stage/ft2/t%05d.ft2 -z"));
    }

    #[test]
    fn forbidden_programs_are_reported() {
        let s = ComScript::parse(
            "nmrDraw -in x\n/opt/bin/nmrWish a.tcl\nscroll.tcl -in a\nnmrPipe -in a\n",
        );
        assert_eq!(
            s.forbidden_programs(),
            vec!["nmrDraw", "nmrWish", "scroll.tcl"]
        );
    }

    #[test]
    fn trial_chain_from_script() {
        let s = ComScript::parse(SCRIPT);
        let mut chain = TrialChain::from_script(&s, 0);
        let names: Vec<_> = chain.steps.iter().map(|s| s.fn_name.as_str()).collect();
        assert_eq!(names, ["SP", "ZF", "FT", "PS"]);
        chain.set_ps(10.0, -5.5);
        assert_eq!(chain.steps[3].args, ["-p0", "10.0", "-p1", "-5.5", "-di"]);
        let text = chain.render("vec.fid", "out dir/vec.ft1");
        assert!(
            text.starts_with("#!/bin/csh\n\nnmrPipe -in vec.fid \\\n| nmrPipe -fn SP -off 0.5")
        );
        assert!(text.ends_with("   -ov -out 'out dir/vec.ft1'\n"));

        let y = TrialChain::from_script(&s, 1);
        assert_eq!(y.steps.len(), 2);

        let mut bare = TrialChain::new(vec![ProcStep::new("FT", &["-auto"])]).unwrap();
        bare.set_ps(1.0, 2.0);
        assert_eq!(bare.steps[1].fn_name, "PS");
        assert!(TrialChain::new(vec![ProcStep::new("TP", &[])]).is_err());
    }

    #[test]
    fn phase_formatting() {
        assert_eq!(fmt_phase(0.0), "0.0");
        assert_eq!(fmt_phase(-0.00001), "0.0");
        assert_eq!(fmt_phase(-0.001), "-0.001");
        assert_eq!(fmt_phase(12.5), "12.5");
        assert_eq!(fmt_phase(-179.999), "-179.999");
        assert_eq!(fmt_phase(0.123456), "0.1235");
        assert_eq!(fmt_phase(-112.0), "-112.0");
    }

    /// `.com` files and the WASM `psFlags` must print the same `PS` text.
    #[test]
    fn phase_formatting_matches_spex_core() {
        let values = [
            0.0,
            -0.0,
            1e-5,
            -1e-5,
            0.00005,
            0.12345,
            37.5,
            -112.0,
            179.99996,
            -359.123456,
            12345.67891,
            1e-3,
            90.0,
        ];
        for &p0 in &values {
            for &p1 in &values {
                let want = spex_core::dsp::PsFlags::new(p0, p1).args();
                let got = format!("-p0 {} -p1 {}", fmt_phase(p0), fmt_phase(p1));
                assert_eq!(got, want, "p0={p0} p1={p1}");
            }
        }
    }
}
