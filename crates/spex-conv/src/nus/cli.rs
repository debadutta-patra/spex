//! The `spex-nus` stand-ins: `nusExpand.tcl` and `nusCompress.tcl`'s
//! argument lists, done natively.
//!
//! NMRPipe scripts call these two `nmrWish` scripts (`conv.tcl`'s `fid.com`
//! for NUS data, `resampleNMR.com`). The runner puts `spex-nus` on the
//! job's `PATH` under both names (`P1-28`). Supported:
//!
//! - `nusExpand.tcl -mode bruker ...`: expansion of a sampled `ser`
//!   ([`super::expand`]), sizes from the `acqus` beside it.
//! - `nusExpand.tcl -mask [-noexpand] -mode pipe ...`: the sampling mask
//!   ([`super::pipe`]); `-in stdin` reads the header from a pipe
//!   (`xyz2pipe -in fid/test%03d.fid -noWr | ...`).
//! - `nusCompress.tcl -mode pipe -nocompress ...` ([`super::pipe::resample`]).
//! - `addPipe.tcl` and `readROI -vec vEstNoise|vMaxAbs` ([`super::standin`]),
//!   for `ist2D.com`/`ist3D.com` (`P1-28`).
//! - `sortRList.tcl` ([`sort_rlist`]), for `sortPlanes.com`: not NUS, but
//!   also an `nmrWish` script that an allowed one needs.
//!
//! In a runner job (`SPEX_FAIL_LOG` set), a stand-in that fails or refuses
//! also appends a line to that file, so the job fails even when the calling
//! csh script ignores the exit status (as `ist3D.com` does).
//!
//! Every other mode, and any option that would change the output in a way
//! not implemented here, is refused with an error (exit status 1) rather
//! than run differently from NMRPipe. Options are read as Tcl's
//! `flagLoc`/`getArgD` read them, but strictly: an unknown option is an
//! error.

use std::fs::File;
use std::io::{Cursor, Read, Write};
use std::path::{Path, PathBuf};

use spex_core::fdata::{FDATA_BYTES, FdataHeader};

use super::expand::{BrukerLayout, Combine, expand_records, write_staged};
use super::pipe::{self, MaskOptions, ResampleRequest};
use super::report;
use super::schedule::{self, Schedule, ScheduleOptions, WeightLoc};
use crate::ConvError;
use crate::model::VendorOptions;

fn bad(tool: &str, reason: impl Into<String>) -> ConvError {
    ConvError::Format {
        format: match tool {
            "nusCompress.tcl" => "nusCompress.tcl arguments",
            "sortRList.tcl" => "sortRList.tcl arguments",
            _ => "nusExpand.tcl arguments",
        },
        reason: reason.into(),
    }
}

/// How an option takes its value.
#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Flag,
    Value,
    /// Values up to the next option (`getListArgD`).
    List,
    /// A flag with an optional integer value (`-verb [n]`).
    OptValue,
}

/// Options seen on a command line.
#[derive(Debug, Default)]
struct Parsed {
    items: Vec<(String, Vec<String>)>,
}

impl Parsed {
    fn has(&self, name: &str) -> bool {
        self.items.iter().any(|(n, _)| n == name)
    }

    fn value(&self, name: &str) -> Option<&str> {
        self.items
            .iter()
            .find(|(n, _)| n == name)
            .and_then(|(_, v)| v.first().map(String::as_str))
    }

    fn list(&self, name: &str) -> Option<&[String]> {
        self.items
            .iter()
            .find(|(n, _)| n == name)
            .map(|(_, v)| v.as_slice())
    }

    /// The later of two opposite flags wins, as in the Tcl scripts' order
    /// of `flagLoc` checks; `None` when neither is given.
    fn last_of(&self, on: &[&str], off: &[&str]) -> Option<bool> {
        // The scripts test `on` then `off`, so `off` wins when both appear.
        if off.iter().any(|f| self.has(f)) {
            Some(false)
        } else if on.iter().any(|f| self.has(f)) {
            Some(true)
        } else {
            None
        }
    }
}

fn is_option(token: &str) -> bool {
    token.starts_with('-') && token.parse::<f64>().is_err()
}

