//! NUS resampling of uniform data (nmrDraw's `-resample`, `P1-30`), natively.
//!
//! nmrDraw runs `resampleNMR.com`, which writes a uniform schedule with
//! `fakeNUS.com -nus 1.0` when there is none, then calls `nusCompress.tcl
//! -mode pipe -nocompress` (an `nmrWish` script). spex does both here with
//! `spex_conv::nus` (byte-identical, `spex-conv/tests/nus_reference.rs`).
//!
//! Like nmrDraw's start-up (probed 2026-12-19, `P1-32`), a resample also
//! leaves `resample.log` (`resampleNMR.com`'s error output: its four lines
//! and `nusCompress.tcl`'s report) and the sampling profile `profY.dat`
//! (`profYZ.dat` for 3D data) that `nusExpand.tcl` writes.

use std::path::Path;

use serde::{Deserialize, Serialize};
use spex_conv::nus::pipe::{self, MaskOptions, ResampleRequest};
use spex_conv::nus::report;
use spex_conv::nus::schedule::ScheduleOptions;

use crate::ServiceError;
use crate::files::write_atomic;

/// What to resample, as `resampleNMR.com`'s options. Paths are relative to
/// the request's directory.
#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ResampleNusRequest {
    /// The directory the other paths are relative to (the FID's).
    pub dir: String,
    /// `-in`: uniform time-domain data (`test.fid`, `fid/test%03d.fid`).
    pub input: String,
    /// `-sample`: the schedule (`nuslist_us`). Written first from `pattern`,
    /// or with every increment when it does not exist.
    pub schedule: String,
    /// `-out`; default `nus.fid` (2D) or `nus/test%03d.fid`.
    pub output: Option<String>,
    /// `-mask`; default `mask.fid` (2D) or `mask/test%03d.fid`.
    pub mask: Option<String>,
    /// Write the schedule from this pattern first, replacing the file. When
    /// absent an existing schedule is kept (a missing one gets every
    /// increment, as `resampleNMR.com` does).
    #[serde(default)]
    pub pattern: Option<NusPattern>,
}

/// A subsampling pattern for the schedule (spex's editor; nmrDraw has the
/// user edit `nuslist_us` by hand). Rows are the uniform schedule's
/// (`fakeNUS.com -nus 1.0`: Y fastest), so a 3D pattern picks (Y, Z) pairs.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum NusPattern {
    /// Every increment (the default schedule).
    All,
    /// Every `step`-th row, starting at row `offset`.
    Every { step: u32, offset: u32 },
    /// `count` rows chosen at random (row 0 always kept), reproducible
    /// from `seed`, in increasing order.
    Random { count: u32, seed: u32 },
    /// The schedule's text as typed.
    Text { text: String },
}

/// The files a resample wrote.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ResampledNus {
    pub output: String,
    pub mask: String,
    pub schedule: String,
    /// True when the schedule was written (from the pattern, or because it
    /// did not exist).
    pub schedule_written: bool,
    /// Sampled increments.
    pub sampled: usize,
    /// Rows of the uniform schedule (every increment).
    pub increments: usize,
    /// The schedule's text as written or read.
    pub schedule_text: String,
    /// The log nmrDraw keeps of the resample ([`RESAMPLE_LOG`]).
    pub log: String,
    /// The sampling profile (`profY.dat`, `profYZ.dat`), when written.
    pub profile: Option<String>,
}

/// nmrDraw's name for `resampleNMR.com`'s log, beside the data.
pub const RESAMPLE_LOG: &str = "resample.log";

