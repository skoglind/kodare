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
//! worklog folder relative to the terminal's start directory when the AI workspace is inside the project (`..` up
//! from a subfolder, STAB-17), else by its absolute path — only when every component is a plain name (D-122, D-136);
//! otherwise, or when the write gate refuses, Claude Code starts without it and a notice says why. It is sent only in a
//! project the user trusts (D-135; DEC-000013 `resume_trusted`, T-INV-30): elsewhere the line is withheld and the
//! Claude terminal offers "Resume anyway", which asks for the line again (`worklog_resume_line`): named from the AI
//! workspace effective when the user clicks, since it may have been switched while Claude Code ran (TASK-000106).
//! When Claude has a task in progress in the AI workspace's `tasks/` (T-TASK-f) the line names it — its ID, and its title reduced to [`line_title`]'s safe characters, since a task file is untrusted
//! text and the line is put into a shell command — so Claude asks whether to continue it.
//!
//! The worklog's ensure also writes the task protocol `tasks/README.md` where `tasks/` exists without it
//! ([`crate::tasks::ensure_readme`], T-TASK-f), through the same gate.

use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};
use std::time::SystemTime;

use kodare_core::tasks::board;
use kodare_core::tasks::model::{Assignee, TASKS_DIR};
use serde::Serialize;
use tauri::State;

use crate::aiws::context::Context;
use crate::aiws::lock::{self, Locks, Refusal};
use crate::aiws::resolve::State as AiwsState;
use crate::error::{AppError, AppResult};
use crate::fs::guard::{resolve_in_root, resolve_new, shown, RootKind};
use crate::fs::relpath;
use crate::fs::watch::DECISIONS_DIR;
use crate::managed::templates;
use crate::project::registry::Registry;
use kodare_core::platform::os::Canonical;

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

/// The task Claude has in progress, as the resume line names it (T-TASK-f).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InProgress {
    /// `TASK-NNNNNN` (validated: the ID equals the file name).
    pub id: String,
    /// The title as [`line_title`] leaves it; empty when nothing of it is left.
    pub title: String,
}

/// The most characters of a task's title the resume line carries.
pub const MAX_LINE_TITLE: usize = 80;

/// Punctuation a title keeps in the resume line, besides letters, digits and spaces.
const LINE_TITLE_PUNCTUATION: &str = ".,:;-_()/+#&%!?=@";

/// A task's title as the resume line may carry it: the title is untrusted text (a task file can come with a cloned
/// repository), and the line is single-quoted into the shell command that starts Claude Code, where fish reads `\`
/// inside quotes. So only letters, digits, spaces and [`LINE_TITLE_PUNCTUATION`] are kept — no quote, backtick,
/// backslash, `$`, bracket or control/format character; anything else becomes a space — runs of white space are
/// collapsed, and the result is cut to [`MAX_LINE_TITLE`] characters (`...` marks the cut).
pub fn line_title(title: &str) -> String {
    let kept: String = title
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == ' ' || LINE_TITLE_PUNCTUATION.contains(c) {
                c
            } else {
                ' '
            }
        })
        .collect();
    let words = kept.split_whitespace().collect::<Vec<_>>().join(" ");
    if words.chars().count() <= MAX_LINE_TITLE {
        return words;
    }
    let cut: String = words.chars().take(MAX_LINE_TITLE - 3).collect();
    format!("{}...", cut.trim_end())
}

/// The line Claude Code starts with: read the worklog, report and ask before any work (REQ-WLOG-03, D-069). `dir`
/// is a plain path ([`crate::aiws::resolve::plain_path`]). With `decisions` (the AI workspace has a `decisions/`
/// folder) it also names `kodare-decision list --pending`, so that the agent learns the decision protocol exists
/// (T-INV-20). With `task` (Claude's task in progress, T-TASK-f) it names the task, has Claude read it with
/// `kodare-task show`, and asks whether to continue with it — still without starting any work.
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
        "Kodare: read {dir}/README.md and {dir}/worklog.md (\"Current state\" first) and check that state \
         against the repository{pending}.{task_text} Report it briefly and ask me whether to continue{continue_with} \
         or do something else. Do not start any work until I say so."
    )
}

