//! Open spectra: the registry, metadata v2 and plane/slice/strip reads.
//!
//! The registry is keyed by canonical path. Reopening a path whose files
//! changed (or a `FileUpdatedEvent` for it) keeps the spectrum's id and swaps
//! in a new `Arc` handle, so readers holding the old handle keep a valid
//! mapping of the old inode (AGENTS.md invariant 4).

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};
use spex_core::fdata::dim_indices;
use spex_core::reader::{
    PlaneRequest as CorePlaneRequest, QuadComponent, Region2D, SpectrumReader,
    StripRequest as CoreStripRequest,
};
use spex_core::storage::Spectrum;
use spex_core::{CoreError, PhysicalAxis};

use crate::ServiceError;

/// Whether an axis holds frequency-domain (FT'd) or time-domain data.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "lowercase")]
pub enum AxisDomain {
    Freq,
    Time,
}

/// Calibration of one physical axis (`NMRPIPE_FORMAT_SPEC.md` §3).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct AxisMetadata {
    /// Nucleus label, e.g. `HN`.
    pub label: String,
    /// Points along the axis: complex points when `complex`, stored rows or
    /// planes when `interleaved`.
    pub size: u32,
    /// Sweep width (Hz).
    pub sw_hz: f64,
    /// Frequency of the last point (Hz).
    pub orig_hz: f64,
    /// Observe frequency (MHz).
    pub obs_mhz: f64,
    /// True when each point has an imaginary part that a slice can return.
    pub complex: bool,
    /// True for the complex Y, Z or A axis of a FID. Its rows (or planes) are
    /// real and imaginary in turn, and each counts as a point, as in nmrDraw:
    /// `size` is twice the complex points, and `complex` is false. Absent
    /// otherwise.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[cfg_attr(feature = "specta", specta(optional))]
    #[cfg_attr(feature = "openapi", schema(required = false))]
    pub interleaved: bool,
    /// Frequency or time domain (`NDFTFLAG`).
    pub domain: AxisDomain,
    /// The phase `PS` recorded in the header (`NDP0`/`NDP1`), in degrees;
    /// absent when it is not finite. An `-xP0 Auto` script's output holds
    /// the P0 `basicAutoPhase.com` found here.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "specta", specta(optional))]
    #[cfg_attr(feature = "openapi", schema(nullable = false))]
    pub phase: Option<HeaderPhase>,
    /// `NDFTSIZE`: points the axis had when `FT` and `PS` ran, when the
    /// header records it. With [`Self::ext_x1`] it maps a slice's phase to
    /// the script's: `PS -p1` spreads over these points, not over `size`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "specta", specta(optional))]
    #[cfg_attr(feature = "openapi", schema(nullable = false))]
    pub ft_size: Option<u32>,
    /// `NDX1`: the first point `EXT` kept, 1-based, when the header records it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "specta", specta(optional))]
    #[cfg_attr(feature = "openapi", schema(nullable = false))]
    pub ext_x1: Option<u32>,
    /// How the axis was sampled and windowed before its transform, when the
    /// header records it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "specta", specta(optional))]
    #[cfg_attr(feature = "openapi", schema(nullable = false))]
    pub time_domain: Option<AxisTimeDomain>,
}

/// Time-domain sampling and window of a transformed axis.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct AxisTimeDomain {
    /// `NDAPOD`: valid time-domain points.
    pub points: u32,
    /// Sweep width of the whole transform (Hz), before any `EXT`.
    pub sw_hz: f64,
    /// `NDAPODCODE`: 0 none, 1 SP, 2 EM, 3 GM, 7 GMB.
    pub window: u32,
    /// `NDAPODQ1`–`NDAPODQ3`.
    pub q1: f64,
    pub q2: f64,
    pub q3: f64,
}

/// `NDP0`/`NDP1` of one axis (degrees).
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct HeaderPhase {
    pub p0: f64,
    pub p1: f64,
}

/// Cached data range from the header (`FDMIN`/`FDMAX`).
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct DataRange {
    pub min: f64,
    pub max: f64,
}

