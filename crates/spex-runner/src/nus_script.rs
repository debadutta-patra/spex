//! NUS reconstruction in nmrDraw's scripts (ticket `P1-28`,
//! `docs/specs/P1_NUS.md` §0.1 and §0.3).
//!
//! - **NUS mode** writes a second script beside `nmr_ft.com`, `nmr_nus.com`:
//!   one reconstruction command (`ist3D.com`, `smile3D.com`, …) with the
//!   axis settings as `basicFT` flags, then `proj3D.tcl` (spex writes the
//!   projections itself, `P1-24`). [`NusScript`] is that script.
//! - **NUS-style extrapolation** of uniform data is a `basicFT2/3.com` flag
//!   set (`-nusZF -ist`, `-smile`, …): [`Extrapolation`] on
//!   [`crate::proc_script::ProcParams`].
//!
//! nmrDraw writes `nmr_nus.com` with `cmnd2com.com`, which formats the
//! command with `prettyPrintCmnd.tcl -nocomment` ([`pretty_print`]); its
//! format strings (`cmnd2com.com %s -append ist%dD.com %s -in %s -mask %s
//! -out %s`, then `appendAxisProcParams NUS`, then ` -nusZF` or ` -nonusZF
//! -yNUSZF zf=0 -zNUSZF zf=0`) fix the order of the words.

use crate::RunnerError;
use crate::script_ast::{ComScript, Stage, csh_quote};

/// nmrDraw's NUS Reconstruction menu (`NUS_RECON_VAL`, in this order) and
/// its NUS-Style Extrapolation menu (`EXTRAP_VAL`, the same plus 1).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum NusMethod {
    /// NMRPipe IST (`ist2D/3D.com`).
    Ist,
    /// NMRPipe RIST (`ist2D/3D.com -retain`).
    Rist,
    /// SMILE (`smile2D/3D.com`, `nusPipe -fn SMILE`).
    Smile,
    /// hmsIST (`hmsIST2D/3D.com`), when the `hmsIST` program is installed.
    HmsIst,
    /// NESTA (`nesta2D/3D.com`), when `nestanmr` is installed.
    Nesta,
    /// RNMRTK MaxEnt (`maxent3D.com`), when RNMRTK is installed.
    MaxEnt,
}

impl NusMethod {
    /// Menu order.
    pub const ALL: [NusMethod; 6] = [
        NusMethod::Ist,
        NusMethod::Rist,
        NusMethod::Smile,
        NusMethod::HmsIst,
        NusMethod::Nesta,
        NusMethod::MaxEnt,
    ];

    /// The `NUS_RECON_VAL` index (menu order from 0).
    pub fn recon_index(self) -> usize {
        Self::ALL.iter().position(|m| *m == self).unwrap()
    }

    pub fn from_recon_index(i: usize) -> Option<Self> {
        Self::ALL.get(i).copied()
    }

    /// The `EXTRAP_VAL` index (0 is None).
    pub fn extrap_index(self) -> usize {
        self.recon_index() + 1
    }

    pub fn from_extrap_index(i: usize) -> Option<Self> {
        i.checked_sub(1).and_then(Self::from_recon_index)
    }

