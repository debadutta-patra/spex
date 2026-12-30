//! Peak picking, interactive parabolic centering, and atomic chemical-shift
//! calibration (`P2-01`).

use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

use serde::{Deserialize, Serialize};
use spex_core::dsp::noise_mad;
use spex_core::fdata::FDATA_BYTES;
use spex_core::peaks::{
    PickOptions, PpmExclusion, calibrate_header, center_peak as core_center_peak, peaks_to_gdb,
    pick as core_pick,
};
use spex_core::reader::{MemorySpectrum, PlaneSource};
use spex_core::{FdataHeader, PhysicalAxis, ProjectionOptions, ProjectionPair, project_pair};

use crate::files::GdbTableDoc;
use crate::{ServiceError, SpectrumMetadata, SpexService};

/// The default threshold on a projection: every point is the largest of a whole line, so its noise
/// lies higher than that of a plane and has fewer negative values.
const PROJECTION_NOISE_MULT: f32 = 8.0;
const PROJECTION_MAX_FRACTION: f32 = 0.1;

static CAL_NONCE: AtomicU64 = AtomicU64::new(0);

/// One ppm exclusion box for [`PickPeaksRequest`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct PeakExclusionBox {
    pub x: [f64; 2],
    #[serde(default)]
    pub y: Option<[f64; 2]>,
    #[serde(default)]
    pub z: Option<[f64; 2]>,
    #[serde(default)]
    pub a: Option<[f64; 2]>,
}

/// Request body of `POST /spectra/{id}/peaks/pick`.
#[derive(Debug, Clone, Default, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct PickPeaksRequest {
    /// Positive height threshold; defaults to `5 * noise_mad`.
    #[serde(default)]
    pub hi: Option<f64>,
    /// Optional negative height threshold (magnitude; `0` disables negative peaks).
    #[serde(default)]
    pub lo: Option<f64>,
    /// Whether to pick negative peaks when `lo` is absent (default `true`).
    #[serde(default)]
    pub pick_negative: Option<bool>,
    /// Minimum separation in points `[x, y, z, a]` (default `[1, 1, 1, 1]`).
    #[serde(default)]
    pub min_separation: Option<[u32; 4]>,
    /// Optional half-open point region `[[x0, x1], [y0, y1], [z0, z1], [a0, a1]]`.
    #[serde(default)]
    pub region: Option<[[u32; 2]; 4]>,
    /// Optional list of `[z, a]` plane indices to scan (3D/4D).
    #[serde(default)]
    pub plane_indices: Option<Vec<[u32; 2]>>,
    /// Rectangular exclusion masks in ppm.
    #[serde(default)]
    pub exclude_ppm: Vec<PeakExclusionBox>,
    /// Exact 0-based points `[x, y, z, a]` to exclude.
    #[serde(default)]
    pub exclude_points: Vec<[u32; 4]>,
    /// Whether to compute box-sum volumes (default `true`).
    #[serde(default)]
    pub compute_volume: Option<bool>,
    /// Picks a 3D/4D spectrum's skyline projection onto this axis pair (`XY`, `XZ`, ...) instead of
    /// the spectrum. In the table, X and Y are the pair's axes. `hi` is then at least a tenth of
    /// the highest point by default, as nmrDraw does it for its strips.
    #[serde(default)]
    pub projection: Option<String>,
}

/// Request body of `POST /spectra/{id}/peaks/center`.
#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct CenterPeakRequest {
    /// 0-based coordinates `[x, y, z, a]`.
    pub coords: [f64; 4],
    /// Local extremum search half-width in points (default `2`).
    #[serde(default)]
    pub search_radius: Option<u32>,
}

/// One interactively centered peak (`POST /spectra/{id}/peaks/center`).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct CenteredPeak {
    pub dims: u32,
    /// 1-based sub-point coordinates `[x, y, z, a]`.
    pub axis: [f64; 4],
    pub delta: [f64; 4],
    pub ppm: [f64; 4],
    pub width_pts: [f64; 4],
    pub width_hz: [f64; 4],
    pub height: f64,
    pub dheight: f64,
    pub volume: f64,
}

/// One axis shift for [`CalibrateSpectrumRequest`].
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct AxisShift {
    /// Physical axis index (`0` = X, `1` = Y, `2` = Z, `3` = A).
    pub axis: u32,
    /// Chemical-shift offset `ppm_true - ppm_current`.
    pub delta_ppm: f64,
}

/// Request body of `POST /spectra/{id}/calibrate`.
#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct CalibrateSpectrumRequest {
    pub shifts: Vec<AxisShift>,
}

