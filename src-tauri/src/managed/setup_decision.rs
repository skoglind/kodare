//! The setup decision (TASK-000081, DEC-000025 `setup_questions`): a fixed base decision — the language of documents
//! and chat, Definition of Done and of Ready, code standard, tests, commits and branches, review — that Kodare creates
//! once, when the user initializes the project's AI workspace. Claude adds the project's own questions in a decision
//! of its own (the initialization prompt says so) and writes the answers into the documentation and KODARE.md.
//!
//! - **The draft** ([`DRAFT`], `src-tauri/templates/setup/setup-decision.yaml`) is created like `kodare-decision new`
//!   creates one ([`kodare_core::decisions::new`]): the next free ID, `created_at` now, validated, exclusively, through
//!   Kodare's write gate (H9). Its `context.x_kodare_setup: true` marks it.
//! - **Once** ([`find`]): a decision with that mark in the decisions folder or its archive, of any status, is the
//!   setup decision; then nothing is created. Only names and bounded reads (decision files only).
//! - **Never in the way**: a decisions folder that is missing or cannot be written is a reason, not an error; the
//!   initialization goes on, and the prompt names the reason.

use std::path::Path;

use kodare_core::aiws::lock::Locks;
use kodare_core::aiws::AiwsStatus;
use kodare_core::decisions::draft::Draft;
use kodare_core::decisions::gate::{self, DECISIONS_DIR};
use kodare_core::decisions::model::{file_name, FileKind};
use kodare_core::decisions::new::{self, NewError, OWNED};
use kodare_core::decisions::{archive, validate};

/// The bundled base decision (a draft for `kodare-decision new`).
pub const DRAFT: &str = include_str!("../../templates/setup/setup-decision.yaml");
/// The mark in its `context`.
pub const MARK: &str = "x_kodare_setup: true";
/// The largest decision file read while looking for the mark.
const MAX_READ: u64 = 256 * 1024;

/// What happened to the setup decision at an initialization.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Setup {
    /// It was there already: its ID.
    Existing(String),
    /// Kodare created it now: its ID.
    Created(String),
    /// It could not be created: why (the initialization goes on).
    NotCreated(String),
}

impl Setup {
    /// How the prompt names it.
    pub fn text(&self) -> String {
        match self {
            Setup::Existing(id) | Setup::Created(id) => id.clone(),
            Setup::NotCreated(why) => format!("not created ({why})"),
        }
    }
}

/// Whether the decision file at `path` carries the mark: read bounded, never through a link nor from a FIFO
/// (`Source::Project`: `O_NOFOLLOW | O_NONBLOCK`), as every file of an untrusted folder.
fn marked(path: &Path) -> bool {
    let Ok(bytes) =
        kodare_core::persist::read_bounded(path, kodare_core::persist::Source::Project, MAX_READ)
    else {
        return false;
    };
    String::from_utf8_lossy(&bytes)
        .lines()
        .any(|l| l.trim() == MARK)
}

/// One look-and-create at a time in this process: two initializations started at once find the one created first.
static ONCE: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// The ID of the setup decision in the decisions folder `decisions` of the AI workspace `aiws` (canonical), or in its
/// archive; None when there is none.
pub fn find(aiws: &Path, decisions: &Path) -> Option<String> {
    let mut ids: Vec<String> = std::fs::read_dir(decisions)
        .ok()?
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_str()?.to_owned();
            let id = name.strip_suffix(".decision.yaml")?.to_owned();
            (id.len() == 10 && id.starts_with("DEC-")).then_some(id)
        })
        .collect();
    ids.sort();
    if let Some(id) = ids
        .into_iter()
        .find(|id| marked(&decisions.join(file_name(id, &FileKind::Decision))))
    {
        return Some(id);
    }
    let rel = decisions.strip_prefix(aiws).ok()?;
    let index = archive::index(aiws, rel).ok()?;
    index.entries.iter().find_map(|a| {
        let path = decisions
            .join(archive::ARCHIVE_DIR)
            .join(&a.year)
            .join(&a.id)
            .join(file_name(&a.id, &FileKind::Decision));
        marked(&path).then(|| a.id.clone())
    })
}

/// Finds the setup decision of the AI workspace `status` (state `ok`) of the project `project_id` at `root`, or
/// creates it through Kodare's write gate with the lock set `locks`.
pub fn ensure_with(
    locks: &Locks,
    status: &AiwsStatus,
    project_id: &uuid::Uuid,
    root: &Path,
) -> Setup {
    let decisions = status.canonical.join(DECISIONS_DIR);
    if !decisions.is_dir() {
        return Setup::NotCreated(
            "the AI workspace has no decisions folder; Initialize structure creates it".into(),
        );
    }
    let writable = match gate::gate_with(locks, status, project_id, root) {
        Ok(w) => w,
        Err(refusal) => return Setup::NotCreated(refusal.message()),
    };
    // Looked for and created under one lock: two initializations at once do not both create one (the gate keeps
    // other processes out).
    let _once = ONCE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(id) = find(&status.canonical, &decisions) {
        return Setup::Existing(id);
    }
    let draft = match Draft::parse(DRAFT.as_bytes().to_vec(), OWNED, "the setup decision") {
        Ok(d) => d,
        Err(problems) => return Setup::NotCreated(problems_text(&problems)),
    };
    match new::create(&writable, &draft) {
        Ok((id, _)) => Setup::Created(id),
        Err(NewError::Problems(problems)) => Setup::NotCreated(problems_text(&problems)),
        Err(NewError::Refused(why)) => Setup::NotCreated(why),
    }
}

fn problems_text(problems: &[validate::Problem]) -> String {
    let first = problems.first().map_or("", |p| p.message.as_str());
    format!("the bundled draft is not valid: {first}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_bundled_draft_is_a_valid_marked_decision() {
        let draft = Draft::parse(DRAFT.as_bytes().to_vec(), OWNED, "the draft").unwrap();
        let bytes = new::build(&draft, "DEC-000001", "2026-11-30T00:00:00Z").unwrap();
        assert!(String::from_utf8(bytes)
            .unwrap()
            .lines()
            .any(|l| l.trim() == MARK));
        let stamp = DRAFT.lines().next().unwrap();
        assert!(
            stamp.starts_with("# Kodare template setup-decision v1."),
            "{stamp}"
        );
    }
}
