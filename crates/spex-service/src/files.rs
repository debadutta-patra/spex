//! GDB `.tab` tables and `.com` scripts: read, edit and staged writes.
//!
//! Every write goes to a sibling staging file that is synced and renamed
//! over the target, so a reader never sees a half-written file.

use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};

use serde::{Deserialize, Serialize};
use spex_core::gdb::{ColumnType, LineKind};
use spex_core::{GdbTable, GdbValue};
use spex_runner::ComScript;

use crate::ServiceError;

/// One table cell. Numbers are typed by their column's `FORMAT` (`%d`
/// columns take integers, `%f`/`%e`/`%g` columns any number).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(untagged)]
pub enum GdbCell {
    Int(i64),
    Float(f64),
    Text(String),
    /// The `None` placeholder.
    Null,
}

impl From<&GdbValue> for GdbCell {
    fn from(v: &GdbValue) -> Self {
        match v {
            GdbValue::Int(i) => GdbCell::Int(*i),
            GdbValue::Float(f) => GdbCell::Float(*f),
            GdbValue::Str(s) => GdbCell::Text(s.clone()),
            GdbValue::Null => GdbCell::Null,
        }
    }
}

/// An NMRPipe GDB table (`NMRPIPE_FORMAT_SPEC.md` §5) as JSON.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct GdbTableDoc {
    /// `REMARK` lines, verbatim.
    #[serde(default)]
    pub remarks: Vec<String>,
    /// `DATA` lines, verbatim.
    #[serde(default)]
    pub data: Vec<String>,
    /// Column names (`VARS`).
    pub vars: Vec<String>,
    /// printf formats (`FORMAT`), one per column.
    pub formats: Vec<String>,
    /// Typed rows, one cell per column.
    pub rows: Vec<Vec<GdbCell>>,
}

impl From<&GdbTable> for GdbTableDoc {
    fn from(t: &GdbTable) -> Self {
        Self {
            remarks: t.lines_of(LineKind::Remark).map(str::to_owned).collect(),
            data: t.lines_of(LineKind::Data).map(str::to_owned).collect(),
            vars: t.vars().to_vec(),
            formats: t.formats().iter().map(|f| f.text.clone()).collect(),
            rows: t
                .rows()
                .iter()
                .map(|r| r.iter().map(GdbCell::from).collect())
                .collect(),
        }
    }
}

/// A `.com` script and its `PS` stages.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ComScriptDoc {
    pub text: String,
    /// Every `nmrPipe -fn PS` stage, in script order.
    pub ps_stages: Vec<PsStage>,
}

/// One `PS` stage of a script.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct PsStage {
    /// Original dimension the stage acts on (0 = direct/X, 1 = Y, ...),
    /// following `TP`/`ZTP`/`ATP` transposes.
    pub dim: u32,
    #[cfg_attr(feature = "openapi", schema(required = true))]
    pub p0: Option<f64>,
    #[cfg_attr(feature = "openapi", schema(required = true))]
    pub p1: Option<f64>,
}

/// Body of `PUT /files/com`.
#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct WriteComRequest {
    pub text: String,
}

/// Sets `PS -p0/-p1` on every stage acting on `dim`.
#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct PatchPsRequest {
    /// The script file.
    pub path: String,
    /// Zero-order phase (degrees).
    pub p0: f64,
    /// First-order phase (degrees).
    pub p1: f64,
    /// Original dimension (0 = direct/X).
    pub dim: u32,
    /// Patch this text (e.g. an unsaved editor buffer) instead of the file.
    #[serde(default)]
    pub text: Option<String>,
    /// Also write the result to `path` (staged and renamed).
    #[serde(default)]
    pub write: bool,
}

/// The patched script and what changed.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct PatchPsResponse {
    pub text: String,
    /// Changed lines; patching never adds or removes lines.
    pub diff: Vec<DiffLine>,
    /// Number of `PS` stages patched.
    pub stages_patched: u32,
}

/// One changed line (1-based).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct DiffLine {
    pub line: u32,
    pub old: String,
    pub new: String,
}

static NONCE: AtomicU64 = AtomicU64::new(0);

