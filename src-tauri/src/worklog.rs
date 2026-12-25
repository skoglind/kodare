//! The worklog's files, created where missing and never written again, and the resume line: Claude
//! Code's first prompt.
//! - Only in an AI workspace that exists already, through its guard and the write gate.
//! - The line names the worklog folder only when every component is a plain name.
//! - It is sent only in a project the user trusts: the worklog is the repository's text, and a
//!   cloned one could be written to steer Claude. Elsewhere it is withheld, and the terminal offers
//!   "Read the worklog".

use std::path::{Component, Path};

use kodare_core::aiws::resolve::KODARE_LAYOUT_VALUE;
use kodare_core::decisions::gate::DECISIONS_DIR;
pub use kodare_core::line::{line_title, MAX_LINE_TITLE};
use kodare_core::project::held;
pub use kodare_core::tasks::{task_in_progress, InProgress};
use kodare_terminals::pty::claude_input::rules::{line_dir, READ};
pub use kodare_terminals::pty::start::Resume;
use serde::Serialize;
use tauri::State;

use crate::agent::AgentId;
use crate::aiws::context::Context;
use crate::aiws::lock::{self, Locks, Refusal};
use crate::aiws::resolve::State as AiwsState;
use crate::error::{AppError, AppResult};
use crate::fs::guard::{resolve_in_root, RootKind};
use crate::fs::read::read_regular;
use crate::fs::relpath;
use crate::managed::templates;
use crate::project::registry::Registry;
use kodare_core::platform::os::Canonical;

pub const WORKLOG_DIR: &str = "worklog";

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorklogInfo {
    /// What `dir` and `created` are relative to.
    pub root: RootKind,
    /// The worklog folder's wire path.
    pub dir: String,
    /// Wire paths of the files this call created.
    pub created: Vec<String>,
    /// The folder as a line for Claude Code names it: relative inside the project, else absolute.
    /// None when not every component is a plain name.
    pub prompt_dir: Option<String>,
}

/// Has Claude read the worklog, report, and ask before any work. `dir` is a plain path.
/// `decisions`: names `kodare-decision list --pending`, so that the agent learns that the protocol
/// exists.
pub fn resume_line(dir: &str, decisions: bool, task: Option<&InProgress>) -> String {
    let pending = if decisions {
        ", and run kodare-decision list --pending for the decisions waiting for me"
    } else {
        ""
    };
    let (task_text, continue_with) = match task {
        Some(t) => {
            let id = &t.id;
            let titled = if t.title.is_empty() {
                String::new()
            } else {
                format!(" (titled \"{}\")", t.title)
            };
            (
                format!(" Your task in progress is {id}{titled}: run kodare-task show {id}."),
                format!(" with {id}"),
            )
        }
        None => (String::new(), String::new()),
    };
    format!(
        "{READ}{dir}/README.md and {dir}/worklog.md (\"Current state\" first) and check that state \
         against the repository{pending}.{task_text} Report it briefly and ask me whether to continue{continue_with} \
         or do something else. Do not start any work until I say so."
    )
}

/// Through the path guard.
fn has_decisions(ctx: &Context) -> bool {
    ctx.base.as_ref().is_some_and(|b| {
        resolve_in_root(&b.root, &b.rel.join(DECISIONS_DIR)).is_ok_and(|p| p.is_dir())
    })
}

/// The worklog is as Kodare made it.
fn nothing_recorded(ctx: &Context) -> bool {
    let seed = templates::WORKLOG_SEED;
    ctx.base.as_ref().is_some_and(|b| {
        read_regular(&b.root, &b.rel.join(seed.rel()), seed.content.len() as u64)
            .is_ok_and(|text| text == seed.content.as_bytes())
    })
}

/// `dir`, relative to the project root, as Claude Code started in `start` finds it; an absolute one
/// is kept. The result holds only `..`, `.` and `dir`'s own plain names. None when `start` is not a
/// relative path below the root.
pub fn dir_from(dir: &str, start: &Path) -> Option<String> {
    let mut from = Vec::new();
    for component in start.components() {
        match component {
            Component::Normal(name) => from.push(name.to_string_lossy()),
            Component::CurDir => {}
            _ => return None,
        }
    }
    Some(line_dir(dir, Some(&from.join("/"))))
}

