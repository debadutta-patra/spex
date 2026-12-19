//! Stand-ins for the `nmrWish` scripts NMRPipe's reconstruction scripts
//! reach (`P1-28`, `docs/specs/P1_NUS.md` §2):
//!
//! - [`add_pipe`]: `addPipe.tcl`, which `ist2D.com`/`ist3D.com` run on
//!   every iteration (`-mult` by the mask interferogram, `-add` to the
//!   running sum). The script writes `-in1`'s header unchanged and the
//!   element-wise `f32` result of the two data blocks. (`addNMR` is not a
//!   byte-equal substitute: it clears `FDSCALEFLAG`.)
//! - [`read_roi`]: `readROI`'s statistics mode, `-vec vEstNoise vMaxAbs`
//!   over a whole real spectrum, which `specStat.com -stat istMaxRes` runs
//!   for IST's default `-istMaxRes Auto`, and the complex region reads of
//!   NMRPipe's plane extraction scripts ([`super::roi`], `P1-31`). Every
//!   other use of `readROI` stays refused.
//!
//! [`est_noise`] is NMRPipe's `vEstNoise` (`getNoise64`), ported from the
//! routine's machine code in `nmrWish` 12.6: a running-mean high-pass, then
//! the 33rd percentile of the absolute values, divided by that percentile
//! of a unit Gaussian's.

use std::io::Write;
use std::path::Path;

use spex_core::fdata::{FDATA_BYTES, FdataHeader};

use super::expand::write_staged;
use crate::ConvError;

fn bad(tool: &'static str, reason: impl Into<String>) -> ConvError {
    ConvError::Format {
        format: tool,
        reason: reason.into(),
    }
}

/// An `addPipe.tcl` operation.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AddOp {
    Add,
    Sub,
    Mult,
    Div,
    Mask,
    IMask,
}

impl AddOp {
    fn apply(self, a: f32, b: f32) -> f32 {
        match self {
            AddOp::Add => a + b,
            AddOp::Sub => a - b,
            AddOp::Mult => a * b,
            // "Option -div sets any divide by zero to zero."
            AddOp::Div => {
                if b == 0.0 {
                    0.0
                } else {
                    a / b
                }
            }
            AddOp::Mask => {
                if b == 0.0 {
                    0.0
                } else {
                    a
                }
            }
            AddOp::IMask => {
                if b == 0.0 {
                    a
                } else {
                    0.0
                }
            }
        }
    }
}

/// `addPipe.tcl -in1 a -in2 b -out c -add|-mult|...` run in `cwd`: `a`'s
/// header, then `a op b` for every data value. Both inputs must be single
/// files of the same size; `-cmult`/`-hmult` are refused.
pub fn add_pipe(args: &[String], cwd: &Path) -> Result<(), ConvError> {
    const T: &str = "addPipe.tcl arguments";
    let mut in1 = "A.dat".to_string();
    let mut in2 = "B.dat".to_string();
    let mut out = "C.dat".to_string();
    // The script checks the flags in this order; the last match wins.
    let mut op = AddOp::Add;
    let mut ops = Vec::new();
    let mut i = 0;
    while i < args.len() {
        let a = args[i].as_str();
        let value = || {
            args.get(i + 1)
                .cloned()
                .ok_or_else(|| bad(T, format!("{a} needs a value")))
        };
        match a {
            "-in1" => in1 = value()?,
            "-in2" => in2 = value()?,
            "-out" => out = value()?,
            "-nThread" => {
                value()?;
            }
            "-mult" | "-mul" | "-add" | "-sum" | "-sub" | "-dif" | "-div" | "-mask" | "-imask" => {
                ops.push(a);
                i += 1;
                continue;
            }
            "-cmult" | "-hmult" => {
                return Err(bad(T, format!("{a} is not implemented by spex-nus")));
            }
            _ => return Err(bad(T, format!("option {a:?} is not supported by spex-nus"))),
        }
        i += 2;
    }
    for (flags, o) in [
        (&["-mult", "-mul"][..], AddOp::Mult),
        (&["-add", "-sum"], AddOp::Add),
        (&["-sub", "-dif"], AddOp::Sub),
        (&["-div"], AddOp::Div),
        (&["-mask"], AddOp::Mask),
        (&["-imask"], AddOp::IMask),
    ] {
        if flags.iter().any(|f| ops.contains(f)) {
            op = o;
        }
    }
    let (p1, p2, po) = (cwd.join(&in1), cwd.join(&in2), cwd.join(&out));
    combine_files(&p1, &p2, &po, op)
}

