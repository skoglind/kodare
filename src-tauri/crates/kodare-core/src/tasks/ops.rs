//! Changing tasks (T-TASK-a, D-200, DEC-000018): the transitions Claude Code makes with `kodare-task` and the
//! user's changes in Kodare, each logged in the task's `## Log`, under the folder's lock ([`Folder::lock`]).
//!
//! Claude's commands ([`Change`]): `start` todo → in_progress (refused while the same agent already has a task in
//! progress: WIP 1), `review` in_progress → in_review with a summary, `giveback` in_progress → todo with a reason,
//! `block` → blocked with a reason (todo, in_progress, in_review), `unblock` → the status before, `done` → done
//! (optionally with a summary), `note`. The user moves a task to any status ([`Change::Set`]), edits its fields with
//! the version read ([`edit`], refused when the file changed since), comments, creates ([`create`]) and orders the
//! backlog ([`reorder`]: only `backlog.yaml` is written).
//!
//! A done task leaves the order; a task leaving done comes back at the bottom. Every written file is validated before
//! it is written, and read back as the same task (so no text can smuggle in a section heading of its own).

use std::time::SystemTime;

use super::archive::{self, ArchiveReport, Archived};
use super::backlog::{self, Position};
use super::board::{Board, FileStatus, TaskState};
use super::file::{
    emit, is_label, is_ref, validate_task, Draft, MAX_LABELS, MAX_LOG_TEXT, MAX_REASON, MAX_REFS,
    MAX_TEXT_BYTES, MAX_TITLE,
};
use super::folder::{Folder, Locked};
use super::model::{
    file_name, id_of, is_task_id, Actor, Assignee, LogEntry, Stamp, Status, Task, BACKLOG_FILE,
    MAX_NUMBER, SCHEMA_VERSION,
};
use crate::decisions::create::CreateError;
use crate::decisions::validate::{control_char, sha256_hex, Problem};

/// Why a change was not made; nothing was written then.
#[derive(Debug, thiserror::Error)]
pub enum TaskError {
    /// No such task.
    #[error("{0} does not exist")]
    NotFound(String),
    /// Not allowed now (the status, WIP 1, a bad text): the sentence says why.
    #[error("{0}")]
    Refused(String),
    /// The task changed since it was read.
    #[error("{0}")]
    Changed(String),
    /// The result would not be a valid task file.
    #[error("the task would not be valid: {}", problems_text(.0))]
    Invalid(Vec<Problem>),
    #[error("{0}")]
    Io(String),
}

fn problems_text(problems: &[Problem]) -> String {
    problems
        .iter()
        .map(ToString::to_string)
        .collect::<Vec<_>>()
        .join("; ")
}

/// A status change or a note.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Change {
    Start,
    Review {
        summary: String,
    },
    GiveBack {
        reason: String,
    },
    Block {
        reason: String,
    },
    Unblock,
    Done {
        summary: Option<String>,
    },
    Note {
        text: String,
    },
    /// The user's move to any status (Kodare); a reason is needed for `blocked`, optional otherwise.
    Set {
        status: Status,
        reason: Option<String>,
    },
}

/// The user's edit of a task's fields in Kodare; `None` leaves a field as it is.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Edit {
    pub title: Option<String>,
    pub assignee: Option<Assignee>,
    pub labels: Option<Vec<String>>,
    pub refs: Option<Vec<String>>,
    /// Only while the task is blocked.
    pub blocked_reason: Option<String>,
    pub description: Option<String>,
    pub done_when: Option<String>,
}

/// What a change does to the backlog's order.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Effect {
    None,
    /// Done: out of the order.
    Leave,
    /// Out of done: back at the bottom.
    Join,
}

fn io(e: impl ToString) -> TaskError {
    TaskError::Io(e.to_string())
}

/// `text` as one log line: line breaks as spaces, trimmed; not empty, no control character, at most `max` characters.
pub fn one_line(text: &str, what: &str, max: usize) -> Result<String, TaskError> {
    let line = text
        .split(['\n', '\r'])
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    if line.is_empty() {
        return Err(TaskError::Refused(format!("{what} is empty")));
    }
    if control_char(&line) {
        return Err(TaskError::Refused(format!(
            "{what} contains a control character"
        )));
    }
    if line.chars().count() > max {
        return Err(TaskError::Refused(format!(
            "{what} is longer than {max} characters"
        )));
    }
    Ok(line)
}

