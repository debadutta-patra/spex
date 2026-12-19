//! `readROI`'s complex region reads, as NMRPipe's plane extraction scripts
//! make them (`P1-31`, `docs/specs/P1_CLOSEOUT.md` §2):
//!
//! ```text
//! ext_xy.com: readROI -in IN -ndim 3 -complex -silent \
//!               -x X_AXIS 0% 100% -y Y_AXIS 0% 100% -dz Z_AXIS zLoc 0 [-da A_AXIS aLoc 0] -out stdout
//! ext_xz.com: readROI -in IN -ndim 3 -complex -silent \
//!               -x X_AXIS 0% 100% -y Z_AXIS 0% 100% -z Y_AXIS y1 yn [-da A_AXIS aLoc 0] -out stdout
//! ext_xa.com: readROI -in IN -ndim 3 -complex -silent \
//!               -x X_AXIS 0% 100% -y A_AXIS 0% 100% -z Y_AXIS y1 yn -da Z_AXIS zLoc 0 -out stdout
//! ```
//!
//! each piped into `nmrPipe -fn MAC -macro $NMRTXT/x?_ri.M -noRd -noWr -all`,
//! which turns the region into a 2D hypercomplex FID.
//!
//! `readROI` is an `nmrWish` built-in and its `-complex` mode is not
//! documented (its man page lists no such option), so the layout here is the
//! one the three macros consume, checked against the 64-bit `nmrPipe`: in a
//! `MAC` macro `size` is the stream's X size and `specnum` its Y size.
//! `xy_ri.M` copies `specnum` vectors of `size` floats as `specnum/2`
//! complex rows; `xz_ri.M`/`xa_ri.M` read `2·size·specnum` floats and take
//! the first half as the real and the second half as the imaginary parts of
//! `specnum` complex rows. Both hold if `-complex` lays X's real and
//! imaginary parts along the source Y axis: Y coordinate `2r-1` is the real
//! part of stored row `r`, `2r` its imaginary part. That is also what the
//! scripts' own notes say (`yLoc` 1 or 2 is "the first real or first
//! imaginary point", and `ext_xz.com` asks for Y `2·(yLoc-1)+1` to
//! `2·(yLoc-1)+2`). The ROI is written as one 3D stream: the source's header
//! with the ROI's sizes (X in complex points), `FDDIMORDER` following the
//! ROI's axes so the result keeps each axis's parameters, the source's
//! quadrature flags (with X marked real, nmrPipe would take the 2D result's
//! X as half as many complex points and shift its time origin), and
//! `FDPIPEFLAG` set. The stream holds the ROI's floats only (half what a
//! complex X header implies); the macros read exactly those.
//!
//! Checked on the cut HNCO (`P1_PROC_PARITY.md` §5.7): the stream is
//! bit-for-bit the source's floats, and `ext_xz.com`'s plane equals the
//! one `xyz2pipe -z | nmrPipe -fn TP | pipe2xyz` gives, value for value
//! (the macro's `vvCopyOff` turns `-0.0` into `0.0`).
//!
//! Anything else (`-real`, `-imag`, no `-complex`, summation over more
//! than one point, alignment options, ppm or Hz limits) is refused.

use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};

use spex_core::fdata::{
    FDATA_BYTES, FDCUBEFLAG, FDDIMCOUNT, FDDIMORDER1, FDFILECOUNT, FDMAX, FDMIN, FDPIPEFLAG,
    FDSCALEFLAG, FDTRANSPOSED, FdataHeader, PhysicalAxis,
};

use super::pipe::{first_file, fmt_count, format_name};
use crate::ConvError;

const T: &str = "readROI arguments";

fn bad(reason: impl Into<String>) -> ConvError {
    ConvError::Format {
        format: T,
        reason: reason.into(),
    }
}

/// One limit as written: points (from 1) or percent.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Coord {
    Point(f64),
    Percent(f64),
}

impl Coord {
    fn parse(s: &str) -> Result<Self, ConvError> {
        let num = |t: &str| {
            t.parse::<f64>()
                .ok()
                .filter(|v| v.is_finite())
                .ok_or_else(|| bad(format!("limit {s:?}: spex-nus reads points or %")))
        };
        match s.strip_suffix('%') {
            Some(p) => Ok(Coord::Percent(num(p)?)),
            None => Ok(Coord::Point(num(s)?)),
        }
    }

