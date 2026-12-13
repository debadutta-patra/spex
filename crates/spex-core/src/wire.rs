//! Binary wire encoding for spectral data (`SYSTEM_ARCHITECTURE.md` §3).
//!
//! Every spectral float array leaves Rust as raw little-endian IEEE 754 `f32`
//! bytes, never JSON. Two framings exist:
//!
//! - **HTTP:** the body is the bare payload ([`encode_f32_le`]); dimensions and
//!   noise travel in the `X-Dim-X`, `X-Dim-Y` and `X-Noise-Mad` headers.
//! - **Tauri IPC:** the payload is preceded by a 16-byte [`PlaneFrameHeader`]
//!   ([`encode_plane_frame`]), because `tauri::ipc::Response` has no headers.
//!
//! A 1D slice uses the same two framings with `height = 1`; complex slices set
//! [`FLAG_COMPLEX_INTERLEAVED`] (HTTP: the [`HEADER_FLAGS`] header) and
//! interleave real and imaginary values. A batch of strips (§3.2) is one
//! self-describing frame on both transports ([`encode_strip_batch`]).
//!
//! This module is pure byte manipulation so it compiles for
//! `wasm32-unknown-unknown` without `native-io`.

/// HTTP response header carrying the plane width (X points).
pub const HEADER_DIM_X: &str = "X-Dim-X";
/// HTTP response header carrying the plane height (Y points).
pub const HEADER_DIM_Y: &str = "X-Dim-Y";
/// HTTP response header carrying the plane's median-absolute-deviation noise estimate.
pub const HEADER_NOISE_MAD: &str = "X-Noise-Mad";

/// HTTP response header carrying the frame flags ([`FLAG_COMPLEX_INTERLEAVED`]).
/// Absent means `0`.
pub const HEADER_FLAGS: &str = "X-Frame-Flags";

/// Length in bytes of the Tauri IPC plane-frame header.
pub const PLANE_FRAME_HEADER_BYTES: usize = 16;

/// `flags` bit 0: the payload holds interleaved real/imaginary pairs.
pub const FLAG_COMPLEX_INTERLEAVED: u32 = 1;

/// The 16-byte little-endian header that precedes a plane payload over Tauri IPC.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PlaneFrameHeader {
    /// X points per row (`x_size`).
    pub width: u32,
    /// Number of rows (`y_size`).
    pub height: u32,
    /// Median-absolute-deviation noise estimate of the plane.
    pub noise_mad: f32,
    /// Bit flags; see [`FLAG_COMPLEX_INTERLEAVED`].
    pub flags: u32,
}

impl PlaneFrameHeader {
    /// Number of `f32` values the payload must hold.
    pub fn value_count(&self) -> usize {
        let pairs = if self.flags & FLAG_COMPLEX_INTERLEAVED != 0 {
            2
        } else {
            1
        };
        self.width as usize * self.height as usize * pairs
    }

    /// The header as 16 little-endian bytes.
    pub fn to_le_bytes(&self) -> [u8; PLANE_FRAME_HEADER_BYTES] {
        let mut out = [0u8; PLANE_FRAME_HEADER_BYTES];
        out[0..4].copy_from_slice(&self.width.to_le_bytes());
        out[4..8].copy_from_slice(&self.height.to_le_bytes());
        out[8..12].copy_from_slice(&self.noise_mad.to_le_bytes());
        out[12..16].copy_from_slice(&self.flags.to_le_bytes());
        out
    }
}

/// Error returned when a payload does not match its header.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("plane payload has {actual} values but the header describes {expected}")]
pub struct PayloadSizeMismatch {
    pub expected: usize,
    pub actual: usize,
}

/// Encodes values as raw little-endian `f32` bytes (the HTTP body).
pub fn encode_f32_le(values: &[f32]) -> Vec<u8> {
    let mut out = Vec::with_capacity(values.len() * 4);
    for v in values {
        out.extend_from_slice(&v.to_le_bytes());
    }
    out
}

/// Encodes a Tauri IPC plane frame: the 16-byte header followed by the payload.
pub fn encode_plane_frame(
    header: &PlaneFrameHeader,
    values: &[f32],
) -> Result<Vec<u8>, PayloadSizeMismatch> {
    let expected = header.value_count();
    if values.len() != expected {
        return Err(PayloadSizeMismatch {
            expected,
            actual: values.len(),
        });
    }
    let mut out = Vec::with_capacity(PLANE_FRAME_HEADER_BYTES + values.len() * 4);
    out.extend_from_slice(&header.to_le_bytes());
    for v in values {
        out.extend_from_slice(&v.to_le_bytes());
    }
    Ok(out)
}

/// Length in bytes of the count that starts a strip batch.
pub const STRIP_BATCH_COUNT_BYTES: usize = 4;

/// Length in bytes of the header before each strip in a batch.
pub const STRIP_HEADER_BYTES: usize = 16;