fn parse(tool: &str, args: &[String], table: &[(&str, Kind)]) -> Result<Parsed, ConvError> {
    let mut parsed = Parsed::default();
    let mut i = 0;
    while i < args.len() {
        let name = &args[i];
        let kind = table
            .iter()
            .find(|(n, _)| n == name)
            .map(|(_, k)| *k)
            .ok_or_else(|| {
                bad(
                    tool,
                    format!("option {name:?} is not supported by spex-nus"),
                )
            })?;
        i += 1;
        let mut values = Vec::new();
        match kind {
            Kind::Flag => {}
            Kind::Value => {
                let v = args
                    .get(i)
                    .ok_or_else(|| bad(tool, format!("{name} needs a value")))?;
                values.push(v.clone());
                i += 1;
            }
            Kind::List => {
                while i < args.len() && !is_option(&args[i]) {
                    values.push(args[i].clone());
                    i += 1;
                }
            }
            Kind::OptValue => {
                if let Some(v) = args.get(i).filter(|v| v.parse::<i64>().is_ok()) {
                    values.push(v.clone());
                    i += 1;
                }
            }
        }
        parsed.items.push((name.clone(), values));
    }
    Ok(parsed)
}

const EXPAND_OPTIONS: &[(&str, Kind)] = &[
    ("-ndim", Kind::Value),
    ("-mode", Kind::Value),
    ("-type", Kind::Value),
    ("-qySize", Kind::Value),
    ("-qzSize", Kind::Value),
    ("-qaSize", Kind::Value),
    ("-defSign", Kind::Value),
    ("-yLoc", Kind::Value),
    ("-zLoc", Kind::Value),
    ("-aLoc", Kind::Value),
    ("-wLoc", Kind::Value),
    ("-sampleCount", Kind::Value),
    ("-offY", Kind::Value),
    ("-offZ", Kind::Value),
    ("-offA", Kind::Value),
    ("-off", Kind::List),
    ("-skip", Kind::List),
    ("-yT", Kind::Value),
    ("-zT", Kind::Value),
    ("-aT", Kind::Value),
    ("-in", Kind::Value),
    ("-out", Kind::Value),
    ("-sample", Kind::Value),
    ("-aqORD", Kind::Value),
    ("-acqus", Kind::Value),
    ("-acqu2s", Kind::Value),
    ("-sign", Kind::Flag),
    ("-nosign", Kind::Flag),
    ("-mask", Kind::Flag),
    ("-nomask", Kind::Flag),
    ("-expand", Kind::Flag),
    ("-noexpand", Kind::Flag),
    ("-verb", Kind::OptValue),
    ("-noverb", Kind::Flag),
    ("-silent", Kind::Flag),
    ("-avg", Kind::Flag),
    ("-sum", Kind::Flag),
    ("-noavg", Kind::Flag),
    ("-sqrt", Kind::Flag),
    ("-rev", Kind::Flag),
    ("-norev", Kind::Flag),
    ("-hasW", Kind::Flag),
    ("-nohasW", Kind::Flag),
    ("-useW", Kind::Flag),
    ("-nouseW", Kind::Flag),
    ("-multW", Kind::Flag),
    ("-nomultW", Kind::Flag),
    ("-help", Kind::Flag),
];

const COMPRESS_OPTIONS: &[(&str, Kind)] = &[
    ("-sample", Kind::Value),
    ("-in", Kind::Value),
    ("-out", Kind::Value),
    ("-mode", Kind::Value),
    ("-type", Kind::Value),
    ("-mask", Kind::Value),
    ("-ndim", Kind::Value),
    ("-xSize", Kind::Value),
    ("-qSize", Kind::Value),
    ("-ySize", Kind::Value),
    ("-zSize", Kind::Value),
    ("-aSize", Kind::Value),
    ("-hw", Kind::Value),
    ("-pw", Kind::Value),
    ("-parmDir", Kind::Value),
    ("-acqus", Kind::Value),
    ("-yLoc", Kind::Value),
    ("-zLoc", Kind::Value),
    ("-aLoc", Kind::Value),
    ("-wLoc", Kind::Value),
    ("-sampleCount", Kind::Value),
    ("-offY", Kind::Value),
    ("-offZ", Kind::Value),
    ("-offA", Kind::Value),
    ("-rev", Kind::Flag),
    ("-norev", Kind::Flag),
    ("-hasW", Kind::Flag),
    ("-nohasW", Kind::Flag),
    ("-compress", Kind::Flag),
    ("-nocompress", Kind::Flag),
    ("-verb", Kind::Flag),
    ("-noverb", Kind::Flag),
    ("-help", Kind::Flag),
];

