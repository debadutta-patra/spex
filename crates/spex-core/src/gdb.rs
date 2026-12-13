//! NMRPipe GDB `.tab` tables (`NMRPIPE_FORMAT_SPEC.md` §5).
//!
//! The parser is lossless: every line keeps its exact text and line ending,
//! so an unmodified table serializes to the bytes it was read from. Data
//! rows are also parsed into typed values, using the `FORMAT` specifier of
//! each column (`%d` → [`GdbValue::Int`], `%f`/`%e`/`%g` → [`GdbValue::Float`],
//! `%s` → [`GdbValue::Str`]). Editing a row re-renders only that row, with
//! the same printf specifiers NMRPipe uses.

use std::fmt::Write as _;

use crate::CoreError;

/// One typed table cell.
#[derive(Debug, Clone, PartialEq)]
pub enum GdbValue {
    Int(i64),
    Float(f64),
    Str(String),
    /// The `None` placeholder (written as `None`).
    Null,
}

impl GdbValue {
    /// The value as a float, for numeric cells.
    pub fn as_f64(&self) -> Option<f64> {
        match self {
            GdbValue::Int(v) => Some(*v as f64),
            GdbValue::Float(v) => Some(*v),
            _ => None,
        }
    }

    /// The text of a string cell.
    pub fn as_str(&self) -> Option<&str> {
        match self {
            GdbValue::Str(s) => Some(s),
            _ => None,
        }
    }
}

/// Type of a column, from its `FORMAT` conversion character.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ColumnType {
    Int,
    Float,
    Str,
}

/// One printf conversion from a `FORMAT` line, e.g. `%+e` or `%8.3f`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FormatSpec {
    /// The specifier exactly as written.
    pub text: String,
    pub left: bool,
    pub plus: bool,
    pub space: bool,
    pub zero: bool,
    pub alt: bool,
    pub width: usize,
    pub precision: Option<usize>,
    /// Conversion character: one of `d i f F e E g G s`.
    pub conv: char,
}

impl FormatSpec {
    /// Parses one specifier such as `%-10s`, `%5d` or `%+.3e`.
    pub fn parse(text: &str) -> Result<Self, CoreError> {
        let bad = || CoreError::InvalidTable(format!("unsupported FORMAT specifier {text:?}"));
        let rest = text.strip_prefix('%').ok_or_else(bad)?;
        let mut spec = FormatSpec {
            text: text.to_owned(),
            left: false,
            plus: false,
            space: false,
            zero: false,
            alt: false,
            width: 0,
            precision: None,
            conv: 's',
        };
        let mut chars = rest.chars().peekable();
        while let Some(&c) = chars.peek() {
            match c {
                '-' => spec.left = true,
                '+' => spec.plus = true,
                ' ' => spec.space = true,
                '0' => spec.zero = true,
                '#' => spec.alt = true,
                _ => break,
            }
            chars.next();
        }
        let mut num = String::new();
        while let Some(d) = chars.peek().filter(|d| d.is_ascii_digit()) {
            num.push(*d);
            chars.next();
        }
        if !num.is_empty() {
            spec.width = num.parse().map_err(|_| bad())?;
        }
        if chars.peek() == Some(&'.') {
            chars.next();
            let mut p = String::new();
            while let Some(d) = chars.peek().filter(|d| d.is_ascii_digit()) {
                p.push(*d);
                chars.next();
            }
            spec.precision = Some(if p.is_empty() {
                0
            } else {
                p.parse().map_err(|_| bad())?
            });
        }
        // Length modifiers such as `l` (`%ld`, `%lf`) do not change the output.
        while matches!(chars.peek(), Some('l' | 'h' | 'L')) {
            chars.next();
        }
        spec.conv = chars.next().ok_or_else(bad)?;
        if chars.next().is_some() || !"diFfeEgGs".contains(spec.conv) {
            return Err(bad());
        }
        Ok(spec)
    }

    /// Column type implied by the conversion.
    pub fn column_type(&self) -> ColumnType {
        match self.conv {
            'd' | 'i' => ColumnType::Int,
            's' => ColumnType::Str,
            _ => ColumnType::Float,
        }
    }

