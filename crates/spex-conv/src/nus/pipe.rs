//! NUS sampling masks and resampling of NMRPipe-format data.
//!
//! - [`plan_mask`] + [`write_mask`]: `nusExpand.tcl -mask -mode pipe`. The
//!   mask has the shape of the expanded FID: each X vector is 1 where its
//!   (Y, Z, A) increment was sampled and 0 elsewhere. Its header is the
//!   FID's, with the indirect sizes, `NDAPOD`, quadrature flags, `NDCENTER`
//!   and `NDORIG` rewritten as `nusExpand.tcl`'s `setOutputHdrPipe` does.
//! - [`resample`]: `nusCompress.tcl -mode pipe -nocompress` (what nmrDraw's
//!   `-resample` runs through `resampleNMR.com`): the mask as above, then
//!   the input times the mask (`addNMR -mult`: an `f32` product, header
//!   from the input with `FDSCALEFLAG` cleared).
//!
//! Byte-for-byte parity with `nusExpand.tcl`, `nusCompress.tcl` and `addNMR`
//! is checked in `tests/nus_reference.rs`.

use std::collections::HashMap;
use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};

use spex_core::fdata::{
    ByteOrder, FD2DPHASE, FDATA_BYTES, FDCUBEFLAG, FDDIMCOUNT, FDF3SIZE, FDF4SIZE, FDFILECOUNT,
    FDPIPEFLAG, FDSCALEFLAG, FDSIZE, FDSPECNUM, FdataHeader, PhysicalAxis, dim_indices,
};

use super::expand::{Combine, write_staged};
use super::schedule::{Schedule, parse_schedule};
use crate::ConvError;
use crate::nus::schedule::ScheduleOptions;

/// `nusExpand.tcl`'s options that shape a pipe-mode mask.
#[derive(Debug, Clone, PartialEq)]
pub struct MaskOptions {
    /// `-avg` (default), `-sum`/`-noavg`, `-sqrt`.
    pub combine: Combine,
    /// `-multW`: weights scale the mask.
    pub mult_w: bool,
    /// `-defSign`: 1 or -1.
    pub def_sign: i32,
    /// `-noexpand` clears it: the input is already expanded.
    pub expand: bool,
    /// `-aqORD`: 0 or 1.
    pub aq_ord: u8,
    /// `-qySize -qzSize -qaSize`.
    pub quad: [Option<usize>; 3],
    /// `-yT -zT -aT`.
    pub sizes: [Option<usize>; 3],
}

impl Default for MaskOptions {
    fn default() -> Self {
        MaskOptions {
            combine: Combine::Avg,
            mult_w: false,
            def_sign: 1,
            expand: false,
            aq_ord: 0,
            quad: [None; 3],
            sizes: [None; 3],
        }
    }
}

/// A mask ready to write.
#[derive(Debug, Clone)]
pub struct MaskPlan {
    header: FdataHeader,
    dim_count: usize,
    /// Floats per output vector (`xSize * qxSize`).
    vector: usize,
    /// Quadrature sizes of Y, Z, A.
    quad: [usize; 3],
    /// Output increments of Y, Z, A.
    sizes: [usize; 3],
    /// One value per (Y, Z, A) increment, Y fastest.
    values: Vec<f32>,
}

impl MaskPlan {
    /// The output header (before the per-file fields set by [`write_mask`]).
    pub fn header(&self) -> &FdataHeader {
        &self.header
    }

    /// Output increments of Y, Z, A.
    pub fn sizes(&self) -> [usize; 3] {
        self.sizes
    }

    /// Number of sampled (non-zero) increments.
    pub fn sampled(&self) -> usize {
        self.values.iter().filter(|&&v| v != 0.0).count()
    }
}

fn bad(reason: String) -> ConvError {
    ConvError::Format {
        format: "NUS mask",
        reason,
    }
}

fn core(e: spex_core::CoreError) -> ConvError {
    bad(e.to_string())
}

/// Quadrature size of a header quadrature flag: complex (0) is 2.
fn quad_size(flag: f32) -> usize {
    if flag as i64 == 0 { 2 } else { 1 }
}

