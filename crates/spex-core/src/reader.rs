//! Storage-independent 1D–4D data access (`SYSTEM_ARCHITECTURE.md` §2.1).
//!
//! The extraction logic here is pure, so it also compiles for
//! `wasm32-unknown-unknown`. A [`PlaneSource`] hands out the raw bytes of
//! one stored XY plane at a time; [`SpectrumReader`] is implemented for every
//! source. [`MemorySpectrum`] holds files in memory; the `native-io` module
//! `storage` maps them from disk.
//!
//! # Storage layout (`NMRPIPE_FORMAT_SPEC.md` §4)
//!
//! - A stored X vector is `FDSIZE` floats, or `2 * FDSIZE` when X is
//!   complex: all real parts, then all imaginary parts (separated).
//! - A stored plane is `FDSPECNUM` X vectors, or `2 * FDSPECNUM` when X is
//!   real and Y complex (NMRPipe then counts complex Y points). A complex Y
//!   axis interleaves them: even vectors are real, odd vectors imaginary.
//! - Planes are ordered Z inner, A outer. A complex Z or A axis interleaves
//!   real and imaginary planes the same way.
//!
//! # Coordinates
//!
//! Axis numbers are physical storage axes: 0 = X, 1 = Y, 2 = Z, 3 = A.
//! Point indices count complex points on a complex axis, so they run over
//! `0..points` whatever the quadrature. Ranges are half-open `[start, end)`.
//! Only the plane's X axis (or the slice's axis) is ever read with its
//! imaginary part; every other complex axis contributes its real part.

use serde::{Deserialize, Serialize};

use crate::CoreError;
use crate::fdata::{ByteOrder, FDATA_BYTES, FdataHeader, PhysicalAxis, SizeReading, dim_indices};

/// Size and quadrature of one physical axis.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct AxisLayout {
    /// Points along the axis (complex points when `complex`).
    pub points: usize,
    /// True when the axis stores real and imaginary parts.
    pub complex: bool,
}

impl AxisLayout {
    /// Stored floats (X) or vectors/planes (Y, Z, A) along the axis.
    pub fn stored(&self) -> usize {
        if self.complex {
            self.points * 2
        } else {
            self.points
        }
    }
}

/// Shape and quadrature of a dataset. Axes past `dims` have one real point.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DataLayout {
    pub dims: usize,
    pub axes: [AxisLayout; 4],
}

impl DataLayout {
    /// Derives the layout from a header (sizes and `NDQUADFLAG`s) by
    /// NMRPipe's sizing rule (`NMRPIPE_FORMAT_SPEC.md` §4).
    pub fn from_header(h: &FdataHeader) -> Result<Self, CoreError> {
        Self::from_header_as(h, SizeReading::Nmrpipe)
    }

    /// The layout of a single file holding `file_bytes` bytes (header
    /// included). The header is read by NMRPipe's rule; if the data does not
    /// fit that, the [`SizeReading::StoredRows`] reading is tried. With
    /// `one_plane_of_set`, a 3D/4D file holding a single stored plane also
    /// fits. Returns the layout and the number of stored planes in the file,
    /// or an error naming every candidate layout.
    pub fn fit_single_file(
        h: &FdataHeader,
        file_bytes: usize,
        one_plane_of_set: bool,
    ) -> Result<(Self, usize), CoreError> {
        let data = file_bytes.saturating_sub(FDATA_BYTES);
        let mut tried: Vec<String> = Vec::new();
        for reading in [SizeReading::Nmrpipe, SizeReading::StoredRows] {
            if reading == SizeReading::StoredRows && !h.specnum_counts_y_points() {
                break; // both readings agree
            }
            let name = match reading {
                SizeReading::Nmrpipe => "NMRPipe's sizing",
                SizeReading::StoredRows => "FDSPECNUM as stored rows",
            };
            let layout = match Self::from_header_as(h, reading) {
                Ok(l) => l,
                Err(e) => {
                    tried.push(format!("{name}: {e}"));
                    continue;
                }
            };
            let pb = layout.plane_bytes();
            let planes = data / pb;
            let full = planes == layout.plane_count();
            let one = one_plane_of_set && planes == 1 && layout.dims >= 3;
            if file_bytes >= FDATA_BYTES && data.is_multiple_of(pb) && (full || one) {
                return Ok((layout, planes));
            }
            tried.push(format!(
                "{name}: {} = {} bytes",
                layout.describe(),
                layout.single_file_bytes()
            ));
        }
        Err(CoreError::InvalidHeader(format!(
            "the file has {file_bytes} bytes, which fits no layout the header allows ({})",
            tried.join("; ")
        )))
    }

    /// A short description, e.g. `X 64 real x Y 16 complex (32 stored)`.
    pub fn describe(&self) -> String {
        let names = ["X", "Y", "Z", "A"];
        let mut parts = Vec::new();
        for (k, a) in self.axes.iter().take(self.dims).enumerate() {
            let quad = if a.complex { "complex" } else { "real" };
            let stored = if a.complex && k > 0 {
                format!(" ({} stored)", a.stored())
            } else {
                String::new()
            };
            parts.push(format!("{} {} {quad}{stored}", names[k], a.points));
        }
        parts.join(" x ")
    }