    /// The `EXTRAP_VAL` text (`IST`, `RIST`, `SMILE`, `HMSIST`, `NESTA`,
    /// `MAXENT`).
    pub fn label(self) -> &'static str {
        ["IST", "RIST", "SMILE", "HMSIST", "NESTA", "MAXENT"][self.recon_index()]
    }

    pub fn from_label(s: &str) -> Option<Self> {
        Self::ALL
            .into_iter()
            .find(|m| m.label().eq_ignore_ascii_case(s))
    }

    /// The output's directory or file stem: `ist`, `rist`, `smile`,
    /// `hms_ist`, `nesta`, `maxent`.
    pub fn stem(self) -> &'static str {
        ["ist", "rist", "smile", "hms_ist", "nesta", "maxent"][self.recon_index()]
    }

    /// The reconstruction script for `ndim`-D data (`maxent` is 3D only).
    pub fn script(self, ndim: usize) -> Option<String> {
        let base = match self {
            NusMethod::Ist | NusMethod::Rist => "ist",
            NusMethod::Smile => "smile",
            NusMethod::HmsIst => "hmsIST",
            NusMethod::Nesta => "nesta",
            NusMethod::MaxEnt if ndim == 3 => "maxent",
            NusMethod::MaxEnt => return None,
        };
        matches!(ndim, 2 | 3).then(|| format!("{base}{ndim}D.com"))
    }

    /// Whether the script takes the sampling mask (`-mask`).
    pub fn uses_mask(self) -> bool {
        matches!(
            self,
            NusMethod::Ist | NusMethod::Rist | NusMethod::Nesta | NusMethod::MaxEnt
        )
    }

    /// Whether the script takes the schedule (`-sample`).
    pub fn uses_sample(self) -> bool {
        !matches!(self, NusMethod::Ist | NusMethod::Rist)
    }

    /// The `basicFT2/3.com` flags after `-nusZF` for NUS-style extrapolation.
    pub fn basicft_flags(self) -> &'static [&'static str] {
        match self {
            NusMethod::Ist => &["-ist"],
            NusMethod::Rist => &["-ist", "-retain"],
            NusMethod::Smile => &["-smile"],
            NusMethod::HmsIst => &["-hmsIST"],
            NusMethod::Nesta => &["-nesta"],
            NusMethod::MaxEnt => &["-maxent"],
        }
    }
}

/// NUS-style extrapolation of uniformly sampled data (normal mode, Special
/// ▸ NUS-Style Extrapolation): `basicFT2/3.com … -nusZF <method flags>`.
///
/// `basicFT` lists IST and RIST as the normal pipeline, a `specStat.com`
/// estimate of `-istMaxRes` from its result, and `ist2D/3D.com -us …
/// -istName <output>`, which processes the FID again with the same settings,
/// given as `basicFT` flags ([`Extrapolation::args`]).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Extrapolation {
    pub method: NusMethod,
    /// `-yNUSZF zf=N` (`basicFT`'s default, `None`, is `zf=1`).
    pub y_zf: Option<u32>,
    /// `-zNUSZF zf=N` (3D only).
    pub z_zf: Option<u32>,
    /// The processing settings as `basicFT` flags for the reconstruction
    /// call (nmrDraw: the panel's changed fields, `-xEXTX1 3% -xEXTXN 47%
    /// …`, from [`crate::proc_parm::basicft_args`]), without `-xP0` (written
    /// apart) and without the extrapolation flags. IST and RIST only: the
    /// SMILE form writes the axes itself.
    pub args: Vec<String>,
    /// SMILE: `NDAPOD` of each indirect axis (Y, then Z in 3D), from the
    /// FID header. `basicFT` writes `-xT`/`-yT` as these sizes after the NUS
    /// zero fill ([`Extrapolation::smile_t`], `getZFSize.com`).
    pub td: Vec<u32>,
}

impl Extrapolation {
    pub fn new(method: NusMethod) -> Self {
        Extrapolation {
            method,
            y_zf: None,
            z_zf: None,
            args: Vec::new(),
            td: Vec::new(),
        }
    }

    /// SMILE's `-xT` (and `-yT`): `getZFSize.com FID CUR_YDIM zf=N`, each
    /// indirect `NDAPOD` doubled `-yNUSZF`/`-zNUSZF` times (default once).
    pub fn smile_t(&self) -> Vec<u32> {
        self.td
            .iter()
            .zip([self.y_zf, self.z_zf])
            .map(|(&td, zf)| td.saturating_mul(1u32 << zf.unwrap_or(1).min(16)))
            .collect()
    }

    /// The extrapolation flags as `basicFT` takes them: `-nusZF`, the
    /// method's, then `-yNUSZF/-zNUSZF` when set.
    pub fn flags(&self) -> Vec<String> {
        let mut out = vec!["-nusZF".to_string()];
        out.extend(self.method.basicft_flags().iter().map(|s| s.to_string()));
        out.extend(self.zf_flags());
        out
    }

