//! IP/AP coupling and COSY ACME service helpers (`P3-03`).

use std::path::Path;

use spex_core::coupling::{IpapOrder, IpapPair, PeakCoord, compute_rdcs, pair_ipap_doublets};
use spex_core::gdb::GdbTable;
use spex_runner::quant_tools::build_ipap_combine_script;
use spex_runner::{ComRunner, ComScript};

use crate::ServiceError;

/// Extracts [`PeakCoord`] rows from a GDB peak table (`INDEX`, `X_PPM`, `Y_PPM`,
/// `HEIGHT`, `ASS`).
pub fn peaks_from_gdb(table: &GdbTable) -> Vec<PeakCoord> {
    let idx_col = table.column("INDEX");
    let x_col = table.column("X_PPM");
    let y_col = table.column("Y_PPM");
    let h_col = table.column("HEIGHT");
    let ass_col = table.column("ASS");

    table
        .rows()
        .iter()
        .enumerate()
        .map(|(i, row)| {
            let index = idx_col
                .and_then(|c| row.get(c))
                .and_then(|v| v.as_f64())
                .map(|v| v.round() as i64)
                .unwrap_or((i + 1) as i64);
            let x_ppm = x_col
                .and_then(|c| row.get(c))
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0);
            let y_ppm = y_col
                .and_then(|c| row.get(c))
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0);
            let height = h_col
                .and_then(|c| row.get(c))
                .and_then(|v| v.as_f64())
                .unwrap_or(1.0);
            let assignment = ass_col
                .and_then(|c| row.get(c))
                .and_then(|v| v.as_str())
                .filter(|s| *s != "None")
                .map(str::to_owned)
                .unwrap_or_else(|| format!("P{index}"));
            PeakCoord {
                index,
                x_ppm,
                y_ppm,
                height,
                assignment,
                y_err_ppm: 0.0,
            }
        })
        .collect()
}

/// Runs 64-bit `addNMR` to produce `sum_path` and `dif_path` from `ip_path`
/// and `ap_path`.
pub async fn run_ipap_addnmr(
    runner: &ComRunner,
    work_dir: &Path,
    ip_path: &str,
    ap_path: &str,
    sum_path: &str,
    dif_path: &str,
) -> Result<(), ServiceError> {
    let script = ComScript::parse(&build_ipap_combine_script(
        ip_path, ap_path, sum_path, dif_path,
    ));
    let job = runner
        .start_script(&script, work_dir)
        .map_err(ServiceError::Runner)?;
    job.finish().await.map_err(ServiceError::Runner)?;
    Ok(())
}

/// Pairs isotropic and aligned IP/AP peak tables and computes RDCs.
#[allow(clippy::too_many_arguments)]
pub fn pair_and_compute_rdcs(
    iso_sum: &GdbTable,
    iso_dif: &GdbTable,
    aln_sum: Option<&GdbTable>,
    aln_dif: Option<&GdbTable>,
    y_obs_mhz: f64,
    x_tol_ppm: f64,
    j_min_hz: f64,
    j_max_hz: f64,
    order: IpapOrder,
) -> (Vec<IpapPair>, Vec<IpapPair>) {
    let iso_pairs = pair_ipap_doublets(
        &peaks_from_gdb(iso_sum),
        &peaks_from_gdb(iso_dif),
        y_obs_mhz,
        x_tol_ppm,
        j_min_hz,
        j_max_hz,
        order,
    );
    let mut aln_pairs = match (aln_sum, aln_dif) {
        (Some(s), Some(d)) => pair_ipap_doublets(
            &peaks_from_gdb(s),
            &peaks_from_gdb(d),
            y_obs_mhz,
            x_tol_ppm,
            j_min_hz,
            j_max_hz,
            order,
        ),
        _ => Vec::new(),
    };
    if !aln_pairs.is_empty() {
        compute_rdcs(&mut aln_pairs, &iso_pairs);
    }
    (iso_pairs, aln_pairs)
}
