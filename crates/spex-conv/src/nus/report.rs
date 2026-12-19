//! What a resample writes besides the data (`P1-32`, nmrDraw probes of
//! 2026-12-19):
//!
//! - [`compress_report`]: `nusCompress.tcl`'s verbose report. nmrDraw's
//!   `-resample` start-up runs `resampleNMR.com` with its error output in
//!   `resample.log`, which holds `resampleNMR.com`'s four lines
//!   ([`resample_log`]) and this report.
//! - [`sampling_profile`]: the sampling kernel `nusExpand.tcl` writes on
//!   every run (`-prof Auto`: `profY.dat` for 2D data, `profYZ.dat` for 3D)
//!   in its working directory. `nusCompress.tcl -nocompress` makes its mask
//!   with `nusExpand.tcl`, so a resample leaves one beside the data. It is a
//!   real time-domain NMRPipe file with one point per indirect increment:
//!   1.0 where the schedule samples it, 0.0 elsewhere.
//!
//! The profile's header is NMRPipe's `buildHdr` from the input's indirect
//! axes (label, SW, OBS, CAR), then `FDMIN 1`, `FDMAX 1`, `FDSCALEFLAG 1`
//! (the weights' range, 1 with no `-wLoc`). `bruk2pipe` builds the same
//! header from the same `-xN -xT -xMODE Real -xSW …` options, which is how
//! the `SPEX_NMRPIPE=1` test checks it (`tests/nus_reference.rs`).

use spex_core::fdata::{
    FDATA_BYTES, FDF3SIZE, FDF4SIZE, FDFILECOUNT, FDFLTFORMAT, FDMAX, FDMIN, FDQUADFLAG,
    FDSCALEFLAG, FDSIZE, FDSPECNUM, FdataHeader, PhysicalAxis, dim_indices,
};

use super::schedule::Schedule;
use crate::ConvError;

/// `nusCompress.tcl`'s version, which its report prints.
pub const NUS_COMPRESS_VERSION: &str = "2020.311.09.12";

/// `FDREALSIZE`: valid real points along X.
const FDREALSIZE: usize = 97;
/// `FD2DVIRGIN`.
const FD2DVIRGIN: usize = 399;
/// `NDTDSIZE` of F2 and F1 (time-domain size).
const FDF2TDSIZE: usize = 386;
const FDF1TDSIZE: usize = 387;

fn bad(reason: String) -> ConvError {
    ConvError::Format {
        format: "NUS resample report",
        reason,
    }
}

fn core(e: spex_core::CoreError) -> ConvError {
    bad(e.to_string())
}

/// NMRPipe's binary type as its Tcl scripts print it (`getNMRBinType`):
/// `$NMRBINTYPE`, else `$BINTYPE`, else `fallback`.
pub fn nmr_bin_type(fallback: &str) -> String {
    ["NMRBINTYPE", "BINTYPE"]
        .iter()
        .find_map(|k| std::env::var(k).ok().filter(|v| !v.is_empty()))
        .unwrap_or_else(|| fallback.to_string())
}

/// The names in `nusCompress.tcl -nocompress`'s report, as given.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CompressNames<'a> {
    pub input: &'a str,
    pub sample: &'a str,
    pub out: &'a str,
    pub mask: &'a str,
    /// `getNMRBinType`'s answer.
    pub bin_type: &'a str,
}