    /// Derives the layout from a header, reading its Y size as `reading`.
    pub fn from_header_as(h: &FdataHeader, reading: SizeReading) -> Result<Self, CoreError> {
        let dims = h.dim_count();
        let mut axes = [AxisLayout {
            points: 1,
            complex: false,
        }; 4];
        for axis in PhysicalAxis::ALL.into_iter().take(dims) {
            let code = h.dim_code(axis)?;
            let quad = dim_indices(code)
                .expect("dim_code validated the code")
                .quad_flag;
            let complex = h.get(quad) == 0.0;
            let stored = h.stored_size_as(axis, reading);
            if stored == 0 {
                return Err(CoreError::InvalidHeader(format!(
                    "physical {axis:?} axis has zero points"
                )));
            }
            let points = if complex && axis != PhysicalAxis::X {
                if !stored.is_multiple_of(2) {
                    return Err(CoreError::InvalidHeader(format!(
                        "complex {axis:?} axis has an odd stored vector count {stored} \
                         (a real vector without its imaginary partner)"
                    )));
                }
                stored / 2
            } else {
                stored
            };
            axes[axis.index()] = AxisLayout { points, complex };
        }
        let layout = Self { dims, axes };
        // Reject sizes whose byte count overflows before anyone indexes.
        layout
            .plane_bytes()
            .checked_mul(layout.plane_count())
            .and_then(|n| n.checked_add(FDATA_BYTES))
            .ok_or_else(|| CoreError::InvalidHeader("data size overflows".to_owned()))?;
        Ok(layout)
    }

    /// The layout with physical axis `axis` (Y, Z or A) counted in stored rows
    /// or planes: a complex axis of `n` points becomes `2n` real ones, real and
    /// imaginary in turn. X, whose parts are stored apart, stays as it is.
    pub(crate) fn unpair(&mut self, axis: usize) {
        if axis > 0 {
            self.axes[axis] = AxisLayout {
                points: self.axes[axis].stored(),
                complex: false,
            };
        }
    }

    /// Points along physical axis `axis` (0 = X .. 3 = A).
    pub fn points(&self, axis: usize) -> usize {
        self.axes[axis].points
    }

    /// Floats per stored X vector.
    pub fn x_stride(&self) -> usize {
        self.axes[0].stored()
    }

    /// Floats per stored XY plane.
    pub fn plane_floats(&self) -> usize {
        self.x_stride().saturating_mul(self.axes[1].stored())
    }

    /// Bytes per stored XY plane.
    pub fn plane_bytes(&self) -> usize {
        self.plane_floats().saturating_mul(4)
    }

    /// Stored XY planes in the dataset (Z planes times A cubes).
    pub fn plane_count(&self) -> usize {
        self.axes[2].stored().saturating_mul(self.axes[3].stored())
    }

    /// Size of a single file holding the header and every plane.
    pub fn single_file_bytes(&self) -> usize {
        FDATA_BYTES + self.plane_bytes() * self.plane_count()
    }

    /// Stored plane index of stored Z plane `z` in stored A cube `a`.
    pub fn plane_index(&self, z: usize, a: usize) -> usize {
        a * self.axes[2].stored() + z
    }

    /// Stored position of point `pt` on `axis`, real or imaginary part.
    fn stored_index(&self, axis: usize, pt: usize, imag: bool) -> usize {
        let a = self.axes[axis];
        match (a.complex, axis) {
            (false, _) => pt,
            (true, 0) => pt + usize::from(imag) * a.points,
            (true, _) => 2 * pt + usize::from(imag),
        }
    }
}

/// The bytes of one stored XY plane, in the header's byte order.
pub trait PlaneBytes {
    /// Fills `buf` with the plane's bytes from `at` on. Fails, rather than
    /// returning part of them, if they are no longer all there.
    fn read_at(&self, at: usize, buf: &mut [u8]) -> Result<(), CoreError>;
}

impl PlaneBytes for &[u8] {
    fn read_at(&self, at: usize, buf: &mut [u8]) -> Result<(), CoreError> {
        let from = at
            .checked_add(buf.len())
            .and_then(|end| self.get(at..end))
            .ok_or_else(|| {
                CoreError::OutOfBounds(format!("byte {at} of a {}-byte plane", self.len()))
            })?;
        buf.copy_from_slice(from);
        Ok(())
    }
}

/// What [`PlaneSource::visit_plane`] calls with a plane.
pub type PlaneVisitor<'a> = dyn FnMut(&dyn PlaneBytes) -> Result<(), CoreError> + 'a;

/// Something that can hand out the raw bytes of stored XY planes.
pub trait PlaneSource {
    /// The dataset's header (for a multi-file set, the first file's).
    fn plane_header(&self) -> &FdataHeader;
    /// The dataset's layout.
    fn layout(&self) -> &DataLayout;
    /// Calls `f` with stored plane `index` (Z inner, A outer), which is
    /// `layout().plane_bytes()` long.
    fn visit_plane(&self, index: usize, f: &mut PlaneVisitor<'_>) -> Result<(), CoreError>;
    /// How many planes can be read, from index 0. Fewer than
    /// `layout().plane_count()` when one plane file of a set was opened alone.
    fn stored_planes(&self) -> usize {
        self.layout().plane_count()
    }
}

/// Which part of complex data a plane returns.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum QuadComponent {
    /// The real part on every axis.
    #[default]
    Real,
    /// The imaginary part along the plane's X axis (real on the others).
    Imag,
    /// `sqrt(re^2 + im^2)` along the plane's X axis.
    Magnitude,
}

/// A cropped region of a plane, in points: `x` and `y` are half-open ranges
/// along the plane's X and Y axes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Region2D {
    pub x: [usize; 2],
    pub y: [usize; 2],
}

