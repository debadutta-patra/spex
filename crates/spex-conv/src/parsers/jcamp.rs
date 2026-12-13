//! Minimal JCAMP-DX reader for Bruker `acqus`-style parameter files.
//!
//! Handles `##$NAME= value` scalars, `<string>` values, `(0..N)` arrays whose
//! values follow on the next lines, and `$$` comment lines.

use std::collections::BTreeMap;

#[derive(Debug, Clone, PartialEq)]
pub enum JcampValue {
    Scalar(String),
    Array(Vec<String>),
}

#[derive(Debug, Clone, Default)]
pub struct JcampFile {
    pub params: BTreeMap<String, JcampValue>,
}

fn unquote(s: &str) -> String {
    let s = s.trim();
    s.strip_prefix('<')
        .and_then(|r| r.strip_suffix('>'))
        .unwrap_or(s)
        .to_string()
}

impl JcampFile {
    pub fn parse(text: &str) -> Self {
        let mut params = BTreeMap::new();
        let mut current: Option<(String, Vec<String>, bool)> = None; // name, tokens, is_array

        let mut flush = |cur: Option<(String, Vec<String>, bool)>| {
            if let Some((name, toks, is_array)) = cur {
                let v = if is_array {
                    JcampValue::Array(toks.iter().map(|t| unquote(t)).collect())
                } else {
                    JcampValue::Scalar(unquote(&toks.join(" ")))
                };
                params.insert(name, v);
            }
        };

        for line in text.lines() {
            if line.starts_with("$$") {
                continue;
            }
            if let Some(rest) = line.strip_prefix("##") {
                flush(current.take());
                let Some((name, value)) = rest.split_once('=') else {
                    continue;
                };
                let name = name.trim().trim_start_matches('$').to_string();
                let value = value.trim();
                if value.starts_with('(') && value.contains("..") && value.ends_with(')') {
                    current = Some((name, Vec::new(), true));
                } else {
                    current = Some((name, vec![value.to_string()], false));
                }
            } else if let Some((_, toks, is_array)) = current.as_mut() {
                if *is_array {
                    toks.extend(line.split_whitespace().map(str::to_string));
                } else {
                    toks.push(line.trim().to_string());
                }
            }
        }
        flush(current.take());
        JcampFile { params }
    }

    pub fn scalar(&self, name: &str) -> Option<&str> {
        match self.params.get(name)? {
            JcampValue::Scalar(s) => Some(s.as_str()),
            JcampValue::Array(_) => None,
        }
    }

    pub fn array(&self, name: &str) -> Option<&[String]> {
        match self.params.get(name)? {
            JcampValue::Array(a) => Some(a.as_slice()),
            JcampValue::Scalar(_) => None,
        }
    }

    pub fn f64(&self, name: &str) -> Option<f64> {
        self.scalar(name)?.trim().parse().ok()
    }

    pub fn i64(&self, name: &str) -> Option<i64> {
        let s = self.scalar(name)?.trim();
        s.parse::<i64>()
            .ok()
            .or_else(|| s.parse::<f64>().ok().map(|f| f as i64))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_scalars_strings_arrays() {
        let f = JcampFile::parse(
            "##TITLE= Parameter file\n$$ comment\n##$TD= 256\n##$NUC1= <1H>\n##$IN= (0..3)\n0.1 0.2\n0.3 0.4\n##$GRPDLY= 67.98\n##END=\n",
        );
        assert_eq!(f.i64("TD"), Some(256));
        assert_eq!(f.scalar("NUC1"), Some("1H"));
        assert_eq!(f.array("IN").unwrap().len(), 4);
        assert_eq!(f.scalar("GRPDLY"), Some("67.98"));
        assert_eq!(f.scalar("TITLE"), Some("Parameter file"));
    }
}
