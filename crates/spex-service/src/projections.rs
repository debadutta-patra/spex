//! 2D projections of 3D/4D spectra (`P1-24`): `ftproj/projXY.dat`, ...
//!
//! nmrDraw's 3D/4D scripts end with `proj3D.tcl -in … -axis -outDir ftproj`
//! (or `proj4D.tcl`), an nmrWish script spex never runs. After such a script
//! succeeds, the client asks for the same files here; `spex_core::project`
//! computes them. Each file is staged and renamed (invariant 4), and open
//! spectra under a replaced path are reloaded and announced.

use std::path::Path;

use serde::{Deserialize, Serialize};
use spex_core::dsp::noise_mad;
use spex_core::storage::Spectrum;
use spex_core::{
    ProjectionMode, ProjectionOptions, ProjectionPair, project, project_pair, project_plane_1d,
};

use crate::spectra::{PlaneData, PlaneRequest};
use crate::{ServiceError, SpexService};

/// How points along the projected axes combine.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum ProjectionKind {
    /// Largest magnitude, sign kept (`-skyline`, the default).
    #[default]
    Skyline,
    /// Summation (`-sum`).
    Sum,
}

/// Body of `POST /processing/projections`.
#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ProjectionsRequest {
    /// The 3D/4D spectrum: a `%03d` template or a single file.
    pub input: String,
    /// Where the files go (nmrDraw: `ftproj` beside the script); created if
    /// missing.
    pub out_dir: String,
    /// Skyline unless given.
    #[serde(default)]
    pub mode: Option<ProjectionKind>,
    /// Absolute values (`-abs`): of a finished sum, not of the points it adds.
    #[serde(default)]
    pub abs: Option<bool>,
    /// Divide a sum by the number of points added (`-scale`, the default).
    #[serde(default)]
    pub scale: Option<bool>,
}

/// One file written.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ProjectionFile {
    /// `XY`, `XZ`, `YZ` (and `XA`, `YA`, `ZA` for 4D).
    pub pair: String,
    /// `outDir` joined with `projXY.dat`, ...
    pub path: String,
}

/// The projections written, in the scripts' order.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ProjectionsWritten {
    pub files: Vec<ProjectionFile>,
}

impl ProjectionsRequest {
    fn options(&self) -> ProjectionOptions {
        let d = ProjectionOptions::default();
        ProjectionOptions {
            mode: match self.mode.unwrap_or_default() {
                ProjectionKind::Skyline => ProjectionMode::Skyline,
                ProjectionKind::Sum => ProjectionMode::Sum,
            },
            abs: self.abs.unwrap_or(d.abs),
            scale: self.scale.unwrap_or(d.scale),
        }
    }
}

/// Projection combination mode for binary `POST /spectra/{id}/projection` (`P2-04`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "lowercase")]
pub enum SpectrumProjectionMode {
    #[default]
    Skyline,
    Sum,
    Max,
    Min,
}

impl SpectrumProjectionMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Skyline => "skyline",
            Self::Sum => "sum",
            Self::Max => "max",
            Self::Min => "min",
        }
    }

    fn to_core(self) -> ProjectionMode {
        match self {
            Self::Skyline => ProjectionMode::Skyline,
            Self::Sum => ProjectionMode::Sum,
            Self::Max => ProjectionMode::Max,
            Self::Min => ProjectionMode::Min,
        }
    }
}

/// Whether `POST /spectra/{id}/projection` returns a 1D edge projection (`height = 1`)
/// or a 2D projection of a 3D/4D cube.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "lowercase")]
pub enum SpectrumProjectionKind {
    #[serde(rename = "1d")]
    OneD,
    #[serde(rename = "2d")]
    TwoD,
}

/// Request body of `POST /spectra/{id}/projection` (`P2-04`).
#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct SpectrumProjectionRequest {
    pub kind: SpectrumProjectionKind,
    #[serde(default)]
    pub mode: SpectrumProjectionMode,
    /// For `kind = "1d"`: `0` projects onto X (collapsing Y); `1` projects onto Y (collapsing X).
    #[serde(default)]
    pub axis: Option<u32>,
    /// For `kind = "2d"`: axis pair `"XY"`, `"XZ"`, `"YZ"`, `"XA"`, `"YA"`, or `"ZA"`.
    #[serde(default)]
    pub pair: Option<String>,
    /// For `kind = "1d"`: optional plane selection (defaults to the first XY real plane).
    #[serde(default)]
    pub plane: Option<PlaneRequest>,
    /// For `kind = "2d"` with `mode = "sum"`: scale by number of summed points (default `false`).
    #[serde(default)]
    pub scale: Option<bool>,
}

