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
//! Interleaved experiments ([`Interleave`]) have a script that `conv.tcl`
//! cannot write.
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
use crate::model::{
    AxisMode, ConversionSpec, DigitalFilter, DimSpec, Interleave, InterleaveOrder,
    InterleaveOutput, VendorOptions,
};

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

    if let Some(i) = &spec.interleave {
        emit_interleaved(&mut out, spec, i, &input)?;
        return Ok(out);
    }

    let dims = &spec.dims;
    emit_converter(&mut out, spec, dims, &input)?;
    // The planes of a series recorded in the inner loop are Y rows: exchange
    // Y and Z, so that each file is one plane.
    let exchange = spec.series_axis() == Some(1);
    if exchange {
        out.push_str(EXCHANGE);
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

/// The converter with the table of its parameters, and the scaling. The last
/// line goes on: a stage or the output must follow.
fn emit_converter(
    out: &mut String,
    spec: &ConversionSpec,
    dims: &[DimSpec],
    input: &str,
) -> Result<(), ConvError> {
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
        row(out, &cells);
    }

    let mut last = vec![cell("-ndim", &dims.len().to_string())];
    if dims.len() > 1 {
        last.push(cell("-aq2D", spec.aq2d.keyword()));
        last.extend((2..dims.len()).map(|_| " ".repeat(21)));
    }
    row(out, &last);

    if let Some(scale) = spec.scale {
        let _ = writeln!(out, "| nmrPipe -fn MULT -c {} \\", c_exp(scale));
    }
    Ok(())
}

/// Exchanges Y and Z.
const EXCHANGE: &str = "| nmrPipe -fn TP  -exch -noord -nohdr \\\n\
                        | nmrPipe -fn ZTP -exch -noord \\\n\
                        | nmrPipe -fn TP  -exch -noord -nohdr \\\n";

/// The most experiments, or planes, of interleaved data.
const MAX_EXPERIMENTS: usize = 512;

/// One plane of interleaved data.
struct Plane {
    /// One coefficient for each experiment.
    coefficients: Vec<f64>,
    tau: f64,
    title: String,
}

/// The planes to write, after a check of every value that goes with them.
fn interleaved_planes(spec: &ConversionSpec, i: &Interleave) -> Result<Vec<Plane>, ConvError> {
    let refuse = |field: &str, value: &str, reason| Err(ConvError::refused(field, value, reason));
    let count = i.names.len();
    if !matches!(spec.options, VendorOptions::Bruker(_))
        || spec.dims.len() != 2
        || spec.nus.is_some()
        || spec.tau_list.is_some()
    {
        return refuse(
            "Interleaved",
            &format!("{count} experiments"),
            "only a 2D of Bruker data without NUS can be split",
        );
    }
    let y = &spec.dims[1];
    if !y.mode.is_complex() {
        return refuse(
            "Y axis mode",
            y.mode.keyword(),
            "interleaved data must have two rows for each t1 point (a complex mode)",
        );
    }
    if !(2..=MAX_EXPERIMENTS).contains(&count) {
        return refuse(
            "Number of experiments",
            &count.to_string(),
            "it must be 2 to 512",
        );
    }
    if i.rows == 0 || i.rows > MAX_POINTS || !i.rows.is_multiple_of(2 * count) {
        return refuse(
            "Interleaved rows",
            &i.rows.to_string(),
            "it must be a multiple of twice the number of experiments",
        );
    }
    for name in &i.names {
        if name.is_empty()
            || name.len() > 24
            || name.starts_with('-')
            || !name
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"_-+.".contains(&c))
        {
            return refuse(
                "Experiment name",
                name,
                "it must be one word of up to 24 letters, digits and _ - + .",
            );
        }
    }
    if let Some(tau) = &i.tau
        && (tau.len() != count || tau.iter().any(|t| !t.is_finite()))
    {
        return refuse(
            "Tau values",
            &format!("{tau:?}"),
            "there must be one number for each experiment",
        );
    }

    let numbered = |rows: Vec<(Vec<f64>, String)>| -> Vec<Plane> {
        rows.into_iter()
            .enumerate()
            .map(|(k, (coefficients, name))| Plane {
                coefficients,
                tau: (k + 1) as f64,
                title: format!("{:03}-{name}", k + 1),
            })
            .collect()
    };
    Ok(match i.output {
        InterleaveOutput::Separate => {
            let mut planes = numbered(
                i.names
                    .iter()
                    .enumerate()
                    .map(|(k, name)| {
                        let one = |j| if j == k { 1.0 } else { 0.0 };
                        ((0..count).map(one).collect(), name.clone())
                    })
                    .collect(),
            );
            if let Some(tau) = &i.tau {
                for (p, &t) in planes.iter_mut().zip(tau) {
                    p.tau = t;
                }
                // In the order of tau, as a series recorded as a 3D; the
                // titles have the numbers as recorded.
                planes.sort_by(|a, b| a.tau.total_cmp(&b.tau));
            }
            planes
        }
        InterleaveOutput::SumDifference => {
            if count != 2 {
                return refuse(
                    "Number of experiments",
                    &count.to_string(),
                    "sum and difference need exactly 2",
                );
            }
            numbered(vec![
                (vec![1.0, 1.0], "sum".into()),
                (vec![1.0, -1.0], "difference".into()),
            ])
        }
        InterleaveOutput::Custom => {
            if !(2..=MAX_EXPERIMENTS).contains(&i.coefficients.len()) {
                return refuse(
                    "Number of planes",
                    &i.coefficients.len().to_string(),
                    "it must be 2 to 512",
                );
            }
            for c in &i.coefficients {
                if c.len() != count
                    || c.iter().any(|v| !v.is_finite() || v.abs() > 1.0e6)
                    || c.iter().all(|&v| v == 0.0)
                {
                    return refuse(
                        "Coefficients",
                        &format!("{c:?}"),
                        "each plane needs one number (at most 1e6) for each experiment, not all 0",
                    );
                }
            }
            numbered(
                (i.coefficients.iter().enumerate())
                    .map(|(k, c)| (c.clone(), format!("combination{}", k + 1)))
                    .collect(),
            )
        }
    })
}