const SORT_OPTIONS: &[(&str, Kind)] = &[
    ("-r", Kind::List),
    ("-n", Kind::Value),
    ("-up", Kind::Flag),
    ("-down", Kind::Flag),
    ("-abs", Kind::Flag),
    ("-noabs", Kind::Flag),
];

/// `sortRList.tcl -r <values> [-up|-down] [-abs]`: the 1-based positions
/// that put the values in order, equal ones as given (Tcl's `lsort` is
/// stable). `-n <count>` stands for the values 1 to count.
fn sort_rlist(args: &[String]) -> Result<String, ConvError> {
    const T: &str = "sortRList.tcl";
    let p = parse(T, args, SORT_OPTIONS)?;
    let mut values: Vec<f64> = Vec::new();
    if let Some(list) = p.list("-r") {
        for word in list {
            // Tcl reads 010 as octal and compares what is no number as text.
            let digits = word.trim_start_matches(['-', '+']);
            let octal = digits.len() > 1
                && digits.starts_with('0')
                && digits.bytes().all(|b| b.is_ascii_digit());
            let v = word.parse::<f64>().ok().filter(|v| v.is_finite() && !octal);
            values.push(v.ok_or_else(|| bad(T, format!("{word:?} is not a plain number")))?);
        }
    } else if let Some(n) = usize_or_auto(T, &p, "-n")? {
        values.extend((1..=n).map(|i| i as f64));
    }
    if p.last_of(&["-abs"], &["-noabs"]).unwrap_or(false) {
        values.iter_mut().for_each(|v| *v = v.abs());
    }
    let up = p.last_of(&["-up"], &["-down"]).unwrap_or(true);
    let mut order: Vec<usize> = (0..values.len()).collect();
    order.sort_by(|&a, &b| {
        let by_value = values[a].partial_cmp(&values[b]).expect("finite");
        if up { by_value } else { by_value.reverse() }
    });
    let order: Vec<String> = order.iter().map(|i| (i + 1).to_string()).collect();
    Ok(order.join(" "))
}

fn int_or_auto(tool: &str, p: &Parsed, name: &str) -> Result<Option<i64>, ConvError> {
    match p.value(name) {
        None => Ok(None),
        Some(v) if v.eq_ignore_ascii_case("auto") => Ok(None),
        Some(v) => v
            .parse()
            .map(Some)
            .map_err(|_| bad(tool, format!("{name} {v:?} is not an integer"))),
    }
}

fn usize_or_auto(tool: &str, p: &Parsed, name: &str) -> Result<Option<usize>, ConvError> {
    int_or_auto(tool, p, name)?
        .map(|v| usize::try_from(v).map_err(|_| bad(tool, format!("{name} must be >= 0"))))
        .transpose()
}

