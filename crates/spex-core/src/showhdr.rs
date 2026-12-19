//! The header summary NMRPipe's `showhdr` prints, which nmrDraw's
//! Parameters (`q`) writes into its Information window (`P1-25`).
//!
//! Layout copied from `showhdr` 2026 on the HSQC FID and spectrum and the
//! golden fixtures (`FILE`/`BYTES`/`ORDER` lines, then one column per axis:
//! labels left in 10 characters, the first column right-aligned in 14,
//! the others in 13; floats with 6 decimals, `MIN`/`MAX` as C's `%g`).

use crate::fdata::{
    FD2DPHASE, FDCUBEFLAG, FDDIMORDER1, FDF3SIZE, FDF4SIZE, FDFILECOUNT, FDMAX, FDMIN, FDPIPEFLAG,
    FDQUADFLAG, FDSCALEFLAG, FDSIZE, FDSPECNUM, FDTRANSPOSED, FdataHeader, dim_indices,
};

/// C's `%g` (6 significant digits).
pub fn fmt_g(v: f64) -> String {
    if v == 0.0 {
        return "0".into();
    }
    if !v.is_finite() {
        return if v.is_nan() {
            "nan".into()
        } else if v > 0.0 {
            "inf".into()
        } else {
            "-inf".into()
        };
    }
    let sci = format!("{v:.5e}");
    let (mantissa, exp) = sci.split_once('e').expect("{:e} has an exponent");
    let exp: i32 = exp.parse().expect("integer exponent");
    let trim = |s: &str| -> String {
        if s.contains('.') {
            s.trim_end_matches('0').trim_end_matches('.').to_string()
        } else {
            s.to_string()
        }
    };
    if !(-4..6).contains(&exp) {
        let sign = if exp < 0 { '-' } else { '+' };
        format!("{}e{sign}{:02}", trim(mantissa), exp.abs())
    } else {
        trim(&format!("{v:.*}", (5 - exp) as usize))
    }
}

fn two_d_mode(v: f32) -> String {
    match v as i32 {
        0 => "Magnitude".into(),
        1 => "TPPI".into(),
        2 => "States".into(),
        3 => "Image".into(),
        4 => "Array".into(),
        n => n.to_string(),
    }
}

