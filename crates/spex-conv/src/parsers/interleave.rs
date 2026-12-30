//! Finds experiments that a pulse program recorded interleaved in one 2D
//! (NOE and NONOE, in-phase and anti-phase, a list of delays), from the loops
//! around the acquisition (`docs/specs/INTERLEAVED_2D.md` §4).
//!
//! The rules come from recorded data of TopSpin 2.1 to 4. A pulse program is
//! free text, so whatever is not understood is reported as unclear: then the
//! interface asks, and nothing is split without an answer.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::model::{Interleave, InterleaveOrder, InterleaveOutput};

/// What a loop changes from one turn to the next.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    /// The t1 delay.
    T1,
    /// Echo and antiecho, or real and imaginary.
    Quadrature,
    /// A counter, or a list of delays, pulses, powers ...
    Experiments,
    /// Only phases, by 180°.
    Phase,
    Other,
}

#[derive(Debug, Clone)]
struct Loop {
    kind: Kind,
    /// What it changes, as the program has it: `l0`, `igrad EA`.
    changes: String,
    /// `None`: not to be found out from the program.
    count: Option<usize>,
    /// The commands and the count as written, for the key.
    text: String,
    /// It steps through `vdlist` or `vclist`.
    steps_list: bool,
}

/// What the parameter files say about the rows of `ser`.
#[derive(Debug, Clone, Default)]
pub struct Recorded {
    /// `TD` of `acqu2s`.
    pub td: usize,
    /// `TD` of `acqu2`: what was asked for.
    pub requested: Option<usize>,
    /// `FnILOOP` of `acqu2s` (TopSpin 4): turns of the inner loop, which `td`
    /// does not count.
    pub inner_loop: Option<usize>,
    /// Whole FIDs in `ser`.
    pub ser_rows: usize,
    /// `NBL` of `acqus`: FIDs written at once.
    pub nbl: usize,
    /// `TDav` of `acqus`: averages of the whole experiment.
    pub averages: usize,
    /// `L` of `acqus`, the loop counters.
    pub counters: Vec<usize>,
    /// The values of the list beside the data (`vdlist`, `vclist`).
    pub list: Option<Vec<f64>>,
}

/// The interleaved experiments a pulse program describes.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Found {
    pub proposal: Interleave,
    /// False: the user must confirm before anything is split.
    pub certain: bool,
    /// Why, in one or two sentences.
    pub evidence: String,
    /// The loops as text: the same for every program with the same loops.
    pub key: String,
}

/// The result: what was found, and what to tell the user about the data.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Detection {
    pub found: Option<Found>,
    pub notes: Vec<String>,
}

/// Whether TopSpin's `split` made this data set (`audita.txt`): it leaves
/// the original pulse program beside data without the extra loop.
pub fn made_by_split(audit: &str) -> bool {
    // (   1,<when>,<who>,<where>,<process>,<version>,
    let Some(first) = audit
        .lines()
        .skip_while(|l| !l.starts_with("##AUDIT TRAIL"))
        .find(|l| l.trim_start().starts_with('('))
    else {
        return false;
    };
    first
        .split('<')
        .nth(4)
        .is_some_and(|p| p.to_ascii_lowercase().starts_with("split"))
}

/// The lines without comments and preprocessor lines.
fn code_lines(program: &str) -> Vec<&str> {
    program
        .lines()
        .filter(|l| !l.trim_start().starts_with('#'))
        .map(|l| l.split(';').next().unwrap_or("").trim())
        .filter(|l| !l.is_empty())
        .collect()
}

/// The number after `prefix`, when that is the whole word: `l3`.
fn numbered(word: &str, prefix: &str) -> Option<usize> {
    let rest = word.strip_prefix(prefix)?;
    if rest.is_empty() || rest.len() > 3 || !rest.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    rest.parse().ok()
}

/// What follows `wr #0` on a line that has it.
fn after_wr(line: &str) -> Option<&str> {
    let mut from = 0;
    while let Some(i) = line[from..].find("wr") {
        let at = from + i;
        let starts = at == 0 || line[..at].ends_with(char::is_whitespace);
        if starts && let Some(rest) = line[at + 2..].trim_start().strip_prefix("#0") {
            return Some(rest);
        }
        from = at + 2;
    }
    None
}

/// `lo to LABEL times COUNT`: the commands before it on the line, and COUNT.
fn loop_end(line: &str) -> Option<(&str, &str)> {
    let mut from = 0;
    while let Some(i) = line[from..].find("lo") {
        let at = from + i;
        let starts = at == 0 || line[..at].ends_with(char::is_whitespace);
        let words: Vec<&str> = line[at..].split_whitespace().take(5).collect();
        if starts && let ["lo", "to", _, "times", count] = words[..] {
            return Some((&line[..at], count));
        }
        from = at + 2;
    }
    None
}

/// The arguments of a call, from its `(`, split at the commas outside inner
/// brackets, and what follows the call.
fn arguments(text: &str) -> Option<(Vec<&str>, &str)> {
    let inner = text.strip_prefix('(')?;
    let (mut depth, mut start, mut args) = (0, 0, Vec::new());
    for (i, c) in inner.char_indices() {
        match c {
            '(' => depth += 1,
            ')' if depth == 0 => {
                args.push(inner[start..i].trim());
                return Some((args, &inner[i + 1..]));
            }
            ')' => depth -= 1,
            ',' if depth == 0 => {
                args.push(inner[start..i].trim());
                start = i + 1;
            }
            _ => {}
        }
    }
    None
}

