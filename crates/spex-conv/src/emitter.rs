//! Deterministic `fid.com` renderer.
//!
//! The layout follows the scripts NMRPipe's own `conv.tcl` writes (checked
//! byte-for-byte against NMRPipe 12.6 output in `tests/data/*_ref`): a
//! `#!/bin/csh` header, the converter line, a vendor flag line, then one
//! table row per parameter with cells formatted as `%-6s %14s`.
//!
//! One part differs in form, not in result: `conv.tcl` ends a pseudo-3D
//! script with `sortPlanes.com`, which needs `nmrWish` (`sortRList.tcl`; in
//! spex a stand-in). spex's script does that step itself, with `sethdr`, and
//! so runs without either.
//!
//! `fid.com` is a C shell script, and the text in a spec comes from data
//! files other people made, from a form or from the API. Every text value is
//! therefore checked or quoted here, where all of them pass; the parsers
//! check nothing. A value that does not fit is refused, never changed.
//!
//! So are numbers that cannot be right ([`check_axis`]): the converters take
//! a spectral width of 0 or `7500.x`, write a wrong header and report
//! success. The interface checks the same (`conversion/check.ts` in spex-ui);
//! `tests/data/entries.json` holds both to it.

use std::fmt::Write as _;

use spex_core::csh::csh_quote;

use crate::ConvError;
use crate::model::{ConversionSpec, DigitalFilter, DimSpec, VendorOptions};

const AXES: [char; 4] = ['x', 'y', 'z', 'a'];

fn cell(flag: &str, value: &str) -> String {
    format!("{flag:<6} {value:>14}")
}

fn row(out: &mut String, cells: &[String]) {
    out.push_str("  ");
    out.push_str(&cells.join("  "));
    out.push_str("  \\\n");
}

/// An axis label: one plain word.
fn check_label(axis: usize, label: &str) -> Result<(), ConvError> {
    let reason = if label.is_empty() {
        "a label must not be empty"
    } else if label.starts_with('-') {
        "a label must not start with -"
    } else if !label
        .bytes()
        .all(|c| c.is_ascii_alphanumeric() || b"_-+.".contains(&c))
    {
        "a label may have only letters, digits and _ - + . (for example 15N)"
    } else {
        return Ok(());
    };
    let axis = AXES[axis].to_ascii_uppercase();
    Err(ConvError::refused(
        format!("{axis} axis label"),
        label,
        reason,
    ))
}

/// The largest size of an axis: a header holds sizes as `f32`, which has
/// every whole number up to here.
const MAX_POINTS: usize = 1 << 24;

/// The numbers of one axis. The script has three decimals, so what they
/// round to counts.
fn check_axis(axis: usize, d: &DimSpec) -> Result<(), ConvError> {
    let points = if d.mode.is_complex() { d.n / 2 } else { d.n };
    let rounded = |v: f64| (v * 1000.0).round() / 1000.0;
    let (field, value, reason) = if d.n == 0 || d.n > MAX_POINTS {
        (
            "total points",
            d.n.to_string(),
            "it must be 1 to 16777216 points",
        )
    } else if d.t == 0 || d.t > points {
        (
            "valid points",
            d.t.to_string(),
            "it must be 1 to the number of points the data has (half the total points for complex data)",
        )
    } else if !(d.sw_hz.is_finite() && rounded(d.sw_hz) > 0.0) {
        (
            "spectral width",
            d.sw_hz.to_string(),
            "it must be at least 0.001 Hz",
        )
    } else if !(d.obs_mhz.is_finite() && rounded(d.obs_mhz) > 0.0) {
        (
            "observe frequency",
            d.obs_mhz.to_string(),
            "it must be at least 0.001 MHz",
        )
    } else if !d.car_ppm.is_finite() {
        (
            "center position",
            d.car_ppm.to_string(),
            "it must be a number",
        )
    } else {
        return Ok(());
    };
    let axis = AXES[axis].to_ascii_uppercase();
    Err(ConvError::refused(
        format!("{axis} axis {field}"),
        &value,
        reason,
    ))
}

