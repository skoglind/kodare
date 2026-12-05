//! The task file's model (T-TASK-a, D-200): one Markdown file per task, `<aiws>/tasks/TASK-NNNNNN.md`, YAML front
//! matter with the fields below and a body of `## Description`, `## Done when` and `## Log` (any other `##` section is
//! kept as it is). Serialised camelCase for the CLI's `--json` and the IPC.

use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

/// The only `schema_version` this Kodare reads and writes.
pub const SCHEMA_VERSION: u32 = 1;
/// The tasks folder in an AI workspace.
pub const TASKS_DIR: &str = "tasks";
/// The order file in the tasks folder.
pub const BACKLOG_FILE: &str = "backlog.yaml";
/// The protocol for agents, written by Kodare (never read as a task).
pub const README: &str = "README.md";
/// A task ID is this prefix and six digits.
pub const ID_PREFIX: &str = "TASK-";
/// The highest task number.
pub const MAX_NUMBER: u32 = 999_999;

/// A task's status (five, fixed; DEC-000018).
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
    /// Every status with its file name, in the board's column order.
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

    /// The name shown to people (`In Progress`).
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

/// Who did something: the user (in Kodare, or `kodare-task --as user`) or Claude Code (`kodare-task`).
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

    /// The assignee this actor stands for.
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

/// One line of a task's `## Log`: `- 2026-11-29 15:40 claude: started.` A line in another shape is kept as its text
/// (without the list mark), `at` and `by` empty.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogEntry {
    /// Local time, `YYYY-MM-DD HH:MM`.
    pub at: Option<String>,
    /// `claude`, `user` (or what a hand-written line names).
    pub by: Option<String>,
    pub text: String,
}

/// A `##` section of the body that is not one of the three known ones, kept as it is (the text before the first
/// heading has no heading).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Section {
    pub heading: Option<String>,
    pub text: String,
}

/// A task file, parsed and valid.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub schema_version: u32,
    /// `TASK-NNNNNN`, equal to the file name.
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
    /// The status before `blocked` (where `unblock` returns); only while blocked.
    pub blocked_from: Option<Status>,
    /// Free references: findings, roadmap IDs, decisions, issues.
    pub refs: Vec<String>,
    /// The `## Description` section's Markdown (without the heading, blank lines around it trimmed).
    pub description: String,
    /// The `## Done when` section's Markdown.
    pub done_when: String,
    /// Other sections, in their order.
    pub sections: Vec<Section>,
    pub log: Vec<LogEntry>,
}

impl Task {
    /// The last log entry, if any.
    pub fn last_log(&self) -> Option<&LogEntry> {
        self.log.last()
    }
}

/// Whether `s` is a task ID: `TASK-` and six digits.
pub fn is_task_id(s: &str) -> bool {
    s.strip_prefix(ID_PREFIX)
        .is_some_and(|d| d.len() == 6 && d.bytes().all(|b| b.is_ascii_digit()))
}

/// The number of a task ID.
pub fn number_of(id: &str) -> Option<u32> {
    is_task_id(id).then(|| id[ID_PREFIX.len()..].parse().ok())?
}

/// The ID of number `n`.
pub fn id_of(n: u32) -> String {
    format!("{ID_PREFIX}{n:06}")
}

/// A task's file name.
pub fn file_name(id: &str) -> String {
    format!("{id}.md")
}

/// The task ID a file name claims, when it looks like a task file (`TASK-….md`); the ID may still be malformed.
pub fn claimed_id(name: &str) -> Option<&str> {
    name.strip_suffix(".md")
        .filter(|stem| stem.starts_with(ID_PREFIX))
}

/// When something happened, in both forms a task file uses: the front matter's RFC 3339 time with the local offset
/// (`2026-11-29T15:10:00+01:00`) and the log's local minute (`2026-11-29 15:10`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Stamp {
    pub rfc3339: String,
    pub log: String,
}

impl Stamp {
    /// `t` in the local time zone.
    pub fn local(t: SystemTime) -> Stamp {
        let secs = t
            .duration_since(UNIX_EPOCH)
            .map(|d| i64::try_from(d.as_secs()).unwrap_or(i64::MAX))
            .unwrap_or(0);
        Stamp::with_offset(secs, local_offset(secs))
    }

