//! The rolling worklog (REQ-WLOG-01, -02; T-M4-15, D-063): `<aiws>/worklog/README.md` states the rules for AI
//! agents and `<aiws>/worklog/worklog.md` is the log itself. Both come from the template registry
//! ([`crate::managed::templates`], T-M5-05) and are created when missing and never written again: creation is
//! exclusive (`O_CREAT | O_EXCL`, which also refuses a link in the name's place), so an existing file — the user's
//! or Claude's — is never touched, not even when the template's version changes.
//!
//! Only in an AI workspace that exists already (D-118, T-M5-04, AC-M5-04): opening a project or starting Claude never
//! creates the AI workspace folder itself. Without one there is no worklog and no resume line; the AI workspace is
//! created by the user's "Create" (`aiws_create`).
//!
//! The AI workspace is the resolver's ([`crate::aiws::context`], T-M5-06): inside the project or outside it (then
//! addressed under its own root, `root: "aiWorkspace"`, T-M5-02). Every step goes through the path guard of that
//! root, so nothing is written outside the AI workspace, not through a link either. Kodare writes there only through
//! the write gate ([`crate::aiws::lock`], H9): this project owns the AI workspace (or nobody does yet) and holds its
//! lock.
//!
//! The resume line (REQ-WLOG-03, D-069) is Claude Code's first prompt when Kodare starts it (`claude "<line>"`):
//! Claude Code shows it once it is ready, after its own trust question, so nothing is typed into a dialog. It names the
//! worklog folder relative to the project root when the AI workspace is inside it, else by its absolute path — only
//! when every component is a plain name (D-122, D-136); otherwise, or when the write gate refuses, Claude Code starts
//! without it and a notice says why.

use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::State;

use crate::aiws::context::Context;
use crate::aiws::lock::{self, Locks, Refusal};
use crate::aiws::resolve::State as AiwsState;
use crate::error::{AppError, AppResult};
use crate::fs::guard::{resolve_in_root, resolve_new, shown, RootKind};
use crate::fs::relpath;
use crate::managed::templates;
use crate::project::registry::Registry;

pub const WORKLOG_DIR: &str = "worklog";
pub const WORKLOG_NAME: &str = "worklog.md";

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorklogInfo {
    /// The root `dir` and `created` are relative to: the project's, or the AI workspace's outside it (D-114).
    pub root: RootKind,
    /// Wire path of the worklog folder under `root` (`workspace/worklog`; `worklog` outside the project).
    pub dir: String,
    /// Wire paths of the files created by this call (empty when both existed).
    pub created: Vec<String>,
    /// The worklog folder as a line for Claude Code names it (the save line): relative to the project root inside
    /// it, else absolute; None when not every component is a plain name (then no line names it, D-122).
    pub prompt_dir: Option<String>,
}

/// The line Claude Code starts with: read the worklog, report and ask before any work (REQ-WLOG-03, D-069). `dir`
/// is a plain path ([`crate::aiws::resolve::plain_path`]).
pub fn resume_line(dir: &str) -> String {
    format!(
        "Kodare: read {dir}/README.md and {dir}/worklog.md (\"Current state\" first) and check that state \
         against the repository. Report it briefly and ask me whether to continue or do something else. Do not \
         start any work until I say so."
    )
}

/// The first prompt for a new Claude Code session, and the notice when there is none although there would be one.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Resume {
    pub prompt: Option<String>,
    pub notice: Option<String>,
}

/// The resume line for the project `project_id` at `root` (canonical) whose AI workspace is `ctx`, when `wanted`
/// (`claude.resumeFromWorklog`): only when the AI workspace exists and the write gate lets this project use it (its
/// worklog files are created here when missing, D-118), and only naming a plain path (D-122). A missing or
/// unconfirmed AI workspace gives no line and no notice (nothing to resume from yet; the trust notice asks).
pub fn resume_with(
    locks: &Locks,
    ctx: &Context,
    project_id: &uuid::Uuid,
    root: &Path,
    wanted: bool,
) -> Resume {
    if !wanted
        || matches!(
            ctx.status.state,
            AiwsState::Missing | AiwsState::Unconfirmed
        )
    {
        return Resume::default();
    }
    let without = |why: String| Resume {
        prompt: None,
        notice: Some(format!(
            "Claude Code starts without the worklog resume line: {why}"
        )),
    };
    let info = match ensure_with(locks, ctx, project_id, root) {
        Ok(Some(info)) => info,
        Ok(None) => return Resume::default(),
        Err(r) => return without(r.message()),
    };
    match info.prompt_dir {
        Some(dir) => Resume {
            prompt: Some(resume_line(&dir)),
            notice: None,
        },
        None => without(format!(
            "the AI workspace's path {} is not made of plain names (letters, digits, '.', '_', '-'), so it is not \
             put into a line for Claude Code. Tell Claude Code yourself where the worklog is, or use a folder with \
             such a path.",
            ctx.status.path
        )),
    }
}