/// Claude's task in progress in the `tasks/` folder of the AI workspace at `aiws` (canonical; read beneath it, no
/// link followed out): the first in the backlog's order when there are several (WIP 1 makes that rare). None when
/// there is no folder, it cannot be read, or Claude has no task in progress.
pub fn task_in_progress(aiws: &Path) -> Option<InProgress> {
    let board = board::derive(aiws, Path::new(TASKS_DIR), SystemTime::now()).ok()?;
    let task = board.in_progress_of(Assignee::Claude).next()?;
    // The board has validated the ID (`TASK-NNNNNN`, the file's name); checked again before it goes into a command.
    let plain = task
        .task
        .id
        .strip_prefix("TASK-")
        .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()));
    plain.then(|| InProgress {
        id: task.task.id.clone(),
        title: line_title(&task.task.title),
    })
}

/// Whether the AI workspace of `ctx` has a `decisions/` folder (through the path guard).
fn has_decisions(ctx: &Context) -> bool {
    ctx.base.as_ref().is_some_and(|b| {
        resolve_in_root(&b.root, &b.rel.join(DECISIONS_DIR)).is_ok_and(|p| p.is_dir())
    })
}

/// The worklog folder `dir` as a Claude Code started in `start` finds it (STAB-17, T-INV-30). `dir` is a line's path
/// ([`Context::named`] plus `/worklog`): absolute, kept as it is, or relative to the project root; `start` is the
/// terminal's start directory relative to the project root (from the canonical start directory; empty for the root).
/// A relative `dir` is made relative to `start`: up (`..`) out of the part of `start` it does not share, then the rest
/// of `dir` — so the result holds only `..`, `.` and `dir`'s own plain names. None when `start` is not a relative
/// path below the root (it has `..` or a root of its own).
pub fn dir_from(dir: &str, start: &Path) -> Option<String> {
    let mut from = Vec::new();
    for component in start.components() {
        match component {
            Component::Normal(name) => from.push(name),
            Component::CurDir => {}
            _ => return None,
        }
    }
    if dir.starts_with('/') {
        return Some(dir.to_owned());
    }
    let target: Vec<&str> = dir.split('/').filter(|p| !p.is_empty()).collect();
    let shared = from
        .iter()
        .zip(&target)
        .take_while(|(a, b)| a.to_str() == Some(**b))
        .count();
    let mut parts = vec![".."; from.len() - shared];
    parts.extend(&target[shared..]);
    Some(if parts.is_empty() {
        ".".into()
    } else {
        parts.join("/")
    })
}

/// The first prompt for a new Claude Code session, and the notice when there is none although there would be one.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Resume {
    pub prompt: Option<String>,
    pub notice: Option<String>,
    /// The resume line Kodare did not send because the user does not trust the project (DEC-000013 `resume_trusted`,
    /// T-INV-30): the Claude terminal offers it with "Resume anyway", which types it under the safe-send rules.
    pub withheld: Option<String>,
}

/// What a new Claude Code session asks of the resume line: whether `claude.resumeFromWorklog` wants one, whether the
/// user trusts the project (D-135), and the terminal's start directory relative to the project root (empty: the root).
#[derive(Debug, Clone, Copy)]
pub struct ResumeAsk<'a> {
    pub wanted: bool,
    pub trusted: bool,
    pub start: &'a Path,
}

impl ResumeAsk<'static> {
    /// Wanted, in a trusted project, for a terminal that starts in the project root.
    pub fn trusted_at_root() -> Self {
        Self {
            wanted: true,
            trusted: true,
            start: Path::new(""),
        }
    }
}

