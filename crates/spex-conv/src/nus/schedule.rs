//! NUS sampling schedules, read the way NMRPipe reads them.
//!
//! - [`parse_schedule`] is `nusExpand.tcl`'s reader (`getSampleSchedule`):
//!   every value of every data line goes into one flat list, which is cut
//!   into samples of `dimCount - 1` increments (plus a weight when the
//!   schedule has one). So a Bruker `nuslist` (one row per sample), a
//!   Varian `sampling.sch` and a 1D schedule wrapped over several values per
//!   line all read the same way.
//! - [`nus_info`] is `getNUSInfo.tcl`'s summary (format, dimension count,
//!   sample count, offset, extents), without its Bruker/Varian parameter
//!   file lookups.
//! - [`find_schedules`] is `findNUSInput` (`fdatap.tcl`): the schedule files
//!   NMRPipe looks for in a directory.
//! - [`uniform_schedule`] is `fakeNUS.com -nus 1.0`: every increment, as
//!   nmrDraw writes `nuslist_us` for `-resample`.

use std::path::{Path, PathBuf};

use crate::ConvError;

/// Where a schedule line keeps its weight (`-wLoc`, `-hasW`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum WeightLoc {
    /// No weights (the default).
    #[default]
    None,
    /// The last item of the first data line (`-hasW`, `-wLoc Auto`).
    Last,
    /// Item `k` of each sample, 0-based.
    At(usize),
}

/// How to read a schedule: `nusExpand.tcl`'s schedule options.
#[derive(Debug, Clone, PartialEq)]
pub struct ScheduleOptions {
    /// `-ndim`: dimension count of the data; `None` derives it from the
    /// first data line (1 item → 2D, 2 → 3D, 3 → 4D, else 2D).
    pub dim_count: Option<usize>,
    /// `-rev`: reverse the items of each line first.
    pub rev: bool,
    /// `-yLoc -zLoc -aLoc`: item of each increment within a sample.
    pub locs: [usize; 3],
    /// `-wLoc` / `-hasW`.
    pub weight: WeightLoc,
    /// `-sampleCount`: keep only this many samples.
    pub sample_count: Option<usize>,
    /// `-offY -offZ -offA` (or `-off`): subtracted from each increment.
    pub offsets: [i64; 3],
    /// `-skip`: 0-based sample indices whose weight becomes 0.
    pub skip: Vec<usize>,
}

impl Default for ScheduleOptions {
    fn default() -> Self {
        ScheduleOptions {
            dim_count: None,
            rev: false,
            locs: [0, 1, 2],
            weight: WeightLoc::None,
            sample_count: None,
            offsets: [0; 3],
            skip: Vec::new(),
        }
    }
}

/// One sample: its increments (Y, Z, A; only the first `dim_count - 1`
/// count) after the offsets, and its weight.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Sample {
    pub inc: [i64; 3],
    pub weight: f64,
}

/// A schedule as `nusExpand.tcl` reads it.
#[derive(Debug, Clone, PartialEq)]
pub struct Schedule {
    /// Dimension count of the data (2 to 4).
    pub dim_count: usize,
    /// Samples in file order.
    pub samples: Vec<Sample>,
}

impl Schedule {
    /// Indirect (NUS) dimensions: `dim_count - 1`.
    pub fn nus_dims(&self) -> usize {
        self.dim_count - 1
    }

    /// Largest increment + 1 along indirect dimension `k` (0 = Y), 0 when
    /// no sample has a non-negative increment there.
    pub fn extent(&self, k: usize) -> usize {
        self.samples
            .iter()
            .map(|s| s.inc[k])
            .filter(|&i| i >= 0)
            .max()
            .map_or(0, |m| m as usize + 1)
    }

    /// The schedule of plain rows (a Bruker `nuslist`, weights all 1).
    pub fn from_rows(rows: &[Vec<u32>]) -> Result<Self, ConvError> {
        let n = rows.first().map_or(0, Vec::len);
        if !(1..=3).contains(&n) || rows.iter().any(|r| r.len() != n) {
            return Err(bad(format!(
                "rows need 1 to 3 columns, all the same, got {n}"
            )));
        }
        let samples = rows
            .iter()
            .map(|r| {
                let mut inc = [0i64; 3];
                for (k, &v) in r.iter().enumerate() {
                    inc[k] = i64::from(v);
                }
                Sample { inc, weight: 1.0 }
            })
            .collect();
        Ok(Schedule {
            dim_count: n + 1,
            samples,
        })
    }
}

