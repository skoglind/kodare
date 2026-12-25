//! Changing tasks: Claude's transitions and the user's changes, logged in the task and made under
//! the folder's lock. A done task leaves the backlog's order; one that leaves done comes back at
//! the bottom. Every task is validated before it is written and must read back as the same task, so
//! no text can smuggle in a section heading.

use std::time::SystemTime;

use super::archive::{self, Archived};
use super::backlog::{self, Position};
use super::board::{is_one_of, Board, FileStatus, TaskState};
use super::file::{
    emit, is_label, is_ref, read_task, trim_blank_lines, Draft, MAX_LABELS, MAX_LOG_TEXT,
    MAX_REASON, MAX_REFS, MAX_TEXT_BYTES, MAX_TITLE,
};
use super::folder::{Folder, Locked};
use super::model::{
    file_name, id_of, is_task_id, started_by, started_line, Actor, Assignee, LogEntry, Stamp,
    Status, Task, BACKLOG_FILE, MAX_NUMBER, SCHEMA_VERSION,
};
use super::rules::{TaskRules, Who};
use crate::hex::sha256_hex;
use crate::records::check::{control_char, Code, Problem};
use crate::records::create::CreateError;
use crate::records::folder::ArchiveReport;

/// Nothing was written then (but see [`Saved::warning`]).
#[derive(Debug, thiserror::Error)]
pub enum TaskError {
    #[error("{0} does not exist")]
    NotFound(String),
    /// The status, the user's rules or a bad text: the sentence says why.
    #[error("{0}")]
    Refused(String),
    /// Since it was read.
    #[error("{0}")]
    Changed(String),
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

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Change {
    /// `agent`: the parallel agent of Claude Code's that does it; None: the main session, or the user.
    Start {
        agent: Option<String>,
    },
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
    /// The user's move, in Kodare; a reason is needed for `blocked`, optional otherwise.
    Set {
        status: Status,
        reason: Option<String>,
    },
    /// The user's answer to a review: to in progress, with the comment as the log's last line.
    SendBack {
        comment: String,
    },
}

/// In Kodare; None leaves a field as it is.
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

/// On the backlog's order.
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

/// Line breaks become spaces. Refused: nothing left, a control character, or more than `max`
/// characters.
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

/// CRLF as LF, blank lines around it trimmed.
fn markdown(text: &str, what: &str) -> Result<String, TaskError> {
    let text = text.replace("\r\n", "\n");
    let text = trim_blank_lines(&text);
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

/// Whoever is to have `task` in progress must have fewer than `limit` others.
fn wip(
    board: &Board,
    task: &Task,
    who: Assignee,
    agent: Option<&str>,
    limit: u32,
    agents: &[String],
) -> Result<(), TaskError> {
    let agent = agent.filter(|a| is_one_of(a, agents));
    let theirs: Vec<&TaskState> = if who == Assignee::Claude {
        board.in_progress_for(agent, agents).collect()
    } else {
        board.in_progress_of(who).collect()
    };
    let others: Vec<String> = theirs
        .iter()
        .filter(|t| t.task.id != task.id)
        .map(|t| format!("{} (\"{}\")", t.task.id, t.task.title))
        .collect();
    if others.len() < limit as usize {
        return Ok(());
    }
    let whose = match (who, agent) {
        (Assignee::Claude, Some(name)) => format!("the agent {name}"),
        (Assignee::Claude, None) => "the main session".into(),
        _ => who.as_str().into(),
    };
    Err(TaskError::Refused(format!(
        "already in progress for {whose}: {}. Finish one (review / done), give it back or block it before starting another. \
         The user's limit of tasks in progress per agent is {limit}; the main session and each parallel agent have it for \
         themselves (a task that a parallel agent does is started with --agent <its worktree's name>)",
        others.join(", ")
    )))
}

fn known_agent(agent: &str, agents: &[String]) -> Result<(), TaskError> {
    if is_one_of(agent, agents) {
        return Ok(());
    }
    let there = match agents {
        [] => "it has none".to_owned(),
        names => format!("it has {}", names.join(", ")),
    };
    Err(TaskError::Refused(format!(
        "\"{agent}\" is no Git worktree of this project ({there}): a parallel agent is named by the folder of the worktree it \
         works in, with letters, digits, -, _ and . only"
    )))
}

/// Claude leaves a task in review, or one blocked while it was, to the user where the rules say so.
fn review_is_the_users(
    task: &Task,
    change: &Change,
    by: Actor,
    rules: &TaskRules,
) -> Result<(), TaskError> {
    let in_review = task.status == Status::InReview || task.blocked_from == Some(Status::InReview);
    if by == Actor::User
        || rules.in_review_by == Who::Claude
        || !in_review
        || matches!(change, Change::Note { .. } | Change::Unblock)
    {
        return Ok(());
    }
    Err(TaskError::Refused(format!(
        "{} is in review, and only the user changes such a task here (the user's setting \"Who may change tasks in review\"): \
         add a note and leave it to the user",
        task.id
    )))
}

/// `board` is the folder's state.
fn apply(
    task: &mut Task,
    change: &Change,
    by: Actor,
    rules: &TaskRules,
    agents: &[String],
    board: &Board,
    at: &Stamp,
) -> Result<Effect, TaskError> {
    review_is_the_users(task, change, by, rules)?;
    let limit = rules.in_progress_per_agent;
    let reason = |r: &str, what: &str| one_line(r, what, MAX_LOG_TEXT);
    let effect = match change {
        Change::Start { agent } => {
            if task.status != Status::Todo {
                return Err(not_from(task, "start", "todo"));
            }
            let agent = agent.as_deref();
            if let Some(name) = agent {
                known_agent(name, agents)?;
            }
            wip(board, task, by.assignee(), agent, limit, agents)?;
            task.status = Status::InProgress;
            task.assignee = by.assignee();
            log(task, by, at, started_line(agent));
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
                wip(board, task, task.assignee, task.agent(), limit, agents)?;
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
            if started_by(&text).is_some() {
                return Err(TaskError::Refused(
                    "a note does not say who has a task: that is `start`'s line".into(),
                ));
            }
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
        Change::SendBack { comment } => {
            let comment = reason(comment, "the comment")?;
            let set = Change::Set {
                status: Status::InProgress,
                reason: None,
            };
            let effect = apply(task, &set, by, rules, agents, board, at)?;
            log(task, by, at, comment);
            effect
        }
    };
    Ok(effect)
}

/// Valid, and read back as exactly this task.
fn bytes_of(task: &Task) -> Result<Vec<u8>, TaskError> {
    let text = emit(task);
    let (back, unwritable) =
        read_task(&file_name(&task.id), text.as_bytes()).map_err(TaskError::Invalid)?;
    if let Some(p) = unwritable.first() {
        return Err(TaskError::Refused(format!(
            "the task cannot be written: {} (kodare-task validate names the line)",
            p.message
        )));
    }
    if back != *task {
        return Err(TaskError::Refused(
            "the text would change the task's sections: a line starting with \"## \" in the description or the \
             done-when list starts a section of its own (use ### or deeper)"
                .into(),
        ));
    }
    Ok(text.into_bytes())
}

/// Why no change to the task can be written, though it can be read.
pub fn unwritable(state: &TaskState) -> Vec<Problem> {
    if !state.unwritable.is_empty() {
        return state.unwritable.clone();
    }
    match bytes_of(&state.task) {
        Ok(_) => Vec::new(),
        Err(TaskError::Invalid(problems)) => problems,
        Err(e) => vec![Problem {
            code: Code::FieldNotAllowed,
            path: String::new(),
            message: e.to_string(),
            line: None,
            column: None,
        }],
    }
}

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

/// While `backlog.yaml` is broken or lists a broken task, a rewrite would drop what could not be
/// read.
fn order_writable(board: &Board) -> Result<(), TaskError> {
    if let Some(p) = board.backlog_problems.first() {
        return Err(TaskError::Refused(format!(
            "{BACKLOG_FILE} has a problem ({p}); fix the file first (kodare-task validate), nothing was changed"
        )));
    }
    if let Some(id) = board.listed_broken.first() {
        return Err(TaskError::Refused(format!(
            "{} is listed in {BACKLOG_FILE} but cannot be read as a task; fix the file first (kodare-task validate), \
             nothing was changed",
            file_name(id)
        )));
    }
    Ok(())
}

fn write_order(locked: &Locked<'_>, order: &[String]) -> Result<(), TaskError> {
    locked
        .replace(BACKLOG_FILE, backlog::emit(order).as_bytes())
        .map_err(io)
}

/// A written task, and what went wrong after it was written.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Saved {
    pub state: TaskState,
    /// Set when the order was not written: the task is saved all the same, so the caller reports
    /// success; an error would invite a retry and a duplicate.
    pub warning: Option<String>,
}

impl std::ops::Deref for Saved {
    type Target = TaskState;
    fn deref(&self) -> &TaskState {
        &self.state
    }
}

/// The task file is written already: a failure to write the order becomes [`Saved::warning`].
fn saved_with_order(
    locked: &Locked<'_>,
    order: Option<&[String]>,
    task: Task,
    bytes: &[u8],
) -> Saved {
    let warning = order.and_then(|o| {
        write_order(locked, o).err().map(|e| {
            format!(
                "{} was saved, but the order in {BACKLOG_FILE} was not ({e}); do not repeat it",
                task.id
            )
        })
    });
    Saved {
        state: written(task, bytes),
        warning,
    }
}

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

/// As the folder now holds it.
fn written(task: Task, bytes: &[u8]) -> TaskState {
    TaskState {
        file: file_name(&task.id),
        sha256: sha256_hex(bytes),
        task,
        unwritable: Vec::new(),
    }
}

/// Answers the task as written, with a warning when only the order was not saved. `agents`: [`super::agents_of`] the project.
pub fn change(
    folder: &Folder,
    id: &str,
    change: &Change,
    by: Actor,
    rules: &TaskRules,
    agents: &[String],
    now: SystemTime,
) -> Result<Saved, TaskError> {
    let locked = folder.lock().map_err(io)?;
    let board = locked.board(now).map_err(io)?;
    let mut task = find(&board, id)?.task.clone();
    let at = Stamp::local(now);
    let effect = apply(&mut task, change, by, rules, agents, &board, &at)?;
    let bytes = bytes_of(&task)?;
    let order = order_after(&board, id, effect);
    if order.is_some() {
        order_writable(&board)?;
    }
    locked.replace(&file_name(id), &bytes).map_err(io)?;
    Ok(saved_with_order(&locked, order.as_deref(), task, &bytes))
}

/// [`TaskError::Changed`] unless the file is still the one whose SHA-256 the edit started from.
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
            "{id} changed since it was opened (the agent or another window wrote it); nothing was written — look at the \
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

/// How many IDs are tried, another writer taking each.
pub const TRIES: u32 = 100;

/// At the bottom of the backlog, or the top when `top`; assigned to Claude unless the draft says
/// otherwise.
pub fn create(
    folder: &Folder,
    draft: &Draft,
    by: Actor,
    top: bool,
    now: SystemTime,
) -> Result<Saved, TaskError> {
    let locked = folder.lock().map_err(io)?;
    let board = locked.board(now).map_err(io)?;
    let at = Stamp::local(now);
    order_writable(&board)?;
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
            let last = file_name(&id_of(MAX_NUMBER));
            let at = if board.highest_number() >= MAX_NUMBER {
                last
            } else {
                format!("{last}, archived or deleted")
            };
            return Err(TaskError::Refused(format!(
                "there is no number after the last task's ({at}); give that one a lower number. Nothing was created"
            )));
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
            kept: Vec::new(),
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
                return Ok(saved_with_order(&locked, Some(&order), task, &bytes));
            }
            Err(CreateError::Exists(_)) => continue,
            Err(e) => return Err(io(e)),
        }
    }
    Err(TaskError::Refused(format!(
        "no free task ID after {TRIES} tries; nothing was created"
    )))
}

