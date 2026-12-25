//! `.kodare/.gitignore` and the shareable `.kodare/config.json`, the one file there that Git sees
//! by default. An existing `.gitignore` is changed only on the user's click, as the preview showed
//! it; the user's own `.gitignore` files elsewhere are never touched.

use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use serde::Serialize;

use super::registry::KODARE_DIR;
use crate::error::{AppError, AppResult};
use crate::files::{self, Links};

/// Everything ignored except the shareable `config.json`.
pub const NEW_PROJECT_GITIGNORE: &str = "*\n!config.json\n";
pub const EXCEPTION: &str = "!config.json";
/// A larger file is not Kodare's: no change is offered.
const MAX_BYTES: u64 = 64 * 1024;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum GitignoreStatus {
    /// Nothing to offer.
    Shared,
    /// It is ignored: the change offered, as a preview. `current` is null when there is no file.
    Offer {
        current: Option<String>,
        proposed: String,
    },
    /// A link, not a file, unreadable or too large.
    Unavailable { reason: String },
}

pub(super) fn gitignore_path(root: &Path) -> PathBuf {
    root.join(KODARE_DIR).join(".gitignore")
}

/// The last line that matches decides, as in Git. Only the forms Kodare and people write are
/// recognised (`*`, `/*`, `*.json`, `config.json`, `/config.json`, each with or without `!`).
pub fn ignores_config(text: &str) -> bool {
    let mut ignored = false;
    for line in text.lines() {
        let line = line.trim_end();
        let (negated, pattern) = match line.strip_prefix('!') {
            Some(rest) => (true, rest),
            None => (false, line),
        };
        if matches!(
            pattern,
            "*" | "/*" | "*.json" | "/*.json" | "config.json" | "/config.json"
        ) {
            ignored = !negated;
        }
    }
    ignored
}

pub fn with_exception(current: Option<&str>) -> String {
    match current {
        None => NEW_PROJECT_GITIGNORE.to_owned(),
        Some(text) => {
            let mut out = text.to_owned();
            if !out.is_empty() && !out.ends_with('\n') {
                out.push('\n');
            }
            out.push_str(EXCEPTION);
            out.push('\n');
            out
        }
    }
}

/// `Ok(None)`: there is none; `Err`: why Kodare cannot change it.
pub(super) fn read(root: &Path) -> Result<Option<String>, String> {
    let dir = root.join(KODARE_DIR);
    if fs::symlink_metadata(&dir).is_ok_and(|m| m.file_type().is_symlink()) {
        return Err(format!("{} is a symbolic link", dir.display()));
    }
    let path = gitignore_path(root);
    let shown = path.display();
    match files::read(&path, Links::Refuse, MAX_BYTES) {
        Ok(bytes) => String::from_utf8(bytes)
            .map(Some)
            .map_err(|_| format!("{shown} is not UTF-8 text")),
        Err(e) => match e.kind() {
            ErrorKind::NotFound => Ok(None),
            ErrorKind::FileTooLarge => Err(format!("{shown} is larger than 64 KiB")),
            // Windows does not open a folder at all.
            kind if kind == ErrorKind::InvalidData || path.is_dir() => {
                Err(format!("{shown} is not a plain file (a link or a folder)"))
            }
            _ => Err(format!("{shown} cannot be read: {e}")),
        },
    }
}

/// Writes nothing.
pub fn status(root: &Path) -> GitignoreStatus {
    match read(root) {
        Err(reason) => GitignoreStatus::Unavailable { reason },
        Ok(current) => {
            // Without a `.gitignore` Kodare writes `*` at the next save, so the offer is the
            // new-project file.
            if current.as_deref().is_some_and(|t| !ignores_config(t)) {
                return GitignoreStatus::Shared;
            }
            let proposed = with_exception(current.as_deref());
            GitignoreStatus::Offer { current, proposed }
        }
    }
}

/// `expected` is the text the preview showed (null: no file); a file that changed since is refused
/// with `Changed`. Never through a link.
pub fn share(root: &Path, expected: Option<&str>) -> AppResult<()> {
    let current = read(root).map_err(AppError::Invalid)?;
    if current.as_deref() != expected {
        return Err(AppError::Changed(format!(
            "{} changed since it was shown; nothing was written. Look at the new preview",
            gitignore_path(root).display()
        )));
    }
    if current.as_deref().is_some_and(|t| !ignores_config(t)) {
        return Ok(());
    }
    let dir = root.join(KODARE_DIR);
    if !dir.is_dir() {
        fs::create_dir(&dir).map_err(|e| AppError::io_at(&dir, e))?;
    }
    crate::persist::atomic_write(
        &gitignore_path(root),
        with_exception(current.as_deref()).as_bytes(),
    )
}