/// Writes `bytes` to a sibling staging file, syncs it and renames it over
/// `path` (AGENTS.md invariant 4).
pub fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), ServiceError> {
    use std::io::Write as _;
    let name = path
        .file_name()
        .ok_or_else(|| ServiceError::BadRequest(format!("{} has no file name", path.display())))?
        .to_string_lossy()
        .into_owned();
    let staging = path.with_file_name(format!(
        ".{name}.spex-write-{}-{}",
        std::process::id(),
        NONCE.fetch_add(1, Ordering::Relaxed)
    ));
    let result = (|| {
        let mut f = std::fs::File::create(&staging)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        std::fs::rename(&staging, path)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&staging);
    }
    result.map_err(|e| ServiceError::Io(format!("{}: {e}", path.display())))
}

fn read_text(path: &Path) -> Result<String, ServiceError> {
    std::fs::read_to_string(path).map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => ServiceError::NotFound(path.display().to_string()),
        _ => ServiceError::Io(format!("{}: {e}", path.display())),
    })
}

/// Reads a `.tab` file. Blocking.
pub fn read_tab(path: &Path) -> Result<GdbTableDoc, ServiceError> {
    let table = GdbTable::parse(&read_text(path)?)?;
    Ok(GdbTableDoc::from(&table))
}

/// Converts a JSON cell to the value its column expects.
fn to_value(cell: &GdbCell, column: ColumnType, var: &str) -> Result<GdbValue, ServiceError> {
    let wrong = || ServiceError::BadRequest(format!("{cell:?} does not fit column {var}"));
    Ok(match (column, cell) {
        (_, GdbCell::Null) => GdbValue::Null,
        (ColumnType::Int, GdbCell::Int(i)) => GdbValue::Int(*i),
        (ColumnType::Int, GdbCell::Float(f)) if f.fract() == 0.0 && f.is_finite() => {
            GdbValue::Int(*f as i64)
        }
        (ColumnType::Float, GdbCell::Int(i)) => GdbValue::Float(*i as f64),
        (ColumnType::Float, GdbCell::Float(f)) if f.is_finite() => GdbValue::Float(*f),
        (ColumnType::Str, GdbCell::Text(s)) => GdbValue::Str(s.clone()),
        (ColumnType::Str, GdbCell::Int(i)) => GdbValue::Str(i.to_string()),
        (ColumnType::Str, GdbCell::Float(f)) => GdbValue::Str(f.to_string()),
        _ => return Err(wrong()),
    })
}

/// Builds the table text for `doc`. When `existing` has the same header and
/// columns and no rows were removed, only changed rows are re-rendered and
/// new rows appended, so untouched lines keep their exact bytes.
fn render_tab(doc: &GdbTableDoc, existing: Option<GdbTable>) -> Result<GdbTable, ServiceError> {
    if let Some(mut t) = existing {
        let same = GdbTableDoc::from(&t);
        if same.remarks == doc.remarks
            && same.data == doc.data
            && same.vars == doc.vars
            && same.formats == doc.formats
            && doc.rows.len() >= t.rows().len()
        {
            let types: Vec<ColumnType> = t.formats().iter().map(|f| f.column_type()).collect();
            for (r, row) in doc.rows.iter().enumerate() {
                if row.len() != types.len() {
                    return Err(ServiceError::BadRequest(format!(
                        "row {r} has {} cells for {} columns",
                        row.len(),
                        types.len()
                    )));
                }
                let values = row
                    .iter()
                    .zip(&types)
                    .zip(&doc.vars)
                    .map(|((c, ty), var)| to_value(c, *ty, var))
                    .collect::<Result<Vec<_>, _>>()?;
                if r < t.rows().len() {
                    for (c, v) in values.into_iter().enumerate() {
                        if t.rows()[r][c] != v {
                            t.set_value(r, c, v)?;
                        }
                    }
                } else {
                    t.push_row(values)?;
                }
            }
            return Ok(t);
        }
    }
    let mut head = String::new();
    for line in doc.remarks.iter().chain(&doc.data) {
        if line.contains('\n') {
            return Err(ServiceError::BadRequest(
                "REMARK and DATA lines must not contain newlines".into(),
            ));
        }
        head.push_str(line);
        head.push('\n');
    }
    if !head.is_empty() {
        head.push('\n');
    }
    let vars: Vec<&str> = doc.vars.iter().map(String::as_str).collect();
    let formats: Vec<&str> = doc.formats.iter().map(String::as_str).collect();
    let empty = GdbTable::new(&vars, &formats)?;
    let mut t = GdbTable::parse(&format!("{head}{empty}"))?;
    let types: Vec<ColumnType> = t.formats().iter().map(|f| f.column_type()).collect();
    for (r, row) in doc.rows.iter().enumerate() {
        if row.len() != types.len() {
            return Err(ServiceError::BadRequest(format!(
                "row {r} has {} cells for {} columns",
                row.len(),
                types.len()
            )));
        }
        let values = row
            .iter()
            .zip(&types)
            .zip(&doc.vars)
            .map(|((c, ty), var)| to_value(c, *ty, var))
            .collect::<Result<Vec<_>, _>>()?;
        t.push_row(values)?;
    }
    Ok(t)
}

