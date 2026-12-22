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
use crate::fdata::{FDATA_BYTES, FdataHeader, PhysicalAxis};
use crate::reader::{DataLayout, PlaneRequest, PlaneSource, check_plane_file, read_plane};

/// One 2D plane of real values, row-major (Y-outer, X-inner), native `f32`.
pub type Plane2D = crate::reader::PlaneBuffer;

/// Open plane files kept mapped per multi-file spectrum.
const PLANE_CACHE_CAPACITY: usize = 64;

/// An open NMRPipe dataset: one memory-mapped file (1D, 2D, or a 3D/4D
/// stream), or a multi-file 3D/4D set opened through its `%03d` /
/// `%02d%03d` template. Implements [`crate::reader::SpectrumReader`].
pub struct Spectrum {
    path: PathBuf,
    header: FdataHeader,
    layout: DataLayout,
    source: Source,
}

enum Source {
    /// The whole file is mapped; it holds `planes` stored planes.
    Single { mmap: Mmap, planes: usize },
    /// One file per stored plane, mapped on demand.
    Multi(MultiFile),
}

impl std::fmt::Debug for Spectrum {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Spectrum")
            .field("path", &self.path)
            .field("header", &self.header)
            .field("multi_file", &self.is_multi_file())
            .finish_non_exhaustive()
    }
}

impl Spectrum {
    /// Opens a dataset. A path whose file name contains a printf mask
    /// (`%03d`, `%02d%03d`) opens a multi-file 3D/4D set; any other path is
    /// mapped as one file. The header (and, for a set, the first file) is
    /// parsed and the data size checked against it.
    ///
    /// A single file of a 3D/4D set (e.g. `test001.ft3`) opens as that one
    /// plane: reading other Z/A planes fails; open the template instead.
    pub fn open(path: impl AsRef<Path>) -> Result<Self, CoreError> {
        let path = path.as_ref().to_path_buf();
        if is_template(&path) {
            return Self::open_template(path);
        }
        let file = File::open(&path)?;
        // SAFETY: the mapping is read-only, and spex never modifies a file in
        // place (invariant 4). Another process truncating the file while it
        // is mapped could still fault; NMRPipe itself writes new files.
        let mmap = unsafe { Mmap::map(&file)? };
        let header = FdataHeader::parse(&mmap)?;
        let (layout, planes) = DataLayout::fit_single_file(&header, mmap.len(), true)?;
        Ok(Self {
            path,
            header,
            layout,
            source: Source::Single { mmap, planes },
        })
    }

    fn open_template(path: PathBuf) -> Result<Self, CoreError> {
        let template = FileTemplate::parse(&path)?;
        let first_path = template.first_file();
        let first = map_file(&first_path)?;
        let header = FdataHeader::parse(&first)?;
        let layout = DataLayout::from_header(&header)?;
        if layout.dims < 3 {
            return Err(CoreError::Unsupported(format!(
                "{} is {}D; file templates are for 3D/4D data",
                first_path.display(),
                layout.dims
            )));
        }
        if template.fields > 2 || (template.fields == 2 && layout.dims != 4) {
            return Err(CoreError::Unsupported(format!(
                "a {}D template takes one %d field (or two for 4D), got {}",
                layout.dims, template.fields
            )));
        }
        check_plane_file(&header, &layout, &first, 0)?;
        let multi = MultiFile {
            template,
            z_stored: layout.axes[2].stored(),
            cache: Mutex::new(vec![(0, Arc::new(first))]),
        };
        Ok(Self {
            path,
            header,
            layout,
            source: Source::Multi(multi),
        })
    }

    /// The path given to [`Self::open`] (a template for a multi-file set).
    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn header(&self) -> &FdataHeader {
        &self.header
    }

    /// Shape and quadrature of the dataset.
    pub fn layout(&self) -> &DataLayout {
        &self.layout
    }

    /// True when the dataset was opened through a file template.
    pub fn is_multi_file(&self) -> bool {
        matches!(self.source, Source::Multi(_))
    }

