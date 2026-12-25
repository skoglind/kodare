//! Claude Code's theme follows Kodare's.
//! - Claude Code keeps it as `theme` in its user settings; older versions in the global
//!   `.claude.json`, which it still reads when the settings have none. That file is only read here:
//!   Claude Code rewrites it all the time.
//! - Kodare writes only over a plain `dark` or `light`, or none (which is `dark`), when its own
//!   theme changes, never at start. Any other value is the user's choice.
//! - The file is backed up first; one that does not parse is left untouched, and one Claude Code
//!   changed meanwhile is read again.

use kodare_core::files::{self, Links};
use kodare_core::sync::lock;
use std::path::Path;
use std::sync::Mutex;

use serde_json::Value;

use crate::appearance::{Appearance, Theme};
use crate::error::{AppError, AppResult};
use crate::statusline_install;

/// In Claude Code's settings.
pub const KEY: &str = "theme";
/// When neither file sets one.
pub const CLAUDE_DEFAULT: &str = "dark";
/// It also holds Claude Code's history per project: tens of MB at the very most.
const MAX_LEGACY: u64 = 64 * 1024 * 1024;
/// When Claude Code wrote the file in between.
const ATTEMPTS: usize = 3;

/// What [`follow`] did.
#[derive(Debug, Clone, PartialEq)]
pub enum Outcome {
    /// `from`: None when it was unset.
    Changed {
        from: Option<String>,
        to: Theme,
    },
    Unchanged,
    /// The user's own choice, left alone.
    Kept(String),
}

/// None: no file, unreadable, or no string there.
fn legacy_theme(legacy: Option<&Path>) -> Option<Value> {
    let bytes = files::read(legacy?, Links::Follow, MAX_LEGACY).ok()?;
    serde_json::from_slice::<Value>(&bytes)
        .ok()?
        .get(KEY)
        .cloned()
}

/// Only over a plain `dark` or `light`, or when unset there and in `legacy`. The file is backed up
/// under `config_dir` first.
pub fn follow(
    theme: Theme,
    settings: &Path,
    legacy: Option<&Path>,
    config_dir: &Path,
) -> AppResult<Outcome> {
    let mut attempt = 0;
    loop {
        attempt += 1;
        match follow_once(theme, settings, legacy, config_dir) {
            Err(AppError::Changed(_)) if attempt < ATTEMPTS => continue,
            other => return other,
        }
    }
}

fn follow_once(
    theme: Theme,
    settings: &Path,
    legacy: Option<&Path>,
    config_dir: &Path,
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
    let mut text = serde_json::to_string_pretty(&expected).unwrap_or_default();
    text.push('\n');
    statusline_install::write_settings(&r, text.as_bytes(), config_dir, "claude-theme")?;
    Ok(Outcome::Changed {
        from: own.and_then(|v| v.as_str().map(str::to_owned)),
        to: theme,
    })
}

/// One change at a time; each applies the theme of that moment, so quick switches end with the last
/// one.
static FOLLOWING: Mutex<()> = Mutex::new(());

/// On a thread of its own. Nothing is written without a config folder, as no backup is possible
/// then, or without a usable HOME.
pub fn theme_changed(appearance: Appearance) {
    let spawned = std::thread::Builder::new()
        .name("kodare-claude-theme".into())
        .spawn(move || {
            let _one = lock(&FOLLOWING);
            let Some(config) = crate::paths::config_dir() else {
                return;
            };
            let at = statusline_install::settings_location();
            let Some(settings) = at.path else {
                return;
            };
            let theme = appearance.effective();
            match follow(theme, &settings, at.global.as_deref(), &config) {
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