/// The rows of `uniform` (one per line) that `pattern` keeps, as text.
pub fn pattern_schedule(uniform: &str, pattern: &NusPattern) -> Result<String, ServiceError> {
    let rows: Vec<&str> = uniform.lines().collect();
    let n = rows.len();
    let keep: Vec<usize> = match pattern {
        NusPattern::All => (0..n).collect(),
        NusPattern::Every { step, offset } => {
            if *step == 0 {
                return Err(ServiceError::BadRequest(
                    "NUS pattern: step must be at least 1".into(),
                ));
            }
            (*offset as usize..n).step_by(*step as usize).collect()
        }
        NusPattern::Random { count, seed } => {
            let count = *count as usize;
            if count == 0 || count > n {
                return Err(ServiceError::BadRequest(format!(
                    "NUS pattern: choose between 1 and {n} increments"
                )));
            }
            // Partial Fisher-Yates over rows 1.., splitmix64 from the seed.
            let mut state = u64::from(*seed);
            let mut next = move || {
                state = state.wrapping_add(0x9E37_79B9_7F4A_7C15);
                let mut z = state;
                z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
                z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
                z ^ (z >> 31)
            };
            let mut pool: Vec<usize> = (1..n).collect();
            for i in 0..count - 1 {
                let j = i + (next() % (pool.len() - i) as u64) as usize;
                pool.swap(i, j);
            }
            let mut keep = vec![0];
            keep.extend_from_slice(&pool[..count - 1]);
            keep.sort_unstable();
            keep
        }
        NusPattern::Text { text } => {
            let mut t = text.clone();
            if !t.is_empty() && !t.ends_with('\n') {
                t.push('\n');
            }
            return Ok(t);
        }
    };
    if keep.is_empty() {
        return Err(ServiceError::BadRequest(
            "NUS pattern: no increment is sampled".into(),
        ));
    }
    let mut out = String::new();
    for i in keep {
        out.push_str(rows[i]);
        out.push('\n');
    }
    Ok(out)
}

