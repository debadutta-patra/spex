//! Phase 3 jobs that run NMRPipe's 64-bit fitting and image tools: series
//! intensities (`seriesTab`, `nlinLS`), decay fits (`modelXY`), IP/AP
//! combination (`addNMR`), PCA (`pcaNMR`) and classification (`imClassify`).
//!
//! [`SpexService::quant_plan`] writes the job's input files into the output
//! folder and returns a script; the client runs it as any `.com` job
//! (`POST /jobs`), so logs, cancelling, staged outputs and file updates are
//! the job service's.

use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};
use spex_core::axis::AxisCalibration;
use spex_core::dsp::noise_mad;
use spex_core::fits::{DecayModelKind, fit_evolution_series, parse_evolution_table};
use spex_core::gdb::{GdbTable, GdbValue};
use spex_core::reader::read_plane;
use spex_core::roi::{RoiShape, extract_roi_series_stats};
use spex_core::storage::Spectrum;
use spex_core::{PhysicalAxis, PlaneRequest, extract_plane};
use spex_runner::quant_tools::{
    DecayCurve, EXP2P_MACRO, FitRegion, build_imclassify_script, build_ipap_combine_script,
    build_modelxy_script, build_nlinls_series_script, build_pcanmr_script, build_seriestab_script,
};

use crate::files::write_atomic;
use crate::{ServiceError, SpexService};

/// Monte Carlo trials when the request names none.
const DEFAULT_TRIALS: u32 = 50;
/// Relative noise of a series ratio when the table's `DHEIGHT` has none.
const DEFAULT_RATIO_NOISE: f64 = 0.005;

/// How series intensities are measured.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum SeriesMethod {
    /// Peak heights (`seriesTab`).
    Heights,
    /// Gaussian lineshape fits (`seriesTab`, then `nlinLS`), as `autoFit.tcl`.
    Lineshapes,
}

/// A point of a frame: 0-based, may lie between pixels.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct FramePoint {
    pub x: f64,
    pub y: f64,
}

/// Body of `POST /processing/quant`. `outDir` is created when missing (its
/// parent must exist); every output goes there.
#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum QuantRequest {
    /// Peak intensities along a series of 2D planes. Writes `nlin.tab`.
    Series {
        /// The planes in order: one `%03d` template, or the files.
        planes: Vec<String>,
        /// Peak `.tab`; needs `X_AXIS`/`Y_AXIS` or `X_PPM`/`Y_PPM`.
        table: String,
        method: SeriesMethod,
        #[serde(rename = "outDir")]
        out_dir: String,
    },
    /// Two-parameter exponential decay of every row of a series table, with
    /// Monte Carlo errors. Writes `decay.tab`.
    Decay {
        /// `nlin.tab` of a `series` job (or `autoFit`'s).
        table: String,
        /// One per series column.
        delays: Vec<f64>,
        /// Monte Carlo trials (default 50).
        #[serde(default)]
        trials: Option<u32>,
        #[serde(rename = "outDir")]
        out_dir: String,
    },
    /// In-phase plus and minus anti-phase. Writes `sum.ft2` and `dif.ft2`.
    Ipap {
        #[serde(rename = "inPhase")]
        in_phase: String,
        #[serde(rename = "antiPhase")]
        anti_phase: String,
        #[serde(rename = "outDir")]
        out_dir: String,
    },
    /// PCA of a series of frames. Writes `pca_summary.tab`, `pca_load.dat`
    /// (frames × components) and `pca_score/score%03d.dat`.
    Pca {
        /// A `%03d` template of frames.
        stack: String,
        components: u32,
        center: bool,
        scale: bool,
        #[serde(rename = "outDir")]
        out_dir: String,
    },
    /// Nearest reference class of every pixel. Writes `class.dat` (1-based).
    Classify {
        /// A `%03d` template of frames.
        stack: String,
        /// One polygon per class: the class's reference is the mean of its
        /// pixels in each frame.
        classes: Vec<Vec<FramePoint>>,
        #[serde(rename = "outDir")]
        out_dir: String,
    },
}

/// A job to run: `text` in `cwd`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct QuantPlan {
    pub text: String,
    /// `outDir`, as the client names it.
    pub cwd: String,
    /// The files the job writes, as the client names them, in the order the
    /// request's description lists them.
    pub outputs: Vec<String>,
}

