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
    /// Human-readable notes about defaults or fallbacks the parser applied.
    pub notes: Vec<String>,
}

/// How a parser fills in the values `conv.tcl` derives rather than reads.
/// The default matches `conv.tcl`'s own default mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ConvOptions {
    /// `conv.tcl -topspin`: carriers from `O1/BF1` of each dimension instead
    /// of the water shift at the sample temperature (`-nouseH2O`).
    pub topspin: bool,
    /// Scale intensities by `1000 * 2^NC / NS` (Bruker), as `conv.tcl` does
    /// unless given `-noscale`.
    pub scale: bool,
}

impl Default for ConvOptions {
    fn default() -> Self {
        ConvOptions {
            topspin: false,
            scale: true,
        }
    }
}

impl ConversionSpec {
    pub fn ndim(&self) -> usize {
        self.dims.len()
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