/// `nusExpand.tcl`'s schedule options.
fn schedule_options(tool: &str, p: &Parsed) -> Result<ScheduleOptions, ConvError> {
    let mut o = ScheduleOptions {
        dim_count: usize_or_auto(tool, p, "-ndim")?,
        rev: p.last_of(&["-rev"], &["-norev"]).unwrap_or(false),
        sample_count: usize_or_auto(tool, p, "-sampleCount")?,
        ..Default::default()
    };
    for (k, name) in ["-yLoc", "-zLoc", "-aLoc"].iter().enumerate() {
        if let Some(v) = usize_or_auto(tool, p, name)? {
            o.locs[k] = v;
        }
    }
    // nusExpand.tcl checks -useW, -nouseW, -hasW, -nohasW in that order.
    for (flag, w) in [
        ("-useW", WeightLoc::Last),
        ("-nouseW", WeightLoc::None),
        ("-hasW", WeightLoc::Last),
        ("-nohasW", WeightLoc::None),
    ] {
        if p.has(flag) {
            o.weight = w;
        }
    }
    match p.value("-wLoc") {
        None => {}
        Some(v) if v.eq_ignore_ascii_case("auto") => o.weight = WeightLoc::Last,
        Some(v) if v.eq_ignore_ascii_case("none") => o.weight = WeightLoc::None,
        Some(v) => {
            o.weight = WeightLoc::At(
                v.parse()
                    .map_err(|_| bad(tool, format!("-wLoc {v:?} is not an integer")))?,
            )
        }
    }
    if let Some(list) = p.list("-off") {
        let vals: Vec<i64> = list
            .iter()
            .map(|v| v.parse())
            .collect::<Result<_, _>>()
            .map_err(|_| bad(tool, format!("-off {list:?} is not a list of integers")))?;
        if let Some(&first) = vals.first() {
            o.offsets = [first; 3];
        }
        if let Some(&z) = vals.get(1) {
            o.offsets[1] = z;
        }
        if let Some(&a) = vals.get(2) {
            o.offsets[2] = a;
        }
    }
    for (k, name) in ["-offY", "-offZ", "-offA"].iter().enumerate() {
        if let Some(v) = int_or_auto(tool, p, name)? {
            o.offsets[k] = v;
        }
    }
    if let Some(list) = p.list("-skip") {
        o.skip = list
            .iter()
            .filter(|v| !v.eq_ignore_ascii_case("none"))
            .map(|v| v.parse())
            .collect::<Result<_, _>>()
            .map_err(|_| bad(tool, format!("-skip {list:?} is not a list of integers")))?;
    }
    Ok(o)
}

fn combine(p: &Parsed) -> Combine {
    // nusExpand.tcl checks -sqrt, -avg, -noavg, -sum in that order.
    if p.has("-noavg") || p.has("-sum") {
        Combine::Sum
    } else if p.has("-avg") {
        Combine::Avg
    } else if p.has("-sqrt") {
        Combine::Sqrt
    } else {
        Combine::Avg
    }
}

/// `nusExpand.tcl`'s mask options.
fn mask_options(tool: &str, p: &Parsed) -> Result<MaskOptions, ConvError> {
    let mut o = MaskOptions {
        combine: combine(p),
        mult_w: p.last_of(&["-multW"], &["-nomultW"]).unwrap_or(false),
        expand: p.last_of(&["-expand"], &["-noexpand"]).unwrap_or(true),
        ..Default::default()
    };
    if let Some(s) = int_or_auto(tool, p, "-defSign")? {
        o.def_sign = if s < 0 { -1 } else { 1 };
    }
    if let Some(a) = int_or_auto(tool, p, "-aqORD")? {
        o.aq_ord = u8::from(a != 0);
    }
    for (k, name) in ["-qySize", "-qzSize", "-qaSize"].iter().enumerate() {
        o.quad[k] = usize_or_auto(tool, p, name)?;
    }
    for (k, name) in ["-yT", "-zT", "-aT"].iter().enumerate() {
        o.sizes[k] = usize_or_auto(tool, p, name)?;
    }
    Ok(o)
}

fn verbose(p: &Parsed) -> bool {
    let on = match p.value("-verb") {
        Some(v) => v != "0",
        None => true,
    };
    on && !p.has("-noverb") && !p.has("-silent")
}

fn schedule_path(tool: &str, cwd: &Path, p: &Parsed) -> Result<PathBuf, ConvError> {
    match p.value("-sample") {
        Some(s) if !s.eq_ignore_ascii_case("auto") => Ok(cwd.join(s)),
        _ => schedule::find_schedules(cwd)
            .into_iter()
            .next()
            .ok_or_else(|| bad(tool, "no -sample given and no schedule found")),
    }
}

fn read_schedule(path: &Path, opts: &ScheduleOptions) -> Result<Schedule, ConvError> {
    let text = std::fs::read_to_string(path).map_err(|e| ConvError::io(path, e))?;
    schedule::parse_schedule(&text, opts)
}