/// Loop counts: numbers, `td1`, `nbl`, `l3`, and counters the program
/// defines (`"ST1CNT = td1 / (2 * 2)"`).
struct Counts<'a> {
    defined: BTreeMap<&'a str, &'a str>,
    recorded: &'a Recorded,
}

impl<'a> Counts<'a> {
    fn new(lines: &[&'a str], recorded: &'a Recorded) -> Self {
        let defined = lines
            .iter()
            .filter_map(|l| l.strip_prefix('"')?.split('"').next()?.split_once('='))
            .map(|(name, value)| (name.trim(), value.trim()))
            .filter(|(name, _)| name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_'))
            .collect();
        Counts { defined, recorded }
    }

    fn of(&self, expr: &str) -> Option<usize> {
        let v = self.eval(expr, 0)?;
        (v.is_finite() && (1.0..1e7).contains(&v)).then_some(v as usize)
    }

    fn eval(&self, expr: &str, depth: usize) -> Option<f64> {
        if depth > 8 {
            return None;
        }
        let mut p = Expr {
            rest: expr.trim(),
            counts: self,
            depth,
            nested: 0,
        };
        let v = p.sum()?;
        p.rest.is_empty().then_some(v)
    }

    fn name(&self, name: &str, depth: usize) -> Option<f64> {
        if let Some(expr) = self.defined.get(name) {
            return self.eval(expr, depth + 1);
        }
        match name {
            "td1" => Some(self.recorded.td as f64),
            "tdav" => Some(self.recorded.averages as f64),
            "nbl" => Some(self.recorded.nbl as f64),
            _ => {
                let k = numbered(name, "l")?;
                self.recorded.counters.get(k).map(|&v| v as f64)
            }
        }
    }
}

/// Reads `+ - * /`, brackets, `trunc`, `min` and `max`.
struct Expr<'a, 'b> {
    rest: &'b str,
    counts: &'b Counts<'a>,
    depth: usize,
    nested: usize,
}

impl Expr<'_, '_> {
    fn take(&mut self, c: char) -> bool {
        match self.rest.strip_prefix(c) {
            Some(r) => {
                self.rest = r.trim_start();
                true
            }
            None => false,
        }
    }

    fn sum(&mut self) -> Option<f64> {
        self.nested += 1;
        if self.nested > 32 {
            return None;
        }
        let mut v = self.product()?;
        loop {
            if self.take('+') {
                v += self.product()?;
            } else if self.take('-') {
                v -= self.product()?;
            } else {
                self.nested -= 1;
                return Some(v);
            }
        }
    }

    fn product(&mut self) -> Option<f64> {
        let mut v = self.value()?;
        loop {
            if self.take('*') {
                v *= self.value()?;
            } else if self.take('/') {
                v /= self.value()?;
            } else {
                return Some(v);
            }
        }
    }

    fn value(&mut self) -> Option<f64> {
        if self.take('(') {
            let v = self.sum()?;
            return self.take(')').then_some(v);
        }
        let end = self
            .rest
            .find(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '.'))
            .unwrap_or(self.rest.len());
        let (word, rest) = self.rest.split_at(end);
        self.rest = rest.trim_start();
        if word.starts_with(|c: char| c.is_ascii_digit()) {
            return word.parse().ok();
        }
        if !self.take('(') {
            return self.counts.name(word, self.depth);
        }
        let a = self.sum()?;
        let b = if self.take(',') {
            Some(self.sum()?)
        } else {
            None
        };
        if !self.take(')') {
            return None;
        }
        match (word, b) {
            ("trunc", None) => Some(a.trunc()),
            ("min", Some(b)) => Some(a.min(b)),
            ("max", Some(b)) => Some(a.max(b)),
            _ => None,
        }
    }
}

/// What the commands of one loop change.
#[derive(Default)]
struct Changes {
    t1: Vec<String>,
    quadrature: Vec<String>,
    steps: Vec<String>,
    /// Phases, and whether by 180° (else 90°).
    phases: Vec<(String, bool)>,
    other: Vec<String>,
    list: bool,
}

impl Changes {
    fn read(commands: &str) -> Self {
        let mut c = Changes::default();
        // Statements that TopSpin 3 and 4 write: "t1loop+=1", "ph1loop+=1".
        for part in commands.split('"').skip(1).step_by(2) {
            let s: String = part.split_whitespace().collect();
            if s.starts_with("t1loop+=") {
                c.t1.push("t1loop".into());
            } else if s.starts_with("ph1loop+=") {
                c.quadrature.push("ph1loop".into());
            }
        }
        let plain: Vec<&str> = commands.split('"').step_by(2).collect();
        c.words(&plain.join(" "));
        c
    }

    fn words(&mut self, text: &str) {
        let mut rest = text.trim_start();
        while let Some(c) = rest.chars().next() {
            if "(){}&,".contains(c) {
                rest = rest[1..].trim_start();
                continue;
            }
            let end = rest
                .find(|c: char| c.is_whitespace() || "(){}&,".contains(c))
                .unwrap_or(rest.len());
            let word = &rest[..end];
            rest = &rest[end..];
            if let Some((args, after)) = arguments(rest) {
                self.call(word, &args);
                rest = after.trim_start();
                continue;
            }
            rest = rest.trim_start();
            if word == "igrad" {
                let name = rest.split_whitespace().next().unwrap_or("");
                rest = rest[name.len()..].trim_start();
                self.gradient(name, format!("igrad {name}"));
            } else {
                self.word(word);
            }
        }
    }