fn bad(reason: String) -> ConvError {
    ConvError::Format {
        format: "NUS schedule",
        reason,
    }
}

/// Data lines of a schedule: trimmed, blank lines and lines starting with
/// `#` dropped (as NMRPipe's readers do), each split into items.
fn data_lines(text: &str, rev: bool) -> Vec<Vec<&str>> {
    text.lines()
        .filter_map(|l| {
            let mut items: Vec<&str> = l.split_whitespace().collect();
            if items.is_empty() || items[0].starts_with('#') {
                return None;
            }
            if rev {
                items.reverse();
            }
            Some(items)
        })
        .collect()
}

/// Reads a schedule as `nusExpand.tcl` does (see the module docs).
pub fn parse_schedule(text: &str, opts: &ScheduleOptions) -> Result<Schedule, ConvError> {
    let lines = data_lines(text, opts.rev);
    let first = lines
        .first()
        .ok_or_else(|| bad("the schedule has no samples".into()))?;
    let weight_loc = match opts.weight {
        WeightLoc::None => None,
        WeightLoc::Last => Some(first.len() - 1),
        WeightLoc::At(k) => Some(k),
    };
    let dim_count = match opts.dim_count {
        Some(n) => n,
        None => match first.len() - usize::from(weight_loc.is_some()) {
            2 => 3,
            3 => 4,
            _ => 2,
        },
    };
    if !(2..=4).contains(&dim_count) {
        return Err(bad(format!("dimension count {dim_count} is not 2 to 4")));
    }
    let values: Vec<&str> = lines.iter().flatten().copied().collect();
    let per = dim_count - 1 + usize::from(weight_loc.is_some());
    if !values.len().is_multiple_of(per) {
        return Err(bad(format!(
            "{} values is not a multiple of {per}",
            values.len()
        )));
    }
    let mut count = values.len() / per;
    if let Some(n) = opts.sample_count {
        count = count.min(n);
    }
    let mut samples = Vec::with_capacity(count);
    for (s, chunk) in values.chunks(per).take(count).enumerate() {
        let mut inc = [0i64; 3];
        for (k, slot) in inc.iter_mut().enumerate().take(dim_count - 1) {
            let item = chunk.get(opts.locs[k]).copied().unwrap_or("");
            let v: i64 = item
                .parse()
                .map_err(|_| bad(format!("sample {} has a bad increment {item:?}", s + 1)))?;
            *slot = v - opts.offsets[k];
        }
        let mut weight = match weight_loc {
            None => 1.0,
            Some(w) => {
                let item = chunk.get(w).copied().unwrap_or("");
                item.parse::<f64>()
                    .map_err(|_| bad(format!("sample {} has a bad weight {item:?}", s + 1)))?
            }
        };
        if opts.skip.contains(&s) {
            weight = 0.0;
        }
        samples.push(Sample { inc, weight });
    }
    Ok(Schedule { dim_count, samples })
}

/// `getNUSInfo.tcl`'s `nusFormat`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NusFormat {
    /// The same number of integer items on every line (1 to 6): one sample
    /// per line, one column per indirect dimension.
    Nd,
    /// More than 6 items on some line: a wrapped list of Y increments.
    TwoD,
    /// Anything else with data in it.
    Unknown,
    /// No data.
    Bad,
}

/// What `getNUSInfo.tcl` reports about a schedule.
#[derive(Debug, Clone, PartialEq)]
pub struct NusInfo {
    pub format: NusFormat,
    /// Dimension count of the data (`nusDimCount`).
    pub dim_count: usize,
    /// Samples used: the explicit count, capped at [`Self::sample_count_max`].
    pub sample_count: usize,
    /// Samples in the file.
    pub sample_count_max: usize,
    /// Smallest increment in the file (the origin, usually 0).
    pub offset: i64,
    /// Largest increment + 1 - offset per indirect dimension, over the
    /// samples used (`yTNUS`, `zTNUS`, `aTNUS`).
    pub extents: Vec<i64>,
}