/// An open spectrum.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct SpectrumMetadata {
    /// Session-scoped id used by the other spectrum routes.
    pub id: String,
    /// Path as the client should display it (a template for multi-file sets).
    pub path: String,
    /// Number of dimensions.
    pub dims: u32,
    /// Physical axes in storage order: X, Y, Z, A (`dims` entries).
    pub axes: Vec<AxisMetadata>,
    /// File name template (e.g. `test%03d.ft3`) of a multi-file set; null
    /// for single files.
    #[cfg_attr(feature = "openapi", schema(required = true))]
    pub file_template: Option<String>,
    /// `FDMIN`/`FDMAX`, when `FDSCALEFLAG` marks them valid.
    #[cfg_attr(feature = "openapi", schema(required = true))]
    pub data_range: Option<DataRange>,
    /// Scaled MAD noise of the first plane (or of the 1D vector), computed
    /// on first request and cached per file version.
    #[cfg_attr(feature = "openapi", schema(required = true))]
    pub noise_mad: Option<f64>,
}

/// Which part of complex data a plane returns.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "lowercase")]
pub enum PlaneComponent {
    /// The real part on every axis.
    #[default]
    Real,
    /// The imaginary part along the plane's X axis.
    Imag,
    /// `sqrt(re^2 + im^2)` along the plane's X axis.
    Magnitude,
}

impl From<PlaneComponent> for QuadComponent {
    fn from(c: PlaneComponent) -> Self {
        match c {
            PlaneComponent::Real => QuadComponent::Real,
            PlaneComponent::Imag => QuadComponent::Imag,
            PlaneComponent::Magnitude => QuadComponent::Magnitude,
        }
    }
}

/// A cropped region, in points: half-open ranges along the plane's X and Y.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct PlaneRegion {
    pub x: [u32; 2],
    pub y: [u32; 2],
}

/// A request for one 2D plane (`spex_core::reader::PlaneRequest`).
/// Axis numbers are physical: 0 = X, 1 = Y, 2 = Z, 3 = A.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct PlaneRequest {
    /// Physical axis shown horizontally.
    pub x_axis: u32,
    /// Physical axis shown vertically.
    pub y_axis: u32,
    /// Point index on every axis that is not shown (entries for the shown
    /// axes and for missing dimensions are ignored).
    #[serde(default)]
    pub fixed_indices: [u32; 4],
    #[serde(default)]
    pub component: PlaneComponent,
    #[serde(default)]
    pub region: Option<PlaneRegion>,
}

impl Default for PlaneRequest {
    /// The whole real XY plane at the first Z/A point.
    fn default() -> Self {
        Self {
            x_axis: 0,
            y_axis: 1,
            fixed_indices: [0; 4],
            component: PlaneComponent::Real,
            region: None,
        }
    }
}

/// A request for one 1D vector.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct Slice1DRequest {
    /// Physical axis the vector runs along.
    pub axis: u32,
    /// Point index on X, Y, Z, A (the entry for `axis` is ignored).
    #[serde(default)]
    pub coords: [u32; 4],
    /// Also return the imaginary part when the axis is complex.
    #[serde(default)]
    pub complex: bool,
}

/// A request for one cropped real strip (`spex_core::reader::StripRequest`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct StripRequest {
    /// Caller's label; strips come back in request order.
    pub id: String,
    pub x_axis: u32,
    pub y_axis: u32,
    #[serde(default)]
    pub fixed_indices: [u32; 4],
    /// Half-open point range along `x_axis`.
    pub x_range: [u32; 2],
    /// Half-open point range along `y_axis`.
    pub y_range: [u32; 2],
}

/// nmrDraw's Parameters (`q`): the header as NMRPipe's `showhdr` prints it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct HeaderText {
    pub text: String,
}

/// A plane, slice or strip ready for either wire framing (`spex_core::wire`).
#[derive(Debug, Clone, PartialEq)]
pub struct PlaneData {
    pub width: usize,
    pub height: usize,
    /// Scaled MAD noise estimate (of the real part).
    pub noise_mad: f32,
    /// `spex_core::wire::FLAG_COMPLEX_INTERLEAVED` when `data` interleaves
    /// real and imaginary values.
    pub flags: u32,
    /// Row-major (Y-outer, X-inner) values.
    pub data: Vec<f32>,
}

/// Identity of the files behind a spectrum version.
#[derive(Debug, Clone, PartialEq, Eq)]
struct FileKey {
    newest_mtime_ns: u128,
    total_len: u64,
    files: usize,
}