    /// Formats a value as C's `printf` would with this specifier.
    pub fn format(&self, value: &GdbValue) -> String {
        let body = match (value, self.conv) {
            (GdbValue::Null, _) => return self.pad("None".to_owned()),
            (GdbValue::Str(s), _) => {
                let s = if s.is_empty() || s.chars().any(char::is_whitespace) {
                    format!("\"{s}\"")
                } else {
                    s.clone()
                };
                return self.pad(s);
            }
            (GdbValue::Int(v), 'd' | 'i') => {
                let mut digits = v.unsigned_abs().to_string();
                if self.precision == Some(0) && *v == 0 {
                    digits.clear();
                } else if let Some(p) = self.precision {
                    while digits.len() < p {
                        digits.insert(0, '0');
                    }
                }
                (v.is_negative(), digits)
            }
            (GdbValue::Float(v), 'd' | 'i') => {
                return self.format(&GdbValue::Int(v.trunc() as i64));
            }
            (GdbValue::Int(v), 's') => return self.pad(v.to_string()),
            (GdbValue::Float(v), 's') => return self.pad(v.to_string()),
            (v, conv) => {
                let x = v.as_f64().expect("numeric");
                (x.is_sign_negative(), self.float_body(x.abs(), conv))
            }
        };
        let (negative, digits) = body;
        let sign = if negative {
            "-"
        } else if self.plus {
            "+"
        } else if self.space {
            " "
        } else {
            ""
        };
        // C ignores `0` with `-`, for nan/inf, and for integers with a precision.
        let finite = !digits.contains(['n', 'N']);
        let int_with_precision = matches!(self.conv, 'd' | 'i') && self.precision.is_some();
        if self.zero && !self.left && finite && !int_with_precision {
            let n = sign.len() + digits.len();
            if n < self.width {
                return format!("{sign}{}{digits}", "0".repeat(self.width - n));
            }
        }
        self.pad(format!("{sign}{digits}"))
    }

    fn float_body(&self, x: f64, conv: char) -> String {
        if x.is_nan() {
            return if conv.is_ascii_uppercase() {
                "NAN"
            } else {
                "nan"
            }
            .to_owned();
        }
        if x.is_infinite() {
            return if conv.is_ascii_uppercase() {
                "INF"
            } else {
                "inf"
            }
            .to_owned();
        }
        let p = self.precision.unwrap_or(6);
        match conv {
            'f' | 'F' => {
                let s = format!("{x:.p$}");
                if self.alt && p == 0 { s + "." } else { s }
            }
            'e' | 'E' => exp_format(x, p, conv == 'E', self.alt),
            _ => {
                // %g: precision P (0 means 1); style e if X < -4 or X >= P.
                let p = p.max(1);
                let e_form = exp_format(x, p - 1, conv == 'G', self.alt);
                let exp: i32 = e_form
                    .rsplit(['e', 'E'])
                    .next()
                    .and_then(|e| e.parse().ok())
                    .unwrap_or(0);
                let mut s = if exp < -4 || exp >= p as i32 {
                    e_form
                } else {
                    let decimals = (p as i32 - 1 - exp).max(0) as usize;
                    format!("{x:.decimals$}")
                };
                if !self.alt {
                    s = strip_g_zeros(&s);
                }
                s
            }
        }
    }

    fn pad(&self, s: String) -> String {
        let s = match (self.conv, self.precision) {
            ('s', Some(p)) => s.chars().take(p).collect(),
            _ => s,
        };
        let len = s.chars().count();
        if len >= self.width {
            s
        } else if self.left {
            format!("{s}{}", " ".repeat(self.width - len))
        } else {
            format!("{}{s}", " ".repeat(self.width - len))
        }
    }
}

/// C-style `%e`: mantissa with `p` decimals, exponent with a sign and at
/// least two digits.
fn exp_format(x: f64, p: usize, upper: bool, alt: bool) -> String {
    let s = format!("{x:.p$e}");
    let (mant, exp) = s.split_once('e').expect("exponent");
    let exp: i32 = exp.parse().expect("integer exponent");
    let mut mant = mant.to_owned();
    if alt && p == 0 {
        mant.push('.');
    }
    let e = if upper { 'E' } else { 'e' };
    let sign = if exp < 0 { '-' } else { '+' };
    format!("{mant}{e}{sign}{:02}", exp.abs())
}

