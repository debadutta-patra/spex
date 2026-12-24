//! nmrDraw's Macro Edit menus: the script templates and help texts of the
//! user's own NMRPipe (`docs/specs/SCRIPT_EDITOR.md`).
//!
//! `$NMRTXT/proc.tab` lists them:
//!
//! ```text
//! >Menu
//! #Entry
//! @template.com        a file of the same folder, or the text itself
//! ?
//! @help.help
//! <
//! ```
//!
//! They are read each time and never copied into spex: they belong to
//! NMRPipe, and the installed version is the one that runs.

use std::path::Path;

use crate::RunnerError;
use crate::env::{ALLOWED_TOOLS, FORBIDDEN_TOOLS, SCRIPT_HELPERS, SCRIPT_TOOLS, Toolchain};
use crate::proc1d::text_dir;
use crate::script_ast::ComScript;

/// The table of the menus, in NMRPipe's text directory.
pub const TEMPLATE_TABLE: &str = "proc.tab";

/// Larger files are not templates or help texts (the largest is 5 kB).
const MAX_FILE: u64 = 256 * 1024;

/// One menu of the table.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TemplateMenu {
    pub label: String,
    pub entries: Vec<Template>,
}

/// One entry of a menu.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Template {
    pub label: String,
    /// What it puts into the script, newline-terminated.
    pub text: String,
    /// Its help texts, by name ([`HelpText::name`]).
    pub help: Vec<String>,
    /// Why spex cannot run it, if it cannot.
    pub unavailable: Option<String>,
}

/// One help file: `nmrPipe.FT` for `nmrPipe.FT.help`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HelpText {
    pub name: String,
    pub text: String,
}

/// The menus, and every help text of the folder by name.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Templates {
    pub menus: Vec<TemplateMenu>,
    pub help: Vec<HelpText>,
}

/// Reads the templates of an installation.
pub fn read_templates(tc: &Toolchain) -> Result<Templates, RunnerError> {
    let nmrbin = tc.nmrbin();
    let com = tc.com_dir();
    read_from(&text_dir(tc), |name| {
        nmrbin.join(name).is_file() || com.join(name).is_file()
    })
}

/// [`read_templates`] from `dir`; `is_nmrpipe` tells NMRPipe's programs from
/// the system's (`rm`, `echo`).
fn read_from(dir: &Path, is_nmrpipe: impl Fn(&str) -> bool) -> Result<Templates, RunnerError> {
    let help = read_help(dir)?;
    let table = read_text(&dir.join(TEMPLATE_TABLE))?;
    let mut menus: Vec<TemplateMenu> = Vec::new();
    for raw in parse_table(&table) {
        let mut entries = Vec::new();
        for e in raw.entries {
            let mut text = String::new();
            let mut unavailable = None;
            for line in &e.body {
                match line.strip_prefix('@') {
                    None => {
                        text.push_str(line.trim_end());
                        text.push('\n');
                    }
                    // Nothing outside the folder is read, whatever the table says.
                    Some(name) if !is_file_name(name.trim()) => {
                        unavailable = Some(format!("{} is not a file name", name.trim()));
                    }
                    Some(name) => match read_text(&dir.join(name.trim())) {
                        Ok(t) => {
                            text.push_str(t.trim_end());
                            text.push('\n');
                        }
                        Err(_) => {
                            unavailable = Some(format!("NMRPipe's {} is missing", name.trim()));
                        }
                    },
                }
            }
            let unavailable = unavailable.or_else(|| refused(&text, &is_nmrpipe));
            let names = e.help.iter().filter_map(|l| {
                let name = l.strip_prefix('@')?.trim();
                // `proc.tab` has one `.hel`.
                let name = name
                    .strip_suffix(".help")
                    .or_else(|| name.strip_suffix(".hel"))?;
                help.iter()
                    .any(|h| h.name == name)
                    .then(|| name.to_string())
            });
            entries.push(Template {
                label: e.label,
                help: names.collect(),
                text,
                unavailable,
            });
        }
        menus.push(TemplateMenu {
            label: raw.label,
            entries,
        });
    }
    Ok(Templates { menus, help })
}

