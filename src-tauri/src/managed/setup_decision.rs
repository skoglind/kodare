//! The base decision (language, when a task is done, code standard, tests, …) that Kodare creates
//! once, when the user initializes the AI workspace; a mark in its `context` tells it, whatever its
//! status, in the folder or the archive. A decisions folder that cannot be used is a reason the
//! prompt names, not an error: the initialization goes on.

use kodare_core::sync::lock;
use std::path::Path;

use kodare_core::aiws::lock::Locks;
use kodare_core::aiws::AiwsStatus;
use kodare_core::decisions::archive;
use kodare_core::decisions::draft::Draft;
use kodare_core::decisions::gate::{self, DECISIONS_DIR};
use kodare_core::decisions::model::{file_name, FileKind};
use kodare_core::decisions::new::{self, NewError, OWNED};
use kodare_core::files::{self, Links};
use kodare_core::records::check::Problem;

/// A draft as for `kodare-decision new`.
pub const DRAFT: &str = include_str!("../../templates/setup/setup-decision.yaml");
/// In its `context`.
pub const MARK: &str = "x_kodare_setup: true";
/// Of a decision file, while looking for the mark.
const MAX_READ: u64 = 256 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Setup {
    /// Its ID.
    Existing(String),
    /// Its ID.
    Created(String),
    /// Why.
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

/// Read bounded and never through a link: the folder is untrusted.
fn marked(path: &Path) -> bool {
    let Ok(bytes) = files::read(path, Links::Refuse, MAX_READ) else {
        return false;
    };
    String::from_utf8_lossy(&bytes)
        .lines()
        .any(|l| l.trim() == MARK)
}

/// Two initializations started at once find the one created first.
static ONCE: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Its ID; `aiws` is canonical. The archive is looked in too.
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

/// Created through Kodare's write gate; `status` must be `ok`.
pub fn ensure_with(
    locks: &Locks,
    status: &AiwsStatus,
    project_id: &uuid::Uuid,
    root: &Path,
) -> Setup {
    let decisions = status.canonical.join(DECISIONS_DIR);
    if !decisions.is_dir() {
        return Setup::NotCreated(
            "the AI workspace has no decisions folder; \"Create folders\" in Kodare (Settings › Project) creates it".into(),
        );
    }
    let writable = match gate::gate_with(locks, status, project_id, root) {
        Ok(w) => w,
        Err(refusal) => return Setup::NotCreated(refusal.message()),
    };
    // The gate keeps other processes out, this lock a second initialization in this one.
    let _once = lock(&ONCE);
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

fn problems_text(problems: &[Problem]) -> String {
    let first = problems.first().map_or("", |p| p.message.as_str());
    format!("the bundled draft is not valid: {first}")
}
