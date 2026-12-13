//! Signal statistics.

/// Robust noise estimate: the median absolute deviation from the median,
/// scaled by 1.4826 so it estimates the standard deviation of Gaussian noise.
/// Non-finite values are ignored; returns 0 when none remain.
pub fn noise_mad(values: &[f32]) -> f32 {
    let mut finite: Vec<f32> = values.iter().copied().filter(|v| v.is_finite()).collect();
    if finite.is_empty() {
        return 0.0;
    }
    let median = median_in_place(&mut finite);
    for v in &mut finite {
        *v = (*v - median).abs();
    }
    1.4826 * median_in_place(&mut finite)
}

/// Median of a non-empty slice (upper median for even lengths); reorders it.
fn median_in_place(values: &mut [f32]) -> f32 {
    let mid = values.len() / 2;
    *values.select_nth_unstable_by(mid, f32::total_cmp).1
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ignores_outliers_and_non_finite_values() {
        // Median 4; deviations sorted [0, 1, 1, 2, 3, 996] -> 2.
        let v = [1.0, 2.0, 3.0, 4.0, 5.0, 1000.0, f32::NAN, f32::INFINITY];
        assert!((noise_mad(&v) - 1.4826 * 2.0).abs() < 1e-5);
        assert!((noise_mad(&[0.0, 1.0, 2.0, 3.0, 4.0]) - 1.4826).abs() < 1e-5);
        assert_eq!(noise_mad(&[]), 0.0);
    }
}