/// Writes a `.tab` file (staged and renamed) and returns what was written.
/// Blocking.
pub fn write_tab(path: &Path, doc: &GdbTableDoc) -> Result<GdbTableDoc, ServiceError> {
    let existing = std::fs::read_to_string(path)
        .ok()
        .and_then(|text| GdbTable::parse(&text).ok());
    let table = render_tab(doc, existing)?;
    write_atomic(path, table.to_string().as_bytes())?;
    Ok(GdbTableDoc::from(&table))
}

fn describe_com(text: String) -> ComScriptDoc {
    let script = ComScript::parse(&text);
    let ps_stages = script
        .ps_stages()
        .into_iter()
        .map(|r| PsStage {
            dim: r.dim as u32,
            p0: r.p0,
            p1: r.p1,
        })
        .collect();
    ComScriptDoc { text, ps_stages }
}

/// Reads a `.com` script. Blocking.
pub fn read_com(path: &Path) -> Result<ComScriptDoc, ServiceError> {
    Ok(describe_com(read_text(path)?))
}

/// Writes a `.com` script (staged and renamed). Blocking.
pub fn write_com(path: &Path, text: &str) -> Result<ComScriptDoc, ServiceError> {
    write_atomic(path, text.as_bytes())?;
    Ok(describe_com(text.to_owned()))
}

/// Line-level diff of two texts with the same number of lines (falls back
/// to pairing lines by position otherwise).
pub fn line_diff(old: &str, new: &str) -> Vec<DiffLine> {
    let a: Vec<&str> = old.split('\n').collect();
    let b: Vec<&str> = new.split('\n').collect();
    (0..a.len().max(b.len()))
        .filter_map(|i| {
            let (o, n) = (
                a.get(i).copied().unwrap_or(""),
                b.get(i).copied().unwrap_or(""),
            );
            (o != n).then(|| DiffLine {
                line: i as u32 + 1,
                old: o.to_owned(),
                new: n.to_owned(),
            })
        })
        .collect()
}

/// Patches `PS` in `req.text` (or the file at `path`), optionally writing
/// the result back. Blocking.
pub fn patch_ps(path: &Path, req: &PatchPsRequest) -> Result<PatchPsResponse, ServiceError> {
    let old = match &req.text {
        Some(t) => t.clone(),
        None => read_text(path)?,
    };
    let mut script = ComScript::parse(&old);
    let patched = script
        .set_ps(req.dim as usize, req.p0, req.p1)
        .map_err(|e| ServiceError::BadRequest(e.to_string()))?;
    let text = script.text().to_owned();
    if req.write {
        write_atomic(path, text.as_bytes())?;
    }
    Ok(PatchPsResponse {
        diff: line_diff(&old, &text),
        text,
        stages_patched: patched as u32,
    })
}

/// One entry of a directory listing (Settings' "…" choosers on the web).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct DirectoryEntry {
    pub name: String,
    /// The entry's path in the client's form (as the other routes take it).
    pub path: String,
    /// A directory (or a link to one).
    pub dir: bool,
}

/// A directory's entries: directories first, then files, each by name.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct DirectoryListing {
    /// The directory, in the client's form (`""` is the workspace root).
    pub path: String,
    /// The directory above, when the client may list it.
    pub parent: Option<String>,
    pub entries: Vec<DirectoryEntry>,
}