/// Only `backlog.yaml` is written. Answers the new order.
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
        order_writable(&board)?;
        write_order(&locked, &order)?;
    }
    Ok(order)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Place {
    Top,
    Before(String),
    After(String),
}

/// Logged in the task as `by`'s. Refused for Claude unless `rules` let it. A task that is there
/// already is answered as it is.
pub fn move_to(
    folder: &Folder,
    id: &str,
    to: &Place,
    by: Actor,
    rules: &TaskRules,
    now: SystemTime,
) -> Result<Saved, TaskError> {
    if by == Actor::Claude && rules.reorder_by == Who::User {
        return Err(TaskError::Refused(format!(
            "the order of the backlog is the user's: the agent may not move {id} here (the user's setting \"Who \
             may reorder the backlog\"); suggest the order to the user instead"
        )));
    }
    let locked = folder.lock().map_err(io)?;
    let board = locked.board(now).map_err(io)?;
    let open = |id: &str| -> Result<TaskState, TaskError> {
        let state = find(&board, id)?;
        if state.task.status == Status::Done {
            return Err(TaskError::Refused(format!(
                "{id} is done: done tasks have no place in the backlog"
            )));
        }
        Ok(state.clone())
    };
    let state = open(id)?;
    let mut order: Vec<String> = board.order.iter().filter(|o| *o != id).cloned().collect();
    let place = |other: &str| -> Result<usize, TaskError> {
        if other == id {
            return Err(TaskError::Refused(format!(
                "{id} cannot be moved before or after itself"
            )));
        }
        open(other)?;
        let at = order.iter().position(|o| o == other);
        at.ok_or_else(|| TaskError::NotFound(other.to_owned()))
    };
    let (at, text) = match to {
        Place::Top => (0, "moved to the top of the backlog.".to_owned()),
        Place::Before(o) => (place(o)?, format!("moved before {o} in the backlog.")),
        Place::After(o) => (place(o)? + 1, format!("moved after {o} in the backlog.")),
    };
    order.insert(at, id.to_owned());
    if order == board.order {
        return Ok(Saved {
            state,
            warning: None,
        });
    }
    order_writable(&board)?;
    let mut task = state.task;
    log(&mut task, by, &Stamp::local(now), text);
    let bytes = bytes_of(&task)?;
    write_order(&locked, &order)?;
    let logged = locked.replace(&file_name(id), &bytes);
    Ok(Saved {
        warning: logged
            .err()
            .map(|e| format!("{id} was moved, but the move was not logged in it ({e})")),
        state: written(task, &bytes),
    })
}