impl FileKey {
    fn of(spectrum: &Spectrum) -> std::io::Result<Self> {
        let count = if spectrum.is_multi_file() {
            spectrum.layout().plane_count()
        } else {
            1
        };
        let mut key = FileKey {
            newest_mtime_ns: 0,
            total_len: 0,
            files: count,
        };
        for i in 0..count {
            let meta = std::fs::metadata(spectrum.plane_file(i))?;
            let mtime = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map_or(0, |d| d.as_nanos());
            key.newest_mtime_ns = key.newest_mtime_ns.max(mtime);
            key.total_len += meta.len();
        }
        Ok(key)
    }
}

/// One version of an open spectrum.
struct Handle {
    spectrum: Spectrum,
    key: FileKey,
    noise: OnceLock<Option<f32>>,
}

impl Handle {
    fn open(path: &Path) -> Result<Self, CoreError> {
        let spectrum = Spectrum::open(path)?.into_rows(None)?;
        let key = FileKey::of(&spectrum)?;
        Ok(Self {
            spectrum,
            key,
            noise: OnceLock::new(),
        })
    }

    fn noise(&self) -> Option<f32> {
        *self.noise.get_or_init(|| {
            let s = &self.spectrum;
            let values = if s.layout().dims >= 2 {
                s.read_plane_le(&CorePlaneRequest::new(0, 1)).ok()?.data
            } else {
                s.read_slice_1d(0, [0; 4], false).ok()?.real
            };
            Some(spex_core::dsp::noise_mad(&values)).filter(|v| v.is_finite())
        })
    }
}

struct Entry {
    path: PathBuf,
    handle: Arc<Handle>,
}

#[derive(Default)]
struct Registry {
    by_id: HashMap<String, Entry>,
    by_path: HashMap<PathBuf, String>,
    next_id: u64,
}

/// A spectrum whose files changed and whose handle was swapped.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refreshed {
    pub id: String,
    pub path: PathBuf,
}

/// The spectra one backend process has open.
#[derive(Default)]
pub struct SpectrumService {
    registry: Mutex<Registry>,
}

/// Canonical form of a spectrum path; for a file template, its directory is
/// canonicalized and the template name kept.
pub fn canonical_spectrum_path(path: &Path) -> Result<PathBuf, CoreError> {
    let is_template = path
        .file_name()
        .is_some_and(|n| n.to_string_lossy().contains('%'));
    if !is_template {
        return Ok(path.canonicalize()?);
    }
    let name = path.file_name().expect("checked above");
    let dir = match path.parent() {
        Some(d) if !d.as_os_str().is_empty() => d.canonicalize()?,
        _ => std::env::current_dir()?,
    };
    Ok(dir.join(name))
}

impl SpectrumService {
    pub fn new() -> Self {
        Self::default()
    }

    fn lock(&self) -> MutexGuard<'_, Registry> {
        self.registry.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Opens `path` (an already-resolved filesystem path) and describes it.
    /// One plane of a multi-file set (`ft/test001.ft3`) opens its whole set
    /// (`ft/test%03d.ft3`) when the set opens.
    /// Opening an open path returns its id; if its files changed since, the
    /// new version is swapped in under the same id. `metadata.path` is the
    /// canonical path; adapters may rewrite it for display.
    /// Blocking: call from a blocking-safe thread.
    pub fn open(&self, path: &Path) -> Result<SpectrumMetadata, ServiceError> {
        let path = canonical_spectrum_path(path)?;
        let existing = self.lock().by_path.get(&path).cloned();
        if let Some(id) = existing {
            self.refresh_one(&id)?;
            return self.metadata(&id);
        }
        let handle = Arc::new(Handle::open(&path)?);
        // One plane of a multi-file set (`test001.ft3`, as a file chooser
        // offers it) can only read that plane; open the set it belongs to.
        if handle.spectrum.is_one_plane_of_set()
            && let Some(template) = Spectrum::series_template(&path)
            && Handle::open(&template).is_ok()
        {
            return self.open(&template);
        }
        let id = {
            let mut reg = self.lock();
            if let Some(id) = reg.by_path.get(&path) {
                id.clone()
            } else {
                reg.next_id += 1;
                let id = crate::process_unique_id('s', reg.next_id);
                reg.by_path.insert(path.clone(), id.clone());
                reg.by_id.insert(
                    id.clone(),
                    Entry {
                        path: path.clone(),
                        handle,
                    },
                );
                id
            }
        };
        self.metadata(&id)
    }

    /// Forgets an open spectrum. Readers holding its handle finish normally.
    pub fn close(&self, id: &str) -> Result<(), ServiceError> {
        let mut reg = self.lock();
        let entry = reg
            .by_id
            .remove(id)
            .ok_or_else(|| ServiceError::UnknownSpectrum(id.to_owned()))?;
        reg.by_path.remove(&entry.path);
        Ok(())
    }