impl QuantRequest {
    /// The files the request reads (templates allowed), for the adapter to
    /// resolve and hand to [`SpexService::quant_plan`] in this order.
    pub fn inputs(&self) -> Vec<&str> {
        match self {
            Self::Series { planes, table, .. } => std::iter::once(table)
                .chain(planes)
                .map(String::as_str)
                .collect(),
            Self::Decay { table, .. } => vec![table],
            Self::Ipap {
                in_phase,
                anti_phase,
                ..
            } => vec![in_phase, anti_phase],
            Self::Pca { stack, .. } | Self::Classify { stack, .. } => vec![stack],
        }
    }

    /// The folder the job writes to; it may not exist yet.
    pub fn out_dir(&self) -> &str {
        match self {
            Self::Series { out_dir, .. }
            | Self::Decay { out_dir, .. }
            | Self::Ipap { out_dir, .. }
            | Self::Pca { out_dir, .. }
            | Self::Classify { out_dir, .. } => out_dir,
        }
    }
}

fn bad(message: impl Into<String>) -> ServiceError {
    ServiceError::BadRequest(message.into())
}

fn read_table(path: &Path) -> Result<GdbTable, ServiceError> {
    let text = std::fs::read_to_string(path).map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => ServiceError::NotFound(crate::paths::shown(path)),
        _ => ServiceError::Io(format!("{}: {e}", path.display())),
    })?;
    Ok(GdbTable::parse(&text)?)
}

/// `path` as seen from the folder `from`: scripts and lists then hold no
/// absolute paths. Both must be absolute and free of `..`.
fn relative_to(from: &Path, path: &Path) -> String {
    let (a, b): (Vec<Component>, Vec<Component>) =
        (from.components().collect(), path.components().collect());
    let common = a.iter().zip(&b).take_while(|(x, y)| x == y).count();
    let mut out = PathBuf::new();
    out.extend(std::iter::repeat_n("..", a.len() - common));
    out.extend(&b[common..]);
    crate::paths::shown(&out)
}

/// The files of a one-field `%03d` template that exist, from number 1 up.
fn expand_template(path: &Path) -> Result<Vec<PathBuf>, ServiceError> {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let field = || {
        let (head, rest) = name.split_once('%')?;
        let (digits, tail) = rest.split_once('d')?;
        let zero = digits.starts_with('0');
        let width: usize = if digits.is_empty() {
            0
        } else {
            digits.parse().ok()?
        };
        (width <= 9 && !tail.contains('%')).then_some((head, zero, width, tail))
    };
    let Some((head, zero, width, tail)) = field() else {
        return Err(bad(format!(
            "{name} is not a file series: use one number field, e.g. test%03d.ft2"
        )));
    };
    let files: Vec<PathBuf> = (1..)
        .map(|n: usize| {
            path.with_file_name(if zero {
                format!("{head}{n:0width$}{tail}")
            } else {
                format!("{head}{n:width$}{tail}")
            })
        })
        .take_while(|p| p.is_file())
        .collect();
    if files.is_empty() {
        return Err(ServiceError::NotFound(format!(
            "{} (no file number 1)",
            path.display()
        )));
    }
    Ok(files)
}

fn is_template(path: &Path) -> bool {
    path.file_name()
        .is_some_and(|n| n.to_string_lossy().contains('%'))
}

/// The real XY plane of each file, all the same size.
fn read_frames(files: &[PathBuf]) -> Result<(Vec<f32>, usize, usize), ServiceError> {
    let mut data = Vec::new();
    let mut size = None;
    for f in files {
        let plane = read_plane(&Spectrum::open(f)?, &PlaneRequest::new(0, 1))?;
        let this = (plane.width, plane.height);
        if *size.get_or_insert(this) != this {
            return Err(bad(format!(
                "{} is {}x{}, unlike the frames before it",
                f.display(),
                this.0,
                this.1
            )));
        }
        data.extend_from_slice(&plane.data);
    }
    let (nx, ny) = size.ok_or_else(|| bad("the series has no planes"))?;
    Ok((data, nx, ny))
}

/// Writes a job's input file, by name, into its output folder.
type SaveFile<'a> = &'a dyn Fn(&str, &[u8]) -> Result<(), ServiceError>;

