//! Creating a decision from a draft: the next free ID, `created_at` now, every byte of the draft
//! kept. The result is validated and created exclusively; when the ID was taken meanwhile the next
//! one is tried.

use std::path::{Path, PathBuf};
use std::time::SystemTime;

use super::archive;
use super::draft::{self, Draft};
use super::gate::Writable;
use super::model::{file_name, FileKind};
use super::validate::validate_decision;
use crate::records::check::Problem;
use crate::records::create::CreateError;
use crate::time::rfc3339_utc;

/// How many IDs are tried.
pub const TRIES: u32 = 100;
/// The fields [`create`] sets; a draft must not have them.
pub const OWNED: &[&str] = &["id", "created_at"];
pub use crate::records::folder::MAX_NUMBER;

pub fn id_of(n: u32) -> String {
    format!("DEC-{n:06}")
}

#[derive(Debug)]
pub enum NewError {
    /// At their place in the draft.
    Problems(Vec<Problem>),
    /// The folder could not be listed or written, or no ID was free: the sentence why.
    Refused(String),
}

/// Validated as the decision file of `id`.
pub fn build(d: &Draft, id: &str, created_at: &str) -> Result<Vec<u8>, Vec<Problem>> {
    let (bytes, shift) = d.with(&[
        ("id", id.to_owned()),
        ("created_at", draft::quoted(created_at)),
    ]);
    let name = file_name(id, &FileKind::Decision);
    match validate_decision(&name, &bytes) {
        Ok(_) => Ok(bytes),
        Err(problems) => Err(draft::unshift(problems, shift)),
    }
}

/// Every `DEC-NNNNNN…` name counts, valid or not, and the archive's: archived IDs stay taken.
pub fn highest(w: &Writable) -> Result<u32, String> {
    let archived = archive::index(w.path(), Path::new(""))
        .map_err(|e| {
            format!(
                "the archive of {} cannot be listed: {e}",
                w.path().display()
            )
        })?
        .highest();
    Ok(highest_in_folder(w)?.max(archived))
}

fn highest_in_folder(w: &Writable) -> Result<u32, String> {
    let entries = std::fs::read_dir(w.path()).map_err(|e| {
        format!(
            "the decisions folder {} cannot be listed: {e}",
            w.path().display()
        )
    })?;
    let mut max = 0;
    for entry in entries {
        // One that is not seen could have its number given again.
        let name = entry
            .map_err(|e| format!("{} cannot be listed: {e}", w.path().display()))?
            .file_name();
        let Some(digits) = name
            .to_str()
            .and_then(|n| n.strip_prefix("DEC-"))
            .and_then(|n| n.get(..6))
        else {
            continue;
        };
        if digits.bytes().all(|b| b.is_ascii_digit()) {
            max = max.max(digits.parse::<u32>().unwrap_or(0));
        }
    }
    Ok(max)
}

pub fn create(w: &Writable, d: &Draft) -> Result<(String, PathBuf), NewError> {
    let mut tried = 0u32;
    for _ in 0..TRIES {
        let next = highest(w).map_err(NewError::Refused)?.max(tried) + 1;
        if next > MAX_NUMBER {
            return Err(NewError::Refused(
                "there is no number after the last decision's (DEC-999999); give that one a lower number. Nothing was \
                 created"
                    .into(),
            ));
        }
        tried = next;
        let id = id_of(next);
        let bytes = build(d, &id, &rfc3339_utc(SystemTime::now())).map_err(NewError::Problems)?;
        let name = file_name(&id, &FileKind::Decision);
        match w.create(name.as_ref(), &bytes) {
            Ok(()) => {
                let path = w.path().join(&name);
                return Ok((id, path));
            }
            Err(CreateError::Exists(_)) => continue,
            Err(e) => return Err(NewError::Refused(e.to_string())),
        }
    }
    Err(NewError::Refused(format!(
        "no free decision ID after {TRIES} tries (other files keep appearing); nothing was created"
    )))
}
