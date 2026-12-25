//! The user's runtime folder, for Kodare's short-lived private files. There is no common fallback:
//! without it the callers' features are off, but for the backups, which have their own. Not
//! WebKit's runtime folder (`web_sandbox`), which is GLib's.

use std::path::PathBuf;

use crate::xdg::absolute_var;

/// `$XDG_RUNTIME_DIR` when absolute: another value is never resolved against the current folder.
pub fn runtime_dir() -> Option<PathBuf> {
    absolute_var("XDG_RUNTIME_DIR")
}