/// A request for one 2D plane of a 1D–4D dataset.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PlaneRequest {
    /// Physical axis shown horizontally (0 = X .. 3 = A).
    pub x_axis: usize,
    /// Physical axis shown vertically.
    pub y_axis: usize,
    /// Point index on every other axis; entries of `x_axis`/`y_axis` and of
    /// axes past the dimension count are ignored.
    pub fixed_indices: [usize; 4],
    #[serde(default)]
    pub component: QuadComponent,
    #[serde(default)]
    pub region: Option<Region2D>,
}

impl PlaneRequest {
    /// The whole real plane spanned by two axes, other axes at point 0.
    pub fn new(x_axis: usize, y_axis: usize) -> Self {
        Self {
            x_axis,
            y_axis,
            fixed_indices: [0; 4],
            component: QuadComponent::Real,
            region: None,
        }
    }
}

/// A request for one cropped real strip, for batched strip plots.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StripRequest {
    pub id: String,
    pub x_axis: usize,
    pub y_axis: usize,
    pub fixed_indices: [usize; 4],
    /// Half-open point range along `x_axis`.
    pub x_range: [usize; 2],
    /// Half-open point range along `y_axis`.
    pub y_range: [usize; 2],
}

/// A plane of native `f32` values, row-major (Y outer, X inner). Row 0 is the
/// first point of the Y axis, i.e. its highest ppm.
#[derive(Debug, Clone, PartialEq)]
pub struct PlaneBuffer {
    pub width: usize,
    pub height: usize,
    pub data: Vec<f32>,
}

impl PlaneBuffer {
    /// Value at column `x`, row `y`.
    pub fn get(&self, x: usize, y: usize) -> f32 {
        self.data[y * self.width + x]
    }

    /// Little-endian wire bytes of `data` (AGENTS.md invariant 2).
    pub fn to_le_bytes(&self) -> Vec<u8> {
        crate::wire::encode_f32_le(&self.data)
    }
}

/// One 1D vector along an axis.
#[derive(Debug, Clone, PartialEq)]
pub struct Slice1D {
    /// Physical axis the vector runs along.
    pub axis: usize,
    pub real: Vec<f32>,
    /// Imaginary parts, when requested and the axis is complex.
    pub imag: Option<Vec<f32>>,
}

/// Where one strip sits in a [`PackedStripsBuffer`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StripInfo {
    pub id: String,
    pub width: usize,
    pub height: usize,
    /// Offset of the strip's first value in `data`, in floats.
    pub offset: usize,
}

/// Several strips packed back to back, each row-major.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct PackedStripsBuffer {
    pub strips: Vec<StripInfo>,
    pub data: Vec<f32>,
}

/// Reads planes, slices and strips from a 1D–4D dataset (§2.1 trait).
pub trait SpectrumReader: Send + Sync {
    fn header(&self) -> &FdataHeader;
    fn read_plane_le(&self, req: &PlaneRequest) -> Result<PlaneBuffer, CoreError>;
    fn read_slice_1d(
        &self,
        axis: usize,
        coords: [usize; 4],
        complex: bool,
    ) -> Result<Slice1D, CoreError>;
    fn read_strips_batch(&self, reqs: &[StripRequest]) -> Result<PackedStripsBuffer, CoreError>;
}

impl<T: PlaneSource + Send + Sync> SpectrumReader for T {
    fn header(&self) -> &FdataHeader {
        self.plane_header()
    }

    fn read_plane_le(&self, req: &PlaneRequest) -> Result<PlaneBuffer, CoreError> {
        read_plane(self, req)
    }

    fn read_slice_1d(
        &self,
        axis: usize,
        coords: [usize; 4],
        complex: bool,
    ) -> Result<Slice1D, CoreError> {
        read_slice(self, axis, coords, complex)
    }

    fn read_strips_batch(&self, reqs: &[StripRequest]) -> Result<PackedStripsBuffer, CoreError> {
        read_strips(self, reqs)
    }
}

/// Reads one plane; see [`PlaneRequest`].
pub fn read_plane<S: PlaneSource + ?Sized>(
    src: &S,
    req: &PlaneRequest,
) -> Result<PlaneBuffer, CoreError> {
    let lay = src.layout();
    check_axis(lay, req.x_axis)?;
    check_axis(lay, req.y_axis)?;
    if req.x_axis == req.y_axis {
        return Err(CoreError::OutOfBounds(format!(
            "plane axes must differ, both are {}",
            req.x_axis
        )));
    }
    let region = req.region.unwrap_or(Region2D {
        x: [0, lay.points(req.x_axis)],
        y: [0, lay.points(req.y_axis)],
    });
    let q = Some((req.y_axis, region.y));
    let read = |imag| gather(src, req.x_axis, region.x, q, req.fixed_indices, imag);
    let data = match req.component {
        QuadComponent::Real => read(false)?,
        QuadComponent::Imag => read(true)?,
        QuadComponent::Magnitude => {
            let im = read(true)?;
            let mut re = read(false)?;
            for (r, i) in re.iter_mut().zip(im) {
                *r = r.hypot(i);
            }
            re
        }
    };
    Ok(PlaneBuffer {
        width: region.x[1] - region.x[0],
        height: region.y[1] - region.y[0],
        data,
    })
}

/// Reads the whole vector along `axis` through `coords` (the entry for
/// `axis` itself is ignored). With `complex`, also returns the imaginary
/// part if the axis has one.
pub fn read_slice<S: PlaneSource + ?Sized>(
    src: &S,
    axis: usize,
    coords: [usize; 4],
    complex: bool,
) -> Result<Slice1D, CoreError> {
    let lay = src.layout();
    check_axis(lay, axis)?;
    let range = [0, lay.points(axis)];
    let real = gather(src, axis, range, None, coords, false)?;
    let imag = if complex && lay.axes[axis].complex {
        Some(gather(src, axis, range, None, coords, true)?)
    } else {
        None
    };
    Ok(Slice1D { axis, real, imag })
}

