//! The decision fixture corpus (`tests/fixtures/decisions/`, T-M6-01), shared by `validate.rs` and
//! `schema_consistency.rs`:
//!
//! - `valid/`: protocol files that are valid on their own and against their decision in the same folder (the spec's
//!   §9 worked example among them);
//! - `invalid/<code>[--<variant>]/`: one file breaking the rule `<code>` (a [`Code`]'s serialised name); an answer,
//!   proposal or closure is checked against the decision of its ID in `valid/`;
//! - `chains/<case>/`: answer versions of `valid/DEC-000012.decision.yaml` for the chain of §5.4 (AC-M6-13).
//!
//! The files are hand-written and reviewed; never regenerate them.

#![allow(dead_code)]

use std::path::{Path, PathBuf};

use kodare_core::decisions::model::Decision;
use kodare_core::decisions::validate::{
    sha256_hex, validate_answer, validate_closure, validate_decision, validate_proposal,
    validate_used, Problem,
};

pub fn root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/decisions")
}

/// The file names in `dir`, sorted.
pub fn files(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    names
}

/// The sub-folders of `dir`, sorted.
pub fn dirs(dir: &Path) -> Vec<String> {
    files(dir)
        .into_iter()
        .filter(|n| dir.join(n).is_dir())
        .collect()
}

pub fn read(path: &Path) -> Vec<u8> {
    std::fs::read(path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}

/// What a file is, by the part of its name after the ID (also for the deliberately malformed names).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Decision,
    Answer,
    Closed,
    Proposed,
    Used,
}

pub fn kind(name: &str) -> Kind {
    if name.ends_with(".decision.yaml") {
        Kind::Decision
    } else if name.contains(".answer.") {
        Kind::Answer
    } else if name.ends_with(".closed.yaml") {
        Kind::Closed
    } else if name.ends_with(".proposed.yaml") {
        Kind::Proposed
    } else if name.ends_with(".used.yaml") {
        Kind::Used
    } else {
        panic!("{name}: not a fixture name")
    }
}

/// The valid decision `id` and the SHA-256 of its file.
pub fn decision(id: &str) -> (Decision, String) {
    let name = format!("{id}.decision.yaml");
    let bytes = read(&root().join("valid").join(&name));
    let d = validate_decision(&name, &bytes).unwrap_or_else(|p| panic!("{name}: {p:?}"));
    (d, sha256_hex(&bytes))
}

/// Validates the file `name` with `bytes` the way Kodare does, against the decision of its ID in `valid/`.
pub fn check(name: &str, bytes: &[u8]) -> Result<(), Vec<Problem>> {
    let kind = kind(name);
    if kind == Kind::Decision {
        return validate_decision(name, bytes).map(drop);
    }
    let (d, sha) = decision(&name[..10]);
    match kind {
        Kind::Answer => validate_answer(name, bytes, &d, &sha).map(drop),
        Kind::Closed => validate_closure(name, bytes, &d, &sha).map(drop),
        Kind::Proposed => validate_proposal(name, bytes, &d, &sha).map(drop),
        Kind::Used => validate_used(name, bytes, &d, &sha).map(drop),
        Kind::Decision => unreachable!(),
    }
}
