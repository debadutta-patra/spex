//! Axis calibration: points, Hz, ppm and seconds (`NMRPIPE_FORMAT_SPEC.md` §3).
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

    /// Inverse of [`Self::point_to_hz`].
    pub fn hz_to_point(&self, hz: f64) -> f64 {
        let n = self.size as f64;
        (n - 1.0) - (hz - self.orig_hz) * n / self.sw_hz
    }

    /// Time of a time-domain point: `t(i) = i / SW` seconds. Defined for any
    /// axis; it is meaningful when `frequency_domain` is false.
    pub fn point_to_sec(&self, i: f64) -> f64 {
        i / self.sw_hz
    }

    /// Inverse of [`Self::point_to_sec`].
    pub fn sec_to_point(&self, sec: f64) -> f64 {
        sec * self.sw_hz
    }

    /// Acquisition time covered by the axis: `N / SW` seconds.
    pub fn acquisition_time_sec(&self) -> f64 {
        self.size as f64 / self.sw_hz
    }

    /// Re-references the axis so that point `i` reads `ppm`, by moving the
    /// origin (`NDORIG`); sweep width and observe frequency are unchanged.
    /// Write the result back with `FdataHeader::set_axis`.
    pub fn reference_point_to_ppm(&mut self, i: f64, ppm: f64) {
        let n = self.size as f64;
        self.orig_hz = ppm * self.obs_mhz - self.sw_hz / n * (n - 1.0 - i);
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
    fn seconds_and_hz_round_trip() {
        let a = axis();
        assert_eq!(a.point_to_sec(0.0), 0.0);
        assert!((a.point_to_sec(48.0) - 0.01).abs() < 1e-15);
        assert!((a.sec_to_point(a.point_to_sec(17.5)) - 17.5).abs() < 1e-12);
        assert!((a.acquisition_time_sec() - 128.0 / 4800.0).abs() < 1e-15);
        assert!((a.hz_to_point(a.point_to_hz(3.25)) - 3.25).abs() < 1e-9);
    }

    #[test]
    fn referencing_moves_only_the_origin() {
        let mut a = axis();
        a.reference_point_to_ppm(40.0, 8.25);
        assert!((a.point_to_ppm(40.0) - 8.25).abs() < 1e-12);
        assert_eq!((a.sw_hz, a.obs_mhz), (4800.0, 800.13));
    }

    #[test]
    fn ppm_round_trips() {
        let a = axis();
        for i in [0.0, 17.25, 127.0] {
            assert!((a.ppm_to_point(a.point_to_ppm(i)) - i).abs() < 1e-9);
        }
    }
}