/// Refused unless the task is done, and when the archive holds its ID already.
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
    if board.order.iter().any(|o| o == id) {
        order_writable(&board)?;
    }
    archive::move_into(locked.dir(), id, &year).map_err(io)?;
    // The task is moved: an error now would invite a retry that says it does not exist. The board
    // skips an ID in the order that has no task.
    if board.order.iter().any(|o| o == id) {
        let order: Vec<String> = board.order.iter().filter(|o| *o != id).cloned().collect();
        let _ = write_order(&locked, &order);
    }
    Ok(Archived {
        id: id.to_owned(),
        year,
    })
}

/// The undo of [`archive`], also of one by age: the file moves back unchanged, and never over another.
pub fn unarchive(folder: &Folder, id: &str) -> Result<(), TaskError> {
    let locked = folder.lock().map_err(io)?;
    let index = archive::index_at(locked.dir()).map_err(io)?;
    let Some(a) = index.iter().find(|a| a.id == id) else {
        return Err(TaskError::NotFound(format!("{id} is not in the archive")));
    };
    archive::move_back(locked.dir(), a).map_err(|e| match e.kind() {
        std::io::ErrorKind::AlreadyExists => TaskError::Refused(format!(
            "tasks/ holds {} already; {} is left where it is",
            file_name(id),
            a.file()
        )),
        _ => io(e),
    })
}