/// Header index of a per-dimension parameter of physical `axis`.
fn param(
    h: &FdataHeader,
    axis: PhysicalAxis,
    pick: fn(&spex_core::fdata::DimIndices) -> usize,
) -> Result<usize, ConvError> {
    let code = h.dim_code(axis).map_err(core)?;
    Ok(pick(&dim_indices(code).expect("validated code")))
}

/// `updateOrig` (`fdatap.tcl`): the origin of an axis of `size` points,
/// computed in double precision from the header's single-precision values.
fn update_orig(h: &mut FdataHeader, axis: PhysicalAxis, size: usize) -> Result<(), ConvError> {
    let sw_i = param(h, axis, |d| d.sw)?;
    let obs_i = param(h, axis, |d| d.obs)?;
    let car_i = param(h, axis, |d| d.car)?;
    let mut sw = f64::from(h.get(sw_i));
    let mut obs = f64::from(h.get(obs_i));
    let car = f64::from(h.get(car_i));
    if sw == 0.0 {
        sw = 1.0;
    }
    if obs == 0.0 {
        obs = 1.0;
    }
    let f = size as f64;
    let mid = 1 + size / 2;
    let orig = obs * car - sw * (size as f64 - mid as f64) / f;
    h.set(param(h, axis, |d| d.center)?, mid as f32);
    h.set(param(h, axis, |d| d.orig)?, orig as f32);
    Ok(())
}

