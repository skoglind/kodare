//! The user's runtime folder on Windows (TASK-000132; the Linux reading is `platform/runtime.rs`). Windows has no
//! `$XDG_RUNTIME_DIR`: without one, Kodare's usage snapshot, the per-terminal hook files and the terminals' `bin` folder
//! would silently be off. Its equivalent is a folder of Kodare's own in the user's local application data,
//! `%LOCALAPPDATA%\Kodare\runtime`: the user profile's access list gives only the user, the system and the
//! administrators access to it (as `/run/user/<uid>` is the user's and root's), and it stays on this computer (never in
//! a roaming profile). It is created when missing. Unlike a tmpfs it is not emptied at logout; the callers already
//! remove what they make there when they are done, and the backups are pruned by `fs::backup`.
//!
//! The variable still wins when it is set to an absolute path (a user who sets it on purpose); never a relative value.
//! The callers keep their own checks that what they create inside is private.
//!
//! std only: `kodare-statusline` includes this file by path on Windows.

use std::ffi::OsString;
use std::path::PathBuf;

/// `$XDG_RUNTIME_DIR` when absolute, else `%LOCALAPPDATA%\Kodare\runtime` (created; see the module).
pub fn runtime_dir() -> Option<PathBuf> {
    runtime_dir_from(std::env::var_os("XDG_RUNTIME_DIR")).or_else(|| {
        let dir = local_runtime_dir(std::env::var_os("LOCALAPPDATA"))?;
        std::fs::create_dir_all(&dir).ok()?;
        Some(dir)
    })
}

/// An absolute value of a variable; None when unset, empty or relative.
pub fn runtime_dir_from(value: Option<OsString>) -> Option<PathBuf> {
    value.map(PathBuf::from).filter(|p| p.is_absolute())
}

/// `<LOCALAPPDATA>\Kodare\runtime` for a value of `%LOCALAPPDATA%` (an absolute one only).
pub fn local_runtime_dir(local_app_data: Option<OsString>) -> Option<PathBuf> {
    runtime_dir_from(local_app_data).map(|d| d.join("Kodare").join("runtime"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_absolute_value_counts_and_the_folder_exists() {
        assert_eq!(
            runtime_dir_from(Some(r"C:\run".into())),
            Some(PathBuf::from(r"C:\run"))
        );
        assert_eq!(runtime_dir_from(None), None);
        assert_eq!(runtime_dir_from(Some("".into())), None);
        assert_eq!(runtime_dir_from(Some("rel".into())), None);
        assert_eq!(
            local_runtime_dir(Some(r"C:\Users\a\AppData\Local".into())),
            Some(PathBuf::from(r"C:\Users\a\AppData\Local\Kodare\runtime"))
        );
        assert_eq!(local_runtime_dir(Some("AppData".into())), None);
        if std::env::var_os("XDG_RUNTIME_DIR").is_none() {
            assert!(runtime_dir().is_some_and(|d| d.is_dir()));
        }
    }
}