/// Removes trailing fractional zeros (and a bare point) as `%g` does.
fn strip_g_zeros(s: &str) -> String {
    let (mant, exp) = match s.find(['e', 'E']) {
        Some(i) => s.split_at(i),
        None => (s, ""),
    };
    let mant = if mant.contains('.') {
        mant.trim_end_matches('0').trim_end_matches('.')
    } else {
        mant
    };
    format!("{mant}{exp}")
}

/// What one line of a table is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LineKind {
    Remark,
    Data,
    Vars,
    Format,
    /// `NULLSTRING`, `NULLVALUE` and other directives, kept verbatim.
    Directive,
    /// A `#` comment.
    Comment,
    Blank,
    /// Data row; the index into [`GdbTable::rows`].
    Row(usize),
}

#[derive(Debug, Clone, PartialEq)]
struct Line {
    kind: LineKind,
    text: String,
    /// `"\n"`, `"\r\n"`, or empty for a final line without a newline.
    eol: String,
}

/// A parsed GDB table.
#[derive(Debug, Clone, PartialEq)]
pub struct GdbTable {
    lines: Vec<Line>,
    vars: Vec<String>,
    formats: Vec<FormatSpec>,
    rows: Vec<Vec<GdbValue>>,
}

impl GdbTable {
    /// An empty table with these columns (`VARS`) and printf formats
    /// (`FORMAT`), e.g. `&["INDEX", "X_PPM"]` and `&["%5d", "%8.3f"]`.
    pub fn new(vars: &[&str], formats: &[&str]) -> Result<Self, CoreError> {
        if vars.len() != formats.len() || vars.is_empty() {
            return Err(CoreError::InvalidTable(format!(
                "{} VARS for {} FORMAT specifiers",
                vars.len(),
                formats.len()
            )));
        }
        let text = format!(
            "VARS   {}\nFORMAT {}\n\n",
            vars.join(" "),
            formats.join(" ")
        );
        Self::parse(&text)
    }

    /// Parses table text.
    pub fn parse(text: &str) -> Result<Self, CoreError> {
        let mut table = GdbTable {
            lines: Vec::new(),
            vars: Vec::new(),
            formats: Vec::new(),
            rows: Vec::new(),
        };
        for (n, raw) in text.split_inclusive('\n').enumerate() {
            let (body, eol) = match raw.strip_suffix("\r\n") {
                Some(b) => (b, "\r\n"),
                None => match raw.strip_suffix('\n') {
                    Some(b) => (b, "\n"),
                    None => (raw, ""),
                },
            };
            let kind = table.classify(body, n + 1)?;
            table.lines.push(Line {
                kind,
                text: body.to_owned(),
                eol: eol.to_owned(),
            });
        }
        if table.vars.len() != table.formats.len() && !table.formats.is_empty() {
            return Err(CoreError::InvalidTable(format!(
                "{} VARS for {} FORMAT specifiers",
                table.vars.len(),
                table.formats.len()
            )));
        }
        Ok(table)
    }

    fn classify(&mut self, body: &str, line_no: usize) -> Result<LineKind, CoreError> {
        let trimmed = body.trim_start();
        let keyword = trimmed.split_ascii_whitespace().next().unwrap_or("");
        Ok(match keyword {
            "" => LineKind::Blank,
            _ if trimmed.starts_with('#') => LineKind::Comment,
            "REMARK" => LineKind::Remark,
            "DATA" => LineKind::Data,
            "VARS" => {
                self.vars = trimmed
                    .split_ascii_whitespace()
                    .skip(1)
                    .map(str::to_owned)
                    .collect();
                LineKind::Vars
            }
            "FORMAT" => {
                self.formats = trimmed
                    .split_ascii_whitespace()
                    .skip(1)
                    .map(FormatSpec::parse)
                    .collect::<Result<_, _>>()?;
                LineKind::Format
            }
            "NULLSTRING" | "NULLVALUE" => LineKind::Directive,
            _ if self.formats.is_empty() => LineKind::Directive,
            _ => {
                let values = self.parse_row(trimmed, line_no)?;
                self.rows.push(values);
                LineKind::Row(self.rows.len() - 1)
            }
        })
    }

