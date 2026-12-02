//! The project's AI workspace (REQ-AIW-01..04, REQ-AIW-07, ADR-0007, M5): where it is ([`resolve`]), which paths
//! outside the root the user confirmed ([`trust`], D-112), and whose it is ([`marker`], T-M5-03). [`resolve_for`] is
//! the one entry for the other backend modules; the frontend asks with `aiws_status`, confirms with `aiws_confirm`
//! and takes ownership with `aiws_take_ownership`. A project open writes the owner marker where D-117 says so
//! ([`on_open`]), and creates nothing else (AC-M5-04): a missing AI workspace is created only by `aiws_create`
//! (the app's `aiws::create`, T-M5-04), its standard folders and templates only by `aiws_init_structure` (the app's
//! `aiws::init`, T-M5-05). A changed setting is configuration only; the location used before is remembered and shown
//! until dismissed (`aiws_dismiss_previous`, [`location`], D-119).
//!
//! Every other consumer (the worklog, the resume line, the close step, the Activity, the Changelog) asks [`context`]
//! (T-M5-06), and Kodare writes into the AI workspace only through the write gate ([`lock`], H9): this project owns
//! it (or nobody does yet) and holds its lock while it is open.

pub mod context;
pub mod init_status;
pub mod location;
pub mod lock;
pub mod marker;
pub mod resolve;
pub mod trust;

use std::path::Path;

use crate::error::{AppError, AppResult};
pub use resolve::AiwsStatus;

/// The effective AI workspace of the project at `root` (canonical) whose UUID is `project_id`: the settings are read
/// now, the confirmations from `config_dir`. A path that needs a confirmation is accepted when the user confirmed it
/// ([`trust`]) or trusts the project (D-135, [`crate::project_trust`]).
pub fn resolve_at(
    root: &Path,
    project_id: &uuid::Uuid,
    config_dir: Option<&Path>,
    home: Option<&Path>,
) -> AiwsStatus {
    let loaded = crate::settings::load(config_dir, Some(root));
    let mut status = resolve::status(root, &loaded.settings.ai_workspace, home, |canonical| {
        trust::is_confirmed(config_dir, project_id, root, canonical)
            || crate::project_trust::is_trusted(config_dir, project_id, root)
    });
    status.owner = marker::inspect(&status, project_id, root);
    status
}

/// [`resolve_at`] with Kodare's config directory and `$HOME`.
pub fn resolve_for(root: &Path, project_id: &uuid::Uuid) -> AiwsStatus {
    resolve_at(
        root,
        project_id,
        crate::paths::config_dir().as_deref(),
        resolve::home().as_deref(),
    )
}

/// The project's AI workspace for its consumers (T-M5-06): [`resolve_at`] with where its files are read and how a
/// line for Claude Code names it ([`context::Context`]). Reads only.
pub fn context_at(
    root: &Path,
    project_id: &uuid::Uuid,
    config_dir: Option<&Path>,
    home: Option<&Path>,
) -> context::Context {
    context::Context::of(root, resolve_at(root, project_id, config_dir, home))
}

/// [`context_at`] with Kodare's config directory and `$HOME`.
pub fn context(root: &Path, project_id: &uuid::Uuid) -> context::Context {
    context_at(
        root,
        project_id,
        crate::paths::config_dir().as_deref(),
        resolve::home().as_deref(),
    )
}

/// [`resolve_at`] with the previous location (T-M5-04, D-119) and who else holds its lock (T-M5-08): what `aiws_status` and the commands that change the
/// AI workspace return. Notes a changed location in Kodare's record ([`location::observe`]); writes nothing else.
pub fn status_at(
    root: &Path,
    project_id: &uuid::Uuid,
    config_dir: Option<&Path>,
    home: Option<&Path>,
) -> AiwsStatus {
    let mut status = resolve_at(root, project_id, config_dir, home);
    status.previous = location::observe(config_dir, project_id, root, &status);
    status.held_by = lock::held_elsewhere(&status, project_id, root);
    status
}