/// Response of `POST /spectra/{id}/calibrate`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct CalibrateSpectrumResponse {
    pub metadata: SpectrumMetadata,
    /// Equivalent NMRPipe `sethdr` command text for the user's records (D2-2).
    pub sethdr_command: String,
    /// Number of plane files updated atomically.
    pub files_updated: u32,
}

fn physical_axis(index: u32) -> Result<PhysicalAxis, ServiceError> {
    PhysicalAxis::from_index(index as usize).ok_or_else(|| {
        ServiceError::BadRequest(format!("invalid physical axis {index} (expected 0..3)"))
    })
}

impl SpexService {
    /// Picks peaks in open spectrum `id` and returns a canonical GDB `.tab` document.
    pub fn pick_peaks(
        &self,
        id: &str,
        req: &PickPeaksRequest,
    ) -> Result<GdbTableDoc, ServiceError> {
        let mut opts = PickOptions {
            hi: req.hi.map(|v| v as f32),
            lo: req.lo.map(|v| v as f32),
            pick_negative: req.pick_negative.unwrap_or(true),
            min_separation: req
                .min_separation
                .unwrap_or([1, 1, 1, 1])
                .map(|v| v as usize),
            region: req
                .region
                .map(|r| r.map(|pair| [pair[0] as usize, pair[1] as usize])),
            plane_indices: req.plane_indices.as_ref().map(|list| {
                list.iter()
                    .map(|p| [p[0] as usize, p[1] as usize])
                    .collect()
            }),
            exclude_ppm: req
                .exclude_ppm
                .iter()
                .map(|b| PpmExclusion {
                    x: b.x,
                    y: b.y,
                    z: b.z,
                    a: b.a,
                })
                .collect(),
            exclude_points: req
                .exclude_points
                .iter()
                .map(|p| p.map(|v| v as usize))
                .collect(),
            compute_volume: req.compute_volume.unwrap_or(true),
        };
        self.spectra().with_spectrum(id, |_path, spec| {
            if let Some(name) = &req.projection {
                let pair: ProjectionPair = name.parse().map_err(|_| {
                    ServiceError::BadRequest(format!("invalid projection pair {name:?}"))
                })?;
                let proj = project_pair(spec, pair, &ProjectionOptions::default())?;
                if opts.hi.is_none() {
                    let max = proj.data.iter().fold(0.0f32, |m, v| m.max(v.abs()));
                    let noise = noise_mad(&proj.data);
                    opts.hi =
                        Some((PROJECTION_NOISE_MULT * noise).max(PROJECTION_MAX_FRACTION * max));
                }
                let flat = MemorySpectrum::from_bytes(proj.to_bytes())?;
                let peaks = core_pick(&flat, &opts)?;
                let table = peaks_to_gdb(&peaks, flat.plane_header(), flat.layout())?;
                return Ok(GdbTableDoc::from(&table));
            }
            let peaks = core_pick(spec, &opts)?;
            let table = peaks_to_gdb(&peaks, spec.header(), spec.layout())?;
            Ok(GdbTableDoc::from(&table))
        })
    }

    /// Parabolically centers one peak around `req.coords` (0-based).
    pub fn center_peak(
        &self,
        id: &str,
        req: &CenterPeakRequest,
    ) -> Result<CenteredPeak, ServiceError> {
        let radius = req.search_radius.unwrap_or(2) as usize;
        self.spectra().with_spectrum(id, |_path, spec| {
            let p = core_center_peak(spec, req.coords, radius)?;
            Ok(CenteredPeak {
                dims: p.dims as u32,
                axis: p.axis,
                delta: p.delta,
                ppm: p.ppm,
                width_pts: p.width_pts,
                width_hz: p.width_hz,
                height: p.height,
                dheight: p.dheight,
                volume: p.volume,
            })
        })
    }

