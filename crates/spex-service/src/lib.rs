//! Transport-neutral spex backend logic.
//!
//! `spex-server` (HTTP) and `spex-desktop` (Tauri IPC) are thin adapters over
//! this crate: it owns the spectrum registry and the API types both of them
//! return, so the two backends cannot drift apart. It never depends on
//! `axum` or `tauri`; the `openapi` and `specta` features only add schema
//! derives for each adapter's code generator.

use std::path::Path;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use spex_core::storage::{Spectrum, SpectrumRegistry};
use spex_core::{AxisCalibration, CoreError};

/// Request to open a spectrum.
#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct OpenSpectrumRequest {
    /// File path, relative to the server's first workspace root or absolute
    /// inside one of its roots.
    pub path: String,
}

/// Calibration of one physical axis (`NMRPIPE_FORMAT_SPEC.md` §3).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct AxisMetadata {
    /// Nucleus label, e.g. `HN`.
    pub label: String,
    /// Points along the axis.
    pub size: u32,
    /// Sweep width (Hz).
    pub sw_hz: f64,
    /// Frequency of the last point (Hz).
    pub orig_hz: f64,
    /// Observe frequency (MHz).
    pub obs_mhz: f64,
}

impl From<AxisCalibration> for AxisMetadata {
    fn from(a: AxisCalibration) -> Self {
        Self {
            label: a.label,
            size: a.size as u32,
            sw_hz: a.sw_hz,
            orig_hz: a.orig_hz,
            obs_mhz: a.obs_mhz,
        }
    }
}

/// An open spectrum.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct SpectrumMetadata {
    /// Session-scoped id used by the other spectrum routes.
    pub id: String,
    /// Path as the client should display it.
    pub path: String,
    /// Number of dimensions.
    pub dims: u32,
    /// Physical axes in storage order: X first, then Y.
    pub axes: Vec<AxisMetadata>,
}

/// Liveness report, identical from both backends.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct HealthResponse {
    /// Always `"ok"` when the backend is answering.
    pub status: String,
    /// Backend crate version.
    pub version: String,
}

impl HealthResponse {
    /// `ok` with the given crate version (pass `env!("CARGO_PKG_VERSION")`).
    pub fn ok(version: &str) -> Self {
        Self {
            status: "ok".to_owned(),
            version: version.to_owned(),
        }
    }
}

/// A plane ready for either wire framing (`spex_core::wire`).
#[derive(Debug, Clone, PartialEq)]
pub struct PlaneData {
    pub width: usize,
    pub height: usize,
    /// Scaled MAD noise estimate of the plane.
    pub noise_mad: f32,
    /// Row-major (Y-outer, X-inner) values.
    pub data: Vec<f32>,
}

/// Errors every adapter maps to its own transport.
#[derive(Debug, thiserror::Error)]
pub enum ServiceError {
    /// No open spectrum has this id.
    #[error("unknown spectrum id: {0}")]
    UnknownSpectrum(String),
    /// Reading or decoding the file failed.
    #[error(transparent)]
    Core(#[from] CoreError),
}

/// The spectra one backend process has open.
#[derive(Default)]
pub struct SpectrumService {
    registry: SpectrumRegistry,
}

impl SpectrumService {
    pub fn new() -> Self {
        Self::default()
    }

    /// Opens `path` (an already-resolved filesystem path) and describes it.
    /// `metadata.path` is the canonical path; adapters may rewrite it for display.
    /// Blocking: call from a blocking-safe thread.
    pub fn open(&self, path: &Path) -> Result<SpectrumMetadata, ServiceError> {
        let (id, spectrum) = self.registry.open(path)?;
        Ok(describe(id, &spectrum)?)
    }

    /// Metadata of an open spectrum.
    pub fn metadata(&self, id: &str) -> Result<SpectrumMetadata, ServiceError> {
        let spectrum = self.spectrum(id)?;
        Ok(describe(id.to_owned(), &spectrum)?)
    }

    /// The 2D plane of an open real 2D spectrum, with its noise estimate.
    /// Blocking: call from a blocking-safe thread.
    pub fn plane(&self, id: &str) -> Result<PlaneData, ServiceError> {
        let plane = self.spectrum(id)?.read_plane_2d()?;
        Ok(PlaneData {
            noise_mad: spex_core::dsp::noise_mad(&plane.data),
            width: plane.width,
            height: plane.height,
            data: plane.data,
        })
    }

    fn spectrum(&self, id: &str) -> Result<Arc<Spectrum>, ServiceError> {
        self.registry
            .get(id)
            .ok_or_else(|| ServiceError::UnknownSpectrum(id.to_owned()))
    }
}

fn describe(id: String, s: &Spectrum) -> Result<SpectrumMetadata, CoreError> {
    let dims = s.header().dim_count();
    let mut axes = vec![s.x_axis()?.into()];
    if dims >= 2 {
        axes.push(s.y_axis()?.into());
    }
    Ok(SpectrumMetadata {
        id,
        path: s.path().display().to_string(),
        dims: dims as u32,
        axes,
    })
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

    #[test]
    fn opens_describes_and_reads_the_golden_plane() {
        let service = SpectrumService::new();
        let meta = service.open(&golden("2d_real.ft2")).unwrap();
        assert_eq!(meta.dims, 2);
        assert_eq!(
            (meta.axes[0].label.as_str(), meta.axes[0].size),
            ("HN", 128)
        );
        assert_eq!(
            (meta.axes[1].label.as_str(), meta.axes[1].size),
            ("N15", 64)
        );
        assert!(meta.path.ends_with("2d_real.ft2"));
        assert_eq!(service.metadata(&meta.id).unwrap(), meta);

        let plane = service.plane(&meta.id).unwrap();
        assert_eq!((plane.width, plane.height), (128, 64));
        assert!(plane.noise_mad > 0.1 && plane.noise_mad < 1.0);
    }

    #[test]
    fn reopening_returns_the_same_id_and_unknown_ids_fail() {
        let service = SpectrumService::new();
        let a = service.open(&golden("2d_real.ft2")).unwrap();
        let b = service.open(&golden("2d_real.ft2")).unwrap();
        assert_eq!(a.id, b.id);
        assert!(matches!(
            service.plane("missing"),
            Err(ServiceError::UnknownSpectrum(_))
        ));
        assert!(matches!(
            service.open(&golden("peaks.tab")),
            Err(ServiceError::Core(_))
        ));
    }

    #[test]
    fn one_d_files_open_but_have_no_plane() {
        let service = SpectrumService::new();
        let meta = service.open(&golden("1d_real.ft1")).unwrap();
        assert_eq!((meta.dims, meta.axes.len()), (1, 1));
        assert!(matches!(
            service.plane(&meta.id),
            Err(ServiceError::Core(_))
        ));
    }
}