/// The first program of `text` that spex does not run (invariant 1).
fn refused(text: &str, is_nmrpipe: &impl Fn(&str) -> bool) -> Option<String> {
    ComScript::parse(text)
        .all_stages()
        .iter()
        .flat_map(|s| {
            // `exec nmrWish "$0"` starts a Tcl script.
            let started = matches!(s.program_name(), "exec" | "csh" | "sh" | "nice" | "time")
                .then(|| s.args.iter().find(|a| !a.value.starts_with('-')))
                .flatten()
                .map(|a| a.value.rsplit('/').next().unwrap_or(&a.value).to_string());
            [Some(s.program_name().to_string()), started]
        })
        .flatten()
        .find(|n| {
            let n = n.as_str();
            FORBIDDEN_TOOLS.contains(&n)
                || n.ends_with(".tcl")
                || (is_nmrpipe(n)
                    && ![ALLOWED_TOOLS, SCRIPT_HELPERS, SCRIPT_TOOLS]
                        .iter()
                        .any(|list| list.contains(&n)))
        })
        .map(|n| format!("It runs {n}, which spex does not run"))
}

struct RawMenu {
    label: String,
    entries: Vec<RawEntry>,
}

struct RawEntry {
    label: String,
    body: Vec<String>,
    help: Vec<String>,
}

/// The table's menus. A `>` starts one even when the menu before it is not
/// closed with `<`: nmrDraw 12.6 lists "4D Input/Output" inside "3D
/// Input/Output" because of that slip in the table.
fn parse_table(table: &str) -> Vec<RawMenu> {
    let mut menus: Vec<RawMenu> = Vec::new();
    let mut in_help = false;
    for line in table.lines() {
        if let Some(label) = line.strip_prefix('>') {
            menus.push(RawMenu {
                label: label.trim().into(),
                entries: Vec::new(),
            });
            in_help = false;
        } else if let Some(menu) = menus.last_mut() {
            if let Some(label) = line.strip_prefix('#') {
                menu.entries.push(RawEntry {
                    label: label.trim().into(),
                    body: Vec::new(),
                    help: Vec::new(),
                });
                in_help = false;
            } else if line.trim() == "?" {
                in_help = true;
            } else if line.trim() != "<"
                && let Some(entry) = menu.entries.last_mut()
            {
                if in_help {
                    entry.help.push(line.into());
                } else {
                    entry.body.push(line.into());
                }
            }
        }
    }
    menus.retain(|m| !m.entries.is_empty());
    menus
}

/// Every `*.help` of the folder, sorted by name; unreadable ones are left out.
fn read_help(dir: &Path) -> Result<Vec<HelpText>, RunnerError> {
    let mut help: Vec<HelpText> = std::fs::read_dir(dir)
        .map_err(|e| RunnerError::io(dir, e))?
        .flatten()
        .filter_map(|e| {
            let file = e.file_name();
            Some(HelpText {
                name: file.to_str()?.strip_suffix(".help")?.to_string(),
                text: read_text(&e.path()).ok()?,
            })
        })
        .collect();
    help.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(help)
}

fn is_file_name(name: &str) -> bool {
    !name.is_empty() && name != "." && name != ".." && !name.contains(['/', '\\', '\0'])
}

