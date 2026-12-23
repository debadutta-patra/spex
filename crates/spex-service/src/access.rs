//! What the users of a backend may do (`SPEX_ACCESS`).

use std::str::FromStr;

use serde::{Deserialize, Serialize};

/// Each level includes the ones before it.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[cfg_attr(feature = "openapi", derive(utoipa::ToSchema))]
#[cfg_attr(feature = "specta", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum Access {
    /// Read files. Nothing is written.
    View,
    /// Also write tables, scripts, calibrations and extracted or projected
    /// data.
    Edit,
    /// Also run NMRPipe jobs. A script can do whatever the account of the
    /// backend can, in every folder.
    #[default]
    Full,
}

impl FromStr for Access {
    type Err = String;

    fn from_str(s: &str) -> Result<Self, String> {
        match s {
            "view" => Ok(Access::View),
            "edit" => Ok(Access::Edit),
            "full" => Ok(Access::Full),
            _ => Err(format!("{s:?} is not view, edit or full")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn levels_are_ordered_and_named() {
        assert!(Access::View < Access::Edit && Access::Edit < Access::Full);
        for a in [Access::View, Access::Edit, Access::Full] {
            let name = serde_json::to_value(a).unwrap();
            assert_eq!(name.as_str().unwrap().parse(), Ok(a));
        }
        for bad in ["", "View", "full ", "none"] {
            assert!(bad.parse::<Access>().is_err(), "{bad:?}");
        }
    }
}