/// The name of plane `k` (from 1): `template` has one number field.
fn plane_name(template: &str, k: usize) -> Option<String> {
    let (before, field) = template.split_once('%')?;
    let after = after_number_field(field).filter(|a| !a.contains('%'))?;
    let width = field[..field.len() - after.len() - 1].parse().unwrap_or(0);
    Some(format!("{before}{k:0width$}{after}"))
}

/// Splits interleaved experiments (`docs/specs/INTERLEAVED_2D.md`): one
/// pipeline for each plane, with its name written out, since the runner has
/// to know every output, and then the header of a series of 2D planes.
fn emit_interleaved(
    out: &mut String,
    spec: &ConversionSpec,
    i: &Interleave,
    input: &str,
) -> Result<(), ConvError> {
    let planes = interleaved_planes(spec, i)?;
    let mut names = Vec::with_capacity(planes.len());
    for k in 1..=planes.len() {
        let Some(name) = plane_name(&spec.output, k) else {
            return Err(ConvError::refused(
                "Output name",
                &spec.output,
                "a series of planes needs exactly one number field such as %03d",
            ));
        };
        check_overwrite(&spec.input, &name)?;
        names.push(name);
    }

    let count = i.names.len();
    let echo = matches!(
        spec.dims[1].mode,
        AxisMode::EchoAntiEcho | AxisMode::RanceKay
    );
    let mut dims = spec.dims.clone();
    dims[1].n = i.rows;
    match i.order {
        // Echo and antiecho of one experiment are not neighbours yet.
        InterleaveOrder::Inner if echo => dims[1].mode = AxisMode::Complex,
        InterleaveOrder::Inner | InterleaveOrder::Middle => {}
        InterleaveOrder::Outer => {
            dims[1].n = i.rows / count;
            dims.push(DimSpec {
                n: count,
                t: count,
                mode: AxisMode::Real,
                sw_hz: count as f64,
                obs_mhz: 1.0,
                car_ppm: 0.0,
                label: "ID".into(),
            });
        }
    }
    dims[1].t = dims[1].n / 2;

    let order = match i.order {
        InterleaveOrder::Inner => "every row the next experiment",
        InterleaveOrder::Middle => "every two rows (one t1 point) the next experiment",
        InterleaveOrder::Outer => "one experiment after the other",
    };
    let _ = writeln!(
        out,
        "# Interleaved: {count} experiments in {} rows, {order}.\n\
         # Each plane is the sum of the experiments times its coefficients (-cList).\n",
        i.rows
    );
    for (plane, name) in planes.iter().zip(&names) {
        let list: Vec<String> = plane.coefficients.iter().map(f64::to_string).collect();
        let list = list.join(" ");
        emit_converter(out, spec, &dims, input)?;
        match i.order {
            InterleaveOrder::Inner => {
                let _ = writeln!(out, "| nmrPipe -fn COADD -axis Y -cList {list} -time \\");
                if echo {
                    out.push_str("| nmrPipe -fn MAC -macro $NMRTXT/bruk_ranceY.M -noRd -noWr \\\n");
                }
            }
            InterleaveOrder::Middle => {
                let _ = writeln!(
                    out,
                    "| nmrPipe -fn TP \\\n\
                     | nmrPipe -fn COADD -axis X -cList {list} -time \\\n\
                     | nmrPipe -fn TP \\"
                );
            }
            InterleaveOrder::Outer => {
                let _ = writeln!(
                    out,
                    "{EXCHANGE}| nmrPipe -fn COADD -axis Y -cList {list} -time \\\n{EXCHANGE}\
                     | pipe2xyz -x \\"
                );
            }
        }
        let _ = writeln!(out, "  -out {name} -ov\nif ($status) exit 1\n");
    }

    let total = planes.len();
    let label = if i.tau.is_some() || total > 2 {
        "Tau"
    } else {
        "ID"
    };
    // `pipe2xyz` leaves the mark of a stream, with which NMRPipe looks for
    // the whole series in one file.
    let stream = match i.order {
        InterleaveOrder::Outer => " -pipeFlag 0",
        _ => "",
    };
    out.push_str("# Make the planes a series: one spectrum for each experiment.\n\n");
    for (plane, name) in planes.iter().zip(&names) {
        let _ = writeln!(
            out,
            "sethdr `nmrPrintf {name} 1` -ndim 3{stream} -zN {total} -zT {total} -zMODE Real \
             -zSW {total} -zOBS 1 -zCAR 0 -zLAB {label} -fileCount {total} -tau {:?} -title {}\n\
             if ($status) exit 1",
            plane.tau, plane.title
        );
    }
    Ok(())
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
            interleave: None,
            interleave_found: None,
        };
        let script = emit_fid_com(&spec).unwrap();
        assert_eq!(script, emit_fid_com(&spec.clone()).unwrap());
        assert!(script.contains("  -ndim               1  \\\n"));
    }
}
