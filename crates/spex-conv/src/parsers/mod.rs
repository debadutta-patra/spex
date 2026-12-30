pub mod bruker;
pub mod delta;
pub mod interleave;
pub mod jcamp;
pub mod varian;

use std::path::Path;

use crate::ConvError;

pub(crate) fn read_text(path: &Path) -> Result<String, ConvError> {
    let bytes = std::fs::read(path).map_err(|e| ConvError::io(path, e))?;
    // Parameter files are ASCII but may carry Latin-1 in titles/comments.
    Ok(bytes.iter().map(|&b| b as char).collect())
}

/// Rounds `v` up to a multiple of `m`.
pub(crate) fn round_up(v: usize, m: usize) -> usize {
    v.div_ceil(m) * m
}
