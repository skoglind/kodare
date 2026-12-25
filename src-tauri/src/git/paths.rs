//! The guards on paths before Git is given them.

use std::path::{Path, PathBuf};

use super::GitError;
use crate::os_bytes;

/// Relative to the repository's top level: plain components only, no NUL. Git reads it from a
/// commit's trees, so no file is opened.
pub(super) fn repo_path(path: &Path) -> Result<(), GitError> {
    use std::path::Component;
    let plain = !path.as_os_str().is_empty()
        && !os_bytes::bytes(path.as_os_str()).contains(&0)
        && path.components().all(|c| matches!(c, Component::Normal(_)));
    if plain {
        Ok(())
    } else {
        Err(GitError("not a path in the repository".into()))
    }
}

/// As [`guarded_file`], but a folder may be given too (`rel` empty: the project folder). The flag:
/// a regular file.
pub(super) fn guarded_entry(root: &Path, rel: &Path) -> Result<(PathBuf, bool), GitError> {
    use std::path::Component;
    if rel.as_os_str().is_empty() {
        return Ok((PathBuf::new(), false));
    }
    let outside = || GitError("not a file or folder in the project".into());
    if !rel.components().all(|c| matches!(c, Component::Normal(_))) {
        return Err(outside());
    }
    match crate::fs::guard::resolve_in_root(root, rel) {
        Ok(canonical) => {
            let meta = std::fs::metadata(&canonical).map_err(|_| outside())?;
            if !meta.is_file() && !meta.is_dir() {
                return Err(outside());
            }
            let inside = canonical.strip_prefix(root).map_err(|_| outside())?;
            Ok((inside.to_path_buf(), meta.is_file()))
        }
        Err(crate::error::AppError::NotFound(_)) => Ok((rel.to_path_buf(), false)),
        Err(e) => Err(GitError(e.to_string())),
    }
}

/// An existing path must be a regular file inside the root (no link out, no FIFO for Git to block
/// on), and Git gets its canonical relative path. A missing one must not lead out either; it is
/// returned as given and Git then reads only its index.
pub(super) fn guarded_file(root: &Path, rel: &Path) -> Result<std::path::PathBuf, GitError> {
    use std::path::Component;
    if rel.as_os_str().is_empty() || !rel.components().all(|c| matches!(c, Component::Normal(_))) {
        return Err(GitError("not a file in the project".into()));
    }
    match crate::fs::guard::resolve_in_root(root, rel) {
        Ok(canonical) => {
            let regular = std::fs::metadata(&canonical).is_ok_and(|m| m.is_file());
            match canonical.strip_prefix(root) {
                Ok(inside) if regular => Ok(inside.to_path_buf()),
                _ => Err(GitError("not a file in the project".into())),
            }
        }
        Err(crate::error::AppError::NotFound(_)) => Ok(rel.to_path_buf()),
        Err(e) => Err(GitError(e.to_string())),
    }
}