/// `start` is the terminal's start folder, relative to the project root.
#[derive(Debug, Clone, Copy)]
pub struct ResumeAsk<'a> {
    /// The one that starts.
    pub agent: AgentId,
    pub wanted: bool,
    pub trusted: bool,
    pub start: &'a Path,
}

/// `root` is canonical. A missing or unconfirmed AI workspace gives no line and no notice: there is
/// nothing to resume from yet.
pub fn resume_with(
    locks: &Locks,
    ctx: &Context,
    project_id: &uuid::Uuid,
    root: &Path,
    ask: ResumeAsk<'_>,
) -> Resume {
    if !ask.wanted {
        return Resume::default();
    }
    match line_with(ask.agent, locks, ctx, project_id, root, ask.start) {
        Ok(None) => Resume::default(),
        Err(why) => Resume {
            notice: Some(format!(
                "{} starts without the worklog resume line: {why}",
                ask.agent.name()
            )),
            ..Resume::default()
        },
        Ok(Some(line)) if ask.trusted => Resume {
            prompt: Some(line),
            ..Resume::default()
        },
        Ok(Some(_)) if nothing_recorded(ctx) => Resume::default(),
        Ok(Some(line)) => Resume {
            withheld: Some(line),
            ..Resume::default()
        },
    }
}

/// Whatever the setting and the trust: [`resume_with`] decides what is done with it. None, and
/// nothing created, while the AI workspace is missing or not confirmed; `Err`: why it cannot be
/// named or used.
pub fn line_with(
    agent: AgentId,
    locks: &Locks,
    ctx: &Context,
    project_id: &uuid::Uuid,
    root: &Path,
    start: &Path,
) -> Result<Option<String>, String> {
    if matches!(
        ctx.status.state,
        AiwsState::Missing | AiwsState::Unconfirmed
    ) {
        return Ok(None);
    }
    let prompt_dir = if held::is_held(root) {
        if !has_worklog(ctx) {
            return Ok(None);
        }
        prompt_dir(ctx)
    } else {
        match ensure_with(locks, ctx, project_id, root) {
            Ok(Some(info)) => info.prompt_dir,
            Ok(None) => return Ok(None),
            Err(r) => return Err(r.message()),
        }
    };
    let Some(named) = prompt_dir else {
        let agent = agent.name();
        return Err(format!(
            "the AI workspace's path {} is not made of plain names (letters, digits, '.', '_', '-'), so it is not \
             put into a line for {agent}. Tell {agent} yourself where the worklog is, or use a folder with \
             such a path.",
            ctx.status.path
        ));
    };
    let Some(dir) = dir_from(&named, start) else {
        return Err(format!(
            "its start directory {} is not a folder of the project.",
            start.display()
        ));
    };
    Ok(Some(resume_line(
        &dir,
        has_decisions(ctx),
        task_in_progress(&ctx.status.canonical).as_ref(),
    )))
}

/// For "Read the worklog": built from the AI workspace effective now, as the user may have switched it
/// since the terminal started. The click is the ask, so neither the setting nor the trust is read.
/// `cwd` as `pty_spawn` reported it.
fn resume_anyway_with(
    locks: &Locks,
    ctx: &Context,
    project_id: &uuid::Uuid,
    root: &Path,
    cwd: Option<&str>,
) -> AppResult<String> {
    let (dir, moved) = crate::pty::start::start_dir(root, cwd);
    if moved.is_some() {
        return Err(AppError::Unavailable(format!(
            "The terminal's directory {} is no longer a folder of the project",
            cwd.unwrap_or(".")
        )));
    }
    let start = dir.strip_prefix(root).unwrap_or(Path::new(""));
    match line_with(AgentId::Claude, locks, ctx, project_id, root, start) {
        Ok(Some(line)) => Ok(line),
        Ok(None) => Err(AppError::Unavailable(format!(
            "the AI workspace {} has no worklog now",
            ctx.shown()
        ))),
        Err(why) => Err(AppError::Unavailable(why)),
    }
}