/// `nusCompress.tcl -mode pipe -nocompress -verb`'s error output for input
/// with header `h` (the first file's) and a schedule of `sample_count`
/// samples: a blank line, the report, and the blank line it ends with.
pub fn compress_report(
    h: &FdataHeader,
    names: &CompressNames,
    sample_count: usize,
) -> Result<String, ConvError> {
    let dims = h.dim_count();
    let xq = dim_indices(h.dim_code(PhysicalAxis::X).map_err(core)?)
        .expect("validated")
        .quad_flag;
    let q_size = if h.get(xq) as i64 == 0 { 2 } else { 1 };
    let x_size = h.get(FDSIZE) as usize;
    let y_size = if dims >= 2 {
        h.get(FDSPECNUM) as usize
    } else {
        1
    };
    let z_size = if dims >= 3 {
        h.get(FDF3SIZE) as usize
    } else {
        1
    };
    let a_size = if dims >= 4 {
        h.get(FDF4SIZE) as usize
    } else {
        1
    };
    let qq = 1usize << dims.saturating_sub(1).min(3);
    let mut r = String::from("\n");
    let mut line = |key: &str, value: &dyn std::fmt::Display| {
        r.push_str(&format!("NUS Compress. {key:<21}{value}\n"));
    };
    line("Version:", &NUS_COMPRESS_VERSION);
    line("Binary Type:", &names.bin_type);
    line("Sampling Schedule:", &names.sample);
    line("Sample Count:", &sample_count);
    line("Input Mode:", &"pipe");
    line("Input Type:", &"float");
    line("Input Word Size:", &4);
    line("Input Data:", &names.input);
    line("Output Data:", &names.out);
    line("Compress:", &"No");
    line("Output Mask:", &names.mask);
    line("Input Dimensions:", &dims);
    line("Input Quad Size:", &q_size);
    line("Input X-Size:", &x_size);
    if dims >= 2 {
        line("Input Y-Size:", &y_size);
    }
    if dims >= 3 {
        line("Input Z-Size:", &z_size);
    }
    if dims >= 4 {
        line("Input A-Size:", &a_size);
    }
    match dims {
        2 => line("Index Offset:", &"Y: 0"),
        3 => line("Index Offsets:", &"Y: 0 Z: 0"),
        _ => line("Index Offsets:", &"Y: 0 Z: 0 A: 0"),
    }
    line("Input Vector Count:", &(y_size * z_size * a_size));
    line("Output Vector Count:", &(sample_count * qq));
    line("Words Per Sample:", &(x_size * q_size * qq));
    r.push('\n');
    Ok(r)
}

/// `resampleNMR.com`'s error output (verbose), as nmrDraw keeps it in
/// `resample.log`: its four lines around `nusCompress.tcl`'s report.
pub fn resample_log(
    h: &FdataHeader,
    names: &CompressNames,
    sample_count: usize,
) -> Result<String, ConvError> {
    Ok(format!(
        "\nresampleNMR. Input FID:     {}\nresampleNMR. NUS Schedule:  {}\n\
         resampleNMR. Resampled FID: {}\nresampleNMR. Mask Output:   {}\n{}\n",
        names.input,
        names.sample,
        names.out,
        names.mask,
        compress_report(h, names, sample_count)?
    ))
}

/// A sampling profile ready to write.
#[derive(Debug, Clone, PartialEq)]
pub struct Profile {
    /// `profY.dat` (2D data) or `profYZ.dat` (3D data).
    pub name: &'static str,
    /// The whole file: header and data.
    pub bytes: Vec<u8>,
}

/// One axis of a `buildHdr` header: real, time domain.
struct BuildAxis {
    size: usize,
    sw: f32,
    obs: f32,
    car: f32,
    label: String,
}

