//! 64-bit NMRPipe `.com` and `modelXY` M-language script builders for Phase 3
//! quantitative fitting and image analysis (`P3-02`–`P3-04`).
//!
//! All generated scripts invoke ONLY verified 64-bit CLI tools on
//! [`crate::env::ALLOWED_TOOLS`] (`seriesTab`, `nlinLS`, `modelXY`, `addNMR`,
//! `pcaNMR`, `imClassify`) and never touch `nmrWish` or `nmrDraw`. Every flag
//! is one the tool's `-help` lists. Paths are csh-quoted; a tool's failure
//! stops the script, so its outputs are not committed.

use std::fmt::Write as _;

use crate::script_ast::csh_quote as q;

const HEAD: &str = "#!/bin/csh -f\n\n";
const STOP: &str = "if ($status) exit 1\n";

/// Peak region for `seriesTab` and `nlinLS`, as `autoFit.tcl` derives it from
/// the table's average linewidths (points).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct FitRegion {
    /// Fit region, +/- points (`1 + int(0.5 + lw)`).
    pub half_width: [u32; 2],
    /// Largest peak shift, points (`0.25 lw`, at least 1).
    pub max_shift: [f64; 2],
    /// Largest full linewidth, points (`2 lw`, at least 1).
    pub max_width: [f64; 2],
}

impl FitRegion {
    /// From the average X and Y linewidths in points.
    pub fn from_linewidths(lw: [f64; 2]) -> Self {
        Self {
            half_width: lw.map(|w| 1 + (0.5 + w) as u32),
            max_shift: lw.map(|w| (0.25 * w).max(1.0)),
            max_width: lw.map(|w| (2.0 * w).max(1.0)),
        }
    }
}

/// `seriesTab`: peak heights at each plane of `list_file`, as ratios to the
/// first plane (`Z_A0`, `Z_A1`, …). The maximum of the Fourier-interpolated
/// +/- 1 point around each peak, as `autoFit.tcl` calls it.
pub fn build_seriestab_script(in_tab: &str, out_tab: &str, list_file: &str) -> String {
    format!("{HEAD}{}", seriestab(in_tab, out_tab, list_file))
}

fn seriestab(in_tab: &str, out_tab: &str, list_file: &str) -> String {
    format!(
        "seriesTab -in {} -out {} -list {} \\\n  \
         -dx 1 -dy 1 -xzf 64 -yzf 64 -max -adVar HEIGHT\n{STOP}",
        q(in_tab),
        q(out_tab),
        q(list_file)
    )
}

/// `autoFit.tcl`'s series fit: `seriesTab` for starting ratios (`aux_tab`),
/// then `nlinLS` with one Gaussian per peak and a free amplitude per plane.
///
/// Without `autoFit.tcl`'s `-ppm`: `nlinLS -ppm` runs an `nmrWish` script to
/// update the `_PPM`/`_HZ` columns (AGENTS.md invariant 1). They keep the
/// input table's values; `X_AXIS`/`Y_AXIS` hold the fitted positions.
pub fn build_nlinls_series_script(
    in_tab: &str,
    aux_tab: &str,
    out_tab: &str,
    list_file: &str,
    noise: f64,
    region: &FitRegion,
) -> String {
    let FitRegion {
        half_width: w,
        max_shift: d,
        max_width: m,
    } = region;
    format!(
        "{HEAD}{}\nnlinLS -tol 1.0e-8 -maxf 750 -iter 750 \\\n  \
         -in {} -out {} -list {} \\\n  \
         -apod None -noise {noise} \\\n  \
         -mod GAUSS1D GAUSS1D SCALE1D \\\n  \
         -delta X_AXIS {:.2} Y_AXIS {:.2} \\\n  \
         -limit XW 0.0 {:.2} YW 0.0 {:.2} \\\n  \
         -w {} {} 1 -nots -norm\n{STOP}",
        seriestab(in_tab, aux_tab, list_file),
        q(aux_tab),
        q(out_tab),
        q(list_file),
        d[0],
        d[1],
        m[0],
        m[1],
        w[0],
        w[1],
    )
}

/// `modelXY` macro for `y(x) = amp * exp(-rate * x)`. It prints one GDB row
/// (`INDEX` is `-id`) on stderr
/// (where M-language `printf` writes), after the table's header when `hdr`
/// is 1.
/// Follows the M-language rules in `NMRPIPE_FORMAT_SPEC.md` §6.2: at most 3
/// format arguments per call, blocks end with `};`. (`dOpen` append mode
/// crashes `modelXY`, so the script collects the rows with `>&` and `>>&`.)
pub const EXP2P_MACRO: &str = r#"
amp  = pList[0];
rate = pList[1];

for( i = 0; i < xyCount; i++ )
   {
    x = xList[i];
    yList[i] = amp*exp( -rate*x );
   }

if (reportFlag)
   {
    if (hdr)
       {
        (void) printf( "VARS   INDEX AMP DAMP RATE DRATE CHI2\n" );
        (void) printf( "FORMAT %%5d %%12.6f %%12.6f %%12.6f %%12.6f %%12.6e\n\n" );
       };
    (void) printf( "%5.0f %12.6f %12.6f ", id, amp, eList[0] );
    (void) printf( "%12.6f %12.6f %12.6e\n", rate, eList[1], lsRes );
   };
"#;

/// One curve for [`build_modelxy_script`].
#[derive(Debug, Clone, PartialEq)]
pub struct DecayCurve {
    pub index: i64,
    pub ys: Vec<f32>,
    /// Noise of the `ys`.
    pub noise: f64,
    /// Starting amplitude and rate.
    pub start: [f64; 2],
}

