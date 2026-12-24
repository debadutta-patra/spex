//! NMRPipe toolchain discovery and 64-bit verification.
//!
//! `NMRBASE` is supplied by spex configuration, never looked up on `PATH`.
//! Tools are resolved by absolute path under `$NMRBASE/nmrbin.<bintype>` and
//! every binary is checked to be a 64-bit ELF or Mach-O image before use.
//! The few NMRPipe csh scripts a generated script may call
//! ([`SCRIPT_TOOLS`]) resolve under `$NMRBASE/com` only.

use std::io::Read;
use std::path::{Path, PathBuf};

use crate::{RunnerError, sys};

/// The bin type (`$NMRBASE/nmrbin.<bintype>`) for this system and processor;
/// `bintype` in `spex.toml` names another one.
pub const DEFAULT_BINTYPE: &str = if cfg!(target_os = "macos") {
    if cfg!(target_arch = "aarch64") {
        "mac_arm64"
    } else {
        "mac11_64"
    }
} else if cfg!(target_arch = "aarch64") {
    "linux235_arm64"
} else {
    "linux239_64"
};

/// The only programs spex may execute (AGENTS.md invariant 1).
pub const ALLOWED_TOOLS: &[&str] = &[
    "nmrPipe",
    "bruk2pipe",
    "var2pipe",
    "delta2pipe",
    // Raw binary data (GE, FTNMR): only in scripts, such as nmrDraw's templates.
    "bin2pipe",
    "xyz2pipe",
    "pipe2xyz",
    "addNMR",
    "nlinLS",
    "modelXY",
    // `basicAutoPhase.com`'s phase search (P1-20).
    "phaseNMR",
    // Phase 3 quantitative fitting & image-stack tools (P3_FITTING_VIEWERS.md D3-1).
    "seriesTab",
    "pcaNMR",
    "imClassify",
];

/// NMRPipe csh scripts a processing script may call, resolved only under
/// `$NMRBASE/com` (never `PATH`):
///
/// - `basicFT`'s `-xP0 Auto` block runs `basicAutoPhase.com`, which runs
///   `basicFT2.com` (2D–4D) or `basicFT1.com` (1D), `nmrPipe -fn HT` and
///   [`ALLOWED_TOOLS`]' `phaseNMR` (P1-20);
/// - `basicFT2.com -xy`, `-xz` and `-xa` run `ext_xy.com`, `ext_xz.com` and
///   `ext_xa.com`: `ext_xy.com` copies one plane of a plane-series FID with
///   `/bin/cp`; otherwise (single-file 3D or cube-series 4D input, and
///   always for `ext_xz.com`/`ext_xa.com`) they read the plane with
///   `readROI -complex` (an `nmrWish` script, so the job gets the `spex-nus`
///   stand-in, P1-31) and `nmrPipe -fn MAC -macro $NMRTXT/x?_ri.M`;
/// - `basicFT2.com -pseudo3D` ends with `copyTau.com`, which copies header
///   values (`FDTAU`, titles …) into the output planes with `sethdr`;
/// - the NUS reconstruction scripts ([`RECON_SCRIPTS`], P1-28), and
///   `specStat.com`, which basicFT's IST extrapolation script (spex's
///   included) calls itself for `-istMaxRes` (it reads the spectrum with
///   `readROI -vec`, the `spex-nus` stand-in);
/// - `resampleNMR.com`, the first line of both scripts in nmrDraw's NUS
///   Resampling mode (P1-32). Traced with tripwires (2026-12-19), it runs
///   `flagLoc`, `getArgD` (csh, `$NMRBASE/com`), `getParm`, `nmrPrintf`,
///   `string` ([`SCRIPT_HELPERS`]), `sed`/`grep`/`wc`/`ls`, and
///   `nusCompress.tcl -mode pipe -nocompress` (an `nmrWish` script: the job
///   gets the `spex-nus` stand-in, [`NUS_STANDINS`]); with no schedule it
///   first writes one with `fakeNUS.com -nus 1.0` (csh, which runs `IMATH`
///   and `MATH`, csh too). Nothing it runs reaches `nmrWish` otherwise;
/// - `sortPlanes.com`, the last step of the `fid.com` NMRPipe's `bruker`
///   writes for a pseudo-3D series. Traced with `strace` (2026-12-23), it
///   runs `flagLoc`, `getArgD`, `getListArgD`, `IMATH` (csh), `nmrPipe`,
///   [`SCRIPT_HELPERS`], `mkdir`, `mv` and `rm`, all 64-bit, and one
///   `nmrWish` script, `sortRList.tcl`, which sorts the tau values: the job
///   gets the `spex-nus` stand-in ([`JOB_STANDINS`]).
///
/// A script calling any other `.com` script of `$NMRBASE/com` is refused
/// before it runs (P1-31).
pub const SCRIPT_TOOLS: &[&str] = &[
    "basicAutoPhase.com",
    "basicFT1.com",
    "basicFT2.com",
    "ext_xy.com",
    "ext_xz.com",
    "ext_xa.com",
    "copyTau.com",
    "ist2D.com",
    "ist3D.com",
    "smile2D.com",
    "smile3D.com",
    "hmsIST2D.com",
    "hmsIST3D.com",
    "nesta2D.com",
    "nesta3D.com",
    "maxent3D.com",
    "specStat.com",
    "resampleNMR.com",
    "sortPlanes.com",
];

