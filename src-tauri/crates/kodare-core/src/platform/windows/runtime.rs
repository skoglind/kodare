//! The user's runtime folder. Windows has no `$XDG_RUNTIME_DIR`; `%LOCALAPPDATA%\app.kodare.Kodare\runtime`
//! is the user's by the profile's access list and stays on this computer. The installer fills `%LOCALAPPDATA%\Kodare`. It is not emptied at logout:
//! the callers remove what they make, and old backups are removed at start. `kodare-statusline`
//! includes this file by path: std and `kodare_core` only.

use std::ffi::OsString;
use std::path::PathBuf;

use crate::xdg::{absolute, absolute_var};

/// `$XDG_RUNTIME_DIR` when absolute (set on purpose), else the folder above, created.
pub fn runtime_dir() -> Option<PathBuf> {
    absolute_var("XDG_RUNTIME_DIR").or_else(|| {
        let dir = local_runtime_dir(std::env::var_os("LOCALAPPDATA"))?;
        std::fs::create_dir_all(&dir).ok()?;
        Some(dir)
    })
}

/// None for a value that is not absolute.
pub fn local_runtime_dir(local_app_data: Option<OsString>) -> Option<PathBuf> {
    absolute(local_app_data).map(|d| d.join("app.kodare.Kodare").join("runtime"))
}
