//! Image stack PCA & classification service helpers (`P3-04`).
//!
//! Runs 64-bit `pcaNMR` via [`ComRunner`] and reads its binary `load.dat`
//! (`FDSIZE = n_frames`, `FDSPECNUM = n_comp`), `score%03d.dat`, and summary
//! stdout GDB table into [`StackPcaResult`].

use std::path::Path;

use spex_core::PlaneRequest;
use spex_core::reader::read_plane;
use spex_core::roi::{PcaNmrSummaryRow, StackPcaResult, parse_pcanmr_stdout};
use spex_core::storage::Spectrum;
use spex_runner::quant_tools::build_pcanmr_script;
use spex_runner::{ComRunner, ComScript};

use crate::ServiceError;

/// Result of running 64-bit `pcaNMR` on an image stack.
#[derive(Debug, Clone)]
pub struct PcaNmrRunResult {
    pub pca: StackPcaResult,
    pub summary: Vec<PcaNmrSummaryRow>,
}

/// Runs 64-bit `pcaNMR` on `in_files` inside `work_dir` and reads back
/// `load.dat`, `score%03d.dat`, and `pca_summary.tab`.
pub async fn run_pcanmr(
    runner: &ComRunner,
    work_dir: &Path,
    in_files: &[String],
    n_components: usize,
    center: bool,
    scale: bool,
) -> Result<PcaNmrRunResult, ServiceError> {
    let load_name = "load.dat";
    let score_tpl = "score%03d.dat";
    let summary_name = "pca_summary.tab";
    let script = ComScript::parse(&build_pcanmr_script(
        in_files,
        load_name,
        score_tpl,
        summary_name,
        n_components,
        center,
        scale,
    ));
    let job = runner
        .start_script(&script, work_dir)
        .map_err(ServiceError::Runner)?;
    job.finish().await.map_err(ServiceError::Runner)?;

    let summary_text = std::fs::read_to_string(work_dir.join(summary_name))
        .map_err(|e| ServiceError::BadRequest(format!("read {summary_name}: {e}")))?;
    let summary = parse_pcanmr_stdout(&summary_text)?;

    let load_spec = Spectrum::open(work_dir.join(load_name))?;
    let load_plane = read_plane(&load_spec, &PlaneRequest::new(0, 1))?;
    let n_frames = load_plane.width;
    let nc = load_plane.height.min(n_components);

    // Read spatial score planes score001.dat .. score{nc:03}.dat.
    let mut nx = 0usize;
    let mut ny = 0usize;
    let mut scores = Vec::new();
    for c in 1..=nc {
        let score_path = work_dir.join(format!("score{c:03}.dat"));
        let s_spec = Spectrum::open(&score_path)?;
        let s_plane = read_plane(&s_spec, &PlaneRequest::new(0, 1))?;
        nx = s_plane.width;
        ny = s_plane.height;
        scores.extend_from_slice(&s_plane.data);
    }

    let eigenvalues: Vec<f64> = summary.iter().take(nc).map(|r| r.variance).collect();
    let explained_variance: Vec<f64> = summary.iter().take(nc).map(|r| r.explained).collect();

    Ok(PcaNmrRunResult {
        pca: StackPcaResult {
            n_components: nc,
            n_frames,
            nx,
            ny,
            eigenvalues,
            explained_variance,
            loadings: load_plane.data[..nc * n_frames].to_vec(),
            scores,
        },
        summary,
    })
}
