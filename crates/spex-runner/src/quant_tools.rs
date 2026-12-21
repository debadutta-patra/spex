//! 64-bit NMRPipe `.com` and `modelXY` M-language script builders for Phase 3
//! quantitative fitting and image analysis (`P3-02`–`P3-04`).
//!
//! All generated scripts invoke ONLY verified 64-bit CLI tools on
//! [`crate::env::ALLOWED_TOOLS`] (`seriesTab`, `nlinLS`, `modelXY`, `addNMR`,
//! `pcaNMR`, `imClassify`) and never touch `nmrWish` or `nmrDraw`.

use std::fmt::Write as _;

/// Builds a `seriesTab` `.com` script extracting relative peak intensities
/// across a series of 2D planes listed in `list_file`.
pub fn build_seriestab_script(
    in_tab: &str,
    out_tab: &str,
    list_file: &str,
    ad_var: &str,
    sum_box: bool,
) -> String {
    let mut s = String::from("#!/bin/csh -f\n\n");
    let _ = write!(
        s,
        "seriesTab -in {in_tab} -out {out_tab} -list {list_file} -adVar {ad_var}"
    );
    if sum_box {
        s.push_str(" -sum -dx 1 -dy 1");
    }
    s.push('\n');
    s
}

/// Builds a `nlinLS` `.com` script for simultaneous nonlinear lineshape
/// fitting across a series.
pub fn build_nlinls_script(
    in_tab: &str,
    out_tab: &str,
    in_spec_list: &str,
    mod_file: Option<&str>,
) -> String {
    let mut s = String::from("#!/bin/csh -f\n\n");
    let _ = write!(
        s,
        "nlinLS -in {in_tab} -out {out_tab} -inName {in_spec_list} -norm -auto"
    );
    if let Some(m) = mod_file {
        let _ = write!(s, " -mod {m}");
    }
    s.push('\n');
    s
}

/// Builds a verified 64-bit `modelXY` M-language macro for 2-parameter
/// exponential decay `y(x) = amp * exp(-rate * x)` with Monte Carlo error
/// propagation (`eList[0..1]`) and `chi2` (`lsRes`).
///
/// Follows the NMRPipe 12.6/13.0 M-language syntax rules verified in
/// `docs/reference/NMRPIPE_FORMAT_SPEC.md` §6.2:
/// - outer `if (reportFlag) { ... };` terminates with `};`,
/// - loop counters formatted with `%.0f`,
/// - `(void) fprintf(...)` uses at most 3 format arguments per call and
///   writes to `stderr` (captured via `>& out.tab` in `csh`).
pub fn build_modelxy_exp2p_macro() -> String {
    r#"
amp  = pList[0];
rate = pList[1];

for( i = 0; i < xyCount; i++ )
   {
    x = xList[i];
    yList[i] = amp*exp( -rate*x );
   }

if (reportFlag)
   {
    fd = dOpen( outName, "w" );
    (void) fprintf( fd, "VARS   INDEX AMP DAMP RATE DRATE CHI2\n" );
    (void) fprintf( fd, "FORMAT %%5d %%12.6f %%12.6f %%12.6f %%12.6f %%12.6e\n\n" );
    (void) fprintf( fd, "%5.0f %12.6f %12.6f ", 1.0, amp, eList[0] );
    (void) fprintf( fd, "%12.6f %12.6f %12.6e\n", rate, eList[1], lsRes );
    (void) dClose( fd );
   };
"#
    .to_owned()
}

/// Builds a `csh` script running `modelXY` on inline `(xs, ys)` numeric
/// lists with Monte Carlo trials (`mc_count`) and writing the GDB fit summary
/// to `out_tab` via `dOpen(outName, "w")`.
pub fn build_modelxy_script(
    xs: &[f32],
    ys: &[f32],
    macro_path: &str,
    out_tab: &str,
    mc_count: usize,
) -> String {
    let mut s = format!("#!/bin/csh -f\n\nmodelXY -macro {macro_path} -str outName {out_tab} -x");
    for x in xs {
        let _ = write!(s, " {x:.6}");
    }
    s.push_str(" -y");
    for y in ys {
        let _ = write!(s, " {y:.6}");
    }
    s.push_str(" -p 1.0 1.0 -noise");
    for _ in xs {
        s.push_str(" 0.005");
    }
    let _ = writeln!(s, " -gc {mc_count} -cf 0.68 -noverb");
    s
}

/// Builds an `addNMR` `.com` script combining in-phase (`ip_path`) and
/// anti-phase (`ap_path`) planes into `sum_path` and `dif_path`.
pub fn build_ipap_combine_script(
    ip_path: &str,
    ap_path: &str,
    sum_path: &str,
    dif_path: &str,
) -> String {
    format!(
        "#!/bin/csh -f\n\n\
addNMR -in1 {ip_path} -in2 {ap_path} -out {sum_path} -c1 1.0 -c2 1.0 -add\n\
addNMR -in1 {ip_path} -in2 {ap_path} -out {dif_path} -c1 1.0 -c2 1.0 -sub\n"
    )
}

/// Builds a `pcaNMR` `.com` script writing loadings (`load_path`), spatial
/// score planes (`score_template`, e.g. `score%03d.dat`), and capturing the
/// summary GDB table on `stdout` to `summary_tab`.
pub fn build_pcanmr_script(
    in_files: &[String],
    load_path: &str,
    score_template: &str,
    summary_tab: &str,
    n_components: usize,
    center: bool,
    scale: bool,
) -> String {
    let mut s = String::from("#!/bin/csh -f\n\npcaNMR -in");
    for f in in_files {
        let _ = write!(s, " {f}");
    }
    let _ = write!(
        s,
        " -load {load_path} -score {score_template} -nc {n_components}"
    );
    if !center {
        s.push_str(" -nocenter");
    }
    if !scale {
        s.push_str(" -noscale");
    }
    let _ = writeln!(s, " > {summary_tab}");
    s
}

/// Builds an `imClassify` `.com` script classifying an image stack against
/// reference signatures.
pub fn build_imclassify_script(in_list: &str, ref_tab: &str, out_map: &str) -> String {
    format!("#!/bin/csh -f\n\nimClassify -in {in_list} -ref {ref_tab} -out {out_map}\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::script_ast::ComScript;

    #[test]
    fn generated_scripts_contain_no_forbidden_tools() {
        let s1 = ComScript::parse(&build_seriestab_script(
            "peaks.tab",
            "nlin.tab",
            "list.txt",
            "VOL",
            true,
        ));
        assert!(s1.forbidden_programs().is_empty());

        let s2 = ComScript::parse(&build_ipap_combine_script(
            "ip.ft2", "ap.ft2", "sum.ft2", "dif.ft2",
        ));
        assert!(s2.forbidden_programs().is_empty());

        let s3 = ComScript::parse(&build_pcanmr_script(
            &["frame001.ft3".into(), "frame002.ft3".into()],
            "load.dat",
            "score%03d.dat",
            "pca.tab",
            2,
            false,
            false,
        ));
        assert!(s3.forbidden_programs().is_empty());
    }
}
