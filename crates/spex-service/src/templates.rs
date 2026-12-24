//! What the script editor shows beside a script: the menus and help texts
//! of nmrDraw's Macro Edit, and its Macro Header
//! (`docs/specs/SCRIPT_EDITOR.md`).

use serde::{Deserialize, Serialize};
use spex_runner::proc1d::{self, Proc1dPhases};
use spex_runner::templates;

use crate::extract::values4;
use crate::processing::ProcScriptText;
use crate::{ServiceError, SpexService};

/// NMRPipe's script templates and help texts, as the installation has them.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ScriptTemplates {
    /// The menus of `$NMRTXT/proc.tab`, in its order.
    pub menus: Vec<ScriptTemplateMenu>,
    /// Every help text of the installation.
    pub help: Vec<ScriptHelp>,
    /// Why there are none, such as no NMRPipe; null when they were read.
    #[cfg_attr(feature = "openapi", schema(required = true))]
    pub unavailable: Option<String>,
}

/// One menu of templates.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ScriptTemplateMenu {
    pub label: String,
    pub entries: Vec<ScriptTemplate>,
}

/// One template.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ScriptTemplate {
    pub label: String,
    /// The lines it puts into the script.
    pub text: String,
    /// Names of its texts in `ScriptTemplates.help`.
    pub help: Vec<String>,
    /// Why spex cannot run it; null when it can.
    #[cfg_attr(feature = "openapi", schema(required = true))]
    pub unavailable: Option<String>,
}

/// One help text.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ScriptHelp {
    /// The program, or program and function: `bruk2pipe`, `nmrPipe.FT`.
    pub name: String,
    pub text: String,
}

/// Body of `POST /processing/macro-header`.
#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct MacroHeaderRequest {
    /// P0 of the X, Y, Z and A axes (missing ones are 0).
    pub p0: Vec<f64>,
    /// P1 of the X, Y, Z and A axes.
    pub p1: Vec<f64>,
    /// `INNAME`, as the script names it.
    pub input: String,
    /// `OUTNAME`, as the script names it.
    pub output: String,
}

impl SpexService {
    /// The templates of the configured NMRPipe. Blocking. To have no NMRPipe
    /// is no error: the editor works without, and shows the reason.
    pub fn script_templates(&self) -> ScriptTemplates {
        let found = self
            .jobs()
            .toolchain()
            .map_err(|e| e.to_string())
            .and_then(|t| {
                templates::read_templates(&t)
                    .map_err(|e| format!("the script templates of this NMRPipe: {e}"))
            });
        let found = match found {
            Ok(found) => found,
            Err(reason) => {
                return ScriptTemplates {
                    menus: Vec::new(),
                    help: Vec::new(),
                    unavailable: Some(reason),
                };
            }
        };
        ScriptTemplates {
            unavailable: None,
            menus: found
                .menus
                .into_iter()
                .map(|m| ScriptTemplateMenu {
                    label: m.label,
                    entries: m
                        .entries
                        .into_iter()
                        .map(|e| ScriptTemplate {
                            label: e.label,
                            text: e.text,
                            help: e.help,
                            unavailable: e.unavailable,
                        })
                        .collect(),
                })
                .collect(),
            help: found
                .help
                .into_iter()
                .map(|h| ScriptHelp {
                    name: h.name,
                    text: h.text,
                })
                .collect(),
        }
    }
}

/// nmrDraw's Macro Header: the `#!` line, the phases and the file names.
pub fn macro_header(req: &MacroHeaderRequest) -> Result<ProcScriptText, ServiceError> {
    let phases = Proc1dPhases {
        p0: values4(&req.p0, "p0")?,
        p1: values4(&req.p1, "p1")?,
    };
    proc1d::macro_header(&phases, &req.input, &req.output)
        .map(|text| ProcScriptText { text })
        .map_err(|e| ServiceError::BadRequest(e.to_string()))
}
