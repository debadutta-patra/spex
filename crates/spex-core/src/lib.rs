//! Core 64-bit NMRPipe binary I/O, FDATA header parsing, axis calibration,
//! GDB `.tab` support, 1D DSP (FFT/Hilbert/phasing), peak picking, and Phase 3 models.

pub mod axis;
pub mod dsp;
pub mod error;
pub mod extract;
pub mod fdata;
pub mod gdb;
pub mod project;
pub mod reader;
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
pub use project::{Projection, ProjectionMode, ProjectionOptions, ProjectionPair, project};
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
