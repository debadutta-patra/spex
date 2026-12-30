//! The processed versions of one experiment, as nmrDraw's strips compare them
//! (`scrollMaster.com`): the cubes in the folders beside the one that is open,
//! such as `ft/`, `lp/`, `smile/` and `ist_nonuszf/`.

use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::{ServiceError, SpexService};

/// `scrollMaster.com`'s `-specName`s.
const CUBE_NAMES: [&str; 4] = [
    "test%03d.ft3",
    "spec%03d.ft3",
    "test%04d.ft3",
    "spec%04d.ft3",
];

/// Another processed version of a spectrum.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct SpectrumVersion {
    /// Its folder's name.
    pub name: String,
    /// The `%03d` template to open.
    pub path: String,
}

/// Whether `dir` is a folder that basicFT's and the NUS scripts put a cube in.
fn is_output_folder(dir: &Path) -> bool {
    let name = dir
        .file_name()
        .map_or_else(String::new, |n| n.to_string_lossy().to_lowercase());
    let stem = name.strip_suffix("_us").unwrap_or(&name);
    let stem = stem.strip_suffix("_nonuszf").unwrap_or(stem);
    [
        "ft", "lp", "ist", "rist", "smile", "hmsist", "nesta", "maxent",
    ]
    .contains(&stem)
}

/// The versions beside the cube at `template`, in the order they are shown:
/// the plain transform, linear prediction, then by name. Empty when nothing
/// says that the folder above holds one experiment, or strips of different
/// samples would be compared.
fn versions_beside(template: &Path) -> std::io::Result<Vec<(String, PathBuf)>> {
    let (Some(own), Some(file)) = (template.parent(), template.file_name()) else {
        return Ok(Vec::new());
    };
    let file = file.to_string_lossy();
    let Some(experiment) = own.parent().filter(|_| file.contains('%')) else {
        return Ok(Vec::new());
    };
    let acquired = ["fid.com", "fid", "acqus", "procpar"];
    if !is_output_folder(own) && !acquired.iter().any(|n| experiment.join(n).exists()) {
        return Ok(Vec::new());
    }
    let mut found = Vec::new();
    for entry in std::fs::read_dir(experiment)? {
        let dir = entry?.path();
        let Some(name) = dir.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if name.starts_with('.') || dir == own || !dir.is_dir() {
            continue;
        }
        let first = |mask: &str| mask.replace("%03d", "001").replace("%04d", "0001");
        if let Some(mask) = CUBE_NAMES.iter().find(|m| dir.join(first(m)).is_file()) {
            found.push((name.to_owned(), dir.join(mask)));
        }
    }
    let place = |name: &str| match name {
        "ft" => 0,
        "lp" => 1,
        _ => 2,
    };
    found.sort_by(|(a, _), (b, _)| (place(a), a).cmp(&(place(b), b)));
    Ok(found)
}

impl SpexService {
    /// The other processed versions of open spectrum `id`: folder names and
    /// templates. Blocking.
    pub fn spectrum_versions(&self, id: &str) -> Result<Vec<(String, PathBuf)>, ServiceError> {
        self.spectra().with_spectrum(id, |path, _| {
            versions_beside(path)
                .map_err(|e| ServiceError::Io(format!("{}: {e}", crate::paths::shown(path))))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_versions_of_one_experiment() {
        let root = std::env::temp_dir().join(format!("spex-versions-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let touch = |p: &str| {
            let p = root.join(p);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, b"").unwrap();
        };
        for f in [
            "57/ft/test001.ft3",
            "57/smile/test001.ft3",
            "57/lp/test001.ft3",
            "57/ist_nonuszf/spec0001.ft3",
            // Not cubes, or not by a name that is looked for.
            "57/ft2/test001.ft2",
            "57/cnoesy/cnoesy001.ft3",
            "57/.spex-scratch-1/test001.ft3",
            "57/hn.proj.tab",
            // Two samples, a cube each.
            "cubes/hnca/test001.ft3",
            "cubes/hnco/test001.ft3",
        ] {
            touch(f);
        }
        let names = |p: &str| -> Vec<String> {
            versions_beside(&root.join(p))
                .unwrap()
                .into_iter()
                .map(|(n, _)| n)
                .collect()
        };
        assert_eq!(
            names("57/ft/test%03d.ft3"),
            ["lp", "ist_nonuszf", "smile"].map(String::from)
        );
        assert_eq!(
            names("57/smile/test%03d.ft3"),
            ["ft", "lp", "ist_nonuszf"].map(String::from)
        );
        let ist = &versions_beside(&root.join("57/ft/test%03d.ft3")).unwrap()[1];
        assert_eq!(ist.1, root.join("57/ist_nonuszf/spec%04d.ft3"));
        // A folder of any name counts once the experiment's own files are there.
        assert!(names("57/cnoesy/cnoesy%03d.ft3").is_empty());
        touch("57/fid.com");
        assert_eq!(names("57/cnoesy/cnoesy%03d.ft3").len(), 4);
        assert!(names("cubes/hnca/test%03d.ft3").is_empty());
        std::fs::remove_dir_all(&root).unwrap();
    }
}
