//! The open folders in which Kodare writes nothing of its own: it has not opened them before and the
//! user does not trust them. Only the app holds one, as it opens; the user's trust lets it go. What
//! the user writes there (a file, a program in a terminal) is not Kodare's own.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

use crate::error::{AppError, AppResult};
use crate::sync::lock;

/// Canonical roots. Exactly these: a project inside a held folder is its own.
static HELD: LazyLock<Mutex<HashSet<PathBuf>>> = LazyLock::new(Mutex::default);

pub fn hold(root: &Path) {
    lock(&HELD).insert(root.to_owned());
}

/// True when it was held.
pub fn let_go(root: &Path) -> bool {
    lock(&HELD).remove(root)
}

pub fn is_held(root: &Path) -> bool {
    lock(&HELD).contains(root)
}

/// The refusal of a write of Kodare's own.
pub fn check(root: &Path) -> AppResult<()> {
    if is_held(root) {
        return Err(AppError::NotWritable(
            "Kodare writes nothing in a folder you have not trusted. Trust the project first."
                .into(),
        ));
    }
    Ok(())
}