/// [`resume_with`] for a new Claude Code session of the project at `root`, with the settings read now.
pub fn resume_prompt(root: &Path, project_id: &uuid::Uuid) -> Resume {
    let loaded = crate::settings::load(crate::paths::config_dir().as_deref(), Some(root));
    let wanted = loaded.settings.claude.resume_from_worklog;
    if !wanted {
        return Resume::default();
    }
    let ctx = crate::aiws::context(root, project_id);
    resume_with(Locks::global(), &ctx, project_id, root, wanted)
}

/// Creates the folders of `rel` that are missing, one by one through the guard (also the AI workspace's own, by
/// `aiws_create`, T-M5-04).
pub(crate) fn ensure_dirs(root: &Path, rel: &Path) -> AppResult<()> {
    let mut done = PathBuf::new();
    for component in rel.components() {
        let name = component.as_os_str();
        let next = done.join(name);
        match resolve_in_root(root, &next) {
            Ok(path) if path.is_dir() => {}
            Ok(_) => return Err(AppError::NotADirectory(shown(&next))),
            Err(AppError::NotFound(_)) => {
                let name = name.to_str().ok_or_else(|| {
                    AppError::Invalid(format!("{}: not a UTF-8 name", shown(&next)))
                })?;
                let path = resolve_new(root, &done, name)?;
                match crate::fs::beneath::mkdir(root, &path, 0o777) {
                    Ok(()) => {}
                    // Created meanwhile (another window, Claude): fine if it is a folder inside the root.
                    Err(e) if e.kind() == ErrorKind::AlreadyExists => {
                        if !resolve_in_root(root, &next)?.is_dir() {
                            return Err(AppError::NotADirectory(shown(&next)));
                        }
                    }
                    Err(e) if crate::fs::beneath::is_escape(&e) => {
                        return Err(AppError::OutsideRoot(shown(&next)))
                    }
                    Err(e) => return Err(AppError::Io(format!("{}: {e}", shown(&next)))),
                }
            }
            Err(e) => return Err(e),
        }
        done = next;
    }
    Ok(())
}

/// Creates `<aiws>/worklog/` with `README.md` and `worklog.md` where missing (REQ-WLOG-02); `aiws` is relative to
/// the guard root `root` (empty: the root is the AI workspace). The result's `root` is the project's and its
/// `prompt_dir` None: [`ensure_with`] sets both.
pub fn ensure(root: &Path, aiws: &Path) -> AppResult<WorklogInfo> {
    let dir = aiws.join(WORKLOG_DIR);
    ensure_dirs(root, &dir)?;
    let mut created = Vec::new();
    for template in [templates::WORKLOG_README, templates::WORKLOG_SEED] {
        if templates::create_in(root, aiws, &template)? {
            created.push(relpath::encode(&aiws.join(template.rel())));
        }
    }
    Ok(WorklogInfo {
        root: RootKind::Project,
        dir: relpath::encode(&dir),
        created,
        prompt_dir: None,
    })
}

/// [`ensure`] when the AI workspace `aiws` exists (D-118); None, with nothing created, when it does not. Anything
/// else in its place is an error, as with [`ensure`].
pub fn ensure_existing(root: &Path, aiws: &Path) -> AppResult<Option<WorklogInfo>> {
    match resolve_in_root(root, aiws) {
        Ok(path) if path.is_dir() => ensure(root, aiws).map(Some),
        Ok(_) => Err(AppError::NotADirectory(shown(aiws))),
        Err(AppError::NotFound(_)) => Ok(None),
        Err(e) => Err(e),
    }
}

/// The worklog of the project `project_id` at `root` (canonical) in its AI workspace `ctx`, its files created where
/// missing: None, with nothing created, while the AI workspace is missing (D-118) or not confirmed (D-112); the
/// refusal when it cannot be written or the write gate refuses ([`lock::gate_with`], H9). Writes the owner record
/// where D-117 says so (through the gate).
pub fn ensure_with(
    locks: &Locks,
    ctx: &Context,
    project_id: &uuid::Uuid,
    root: &Path,
) -> Result<Option<WorklogInfo>, Refusal> {
    if matches!(
        ctx.status.state,
        AiwsState::Missing | AiwsState::Unconfirmed
    ) {
        // Nothing is written here; the AI workspace used before is free again (F-M5-02).
        locks.release_other(root, &ctx.status.canonical);
        return Ok(None);
    }
    lock::gate_with(locks, &ctx.status, project_id, root)?;
    let base = ctx.base.as_ref().ok_or_else(|| {
        Refusal::State(AppError::Unavailable(format!(
            "the AI workspace {} cannot be opened",
            ctx.status.path
        )))
    })?;
    let mut info = ensure(&base.root, &base.rel).map_err(Refusal::State)?;
    info.root = base.kind;
    info.prompt_dir = ctx.named().map(|d| format!("{d}/{WORKLOG_DIR}"));
    Ok(Some(info))
}