/// Reads several real strips into one packed buffer.
///
/// Groups reads by stored XY plane index so that every stored plane is visited
/// at most once across the entire strip batch, even for XZ/YZ/XA/YA/ZA strips
/// spanning many planes of a multi-file `%03d.ft3` cube (`P2-03`).
pub fn read_strips<S: PlaneSource + ?Sized>(
    src: &S,
    reqs: &[StripRequest],
) -> Result<PackedStripsBuffer, CoreError> {
    if reqs.is_empty() {
        return Ok(PackedStripsBuffer::default());
    }
    let lay = src.layout();
    let order = src.plane_header().byte_order();
    let (x_stride, z_stored) = (lay.x_stride(), lay.axes[2].stored());

    struct Plan {
        x_axis: usize,
        y_axis: usize,
        x_range: [usize; 2],
        y_range: [usize; 2],
        base: [usize; 4],
        width: usize,
        offset: usize,
    }

    let mut out = PackedStripsBuffer::default();
    let mut plans = Vec::with_capacity(reqs.len());
    type StripPlaneTask = (usize, Option<usize>, Option<usize>);
    let mut by_plane: std::collections::BTreeMap<usize, Vec<StripPlaneTask>> =
        std::collections::BTreeMap::new();

    for (idx, r) in reqs.iter().enumerate() {
        check_axis(lay, r.x_axis)?;
        check_axis(lay, r.y_axis)?;
        if r.x_axis == r.y_axis {
            return Err(CoreError::OutOfBounds(format!(
                "plane axes must differ, got axis {} twice",
                r.x_axis
            )));
        }
        check_range(lay, r.x_axis, r.x_range)?;
        check_range(lay, r.y_axis, r.y_range)?;

        let mut base = [0usize; 4];
        for k in 0..4 {
            if k == r.x_axis || k == r.y_axis {
                continue;
            }
            let pt = if k < lay.dims { r.fixed_indices[k] } else { 0 };
            if pt >= lay.points(k) {
                return Err(CoreError::OutOfBounds(format!(
                    "point {pt} is outside axis {k} (0..{})",
                    lay.points(k)
                )));
            }
            base[k] = lay.stored_index(k, pt, false);
        }

        let width = r.x_range[1] - r.x_range[0];
        let height = r.y_range[1] - r.y_range[0];
        let offset = out.data.len();
        out.strips.push(StripInfo {
            id: r.id.clone(),
            width,
            height,
            offset,
        });
        out.data.resize(offset + width * height, 0.0f32);

        let p_outer = r.x_axis >= 2;
        let q_outer = r.y_axis >= 2;
        let outer_u = if p_outer { r.x_range } else { [0, 1] };
        let outer_v = if q_outer { r.y_range } else { [0, 1] };
        for vo in outer_v[0]..outer_v[1] {
            for uo in outer_u[0]..outer_u[1] {
                let mut s = base;
                if p_outer {
                    s[r.x_axis] = lay.stored_index(r.x_axis, uo, false);
                }
                if q_outer {
                    s[r.y_axis] = lay.stored_index(r.y_axis, vo, false);
                }
                let plane = s[2] + s[3] * z_stored;
                by_plane.entry(plane).or_default().push((
                    idx,
                    p_outer.then_some(uo),
                    q_outer.then_some(vo),
                ));
            }
        }

        plans.push(Plan {
            x_axis: r.x_axis,
            y_axis: r.y_axis,
            x_range: r.x_range,
            y_range: r.y_range,
            base,
            width,
            offset,
        });
    }

    let mut buf = Vec::new();
    for (plane, tasks) in by_plane {
        src.visit_plane(plane, &mut |bytes| {
            for &(idx, fixed_u, fixed_v) in &tasks {
                let p = &plans[idx];
                let us = fixed_u.map_or(p.x_range, |u| [u, u + 1]);
                let vs = fixed_v.map_or(p.y_range, |v| [v, v + 1]);
                let cell = |u: usize, v: usize| {
                    let mut s = p.base;
                    if fixed_u.is_none() {
                        s[p.x_axis] = lay.stored_index(p.x_axis, u, false);
                    }
                    if fixed_v.is_none() {
                        s[p.y_axis] = lay.stored_index(p.y_axis, v, false);
                    }
                    (s[1], s[0])
                };
                read_cells(bytes, x_stride, order, us, vs, cell, &mut buf, |u, v, x| {
                    out.data[p.offset + (v - p.y_range[0]) * p.width + (u - p.x_range[0])] = x;
                })?;
            }
            Ok(())
        })?;
    }

    Ok(out)
}

fn check_axis(lay: &DataLayout, axis: usize) -> Result<(), CoreError> {
    if axis >= lay.dims {
        return Err(CoreError::OutOfBounds(format!(
            "axis {axis} does not exist in a {}D dataset",
            lay.dims
        )));
    }
    Ok(())
}

fn check_range(lay: &DataLayout, axis: usize, r: [usize; 2]) -> Result<(), CoreError> {
    let n = lay.points(axis);
    if r[0] >= r[1] || r[1] > n {
        return Err(CoreError::OutOfBounds(format!(
            "range {}..{} is empty or outside axis {axis} (0..{n})",
            r[0], r[1]
        )));
    }
    Ok(())
}

