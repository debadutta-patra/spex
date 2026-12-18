//! NMRPipe toolchain discovery and 64-bit verification.
//!
//! `NMRBASE` is supplied by spex configuration, never looked up on `PATH`.
//! Tools are resolved by absolute path under `$NMRBASE/nmrbin.<bintype>` and
//! every binary is checked to be a 64-bit ELF or Mach-O image before use.
//! The few NMRPipe csh scripts a generated script may call
//! ([`SCRIPT_TOOLS`]) resolve under `$NMRBASE/com` only.

use std::io::Read;
use std::path::{Path, PathBuf};

use crate::RunnerError;

/// Default 64-bit Linux bin type.
pub const DEFAULT_BINTYPE: &str = "linux239_64";

/// The only programs spex may execute (AGENTS.md invariant 1).
pub const ALLOWED_TOOLS: &[&str] = &[
    "nmrPipe",
    "bruk2pipe",
    "var2pipe",
    "delta2pipe",
    "xyz2pipe",
    "pipe2xyz",
    "addNMR",
    "nlinLS",
    "modelXY",
    // `basicAutoPhase.com`'s phase search (P1-20).
    "phaseNMR",
];

/// NMRPipe csh scripts a processing script may call, resolved only under
/// `$NMRBASE/com` (never `PATH`):
///
/// - `basicFT`'s `-xP0 Auto` block runs `basicAutoPhase.com`, which runs
///   `basicFT2.com` (2D–4D) or `basicFT1.com` (1D), `nmrPipe -fn HT` and
///   [`ALLOWED_TOOLS`]' `phaseNMR` (P1-20);
/// - `basicFT2.com -xy` runs `ext_xy.com`, which copies one plane of a
///   plane-series FID with `/bin/cp` (its `readROI` branch, for single-file
///   3D or cube-series 4D input, runs under `nmrWish` and trips);
/// - `basicFT2.com -pseudo3D` ends with `copyTau.com`, which copies header
///   values (`FDTAU`, titles …) into the output planes with `sethdr`.
pub const SCRIPT_TOOLS: &[&str] = &[
    "basicAutoPhase.com",
    "basicFT1.com",
    "basicFT2.com",
    "ext_xy.com",
    "copyTau.com",
];

/// NMRPipe's own helper programs in `nmrbin` that the generated auto-phase
/// block (`nmrPrintf`) and [`SCRIPT_TOOLS`] call; checked to be 64-bit
/// before such a script runs: `sethdr` is `copyTau.com`'s header writer,
/// `M` the calculator behind its `MATH` test. (The other helpers they
/// call, `getArgD`, `flagLoc`, `getListArgD`, `MATH` and so on, are csh
/// scripts in `$NMRBASE/com`; `ext_xy.com` also uses `sed`, `grep`, `wc`
/// and `/bin/cp`.)
pub const SCRIPT_HELPERS: &[&str] = &["nmrPrintf", "getParm", "string", "sethdr", "M"];

/// Programs that must never be executed, directly or from a `.com` script:
/// `nmrDraw`, `nmrWish`, and NMRPipe scripts that always run under
/// `nmrWish`: `readROI` (a Tcl script started by `exec nmrWish`), and
/// `ext_xz.com`/`ext_xa.com` (`basicFT2.com -xz/-xa`), which always call
/// it. Scripts with a job directory also find a tripwire under each name.
pub const FORBIDDEN_TOOLS: &[&str] = &["nmrDraw", "nmrWish", "readROI", "ext_xz.com", "ext_xa.com"];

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

impl Toolchain {
    /// Verifies `$NMRBASE/nmrbin.<bintype>`, its init script, a C shell, and
    /// that `nmrPipe` plus any other allowed tool present is 64-bit.
    pub fn discover(nmrbase: &Path, bintype: &str) -> Result<Self, RunnerError> {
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
                "{} is not a directory",
                nmrbin.display()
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
        for name in [
            "basicFT3.com",
            "nmrDraw",
            "prettyPrintCmnd.tcl",
            "ext_xz.com",
            "ext_xa.com",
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
    fn rejects_legacy_bintype_and_relative_base() {
        assert!(Toolchain::discover(Path::new("/softwares/nmrpipe"), "linux9").is_err());
        assert!(Toolchain::discover(Path::new("nmrpipe"), DEFAULT_BINTYPE).is_err());
    }
}
