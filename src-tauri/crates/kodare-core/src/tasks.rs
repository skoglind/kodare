//! Tasks: a project's own task list as plain files in its AI workspace — a
//! visualisation of Claude Code's work. Claude creates tasks and moves them through the statuses with `kodare-task`;
//! the user orders the backlog and can change any task in Kodare. Shared by the app (`kodare_lib::tasks`) and the
//! `kodare-task` binary.
//!
//! - `<aiws>/tasks/TASK-NNNNNN.md`: one task, YAML front matter and a Markdown body ([`model`], [`file`]).
//! - `<aiws>/tasks/backlog.yaml`: the order only ([`backlog`]).
//! - `<aiws>/tasks/README.md`: the protocol for agents, written by Kodare.
//!
//! - `<aiws>/tasks/archive/<year>/TASK-NNNNNN.md`: archived done tasks, read-only ([`archive`]).
//! - `<aiws>/tasks/deleted.yaml`: the IDs of deleted tasks, never used again ([`archive`]).
//!
//! [`board`] derives a folder's state; [`folder`] holds the write gates and the atomic writes; [`ops`] the changes;
//! [`rules`] what the user lets Claude Code do.

pub mod archive;
pub mod backlog;
pub mod board;
pub mod file;
pub mod folder;
pub mod model;
pub mod ops;
pub mod rules;

/// The names of the parallel agents a project can have: each works in a Git worktree of its own and is called by that folder's
/// name. A name made up is thus none, and no agent can be told by its environment: Claude Code gives its agents the main
/// session's, and may start their commands in another agent's folder.
pub fn agents_of(root: &std::path::Path) -> Vec<String> {
    let names = crate::gitdir::other_worktrees(root).into_iter();
    names
        .filter_map(|tree| Some(tree.file_name()?.to_str()?.to_owned()))
        .filter(|name| model::is_agent_name(name))
        .collect()
}

/// The task Claude has in progress.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InProgress {
    /// Validated: the ID equals the file name.
    pub id: String,
    /// As [`crate::line::line_title`] leaves it; may be empty.
    pub title: String,
}

/// The first in the backlog's order; `aiws` is canonical, and no link is followed out of it.
pub fn task_in_progress(aiws: &std::path::Path) -> Option<InProgress> {
    let board = board::derive(
        aiws,
        std::path::Path::new(model::TASKS_DIR),
        std::time::SystemTime::now(),
    )
    .ok()?;
    let task = board.in_progress_of(model::Assignee::Claude).next()?;
    // The board has validated the ID; checked again before it goes into a command.
    let plain = task
        .task
        .id
        .strip_prefix("TASK-")
        .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()));
    plain.then(|| InProgress {
        id: task.task.id.clone(),
        title: crate::line::line_title(&task.task.title),
    })
}
