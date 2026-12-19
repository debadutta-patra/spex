//! Non-uniformly sampled (NUS) data, natively.
//!
//! NMRPipe handles NUS data with `nusExpand.tcl`, `nusCompress.tcl` and
//! `getNUSInfo.tcl`, which run under `nmrWish` and so are out of bounds for
//! spex (invariant 1). This module does the same work:
//!
//! - [`expand`]: a sampled Bruker `ser` into the uniform `ser_full`
//!   (`nusExpand.tcl -mode bruker`).
//! - [`pipe`]: the sampling mask of an expanded NMRPipe FID
//!   (`nusExpand.tcl -mask -noexpand -mode pipe`) and resampling of uniform
//!   data with a schedule (`nusCompress.tcl -mode pipe -nocompress`).
//! - [`schedule`]: reading schedules (`nuslist`, `sampling.sch`, ...) as
//!   NMRPipe does, and the uniform schedule nmrDraw writes for `-resample`.
//! - [`cli`]: the `spex-nus` stand-ins, which take `nusExpand.tcl`'s and
//!   `nusCompress.tcl`'s argument lists, for NMRPipe scripts that call them.
//! - [`standin`]: `addPipe.tcl` and `readROI`'s statistics mode, which the
//!   IST reconstruction scripts call.
//! - [`report`]: `nusCompress.tcl`'s report (`resample.log`) and the sampling
//!   profile `nusExpand.tcl` writes (`profY.dat`).
//! - [`roi`]: `readROI`'s complex region reads, which NMRPipe's plane
//!   extraction scripts (`ext_xy.com`, `ext_xz.com`, `ext_xa.com`) make.

pub mod cli;
pub mod expand;
pub mod pipe;
pub mod report;
pub mod roi;
pub mod schedule;
pub mod standin;

pub use expand::{Combine, SER_FULL, expand_bruker};

/// The mask an NMRPipe conversion writes next to its output, as `conv.tcl`
/// names it: `./mask/<file>` for a `%` template (`./fid/test%03d.fid` gives
/// `./mask/test%03d.fid`), `./mask.fid` otherwise.
pub fn mask_name_for(output: &str) -> String {
    if pipe::fmt_count(output) > 0 {
        let tail = std::path::Path::new(output)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();
        format!("./mask/{tail}")
    } else {
        "./mask.fid".into()
    }
}