/// Standard peak table columns, which `seriesTab` needs
/// (`NMRPIPE_FORMAT_SPEC.md` §6.1).
const PEAK_COLUMNS: &[(&str, &str)] = &[
    ("INDEX", "%5d"),
    ("X_AXIS", "%9.3f"),
    ("DX", "%6.3f"),
    ("X_PPM", "%8.3f"),
    ("X_HZ", "%9.3f"),
    ("XW", "%7.3f"),
    ("XW_HZ", "%8.3f"),
    ("X1", "%4d"),
    ("X3", "%4d"),
    ("Y_AXIS", "%9.3f"),
    ("DY", "%6.3f"),
    ("Y_PPM", "%8.3f"),
    ("Y_HZ", "%9.3f"),
    ("YW", "%7.3f"),
    ("YW_HZ", "%8.3f"),
    ("Y1", "%4d"),
    ("Y3", "%4d"),
    ("HEIGHT", "%+e"),
    ("DHEIGHT", "%+e"),
    ("VOL", "%+e"),
    ("PCHI2", "%5.3f"),
    ("TYPE", "%2d"),
    ("ASS", "%s"),
    ("CLUSTID", "%4d"),
    ("MEMCNT", "%4d"),
];

fn cell(table: &GdbTable, row: usize, name: &str) -> Option<f64> {
    table
        .value(row, name)
        .and_then(GdbValue::as_f64)
        .filter(|v| v.is_finite())
}

/// `table` with the 25 standard columns. Positions come from
/// `X_AXIS`/`Y_AXIS`, or from `X_PPM`/`Y_PPM` and the planes' calibration;
/// a row with neither is an error, not a guess.
fn peak_table(
    table: &GdbTable,
    axes: [&AxisCalibration; 2],
    noise: f64,
) -> Result<GdbTable, ServiceError> {
    let (vars, formats): (Vec<&str>, Vec<&str>) = PEAK_COLUMNS.iter().copied().unzip();
    let mut out = GdbTable::new(&vars, &formats)?;
    for row in 0..table.rows().len() {
        let get = |name: &str| cell(table, row, name);
        let mut values: Vec<(String, f64)> = Vec::new();
        for (d, ax) in ["X", "Y"].into_iter().zip(axes) {
            let n = ax.size as f64;
            let hz_per_pt = ax.sw_hz / n;
            let point = match (get(&format!("{d}_AXIS")), get(&format!("{d}_PPM"))) {
                (Some(p), _) => p,
                (None, Some(ppm)) if hz_per_pt > 0.0 => {
                    n - (ppm * ax.obs_mhz - ax.orig_hz) / hz_per_pt
                }
                _ => {
                    return Err(bad(format!(
                        "peak row {} has no {d}_AXIS or {d}_PPM",
                        row + 1
                    )));
                }
            };
            if !(0.5..n + 0.5).contains(&point) {
                return Err(bad(format!(
                    "peak row {} lies outside the planes ({d} point {point:.1} of {n})",
                    row + 1
                )));
            }
            let hz = ax.orig_hz + hz_per_pt * (n - point);
            let width = get(&format!("{d}W")).filter(|w| *w > 0.0).unwrap_or(2.0);
            let centre = point.round();
            for (name, v) in [
                (format!("{d}_AXIS"), point),
                (format!("{d}_PPM"), hz / ax.obs_mhz.max(f64::MIN_POSITIVE)),
                (format!("{d}_HZ"), hz),
                (format!("{d}W"), width),
                (format!("{d}W_HZ"), width * hz_per_pt),
                (format!("{d}1"), (centre - 1.0).max(1.0)),
                (format!("{d}3"), (centre + 1.0).min(n)),
            ] {
                let v = get(&name).unwrap_or(v);
                values.push((name, v));
            }
        }
        let index = (row + 1) as f64;
        out.push_row(
            PEAK_COLUMNS
                .iter()
                .map(|(name, format)| {
                    if *name == "ASS" {
                        let ass = table.value(row, name).and_then(GdbValue::as_str);
                        return GdbValue::Str(ass.unwrap_or("None").to_owned());
                    }
                    let v = values
                        .iter()
                        .find(|(n, _)| n == name)
                        .map(|(_, v)| *v)
                        .or_else(|| get(name).filter(|v| *name != "DHEIGHT" || *v > 0.0))
                        .unwrap_or(match *name {
                            "INDEX" | "CLUSTID" => index,
                            "TYPE" | "MEMCNT" => 1.0,
                            "DHEIGHT" => noise,
                            _ => 0.0,
                        });
                    if format.ends_with('d') {
                        GdbValue::Int(v.round() as i64)
                    } else {
                        GdbValue::Float(v)
                    }
                })
                .collect(),
        )?;
    }
    Ok(out)
}

