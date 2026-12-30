//! Spectrometer directory inspection and `fid.com` emission (`spex-conv`).
//!
//! `spex_conv::ConversionSpec` is plain data without schema derives, so the
//! API mirrors it here with camelCase fields and NMRPipe's own mode
//! keywords, converting both ways without loss.

use std::path::Path;

use serde::{Deserialize, Serialize};
use spex_conv::model as conv;

use crate::ServiceError;

/// Spectrometer vendor; selects `bruk2pipe`, `var2pipe` or `delta2pipe`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "lowercase")]
pub enum ConversionVendor {
    Bruker,
    Varian,
    Delta,
}

/// NMRPipe acquisition mode keyword of one axis (`-xMODE` ...).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub enum ConversionAxisMode {
    #[serde(rename = "DQD")]
    Dqd,
    Complex,
    Real,
    #[serde(rename = "TPPI")]
    Tppi,
    States,
    #[serde(rename = "States-TPPI")]
    StatesTppi,
    #[serde(rename = "Echo-AntiEcho")]
    EchoAntiEcho,
    #[serde(rename = "Rance-Kay")]
    RanceKay,
    Sequential,
}

/// `-aq2D` keyword.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub enum ConversionAq2D {
    Complex,
    States,
    Real,
    #[serde(rename = "TPPI")]
    Tppi,
    Magnitude,
}

/// Conversion parameters of one axis.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ConversionDim {
    /// `-xN`: total stored points (real + imaginary).
    pub n: u32,
    /// `-xT`: valid time-domain points.
    pub t: u32,
    pub mode: ConversionAxisMode,
    pub sw_hz: f64,
    pub obs_mhz: f64,
    pub car_ppm: f64,
    pub label: String,
}

/// Bruker digital-filter parameters, as their `acqus` text.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct DigitalFilter {
    pub decim: String,
    pub dspfvs: String,
    pub grpdly: String,
}

/// `bruk2pipe` options.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct BrukerOptions {
    pub big_endian: bool,
    pub digital_filter: Option<DigitalFilter>,
    pub float64: bool,
    /// Correct the digital filter during the conversion (`-DMX`), not when
    /// the data is processed (`-AMX`).
    #[serde(default)]
    pub dmx: bool,
}

/// `var2pipe` options.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct VarianOptions {
    pub aq_order: u8,
}

/// `delta2pipe` options.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct DeltaOptions {
    pub digital_filter: bool,
}

/// Vendor-specific options, tagged by `vendor`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(tag = "vendor", rename_all = "lowercase")]
pub enum ConversionOptions {
    Bruker(BrukerOptions),
    Varian(VarianOptions),
    Delta(DeltaOptions),
}

/// A non-uniform sampling schedule: one row per sampled increment.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct NusSchedule {
    pub rows: Vec<Vec<u32>>,
}

/// Everything needed to render a deterministic `fid.com`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ConversionSpec {
    pub vendor: ConversionVendor,
    /// Input path as written in the script (relative to the data directory).
    pub input: String,
    /// Output path or `%03d` template, relative to the data directory.
    pub output: String,
    /// Axes in X, Y, Z, A order.
    pub dims: Vec<ConversionDim>,
    pub aq2d: ConversionAq2D,
    pub options: ConversionOptions,
    /// NUS schedule. Bruker NUS data is expanded into `ser_full` (see
    /// [`expand_nus`]) and converted with the full sizes.
    pub nus: Option<NusSchedule>,
    /// Intensity scale (`| nmrPipe -fn MULT -c`); `null` writes no stage.
    pub scale: Option<f64>,
    /// Pseudo-3D data: the tau value of each 2D plane, as recorded. The
    /// series is the `Real` one of Y (inner loop) and Z (outer loop).
    pub tau_list: Option<Vec<f64>>,
    /// The sample temperature (kelvin) the ¹H carrier was calculated from;
    /// `null` when the carriers come from `O1/BF1`. Not in the script.
    pub temperature: Option<f64>,
    /// Notes about defaults or fallbacks the parser applied.
    pub notes: Vec<String>,
    /// The values to choose from where the parameter files leave a choice.
    /// Not in the script, and need not be sent back.
    #[serde(default)]
    pub choices: ConversionChoices,
    /// Bruker 2D data that hold several experiments: how to split them into
    /// the planes of a series. `null`: one 2D. `dims` stay those of the
    /// plain 2D; the script takes the rows from here.
    #[serde(default)]
    pub interleave: Option<ConversionInterleave>,
    /// What the pulse program says about it. Not in the script, and need not
    /// be sent back.
    #[serde(default)]
    pub interleave_found: Option<ConversionInterleaveFound>,
}

