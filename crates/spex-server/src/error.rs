//! JSON errors and their HTTP status codes.

use axum::Json;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::Serialize;
use spex_core::CoreError;
use spex_service::ServiceError;
use utoipa::ToSchema;

use crate::sandbox::SandboxError;

/// JSON error body.
#[derive(Debug, Serialize, ToSchema)]
pub struct ErrorResponse {
    pub error: String,
}

/// An error with an HTTP status, rendered as [`ErrorResponse`].
#[derive(Debug)]
pub struct ApiError {
    pub status: StatusCode,
    pub message: String,
}

impl ApiError {
    pub fn new(status: StatusCode, message: impl Into<String>) -> Self {
        Self {
            status,
            message: message.into(),
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (
            self.status,
            Json(ErrorResponse {
                error: self.message,
            }),
        )
            .into_response()
    }
}

impl From<CoreError> for ApiError {
    fn from(e: CoreError) -> Self {
        let status = match e {
            CoreError::Io(_) => StatusCode::INTERNAL_SERVER_ERROR,
            _ => StatusCode::UNPROCESSABLE_ENTITY,
        };
        Self::new(status, e.to_string())
    }
}

impl From<ServiceError> for ApiError {
    fn from(e: ServiceError) -> Self {
        use spex_runner::RunnerError;
        let status = match &e {
            ServiceError::UnknownSpectrum(_)
            | ServiceError::UnknownJob(_)
            | ServiceError::NotFound(_) => StatusCode::NOT_FOUND,
            ServiceError::BadRequest(_) => StatusCode::BAD_REQUEST,
            ServiceError::NmrPipeNotConfigured(_) | ServiceError::JobsUnsupported(_) => {
                StatusCode::SERVICE_UNAVAILABLE
            }
            ServiceError::Core(core) => return ApiError::from_core(core, e.to_string()),
            ServiceError::Runner(RunnerError::ForbiddenTool(_) | RunnerError::Script(_)) => {
                StatusCode::UNPROCESSABLE_ENTITY
            }
            ServiceError::Conversion(spex_conv::ConvError::MissingFile(_)) => StatusCode::NOT_FOUND,
            ServiceError::Conversion(_) => StatusCode::UNPROCESSABLE_ENTITY,
            ServiceError::Runner(_) | ServiceError::Io(_) => StatusCode::INTERNAL_SERVER_ERROR,
        };
        Self::new(status, e.to_string())
    }
}

impl ApiError {
    fn from_core(e: &CoreError, message: String) -> Self {
        let status = match e {
            CoreError::Io(io) if io.kind() == std::io::ErrorKind::NotFound => StatusCode::NOT_FOUND,
            CoreError::Io(_) => StatusCode::INTERNAL_SERVER_ERROR,
            CoreError::OutOfBounds(_) => StatusCode::BAD_REQUEST,
            _ => StatusCode::UNPROCESSABLE_ENTITY,
        };
        Self::new(status, message)
    }
}

impl From<SandboxError> for ApiError {
    fn from(e: SandboxError) -> Self {
        match e {
            SandboxError::NotFound(p) => {
                Self::new(StatusCode::NOT_FOUND, format!("no such file: {p}"))
            }
            SandboxError::Forbidden(p) => Self::new(
                StatusCode::FORBIDDEN,
                format!("{p} is outside the server's workspace roots"),
            ),
        }
    }
}

/// A blocking-task join failure.
pub fn join_error(e: tokio::task::JoinError) -> ApiError {
    ApiError::new(
        StatusCode::INTERNAL_SERVER_ERROR,
        format!("worker failed: {e}"),
    )
}

/// Runs blocking service work off the async executor.
pub async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, ServiceError> + Send + 'static,
) -> Result<T, ApiError> {
    Ok(tokio::task::spawn_blocking(f).await.map_err(join_error)??)
}