    /// Metadata of an open spectrum. May read one plane (noise estimate).
    pub fn metadata(&self, id: &str) -> Result<SpectrumMetadata, ServiceError> {
        let (path, handle) = self.entry(id)?;
        Ok(describe(id.to_owned(), &path, &handle)?)
    }

    /// The header summary `showhdr` prints for an open spectrum (its first
    /// file for a series). Blocking.
    pub fn header_text(&self, id: &str) -> Result<HeaderText, ServiceError> {
        let handle = self.handle(id)?;
        let s = &handle.spectrum;
        let file = s.plane_file(0);
        let lay = s.layout();
        let planes = if s.is_multi_file() {
            1
        } else {
            lay.plane_count()
        };
        let predicted = (spex_core::FDATA_BYTES + lay.plane_bytes() * planes) as u64;
        let bytes = std::fs::metadata(&file).map_or(0, |m| m.len());
        let name = file
            .file_name()
            .map_or_else(String::new, |n| n.to_string_lossy().into_owned());
        Ok(HeaderText {
            text: spex_core::showhdr::showhdr_text(s.header(), &name, bytes, predicted),
        })
    }

    /// Canonical paths of every open spectrum (for file watchers).
    pub fn open_paths(&self) -> Vec<PathBuf> {
        self.lock().by_id.values().map(|e| e.path.clone()).collect()
    }

    fn entry(&self, id: &str) -> Result<(PathBuf, Arc<Handle>), ServiceError> {
        self.lock()
            .by_id
            .get(id)
            .map(|e| (e.path.clone(), Arc::clone(&e.handle)))
            .ok_or_else(|| ServiceError::UnknownSpectrum(id.to_owned()))
    }

    fn handle(&self, id: &str) -> Result<Arc<Handle>, ServiceError> {
        Ok(self.entry(id)?.1)
    }

    /// Runs `f` with the canonical path and current mapped [`Spectrum`] of `id`
    /// without holding the registry mutex.
    pub(crate) fn with_spectrum<T>(
        &self,
        id: &str,
        f: impl FnOnce(&Path, &Spectrum) -> Result<T, ServiceError>,
    ) -> Result<T, ServiceError> {
        let (path, handle) = self.entry(id)?;
        f(&path, &handle.spectrum)
    }

    /// Re-stats one spectrum and swaps in a new handle if its files changed.
    /// Returns whether it was swapped. A version that fails to open (e.g. a
    /// file still being written) keeps the old handle.
    fn refresh_one(&self, id: &str) -> Result<bool, ServiceError> {
        let (path, old) = self.entry(id)?;
        let changed = FileKey::of(&old.spectrum).map_or(true, |k| k != old.key);
        if !changed {
            return Ok(false);
        }
        let fresh = match Handle::open(&path) {
            Ok(h) => Arc::new(h),
            Err(e) => {
                tracing::debug!(path = %path.display(), "not reloading: {e}");
                return Ok(false);
            }
        };
        if let Some(entry) = self.lock().by_id.get_mut(id) {
            entry.handle = fresh;
        }
        Ok(true)
    }

    /// Reloads every open spectrum at or under `path` (a file, or a
    /// directory such as a swapped `%03d` output directory) whose files
    /// changed, keeping its id. A file may also be one plane of an open
    /// series: a script can write the planes one by one.
    pub fn refresh_path(&self, path: &Path) -> Vec<Refreshed> {
        let path = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
        let series = Spectrum::series_template(&path);
        self.refresh_where(|p| p.starts_with(&path) || series.as_deref() == Some(p))
    }

    /// Reloads every open spectrum whose files changed.
    pub fn refresh_all(&self) -> Vec<Refreshed> {
        self.refresh_where(|_| true)
    }

    fn refresh_where(&self, select: impl Fn(&Path) -> bool) -> Vec<Refreshed> {
        let mut candidates: Vec<(String, PathBuf)> = self
            .lock()
            .by_id
            .iter()
            .filter(|(_, e)| select(&e.path))
            .map(|(id, e)| (id.clone(), e.path.clone()))
            .collect();
        candidates.sort();
        candidates
            .into_iter()
            .filter(|(id, _)| self.refresh_one(id).unwrap_or(false))
            .map(|(id, path)| Refreshed { id, path })
            .collect()
    }

