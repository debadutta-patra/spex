//! Core 64-bit NMRPipe binary I/O, FDATA header parsing, axis calibration,
//! GDB `.tab` support, 1D DSP (FFT/Hilbert/phasing), peak picking, and Phase 3 models.

pub mod acme;
pub mod axis;
pub mod coupling;
pub mod csh;
pub mod dsp;
pub mod error;
pub mod extract;
pub mod fdata;
pub mod fits;
pub mod gdb;
pub mod hsqc_trosy;
pub mod models;
pub mod peaks;
pub mod project;
pub mod reader;
pub mod roi;
pub mod showhdr;
#[cfg(feature = "native-io")]
pub mod storage;
#[cfg(any(feature = "wasm", test))]
pub mod wasm;
pub mod wire;

pub use axis::AxisCalibration;
pub use error::CoreError;
pub use extract::{Extracted, extract_plane, extract_vector};
pub use fdata::{
    ByteOrder, FDATA_BYTES, FDATA_FLOATS, FDFLTORDER_MAGIC, FdataHeader, PhysicalAxis, SizeReading,
};
pub use gdb::{GdbTable, GdbValue};
pub use models::{ExpDecayFit, LinearFit, XyFitKind, XyFitOverlay, fit_xy_overlay};
pub use peaks::{
    DEFAULT_PICK_NOISE_MULT, Peak, PickOptions, PpmExclusion, calibrate_header, center_peak,
    peaks_to_gdb, pick,
};
pub use project::{
    Projection, ProjectionMode, ProjectionOptions, ProjectionPair, project, project_pair,
    project_plane_1d,
};
pub use reader::{
    DataLayout, MemorySpectrum, PackedStripsBuffer, PlaneBuffer, PlaneRequest, QuadComponent,
    Region2D, Slice1D, SpectrumReader, StripRequest,
};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn header_size_invariant() {
        assert_eq!(FDATA_BYTES, 2048);
    }
}
