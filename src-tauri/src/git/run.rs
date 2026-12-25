//! [`kodare_core::git`], and Git off the async runtime.

use crate::proc;

pub use kodare_core::git::*;

/// A failure is the source's message.
pub(super) async fn git_blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, GitError> + Send + 'static,
) -> crate::error::AppResult<T> {
    proc::blocking(work)
        .await?
        .map_err(|e| crate::error::AppError::Unavailable(e.0))
}