/// Plans a mask for data with header `input` (the first plane's, for a
/// plane series) and `schedule`, as `nusExpand.tcl -mask -mode pipe` does.
pub fn plan_mask(
    input: &FdataHeader,
    schedule: &Schedule,
    opts: &MaskOptions,
) -> Result<MaskPlan, ConvError> {
    let h = input;
    let hdr_dims = h.dim_count();
    let dims = schedule.dim_count;
    let nd = dims - 1;

    // getSampleParmPipe.
    let x_size = h.get(FDSIZE) as usize;
    let mut y_in = h.get(FDSPECNUM) as usize;
    let z_in = h.get(FDF3SIZE) as usize;
    let a_in = h.get(FDF4SIZE) as usize;
    if hdr_dims >= 3 {
        y_in *= z_in;
    }
    if hdr_dims >= 4 {
        y_in *= a_in;
    }
    let qflag = |axis| -> Result<f32, ConvError> { Ok(h.get(param(h, axis, |d| d.quad_flag)?)) };
    let apod =
        |axis| -> Result<usize, ConvError> { Ok(h.get(param(h, axis, |d| d.apod)?) as usize) };
    let xq = quad_size(qflag(PhysicalAxis::X)?);
    let yq = quad_size(qflag(PhysicalAxis::Y)?);
    let (qx, mut qy) = match (xq, yq) {
        (2, 2) => (2, 2),
        (1, 1) => (1, 1),
        _ => (2, 1),
    };
    if let Some(q) = opts.quad[0] {
        qy = q;
    }
    let mut qz = opts.quad[1];
    let mut qa = opts.quad[2];
    if hdr_dims >= 3 && qz.is_none() {
        qz = Some(quad_size(qflag(PhysicalAxis::Z)?));
    }
    if hdr_dims >= 4 && qa.is_none() {
        qa = Some(quad_size(qflag(PhysicalAxis::A)?));
    }
    // getSampleSchedule.
    if dims >= 3 && qz.is_none() {
        qz = Some(2);
    }
    if dims >= 4 && qa.is_none() {
        qa = Some(2);
    }
    let (qz, qa) = (qz.unwrap_or(1), qa.unwrap_or(1));
    let t_apod = [
        apod(PhysicalAxis::Y)?,
        apod(PhysicalAxis::Z)?,
        apod(PhysicalAxis::A)?,
    ];
    let mut sizes = [1usize; 3];
    for k in 0..3 {
        sizes[k] = opts.sizes[k]
            .unwrap_or_else(|| schedule.extent(k).max(1).max(t_apod[k]))
            .max(1);
    }
    if dims < 4 {
        sizes[2] = 1;
    }
    if dims < 3 {
        sizes[1] = 1;
    }
    let [yt, zt, at] = sizes;
    let quad = [qy, qz, qa];

    // Locations of each increment in the schedule.
    let mut locs: HashMap<[i64; 3], Vec<usize>> = HashMap::new();
    for (loc, s) in schedule.samples.iter().enumerate() {
        let mut key = [0i64; 3];
        key[..nd].copy_from_slice(&s.inc[..nd]);
        locs.entry(key).or_default().push(loc);
    }

    // Offsets in the input, for nusExpand.tcl's bad-sample check.
    let vector = x_size * qx;
    let total = qx * x_size * y_in;
    let max_off = total as i64 - vector as i64;
    let block = (x_size * qx * qy * qz * qa) as i64;
    let quad_off = {
        let xs = (x_size * qx) as i64;
        let (qy, qz, qa) = (qy as i64, qz as i64, qa as i64);
        let has = |q: i64| i64::from(q > 1);
        match (opts.aq_ord, dims) {
            (_, 2) => xs * has(qy),
            (0, 3) => xs * qy * has(qz) + xs * has(qy),
            (0, _) => xs * qy * qz * has(qa) + xs * qy * has(qz) + xs * has(qy),
            (_, 3) => xs * qz * has(qy) + xs * has(qz),
            (_, _) => xs * qz * qa * has(qy) + xs * qa * has(qz) + xs * has(qa),
        }
    };

    let mut values = vec![0f32; yt * zt * at];
    for ia in 0..at {
        for iz in 0..zt {
            for iy in 0..yt {
                let mut key = [iy as i64, iz as i64, ia as i64];
                key[nd..].fill(0);
                let list = locs.get(&key).map(Vec::as_slice).unwrap_or(&[]);
                for &loc in list {
                    let base = if opts.expand {
                        loc as i64 * block
                    } else {
                        (iy + iz * yt + ia * yt * zt) as i64 * block
                    };
                    if base + quad_off > max_off {
                        return Err(bad(format!(
                            "sample {} (increment {:?}) lies beyond the {y_in} input vectors",
                            loc + 1,
                            &key[..nd]
                        )));
                    }
                }
                let one = |loc: usize| -> f32 {
                    let w = schedule.samples[loc].weight;
                    match (w == 0.0, opts.mult_w) {
                        (true, _) => 0.0,
                        (false, true) => w as f32,
                        (false, false) => 1.0,
                    }
                };
                let mut v = match (list, opts.combine) {
                    ([], _) => 0.0,
                    (l, Combine::Avg) => one(*l.last().unwrap()),
                    ([loc], _) => one(*loc),
                    (l, _) => l.iter().map(|&loc| one(loc)).sum(),
                };
                if opts.combine == Combine::Sqrt {
                    v = v.powf(0.5);
                }
                if opts.def_sign < 0 {
                    v = -v;
                }
                values[(ia * zt + iz) * yt + iy] = v;
            }
        }
    }

    // setOutputHdrPipe (the per-file fields are set in write_mask).
    let mut out = input.clone();
    out.set(FDDIMCOUNT, dims as f32);
    out.set(FDSPECNUM, (qy * yt) as f32);
    out.set(param(&out, PhysicalAxis::Y, |d| d.apod)?, yt as f32);
    let aq2d = h.get(FD2DPHASE) as i64;
    let y_real = aq2d == 0 || (qx == 1 && qy == 1);
    out.set(
        param(&out, PhysicalAxis::Y, |d| d.quad_flag)?,
        if y_real { 1.0 } else { 0.0 },
    );
    update_orig(&mut out, PhysicalAxis::Y, yt)?;
    for (axis, k, size_index) in [
        (PhysicalAxis::Z, 1, FDF3SIZE),
        (PhysicalAxis::A, 2, FDF4SIZE),
    ] {
        if dims > k + 1 {
            out.set(size_index, (quad[k] * sizes[k]) as f32);
            out.set(param(&out, axis, |d| d.apod)?, sizes[k] as f32);
            out.set(
                param(&out, axis, |d| d.quad_flag)?,
                if quad[k] == 1 { 1.0 } else { 0.0 },
            );
            update_orig(&mut out, axis, sizes[k])?;
        }
    }

    Ok(MaskPlan {
        header: out,
        dim_count: dims,
        vector,
        quad,
        sizes,
        values,
    })
}