/// With the settings and the trust read now.
pub fn resume_prompt(agent: AgentId, root: &Path, project_id: &uuid::Uuid, start: &Path) -> Resume {
    let config = crate::paths::config_dir();
    let loaded = crate::settings::load(config.as_deref(), Some(root));
    let wanted = loaded.settings.claude.resume_from_worklog;
    if !wanted {
        return Resume::default();
    }
    let trusted = kodare_core::project_trust::is_trusted(config.as_deref(), project_id, root);
    let ctx = crate::aiws::context(root, project_id);
    resume_with(
        Locks::global(),
        &ctx,
        project_id,
        root,
        ResumeAsk {
            agent,
            wanted,
            trusted,
            start,
        },
    )
}

/// `aiws` is relative to the guard root `root`. [`ensure_with`] sets the result's `root` and
/// `prompt_dir`.
pub fn ensure(root: &Path, aiws: &Path) -> AppResult<WorklogInfo> {
    let dir = aiws.join(WORKLOG_DIR);
    crate::fs::ops::ensure_dirs(root, &dir)?;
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

fn prompt_dir(ctx: &Context) -> Option<String> {
    ctx.named().map(|d| format!("{d}/{WORKLOG_DIR}"))
}

fn has(ctx: &Context, name: impl AsRef<Path>) -> bool {
    std::fs::symlink_metadata(ctx.status.canonical.join(name)).is_ok()
}

fn has_worklog(ctx: &Context) -> bool {
    has(ctx, templates::WORKLOG_SEED.rel())
}

/// The project's own `.kodare/` before the user has said yes to the set-up, which makes these.
fn not_set_up(ctx: &Context) -> bool {
    ctx.status.inside_root
        && ctx.status.wire_path.as_deref() == Some(KODARE_LAYOUT_VALUE)
        && !["decisions", "tasks", WORKLOG_DIR]
            .iter()
            .any(|n| has(ctx, n))
}

/// None, and nothing created, while the AI workspace is missing, not confirmed or not set up; an error
/// when it cannot be written or the write gate refuses.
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
        // Nothing is written here; the AI workspace used before is free again.
        locks.release_other(root, &ctx.status.canonical);
        return Ok(None);
    }
    if not_set_up(ctx) || held::is_held(root) {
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
    // Best effort: where `tasks/` came without the task protocol.
    if let Err(e) = crate::tasks::ensure_readme(&ctx.status.canonical) {
        crate::diag_warn!("worklog", "kodare: the tasks README was not written: {e}");
    }
    info.root = base.kind;
    info.prompt_dir = prompt_dir(ctx);
    Ok(Some(info))
}

/// None, and nothing created, also when the owner record names another project: the project's open
/// said so. Another open project holding the AI workspace is an error naming it.
#[tauri::command]
pub async fn worklog_ensure(
    registry: State<'_, Registry>,
    id: String,
) -> AppResult<Option<WorklogInfo>> {
    let root = registry.root(&id)?;
    let project_id = registry.project_id(&id)?;
    crate::proc::blocking(move || {
        let ctx = crate::aiws::context(&root, &project_id);
        match ensure_with(Locks::global(), &ctx, &project_id, &root) {
            Ok(info) => Ok(info),
            Err(Refusal::Owner(_)) => Ok(None),
            Err(r) => Err(r.into_error()),
        }
    })
    .await?
}

/// Named from the AI workspace effective now, not the one of the terminal's start.
#[tauri::command]
pub async fn worklog_resume_line(
    registry: State<'_, Registry>,
    id: String,
    cwd: Option<String>,
) -> AppResult<String> {
    let root = registry.root(&id)?;
    let root = root.canonical().map_err(|e| AppError::io_at(&root, e))?;
    let project_id = registry.project_id(&id)?;
    crate::proc::blocking(move || {
        let ctx = crate::aiws::context(&root, &project_id);
        resume_anyway_with(Locks::global(), &ctx, &project_id, &root, cwd.as_deref())
    })
    .await?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;

    fn root() -> (tempfile::TempDir, PathBuf) {
        let t = tempfile::tempdir().unwrap();
        let r = t.path().canonical().unwrap();
        (t, r)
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
        kodare_core::platform::os::symlink(&outside, r.join("workspace")).unwrap();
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
}
