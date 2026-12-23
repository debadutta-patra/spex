//! NMRPipe file access (`native-io` only).
//!
//! Files are opened read-only and kept open. spex never writes into an open
//! file: NMRPipe output is staged and renamed into place (AGENTS.md
//! invariant 4), so a handle keeps seeing the old inode until the registry
//! swaps in a new one.
//!
//! Other programs do write into them: `nmrPipe -ov -out x.ft2`, run in a
//! terminal, empties `x.ft2` and refills it. Data is therefore read with
//! positioned reads, never through a memory map, where touching bytes that
//! are gone kills the whole process (`SIGBUS`). Here it is an I/O error.

use std::collections::HashMap;
use std::fs::File;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::UNIX_EPOCH;

use crate::CoreError;
use crate::axis::AxisCalibration;
use crate::fdata::{FDATA_BYTES, FdataHeader, PhysicalAxis};
use crate::reader::{
    DataLayout, PlaneBytes, PlaneRequest, PlaneSource, PlaneVisitor, check_plane_file, read_plane,
};

/// One 2D plane of real values, row-major (Y-outer, X-inner), native `f32`.
pub type Plane2D = crate::reader::PlaneBuffer;

/// Plane files kept open per multi-file spectrum. Each is a file
/// descriptor, and a process often may have only 1024.
const PLANE_CACHE_CAPACITY: usize = 16;

/// An open NMRPipe dataset: one file (1D, 2D, or a 3D/4D stream), or a multi-file 3D/4D set opened through its `%03d` /
/// `%02d%03d` template. Implements [`crate::reader::SpectrumReader`].
pub struct Spectrum {
    path: PathBuf,
    header: FdataHeader,
    layout: DataLayout,
    source: Source,
}

enum Source {
    /// One file holding `planes` stored planes.
    Single { file: DataFile, planes: usize },
    /// One file per stored plane, opened on demand.
    Multi(MultiFile),
}

/// An open NMRPipe file.
struct DataFile {
    path: PathBuf,
    file: File,
    /// Its size when it was opened.
    len: usize,
}

impl DataFile {
    /// Opens `path` and reads its header bytes (fewer if the file is shorter).
    fn open(path: &Path) -> Result<(Self, Vec<u8>), CoreError> {
        let file = File::open(path)?;
        let len = usize::try_from(file.metadata()?.len())
            .map_err(|_| CoreError::Unsupported(format!("{} is too large", path.display())))?;
        let opened = Self {
            path: path.to_path_buf(),
            file,
            len,
        };
        let mut head = vec![0; len.min(FDATA_BYTES)];
        opened.read_at(0, &mut head)?;
        Ok((opened, head))
    }

    fn read_at(&self, at: usize, buf: &mut [u8]) -> Result<(), CoreError> {
        read_exact_at(&self.file, buf, at as u64).map_err(|e| {
            CoreError::Io(match e.kind() {
                io::ErrorKind::UnexpectedEof => io::Error::new(
                    io::ErrorKind::UnexpectedEof,
                    format!(
                        "{} is shorter than when it was opened: another program is rewriting it",
                        self.path.display()
                    ),
                ),
                kind => io::Error::new(kind, format!("{}: {e}", self.path.display())),
            })
        })
    }
}

/// Fills `buf` from `offset` without touching the bytes around it; an
/// `UnexpectedEof` error when the file ends before.
#[cfg(unix)]
fn read_exact_at(file: &File, buf: &mut [u8], offset: u64) -> io::Result<()> {
    std::os::unix::fs::FileExt::read_exact_at(file, buf, offset)
}