/// A Markdown text for the description or the done-when list: CRLF as LF, blank lines around it trimmed.
fn markdown(text: &str, what: &str) -> Result<String, TaskError> {
    let text = text.replace("\r\n", "\n");
    let lines: Vec<&str> = text.split('\n').collect();
    let first = lines.iter().position(|l| !l.trim().is_empty());
    let last = lines.iter().rposition(|l| !l.trim().is_empty());
    let text = match (first, last) {
        (Some(a), Some(b)) => lines[a..=b].join("\n"),
        _ => String::new(),
    };
    if control_char(&text) {
        return Err(TaskError::Refused(format!(
            "{what} contains a control character (only tab and line breaks are allowed)"
        )));
    }
    if text.len() > MAX_TEXT_BYTES {
        return Err(TaskError::Refused(format!(
            "{what} is longer than {} KiB",
            MAX_TEXT_BYTES / 1024
        )));
    }
    Ok(text)
}

fn log(task: &mut Task, by: Actor, at: &Stamp, text: String) {
    task.log.push(LogEntry {
        at: Some(at.log.clone()),
        by: Some(by.as_str().to_owned()),
        text,
    });
    task.updated_at = at.rfc3339.clone();
}

fn with_reason(text: &str, reason: Option<&str>) -> String {
    match reason {
        Some(r) => format!("{text} — {r}"),
        None => format!("{text}."),
    }
}

fn not_from(task: &Task, what: &str, want: &str) -> TaskError {
    TaskError::Refused(format!(
        "{} is {} ({}); {what} works on a task that is {want}",
        task.id,
        task.status.as_str(),
        task.status.label()
    ))
}

/// The WIP 1 rule: `who` has no other task in progress.
fn wip(board: &Board, id: &str, who: Assignee) -> Result<(), TaskError> {
    match board.in_progress_of(who).find(|t| t.task.id != id) {
        Some(other) => Err(TaskError::Refused(format!(
            "{} is already in progress for {} (\"{}\"): finish it (review / done), give it back or block it before \
             starting another (one task in progress per agent)",
            other.task.id,
            who.as_str(),
            other.task.title
        ))),
        None => Ok(()),
    }
}

/// Applies `change` by `by` at `at` to `task` (the board is the folder's state, for WIP 1).
fn apply(
    task: &mut Task,
    change: &Change,
    by: Actor,
    board: &Board,
    at: &Stamp,
) -> Result<Effect, TaskError> {
    let reason = |r: &str, what: &str| one_line(r, what, MAX_LOG_TEXT);
    let effect = match change {
        Change::Start => {
            if task.status != Status::Todo {
                return Err(not_from(task, "start", "todo"));
            }
            wip(board, &task.id, by.assignee())?;
            task.status = Status::InProgress;
            task.assignee = by.assignee();
            log(task, by, at, "started.".into());
            Effect::None
        }
        Change::Review { summary } => {
            if task.status != Status::InProgress {
                return Err(not_from(task, "review", "in_progress"));
            }
            let summary = reason(summary, "the summary")?;
            task.status = Status::InReview;
            log(task, by, at, format!("in review — {summary}"));
            Effect::None
        }
        Change::GiveBack { reason: r } => {
            if task.status != Status::InProgress {
                return Err(not_from(task, "giveback", "in_progress"));
            }
            let r = reason(r, "the reason")?;
            task.status = Status::Todo;
            log(task, by, at, format!("gave back — {r}"));
            Effect::None
        }
        Change::Block { reason: r } => {
            if matches!(task.status, Status::Blocked | Status::Done) {
                return Err(not_from(task, "block", "todo, in_progress or in_review"));
            }
            let r = one_line(r, "the reason", MAX_REASON)?;
            task.blocked_from = Some(task.status);
            task.status = Status::Blocked;
            task.blocked_reason = Some(r.clone());
            log(task, by, at, format!("blocked — {r}"));
            Effect::None
        }
        Change::Unblock => {
            if task.status != Status::Blocked {
                return Err(not_from(task, "unblock", "blocked"));
            }
            let back = task.blocked_from.unwrap_or(Status::Todo);
            if back == Status::InProgress {
                wip(board, &task.id, task.assignee)?;
            }
            task.status = back;
            task.blocked_reason = None;
            task.blocked_from = None;
            log(task, by, at, format!("unblocked ({}).", back.label()));
            Effect::None
        }
        Change::Done { summary } => {
            if task.status == Status::Done {
                return Err(not_from(task, "done", "not done yet"));
            }
            let summary = summary
                .as_deref()
                .map(|s| reason(s, "the summary"))
                .transpose()?;
            task.status = Status::Done;
            task.blocked_reason = None;
            task.blocked_from = None;
            log(task, by, at, with_reason("done", summary.as_deref()));
            Effect::Leave
        }
        Change::Note { text } => {
            let text = reason(text, "the note")?;
            log(task, by, at, text);
            Effect::None
        }
        Change::Set { status, reason: r } => {
            let from = task.status;
            if *status == from {
                return Err(TaskError::Refused(format!(
                    "{} is {} already",
                    task.id,
                    status.label()
                )));
            }
            let r = r
                .as_deref()
                .filter(|r| !r.trim().is_empty())
                .map(|r| one_line(r, "the reason", MAX_REASON))
                .transpose()?;
            if *status == Status::Blocked {
                let Some(r) = &r else {
                    return Err(TaskError::Refused("a blocked task needs its reason".into()));
                };
                task.blocked_reason = Some(r.clone());
                task.blocked_from = Some(if from == Status::Done {
                    Status::Todo
                } else {
                    from
                });
            } else {
                task.blocked_reason = None;
                task.blocked_from = None;
            }
            task.status = *status;
            log(
                task,
                by,
                at,
                with_reason(&format!("moved to {}", status.label()), r.as_deref()),
            );
            match (from, *status) {
                (_, Status::Done) => Effect::Leave,
                (Status::Done, _) => Effect::Join,
                _ => Effect::None,
            }
        }
    };
    Ok(effect)
}

