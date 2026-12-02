//! The user's runtime folder (TASK-000063, T-INV-84b, PLAT-01): `$XDG_RUNTIME_DIR`, the per-user tmpfs the system
//! creates 0700 at login and empties at logout and reboot. Kodare keeps its short-lived private files there: the usage
//! snapshot and the per-terminal hook files (`<runtime>/kodare`, `statusline`, `claude_hooks`), the terminals' `bin`
//! folder (`pty::commands`) and the backups before a save (`fs::backup`).
//!
//! One reading for every caller (D-entry of TASK-000063): the variable when it is set to an absolute path, else none —
//! an unset, empty or relative value is never resolved against the current folder. There is no common fallback: what
//! a caller does without the folder stays its own, because the callers need different things. The snapshot, the hook
//! files and the `bin` folder are simply not made (those features are off), while the backups, which a save cannot do
//! without, use their own private `/tmp/kodare-backups-<uid>` (created 0700 and checked to be the user's own, never a
//! link, by `fs::backup`). Each caller also keeps its own check that the folders it creates inside are private.
//!
//! Not this: WebKit's runtime folder (`web_sandbox`), which is GLib's `g_get_user_runtime_dir` (falling back to the
//! cache folder) because that is the folder WebKit itself builds its socket paths in.
//!
//! std only: `kodare-statusline` includes this file by path.

use std::ffi::OsString;
use std::path::PathBuf;

/// `$XDG_RUNTIME_DIR` when it is an absolute path; None when unset, empty or relative.
pub fn runtime_dir() -> Option<PathBuf> {
    runtime_dir_from(std::env::var_os("XDG_RUNTIME_DIR"))
}

/// [`runtime_dir`] for a value of the variable.
pub fn runtime_dir_from(value: Option<OsString>) -> Option<PathBuf> {
    value.map(PathBuf::from).filter(|p| p.is_absolute())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_absolute_value_is_the_runtime_folder() {
        assert_eq!(
            runtime_dir_from(Some("/run/user/1000".into())),
            Some(PathBuf::from("/run/user/1000"))
        );
        assert_eq!(runtime_dir_from(None), None);
        assert_eq!(runtime_dir_from(Some("".into())), None);
        assert_eq!(runtime_dir_from(Some("run/user/1000".into())), None);
    }
}