/// Summarizes a schedule as `getNUSInfo.tcl` does when it has no
/// spectrometer parameter files to read (`-parmDir None`), with an
/// optional `-sampleCount`.
pub fn nus_info(text: &str, sample_count: Option<usize>, rev: bool) -> NusInfo {
    let lines = data_lines(text, rev);
    let min_items = lines.iter().map(Vec::len).min().unwrap_or(0);
    let max_items = lines.iter().map(Vec::len).max().unwrap_or(0);
    let all_int = lines.iter().flatten().all(|t| t.parse::<i64>().is_ok());
    let ints: Vec<i64> = lines
        .iter()
        .flatten()
        .filter_map(|t| t.parse().ok())
        .collect();
    let offset = ints.iter().copied().min().unwrap_or(0);
    let max_of = |v: &[i64]| v.iter().copied().max().unwrap_or(0);
    if max_items < 1 {
        return NusInfo {
            format: NusFormat::Bad,
            dim_count: 0,
            sample_count: 0,
            sample_count_max: 0,
            offset: 0,
            extents: Vec::new(),
        };
    }
    if max_items > 6 {
        let max = ints.len();
        let n = sample_count.unwrap_or(max).min(max);
        return NusInfo {
            format: NusFormat::TwoD,
            dim_count: 3,
            sample_count: n,
            sample_count_max: max,
            offset,
            extents: vec![max_of(&ints[..n]) + 1 - offset],
        };
    }
    if min_items == max_items && all_int {
        let max = lines.len();
        let n = sample_count.unwrap_or(max).min(max);
        let extents = (0..min_items)
            .map(|k| {
                let col: Vec<i64> = lines[..n].iter().map(|l| l[k].parse().unwrap()).collect();
                max_of(&col) + 1 - offset
            })
            .collect();
        return NusInfo {
            format: NusFormat::Nd,
            dim_count: min_items + 1,
            sample_count: n,
            sample_count_max: max,
            offset,
            extents,
        };
    }
    let max = lines.iter().filter(|l| !l.is_empty()).count();
    NusInfo {
        format: NusFormat::Unknown,
        dim_count: 2,
        sample_count: sample_count.unwrap_or(max).min(max),
        sample_count_max: max,
        offset: 0,
        extents: vec![0],
    }
}

/// The schedule files NMRPipe looks for in `dir`, in its order
/// (`findNUSInput`): `nuslist`, `sampling.sch`, `schedule<dir name>`, then
/// `schedule*` sorted, then `*.hdr_3`, `*.sched`, `vclist.*` and `vclist`.
/// A name may appear twice, as in NMRPipe; take the first.
pub fn find_schedules(dir: &Path) -> Vec<PathBuf> {
    let mut names: Vec<String> = match std::fs::read_dir(dir) {
        Ok(rd) => rd
            .filter_map(|e| e.ok())
            .filter(|e| e.path().is_file())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect(),
        Err(_) => return Vec::new(),
    };
    names.sort();
    let tail = dir
        .canonicalize()
        .ok()
        .and_then(|p| p.file_name().map(|n| n.to_string_lossy().into_owned()))
        .unwrap_or_default();
    let mut out = Vec::new();
    for name in [
        "nuslist".to_owned(),
        "sampling.sch".to_owned(),
        format!("schedule{tail}"),
    ] {
        if names.contains(&name) {
            out.push(dir.join(name));
        }
    }
    out.extend(
        names
            .iter()
            .filter(|n| n.starts_with("schedule"))
            .map(|n| dir.join(n)),
    );
    for pred in [
        (|n: &str| n.ends_with(".hdr_3")) as fn(&str) -> bool,
        |n| n.ends_with(".sched"),
        |n| n.starts_with("vclist."),
        |n| n == "vclist",
    ] {
        out.extend(names.iter().filter(|n| pred(n)).map(|n| dir.join(n)));
    }
    out
}