    /// The 1-based point on an axis of `n` points. Percent: `1 +
    /// round(pct/100 · (n-1))`, so 0% is the first point and 100% the last.
    fn point(self, n: usize) -> Result<usize, ConvError> {
        let p = match self {
            Coord::Point(v) => v.round(),
            Coord::Percent(v) => 1.0 + (v / 100.0 * (n as f64 - 1.0)).round(),
        };
        if p < 1.0 || p > n as f64 {
            return Err(bad(format!(
                "limit {self:?} is outside the axis (1 to {n})"
            )));
        }
        Ok(p as usize)
    }
}

/// How one ROI axis is given.
#[derive(Debug, Clone, PartialEq)]
enum Limits {
    Range(Coord, Coord),
    Delta(Coord, Coord),
}

/// A parsed complex region read.
#[derive(Debug, Clone, PartialEq)]
pub struct RoiRead {
    pub input: String,
    pub ndim: usize,
    /// ROI slots x, y, z, a: the source axis and its limits.
    axes: [Option<(PhysicalAxis, Limits)>; 4],
    /// `-out`: `stdout` or a file name.
    pub out: String,
}

fn axis_name(name: &str) -> Option<PhysicalAxis> {
    match name {
        "X_AXIS" => Some(PhysicalAxis::X),
        "Y_AXIS" => Some(PhysicalAxis::Y),
        "Z_AXIS" => Some(PhysicalAxis::Z),
        "A_AXIS" => Some(PhysicalAxis::A),
        _ => None,
    }
}

/// True when `args` ask for a complex region read (rather than `-vec`
/// statistics).
pub fn is_region_read(args: &[String]) -> bool {
    args.iter().any(|a| a == "-complex") && !args.iter().any(|a| a == "-vec")
}

impl RoiRead {
    /// Parses the argument list of a complex region read.
    pub fn parse(args: &[String]) -> Result<Self, ConvError> {
        let mut input = None;
        let mut ndim = 2usize;
        let mut out = None;
        let mut complex = false;
        let mut axes: [Option<(PhysicalAxis, Limits)>; 4] = Default::default();
        // Source axis names may be generic ("Y_AXIS") or the axis label;
        // labels are resolved against the input's header later.
        let mut i = 0;
        let value = |i: usize| -> Result<&str, ConvError> {
            args.get(i + 1)
                .map(String::as_str)
                .ok_or_else(|| bad(format!("{} needs a value", args[i])))
        };
        while i < args.len() {
            let a = args[i].as_str();
            match a {
                "-in" => {
                    input = Some(value(i)?.to_string());
                    i += 2;
                }
                "-out" => {
                    out = Some(value(i)?.to_string());
                    i += 2;
                }
                "-ndim" => {
                    let v = value(i)?;
                    ndim = v
                        .parse()
                        .ok()
                        .filter(|n| (1..=4).contains(n))
                        .ok_or_else(|| bad(format!("-ndim {v:?}")))?;
                    i += 2;
                }
                "-complex" => {
                    complex = true;
                    i += 1;
                }
                "-silent" | "-noverb" | "-verb" | "-ov" => i += 1,
                "-x" | "-y" | "-z" | "-a" | "-dx" | "-dy" | "-dz" | "-da" => {
                    let delta = a.len() == 3;
                    let slot = match a.as_bytes()[a.len() - 1] {
                        b'x' => 0,
                        b'y' => 1,
                        b'z' => 2,
                        _ => 3,
                    };
                    let name = value(i)?;
                    let src = axis_name(name).ok_or_else(|| {
                        bad(format!(
                            "{a} {name}: spex-nus takes the generic axis names X_AXIS to A_AXIS"
                        ))
                    })?;
                    let p1 = args.get(i + 2).map(String::as_str);
                    let p2 = args.get(i + 3).map(String::as_str);
                    let is_val = |p: Option<&str>| {
                        p.is_some_and(|s| !s.starts_with('-') || s.parse::<f64>().is_ok())
                    };
                    let limits = if delta {
                        let c = p1
                            .filter(|_| is_val(p1))
                            .ok_or_else(|| bad(format!("{a} {name} needs a position")))?;
                        let c = Coord::parse(c)?;
                        if is_val(p2) {
                            i += 4;
                            Limits::Delta(c, Coord::parse(p2.unwrap())?)
                        } else {
                            i += 3;
                            Limits::Delta(c, Coord::Point(0.0))
                        }
                    } else if is_val(p1) && is_val(p2) {
                        i += 4;
                        Limits::Range(Coord::parse(p1.unwrap())?, Coord::parse(p2.unwrap())?)
                    } else {
                        i += 2;
                        Limits::Range(Coord::Percent(0.0), Coord::Percent(100.0))
                    };
                    if axes[slot].is_some() {
                        return Err(bad(format!("{a}: that ROI axis is given twice")));
                    }
                    axes[slot] = Some((src, limits));
                }
                "-real" | "-imag" => {
                    return Err(bad(format!("{a}: spex-nus reads only -complex regions")));
                }
                _ => {
                    return Err(bad(format!(
                        "{a:?} is not supported by spex-nus's readROI (complex region reads \
                         as ext_xy.com, ext_xz.com and ext_xa.com make them, or -vec \
                         vEstNoise vMaxAbs)"
                    )));
                }
            }
        }
        if !complex {
            return Err(bad("spex-nus reads only -complex regions"));
        }
        let input = input.ok_or_else(|| bad("-in is required"))?;
        let out = out.ok_or_else(|| bad("-out is required"))?;
        Ok(RoiRead {
            input,
            ndim,
            axes,
            out,
        })
    }
}