/// NMRPipe's NUS reconstruction scripts (`docs/specs/P1_NUS.md`, P1-28).
/// A script that calls one runs it in its job directory's `work/` folder
/// (where the reconstruction's temporary files go), with `-noprogress` and
/// the [`NUS_STANDINS`] first on `PATH`. Traced with `strace` (§2 of the
/// spec), they run, besides [`ALLOWED_TOOLS`] and [`SCRIPT_HELPERS`]:
///
/// - `ist3D.com`: `nusZF.com` (Extrapolate on), `specStat.com` (`-istMaxRes
///   Auto`, which runs `readROI -vec`), `addPipe.tcl` on every iteration,
///   `addNMR` (`-retain`);
/// - `ist2D.com`: `nusZF.com`, `specStat.com` (and `readROI -vec`),
///   `series.com`, `addNMR`;
/// - `smile2D.com`/`smile3D.com`: `basicFT2.com`/`basicFT3.com -nus -smile`,
///   which write and run `nmr.com` (its header comment by
///   `prettyPrintCmnd.tcl`), `cmndExists.com`, `getZFSize.com` and the
///   SMILE plugin `nusPipe`.
///
/// The others need a program NMRPipe does not ship ([`recon_program`]) and
/// are refused unless it is found.
pub const RECON_SCRIPTS: &[&str] = &[
    "ist2D.com",
    "ist3D.com",
    "smile2D.com",
    "smile3D.com",
    "hmsIST2D.com",
    "hmsIST3D.com",
    "nesta2D.com",
    "nesta3D.com",
    "maxent3D.com",
];

/// The external programs an optional reconstruction script needs (hmsIST,
/// NESTA, RNMRTK MaxEnt), or `None` for the ones NMRPipe ships (IST, RIST,
/// SMILE).
pub fn recon_program(script: &str) -> Option<&'static [&'static str]> {
    match script {
        "hmsIST2D.com" | "hmsIST3D.com" => Some(&["hmsIST"]),
        "nesta2D.com" | "nesta3D.com" => Some(&["nestanmr"]),
        "maxent3D.com" => Some(&["msa2d", "rnmrtk"]),
        _ => None,
    }
}

/// `nmrWish` scripts that the reconstruction scripts reach, and their
/// spex stand-ins: links to the `spex-nus` binary (`spex_conv::nus`), which
/// acts as the script it is named after. `readROI` is only stood in for its
/// statistics mode (`-vec vEstNoise vMaxAbs` over a whole spectrum, for
/// `specStat.com -stat istMaxRes`) and the `-ndim 3 -complex` region reads
/// of the plane extraction scripts (`ext_xy.com`, `ext_xz.com`,
/// `ext_xa.com`; every job gets that stand-in, P1-31); anything else fails
/// the job.
/// `nusExpand.tcl`/`nusCompress.tcl` are not reached by these scripts
/// (traced), but hand-written scripts may call them, and `resampleNMR.com`
/// calls `nusCompress.tcl` (a job that calls it gets these stand-ins too).
pub const NUS_STANDINS: &[&str] = &["addPipe.tcl", "readROI", "nusExpand.tcl", "nusCompress.tcl"];

