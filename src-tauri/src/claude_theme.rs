//! Claude Code's own theme follows Kodare's (T-THEME-d, TH-04; DEC-000017 `claude_theme`: Kodare changes Claude Code's
//! setting; `claude.followTheme`, global, on by default).
//!
//! Claude Code keeps its theme (`/theme`) as the `theme` key of its user settings (`~/.claude/settings.json`, or
//! `$CLAUDE_CONFIG_DIR/settings.json`, as [`crate::statusline_install::settings_location`] finds it); older versions
//! kept it in the global config `~/.claude.json` (`$CLAUDE_CONFIG_DIR/.claude.json`), which it still reads when the
//! settings have none (verified in Claude Code 2.1.332: the settings' `theme`, else the global config's, default
//! `dark`). The values: `auto` (match the terminal), `dark`, `light`, `dark-daltonized`, `light-daltonized`,
//! `dark-ansi`, `light-ansi`, or a custom theme.
//!
//! When Kodare's effective theme changes (never at start), and only while Claude Code's theme is plain `dark` or
//! `light` (or unset, which is `dark`), Kodare writes `theme` = `dark` / `light` into the settings file. Any other value
//! is the user's own choice and is left alone; the global config is only read, never written (Claude Code rewrites it
//! all the time). The write is the statusline's (§4G): only the `theme` member's text changes (refused, not
//! re-serialised, when that cannot be done in place), a whole-file backup first (`<config>/backups/claude-theme/`),
//! explicit modes, and the file read again before the rename (a change by Claude Code meanwhile: tried again).

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde_json::Value;

use crate::appearance::{Appearance, Theme};
use crate::error::{AppError, AppResult};
use crate::json_edit;
use crate::statusline_install;

/// The key in Claude Code's settings.
pub const KEY: &str = "theme";
/// Claude Code's theme when neither file sets one.
pub const CLAUDE_DEFAULT: &str = "dark";
/// How often a write is tried when Claude Code wrote the file in between.
const ATTEMPTS: usize = 3;

/// Where Claude Code's theme is.
#[derive(Debug, Clone, PartialEq)]
pub struct Locations {
    /// The user settings (written); None without a usable `CLAUDE_CONFIG_DIR` or HOME.
    pub settings: Option<PathBuf>,
    /// The global config (only read: the theme of older versions).
    pub legacy: Option<PathBuf>,
}

/// The locations for `CLAUDE_CONFIG_DIR` = `config_dir` and `HOME` = `home` (an absolute `CLAUDE_CONFIG_DIR` wins, as
/// for the statusline, S-D1).
pub fn locations_from(
    config_dir: Option<std::ffi::OsString>,
    home: Option<std::ffi::OsString>,
) -> Locations {
    let settings =
        statusline_install::settings_location_from(config_dir.clone(), home.clone()).path;
    let legacy = match config_dir.filter(|d| !d.is_empty()).map(PathBuf::from) {
        Some(dir) if dir.is_absolute() => Some(dir.join(".claude.json")),
        _ => home
            .map(PathBuf::from)
            .filter(|h| h.is_absolute())
            .map(|h| h.join(".claude.json")),
    };
    Locations { settings, legacy }
}

/// The locations for this process's environment (Claude Code started in Kodare inherits it).
pub fn locations() -> Locations {
    locations_from(
        std::env::var_os("CLAUDE_CONFIG_DIR"),
        crate::xdg::home().map(std::path::PathBuf::into_os_string),
    )
}

/// Where the backups of Claude Code's settings made for a theme change go.
pub fn backup_dir(config_dir: &Path) -> PathBuf {
    config_dir.join("backups").join("claude-theme")
}

/// What [`follow`] did.
#[derive(Debug, Clone, PartialEq)]
pub enum Outcome {
    /// `theme` was set (from: the value before, None when it was unset).
    Changed { from: Option<String>, to: Theme },
    /// Claude Code's theme already matches.
    Unchanged,
    /// The user's own choice (`auto`, a daltonized, ANSI or custom theme, not a string), left alone.
    Kept(String),
    /// The settings could not be changed in place (an unusual layout); left alone.
    NotInPlace,
}

