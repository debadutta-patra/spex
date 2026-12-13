//! Native spectrometer header parsers (Bruker, Varian/Agilent, JEOL Delta)
//! and deterministic `fid.com` generator (`conv.tcl` parity).
//!
//! ```text
//! parsers::{bruker, varian, delta}  ->  model::ConversionSpec  ->  emitter::emit_fid_com
//! ```
//!
//! The generated scripts call only the 64-bit converters `bruk2pipe`,
//! `var2pipe` and `delta2pipe`; they never reference `nmrDraw`/`nmrWish`.

pub mod emitter;
pub mod error;
pub mod model;
pub mod parsers;

pub use emitter::emit_fid_com;
pub use error::ConvError;
pub use model::{AxisMode, ConversionSpec, DimSpec, Vendor};

use std::path::Path;

/// Detects the vendor of a spectrometer directory (or `.jdf` file) and
/// builds its [`ConversionSpec`].
pub fn spec_from_path(path: &Path) -> Result<ConversionSpec, ConvError> {
    if path.is_file() {
        return parsers::delta::DeltaFile::open(path)?.to_spec();
    }
    if path.join("acqus").is_file() {
        return parsers::bruker::BrukerDataset::open(path)?.to_spec();
    }
    if path.join("procpar").is_file() {
        return parsers::varian::VarianDataset::open(path)?.to_spec();
    }
    Err(ConvError::Format {
        format: "spectrometer directory",
        reason: format!(
            "{} has no acqus, procpar, or .jdf file",
            path.to_string_lossy()
        ),
    })
}