/// The task's bytes, checked: valid, and read back as exactly this task.
fn bytes_of(task: &Task) -> Result<Vec<u8>, TaskError> {
    let text = emit(task);
    let back = validate_task(&file_name(&task.id), text.as_bytes()).map_err(TaskError::Invalid)?;
    if back != *task {
        return Err(TaskError::Refused(
            "the text would change the task's sections: a line starting with \"## \" in the description or the \
             done-when list starts a section of its own (use ### or deeper)"
                .into(),
        ));
    }
    Ok(text.into_bytes())
}

/// The task `id` of the folder's state, or why not.
fn find<'a>(board: &'a Board, id: &str) -> Result<&'a TaskState, TaskError> {
    if !is_task_id(id) {
        return Err(TaskError::Refused(format!(
            "{id} is not a task ID (TASK- and six digits)"
        )));
    }
    if let Some(t) = board.task(id) {
        return Ok(t);
    }
    match board.files.iter().find(|f| f.name == file_name(id)) {
        Some(f) => Err(TaskError::Refused(format!(
            "{} is {}: fix the file first (kodare-task validate){}",
            f.name,
            match f.status {
                FileStatus::Invalid => "invalid",
                FileStatus::Incomplete => "being written",
                FileStatus::Unreadable => "unreadable",
            },
            f.problems
                .first()
                .map(|p| format!(" — {p}"))
                .unwrap_or_default()
        ))),
        None => Err(TaskError::NotFound(id.to_owned())),
    }
}

/// Writes `backlog.yaml` with `order`.
fn write_order(locked: &Locked<'_>, order: &[String]) -> Result<(), TaskError> {
    locked
        .replace(BACKLOG_FILE, backlog::emit(order).as_bytes())
        .map_err(io)
}

/// The order after `effect` on task `id`.
fn order_after(board: &Board, id: &str, effect: Effect) -> Option<Vec<String>> {
    match effect {
        Effect::None => None,
        Effect::Leave => Some(board.order.iter().filter(|o| *o != id).cloned().collect()),
        Effect::Join => {
            let mut order: Vec<String> = board.order.iter().filter(|o| *o != id).cloned().collect();
            order.push(id.to_owned());
            Some(order)
        }
    }
}

/// The written task as the folder now holds it.
fn written(task: Task, bytes: &[u8]) -> TaskState {
    TaskState {
        file: file_name(&task.id),
        sha256: sha256_hex(bytes),
        task,
    }
}

/// Applies `change` by `by` to task `id` in `folder` at `now`; answers the task as written.
pub fn change(
    folder: &Folder,
    id: &str,
    change: &Change,
    by: Actor,
    now: SystemTime,
) -> Result<TaskState, TaskError> {
    let locked = folder.lock().map_err(io)?;
    let board = locked.board(now).map_err(io)?;
    let mut task = find(&board, id)?.task.clone();
    let effect = apply(&mut task, change, by, &board, &Stamp::local(now))?;
    let bytes = bytes_of(&task)?;
    locked.replace(&file_name(id), &bytes).map_err(io)?;
    if let Some(order) = order_after(&board, id, effect) {
        write_order(&locked, &order)?;
    }
    Ok(written(task, &bytes))
}