    fn parse_row(&self, text: &str, line_no: usize) -> Result<Vec<GdbValue>, CoreError> {
        let tokens =
            tokenize(text).map_err(|e| CoreError::InvalidTable(format!("line {line_no}: {e}")))?;
        if tokens.len() != self.formats.len() {
            return Err(CoreError::InvalidTable(format!(
                "line {line_no}: {} values for {} columns",
                tokens.len(),
                self.formats.len()
            )));
        }
        tokens
            .into_iter()
            .zip(&self.formats)
            .zip(&self.vars)
            .map(|(((tok, quoted), spec), var)| {
                if !quoted && tok == "None" {
                    return Ok(GdbValue::Null);
                }
                let bad = || {
                    CoreError::InvalidTable(format!(
                        "line {line_no}: {var} value {tok:?} does not match {}",
                        spec.text
                    ))
                };
                Ok(match spec.column_type() {
                    ColumnType::Str => GdbValue::Str(tok),
                    _ if quoted => return Err(bad()),
                    ColumnType::Int => GdbValue::Int(tok.parse().map_err(|_| bad())?),
                    ColumnType::Float => GdbValue::Float(tok.parse().map_err(|_| bad())?),
                })
            })
            .collect()
    }

    /// Column names from `VARS`.
    pub fn vars(&self) -> &[String] {
        &self.vars
    }

    /// Column formats from `FORMAT`.
    pub fn formats(&self) -> &[FormatSpec] {
        &self.formats
    }

    /// Index of a column by name.
    pub fn column(&self, name: &str) -> Option<usize> {
        self.vars.iter().position(|v| v == name)
    }

    /// Typed data rows.
    pub fn rows(&self) -> &[Vec<GdbValue>] {
        &self.rows
    }

    /// Cell of `row` in the column named `var`.
    pub fn value(&self, row: usize, var: &str) -> Option<&GdbValue> {
        self.rows.get(row)?.get(self.column(var)?)
    }

    /// Text of every line of `kind` (e.g. `REMARK` lines), verbatim.
    pub fn lines_of(&self, kind: LineKind) -> impl Iterator<Item = &str> {
        self.lines
            .iter()
            .filter(move |l| l.kind == kind)
            .map(|l| l.text.as_str())
    }

    /// Kind of every line, in order.
    pub fn line_kinds(&self) -> impl Iterator<Item = LineKind> + '_ {
        self.lines.iter().map(|l| l.kind)
    }

    /// Sets one cell and re-renders that row with the table's formats.
    pub fn set_value(&mut self, row: usize, col: usize, value: GdbValue) -> Result<(), CoreError> {
        let spec = self
            .formats
            .get(col)
            .ok_or_else(|| CoreError::OutOfBounds(format!("column {col} does not exist")))?;
        let value = normalize(spec, value)?;
        let cells = self
            .rows
            .get_mut(row)
            .ok_or_else(|| CoreError::OutOfBounds(format!("row {row} does not exist")))?;
        cells[col] = value;
        let text = render_row(&self.formats, cells);
        let line = self
            .lines
            .iter_mut()
            .find(|l| l.kind == LineKind::Row(row))
            .expect("every row has a line");
        line.text = text;
        Ok(())
    }

    /// Appends a row after the last row (or at the end of the table).
    pub fn push_row(&mut self, values: Vec<GdbValue>) -> Result<(), CoreError> {
        if values.len() != self.formats.len() {
            return Err(CoreError::InvalidTable(format!(
                "{} values for {} columns",
                values.len(),
                self.formats.len()
            )));
        }
        let values = self
            .formats
            .iter()
            .zip(values)
            .map(|(spec, v)| normalize(spec, v))
            .collect::<Result<Vec<_>, _>>()?;
        let text = render_row(&self.formats, &values);
        self.rows.push(values);
        let at = self
            .lines
            .iter()
            .rposition(|l| matches!(l.kind, LineKind::Row(_)))
            .map_or(self.lines.len(), |i| i + 1);
        if let Some(prev) = at.checked_sub(1).and_then(|i| self.lines.get_mut(i))
            && prev.eol.is_empty()
        {
            prev.eol = "\n".to_owned();
        }
        self.lines.insert(
            at,
            Line {
                kind: LineKind::Row(self.rows.len() - 1),
                text,
                eol: "\n".to_owned(),
            },
        );
        Ok(())
    }

    /// Re-renders a row from its typed values without changing the table.
    pub fn render_row(&self, row: usize) -> Option<String> {
        self.rows
            .get(row)
            .map(|cells| render_row(&self.formats, cells))
    }
}