/// The resume line for the project `project_id` at `root` (canonical) whose AI workspace is `ctx`, when `ask.wanted`
/// (`claude.resumeFromWorklog`): only when the AI workspace exists and the write gate lets this project use it (its
/// worklog files are created here when missing, D-118), and only naming a plain path (D-122) — relative to the
/// terminal's start directory `ask.start` when the AI workspace is inside the project (STAB-17). A missing or
/// unconfirmed AI workspace gives no line and no notice (nothing to resume from yet; the trust notice asks).
///
/// In a project the user does not trust (D-135; DEC-000013 `resume_trusted`) the line is not sent: the worklog is the
/// repository's text, and a cloned repository can bring one written to steer Claude (S-A10). The line is `withheld`
/// instead, for the Claude terminal's "Resume anyway".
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
    match line_with(locks, ctx, project_id, root, ask.start) {
        Ok(None) => Resume::default(),
        Err(why) => Resume {
            notice: Some(format!(
                "Claude Code starts without the worklog resume line: {why}"
            )),
            ..Resume::default()
        },
        Ok(Some(line)) if ask.trusted => Resume {
            prompt: Some(line),
            ..Resume::default()
        },
        Ok(Some(line)) => Resume {
            withheld: Some(line),
            ..Resume::default()
        },
    }
}