/// The user's edit of task `id` in `folder`, refused with [`TaskError::Changed`] unless the file is still the one
/// whose SHA-256 is `expected_sha256` (what the edit started from).
pub fn edit(
    folder: &Folder,
    id: &str,
    expected_sha256: &str,
    edit: &Edit,
    by: Actor,
    now: SystemTime,
) -> Result<TaskState, TaskError> {
    let locked = folder.lock().map_err(io)?;
    let board = locked.board(now).map_err(io)?;
    let state = find(&board, id)?;
    if !state.sha256.eq_ignore_ascii_case(expected_sha256) {
        return Err(TaskError::Changed(format!(
            "{id} changed since it was opened (Claude or another window wrote it); nothing was written — look at the \
             new version and edit again"
        )));
    }
    let mut task = state.task.clone();
    let mut fields: Vec<&str> = Vec::new();
    if let Some(title) = &edit.title {
        let title = one_line(title, "the title", MAX_TITLE)?;
        if title != task.title {
            task.title = title;
            fields.push("title");
        }
    }
    if let Some(a) = edit.assignee.filter(|a| *a != task.assignee) {
        task.assignee = a;
        fields.push("assignee");
    }
    let list = |items: &[String], ok: fn(&str) -> bool, max: usize, what: &str| {
        let mut out: Vec<String> = Vec::new();
        for item in items {
            let item = item.trim().to_owned();
            if !ok(&item) {
                return Err(TaskError::Refused(format!("\"{item}\" is not {what}")));
            }
            if !out.contains(&item) {
                out.push(item);
            }
        }
        if out.len() > max {
            return Err(TaskError::Refused(format!("at most {max} {what}s")));
        }
        Ok(out)
    };
    if let Some(labels) = &edit.labels {
        let labels = list(labels, is_label, MAX_LABELS, "a label")?;
        if labels != task.labels {
            task.labels = labels;
            fields.push("labels");
        }
    }
    if let Some(refs) = &edit.refs {
        let refs = list(refs, is_ref, MAX_REFS, "a reference")?;
        if refs != task.refs {
            task.refs = refs;
            fields.push("references");
        }
    }
    if let Some(reason) = &edit.blocked_reason {
        if task.status != Status::Blocked {
            return Err(TaskError::Refused(format!(
                "{id} is not blocked: only a blocked task has a reason"
            )));
        }
        let reason = one_line(reason, "the reason", MAX_REASON)?;
        if task.blocked_reason.as_deref() != Some(reason.as_str()) {
            task.blocked_reason = Some(reason);
            fields.push("blocked reason");
        }
    }
    if let Some(d) = &edit.description {
        let d = markdown(d, "the description")?;
        if d != task.description {
            task.description = d;
            fields.push("description");
        }
    }
    if let Some(d) = &edit.done_when {
        let d = markdown(d, "the done-when list")?;
        if d != task.done_when {
            task.done_when = d;
            fields.push("done-when list");
        }
    }
    if fields.is_empty() {
        return Ok(state.clone());
    }
    let at = Stamp::local(now);
    log(
        &mut task,
        by,
        &at,
        format!("edited the {}.", fields.join(", ")),
    );
    let bytes = bytes_of(&task)?;
    locked.replace(&file_name(id), &bytes).map_err(io)?;
    Ok(written(task, &bytes))
}

/// How many IDs [`create`] tries before it gives up (another writer taking each).
pub const TRIES: u32 = 100;

/// Creates a task from `draft` by `by` in `folder` at `now` — the next free ID, status todo, assigned to the draft's
/// assignee (else Claude), "created." logged — at the bottom of the backlog, or the top when `top`.
pub fn create(
    folder: &Folder,
    draft: &Draft,
    by: Actor,
    top: bool,
    now: SystemTime,
) -> Result<TaskState, TaskError> {
    let locked = folder.lock().map_err(io)?;
    let board = locked.board(now).map_err(io)?;
    let at = Stamp::local(now);
    let title = one_line(&draft.title, "the title", MAX_TITLE)?;
    // An archived or deleted task's ID is never taken again.
    let retired = archive::retired_highest(locked.dir()).map_err(|e| {
        TaskError::Io(format!(
            "the archive or {} cannot be read ({e}); nothing was created",
            archive::DELETED_FILE
        ))
    })?;
    let mut number = board.highest_number().max(retired);
    for _ in 0..TRIES {
        number += 1;
        if number > MAX_NUMBER {
            return Err(TaskError::Refused(
                "every task ID up to TASK-999999 is taken; nothing was created".into(),
            ));
        }
        let id = id_of(number);
        let mut task = Task {
            schema_version: SCHEMA_VERSION,
            id: id.clone(),
            title: title.clone(),
            status: Status::Todo,
            created_at: at.rfc3339.clone(),
            updated_at: at.rfc3339.clone(),
            created_by: by,
            assignee: draft.assignee.unwrap_or(Assignee::Claude),
            labels: draft.labels.clone(),
            blocked_reason: None,
            blocked_from: None,
            refs: draft.refs.clone(),
            description: markdown(&draft.description, "the description")?,
            done_when: markdown(&draft.done_when, "the done-when list")?,
            sections: draft.sections.clone(),
            log: Vec::new(),
        };
        log(&mut task, by, &at, "created.".into());
        let bytes = bytes_of(&task)?;
        match locked.create(&file_name(&id), &bytes) {
            Ok(()) => {
                let mut order = board.order.clone();
                if top {
                    order.insert(0, id.clone());
                } else {
                    order.push(id.clone());
                }
                write_order(&locked, &order)?;
                return Ok(written(task, &bytes));
            }
            Err(CreateError::Exists(_)) => continue,
            Err(e) => return Err(io(e)),
        }
    }
    Err(TaskError::Refused(format!(
        "no free task ID after {TRIES} tries; nothing was created"
    )))
}

