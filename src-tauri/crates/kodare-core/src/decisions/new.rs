//! Creating a decision from a draft (§10; moved from `kodare-decision new` so Kodare creates its own setup decision
//! the same way, TASK-000081): `id` is the next free ID — the highest `DEC-NNNNNN` among every name in the folder and
//! its archive, plus one — and `created_at` is now (UTC); every byte of the draft is kept ([`super::draft`]); the
//! result is validated with the one validator and created exclusively through the write gate the caller holds. A
//! taken name (another writer, a file written by hand) moves on to the next ID, at most [`TRIES`] times.

use std::path::{Path, PathBuf};
use std::time::SystemTime;

use super::archive;
use super::create::CreateError;
use super::draft::{self, Draft};
use super::gate::Writable;
use super::model::{file_name, FileKind};
use super::status::rfc3339_utc;
use super::validate::{validate_decision, Problem};

/// How many IDs [`create`] tries before it gives up.
pub const TRIES: u32 = 100;
/// The fields [`create`] sets; a draft must not have them.
pub const OWNED: &[&str] = &["id", "created_at"];
/// The highest decision number.
pub const MAX_NUMBER: u32 = 999_999;

/// `DEC-NNNNNN` of `n`.
pub fn id_of(n: u32) -> String {
    format!("DEC-{n:06}")
}

/// Why [`create`] created nothing.
#[derive(Debug)]
pub enum NewError {
    /// The draft is not a valid decision: its problems, at their place in the draft.
    Problems(Vec<Problem>),
    /// The folder could not be listed or written, or no ID was free: the sentence why.
    Refused(String),
}

/// The draft with `id` and `created_at` set, validated as the decision file of `id`.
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

/// The highest decision number among the names in the folder (every `DEC-NNNNNN…` name, valid or not) and in its
/// archive (T-INV-50: archived IDs stay taken).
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
    for entry in entries.flatten() {
        let name = entry.file_name();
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

/// Creates the decision `d` in the folder the gate `w` holds: its ID and the created file.
pub fn create(w: &Writable, d: &Draft) -> Result<(String, PathBuf), NewError> {
    let mut tried = 0u32;
    for _ in 0..TRIES {
        let next = highest(w).map_err(NewError::Refused)?.max(tried) + 1;
        if next > MAX_NUMBER {
            return Err(NewError::Refused(
                "every decision ID up to DEC-999999 is taken; nothing was created".into(),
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
