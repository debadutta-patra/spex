//! Relaxation/evolution series fitting service (`P3-02`).
//!
//! Orchestrates 64-bit `seriesTab` and `modelXY` via [`ComRunner`] when
//! NMRPipe is configured, and falls back to `spex-core::fits` for offline
//! analysis and committed golden fixtures.

use std::path::Path;

use spex_core::fits::{
    DecayModelKind, EvolutionCard, ModelXyOverride, fit_evolution_series, parse_evolution_table,
    parse_modelxy_tab,
};
use spex_core::gdb::{GdbTable, GdbValue};
use spex_runner::quant_tools::{
    build_modelxy_exp2p_macro, build_modelxy_script, build_seriestab_script,
};
use spex_runner::{ComRunner, ComScript};

use crate::ServiceError;

/// Required columns for 64-bit `seriesTab` input tables
/// (`NMRPIPE_FORMAT_SPEC.md` §6.1).
const SERIESTAB_VARS: &[&str] = &[
    "INDEX", "X_AXIS", "DX", "X_PPM", "X_HZ", "XW", "XW_HZ", "X1", "X3", "Y_AXIS", "DY", "Y_PPM",
    "Y_HZ", "YW", "YW_HZ", "Y1", "Y3", "HEIGHT", "DHEIGHT", "VOL", "PCHI2", "TYPE", "ASS",
    "CLUSTID", "MEMCNT",
];

const SERIESTAB_FORMATS: &[&str] = &[
    "%5d", "%9.3f", "%6.3f", "%8.3f", "%9.3f", "%7.3f", "%8.3f", "%4d", "%4d", "%9.3f", "%6.3f",
    "%8.3f", "%9.3f", "%7.3f", "%8.3f", "%4d", "%4d", "%+e", "%+e", "%+e", "%5.3f", "%2d", "%s",
    "%4d", "%4d",
];

/// Normalizes a minimal peak table so it carries all 25 standard columns
/// expected by 64-bit `seriesTab`.
pub fn normalize_peak_table_for_seriestab(table: &GdbTable) -> Result<GdbTable, ServiceError> {
    if SERIESTAB_VARS.iter().all(|v| table.column(v).is_some()) {
        return Ok(table.clone());
    }
    let mut out = GdbTable::new(SERIESTAB_VARS, SERIESTAB_FORMATS)?;
    for (row_i, row) in table.rows().iter().enumerate() {
        let get_f = |name: &str, default: f64| -> f64 {
            table
                .column(name)
                .and_then(|c| row.get(c))
                .and_then(|v| v.as_f64())
                .unwrap_or(default)
        };
        let get_i =
            |name: &str, default: i64| -> i64 { get_f(name, default as f64).round() as i64 };
        let ass = table
            .column("ASS")
            .and_then(|c| row.get(c))
            .and_then(|v| v.as_str())
            .unwrap_or("None")
            .to_owned();
        let x_axis = get_f("X_AXIS", 1.0);
        let y_axis = get_f("Y_AXIS", 1.0);
        let x1 = get_i("X1", (x_axis.round() as i64 - 1).max(1));
        let x3 = get_i("X3", x_axis.round() as i64 + 1);
        let y1 = get_i("Y1", (y_axis.round() as i64 - 1).max(1));
        let y3 = get_i("Y3", y_axis.round() as i64 + 1);
        out.push_row(vec![
            GdbValue::Int(get_i("INDEX", (row_i + 1) as i64)),
            GdbValue::Float(x_axis),
            GdbValue::Float(get_f("DX", 0.0)),
            GdbValue::Float(get_f("X_PPM", 0.0)),
            GdbValue::Float(get_f("X_HZ", 0.0)),
            GdbValue::Float(get_f("XW", 2.0)),
            GdbValue::Float(get_f("XW_HZ", 10.0)),
            GdbValue::Int(x1),
            GdbValue::Int(x3),
            GdbValue::Float(y_axis),
            GdbValue::Float(get_f("DY", 0.0)),
            GdbValue::Float(get_f("Y_PPM", 0.0)),
            GdbValue::Float(get_f("Y_HZ", 0.0)),
            GdbValue::Float(get_f("YW", 2.0)),
            GdbValue::Float(get_f("YW_HZ", 10.0)),
            GdbValue::Int(y1),
            GdbValue::Int(y3),
            GdbValue::Float(get_f("HEIGHT", 1.0e5)),
            GdbValue::Float(get_f("DHEIGHT", 1.0e3)),
            GdbValue::Float(get_f("VOL", 1.0e5)),
            GdbValue::Float(get_f("PCHI2", 0.0)),
            GdbValue::Int(get_i("TYPE", 1)),
            GdbValue::Str(ass),
            GdbValue::Int(get_i("CLUSTID", (row_i + 1) as i64)),
            GdbValue::Int(get_i("MEMCNT", 1)),
        ])?;
    }
    Ok(out)
}

/// Runs 64-bit `seriesTab` followed by per-peak 64-bit `modelXY` fits in
/// `work_dir` and returns the authoritative [`EvolutionCard`] list.
pub async fn run_seriestab_and_modelxy(
    runner: &ComRunner,
    work_dir: &Path,
    in_tab_name: &str,
    list_file_name: &str,
    delays: &[f32],
    mc_count: usize,
) -> Result<Vec<EvolutionCard>, ServiceError> {
    let out_tab_name = "nlin.tab";
    let st_script_text =
        build_seriestab_script(in_tab_name, out_tab_name, list_file_name, "HEIGHT", false);
    let st_script = ComScript::parse(&st_script_text);
    let job = runner
        .start_script(&st_script, work_dir)
        .map_err(ServiceError::Runner)?;
    job.finish().await.map_err(ServiceError::Runner)?;

    let nlin_text = std::fs::read_to_string(work_dir.join(out_tab_name))
        .map_err(|e| ServiceError::BadRequest(format!("read {out_tab_name}: {e}")))?;
    let nlin_table = GdbTable::parse(&nlin_text)?;
    let rows = parse_evolution_table(&nlin_table, false)?;

    let macro_name = "exp2p.M";
    std::fs::write(work_dir.join(macro_name), build_modelxy_exp2p_macro())
        .map_err(|e| ServiceError::BadRequest(format!("write {macro_name}: {e}")))?;

    let mut overrides: Vec<ModelXyOverride> = Vec::with_capacity(rows.len());
    for row in &rows {
        let fit_name = format!("fit_{:03}.tab", row.index);
        let mxy_script = ComScript::parse(&build_modelxy_script(
            delays, &row.ys, macro_name, &fit_name, mc_count,
        ));
        let mxy_job = runner
            .start_script(&mxy_script, work_dir)
            .map_err(ServiceError::Runner)?;
        mxy_job.finish().await.map_err(ServiceError::Runner)?;

        let fit_text = std::fs::read_to_string(work_dir.join(&fit_name))
            .map_err(|e| ServiceError::BadRequest(format!("read {fit_name}: {e}")))?;
        let mut parsed = parse_modelxy_tab(&fit_text)?;
        if let Some(mut first) = parsed.pop() {
            first.index = row.index;
            overrides.push(first);
        }
    }

    Ok(fit_evolution_series(
        &nlin_table,
        delays,
        DecayModelKind::ExpDecay2p,
        &overrides,
    )?)
}