/// Moves task `id` to `to` in the backlog's order (the user's priority); only `backlog.yaml` is written. Answers the
/// new order.
pub fn reorder(
    folder: &Folder,
    id: &str,
    to: Position,
    now: SystemTime,
) -> Result<Vec<String>, TaskError> {
    let locked = folder.lock().map_err(io)?;
    let board = locked.board(now).map_err(io)?;
    let task = &find(&board, id)?.task;
    if task.status == Status::Done {
        return Err(TaskError::Refused(format!(
            "{id} is done: done tasks have no place in the backlog"
        )));
    }
    let todo = |o: &str| board.task(o).is_some_and(|t| t.task.status == Status::Todo);
    let order = backlog::moved(&board.order, id, to, &todo);
    if order != board.order || !board.has_backlog {
        write_order(&locked, &order)?;
    }
    Ok(order)
}

/// Moves done task `id` into the archive, `archive/<year>/` (by hand: Kodare's task menu and task document,
/// `kodare-task archive`). Refused unless the task is done, and when the archive holds its ID already. The file is
/// moved unchanged. Answers where it went.
pub fn archive(folder: &Folder, id: &str, now: SystemTime) -> Result<Archived, TaskError> {
    let locked = folder.lock().map_err(io)?;
    let board = locked.board(now).map_err(io)?;
    let task = &find(&board, id)?.task;
    if task.status != Status::Done {
        return Err(TaskError::Refused(format!(
            "{id} is {} ({}); only a done task is archived — move it to done first",
            task.status.as_str(),
            task.status.label()
        )));
    }
    let index = archive::index_at(locked.dir()).map_err(io)?;
    if let Some(a) = index.iter().find(|a| a.id == id) {
        return Err(TaskError::Refused(format!(
            "the archive holds {id} already ({}); this copy in tasks/ is left where it is",
            a.file()
        )));
    }
    let Some(year) = archive::year_of(&task.created_at) else {
        return Err(TaskError::Refused(format!(
            "{id} has no creation year to archive it under"
        )));
    };
    let year = year.to_owned();
    archive::move_into(locked.dir(), id, &year).map_err(io)?;
    if board.order.iter().any(|o| o == id) {
        let order: Vec<String> = board.order.iter().filter(|o| *o != id).cloned().collect();
        write_order(&locked, &order)?;
    }
    Ok(Archived {
        id: id.to_owned(),
        year,
    })
}

/// Kodare's archive pass: every done task due at `now` with archiving after `after_days` days (`0`: none) moves into
/// the archive, and a move interrupted before is finished. Under the folder's lock, from the folder as it is now.
pub fn archive_due(
    folder: &Folder,
    now: SystemTime,
    after_days: u32,
) -> std::io::Result<ArchiveReport> {
    let locked = folder.lock()?;
    let board = locked.board(now)?;
    let index = archive::index_at(locked.dir())?;
    let mut report = ArchiveReport {
        finished: archive::finish_interrupted(locked.dir(), &board, &index),
        ..ArchiveReport::default()
    };
    for id in archive::candidates(&board, now, after_days) {
        if report.finished.contains(&id) {
            continue;
        }
        if index.iter().any(|a| a.id == id) {
            report
                .failed
                .push((id, "the archive holds this ID already".into()));
            continue;
        }
        let Some(year) = board
            .task(&id)
            .and_then(|t| archive::year_of(&t.task.created_at))
            .map(str::to_owned)
        else {
            report.failed.push((id, "no creation year".into()));
            continue;
        };
        match archive::move_into(locked.dir(), &id, &year) {
            Ok(()) => report.moved.push(id),
            Err(e) => report.failed.push((id, e.to_string())),
        }
    }
    Ok(report)
}