/// Several experiments in the rows of one 2D, to be split with `COADD`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ConversionInterleave {
    /// One plain word for each experiment, in the order recorded.
    pub names: Vec<String>,
    pub order: ConversionInterleaveOrder,
    /// Rows of the data file to use, of all experiments together.
    pub rows: u32,
    pub output: ConversionInterleaveOutput,
    /// For `custom`: for each plane, one coefficient for each experiment.
    pub coefficients: Vec<Vec<f64>>,
    /// The tau value of each experiment; `null` numbers them.
    pub tau: Option<Vec<f64>>,
}

/// The order of the rows, for experiments A and B: `inner` is A1 B1 A2 B2,
/// `middle` is A1 A2 B1 B2, `outer` is all of A and then all of B.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum ConversionInterleaveOrder {
    Inner,
    Middle,
    Outer,
}

/// The planes to make: one for each experiment, the sum and the difference
/// of two, or sums with the given coefficients.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum ConversionInterleaveOutput {
    Separate,
    SumDifference,
    Custom,
}

/// Interleaved experiments that the loops of the pulse program show.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ConversionInterleaveFound {
    pub proposal: ConversionInterleave,
    /// `false`: ask before anything is split.
    pub certain: bool,
    /// Why, in a sentence or two.
    pub evidence: String,
    /// The loops as text, the same for every program with the same loops.
    pub key: String,
}

/// The widths, frequencies and centers that NMRPipe's `bruker` and `varian`
/// offer for the axes, read from the parameter files; the same ones for
/// every axis. Empty for JEOL data.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ConversionChoices {
    pub sw_hz: Vec<ConversionChoice>,
    pub obs_mhz: Vec<ConversionObserveChoice>,
    pub car_ppm: Vec<ConversionChoice>,
}

/// A value and the parameter it comes from (`(O2/BF2) 13C`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ConversionChoice {
    pub value: f64,
    pub source: String,
}

/// An observe frequency with its nucleus and center, which go with it when
/// it is chosen.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ConversionObserveChoice {
    pub value: f64,
    pub source: String,
    pub nucleus: String,
    pub car_ppm: Option<f64>,
}

impl From<conv::ValueChoices> for ConversionChoices {
    fn from(c: conv::ValueChoices) -> Self {
        let plain = |list: Vec<conv::ValueChoice>| {
            list.into_iter()
                .map(|c| ConversionChoice {
                    value: c.value,
                    source: c.source,
                })
                .collect()
        };
        Self {
            sw_hz: plain(c.sw_hz),
            obs_mhz: (c.obs_mhz.into_iter())
                .map(|c| ConversionObserveChoice {
                    value: c.value,
                    source: c.source,
                    nucleus: c.nucleus,
                    car_ppm: c.car_ppm,
                })
                .collect(),
            car_ppm: plain(c.car_ppm),
        }
    }
}

/// Body of `POST /conversion/expand-nus` and `POST /conversion/nus-mask`.
#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ExpandNusRequest {
    /// Spectrometer directory holding `ser` and `nuslist`.
    pub dir: String,
    /// The spec the script is rendered from (its `nus` and sizes).
    pub spec: ConversionSpec,
}

/// Result of a NUS expansion.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct ExpandedNus {
    /// The file written, relative to the directory (`ser_full`).
    pub file: String,
}