/// `showhdr`'s text for `h`, read from `file` (`bytes` long; `predicted`
/// is the length the header describes), with showhdr's default header
/// fixes: a file count of 0 reads as 1, an X apodization size of 0 as the
/// X size.
pub fn showhdr_text(h: &FdataHeader, file: &str, bytes: u64, predicted: u64) -> String {
    let dims = h.dim_count().clamp(1, 4);
    let mut out = String::new();
    let mode_2d = if dims < 2 {
        "None".to_string()
    } else {
        two_d_mode(h.get(FD2DPHASE))
    };
    let transposed = if h.get(FDTRANSPOSED) != 0.0 {
        "Transposed"
    } else {
        "Not Transposed"
    };
    let complex_word = |flag: f32| if flag == 0.0 { "Complex" } else { "Real" };
    out.push_str(&format!(
        "FILE: {file} DIM: {dims} QUAD: {} 2DMODE: {mode_2d} {transposed}\n",
        complex_word(h.get(FDQUADFLAG))
    ));
    out.push_str(&format!(
        "BYTES: {bytes} PRED: {predicted} MIN: {} MAX: {} VALID: {}\n",
        fmt_g(f64::from(h.get(FDMIN))),
        fmt_g(f64::from(h.get(FDMAX))),
        h.get(FDSCALEFLAG) as i32
    ));
    let codes: Vec<u8> = (0..dims).map(|k| h.get(FDDIMORDER1 + k) as u8).collect();
    let order: Vec<String> = codes.iter().map(|c| c.to_string()).collect();
    let words = if h.get(FDQUADFLAG) == 0.0 { 2 } else { 1 };
    let shape = if dims == 1 {
        format!("{}x{words}", h.get(FDSIZE) as i64)
    } else {
        format!(
            "{}x{}x{words}",
            h.get(FDSIZE) as i64,
            h.get(FDSPECNUM) as i64
        )
    };
    let per_plane = dims >= 3 && h.get(FDPIPEFLAG) == 0.0 && h.get(FDCUBEFLAG) == 0.0;
    out.push_str(&format!(
        "ORDER: {} PIPE: {} CUBE: {} FILES: {} {shape}{}\n\n",
        order.join(" "),
        h.get(FDPIPEFLAG) as i32,
        h.get(FDCUBEFLAG) as i32,
        (h.get(FDFILECOUNT) as i32).max(1),
        if per_plane { " 2D Plane" } else { "" }
    ));

    let names = ["X-Axis", "Y-Axis", "Z-Axis", "A-Axis"];
    out.push_str(&" ".repeat(10));
    for name in &names[..dims] {
        out.push_str(&format!("{name:>11}   "));
    }
    out.push_str("\n\n");

    let row = |out: &mut String, label: &str, cells: Vec<String>| {
        out.push_str(&format!("{label:<10}"));
        for (k, c) in cells.iter().enumerate() {
            if k == 0 {
                out.push_str(&format!("{c:>14}"));
            } else {
                out.push_str(&format!("{c:>13}"));
            }
        }
        out.push('\n');
    };
    let idx: Vec<_> = codes.iter().map(|&c| dim_indices(c)).collect();
    let param = |f: &dyn Fn(&crate::fdata::DimIndices) -> String| -> Vec<String> {
        idx.iter()
            .map(|i| i.as_ref().map_or_else(|| "?".to_string(), f))
            .collect()
    };
    let sizes = [FDSIZE, FDSPECNUM, FDF3SIZE, FDF4SIZE];
    row(
        &mut out,
        "DATA SIZE:",
        sizes[..dims]
            .iter()
            .map(|&s| (h.get(s) as i64).to_string())
            .collect(),
    );
    // showhdr's header fix (without `-nofix`): an X apodization size of 0
    // reads as the X size.
    let mut apod = param(&|i| (h.get(i.apod) as i64).to_string());
    if apod.first().is_some_and(|a| a == "0") {
        apod[0] = (h.get(FDSIZE) as i64).to_string();
    }
    row(&mut out, "APOD SIZE:", apod);
    row(
        &mut out,
        "SW Hz:",
        param(&|i| format!("{:.6}", h.get(i.sw))),
    );
    row(
        &mut out,
        "OBS MHz:",
        param(&|i| format!("{:.6}", h.get(i.obs))),
    );
    row(
        &mut out,
        "ORIG Hz:",
        param(&|i| format!("{:.6}", h.get(i.orig))),
    );
    row(
        &mut out,
        "DOMAIN:",
        param(&|i| {
            if h.get(i.ft_flag) != 0.0 {
                "Freq"
            } else {
                "Time"
            }
            .into()
        }),
    );
    row(
        &mut out,
        "MODE:",
        param(&|i| complex_word(h.get(i.quad_flag)).into()),
    );
    let labels: Vec<String> = (0..dims)
        .map(|k| {
            crate::fdata::PhysicalAxis::from_index(k)
                .and_then(|a| h.label(a).ok())
                .unwrap_or_default()
        })
        .collect();
    row(&mut out, "NAME:", labels);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::reader::{MemorySpectrum, encode_file};

    #[test]
    fn g_format_matches_c() {
        for (v, s) in [
            (-857343.0, "-857343"),
            (502373.0, "502373"),
            (-1.87709e6, "-1.87709e+06"),
            (2.3174e8, "2.3174e+08"),
            (-0.997422, "-0.997422"),
            (99.8165, "99.8165"),
            (0.0, "0"),
            (1.5e-5, "1.5e-05"),
            (999999.7, "1e+06"),
        ] {
            assert_eq!(fmt_g(v), s, "{v}");
        }
    }

    #[test]
    fn layout_matches_showhdr() {
        // The golden 2d_real.ft2 as showhdr 2026 prints it.
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../fixtures/golden/2d_real.ft2"
        );
        let bytes = std::fs::read(path).unwrap();
        let len = bytes.len() as u64;
        let s = MemorySpectrum::from_bytes(bytes).unwrap();
        let text = showhdr_text(s.header(), "2d_real.ft2", len, len);
        assert_eq!(
            text,
            "FILE: 2d_real.ft2 DIM: 2 QUAD: Real 2DMODE: States Not Transposed\n\
             BYTES: 34816 PRED: 34816 MIN: -75.3451 MAX: 119.655 VALID: 1\n\
             ORDER: 2 1 PIPE: 0 CUBE: 0 FILES: 1 128x64x1\n\
             \n               X-Axis        Y-Axis   \n\n\
             DATA SIZE:           128           64\n\
             APOD SIZE:           128            0\n\
             SW Hz:       4800.000000  2400.000000\n\
             OBS MHz:      800.130005    81.080002\n\
             ORIG Hz:     4800.779785  8513.400391\n\
             DOMAIN:             Freq         Freq\n\
             MODE:               Real         Real\n\
             NAME:                 HN          N15\n"
        );
    }

    #[test]
    fn one_d_has_no_2d_mode() {
        let mut h = FdataHeader::new(1).unwrap();
        h.set(FDSIZE, 4.0);
        let bytes = encode_file(&h, &[0.0; 4]).unwrap();
        let text = showhdr_text(&h, "a.ft1", bytes.len() as u64, bytes.len() as u64);
        assert!(
            text.starts_with("FILE: a.ft1 DIM: 1 QUAD: Real 2DMODE: None"),
            "{text}"
        );
        assert!(
            text.contains("FILES: 1 4x1\n\n               X-Axis   \n\n"),
            "{text}"
        );
    }
}