/// The source data: one or more NMRPipe files holding the hypercomplex FID.
struct Source {
    cwd: PathBuf,
    template: String,
    header: FdataHeader,
    /// Complex X points.
    nx: usize,
    /// Stored rows of Y, Z, A.
    rows: [usize; 3],
    files: HashMap<String, Vec<u8>>,
}

impl Source {
    fn open(cwd: &Path, template: &str) -> Result<Self, ConvError> {
        let first = cwd.join(first_file(template)?);
        let bytes = std::fs::read(&first).map_err(|e| ConvError::io(&first, e))?;
        let header =
            FdataHeader::parse(&bytes).map_err(|e| bad(format!("{}: {e}", first.display())))?;
        let dims = header.dim_count();
        if !(2..=4).contains(&dims) {
            return Err(bad(format!(
                "{template}: {dims}D data; spex-nus reads 2D to 4D"
            )));
        }
        if !header.is_complex(PhysicalAxis::X) {
            return Err(bad(format!(
                "{template}: -complex needs complex X data (a time-domain FID)"
            )));
        }
        if header.get(FDTRANSPOSED) != 0.0 {
            return Err(bad(format!("{template}: transposed data is not supported")));
        }
        let fmt = fmt_count(template);
        if fmt > dims.saturating_sub(2) || (fmt == 2 && dims != 4) {
            return Err(bad(format!(
                "{template}: {fmt} % fields do not fit {dims}D data"
            )));
        }
        let rows = [
            header.stored_size(PhysicalAxis::Y),
            header.stored_size(PhysicalAxis::Z),
            header.stored_size(PhysicalAxis::A),
        ];
        let mut files = HashMap::new();
        files.insert(first_file(template)?, bytes);
        Ok(Source {
            cwd: cwd.to_path_buf(),
            template: template.to_string(),
            nx: header.x_size(),
            rows,
            header,
            files,
        })
    }

    /// The `2·nx` words (raw bytes, source byte order) of the X vector at
    /// stored rows `y`, `z`, `a` (0-based).
    fn vector(&mut self, y: usize, z: usize, a: usize) -> Result<&[u8], ConvError> {
        let dims = self.header.dim_count();
        let [ry, rz, _] = self.rows;
        let (name, index) = match (fmt_count(&self.template), dims) {
            (0, _) => (self.template.clone(), (a * rz + z) * ry + y),
            (1, 3) => (format_name(&self.template, &[z + 1])?, y),
            (1, _) => (format_name(&self.template, &[a + 1])?, z * ry + y),
            _ => (format_name(&self.template, &[a + 1, z + 1])?, y),
        };
        if !self.files.contains_key(&name) {
            let p = self.cwd.join(&name);
            let b = std::fs::read(&p).map_err(|e| ConvError::io(&p, e))?;
            self.files.insert(name.clone(), b);
        }
        let data = &self.files[&name];
        let len = 2 * self.nx * 4;
        let start = FDATA_BYTES + index * len;
        data.get(start..start + len).ok_or_else(|| {
            bad(format!(
                "{name}: too short for vector {} of {} points",
                index + 1,
                self.nx
            ))
        })
    }
}

