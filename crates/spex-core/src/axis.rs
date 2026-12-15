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

// ---- NMRPipe coordinate strings --------------------------------------------

/// Unit of an NMRPipe coordinate or width, as written after the number:
/// `%`, `ppm`, `Hz` or `pts` (or none, which means points). Matched without
/// regard to case, as NMRPipe does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CoordUnit {
    Points,
    Percent,
    Ppm,
    Hz,
}

/// A coordinate or width along one axis as NMRPipe tools take it on the
/// command line (`EXT -x1 15%`, `phaseNMR -ix1 8.5ppm`, `-window 8`,
/// `-bdx 0.1ppm`): `15%`, `8.5ppm`, `120Hz`, `42pts` or a bare `42`.
///
/// [`Self::point`] and [`Self::index`] resolve a position the way NMRPipe's
/// `spec2rPnt` does, and [`Self::width_points`] a width the way
/// `specWidth2rPnt` does, both in single precision as the binaries compute,
/// so a resolved point lands on the same integer NMRPipe prints (checked
/// against `phaseNMR -verb` in `tests/autophase_parity.rs`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AxisCoord {
    pub value: f64,
    pub unit: CoordUnit,
}

impl std::str::FromStr for AxisCoord {
    type Err = crate::CoreError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        let t = s.trim();
        let lower = t.to_ascii_lowercase();
        let (num, unit) = [
            ("%", CoordUnit::Percent),
            ("ppm", CoordUnit::Ppm),
            ("hz", CoordUnit::Hz),
            ("pts", CoordUnit::Points),
        ]
        .iter()
        .find_map(|(suffix, unit)| lower.strip_suffix(suffix).map(|n| (&t[..n.len()], *unit)))
        .unwrap_or((t, CoordUnit::Points));
        let num = num.trim_end();
        let numeric = !num.is_empty()
            && num
                .bytes()
                .all(|c| c.is_ascii_digit() || b"+-.eE".contains(&c));
        match num.parse::<f64>() {
            Ok(value) if numeric && value.is_finite() => Ok(Self { value, unit }),
            _ => Err(crate::CoreError::OutOfBounds(format!(
                "{s:?} is not a number with an optional %, ppm, Hz or pts unit"
            ))),
        }
    }
}

impl std::fmt::Display for AxisCoord {
    /// The NMRPipe spelling: `15%`, `8.5ppm`, `120Hz`, `42`.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let unit = match self.unit {
            CoordUnit::Points => "",
            CoordUnit::Percent => "%",
            CoordUnit::Ppm => "ppm",
            CoordUnit::Hz => "Hz",
        };
        write!(f, "{}{unit}", self.value)
    }
}

impl AxisCoord {
    pub fn new(value: f64, unit: CoordUnit) -> Self {
        Self { value, unit }
    }

    /// The 1-based, fractional point this coordinate names, as NMRPipe's
    /// `spec2rPnt` computes it (single precision): `%` is `1 + f (N - 1)`;
    /// Hz and ppm invert invariant 3's axis math. Like `spec2rPnt`, values
    /// outside `[1, N]` are folded back by whole sweep widths (so `0`
    /// becomes point `N`, which is why a `phaseNMR` region flag left at its
    /// default of `0` selects only the last point).
    pub fn point(&self, axis: &AxisCalibration) -> f64 {
        let n = axis.size.max(1) as f32;
        let v = self.value as f32;
        let sw = axis.sw_hz as f32;
        let obs = if axis.obs_mhz == 0.0 {
            1.0
        } else {
            axis.obs_mhz as f32
        };
        // Point spacing in Hz (negative: Hz falls as the index rises).
        let delta = if sw == 0.0 { -1.0 } else { -sw } / n;
        let first_hz = axis.orig_hz as f32 - (n - 1.0) * delta;
        let mut r = match self.unit {
            CoordUnit::Points => v,
            CoordUnit::Percent => (f64::from((n - 1.0) * v) / 100.0 + 1.0) as f32,
            CoordUnit::Hz => (v - first_hz) / delta + 1.0,
            CoordUnit::Ppm => (obs * v - first_hz) / delta + 1.0,
        };
        if r.is_finite() {
            while r > n {
                r -= n;
            }
            while r < 1.0 {
                r += n;
            }
        }
        f64::from(r)
    }