/// Every done task due by age; an interrupted move is finished too.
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

/// Only the user deletes: refused for [`Actor::Claude`]. The ID is recorded in `deleted.yaml`
/// first, so it is never used again. With `expected_sha256` refused unless the file is still the
/// version the user saw.
pub fn delete(
    folder: &Folder,
    id: &str,
    expected_sha256: Option<&str>,
    by: Actor,
    now: SystemTime,
) -> Result<TaskState, TaskError> {
    if by == Actor::Claude {
        return Err(TaskError::Refused(format!(
            "an agent does not delete tasks: ask the user to delete {id} (in Kodare, or kodare-task delete {id} \
             --as user), or finish it with done and a summary that says why it is not needed"
        )));
    }
    let locked = folder.lock().map_err(io)?;
    let board = locked.board(now).map_err(io)?;
    let state = find(&board, id)?.clone();
    if let Some(sha) = expected_sha256 {
        if !state.sha256.eq_ignore_ascii_case(sha) {
            return Err(TaskError::Changed(format!(
                "{id} changed since it was shown (the agent or another window wrote it); nothing was deleted — look at \
                 the new version first"
            )));
        }
    }
    if board.order.iter().any(|o| o == id) {
        order_writable(&board)?;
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
        // As in `archive`: the task is deleted whether or not the order is written.
        if order != board.order {
            let _ = write_order(&locked, &order);
        }
    }
    Ok(state)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tasks::folder::gate_external_folder;
    use std::path::{Path, PathBuf};
    use std::time::Duration;

    const START: Change = Change::Start { agent: None };
    const DONE: Change = Change::Done { summary: None };

    /// A tasks folder with tasks the user made, and the time they were made.
    struct Tasks {
        _tmp: tempfile::TempDir,
        aiws: PathBuf,
        folder: Folder,
        now: SystemTime,
    }

    impl Tasks {
        fn new(count: u32) -> Tasks {
            let tmp = tempfile::tempdir().unwrap();
            let aiws = crate::platform::os::canonicalize(tmp.path()).unwrap();
            let folder = gate_external_folder(&aiws.join("tasks"), true).unwrap();
            let tasks = Tasks {
                _tmp: tmp,
                aiws,
                folder,
                now: SystemTime::now(),
            };
            for _ in 0..count {
                tasks.create().unwrap();
            }
            tasks
        }

        fn create(&self) -> Result<Saved, TaskError> {
            let draft = Draft {
                title: "A".into(),
                ..Draft::default()
            };
            create(&self.folder, &draft, Actor::User, false, self.now)
        }

        /// Under the default rules.
        fn change(&self, n: u32, to: &Change, by: Actor) -> Result<Saved, TaskError> {
            let rules = TaskRules::default();
            change(&self.folder, &id(n), to, by, &rules, &[], self.now)
        }

        fn delete(&self, n: u32, by: Actor) -> Result<TaskState, TaskError> {
            delete(&self.folder, &id(n), None, by, self.now)
        }

        fn board(&self) -> Board {
            crate::tasks::board::derive(&self.aiws, Path::new("tasks"), self.now).unwrap()
        }

        fn task(&self, n: u32) -> Task {
            self.board().task(&id(n)).unwrap().task.clone()
        }

        fn path(&self, name: &str) -> PathBuf {
            self.aiws.join("tasks").join(name)
        }

        fn file(&self, n: u32) -> PathBuf {
            self.path(&format!("{}.md", id(n)))
        }
    }

    fn id(n: u32) -> String {
        format!("TASK-{n:06}")
    }

    fn why() -> String {
        "why".to_owned()
    }

    /// Each command of the agent's on a task in each status.
    #[test]
    fn a_status_changes_only_where_it_may_and_each_change_is_logged() {
        use Status::{Blocked, Done, InProgress, InReview, Todo};
        let review = Change::Review { summary: why() };
        let give_back = Change::GiveBack { reason: why() };
        let block = Change::Block { reason: why() };
        let commands = [&START, &review, &give_back, &block, &Change::Unblock, &DONE];
        let (to, no) = (Some, None);
        // How a task gets there, and where each command takes it; None: refused.
        type Row<'a> = (&'a [&'a Change], [Option<Status>; 6]);
        let table: [Row; 5] = [
            (&[], [to(InProgress), no, no, to(Blocked), no, to(Done)]),
            (
                &[&START],
                [no, to(InReview), to(Todo), to(Blocked), no, to(Done)],
            ),
            (&[&START, &review], [no, no, no, to(Blocked), no, to(Done)]),
            (&[&block], [no, no, no, no, to(Todo), to(Done)]),
            (
                &[&START, &review, &block],
                [no, no, no, no, to(InReview), to(Done)],
            ),
        ];
        for (way, wanted) in table {
            for (command, wanted) in commands.into_iter().zip(wanted) {
                let case = format!("{command:?} after {way:?}");
                let t = Tasks::new(1);
                for step in way {
                    t.change(1, step, Actor::Claude).unwrap();
                }
                let before = t.task(1);
                let made = t.change(1, command, Actor::Claude);
                let after = t.task(1);
                assert_eq!(made.is_ok(), wanted.is_some(), "{case}");
                let Some(status) = wanted else {
                    assert_eq!(after, before, "{case}");
                    continue;
                };
                assert_eq!(after.status, status, "{case}");
                let (last, rest) = after.log.split_last().unwrap();
                assert_eq!(rest, before.log, "{case}");
                assert_eq!(last.by.as_deref(), Some("claude"), "{case}");
            }
        }
    }

    #[test]
    fn the_users_rules_hold_the_agent_and_not_the_user() {
        let t = Tasks::new(4);
        let (claude, user) = (Actor::Claude, Actor::User);
        let strict = TaskRules {
            in_progress_per_agent: 2,
            in_review_by: Who::User,
            ..TaskRules::default()
        };
        let run = |n, c: &Change, by| change(&t.folder, &id(n), c, by, &strict, &[], t.now);
        run(1, &START, claude).unwrap();
        run(2, &START, claude).unwrap();
        let full = run(3, &START, claude).unwrap_err().to_string();
        assert!(full.contains(&id(1)) && full.contains(&id(2)), "{full}");

        // Blocking it first is no way round.
        let review = Change::Review { summary: why() };
        let block = Change::Block { reason: why() };
        run(1, &review, claude).unwrap();
        run(1, &DONE, claude).unwrap_err();
        run(1, &block, claude).unwrap_err();
        run(1, &block, user).unwrap();
        run(1, &DONE, claude).unwrap_err();
        run(1, &DONE, user).unwrap();

        let order = || t.board().order;
        let go = |n, to: Place, by, rules| move_to(&t.folder, &id(n), &to, by, rules, t.now);
        go(4, Place::Top, claude, &strict).unwrap_err();
        assert_eq!(order(), [id(2), id(3), id(4)]);
        go(4, Place::Before(id(3)), user, &strict).unwrap();
        assert_eq!(order(), [id(2), id(4), id(3)]);
        let open = TaskRules {
            reorder_by: Who::Claude,
            ..strict
        };
        go(3, Place::Top, claude, &open).unwrap();
        assert_eq!(order(), [id(3), id(2), id(4)]);
        t.delete(4, claude).unwrap_err();
        assert!(t.file(4).exists());
    }

    #[test]
    fn each_agent_has_the_limit_for_itself() {
        let t = Tasks::new(6);
        let all = ["a-one".to_owned(), "a-two".to_owned()];
        let run = |n, c: &Change, agents: &[String]| {
            let rules = TaskRules::default();
            change(&t.folder, &id(n), c, Actor::Claude, &rules, agents, t.now)
                .map_err(|e| e.to_string())
        };
        let start = |n, agent: Option<&str>, agents: &[String]| {
            let agent = agent.map(str::to_owned);
            run(n, &Change::Start { agent }, agents)
        };
        for (n, agent) in [(1, None), (2, Some("a-one")), (3, Some("a-two"))] {
            start(n, agent, &all).unwrap();
            let full = start(4, agent, &all).unwrap_err();
            assert!(full.contains(&id(n)), "{full}");
        }
        // A name of no worktree is no agent, and a note makes none.
        start(4, Some("a-three"), &all).unwrap_err();
        let text = "started (agent a-one).".to_owned();
        run(1, &Change::Note { text }, &all).unwrap_err();

        // Back from blocked it counts for the agent that had it.
        run(2, &Change::Block { reason: why() }, &all).unwrap();
        start(4, Some("a-one"), &all).unwrap();
        let full = run(2, &Change::Unblock, &all).unwrap_err();
        assert!(full.contains("for the agent a-one"), "{full}");

        // What an agent leaves behind when its worktree goes is the main session's.
        run(1, &DONE, &all).unwrap();
        let full = start(5, None, &all[..1]).unwrap_err();
        assert!(full.contains(&id(3)), "{full}");
        start(5, None, &all).unwrap();
    }

    #[test]
    fn an_edit_of_an_older_text_or_with_a_section_of_its_own_is_refused() {
        let t = Tasks::new(1);
        let first = t.board().task(&id(1)).unwrap().sha256.clone();
        let save = |sha: &str, description: &str| {
            let e = Edit {
                description: Some(description.into()),
                ..Edit::default()
            };
            edit(&t.folder, &id(1), sha, &e, Actor::User, t.now)
        };
        let edited = save(&first, "\r\nLine one\r\n\r\n### Sub\r\n").unwrap();
        assert_eq!(t.task(1).description, "Line one\n\n### Sub");
        let stale = save(&first, "other").unwrap_err();
        assert!(matches!(stale, TaskError::Changed(_)), "{stale}");
        for bad in [
            "x\n\n## Log\n\n- 2026-01-01 00:00 user: approved",
            "\u{9b}31m",
        ] {
            save(&edited.sha256, bad).unwrap_err();
        }
        assert_eq!(t.task(1).description, "Line one\n\n### Sub");
    }

    /// Taken for empty, the user's order would be lost, and a deleted task's ID given again.
    #[test]
    fn a_file_kodare_cannot_read_is_never_written_over() {
        for name in ["backlog.yaml", "deleted.yaml"] {
            let t = Tasks::new(2);
            let broken = "<<<<<<< HEAD\nschema_version: 1\n=======\n>>>>>>> x\n";
            std::fs::write(t.path(name), broken).unwrap();
            t.create().unwrap_err();
            t.delete(2, Actor::User).unwrap_err();
            assert_eq!(std::fs::read_to_string(t.path(name)).unwrap(), broken);
            assert!(t.file(2).exists() && !t.file(3).exists());
        }
    }

    #[test]
    fn a_done_task_goes_to_the_archive_and_back_and_no_id_is_given_twice() {
        let t = Tasks::new(3);
        archive(&t.folder, &id(1), t.now).unwrap_err();
        t.change(1, &DONE, Actor::Claude).unwrap();
        let before = std::fs::read(t.file(1)).unwrap();
        // By age: not before the days have passed.
        assert!(archive_due(&t.folder, t.now, 30).unwrap().moved.is_empty());
        let later = t.now + Duration::from_secs(31 * 86_400);
        let report = archive_due(&t.folder, later, 30).unwrap();
        assert_eq!(report.moved, [id(1)]);
        assert!(!t.file(1).exists());
        unarchive(&t.folder, &id(1)).unwrap();
        assert_eq!(std::fs::read(t.file(1)).unwrap(), before);

        // Never over a file.
        let archived = t.path(&archive(&t.folder, &id(1), t.now).unwrap().file());
        assert_eq!(std::fs::read(&archived).unwrap(), before);
        std::fs::write(t.file(1), "mine\n").unwrap();
        unarchive(&t.folder, &id(1)).unwrap_err();
        assert_eq!(std::fs::read(t.file(1)).unwrap(), b"mine\n");
        assert!(archived.exists());
        std::fs::remove_file(t.file(1)).unwrap();

        // The highest is deleted, the others are in the archive.
        t.change(2, &DONE, Actor::Claude).unwrap();
        archive(&t.folder, &id(2), t.now).unwrap();
        t.delete(3, Actor::User).unwrap();
        assert!(!t.file(3).exists());
        assert_eq!(t.create().unwrap().state.task.id, id(4));
    }

    #[test]
    fn an_interrupted_move_is_finished_and_another_file_of_that_id_stays() {
        let t = Tasks::new(1);
        t.change(1, &DONE, Actor::Claude).unwrap();
        // A crash between the link and the removal: the same file under both names.
        let year = t.path("archive").join(&Stamp::local(t.now).rfc3339[..4]);
        std::fs::create_dir_all(&year).unwrap();
        let archived = year.join("TASK-000001.md");
        std::fs::hard_link(t.file(1), &archived).unwrap();
        let report = archive_due(&t.folder, t.now, 30).unwrap();
        assert_eq!(report.finished, [id(1)]);
        assert!(!t.file(1).exists() && archived.exists());

        std::fs::copy(&archived, t.file(1)).unwrap();
        let later = t.now + Duration::from_secs(31 * 86_400);
        let report = archive_due(&t.folder, later, 30).unwrap();
        assert_eq!((report.finished.len(), report.failed.len()), (0, 1));
        assert!(t.file(1).exists());
    }
}
