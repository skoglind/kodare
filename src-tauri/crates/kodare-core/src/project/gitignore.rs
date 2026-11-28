//! `.kodare/.gitignore` and the shareable `.kodare/config.json` (Q2, D-132, D-147; REQ-PER-03, AC-M1-13).
//!
//! A new project's `.kodare/.gitignore` is `*` plus an exception for `config.json` ([`NEW_PROJECT_GITIGNORE`]), so Git
//! sees that one file and nothing else in `.kodare/`. An existing `.gitignore` is never changed on its own: Settings ›
//! Project shows [`status`] — whether Git sees `config.json`, and if not the file as it is and as it would be — and
//! [`share`] writes the shown change only on the user's click, refusing a file that changed since it was shown. The
//! user's own `.gitignore` files elsewhere are never touched.

use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;

use super::registry::KODARE_DIR;
use crate::error::{AppError, AppResult};

/// `.kodare/.gitignore` of a new project: everything ignored except the shareable `config.json`.
pub const NEW_PROJECT_GITIGNORE: &str = "*\n!config.json\n";
/// The line the offer adds.
pub const EXCEPTION: &str = "!config.json";
/// A `.gitignore` larger than this is not offered a change (it is not Kodare's).
const MAX_BYTES: u64 = 64 * 1024;

/// Whether Git sees `.kodare/config.json` (Q2).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum GitignoreStatus {
    /// `config.json` is not ignored by `.kodare/.gitignore`: nothing to offer.
    Shared,
    /// It is ignored: the change offered, as a preview. `current` is the file's text (null: there is none).
    Offer {
        current: Option<String>,
        proposed: String,
    },
    /// The file cannot be changed by Kodare (a link, not a file, unreadable, too large): why.
    Unavailable { reason: String },
}

fn gitignore_path(root: &Path) -> PathBuf {
    root.join(KODARE_DIR).join(".gitignore")
}

/// Whether the rules in `text` leave `config.json` (directly in `.kodare/`) ignored: the last line that matches it
/// decides, as in Git. Only the forms Kodare and people write are recognised (`*`, `/*`, `*.json`, `config.json`,
/// `/config.json`, each optionally negated with `!`).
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

/// The text `current` becomes with the exception added at its end.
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

/// Reads `.kodare/.gitignore`: `Ok(None)` when there is none; `Err(reason)` when Kodare cannot change it.
fn read(root: &Path) -> Result<Option<String>, String> {
    let dir = root.join(KODARE_DIR);
    if fs::symlink_metadata(&dir).is_ok_and(|m| m.file_type().is_symlink()) {
        return Err(format!("{} is a symbolic link", dir.display()));
    }
    let path = gitignore_path(root);
    let meta = match fs::symlink_metadata(&path) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("{} cannot be read: {e}", path.display())),
    };
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err(format!(
            "{} is not a plain file (a link or a folder)",
            path.display()
        ));
    }
    if meta.len() > MAX_BYTES {
        return Err(format!("{} is larger than 64 KiB", path.display()));
    }
    let bytes = fs::read(&path).map_err(|e| format!("{} cannot be read: {e}", path.display()))?;
    String::from_utf8(bytes)
        .map(Some)
        .map_err(|_| format!("{} is not UTF-8 text", path.display()))
}

/// Whether Git sees the project's `config.json`, with the offered change when it does not (a preview, nothing
/// written).
pub fn status(root: &Path) -> GitignoreStatus {
    match read(root) {
        Err(reason) => GitignoreStatus::Unavailable { reason },
        Ok(current) => {
            // Without a `.gitignore` nothing in `.kodare/` is ignored by it: Kodare recreates it as `*` at the next
            // save, so the offer is the new-project file.
            if current.as_deref().is_some_and(|t| !ignores_config(t)) {
                return GitignoreStatus::Shared;
            }
            let proposed = with_exception(current.as_deref());
            GitignoreStatus::Offer { current, proposed }
        }
    }
}

/// Adds the exception for `config.json` to `.kodare/.gitignore` (the user confirmed the preview). `expected` is the
/// text the preview showed (null: no file): a file that changed since is refused with `Changed`; one that already lets
/// Git see `config.json` is left as it is. Atomic; never through a link.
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
