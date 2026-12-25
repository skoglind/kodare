//! [`kodare_core::process`], and work off the async runtime.

pub use kodare_core::process::*;

/// Only a panic in `work` is an error here.
pub async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> T + Send + 'static,
) -> crate::error::AppResult<T> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| crate::error::AppError::Io(e.to_string()))
}

/// The panic and the work's own error come out as one error.
pub async fn blocking_result<T: Send + 'static>(
    work: impl FnOnce() -> crate::error::AppResult<T> + Send + 'static,
) -> crate::error::AppResult<T> {
    blocking(work).await?
}