    fn gradient(&mut self, name: &str, shown: String) {
        if name.starts_with("EA") {
            self.quadrature.push(shown);
        } else {
            self.steps.push(shown);
        }
    }

    /// `calph(ph5, +180)`, `caldel(d0, +in0)`, `calclc(l0, 1)`, `calgrad(EA)`.
    fn call(&mut self, name: &str, args: &[&str]) {
        let first = args.first().copied().unwrap_or("");
        match name {
            "caldel" => self.t1.push(first.into()),
            "calgrad" => self.gradient(first, format!("calgrad({first})")),
            "calclc" => self.steps.push(first.into()),
            "calph" => {
                let by = args.get(1).copied().unwrap_or("");
                match by.trim_start_matches(['+', '-']).trim() {
                    "90" => self.phases.push((first.into(), false)),
                    "180" => self.phases.push((first.into(), true)),
                    _ => self.other.push(format!("calph({})", args.join(", "))),
                }
            }
            _ => self.other.push(format!("{name}({})", args.join(", "))),
        }
    }

    fn word(&mut self, word: &str) {
        let either =
            |word: &str, up: &str, down: &str| numbered(word, up).or_else(|| numbered(word, down));
        let (base, factor) = match word.split_once('*') {
            Some((b, f)) => (b, f.parse::<usize>().ok()),
            None => (word, Some(1)),
        };
        if let (Some(k), Some(f)) = (either(base, "ip", "dp"), factor) {
            match f % 4 {
                0 => {}
                2 => self.phases.push((format!("ph{k}"), true)),
                _ => self.phases.push((format!("ph{k}"), false)),
            }
        } else if let Some(k) = either(word, "id", "dd") {
            self.t1.push(format!("d{k}"));
        } else if let Some(k) = either(word, "iu", "du") {
            self.steps.push(format!("l{k}"));
        } else if let Some(k) = either(word, "ipu", "dpu") {
            self.steps.push(format!("p{k}"));
        } else if ["ivd", "ivc", "ivp"].contains(&word) {
            self.list |= word != "ivp";
            self.steps.push(word.into());
        } else if let Some(list) = word.strip_suffix(".inc") {
            self.list |= list.starts_with("vd") || list.starts_with("vc");
            self.steps.push(word.into());
        } else if !is_bookkeeping(word) {
            self.other.push(word.into());
        }
    }