fn mean_column(table: &GdbTable, name: &str) -> f64 {
    let n = table.rows().len();
    (0..n).filter_map(|r| cell(table, r, name)).sum::<f64>() / n.max(1) as f64
}

impl SpexService {
    /// Writes the input files of the Phase 3 job `req` describes into
    /// `out_dir` and returns its script. `inputs` are
    /// [`QuantRequest::inputs`] and `out_dir` its folder, resolved by the
    /// adapter to absolute paths. Blocking.
    pub fn quant_plan(
        &self,
        req: &QuantRequest,
        inputs: &[PathBuf],
        out_dir: &Path,
    ) -> Result<QuantPlan, ServiceError> {
        // Nothing is written when the job could not run.
        self.jobs().toolchain()?;
        let normal = |p: &Path| {
            std::path::absolute(p).map_err(|e| ServiceError::Io(format!("{}: {e}", p.display())))
        };
        let out = &normal(out_dir)?;
        let inputs = inputs
            .iter()
            .map(|p| normal(p))
            .collect::<Result<Vec<_>, _>>()?;
        if inputs.len() != req.inputs().len() {
            return Err(bad("one resolved path per input is needed"));
        }
        let rel = |p: &Path| relative_to(out, p);
        let make_out = || -> Result<(), ServiceError> {
            if out.is_dir() {
                return Ok(());
            }
            std::fs::create_dir(out)
                .map_err(|e| ServiceError::Io(format!("{}: {e}", out.display())))
        };
        let save = |name: &str, bytes: &[u8]| -> Result<(), ServiceError> {
            make_out()?;
            let path = out.join(name);
            write_atomic(&path, bytes)?;
            let (mtime_ms, len) = crate::file_stamp(&path);
            self.file_replaced(&path, mtime_ms, len);
            Ok(())
        };

        let (text, outputs): (String, &[&str]) = match req {
            QuantRequest::Series { method, .. } => {
                let planes = match &inputs[1..] {
                    [one] if is_template(one) => expand_template(one)?,
                    files => files.to_vec(),
                };
                if planes.len() < 2 {
                    return Err(bad("a series needs at least two planes"));
                }
                let first = Spectrum::open(&planes[0])?;
                let axes = [
                    first.axis(PhysicalAxis::X)?.clone(),
                    first.axis(PhysicalAxis::Y)?.clone(),
                ];
                let plane = read_plane(&first, &PlaneRequest::new(0, 1))?;
                let noise = f64::from(noise_mad(&plane.data));
                let table = peak_table(&read_table(&inputs[0])?, [&axes[0], &axes[1]], noise)?;
                if table.rows().is_empty() {
                    return Err(bad("the peak table is empty"));
                }
                let names: Vec<String> = planes.iter().map(|p| rel(p)).collect();
                if let Some(n) = names.iter().find(|n| n.contains(char::is_whitespace)) {
                    return Err(bad(format!("NMRPipe file lists cannot hold spaces: {n}")));
                }
                let region = FitRegion::from_linewidths([
                    mean_column(&table, "XW"),
                    mean_column(&table, "YW"),
                ]);
                save("series_peaks.tab", table.to_string().as_bytes())?;
                save("series.list", (names.join("\n") + "\n").as_bytes())?;
                let text = match method {
                    SeriesMethod::Heights => {
                        build_seriestab_script("series_peaks.tab", "nlin.tab", "series.list")
                    }
                    SeriesMethod::Lineshapes => build_nlinls_series_script(
                        "series_peaks.tab",
                        "axt.tab",
                        "nlin.tab",
                        "series.list",
                        noise,
                        &region,
                    ),
                };
                (text, &["nlin.tab"])
            }
            QuantRequest::Decay { delays, trials, .. } => {
                let table = read_table(&inputs[0])?;
                (
                    self.decay_script(&table, delays, *trials, &save)?,
                    &["decay.tab"],
                )
            }
            QuantRequest::Ipap { .. } => {
                make_out()?;
                let text = build_ipap_combine_script(
                    &rel(&inputs[0]),
                    &rel(&inputs[1]),
                    "sum.ft2",
                    "dif.ft2",
                );
                (text, &["sum.ft2", "dif.ft2"])
            }
            QuantRequest::Pca {
                components,
                center,
                scale,
                ..
            } => {
                let frames = expand_template(&inputs[0])?;
                if *components == 0 || *components as usize > frames.len() {
                    return Err(bad(format!(
                        "components must be 1 to {} (the number of frames)",
                        frames.len()
                    )));
                }
                make_out()?;
                let names: Vec<String> = frames.iter().map(|p| rel(p)).collect();
                let text = build_pcanmr_script(
                    &names,
                    "pca_load.dat",
                    "pca_score/score%03d.dat",
                    "pca_summary.tab",
                    *components,
                    *center,
                    *scale,
                );
                (
                    text,
                    &["pca_summary.tab", "pca_load.dat", "pca_score/score%03d.dat"],
                )
            }
            QuantRequest::Classify { classes, .. } => {
                let frames = expand_template(&inputs[0])?;
                let names = self.class_images(&frames, classes, &save)?;
                (build_imclassify_script(&names, "class.dat"), &["class.dat"])
            }
        };
        let cwd = req.out_dir().trim_end_matches('/').to_owned();
        Ok(QuantPlan {
            text,
            outputs: outputs.iter().map(|o| format!("{cwd}/{o}")).collect(),
            cwd,
        })
    }