    /// `-yNUSZF zf=N` and `-zNUSZF zf=N`, when set.
    pub fn zf_flags(&self) -> Vec<String> {
        let mut out = Vec::new();
        for (flag, zf) in [("-yNUSZF", self.y_zf), ("-zNUSZF", self.z_zf)] {
            if let Some(n) = zf {
                out.push(flag.into());
                out.push(format!("zf={n}"));
            }
        }
        out
    }

    /// The flags `args` may not hold: the call's own and the extrapolation's.
    pub const RESERVED: [&'static str; 16] = [
        "-in",
        "-out",
        "-istName",
        "-mask",
        "-sample",
        "-us",
        "-nus",
        "-istMaxRes",
        "-xP0",
        "-origArgs",
        "-nusZF",
        "-nonusZF",
        "-retain",
        "-yNUSZF",
        "-zNUSZF",
        "-parent",
    ];
}

/// NUS Resampling mode's first line in both of nmrDraw's scripts (probed
/// 2026-12-19, `P1_CLOSEOUT.md` §5.2): `resampleNMR.com -in <fid> -sample
/// <schedule> -out <nus.fid> -mask <mask.fid>`, so running either script
/// resamples the uniform data first. The FT script then processes `output`
/// (the resampled FID, not reconstructed); the NUS script reconstructs it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResampleCall {
    /// The uniform FID (`test.fid`, `fid/test%03d.fid`).
    pub input: String,
    /// The schedule (`nuslist_us`).
    pub sample: String,
    /// The resampled FID (`nus.fid`, `nus/test%03d.fid`).
    pub output: String,
    /// The mask (`mask.fid`, `mask/test%03d.fid`).
    pub mask: String,
}

impl ResampleCall {
    pub const SCRIPT: &'static str = "resampleNMR.com";

    pub fn validate(&self) -> Result<(), RunnerError> {
        let bad = |m: String| Err(RunnerError::Script(format!("{}: {m}", Self::SCRIPT)));
        for (k, v) in [
            ("-in", &self.input),
            ("-sample", &self.sample),
            ("-out", &self.output),
            ("-mask", &self.mask),
        ] {
            if v.trim().is_empty() || v.starts_with('-') || v.chars().any(char::is_control) {
                return bad(format!("{k} {v:?} is not a file name"));
            }
        }
        let names = [&self.input, &self.sample, &self.output, &self.mask];
        for (i, a) in names.iter().enumerate() {
            if names[i + 1..].contains(a) {
                return bad(format!("{a} is named twice"));
            }
        }
        Ok(())
    }

    /// The line as nmrDraw writes it, with its newline.
    pub fn line(&self) -> String {
        format!(
            "{} -in {} -sample {} -out {} -mask {}\n",
            Self::SCRIPT,
            csh_quote(&self.input),
            csh_quote(&self.sample),
            csh_quote(&self.output),
            csh_quote(&self.mask)
        )
    }

    /// The call of [`ResampleCall::line`]'s form; `None` for anything else.
    pub fn from_stage(stage: &Stage) -> Option<Self> {
        if stage.program_name() != Self::SCRIPT {
            return None;
        }
        let words: Vec<&str> = stage.args.iter().map(|t| t.value.as_str()).collect();
        let [
            "-in",
            input,
            "-sample",
            sample,
            "-out",
            output,
            "-mask",
            mask,
        ] = words[..]
        else {
            return None;
        };
        let call = ResampleCall {
            input: input.into(),
            sample: sample.into(),
            output: output.into(),
            mask: mask.into(),
        };
        call.validate().ok().map(|_| call)
    }

    /// Splits a leading call off `pipelines`.
    pub fn split(
        pipelines: &[crate::script_ast::Pipeline],
    ) -> (Option<Self>, &[crate::script_ast::Pipeline]) {
        match pipelines.first() {
            Some(p) if p.stages.len() == 1 && p.stages[0].program_name() == Self::SCRIPT => {
                match Self::from_stage(&p.stages[0]) {
                    Some(c) => (Some(c), &pipelines[1..]),
                    None => (None, pipelines),
                }
            }
            _ => (None, pipelines),
        }
    }
}

