//! Deterministic `fid.com` renderer.
//!
//! The layout follows the scripts NMRPipe's own `conv.tcl` writes (checked
//! byte-for-byte against NMRPipe 12.6 output in `tests/data/*_ref`): a
//! `#!/bin/csh` header, the converter line, a vendor flag line, then one
//! table row per parameter with cells formatted as `%-6s %14s`.

use std::fmt::Write as _;

use crate::model::{ConversionSpec, VendorOptions};

const AXES: [char; 4] = ['x', 'y', 'z', 'a'];

fn cell(flag: &str, value: &str) -> String {
    format!("{flag:<6} {value:>14}")
}

fn row(out: &mut String, cells: &[String]) {
    out.push_str("  ");
    out.push_str(&cells.join("  "));
    out.push_str("  \\\n");
}

/// Renders `spec` as a `fid.com` script. The same spec always yields the
/// same bytes.
pub fn emit_fid_com(spec: &ConversionSpec) -> String {
    let mut out = String::from("#!/bin/csh\n\n");

    if let Some(nus) = &spec.nus {
        let how = if spec.input.ends_with("ser_full") {
            "spex expands ./ser into ./ser_full (zeros where not sampled) before this script runs"
        } else {
            "data is converted unexpanded"
        };
        let _ = writeln!(
            out,
            "# NUS: {} sampled increments over {} indirect dimension(s); {how}.\n",
            nus.sample_count(),
            nus.dim_count()
        );
    }

    let _ = writeln!(out, "{} -verb -in {} \\", spec.vendor.program(), spec.input);

    match &spec.options {
        VendorOptions::Bruker(b) => {
            out.push_str("  -bad 0.0 -ext ");
            out.push_str(if b.big_endian { "-noaswap" } else { "-aswap" });
            if let Some(df) = &b.digital_filter {
                let _ = write!(
                    out,
                    " -AMX -decim {} -dspfvs {} -grpdly {}",
                    df.decim, df.dspfvs, df.grpdly
                );
            }
            if b.float64 {
                out.push_str(" -ws 8 -noi2f");
            }
            out.push_str("  \\\n");
        }
        VendorOptions::Varian(v) => {
            out.push_str(" -noaswap ");
            if v.aq_order != 0 {
                let _ = write!(out, "-aqORD {}", v.aq_order);
            }
            out.push_str(" \\\n");
        }
        VendorOptions::Delta(d) => {
            out.push_str(if d.digital_filter {
                "  -df  \\\n"
            } else {
                "  -nodf  \\\n"
            });
        }
    }

    let dims = &spec.dims;
    for name in ["N", "T", "MODE", "SW", "OBS", "CAR", "LAB"] {
        let cells: Vec<String> = dims
            .iter()
            .enumerate()
            .map(|(i, d)| {
                let value = match name {
                    "N" => d.n.to_string(),
                    "T" => d.t.to_string(),
                    "MODE" => d.mode.keyword().to_string(),
                    "SW" => format!("{:.3}", d.sw_hz),
                    "OBS" => format!("{:.3}", d.obs_mhz),
                    "CAR" => format!("{:.3}", d.car_ppm),
                    _ => d.label.clone(),
                };
                cell(&format!("-{}{name}", AXES[i]), &value)
            })
            .collect();
        row(&mut out, &cells);
    }

    let mut last = vec![cell("-ndim", &dims.len().to_string())];
    if dims.len() > 1 {
        last.push(cell("-aq2D", spec.aq2d.keyword()));
        last.extend((2..dims.len()).map(|_| " ".repeat(21)));
    }
    row(&mut out, &last);

    if let Some(scale) = spec.scale {
        let _ = writeln!(out, "| nmrPipe -fn MULT -c {} \\", c_exp(scale));
    }
    // As conv.tcl: 3D output goes through pipe2xyz once a pipeline stage
    // follows the converter, 4D output always does.
    if dims.len() == 4 || (dims.len() == 3 && spec.scale.is_some()) {
        let _ = writeln!(out, "| pipe2xyz -x -out {} -ov\n", spec.output);
    } else {
        let _ = writeln!(out, "  -out {} -ov\n", spec.output);
    }
    out
}

/// C `printf("%.5e")`: five decimals and a signed two-digit exponent.
fn c_exp(v: f64) -> String {
    let s = format!("{v:.5e}");
    let (mantissa, exp) = s.split_once('e').unwrap_or((&s, "0"));
    let exp: i32 = exp.parse().unwrap_or(0);
    let sign = if exp < 0 { '-' } else { '+' };
    format!("{mantissa}e{sign}{:02}", exp.abs())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::*;

    #[test]
    fn c_exp_matches_printf() {
        assert_eq!(c_exp(1000.0 / 1024.0), "9.76562e-01");
        assert_eq!(c_exp(1000.0 * 2f64.powi(-13) / 48.0), "2.54313e-03");
        assert_eq!(c_exp(15.625), "1.56250e+01");
        assert_eq!(c_exp(1000.0), "1.00000e+03");
    }

    #[test]
    fn cells_are_21_wide() {
        assert_eq!(cell("-xN", "256"), "-xN               256");
        assert_eq!(cell("-yMODE", "Echo-AntiEcho"), "-yMODE  Echo-AntiEcho");
    }

    #[test]
    fn deterministic() {
        let spec = ConversionSpec {
            vendor: Vendor::Delta,
            input: "./a.jdf".into(),
            output: "./test.fid".into(),
            dims: vec![DimSpec {
                n: 8,
                t: 4,
                mode: AxisMode::Complex,
                sw_hz: 1000.0,
                obs_mhz: 400.0,
                car_ppm: 4.7,
                label: "1H".into(),
            }],
            aq2d: Aq2D::States,
            options: VendorOptions::Delta(DeltaOptions {
                digital_filter: true,
            }),
            nus: None,
            scale: None,
            notes: vec![],
        };
        assert_eq!(emit_fid_com(&spec), emit_fid_com(&spec.clone()));
        assert!(emit_fid_com(&spec).contains("  -ndim               1  \\\n"));
    }
}