fn read_text(path: &Path) -> Result<String, RunnerError> {
    let meta = std::fs::metadata(path).map_err(|e| RunnerError::io(path, e))?;
    if !meta.is_file() || meta.len() > MAX_FILE {
        return Err(RunnerError::Script(format!(
            "{} is not a text file of NMRPipe",
            path.display()
        )));
    }
    let bytes = std::fs::read(path).map_err(|e| RunnerError::io(path, e))?;
    Ok(String::from_utf8_lossy(&bytes).replace("\r\n", "\n"))
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;

    struct Dir(PathBuf);

    impl Dir {
        fn new(tag: &str, files: &[(&str, &str)]) -> Self {
            let root =
                std::env::temp_dir().join(format!("spex-templates-{tag}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&root);
            std::fs::create_dir_all(&root).unwrap();
            for (name, text) in files {
                std::fs::write(root.join(name), text).unwrap();
            }
            Self(root)
        }

        fn read(&self) -> Templates {
            read_from(&self.0, |n| ["nmrPipe", "otherTool"].contains(&n)).unwrap()
        }
    }

    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn menus_entries_and_help_of_the_table() {
        let d = Dir::new(
            "table",
            &[
                (
                    TEMPLATE_TABLE,
                    ">First\n#From a file \n@a.com\n?\n@nmrPipe.FT.help\n@gone.help\n\
                     #A stage\n| nmrPipe  -fn FT        \\\n?\n@nmrPipe.FT.hel\n\
                     >Second, after an unclosed one\n#Plain\necho hi\n<\n",
                ),
                ("a.com", "#!/bin/csh\r\n\r\nnmrPipe -in a -out b\n\n"),
                ("nmrPipe.FT.help", "FT options\n"),
            ],
        );
        let t = d.read();
        assert_eq!(t.menus.len(), 2);
        let first = &t.menus[0].entries;
        assert_eq!(first[0].label, "From a file");
        assert_eq!(first[0].text, "#!/bin/csh\n\nnmrPipe -in a -out b\n");
        assert_eq!(first[0].help, ["nmrPipe.FT"]);
        assert_eq!(first[1].text, "| nmrPipe  -fn FT        \\\n");
        assert_eq!(first[1].help, ["nmrPipe.FT"]);
        assert_eq!(t.menus[1].label, "Second, after an unclosed one");
        assert_eq!(t.menus[1].entries[0].text, "echo hi\n");
        assert!(
            t.menus
                .iter()
                .flat_map(|m| &m.entries)
                .all(|e| e.unavailable.is_none())
        );
        assert_eq!(t.help[0].text, "FT options\n");
    }

    #[test]
    fn what_spex_does_not_run_says_so() {
        let d = Dir::new(
            "refused",
            &[
                (
                    TEMPLATE_TABLE,
                    ">M\n#wish\n@w.com\n?\n#other\notherTool -in a\n?\n#gone\n@none.com\n?\n#ok\nrm -f x\n?\n<\n",
                ),
                (
                    "w.com",
                    "#!/bin/sh\n# restarts \\\nexec nmrWish \"$0\" -- \"$@\"\n",
                ),
            ],
        );
        let why: Vec<_> = d.read().menus[0]
            .entries
            .iter()
            .map(|e| e.unavailable.clone().unwrap_or_default())
            .collect();
        assert!(why[0].contains("nmrWish"), "{why:?}");
        assert!(why[1].contains("otherTool"), "{why:?}");
        assert!(why[2].contains("none.com"), "{why:?}");
        assert_eq!(why[3], "");
    }

    #[test]
    fn names_that_leave_the_folder_are_not_read() {
        let d = Dir::new(
            "outside",
            &[(
                TEMPLATE_TABLE,
                ">M\n#up\n@../secret\n?\n#abs\n@/etc/hostname\n?\n<\n",
            )],
        );
        for e in &d.read().menus[0].entries {
            assert_eq!(e.text, "");
            assert!(
                e.unavailable
                    .as_deref()
                    .unwrap()
                    .contains("not a file name")
            );
        }
    }

    #[test]
    fn a_folder_without_the_table_is_an_error() {
        let d = Dir::new("none", &[]);
        assert!(read_from(&d.0, |_| false).is_err());
    }
}
