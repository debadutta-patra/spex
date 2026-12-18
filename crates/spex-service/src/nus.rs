//! NUS resampling of uniform data (nmrDraw's `-resample`, `P1-30`), natively.
//!
//! nmrDraw runs `resampleNMR.com`, which writes a uniform schedule with
//! `fakeNUS.com -nus 1.0` when there is none, then calls `nusCompress.tcl
//! -mode pipe -nocompress` (an `nmrWish` script). spex does both here with
//! `spex_conv::nus` (byte-identical, `spex-conv/tests/nus_reference.rs`).

use std::path::Path;

use serde::{Deserialize, Serialize};
use spex_conv::nus::pipe::{self, MaskOptions, ResampleRequest};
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
    /// `-in`: uniform time-domain data (`test.fid`, `fid/test%03d.fid`).
    pub input: String,
    /// `-sample`: the schedule (`nuslist_us`). Written with every increment
    /// first when it does not exist.
    pub schedule: String,
    /// `-out`; default `nus.fid` (2D) or `nus/test%03d.fid`.
    pub output: Option<String>,
    /// `-mask`; default `mask.fid` (2D) or `mask/test%03d.fid`.
    pub mask: Option<String>,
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
    /// True when the schedule was written (it did not exist).
    pub schedule_written: bool,
    /// Sampled increments.
    pub sampled: usize,
}

/// `resampleNMR.com -in <input> -sample <schedule> [-out] [-mask]` in
/// `dir`. Every file is staged and renamed into place. Blocking.
pub fn resample(dir: &Path, req: &ResampleNusRequest) -> Result<ResampledNus, ServiceError> {
    let first = dir.join(pipe::first_file(&req.input)?);
    let header = pipe::read_header(&first)?;
    let schedule_path = dir.join(&req.schedule);
    let schedule_written = !schedule_path.exists();
    if schedule_written {
        write_atomic(
            &schedule_path,
            pipe::uniform_schedule_for(&header)?.as_bytes(),
        )?;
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
    Ok(ResampledNus {
        output: r.out,
        mask: r.mask,
        schedule: req.schedule.clone(),
        schedule_written,
        sampled: r.sampled,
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

    #[test]
    fn resample_writes_the_default_schedule_then_matches_nmrdraw() {
        let dir = std::env::temp_dir().join(format!("spex-service-nus-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::copy(fixture("test.fid"), dir.join("test.fid")).unwrap();
        let req = ResampleNusRequest {
            input: "test.fid".into(),
            schedule: "nuslist_us".into(),
            output: None,
            mask: None,
        };
        let r = resample(&dir, &req).unwrap();
        assert!(r.schedule_written);
        assert_eq!(
            (r.output.as_str(), r.mask.as_str()),
            ("nus.fid", "mask.fid")
        );
        assert_eq!(r.sampled, 256);
        for f in ["nuslist_us", "nus.fid", "mask.fid"] {
            assert!(
                std::fs::read(dir.join(f)).unwrap() == std::fs::read(fixture(f)).unwrap(),
                "{f} differs from nmrDraw's"
            );
        }
        // An edited schedule is kept.
        std::fs::write(dir.join("nuslist_us"), "    0\n    3\n").unwrap();
        let r = resample(&dir, &req).unwrap();
        assert!(!r.schedule_written);
        assert_eq!(r.sampled, 2);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