/// `a op b` into `dst` with `a`'s header bytes.
pub fn combine_files(a: &Path, b: &Path, dst: &Path, op: AddOp) -> Result<(), ConvError> {
    const T: &str = "addPipe.tcl input";
    let read = |p: &Path| std::fs::read(p).map_err(|e| ConvError::io(p, e));
    let (da, db) = (read(a)?, read(b)?);
    if da.len() < FDATA_BYTES || db.len() < FDATA_BYTES {
        return Err(bad(T, "input shorter than an NMRPipe header"));
    }
    if da.len() != db.len() {
        return Err(bad(
            T,
            format!(
                "{} ({} bytes) and {} ({} bytes) differ in size",
                a.display(),
                da.len(),
                b.display(),
                db.len()
            ),
        ));
    }
    let ha = FdataHeader::parse(&da).map_err(|e| bad(T, e.to_string()))?;
    let hb = FdataHeader::parse(&db).map_err(|e| bad(T, e.to_string()))?;
    let (oa, ob) = (ha.byte_order(), hb.byte_order());
    if let Some(parent) = dst.parent() {
        std::fs::create_dir_all(parent).map_err(|e| ConvError::io(parent, e))?;
    }
    write_staged(dst, |w| {
        let io = |e| ConvError::io(dst, e);
        w.write_all(&da[..FDATA_BYTES]).map_err(io)?;
        let mut buf = Vec::with_capacity(da.len() - FDATA_BYTES);
        let (xs, ys) = (
            da[FDATA_BYTES..].as_chunks::<4>().0,
            db[FDATA_BYTES..].as_chunks::<4>().0,
        );
        for (x, y) in xs.iter().zip(ys) {
            buf.extend_from_slice(&oa.write_f32(op.apply(oa.read_f32(*x), ob.read_f32(*y))));
        }
        w.write_all(&buf).map_err(io)
    })
}

/// `nCenter64`: each value minus the mean of a window of `nw` points on
/// each side, with NMRPipe's own edge handling (the first `nw` means sum
/// `nw + i` points but divide by `nw + i + 1`). Sums are sequential `f32`.
fn n_center(v: &[f32], nw: usize) -> Vec<f32> {
    let n = v.len();
    if nw == 0 || n < 2 * nw + 1 {
        // Not reached by real spectra; NMRPipe reads out of bounds here.
        let mean = v.iter().fold(0f32, |s, x| s + x) / n.max(1) as f32;
        return v.iter().map(|x| x - mean).collect();
    }
    let sum = |r: std::ops::Range<usize>| v[r].iter().fold(0f32, |s, x| s + x);
    let mut out = vec![0f32; n];
    for i in 0..nw {
        out[i] = v[i] - sum(0..nw + i) / (nw + i + 1) as f32;
    }
    let full = (2 * nw + 1) as f32;
    for i in nw..n - nw {
        out[i] = v[i] - sum(i - nw..i + nw + 1) / full;
    }
    for i in n - nw..n {
        out[i] = v[i] - sum(i - nw..n) / (n - (i - nw)) as f32;
    }
    out
}

/// `getNoise64`'s Gaussian factor for fraction `frac`: the first `x` (in
/// `f32` steps of 0.01) where `P(|Z| < x)` of a unit Gaussian, summed in
/// steps of 0.01 from 0, reaches `min(frac, 1)`.
fn dev_num(frac: f32) -> f32 {
    let target = 1f32.min(frac);
    let (mut x, mut sum) = (0f32, 0f32);
    for _ in 0..500 {
        let xd = f64::from(x);
        let t = (-0.5 * xd * xd).exp() * 0.007_978_962_734_341_621;
        sum = (f64::from(sum) + t) as f32;
        if sum >= target {
            break;
        }
        x += 0.01;
    }
    x
}

/// NMRPipe's `vEstNoise`: an estimate of the noise standard deviation of
/// `v` (in `readROI`, the whole region as one vector).
pub fn est_noise(v: &[f32]) -> f32 {
    if v.is_empty() {
        return 0.0;
    }
    let nw = if v.len() >= 4097 { 8 } else { 4 };
    let eps = 1e-16f64 as f32;
    let mut work: Vec<f32> = n_center(v, nw)
        .into_iter()
        .filter(|&x| x < -eps || x > eps)
        .collect();
    if work.is_empty() {
        return 0.0;
    }
    work.sort_unstable_by(|a, b| a.abs().total_cmp(&b.abs()));
    let frac = 0.33f32;
    let dev = dev_num(frac);
    if dev <= 0.0 {
        return 0.0;
    }
    let idx = ((work.len() as f32 * frac) as usize).min(work.len() - 1);
    (work[idx] / dev).abs()
}

/// NMRPipe's `vMaxAbs`.
pub fn max_abs(v: &[f32]) -> f32 {
    v.iter()
        .fold(0f32, |m, x| if x.abs() > m { x.abs() } else { m })
}