    fn decay_script(
        &self,
        table: &GdbTable,
        delays: &[f64],
        trials: Option<u32>,
        save: SaveFile<'_>,
    ) -> Result<String, ServiceError> {
        let trials = trials.unwrap_or(DEFAULT_TRIALS);
        if !(2..=10_000).contains(&trials) {
            return Err(bad("trials must be 2 to 10000"));
        }
        if delays.iter().any(|d| !d.is_finite()) {
            return Err(bad("delays must be numbers"));
        }
        let rows = parse_evolution_table(table, false)?;
        let columns = rows.first().map_or(0, |r| r.ys.len());
        if columns != delays.len() {
            return Err(bad(format!(
                "the table has {columns} series columns but {} delays were given",
                delays.len()
            )));
        }
        // The native fit gives modelXY its starting values.
        let xs: Vec<f32> = delays.iter().map(|d| *d as f32).collect();
        let start = fit_evolution_series(table, &xs, DecayModelKind::ExpDecay2p, &[])?;
        let mut curves = Vec::with_capacity(rows.len());
        for (i, (row, fit)) in rows.iter().zip(&start).enumerate() {
            if row.ys.iter().any(|y| !y.is_finite()) {
                return Err(bad(format!("peak {} has a missing intensity", row.index)));
            }
            let height = row.height.abs();
            let noise = cell(table, i, "DHEIGHT")
                .filter(|d| *d > 0.0 && height > 0.0)
                .map_or(DEFAULT_RATIO_NOISE, |d| d / height);
            let ok = fit.amp.is_finite() && fit.rate.is_finite() && fit.rate != 0.0;
            curves.push(DecayCurve {
                index: row.index,
                ys: row.ys.clone(),
                noise,
                start: if ok { [fit.amp, fit.rate] } else { [1.0, 1.0] },
            });
        }
        save("exp2p.M", EXP2P_MACRO.as_bytes())?;
        Ok(build_modelxy_script(
            delays,
            &curves,
            "exp2p.M",
            "decay.tab",
            trials,
        ))
    }