/// The status now, which must still name `path` (the one the user saw); `Changed` otherwise (`nothing`: what was not
/// done, e.g. "created").
pub fn current(
    root: &Path,
    project_id: &uuid::Uuid,
    path: &str,
    config_dir: Option<&Path>,
    home: Option<&Path>,
    nothing: &str,
) -> AppResult<AiwsStatus> {
    let now = resolve_at(root, project_id, config_dir, home);
    if now.path != path {
        return Err(AppError::Changed(format!(
            "The AI workspace is now {}, not {path}; nothing was {nothing}. Look at it, then try again",
            now.path
        )));
    }
    Ok(now)
}

/// Dismisses the previous location `path` (as `aiws_status`'s `previous` named it): it is no longer shown. The
/// folder itself is not touched. Returns the status after it.
pub fn dismiss_previous_at(
    root: &Path,
    project_id: &uuid::Uuid,
    path: &str,
    config_dir: Option<&Path>,
    home: Option<&Path>,
) -> AppResult<AiwsStatus> {
    if let Some(dir) = config_dir {
        location::dismiss(dir, project_id, path)?;
    }
    Ok(status_at(root, project_id, config_dir, home))
}

/// Records the user's confirmation of `path`, which must be the path the project's AI workspace resolves to now
/// (`Changed` otherwise: the setting changed since it was shown). Returns the status after it.
pub fn confirm_at(
    root: &Path,
    project_id: &uuid::Uuid,
    path: &str,
    config_dir: Option<&Path>,
    home: Option<&Path>,
) -> AppResult<AiwsStatus> {
    let now = resolve_at(root, project_id, config_dir, home);
    if now.path != path {
        return Err(AppError::Changed(format!(
            "The AI workspace is now {}, not {path}; nothing was confirmed. Look at it, then confirm again",
            now.path
        )));
    }
    if !now.needs_confirmation || now.state != resolve::State::Unconfirmed {
        return Ok(status_at(root, project_id, config_dir, home));
    }
    let dir = config_dir.ok_or_else(|| {
        AppError::Invalid("neither XDG_CONFIG_HOME nor HOME is set; nothing was confirmed".into())
    })?;
    trust::confirm(dir, project_id, root, &now.canonical)?;
    Ok(status_at(root, project_id, config_dir, home))
}

/// The key of the AI workspace folder in Kodare's Settings field (`settings_write_project`).
pub const TYPED_KEY: &str = "aiWorkspace.directory";

/// The `aiWorkspace.directory` value a write sets (`Some(None)`: cleared), the last one when named twice.
fn typed_value(patch: &[(String, serde_json::Value)]) -> Option<Option<&str>> {
    patch
        .iter()
        .rev()
        .find(|(k, _)| k == TYPED_KEY)
        .map(|(_, v)| v.as_str())
}

/// Checks an `aiWorkspace.directory` value written from Kodare's Settings: any value the settings reader takes
/// ([`resolve::value_problem`]), or clearing it. Since T-M5-06 every consumer uses the resolver, so a folder outside
/// the project is one AI workspace for all of them (RV-04's plain-name limit is gone); a value typed here counts as
/// confirmed ([`confirm_typed_at`]) and a trusted project needs no confirmation (D-135).
pub fn check_typed(patch: &[(String, serde_json::Value)]) -> AppResult<()> {
    for (k, v) in patch.iter().filter(|(k, _)| k == TYPED_KEY) {
        if v.is_null() {
            continue;
        }
        let Some(value) = v.as_str() else {
            return Err(AppError::Invalid(format!("{k} must be a folder path")));
        };
        if let Some(problem) = resolve::value_problem(value, resolve::home().as_deref()) {
            return Err(AppError::Invalid(format!("{k} {problem}")));
        }
    }
    Ok(())
}

/// After `settings_write_project` wrote `patch`: an `aiWorkspace.directory` value typed in Kodare's own Settings field
/// counts as confirmed in the same step (D-112, RV-04), as the user named that path themselves. `before` is the value
/// the project's file named before the write; re-saving it confirms nothing. A plain name is not confirmed by typing
/// it: it names a folder inside the project, and one that leads out through a link there (D-125) still asks — the
/// user typed the name, not where the link goes.
pub fn confirm_typed_at(
    root: &Path,
    project_id: &uuid::Uuid,
    config_dir: Option<&Path>,
    home: Option<&Path>,
    before: Option<&str>,
    patch: &[(String, serde_json::Value)],
) -> AppResult<()> {
    let Some(Some(typed)) = typed_value(patch) else {
        return Ok(());
    };
    if before == Some(typed) || resolve::plain_dir(typed) {
        return Ok(());
    }
    let now = resolve_at(root, project_id, config_dir, home);
    if now.source != resolve::ValueSource::Project
        || now.configured != typed
        || now.state != resolve::State::Unconfirmed
    {
        return Ok(());
    }
    match config_dir {
        Some(dir) => trust::confirm(dir, project_id, root, &now.canonical),
        None => Ok(()),
    }
}