impl std::fmt::Display for GdbTable {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        for l in &self.lines {
            f.write_str(&l.text)?;
            f.write_str(&l.eol)?;
        }
        Ok(())
    }
}

impl std::str::FromStr for GdbTable {
    type Err = CoreError;
    fn from_str(s: &str) -> Result<Self, CoreError> {
        Self::parse(s)
    }
}

/// Checks that `v` fits the column, turning integers into floats for
/// float columns so the typed rows match what parsing the text gives.
fn normalize(spec: &FormatSpec, v: GdbValue) -> Result<GdbValue, CoreError> {
    match (spec.column_type(), v) {
        (ColumnType::Float, GdbValue::Int(i)) => Ok(GdbValue::Float(i as f64)),
        (_, v @ GdbValue::Null)
        | (ColumnType::Str, v @ GdbValue::Str(_))
        | (ColumnType::Int, v @ GdbValue::Int(_))
        | (ColumnType::Float, v @ GdbValue::Float(_)) => Ok(v),
        (_, v) => Err(CoreError::InvalidTable(format!(
            "{v:?} does not fit a {} column",
            spec.text
        ))),
    }
}

/// Renders cells separated by single spaces, as NMRPipe writes tables.
fn render_row(formats: &[FormatSpec], cells: &[GdbValue]) -> String {
    let mut out = String::new();
    for (i, (spec, v)) in formats.iter().zip(cells).enumerate() {
        if i > 0 {
            out.push(' ');
        }
        let _ = write!(out, "{}", spec.format(v));
    }
    out
}

