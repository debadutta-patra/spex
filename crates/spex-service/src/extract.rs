//! Slices and planes written as NMRPipe files, and nmrDraw's Auto-Process
//! 1D (`P1-25`).
//!
//! - `POST /processing/extract`: Extract 2D (`H`/`V`/`G`/`U`/`Y`, nmrDraw
//!   writes `ext.dat` in the working folder and opens it) and Write (`w`):
//!   the vector or plane through a point, staged and renamed (invariant 4).
//! - `POST /processing/proc1d`: writes the slice to `proc1D.dat` beside the
//!   data and returns the script that runs `proc1d.com` on it
//!   (`spex_runner::proc1d`); the client runs it as a text job and opens
//!   `proc1D.ft1`.

use std::path::Path;

use serde::{Deserialize, Serialize};
use spex_core::storage::Spectrum;
use spex_core::{Extracted, PhysicalAxis, extract_plane, extract_vector};
use spex_runner::proc1d::{
    self, PROC1D_INPUT, PROC1D_OUTPUT, Proc1dArgs, Proc1dPhases, bind_macro, find_macro,
};

use crate::{ServiceError, SpexService};

/// Body of `POST /processing/extract`.
#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ExtractRequest {
    /// The spectrum (file or `%03d` template).
    pub input: String,
    /// The file to write (nmrDraw's Extract 2D: `ext.dat` in the working
    /// folder). Replaced atomically.
    pub output: String,
    /// One physical axis (0 = X .. 3 = A) for a 1D vector, or two
    /// (horizontal, vertical) for a 2D plane.
    pub axes: Vec<usize>,
    /// Point index on each physical axis (X, Y, Z, A); the entries of
    /// `axes` are ignored, missing ones are 0.
    pub coords: Vec<usize>,
}

/// What `POST /processing/extract` wrote.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ExtractWritten {
    /// `output` as requested.
    pub path: String,
    /// 1 or 2.
    pub dims: usize,
    /// Points along the first axis (complex points for a complex vector).
    pub width: usize,
    /// Rows (1 for a vector).
    pub height: usize,
    /// A vector kept its imaginary part.
    pub complex: bool,
}

/// Body of `POST /processing/proc1d`.
#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct Proc1dRequest {
    /// The spectrum the slice comes from (file or `%03d` template).
    pub input: String,
    /// Physical axis the slice runs along (0 = X .. 3 = A).
    pub axis: usize,
    /// Point index on each physical axis (X, Y, Z, A); `axis`'s is ignored.
    pub coords: Vec<usize>,
    /// P0 of the X, Y, Z and A axes for the macro's `XP0 … AP0` (missing
    /// ones are 0).
    #[serde(default)]
    pub p0: Vec<f64>,
    /// P1 of the X, Y, Z and A axes (`XP1 … AP1`).
    #[serde(default)]
    pub p1: Vec<f64>,
}

/// The Auto-Process 1D job: run `text` in `cwd`, then open `output`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct Proc1dScript {
    /// nmrDraw's `set XP0 …` lines, `set argv`, then the macro bound to
    /// `proc1D.dat` and `proc1D.ft1`.
    pub text: String,
    /// The data's folder, as the client names it.
    pub cwd: String,
    /// The macro used: the folder's `proc1d.com`, else NMRPipe's.
    pub macro_path: String,
    /// The slice written for the macro (`cwd`/`proc1D.dat`).
    pub input: String,
    /// The processed slice the job writes (`cwd`/`proc1D.ft1`).
    pub output: String,
}

fn coords4(coords: &[usize]) -> Result<[usize; 4], ServiceError> {
    if coords.len() > 4 {
        return Err(ServiceError::BadRequest(format!(
            "coords has {} entries; at most 4 (X, Y, Z, A)",
            coords.len()
        )));
    }
    let mut out = [0; 4];
    out[..coords.len()].copy_from_slice(coords);
    Ok(out)
}

