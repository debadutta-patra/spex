//! Vendor-neutral conversion model.
//!
//! Every parser normalizes into a [`ConversionSpec`]; the emitter renders it
//! into a `fid.com` script. The spec is plain data so a UI can edit any field
//! (carrier, label, sizes...) before the script is regenerated.

use serde::{Deserialize, Serialize};

/// Spectrometer vendor, which selects the 64-bit converter program.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Vendor {
    Bruker,
    Varian,
    Delta,
}

impl Vendor {
    /// The 64-bit NMRPipe converter used for this vendor.
    pub fn program(self) -> &'static str {
        match self {
            Vendor::Bruker => "bruk2pipe",
            Vendor::Varian => "var2pipe",
            Vendor::Delta => "delta2pipe",
        }
    }
}

/// NMRPipe acquisition mode keyword for one axis (`-xMODE`, `-yMODE`...).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum AxisMode {
    /// Bruker digital quadrature detection (direct dimension).
    Dqd,
    Complex,
    Real,
    Tppi,
    States,
    StatesTppi,
    EchoAntiEcho,
    RanceKay,
    Sequential,
}

impl AxisMode {
    pub fn keyword(self) -> &'static str {
        match self {
            AxisMode::Dqd => "DQD",
            AxisMode::Complex => "Complex",
            AxisMode::Real => "Real",
            AxisMode::Tppi => "TPPI",
            AxisMode::States => "States",
            AxisMode::StatesTppi => "States-TPPI",
            AxisMode::EchoAntiEcho => "Echo-AntiEcho",
            AxisMode::RanceKay => "Rance-Kay",
            AxisMode::Sequential => "Sequential",
        }
    }

    /// True when the axis records two points (real + imaginary) per increment.
    pub fn is_complex(self) -> bool {
        !matches!(self, AxisMode::Real | AxisMode::Tppi | AxisMode::Sequential)
    }
}

/// Conversion parameters of one axis, in NMRPipe's `fid.com` terms.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DimSpec {
    /// `-xN`: total stored points (real + imaginary) along this axis.
    pub n: usize,
    /// `-xT`: valid time-domain points (complex pairs for complex axes).
    pub t: usize,
    pub mode: AxisMode,
    /// Spectral width, Hz.
    pub sw_hz: f64,
    /// Observe frequency, MHz.
    pub obs_mhz: f64,
    /// Carrier position, ppm.
    pub car_ppm: f64,
    pub label: String,
}

/// `-aq2D` keyword.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Aq2D {
    Complex,
    States,
    Real,
    Tppi,
    Magnitude,
}

impl Aq2D {
    pub fn keyword(self) -> &'static str {
        match self {
            Aq2D::Complex => "Complex",
            Aq2D::States => "States",
            Aq2D::Real => "Real",
            Aq2D::Tppi => "TPPI",
            Aq2D::Magnitude => "Magnitude",
        }
    }
}

/// Bruker-only `bruk2pipe` options.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BrukerOptions {
    /// `BYTORDA = 1`: data stored big-endian.
    pub big_endian: bool,
    /// Digital filter parameters; `None` for analog/AMX data with no filter.
    pub digital_filter: Option<DigitalFilter>,
    /// `DTYPA = 2`: 64-bit float samples (`-ws 8 -noi2f`).
    pub float64: bool,
    /// Correct the digital filter during the conversion (`-DMX`: a normal
    /// FID), not when the data is processed (`-AMX`: a better baseline).
    pub dmx: bool,
}

/// Bruker digital-filter (oversampling) parameters, kept as their original
/// `acqus` text so the emitted script carries the exact values.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DigitalFilter {
    pub decim: String,
    pub dspfvs: String,
    pub grpdly: String,
}

/// Varian-only `var2pipe` options.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct VarianOptions {
    /// `-aqORD 1` when `array` lists `phase` before `phase2`.
    pub aq_order: u8,
}

/// JEOL Delta-only `delta2pipe` options.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DeltaOptions {
    /// `-df`: apply the digital-filter adjustment during conversion.
    pub digital_filter: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub enum VendorOptions {
    Bruker(BrukerOptions),
    Varian(VarianOptions),
    Delta(DeltaOptions),
}