/// Result of writing a NUS sampling mask.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct NusMask {
    /// The mask written, relative to the directory, as `conv.tcl` names it
    /// (`./mask/test%03d.fid` beside `./fid/test%03d.fid`, else `./mask.fid`).
    pub file: String,
}

/// `bruker`'s Chemical Shift Calibration: where Bruker carriers come from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "lowercase")]
pub enum CarrierCalibration {
    /// Water at the sample temperature, the other nuclei by frequency ratio.
    #[default]
    H2o,
    /// `O1/BF1` of each dimension (`conv.tcl -topspin`).
    O1,
}

/// How the values are filled in that the data does not state itself. Varian
/// and JEOL data have no such choice.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct InspectOptions {
    #[serde(default)]
    pub calibration: CarrierCalibration,
    /// Sample temperature, kelvin; the recorded one when left out.
    #[serde(default)]
    pub temperature: Option<f64>,
}

/// Body of `POST /conversion/inspect`.
#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct InspectConversionRequest {
    /// Spectrometer directory (or JEOL `.jdf` file).
    pub dir: String,
    #[serde(default)]
    pub options: InspectOptions,
}

/// Body of `POST /conversion/file-size`.
#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct FileSizeRequest {
    /// Spectrometer directory.
    pub dir: String,
    /// A file name as the script has it, relative to the directory.
    pub file: String,
}

/// The size of a file of a spectrometer directory.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct FileSize {
    /// Bytes; `null` when there is no such file.
    pub bytes: Option<u64>,
}

/// A rendered `fid.com`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
pub struct FidComText {
    pub text: String,
}

macro_rules! mirror_enum {
    ($a:ty, $b:ty, [$($v:ident),*]) => {
        impl From<$a> for $b {
            fn from(v: $a) -> Self {
                match v { $(<$a>::$v => <$b>::$v),* }
            }
        }
        impl From<$b> for $a {
            fn from(v: $b) -> Self {
                match v { $(<$b>::$v => <$a>::$v),* }
            }
        }
    };
}

mirror_enum!(conv::Vendor, ConversionVendor, [Bruker, Varian, Delta]);
mirror_enum!(
    conv::AxisMode,
    ConversionAxisMode,
    [
        Dqd,
        Complex,
        Real,
        Tppi,
        States,
        StatesTppi,
        EchoAntiEcho,
        RanceKay,
        Sequential
    ]
);
mirror_enum!(
    conv::Aq2D,
    ConversionAq2D,
    [Complex, States, Real, Tppi, Magnitude]
);

mirror_enum!(
    conv::InterleaveOrder,
    ConversionInterleaveOrder,
    [Inner, Middle, Outer]
);
mirror_enum!(
    conv::InterleaveOutput,
    ConversionInterleaveOutput,
    [Separate, SumDifference, Custom]
);

impl From<conv::Interleave> for ConversionInterleave {
    fn from(i: conv::Interleave) -> Self {
        Self {
            names: i.names,
            order: i.order.into(),
            rows: i.rows as u32,
            output: i.output.into(),
            coefficients: i.coefficients,
            tau: i.tau,
        }
    }
}

impl From<ConversionInterleave> for conv::Interleave {
    fn from(i: ConversionInterleave) -> Self {
        Self {
            names: i.names,
            order: i.order.into(),
            rows: i.rows as usize,
            output: i.output.into(),
            coefficients: i.coefficients,
            tau: i.tau,
        }
    }
}