/// Splits a row on whitespace; `"..."` groups a string with spaces. Returns
/// each token and whether it was quoted.
fn tokenize(text: &str) -> Result<Vec<(String, bool)>, String> {
    let mut out = Vec::new();
    let mut chars = text.chars().peekable();
    loop {
        while chars.peek().is_some_and(|c| c.is_whitespace()) {
            chars.next();
        }
        let Some(&c) = chars.peek() else {
            return Ok(out);
        };
        let mut tok = String::new();
        if c == '"' {
            chars.next();
            loop {
                match chars.next() {
                    Some('"') => break,
                    Some(c) => tok.push(c),
                    None => return Err("unterminated quoted string".to_owned()),
                }
            }
            out.push((tok, true));
        } else {
            while let Some(&c) = chars.peek().filter(|c| !c.is_whitespace()) {
                tok.push(c);
                chars.next();
            }
            out.push((tok, false));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fmt(spec: &str, v: GdbValue) -> String {
        FormatSpec::parse(spec).unwrap().format(&v)
    }

    #[test]
    fn printf_matches_c() {
        use GdbValue::*;
        assert_eq!(fmt("%5d", Int(1)), "    1");
        assert_eq!(fmt("%-5d", Int(-12)), "-12  ");
        assert_eq!(fmt("%05d", Int(-12)), "-0012");
        assert_eq!(fmt("%+d", Int(7)), "+7");
        assert_eq!(fmt("%8.3f", Float(10.4519)), "  10.452");
        assert_eq!(fmt("%.0f", Float(2.5)), "2");
        assert_eq!(fmt("%+e", Float(119.6545)), "+1.196545e+02");
        assert_eq!(fmt("%e", Float(-0.000123)), "-1.230000e-04");
        assert_eq!(fmt("%.2E", Float(1e123)), "1.00E+123");
        assert_eq!(fmt("%g", Float(0.0001)), "0.0001");
        assert_eq!(fmt("%g", Float(0.00001)), "1e-05");
        assert_eq!(fmt("%g", Float(123456789.0)), "1.23457e+08");
        assert_eq!(fmt("%g", Float(100.0)), "100");
        assert_eq!(fmt("%.3g", Float(2.50)), "2.5");
        assert_eq!(fmt("%-6s", Str("G12".into())), "G12   ");
        assert_eq!(fmt("%.2s", Str("G12".into())), "G1");
        assert_eq!(fmt("%s", Str("a b".into())), "\"a b\"");
        assert_eq!(fmt("%8.3f", Null), "    None");
        assert_eq!(fmt("%f", Float(f64::NAN)), "nan");
        assert!(FormatSpec::parse("%q").is_err());
        assert!(FormatSpec::parse("5d").is_err());
        assert_eq!(
            FormatSpec::parse("%ld").unwrap().column_type(),
            ColumnType::Int
        );
    }

    const TABLE: &str = "REMARK test\r\nDATA X_AXIS HN 1 128 11.952ppm 6.000ppm\n\n\
        VARS INDEX X_PPM HEIGHT ASS\nFORMAT %4d %8.3f %+e %s\nNULLSTRING *\n\n\
        \x20  1    8.120 +1.234000e+06 G12N\n   2    7.000 -5.000000e+00 \"two words\"\n\
        \x20  3     None +0.000000e+00 None";

    #[test]
    fn round_trips_and_types_rows() {
        let t = GdbTable::parse(TABLE).unwrap();
        assert_eq!(t.to_string(), TABLE);
        assert_eq!(t.vars(), ["INDEX", "X_PPM", "HEIGHT", "ASS"]);
        assert_eq!(t.rows().len(), 3);
        assert_eq!(t.value(0, "INDEX"), Some(&GdbValue::Int(1)));
        assert_eq!(t.value(0, "HEIGHT").unwrap().as_f64(), Some(1.234e6));
        assert_eq!(t.value(1, "ASS").unwrap().as_str(), Some("two words"));
        assert_eq!(t.value(2, "X_PPM"), Some(&GdbValue::Null));
        assert_eq!(t.value(2, "ASS"), Some(&GdbValue::Null));
        assert_eq!(
            t.lines_of(LineKind::Remark).collect::<Vec<_>>(),
            ["REMARK test"]
        );
        assert_eq!(t.lines_of(LineKind::Directive).count(), 1);
        for r in 0..2 {
            let line = t.lines.iter().find(|l| l.kind == LineKind::Row(r)).unwrap();
            assert_eq!(t.render_row(r).unwrap().trim(), line.text.trim());
        }
    }

    #[test]
    fn edits_rerender_only_the_changed_row() {
        let mut t = GdbTable::parse(TABLE).unwrap();
        t.set_value(1, 1, GdbValue::Float(6.5)).unwrap();
        let s = t.to_string();
        assert!(s.contains("\n   2    6.500 -5.000000e+00 \"two words\"\n"));
        assert!(s.starts_with("REMARK test\r\n"));
        assert!(t.set_value(1, 0, GdbValue::Str("x".into())).is_err());
        assert!(t.set_value(9, 0, GdbValue::Int(1)).is_err());
        t.push_row(vec![
            GdbValue::Int(4),
            GdbValue::Float(9.0),
            GdbValue::Int(3),
            GdbValue::Str("K5".into()),
        ])
        .unwrap();
        let s = t.to_string();
        assert!(s.ends_with("None\n   4    9.000 +3.000000e+00 K5\n"));
        let back = GdbTable::parse(&s).unwrap();
        assert_eq!(back.rows(), t.rows());
        assert!(t.push_row(vec![GdbValue::Int(1)]).is_err());
    }

    #[test]
    fn builds_new_tables_and_rejects_bad_rows() {
        let mut t = GdbTable::new(&["INDEX", "X_PPM"], &["%5d", "%8.3f"]).unwrap();
        t.push_row(vec![GdbValue::Int(1), GdbValue::Float(8.25)])
            .unwrap();
        assert_eq!(
            t.to_string(),
            "VARS   INDEX X_PPM\nFORMAT %5d %8.3f\n\n    1    8.250\n"
        );
        assert!(GdbTable::new(&["A"], &[]).is_err());
        let base = "VARS A B\nFORMAT %d %f\n";
        assert!(GdbTable::parse(&format!("{base}1\n")).is_err());
        assert!(GdbTable::parse(&format!("{base}x 1.0\n")).is_err());
        assert!(GdbTable::parse(&format!("{base}1 \"2\"\n")).is_err());
        assert!(GdbTable::parse(&format!("{base}1 \"2\n")).is_err());
        assert!(GdbTable::parse("VARS A B\nFORMAT %d\n").is_err());
    }
}