/// A non-uniform sampling schedule (`nuslist`), one row per sampled
/// increment, one column per indirect dimension.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NusSchedule {
    pub rows: Vec<Vec<u32>>,
}

impl NusSchedule {
    pub fn sample_count(&self) -> usize {
        self.rows.len()
    }

    pub fn dim_count(&self) -> usize {
        self.rows.first().map_or(0, Vec::len)
    }

    /// Largest index + 1 along indirect dimension `col`.
    pub fn extent(&self, col: usize) -> usize {
        self.rows
            .iter()
            .filter_map(|r| r.get(col))
            .max()
            .map_or(0, |&m| m as usize + 1)
    }
}

/// Everything needed to render a deterministic `fid.com`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ConversionSpec {
    pub vendor: Vendor,
    /// Input path as written in the script (relative to the data directory).
    pub input: String,
    /// Output path or `%03d` template, relative to the data directory.
    pub output: String,
    /// Axes in X, Y, Z, A order.
    pub dims: Vec<DimSpec>,
    pub aq2d: Aq2D,
    pub options: VendorOptions,
    pub nus: Option<NusSchedule>,
    /// Intensity scale applied after conversion (`| nmrPipe -fn MULT -c`);
    /// `None` writes no `MULT` stage.
    pub scale: Option<f64>,
    /// Pseudo-3D data (`conv.tcl -pseudo3D`): a series of 2D planes, with the
    /// tau value (a relaxation delay, a CEST offset, or a number) of each
    /// plane as recorded. The series is the `Real` one of Y (the inner loop)
    /// and Z (the outer loop). `None` for any other data.
    pub tau_list: Option<Vec<f64>>,
    /// The sample temperature (kelvin) the ¹H carrier was calculated from;
    /// `None` when the carriers come from `O1/BF1`. Not in the script.
    pub temperature: Option<f64>,
    /// Human-readable notes about defaults or fallbacks the parser applied.
    pub notes: Vec<String>,
    /// What NMRPipe's `bruker` and `varian` offer for the ambiguous entries.
    /// Not in the script.
    pub choices: ValueChoices,
    /// The data hold several experiments, to be split into the planes of a
    /// series. `None`: one 2D, as `conv.tcl` takes it. `dims` stay those of
    /// the plain 2D.
    pub interleave: Option<Interleave>,
    /// What the pulse program says about it. Not in the script.
    pub interleave_found: Option<crate::parsers::interleave::Found>,
}

/// Several experiments in the rows of one 2D
/// (`docs/specs/INTERLEAVED_2D.md`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Interleave {
    /// One plain word for each experiment, in the order recorded.
    pub names: Vec<String>,
    pub order: InterleaveOrder,
    /// Rows of the data file to use, of all experiments together.
    pub rows: usize,
    pub output: InterleaveOutput,
    /// For [`InterleaveOutput::Custom`]: for each plane, one coefficient for
    /// each experiment.
    pub coefficients: Vec<Vec<f64>>,
    /// The tau value of each experiment; `None` numbers them.
    pub tau: Option<Vec<f64>>,
}

/// The order of the rows, for experiments A and B with quadrature steps 1
/// and 2.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum InterleaveOrder {
    /// `A1 B1 A2 B2`, then the next t1.
    Inner,
    /// `A1 A2 B1 B2`, then the next t1.
    Middle,
    /// All of A, then all of B.
    Outer,
}

/// The planes to make of the experiments.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum InterleaveOutput {
    /// One plane for each experiment.
    Separate,
    /// Of two experiments: A + B and A - B.
    SumDifference,
    Custom,
}

impl Interleave {
    /// `Exp1`, `Exp2` ...
    pub fn default_names(count: usize) -> Vec<String> {
        (1..=count).map(|i| format!("Exp{i}")).collect()
    }
}

/// The values the parameter files hold for the entries that they do not
/// settle: which width, frequency and center belong to which axis. The same
/// values, in the same order, as in the menus of `conv.tcl`'s window; every
/// axis has the same ones. Empty for JEOL data, whose files are explicit.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ValueChoices {
    pub sw_hz: Vec<ValueChoice>,
    pub obs_mhz: Vec<ObserveChoice>,
    pub car_ppm: Vec<ValueChoice>,
}