/// Number of `%` fields in an output name (`getFmtCount`).
pub fn fmt_count(name: &str) -> usize {
    let mut n = 0;
    let mut chars = name.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '%' {
            if chars.peek() == Some(&'%') {
                chars.next();
            } else {
                n += 1;
            }
        }
    }
    n
}

/// Tcl `format` of a file name with integer fields (`%d`, `%03d`, ...).
pub fn format_name(name: &str, args: &[usize]) -> Result<String, ConvError> {
    let mut out = String::new();
    let mut args = args.iter();
    let mut chars = name.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '%' {
            out.push(c);
            continue;
        }
        if chars.peek() == Some(&'%') {
            chars.next();
            out.push('%');
            continue;
        }
        let zero = chars.peek() == Some(&'0');
        let mut digits = String::new();
        while let Some(d) = chars.peek().filter(|d| d.is_ascii_digit()) {
            digits.push(*d);
            chars.next();
        }
        if chars.next() != Some('d') {
            return Err(bad(format!("{name}: only %d fields are supported")));
        }
        let width: usize = digits.parse().unwrap_or(0);
        let v = args
            .next()
            .ok_or_else(|| bad(format!("{name}: too many % fields")))?;
        if zero {
            out.push_str(&format!("{v:0width$}"));
        } else {
            out.push_str(&format!("{v:width$}"));
        }
    }
    Ok(out)
}

/// One file of a written mask: the `format` arguments of its name, and its
/// path.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MaskFile {
    pub args: Vec<usize>,
    pub path: PathBuf,
}

/// Writes a planned mask to `out` (a file name or a `%` template, relative
/// to `cwd`), one plane per file for a 3D template (`initOutputPlane`).
/// Each file goes through a staging file that is renamed into place;
/// missing directories are created. Returns the files in write order.
pub fn write_mask(plan: &MaskPlan, cwd: &Path, out: &str) -> Result<Vec<MaskFile>, ConvError> {
    let fmt = fmt_count(out);
    let dims = plan.dim_count;
    let [qy, qz, qa] = plan.quad;
    let [yt, zt, at] = plan.sizes;
    let (pipe, cube, files) = match (dims, fmt) {
        (4, 2) => (0, 0, qz * zt * qa * at),
        (4, 1) => (0, 1, qa * at),
        (4, _) | (3, 0) => (1, 0, 1),
        (3, 1) => (0, 0, qz * zt),
        _ => (0, 0, 1),
    };
    let mut header = plan.header.clone();
    header.set(FDPIPEFLAG, pipe as f32);
    header.set(FDCUBEFLAG, cube as f32);
    header.set(FDFILECOUNT, files as f32);
    let header_bytes = header.to_bytes_in(ByteOrder::Little);

    // Group planes into files, in nusExpand.tcl's order.
    // (format arguments, (Z, A) increments of its planes) per file.
    type FileGroup = (Vec<usize>, Vec<(usize, usize)>);
    let mut groups: Vec<FileGroup> = Vec::new();
    let mut iia = 0;
    for ia in 0..at {
        for _iaq in 0..qa {
            iia += 1;
            let mut iiz = 0;
            for iz in 0..zt {
                for _izq in 0..qz {
                    iiz += 1;
                    let (args, new) = match (dims, fmt) {
                        (4, 2) => (vec![iia, iiz], true),
                        (4, 1) => (vec![iia], iiz == 1),
                        (3, 1) => (vec![iiz], true),
                        _ => (vec![], iiz == 1 && iia == 1),
                    };
                    if new || groups.is_empty() {
                        groups.push((args, Vec::new()));
                    }
                    groups.last_mut().unwrap().1.push((iz, ia));
                }
            }
        }
    }

    let mut written = Vec::with_capacity(groups.len());
    for (args, planes) in groups {
        let name = format_name(out, &args)?;
        let path = cwd.join(&name);
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| ConvError::io(parent, e))?;
        }
        write_staged(&path, |w| {
            let io = |e| ConvError::io(&path, e);
            w.write_all(&header_bytes).map_err(io)?;
            let mut row = Vec::with_capacity(plan.vector * 4);
            for &(iz, ia) in &planes {
                for iy in 0..yt {
                    let v = plan.values[(ia * zt + iz) * yt + iy].to_le_bytes();
                    row.clear();
                    for _ in 0..plan.vector {
                        row.extend_from_slice(&v);
                    }
                    for _ in 0..qy {
                        w.write_all(&row).map_err(io)?;
                    }
                }
            }
            Ok(())
        })?;
        written.push(MaskFile { args, path });
    }
    Ok(written)
}

