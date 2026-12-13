//! Memory-mapped NMRPipe file access (`native-io` only).
//!
//! Files are opened read-only and mapped once. spex never writes into a
//! mapped file: NMRPipe output is staged and renamed into place
//! (AGENTS.md invariant 4), so a mapping keeps seeing the old inode until the
//! registry swaps in a new handle.

use std::collections::HashMap;
use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::UNIX_EPOCH;

use memmap2::Mmap;

use crate::CoreError;
use crate::axis::AxisCalibration;
use crate::fdata::{ByteOrder, FDATA_BYTES, FdataHeader, PhysicalAxis};

/// One 2D plane of real values, row-major (Y-outer, X-inner), native `f32`.
#[derive(Debug, Clone, PartialEq)]
pub struct Plane2D {
    pub width: usize,
    pub height: usize,
    pub data: Vec<f32>,
}

/// An open, memory-mapped NMRPipe file.
pub struct Spectrum {
    path: PathBuf,
    header: FdataHeader,
    mmap: Mmap,
}

impl std::fmt::Debug for Spectrum {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Spectrum")
            .field("path", &self.path)
            .field("header", &self.header)
            .finish_non_exhaustive()
    }
}

impl Spectrum {
    /// Opens and maps `path`, then parses and validates its header.
    pub fn open(path: impl AsRef<Path>) -> Result<Self, CoreError> {
        let path = path.as_ref().to_path_buf();
        let file = File::open(&path)?;
        // SAFETY: the mapping is read-only, and spex never modifies a file in
        // place (invariant 4). Another process truncating the file while it
        // is mapped could still fault; NMRPipe itself writes new files.
        let mmap = unsafe { Mmap::map(&file)? };
        let header = FdataHeader::parse(&mmap)?;
        Ok(Self { path, header, mmap })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn header(&self) -> &FdataHeader {
        &self.header
    }

    /// Calibration of physical X.
    pub fn x_axis(&self) -> Result<AxisCalibration, CoreError> {
        self.header.axis(PhysicalAxis::X)
    }

    /// Calibration of physical Y.
    pub fn y_axis(&self) -> Result<AxisCalibration, CoreError> {
        self.header.axis(PhysicalAxis::Y)
    }

    /// Reads the plane of a real 2D file. Phase 0 supports single-file real
    /// 2D data only; complex data and 3D/4D streams return `Unsupported`.
    pub fn read_plane_2d(&self) -> Result<Plane2D, CoreError> {
        let h = &self.header;
        if h.dim_count() != 2 {
            return Err(CoreError::Unsupported(format!(
                "plane reading supports 2D files, this one has {} dimensions",
                h.dim_count()
            )));
        }
        let (x, y) = (self.x_axis()?, self.y_axis()?);
        if x.complex || y.complex {
            return Err(CoreError::Unsupported(
                "complex 2D data is not supported yet; only real planes".to_owned(),
            ));
        }
        let (width, height) = (x.size, y.size);
        let expected = width
            .checked_mul(height)
            .and_then(|n| n.checked_mul(4))
            .and_then(|n| n.checked_add(FDATA_BYTES))
            .ok_or_else(|| CoreError::InvalidHeader("plane size overflows".to_owned()))?;
        if self.mmap.len() != expected {
            return Err(CoreError::InvalidHeader(format!(
                "a {width}x{height} real plane needs {expected} bytes, file has {}",
                self.mmap.len()
            )));
        }
        let order: ByteOrder = h.byte_order();
        let (words, _) = self.mmap[FDATA_BYTES..].as_chunks::<4>();
        let data = words.iter().map(|w| order.read_f32(*w)).collect();
        Ok(Plane2D {
            width,
            height,
            data,
        })
    }
}

/// Identity of a file version: a rewritten file gets a new handle.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct FileKey {
    path: PathBuf,
    mtime_ns: u128,
    len: u64,
}

impl FileKey {
    fn of(path: &Path) -> Result<Self, CoreError> {
        let meta = std::fs::metadata(path)?;
        let mtime_ns = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map_or(0, |d| d.as_nanos());
        Ok(Self {
            path: path.to_path_buf(),
            mtime_ns,
            len: meta.len(),
        })
    }
}

#[derive(Default)]
struct RegistryInner {
    by_id: HashMap<String, Arc<Spectrum>>,
    by_key: HashMap<FileKey, String>,
    next_id: u64,
}

/// Thread-safe table of open spectra, keyed by a session-scoped id. Opening
/// the same unchanged file twice returns the same id and handle.
#[derive(Default)]
pub struct SpectrumRegistry {
    inner: Mutex<RegistryInner>,
}

impl SpectrumRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    /// Opens `path` (canonicalized), or returns the existing handle if this
    /// version of the file is already open.
    pub fn open(&self, path: &Path) -> Result<(String, Arc<Spectrum>), CoreError> {
        let path = path.canonicalize()?;
        let key = FileKey::of(&path)?;
        {
            let inner = self.lock();
            if let Some(id) = inner.by_key.get(&key) {
                return Ok((id.clone(), Arc::clone(&inner.by_id[id])));
            }
        }
        let spectrum = Arc::new(Spectrum::open(&path)?);
        let mut inner = self.lock();
        if let Some(id) = inner.by_key.get(&key) {
            return Ok((id.clone(), Arc::clone(&inner.by_id[id])));
        }
        inner.next_id += 1;
        let id = format!("s{}", inner.next_id);
        inner.by_key.insert(key, id.clone());
        inner.by_id.insert(id.clone(), Arc::clone(&spectrum));
        Ok((id, spectrum))
    }

    /// The open spectrum with this id, if any.
    pub fn get(&self, id: &str) -> Option<Arc<Spectrum>> {
        self.lock().by_id.get(id).cloned()
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, RegistryInner> {
        // A panic while holding the lock cannot leave the maps inconsistent
        // (every update is a pair of inserts after all fallible work).
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }
}