/// `resampleNMR.com -in <input> -sample <schedule> [-out] [-mask]` in
/// `dir`. Every file is staged and renamed into place. Blocking.
pub fn resample(dir: &Path, req: &ResampleNusRequest) -> Result<ResampledNus, ServiceError> {
    // Every file stays inside `dir` (the adapters sandbox only `dir`).
    for name in [
        Some(&req.input),
        Some(&req.schedule),
        req.output.as_ref(),
        req.mask.as_ref(),
    ]
    .into_iter()
    .flatten()
    {
        let p = Path::new(name);
        if name.is_empty()
            || p.is_absolute()
            || p.components().any(|c| {
                !matches!(
                    c,
                    std::path::Component::Normal(_) | std::path::Component::CurDir
                )
            })
        {
            return Err(ServiceError::BadRequest(format!(
                "{name:?}: give a path inside the data's directory"
            )));
        }
    }
    let first = dir.join(pipe::first_file(&req.input)?);
    let header = pipe::read_header(&first)?;
    let schedule_path = dir.join(&req.schedule);
    let uniform = pipe::uniform_schedule_for(&header)?;
    let increments = uniform.lines().count();
    let text = match &req.pattern {
        Some(p) => Some(pattern_schedule(&uniform, p)?),
        None if !schedule_path.exists() => Some(uniform),
        None => None,
    };
    let schedule_written = text.is_some();
    if let Some(text) = &text {
        write_atomic(&schedule_path, text.as_bytes())?;
    }
    // resampleNMR.com's Auto names.
    let plane_series = header.dim_count() >= 3;
    let output = req.output.clone().unwrap_or_else(|| {
        if plane_series {
            "nus/test%03d.fid"
        } else {
            "nus.fid"
        }
        .into()
    });
    let mask = req.mask.clone().unwrap_or_else(|| {
        if plane_series {
            "mask/test%03d.fid"
        } else {
            "mask.fid"
        }
        .into()
    });
    let r = pipe::resample(
        dir,
        &ResampleRequest {
            input: req.input.clone(),
            sample: req.schedule.clone(),
            out: Some(output),
            mask: Some(mask),
            schedule: ScheduleOptions::default(),
            mask_opts: MaskOptions::default(),
        },
    )?;
    let log = report::resample_log(
        &header,
        &report::CompressNames {
            input: &req.input,
            sample: &req.schedule,
            out: &r.out,
            mask: &r.mask,
            bin_type: &report::nmr_bin_type(spex_runner::env::DEFAULT_BINTYPE),
        },
        r.sample_count,
    )?;
    write_atomic(&dir.join(RESAMPLE_LOG), log.as_bytes())?;
    Ok(ResampledNus {
        output: r.out,
        mask: r.mask,
        schedule: req.schedule.clone(),
        schedule_written,
        sampled: r.sampled,
        increments,
        log: RESAMPLE_LOG.into(),
        profile: r
            .profile
            .as_ref()
            .and_then(|p| p.file_name())
            .map(|n| n.to_string_lossy().into_owned()),
        schedule_text: match text {
            Some(t) => t,
            None => std::fs::read_to_string(&schedule_path)
                .map_err(|e| ServiceError::Io(format!("{}: {e}", schedule_path.display())))?,
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(name: &str) -> std::path::PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../spex-conv/tests/data/nus/hsqc_resample_cut")
            .join(name)
    }

    fn probe(name: &str) -> std::path::PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../fixtures/nmrdraw-probes-2026-12-19/rs-start")
            .join(name)
    }

    #[test]
    fn resample_writes_the_default_schedule_then_matches_nmrdraw() {
        let dir = std::env::temp_dir().join(format!("spex-service-nus-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::copy(fixture("test.fid"), dir.join("test.fid")).unwrap();
        let mut req = ResampleNusRequest {
            dir: String::new(),
            input: "test.fid".into(),
            schedule: "nuslist_us".into(),
            output: None,
            mask: None,
            pattern: None,
        };
        let r = resample(&dir, &req).unwrap();
        assert!(r.schedule_written);
        assert_eq!(
            (r.output.as_str(), r.mask.as_str()),
            ("nus.fid", "mask.fid")
        );
        assert_eq!(r.sampled, 256);
        let outside = ResampleNusRequest {
            output: Some("../nus.fid".into()),
            ..req.clone()
        };
        assert!(matches!(
            resample(&dir, &outside),
            Err(ServiceError::BadRequest(_))
        ));
        for f in ["nuslist_us", "nus.fid", "mask.fid"] {
            assert!(
                std::fs::read(dir.join(f)).unwrap() == std::fs::read(fixture(f)).unwrap(),
                "{f} differs from nmrDraw's"
            );
        }
        // nmrDraw's start-up files (P1-32): the cut keeps the HSQC's Y axis,
        // so its profile is the probe's; the log has the cut's X size.
        assert_eq!(r.log, "resample.log");
        assert_eq!(r.profile.as_deref(), Some("profY.dat"));
        assert!(
            std::fs::read(dir.join("profY.dat")).unwrap()
                == std::fs::read(probe("profY.dat")).unwrap()
        );
        let log = std::fs::read_to_string(dir.join("resample.log")).unwrap();
        let probe_log = std::fs::read_to_string(probe("resample.log")).unwrap();
        let differing: Vec<(&str, &str)> = log
            .lines()
            .zip(probe_log.lines())
            .filter(|(a, b)| a != b)
            .collect();
        assert_eq!(log.lines().count(), probe_log.lines().count());
        assert!(
            differing.iter().all(|(a, _)| a.contains("X-Size")
                || a.contains("Words Per Sample")
                || a.contains("Binary Type")),
            "{differing:?}"
        );
        // An edited schedule is kept.
        std::fs::write(dir.join("nuslist_us"), "    0\n    3\n").unwrap();
        let r = resample(&dir, &req).unwrap();
        assert!(!r.schedule_written);
        assert_eq!(r.sampled, 2);
        assert_eq!(r.schedule_text, "    0\n    3\n");
        // Every second increment; then back to every increment, as nmrDraw's.
        req.pattern = Some(NusPattern::Every { step: 2, offset: 0 });
        let r = resample(&dir, &req).unwrap();
        assert!(r.schedule_written);
        assert_eq!((r.sampled, r.increments), (128, 256));
        assert!(r.schedule_text.starts_with("    0\n    2\n    4\n"));
        req.pattern = Some(NusPattern::All);
        resample(&dir, &req).unwrap();
        for f in ["nuslist_us", "nus.fid", "mask.fid"] {
            assert!(std::fs::read(dir.join(f)).unwrap() == std::fs::read(fixture(f)).unwrap());
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }
}

/// The ticket's parity gate at full size, through the service (what the
/// panel calls on entering NUS Resampling mode): with
/// `SPEX_NUS_REF=~/spex-try/nus-ref`, the default resample of the HSQC is
/// byte-identical to nmrDraw's `-resample` output.
#[cfg(test)]
mod full_size {
    use super::*;

    #[test]
    fn default_resample_equals_nmrdraw_on_the_hsqc() {
        let Some(r) = std::env::var_os("SPEX_NUS_REF")
            .map(|d| Path::new(&d).join("hsqc-resample"))
            .filter(|d| d.join("test.fid").is_file())
        else {
            eprintln!("skipped: set SPEX_NUS_REF=~/spex-try/nus-ref");
            return;
        };
        let dir = std::env::temp_dir().join(format!("spex-service-hsqc-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::copy(r.join("test.fid"), dir.join("test.fid")).unwrap();
        let res = resample(
            &dir,
            &ResampleNusRequest {
                dir: String::new(),
                input: "test.fid".into(),
                schedule: "nuslist_us".into(),
                output: None,
                mask: None,
                pattern: None,
            },
        )
        .unwrap();
        assert_eq!((res.sampled, res.increments), (256, 256));
        for f in ["nuslist_us", "nus.fid", "mask.fid"] {
            assert!(
                std::fs::read(dir.join(f)).unwrap() == std::fs::read(r.join(f)).unwrap(),
                "{f} differs from nmrDraw's"
            );
        }
        // The start-up files nmrDraw wrote in the 2026-12-19 probe (P1-32).
        let probe = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../fixtures/nmrdraw-probes-2026-12-19/rs-start");
        for f in ["resample.log", "profY.dat"] {
            assert!(
                std::fs::read(dir.join(f)).unwrap() == std::fs::read(probe.join(f)).unwrap(),
                "{f} differs from nmrDraw's"
            );
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }
}

#[cfg(test)]
mod pattern_tests {
    use super::*;

    const U: &str = "    0\n    1\n    2\n    3\n    4\n    5\n";

    #[test]
    fn patterns() {
        let every = |step, offset| pattern_schedule(U, &NusPattern::Every { step, offset });
        assert_eq!(every(2, 0).unwrap(), "    0\n    2\n    4\n");
        assert_eq!(every(3, 1).unwrap(), "    1\n    4\n");
        assert!(every(0, 0).is_err());
        assert!(every(1, 9).is_err());
        let random =
            |count, seed| pattern_schedule(U, &NusPattern::Random { count, seed }).unwrap();
        let r = random(3, 7);
        assert_eq!(r, random(3, 7), "reproducible");
        assert_eq!(r.lines().count(), 3);
        assert!(r.starts_with("    0\n"));
        let rows: Vec<&str> = r.lines().collect();
        assert!(rows.windows(2).all(|w| w[0] < w[1]), "sorted, distinct");
        assert_eq!(random(6, 1), U);
        assert!(pattern_schedule(U, &NusPattern::Random { count: 7, seed: 0 }).is_err());
        assert_eq!(
            pattern_schedule(
                U,
                &NusPattern::Text {
                    text: " 1\n 3".into()
                }
            )
            .unwrap(),
            " 1\n 3\n"
        );
        assert_eq!(pattern_schedule(U, &NusPattern::All).unwrap(), U);
    }
}