    /// The kind of the loop, and what to say that it changes.
    fn kind(&self) -> (Kind, String) {
        let phases: Vec<String> = self.phases.iter().map(|p| p.0.clone()).collect();
        let by_90 = self.phases.iter().any(|p| !p.1);
        let names = |lists: &[&[String]]| {
            let mut v = lists.concat();
            v.dedup();
            v.truncate(3);
            v.join(", ")
        };
        if !self.t1.is_empty() {
            return (Kind::T1, names(&[&self.t1]));
        }
        let quadrature = !self.quadrature.is_empty();
        let steps = !self.steps.is_empty();
        if !self.other.is_empty() || (steps && (quadrature || !phases.is_empty())) {
            let all = [&self.steps[..], &self.quadrature, &phases, &self.other];
            (Kind::Other, names(&all))
        } else if quadrature {
            (Kind::Quadrature, names(&[&self.quadrature]))
        } else if steps {
            (Kind::Experiments, names(&[&self.steps]))
        } else if by_90 {
            (
                Kind::Quadrature,
                format!("{} by 90 degrees", names(&[&phases])),
            )
        } else if !phases.is_empty() {
            (
                Kind::Phase,
                format!("only {} by 180 degrees", names(&[&phases])),
            )
        } else {
            (Kind::Other, "nothing that spex knows".into())
        }
    }
}

/// Commands that change nothing from one FID to the next: waiting, writing,
/// decoupling, setting a counter or a phase back.
fn is_bookkeeping(word: &str) -> bool {
    const WORDS: [&str; 13] = [
        "MCWRK", "MCREST", "if", "else", "zd", "ze", "wr", "rf", "st0", "st", "*", "+", "BLKGRAD",
    ];
    // `30m`, `3u`, and the numbers of labels.
    let time = word
        .strip_suffix(['s', 'm', 'u', 'n'])
        .unwrap_or(word)
        .parse::<f64>()
        .is_ok();
    time || WORDS.contains(&word)
        || word.starts_with('#')
        || word.contains(':')
        || ["d", "ru", "rp", "rd"]
            .iter()
            .any(|p| numbered(word, p).is_some())
        || ["phval", "DELTA", "TAU", "UNBLKGRAD", "setnmr", "setrtp"]
            .iter()
            .any(|p| word.starts_with(p))
        || word.ends_with(".res")
}

fn make_loop(commands: &str, count: Option<usize>, count_text: &str) -> Loop {
    let changes = Changes::read(commands);
    let (kind, shown) = changes.kind();
    let text: Vec<&str> = commands
        .split_whitespace()
        .filter(|w| *w != "MCWRK")
        .collect();
    Loop {
        kind,
        changes: shown,
        count,
        text: format!("{} x {count_text}", text.join(" ")),
        steps_list: changes.list,
    }
}

/// The loops written out after `wr #0`, innermost first. What `NBL` adds
/// comes before them: those FIDs are written together.
fn written_loops(lines: &[&str], counts: &Counts) -> Option<Vec<Loop>> {
    let at = lines.iter().position(|l| after_wr(l).is_some())?;
    let mut loops = Vec::new();
    let nbl = counts.recorded.nbl;
    if nbl > 1 {
        let mut commands = String::new();
        let mut found = None;
        for line in &lines[..at] {
            if let Some((before, count)) = loop_end(line) {
                commands.push_str(before);
                if count == "nbl" || counts.of(count) == Some(nbl) {
                    found = Some(make_loop(&commands, Some(nbl), "nbl"));
                }
                commands.clear();
            } else if line.contains("go=") || line.contains("goscnp") {
                commands.clear();
            } else {
                commands.push_str(line);
                commands.push(' ');
            }
        }
        let mut l = found.unwrap_or_else(|| make_loop("", Some(nbl), "nbl"));
        if l.kind == Kind::Other {
            l.kind = Kind::Experiments;
            l.changes = "the memory block (NBL)".into();
        }
        loops.push(l);
    }
    let mut commands = String::new();
    for (i, line) in lines[at..].iter().enumerate() {
        let line = if i == 0 {
            after_wr(line).unwrap_or("")
        } else {
            line
        };
        if line.split_whitespace().any(|w| w == "exit") {
            break;
        }
        let Some((before, count)) = loop_end(line) else {
            commands.push_str(line);
            commands.push(' ');
            continue;
        };
        commands.push_str(before);
        // The loop over averages is written out also where there are none.
        if count != "tdav" || counts.recorded.averages > 1 {
            loops.push(make_loop(&commands, counts.of(count), count));
        }
        commands.clear();
    }
    Some(loops)
}

/// The loops of an `mc` statement that is not written out:
/// `F1I(iu0, 2) F1EA(calgrad(EA), caldel(d0, +in0))`. `Err` holds a clause
/// that is not known.
fn mc_loops(lines: &[&str]) -> Option<Result<Vec<Loop>, String>> {
    let at = lines.iter().position(|l| {
        let w: Vec<&str> = l.split_whitespace().collect();
        w.windows(2).any(|w| w[0] == "mc" && w[1].starts_with('#'))
    })?;
    let mut text = lines[at].split_once("mc").map_or("", |t| t.1).to_string();
    for l in &lines[at + 1..] {
        if l.split_whitespace().any(|w| w == "exit") {
            break;
        }
        text.push(' ');
        text.push_str(l);
    }
    // `#0 to 2`, then the clauses.
    let Some(start) = text.find('F') else {
        return Some(Ok(Vec::new()));
    };
    let mut rest = text[start..].trim();
    let (mut inner, mut outer) = (Vec::new(), Vec::new());
    while !rest.is_empty() {
        let end = rest.find('(').unwrap_or(rest.len());
        let name = rest[..end].trim();
        let Some((args, after)) = arguments(&rest[end..]) else {
            return Some(Err(rest.chars().take(40).collect()));
        };
        match (name, &args[..]) {
            ("F0", _) => {}
            ("F1I", [commands, count]) => {
                inner.push(make_loop(commands, count.parse().ok(), count));
            }
            ("F1EA" | "F1PH", [quadrature, t1]) => {
                let mut q = make_loop(quadrature, Some(2), "2");
                if q.kind == Kind::Phase {
                    q.changes = q
                        .changes
                        .replace("only ", "")
                        .replace(" by 180 degrees", "");
                }
                q.kind = Kind::Quadrature;
                let mut t = make_loop(t1, None, "td1");
                t.kind = Kind::T1;
                outer = vec![q, t];
            }
            _ => return Some(Err(name.into())),
        }
        rest = after.trim_start();
    }
    inner.extend(outer);
    Some(Ok(inner))
}

/// NONOE and NOE, when the program shows which is which: `if "l0 %2 == 1"`
/// has one branch with a loop of pulses (the saturation) and one without.
fn noe_names(lines: &[&str], counter: &str, counts: &Counts) -> Option<Vec<String>> {
    let k = numbered(counter, "l")?;
    let start = counts
        .defined
        .get(counter)
        .and_then(|v| v.parse::<usize>().ok())
        .or_else(|| counts.recorded.counters.get(k).copied())?;
    let test = format!("if\"{counter}%2==1\"");
    let squeezed = |l: &str| l.split_whitespace().collect::<String>();
    let at = lines.iter().position(|l| squeezed(l).starts_with(&test))?;
    let other = lines[at..]
        .iter()
        .position(|l| squeezed(l).trim_start_matches('}').starts_with("else"))?
        + at;
    let last = lines[other + 1..].iter().position(|l| l.contains('}'))? + other + 1;
    let saturates = |range: &[&str]| range.iter().any(|l| loop_end(l).is_some());
    let odd = saturates(&lines[at..other]);
    let even = saturates(&lines[other..=last]);
    if odd == even {
        return None;
    }
    // The first FID has the counter at its start value.
    let first = if start % 2 == 1 { odd } else { even };
    let names = if first {
        ["NOE", "NONOE"]
    } else {
        ["NONOE", "NOE"]
    };
    Some(names.map(String::from).to_vec())
}

/// Looks for interleaved experiments in a 2D with quadrature in t1.
pub fn detect(program: &str, audit: &str, recorded: &Recorded) -> Detection {
    let none = Detection::default;
    let lines = code_lines(program);
    let counts = Counts::new(&lines, recorded);
    let written = written_loops(&lines, &counts);
    let from_mc = written.is_none();
    let split = made_by_split(audit);
    let loops = match written {
        Some(l) => l,
        None => match mc_loops(&lines) {
            None => return none(),
            Some(Ok(l)) => l,
            // Only a statement with an extra loop is worth a question.
            Some(Err(clause)) if !split && lines.iter().any(|l| l.contains("F1I")) => {
                return unreadable(&clause, recorded);
            }
            Some(Err(_)) => return none(),
        },
    };
    let mut loops: Vec<Loop> = loops.into_iter().filter(|l| l.count != Some(1)).collect();
    let Some(t1) = loops.iter().position(|l| l.kind == Kind::T1) else {
        return none();
    };
    let of = |kind: Kind| -> Vec<usize> {
        (0..loops.len())
            .filter(|&i| loops[i].kind == kind)
            .collect()
    };
    let experiments = of(Kind::Experiments);
    let phases = of(Kind::Phase);
    let unknown = of(Kind::Other);
    let quadratures = of(Kind::Quadrature);
    let beside_t1 = loops.len() - 1;
    if beside_t1 == 0 || (beside_t1 == 1 && experiments.is_empty()) {
        // The one loop beside t1 is its quadrature, however it is written.
        return none();
    }
    let Some(&step) = [&experiments[..], &phases, &unknown].concat().first() else {
        return none();
    };
    if split {
        return Detection {
            found: None,
            notes: vec![format!(
                "The pulse program records interleaved experiments ({} changes), but TopSpin's \
                 split made this data set from such data: it holds one of the results.",
                loops[step].changes
            )],
        };
    }

    let mut doubts: Vec<String> = Vec::new();
    let quadrature = quadratures.first().copied();
    if quadrature.is_none() {
        doubts.push(
            "No other loop is known as the quadrature of t1, so this one may be just that".into(),
        );
    }
    if experiments.is_empty() && loops[step].kind == Kind::Phase {
        doubts.push("Only a phase changes: possibly in-phase and anti-phase (IPAP)".into());
    }
    if beside_t1 > 2 {
        doubts.push("There are more loops than experiments, quadrature and t1".into());
    }
    for &i in &unknown {
        doubts.push(format!(
            "spex does not know what a loop does ({})",
            loops[i].changes
        ));
    }
    if let (Some(turns), Some(count), true) = (recorded.inner_loop, loops[step].count, step == 0)
        && turns != count
    {
        if turns == 1 {
            return Detection {
                found: None,
                notes: vec![format!(
                    "The pulse program has an inner loop of {count}, but acqu2s says that these \
                     data have none (FnILOOP 1): they are taken for one experiment."
                )],
            };
        }
        doubts.push(format!("acqu2s says that the inner loop has {turns} turns"));
    }

    // Rows: TopSpin 4 leaves the inner loop out of TD.
    let inner = recorded.inner_loop.unwrap_or(1).max(1);
    let requested = recorded.requested.map(|r| r * inner);
    let mut rows = recorded.td * inner;
    if from_mc && recorded.inner_loop.is_none() {
        doubts.push("acqu2s does not say whether TD counts the inner loop".into());
        rows = rows.max(recorded.ser_rows);
    }
    // One count that the program does not tell follows from the rows; so does
    // that of t1, which may have stopped early.
    let known: usize = loops
        .iter()
        .enumerate()
        .filter(|(i, _)| *i != t1)
        .filter_map(|(_, l)| l.count)
        .product();
    let missing: Vec<usize> = (0..loops.len())
        .filter(|&i| i != t1 && loops[i].count.is_none())
        .collect();
    if let [i] = missing[..] {
        let known = known * loops[t1].count.unwrap_or(0);
        if known == 0 || !rows.is_multiple_of(known) || rows / known < 2 {
            return unreadable(&loops[i].text, recorded);
        }
        loops[i].count = Some(rows / known);
    } else if !missing.is_empty() {
        return unreadable(&loops[step].text, recorded);
    }
    let turns = loops[step].count.unwrap_or(1);
    let mut group: usize = loops
        .iter()
        .enumerate()
        .filter(|(i, _)| *i != t1)
        .filter_map(|(_, l)| l.count)
        .product();
    // The quadrature doubles the rows of a group also where no loop shows it.
    if beside_t1 == 1 {
        group *= 2;
    }
    if !(2..=512).contains(&turns) {
        return none();
    }
    if let Some(n) = loops[t1].count
        && beside_t1 > 1
        && !(n * group <= rows && rows < (n + 1) * group)
    {
        doubts.push(format!(
            "The loops of the pulse program give {} rows, acqu2s says {rows}",
            n * group
        ));
    }
    let mut notes = Vec::new();
    if recorded.ser_rows > rows && requested == Some(recorded.ser_rows) {
        notes.push(format!(
            "The experiment was stopped after {rows} of {} rows.",
            recorded.ser_rows
        ));
    } else if recorded.ser_rows != rows {
        doubts.push(format!("ser has {} rows, not {rows}", recorded.ser_rows));
    }
    let available = rows.min(recorded.ser_rows);
    let whole = available / group * group;
    if whole == 0 {
        return none();
    }
    if whole < available {
        notes.push(format!(
            "The last {} rows are left out: they are not a whole group of all experiments.",
            available - whole
        ));
    }
    if inner > 1 {
        notes.push(format!(
            "TD of acqu2s ({0}) does not count the inner loop: ser holds {1} rows. As one 2D, only \
             the first {0} are converted.",
            recorded.td, recorded.ser_rows
        ));
    }
    if quadrature.is_some_and(|q| q > t1) {
        doubts.push("The quadrature is recorded outside t1, which spex cannot split".into());
    }

    let order = match quadrature {
        _ if step > t1 => InterleaveOrder::Outer,
        Some(q) if step > q => InterleaveOrder::Middle,
        _ => InterleaveOrder::Inner,
    };
    let place = match (order, quadrature) {
        (InterleaveOrder::Outer, _) => "around the t1 loop".to_string(),
        (InterleaveOrder::Middle, Some(q)) => format!("around {}", loops[q].changes),
        (_, Some(q)) => format!("inside {}", loops[q].changes),
        _ => "inside the t1 loop".to_string(),
    };
    let mut factors: Vec<usize> = loops
        .iter()
        .enumerate()
        .filter(|(i, _)| *i != t1)
        .filter_map(|(_, l)| l.count)
        .collect();
    factors.insert(t1, whole / factors.iter().product::<usize>());
    let factors: Vec<String> = factors.iter().map(usize::to_string).collect();
    let mut evidence = format!(
        "x{turns} loop changes {}, {place}; {whole} = {}.",
        loops[step].changes,
        factors.join(" x ")
    );
    for d in &doubts {
        evidence.push_str(&format!(" {d}."));
    }

    let names = (turns == 2)
        .then(|| noe_names(&lines, &loops[step].changes, &counts))
        .flatten()
        .unwrap_or_else(|| Interleave::default_names(turns));
    let tau = recorded
        .list
        .as_ref()
        .filter(|v| loops[step].steps_list && v.len() >= turns)
        .map(|v| v[..turns].to_vec());
    let key: Vec<&str> = loops.iter().map(|l| l.text.as_str()).collect();
    Detection {
        found: Some(Found {
            proposal: Interleave {
                names,
                order,
                rows: whole,
                output: InterleaveOutput::Separate,
                coefficients: Vec::new(),
                tau,
            },
            certain: doubts.is_empty(),
            evidence,
            key: key.join(" | "),
        }),
        notes,
    }
}

/// Loops that cannot be read: a question, with two experiments as the start.
fn unreadable(what: &str, recorded: &Recorded) -> Detection {
    let rows = recorded.td * recorded.inner_loop.unwrap_or(1).max(1);
    let whole = rows.min(recorded.ser_rows) / 4 * 4;
    if whole == 0 {
        return Detection::default();
    }
    Detection {
        found: Some(Found {
            proposal: Interleave {
                names: Interleave::default_names(2),
                order: InterleaveOrder::Inner,
                rows: whole,
                output: InterleaveOutput::Separate,
                coefficients: Vec::new(),
                tau: None,
            },
            certain: false,
            evidence: format!(
                "The pulse program has a loop that spex cannot read ({what}): the data may hold \
                 more than one experiment."
            ),
            key: what.to_string(),
        }),
        notes: Vec::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn recorded(td: usize) -> Recorded {
        Recorded {
            td,
            requested: Some(td),
            ser_rows: td,
            nbl: 1,
            ..Recorded::default()
        }
    }

    /// The hetNOE of TopSpin 2, as far as the loops and the saturation go.
    const HETNOE: &str = r#"
;$COMMENT=reduced to what matters here
#include <Avance.incl>
"l0=1"
"ST1CNT = td1 / (2 * 2)"
1 ze
2 d11 do:f3
4 1m
if "l0 %2 == 1"
   {
   d1
   }
else
   {
5  p3 ph1
   lo to 5 times l4
   }
  go=2 ph31 cpd3:f3
  d11 do:f3 wr #0 if #0 zd
;  d1 do:f3 mc #0 to 2 F1EA(igrad EA, id0)
  1m iu0
  lo to 3 times 2
  1m igrad EA
  1m ip5*2
  lo to 4 times 2
  1m id0
  1m ip3*2
  1m ip31*2
  lo to 6 times ST1CNT
exit
"#;

    fn found(program: &str, r: &Recorded) -> Found {
        let d = detect(program, "", r);
        d.found.unwrap_or_else(|| panic!("nothing: {:?}", d.notes))
    }

    /// `go=2`, then these commands and loop ends.
    fn program(loops: &str) -> String {
        format!("1 ze\n2 d1\n  go=2 ph31\n  d11 wr #0 if #0 zd\n{loops}\nexit\n")
    }

    const EA: &str = "1m igrad EA\nlo to 4 times 2\n";
    const STEP: &str = "1m iu0\nlo to 3 times 2\n";
    const T1: &str = "1m id0\n1m ip3*2\nlo to 5 times td1/4\n";

    #[test]
    fn the_hetnoe() {
        let f = found(HETNOE, &recorded(512));
        assert!(f.certain, "{}", f.evidence);
        assert_eq!(f.proposal.names, ["NONOE", "NOE"]);
        assert_eq!(f.proposal.order, InterleaveOrder::Inner);
        assert_eq!(f.proposal.rows, 512);
        assert_eq!(f.proposal.tau, None);
        assert_eq!(
            f.evidence,
            "x2 loop changes l0, inside igrad EA; 512 = 2 x 2 x 128."
        );
        // The counter starts even: the saturation comes first.
        let f = found(&HETNOE.replace("l0=1", "l0=2"), &recorded(512));
        assert_eq!(f.proposal.names, ["NOE", "NONOE"]);
    }

    #[test]
    fn the_three_orders() {
        for (loops, order, evidence) in [
            (
                [STEP, EA, T1].concat(),
                InterleaveOrder::Inner,
                "inside igrad EA; 64 = 2 x 2 x 16.",
            ),
            (
                [EA, STEP, T1].concat(),
                InterleaveOrder::Middle,
                "around igrad EA; 64 = 2 x 2 x 16.",
            ),
            (
                [EA, T1, STEP].concat(),
                InterleaveOrder::Outer,
                "around the t1 loop; 64 = 2 x 16 x 2.",
            ),
        ] {
            let f = found(&program(&loops), &recorded(64));
            assert!(f.certain, "{}", f.evidence);
            assert_eq!(f.proposal.order, order);
            assert_eq!(f.proposal.names, ["Exp1", "Exp2"]);
            assert!(f.evidence.ends_with(evidence), "{}", f.evidence);
        }
    }

    #[test]
    fn ordinary_2ds_have_nothing() {
        let plain = "1m igrad EA\nlo to 3 times 2\n1m id0\nlo to 4 times td1/2\n";
        for p in [
            program(plain),
            program("1m ip5\nlo to 3 times 2\n1m id0\nlo to 4 times td1/2\n"),
            program("1m id0\nlo to 3 times td1\n"),
            "1 ze\n2 d1\n go=2 ph31\n d1 mc #0 to 2 F1EA(igrad EA, id0 & ip3*2)\nexit\n".into(),
            "1 ze\n2 d1\n go=2 ph31\n d1 mc #0 to 2\n F1PH(ip5, id0)\nexit\n".into(),
            // A loop before the acquisition is not one of the experiment.
            format!("1 ze\n5 p3 iu0\n lo to 5 times l4\n{}", program(plain)),
            String::new(),
            "not a pulse program (((".into(),
        ] {
            assert_eq!(detect(&p, "", &recorded(64)), Detection::default(), "{p}");
        }
    }

    #[test]
    fn a_commented_mc_line_does_not_count() {
        let p = program(&[STEP, EA, T1].concat()).replace(
            "  d11 wr",
            ";  d1 mc #0 to 2 F1I(iu1, 3) F1EA(igrad EA, id0)\n  d11 wr",
        );
        assert_eq!(found(&p, &recorded(64)).proposal.names.len(), 2);
    }

    #[test]
    fn mc_clauses_of_topspin_4() {
        let p = "1 ze\n2 d1\n go=2 ph31\n d11 mc #0 to 2\n    F1I(iu0, 2)\n    \
                 F1EA(calgrad(EA) & calph(ph5, +180), caldel(d0, +in0) & calph(ph31, +180))\nexit\n";
        let mut r = recorded(256);
        r.inner_loop = Some(2);
        r.ser_rows = 512;
        let d = detect(p, "", &r);
        let f = d.found.unwrap();
        assert!(f.certain, "{}", f.evidence);
        assert_eq!(f.proposal.rows, 512);
        assert!(f.evidence.contains("512 = 2 x 2 x 128"), "{}", f.evidence);
        assert!(d.notes[0].contains("does not count the inner loop"));

        // Only a phase changes: possibly IPAP.
        let ipap = p.replace("iu0", "ip5*2 & ip6*2");
        let f = detect(&ipap, "", &r).found.unwrap();
        assert!(!f.certain);
        assert!(f.evidence.contains("(IPAP)"), "{}", f.evidence);

        // A clause that is not known: a question, not a guess.
        let odd = p.replace("F1EA(", "F1QX(");
        let f = detect(&odd, "", &r).found.unwrap();
        assert!(!f.certain && f.evidence.contains("F1QX"), "{}", f.evidence);

        // Recorded without the loop.
        r.inner_loop = Some(1);
        r.ser_rows = 256;
        let d = detect(p, "", &r);
        assert!(d.found.is_none() && d.notes[0].contains("FnILOOP 1"));
    }

    #[test]
    fn loops_as_topspin_3_writes_them() {
        let p = r#"
"ph1loop=0"
"ST1CNT = max( 1 , trunc(td1 / 4))"
LBLAV, ze
2 d1
  go=2 ph31
  MCWRK  wr #0 if #0 zd iu0
  lo to LBLF1I1 times 2
  MCWRK
  "ph1loop+=1"
      "d0=d0orig + t1loop * in0 "
      "phval5 = (ph1loop % 2) * 180"
      MCWRK ip5 + phval5
      "l0 = l0orig + ph1loop * 1"
  lo to LBLF1 times 2
  MCWRK
  "t1loop+=1"
      "d0=d0orig + t1loop * in0 "
      "phval5 = (ph1loop % 2) * 180"
      MCWRK ip5 + phval5
  lo to LBLST1 times ST1CNT
  MCWRK
  "t1loop=0"
  MCWRK rf #0
  lo to LBLAV times tdav
exit
"#;
        let f = found(p, &recorded(64));
        assert!(f.certain, "{}", f.evidence);
        assert_eq!(f.proposal.order, InterleaveOrder::Inner);
        assert_eq!(
            f.evidence,
            "x2 loop changes l0, inside ph1loop; 64 = 2 x 2 x 16."
        );
        // Really averaged: the loop counts, and nobody knows its rows.
        let mut r = recorded(64);
        r.averages = 4;
        assert!(!found(p, &r).certain);
    }

    #[test]
    fn counts_from_counters_and_memory_blocks() {
        let mut r = recorded(96);
        r.counters = vec![0, 0, 0, 3];
        let p = program(
            "1m iu0\nlo to 3 times l3\n1m igrad EA\nlo to 4 times 2\n1m id0\nlo to 5 times 16\n",
        );
        assert_eq!(found(&p, &r).proposal.names, ["Exp1", "Exp2", "Exp3"]);
        // One count that nobody tells follows from the rows.
        let p = p.replace("times l3", "times NOBODY");
        let f = found(&p, &r);
        assert!(f.certain && f.proposal.names.len() == 3, "{}", f.evidence);

        let mut r = recorded(64);
        r.nbl = 2;
        let p = "1 ze\n2 d1\n go=2 ph31\n 1m st iu0\n lo to 2 times nbl\n d1 wr #0 if #0 ze\n \
                 1m igrad EA\n lo to 3 times 2\n 1m id0\n lo to 4 times 16\nexit\n";
        let f = found(p, &r);
        assert!(f.certain, "{}", f.evidence);
        assert_eq!(f.proposal.order, InterleaveOrder::Inner);
    }

    #[test]
    fn what_loops_alone_do_not_settle_is_unclear() {
        let unclear = |loops: &str, why: &str| {
            let f = found(&program(loops), &recorded(64));
            assert!(!f.certain && f.evidence.contains(why), "{}", f.evidence);
        };
        // A counter that switches echo and antiecho.
        unclear(
            "1m iu0\nlo to 3 times 2\n1m id0\nlo to 4 times 32\n",
            "may be just that",
        );
        unclear(&["1m ip5*2\nlo to 3 times 2\n", EA, T1].concat(), "(IPAP)");
        unclear(
            &["1m iu0\n1m ip5*2\nlo to 3 times 2\n", EA, T1].concat(),
            "does not know",
        );
        unclear(&["1m sync\nlo to 3 times 2\n", EA, T1].concat(), "(sync)");
        unclear(
            &[
                STEP,
                "1m iu1\nlo to 3 times 2\n",
                EA,
                "1m id0\nlo to 5 times 8\n",
            ]
            .concat(),
            "more loops",
        );
    }

    #[test]
    fn rows_must_fit() {
        let p = program(&[STEP, EA, "1m id0\nlo to 5 times 16\n"].concat());
        let f = found(&p, &recorded(96));
        assert!(
            !f.certain && f.evidence.contains("give 64 rows"),
            "{}",
            f.evidence
        );

        let mut r = recorded(64);
        r.ser_rows = 60;
        let f = found(&program(&[STEP, EA, T1].concat()), &r);
        assert!(!f.certain && f.evidence.contains("ser has 60 rows"));
        assert_eq!(f.proposal.rows, 60);
    }

    #[test]
    fn a_stopped_experiment_keeps_whole_groups() {
        let mut r = recorded(50);
        r.requested = Some(64);
        r.ser_rows = 64;
        let d = detect(&program(&[STEP, EA, T1].concat()), "", &r);
        let f = d.found.unwrap();
        assert!(f.certain, "{}", f.evidence);
        assert_eq!(f.proposal.rows, 48);
        assert!(
            d.notes[0].contains("stopped after 50 of 64"),
            "{:?}",
            d.notes
        );
        assert!(d.notes[1].contains("last 2 rows"), "{:?}", d.notes);
    }

    #[test]
    fn data_that_split_made_is_left_alone() {
        let audit = "##TITLE= Audit trail\n##AUDIT TRAIL=  $$ (NUMBER, WHEN, WHO, WHERE, PROCESS, \
                     VERSION, WHAT)\n(   1,<2020-01-01 10:00:00.000 +0100>,<user>,<host>,\
                     <split 2>,<TOPSPIN 2.1>,\n      <created by split 2: dataset 1 of 2>)\n";
        let d = detect(HETNOE, audit, &recorded(256));
        assert!(d.found.is_none() && d.notes[0].contains("split"));
        assert!(!made_by_split(&audit.replace("split 2>", "go4>")));
    }

    #[test]
    fn tau_values_of_a_list() {
        let mut r = recorded(64);
        r.list = Some(vec![20.0, 100.0, 5.0]);
        let list = [
            "1m ivd\nlo to 3 times 2\n",
            EA,
            "1m id0\nlo to 5 times 16\n",
        ]
        .concat();
        let f = found(&program(&list), &r);
        assert_eq!(f.proposal.tau, Some(vec![20.0, 100.0]));
        // The list is for something else, or too short.
        let f = found(&program(&[STEP, EA, T1].concat()), &r);
        assert_eq!(f.proposal.tau, None);
        r.list = Some(vec![20.0]);
        assert_eq!(found(&program(&list), &r).proposal.tau, None);
    }

    #[test]
    fn the_key_is_the_loops_not_the_program() {
        let a = found(HETNOE, &recorded(512)).key;
        let other = HETNOE
            .replace("d1\n", "d1 pl2:f1\n")
            .replace("  1m iu0", "\t1m   iu0");
        assert_eq!(found(&other, &recorded(512)).key, a);
        let b = found(&HETNOE.replace("iu0", "iu1"), &recorded(512)).key;
        assert_ne!(a, b);
    }
}