const EXPAND_HELP: &str =
    "spex-nus: stands in for NMRPipe's nusExpand.tcl (which runs under nmrWish).
Supported: -mode bruker (expand a sampled ser) and -mask [-noexpand] -mode pipe
(write the sampling mask of an expanded FID). See nusExpand.tcl -help for the options.
";

const COMPRESS_HELP: &str =
    "spex-nus: stands in for NMRPipe's nusCompress.tcl (which runs under nmrWish).
Supported: -mode pipe -nocompress -in inName -sample sName [-out outName] [-mask maskName]
[-nusArgs ...]. See nusCompress.tcl -help for the options.
";

/// Refuses options that this stand-in does not implement for `mode`.
fn refuse(tool: &str, p: &Parsed, names: &[&str], why: &str) -> Result<(), ConvError> {
    match names.iter().find(|n| p.has(n)) {
        Some(n) => Err(bad(tool, format!("{n} {why}"))),
        None => Ok(()),
    }
}

/// `nusExpand.tcl <args>` run in `cwd`. `stdin`/`stdout` serve
/// `-in stdin`/`-out stdout`.
pub fn nus_expand(
    args: &[String],
    cwd: &Path,
    stdin: &mut dyn Read,
    stdout: &mut dyn Write,
    stderr: &mut dyn Write,
) -> Result<(), ConvError> {
    const T: &str = "nusExpand.tcl";
    let p = parse(T, args, EXPAND_OPTIONS)?;
    if p.has("-help") {
        let _ = stderr.write_all(EXPAND_HELP.as_bytes());
        return Ok(());
    }
    let mode = p.value("-mode").unwrap_or("pipe").to_ascii_lowercase();
    let mask = p.last_of(&["-mask"], &["-nomask"]).unwrap_or(false);
    let sched_opts = schedule_options(T, &p)?;
    let sched_path = schedule_path(T, cwd, &p)?;
    let schedule = read_schedule(&sched_path, &sched_opts)?;
    let verb = verbose(&p);
    match (mode.as_str(), mask) {
        ("pipe", true) => {
            refuse(T, &p, &["-type"], "applies to data, not a mask")?;
            let input = p.value("-in").unwrap_or("test.fid");
            let header = if input == "stdin" {
                let mut buf = vec![0u8; FDATA_BYTES];
                stdin
                    .read_exact(&mut buf)
                    .map_err(|e| ConvError::io("stdin", e))?;
                // Drain the rest, so the writer of the pipe ends normally.
                std::io::copy(stdin, &mut std::io::sink())
                    .map_err(|e| ConvError::io("stdin", e))?;
                FdataHeader::parse(&buf).map_err(|e| bad(T, e.to_string()))?
            } else {
                pipe::read_header(&cwd.join(pipe::first_file(input)?))?
            };
            let opts = mask_options(T, &p)?;
            let plan = pipe::plan_mask(&header, &schedule, &opts)?;
            let out = match p.value("-out") {
                Some("stdout") => return Err(bad(T, "-out stdout is not supported for a mask")),
                Some(o) if !o.eq_ignore_ascii_case("auto") => o.to_owned(),
                _ if schedule.dim_count >= 3 => "fid_full/test%03d.fid".into(),
                _ => "test_full.fid".into(),
            };
            let files = pipe::write_mask(&plan, cwd, &out)?;
            if verb {
                let _ = writeln!(
                    stderr,
                    "NUS Expand (spex). Mask {out}: {} of {} increments sampled, {} file(s).",
                    plan.sampled(),
                    plan.sizes().iter().product::<usize>(),
                    files.len()
                );
            }
            Ok(())
        }
        ("pipe", false) => Err(bad(
            T,
            "-mode pipe expands only a mask here (-mask); data expansion of NUS pipe files is not supported",
        )),
        ("bruker", false) => {
            refuse(
                T,
                &p,
                &["-sign", "-multW", "-type"],
                "is not supported with -mode bruker",
            )?;
            expand_bruker_cli(&p, cwd, &schedule, stdin, stdout, stderr, verb)
        }
        ("bruker", true) => Err(bad(T, "-mask needs -mode pipe")),
        (m, _) => Err(bad(T, format!("-mode {m} is not supported by spex-nus"))),
    }
}