/// Tcl 8.4's `puts` of a double (`tcl_precision` 12): `%.12g`, with `.0`
/// added when the result looks like an integer.
pub fn tcl84_double(v: f64) -> String {
    if !v.is_finite() {
        return if v.is_nan() {
            "NaN".into()
        } else if v > 0.0 {
            "Inf".into()
        } else {
            "-Inf".into()
        };
    }
    let s = fmt_g(v, 12);
    if s.contains(['.', 'e', 'n', 'i']) {
        s
    } else {
        format!("{s}.0")
    }
}

/// C's `%.{p}g`.
fn fmt_g(v: f64, p: usize) -> String {
    if v == 0.0 {
        return if v.is_sign_negative() { "-0" } else { "0" }.into();
    }
    let e = format!("{:.*e}", p - 1, v);
    let (mant, exp) = e.split_once('e').expect("exponent");
    let exp: i32 = exp.parse().expect("exponent");
    if exp < -4 || exp >= p as i32 {
        let mant = trim_zeros(mant);
        let sign = if exp < 0 { '-' } else { '+' };
        format!("{mant}e{sign}{:02}", exp.abs())
    } else {
        let decimals = (p as i32 - 1 - exp).max(0) as usize;
        trim_zeros(&format!("{v:.decimals$}")).to_string()
    }
}

fn trim_zeros(s: &str) -> &str {
    if s.contains('.') {
        s.trim_end_matches('0').trim_end_matches('.')
    } else {
        s
    }
}