/// Reads the 2,048-byte header of an NMRPipe file (the first file of a
/// `%` template).
pub fn read_header(path: &Path) -> Result<FdataHeader, ConvError> {
    let mut f = File::open(path).map_err(|e| ConvError::io(path, e))?;
    let mut buf = vec![0u8; FDATA_BYTES];
    f.read_exact(&mut buf).map_err(|e| ConvError::io(path, e))?;
    FdataHeader::parse(&buf).map_err(core)
}

/// The first file of `name` (`[format $name 1 1]`).
pub fn first_file(name: &str) -> Result<String, ConvError> {
    format_name(name, &vec![1; fmt_count(name)])
}

/// What `nusCompress.tcl -nocompress` needs.
#[derive(Debug, Clone, PartialEq)]
pub struct ResampleRequest {
    /// `-in`: the uniform time-domain data (file or `%` template).
    pub input: String,
    /// `-sample`: the schedule file.
    pub sample: String,
    /// `-out`; `None` is `Auto` (`nus.fid`, or `nus.ft1` after an X FT).
    pub out: Option<String>,
    /// `-mask`; `None` is `Auto` (`mask<.ext>`, or `mask/<name>` for a
    /// template).
    pub mask: Option<String>,
    /// Schedule options passed through `-nusArgs`.
    pub schedule: ScheduleOptions,
    /// Mask options passed through `-nusArgs`.
    pub mask_opts: MaskOptions,
}

/// The files [`resample`] wrote.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Resampled {
    pub out: String,
    pub mask: String,
    pub out_files: Vec<PathBuf>,
    pub mask_files: Vec<PathBuf>,
    /// Number of sampled increments.
    pub sampled: usize,
    /// Samples in the schedule (`nusCompress.tcl`'s Sample Count).
    pub sample_count: usize,
    /// The sampling profile `nusExpand.tcl` leaves in the working
    /// directory (`profY.dat`, `profYZ.dat`), when one is written.
    pub profile: Option<PathBuf>,
}