impl From<conv::ConversionSpec> for ConversionSpec {
    fn from(s: conv::ConversionSpec) -> Self {
        Self {
            vendor: s.vendor.into(),
            input: s.input,
            output: s.output,
            dims: s
                .dims
                .into_iter()
                .map(|d| ConversionDim {
                    n: d.n as u32,
                    t: d.t as u32,
                    mode: d.mode.into(),
                    sw_hz: d.sw_hz,
                    obs_mhz: d.obs_mhz,
                    car_ppm: d.car_ppm,
                    label: d.label,
                })
                .collect(),
            aq2d: s.aq2d.into(),
            options: match s.options {
                conv::VendorOptions::Bruker(o) => ConversionOptions::Bruker(BrukerOptions {
                    big_endian: o.big_endian,
                    digital_filter: o.digital_filter.map(|f| DigitalFilter {
                        decim: f.decim,
                        dspfvs: f.dspfvs,
                        grpdly: f.grpdly,
                    }),
                    float64: o.float64,
                    dmx: o.dmx,
                }),
                conv::VendorOptions::Varian(o) => ConversionOptions::Varian(VarianOptions {
                    aq_order: o.aq_order,
                }),
                conv::VendorOptions::Delta(o) => ConversionOptions::Delta(DeltaOptions {
                    digital_filter: o.digital_filter,
                }),
            },
            nus: s.nus.map(|n| NusSchedule { rows: n.rows }),
            scale: s.scale,
            tau_list: s.tau_list,
            temperature: s.temperature,
            notes: s.notes,
            choices: s.choices.into(),
            interleave: s.interleave.map(Into::into),
            interleave_found: s.interleave_found.map(|f| ConversionInterleaveFound {
                proposal: f.proposal.into(),
                certain: f.certain,
                evidence: f.evidence,
                key: f.key,
            }),
        }
    }
}

impl From<ConversionSpec> for conv::ConversionSpec {
    fn from(s: ConversionSpec) -> Self {
        Self {
            vendor: s.vendor.into(),
            input: s.input,
            output: s.output,
            dims: s
                .dims
                .into_iter()
                .map(|d| conv::DimSpec {
                    n: d.n as usize,
                    t: d.t as usize,
                    mode: d.mode.into(),
                    sw_hz: d.sw_hz,
                    obs_mhz: d.obs_mhz,
                    car_ppm: d.car_ppm,
                    label: d.label,
                })
                .collect(),
            aq2d: s.aq2d.into(),
            options: match s.options {
                ConversionOptions::Bruker(o) => conv::VendorOptions::Bruker(conv::BrukerOptions {
                    big_endian: o.big_endian,
                    digital_filter: o.digital_filter.map(|f| conv::DigitalFilter {
                        decim: f.decim,
                        dspfvs: f.dspfvs,
                        grpdly: f.grpdly,
                    }),
                    float64: o.float64,
                    dmx: o.dmx,
                }),
                ConversionOptions::Varian(o) => conv::VendorOptions::Varian(conv::VarianOptions {
                    aq_order: o.aq_order,
                }),
                ConversionOptions::Delta(o) => conv::VendorOptions::Delta(conv::DeltaOptions {
                    digital_filter: o.digital_filter,
                }),
            },
            nus: s.nus.map(|n| conv::NusSchedule { rows: n.rows }),
            scale: s.scale,
            tau_list: s.tau_list,
            temperature: s.temperature,
            notes: s.notes,
            interleave: s.interleave.map(Into::into),
            // Only for the interface.
            choices: Default::default(),
            interleave_found: None,
        }
    }
}

/// Parses a spectrometer directory (or `.jdf` file). Blocking.
pub fn inspect(dir: &Path) -> Result<ConversionSpec, ServiceError> {
    inspect_with(dir, &InspectOptions::default())
}

/// [`inspect`] with another calibration or temperature. Blocking.
pub fn inspect_with(dir: &Path, options: &InspectOptions) -> Result<ConversionSpec, ServiceError> {
    if let Some(t) = options.temperature
        && !(t.is_finite() && t > 0.0)
    {
        return Err(ServiceError::BadRequest(format!(
            "the temperature must be a number of kelvin above 0, got {t}"
        )));
    }
    let opts = conv::ConvOptions {
        topspin: options.calibration == CarrierCalibration::O1,
        temperature: options.temperature,
        ..conv::ConvOptions::default()
    };
    Ok(spex_conv::spec_from_path_with(dir, &opts)?.into())
}

