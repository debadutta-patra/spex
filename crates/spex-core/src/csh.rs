//! Text that goes into the C shell scripts spex writes (`fid.com`,
//! processing scripts).

/// Quotes a word for csh when it has special characters.
///
/// csh replaces `!` from its history even between single quotes, and in
/// scripts too, so each `!` stands outside the quotes with a backslash. A
/// line break cannot be quoted: check for control characters first.
pub fn csh_quote(s: &str) -> String {
    if !s.is_empty()
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"/._-+%,:=@".contains(&c))
    {
        s.to_string()
    } else {
        format!("'{}'", s.replace('\'', "'\\''").replace('!', "'\\!'"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quotes_only_what_needs_it() {
        for plain in ["./fid/test%03d.fid", "../a_b-c+d,e:f=g@h.ft2", "/x/1"] {
            assert_eq!(csh_quote(plain), plain);
        }
        assert_eq!(csh_quote(""), "''");
        assert_eq!(csh_quote("my data.jdf"), "'my data.jdf'");
        assert_eq!(csh_quote("a;b`c`$d"), "'a;b`c`$d'");
        assert_eq!(csh_quote("it's"), r"'it'\''s'");
        assert_eq!(csh_quote("a!b"), r"'a'\!'b'");
        assert_eq!(csh_quote(r"a\"), r"'a\'");
    }
}