/// As on Unix. `seek_read` may return fewer bytes than asked, and moves the
/// file's cursor, which nothing here uses.
#[cfg(windows)]
fn read_exact_at(file: &File, mut buf: &mut [u8], mut offset: u64) -> io::Result<()> {
    use std::os::windows::fs::FileExt;
    while !buf.is_empty() {
        match file.seek_read(buf, offset) {
            Ok(0) => return Err(io::ErrorKind::UnexpectedEof.into()),
            Ok(n) => {
                buf = &mut buf[n..];
                offset += n as u64;
            }
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

/// One stored plane of an open file.
struct FilePlane<'a> {
    file: &'a DataFile,
    /// Where the plane starts in the file.
    base: usize,
}

impl PlaneBytes for FilePlane<'_> {
    fn read_at(&self, at: usize, buf: &mut [u8]) -> Result<(), CoreError> {
        self.file.read_at(self.base + at, buf)
    }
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
    /// opened as one file. The header (and, for a set, the first file) is
    /// parsed and the data size checked against it.
    ///
    /// A single file of a 3D/4D set (e.g. `test001.ft3`) opens as that one
    /// plane: reading other Z/A planes fails; open the template instead.
    pub fn open(path: impl AsRef<Path>) -> Result<Self, CoreError> {
        let path = path.as_ref().to_path_buf();
        if is_template(&path) {
            return Self::open_template(path);
        }
        let (file, head) = DataFile::open(&path)?;
        let header = FdataHeader::parse(&head)?;
        let (layout, planes) = DataLayout::fit_single_file(&header, file.len, true)?;
        Ok(Self {
            path,
            header,
            layout,
            source: Source::Single { file, planes },
        })
    }

    fn open_template(path: PathBuf) -> Result<Self, CoreError> {
        let template = FileTemplate::parse(&path)?;
        let first_path = template.first_file();
        let (first, head) = DataFile::open(&first_path)?;
        let header = FdataHeader::parse(&head)?;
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
        check_plane_file(&header, &layout, &head, first.len, 0)?;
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

    /// The same dataset with every stored row and plane of a FID as a point of
    /// its own, as nmrDraw counts them: a complex Y, Z or A axis in the time
    /// domain reads as a real one of twice the points, whose rows are real and
    /// imaginary in turn. `keep` is an axis to leave complex, for a vector
    /// along it. Transformed axes stay complex: their imaginary part is what
    /// phasing needs.
    pub fn into_rows(mut self, keep: Option<usize>) -> Result<Self, CoreError> {
        for axis in PhysicalAxis::ALL.into_iter().take(self.layout.dims) {
            if Some(axis.index()) != keep && !self.header.axis(axis)?.frequency_domain {
                self.layout.unpair(axis.index());
            }
        }
        Ok(self)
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

    /// Calibration of a physical axis. Its size and quadrature are the
    /// layout's, which differ from the header's own reading for a file that
    /// fits [`crate::fdata::SizeReading::StoredRows`] alone and after
    /// [`Self::into_rows`].
    pub fn axis(&self, axis: PhysicalAxis) -> Result<AxisCalibration, CoreError> {
        let mut cal = self.header.axis(axis)?;
        cal.size = self.layout.points(axis.index());
        cal.complex = self.layout.axes[axis.index()].complex;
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

    fn visit_plane(&self, index: usize, f: &mut PlaneVisitor<'_>) -> Result<(), CoreError> {
        if index >= self.layout.plane_count() {
            return Err(CoreError::OutOfBounds(format!(
                "plane {index} does not exist"
            )));
        }
        match &self.source {
            Source::Single { file, planes } => {
                if index >= *planes {
                    return Err(CoreError::OutOfBounds(format!(
                        "{} holds one plane of a multi-file set; open its %03d template \
                         to read plane {index}",
                        self.path.display()
                    )));
                }
                let base = FDATA_BYTES + index * self.layout.plane_bytes();
                f(&FilePlane { file, base })
            }
            Source::Multi(m) => {
                let file = m.plane(index, &self.header, &self.layout)?;
                f(&FilePlane {
                    file: &file,
                    base: FDATA_BYTES,
                })
            }
        }
    }
}

/// The files of a multi-file set, opened on demand with a small LRU cache.
struct MultiFile {
    template: FileTemplate,
    z_stored: usize,
    /// Most recently used first.
    cache: Mutex<Vec<(usize, Arc<DataFile>)>>,
}

impl MultiFile {
    fn plane(
        &self,
        index: usize,
        header: &FdataHeader,
        layout: &DataLayout,
    ) -> Result<Arc<DataFile>, CoreError> {
        {
            let mut cache = lock(&self.cache);
            if let Some(pos) = cache.iter().position(|(i, _)| *i == index) {
                let entry = cache.remove(pos);
                let file = Arc::clone(&entry.1);
                cache.insert(0, entry);
                return Ok(file);
            }
        }
        let path = self.template.file_for(index, self.z_stored);
        let (file, head) = DataFile::open(&path).map_err(|e| match e {
            CoreError::Io(io) => CoreError::Io(std::io::Error::new(
                io.kind(),
                format!("{}: {io}", path.display()),
            )),
            other => other,
        })?;
        check_plane_file(header, layout, &head, file.len, index)?;
        let file = Arc::new(file);
        let mut cache = lock(&self.cache);
        cache.insert(0, (index, Arc::clone(&file)));
        cache.truncate(PLANE_CACHE_CAPACITY);
        Ok(file)
    }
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
pub struct FileTemplate {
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
    pub fn parse(path: &Path) -> Result<Self, CoreError> {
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

    /// Whether `name` is the file name of some plane of this series.
    pub fn matches(&self, name: &str) -> bool {
        fn rest(pieces: &[Piece], s: &str) -> bool {
            match pieces.split_first() {
                None => s.is_empty(),
                Some((Piece::Text(t), more)) => s.strip_prefix(t).is_some_and(|s| rest(more, s)),
                Some((Piece::Int { width, zero }, more)) => {
                    let pad = if *zero {
                        0
                    } else {
                        s.len() - s.trim_start_matches(' ').len()
                    };
                    let digits = s[pad..].bytes().take_while(u8::is_ascii_digit).count();
                    // Printed numbers are at least `width` wide, and longer
                    // ones have no padding.
                    (1..=digits).any(|n| {
                        let long = pad + n;
                        let padded = pad > 0 || (n > 1 && s.starts_with('0'));
                        let printed = long == *width || (long > *width && !padded);
                        printed && rest(more, &s[long..])
                    })
                }
            }
        }
        rest(&self.pieces, name)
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

    #[test]
    fn a_template_knows_the_names_of_its_own_planes() {
        let t = |mask: &str| FileTemplate::parse(Path::new(mask)).unwrap();
        let one = t("ft/test%03d.ft3");
        for yes in ["test001.ft3", "test128.ft3", "test1000.ft3"] {
            assert!(one.matches(yes), "{yes}");
        }
        for no in [
            "test1.ft3",
            "test0001.ft3",
            "test001.ft2",
            "xtest001.ft3",
            "test001.ft3.bak",
            "test.ft3",
            "scaled001.ft3",
            "notes.txt",
            "",
        ] {
            assert!(!one.matches(no), "{no}");
        }
        let cube = t("test%02d%03d.ft4");
        assert!(cube.matches("test01001.ft4") && cube.matches("test100001.ft4"));
        assert!(!cube.matches("test001.ft4"));
        assert!(t("p%d.ft3").matches("p12.ft3") && !t("p%d.ft3").matches("p012.ft3"));
        assert!(t("p%3d.ft3").matches("p  7.ft3") && !t("p%3d.ft3").matches("p7.ft3"));
        // Every name the template itself prints is one of its planes.
        for i in [0, 8, 98, 998, 9998] {
            let name = one.file_for(i, 1);
            assert!(one.matches(name.file_name().unwrap().to_str().unwrap()));
        }
    }

    /// `nmrPipe -ov -out x.ft2` in a terminal: the file is emptied and
    /// refilled while spex has it open.
    #[test]
    fn a_file_rewritten_in_place_gives_an_error_not_a_crash() {
        use crate::reader::SpectrumReader;

        let golden = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/golden");
        let dir = std::env::temp_dir().join(format!("spex-inplace-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();

        let path = dir.join("a.ft2");
        let bytes = std::fs::read(golden.join("2d_real.ft2")).unwrap();
        std::fs::write(&path, &bytes).unwrap();
        let s = Spectrum::open(&path).unwrap();
        let before = s.read_plane_le(&PlaneRequest::new(0, 1)).unwrap();
        for len in [0, FDATA_BYTES, bytes.len() / 2] {
            // `fs::write` truncates the same inode, as creat(2) does.
            std::fs::write(&path, &bytes[..len]).unwrap();
            for r in [
                s.read_plane_le(&PlaneRequest::new(0, 1)).map(|_| ()),
                s.read_slice_1d(1, [0; 4], false).map(|_| ()),
            ] {
                match r {
                    Err(CoreError::Io(e)) => {
                        assert_eq!(e.kind(), io::ErrorKind::UnexpectedEof);
                        assert!(e.to_string().contains("a.ft2"), "{e}");
                    }
                    other => panic!("{len} bytes: {other:?}"),
                }
            }
        }
        std::fs::write(&path, &bytes).unwrap();
        let after = s.read_plane_le(&PlaneRequest::new(0, 1)).unwrap();
        assert_eq!(before.data, after.data);

        for i in 1..=8 {
            let name = format!("test{i:03}.ft3");
            std::fs::copy(golden.join("cube3d").join(&name), dir.join(&name)).unwrap();
        }
        let set = Spectrum::open(dir.join("test%03d.ft3")).unwrap();
        std::fs::write(dir.join("test001.ft3"), b"").unwrap();
        assert!(matches!(
            set.read_plane_le(&PlaneRequest::new(0, 2)),
            Err(CoreError::Io(_))
        ));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