/// The size of the file at `path`, which may be missing. Blocking.
pub fn file_size(path: &Path) -> Result<FileSize, ServiceError> {
    match std::fs::metadata(path) {
        Ok(m) => Ok(FileSize {
            bytes: m.is_file().then_some(m.len()),
        }),
        Err(e)
            if matches!(
                e.kind(),
                std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory
            ) =>
        {
            Ok(FileSize { bytes: None })
        }
        Err(e) => Err(spex_conv::ConvError::Io {
            path: path.to_path_buf(),
            source: e,
        }
        .into()),
    }
}

/// Expands a Bruker NUS `ser` into `ser_full` next to it, the step `conv.tcl`
/// runs with `nusExpand.tcl` (an `nmrWish` script spex never calls).
/// Run it before the `fid.com` that reads `./ser_full`. Blocking.
pub fn expand_nus(dir: &Path, spec: &ConversionSpec) -> Result<ExpandedNus, ServiceError> {
    let path = spex_conv::nus::expand_bruker(dir, &spec.clone().into())?;
    Ok(ExpandedNus {
        file: path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default(),
    })
}

/// Writes the sampling mask of converted NUS data beside it, the step
/// `conv.tcl` adds to `fid.com` after the conversion (`xyz2pipe -in
/// <output> -noWr | nusExpand.tcl -mask -noexpand -mode pipe ...`). Run it
/// after the `fid.com` that wrote `spec.output` from `ser_full` succeeded.
/// Each mask file is staged and renamed into place. Blocking.
pub fn write_nus_mask(dir: &Path, spec: &ConversionSpec) -> Result<NusMask, ServiceError> {
    use spex_conv::nus::{mask_name_for, pipe, schedule::Schedule};
    let nus = spec
        .nus
        .as_ref()
        .ok_or_else(|| ServiceError::BadRequest("the spec has no NUS schedule".into()))?;
    let schedule = Schedule::from_rows(&nus.rows)?;
    let header = pipe::read_header(&dir.join(pipe::first_file(&spec.output)?))?;
    let mut opts = pipe::MaskOptions::default();
    // conv.tcl passes -qzSize 1 / -qaSize 1 for real Z / A axes.
    for (k, d) in spec.dims.iter().enumerate().skip(2).take(2) {
        if d.mode == ConversionAxisMode::Real {
            opts.quad[k - 1] = Some(1);
        }
    }
    let plan = pipe::plan_mask(&header, &schedule, &opts)?;
    let file = mask_name_for(&spec.output);
    pipe::write_mask(&plan, dir, &file)?;
    Ok(NusMask { file })
}