/// `buildHdr -ndim N -aq2D Real` with every axis `-?MODE Real -?FT Time`
/// and `-?N`/`-?T` the axis size, as NMRPipe builds it (checked against
/// `bruk2pipe`, which shares the builder). Notably NDCENTER is computed from
/// half the size: `(N/2)/2 + 1`, and NDORIG from that centre, in single
/// precision.
fn build_header(axes: &[BuildAxis]) -> Result<FdataHeader, ConvError> {
    let mut h = FdataHeader::new(axes.len()).map_err(core)?;
    // buildHdr writes FDFLTFORMAT as the number 0xEEEEEEEE, not those bits.
    h.set(FDFLTFORMAT, 0xEEEE_EEEEu32 as f32);
    h.set(FDF3SIZE, 1.0);
    h.set(FDF4SIZE, 1.0);
    h.set(FDFILECOUNT, 1.0);
    h.set(FD2DVIRGIN, 1.0);
    h.set(FDQUADFLAG, 1.0);
    for code in 1..=4u8 {
        h.set(dim_indices(code).expect("valid").center, 1.0);
    }
    // Default labels of the dimensions not built.
    for (axis, label) in [
        (PhysicalAxis::Y, "Y"),
        (PhysicalAxis::Z, "Z"),
        (PhysicalAxis::A, "A"),
    ] {
        let code = [2u8, 1, 3, 4][axis.index()];
        let at = dim_indices(code).expect("valid").label;
        let mut word = [0u8; 4];
        word[..label.len()].copy_from_slice(label.as_bytes());
        h.set(at, f32::from_le_bytes(word));
    }
    for (k, a) in axes.iter().enumerate() {
        let axis = PhysicalAxis::from_index(k).expect("at most 4 axes");
        let d = dim_indices([2u8, 1, 3, 4][k]).expect("valid");
        let n = a.size;
        let half = n / 2;
        let center = half / 2 + 1;
        let orig = if half == 0 {
            a.obs * a.car
        } else {
            a.obs * a.car - (a.sw * (half as f32 - center as f32)) / half as f32
        };
        h.set(d.sw, a.sw);
        h.set(d.obs, a.obs);
        h.set(d.car, a.car);
        h.set(d.center, center as f32);
        h.set(d.orig, orig);
        h.set(d.apod, n as f32);
        h.set_label(axis, &a.label).map_err(core)?;
        match k {
            0 => {
                h.set(FDSIZE, n as f32);
                h.set(FDREALSIZE, n as f32);
                h.set(FDF2TDSIZE, n as f32);
            }
            1 => {
                h.set(FDSPECNUM, n as f32);
                h.set(FDF1TDSIZE, n as f32);
            }
            _ => {
                return Err(bad(
                    "sampling profiles of 4D data (profYZA.dat) are not written".into(),
                ));
            }
        }
    }
    Ok(h)
}

/// The sampling profile `nusExpand.tcl` writes for input with header `input`,
/// `schedule`, and the mask's increments `sizes` (Y, Z, A:
/// [`super::pipe::MaskPlan::sizes`]). `None` for 1D data, and for 4D data
/// (`profYZA.dat`), which spex does not write.
pub fn sampling_profile(
    input: &FdataHeader,
    schedule: &Schedule,
    sizes: [usize; 3],
) -> Result<Option<Profile>, ConvError> {
    let dims = schedule.dim_count;
    let (name, axes): (&'static str, &[PhysicalAxis]) = match dims {
        2 => ("profY.dat", &[PhysicalAxis::Y]),
        3 => ("profYZ.dat", &[PhysicalAxis::Y, PhysicalAxis::Z]),
        // 4D NUS is deferred (P1_CLOSEOUT.md §3): no profYZA.dat.
        _ => return Ok(None),
    };
    let mut build = Vec::new();
    for (k, &axis) in axes.iter().enumerate() {
        let d = dim_indices(input.dim_code(axis).map_err(core)?).expect("validated");
        build.push(BuildAxis {
            size: sizes[k],
            sw: input.get(d.sw),
            obs: input.get(d.obs),
            car: input.get(d.car),
            label: input.label(axis).map_err(core)?,
        });
    }
    let mut h = build_header(&build)?;
    h.set(FDMIN, 1.0);
    h.set(FDMAX, 1.0);
    h.set(FDSCALEFLAG, 1.0);
    let (yt, zt) = (sizes[0], if dims >= 3 { sizes[1] } else { 1 });
    let mut values = vec![0f32; yt * zt];
    for s in &schedule.samples {
        let (iy, iz) = (s.inc[0], if dims >= 3 { s.inc[1] } else { 0 });
        if iy >= 0 && iz >= 0 && (iy as usize) < yt && (iz as usize) < zt {
            values[iz as usize * yt + iy as usize] = 1.0;
        }
    }
    let mut bytes = Vec::with_capacity(FDATA_BYTES + values.len() * 4);
    bytes.extend_from_slice(&h.to_bytes());
    for v in values {
        bytes.extend_from_slice(&v.to_le_bytes());
    }
    Ok(Some(Profile { name, bytes }))
}