    /// Updates `FDORIG` across every file of open spectrum `id` using staged
    /// atomic renames (AGENTS.md invariant 4), swaps the registry handle, and
    /// broadcasts `FileUpdatedEvent`.
    ///
    /// For multi-file 3D/4D sets, every plane file is staged and synced before
    /// any file is renamed into place.
    pub fn calibrate_spectrum(
        &self,
        id: &str,
        req: &CalibrateSpectrumRequest,
        display_path: &str,
    ) -> Result<CalibrateSpectrumResponse, ServiceError> {
        if req.shifts.is_empty() {
            return Err(ServiceError::BadRequest(
                "calibration requires at least one axis shift".into(),
            ));
        }
        let mut shifts = Vec::with_capacity(req.shifts.len());
        for s in &req.shifts {
            if !s.delta_ppm.is_finite() {
                return Err(ServiceError::BadRequest(
                    "shift deltaPpm must be finite".into(),
                ));
            }
            shifts.push((physical_axis(s.axis)?, s.delta_ppm));
        }

        // Collect canonical path, target files, and verify axis bounds + command text.
        let (canonical_path, target_files, sethdr_command) =
            self.spectra().with_spectrum(id, |path, spec| {
                for &(ax, _) in &shifts {
                    if ax.index() >= spec.layout().dims {
                        return Err(ServiceError::BadRequest(format!(
                            "axis {} does not exist in a {}D spectrum",
                            ax.index(),
                            spec.layout().dims
                        )));
                    }
                }
                let (_hdr, cmd) = calibrate_header(spec.header(), display_path, &shifts)?;
                let files: Vec<PathBuf> = if spec.is_multi_file() {
                    (0..spec.layout().plane_count())
                        .map(|i| spec.plane_file(i))
                        .collect()
                } else {
                    vec![path.to_path_buf()]
                };
                Ok((path.to_path_buf(), files, cmd))
            })?;

        // Phase 1: Stage and sync every file before renaming anything.
        let mut staged: Vec<(PathBuf, PathBuf)> = Vec::with_capacity(target_files.len());
        let stage_result: Result<(), ServiceError> = (|| {
            use std::io::Write as _;
            for target in &target_files {
                let mut bytes = std::fs::read(target)
                    .map_err(|e| ServiceError::Io(format!("{}: {e}", target.display())))?;
                if bytes.len() < FDATA_BYTES {
                    return Err(ServiceError::Io(format!(
                        "{}: file shorter than FDATA header",
                        target.display()
                    )));
                }
                let hdr = FdataHeader::parse(&bytes)?;
                let (updated, _) = calibrate_header(&hdr, display_path, &shifts)?;
                bytes[..FDATA_BYTES].copy_from_slice(&updated.to_bytes());

                let name = target
                    .file_name()
                    .ok_or_else(|| {
                        ServiceError::BadRequest(format!("{} has no file name", target.display()))
                    })?
                    .to_string_lossy()
                    .into_owned();
                let tmp = target.with_file_name(format!(
                    ".{name}.spex-cal-{}-{}",
                    std::process::id(),
                    CAL_NONCE.fetch_add(1, Ordering::Relaxed)
                ));
                let mut f = std::fs::File::create(&tmp)
                    .map_err(|e| ServiceError::Io(format!("{}: {e}", tmp.display())))?;
                f.write_all(&bytes)
                    .and_then(|()| f.sync_all())
                    .map_err(|e| ServiceError::Io(format!("{}: {e}", tmp.display())))?;
                staged.push((tmp, target.clone()));
            }
            Ok(())
        })();

        if let Err(e) = stage_result {
            for (tmp, _) in &staged {
                let _ = std::fs::remove_file(tmp);
            }
            return Err(e);
        }

        // Phase 2: Atomically rename every staged file into place.
        let files_updated = staged.len() as u32;
        for (tmp, target) in &staged {
            if let Err(e) = std::fs::rename(tmp, target) {
                for (rem_tmp, _) in &staged {
                    let _ = std::fs::remove_file(rem_tmp);
                }
                return Err(ServiceError::Io(format!("{}: {e}", target.display())));
            }
        }

        // Swap the registry handle and broadcast FileUpdatedEvent.
        let (mtime_ms, byte_len) = crate::file_stamp(&canonical_path);
        self.file_replaced(&canonical_path, mtime_ms, byte_len);
        let metadata = self.spectra().metadata(id)?;

        Ok(CalibrateSpectrumResponse {
            metadata,
            sethdr_command,
            files_updated,
        })
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;
    use crate::ServiceEvent;
    use spex_core::storage::Spectrum;

    fn golden() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/golden")
    }