/// `fakeNUS.com -nus 1.0`: every increment of a `dim_count`D data set with
/// `sizes` complex increments along Y, Z and A (`NDAPOD`), Y fastest, one
/// line each (`" %4d"` per increment). 1D data gives an empty schedule.
pub fn uniform_schedule(dim_count: usize, sizes: [usize; 3]) -> String {
    let n = dim_count.saturating_sub(1).min(3);
    if n == 0 {
        return String::new();
    }
    let mut out = String::new();
    let (yt, zt, at) = (
        sizes[0],
        if n >= 2 { sizes[1] } else { 1 },
        if n >= 3 { sizes[2] } else { 1 },
    );
    for ia in 0..at {
        for iz in 0..zt {
            for iy in 0..yt {
                for v in [iy, iz, ia].iter().take(n) {
                    out.push_str(&format!(" {v:4}"));
                }
                out.push('\n');
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_nuslist_rows_and_wrapped_lists() {
        let s = parse_schedule("0 0\n# c\n\n3 1\n2 5\n", &ScheduleOptions::default()).unwrap();
        assert_eq!(s.dim_count, 3);
        assert_eq!(s.samples.len(), 3);
        assert_eq!(s.samples[2].inc, [2, 5, 0]);
        assert_eq!((s.extent(0), s.extent(1)), (4, 6));

        // A 1D schedule wrapped 8 per line reads as 2D samples.
        let wrapped = "0 1 2 3 5 8 13 21\n34 55\n";
        let s = parse_schedule(wrapped, &ScheduleOptions::default()).unwrap();
        assert_eq!(s.dim_count, 2);
        assert_eq!(s.samples.len(), 10);
        assert_eq!(s.samples[9].inc[0], 55);
        let info = nus_info(wrapped, None, false);
        assert_eq!(info.format, NusFormat::TwoD);
        assert_eq!(info.extents, vec![56]);
    }

    #[test]
    fn options_count_offset_reverse_weights_and_skips() {
        let text = "1 1 0.5\n2 3 1.0\n4 2 0.0\n";
        let opts = ScheduleOptions {
            weight: WeightLoc::Last,
            offsets: [1, 1, 0],
            sample_count: Some(2),
            skip: vec![0],
            ..Default::default()
        };
        let s = parse_schedule(text, &opts).unwrap();
        assert_eq!(s.dim_count, 3);
        assert_eq!(s.samples.len(), 2);
        assert_eq!(s.samples[0].inc, [0, 0, 0]);
        assert_eq!(s.samples[0].weight, 0.0);
        assert_eq!(s.samples[1].weight, 1.0);

        let rev = ScheduleOptions {
            rev: true,
            ..Default::default()
        };
        let s = parse_schedule("1 7\n", &rev).unwrap();
        assert_eq!(s.samples[0].inc, [7, 1, 0]);

        assert!(parse_schedule("1 2\n3\n", &ScheduleOptions::default()).is_err());
        assert!(parse_schedule("x\n", &ScheduleOptions::default()).is_err());
        assert!(parse_schedule("# only\n", &ScheduleOptions::default()).is_err());
    }

    #[test]
    fn info_of_nd_and_one_based_schedules() {
        let info = nus_info("1 1\n2 4\n3 2\n", Some(2), false);
        assert_eq!(info.format, NusFormat::Nd);
        assert_eq!(info.dim_count, 3);
        assert_eq!((info.sample_count, info.sample_count_max), (2, 3));
        assert_eq!(info.offset, 1);
        assert_eq!(info.extents, vec![2, 4]);
        assert_eq!(nus_info("\n#\n", None, false).format, NusFormat::Bad);
        assert_eq!(nus_info("1 2\n3\n", None, false).format, NusFormat::Unknown);
    }

    #[test]
    fn uniform_schedule_matches_fakenus_layout() {
        assert_eq!(uniform_schedule(2, [3, 0, 0]), "    0\n    1\n    2\n");
        assert_eq!(
            uniform_schedule(3, [2, 2, 0]),
            "    0    0\n    1    0\n    0    1\n    1    1\n"
        );
        assert_eq!(uniform_schedule(1, [5, 0, 0]), "");
    }

    #[test]
    fn finds_schedules_in_nmrpipe_order() {
        let dir = std::env::temp_dir().join(format!("spex-nus-find-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        for f in [
            "vclist",
            "a.sched",
            "schedule_b",
            "nuslist",
            "sampling.sch",
            "other",
        ] {
            std::fs::write(dir.join(f), "0\n").unwrap();
        }
        let found: Vec<String> = find_schedules(&dir)
            .iter()
            .map(|p| p.file_name().unwrap().to_string_lossy().into_owned())
            .collect();
        assert_eq!(
            found,
            ["nuslist", "sampling.sch", "schedule_b", "a.sched", "vclist"]
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