/// Collects values along axis `p` over `p_range` (and axis `q` over its
/// range, giving rows), every other axis fixed at `fixed`. `imag` reads the
/// imaginary part along `p`. Each stored plane is visited once per pass.
fn gather<S: PlaneSource + ?Sized>(
    src: &S,
    p: usize,
    p_range: [usize; 2],
    q: Option<(usize, [usize; 2])>,
    fixed: [usize; 4],
    imag: bool,
) -> Result<Vec<f32>, CoreError> {
    let lay = src.layout();
    let order: ByteOrder = src.plane_header().byte_order();
    check_range(lay, p, p_range)?;
    if let Some((q, r)) = q {
        check_range(lay, q, r)?;
    }
    if imag && !lay.axes[p].complex {
        return Err(CoreError::Unsupported(format!(
            "axis {p} is real; it has no imaginary part"
        )));
    }
    let q_axis = q.map(|(axis, _)| axis);
    let mut base = [0usize; 4];
    for k in 0..4 {
        if k == p || Some(k) == q_axis {
            continue;
        }
        let pt = if k < lay.dims { fixed[k] } else { 0 };
        if pt >= lay.points(k) {
            return Err(CoreError::OutOfBounds(format!(
                "point {pt} is outside axis {k} (0..{})",
                lay.points(k)
            )));
        }
        base[k] = lay.stored_index(k, pt, false);
    }

    let (q_axis, q_range) = q.unwrap_or((usize::MAX, [0, 1]));
    let width = p_range[1] - p_range[0];
    let height = q_range[1] - q_range[0];
    let mut out = vec![0f32; width * height];
    let (x_stride, z_stored) = (lay.x_stride(), lay.axes[2].stored());

    // Axes 2 and 3 select the stored plane; loop over them outside.
    let p_outer = p >= 2;
    let q_outer = q_axis != usize::MAX && q_axis >= 2;
    let outer_u = if p_outer { p_range } else { [0, 1] };
    let outer_v = if q_outer { q_range } else { [0, 1] };
    let mut buf = Vec::new();
    for vo in outer_v[0]..outer_v[1] {
        for uo in outer_u[0]..outer_u[1] {
            let mut s = base;
            if p_outer {
                s[p] = lay.stored_index(p, uo, imag);
            }
            if q_outer {
                s[q_axis] = lay.stored_index(q_axis, vo, false);
            }
            let plane = s[2] + s[3] * z_stored;
            let us = if p_outer { [uo, uo + 1] } else { p_range };
            let vs = if q_outer { [vo, vo + 1] } else { q_range };
            let cell = |u: usize, v: usize| {
                let mut s = s;
                if q_axis != usize::MAX && !q_outer {
                    s[q_axis] = lay.stored_index(q_axis, v, false);
                }
                if !p_outer {
                    s[p] = lay.stored_index(p, u, imag);
                }
                (s[1], s[0])
            };
            src.visit_plane(plane, &mut |bytes| {
                read_cells(bytes, x_stride, order, us, vs, cell, &mut buf, |u, v, x| {
                    out[(v - q_range[0]) * width + (u - p_range[0])] = x;
                })
            })?;
        }
    }
    Ok(out)
}

/// Unwanted bytes between two wanted rows up to which reading both rows in
/// one go is cheaper than one read each.
const MAX_ROW_GAP: usize = 16 * 1024;
/// About how much one read of several rows takes in.
const READ_BLOCK: usize = 1024 * 1024;

/// Reads points `us` x `vs` of one stored plane and hands each to
/// `put(u, v, value)`. `cell(u, v)` is a point's stored (row, column): rows
/// depend on at most one of `u` and `v`, columns on at most the other, and
/// both rise with them.
#[allow(clippy::too_many_arguments)]
fn read_cells(
    plane: &dyn PlaneBytes,
    x_stride: usize,
    order: ByteOrder,
    us: [usize; 2],
    vs: [usize; 2],
    cell: impl Fn(usize, usize) -> (usize, usize),
    buf: &mut Vec<u8>,
    mut put: impl FnMut(usize, usize, f32),
) -> Result<(), CoreError> {
    let at = |(row, col): (usize, usize)| (row * x_stride + col) * 4;
    let mut read = |us: [usize; 2], vs: [usize; 2]| -> Result<(), CoreError> {
        let start = at(cell(us[0], vs[0]));
        let end = at(cell(us[1] - 1, vs[1] - 1)) + 4;
        buf.resize(end - start, 0);
        plane.read_at(start, buf)?;
        for v in vs[0]..vs[1] {
            for u in us[0]..us[1] {
                let k = at(cell(u, v)) - start;
                let word: [u8; 4] = buf[k..k + 4].try_into().expect("4 bytes");
                put(u, v, order.read_f32(word));
            }
        }
        Ok(())
    };

    let (first, last) = (cell(us[0], vs[0]), cell(us[1] - 1, vs[1] - 1));
    if first.0 == last.0 {
        return read(us, vs);
    }
    let gap = (x_stride - (last.1 - first.1 + 1)) * 4;
    let rows = if gap > MAX_ROW_GAP {
        1
    } else {
        (READ_BLOCK / (x_stride * 4)).max(1)
    };
    let rows_follow_u = cell(us[1] - 1, vs[0]).0 != first.0;
    let [lo, hi] = if rows_follow_u { us } else { vs };
    for from in (lo..hi).step_by(rows) {
        let part = [from, (from + rows).min(hi)];
        if rows_follow_u {
            read(part, vs)?;
        } else {
            read(us, part)?;
        }
    }
    Ok(())
}

