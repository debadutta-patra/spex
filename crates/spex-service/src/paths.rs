//! Paths as clients see them.
//!
//! The frontend and NMRPipe scripts separate folders with `/`. Windows takes
//! that form too, so there every path leaves the backend as `C:/data/a.ft2`:
//! without the `\\?\` that canonical paths have, and with `/` for `\`.
//! Requests may use either form.

use std::path::{Path, PathBuf};

/// `path` as text for a client or a script.
pub fn shown(path: &Path) -> String {
    let text = path.to_string_lossy();
    if cfg!(windows) {
        from_windows(&text)
    } else {
        text.into_owned()
    }
}

/// `path` below `root`, whichever of the two is canonical: `\\?\C:\data`
/// holds `C:/data/a.ft2` too.
pub fn below(root: &Path, path: &Path) -> Option<PathBuf> {
    if cfg!(windows) {
        let (root, path) = (shown(root), shown(path));
        Path::new(&path)
            .strip_prefix(&root)
            .ok()
            .map(Path::to_owned)
    } else {
        path.strip_prefix(root).ok().map(Path::to_owned)
    }
}

/// `\\?\C:\data\a.ft2` → `C:/data/a.ft2`; `\\?\UNC\host\share` →
/// `//host/share`.
fn from_windows(text: &str) -> String {
    let plain = match text.strip_prefix(r"\\?\") {
        Some(rest) => match rest.strip_prefix(r"UNC\") {
            Some(share) => format!(r"\\{share}"),
            None => rest.to_owned(),
        },
        None => text.to_owned(),
    };
    plain.replace('\\', "/")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_paths_lose_their_prefix_and_backslashes() {
        for (path, want) in [
            (r"\\?\C:\data\my set\a.ft2", "C:/data/my set/a.ft2"),
            (r"\\?\C:\", "C:/"),
            (
                r"\\?\UNC\nmr\share\ft\test%03d.ft3",
                "//nmr/share/ft/test%03d.ft3",
            ),
            (r"C:\data\a.ft2", "C:/data/a.ft2"),
            ("C:/data\\nmrproc.com", "C:/data/nmrproc.com"),
            (r"ft\test%03d.ft3", "ft/test%03d.ft3"),
        ] {
            assert_eq!(from_windows(path), want);
        }
    }

    #[test]
    fn a_shown_path_opens_the_same_file() {
        let dir = std::env::temp_dir().canonicalize().unwrap();
        let shown = shown(&dir);
        assert!(!shown.contains(r"\\?\"), "{shown}");
        assert_eq!(Path::new(&shown).canonicalize().unwrap(), dir);
    }

    #[test]
    fn a_path_is_found_below_its_root_in_either_form() {
        let root = std::env::temp_dir().canonicalize().unwrap();
        let file = root.join("ft").join("a.ft2");
        for path in [file.clone(), shown(&file).into()] {
            assert_eq!(below(&root, &path).unwrap(), Path::new("ft/a.ft2"));
        }
        assert_eq!(below(&file, &root), None);
    }

    #[cfg(unix)]
    #[test]
    fn a_backslash_in_a_unix_name_stays() {
        assert_eq!(shown(Path::new(r"/data/a\b.ft2")), r"/data/a\b.ft2");
    }
}