/// Creates the project's worklog files where missing (on project open, T-M4-15, and again when its AI workspace
/// changed, T-M5-06), only when its AI workspace exists (D-118): None, with nothing created, otherwise — also when
/// its owner record names another project (the project open said so, AC-M5-06). Another open project holding the
/// AI workspace is an error naming it (H9).
#[tauri::command]
pub async fn worklog_ensure(
    registry: State<'_, Registry>,
    id: String,
) -> AppResult<Option<WorklogInfo>> {
    let root = registry.root(&id)?;
    let project_id = registry.project_id(&id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let ctx = crate::aiws::context(&root, &project_id);
        match ensure_with(Locks::global(), &ctx, &project_id, &root) {
            Ok(info) => Ok(info),
            Err(Refusal::Owner(_)) => Ok(None),
            Err(r) => Err(r.into_error()),
        }
    })
    .await
    .map_err(|e| AppError::Io(format!("worklog: {e}")))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn root() -> (tempfile::TempDir, PathBuf) {
        let t = tempfile::tempdir().unwrap();
        let r = t.path().canonicalize().unwrap();
        (t, r)
    }

    #[test]
    fn the_resume_line_names_the_worklog_files() {
        let line = resume_line("workspace/worklog");
        assert!(line.contains("workspace/worklog/README.md and workspace/worklog/worklog.md"));
        assert!(line.contains("Do not start any work until I say so."));
        assert!(!line.contains('\n') && !line.contains('\''));
    }

    #[test]
    fn creates_folders_readme_and_worklog() {
        let (_t, r) = root();
        let info = ensure(&r, Path::new("ai/ws")).unwrap();
        assert_eq!(info.dir, "ai/ws/worklog");
        assert_eq!(
            info.created,
            vec!["ai/ws/worklog/README.md", "ai/ws/worklog/worklog.md"]
        );
        let readme = fs::read_to_string(r.join("ai/ws/worklog/README.md")).unwrap();
        assert!(readme.starts_with("<!-- Kodare template worklog-README v3."));
        let log = fs::read_to_string(r.join("ai/ws/worklog/worklog.md")).unwrap();
        assert!(log.contains("## Current state"));
    }

    #[test]
    fn never_rewrites_existing_files() {
        let (_t, r) = root();
        fs::create_dir_all(r.join("workspace/worklog")).unwrap();
        fs::write(r.join("workspace/worklog/worklog.md"), "mine").unwrap();
        let info = ensure(&r, Path::new("workspace")).unwrap();
        assert_eq!(info.created, vec!["workspace/worklog/README.md"]);
        assert_eq!(
            fs::read_to_string(r.join("workspace/worklog/worklog.md")).unwrap(),
            "mine"
        );
        fs::write(r.join("workspace/worklog/README.md"), "edited").unwrap();
        let again = ensure(&r, Path::new("workspace")).unwrap();
        assert!(again.created.is_empty());
        assert_eq!(
            fs::read_to_string(r.join("workspace/worklog/README.md")).unwrap(),
            "edited"
        );
    }

    #[test]
    fn refuses_links_leading_out_and_files_in_the_way() {
        let (_t, r) = root();
        let (_o, outside) = root();
        std::os::unix::fs::symlink(&outside, r.join("workspace")).unwrap();
        assert!(matches!(
            ensure(&r, Path::new("workspace")),
            Err(AppError::OutsideRoot(_))
        ));
        assert!(fs::read_dir(&outside).unwrap().next().is_none());

        let (_t2, r2) = root();
        fs::write(r2.join("workspace"), "a file").unwrap();
        assert!(matches!(
            ensure(&r2, Path::new("workspace")),
            Err(AppError::NotADirectory(_))
        ));
    }

    #[test]
    fn nothing_is_created_without_an_existing_ai_workspace() {
        // D-118, AC-M5-04.
        let (_t, r) = root();
        assert_eq!(ensure_existing(&r, Path::new("workspace")).unwrap(), None);
        assert_eq!(ensure_existing(&r, Path::new("ai/ws")).unwrap(), None);
        assert!(fs::read_dir(&r).unwrap().next().is_none());

        fs::create_dir(r.join("workspace")).unwrap();
        let info = ensure_existing(&r, Path::new("workspace"))
            .unwrap()
            .unwrap();
        assert_eq!(info.dir, "workspace/worklog");
        assert_eq!(info.created.len(), 2);

        fs::write(r.join("file"), "").unwrap();
        assert!(matches!(
            ensure_existing(&r, Path::new("file")),
            Err(AppError::NotADirectory(_))
        ));
        let (_o, outside) = root();
        std::os::unix::fs::symlink(&outside, r.join("out")).unwrap();
        assert!(matches!(
            ensure_existing(&r, Path::new("out")),
            Err(AppError::OutsideRoot(_))
        ));
        assert!(fs::read_dir(&outside).unwrap().next().is_none());
    }

    #[test]
    fn a_dangling_link_in_the_file_name_is_not_followed() {
        let (_t, r) = root();
        let (_o, outside) = root();
        fs::create_dir_all(r.join("workspace/worklog")).unwrap();
        std::os::unix::fs::symlink(outside.join("x"), r.join("workspace/worklog/worklog.md"))
            .unwrap();
        let info = ensure(&r, Path::new("workspace")).unwrap();
        assert_eq!(info.created, vec!["workspace/worklog/README.md"]);
        assert!(!outside.join("x").exists());
    }
}