    /// One 2D plane. Blocking.
    pub fn plane(&self, id: &str, req: &PlaneRequest) -> Result<PlaneData, ServiceError> {
        let handle = self.handle(id)?;
        let core = validate_plane(&handle.spectrum, req)?;
        let plane = handle.spectrum.read_plane_le(&core)?;
        Ok(PlaneData {
            noise_mad: spex_core::dsp::noise_mad(&plane.data),
            width: plane.width,
            height: plane.height,
            flags: 0,
            data: plane.data,
        })
    }

    /// One 1D vector; a complex request on a complex axis interleaves real
    /// and imaginary values and sets the complex flag. Blocking.
    pub fn slice1d(&self, id: &str, req: &Slice1DRequest) -> Result<PlaneData, ServiceError> {
        let handle = self.handle(id)?;
        let s = &handle.spectrum;
        let dims = s.layout().dims;
        let axis = req.axis as usize;
        check_axis(dims, axis)?;
        let mut coords = [0usize; 4];
        for (k, c) in coords.iter_mut().enumerate() {
            *c = req.coords[k] as usize;
            if k != axis && k < dims {
                check_point(s, k, *c)?;
            }
        }
        let slice = s.read_slice_1d(axis, coords, req.complex)?;
        let noise_mad = spex_core::dsp::noise_mad(&slice.real);
        let width = slice.real.len();
        let (flags, data) = match slice.imag {
            Some(imag) => {
                let mut out = Vec::with_capacity(width * 2);
                for (r, i) in slice.real.iter().zip(&imag) {
                    out.push(*r);
                    out.push(*i);
                }
                (spex_core::wire::FLAG_COMPLEX_INTERLEAVED, out)
            }
            None => (0, slice.real),
        };
        Ok(PlaneData {
            width,
            height: 1,
            noise_mad,
            flags,
            data,
        })
    }

    /// Several real strips, in request order. Blocking.
    pub fn strips(&self, id: &str, reqs: &[StripRequest]) -> Result<Vec<PlaneData>, ServiceError> {
        let handle = self.handle(id)?;
        let s = &handle.spectrum;
        let core: Vec<CoreStripRequest> = reqs
            .iter()
            .map(|r| {
                let plane = validate_plane(
                    s,
                    &PlaneRequest {
                        x_axis: r.x_axis,
                        y_axis: r.y_axis,
                        fixed_indices: r.fixed_indices,
                        component: PlaneComponent::Real,
                        region: Some(PlaneRegion {
                            x: r.x_range,
                            y: r.y_range,
                        }),
                    },
                )?;
                let region = plane.region.expect("set above");
                Ok(CoreStripRequest {
                    id: r.id.clone(),
                    x_axis: plane.x_axis,
                    y_axis: plane.y_axis,
                    fixed_indices: plane.fixed_indices,
                    x_range: region.x,
                    y_range: region.y,
                })
            })
            .collect::<Result<_, ServiceError>>()?;
        let packed = s.read_strips_batch(&core)?;
        Ok(packed
            .strips
            .iter()
            .map(|info| {
                let data =
                    packed.data[info.offset..info.offset + info.width * info.height].to_vec();
                PlaneData {
                    width: info.width,
                    height: info.height,
                    noise_mad: spex_core::dsp::noise_mad(&data),
                    flags: 0,
                    data,
                }
            })
            .collect())
    }
}

fn bad(msg: String) -> ServiceError {
    ServiceError::BadRequest(msg)
}

fn check_axis(dims: usize, axis: usize) -> Result<(), ServiceError> {
    if axis >= dims {
        return Err(bad(format!(
            "axis {axis} does not exist in a {dims}D spectrum"
        )));
    }
    Ok(())
}

fn check_point(s: &Spectrum, axis: usize, pt: usize) -> Result<(), ServiceError> {
    let n = s.layout().points(axis);
    if pt >= n {
        return Err(bad(format!("point {pt} is outside axis {axis} (0..{n})")));
    }
    Ok(())
}

fn check_range(s: &Spectrum, axis: usize, r: [u32; 2]) -> Result<[usize; 2], ServiceError> {
    let n = s.layout().points(axis);
    let r = [r[0] as usize, r[1] as usize];
    if r[0] >= r[1] || r[1] > n {
        return Err(bad(format!(
            "range {}..{} is empty or outside axis {axis} (0..{n})",
            r[0], r[1]
        )));
    }
    Ok(r)
}

