use std::path::PathBuf;

#[derive(Debug, thiserror::Error)]
pub enum ConvError {
    #[error("I/O error on {path}: {source}")]
    Io {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },
    #[error("missing file {0}")]
    MissingFile(PathBuf),
    #[error("missing parameter {param} in {file}")]
    MissingParam { file: String, param: String },
    #[error("bad value for {param} in {file}: {value:?}")]
    BadValue {
        file: String,
        param: String,
        value: String,
    },
    /// A value of a conversion spec that has no place in a shell script.
    #[error("{field} {value:?} cannot be used in fid.com: {reason}")]
    Refused {
        field: String,
        value: String,
        reason: &'static str,
    },
    #[error("invalid {format} data: {reason}")]
    Format {
        format: &'static str,
        reason: String,
    },
}

impl ConvError {
    /// [`ConvError::Refused`], with a long value cut: it may come from a
    /// file made to do harm.
    pub(crate) fn refused(field: impl Into<String>, value: &str, reason: &'static str) -> Self {
        const SHOWN: usize = 80;
        let mut shown: String = value.chars().take(SHOWN).collect();
        if shown.len() < value.len() {
            shown.push('…');
        }
        ConvError::Refused {
            field: field.into(),
            value: shown,
            reason,
        }
    }

    pub(crate) fn io(path: impl Into<PathBuf>, source: std::io::Error) -> Self {
        if source.kind() == std::io::ErrorKind::NotFound {
            return ConvError::MissingFile(path.into());
        }
        ConvError::Io {
            path: path.into(),
            source,
        }
    }
}