    /// `imDistance.M`'s image for each class: `100 / (1 + d)`, with `d` the
    /// Euclidean distance over the frames between a pixel and the class mean.
    /// (`imDistance.com` also median-filters them; spex does not.)
    fn class_images(
        &self,
        frames: &[PathBuf],
        classes: &[Vec<FramePoint>],
        save: SaveFile<'_>,
    ) -> Result<Vec<String>, ServiceError> {
        if !(2..=99).contains(&classes.len()) {
            return Err(bad("classification needs 2 to 99 classes"));
        }
        let (stack, nx, ny) = read_frames(frames)?;
        let index = |n: usize| (0..n).map(|i| i as f32).collect::<Vec<f32>>();
        let (xs, ys) = (index(nx), index(ny));
        let first = Spectrum::open(&frames[0])?;
        let mut image = extract_plane(&first, 0, 1, [0; 4])?;
        let mut files = Vec::with_capacity(classes.len());
        for (c, vertices) in classes.iter().enumerate() {
            let shape = RoiShape::Polygon {
                vertices: vertices.iter().map(|p| [p.x, p.y]).collect(),
            };
            let stats = extract_roi_series_stats(&stack, frames.len(), nx, ny, &xs, &ys, &shape)?;
            if stats.iter().any(|s| s.pixel_count == 0) {
                return Err(bad(format!("class {} covers no pixels", c + 1)));
            }
            for px in 0..nx * ny {
                let d2: f64 = stats
                    .iter()
                    .enumerate()
                    .map(|(f, s)| (f64::from(stack[f * nx * ny + px]) - s.mean).powi(2))
                    .sum();
                image.data[px] = (100.0 / (1.0 + d2.sqrt())) as f32;
            }
            let name = format!("class_score{:03}.dat", c + 1);
            save(&name, &image.to_bytes()?)?;
            files.push(name);
        }
        Ok(files)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn axis(size: usize, sw_hz: f64, orig_hz: f64, obs_mhz: f64) -> AxisCalibration {
        let golden =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/golden/2d_real.ft2");
        AxisCalibration {
            size,
            sw_hz,
            orig_hz,
            obs_mhz,
            ..Spectrum::open(golden)
                .unwrap()
                .axis(PhysicalAxis::X)
                .unwrap()
                .clone()
        }
    }

    #[test]
    fn peak_positions_come_from_ppm_and_calibration() {
        let (x, y) = (
            axis(64, 2400.0, 4200.0, 600.0),
            axis(32, 1200.0, 6600.0, 60.0),
        );
        // 0-based point 10 on X, 20 on Y (AGENTS.md invariant 3).
        let ppm = |a: &AxisCalibration, i: f64| {
            (a.orig_hz + a.sw_hz / a.size as f64 * (a.size as f64 - 1.0 - i)) / a.obs_mhz
        };
        let t = GdbTable::parse(&format!(
            "VARS INDEX X_PPM Y_PPM ASS\nFORMAT %5d %9.5f %9.5f %s\n\n7 {:.6} {:.6} G12\n",
            ppm(&x, 10.0),
            ppm(&y, 20.0)
        ))
        .unwrap();
        let out = peak_table(&t, [&x, &y], 3.0).unwrap();
        assert!((cell(&out, 0, "X_AXIS").unwrap() - 11.0).abs() < 1e-2);
        assert!((cell(&out, 0, "Y_AXIS").unwrap() - 21.0).abs() < 1e-2);
        assert_eq!(cell(&out, 0, "INDEX"), Some(7.0));
        assert_eq!(cell(&out, 0, "DHEIGHT"), Some(3.0));
        assert_eq!(out.value(0, "ASS").and_then(GdbValue::as_str), Some("G12"));

        let none = GdbTable::parse("VARS INDEX\nFORMAT %5d\n\n1\n").unwrap();
        assert!(peak_table(&none, [&x, &y], 1.0).is_err());
        let off = GdbTable::parse("VARS X_AXIS Y_AXIS\nFORMAT %f %f\n\n900 3\n").unwrap();
        assert!(peak_table(&off, [&x, &y], 1.0).is_err());
    }

    #[test]
    fn templates_and_relative_paths() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/golden/imagestack");
        assert_eq!(
            expand_template(&dir.join("frame%03d.ft3")).unwrap().len(),
            6
        );
        assert!(expand_template(&dir.join("frame001.ft3")).is_err());
        assert!(expand_template(&dir.join("nope%03d.ft3")).is_err());
        let r = |a, b| relative_to(Path::new(a), Path::new(b));
        assert_eq!(r("/d/fit", "/d/s/t%03d.ft2"), "../s/t%03d.ft2");
        assert_eq!(r("/d", "/d/a.tab"), "a.tab");
    }

    #[test]
    fn nothing_is_written_without_nmrpipe() {
        let out = std::env::temp_dir().join(format!("spex-quant-none-{}", std::process::id()));
        let req: QuantRequest = serde_json::from_value(serde_json::json!({
            "kind": "ipap", "inPhase": "a", "antiPhase": "b", "outDir": "o"
        }))
        .unwrap();
        let r = SpexService::new(None).quant_plan(&req, &["/a".into(), "/b".into()], &out);
        assert!(matches!(
            r,
            Err(ServiceError::NmrPipeNotConfigured(_) | ServiceError::JobsUnsupported(_))
        ));
        assert!(!out.exists());
    }
}