/// `nusCompress.tcl -mode pipe -nocompress`, with names relative to `cwd`.
pub fn resample(cwd: &Path, req: &ResampleRequest) -> Result<Resampled, ConvError> {
    let first = cwd.join(first_file(&req.input)?);
    let header = read_header(&first)?;
    let fmt = fmt_count(&req.input);
    let out = match &req.out {
        Some(o) => o.clone(),
        None => {
            let ft = param(&header, PhysicalAxis::X, |d| d.ft_flag)?;
            if header.get(ft) as i64 != 0 {
                "nus.ft1".into()
            } else {
                "nus.fid".into()
            }
        }
    };
    let mask = match &req.mask {
        Some(m) => m.clone(),
        None if fmt == 0 => {
            let ext = Path::new(&req.input)
                .extension()
                .map(|e| format!(".{}", e.to_string_lossy()))
                .unwrap_or_default();
            format!("mask{ext}")
        }
        None => {
            let tail = Path::new(&req.input)
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            format!("mask/{tail}")
        }
    };
    if req.input.eq_ignore_ascii_case(&out) || mask == req.input || out == mask {
        return Err(bad(format!(
            "in-place processing is not allowed (in {}, out {out}, mask {mask})",
            req.input
        )));
    }
    let text = std::fs::read_to_string(cwd.join(&req.sample))
        .map_err(|e| ConvError::io(cwd.join(&req.sample), e))?;
    let schedule = parse_schedule(&text, &req.schedule)?;
    let plan = plan_mask(&header, &schedule, &req.mask_opts)?;
    let mask_files = write_mask(&plan, cwd, &mask)?;
    // nusExpand.tcl, which makes the mask, writes its sampling kernel too.
    let profile = match super::report::sampling_profile(&header, &schedule, plan.sizes())? {
        Some(p) => {
            let path = cwd.join(p.name);
            write_staged(&path, |w| {
                w.write_all(&p.bytes).map_err(|e| ConvError::io(&path, e))
            })?;
            Some(path)
        }
        None => None,
    };

    let mut out_files = Vec::with_capacity(mask_files.len());
    for mf in &mask_files {
        let src = cwd.join(format_name(&req.input, &mf.args)?);
        let dst = cwd.join(format_name(&out, &mf.args)?);
        multiply(&src, &mf.path, &dst)?;
        out_files.push(dst);
    }
    Ok(Resampled {
        out,
        mask,
        out_files,
        mask_files: mask_files.into_iter().map(|m| m.path).collect(),
        sampled: plan.sampled(),
        sample_count: schedule.samples.len(),
        profile,
    })
}

/// `addNMR -in1 a -in2 b -mult -out dst` for one file: the `f32` product of
/// the data, with `a`'s header and `FDSCALEFLAG` set to 0.
pub fn multiply(a: &Path, b: &Path, dst: &Path) -> Result<(), ConvError> {
    let read = |p: &Path| std::fs::read(p).map_err(|e| ConvError::io(p, e));
    let (da, db) = (read(a)?, read(b)?);
    if da.len() != db.len() || da.len() < FDATA_BYTES {
        return Err(bad(format!(
            "{} ({} bytes) and {} ({} bytes) differ in size",
            a.display(),
            da.len(),
            b.display(),
            db.len()
        )));
    }
    let mut ha = FdataHeader::parse(&da).map_err(core)?;
    let hb = FdataHeader::parse(&db).map_err(core)?;
    let (oa, ob) = (ha.byte_order(), hb.byte_order());
    ha.set(FDSCALEFLAG, 0.0);
    if let Some(parent) = dst.parent() {
        std::fs::create_dir_all(parent).map_err(|e| ConvError::io(parent, e))?;
    }
    write_staged(dst, |w| {
        let io = |e| ConvError::io(dst, e);
        w.write_all(&ha.to_bytes()).map_err(io)?;
        let mut buf = Vec::with_capacity(da.len() - FDATA_BYTES);
        let (xs, ys) = (
            da[FDATA_BYTES..].as_chunks::<4>().0,
            db[FDATA_BYTES..].as_chunks::<4>().0,
        );
        for (x, y) in xs.iter().zip(ys) {
            let p = oa.read_f32(*x) * ob.read_f32(*y);
            buf.extend_from_slice(&oa.write_f32(p));
        }
        w.write_all(&buf).map_err(io)
    })
}