impl SpexService {
    /// Computes (and caches by registry version + request) a binary 1D or 2D
    /// projection of open spectrum `id` (`P2-04`).
    pub fn spectrum_projection(
        &self,
        id: &str,
        req: &SpectrumProjectionRequest,
    ) -> Result<PlaneData, ServiceError> {
        let stamp_key = self.spectra().with_spectrum(id, |path, _spec| {
            let (mt, len) = crate::file_stamp(path);
            Ok(format!(
                "{id}:{mt}:{len}:{:?}:{}:{:?}:{:?}:{:?}:{:?}",
                req.kind,
                req.mode.as_str(),
                req.axis,
                req.pair,
                req.scale,
                req.plane
                    .as_ref()
                    .map(|p| (p.x_axis, p.y_axis, p.fixed_indices))
            ))
        })?;

        if let Some(cached) = self
            .projections_cache
            .lock()
            .expect("projections_cache poisoned")
            .get(&stamp_key)
            .cloned()
        {
            return Ok(cached);
        }

        let computed = match req.kind {
            SpectrumProjectionKind::OneD => {
                let axis = req.axis.unwrap_or(0) as usize;
                let plane_req = req.plane.clone().unwrap_or_default();
                let plane = self.spectra().plane(id, &plane_req)?;
                let buf = spex_core::PlaneBuffer {
                    width: plane.width,
                    height: plane.height,
                    data: plane.data,
                };
                let vec1d = project_plane_1d(&buf, axis, req.mode.to_core())?;
                let noise = noise_mad(&vec1d);
                PlaneData {
                    width: vec1d.len(),
                    height: 1,
                    noise_mad: noise,
                    flags: 0,
                    data: vec1d,
                }
            }
            SpectrumProjectionKind::TwoD => {
                let pair_str = req.pair.as_deref().unwrap_or("XY");
                let pair: ProjectionPair = pair_str.parse().map_err(|_| {
                    ServiceError::BadRequest(format!("invalid projection pair {pair_str:?}"))
                })?;
                let opts = ProjectionOptions {
                    mode: req.mode.to_core(),
                    abs: false,
                    scale: req.scale.unwrap_or(false),
                };
                self.spectra().with_spectrum(id, |_path, spec| {
                    let proj = project_pair(spec, pair, &opts)?;
                    let noise = noise_mad(&proj.data);
                    Ok(PlaneData {
                        width: proj.width,
                        height: proj.height,
                        noise_mad: noise,
                        flags: 0,
                        data: proj.data,
                    })
                })?
            }
        };

        let mut cache = self
            .projections_cache
            .lock()
            .expect("projections_cache poisoned");
        if cache.len() >= 64 {
            cache.clear();
        }
        cache.insert(stamp_key, computed.clone());
        Ok(computed)
    }

    /// Writes every projection of the spectrum at `input` into `out_dir`
    /// (both resolved by the adapter). Blocking.
    pub fn write_projections(
        &self,
        input: &Path,
        out_dir: &Path,
        req: &ProjectionsRequest,
    ) -> Result<ProjectionsWritten, ServiceError> {
        let spectrum = Spectrum::open(input)?;
        let dims = spectrum.layout().dims;
        if dims < 3 {
            return Err(ServiceError::BadRequest(format!(
                "{} is {dims}D: projections need 3D or 4D data",
                req.input
            )));
        }
        let projections = project(&spectrum, &req.options())?;
        drop(spectrum);
        std::fs::create_dir_all(out_dir)
            .map_err(|e| ServiceError::Io(format!("{}: {e}", out_dir.display())))?;
        let prefix = req.out_dir.trim_end_matches('/');
        let mut files = Vec::with_capacity(projections.len());
        for p in &projections {
            let name = p.pair.file_name();
            let path = out_dir.join(&name);
            let bytes = p.to_bytes();
            crate::files::write_atomic(&path, &bytes)?;
            let (mtime_ms, _) = crate::file_stamp(&path);
            self.file_replaced(&path, mtime_ms, bytes.len() as u64);
            files.push(ProjectionFile {
                pair: p.pair.name().to_owned(),
                path: if prefix.is_empty() {
                    name
                } else {
                    format!("{prefix}/{name}")
                },
            });
        }
        Ok(ProjectionsWritten { files })
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;
    use crate::ServiceEvent;

    fn golden() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/golden")
    }

    fn request(out: &str) -> ProjectionsRequest {
        ProjectionsRequest {
            input: "cube3d/test%03d.ft3".into(),
            out_dir: out.into(),
            mode: None,
            abs: None,
            scale: None,
        }
    }

    #[test]
    fn writes_the_three_files_and_reloads_open_ones() {
        let tmp = std::env::temp_dir().join(format!("spex-proj-{}", std::process::id()));
        let out = tmp.join("ftproj");
        let service = SpexService::new(None);
        let input = golden().join("cube3d/test%03d.ft3");
        let written = service
            .write_projections(&input, &out, &request("ftproj/"))
            .unwrap();
        let paths: Vec<_> = written.files.iter().map(|f| f.path.as_str()).collect();
        assert_eq!(
            paths,
            [
                "ftproj/projXY.dat",
                "ftproj/projXZ.dat",
                "ftproj/projYZ.dat"
            ]
        );
        let xz = Spectrum::open(out.join("projXZ.dat")).unwrap();
        assert_eq!(xz.layout().dims, 2);
        assert_eq!((xz.layout().points(0), xz.layout().points(1)), (64, 8));
        // No staging file is left behind.
        let names: Vec<_> = std::fs::read_dir(&out)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names.len(), 3, "{names:?}");

        // An open projection is reloaded when it is written again.
        let id = service.spectra().open(&out.join("projXY.dat")).unwrap().id;
        let mut events = service.subscribe();
        let sum = ProjectionsRequest {
            mode: Some(ProjectionKind::Sum),
            ..request("ftproj")
        };
        service.write_projections(&input, &out, &sum).unwrap();
        let mut reloaded = false;
        while let Ok(e) = events.try_recv() {
            if let ServiceEvent::FileUpdated(f) = e {
                reloaded |= f.spectrum_ids.contains(&id);
            }
        }
        assert!(reloaded);
        std::fs::remove_dir_all(&tmp).unwrap();
    }

    #[test]
    fn two_d_input_is_a_bad_request() {
        let service = SpexService::new(None);
        let err = service
            .write_projections(
                &golden().join("2d_real.ft2"),
                &std::env::temp_dir().join("spex-proj-unused"),
                &ProjectionsRequest {
                    input: "2d_real.ft2".into(),
                    ..request("x")
                },
            )
            .unwrap_err();
        assert!(matches!(err, ServiceError::BadRequest(_)), "{err}");
    }
}