/// The `spex-nus` stand-ins every script job gets (when the binary is
/// found): `readROI`, for the plane extraction scripts' complex region reads
/// (P1-31; it refuses every other form), and `sortRList.tcl`, which
/// `sortPlanes.com` puts a series' planes in order with.
pub const JOB_STANDINS: &[&str] = &["readROI", "sortRList.tcl"];

/// The `spex-nus` stand-in binary: `$SPEX_NUS_BIN`, else `spex-nus` beside
/// the running executable ([`nus_standin_beside`]).
pub fn find_nus_standin() -> Option<PathBuf> {
    if let Some(p) = std::env::var_os("SPEX_NUS_BIN") {
        let p = PathBuf::from(p);
        return p.is_file().then_some(p);
    }
    nus_standin_beside(&std::env::current_exe().ok()?)
}

/// `spex-nus` in the directory of executable `exe`, if it is a file. Cargo
/// builds it into the server's and desktop's `target/<profile>/`; the
/// desktop bundle ships it as a Tauri sidecar, which the AppImage, the
/// `.deb` and the `.rpm` install as `usr/bin/spex-nus` beside the app binary (P1-34).
pub fn nus_standin_beside(exe: &Path) -> Option<PathBuf> {
    Some(exe.parent()?.join("spex-nus")).filter(|p| p.is_file())
}

/// NMRPipe's own helper programs in `nmrbin` that the generated auto-phase
/// block (`nmrPrintf`) and [`SCRIPT_TOOLS`] call; checked to be 64-bit
/// before such a script runs: `sethdr` is `copyTau.com`'s and `ist2D.com`'s
/// header writer, `M` the calculator behind `MATH`, `showhdr` is run by
/// `nusZF.com`, and `nusPipe` is the SMILE plugin. (The other helpers they
/// call, `getArgD`, `flagLoc`, `getListArgD`, `MATH`, `stripArgs` and so on,
/// are csh scripts in `$NMRBASE/com`; they also use `sed`, `grep`, `wc`,
/// `tr`, `cut`, `ls`, `mkdir`, `mv`, `rm` and `/bin/cp`.)
pub const SCRIPT_HELPERS: &[&str] = &[
    "nmrPrintf",
    "getParm",
    "string",
    "sethdr",
    "M",
    "showhdr",
    "nusPipe",
];

/// Programs that must never be executed, directly or from a `.com` script:
/// `nmrDraw`, `nmrWish`, and NMRPipe scripts that always run under
/// `nmrWish`: `readROI` (a Tcl script started by `exec nmrWish`; nested
/// calls reach the [`NUS_STANDINS`] one instead when `spex-nus` is found)
/// and `nmrProgress.tcl` (the reconstruction scripts' `-progress` window,
/// which spex turns off). Every script job also finds a tripwire under each
/// name (P1-31).
pub const FORBIDDEN_TOOLS: &[&str] = &["nmrDraw", "nmrWish", "readROI", "nmrProgress.tcl"];

/// Known 32-bit NMRPipe bin trees.
pub const LEGACY_32BIT_BINTYPES: &[&str] = &["linux9", "linux", "mac", "sgi6x", "sol", "winxp"];

/// Executable image class.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BinaryClass {
    Elf64,
    Elf32,
    MachO64,
    MachO32,
    /// Universal binary; `has_64` when at least one slice is 64-bit.
    MachOFat {
        has_64: bool,
    },
    /// `#!` script.
    Script,
    Unknown,
}

impl BinaryClass {
    pub fn is_64bit(self) -> bool {
        matches!(
            self,
            BinaryClass::Elf64 | BinaryClass::MachO64 | BinaryClass::MachOFat { has_64: true }
        )
    }
}

