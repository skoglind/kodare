//! The model of a task file, `<aiws>/tasks/TASK-NNNNNN.md`. Serialised camelCase for `--json` and
//! the IPC.

use std::time::SystemTime;

use crate::time::{date_time, local_offset, ms};

use serde::{Deserialize, Serialize};

/// The only one this Kodare reads and writes. A new optional field needs no new number: an older Kodare keeps it
/// ([`Task::kept`]). The number goes up when a file would be misread without the field.
pub use crate::records::SCHEMA_VERSION;
/// In an AI workspace.
pub const TASKS_DIR: &str = "tasks";
/// The order file.
pub const BACKLOG_FILE: &str = "backlog.yaml";
/// The rules for agents, written by Kodare; never read as a task.
pub const README: &str = "README.md";
/// Followed by six digits.
pub const ID_PREFIX: &str = "TASK-";
pub use crate::records::folder::MAX_NUMBER;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    Todo,
    InProgress,
    InReview,
    Blocked,
    Done,
}

impl Status {
    /// With its file name, in the board's column order.
    pub const ALL: [(&'static str, Status); 5] = [
        ("todo", Status::Todo),
        ("in_progress", Status::InProgress),
        ("in_review", Status::InReview),
        ("blocked", Status::Blocked),
        ("done", Status::Done),
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Status::Todo => "todo",
            Status::InProgress => "in_progress",
            Status::InReview => "in_review",
            Status::Blocked => "blocked",
            Status::Done => "done",
        }
    }

    /// As shown to people (`In Progress`).
    pub fn label(self) -> &'static str {
        match self {
            Status::Todo => "Todo",
            Status::InProgress => "In Progress",
            Status::InReview => "In Review",
            Status::Blocked => "Blocked",
            Status::Done => "Done",
        }
    }

    pub fn parse(s: &str) -> Option<Status> {
        Status::ALL.iter().find(|(n, _)| *n == s).map(|&(_, v)| v)
    }
}

/// Who did something: the user (in Kodare, or `kodare-task --as user`) or Claude Code.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Actor {
    User,
    Claude,
}

impl Actor {
    pub const ALL: [(&'static str, Actor); 2] = [("user", Actor::User), ("claude", Actor::Claude)];

    pub fn as_str(self) -> &'static str {
        match self {
            Actor::User => "user",
            Actor::Claude => "claude",
        }
    }

    pub fn parse(s: &str) -> Option<Actor> {
        Actor::ALL.iter().find(|(n, _)| *n == s).map(|&(_, v)| v)
    }

    pub fn assignee(self) -> Assignee {
        match self {
            Actor::User => Assignee::User,
            Actor::Claude => Assignee::Claude,
        }
    }
}

/// Who works on a task.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Assignee {
    Claude,
    User,
    None,
}

impl Assignee {
    pub const ALL: [(&'static str, Assignee); 3] = [
        ("claude", Assignee::Claude),
        ("user", Assignee::User),
        ("none", Assignee::None),
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Assignee::Claude => "claude",
            Assignee::User => "user",
            Assignee::None => "none",
        }
    }

    pub fn parse(s: &str) -> Option<Assignee> {
        Assignee::ALL.iter().find(|(n, _)| *n == s).map(|&(_, v)| v)
    }
}

/// `- 2026-11-29 15:40 claude: started.` A line in another shape is kept as its text, `at` and `by`
/// empty.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogEntry {
    /// Local time, `YYYY-MM-DD HH:MM`.
    pub at: Option<String>,
    /// `claude`, `user`, or what a hand-written line names.
    pub by: Option<String>,
    pub text: String,
}

/// Not one of the three known ones: kept as it is. The text before the first heading has no
/// heading.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Section {
    pub heading: Option<String>,
    pub text: String,
}