/// Encodes a complete single-file dataset: the header followed by `data`
/// in the header's byte order. `data` must hold every stored float.
pub fn encode_file(header: &FdataHeader, data: &[f32]) -> Result<Vec<u8>, CoreError> {
    let lay = DataLayout::from_header(header)?;
    let want = lay.plane_floats() * lay.plane_count();
    if data.len() != want {
        return Err(CoreError::OutOfBounds(format!(
            "the header describes {want} floats, got {}",
            data.len()
        )));
    }
    let order = header.byte_order();
    let mut out = Vec::with_capacity(FDATA_BYTES + data.len() * 4);
    out.extend_from_slice(&header.to_bytes());
    for v in data {
        out.extend_from_slice(&order.write_f32(*v));
    }
    Ok(out)
}

/// An NMRPipe dataset held in memory: one single-file stream, or the files
/// of a multi-file set. Usable without `native-io` (e.g. in WASM).
pub struct MemorySpectrum {
    header: FdataHeader,
    layout: DataLayout,
    files: Vec<Vec<u8>>,
}

impl std::fmt::Debug for MemorySpectrum {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("MemorySpectrum")
            .field("layout", &self.layout)
            .field("files", &self.files.len())
            .finish_non_exhaustive()
    }
}

impl MemorySpectrum {
    /// A single file: the header followed by every stored plane.
    pub fn from_bytes(bytes: Vec<u8>) -> Result<Self, CoreError> {
        let header = FdataHeader::parse(&bytes)?;
        let (layout, _) = DataLayout::fit_single_file(&header, bytes.len(), false)?;
        Ok(Self {
            header,
            layout,
            files: vec![bytes],
        })
    }

    /// The files of a multi-file set (each a header and one plane), in
    /// stored plane order: Z inner, A outer.
    pub fn from_plane_files(files: Vec<Vec<u8>>) -> Result<Self, CoreError> {
        let first = files
            .first()
            .ok_or_else(|| CoreError::InvalidHeader("no plane files".to_owned()))?;
        let header = FdataHeader::parse(first)?;
        let layout = DataLayout::from_header(&header)?;
        if files.len() != layout.plane_count() {
            return Err(CoreError::InvalidHeader(format!(
                "the header describes {} planes, got {} files",
                layout.plane_count(),
                files.len()
            )));
        }
        for (i, f) in files.iter().enumerate() {
            check_plane_file(&header, &layout, f, f.len(), i)?;
        }
        Ok(Self {
            header,
            layout,
            files,
        })
    }

    pub fn header(&self) -> &FdataHeader {
        &self.header
    }
}

/// Checks that a file of `len` bytes starting with `head` (at least its
/// header) is one plane file of the set described by `first`.
pub(crate) fn check_plane_file(
    first: &FdataHeader,
    layout: &DataLayout,
    head: &[u8],
    len: usize,
    index: usize,
) -> Result<(), CoreError> {
    let h = FdataHeader::parse(head)?;
    let want = FDATA_BYTES + layout.plane_bytes();
    if len != want {
        return Err(CoreError::InvalidHeader(format!(
            "plane file {index} has {len} bytes, expected {want}"
        )));
    }
    if h.byte_order() != first.byte_order()
        || h.dim_count() != first.dim_count()
        || h.x_size() != first.x_size()
        || h.specnum() != first.specnum()
    {
        return Err(CoreError::InvalidHeader(format!(
            "plane file {index} does not match the first file's byte order or plane size"
        )));
    }
    Ok(())
}

impl PlaneSource for MemorySpectrum {
    fn plane_header(&self) -> &FdataHeader {
        &self.header
    }

    fn layout(&self) -> &DataLayout {
        &self.layout
    }

    fn visit_plane(&self, index: usize, f: &mut PlaneVisitor<'_>) -> Result<(), CoreError> {
        if index >= self.layout.plane_count() {
            return Err(CoreError::OutOfBounds(format!(
                "plane {index} does not exist"
            )));
        }
        let pb = self.layout.plane_bytes();
        let (file, at) = if self.files.len() == 1 {
            (0, FDATA_BYTES + index * pb)
        } else {
            (index, FDATA_BYTES)
        };
        f(&&self.files[file][at..at + pb])
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fdata::FDDIMORDER1;

    /// Counts the bytes asked for.
    struct Counting<'a>(&'a [u8], std::cell::Cell<usize>);