    /// True when a single file was opened that holds fewer planes than its
    /// 3D/4D header describes: one plane of a multi-file set.
    pub fn is_one_plane_of_set(&self) -> bool {
        matches!(self.source, Source::Single { planes, .. } if planes < self.layout.plane_count())
    }

    /// The multi-file set a single plane file belongs to: its last run of
    /// digits before the extension becomes a `%0Nd` field (`ft/test005.ft3` → `ft/test%03d.ft3`),
    /// kept only if that template's first file exists. Opening the template
    /// still checks the set. `None` for a path with no digits, a template
    /// already, or no first file beside it.
    pub fn series_template(path: &Path) -> Option<PathBuf> {
        let name = path.file_name()?.to_str()?;
        if name.contains('%') {
            return None;
        }
        // The last digits before the extension (`.ft3` has its own).
        let stem = name.rfind('.').map_or(name, |dot| &name[..dot]);
        let end = stem.rfind(|c: char| c.is_ascii_digit())? + 1;
        let start = name[..end]
            .rfind(|c: char| !c.is_ascii_digit())
            .map_or(0, |i| i + 1);
        let width = end - start;
        let mask = format!("{}%0{width}d{}", &name[..start], &name[end..]);
        let template = path.with_file_name(mask);
        let first = FileTemplate::parse(&template).ok()?.first_file();
        first.is_file().then_some(template)
    }

    /// Path of the file holding stored plane `index` (Z inner, A outer).
    pub fn plane_file(&self, index: usize) -> PathBuf {
        match &self.source {
            Source::Single { .. } => self.path.clone(),
            Source::Multi(m) => m.template.file_for(index, m.z_stored),
        }
    }

    /// Calibration of a physical axis. Its size is the layout's point count,
    /// which differs from the header's own reading only for a file that fits
    /// [`crate::fdata::SizeReading::StoredRows`] alone.
    pub fn axis(&self, axis: PhysicalAxis) -> Result<AxisCalibration, CoreError> {
        let mut cal = self.header.axis(axis)?;
        cal.size = self.layout.points(axis.index());
        Ok(cal)
    }

    /// Calibration of physical X.
    pub fn x_axis(&self) -> Result<AxisCalibration, CoreError> {
        self.axis(PhysicalAxis::X)
    }

    /// Calibration of physical Y.
    pub fn y_axis(&self) -> Result<AxisCalibration, CoreError> {
        self.axis(PhysicalAxis::Y)
    }

    /// Reads the plane of a real 2D file. Kept from Phase 0 for its callers:
    /// complex data and 1D/3D/4D files return `Unsupported`. Use
    /// [`crate::reader::SpectrumReader::read_plane_le`] for everything else.
    pub fn read_plane_2d(&self) -> Result<Plane2D, CoreError> {
        let h = &self.header;
        if h.dim_count() != 2 {
            return Err(CoreError::Unsupported(format!(
                "plane reading supports 2D files, this one has {} dimensions",
                h.dim_count()
            )));
        }
        if self.layout.axes[0].complex || self.layout.axes[1].complex {
            return Err(CoreError::Unsupported(
                "complex 2D data is not supported here; use read_plane_le".to_owned(),
            ));
        }
        read_plane(self, &PlaneRequest::new(0, 1))
    }
}

impl PlaneSource for Spectrum {
    fn plane_header(&self) -> &FdataHeader {
        &self.header
    }

    fn layout(&self) -> &DataLayout {
        &self.layout
    }

    fn stored_planes(&self) -> usize {
        match &self.source {
            Source::Single { planes, .. } => (*planes).min(self.layout.plane_count()),
            Source::Multi(_) => self.layout.plane_count(),
        }
    }