fn expand_bruker_cli(
    p: &Parsed,
    cwd: &Path,
    schedule: &Schedule,
    stdin: &mut dyn Read,
    stdout: &mut dyn Write,
    stderr: &mut dyn Write,
    verb: bool,
) -> Result<(), ConvError> {
    const T: &str = "nusExpand.tcl";
    let acqus = cwd.join(p.value("-acqus").unwrap_or("acqus"));
    let parm_dir = acqus.parent().unwrap_or(cwd).to_path_buf();
    let spec = crate::spec_from_path(&parm_dir)?;
    let VendorOptions::Bruker(opts) = &spec.options else {
        return Err(bad(T, format!("{} is not Bruker data", parm_dir.display())));
    };
    let nd = schedule.nus_dims();
    if spec.dims.len() != nd + 1 {
        return Err(bad(
            T,
            format!(
                "the schedule is {}D, the acqus files {}D",
                nd + 1,
                spec.dims.len()
            ),
        ));
    }
    let mopts = mask_options(T, p)?;
    let word = if opts.float64 { 8 } else { 4 };
    let mut quad = Vec::with_capacity(nd);
    let mut incs = Vec::with_capacity(nd);
    for k in 0..nd {
        // getNUSInfo.tcl: Y is real only for 2D data acquired QF or
        // QSEQ; every other indirect dimension is complex unless told.
        let default = if k == 0 && nd == 1 && !spec.dims[1].mode.is_complex() {
            1
        } else {
            2
        };
        quad.push(mopts.quad[k].unwrap_or(default));
        incs.push(mopts.sizes[k].unwrap_or(schedule.extent(k)).max(1));
    }
    let layout = BrukerLayout {
        record: spec.dims[0].n * word,
        float64: opts.float64,
        big_endian: opts.big_endian,
        quad,
        incs,
    };
    let comb = combine(p);
    let input = p.value("-in").unwrap_or("ser");
    let out = p.value("-out").unwrap_or("ser_full");
    let run = |src: &mut dyn ReadSeek, stdout: &mut dyn Write| -> Result<(), ConvError> {
        if out == "stdout" {
            expand_records(src, stdout, &layout, schedule, comb)?;
            stdout.flush().map_err(|e| ConvError::io("stdout", e))
        } else {
            let path = cwd.join(out);
            write_staged(&path, |w| expand_records(src, w, &layout, schedule, comb))
        }
    };
    if input == "stdin" {
        let mut buf = Vec::new();
        stdin
            .read_to_end(&mut buf)
            .map_err(|e| ConvError::io("stdin", e))?;
        run(&mut Cursor::new(buf), stdout)?;
    } else {
        let path = cwd.join(input);
        let mut f = File::open(&path).map_err(|e| ConvError::io(&path, e))?;
        run(&mut f, stdout)?;
    }
    if verb {
        let _ = writeln!(
            stderr,
            "NUS Expand (spex). {} samples expanded to {:?} increments ({out}).",
            schedule.samples.len(),
            layout.incs
        );
    }
    Ok(())
}

trait ReadSeek: Read + std::io::Seek {}
impl<T: Read + std::io::Seek> ReadSeek for T {}