/// Checks a plane request against the spectrum's shape and converts it.
fn validate_plane(s: &Spectrum, req: &PlaneRequest) -> Result<CorePlaneRequest, ServiceError> {
    let dims = s.layout().dims;
    let (x, y) = (req.x_axis as usize, req.y_axis as usize);
    check_axis(dims, x)?;
    check_axis(dims, y)?;
    if x == y {
        return Err(bad(format!("plane axes must differ, both are {x}")));
    }
    let mut fixed = [0usize; 4];
    for (k, f) in fixed.iter_mut().enumerate() {
        if k == x || k == y || k >= dims {
            continue;
        }
        *f = req.fixed_indices[k] as usize;
        check_point(s, k, *f)?;
    }
    let region = match req.region {
        Some(r) => Some(Region2D {
            x: check_range(s, x, r.x)?,
            y: check_range(s, y, r.y)?,
        }),
        None => None,
    };
    if req.component != PlaneComponent::Real && !s.layout().axes[x].complex {
        return Err(bad(format!("axis {x} is real; it has no imaginary part")));
    }
    Ok(CorePlaneRequest {
        x_axis: x,
        y_axis: y,
        fixed_indices: fixed,
        component: req.component.into(),
        region,
    })
}

fn describe(id: String, path: &Path, handle: &Handle) -> Result<SpectrumMetadata, CoreError> {
    let s = &handle.spectrum;
    let h = s.header();
    let dims = h.dim_count();
    let axes = PhysicalAxis::ALL
        .into_iter()
        .take(dims)
        .map(|axis| {
            let a = s.axis(axis)?;
            let idx = dim_indices(a.dim_code);
            let count = |i: Option<usize>| {
                i.map(|i| h.get(i))
                    .filter(|v| v.is_finite() && *v >= 1.0 && *v < 1e9)
                    .map(|v| v.round() as u32)
            };
            let ft_size = count(idx.as_ref().map(|i| i.ft_size));
            let ext_x1 = count(idx.as_ref().map(|i| i.x1));
            let time_domain = idx
                .as_ref()
                .zip(ft_size)
                .zip(count(idx.as_ref().map(|i| i.apod)))
                .filter(|_| a.frequency_domain && a.size > 0)
                .map(|((i, ft), points)| AxisTimeDomain {
                    points,
                    sw_hz: a.sw_hz / a.size as f64 * f64::from(ft),
                    window: h.get(i.apod_code).max(0.0).round() as u32,
                    q1: f64::from(h.get(i.apod_q[0])),
                    q2: f64::from(h.get(i.apod_q[1])),
                    q3: f64::from(h.get(i.apod_q[2])),
                })
                .filter(|t| [t.sw_hz, t.q1, t.q2, t.q3].iter().all(|v| v.is_finite()));
            let phase = idx
                .map(|idx| (h.get(idx.p0), h.get(idx.p1)))
                .filter(|(p0, p1)| p0.is_finite() && p1.is_finite())
                .map(|(p0, p1)| HeaderPhase {
                    p0: f64::from(p0),
                    p1: f64::from(p1),
                });
            Ok(AxisMetadata {
                label: a.label,
                size: a.size as u32,
                sw_hz: a.sw_hz,
                orig_hz: a.orig_hz,
                obs_mhz: a.obs_mhz,
                complex: a.complex,
                interleaved: h.axis(axis)?.complex && !a.complex,
                domain: if a.frequency_domain {
                    AxisDomain::Freq
                } else {
                    AxisDomain::Time
                },
                phase,
                ft_size,
                ext_x1,
                time_domain,
            })
        })
        .collect::<Result<Vec<_>, CoreError>>()?;
    let data_range = h
        .data_range()
        .filter(|(lo, hi)| lo.is_finite() && hi.is_finite())
        .map(|(min, max)| DataRange {
            min: f64::from(min),
            max: f64::from(max),
        });
    Ok(SpectrumMetadata {
        id,
        path: crate::paths::shown(path),
        dims: dims as u32,
        axes,
        file_template: s
            .is_multi_file()
            .then(|| path.file_name().map(|n| n.to_string_lossy().into_owned()))
            .flatten(),
        data_range,
        noise_mad: handle.noise().map(f64::from),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    pub(crate) fn golden(name: &str) -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../fixtures/golden")
            .join(name)
    }

    /// A script that writes the planes one by one names each file.
    #[test]
    fn a_new_plane_reloads_the_open_series() {
        let dir = std::env::temp_dir().join(format!("spex-svc-plane-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        for e in std::fs::read_dir(golden("cube3d")).unwrap() {
            let e = e.unwrap();
            std::fs::copy(e.path(), dir.join(e.file_name())).unwrap();
        }
        let service = SpectrumService::new();
        let id = service.open(&dir.join("test%03d.ft3")).unwrap().id;
        let plane = dir.join("test003.ft3");
        assert!(service.refresh_path(&plane).is_empty(), "unchanged");
        crate::tests::rewrite(&golden("cube3d/test003.ft3"), &plane);
        let other = dir.join("other001.ft3");
        std::fs::copy(golden("cube3d/test001.ft3"), &other).unwrap();
        assert!(service.refresh_path(&other).is_empty(), "another series");
        let ids: Vec<String> = service
            .refresh_path(&plane)
            .into_iter()
            .map(|r| r.id)
            .collect();
        assert_eq!(ids, [id]);
        std::fs::remove_dir_all(dir).unwrap();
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
        assert_eq!(meta.axes[0].domain, AxisDomain::Freq);
        assert!(!meta.axes[0].complex);
        assert!(meta.path.ends_with("2d_real.ft2"));
        assert_eq!(meta.file_template, None);
        let range = meta.data_range.unwrap();
        assert!((range.max - 119.654541015625).abs() < 1e-4);
        let noise = meta.noise_mad.unwrap();
        assert!(noise > 0.1 && noise < 1.0);
        assert_eq!(service.metadata(&meta.id).unwrap(), meta);

        let plane = service.plane(&meta.id, &PlaneRequest::default()).unwrap();
        assert_eq!((plane.width, plane.height, plane.flags), (128, 64, 0));
        assert!(plane.noise_mad > 0.1 && plane.noise_mad < 1.0);
    }

    #[test]
    fn metadata_reports_the_header_phase_of_each_axis() {
        // A copy of the golden plane with X (F2) phased -98 0 and Y (F1) 90 180.
        let dir = std::env::temp_dir().join(format!("spex-phase-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("phased.ft2");
        let mut bytes = std::fs::read(golden("2d_real.ft2")).unwrap();
        // X also extracted from point 32 of a 1024-point FT (NDX1, NDFTSIZE); Y neither.
        let fields = [
            (109, -98.0f32),
            (110, 0.0),
            (245, 90.0),
            (246, 180.0),
            (257, 32.0),
            (96, 1024.0),
            (259, 0.0),
            (98, 0.0),
        ];
        for (index, value) in fields {
            bytes[index * 4..index * 4 + 4].copy_from_slice(&value.to_le_bytes());
        }
        std::fs::write(&file, &bytes).unwrap();
        let meta = SpectrumService::new().open(&file).unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(meta.axes[0].phase, Some(HeaderPhase { p0: -98.0, p1: 0.0 }));
        assert_eq!(
            meta.axes[1].phase,
            Some(HeaderPhase {
                p0: 90.0,
                p1: 180.0
            })
        );
        assert_eq!(
            (meta.axes[0].ft_size, meta.axes[0].ext_x1),
            (Some(1024), Some(32))
        );
        assert_eq!((meta.axes[1].ft_size, meta.axes[1].ext_x1), (None, None));
        let json = serde_json::to_value(&meta.axes[0]).unwrap();
        assert_eq!(json["phase"], serde_json::json!({ "p0": -98.0, "p1": 0.0 }));
        assert_eq!(
            (json["ftSize"].clone(), json["extX1"].clone()),
            (serde_json::json!(1024), serde_json::json!(32))
        );
        assert!(
            serde_json::to_value(&meta.axes[1])
                .unwrap()
                .get("ftSize")
                .is_none()
        );
    }

    #[test]
    fn reopening_returns_the_same_id_and_unknown_ids_fail() {
        let service = SpectrumService::new();
        let a = service.open(&golden("2d_real.ft2")).unwrap();
        let b = service.open(&golden("2d_real.ft2")).unwrap();
        assert_eq!(a.id, b.id);
        assert!(matches!(
            service.plane("missing", &PlaneRequest::default()),
            Err(ServiceError::UnknownSpectrum(_))
        ));
        assert!(matches!(
            service.open(&golden("peaks.tab")),
            Err(ServiceError::Core(_))
        ));
        service.close(&a.id).unwrap();
        assert!(service.metadata(&a.id).is_err());
        assert!(service.close(&a.id).is_err());
        let c = service.open(&golden("2d_real.ft2")).unwrap();
        assert_ne!(c.id, a.id);
    }

    #[test]
    fn one_d_files_open_and_slice_but_have_no_plane() {
        let service = SpectrumService::new();
        let meta = service.open(&golden("1d_real.ft1")).unwrap();
        assert_eq!((meta.dims, meta.axes.len()), (1, 1));
        assert!(matches!(
            service.plane(&meta.id, &PlaneRequest::default()),
            Err(ServiceError::BadRequest(_))
        ));
        let slice = service
            .slice1d(
                &meta.id,
                &Slice1DRequest {
                    axis: 0,
                    coords: [0; 4],
                    complex: true,
                },
            )
            .unwrap();
        assert_eq!((slice.width, slice.height, slice.flags), (512, 1, 0));
        assert_eq!(slice.data[128], 99.81645);
    }

    #[test]
    fn one_plane_of_a_set_opens_the_set() {
        let service = SpectrumService::new();
        let set = service.open(&golden("cube3d/test%03d.ft3")).unwrap();
        let plane = service.open(&golden("cube3d/test005.ft3")).unwrap();
        assert_eq!(plane.id, set.id);
        assert_eq!(plane.file_template.as_deref(), Some("test%03d.ft3"));
        // A plane other than the file's own reads: the view opens 3D data at
        // its middle plane.
        let req = PlaneRequest {
            fixed_indices: [0, 0, 3, 0],
            ..PlaneRequest::default()
        };
        assert!(service.plane(&plane.id, &req).is_ok());
    }

    #[test]
    fn cube_planes_slices_and_strips_match_spex_core() {
        let service = SpectrumService::new();
        let template = golden("cube3d/test%03d.ft3");
        let meta = service.open(&template).unwrap();
        assert_eq!(meta.dims, 3);
        assert_eq!(meta.file_template.as_deref(), Some("test%03d.ft3"));
        let core = Spectrum::open(&template).unwrap();
        for (x, y, fixed) in [
            (0, 1, [0, 0, 1, 0]),
            (0, 1, [0, 0, 5, 0]),
            (0, 2, [0, 3, 0, 0]),
            (1, 2, [7, 0, 0, 0]),
        ] {
            let req = PlaneRequest {
                x_axis: x,
                y_axis: y,
                fixed_indices: fixed,
                ..PlaneRequest::default()
            };
            let mut core_req = CorePlaneRequest::new(x as usize, y as usize);
            core_req.fixed_indices = fixed.map(|v| v as usize);
            let expected = core.read_plane_le(&core_req).unwrap();
            let got = service.plane(&meta.id, &req).unwrap();
            assert_eq!((got.width, got.height), (expected.width, expected.height));
            assert_eq!(got.data, expected.data);
        }
        let strips = service
            .strips(
                &meta.id,
                &[StripRequest {
                    id: "a".into(),
                    x_axis: 0,
                    y_axis: 2,
                    fixed_indices: [0, 2, 0, 0],
                    x_range: [1, 4],
                    y_range: [0, 2],
                }],
            )
            .unwrap();
        assert_eq!((strips[0].width, strips[0].height), (3, 2));
        let bad_req = PlaneRequest {
            fixed_indices: [0, 0, 99, 0],
            ..PlaneRequest::default()
        };
        assert!(matches!(
            service.plane(&meta.id, &bad_req),
            Err(ServiceError::BadRequest(_))
        ));
    }

    #[test]
    fn a_replaced_file_keeps_its_id_and_gets_a_new_handle() {
        let dir = std::env::temp_dir().join(format!("spex-svc-swap-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("a.ft2");
        std::fs::copy(golden("2d_real.ft2"), &path).unwrap();
        let service = SpectrumService::new();
        let meta = service.open(&path).unwrap();
        assert!(service.refresh_path(&dir).is_empty());

        // Replace atomically with the big-endian twin: same size, new mtime.
        let staging = dir.join(".a.ft2.tmp");
        crate::tests::rewrite(&golden("2d_real_be.ft2"), &staging);
        std::fs::rename(&staging, &path).unwrap();
        let refreshed = service.refresh_path(&dir);
        assert_eq!(refreshed.len(), 1);
        assert_eq!(refreshed[0].id, meta.id);
        assert_eq!(service.metadata(&meta.id).unwrap().id, meta.id);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