/// Classifies an executable image from its leading bytes.
pub fn classify_bytes(b: &[u8]) -> BinaryClass {
    if b.len() >= 5 && b[..4] == [0x7F, b'E', b'L', b'F'] {
        return match b[4] {
            1 => BinaryClass::Elf32,
            2 => BinaryClass::Elf64,
            _ => BinaryClass::Unknown,
        };
    }
    if b.len() >= 4 {
        let magic = [b[0], b[1], b[2], b[3]];
        match magic {
            [0xFE, 0xED, 0xFA, 0xCF] | [0xCF, 0xFA, 0xED, 0xFE] => return BinaryClass::MachO64,
            [0xFE, 0xED, 0xFA, 0xCE] | [0xCE, 0xFA, 0xED, 0xFE] => return BinaryClass::MachO32,
            [0xCA, 0xFE, 0xBA, 0xBE] if b.len() >= 8 => {
                // fat_header (big-endian): magic, nfat_arch, then 20-byte
                // fat_arch records starting with cputype.
                let n = u32::from_be_bytes([b[4], b[5], b[6], b[7]]) as usize;
                // Java class files share the magic; their "count" is large.
                if (1..=32).contains(&n) && b.len() >= 8 + 20 * n {
                    let has_64 = (0..n).any(|i| {
                        let o = 8 + 20 * i;
                        let cpu = u32::from_be_bytes([b[o], b[o + 1], b[o + 2], b[o + 3]]);
                        cpu & 0x0100_0000 != 0
                    });
                    return BinaryClass::MachOFat { has_64 };
                }
            }
            _ => {}
        }
    }
    if b.starts_with(b"#!") {
        return BinaryClass::Script;
    }
    BinaryClass::Unknown
}

/// Reads the header of `path` and classifies it.
pub fn classify_file(path: &Path) -> Result<BinaryClass, RunnerError> {
    let mut f = std::fs::File::open(path).map_err(|e| RunnerError::io(path, e))?;
    let mut buf = [0u8; 8 + 20 * 32];
    let mut len = 0;
    loop {
        let n = f
            .read(&mut buf[len..])
            .map_err(|e| RunnerError::io(path, e))?;
        if n == 0 {
            break;
        }
        len += n;
        if len == buf.len() {
            break;
        }
    }
    Ok(classify_bytes(&buf[..len]))
}

/// Fails unless `path` is a 64-bit executable image.
pub fn require_64bit(path: &Path) -> Result<BinaryClass, RunnerError> {
    let class = classify_file(path)?;
    if !class.is_64bit() {
        return Err(RunnerError::Not64Bit {
            path: path.to_path_buf(),
            class,
        });
    }
    Ok(class)
}

/// A verified NMRPipe installation.
#[derive(Debug, Clone)]
pub struct Toolchain {
    nmrbase: PathBuf,
    bintype: String,
    nmrbin: PathBuf,
    init_script: PathBuf,
    csh: PathBuf,
}

/// Absolute csh/tcsh candidates; the shell is not looked up on `PATH`.
const CSH_CANDIDATES: &[&str] = &["/bin/csh", "/usr/bin/csh", "/bin/tcsh", "/usr/bin/tcsh"];

/// The 64-bit bin types an installation has, in the order of their names.
pub fn bintypes(nmrbase: &Path) -> Vec<String> {
    let mut found: Vec<String> = std::fs::read_dir(nmrbase)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| classify_file(&e.path().join("nmrPipe")).is_ok_and(|class| class.is_64bit()))
        .filter_map(|e| Some(e.file_name().to_str()?.strip_prefix("nmrbin.")?.to_owned()))
        .collect();
    found.sort();
    found
}

/// Whether NMRPipe made `bintype` for this system and processor, by its name:
/// `linux235_64` is for x86-64 Linux, `mac_arm64` for ARM Macs.
pub fn bintype_is_for_this_computer(bintype: &str) -> bool {
    let system = if cfg!(target_os = "macos") {
        "mac"
    } else {
        "linux"
    };
    let processor = if cfg!(target_arch = "aarch64") {
        "_arm64"
    } else {
        "_64"
    };
    bintype.starts_with(system) && bintype.ends_with(processor)
}

/// The other bin types, for the message that the wanted one is missing;
/// empty when there are none.
fn other_bintypes(nmrbase: &Path) -> String {
    let found = bintypes(nmrbase);
    if found.is_empty() {
        return String::new();
    }
    format!(
        "; this NMRPipe has {}: name the one for this computer as bintype in spex.toml",
        found.join(", ")
    )
}