/// `nmr_nus.com`: one reconstruction command.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NusScript {
    pub method: NusMethod,
    /// 2 or 3.
    pub ndim: usize,
    /// The expanded FID (`fid/test%03d.fid`).
    pub input: String,
    /// The sampling mask (`mask/test%03d.fid`), for the methods that take it.
    pub mask: Option<String>,
    /// The schedule (`nuslist`), for the methods that take it.
    pub sample: Option<String>,
    pub output: String,
    /// Special ▸ Extrapolate: `-nusZF`, or `-nonusZF` with no indirect zero
    /// fill (`-yNUSZF zf=0 [-zNUSZF zf=0]`).
    pub extrapolate: bool,
    /// The axis settings as `basicFT` flags (`-xEXTX1 3% -xEXTXN 47% …`):
    /// [`crate::proc_parm::basicft_args`] in NUS mode.
    pub axis_args: Vec<String>,
    /// NUS Resampling mode: the script resamples first; `input` is the
    /// call's `output`.
    pub resample: Option<ResampleCall>,
}

impl NusScript {
    /// nmrDraw's default output: `ist/test%03d.ft3` (3D) or `ist.ft2` (2D),
    /// with `_nonuszf` after the stem when Extrapolate is off.
    pub fn default_output(method: NusMethod, ndim: usize, extrapolate: bool) -> String {
        let stem = if extrapolate {
            method.stem().to_string()
        } else {
            format!("{}_nonuszf", method.stem())
        };
        if ndim == 3 {
            format!("{stem}/test%03d.ft3")
        } else {
            format!("{stem}.ft2")
        }
    }

    /// NUS Resampling mode's default: `_us` after the stem
    /// (`ist_us.ft2`, `ist_nonuszf_us.ft2`, as nmrDraw 12.6 writes them;
    /// 3D `ist_us/test%03d.ft3` by the same rule, not observed).
    pub fn resampled_output(method: NusMethod, ndim: usize, extrapolate: bool) -> String {
        let out = Self::default_output(method, ndim, extrapolate);
        match out.split_once(['/', '.']) {
            Some((stem, _)) => format!("{stem}_us{}", &out[stem.len()..]),
            None => out,
        }
    }

    pub fn validate(&self) -> Result<(), RunnerError> {
        let bad = |m: String| Err(RunnerError::Script(format!("NUS script: {m}")));
        if self.method.script(self.ndim).is_none() {
            return bad(format!(
                "{} reconstruction of {}D data is not available",
                self.method.label(),
                self.ndim
            ));
        }
        if self.method.uses_mask() != self.mask.is_some() {
            return bad(format!(
                "{} {} a mask",
                self.method.label(),
                if self.method.uses_mask() {
                    "needs"
                } else {
                    "takes no"
                }
            ));
        }
        if self.method.uses_sample() != self.sample.is_some() {
            return bad(format!(
                "{} {} a schedule",
                self.method.label(),
                if self.method.uses_sample() {
                    "needs"
                } else {
                    "takes no"
                }
            ));
        }
        for (k, v) in [("input", &self.input), ("output", &self.output)]
            .into_iter()
            .chain(self.mask.iter().map(|m| ("mask", m)))
            .chain(self.sample.iter().map(|s| ("schedule", s)))
        {
            if v.is_empty() || v.starts_with('-') || v.contains('\n') {
                return bad(format!("{k} {v:?} is not a file name"));
            }
        }
        for flag in ["-in", "-out", "-mask", "-sample", "-nusZF", "-nonusZF"] {
            if self.axis_args.iter().any(|a| a == flag) {
                return bad(format!("{flag} belongs to the script, not the axis flags"));
            }
        }
        if self.axis_args.iter().any(|a| a.contains('\n')) {
            return bad("an axis flag spans lines".into());
        }
        if let Some(r) = &self.resample {
            r.validate()?;
            if r.output != self.input {
                return bad(format!(
                    "resampleNMR.com writes {} but the reconstruction reads {}",
                    r.output, self.input
                ));
            }
            if self.mask.as_ref().is_some_and(|m| *m != r.mask) {
                return bad(format!(
                    "resampleNMR.com writes the mask {} but the reconstruction reads {}",
                    r.mask,
                    self.mask.as_deref().unwrap_or_default()
                ));
            }
        }
        Ok(())
    }

