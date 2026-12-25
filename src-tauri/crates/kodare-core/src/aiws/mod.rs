//! The project's AI workspace: where it is ([`resolve`]), which outside paths the user confirmed
//! ([`trust`]), whose it is ([`marker`]) and the write gate every writer passes ([`lock`]).
//! Consumers ask [`context`], other backend modules [`resolve_for`]. Opening a project creates
//! nothing here but the owner record.

pub mod context;
pub mod init_status;
pub mod location;
pub mod lock;
pub mod marker;
pub mod resolve;
pub mod trust;

use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use crate::error::{AppError, AppResult};
use crate::fs::guard::{Access, RootKind};
pub use resolve::AiwsStatus;

/// The canonical root every path of an operation is checked against. `aiws` is called only for
/// [`RootKind::AiWorkspace`].
pub fn select_root(
    project_root: &Path,
    kind: RootKind,
    access: Access,
    aiws: impl FnOnce() -> AiwsStatus,
) -> AppResult<PathBuf> {
    match kind {
        RootKind::Project => Ok(project_root.to_owned()),
        RootKind::AiWorkspace => aiws_root(project_root, &aiws(), access),
    }
}

/// Of an AI workspace outside the project. Only in state `ok`, or `notWritable` for reading, so an
/// unconfirmed path is never read, listed or written. One inside the project, or that leads into it
/// or contains it, is refused too: its files are the project's and are addressed as such.
pub fn aiws_root(project_root: &Path, status: &AiwsStatus, access: Access) -> AppResult<PathBuf> {
    status.usable(access)?;
    if status.inside_root {
        return Err(AppError::Invalid(format!(
            "the AI workspace {} is a folder of the project; it is opened as one",
            status.path
        )));
    }
    let canonical = crate::platform::os::canonicalize(&status.abs).map_err(|e| match e.kind() {
        ErrorKind::NotFound => {
            AppError::Unavailable(format!("the AI workspace {} does not exist", status.path))
        }
        _ => AppError::io_at(&status.abs, e),
    })?;
    status.still_there()?;
    if canonical.starts_with(project_root) || project_root.starts_with(&canonical) {
        return Err(AppError::Invalid(format!(
            "the AI workspace {} leads into or contains the project folder; it cannot be opened as a separate root",
            status.path
        )));
    }
    Ok(canonical)
}

#[derive(Clone)]
pub struct At<'a> {
    pub locks: &'a lock::Locks,
    /// Canonical.
    pub root: PathBuf,
    pub project_id: uuid::Uuid,
    /// Kodare's own: the global settings, the confirmations and the trust.
    pub config_dir: Option<PathBuf>,
    /// What `~/` stands for.
    pub home: Option<PathBuf>,
}

impl At<'static> {
    /// With this process's locks, Kodare's config directory and the user's home.
    pub fn here(root: impl Into<PathBuf>, project_id: uuid::Uuid) -> Self {
        Self {
            locks: lock::Locks::global(),
            root: root.into(),
            project_id,
            config_dir: crate::paths::config_dir(),
            home: crate::xdg::home(),
        }
    }
}

/// The settings and the confirmations are read now. A path that needs a confirmation is accepted
/// when the user confirmed it or trusts the project.
pub fn resolve_at(at: &At<'_>) -> AiwsStatus {
    let (root, project_id, config_dir) = (&at.root, &at.project_id, at.config_dir.as_deref());
    let mut ai = crate::settings::load(config_dir, Some(root))
        .settings
        .ai_workspace;
    // The second: as it will be once Kodare may write its settings there.
    if ai.project_directory.is_none()
        && (crate::project::layout::is_unnamed_layout(root)
            || crate::project::held::is_held(root) && crate::project::layout::is_new_project(root))
    {
        ai.project_directory = Some(resolve::KODARE_LAYOUT_VALUE.into());
    }
    let mut status = resolve::status(root, &ai, at.home.as_deref(), |canonical| {
        trust::is_accepted(config_dir, project_id, root, canonical)
    });
    status.owner = marker::inspect(&status, project_id, root);
    status
}

pub fn resolve_for(root: &Path, project_id: &uuid::Uuid) -> AiwsStatus {
    resolve_at(&At::here(root, *project_id))
}

/// Reads only.
pub fn context_at(at: &At<'_>) -> context::Context {
    context::Context::of(&at.root, resolve_at(at))
}

pub fn context(root: &Path, project_id: &uuid::Uuid) -> context::Context {
    context_at(&At::here(root, *project_id))
}

/// [`resolve_at`] with the previous location and who else holds the lock. Notes a changed location
/// in Kodare's own record; writes nothing else.
pub fn status_at(at: &At<'_>) -> AiwsStatus {
    let mut status = resolve_at(at);
    status.previous =
        location::observe(at.config_dir.as_deref(), &at.project_id, &at.root, &status);
    status.held_by = lock::held_elsewhere_with(at.locks, &status, &at.project_id, &at.root);
    status
}