impl Toolchain {
    /// Verifies `$NMRBASE/nmrbin.<bintype>`, its init script, a C shell, and
    /// that `nmrPipe` plus any other allowed tool present is 64-bit.
    pub fn discover(nmrbase: &Path, bintype: &str) -> Result<Self, RunnerError> {
        if let Some(why) = sys::JOBS_UNSUPPORTED {
            return Err(RunnerError::Toolchain(why.into()));
        }
        if LEGACY_32BIT_BINTYPES.contains(&bintype) {
            return Err(RunnerError::Toolchain(format!(
                "bin type {bintype} is a 32-bit NMRPipe tree"
            )));
        }
        if !nmrbase.is_absolute() {
            return Err(RunnerError::Toolchain(format!(
                "NMRBASE must be absolute, got {}",
                nmrbase.display()
            )));
        }
        let nmrbin = nmrbase.join(format!("nmrbin.{bintype}"));
        if !nmrbin.is_dir() {
            return Err(RunnerError::Toolchain(format!(
                "{} is not a directory{}",
                nmrbin.display(),
                other_bintypes(nmrbase)
            )));
        }
        let init_script = nmrbase.join("com").join(format!("nmrInit.{bintype}.com"));
        if !init_script.is_file() {
            return Err(RunnerError::Toolchain(format!(
                "missing {}",
                init_script.display()
            )));
        }
        let csh = CSH_CANDIDATES
            .iter()
            .map(PathBuf::from)
            .find(|p| p.is_file())
            .ok_or_else(|| RunnerError::Toolchain("no csh/tcsh found".into()))?;

        require_64bit(&nmrbin.join("nmrPipe"))?;
        for tool in ALLOWED_TOOLS {
            let p = nmrbin.join(tool);
            if p.is_file() {
                require_64bit(&p)?;
            }
        }
        Ok(Toolchain {
            nmrbase: nmrbase.to_path_buf(),
            bintype: bintype.to_string(),
            nmrbin,
            init_script,
            csh,
        })
    }

    pub fn nmrbase(&self) -> &Path {
        &self.nmrbase
    }

    pub fn bintype(&self) -> &str {
        &self.bintype
    }

    pub fn nmrbin(&self) -> &Path {
        &self.nmrbin
    }

    pub fn init_script(&self) -> &Path {
        &self.init_script
    }

    pub fn csh(&self) -> &Path {
        &self.csh
    }

    /// `$NMRBASE/com`.
    pub fn com_dir(&self) -> PathBuf {
        self.nmrbase.join("com")
    }

    /// Absolute path of an NMRPipe script on [`SCRIPT_TOOLS`], under
    /// `$NMRBASE/com` only. It must be a `#!` script, and `phaseNMR`,
    /// `nmrPipe` and every [`SCRIPT_HELPERS`] program present must be 64-bit.
    pub fn script_tool(&self, name: &str) -> Result<PathBuf, RunnerError> {
        if !SCRIPT_TOOLS.contains(&name) {
            return Err(RunnerError::ForbiddenTool(name.to_string()));
        }
        if let Some(progs) = recon_program(name)
            && let Some(missing) = progs.iter().find(|p| self.find_program(p).is_none())
        {
            return Err(RunnerError::Toolchain(format!(
                "{name} needs {missing}, which is not installed"
            )));
        }
        let p = self.com_dir().join(name);
        if !p.is_file() {
            return Err(RunnerError::Toolchain(format!("missing {}", p.display())));
        }
        let class = classify_file(&p)?;
        if class != BinaryClass::Script {
            return Err(RunnerError::Toolchain(format!(
                "{} is not a script ({class:?})",
                p.display()
            )));
        }
        self.tool("phaseNMR")?;
        self.tool("nmrPipe")?;
        for helper in SCRIPT_HELPERS {
            let h = self.nmrbin.join(helper);
            if h.is_file() {
                require_64bit(&h)?;
            }
        }
        Ok(p)
    }