    /// Unix seconds `secs` at UTC offset `offset` seconds.
    pub fn with_offset(secs: i64, offset: i64) -> Stamp {
        let local = secs + offset;
        let (days, rem) = (local.div_euclid(86_400), local.rem_euclid(86_400));
        let (y, m, d) = civil_from_days(days);
        let (h, mi, s) = (rem / 3600, rem % 3600 / 60, rem % 60);
        let sign = if offset < 0 { '-' } else { '+' };
        let off = offset.abs();
        Stamp {
            rfc3339: format!(
                "{y:04}-{m:02}-{d:02}T{h:02}:{mi:02}:{s:02}{sign}{:02}:{:02}",
                off / 3600,
                off % 3600 / 60
            ),
            log: format!("{y:04}-{m:02}-{d:02} {h:02}:{mi:02}"),
        }
    }
}

/// The local time zone's offset from UTC at Unix time `secs`, in seconds (0 when it cannot be read).
#[cfg(unix)]
fn local_offset(secs: i64) -> i64 {
    // `time_t` and `c_long` are i64 on the 64-bit targets Kodare builds for.
    let t = secs as libc::time_t;
    // SAFETY: `tm` is plain data, zeroed, and filled by localtime_r, which is thread-safe.
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    // SAFETY: valid pointers to a `time_t` and a `tm` for the call.
    let filled = unsafe { !libc::localtime_r(&t, &mut tm).is_null() };
    if filled {
        tm.tm_gmtoff as i64
    } else {
        0
    }
}

/// The local time zone's offset from UTC at Unix time `secs`, in seconds (0 when it cannot be read): the UTC time
/// turned into local time by the system's own rules for that date (`SystemTimeToTzSpecificLocalTime`).
#[cfg(windows)]
fn local_offset(secs: i64) -> i64 {
    use windows_sys::Win32::Foundation::{FILETIME, SYSTEMTIME};
    use windows_sys::Win32::System::Time::{
        FileTimeToSystemTime, SystemTimeToFileTime, SystemTimeToTzSpecificLocalTime,
    };
    const EPOCH_TICKS: i64 = 116_444_736_000_000_000;
    let ticks = secs.saturating_mul(10_000_000).saturating_add(EPOCH_TICKS);
    let ft = FILETIME {
        dwLowDateTime: ticks as u32,
        dwHighDateTime: (ticks >> 32) as u32,
    };
    // SAFETY: plain data, filled by the calls below; every pointer is valid for its call.
    unsafe {
        let mut utc: SYSTEMTIME = std::mem::zeroed();
        let mut local: SYSTEMTIME = std::mem::zeroed();
        let mut back: FILETIME = std::mem::zeroed();
        if FileTimeToSystemTime(&ft, &mut utc) == 0
            || SystemTimeToTzSpecificLocalTime(std::ptr::null(), &utc, &mut local) == 0
            || SystemTimeToFileTime(&local, &mut back) == 0
        {
            return 0;
        }
        let local_ticks = (i64::from(back.dwHighDateTime) << 32) | i64::from(back.dwLowDateTime);
        (local_ticks - ticks) / 10_000_000
    }
}

/// Year, month and day of `days` since 1970-01-01 (H. Hinnant's algorithm).
fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_and_names() {
        assert!(is_task_id("TASK-000001"));
        for bad in ["TASK-1", "TASK-0000001", "task-000001", "TASK-00000a", ""] {
            assert!(!is_task_id(bad), "{bad}");
        }
        assert_eq!(id_of(12), "TASK-000012");
        assert_eq!(number_of("TASK-000012"), Some(12));
        assert_eq!(file_name("TASK-000012"), "TASK-000012.md");
        assert_eq!(claimed_id("TASK-000012.md"), Some("TASK-000012"));
        assert_eq!(claimed_id("TASK-x.md"), Some("TASK-x"));
        assert_eq!(claimed_id("README.md"), None);
        assert_eq!(claimed_id("TASK-000012.txt"), None);
    }

    #[test]
    fn stamps() {
        // 2026-11-29T14:10:00Z
        let secs = 1_795_961_400;
        let s = Stamp::with_offset(secs, 3600);
        assert_eq!(s.rfc3339, "2026-11-29T15:10:00+01:00");
        assert_eq!(s.log, "2026-11-29 15:10");
        let s = Stamp::with_offset(secs, -5 * 3600 - 1800);
        assert_eq!(s.rfc3339, "2026-11-29T08:40:00-05:30");
        assert_eq!(
            Stamp::with_offset(secs, 0).rfc3339,
            "2026-11-29T14:10:00+00:00"
        );
        assert!(crate::decisions::validate::is_time(
            &Stamp::local(SystemTime::now()).rfc3339
        ));
    }

    #[test]
    fn statuses_round_trip() {
        for (name, s) in Status::ALL {
            assert_eq!(Status::parse(name), Some(s));
            assert_eq!(s.as_str(), name);
        }
        assert_eq!(Status::parse("doing"), None);
    }
}