/// Must still name `path`, the one the user saw; else `Changed`. `nothing`: what was not done, e.g.
/// "created".
pub fn current(at: &At<'_>, path: &str, nothing: &str) -> AppResult<AiwsStatus> {
    let now = resolve_at(at);
    if now.path != path {
        return Err(AppError::Changed(format!(
            "The AI workspace is now {}, not {path}; nothing was {nothing}. Look at it, then try again",
            now.path
        )));
    }
    Ok(now)
}

/// No longer shown; the folder itself is not touched.
pub fn dismiss_previous_at(at: &At<'_>, path: &str) -> AppResult<AiwsStatus> {
    if let Some(dir) = &at.config_dir {
        location::dismiss(dir, &at.project_id, path)?;
    }
    Ok(status_at(at))
}

pub const TYPED_KEY: &str = "aiWorkspace.directory";

/// `Some(None)`: cleared. The last one when named twice.
fn typed_value(patch: &[(String, serde_json::Value)]) -> Option<Option<&str>> {
    patch
        .iter()
        .rev()
        .find(|(k, _)| k == TYPED_KEY)
        .map(|(_, v)| v.as_str())
}

/// For a value written from Kodare's Settings: any value the settings reader takes, or clearing it.
pub fn check_typed(patch: &[(String, serde_json::Value)]) -> AppResult<()> {
    for (k, v) in patch.iter().filter(|(k, _)| k == TYPED_KEY) {
        if v.is_null() {
            continue;
        }
        let Some(value) = v.as_str() else {
            return Err(AppError::Invalid(format!("{k} must be a folder path")));
        };
        if let Some(problem) = resolve::value_problem(value, crate::xdg::home().as_deref()) {
            return Err(AppError::Invalid(format!("{k} {problem}")));
        }
    }
    Ok(())
}

/// A folder typed in Kodare's own Settings counts as confirmed, as the user named the path.
/// Re-saving the value from `before` confirms nothing, nor does a plain name that leads out through
/// a link: the user typed the name, not where the link goes.
pub fn confirm_typed_at(
    at: &At<'_>,
    before: Option<&str>,
    patch: &[(String, serde_json::Value)],
) -> AppResult<()> {
    let Some(Some(typed)) = typed_value(patch) else {
        return Ok(());
    };
    if before == Some(typed) || resolve::plain_dir(typed) {
        return Ok(());
    }
    let Some(dir) = &at.config_dir else {
        return Ok(());
    };
    // Twice: a share is confirmed by its name first, and then where it leads.
    for _ in 0..2 {
        let now = resolve_at(at);
        if now.source != resolve::ValueSource::Project
            || now.configured != typed
            || now.state != resolve::State::Unconfirmed
        {
            break;
        }
        trust::confirm(dir, &at.project_id, &at.root, &now.canonical)?;
    }
    Ok(())
}

/// As its own file names it now.
pub fn project_directory(root: &Path) -> Option<String> {
    let mut notices = Vec::new();
    crate::settings::load_project(root, &mut notices)
        .ai_workspace
        .directory
}

/// At project open: writes or updates the owner record, and returns the notice for a move, a shared
/// folder or an unusable record. While another open project holds the lock the record is only read:
/// a copy of the project (same UUID, another root) would otherwise move the record under the one
/// that holds it.
pub fn open_at(at: &At<'_>) -> Option<String> {
    let (root, project_id) = (&at.root, &at.project_id);
    // Asked again when the user trusts it.
    if crate::project::held::is_held(root) {
        return None;
    }
    let status = resolve_at(at);
    if lock::held_elsewhere_with(at.locks, &status, project_id, root).is_some() {
        let outcome = marker::Outcome {
            owner: status.owner.clone(),
            written: false,
        };
        return marker::notice(&outcome, &status, root);
    }
    match marker::ensure(&status, project_id, root) {
        Ok(outcome) => marker::notice(&outcome, &status, root),
        Err(e) => Some(format!(
            "The owner record of the AI workspace {} could not be written ({e}).",
            status.path
        )),
    }
}

/// `path` must be what the project resolves to now; else `Changed`. The project takes the folder's
/// lock first: while another open project holds it, nothing is changed.
pub fn take_ownership_at(at: &At<'_>, path: &str) -> AppResult<AiwsStatus> {
    let (root, project_id) = (&at.root, &at.project_id);
    let now = current(at, path, "changed")?;
    // Nothing to change, not even the lock file.
    if now.owner == Some(marker::Owner::Own) {
        return Ok(status_at(at));
    }
    if now.state == resolve::State::Ok && now.owner.is_some() {
        lock::claim_with(at.locks, &now, project_id, root).map_err(lock::Refusal::into_error)?;
    }
    marker::take_ownership(&now, project_id, root)?;
    Ok(status_at(at))
}
