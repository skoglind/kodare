//! The trash errors' words, once for every platform: the entry first and once ("<path>: <reason>;
//! nothing was deleted…"), so a notice that names the entry itself can drop it.

use std::path::Path;

use crate::error::AppError;
use crate::fs::guard::shown;

/// Kodare deletes nothing for good, so the reader is told what can.
const KEPT: &str = "nothing was deleted. Your file manager can delete it for good";

/// The file system's, volume's or drive's own trash cannot be used.
#[cfg_attr(not(any(target_os = "linux", windows)), allow(dead_code))]
pub(crate) fn no_trash(rel: &Path, e: std::io::Error) -> AppError {
    AppError::Io(format!(
        "{}: no usable trash on its file system ({e}); {KEPT}",
        shown(rel)
    ))
}

/// Names the trash folder, not the record, whose name repeats the entry's.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub(crate) fn unwritable_trash(rel: &Path, trash_dir: &Path, e: std::io::Error) -> AppError {
    AppError::Io(format!(
        "{}: the trash {} cannot be written ({e}); {KEPT}",
        shown(rel),
        trash_dir.display()
    ))
}

/// Another mount, or no permission.
pub(crate) fn not_moved(rel: &Path, e: std::io::Error) -> AppError {
    let rel = shown(rel);
    AppError::Io(match e.kind() {
        std::io::ErrorKind::CrossesDevices => {
            format!("{rel}: the trash is on another disk; {KEPT}")
        }
        _ => format!("{rel}: {e}; {KEPT}"),
    })
}

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub(crate) fn no_free_name(rel: &Path) -> AppError {
    AppError::Io(format!("{}: no free name in the trash; {KEPT}", shown(rel)))
}