    /// The command's words, in nmrDraw's order.
    pub fn words(&self) -> Result<Vec<String>, RunnerError> {
        self.validate()?;
        let mut w = vec![self.method.script(self.ndim).unwrap()];
        w.extend(["-in".into(), self.input.clone()]);
        if let Some(m) = &self.mask {
            w.extend(["-mask".into(), m.clone()]);
        }
        if let Some(s) = &self.sample {
            w.extend(["-sample".into(), s.clone()]);
        }
        w.extend(["-out".into(), self.output.clone()]);
        if self.method == NusMethod::Rist {
            w.push("-retain".into());
        }
        w.extend(self.axis_args.iter().cloned());
        if self.extrapolate {
            w.push("-nusZF".into());
        } else {
            w.push("-nonusZF".into());
            for axis in ["y", "z"].iter().take(self.ndim - 1) {
                w.extend([format!("-{axis}NUSZF"), "zf=0".into()]);
            }
        }
        Ok(w)
    }

    /// The script: nmrDraw's `nmr_nus.com` without its `proj3D.tcl` line.
    pub fn emit(&self) -> Result<String, RunnerError> {
        let words: Vec<String> = self.words()?.iter().map(|w| csh_quote(w)).collect();
        let resample = self
            .resample
            .as_ref()
            .map(ResampleCall::line)
            .unwrap_or_default();
        Ok(format!(
            "#!/bin/csh\n{resample}{}",
            pretty_print("", &words)
        ))
    }

    /// Reads a script of [`NusScript::emit`]'s form (or nmrDraw's, whose
    /// `proj3D.tcl` line is skipped) back; `None` for anything else.
    pub fn parse(text: &str) -> Option<Self> {
        let script = ComScript::parse(text);
        let (resample, pipelines) = ResampleCall::split(script.pipelines());
        let mut calls = pipelines.iter().filter(|p| {
            !p.stages.first().is_some_and(|s| {
                s.program_name().starts_with("proj") && s.program_name().ends_with("D.tcl")
            })
        });
        let p = calls.next()?;
        if calls.next().is_some() {
            return None;
        }
        let [stage] = &p.stages[..] else {
            return None;
        };
        let mut s = Self::from_stage(stage)?;
        s.resample = resample;
        s.validate().ok().map(|_| s)
    }

    fn from_stage(stage: &Stage) -> Option<Self> {
        let name = stage.program_name();
        let (base, ndim) = name
            .strip_suffix("D.com")
            .and_then(|b| Some((&b[..b.len() - 1], b[b.len() - 1..].parse::<usize>().ok()?)))?;
        let words: Vec<&str> = stage.args.iter().map(|t| t.value.as_str()).collect();
        let mut s = NusScript {
            method: match base {
                "ist" => NusMethod::Ist,
                "smile" => NusMethod::Smile,
                "hmsIST" => NusMethod::HmsIst,
                "nesta" => NusMethod::Nesta,
                "maxent" => NusMethod::MaxEnt,
                _ => return None,
            },
            ndim,
            input: String::new(),
            mask: None,
            sample: None,
            output: String::new(),
            extrapolate: true,
            axis_args: Vec::new(),
            resample: None,
        };
        let mut zf_seen = false;
        let mut i = 0;
        while i < words.len() {
            let value = words.get(i + 1).map(|v| v.to_string());
            match words[i] {
                "-in" => s.input = value?,
                "-mask" => s.mask = Some(value?),
                "-sample" => s.sample = Some(value?),
                "-out" => s.output = value?,
                "-retain" if s.method == NusMethod::Ist => {
                    s.method = NusMethod::Rist;
                    i += 1;
                    continue;
                }
                "-nusZF" => {
                    zf_seen = true;
                    i += 1;
                    continue;
                }
                "-nonusZF" => {
                    zf_seen = true;
                    s.extrapolate = false;
                    i += 1;
                    continue;
                }
                "-yNUSZF" | "-zNUSZF" if value.as_deref() == Some("zf=0") => {}
                w => {
                    s.axis_args.push(w.to_string());
                    i += 1;
                    continue;
                }
            }
            i += 2;
        }
        if !zf_seen {
            return None;
        }
        s.validate().ok()?;
        // Only what emit writes back the same way.
        (s.words().ok()? == stage_words(stage)).then_some(s)
    }
}