/// Files a spectrometer writes beside the data. The script writes with
/// `-ov`: an output of such a name would replace the recorded data.
fn is_recorded_file(name: &str) -> bool {
    const NAMES: [&str; 17] = [
        "ser",
        "fid",
        "ser_full",
        "procpar",
        "nuslist",
        "pulseprogram",
        "vdlist",
        "vclist",
        "fq1list",
        "acqu",
        "acqus",
        "acqu2",
        "acqu2s",
        "acqu3",
        "acqu3s",
        "acqu4",
        "acqu4s",
    ];
    NAMES.contains(&name)
}

/// Refuses an output that would replace the input or another recorded file,
/// or that needs a folder of the input's name.
fn check_overwrite(input: &str, output: &str) -> Result<(), ConvError> {
    let parts = |path: &str| -> Vec<String> {
        path.split('/')
            .filter(|p| !p.is_empty() && *p != ".")
            // Some file systems take SER for ser.
            .map(str::to_ascii_lowercase)
            .collect()
    };
    let (source, target) = (parts(input), parts(output));
    let replaces = target == source || matches!(&target[..], [one] if is_recorded_file(one));
    if replaces || (!source.is_empty() && target.starts_with(&source)) {
        return Err(ConvError::refused(
            "Output name",
            output,
            "it would replace the recorded data",
        ));
    }
    Ok(())
}

/// The digital filter values are kept as text, so that the script has the
/// digits of `acqus`; what is read as a finite number has no other character.
fn check_filter(df: &DigitalFilter) -> Result<(), ConvError> {
    for (field, value) in [
        ("DECIM", &df.decim),
        ("DSPFVS", &df.dspfvs),
        ("GRPDLY", &df.grpdly),
    ] {
        if !value.parse::<f64>().is_ok_and(f64::is_finite) {
            return Err(ConvError::refused(field, value, "it must be a number"));
        }
    }
    Ok(())
}

/// The input name as a word of the script. Any file name will do, as long as
/// it can be quoted and is not taken for an option.
fn input_word(input: &str) -> Result<String, ConvError> {
    let reason = if input.is_empty() {
        "the name must not be empty"
    } else if input.starts_with('-') {
        "the name must not start with - (write ./ before it)"
    } else if input.contains(char::is_control) {
        "the name must not have line breaks or other control characters"
    } else {
        return Ok(csh_quote(input));
    };
    Err(ConvError::refused("Input name", input, reason))
}

/// Characters csh takes as they are, inside backticks too.
fn is_plain_path(s: &str) -> bool {
    s.chars()
        .all(|c| c.is_alphanumeric() || "/._-+,:=@".contains(c))
}

/// What follows the number field that `s`, the text after a `%`, starts
/// with: `%d`, or a width padded with zeros (spaces would split the name).
fn after_number_field(s: &str) -> Option<&str> {
    let (width, rest) = s.split_once('d')?;
    let zeros = width.starts_with('0') && width.len() <= 3;
    ((width.is_empty() || zeros) && width.bytes().all(|c| c.is_ascii_digit())).then_some(rest)
}

/// The output name: a plain path, or one with `%03d` fields. It is not only
/// an argument but also part of commands in backticks, whose result csh
/// splits into words again, so quotes would not be enough.
fn check_output(output: &str) -> Result<(), ConvError> {
    let mut parts = output.split('%');
    let first = parts.next().unwrap_or_default();
    let reason = if output.is_empty() {
        "the name must not be empty"
    } else if output.starts_with('-') {
        "the name must not start with - (write ./ before it)"
    } else if !is_plain_path(first)
        || !parts.all(|p| after_number_field(p).is_some_and(is_plain_path))
    {
        "the name may have only letters, digits, / . _ - + , : = @ and number fields such as %03d"
    } else {
        return Ok(());
    };
    Err(ConvError::refused("Output name", output, reason))
}

