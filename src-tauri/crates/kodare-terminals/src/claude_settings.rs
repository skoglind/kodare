//! Claude Code's own settings, which are the user's: where they are, and the model they name.

use std::path::{Path, PathBuf};

use kodare_core::persist::{read_json_file, Source};
use kodare_core::xdg;
use serde_json::Value;

/// Where Claude Code's settings are.
#[derive(Debug, Clone, PartialEq)]
pub struct SettingsLocation {
    /// None without a HOME and a usable `CLAUDE_CONFIG_DIR`.
    pub path: Option<PathBuf>,
    /// `.claude.json`, which Kodare only reads.
    pub global: Option<PathBuf>,
    /// Set when `CLAUDE_CONFIG_DIR` was ignored.
    pub note: Option<String>,
}

/// `config_dir`: `CLAUDE_CONFIG_DIR`, used only when absolute; a relative one would depend on the
/// folder each program starts in, and is ignored with a note.
pub fn settings_location_from(
    config_dir: Option<std::ffi::OsString>,
    home: Option<PathBuf>,
) -> SettingsLocation {
    let named = xdg::absolute(config_dir.clone());
    let ignored = config_dir.filter(|d| named.is_none() && !d.is_empty());
    let folder = named
        .clone()
        .or_else(|| Some(home.as_ref()?.join(".claude")));
    SettingsLocation {
        path: folder.map(|d| d.join("settings.json")),
        global: named.or(home).map(|d| d.join(".claude.json")),
        note: ignored.map(|dir| {
            format!(
                "CLAUDE_CONFIG_DIR ({}) is not an absolute path; Kodare ignores it and uses ~/.claude, but Claude \
                 Code may read its settings from another place",
                Path::new(&dir).display()
            )
        }),
    }
}

/// For this process's environment, which Claude Code started in Kodare inherits.
pub fn settings_location() -> SettingsLocation {
    settings_location_from(std::env::var_os("CLAUDE_CONFIG_DIR"), xdg::home())
}

/// None without a usable `CLAUDE_CONFIG_DIR` or HOME.
pub fn claude_settings_path() -> Option<PathBuf> {
    settings_location().path
}

/// The model Claude Code starts new sessions with, when the user's settings name one.
pub fn saved_model() -> Option<String> {
    let bytes = read_json_file(&claude_settings_path()?, Source::Config).ok()?;
    let settings: Value = serde_json::from_slice(&bytes).ok()?;
    settings.get("model")?.as_str().map(str::to_owned)
}