fn stage_words(stage: &Stage) -> Vec<String> {
    std::iter::once(stage.program_name().to_string())
        .chain(stage.args.iter().map(|t| t.value.clone()))
        .collect()
}

/// An IST iteration in a job's log: `ist2D/3D.com`'s ` %4d. Threshold:
/// %7.3f%%` line, as (iteration from 1, threshold in percent of the first).
pub fn ist_progress(line: &str) -> Option<(u32, f64)> {
    let (n, rest) = line.trim_start().split_once(". Threshold:")?;
    let iteration: u32 = n.trim().parse().ok()?;
    let pct = rest.trim_start();
    let end = pct.find('%')?;
    let threshold: f64 = pct[..end].trim().parse().ok()?;
    threshold.is_finite().then_some((iteration, threshold))
}

/// `prettyPrintCmnd` from NMRPipe's `db.tcl`, which `cmnd2com.com` and
/// `basicFT`'s header comment use: words separated by a space, a flag kept
/// with its value, and a `\` line break once a line passes 50 characters,
/// the next line indented under the first argument. The first word is
/// written as its file name. Each line keeps its trailing space.
pub fn pretty_print(prefix: &str, words: &[String]) -> String {
    fn is_flag(w: &str) -> bool {
        let mut c = w.chars();
        c.next() == Some('-') && !c.next().is_some_and(|c| ".0123456789".contains(c))
    }
    let mut out = String::new();
    let mut n_chars = 0usize;
    let mut n_base = 0usize;
    for (i, w) in words.iter().enumerate() {
        let item = if i == 0 {
            let tail = w.rsplit('/').next().unwrap_or(w);
            let item = format!("{prefix}{tail}");
            n_base = item.len() + if prefix.is_empty() { 2 } else { 0 };
            item
        } else {
            w.clone()
        };
        out.push_str(&item);
        out.push(' ');
        n_chars += item.len() + 1;
        let next = words.get(i + 1).map(String::as_str).unwrap_or("");
        if is_flag(&item) && !is_flag(next) {
            continue;
        }
        if n_chars > 50 && i + 1 < words.len() {
            out.push_str("\\\n");
            out.push_str(prefix);
            out.push_str(&" ".repeat(n_base.saturating_sub(1)));
            n_chars = 0;
        }
    }
    out.push('\n');
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// nmrDraw's `nmr_nus.com` for the HNCA, IST with Extrapolate off
    /// (`~/spex-try/nus-ref/hnca/`). Lines end with a space.
    const HNCA_NONUSZF: &str = "#!/bin/csh\n\
        ist3D.com -in fid/test%03d.fid -mask mask/test%03d.fid \\\n          \
        -out ist_nonuszf/test%03d.ft3 -xEXTX1 3% -xEXTXN 47% \\\n          \
        -nonusZF -yNUSZF zf=0 -zNUSZF zf=0 \n\
        proj3D.tcl -in ist_nonuszf/test%03d.ft3 -axis -outDir nusproj\n";

    fn hnca(method: NusMethod, extrapolate: bool) -> NusScript {
        NusScript {
            method,
            ndim: 3,
            input: "fid/test%03d.fid".into(),
            mask: method.uses_mask().then(|| "mask/test%03d.fid".into()),
            sample: method.uses_sample().then(|| "nuslist".into()),
            output: NusScript::default_output(method, 3, extrapolate),
            extrapolate,
            axis_args: vec![
                "-xEXTX1".into(),
                "3%".into(),
                "-xEXTXN".into(),
                "47%".into(),
            ],
            resample: None,
        }
    }

    #[test]
    fn writes_nmrdraws_nmr_nus_com() {
        let s = hnca(NusMethod::Ist, false);
        let text = s.emit().unwrap();
        let without_proj: String = HNCA_NONUSZF
            .lines()
            .filter(|l| !l.starts_with("proj3D.tcl"))
            .map(|l| format!("{l}\n"))
            .collect();
        assert_eq!(text, without_proj);
        assert_eq!(NusScript::parse(HNCA_NONUSZF), Some(s.clone()));
        assert_eq!(NusScript::parse(&text), Some(s));
    }

    #[test]
    fn every_method_round_trips() {
        for m in NusMethod::ALL {
            for ext in [true, false] {
                let s = hnca(m, ext);
                let text = s.emit().unwrap();
                assert_eq!(NusScript::parse(&text).as_ref(), Some(&s), "{text}");
            }
            assert_eq!(NusMethod::from_recon_index(m.recon_index()), Some(m));
            assert_eq!(NusMethod::from_extrap_index(m.extrap_index()), Some(m));
            assert_eq!(NusMethod::from_label(m.label()), Some(m));
        }
        // The §0.1 table's words.
        let words = |m| hnca(m, true).words().unwrap().join(" ");
        assert_eq!(
            words(NusMethod::Rist),
            "ist3D.com -in fid/test%03d.fid -mask mask/test%03d.fid -out rist/test%03d.ft3 \
             -retain -xEXTX1 3% -xEXTXN 47% -nusZF"
        );
        assert_eq!(
            words(NusMethod::Nesta),
            "nesta3D.com -in fid/test%03d.fid -mask mask/test%03d.fid -sample nuslist \
             -out nesta/test%03d.ft3 -xEXTX1 3% -xEXTXN 47% -nusZF"
        );
        assert_eq!(
            words(NusMethod::HmsIst),
            "hmsIST3D.com -in fid/test%03d.fid -sample nuslist -out hms_ist/test%03d.ft3 \
             -xEXTX1 3% -xEXTXN 47% -nusZF"
        );
    }

    #[test]
    fn refuses_what_it_cannot_write() {
        let mut s = hnca(NusMethod::MaxEnt, true);
        s.ndim = 2;
        assert!(s.emit().is_err());
        let mut s = hnca(NusMethod::Smile, true);
        s.mask = Some("mask/test%03d.fid".into());
        assert!(s.emit().is_err());
        let mut s = hnca(NusMethod::Ist, true);
        s.axis_args.push("-out".into());
        assert!(s.emit().is_err());
        assert_eq!(
            NusScript::parse("#!/bin/csh\nist3D.com -in a -mask b -out c\n"),
            None
        );
        assert_eq!(NusScript::parse("#!/bin/csh\nbasicFT3.com -nusZF\n"), None);
    }

    #[test]
    fn reads_ist_progress_lines() {
        assert_eq!(
            ist_progress("   10. Threshold:  74.079%"),
            Some((10, 74.079))
        );
        assert_eq!(
            ist_progress("    1. Threshold: 100.000%\r"),
            Some((1, 100.0))
        );
        assert_eq!(ist_progress("istMaxRes Auto Estimate: 1.0545"), None);
        assert_eq!(ist_progress("x. Threshold: 1%"), None);
    }

    #[test]
    fn pretty_prints_like_nmrpipe() {
        // basicFT2.com's header comment of the extrap1 probe (P1-23).
        let words: Vec<String> =
            "basicFT2.com -in test.fid -out ist.ft2 -xEXTX1 3% -xEXTXN 47% -nusZF -ist"
                .split(' ')
                .map(String::from)
                .collect();
        assert_eq!(
            pretty_print("# ", &words),
            "# basicFT2.com -in test.fid -out ist.ft2 -xEXTX1 3% \\\n#              -xEXTXN 47% -nusZF -ist \n"
        );
    }
}