/// The `aiWorkspace.directory` a project's own file names now (read before a write, [`confirm_typed_at`]).
pub fn project_directory(root: &Path) -> Option<String> {
    let mut notices = Vec::new();
    crate::settings::load_project(root, &mut notices)
        .ai_workspace
        .directory
}

/// At project open (D-117, T-M5-03): writes the AI workspace's owner marker when the folder is `ok` and has none,
/// updates a moved project's root in it, and returns the notice for a move, a shared folder or an unusable record
/// (AC-M5-06, AC-M5-07). Creates nothing else; an unconfirmed or unusable AI workspace is not touched.
pub fn open_at(
    root: &Path,
    project_id: &uuid::Uuid,
    config_dir: Option<&Path>,
    home: Option<&Path>,
) -> Option<String> {
    open_with(lock::Locks::global(), root, project_id, config_dir, home)
}

/// [`open_at`] with the lock set `locks`. While another open project holds the AI workspace's lock, its owner record
/// is only read, never rewritten (F-M5-01): a copy of the project (same UUID, another root) opened next to the
/// original would otherwise move the record under the project that holds it; the copy is refused by the lock at its
/// first write anyway.
pub fn open_with(
    locks: &lock::Locks,
    root: &Path,
    project_id: &uuid::Uuid,
    config_dir: Option<&Path>,
    home: Option<&Path>,
) -> Option<String> {
    let status = resolve_at(root, project_id, config_dir, home);
    if lock::held_elsewhere_with(locks, &status, project_id, root).is_some() {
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

/// [`open_at`] with Kodare's config directory and `$HOME`.
pub fn on_open(root: &Path, project_id: &uuid::Uuid) -> Option<String> {
    open_at(
        root,
        project_id,
        crate::paths::config_dir().as_deref(),
        resolve::home().as_deref(),
    )
}

/// "Take ownership" (T-M5-03): the owner record of the AI workspace at `path` — which must be the path the project
/// resolves to now (`Changed` otherwise) — names this project from now on. The project takes the folder's lock
/// first (T-M5-08, H9): while another open project holds it, nothing is changed and the refusal names that project
/// (the user closes it there). Returns the status after it.
pub fn take_ownership_at(
    root: &Path,
    project_id: &uuid::Uuid,
    path: &str,
    config_dir: Option<&Path>,
    home: Option<&Path>,
) -> AppResult<AiwsStatus> {
    take_ownership_with(
        lock::Locks::global(),
        root,
        project_id,
        path,
        config_dir,
        home,
    )
}

/// [`take_ownership_at`] with the lock set `locks`.
pub fn take_ownership_with(
    locks: &lock::Locks,
    root: &Path,
    project_id: &uuid::Uuid,
    path: &str,
    config_dir: Option<&Path>,
    home: Option<&Path>,
) -> AppResult<AiwsStatus> {
    let now = resolve_at(root, project_id, config_dir, home);
    if now.path != path {
        return Err(AppError::Changed(format!(
            "The AI workspace is now {}, not {path}; nothing was changed. Look at it, then try again",
            now.path
        )));
    }
    // Already this project's: nothing to change (not even the lock file).
    if now.owner == Some(marker::Owner::Own) {
        return Ok(status_at(root, project_id, config_dir, home));
    }
    if now.state == resolve::State::Ok && now.owner.is_some() {
        lock::claim_with(locks, &now, project_id, root).map_err(lock::Refusal::into_error)?;
    }
    marker::take_ownership(&now, project_id, root)?;
    let mut after = status_at(root, project_id, config_dir, home);
    after.held_by = lock::held_elsewhere_with(locks, &after, project_id, root);
    Ok(after)
}