/// The entries of `dir` as `(name, is directory)`: directories first, then
/// files, each sorted by name. Hidden entries (a leading `.`) are left out.
/// Blocking.
pub fn list_directory(dir: &Path) -> Result<Vec<(String, bool)>, ServiceError> {
    if dir.exists() && !dir.is_dir() {
        return Err(ServiceError::BadRequest(format!(
            "{} is not a directory",
            dir.display()
        )));
    }
    let read = std::fs::read_dir(dir).map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => ServiceError::NotFound(dir.display().to_string()),
        _ => ServiceError::Io(format!("{}: {e}", dir.display())),
    })?;
    let mut out: Vec<(String, bool)> = read
        .filter_map(Result::ok)
        .filter_map(|e| {
            let name = e.file_name().into_string().ok()?;
            if name.starts_with('.') {
                return None;
            }
            // Follows links, so a link to a directory lists as one.
            let is_dir = std::fs::metadata(e.path())
                .map(|m| m.is_dir())
                .unwrap_or(false);
            Some((name, is_dir))
        })
        .collect();
    out.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    Ok(out)
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;

    fn golden(name: &str) -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../fixtures/golden")
            .join(name)
    }

    fn tmp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("spex-files-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn tab_round_trips_byte_for_byte_and_edits_in_place() {
        let dir = tmp("tab");
        let path = dir.join("peaks.tab");
        std::fs::copy(golden("peaks.tab"), &path).unwrap();
        let original = std::fs::read_to_string(&path).unwrap();
        let doc = read_tab(&path).unwrap();
        assert_eq!(doc.vars[0], "INDEX");
        assert_eq!(doc.rows.len(), 3);
        assert_eq!(doc.rows[0][6], GdbCell::Text("G12".into()));
        assert_eq!(doc.remarks.len(), 1);

        write_tab(&path, &doc).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), original);

        let mut edited = doc.clone();
        edited.rows[1][6] = GdbCell::Text("A25".into());
        let mut extra = edited.rows[2].clone();
        extra[0] = GdbCell::Int(4);
        edited.rows.push(extra);
        let back = write_tab(&path, &edited).unwrap();
        assert_eq!(back.rows.len(), 4);
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains("A25"));
        assert!(text.starts_with("REMARK spex Phase 0 golden peak table\n"));
        assert_eq!(read_tab(&path).unwrap(), back);

        // Removing a row rewrites the table from its parts.
        edited.rows.remove(0);
        let back = write_tab(&path, &edited).unwrap();
        assert_eq!(back.rows.len(), 3);
        assert_eq!(read_tab(&path).unwrap(), back);

        let mut wrong = edited.clone();
        wrong.rows[0][0] = GdbCell::Text("x".into());
        assert!(matches!(
            write_tab(&path, &wrong),
            Err(ServiceError::BadRequest(_))
        ));
        let leftovers = std::fs::read_dir(&dir).unwrap().count();
        assert_eq!(leftovers, 1, "no staging files remain");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn patches_ps_and_reports_a_line_diff() {
        let dir = tmp("com");
        let path = dir.join("nmrproc.com");
        std::fs::copy(golden("nmrproc.com"), &path).unwrap();
        let doc = read_com(&path).unwrap();
        assert_eq!(doc.ps_stages.len(), 2);
        assert_eq!(doc.ps_stages[0].dim, 0);
        assert_eq!(doc.ps_stages[1].dim, 1);

        let req = PatchPsRequest {
            path: "nmrproc.com".into(),
            p0: 37.5,
            p1: -112.0,
            dim: 0,
            text: None,
            write: false,
        };
        let out = patch_ps(&path, &req).unwrap();
        assert_eq!(out.stages_patched, 1);
        assert_eq!(out.diff.len(), 1);
        assert_eq!(out.diff[0].line, 3);
        assert!(out.diff[0].new.contains("PS -p0 37.5 -p1 -112.0"));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), doc.text);

        let written = patch_ps(
            &path,
            &PatchPsRequest {
                write: true,
                ..req.clone()
            },
        )
        .unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), written.text);
        assert_eq!(read_com(&path).unwrap().ps_stages[0].p0, Some(37.5));

        let bad = PatchPsRequest { dim: 3, ..req };
        assert!(matches!(
            patch_ps(&path, &bad),
            Err(ServiceError::BadRequest(_))
        ));
        assert!(matches!(
            read_com(&dir.join("missing.com")),
            Err(ServiceError::NotFound(_))
        ));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn lists_directories_first_without_hidden_entries() {
        let d = tmp("list");
        std::fs::create_dir_all(d.join("ft")).unwrap();
        std::fs::create_dir_all(d.join(".spex-scratch")).unwrap();
        for f in ["test.fid", "mask.fid", ".hidden"] {
            std::fs::write(d.join(f), b"").unwrap();
        }
        let got = list_directory(&d).unwrap();
        assert_eq!(
            got,
            vec![
                ("ft".to_owned(), true),
                ("mask.fid".to_owned(), false),
                ("test.fid".to_owned(), false),
            ]
        );
        assert!(matches!(
            list_directory(&d.join("missing")),
            Err(ServiceError::NotFound(_))
        ));
        std::fs::remove_dir_all(&d).unwrap();
    }
}
