use thiserror::Error;

#[derive(Debug, Error)]
pub enum CoreError {
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("invalid NMRPipe header: {0}")]
    InvalidHeader(String),
    #[error("out-of-bounds index or dimension: {0}")]
    OutOfBounds(String),
    #[error("unsupported format or mode: {0}")]
    Unsupported(String),
    #[error("invalid GDB table: {0}")]
    InvalidTable(String),
}