fn values4(v: &[f64], name: &str) -> Result<[f64; 4], ServiceError> {
    if v.len() > 4 || v.iter().any(|x| !x.is_finite()) {
        return Err(ServiceError::BadRequest(format!(
            "{name} takes up to 4 finite values (X, Y, Z, A)"
        )));
    }
    let mut out = [0.0; 4];
    out[..v.len()].copy_from_slice(v);
    Ok(out)
}

/// The folder part of a client path (`"."` for a bare name).
fn client_dir(path: &str) -> String {
    match path.rfind('/') {
        Some(0) => "/".into(),
        Some(i) => path[..i].into(),
        None => ".".into(),
    }
}

fn client_join(dir: &str, name: &str) -> String {
    match dir {
        "." => name.into(),
        d if d.ends_with('/') => format!("{d}{name}"),
        d => format!("{d}/{name}"),
    }
}

impl SpexService {
    fn write_extracted(&self, path: &Path, ext: &Extracted) -> Result<(), ServiceError> {
        let bytes = ext.to_bytes()?;
        crate::files::write_atomic(path, &bytes)?;
        let (mtime_ms, _) = crate::file_stamp(path);
        self.file_replaced(path, mtime_ms, bytes.len() as u64);
        Ok(())
    }

    /// Writes the vector or plane `req` names from the spectrum at `input`
    /// to `output` (both resolved by the adapter). Blocking.
    pub fn extract(
        &self,
        input: &Path,
        output: &Path,
        req: &ExtractRequest,
    ) -> Result<ExtractWritten, ServiceError> {
        let coords = coords4(&req.coords)?;
        // `coords` counts rows as the open spectrum does. A vector along a
        // FID's Y, Z or A keeps its complex points.
        let vector = (req.axes.len() == 1).then(|| req.axes[0]);
        let spectrum = Spectrum::open(input)?.into_rows(vector)?;
        let ext = match req.axes[..] {
            [axis] => extract_vector(&spectrum, axis, coords)?,
            [x, y] if x != y => extract_plane(&spectrum, x, y, coords)?,
            _ => {
                return Err(ServiceError::BadRequest(
                    "axes names one axis (a 1D vector) or two different ones (a 2D plane)".into(),
                ));
            }
        };
        drop(spectrum);
        self.write_extracted(output, &ext)?;
        Ok(ExtractWritten {
            path: req.output.clone(),
            dims: req.axes.len(),
            width: ext.width,
            height: ext.height,
            complex: ext.is_complex(),
        })
    }

    /// Writes the slice for Auto-Process 1D to `proc1D.dat` beside the data
    /// at `input` (resolved by the adapter) and returns the job that runs
    /// `proc1d.com` on it. Blocking.
    pub fn proc1d_script(
        &self,
        input: &Path,
        req: &Proc1dRequest,
    ) -> Result<Proc1dScript, ServiceError> {
        let coords = coords4(&req.coords)?;
        let phases = Proc1dPhases {
            p0: values4(&req.p0, "p0")?,
            p1: values4(&req.p1, "p1")?,
        };
        let folder = input
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(Path::new("."));
        let toolchain = self.jobs().toolchain();
        let macro_path =
            find_macro(folder, toolchain.as_ref().ok().copied()).ok_or_else(
                || match &toolchain {
                    Err(e) => ServiceError::NmrPipeNotConfigured(format!(
                        "no {} in {} and {e}",
                        proc1d::PROC1D_MACRO,
                        folder.display()
                    )),
                    Ok(tc) => ServiceError::NotFound(format!(
                        "{} in {} or {}",
                        proc1d::PROC1D_MACRO,
                        folder.display(),
                        proc1d::text_dir(tc).display()
                    )),
                },
            )?;
        let macro_text = std::fs::read_to_string(&macro_path)
            .map_err(|e| ServiceError::Io(format!("{}: {e}", macro_path.display())))?;

        let spectrum = Spectrum::open(input)?.into_rows(Some(req.axis))?;
        let physical = PhysicalAxis::from_index(req.axis)
            .ok_or_else(|| ServiceError::BadRequest(format!("no axis {}", req.axis)))?;
        let cal = spectrum.axis(physical)?;
        let ext = extract_vector(&spectrum, req.axis, coords)?;
        drop(spectrum);
        let args = Proc1dArgs {
            axis: cal.label.clone(),
            complex: ext.is_complex(),
            time_domain: !cal.frequency_domain,
        };
        let text = bind_macro(
            &macro_text,
            proc1d::PROC1D_MACRO,
            &phases,
            &args,
            PROC1D_INPUT,
            PROC1D_OUTPUT,
        )
        .map_err(ServiceError::Runner)?;
        self.write_extracted(&folder.join(PROC1D_INPUT), &ext)?;
        let cwd = client_dir(&req.input);
        Ok(Proc1dScript {
            text,
            input: client_join(&cwd, PROC1D_INPUT),
            output: client_join(&cwd, PROC1D_OUTPUT),
            macro_path: crate::paths::shown(&macro_path),
            cwd,
        })
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use spex_core::SpectrumReader;

    use super::*;

    fn golden() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/golden")
    }