/// The schedule nmrDraw writes for `-resample` when there is none
/// (`fakeNUS.com -nus 1.0 -in <input>`): every increment, from the input's
/// dimension count and `NDAPOD` sizes.
pub fn uniform_schedule_for(header: &FdataHeader) -> Result<String, ConvError> {
    let dims = header.dim_count();
    let mut sizes = [0usize; 3];
    for (k, axis) in [PhysicalAxis::Y, PhysicalAxis::Z, PhysicalAxis::A]
        .into_iter()
        .enumerate()
        .take(dims.saturating_sub(1))
    {
        sizes[k] = header.get(param(header, axis, |d| d.apod)?) as usize;
    }
    Ok(super::schedule::uniform_schedule(dims, sizes))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_and_fields() {
        assert_eq!(fmt_count("fid/test%03d.fid"), 1);
        assert_eq!(fmt_count("a%%b.fid"), 0);
        assert_eq!(fmt_count("fid/test%02d%03d.fid"), 2);
        assert_eq!(format_name("m/t%03d.fid", &[7]).unwrap(), "m/t007.fid");
        assert_eq!(format_name("t%02d%03d", &[1, 12]).unwrap(), "t01012");
        assert_eq!(format_name("t%d", &[12]).unwrap(), "t12");
        assert!(format_name("t%s", &[1]).is_err());
        assert_eq!(first_file("x%03d.fid").unwrap(), "x001.fid");
    }

    /// A 2D complex FID header: 4 complex X points, 3 complex Y increments.
    fn fid_2d() -> FdataHeader {
        let mut h = FdataHeader::new(2).unwrap();
        h.set(FDSIZE, 4.0);
        h.set(FDSPECNUM, 6.0);
        h.set(FD2DPHASE, 2.0);
        for code in [2u8, 1] {
            let d = dim_indices(code).unwrap();
            h.set(d.quad_flag, 0.0);
            h.set(d.sw, 1000.0);
            h.set(d.obs, 100.0);
            h.set(d.car, 4.7);
        }
        h.set(dim_indices(1).unwrap().apod, 3.0);
        h
    }

    #[test]
    fn mask_marks_sampled_rows_and_combines_duplicates() {
        let h = fid_2d();
        let sched = Schedule::from_rows(&[vec![0], vec![2], vec![2]]).unwrap();
        let plan = plan_mask(&h, &sched, &MaskOptions::default()).unwrap();
        assert_eq!(plan.values, vec![1.0, 0.0, 1.0]);
        assert_eq!(plan.sampled(), 2);
        let sum = MaskOptions {
            combine: Combine::Sum,
            def_sign: -1,
            ..Default::default()
        };
        let plan = plan_mask(&h, &sched, &sum).unwrap();
        assert_eq!(plan.values, vec![-1.0, -0.0, -2.0]);

        // A schedule beyond the data is refused.
        let far = Schedule::from_rows(&[vec![5]]).unwrap();
        assert!(plan_mask(&h, &far, &MaskOptions::default()).is_err());
    }

    #[test]
    fn resample_zeroes_unsampled_rows() {
        let dir = std::env::temp_dir().join(format!("spex-nus-resample-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let h = fid_2d();
        let mut bytes = h.to_bytes().to_vec();
        for i in 0..(8 * 6) {
            bytes.extend_from_slice(&(i as f32 - 20.0).to_le_bytes());
        }
        std::fs::write(dir.join("test.fid"), &bytes).unwrap();
        std::fs::write(dir.join("sched"), "0\n2\n").unwrap();
        let req = ResampleRequest {
            input: "test.fid".into(),
            sample: "sched".into(),
            out: None,
            mask: None,
            schedule: ScheduleOptions::default(),
            mask_opts: MaskOptions::default(),
        };
        let r = resample(&dir, &req).unwrap();
        assert_eq!((r.out.as_str(), r.mask.as_str()), ("nus.fid", "mask.fid"));
        let out = std::fs::read(dir.join("nus.fid")).unwrap();
        let vals: Vec<f32> = out[FDATA_BYTES..]
            .chunks(4)
            .map(|c| f32::from_le_bytes(c.try_into().unwrap()))
            .collect();
        // Rows 2 and 3 (increment 1) are zero; -0.0 where the input was negative.
        assert!(vals[16..32].iter().all(|v| *v == 0.0));
        assert!(vals[16].is_sign_negative());
        assert_eq!(vals[0], -20.0);
        assert_eq!(vals[47], 27.0);
        let oh = FdataHeader::parse(&out).unwrap();
        assert_eq!(oh.get(FDSCALEFLAG), 0.0);
        assert!(
            resample(
                &dir,
                &ResampleRequest {
                    out: Some("test.fid".into()),
                    ..req
                }
            )
            .is_err()
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn uniform_schedule_from_header() {
        assert_eq!(
            uniform_schedule_for(&fid_2d()).unwrap(),
            "    0\n    1\n    2\n"
        );
    }
}