    /// An external program a reconstruction method needs ([`recon_program`]):
    /// in `nmrbin`, `$NMRBASE/com`, or a directory on this process's
    /// `PATH`. Found means an executable file.
    pub fn find_program(&self, name: &str) -> Option<PathBuf> {
        let path = std::env::var_os("PATH").unwrap_or_default();
        [self.nmrbin.clone(), self.com_dir()]
            .into_iter()
            .chain(std::env::split_paths(&path))
            .map(|d| d.join(name))
            .find(|p| p.metadata().is_ok_and(|m| sys::is_executable(&m)))
    }

    /// Whether reconstruction script `script` ([`RECON_SCRIPTS`]) can run:
    /// it is in `$NMRBASE/com` and its external program, if any, is found.
    pub fn recon_available(&self, script: &str) -> bool {
        RECON_SCRIPTS.contains(&script)
            && self.com_dir().join(script).is_file()
            && recon_program(script)
                .is_none_or(|ps| ps.iter().all(|p| self.find_program(p).is_some()))
    }

    /// Absolute path of an allowed tool, rejecting anything not on the
    /// allow-list (in particular `nmrDraw`/`nmrWish`).
    pub fn tool(&self, name: &str) -> Result<PathBuf, RunnerError> {
        if !ALLOWED_TOOLS.contains(&name) {
            return Err(RunnerError::ForbiddenTool(name.to_string()));
        }
        let p = self.nmrbin.join(name);
        require_64bit(&p)?;
        Ok(p)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn elf(class: u8) -> Vec<u8> {
        let mut v = vec![0x7F, b'E', b'L', b'F', class];
        v.resize(64, 0);
        v
    }

    #[test]
    fn classifies_headers() {
        assert_eq!(classify_bytes(&elf(2)), BinaryClass::Elf64);
        assert_eq!(classify_bytes(&elf(1)), BinaryClass::Elf32);
        assert_eq!(
            classify_bytes(&[0xCF, 0xFA, 0xED, 0xFE]),
            BinaryClass::MachO64
        );
        assert_eq!(
            classify_bytes(&[0xCE, 0xFA, 0xED, 0xFE]),
            BinaryClass::MachO32
        );
        assert_eq!(classify_bytes(b"#!/bin/sh\n"), BinaryClass::Script);
        assert_eq!(classify_bytes(b"\0\0"), BinaryClass::Unknown);
        assert!(!BinaryClass::Script.is_64bit());
    }

    #[test]
    fn classifies_fat_macho() {
        let fat = |cpus: &[u32]| {
            let mut v = vec![0xCA, 0xFE, 0xBA, 0xBE];
            v.extend((cpus.len() as u32).to_be_bytes());
            for c in cpus {
                v.extend(c.to_be_bytes());
                v.extend([0u8; 16]);
            }
            v
        };
        // x86 (7) only vs x86 + x86_64 (0x01000007)
        assert_eq!(
            classify_bytes(&fat(&[7])),
            BinaryClass::MachOFat { has_64: false }
        );
        assert_eq!(
            classify_bytes(&fat(&[7, 0x0100_0007])),
            BinaryClass::MachOFat { has_64: true }
        );
    }

    #[cfg(unix)]
    #[test]
    fn a_missing_bin_type_names_the_64bit_ones_there_are() {
        let base = std::env::temp_dir().join(format!("spex-env-types-{}", std::process::id()));
        for (bintype, class) in [("other_64", 2), ("another_64", 2), ("linux9", 1)] {
            let bin = base.join(format!("nmrbin.{bintype}"));
            std::fs::create_dir_all(&bin).unwrap();
            std::fs::write(bin.join("nmrPipe"), elf(class)).unwrap();
        }
        let e = Toolchain::discover(&base, DEFAULT_BINTYPE).unwrap_err();
        let e = e.to_string();
        assert!(e.contains(&format!("nmrbin.{DEFAULT_BINTYPE}")), "{e}");
        assert!(e.contains("has another_64, other_64: name"), "{e}");
        std::fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn script_tools_resolve_under_com_only() {
        if !CSH_CANDIDATES.iter().any(|p| Path::new(p).is_file()) {
            return; // discover needs a C shell
        }
        let base = std::env::temp_dir().join(format!("spex-env-test-{}", std::process::id()));
        let bin = base.join(format!("nmrbin.{DEFAULT_BINTYPE}"));
        let com = base.join("com");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::create_dir_all(&com).unwrap();
        std::fs::write(com.join(format!("nmrInit.{DEFAULT_BINTYPE}.com")), "#\n").unwrap();
        for t in ["nmrPipe", "phaseNMR", "nmrPrintf"] {
            std::fs::write(bin.join(t), elf(2)).unwrap();
        }
        std::fs::write(com.join("basicAutoPhase.com"), "#!/bin/csh\n").unwrap();
        std::fs::write(com.join("basicFT2.com"), elf(2)).unwrap();
        let tc = Toolchain::discover(&base, DEFAULT_BINTYPE).unwrap();

        assert_eq!(
            tc.script_tool("basicAutoPhase.com").unwrap(),
            com.join("basicAutoPhase.com")
        );
        // Not a script; missing; not on the list.
        assert!(tc.script_tool("basicFT2.com").is_err());
        assert!(tc.script_tool("basicFT1.com").is_err());
        std::fs::write(com.join("copyTau.com"), "#!/bin/csh\n").unwrap();
        assert_eq!(
            tc.script_tool("copyTau.com").unwrap(),
            com.join("copyTau.com")
        );
        // An optional reconstruction script whose program is missing.
        std::fs::write(com.join("hmsIST3D.com"), "#!/bin/csh\n").unwrap();
        assert!(matches!(
            tc.script_tool("hmsIST3D.com"),
            Err(RunnerError::Toolchain(_))
        ));
        assert!(!tc.recon_available("hmsIST3D.com"));
        std::fs::write(com.join("ist3D.com"), "#!/bin/csh\n").unwrap();
        assert!(tc.recon_available("ist3D.com"));
        assert!(!tc.recon_available("basicFT2.com"));
        for name in [
            "basicFT3.com",
            "nmrDraw",
            "nmrProgress.tcl",
            "prettyPrintCmnd.tcl",
            "ext_xyz.com",
            "rescale.com",
            "readROI",
        ] {
            assert!(matches!(
                tc.script_tool(name),
                Err(RunnerError::ForbiddenTool(_))
            ));
        }
        // A 32-bit helper is refused.
        std::fs::write(bin.join("nmrPrintf"), elf(1)).unwrap();
        assert!(tc.script_tool("basicAutoPhase.com").is_err());
        std::fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn phase3_allowed_tools_require_64bit() {
        if !CSH_CANDIDATES.iter().any(|p| Path::new(p).is_file()) {
            eprintln!("skipped: no C shell");
            return;
        }
        let base = std::env::temp_dir().join(format!("spex-env-p3-{}", std::process::id()));
        let bin = base.join(format!("nmrbin.{DEFAULT_BINTYPE}"));
        let com = base.join("com");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::create_dir_all(&com).unwrap();
        std::fs::write(com.join(format!("nmrInit.{DEFAULT_BINTYPE}.com")), "#\n").unwrap();
        std::fs::write(bin.join("nmrPipe"), elf(2)).unwrap();
        for tool in ["seriesTab", "pcaNMR", "imClassify"] {
            std::fs::write(bin.join(tool), elf(2)).unwrap();
        }
        let tc = Toolchain::discover(&base, DEFAULT_BINTYPE).unwrap();
        for tool in ["seriesTab", "pcaNMR", "imClassify"] {
            assert_eq!(tc.tool(tool).unwrap(), bin.join(tool));
        }
        // Replacing any Phase 3 tool with a 32-bit binary is refused.
        for tool in ["seriesTab", "pcaNMR", "imClassify"] {
            std::fs::write(bin.join(tool), elf(1)).unwrap();
            assert!(tc.tool(tool).is_err(), "{tool} must reject 32-bit ELF");
            std::fs::write(bin.join(tool), elf(2)).unwrap();
        }
        std::fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn rejects_legacy_bintype_and_relative_base() {
        assert!(Toolchain::discover(Path::new("/softwares/nmrpipe"), "linux9").is_err());
        assert!(Toolchain::discover(Path::new("nmrpipe"), DEFAULT_BINTYPE).is_err());
    }
}