    fn scratch(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("spex-extract-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn extract_2d_hz_writes_ext_dat() {
        let dir = scratch("hz");
        let service = SpexService::new(None);
        let input = golden().join("cube3d/test%03d.ft3");
        let out = dir.join("ext.dat");
        let w = service
            .extract(
                &input,
                &out,
                &ExtractRequest {
                    input: "cube3d/test%03d.ft3".into(),
                    output: "ext.dat".into(),
                    axes: vec![0, 2],
                    coords: vec![0, 5, 0],
                },
            )
            .unwrap();
        assert_eq!((w.dims, w.width, w.height, w.complex), (2, 64, 8, false));
        let cube = Spectrum::open(&input).unwrap();
        let ext = Spectrum::open(&out).unwrap();
        // Row z of ext.dat is row Y = 5 of plane z.
        let row = ext.read_slice_1d(0, [0, 3, 0, 0], false).unwrap().real;
        let want = cube.read_slice_1d(0, [0, 5, 3, 0], false).unwrap().real;
        assert_eq!(row, want);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn bad_axes_are_refused() {
        let service = SpexService::new(None);
        let req = ExtractRequest {
            input: "x".into(),
            output: "y".into(),
            axes: vec![0, 0],
            coords: vec![],
        };
        let err = service
            .extract(
                &golden().join("2d_real.ft2"),
                &std::env::temp_dir().join("spex-unused"),
                &req,
            )
            .unwrap_err();
        assert!(matches!(err, ServiceError::BadRequest(_)), "{err}");
    }

    #[test]
    fn proc1d_uses_a_local_macro_and_writes_the_slice() {
        let dir = scratch("proc1d");
        let fid = dir.join("2d_real.ft2");
        std::fs::copy(golden().join("2d_real.ft2"), &fid).unwrap();
        std::fs::write(dir.join("proc1d.com"), "nmrPipe -fn FT -inv\n").unwrap();
        let service = SpexService::new(None);
        let s = service
            .proc1d_script(
                &fid,
                &Proc1dRequest {
                    input: "data/2d_real.ft2".into(),
                    axis: 0,
                    coords: vec![0, 3],
                    p0: vec![-98.0],
                    p1: vec![],
                },
            )
            .unwrap();
        assert_eq!(s.cwd, "data");
        assert_eq!(s.output, "data/proc1D.ft1");
        assert!(
            s.text.contains("set XP0 = -98.00; set YP0 =   0.00"),
            "{}",
            s.text
        );
        assert!(
            s.text
                .contains("nmrPipe -in proc1D.dat -fn FT -inv -ov -out proc1D.ft1")
        );
        let written = Spectrum::open(dir.join(PROC1D_INPUT)).unwrap();
        let src = Spectrum::open(&fid).unwrap();
        assert_eq!(
            written.read_slice_1d(0, [0; 4], false).unwrap().real,
            src.read_slice_1d(0, [0, 3, 0, 0], false).unwrap().real
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// Row 3 of a FID on screen is stored row 3 (the imaginary part of Y point
    /// 1), and a column keeps its complex points, as nmrDraw passes them.
    #[test]
    fn a_picked_row_of_a_fid_is_the_stored_row() {
        let dir = scratch("proc1d-rows");
        let fid = dir.join("test.fid");
        std::fs::copy(golden().join("2d_hypercomplex.fid"), &fid).unwrap();
        std::fs::write(dir.join("proc1d.com"), "nmrPipe -fn FT\n").unwrap();
        let service = SpexService::new(None);
        let pick = |axis: usize, coords: Vec<usize>| {
            let req = Proc1dRequest {
                input: "test.fid".into(),
                axis,
                coords,
                p0: vec![],
                p1: vec![],
            };
            service.proc1d_script(&fid, &req).unwrap();
            let written = Spectrum::open(dir.join(PROC1D_INPUT)).unwrap();
            written.read_slice_1d(0, [0; 4], true).unwrap()
        };
        let src = Spectrum::open(&fid).unwrap();
        let col = src.read_slice_1d(1, [5, 0, 0, 0], true).unwrap();
        assert_eq!(pick(0, vec![0, 3]).real[5], col.imag.as_ref().unwrap()[1]);
        let picked = pick(1, vec![5]);
        assert_eq!((picked.real, picked.imag), (col.real, col.imag));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn proc1d_without_a_macro_or_nmrpipe_says_why() {
        let service = SpexService::new(None);
        let err = service
            .proc1d_script(
                &golden().join("2d_real.ft2"),
                &Proc1dRequest {
                    input: "2d_real.ft2".into(),
                    axis: 0,
                    coords: vec![],
                    p0: vec![],
                    p1: vec![],
                },
            )
            .unwrap_err();
        assert!(
            matches!(err, ServiceError::NmrPipeNotConfigured(_)),
            "{err}"
        );
    }

    /// nmrDraw's `$1 $2 $3` for Auto Process 1D (`p`), probed on 2026-12-19
    /// with a local `proc1d.com` that logged them
    /// (`fixtures/nmrdraw-probes-2026-12-19/proc1d-args.log`): a row and a
    /// column of the HSQC FID, then of its spectrum. The bound script sets
    /// `argv` to what nmrDraw passed; csh gives the probe's lines from it.
    #[cfg(unix)]
    #[test]
    fn proc1d_passes_nmrdraws_arguments() {
        let probe =
            std::fs::read_to_string(golden().join("../nmrdraw-probes-2026-12-19/proc1d-args.log"))
                .unwrap();
        let want: Vec<&str> = probe.lines().collect();
        assert_eq!(want.len(), 4);
        let dir = scratch("proc1d-args");
        // The HSQC FID's own header (HN, 15N; a cut of its X size) and an
        // HSQC spectrum (HN, 15N, real).
        std::fs::copy(
            golden().join("../../crates/spex-conv/tests/data/nus/hsqc_resample_cut/test.fid"),
            dir.join("test.fid"),
        )
        .unwrap();
        std::fs::copy(
            golden().join("autophase/hsqc_band.ft2"),
            dir.join("test.ft2"),
        )
        .unwrap();
        std::fs::write(
            dir.join("proc1d.com"),
            "echo \"ARGS: $#argv : $argv\"\nnmrPipe -fn FT\n",
        )
        .unwrap();
        let service = SpexService::new(None);
        let mut got = Vec::new();
        for (file, axis) in [
            ("test.fid", 0),
            ("test.fid", 1),
            ("test.ft2", 0),
            ("test.ft2", 1),
        ] {
            let s = service
                .proc1d_script(
                    &dir.join(file),
                    &Proc1dRequest {
                        input: file.into(),
                        axis,
                        coords: vec![0, 0],
                        p0: vec![],
                        p1: vec![],
                    },
                )
                .unwrap();
            let set = s
                .text
                .lines()
                .find(|l| l.starts_with("set argv = "))
                .unwrap_or_else(|| panic!("{}", s.text));
            let out = std::process::Command::new("/bin/csh")
                .args(["-f", "-c", &format!("{set}; echo \"ARGS: $#argv : $argv\"")])
                .output()
                .unwrap();
            got.push(
                String::from_utf8(out.stdout)
                    .unwrap()
                    .trim_end()
                    .to_string(),
            );
        }
        assert_eq!(got, want);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