/// One axis of the region: the source axis and its selected coordinates
/// (1-based, inclusive). For source Y the coordinates count X's real and
/// imaginary parts separately (`2r-1`, `2r` for stored row `r`).
#[derive(Debug, Clone, Copy)]
struct Span {
    src: PhysicalAxis,
    first: usize,
    last: usize,
}

impl Span {
    fn len(&self) -> usize {
        self.last - self.first + 1
    }
}

/// Reads the region `req` asks for in `cwd`, writing it as an NMRPipe
/// stream to `out` (header and data).
pub fn read_region(req: &RoiRead, cwd: &Path, out: &mut dyn Write) -> Result<(), ConvError> {
    let mut src = Source::open(cwd, &req.input)?;
    let dims = src.header.dim_count();
    let extent = |ax: PhysicalAxis| -> usize {
        match ax {
            PhysicalAxis::X => src.nx,
            PhysicalAxis::Y => 2 * src.rows[0],
            PhysicalAxis::Z => src.rows[1],
            PhysicalAxis::A => src.rows[2],
        }
    };
    let mut spans: Vec<(usize, Span)> = Vec::new();
    for (slot, a) in req.axes.iter().enumerate() {
        let Some((ax, limits)) = a else { continue };
        if ax.index() >= dims {
            return Err(bad(format!(
                "{ax:?} axis given, but {} has {dims} dimensions",
                req.input
            )));
        }
        if spans.iter().any(|(_, s)| s.src == *ax) {
            return Err(bad(format!("{ax:?} axis given twice")));
        }
        let n = extent(*ax);
        let (first, last) = match limits {
            Limits::Range(a, b) => (a.point(n)?, b.point(n)?),
            Limits::Delta(c, w) => {
                let c = c.point(n)?;
                let w = match w {
                    Coord::Point(v) if *v >= 0.0 => v.round() as usize,
                    _ => return Err(bad("a +/- width must be points")),
                };
                if c <= w || c + w > n {
                    return Err(bad(format!("{c} +/- {w} is outside the axis (1 to {n})")));
                }
                (c - w, c + w)
            }
        };
        if first > last {
            return Err(bad(format!("limits {first} to {last} run backwards")));
        }
        spans.push((
            slot,
            Span {
                src: *ax,
                first,
                last,
            },
        ));
    }
    for ax in PhysicalAxis::ALL.iter().take(dims) {
        if !spans.iter().any(|(_, s)| s.src == *ax) {
            return Err(bad(format!(
                "spex-nus needs every axis of {} placed ({ax:?} is missing)",
                req.input
            )));
        }
    }
    let Some(&(0, xs)) = spans.iter().find(|(slot, _)| *slot == 0) else {
        return Err(bad("the ROI's X axis must be given"));
    };
    if xs.src != PhysicalAxis::X {
        return Err(bad(
            "spex-nus reads regions whose X axis is the data's X axis",
        ));
    }
    // Axes past -ndim are summed by readROI; only single points are read.
    for (slot, s) in &spans {
        if *slot >= req.ndim && s.len() != 1 {
            return Err(bad(format!(
                "a {} ROI is a summation over the other axes; spex-nus reads single points there",
                req.ndim
            )));
        }
    }
    let kept: Vec<Span> = (0..req.ndim)
        .map(|slot| {
            spans
                .iter()
                .find(|(s, _)| *s == slot)
                .map(|(_, sp)| *sp)
                .ok_or_else(|| {
                    bad(format!(
                        "-ndim {}: ROI axis {} is missing",
                        req.ndim,
                        slot + 1
                    ))
                })
        })
        .collect::<Result<_, _>>()?;
    let fixed: Vec<Span> = spans
        .iter()
        .filter(|(slot, _)| *slot >= req.ndim)
        .map(|(_, s)| *s)
        .collect();

    // Header: the source's, with the ROI's axes in order.
    let h0 = &src.header;
    let mut h = h0.clone();
    let mut order: Vec<PhysicalAxis> = kept.iter().map(|s| s.src).collect();
    order.extend(fixed.iter().map(|s| s.src));
    for ax in PhysicalAxis::ALL {
        if !order.contains(&ax) {
            order.push(ax);
        }
    }
    for (i, ax) in order.iter().enumerate() {
        h.set(FDDIMORDER1 + i, h0.get(FDDIMORDER1 + ax.index()));
    }
    h.set(FDDIMCOUNT, req.ndim as f32);
    for (i, ax) in PhysicalAxis::ALL.iter().enumerate() {
        h.set_stored_size(*ax, kept.get(i).map_or(1, Span::len));
    }
    h.set(FDPIPEFLAG, 1.0);
    h.set(FDCUBEFLAG, 0.0);
    h.set(FDFILECOUNT, 1.0);
    h.set(FDTRANSPOSED, 0.0);
    h.set(FDSCALEFLAG, 0.0);
    h.set(FDMIN, 0.0);
    h.set(FDMAX, 0.0);

    let fail = |e: std::io::Error| ConvError::io(&req.out, e);
    out.write_all(&h.to_bytes()).map_err(fail)?;

    // Data: X fastest, then the ROI's Y, Z, A.
    let nx = src.nx;
    let pick = |s: &Span, k: usize| s.first + k - 1;
    let n_outer: Vec<usize> = kept.iter().skip(1).map(Span::len).collect();
    let total: usize = n_outer.iter().product();
    let mut buf = Vec::with_capacity(xs.len() * 4);
    for flat in 0..total {
        // Coordinates (1-based) on each source axis.
        let mut at = [1usize; 4];
        let mut rem = flat;
        for (s, n) in kept.iter().skip(1).zip(&n_outer) {
            at[s.src.index()] = pick(s, rem % n + 1);
            rem /= n;
        }
        for s in &fixed {
            at[s.src.index()] = s.first;
        }
        let (row_y, part) = ((at[1] - 1) / 2, (at[1] - 1) % 2);
        let v = src.vector(row_y, at[2] - 1, at[3] - 1)?;
        buf.clear();
        let off = part * nx;
        buf.extend_from_slice(&v[(off + xs.first - 1) * 4..(off + xs.last) * 4]);
        out.write_all(&buf).map_err(fail)?;
    }
    out.flush().map_err(fail)
}