/// The 16-byte little-endian header before each strip of a batch (§3.2).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct StripFrameHeader {
    pub width: u32,
    pub height: u32,
    /// Median-absolute-deviation noise estimate of the strip.
    pub noise_mad: f32,
}

impl StripFrameHeader {
    /// Number of `f32` values the strip holds.
    pub fn value_count(&self) -> usize {
        self.width as usize * self.height as usize
    }

    /// The header as 16 little-endian bytes; the last 4 (`reserved`) are zero.
    pub fn to_le_bytes(&self) -> [u8; STRIP_HEADER_BYTES] {
        let mut out = [0u8; STRIP_HEADER_BYTES];
        out[0..4].copy_from_slice(&self.width.to_le_bytes());
        out[4..8].copy_from_slice(&self.height.to_le_bytes());
        out[8..12].copy_from_slice(&self.noise_mad.to_le_bytes());
        out
    }
}

/// Encodes a packed multi-strip batch (`SYSTEM_ARCHITECTURE.md` §3.2): a
/// `u32` strip count, then for each strip its [`StripFrameHeader`] and
/// `width * height` little-endian `f32` values. The same bytes travel over
/// HTTP and Tauri IPC.
pub fn encode_strip_batch<'a>(
    strips: impl IntoIterator<Item = (StripFrameHeader, &'a [f32])>,
) -> Result<Vec<u8>, PayloadSizeMismatch> {
    let mut out = vec![0u8; STRIP_BATCH_COUNT_BYTES];
    let mut count: u32 = 0;
    for (header, values) in strips {
        let expected = header.value_count();
        if values.len() != expected {
            return Err(PayloadSizeMismatch {
                expected,
                actual: values.len(),
            });
        }
        out.reserve(STRIP_HEADER_BYTES + values.len() * 4);
        out.extend_from_slice(&header.to_le_bytes());
        for v in values {
            out.extend_from_slice(&v.to_le_bytes());
        }
        count += 1;
    }
    out[0..4].copy_from_slice(&count.to_le_bytes());
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    const HEADER: PlaneFrameHeader = PlaneFrameHeader {
        width: 2,
        height: 1,
        noise_mad: 0.5,
        flags: 0,
    };

    #[test]
    fn payload_is_little_endian() {
        assert_eq!(
            encode_f32_le(&[1.0, -2.5]),
            [0x00, 0x00, 0x80, 0x3f, 0x00, 0x00, 0x20, 0xc0]
        );
    }

    #[test]
    fn frame_is_header_then_payload() {
        let frame = encode_plane_frame(&HEADER, &[1.0, -2.5]).unwrap();
        assert_eq!(frame.len(), PLANE_FRAME_HEADER_BYTES + 8);
        assert_eq!(&frame[0..4], &2u32.to_le_bytes());
        assert_eq!(&frame[4..8], &1u32.to_le_bytes());
        assert_eq!(&frame[8..12], &0.5f32.to_le_bytes());
        assert_eq!(&frame[12..16], &0u32.to_le_bytes());
        assert_eq!(&frame[16..], encode_f32_le(&[1.0, -2.5]).as_slice());
    }

    #[test]
    fn complex_flag_doubles_the_payload() {
        let header = PlaneFrameHeader {
            flags: FLAG_COMPLEX_INTERLEAVED,
            ..HEADER
        };
        assert_eq!(header.value_count(), 4);
        assert!(encode_plane_frame(&header, &[0.0; 4]).is_ok());
    }

    #[test]
    fn rejects_a_payload_that_does_not_match_the_header() {
        assert_eq!(
            encode_plane_frame(&HEADER, &[1.0]),
            Err(PayloadSizeMismatch {
                expected: 2,
                actual: 1
            })
        );
    }

    #[test]
    fn strip_batch_is_count_then_header_and_payload_per_strip() {
        let a = StripFrameHeader {
            width: 2,
            height: 1,
            noise_mad: 0.5,
        };
        let b = StripFrameHeader {
            width: 1,
            height: 1,
            noise_mad: 2.0,
        };
        let bytes = encode_strip_batch([(a, &[1.0f32, -2.5][..]), (b, &[3.0f32][..])]).unwrap();
        assert_eq!(bytes.len(), 4 + 16 + 8 + 16 + 4);
        assert_eq!(&bytes[0..4], &2u32.to_le_bytes());
        assert_eq!(&bytes[4..8], &2u32.to_le_bytes());
        assert_eq!(&bytes[8..12], &1u32.to_le_bytes());
        assert_eq!(&bytes[12..16], &0.5f32.to_le_bytes());
        assert_eq!(&bytes[16..20], &[0; 4]);
        assert_eq!(&bytes[20..28], encode_f32_le(&[1.0, -2.5]).as_slice());
        assert_eq!(&bytes[28..32], &1u32.to_le_bytes());
        assert_eq!(&bytes[44..48], &3.0f32.to_le_bytes());
        assert_eq!(encode_strip_batch([]).unwrap(), 0u32.to_le_bytes());
        assert!(encode_strip_batch([(a, &[1.0f32][..])]).is_err());
    }
}