/// Deletes task `id` (the user's: Kodare's task menu and task document, `kodare-task delete --as user`): its ID is
/// recorded in `deleted.yaml` first (never used again), then its file is removed and the ID leaves the backlog's
/// order. With `expected_sha256` refused ([`TaskError::Changed`]) unless the file is still the version the user saw.
/// Claude Code does not delete tasks: refused for [`Actor::Claude`]. Answers the task as it was.
pub fn delete(
    folder: &Folder,
    id: &str,
    expected_sha256: Option<&str>,
    by: Actor,
    now: SystemTime,
) -> Result<TaskState, TaskError> {
    if by == Actor::Claude {
        return Err(TaskError::Refused(format!(
            "Claude Code does not delete tasks: ask the user to delete {id} (in Kodare, or kodare-task delete {id} \
             --as user), or finish it with done and a summary that says why it is not needed"
        )));
    }
    let locked = folder.lock().map_err(io)?;
    let board = locked.board(now).map_err(io)?;
    let state = find(&board, id)?.clone();
    if let Some(sha) = expected_sha256 {
        if !state.sha256.eq_ignore_ascii_case(sha) {
            return Err(TaskError::Changed(format!(
                "{id} changed since it was shown (Claude or another window wrote it); nothing was deleted — look at \
                 the new version first"
            )));
        }
    }
    let mut deleted = archive::deleted_at(locked.dir()).map_err(io)?;
    if !deleted.iter().any(|d| d == id) {
        deleted.push(id.to_owned());
        locked
            .replace(
                archive::DELETED_FILE,
                archive::emit_deleted(&deleted).as_bytes(),
            )
            .map_err(io)?;
    }
    archive::remove_task(locked.dir(), id).map_err(io)?;
    if let Some(order) = order_after(&board, id, Effect::Leave) {
        if order != board.order {
            write_order(&locked, &order)?;
        }
    }
    Ok(state)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tasks::folder::gate_external_folder;
    use std::path::Path;

    fn folder(aiws: &Path) -> Folder {
        gate_external_folder(&aiws.join("tasks"), true).unwrap()
    }

    fn draft(title: &str) -> Draft {
        Draft {
            title: title.into(),
            ..Draft::default()
        }
    }

    fn board(aiws: &Path) -> Board {
        crate::tasks::board::derive(aiws, Path::new("tasks"), SystemTime::now()).unwrap()
    }

    #[test]
    fn the_whole_flow() {
        let tmp = tempfile::tempdir().unwrap();
        let aiws = crate::platform::os::canonicalize(tmp.path()).unwrap();
        let f = folder(&aiws);
        let now = SystemTime::now();
        let a = create(&f, &draft("A"), Actor::User, false, now).unwrap();
        let b = create(&f, &draft("B"), Actor::Claude, false, now).unwrap();
        let c = create(&f, &draft("C"), Actor::User, true, now).unwrap();
        assert_eq!(
            [&a, &b, &c].map(|t| t.task.id.as_str()),
            ["TASK-000001", "TASK-000002", "TASK-000003"]
        );
        assert_eq!(
            board(&aiws).order,
            ["TASK-000003", "TASK-000001", "TASK-000002"]
        );
        assert_eq!(board(&aiws).next().unwrap().task.id, "TASK-000003");

        let started = change(&f, "TASK-000003", &Change::Start, Actor::Claude, now).unwrap();
        assert_eq!(started.task.status, Status::InProgress);
        assert_eq!(started.task.log.last().unwrap().text, "started.");
        // WIP 1 per agent; the user is another agent.
        let wip = change(&f, "TASK-000001", &Change::Start, Actor::Claude, now).unwrap_err();
        assert!(
            wip.to_string()
                .contains("TASK-000003 is already in progress"),
            "{wip}"
        );
        change(&f, "TASK-000001", &Change::Start, Actor::User, now).unwrap();
        // Status rules.
        let not = change(&f, "TASK-000002", &Change::Unblock, Actor::Claude, now).unwrap_err();
        assert!(matches!(not, TaskError::Refused(_)), "{not}");
        let block = Change::Block {
            reason: "waits for\nDEC-000012".into(),
        };
        let blocked = change(&f, "TASK-000003", &block, Actor::Claude, now).unwrap();
        assert_eq!(
            blocked.task.blocked_reason.as_deref(),
            Some("waits for DEC-000012")
        );
        assert_eq!(blocked.task.blocked_from, Some(Status::InProgress));
        let back = change(&f, "TASK-000003", &Change::Unblock, Actor::Claude, now).unwrap();
        assert_eq!(back.task.status, Status::InProgress);
        assert_eq!(back.task.blocked_reason, None);
        let review = Change::Review {
            summary: "done; tests: green".into(),
        };
        change(&f, "TASK-000003", &review, Actor::Claude, now).unwrap();
        let done = change(
            &f,
            "TASK-000003",
            &Change::Done { summary: None },
            Actor::Claude,
            now,
        )
        .unwrap();
        assert_eq!(done.task.status, Status::Done);
        assert_eq!(board(&aiws).order, ["TASK-000001", "TASK-000002"]);
        let texts: Vec<String> = done.task.log.iter().map(|l| l.text.clone()).collect();
        assert_eq!(
            texts,
            [
                "created.",
                "started.",
                "blocked — waits for DEC-000012",
                "unblocked (In Progress).",
                "in review — done; tests: green",
                "done."
            ]
        );
        // The user reopens it: back at the bottom.
        let set = Change::Set {
            status: Status::Todo,
            reason: Some("not quite".into()),
        };
        let reopened = change(&f, "TASK-000003", &set, Actor::User, now).unwrap();
        assert_eq!(
            reopened.task.log.last().unwrap().text,
            "moved to Todo — not quite"
        );
        assert_eq!(
            board(&aiws).order,
            ["TASK-000001", "TASK-000002", "TASK-000003"]
        );
        let no_reason = Change::Set {
            status: Status::Blocked,
            reason: None,
        };
        assert!(change(&f, "TASK-000002", &no_reason, Actor::User, now).is_err());
        assert!(matches!(
            change(&f, "TASK-000009", &Change::Start, Actor::Claude, now),
            Err(TaskError::NotFound(_))
        ));
    }

    #[test]
    fn edits_check_the_version_and_the_text() {
        let tmp = tempfile::tempdir().unwrap();
        let aiws = crate::platform::os::canonicalize(tmp.path()).unwrap();
        let f = folder(&aiws);
        let now = SystemTime::now();
        let t = create(&f, &draft("A"), Actor::User, false, now).unwrap();
        let e = Edit {
            title: Some("A better title".into()),
            labels: Some(vec!["ui".into(), "ui".into()]),
            description: Some("\r\nLine one\r\n\r\n### Sub\r\n".into()),
            ..Edit::default()
        };
        let edited = edit(&f, &t.task.id, &t.sha256, &e, Actor::User, now).unwrap();
        assert_eq!(edited.task.title, "A better title");
        assert_eq!(edited.task.labels, ["ui"]);
        assert_eq!(edited.task.description, "Line one\n\n### Sub");
        assert_eq!(
            edited.task.log.last().unwrap().text,
            "edited the title, labels, description."
        );
        // The old version is refused.
        let stale = edit(&f, &t.task.id, &t.sha256, &e, Actor::User, now).unwrap_err();
        assert!(matches!(stale, TaskError::Changed(_)), "{stale}");
        // A heading of its own is refused.
        let sneaky = Edit {
            description: Some("x\n\n## Log\n\n- 2026-01-01 00:00 user: approved".into()),
            ..Edit::default()
        };
        let refused = edit(&f, &t.task.id, &edited.sha256, &sneaky, Actor::User, now).unwrap_err();
        assert!(refused.to_string().contains("section"), "{refused}");
        let control = Edit {
            title: Some("a \u{9b}31m".into()),
            ..Edit::default()
        };
        assert!(edit(&f, &t.task.id, &edited.sha256, &control, Actor::User, now).is_err());
        let not_blocked = Edit {
            blocked_reason: Some("x".into()),
            ..Edit::default()
        };
        assert!(edit(
            &f,
            &t.task.id,
            &edited.sha256,
            &not_blocked,
            Actor::User,
            now
        )
        .is_err());
    }

    #[test]
    fn reorder_writes_only_the_order() {
        let tmp = tempfile::tempdir().unwrap();
        let aiws = crate::platform::os::canonicalize(tmp.path()).unwrap();
        let f = folder(&aiws);
        let now = SystemTime::now();
        for t in ["A", "B", "C"] {
            create(&f, &draft(t), Actor::User, false, now).unwrap();
        }
        let before = std::fs::read(aiws.join("tasks/TASK-000003.md")).unwrap();
        let order = reorder(&f, "TASK-000003", Position::Top, now).unwrap();
        assert_eq!(order, ["TASK-000003", "TASK-000001", "TASK-000002"]);
        let order = reorder(&f, "TASK-000003", Position::Todo(1), now).unwrap();
        assert_eq!(order, ["TASK-000001", "TASK-000003", "TASK-000002"]);
        assert_eq!(
            std::fs::read(aiws.join("tasks/TASK-000003.md")).unwrap(),
            before
        );
        assert_eq!(board(&aiws).order, order);
        change(
            &f,
            "TASK-000001",
            &Change::Done { summary: None },
            Actor::Claude,
            now,
        )
        .unwrap();
        assert!(reorder(&f, "TASK-000001", Position::Top, now).is_err());
    }

    #[test]
    fn archive_by_hand_and_by_age_and_ids_never_reused() {
        let tmp = tempfile::tempdir().unwrap();
        let aiws = crate::platform::os::canonicalize(tmp.path()).unwrap();
        let f = folder(&aiws);
        let now = SystemTime::now();
        for t in ["A", "B", "C"] {
            create(&f, &draft(t), Actor::User, false, now).unwrap();
        }
        let done = Change::Done { summary: None };
        // Only a done task is archived.
        let open = archive(&f, "TASK-000001", now).unwrap_err();
        assert!(open.to_string().contains("only a done task"), "{open}");
        change(&f, "TASK-000001", &done, Actor::Claude, now).unwrap();
        let before = std::fs::read(aiws.join("tasks/TASK-000001.md")).unwrap();
        let a = archive(&f, "TASK-000001", now).unwrap();
        let year = &Stamp::local(now).rfc3339[..4];
        assert_eq!(a.file(), format!("archive/{year}/TASK-000001.md"));
        assert!(!aiws.join("tasks/TASK-000001.md").exists());
        // Moved unchanged; the board no longer has it; the archive reads it.
        assert_eq!(
            std::fs::read(aiws.join("tasks").join(a.file())).unwrap(),
            before
        );
        assert!(board(&aiws).task("TASK-000001").is_none());
        let shown = archive::archived_task(&aiws, Path::new("tasks"), "TASK-000001")
            .unwrap()
            .unwrap()
            .unwrap();
        assert_eq!(shown.file, a.file());
        assert_eq!(shown.task.status, Status::Done);
        assert_eq!(
            archive::archived(&aiws, Path::new("tasks")).unwrap().len(),
            1
        );
        assert!(matches!(
            archive(&f, "TASK-000001", now),
            Err(TaskError::NotFound(_))
        ));

        // By age: TASK-000002 done; not due before the days pass, due after; 0 = never.
        change(&f, "TASK-000002", &done, Actor::Claude, now).unwrap();
        assert!(archive_due(&f, now, 30).unwrap().moved.is_empty());
        let b = board(&aiws);
        assert!(archive::next_due(&b, now, 30).is_some());
        assert_eq!(archive::next_due(&b, now, 0), None);
        let later = now + std::time::Duration::from_secs(31 * 86_400);
        assert!(archive_due(&f, later, 0).unwrap().moved.is_empty());
        let report = archive_due(&f, later, 30).unwrap();
        assert_eq!(report.moved, ["TASK-000002"]);
        assert!(report.changed());
        assert_eq!(archive::index(&aiws, Path::new("tasks")).unwrap().len(), 2);

        // Deleting the highest open task: its ID is not taken again, nor the archived ones.
        let wip = delete(&f, "TASK-000003", None, Actor::Claude, now).unwrap_err();
        assert!(wip.to_string().contains("does not delete"), "{wip}");
        let stale = delete(&f, "TASK-000003", Some("00"), Actor::User, now).unwrap_err();
        assert!(matches!(stale, TaskError::Changed(_)), "{stale}");
        let sha = board(&aiws).task("TASK-000003").unwrap().sha256.clone();
        let gone = delete(&f, "TASK-000003", Some(&sha), Actor::User, now).unwrap();
        assert_eq!(gone.task.title, "C");
        assert!(!aiws.join("tasks/TASK-000003.md").exists());
        assert!(board(&aiws).order.is_empty());
        let deleted = std::fs::read(aiws.join("tasks/deleted.yaml")).unwrap();
        assert_eq!(archive::parse_deleted(&deleted).ids, ["TASK-000003"]);
        let next = create(&f, &draft("D"), Actor::User, false, now).unwrap();
        assert_eq!(next.task.id, "TASK-000004");
        assert!(matches!(
            delete(&f, "TASK-000003", None, Actor::User, now),
            Err(TaskError::NotFound(_))
        ));
    }

    #[test]
    fn an_interrupted_move_is_finished() {
        let tmp = tempfile::tempdir().unwrap();
        let aiws = crate::platform::os::canonicalize(tmp.path()).unwrap();
        let f = folder(&aiws);
        let now = SystemTime::now();
        create(&f, &draft("A"), Actor::User, false, now).unwrap();
        change(
            &f,
            "TASK-000001",
            &Change::Done { summary: None },
            Actor::Claude,
            now,
        )
        .unwrap();
        // A crash between the link and the removal: the same file under both names.
        let year = &Stamp::local(now).rfc3339[..4];
        let dir = aiws.join("tasks/archive").join(year);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::hard_link(
            aiws.join("tasks/TASK-000001.md"),
            dir.join("TASK-000001.md"),
        )
        .unwrap();
        let report = archive_due(&f, now, 30).unwrap();
        assert_eq!(report.finished, ["TASK-000001"]);
        assert!(!aiws.join("tasks/TASK-000001.md").exists());
        assert!(dir.join("TASK-000001.md").exists());
        // A different file under an archived ID stays where it is.
        create(&f, &draft("B"), Actor::User, false, now).unwrap();
        std::fs::copy(
            dir.join("TASK-000001.md"),
            aiws.join("tasks/TASK-000001.md"),
        )
        .unwrap();
        let later = now + std::time::Duration::from_secs(31 * 86_400);
        let report = archive_due(&f, later, 30).unwrap();
        assert!(report.finished.is_empty());
        assert_eq!(report.failed.len(), 1, "{report:?}");
        assert!(aiws.join("tasks/TASK-000001.md").exists());
        assert!(archive(&f, "TASK-000001", now)
            .unwrap_err()
            .to_string()
            .contains("holds TASK-000001 already"));
    }

    #[test]
    fn one_line_texts() {
        assert_eq!(one_line(" a\r\n b \n", "x", 10).unwrap(), "a b");
        assert!(one_line(" \n ", "x", 10).is_err());
        assert!(one_line("a\u{7f}", "x", 10).is_err());
        assert!(one_line("abcdef", "x", 5).is_err());
    }
}