/// `nusCompress.tcl <args>` run in `cwd`.
pub fn nus_compress(args: &[String], cwd: &Path, stderr: &mut dyn Write) -> Result<(), ConvError> {
    const T: &str = "nusCompress.tcl";
    let (own, nus_args) = match args.iter().position(|a| a == "-nusArgs") {
        Some(i) => (&args[..i], &args[i + 1..]),
        None => (args, &[][..]),
    };
    let p = parse(T, own, COMPRESS_OPTIONS)?;
    if p.has("-help") {
        let _ = stderr.write_all(COMPRESS_HELP.as_bytes());
        return Ok(());
    }
    let mode = p.value("-mode").unwrap_or("pipe").to_ascii_lowercase();
    let compress = p.last_of(&["-compress"], &["-nocompress"]).unwrap_or(true);
    if mode != "pipe" || compress {
        return Err(bad(
            T,
            "spex-nus supports only -mode pipe -nocompress (compression to NUS 2D is not implemented)",
        ));
    }
    // nusCompress.tcl hands the mask to nusExpand.tcl with only -nusArgs,
    // -sample and -mode; its own schedule options do not apply.
    let np = parse("nusExpand.tcl", nus_args, EXPAND_OPTIONS)?;
    refuse(
        "nusExpand.tcl",
        &np,
        &["-in", "-out", "-sample", "-mode", "-type"],
        "is set by nusCompress.tcl itself",
    )?;
    let input = p
        .value("-in")
        .filter(|v| !v.eq_ignore_ascii_case("auto"))
        .ok_or_else(|| bad(T, "-in is required"))?;
    let sample = schedule_path(T, cwd, &p)?;
    let auto = |name: &str| {
        p.value(name)
            .filter(|v| !v.eq_ignore_ascii_case("auto"))
            .map(str::to_owned)
    };
    let mut mask_opts = mask_options("nusExpand.tcl", &np)?;
    mask_opts.expand = false;
    let req = ResampleRequest {
        input: input.to_owned(),
        sample: sample.to_string_lossy().into_owned(),
        out: auto("-out"),
        mask: auto("-mask"),
        schedule: schedule_options("nusExpand.tcl", &np)?,
        mask_opts,
    };
    let r = pipe::resample(cwd, &req)?;
    // nusCompress.tcl prints its report before it writes; spex prints it
    // once the files are written, with the names as given.
    // -verb is the default; -noverb wins.
    if !p.has("-noverb") {
        let header = pipe::read_header(&cwd.join(pipe::first_file(input)?))?;
        let sample_name = p
            .value("-sample")
            .filter(|v| !v.eq_ignore_ascii_case("auto"))
            .map(str::to_owned)
            .unwrap_or_else(|| sample.display().to_string());
        let text = report::compress_report(
            &header,
            &report::CompressNames {
                input,
                sample: &sample_name,
                out: &r.out,
                mask: &r.mask,
                bin_type: &report::nmr_bin_type("Unknown"),
            },
            r.sample_count,
        )?;
        let _ = stderr.write_all(text.as_bytes());
    }
    Ok(())
}