/// A field of a newer Kodare's, or of somebody else's.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Kept {
    pub key: String,
    /// Its whole lines, the key's first.
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub schema_version: u32,
    /// Equal to the file name.
    pub id: String,
    pub title: String,
    pub status: Status,
    /// RFC 3339 with an offset.
    pub created_at: String,
    pub updated_at: String,
    pub created_by: Actor,
    pub assignee: Assignee,
    pub labels: Vec<String>,
    /// Set exactly while the status is `blocked`.
    pub blocked_reason: Option<String>,
    /// Where `unblock` returns; only while blocked.
    pub blocked_from: Option<Status>,
    /// Findings, roadmap IDs, decisions, issues.
    pub refs: Vec<String>,
    /// Front matter this Kodare does not know, as it stands in the file: written back unchanged.
    #[serde(skip)]
    pub kept: Vec<Kept>,
    /// Markdown without the heading, blank lines around it trimmed.
    pub description: String,
    /// Markdown, like the description.
    pub done_when: String,
    /// In their order.
    pub sections: Vec<Section>,
    pub log: Vec<LogEntry>,
}

/// A parallel agent's name: that of its worktree's folder. It stands in a log line.
pub fn is_agent_name(s: &str) -> bool {
    (1..=64).contains(&s.len())
        && s.as_bytes()[0].is_ascii_alphanumeric()
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
}

/// The log line of a start. The agent is told in the log, not in a field: the Kodares up to 26.4.1101 cannot read a task
/// file with a field they do not know.
pub fn started_line(agent: Option<&str>) -> String {
    match agent {
        Some(name) => format!("started (agent {name})."),
        None => "started.".into(),
    }
}

/// The agent of a [`started_line`]; the inner None is the main session.
pub fn started_by(text: &str) -> Option<Option<&str>> {
    if text == "started." {
        return Some(None);
    }
    let name = text.strip_prefix("started (agent ")?.strip_suffix(").")?;
    is_agent_name(name).then_some(Some(name))
}

impl LogEntry {
    /// The user moved the task to a status.
    fn users_move(&self) -> bool {
        let to = self.text.strip_prefix("moved to ");
        self.by.as_deref() == Some(Actor::User.as_str())
            && to.is_some_and(|to| {
                Status::ALL.iter().any(|(_, s)| {
                    to.strip_prefix(s.label())
                        .is_some_and(|rest| rest == "." || rest.starts_with(" — "))
                })
            })
    }
}

impl Task {
    /// The parallel agent of Claude Code's that has the task; None: the main session, the user or nobody. What the user moves
    /// is told to the main session, which has it from then on.
    pub fn agent(&self) -> Option<&str> {
        if self.assignee != Assignee::Claude || matches!(self.status, Status::Todo | Status::Done) {
            return None;
        }
        self.log
            .iter()
            .rev()
            .find_map(|l| started_by(&l.text).or_else(|| l.users_move().then_some(None)))
            .flatten()
    }

    pub fn last_log(&self) -> Option<&LogEntry> {
        self.log.last()
    }
}

/// `TASK-` and six digits.
pub fn is_task_id(s: &str) -> bool {
    s.strip_prefix(ID_PREFIX)
        .is_some_and(|d| d.len() == 6 && d.bytes().all(|b| b.is_ascii_digit()))
}

pub fn number_of(id: &str) -> Option<u32> {
    is_task_id(id).then(|| id[ID_PREFIX.len()..].parse().ok())?
}

pub fn id_of(n: u32) -> String {
    format!("{ID_PREFIX}{n:06}")
}

pub fn file_name(id: &str) -> String {
    format!("{id}.md")
}

/// When the name looks like a task file (`TASK-….md`); the ID may still be malformed.
pub fn claimed_id(name: &str) -> Option<&str> {
    name.strip_suffix(".md")
        .filter(|stem| stem.starts_with(ID_PREFIX))
}

/// In both forms a task file uses: RFC 3339 with the local offset, and the log's local minute
/// (`2026-11-29 15:10`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Stamp {
    pub rfc3339: String,
    pub log: String,
}

impl Stamp {
    /// In the local time zone.
    pub fn local(t: SystemTime) -> Stamp {
        let secs = ms(t) / 1000;
        Stamp::with_offset(secs, local_offset(secs))
    }

    /// Unix seconds, and the UTC offset in seconds.
    pub fn with_offset(secs: i64, offset: i64) -> Stamp {
        let local = date_time(secs + offset);
        let sign = if offset < 0 { '-' } else { '+' };
        let off = offset.abs();
        Stamp {
            rfc3339: format!("{local}{sign}{:02}:{:02}", off / 3600, off % 3600 / 60),
            log: local[..local.len() - 3].replace('T', " "),
        }
    }
}