/// Fits every curve with `modelXY` and [`EXP2P_MACRO`] (saved at
/// `macro_path`), with `mc_count` Monte Carlo trials for the errors, and
/// collects one row per curve in `out_tab`.
pub fn build_modelxy_script(
    xs: &[f64],
    curves: &[DecayCurve],
    macro_path: &str,
    out_tab: &str,
    mc_count: u32,
) -> String {
    let mut s = String::from(HEAD);
    for (i, c) in curves.iter().enumerate() {
        let _ = write!(
            s,
            "modelXY -macro {} -id {} -var hdr {} -x",
            q(macro_path),
            c.index,
            u8::from(i == 0)
        );
        for x in xs {
            let _ = write!(s, " {x}");
        }
        s.push_str(" \\\n  -y");
        for y in &c.ys {
            let _ = write!(s, " {y}");
        }
        let _ = write!(s, " \\\n  -p {} {} -noise", c.start[0], c.start[1]);
        for _ in &c.ys {
            let _ = write!(s, " {}", c.noise);
        }
        let _ = write!(
            s,
            " \\\n  -gc {mc_count} -cf 0.68 -noverb {} {}\n{STOP}",
            if i == 0 { ">&" } else { ">>&" },
            q(out_tab)
        );
    }
    s
}

/// `addNMR`: in-phase plus anti-phase into `sum_path`, minus into `dif_path`.
pub fn build_ipap_combine_script(
    ip_path: &str,
    ap_path: &str,
    sum_path: &str,
    dif_path: &str,
) -> String {
    let (ip, ap) = (q(ip_path), q(ap_path));
    format!(
        "{HEAD}\
         addNMR -in1 {ip} -in2 {ap} -out {} -c1 1.0 -c2 1.0 -add\n{STOP}\
         addNMR -in1 {ip} -in2 {ap} -out {} -c1 1.0 -c2 1.0 -sub\n{STOP}",
        q(sum_path),
        q(dif_path)
    )
}

/// `pcaNMR`: loadings to `load_path`, score planes to `score_template` (which
/// must name its own folder), and the summary table (stdout) to
/// `summary_tab`. Without `-center`/`-scale`, `pcaNMR` does neither.
pub fn build_pcanmr_script(
    in_files: &[String],
    load_path: &str,
    score_template: &str,
    summary_tab: &str,
    n_components: u32,
    center: bool,
    scale: bool,
) -> String {
    let mut s = format!("{HEAD}pcaNMR -in");
    for f in in_files {
        let _ = write!(s, " \\\n  {}", q(f));
    }
    let _ = write!(
        s,
        " \\\n  -load {} -score {} -nc {n_components}",
        q(load_path),
        q(score_template)
    );
    if center {
        s.push_str(" -center");
    }
    if scale {
        s.push_str(" -scale");
    }
    let _ = write!(s, " > {}\n{STOP}", q(summary_tab));
    s
}

/// `imClassify`: the 1-based number of the image with the largest value at
/// each pixel, written to `out_map`. `score_files` are `imDistance.M`'s
/// images, one per class: `100 / (1 + distance)`, largest for the nearest.
pub fn build_imclassify_script(score_files: &[String], out_map: &str) -> String {
    let mut s = format!("{HEAD}imClassify");
    for f in score_files {
        let _ = write!(s, " {}", q(f));
    }
    let _ = write!(s, " {}\n{STOP}", q(out_map));
    s
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::script_ast::ComScript;

    fn outputs(text: &str) -> Vec<String> {
        let s = ComScript::parse(text);
        assert!(s.forbidden_programs().is_empty());
        s.outputs().into_iter().map(|o| o.path).collect()
    }

    #[test]
    fn every_script_names_its_outputs_and_no_forbidden_tool() {
        let region = FitRegion::from_linewidths([3.5, 2.0]);
        assert_eq!(region.half_width, [5, 3]);
        assert_eq!(region.max_width, [7.0, 4.0]);
        let nlin = build_nlinls_series_script("p.tab", "axt.tab", "nlin.tab", "l", 2.0, &region);
        assert_eq!(outputs(&nlin), ["axt.tab", "nlin.tab"]);
        assert!(!nlin.contains("-ppm"), "nlinLS -ppm runs nmrWish");
        assert_eq!(
            outputs(&build_seriestab_script("p", "nlin.tab", "l")),
            ["nlin.tab"]
        );
        assert_eq!(
            outputs(&build_ipap_combine_script("i", "a", "sum.ft2", "dif.ft2")),
            ["sum.ft2", "dif.ft2"]
        );
        let curve = |index| DecayCurve {
            index,
            ys: vec![1.0, 0.5],
            noise: 0.01,
            start: [1.0, 0.00001],
        };
        let decay = build_modelxy_script(&[0.0, 1.0], &[curve(1), curve(2)], "m.M", "d.tab", 20);
        assert_eq!(outputs(&decay), ["d.tab", "d.tab"]);
        assert!(decay.contains("-p 1 0.00001 "));
        assert_eq!(
            outputs(&build_imclassify_script(
                &["d1".into(), "d2".into()],
                "c.dat"
            )),
            ["c.dat"]
        );
    }

    #[test]
    fn pca_centres_and_scales_only_when_asked() {
        let pca = |c, s| build_pcanmr_script(&["f".into()], "l", "s/s%03d.dat", "t", 2, c, s);
        assert!(!pca(false, false).contains("-center") && !pca(false, false).contains("-scale"));
        assert!(pca(true, false).contains(" -center"));
        assert!(pca(false, true).contains(" -scale"));
    }
}