#[cfg(test)]
mod tests {
    use super::*;
    use spex_core::fdata::{
        FDDIMORDER2, FDDIMORDER3, FDF3SIZE, FDQUADFLAG, FDSIZE, FDSPECNUM, dim_indices,
    };

    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| x.to_string()).collect()
    }

    /// A 3D hypercomplex plane series in `dir/fid/t%03d.fid`: `nx` complex
    /// points, `ry` Y rows, `rz` Z planes. Value = `1000·z + 10·y + x` for
    /// real parts, negated for imaginary.
    fn series(dir: &Path, nx: usize, ry: usize, rz: usize) {
        std::fs::create_dir_all(dir.join("fid")).unwrap();
        let mut h = FdataHeader::new(3).unwrap();
        h.set(FDSIZE, nx as f32);
        h.set(FDSPECNUM, ry as f32);
        h.set(FDF3SIZE, rz as f32);
        h.set(FDFILECOUNT, rz as f32);
        for c in [1u8, 2, 3] {
            h.set(dim_indices(c).unwrap().quad_flag, 0.0);
        }
        h.set(FDQUADFLAG, 0.0);
        for z in 0..rz {
            let mut b = h.to_bytes().to_vec();
            for y in 0..ry {
                for part in [1.0f32, -1.0] {
                    for x in 0..nx {
                        let v = part * (1000 * z + 10 * y + x) as f32;
                        b.extend_from_slice(&v.to_le_bytes());
                    }
                }
            }
            std::fs::write(dir.join(format!("fid/t{:03}.fid", z + 1)), b).unwrap();
        }
    }

    fn floats(b: &[u8]) -> Vec<f32> {
        b.chunks(4)
            .map(|c| f32::from_le_bytes(c.try_into().unwrap()))
            .collect()
    }

    fn tmp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("spex-roi-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn xz_region_lays_x_parts_along_y() {
        let d = tmp("xz");
        series(&d, 3, 4, 2);
        // ext_xz.com fid/t%03d.fid out 2  ->  Y 3 4 (row 2's real, imaginary).
        let req = RoiRead::parse(&s(&[
            "-in",
            "fid/t%03d.fid",
            "-ndim",
            "3",
            "-complex",
            "-silent",
            "-x",
            "X_AXIS",
            "0%",
            "100%",
            "-y",
            "Z_AXIS",
            "0%",
            "100%",
            "-z",
            "Y_AXIS",
            "3",
            "4",
            "-out",
            "stdout",
        ]))
        .unwrap();
        let mut out = Vec::new();
        read_region(&req, &d, &mut out).unwrap();
        let h = FdataHeader::parse(&out).unwrap();
        assert_eq!(h.dim_count(), 3);
        assert_eq!(
            (h.get(FDSIZE), h.get(FDSPECNUM), h.get(FDF3SIZE)),
            (3.0, 2.0, 2.0)
        );
        // Y of the stream is the source Z (F3), Z the source Y (F1).
        assert_eq!((h.get(FDDIMORDER2), h.get(FDDIMORDER3)), (3.0, 1.0));
        // The source's quadrature flags are kept (X complex, its size in
        // complex points), as the macros' results need.
        assert!(h.is_complex(PhysicalAxis::X) && h.is_complex(PhysicalAxis::Y));
        assert_eq!(h.get(FDPIPEFLAG), 1.0);
        let v = floats(&out[FDATA_BYTES..]);
        // Real parts of Y row 2 (index 1) for z = 0, 1; then imaginary parts.
        assert_eq!(
            v,
            [
                10., 11., 12., 1010., 1011., 1012., -10., -11., -12., -1010., -1011., -1012.
            ]
        );
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn xy_region_is_the_plane_as_stored() {
        let d = tmp("xy");
        series(&d, 2, 2, 3);
        let req = RoiRead::parse(&s(&[
            "-in",
            "fid/t%03d.fid",
            "-ndim",
            "3",
            "-complex",
            "-silent",
            "-x",
            "X_AXIS",
            "0%",
            "100%",
            "-y",
            "Y_AXIS",
            "0%",
            "100%",
            "-dz",
            "Z_AXIS",
            "3",
            "0",
            "-out",
            "stdout",
        ]))
        .unwrap();
        let mut out = Vec::new();
        read_region(&req, &d, &mut out).unwrap();
        let h = FdataHeader::parse(&out).unwrap();
        assert_eq!(
            (h.get(FDSIZE), h.get(FDSPECNUM), h.get(FDF3SIZE)),
            (2.0, 4.0, 1.0)
        );
        let plane = std::fs::read(d.join("fid/t003.fid")).unwrap();
        assert_eq!(&out[FDATA_BYTES..], &plane[FDATA_BYTES..]);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn refuses_other_forms() {
        let d = tmp("bad");
        series(&d, 2, 2, 2);
        let run =
            |a: &[&str]| RoiRead::parse(&s(a)).and_then(|r| read_region(&r, &d, &mut Vec::new()));
        let base = [
            "-in",
            "fid/t%03d.fid",
            "-ndim",
            "3",
            "-x",
            "X_AXIS",
            "-y",
            "Y_AXIS",
        ];
        // No -complex.
        assert!(run(&[&base[..], &["-dz", "Z_AXIS", "1", "-out", "stdout"]].concat()).is_err());
        // ppm limits.
        assert!(
            run(&[
                "-in",
                "fid/t%03d.fid",
                "-ndim",
                "3",
                "-complex",
                "-x",
                "X_AXIS",
                "1ppm",
                "2ppm",
                "-y",
                "Y_AXIS",
                "-dz",
                "Z_AXIS",
                "1",
                "-out",
                "stdout"
            ])
            .is_err()
        );
        // A summation (2D ROI over a Z range).
        assert!(
            run(&[
                "-in",
                "fid/t%03d.fid",
                "-ndim",
                "2",
                "-complex",
                "-x",
                "X_AXIS",
                "-y",
                "Y_AXIS",
                "-z",
                "Z_AXIS",
                "1",
                "2",
                "-out",
                "stdout"
            ])
            .is_err()
        );
        // Alignment.
        assert!(
            run(&[
                "-in",
                "fid/t%03d.fid",
                "-complex",
                "-center",
                "X",
                "-out",
                "stdout"
            ])
            .is_err()
        );
        // Out of range.
        assert!(
            run(&[
                "-in",
                "fid/t%03d.fid",
                "-ndim",
                "3",
                "-complex",
                "-x",
                "X_AXIS",
                "-y",
                "Y_AXIS",
                "-dz",
                "Z_AXIS",
                "9",
                "0",
                "-out",
                "stdout"
            ])
            .is_err()
        );
        let _ = std::fs::remove_dir_all(&d);
    }
}