/// A value and the parameter it comes from, as `conv.tcl` names it:
/// `(SFO2) 13C from 1H 4.740ppm`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ValueChoice {
    pub value: f64,
    pub source: String,
}

/// An observe frequency, with the nucleus and the center that belong to it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ObserveChoice {
    pub value: f64,
    pub source: String,
    pub nucleus: String,
    pub car_ppm: Option<f64>,
}

impl ValueChoices {
    pub(crate) fn sw(&mut self, value: f64, source: impl Into<String>) {
        if value.is_finite() && value != 0.0 {
            let source = source.into();
            self.sw_hz.push(ValueChoice { value, source });
        }
    }

    pub(crate) fn obs(
        &mut self,
        value: f64,
        source: impl Into<String>,
        nucleus: &str,
        car_ppm: Option<f64>,
    ) {
        if value.is_finite() && value != 0.0 {
            self.obs_mhz.push(ObserveChoice {
                value,
                source: source.into(),
                nucleus: nucleus.into(),
                car_ppm: car_ppm.filter(|c| c.is_finite()),
            });
        }
    }

    pub(crate) fn car(&mut self, value: f64, source: impl Into<String>) {
        if value.is_finite() {
            let source = source.into();
            self.car_ppm.push(ValueChoice { value, source });
        }
    }
}

/// How a parser fills in the values `conv.tcl` derives rather than reads.
/// The default matches `conv.tcl`'s own default mode.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ConvOptions {
    /// `conv.tcl -topspin`: carriers from `O1/BF1` of each dimension instead
    /// of the water shift at the sample temperature (`-nouseH2O`).
    pub topspin: bool,
    /// Scale intensities by `1000 * 2^NC / NS` (Bruker), as `conv.tcl` does
    /// unless given `-noscale`.
    pub scale: bool,
    /// The sample temperature, kelvin, instead of the recorded one.
    pub temperature: Option<f64>,
}

impl Default for ConvOptions {
    fn default() -> Self {
        ConvOptions {
            topspin: false,
            scale: true,
            temperature: None,
        }
    }
}

impl ConversionSpec {
    pub fn ndim(&self) -> usize {
        self.dims.len()
    }

    /// The axis (index into `dims`: 1 or 2) of a pseudo-3D series, the one
    /// recorded without quadrature; Y when both are.
    pub fn series_axis(&self) -> Option<usize> {
        if self.tau_list.is_none() || self.dims.len() != 3 {
            return None;
        }
        (1..3).find(|&i| self.dims[i].mode == AxisMode::Real)
    }
}

/// Tells axes with the same label apart as `conv.tcl`'s `updateAxisLabels`
/// does (NMRPipe picks axes by label): `1Hx`/`1Hy` in 2D; in 3D and 4D X
/// keeps its label and the others get their axis letter (`15Ny`/`15Nz`).
pub fn suffix_shared_labels(dims: &mut [DimSpec]) {
    let labels: Vec<String> = dims.iter().map(|d| d.label.to_ascii_uppercase()).collect();
    for (i, d) in dims.iter_mut().enumerate() {
        let shared = (0..labels.len()).any(|j| j != i && labels[j] == labels[i]);
        if shared && (i > 0 || labels.len() == 2) {
            d.label.push(['x', 'y', 'z', 'a'][i]);
        }
    }
}

/// IUPAC/NMRPipe frequency ratio (Ξ relative to ¹H) used for indirect
/// referencing, matching `conv.tcl`'s `gammaList`. Unknown nuclei map to 1.0.
pub fn xi_ratio(nucleus: &str) -> f64 {
    match nucleus.to_ascii_uppercase().as_str() {
        "H" | "1H" | "H1" => 1.0,
        "2H" | "H2" => 0.153506088,
        "C" | "13C" | "C13" => 0.251449530,
        "N" | "15N" | "N15" => 0.101329118,
        "P" | "31P" | "P31" => 0.40480864,
        _ => 1.0,
    }
}

/// True for proton-like labels, as `conv.tcl`'s `nucIsProton` (contains `H`).
pub fn is_proton(nucleus: &str) -> bool {
    nucleus.to_ascii_uppercase().contains('H')
}

/// True for nitrogen-15 labels.
pub fn is_n15(nucleus: &str) -> bool {
    matches!(nucleus.to_ascii_uppercase().as_str(), "15N" | "N15" | "N")
}