    /// The 1-based point index NMRPipe tools use for this coordinate:
    /// [`Self::point`] rounded half up, as `(int)(pnt + 0.5)`.
    pub fn index(&self, axis: &AxisCalibration) -> usize {
        let i = (self.point(axis) + 0.5).trunc();
        if i.is_finite() && i >= 1.0 {
            i as usize
        } else {
            1
        }
    }

    /// This value read as a width, in (fractional) points, as NMRPipe's
    /// `specWidth2rPnt` computes it: `pts` as is, `%` of `N`, Hz as
    /// `N Hz / SW`, ppm as `N ppm OBS / SW` (single precision).
    pub fn width_points(&self, axis: &AxisCalibration) -> f64 {
        let n = axis.size as f32;
        let v = self.value as f32;
        let (sw, obs) = (axis.sw_hz as f32, axis.obs_mhz as f32);
        let w = match self.unit {
            CoordUnit::Points => v,
            CoordUnit::Percent => n * v / 100.0,
            CoordUnit::Hz => n * v / sw,
            CoordUnit::Ppm => n * v * obs / sw,
        };
        f64::from(w)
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

    /// The direct axis of the drb2d1 HSQC after `basicFT2.com` and `HT`.
    fn hsqc_x() -> AxisCalibration {
        AxisCalibration {
            dim_code: 2,
            size: 1024,
            sw_hz: 7500.0,
            orig_hz: f64::from(-897.552_5_f32),
            obs_mhz: f64::from(600.237_f32),
            label: "HN".into(),
            complex: true,
            frequency_domain: true,
        }
    }

    #[test]
    fn coords_parse_with_any_unit_case() {
        let c = |s: &str| s.parse::<AxisCoord>().unwrap();
        assert_eq!(c("15%"), AxisCoord::new(15.0, CoordUnit::Percent));
        assert_eq!(c("8.5ppm"), AxisCoord::new(8.5, CoordUnit::Ppm));
        assert_eq!(c("-120Hz"), AxisCoord::new(-120.0, CoordUnit::Hz));
        assert_eq!(c("120HZ"), AxisCoord::new(120.0, CoordUnit::Hz));
        assert_eq!(c("42pts"), AxisCoord::new(42.0, CoordUnit::Points));
        assert_eq!(c(" 42 "), AxisCoord::new(42.0, CoordUnit::Points));
        assert_eq!(c("1e2"), AxisCoord::new(100.0, CoordUnit::Points));
        for bad in ["", "ppm", "8.5 ms", "nan", "inf%", "1,5", "x1"] {
            assert!(bad.parse::<AxisCoord>().is_err(), "{bad:?}");
        }
        assert_eq!(c("8.5ppm").to_string(), "8.5ppm");
        assert_eq!(c("15%").to_string(), "15%");
    }

    /// Points `phaseNMR -verb` printed for these flags on that axis.
    #[test]
    fn coords_resolve_like_phase_nmr() {
        let x = hsqc_x();
        let i = |s: &str| s.parse::<AxisCoord>().unwrap().index(&x);
        assert_eq!((i("15%"), i("45%")), (154, 461));
        assert_eq!((i("10ppm"), i("7ppm")), (82, 328));
        assert_eq!((i("6000Hz"), i("3000Hz")), (82, 492));
        assert_eq!((i("100"), i("300pts")), (100, 300));
        assert_eq!((i("0%"), i("100%")), (1, 1024));
        // The flags' default "0" folds to the last point.
        assert_eq!(i("0"), 1024);
        let y = AxisCalibration {
            size: 512,
            ..x.clone()
        };
        let iy = |s: &str| s.parse::<AxisCoord>().unwrap().index(&y);
        assert_eq!((iy("33%"), iy("66%")), (170, 338));
    }

    #[test]
    fn widths_follow_spec_width_to_points() {
        let x = hsqc_x();
        let w = |s: &str| s.parse::<AxisCoord>().unwrap().width_points(&x);
        assert_eq!(w("8"), 8.0);
        assert!((w("0.1ppm") - 1024.0 * 0.1 * 600.237 / 7500.0).abs() < 1e-4);
        assert!((w("75Hz") - 10.24).abs() < 1e-5);
        assert!((w("4%") - 40.96).abs() < 1e-5);
    }
}
