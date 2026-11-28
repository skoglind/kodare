//! The XDG config location, with no other dependency: shared by the app (`paths`) and the `kodare-statusline` binary,
//! which includes this file directly so it does not link the app (D-090).

use std::path::PathBuf;

/// `$XDG_CONFIG_HOME/kodare`, falling back to `$HOME/.config/kodare` (XDG Base Directory spec:
/// an unset or relative `XDG_CONFIG_HOME` is ignored).
pub fn config_dir() -> Option<PathBuf> {
    config_dir_from(
        std::env::var_os("XDG_CONFIG_HOME").map(PathBuf::from),
        std::env::var_os("HOME").map(PathBuf::from),
    )
}

pub fn config_dir_from(xdg: Option<PathBuf>, home: Option<PathBuf>) -> Option<PathBuf> {
    let base = match xdg.filter(|p| p.is_absolute()) {
        Some(p) => p,
        None => home.filter(|p| p.is_absolute())?.join(".config"),
    };
    Some(base.join("kodare"))
}