/// `readROI ... -vec vEstNoise|vMaxAbs ...` run in `cwd`, as
/// `specStat.com` calls it: a whole single-file real spectrum
/// (`-x X_AXIS 0% 100%` and so on, or no region), printing one value per
/// vector function. Anything else is refused.
///
/// A complex region read (`-complex`, as `ext_xy.com`, `ext_xz.com` and
/// `ext_xa.com` make it) goes to [`super::roi`].
pub fn read_roi(args: &[String], cwd: &Path, stdout: &mut dyn Write) -> Result<(), ConvError> {
    const T: &str = "readROI arguments";
    if super::roi::is_region_read(args) {
        let req = super::roi::RoiRead::parse(args)?;
        if req.out == "stdout" {
            return super::roi::read_region(&req, cwd, stdout);
        }
        return Err(bad(
            T,
            format!("-out {}: spex-nus writes regions to stdout only", req.out),
        ));
    }
    let mut input = None;
    let mut ndim = None;
    let mut vecs: Vec<&str> = Vec::new();
    let mut i = 0;
    let mut in_vec = false;
    while i < args.len() {
        let a = args[i].as_str();
        match a {
            "-in" | "-ndim" => {
                let v = args
                    .get(i + 1)
                    .ok_or_else(|| bad(T, format!("{a} needs a value")))?;
                if a == "-in" {
                    input = Some(v.clone());
                } else {
                    ndim = Some(
                        v.parse::<usize>()
                            .map_err(|_| bad(T, format!("-ndim {v:?}")))?,
                    );
                }
                i += 2;
                in_vec = false;
            }
            "-real" | "-silent" | "-noverb" | "-verb" | "-brief" => i += 1,
            "-vec" => {
                in_vec = true;
                i += 1;
            }
            "-x" | "-y" | "-z" | "-a" => {
                let axis = args.get(i + 1).map(String::as_str);
                let (lo, hi) = (
                    args.get(i + 2).map(String::as_str),
                    args.get(i + 3).map(String::as_str),
                );
                let want = format!("{}_AXIS", a[1..].to_ascii_uppercase());
                if axis != Some(want.as_str()) || lo != Some("0%") || hi != Some("100%") {
                    return Err(bad(
                        T,
                        format!(
                            "spex-nus reads only whole spectra (got {a} {axis:?} {lo:?} {hi:?})"
                        ),
                    ));
                }
                i += 4;
            }
            "vEstNoise" | "vMaxAbs" if in_vec => {
                vecs.push(a);
                i += 1;
            }
            _ => {
                return Err(bad(
                    T,
                    format!("{a:?} is not supported by spex-nus (only -vec vEstNoise vMaxAbs)"),
                ));
            }
        }
    }
    let input = input.ok_or_else(|| bad(T, "-in is required"))?;
    if vecs.is_empty() {
        return Err(bad(
            T,
            "spex-nus runs readROI only for -vec vEstNoise/vMaxAbs",
        ));
    }
    if input.contains('%') {
        return Err(bad(T, format!("{input}: spex-nus reads only single files")));
    }
    let path = cwd.join(&input);
    let data = std::fs::read(&path).map_err(|e| ConvError::io(&path, e))?;
    let h = FdataHeader::parse(&data).map_err(|e| bad(T, e.to_string()))?;
    let dims = h.dim_count();
    if ndim.is_some_and(|n| n != dims) {
        return Err(bad(
            T,
            format!("-ndim {ndim:?} but {input} has {dims} dimensions"),
        ));
    }
    let complex = spex_core::fdata::PhysicalAxis::ALL
        .iter()
        .take(dims)
        .any(|&ax| h.is_complex(ax));
    if complex {
        return Err(bad(T, format!("{input}: spex-nus reads only real spectra")));
    }
    let order = h.byte_order();
    let values: Vec<f32> = data[FDATA_BYTES..]
        .as_chunks::<4>()
        .0
        .iter()
        .map(|b| order.read_f32(*b))
        .collect();
    for v in vecs {
        let x = match v {
            "vEstNoise" => est_noise(&values),
            _ => max_abs(&values),
        };
        writeln!(stdout, "{}", tcl84_double(f64::from(x))).map_err(|e| ConvError::io(&path, e))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_like_tcl84() {
        assert_eq!(tcl84_double(1.0), "1.0");
        assert_eq!(tcl84_double(0.5), "0.5");
        assert_eq!(tcl84_double(f64::from(0.1f32)), "0.10000000149");
        assert_eq!(tcl84_double(1.5e-7), "1.5e-07");
        assert_eq!(tcl84_double(123456789012345.0), "1.23456789012e+14");
        assert_eq!(tcl84_double(-2.0), "-2.0");
    }

    #[test]
    fn gaussian_factor() {
        // P(|Z| < x) = 0.33 at x ≈ 0.426, reached in 0.01 steps.
        let d = dev_num(0.33);
        assert!((d - 0.42).abs() < 1e-4, "{d}");
    }

    #[test]
    fn centering_edges() {
        let v: Vec<f32> = (0..20).map(|i| i as f32).collect();
        let c = n_center(&v, 4);
        // First point: sum of v[0..4] = 6 over 5.
        assert_eq!(c[0], 0.0 - 6.0 / 5.0);
        // Middle: symmetric window of a ramp has mean v[i].
        assert_eq!(c[10], 0.0);
        // Last: v[15..20] = 85 over 5.
        assert_eq!(c[19], 19.0 - 85.0 / 5.0);
    }

    #[test]
    fn noise_estimates() {
        assert_eq!(est_noise(&[0.0; 100]), 0.0);
        let v: Vec<f32> = (0..100)
            .map(|i| if i % 2 == 0 { 1.0 } else { -1.0 })
            .collect();
        let n = est_noise(&v);
        // ±1 less the 9-point mean (±1/9), over the 0.42 Gaussian factor.
        assert!((n - (8.0 / 9.0) / 0.42).abs() < 1e-4, "{n}");
    }

    #[test]
    fn add_pipe_keeps_in1_header() {
        let dir = std::env::temp_dir().join(format!("spex-addpipe-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut h = FdataHeader::new(1).unwrap();
        h.set(spex_core::fdata::FDSCALEFLAG, 1.0);
        let mut a = h.to_bytes().to_vec();
        let mut b = FdataHeader::new(1).unwrap().to_bytes().to_vec();
        for (x, y) in [(1.5f32, 2.0f32), (-3.0, 0.0)] {
            a.extend(x.to_le_bytes());
            b.extend(y.to_le_bytes());
        }
        std::fs::write(dir.join("a"), &a).unwrap();
        std::fs::write(dir.join("b"), &b).unwrap();
        let s = |v: &[&str]| v.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        add_pipe(&s(&["-in1", "a", "-in2", "b", "-out", "c", "-mult"]), &dir).unwrap();
        let c = std::fs::read(dir.join("c")).unwrap();
        assert_eq!(c[..FDATA_BYTES], a[..FDATA_BYTES]);
        assert_eq!(f32::from_le_bytes(c[2048..2052].try_into().unwrap()), 3.0);
        assert_eq!(c[2052..2056], (-0.0f32).to_le_bytes());
        add_pipe(&s(&["-in1", "a", "-in2", "b", "-out", "c", "-add"]), &dir).unwrap();
        let c = std::fs::read(dir.join("c")).unwrap();
        assert_eq!(f32::from_le_bytes(c[2048..2052].try_into().unwrap()), 3.5);
        assert!(add_pipe(&s(&["-in1", "a", "-in2", "b", "-cmult"]), &dir).is_err());
        let mut out = Vec::new();
        assert!(read_roi(&s(&["-in", "a", "-vec", "vSum"]), &dir, &mut out).is_err());
        assert!(
            read_roi(
                &s(&["-in", "a", "-vec", "vMaxAbs", "-x", "X_AXIS", "1", "5"]),
                &dir,
                &mut out
            )
            .is_err()
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
