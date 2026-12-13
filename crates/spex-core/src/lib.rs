//! Core 64-bit NMRPipe binary I/O, FDATA header parsing, axis calibration,
//! GDB `.tab` support, 1D DSP (FFT/Hilbert/phasing), peak picking, and Phase 3 models.

pub mod axis;
pub mod dsp;
pub mod error;
pub mod fdata;
#[cfg(feature = "native-io")]
pub mod storage;
pub mod wire;

pub use axis::AxisCalibration;
pub use error::CoreError;
pub use fdata::{FDATA_BYTES, FDATA_FLOATS, FDFLTORDER_MAGIC, FdataHeader, PhysicalAxis};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn header_size_invariant() {
        assert_eq!(FDATA_BYTES, 2048);
    }
}