/// Renders `spec` as a `fid.com` script. The same spec always yields the
/// same bytes.
///
/// Fails with [`ConvError::Refused`] when a text value of the spec could be
/// anything but one plain argument in the script.
pub fn emit_fid_com(spec: &ConversionSpec) -> Result<String, ConvError> {
    let input = input_word(&spec.input)?;
    check_output(&spec.output)?;
    check_overwrite(&spec.input, &spec.output)?;
    for (i, d) in spec.dims.iter().enumerate() {
        check_label(i, &d.label)?;
        check_axis(i, d)?;
    }
    if let Some(scale) = spec.scale
        && (!scale.is_finite() || scale == 0.0)
    {
        return Err(ConvError::refused(
            "Intensity scale",
            &scale.to_string(),
            "it must be a number other than 0",
        ));
    }

    let mut out = String::from("#!/bin/csh\n\n");

    let words = |values: &[String]| values.join(" ");
    let tau: Option<Vec<String>> = spec
        .tau_list
        .as_ref()
        .map(|t| t.iter().map(|v| format!("{v:?}")).collect());
    if let Some(tau) = &tau {
        let _ = writeln!(out, "set tauList = ({})\n", words(tau));
    }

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

    let _ = writeln!(out, "{} -verb -in {} \\", spec.vendor.program(), input);

    match &spec.options {
        VendorOptions::Bruker(b) => {
            out.push_str("  -bad 0.0 -ext ");
            out.push_str(if b.big_endian { "-noaswap" } else { "-aswap" });
            if let Some(df) = &b.digital_filter {
                check_filter(df)?;
                let _ = write!(
                    out,
                    " {} -decim {} -dspfvs {} -grpdly {}",
                    if b.dmx { "-DMX" } else { "-AMX" },
                    df.decim,
                    df.dspfvs,
                    df.grpdly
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
    // The planes of a series recorded in the inner loop are Y rows: exchange
    // Y and Z, so that each file is one plane.
    let exchange = spec.series_axis() == Some(1);
    if exchange {
        out.push_str(
            "| nmrPipe -fn TP  -exch -noord -nohdr \\\n\
             | nmrPipe -fn ZTP -exch -noord \\\n\
             | nmrPipe -fn TP  -exch -noord -nohdr \\\n",
        );
    }
    // As conv.tcl: 3D output goes through pipe2xyz once a pipeline stage
    // follows the converter, 4D output always does.
    if dims.len() == 4 || (dims.len() == 3 && (spec.scale.is_some() || exchange)) {
        let _ = writeln!(out, "| pipe2xyz -x -out {} -ov\n", spec.output);
    } else {
        let _ = writeln!(out, "  -out {} -ov\n", spec.output);
    }
    if let Some(tau) = &spec.tau_list {
        emit_plane_order(&mut out, &spec.output, tau);
    }
    Ok(out)
}

/// What `sortPlanes.com -in T -out T -tau $tauList -title` does to the
/// planes `template` names: each plane's tau value and title go in its
/// header, and the planes are put in the order of increasing tau (equal ones
/// as recorded).
fn emit_plane_order(out: &mut String, template: &str, tau: &[f64]) {
    let mut order: Vec<usize> = (1..=tau.len()).collect();
    order.sort_by(|a, b| tau[a - 1].total_cmp(&tau[b - 1]));
    let sorted = order.is_sorted();
    let order: Vec<String> = order.iter().map(usize::to_string).collect();
    let _ = write!(
        out,
        "# Store each plane's tau value and title in its header{} (sortPlanes.com):\n\n\
         set order = ({})\n\n\
         foreach i ($order)\n   \
         set plane = `nmrPrintf {template} $i`\n   \
         sethdr $plane -tau $tauList[$i] -title `nmrPrintf %03d-%s $i $tauList[$i]`\n   \
         if ($status) exit 1\n",
        if sorted {
            ""
        } else {
            ", and put the planes in order of tau"
        },
        order.join(" "),
    );
    if sorted {
        out.push_str("end\n");
        return;
    }
    let _ = write!(
        out,
        "   /bin/mv $plane $plane.unsorted\n\
         end\n\n\
         @ j = 1\n\n\
         foreach i ($order)\n   \
         /bin/mv `nmrPrintf {template} $i`.unsorted `nmrPrintf {template} $j`\n   \
         @ j++\n\
         end\n",
    );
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
            tau_list: None,
            temperature: None,
            notes: vec![],
            choices: Default::default(),
        };
        let script = emit_fid_com(&spec).unwrap();
        assert_eq!(script, emit_fid_com(&spec.clone()).unwrap());
        assert!(script.contains("  -ndim               1  \\\n"));
    }
}