/// Renders `fid.com` for an (edited) spec. A text value that is not safe in
/// a shell script is refused by name (`spex_conv::ConvError::Refused`).
pub fn emit(spec: &ConversionSpec) -> Result<FidComText, ServiceError> {
    if spec.dims.is_empty() || spec.dims.len() > 4 {
        return Err(ServiceError::BadRequest(format!(
            "a conversion has 1 to 4 dimensions, got {}",
            spec.dims.len()
        )));
    }
    let vendor_matches = matches!(
        (&spec.vendor, &spec.options),
        (ConversionVendor::Bruker, ConversionOptions::Bruker(_))
            | (ConversionVendor::Varian, ConversionOptions::Varian(_))
            | (ConversionVendor::Delta, ConversionOptions::Delta(_))
    );
    if !vendor_matches {
        return Err(ServiceError::BadRequest(
            "options.vendor must match vendor".into(),
        ));
    }
    let spec: conv::ConversionSpec = spec.clone().into();
    if let Some(tau) = &spec.tau_list {
        let Some(axis) = spec.series_axis() else {
            return Err(ServiceError::BadRequest(
                "a pseudo-3D series needs three dimensions, with Real mode on Y or Z".into(),
            ));
        };
        let planes = spec.dims[axis].n;
        if tau.len() != planes || tau.iter().any(|t| !t.is_finite()) {
            return Err(ServiceError::BadRequest(format!(
                "the tau list needs one number for each of the {planes} planes, got {}",
                tau.len()
            )));
        }
    }
    Ok(FidComText {
        text: spex_conv::emit_fid_com(&spec)
            .map_err(|e| ServiceError::BadRequest(e.to_string()))?,
    })
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;

    fn golden(name: &str) -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../fixtures/golden")
            .join(name)
    }

    /// The HNCA demo's conversion: a mask beside `fid/test%03d.fid` equal
    /// to `nusExpand.tcl`'s (cut fixtures of `spex-conv`).
    #[test]
    fn writes_the_nus_mask_beside_the_converted_fid() {
        let cut =
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../spex-conv/tests/data/nus/hnca_cut");
        let dir = std::env::temp_dir().join(format!("spex-service-mask-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("fid")).unwrap();
        std::fs::copy(cut.join("fid/test001.fid"), dir.join("fid/test001.fid")).unwrap();
        let rows: Vec<Vec<u32>> = std::fs::read_to_string(cut.join("nuslist"))
            .unwrap()
            .lines()
            .map(|l| l.split_whitespace().map(|t| t.parse().unwrap()).collect())
            .collect();
        let dim = |n, t, mode| ConversionDim {
            n,
            t,
            mode,
            sw_hz: 1.0,
            obs_mhz: 1.0,
            car_ppm: 0.0,
            label: "X".into(),
        };
        let spec = ConversionSpec {
            vendor: ConversionVendor::Bruker,
            input: "./ser_full".into(),
            output: "./fid/test%03d.fid".into(),
            dims: vec![
                dim(1024, 512, ConversionAxisMode::Dqd),
                dim(64, 32, ConversionAxisMode::EchoAntiEcho),
                dim(128, 64, ConversionAxisMode::Complex),
            ],
            aq2d: ConversionAq2D::Complex,
            options: ConversionOptions::Bruker(BrukerOptions {
                big_endian: false,
                digital_filter: None,
                float64: false,
                dmx: false,
            }),
            nus: Some(NusSchedule { rows }),
            scale: None,
            tau_list: None,
            temperature: None,
            notes: vec![],
            choices: Default::default(),
            interleave: None,
            interleave_found: None,
        };
        let m = write_nus_mask(&dir, &spec).unwrap();
        assert_eq!(m.file, "./mask/test%03d.fid");
        assert_eq!(std::fs::read_dir(dir.join("mask")).unwrap().count(), 128);
        for k in [1, 2, 31, 32, 97, 98, 127, 128] {
            let name = format!("mask/test{k:03}.fid");
            assert!(
                std::fs::read(dir.join(&name)).unwrap() == std::fs::read(cut.join(&name)).unwrap(),
                "{name} differs from nusExpand.tcl's"
            );
        }
        let mut no_nus = spec.clone();
        no_nus.nus = None;
        assert!(write_nus_mask(&dir, &no_nus).is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_tau_list_needs_a_series_and_one_value_per_plane() {
        let mut spec = inspect(
            &Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../spex-conv/tests/data/bruker_t1_pseudo3d"),
        )
        .unwrap();
        assert_eq!(spec.tau_list.as_ref().map(Vec::len), Some(10));
        assert!(emit(&spec).unwrap().text.contains("set tauList = (20.0 "));
        spec.tau_list.as_mut().unwrap().pop();
        let e = emit(&spec).unwrap_err().to_string();
        assert!(e.contains("each of the 10 planes, got 9"), "{e}");
        spec.tau_list = Some(vec![f64::NAN; 10]);
        assert!(emit(&spec).is_err());
        spec.tau_list = Some(vec![1.0; 10]);
        spec.dims[1].mode = ConversionAxisMode::Complex;
        let e = emit(&spec).unwrap_err().to_string();
        assert!(e.contains("Real mode on Y or Z"), "{e}");
    }

    /// What the form or the API sends is checked like what a file holds.
    #[test]
    fn text_that_is_not_safe_in_a_script_is_a_bad_request() {
        let spec = inspect(&golden("bruker_2d")).unwrap();
        let refusal = |edit: &dyn Fn(&mut ConversionSpec)| {
            let mut spec = spec.clone();
            edit(&mut spec);
            match emit(&spec) {
                Err(ServiceError::BadRequest(message)) => message,
                other => panic!("{other:?}"),
            }
        };
        let label = refusal(&|s| s.dims[1].label = "15N;date".into());
        assert!(label.starts_with(r#"Y axis label "15N;date" "#), "{label}");
        let output = refusal(&|s| s.output = "./`date`.fid".into());
        assert!(
            output.starts_with(r#"Output name "./`date`.fid" "#),
            "{output}"
        );
        let input = refusal(&|s| s.input = "./ser\ndate".into());
        assert!(input.starts_with(r#"Input name "./ser\ndate" "#), "{input}");
        let filter = refusal(&|s| {
            let ConversionOptions::Bruker(o) = &mut s.options else {
                unreachable!()
            };
            o.digital_filter.as_mut().unwrap().decim = "$x".into();
        });
        assert!(filter.starts_with(r#"DECIM "$x" "#), "{filter}");
    }

    /// `entries.json` lists entries of the conversion form, on the golden
    /// Bruker 2D, that must be refused or taken. The interface's checker is
    /// held to the same list (`conversion/check.test.ts` in spex-ui).
    #[test]
    fn refuses_the_entries_the_interface_refuses() {
        #[derive(Deserialize)]
        struct Entry {
            /// JSON pointer into the spec.
            at: String,
            value: serde_json::Value,
            /// Other values that go with it, by pointer.
            #[serde(default)]
            with: serde_json::Map<String, serde_json::Value>,
            ok: bool,
        }
        let list = include_str!("../../spex-conv/tests/data/entries.json");
        let entries: Vec<Entry> = serde_json::from_str(list).unwrap();
        assert!(entries.iter().any(|e| e.ok) && entries.iter().any(|e| !e.ok));
        let spec = serde_json::to_value(inspect(&golden("bruker_2d")).unwrap()).unwrap();
        for Entry {
            at,
            value,
            with,
            ok,
        } in entries
        {
            let mut edited = spec.clone();
            *edited.pointer_mut(&at).unwrap_or_else(|| panic!("{at}")) = value.clone();
            for (at, value) in with {
                *edited.pointer_mut(&at).unwrap_or_else(|| panic!("{at}")) = value;
            }
            // What does not even fit the type is refused with the request.
            let taken = serde_json::from_value(edited).is_ok_and(|s| emit(&s).is_ok());
            assert_eq!(taken, ok, "{at} = {value}");
        }
    }

    #[test]
    fn inspects_bruker_and_emits_what_spex_conv_emits() {
        let dir = golden("bruker_2d");
        let spec = inspect(&dir).unwrap();
        assert_eq!(spec.vendor, ConversionVendor::Bruker);
        assert_eq!(spec.dims.len(), 2);
        let mut raw = spex_conv::spec_from_path(&dir).unwrap();
        // The menu values go to the interface only: no script needs them.
        let choices = std::mem::take(&mut raw.choices);
        assert!(!choices.car_ppm.is_empty());
        assert_eq!(spec.choices, choices.into());
        assert_eq!(conv::ConversionSpec::from(spec.clone()), raw);
        assert_eq!(
            emit(&spec).unwrap().text,
            spex_conv::emit_fid_com(&raw).unwrap()
        );

        let json = serde_json::to_value(&spec).unwrap();
        assert_eq!(json["options"]["vendor"], "bruker");
        assert!(json["dims"][0]["swHz"].is_number());

        let mut edited = spec.clone();
        edited.dims[0].label = "H1X".into();
        assert!(emit(&edited).unwrap().text.contains("H1X"));
        edited.vendor = ConversionVendor::Varian;
        assert!(emit(&edited).is_err());
        assert!(inspect(&golden("cube3d")).is_err());
    }
}