    impl PlaneBytes for Counting<'_> {
        fn read_at(&self, at: usize, buf: &mut [u8]) -> Result<(), CoreError> {
            self.1.set(self.1.get() + buf.len());
            (&self.0).read_at(at, buf)
        }
    }

    #[test]
    fn a_column_of_a_wide_plane_does_not_read_the_whole_plane() {
        // 8192 floats per row: the gap between two wanted points is 32 KB.
        for (nx, ny) in [(8192usize, 40usize), (64, 40)] {
            let floats: Vec<f32> = (0..nx * ny).map(|i| i as f32).collect();
            let bytes: Vec<u8> = floats.iter().flat_map(|v| v.to_le_bytes()).collect();
            let plane = Counting(&bytes, Default::default());
            let mut buf = Vec::new();
            // Along Y as `u`, then as `v`: both give the column.
            for along_u in [true, false] {
                let mut got = vec![-1.0f32; ny];
                let (us, vs) = if along_u {
                    ([0, ny], [0, 1])
                } else {
                    ([0, 1], [0, ny])
                };
                let cell = |u: usize, v: usize| (if along_u { u } else { v }, 7);
                read_cells(
                    &plane,
                    nx,
                    ByteOrder::Little,
                    us,
                    vs,
                    cell,
                    &mut buf,
                    |u, v, x| got[if along_u { u } else { v }] = x,
                )
                .unwrap();
                let want: Vec<f32> = (0..ny).map(|r| (r * nx + 7) as f32).collect();
                assert_eq!(got, want);
            }
            if nx == 8192 {
                assert_eq!(plane.1.get(), 2 * ny * 4);
            }
        }
    }

    /// A 4D dataset whose every stored float encodes its own position:
    /// `x + 10 y + 100 z + 1000 a` in stored coordinates.
    fn synthetic(order: ByteOrder, complex: [bool; 4], points: [usize; 4]) -> Vec<u8> {
        let mut h = FdataHeader::new(4).unwrap().with_byte_order(order);
        for (k, axis) in PhysicalAxis::ALL.into_iter().enumerate() {
            let code = h.get(FDDIMORDER1 + k) as u8;
            let quad = dim_indices(code).unwrap().quad_flag;
            h.set(quad, if complex[k] { 0.0 } else { 1.0 });
            let stored = if complex[k] && k > 0 {
                2 * points[k]
            } else {
                points[k]
            };
            h.set_stored_size(axis, stored);
        }
        let lay = DataLayout::from_header(&h).unwrap();
        let mut data = Vec::new();
        for a in 0..lay.axes[3].stored() {
            for z in 0..lay.axes[2].stored() {
                for y in 0..lay.axes[1].stored() {
                    for x in 0..lay.x_stride() {
                        data.push((x + 10 * y + 100 * z + 1000 * a) as f32);
                    }
                }
            }
        }
        encode_file(&h, &data).unwrap()
    }

    #[test]
    fn layout_counts_points_and_storage() {
        let s = MemorySpectrum::from_bytes(synthetic(
            ByteOrder::Little,
            [true, true, false, true],
            [4, 3, 2, 2],
        ))
        .unwrap();
        let lay = s.layout();
        assert_eq!(
            [lay.points(0), lay.points(1), lay.points(2), lay.points(3)],
            [4, 3, 2, 2]
        );
        assert_eq!(lay.x_stride(), 8);
        assert_eq!(lay.plane_floats(), 48);
        assert_eq!(lay.plane_count(), 8);
    }

    #[test]
    fn unpacks_separated_x_and_interleaved_y_z_a() {
        for order in [ByteOrder::Little, ByteOrder::Big] {
            let s = MemorySpectrum::from_bytes(synthetic(order, [true; 4], [4, 3, 2, 2])).unwrap();
            // Slice along X at y=2, z=1, a=1: stored y=4, z=2, a=2.
            let sl = s.read_slice_1d(0, [0, 2, 1, 1], true).unwrap();
            assert_eq!(sl.real, vec![2240.0, 2241.0, 2242.0, 2243.0]);
            assert_eq!(sl.imag.unwrap(), vec![2244.0, 2245.0, 2246.0, 2247.0]);
            // Along Y: real rows are even, imaginary rows odd.
            let sl = s.read_slice_1d(1, [3, 0, 0, 0], true).unwrap();
            assert_eq!(sl.real, vec![3.0, 23.0, 43.0]);
            assert_eq!(sl.imag.unwrap(), vec![13.0, 33.0, 53.0]);
            // Along Z and A: planes interleave the same way.
            let sl = s.read_slice_1d(2, [1, 1, 0, 1], true).unwrap();
            assert_eq!(sl.real, vec![2021.0, 2221.0]);
            assert_eq!(sl.imag.unwrap(), vec![2121.0, 2321.0]);
            let sl = s.read_slice_1d(3, [0, 0, 1, 0], true).unwrap();
            assert_eq!(sl.real, vec![200.0, 2200.0]);
            assert_eq!(sl.imag.unwrap(), vec![1200.0, 3200.0]);
        }
    }

    #[test]
    fn extracts_planes_along_any_axis_pair() {
        let s = MemorySpectrum::from_bytes(synthetic(ByteOrder::Little, [false; 4], [3, 2, 2, 2]))
            .unwrap();
        let mut req = PlaneRequest::new(0, 2);
        req.fixed_indices = [0, 1, 0, 1];
        let p = s.read_plane_le(&req).unwrap();
        assert_eq!((p.width, p.height), (3, 2));
        assert_eq!(p.data, vec![1010.0, 1011.0, 1012.0, 1110.0, 1111.0, 1112.0]);
        let mut req = PlaneRequest::new(2, 1);
        req.fixed_indices = [2, 0, 0, 0];
        let p = s.read_plane_le(&req).unwrap();
        assert_eq!(p.data, vec![2.0, 102.0, 12.0, 112.0]);
        let p = s.read_plane_le(&PlaneRequest::new(3, 2)).unwrap();
        assert_eq!(p.data, vec![0.0, 1000.0, 100.0, 1100.0]);
    }

    #[test]
    fn components_regions_and_strips() {
        let s = MemorySpectrum::from_bytes(synthetic(
            ByteOrder::Big,
            [true, false, true, false],
            [4, 3, 2, 1],
        ))
        .unwrap();
        let mut req = PlaneRequest::new(2, 0);
        req.component = QuadComponent::Imag;
        req.region = Some(Region2D {
            x: [1, 2],
            y: [1, 3],
        });
        let p = s.read_plane_le(&req).unwrap();
        assert_eq!((p.width, p.height), (1, 2));
        assert_eq!(p.data, vec![301.0, 302.0]);
        req.component = QuadComponent::Magnitude;
        req.x_axis = 0;
        req.y_axis = 1;
        req.region = None;
        let p = s.read_plane_le(&req).unwrap();
        assert_eq!(p.get(1, 2), (21f32).hypot(25.0));

        let strips = s
            .read_strips_batch(&[
                StripRequest {
                    id: "a".into(),
                    x_axis: 0,
                    y_axis: 1,
                    fixed_indices: [0, 0, 1, 0],
                    x_range: [1, 3],
                    y_range: [0, 1],
                },
                StripRequest {
                    id: "b".into(),
                    x_axis: 1,
                    y_axis: 2,
                    fixed_indices: [3, 0, 0, 0],
                    x_range: [2, 3],
                    y_range: [0, 2],
                },
            ])
            .unwrap();
        assert_eq!(strips.data, vec![201.0, 202.0, 23.0, 223.0]);
        assert_eq!(strips.strips[1].offset, 2);
        assert_eq!((strips.strips[1].width, strips.strips[1].height), (1, 2));
    }

    #[test]
    fn rejects_bad_requests() {
        let s = MemorySpectrum::from_bytes(synthetic(
            ByteOrder::Little,
            [false, true, false, false],
            [3, 2, 2, 1],
        ))
        .unwrap();
        assert!(s.read_plane_le(&PlaneRequest::new(0, 0)).is_err());
        assert!(s.read_plane_le(&PlaneRequest::new(0, 4)).is_err());
        let mut req = PlaneRequest::new(0, 1);
        req.component = QuadComponent::Imag;
        assert!(s.read_plane_le(&req).is_err());
        req.component = QuadComponent::Real;
        req.fixed_indices = [0, 0, 2, 0];
        assert!(s.read_plane_le(&req).is_err());
        req.fixed_indices = [0; 4];
        req.region = Some(Region2D {
            x: [2, 2],
            y: [0, 1],
        });
        assert!(s.read_plane_le(&req).is_err());
        assert!(s.read_slice_1d(0, [0; 4], true).unwrap().imag.is_none());
        let mut bytes = synthetic(ByteOrder::Little, [false; 4], [2, 2, 2, 2]);
        bytes.pop();
        assert!(MemorySpectrum::from_bytes(bytes).is_err());
    }

    #[test]
    fn real_x_complex_y_follows_nmrpipes_sizing() {
        use crate::fdata::FDSPECNUM;
        // Real X, complex Y: FDSPECNUM holds complex Y points.
        let bytes = synthetic(ByteOrder::Little, [false, true, false, false], [4, 3, 1, 1]);
        let h = FdataHeader::parse(&bytes).unwrap();
        assert_eq!(h.get(FDSPECNUM), 3.0);
        let s = MemorySpectrum::from_bytes(bytes.clone()).unwrap();
        assert_eq!((s.layout().points(1), s.layout().axes[1].stored()), (3, 6));
        // Y point 2: real row 4, imaginary row 5.
        let y = s.read_slice_1d(1, [1, 0, 0, 0], true).unwrap();
        assert_eq!((y.real[2], y.imag.unwrap()[2]), (41.0, 51.0));

        // A file written with FDSPECNUM as stored rows still fits that reading.
        let mut old = bytes.clone();
        old[FDSPECNUM * 4..FDSPECNUM * 4 + 4].copy_from_slice(&6f32.to_le_bytes());
        let mut padded = old.clone();
        padded.extend(std::iter::repeat_n(0u8, 6 * 4 * 4));
        let s = MemorySpectrum::from_bytes(old).unwrap();
        assert_eq!(s.layout().points(1), 3);
        // ...and a file that fits neither names both layouts.
        padded.truncate(padded.len() - 4);
        let err = MemorySpectrum::from_bytes(padded).unwrap_err().to_string();
        assert!(
            err.contains("NMRPipe's sizing: X 4 real x Y 6 complex (12 stored)"),
            "{err}"
        );
        assert!(
            err.contains("FDSPECNUM as stored rows: X 4 real x Y 3 complex (6 stored)"),
            "{err}"
        );

        // One complex row (FDSPECNUM 1) is two stored rows.
        let one = synthetic(ByteOrder::Big, [false, true, false, false], [5, 1, 1, 1]);
        let s = MemorySpectrum::from_bytes(one).unwrap();
        assert_eq!((s.layout().points(1), s.header().specnum()), (1, 1));
    }

    #[test]
    fn multi_file_sets_read_like_streams() {
        let stream = synthetic(ByteOrder::Little, [true, true, true, false], [2, 2, 2, 2]);
        let whole = MemorySpectrum::from_bytes(stream.clone()).unwrap();
        let lay = whole.layout().clone();
        let mut files = Vec::new();
        for i in 0..lay.plane_count() {
            let mut f = stream[..FDATA_BYTES].to_vec();
            let at = FDATA_BYTES + i * lay.plane_bytes();
            f.extend_from_slice(&stream[at..at + lay.plane_bytes()]);
            files.push(f);
        }
        let multi = MemorySpectrum::from_plane_files(files.clone()).unwrap();
        for (p, q) in [(0, 1), (0, 2), (1, 2), (3, 2), (0, 3)] {
            let mut req = PlaneRequest::new(p, q);
            req.fixed_indices = [1, 1, 1, 1];
            assert_eq!(
                whole.read_plane_le(&req).unwrap(),
                multi.read_plane_le(&req).unwrap()
            );
        }
        files.pop();
        assert!(MemorySpectrum::from_plane_files(files).is_err());
    }
}