/// Entry point of the `spex-nus` binary: dispatches on the name it was run
/// as (`nusExpand.tcl`, `nusCompress.tcl`), or on its first argument.
/// Returns the exit status.
pub fn main_with(argv: &[String]) -> i32 {
    let invoked = argv
        .first()
        .and_then(|a| Path::new(a).file_name())
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let (tool, rest) = match invoked.as_str() {
        "nusExpand.tcl" | "nusCompress.tcl" | "addPipe.tcl" | "readROI" | "sortRList.tcl" => {
            (invoked.clone(), argv.get(1..).unwrap_or(&[]))
        }
        _ => match argv.get(1) {
            Some(t) => (t.clone(), argv.get(2..).unwrap_or(&[])),
            None => (String::new(), &[][..]),
        },
    };
    let cwd = match std::env::current_dir() {
        Ok(d) => d,
        Err(e) => {
            eprintln!("spex-nus: {e}");
            return 1;
        }
    };
    let mut stderr = std::io::stderr();
    let result = match tool.as_str() {
        "nusExpand.tcl" => {
            let stdout = std::io::stdout();
            let mut out = std::io::BufWriter::new(stdout.lock());
            nus_expand(
                rest,
                &cwd,
                &mut std::io::stdin().lock(),
                &mut out,
                &mut stderr,
            )
        }
        "nusCompress.tcl" => nus_compress(rest, &cwd, &mut stderr),
        "addPipe.tcl" => super::standin::add_pipe(rest, &cwd),
        "readROI" => {
            let stdout = std::io::stdout();
            let mut out = stdout.lock();
            super::standin::read_roi(rest, &cwd, &mut out)
        }
        "sortRList.tcl" => sort_rlist(rest).map(|order| println!("{order}")),
        _ => {
            eprintln!(
                "usage: spex-nus nusExpand.tcl|nusCompress.tcl|addPipe.tcl|readROI|sortRList.tcl \
                 [options]\n\
                 (or run it through a link with one of those names)"
            );
            return 2;
        }
    };
    match result {
        Ok(()) => 0,
        Err(e) => {
            eprintln!("spex-nus ({tool}): {e}");
            if let Some(log) = std::env::var_os("SPEX_FAIL_LOG") {
                use std::io::Write as _;
                if let Ok(mut f) = std::fs::OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(log)
                {
                    let _ = writeln!(f, "{tool}: {e}");
                }
            }
            1
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| x.to_string()).collect()
    }

    /// The answers of NMRPipe 12.6's `sortRList.tcl` to the same arguments.
    #[test]
    fn sort_rlist_gives_nmrpipes_order() {
        let taus = "-r 20.0 60.0 100.0 200.0 600.0 800.0 1200.0 20.0 60.0 600.0";
        for (args, order) in [
            (format!("{taus} -up"), "1 8 2 9 3 4 5 10 6 7"),
            (format!("{taus} -down"), "7 6 5 10 4 3 2 9 1 8"),
            ("-r -5 3 -1e2 0 2.5 -5 -up".into(), "3 1 6 4 5 2"),
            ("-r -5 3 -1e2 0 2.5 -5 -down".into(), "2 5 4 1 6 3"),
            ("-r -5 3 -1e2 0 2.5 -5 -abs".into(), "4 5 2 1 6 3"),
            ("-n 4".into(), "1 2 3 4"),
        ] {
            let argv: Vec<String> = args.split(' ').map(String::from).collect();
            assert_eq!(sort_rlist(&argv).unwrap(), order, "{args}");
        }
        for refused in ["-r 10m 9m", "-r 010 9", "-r nan 1", "-r 1 -scale"] {
            let argv: Vec<String> = refused.split(' ').map(String::from).collect();
            assert!(sort_rlist(&argv).is_err(), "{refused}");
        }
    }

    #[test]
    fn parses_tcl_style_options() {
        let p = parse(
            "nusExpand.tcl",
            &s(&[
                "-mask", "-off", "1", "-2", "-in", "stdin", "-verb", "0", "-sum",
            ]),
            EXPAND_OPTIONS,
        )
        .unwrap();
        assert!(p.has("-mask"));
        assert_eq!(p.list("-off").unwrap(), ["1", "-2"]);
        assert_eq!(p.value("-in"), Some("stdin"));
        assert!(!verbose(&p));
        let o = schedule_options("nusExpand.tcl", &p).unwrap();
        assert_eq!(o.offsets, [1, -2, 1]);
        assert_eq!(combine(&p), Combine::Sum);
        assert!(parse("nusExpand.tcl", &s(&["-prof", "x"]), EXPAND_OPTIONS).is_err());
        assert!(parse("nusExpand.tcl", &s(&["-in"]), EXPAND_OPTIONS).is_err());
    }

    #[test]
    fn refuses_what_it_does_not_implement() {
        let dir = std::env::temp_dir().join(format!("spex-nus-cli-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("nuslist"), "0\n1\n").unwrap();
        let mut io = (Cursor::new(Vec::new()), Vec::new(), Vec::new());
        let mut run = |a: &[&str]| nus_expand(&s(a), &dir, &mut io.0, &mut io.1, &mut io.2);
        assert!(run(&["-mode", "varian"]).is_err());
        assert!(run(&["-mode", "pipe"]).is_err());
        assert!(run(&["-mode", "bruker", "-mask"]).is_err());
        let mut err = Vec::new();
        assert!(nus_compress(&s(&["-mode", "pipe", "-in", "x.fid"]), &dir, &mut err).is_err());
        assert!(
            nus_compress(
                &s(&["-nocompress", "-in", "x.fid", "-nusArgs", "-in", "y"]),
                &dir,
                &mut err
            )
            .is_err()
        );
        assert_eq!(main_with(&s(&["spex-nus"])), 2);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
