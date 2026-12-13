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
    #[error("invalid {format} data: {reason}")]
    Format {
        format: &'static str,
        reason: String,
    },
}

impl ConvError {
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