    fn visit_plane(&self, index: usize, f: &mut dyn FnMut(&[u8])) -> Result<(), CoreError> {
        if index >= self.layout.plane_count() {
            return Err(CoreError::OutOfBounds(format!(
                "plane {index} does not exist"
            )));
        }
        let pb = self.layout.plane_bytes();
        match &self.source {
            Source::Single { mmap, planes } => {
                if index >= *planes {
                    return Err(CoreError::OutOfBounds(format!(
                        "{} holds one plane of a multi-file set; open its %03d template \
                         to read plane {index}",
                        self.path.display()
                    )));
                }
                let at = FDATA_BYTES + index * pb;
                f(&mmap[at..at + pb]);
            }
            Source::Multi(m) => {
                let map = m.plane(index, &self.header, &self.layout)?;
                f(&map[FDATA_BYTES..FDATA_BYTES + pb]);
            }
        }
        Ok(())
    }
}

/// The files of a multi-file set, mapped on demand with a small LRU cache.
struct MultiFile {
    template: FileTemplate,
    z_stored: usize,
    /// Most recently used first.
    cache: Mutex<Vec<(usize, Arc<Mmap>)>>,
}

impl MultiFile {
    fn plane(
        &self,
        index: usize,
        header: &FdataHeader,
        layout: &DataLayout,
    ) -> Result<Arc<Mmap>, CoreError> {
        {
            let mut cache = lock(&self.cache);
            if let Some(pos) = cache.iter().position(|(i, _)| *i == index) {
                let entry = cache.remove(pos);
                let map = Arc::clone(&entry.1);
                cache.insert(0, entry);
                return Ok(map);
            }
        }
        let path = self.template.file_for(index, self.z_stored);
        let map = map_file(&path).map_err(|e| match e {
            CoreError::Io(io) => CoreError::Io(std::io::Error::new(
                io.kind(),
                format!("{}: {io}", path.display()),
            )),
            other => other,
        })?;
        check_plane_file(header, layout, &map, index)?;
        let map = Arc::new(map);
        let mut cache = lock(&self.cache);
        cache.insert(0, (index, Arc::clone(&map)));
        cache.truncate(PLANE_CACHE_CAPACITY);
        Ok(map)
    }
}