/// The resume line for the project `project_id` at `root` (canonical) whose AI workspace is `ctx`, for a Claude Code
/// that runs in `start` (relative to the root, empty for the root), whatever the setting and the trust: None, with
/// nothing created, while the AI workspace is missing or not confirmed; why there is none when it cannot be named or
/// the write gate refuses. [`resume_with`] decides what is done with it.
pub fn line_with(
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
    let info = match ensure_with(locks, ctx, project_id, root) {
        Ok(Some(info)) => info,
        Ok(None) => return Ok(None),
        Err(r) => return Err(r.message()),
    };
    let Some(named) = info.prompt_dir else {
        return Err(format!(
            "the AI workspace's path {} is not made of plain names (letters, digits, '.', '_', '-'), so it is not \
             put into a line for Claude Code. Tell Claude Code yourself where the worklog is, or use a folder with \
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

/// The resume line "Resume anyway" types (T-INV-30) into the Claude Code of the project at `root` (canonical) that
/// started in `cwd` (as `pty_spawn` reported it: relative to the root, `.` for the root), built from the AI workspace
/// that is effective now (TASK-000106). The line withheld when the Claude terminal started named the AI workspace of
/// that moment, and the user may have switched it since (a project, global or built-in value). The user's choice is
/// the ask, so neither `claude.resumeFromWorklog` nor the project's trust is read. An error says why there is no line.
pub fn resume_anyway_with(
    locks: &Locks,
    ctx: &Context,
    project_id: &uuid::Uuid,
    root: &Path,
    cwd: Option<&str>,
) -> AppResult<String> {
    let (dir, moved) = crate::pty::commands::start_dir(root, cwd);
    if moved.is_some() {
        return Err(AppError::Unavailable(format!(
            "Claude Code's directory {} is no longer a folder of the project",
            cwd.unwrap_or(".")
        )));
    }
    let start = dir.strip_prefix(root).unwrap_or(Path::new(""));
    match line_with(locks, ctx, project_id, root, start) {
        Ok(Some(line)) => Ok(line),
        Ok(None) => Err(AppError::Unavailable(format!(
            "the AI workspace {} has no worklog now",
            ctx.shown()
        ))),
        Err(why) => Err(AppError::Unavailable(why)),
    }
}

/// [`resume_with`] for a new Claude Code session of the project at `root` (canonical) that starts in `start`
/// (relative to the root, empty for the root), with the settings and the project trust read now.
pub fn resume_prompt(root: &Path, project_id: &uuid::Uuid, start: &Path) -> Resume {
    let config = crate::paths::config_dir();
    let loaded = crate::settings::load(config.as_deref(), Some(root));
    let wanted = loaded.settings.claude.resume_from_worklog;
    if !wanted {
        return Resume::default();
    }
    let trusted = crate::project_trust::is_trusted(config.as_deref(), project_id, root);
    let ctx = crate::aiws::context(root, project_id);
    resume_with(
        Locks::global(),
        &ctx,
        project_id,
        root,
        ResumeAsk {
            wanted,
            trusted,
            start,
        },
    )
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
    // The task protocol where `tasks/` came without it (`kodare-task new`), best effort (T-TASK-f).
    if let Err(e) = crate::tasks::ensure_readme(&ctx.status.canonical) {
        crate::diag_warn!("worklog", "kodare: the tasks README was not written: {e}");
    }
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

/// The resume line for "Resume anyway" in the Claude terminal of the open project `id` that started in `cwd`
/// ([`resume_anyway_with`]): named from the AI workspace that is effective now, not the one of the terminal's start
/// (TASK-000106).
#[tauri::command]
pub async fn worklog_resume_line(
    registry: State<'_, Registry>,
    id: String,
    cwd: Option<String>,
) -> AppResult<String> {
    let root = registry.root(&id)?;
    let root = root.canonical().map_err(|e| AppError::io_at(&root, e))?;
    let project_id = registry.project_id(&id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let ctx = crate::aiws::context(&root, &project_id);
        resume_anyway_with(Locks::global(), &ctx, &project_id, &root, cwd.as_deref())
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
        let r = t.path().canonical().unwrap();
        (t, r)
    }

    #[test]
    fn the_resume_line_names_the_worklog_files() {
        let line = resume_line("workspace/worklog", false, None);
        assert!(line.contains("workspace/worklog/README.md and workspace/worklog/worklog.md"));
        assert!(line.contains("Do not start any work until I say so."));
        assert!(!line.contains("kodare-decision"));
        assert!(!line.contains('\n') && !line.contains('\''));
    }

    #[test]
    fn the_resume_line_names_pending_decisions_when_asked() {
        // T-INV-20: the agent learns that the decision protocol exists; still one short line.
        let line = resume_line("workspace/worklog", true, None);
        assert!(line.contains("workspace/worklog/README.md and workspace/worklog/worklog.md"));
        assert!(
            line.contains("run kodare-decision list --pending"),
            "{line}"
        );
        assert!(line.contains("Do not start any work until I say so."));
        assert!(!line.contains('\n') && !line.contains('\'') && !line.contains('`'));
        assert!(line.len() < resume_line("workspace/worklog", false, None).len() + 80);
    }

    #[test]
    fn the_resume_line_names_the_task_in_progress_but_starts_nothing() {
        // T-TASK-f: the task in progress is named so Claude continues it — after asking (D-069).
        let task = InProgress {
            id: "TASK-000012".into(),
            title: line_title("Terminals keep the user's PATH order"),
        };
        let line = resume_line("workspace/worklog", true, Some(&task));
        assert_eq!(
            line,
            "Kodare: read workspace/worklog/README.md and workspace/worklog/worklog.md (\"Current state\" first) and \
             check that state against the repository, and run kodare-decision list --pending for the decisions \
             waiting for me. Your task in progress is TASK-000012 (titled \"Terminals keep the user s PATH order\"): \
             run kodare-task show TASK-000012. Report it briefly and ask me whether to continue with TASK-000012 or \
             do something else. Do not start any work until I say so."
        );
        assert!(!line.contains('\n') && !line.contains('\'') && !line.contains('`'));
        // A title with nothing left: the ID alone.
        let bare = InProgress {
            id: "TASK-000003".into(),
            title: line_title("\"`$'\\"),
        };
        let line = resume_line("workspace/worklog", false, Some(&bare));
        assert!(
            line.contains(
                "Your task in progress is TASK-000003: run kodare-task show TASK-000003."
            ),
            "{line}"
        );
        assert!(line.contains("continue with TASK-000003 or do something else"));
    }

    #[test]
    fn the_worklog_folder_is_named_from_the_start_directory() {
        // STAB-17: relative to where Claude Code starts; only `..`, `.` and the folder's own names.
        let from = |dir: &str, start: &str| dir_from(dir, Path::new(start));
        assert_eq!(
            from("workspace/worklog", "").as_deref(),
            Some("workspace/worklog")
        );
        assert_eq!(
            from("workspace/worklog", ".").as_deref(),
            Some("workspace/worklog")
        );
        assert_eq!(
            from("workspace/worklog", "src").as_deref(),
            Some("../workspace/worklog")
        );
        assert_eq!(
            from("ai/ws/worklog", "src/a b/c").as_deref(),
            Some("../../../ai/ws/worklog")
        );
        assert_eq!(from("ai/ws/worklog", "ai").as_deref(), Some("ws/worklog"));
        assert_eq!(
            from("ai/ws/worklog", "ai/other").as_deref(),
            Some("../ws/worklog")
        );
        assert_eq!(from("ai/ws/worklog", "ai/ws/worklog").as_deref(), Some("."));
        assert_eq!(
            from("ai/ws/worklog", "ai/ws/worklog/x").as_deref(),
            Some("..")
        );
        // A name is shared only when it is the same name.
        assert_eq!(from("ai/worklog", "aim").as_deref(), Some("../ai/worklog"));
        // An absolute folder stays as it is.
        assert_eq!(
            from("/home/u/ai/worklog", "src").as_deref(),
            Some("/home/u/ai/worklog")
        );
        // A start directory that is not below the root.
        assert_eq!(from("workspace/worklog", "../x"), None);
        assert_eq!(from("workspace/worklog", "/etc"), None);
    }

    #[test]
    fn a_title_keeps_only_safe_characters_and_is_cut() {
        assert_eq!(
            line_title("Fix: the PATH order (BUG-04), 100% #2 & más!"),
            "Fix: the PATH order (BUG-04), 100% #2 & más!"
        );
        // Quotes, backticks, backslashes, $, brackets, format characters and control characters go.
        assert_eq!(
            line_title("Run `rm -rf ~` \\' \"now\" $(id) {x} [y] <z> |a\u{202e}b\u{7}c"),
            "Run rm -rf now (id) x y z a b c"
        );
        assert_eq!(
            line_title("  many   spaces\u{a0}here  "),
            "many spaces here"
        );
        let long = "word ".repeat(40);
        let cut = line_title(&long);
        assert!(cut.chars().count() <= MAX_LINE_TITLE, "{cut}");
        assert!(
            cut.ends_with("...") && cut.starts_with("word word"),
            "{cut}"
        );
        let wide = "å".repeat(200);
        assert_eq!(line_title(&wide).chars().count(), MAX_LINE_TITLE);
    }

    #[test]
    fn the_task_in_progress_is_claudes() {
        let (_t, r) = root();
        assert_eq!(task_in_progress(&r), None, "no tasks folder");
        let tasks = r.join("tasks");
        fs::create_dir(&tasks).unwrap();
        let task = |id: &str, status: &str, assignee: &str, title: &str| {
            fs::write(
                tasks.join(format!("{id}.md")),
                format!(
                    "---\nschema_version: 1\nid: {id}\ntitle: {title}\nstatus: {status}\n\
                     created_at: 2026-11-29T15:10:00+01:00\nupdated_at: 2026-11-29T15:10:00+01:00\n\
                     created_by: user\nassignee: {assignee}\nlabels: []\nblocked_reason: null\nrefs: []\n---\n\n\
                     ## Description\n\nx\n"
                ),
            )
            .unwrap();
        };
        task("TASK-000001", "todo", "claude", "Waiting");
        task("TASK-000002", "in_progress", "user", "The user's own");
        assert_eq!(task_in_progress(&r), None, "only the user's is in progress");
        task("TASK-000003", "in_progress", "claude", "Keep `PATH` order");
        assert_eq!(
            task_in_progress(&r),
            Some(InProgress {
                id: "TASK-000003".into(),
                title: "Keep PATH order".into()
            })
        );
        // A tasks link out of the AI workspace is not followed.
        let (_o, outside) = root();
        fs::rename(&tasks, outside.join("tasks")).unwrap();
        kodare_core::platform::os::symlink(outside.join("tasks"), &tasks).unwrap();
        assert_eq!(task_in_progress(&r), None);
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
        assert!(readme.starts_with("<!-- Kodare template worklog-README v4."));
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
        kodare_core::platform::os::symlink(&outside, r.join("out")).unwrap();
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
        kodare_core::platform::os::symlink(
            outside.join("x"),
            r.join("workspace/worklog/worklog.md"),
        )
        .unwrap();
        let info = ensure(&r, Path::new("workspace")).unwrap();
        assert_eq!(info.created, vec!["workspace/worklog/README.md"]);
        assert!(!outside.join("x").exists());
    }
}