/// The `theme` of the global config (None: no file, unreadable, or no string `theme`).
fn legacy_theme(legacy: Option<&Path>) -> Option<Value> {
    let bytes = std::fs::read(legacy?).ok()?;
    serde_json::from_slice::<Value>(&bytes)
        .ok()?
        .get(KEY)
        .cloned()
}

/// Sets Claude Code's theme in `settings` to `theme` when it is plain `dark` / `light` (or unset there and in
/// `legacy`); the whole file is copied to `backups` first.
pub fn follow(
    theme: Theme,
    settings: &Path,
    legacy: Option<&Path>,
    backups: &Path,
) -> AppResult<Outcome> {
    let mut attempt = 0;
    loop {
        attempt += 1;
        match follow_once(theme, settings, legacy, backups) {
            Err(AppError::Changed(_)) if attempt < ATTEMPTS => continue,
            other => return other,
        }
    }
}

fn follow_once(
    theme: Theme,
    settings: &Path,
    legacy: Option<&Path>,
    backups: &Path,
) -> AppResult<Outcome> {
    let r = statusline_install::read(settings)?;
    let own = r.root.get(KEY).cloned();
    let current = own.clone().or_else(|| legacy_theme(legacy));
    let current = match current {
        None => CLAUDE_DEFAULT.to_owned(),
        Some(Value::String(s)) => s,
        Some(other) => return Ok(Outcome::Kept(other.to_string())),
    };
    if current != "dark" && current != "light" {
        return Ok(Outcome::Kept(current));
    }
    if current == theme.name() {
        return Ok(Outcome::Unchanged);
    }
    let value = Value::String(theme.name().to_owned());
    let mut expected = r.root.clone();
    expected
        .as_object_mut()
        .expect("read: an object")
        .insert(KEY.into(), value.clone());
    let edited =
        json_edit::set_member(r.text.as_deref().unwrap_or("{}\n"), KEY, &value.to_string())
            .filter(|t| serde_json::from_str::<Value>(t).ok().as_ref() == Some(&expected));
    let Some(text) = edited else {
        return Ok(Outcome::NotInPlace);
    };
    statusline_install::write_settings(&r, text.as_bytes(), backups)?;
    Ok(Outcome::Changed {
        from: own.and_then(|v| v.as_str().map(str::to_owned)),
        to: theme,
    })
}

/// One change at a time; each applies the theme of that moment, so quick switches end with the last one.
static FOLLOWING: Mutex<()> = Mutex::new(());

/// Kodare's effective theme changed: Claude Code's follows on a thread of its own when `claude.followTheme` is on.
/// Nothing is written without a config folder (no backup is possible) or a usable HOME.
pub fn theme_changed(appearance: Appearance) {
    let spawned = std::thread::Builder::new()
        .name("kodare-claude-theme".into())
        .spawn(move || {
            let _one = FOLLOWING.lock().unwrap_or_else(|e| e.into_inner());
            let Some(config) = crate::paths::config_dir() else {
                return;
            };
            let mut notices = Vec::new();
            let global = kodare_core::settings::load_global(
                &kodare_core::settings::global_settings_path(&config),
                &mut notices,
            );
            if !global.claude.follow_theme {
                return;
            }
            let at = locations();
            let Some(settings) = at.settings else {
                return;
            };
            let theme = appearance.effective();
            match follow(theme, &settings, at.legacy.as_deref(), &backup_dir(&config)) {
                Ok(Outcome::NotInPlace) => crate::diag_warn!(
                    "claude-theme",
                    "kodare: Claude Code's theme not changed: {} could not be edited in place",
                    settings.display()
                ),
                Ok(_) => {}
                Err(e) => crate::diag_warn!(
                    "claude-theme",
                    "kodare: Claude Code's theme not changed: {e}"
                ),
            }
        });
    if let Err(e) = spawned {
        crate::diag_warn!(
            "claude-theme",
            "kodare: could not change Claude Code's theme: {e}"
        );
    }
}
