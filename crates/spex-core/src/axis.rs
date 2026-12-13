//! Axis calibration: points, Hz and ppm (`NMRPIPE_FORMAT_SPEC.md` §3).
//!
//! Point 0 is the highest frequency, so high ppm comes first.

/// Calibration of one physical axis.
#[derive(Debug, Clone, PartialEq)]
pub struct AxisCalibration {
    /// NMRPipe dimension code stored on this axis (2 = F2/direct, 1 = F1, ...).
    pub dim_code: u8,
    /// Points along the axis (complex points for a complex axis).
    pub size: usize,
    /// Sweep width (Hz).
    pub sw_hz: f64,
    /// Frequency of the last point (Hz).
    pub orig_hz: f64,
    /// Spectrometer observe frequency (MHz).
    pub obs_mhz: f64,
    /// Nucleus label, e.g. `HN` or `N15`.
    pub label: String,
    /// True when the axis holds complex data.
    pub complex: bool,
    /// True when the axis is in the frequency domain (`NDFTFLAG`).
    pub frequency_domain: bool,
}

impl AxisCalibration {
    /// `Hz(i) = ORIG + SW/N * (N - 1 - i)` for a (possibly fractional) point index.
    pub fn point_to_hz(&self, i: f64) -> f64 {
        let n = self.size as f64;
        self.orig_hz + self.sw_hz / n * (n - 1.0 - i)
    }

    /// `ppm(i) = Hz(i) / OBS`.
    pub fn point_to_ppm(&self, i: f64) -> f64 {
        self.point_to_hz(i) / self.obs_mhz
    }

    /// Inverse of [`Self::point_to_ppm`].
    pub fn ppm_to_point(&self, ppm: f64) -> f64 {
        let n = self.size as f64;
        (n - 1.0) - (ppm * self.obs_mhz - self.orig_hz) * n / self.sw_hz
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn axis() -> AxisCalibration {
        AxisCalibration {
            dim_code: 2,
            size: 128,
            sw_hz: 4800.0,
            orig_hz: 4800.78,
            obs_mhz: 800.13,
            label: "HN".into(),
            complex: false,
            frequency_domain: true,
        }
    }

    #[test]
    fn last_point_is_orig_and_ppm_decreases() {
        let a = axis();
        assert!((a.point_to_hz(127.0) - 4800.78).abs() < 1e-9);
        assert!(a.point_to_ppm(0.0) > a.point_to_ppm(1.0));
    }

    #[test]
    fn ppm_round_trips() {
        let a = axis();
        for i in [0.0, 17.25, 127.0] {
            assert!((a.ppm_to_point(a.point_to_ppm(i)) - i).abs() < 1e-9);
        }
    }
}
