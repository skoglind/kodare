//! Creating the AI workspace, only by the user's explicit action and only when it is `missing`.
//! Inside the root the folders are made through the path guard; outside it with `mkdir` per missing
//! level, which refuses a link in the name's place. Afterwards the path must still lead where its
//! confirmation was checked.

use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use super::resolve::State;
use super::AiwsStatus;
use crate::error::{AppError, AppResult};

/// None when it is `missing`.
fn refusal(status: &AiwsStatus) -> Option<AppError> {
    let path = &status.path;
    Some(match status.state {
        State::Missing => return None,
        State::Ok | State::NotWritable => {
            AppError::AlreadyExists(format!("the AI workspace {path} exists already"))
        }
        State::NotADirectory => AppError::NotADirectory(format!(
            "the AI workspace {path} cannot be created: something that is not a folder is in the way"
        )),
        State::Inaccessible => AppError::Unavailable(format!(
            "the AI workspace {path} cannot be created: a folder on the way cannot be entered"
        )),
        State::Unconfirmed => AppError::Unavailable(format!(
            "the AI workspace {path} is outside the project and not confirmed; confirm it first"
        )),
        State::Refused => AppError::Invalid(format!(
            "the AI workspace {path} cannot be created: {}",
            status.caution.as_deref().unwrap_or("Kodare does not use it as an AI workspace")
        )),
    })
}

/// `abs` is outside the root. Links up to the nearest existing ancestor are followed, as the
/// confirmation is bound to where they lead; a level created meanwhile is taken only when it is a
/// real folder.
fn create_outside(abs: &Path) -> AppResult<()> {
    let mut missing: Vec<PathBuf> = Vec::new();
    let mut at = abs.to_owned();
    loop {
        match std::fs::symlink_metadata(&at) {
            Ok(_) => break,
            Err(e) if e.kind() == ErrorKind::NotFound => {}
            Err(e) => return Err(AppError::io_at(&at, e)),
        }
        missing.push(at.clone());
        at = match at.parent() {
            Some(p) => p.to_owned(),
            None => break,
        };
    }
    if missing.is_empty() {
        // Something is at the path itself although it was `missing`: a link to nothing.
        return Err(AppError::NotADirectory(format!(
            "{}: a link to a missing target is in the way; it is not followed",
            abs.display()
        )));
    }
    match std::fs::metadata(&at) {
        Ok(m) if m.is_dir() => {}
        Ok(_) => {
            return Err(AppError::NotADirectory(format!(
                "{} is not a folder",
                at.display()
            )))
        }
        Err(e) if e.kind() == ErrorKind::NotFound => {
            return Err(AppError::NotADirectory(format!(
                "{}: a link to a missing target is in the way; it is not followed",
                at.display()
            )))
        }
        Err(e) => return Err(AppError::io_at(&at, e)),
    }
    for level in missing.iter().rev() {
        match std::fs::create_dir(level) {
            Ok(()) => {}
            Err(e) if e.kind() == ErrorKind::AlreadyExists => {
                let real_dir = std::fs::symlink_metadata(level)
                    .is_ok_and(|m| m.is_dir() && !m.file_type().is_symlink());
                if !real_dir {
                    return Err(AppError::NotADirectory(format!(
                        "{}: something that is not a folder appeared; it is not followed",
                        level.display()
                    )));
                }
            }
            Err(e) => return Err(AppError::io_at(level, e)),
        }
    }
    Ok(())
}

/// Writes nothing but the folders.
pub fn create(status: &AiwsStatus, root: &Path) -> AppResult<()> {
    if let Some(refused) = refusal(status) {
        return Err(refused);
    }
    if status.inside_root {
        let rel = status
            .abs
            .strip_prefix(root)
            .map_err(|_| AppError::OutsideRoot(status.path.clone()))?;
        crate::fs::ops::ensure_dirs(root, rel)?;
    } else {
        create_outside(&status.abs)?;
    }
    status.still_there()
}