    #[test]
    fn picks_and_calibrates_2d_and_3d_atomically_preserving_old_handles() {
        let dir = std::env::temp_dir().join(format!("spex-peaks-svc-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("cube3d")).unwrap();

        let p2d = dir.join("2d_real.ft2");
        std::fs::copy(golden().join("2d_real.ft2"), &p2d).unwrap();
        for i in 1..=8 {
            let name = format!("test{i:03}.ft3");
            std::fs::copy(
                golden().join("cube3d").join(&name),
                dir.join("cube3d").join(&name),
            )
            .unwrap();
        }

        let svc = SpexService::new(None);
        let meta = svc.spectra().open(&p2d).unwrap();
        let noise = svc
            .spectra()
            .plane(&meta.id, &crate::PlaneRequest::default())
            .unwrap()
            .noise_mad;
        let tab = svc
            .pick_peaks(
                &meta.id,
                &PickPeaksRequest {
                    hi: Some(10.0 * noise as f64),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(tab.rows.len(), 3);

        // Keep an old handle open while calibrating (invariant 4).
        let old_spec = Spectrum::open(&p2d).unwrap();
        let old_orig = old_spec.x_axis().unwrap().orig_hz;
        let obs = old_spec.x_axis().unwrap().obs_mhz;
        let mut rx = svc.subscribe();

        let resp = svc
            .calibrate_spectrum(
                &meta.id,
                &CalibrateSpectrumRequest {
                    shifts: vec![AxisShift {
                        axis: 0,
                        delta_ppm: 0.100,
                    }],
                },
                "2d_real.ft2",
            )
            .unwrap();
        assert_eq!(resp.files_updated, 1);
        assert!(resp.sethdr_command.contains("sethdr 2d_real.ft2 -xORIG"));
        let expected_orig = (old_orig + 0.100 * obs) as f32 as f64;
        assert!((resp.metadata.axes[0].orig_hz - expected_orig).abs() < 1e-4);

        // Old mapping still reads old header & plane data cleanly!
        assert_eq!(old_spec.x_axis().unwrap().orig_hz, old_orig);
        assert_eq!(old_spec.read_plane_2d().unwrap().width, 128);
        assert!(matches!(rx.try_recv(), Ok(ServiceEvent::FileUpdated(_))));

        // Multi-file 3D calibration updates all 8 plane files together.
        let p3d = dir.join("cube3d/test%03d.ft3");
        let meta3 = svc.spectra().open(&p3d).unwrap();
        let old_z_orig = meta3.axes[2].orig_hz;
        let z_obs = meta3.axes[2].obs_mhz;
        let resp3 = svc
            .calibrate_spectrum(
                &meta3.id,
                &CalibrateSpectrumRequest {
                    shifts: vec![AxisShift {
                        axis: 2,
                        delta_ppm: -0.25,
                    }],
                },
                "cube3d/test%03d.ft3",
            )
            .unwrap();
        assert_eq!(resp3.files_updated, 8);
        let expected_z = (old_z_orig - 0.25 * z_obs) as f32 as f64;
        assert!((resp3.metadata.axes[2].orig_hz - expected_z).abs() < 1e-3);
        // Verify plane 8 header was updated too.
        let p8 = Spectrum::open(dir.join("cube3d/test008.ft3")).unwrap();
        assert!((p8.axis(PhysicalAxis::Z).unwrap().orig_hz - expected_z).abs() < 1e-3);

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn picks_on_a_projection_of_a_cube() {
        let svc = SpexService::new(None);
        let cube = golden().join("cube3d/test%03d.ft3");
        let meta = svc.spectra().open(&cube).unwrap();
        for (pair, axes) in [("XY", [0, 1]), ("XZ", [0, 2])] {
            let req = PickPeaksRequest {
                projection: Some(pair.into()),
                ..Default::default()
            };
            let tab = svc.pick_peaks(&meta.id, &req).unwrap();
            assert!(!tab.rows.is_empty(), "{pair}");
            assert!(!tab.vars.iter().any(|v| v == "Z_PPM"));
            // The highest peak is where the projection has its highest point.
            let proj = svc
                .spectra()
                .with_spectrum(&meta.id, |_, spec| {
                    Ok(project_pair(
                        spec,
                        pair.parse().unwrap(),
                        &ProjectionOptions::default(),
                    )?)
                })
                .unwrap();
            assert_eq!(proj.width, meta.axes[axes[0]].size as usize);
            assert_eq!(proj.height, meta.axes[axes[1]].size as usize);
            let top = (0..proj.data.len())
                .max_by(|&a, &b| proj.data[a].abs().total_cmp(&proj.data[b].abs()))
                .unwrap();
            let want = [(top % proj.width + 1) as f64, (top / proj.width + 1) as f64];
            let col = |name: &str| tab.vars.iter().position(|v| v == name).unwrap();
            let num = |row: &[crate::files::GdbCell], name: &str| match &row[col(name)] {
                crate::files::GdbCell::Float(v) => *v,
                other => panic!("{name}: {other:?}"),
            };
            assert!(
                tab.rows
                    .iter()
                    .any(|r| (num(r, "X_AXIS") - want[0]).abs() < 1.0
                        && (num(r, "Y_AXIS") - want[1]).abs() < 1.0),
                "{pair}: no peak at {want:?}"
            );
        }
        for bad in ["XQ", "XA"] {
            let req = PickPeaksRequest {
                projection: Some(bad.into()),
                ..Default::default()
            };
            assert!(svc.pick_peaks(&meta.id, &req).is_err(), "{bad}");
        }
    }
}
