//! The home folder, the XDG base folders and the other variables that name a file or a folder, by
//! one rule ([`absolute`]); `tests/rust-layers.test.ts` keeps other modules from reading them.

use std::ffi::OsString;
use std::path::PathBuf;

/// Unset, empty and relative values do not count (the XDG rule): a relative one would be another
/// place in each folder a program is started in, a project's too.
pub fn absolute(value: Option<OsString>) -> Option<PathBuf> {
    value.map(PathBuf::from).filter(|p| p.is_absolute())
}

pub fn absolute_var(name: &str) -> Option<PathBuf> {
    absolute(std::env::var_os(name))
}

/// `%USERPROFILE%` on Windows, where `$HOME` is usually unset: Kodare's folders are the same dot
/// folders there.
pub fn home() -> Option<PathBuf> {
    let home = absolute_var("HOME");
    #[cfg(windows)]
    let home = home.or_else(|| absolute_var("USERPROFILE"));
    home
}

/// Default `~/.config/kodare`.
pub fn config_dir() -> Option<PathBuf> {
    Some(base_dir("XDG_CONFIG_HOME", &[".config"])?.join("kodare"))
}

/// Default `~/.local/state/kodare`.
pub fn state_dir() -> Option<PathBuf> {
    Some(base_dir("XDG_STATE_HOME", &[".local", "state"])?.join("kodare"))
}

/// Without the variable `name`: `below` the home folder.
pub fn base_dir(name: &str, below: &[&str]) -> Option<PathBuf> {
    base_dir_from(std::env::var_os(name), home(), below)
}

/// Joined per component, so Windows shows its own separators.
fn base_dir_from(xdg: Option<OsString>, home: Option<PathBuf>, below: &[&str]) -> Option<PathBuf> {
    absolute(xdg).or_else(|| Some(home?.join(below.iter().collect::<PathBuf>())))
}