fn map_file(path: &Path) -> Result<Mmap, CoreError> {
    let file = File::open(path)?;
    // SAFETY: as in `Spectrum::open`.
    Ok(unsafe { Mmap::map(&file)? })
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn is_template(path: &Path) -> bool {
    path.file_name()
        .is_some_and(|n| n.to_string_lossy().contains('%'))
}

/// A printf-style file mask with integer fields, e.g. `ft/test%03d.ft3`.
/// Plane numbers are 1-based. With two fields (4D), the first is the A
/// (cube) number and the second the Z (plane) number, as `pipe2xyz` writes
/// them; with one field the planes are numbered consecutively.
#[derive(Debug, Clone, PartialEq, Eq)]
struct FileTemplate {
    dir: PathBuf,
    pieces: Vec<Piece>,
    fields: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Piece {
    Text(String),
    Int { width: usize, zero: bool },
}

impl FileTemplate {
    fn parse(path: &Path) -> Result<Self, CoreError> {
        let bad =
            |why: &str| CoreError::Unsupported(format!("file template {}: {why}", path.display()));
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or_else(|| bad("the file name is not UTF-8"))?;
        let dir = path.parent().map(Path::to_path_buf).unwrap_or_default();
        let mut pieces = Vec::new();
        let mut text = String::new();
        let mut chars = name.chars().peekable();
        while let Some(c) = chars.next() {
            if c != '%' {
                text.push(c);
                continue;
            }
            if chars.peek() == Some(&'%') {
                chars.next();
                text.push('%');
                continue;
            }
            let zero = chars.peek() == Some(&'0');
            let mut digits = String::new();
            while let Some(d) = chars.peek().filter(|d| d.is_ascii_digit()) {
                digits.push(*d);
                chars.next();
            }
            if chars.next() != Some('d') {
                return Err(bad("only %d fields (e.g. %03d) are supported"));
            }
            let width = if digits.is_empty() {
                0
            } else {
                digits.parse().map_err(|_| bad("bad field width"))?
            };
            pieces.push(Piece::Text(std::mem::take(&mut text)));
            pieces.push(Piece::Int { width, zero });
        }
        pieces.push(Piece::Text(text));
        let fields = pieces
            .iter()
            .filter(|p| matches!(p, Piece::Int { .. }))
            .count();
        if fields == 0 {
            return Err(bad("no %d field"));
        }
        Ok(Self {
            dir,
            pieces,
            fields,
        })
    }

    fn format(&self, numbers: &[usize]) -> PathBuf {
        let mut name = String::new();
        let mut n = numbers.iter();
        for p in &self.pieces {
            match p {
                Piece::Text(t) => name.push_str(t),
                Piece::Int { width, zero } => {
                    let v = n.next().copied().unwrap_or(0);
                    if *zero {
                        name.push_str(&format!("{v:0width$}"));
                    } else {
                        name.push_str(&format!("{v:width$}"));
                    }
                }
            }
        }
        self.dir.join(name)
    }

    fn first_file(&self) -> PathBuf {
        self.format(&[1, 1])
    }

    fn file_for(&self, index: usize, z_stored: usize) -> PathBuf {
        if self.fields == 2 {
            self.format(&[index / z_stored + 1, index % z_stored + 1])
        } else {
            self.format(&[index + 1])
        }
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
    /// For a template, the version is that of its first file.
    fn of(path: &Path) -> Result<Self, CoreError> {
        let probe = if is_template(path) {
            FileTemplate::parse(path)?.first_file()
        } else {
            path.to_path_buf()
        };
        let meta = std::fs::metadata(probe)?;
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

    /// Opens `path` (canonicalized; for a file template, its directory is),
    /// or returns the existing handle if this version is already open.
    pub fn open(&self, path: &Path) -> Result<(String, Arc<Spectrum>), CoreError> {
        let path = canonical(path)?;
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
        lock(&self.inner)
    }
}

fn canonical(path: &Path) -> Result<PathBuf, CoreError> {
    if !is_template(path) {
        return Ok(path.canonicalize()?);
    }
    let name = path.file_name().expect("templates have a file name");
    let dir = match path.parent() {
        Some(d) if !d.as_os_str().is_empty() => d.canonicalize()?,
        _ => std::env::current_dir()?,
    };
    Ok(dir.join(name))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn templates_format_3d_and_4d_names() {
        let t = FileTemplate::parse(Path::new("ft/test%03d.ft3")).unwrap();
        assert_eq!(t.fields, 1);
        assert_eq!(t.file_for(0, 8), Path::new("ft/test001.ft3"));
        assert_eq!(t.file_for(11, 8), Path::new("ft/test012.ft3"));
        let t = FileTemplate::parse(Path::new("t%02d%03d.ft4")).unwrap();
        assert_eq!(t.file_for(0, 6), Path::new("t01001.ft4"));
        assert_eq!(t.file_for(16, 6), Path::new("t03005.ft4"));
        let t = FileTemplate::parse(Path::new("p%d_100%%.ft3")).unwrap();
        assert_eq!(t.file_for(9, 1), Path::new("p10_100%.ft3"));
        assert!(FileTemplate::parse(Path::new("t%s.ft3")).is_err());
        assert!(FileTemplate::parse(Path::new("plain.ft3")).is_err());
    }

    #[test]
    fn a_single_plane_names_its_series() {
        let cube = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/golden/cube3d");
        let plane = cube.join("test005.ft3");
        let one = Spectrum::open(&plane).unwrap();
        assert!(one.is_one_plane_of_set());
        assert_eq!(
            Spectrum::series_template(&plane),
            Some(cube.join("test%03d.ft3"))
        );
        let set = Spectrum::open(cube.join("test%03d.ft3")).unwrap();
        assert!(!set.is_one_plane_of_set());
        // No series: no digits, a template already, or no first file.
        assert_eq!(Spectrum::series_template(&cube.join("test.ft3")), None);
        assert_eq!(Spectrum::series_template(&cube.join("test%03d.ft3")), None);
        assert_eq!(Spectrum::series_template(&cube.join("other005.ft3")), None);
        let golden = cube.join("../2d_real.ft2");
        assert!(!Spectrum::open(&golden).unwrap().is_one_plane_of_set());
    }
}
