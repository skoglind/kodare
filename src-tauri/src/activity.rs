//! The project's activity events (REQ-ACT-01..03, AC-M12-01, AC-M12-02, T-M12-01, D-083).
//!
//! Kodare's own actions and Claude Code session observations are appended to `<root>/.kodare/activity.jsonl`, one
//! versioned JSON object per line: `{version, ts, source, kind, data}` (`ts` in milliseconds since the epoch). Git
//! commits are read from Git and never stored here. Kodare's actions ([`KODARE_KINDS`]): a document saved, a decision
//! answered, a decision created or closed (as Kodare's derivation saw it, [`decision_events`]), a reply, resolve or
//! comment sent to GitHub, a Jira comment or transition, an Explorer rename, move or trash (T-INV-54, DEC-000014
//! `activity_events`). Each event holds facts only (an ID, a path, an issue key, a repository and number): never text
//! a person or an AI wrote.
//!
//! - The file is capped at [`MAX_BYTES`]: an append that would pass the cap first renames the file to
//!   `activity.1.jsonl` (replacing the previous one), so at most two files exist.
//! - Appends are serialised per process ([`Activity`]) and opened with `O_APPEND | O_NOFOLLOW`; a `.kodare` that is
//!   a link, or an activity file that is one, is refused (the folder may come from a cloned repository).
//! - The reader is tolerant: a line that is not an event of a known version is skipped and counted, never fatal.
//! - Recording never fails the action it records: a failed append is reported on stderr only.
//! - An answer given in Kodare (`decision.answered`) is also kept in the never-rotated `answers.jsonl`, the record the
//!   decision UI's provenance is looked up in (T-DEC-05, D-159).
//!
//! The line format, the key, the file access and the provenance records live in [`kodare_core::activity`] (re-exported
//! here), so the `kodare-decision` CLI reads provenance the same way (T-INV-49, SEC-12).

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::Serialize;

use crate::agents::Session;
use crate::aiws::context::Base;
use crate::fs::guard::{FileRef, RootKind};
use crate::project::registry::KODARE_DIR;

pub use kodare_core::activity::{
    answer_records, append, files, now_ms, provenance, sha256_hex, AnsweredData, AnsweredRecord,
    Event, EventSource, Key, Provenance, ANSWERS_FILE, ANSWERS_MAX_BYTES, DECISION_ANSWERED, FILE,
    KEY_FILE, MAX_BYTES, MAX_LINE, ROTATED, SESSIONS_FILE, SESSIONS_ROTATED, VERSION,
};
use kodare_core::activity::{append_line, each_line, open_kodare, FUTURE_SLACK_MS};
use kodare_core::decisions::model::is_decision_id;

/// Text values in event data are cut to this many characters.
const MAX_TEXT: usize = 500;

/// Cuts a text value for event data.
pub fn text(s: &str) -> String {
    s.chars().take(MAX_TEXT).collect()
}

/// The activity file of a project root.
pub fn file_of(root: &Path) -> PathBuf {
    root.join(KODARE_DIR).join(FILE)
}

/// The kinds each source records; a stored line of another kind is not shown (F-M12-R-04).
pub const KODARE_KINDS: &[&str] = &[
    "document.saved",
    "jira.transition",
    "jira.commented",
    "decision.answered",
    "decision.created",
    "decision.closed",
    "github.replied",
    "github.resolved",
    "github.commented",
    "file.renamed",
    "file.moved",
    "file.trashed",
    "initialization.delivered",
];
pub const SESSION_KINDS: &[&str] = &["session.appeared", "session.changed", "session.disappeared"];

fn known(source: EventSource, kind: &str) -> bool {
    match source {
        EventSource::Kodare => KODARE_KINDS.contains(&kind),
        EventSource::Session => SESSION_KINDS.contains(&kind),
    }
}

/// What [`read`] found.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityRead {
    /// Oldest first; at most [`MAX_SHOWN`] per source (the newest).
    pub events: Vec<Event>,
    /// Lines not shown: corrupt, not authenticated by this Kodare's key (shipped with a repository, written by
    /// something else, or by Kodare on another machine), or a source or kind Kodare does not record.
    pub skipped: usize,
    /// Lines of another format version (a newer Kodare): not shown, noted without alarm (F-M12-Q-04).
    pub other_version: usize,
}

/// Reads both sources' files (rotated, then current). A missing file is empty; an unreadable one counts as
/// skipped.
pub fn read(root: &Path, key: &Key) -> ActivityRead {
    let mut out = ActivityRead {
        events: Vec::new(),
        skipped: 0,
        other_version: 0,
    };
    let Ok(dir) = open_kodare(root) else {
        return out;
    };
    let latest = now_ms() + FUTURE_SLACK_MS;
    for source in [EventSource::Kodare, EventSource::Session] {
        let (current, rotated) = files(source);
        let mut events = Vec::new();
        for name in [rotated, current] {
            let (mut skipped, mut other_version) = (0, 0);
            // Bounded: the writer keeps each file under the cap; a larger file is read up to twice the cap.
            let read = each_line(&dir, name, 2 * MAX_BYTES, |line| match key.verify(line) {
                Some(Err(_)) => other_version += 1,
                Some(Ok(e))
                    if e.source == source
                        && known(source, &e.kind)
                        && e.ts > 0
                        && e.ts <= latest =>
                {
                    events.push(e)
                }
                _ => skipped += 1,
            });
            out.skipped += skipped + usize::from(read.is_err());
            out.other_version += other_version;
        }
        let cut = events.len().saturating_sub(MAX_SHOWN);
        out.events.extend(events.drain(cut..));
    }
    // Stable: equal times keep file order.
    out.events.sort_by_key(|e| e.ts);
    out
}

/// The managed recorder: serialises appends, holds the key and keeps the previous session poll for observations.
/// Clones share it. `Default` uses a key for this run only (tests); the app uses [`Activity::load`].
#[derive(Clone)]
pub struct Activity {
    inner: Arc<Inner>,
}

struct Inner {
    key: Key,
    lock: Mutex<()>,
    sessions: Mutex<Option<Observed>>,
}

impl Default for Activity {
    fn default() -> Self {
        Self::with_key(Key::random())
    }
}

impl Activity {
    pub fn with_key(key: Key) -> Self {
        Self {
            inner: Arc::new(Inner {
                key,
                lock: Mutex::new(()),
                sessions: Mutex::new(None),
            }),
        }
    }

    /// With the key from Kodare's config folder; without one, a key for this run (its events are not shown after a
    /// restart) and a note on stderr.
    pub fn load(config_dir: Option<&Path>) -> Self {
        match config_dir.map(Key::load_or_create) {
            Some(Ok(key)) => Self::with_key(key),
            other => {
                let why = match other {
                    Some(Err(e)) => e.to_string(),
                    _ => "no config folder".to_owned(),
                };
                crate::diag_warn!(
                    "activity",
                    "kodare: activity key not available ({why}); events are kept for this run only"
                );
                Self::default()
            }
        }
    }

    pub fn key(&self) -> &Key {
        &self.inner.key
    }

    /// Appends `event` to the project at `root`; a failure is reported on stderr, never returned.
    pub fn record(&self, root: &Path, event: &Event) {
        let _guard = self.inner.lock.lock().unwrap_or_else(|e| e.into_inner());
        if let Err(e) = append(root, &self.inner.key, event) {
            crate::diag_warn!(
                "activity",
                "kodare: activity event {} not recorded in {}: {e}",
                event.kind,
                root.display()
            );
        }
    }

    /// Records an answer given through Kodare's UI (T-DEC-05; called by the answer command, T-M6-04, after the
    /// exclusive create succeeded): `decision.answered` in `activity.jsonl` and in the never-rotated `answers.jsonl`.
    /// Never fails the answer: a failed append is reported on stderr and the answer then shows as external. Malformed
    /// data is not recorded.
    pub fn record_answer(&self, root: &Path, data: &AnsweredData) {
        if !data.valid() {
            crate::diag_warn!(
                "activity",
                "kodare: decision.answered not recorded: malformed record"
            );
            return;
        }
        let Ok(json) = serde_json::to_value(data) else {
            return;
        };
        let event = Event::new(EventSource::Kodare, DECISION_ANSWERED, json);
        let _guard = self.inner.lock.lock().unwrap_or_else(|e| e.into_inner());
        let written = append(root, &self.inner.key, &event).and_then(|()| {
            let line = self.inner.key.line(&event)?;
            append_line(root, &line, ANSWERS_FILE, None, ANSWERS_MAX_BYTES)
        });
        if let Err(e) = written {
            crate::diag_warn!(
                "activity",
                "kodare: decision.answered for {} not recorded in {}: {e}",
                data.answer_file,
                root.display()
            );
        }
    }

    /// [`answer_records`] with this install's key.
    pub fn answer_records(&self, root: &Path) -> HashMap<String, AnsweredRecord> {
        answer_records(root, &self.inner.key)
    }

    /// Records the changes since the previous poll of the live sessions (`roots`: the open projects).
    pub fn observe_sessions(&self, sessions: &[Session], roots: &[(String, PathBuf)]) {
        let now = Observed::of(sessions, roots);
        let changes = {
            let mut prev = self
                .inner
                .sessions
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let changes = prev
                .as_ref()
                .map(|p| observe(p, &now, now_ms()))
                .unwrap_or_default();
            *prev = Some(now);
            changes
        };
        for (project, event) in changes {
            if let Some((_, root)) = roots.iter().find(|(id, _)| *id == project) {
                self.record(root, &event);
            }
        }
    }
}

/// What one poll of the live sessions saw: per open project, its sessions by identity.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Observed {
    pub projects: HashSet<String>,
    pub sessions: HashMap<String, HashMap<String, Seen>>,
}

/// The parts of a session an observation reports. Not its name: Claude Code may have generated it (REQ-WS-06,
/// F-M12-A-03).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Seen {
    pub id: Option<String>,
    pub session_id: Option<String>,
    pub kind: Option<String>,
    pub state: Option<String>,
    pub status: Option<String>,
}

/// A session's identity across polls: the background job id, else the session id, else the process id.
fn identity(s: &Session) -> Option<String> {
    s.id.as_ref()
        .map(|i| format!("job:{i}"))
        .or_else(|| s.session_id.as_ref().map(|i| format!("session:{i}")))
        .or_else(|| s.pid.map(|p| format!("pid:{p}")))
}

impl Observed {
    pub fn of(sessions: &[Session], roots: &[(String, PathBuf)]) -> Self {
        let mut o = Observed {
            projects: roots.iter().map(|(id, _)| id.clone()).collect(),
            sessions: HashMap::new(),
        };
        for s in sessions {
            let Some(key) = identity(s) else { continue };
            for p in &s.projects {
                o.sessions.entry(p.clone()).or_default().insert(
                    key.clone(),
                    Seen {
                        id: s.id.clone(),
                        session_id: s.session_id.clone(),
                        kind: s.kind.clone(),
                        state: s.state.clone(),
                        status: s.status.clone(),
                    },
                );
            }
        }
        o
    }
}

fn seen_data(s: &Seen) -> serde_json::Map<String, serde_json::Value> {
    let mut m = serde_json::Map::new();
    m.insert("observed".into(), true.into());
    let mut put = |k: &str, v: &Option<String>| {
        if let Some(v) = v {
            m.insert(k.into(), text(v).into());
        }
    };
    put("id", &s.id);
    put("sessionId", &s.session_id);
    put("sessionKind", &s.kind);
    put("state", &s.state);
    put("status", &s.status);
    m
}

/// The observations between two polls (AC-M12-02): per project, a session that appeared, changed state or status,
/// or disappeared. A project not open at the previous poll gets no observations yet (its sessions are its baseline),
/// and a project closed since gets none. Sorted for a stable order.
pub fn observe(prev: &Observed, now: &Observed, ts: i64) -> Vec<(String, Event)> {
    let empty = HashMap::new();
    let mut out = Vec::new();
    let mut projects: Vec<&String> = now
        .projects
        .iter()
        .filter(|p| prev.projects.contains(*p))
        .collect();
    projects.sort();
    for project in projects {
        let before = prev.sessions.get(project).unwrap_or(&empty);
        let after = now.sessions.get(project).unwrap_or(&empty);
        let mut keys: Vec<&String> = before.keys().chain(after.keys()).collect();
        keys.sort();
        keys.dedup();
        for key in keys {
            let (kind, data) = match (before.get(key), after.get(key)) {
                (None, Some(a)) => ("session.appeared", seen_data(a)),
                (Some(b), None) => ("session.disappeared", seen_data(b)),
                (Some(b), Some(a)) if b.state != a.state || b.status != a.status => {
                    let mut d = seen_data(a);
                    let mut was = serde_json::Map::new();
                    if let Some(v) = &b.state {
                        was.insert("state".into(), text(v).into());
                    }
                    if let Some(v) = &b.status {
                        was.insert("status".into(), text(v).into());
                    }
                    d.insert("before".into(), was.into());
                    ("session.changed", d)
                }
                _ => continue,
            };
            out.push((
                project.clone(),
                Event {
                    version: VERSION,
                    ts,
                    source: EventSource::Session,
                    kind: kind.into(),
                    data: data.into(),
                },
            ));
        }
    }
    out
}

/// At most this many stored events per source are sent to the widget (the newest).
pub const MAX_SHOWN: usize = 1000;
/// Git commits shown in the Activity stream (AC-M12-03).
pub const GIT_COMMITS: usize = 100;

/// What the Activity widget shows (`activity_read`, T-M12-02).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityView {
    /// The newest stored events, oldest first.
    pub events: Vec<Event>,
    pub skipped: usize,
    pub other_version: usize,
    /// The last commits (None with `git_error`).
    pub git: Option<crate::git::GitLog>,
    pub git_error: Option<String>,
    /// `<aiws>/worklog/worklog.md` with its root (the project's, or the AI workspace's outside it, T-M5-06) when it is
    /// a file there; None: "No worklog".
    pub worklog: Option<FileRef>,
}

/// The project's Activity with its AI workspace's files read under `aiws` (None: it cannot be read): stored events,
/// the last Git commits, the worklog.
pub fn view(root: &Path, aiws: Option<&Base>, key: &Key) -> ActivityView {
    let read = read(root, key);
    let (git, git_error) = match crate::git::log(root, crate::git::LogRange::Last(GIT_COMMITS)) {
        Ok(log) => (Some(log), None),
        Err(e) => (None, Some(e.0)),
    };
    ActivityView {
        events: read.events,
        skipped: read.skipped,
        other_version: read.other_version,
        git,
        git_error,
        worklog: aiws.and_then(|b| {
            b.file(&Path::new(crate::worklog::WORKLOG_DIR).join(crate::worklog::WORKLOG_NAME))
        }),
    }
}

#[tauri::command]
pub async fn activity_read(
    registry: tauri::State<'_, crate::project::registry::Registry>,
    activity: tauri::State<'_, Activity>,
    id: String,
) -> crate::error::AppResult<ActivityView> {
    let root = registry.root(&id)?;
    let project_id = registry.project_id(&id)?;
    let activity = activity.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let ctx = crate::aiws::context(&root, &project_id);
        view(&root, ctx.base.as_ref(), activity.key())
    })
    .await
    .map_err(|e| crate::error::AppError::Io(e.to_string()))
}

// --- The producers (T-M12-01), as functions the commands call and the tests reach (F-M12-Q-01). ---

/// A document write: recorded as `document.saved {path}` when it saved (a conflict wrote nothing).
pub fn record_write(
    activity: &Activity,
    root: &Path,
    path: &str,
    outcome: &crate::fs::write::WriteOutcome,
) {
    record_write_in(activity, root, RootKind::Project, path, outcome);
}

/// [`record_write`] for a file under `kind` of the project at `root`: a file in the AI workspace outside the project
/// is recorded in the project's Activity with `root: "aiWorkspace"` (T-M5-02), so its path is not taken for a
/// project path.
pub fn record_write_in(
    activity: &Activity,
    root: &Path,
    kind: RootKind,
    path: &str,
    outcome: &crate::fs::write::WriteOutcome,
) {
    // Kodare's own prompts folder (TASK-000076) is not the project's: its saves are not the project's events.
    if kind == RootKind::Prompts {
        return;
    }
    if matches!(outcome, crate::fs::write::WriteOutcome::Saved { .. }) {
        let data = if kind.is_project() {
            serde_json::json!({ "path": text(path) })
        } else {
            serde_json::json!({ "path": text(path), "root": kind })
        };
        let event = Event::new(EventSource::Kodare, "document.saved", data);
        activity.record(root, &event);
    }
}

/// A done Jira transition: recorded in `project` when it is an open project (`root_of` answers None otherwise).
pub fn record_transition(
    activity: &Activity,
    root_of: impl Fn(&str) -> Option<PathBuf>,
    project: Option<&str>,
    key: &str,
    id: &str,
    to: Option<&str>,
) {
    if let Some(root) = project.and_then(root_of) {
        let event = Event::new(
            EventSource::Kodare,
            "jira.transition",
            crate::jira::transition_data(key, id, to),
        );
        activity.record(&root, &event);
    }
}

/// An `agents_list` answer: only the live list (`all` false) is observed; the list with completed jobs would make
/// every finished job "appear" and "disappear" (D-083).
pub fn observe_answer(
    activity: &Activity,
    all: bool,
    sessions: &[Session],
    roots: &[(String, PathBuf)],
) {
    if !all {
        activity.observe_sessions(sessions, roots);
    }
}

// --- T-INV-54 (DEC-000014 `activity_events`): decisions, GitHub, Jira comments, Explorer file actions ---

/// The Explorer actions recorded (rename, move, trash; not create, copy or duplicate).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FileAction {
    Renamed,
    Moved,
    Trashed,
}

impl FileAction {
    pub fn kind(self) -> &'static str {
        match self {
            FileAction::Renamed => "file.renamed",
            FileAction::Moved => "file.moved",
            FileAction::Trashed => "file.trashed",
        }
    }
}

/// An Explorer action that succeeded on `path` (wire form) under `kind` of the project at `root`: `to` is the new path
/// (rename, move), `folder` whether the entry is a folder (a folder's row opens nothing). A path in the AI workspace
/// outside the project names its root, as [`record_write_in`] does.
pub fn record_file_action(
    activity: &Activity,
    root: &Path,
    kind: RootKind,
    action: FileAction,
    path: &str,
    to: Option<&str>,
    folder: bool,
) {
    let mut d = serde_json::Map::new();
    d.insert("path".into(), text(path).into());
    if let Some(to) = to {
        d.insert("to".into(), text(to).into());
    }
    if !kind.is_project() {
        d.insert(
            "root".into(),
            serde_json::to_value(kind).unwrap_or_default(),
        );
    }
    if folder {
        d.insert("folder".into(), true.into());
    }
    activity.record(
        root,
        &Event::new(EventSource::Kodare, action.kind(), d.into()),
    );
}

/// Whether `path` under `root` is a folder now, not following a last link: asked before a trash and after a rename
/// or move, for the row's wording.
pub fn is_folder(root: &Path, path: &Path) -> bool {
    fs::symlink_metadata(root.join(path)).is_ok_and(|m| m.is_dir())
}

/// What was sent to GitHub from a pull request's document.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GithubAction {
    /// A reply in a review thread.
    Replied,
    /// A review thread resolved (`true`) or unresolved.
    Resolved(bool),
    /// A conversation comment on the pull request (T-INV-40).
    Commented,
}

/// A write to GitHub that was done (or found done after a failure), recorded in `project` when it is an open project
/// and the pull request is named (`repo`, `number`): a write from a document of no open project is not recorded.
pub fn record_github(
    activity: &Activity,
    root_of: impl Fn(&str) -> Option<PathBuf>,
    project: Option<&str>,
    repo: Option<&str>,
    number: Option<u64>,
    action: GithubAction,
) {
    let (Some(root), Some(repo), Some(number)) = (project.and_then(root_of), repo, number) else {
        return;
    };
    let mut d = serde_json::Map::new();
    d.insert("repo".into(), text(repo).into());
    d.insert("number".into(), number.into());
    let kind = match action {
        GithubAction::Replied => "github.replied",
        GithubAction::Resolved(resolved) => {
            d.insert("resolved".into(), resolved.into());
            "github.resolved"
        }
        GithubAction::Commented => "github.commented",
    };
    activity.record(&root, &Event::new(EventSource::Kodare, kind, d.into()));
}

/// A Jira comment that was posted (or found posted after a failure) on issue `key`, recorded in `project` when it is
/// an open project.
pub fn record_jira_comment(
    activity: &Activity,
    root_of: impl Fn(&str) -> Option<PathBuf>,
    project: Option<&str>,
    key: &str,
) {
    if let Some(root) = project.and_then(root_of) {
        let data = serde_json::json!({ "key": text(key) });
        activity.record(
            &root,
            &Event::new(EventSource::Kodare, "jira.commented", data),
        );
    }
}

/// The decisions created and closed between two derivations of one project's `decisions/` folder (the app's; the CLI
/// records nothing, D-132): a decision that is now pending with a valid decision file it did not have before is
/// `decision.created {decisionId}`; one that was open (any status but superseded or withdrawn) and is now superseded
/// or withdrawn is `decision.closed {decisionId, status, supersededBy?}`. Nothing else: an answer is recorded where it
/// is written (`decision.answered`), and a decision that leaves the folder is no event. The first derivation of a
/// project, of a moved AI workspace or after the folder was unavailable is the caller's silent baseline, as for
/// session observations (D-083). Sorted by ID.
pub fn decision_events(
    prev: &kodare_core::decisions::status::Inbox,
    now: &kodare_core::decisions::status::Inbox,
) -> Vec<Event> {
    use kodare_core::decisions::status::Status;
    let closed = |s: Status| matches!(s, Status::Superseded | Status::Withdrawn);
    let before: HashMap<&str, _> = prev.decisions().map(|d| (d.id.as_str(), d)).collect();
    let mut decisions: Vec<_> = now.decisions().filter(|d| is_decision_id(&d.id)).collect();
    decisions.sort_by(|a, b| a.id.cmp(&b.id));
    let mut out = Vec::new();
    for d in decisions {
        let was = before.get(d.id.as_str());
        if d.status == Status::Pending
            && d.decision.is_some()
            && !was.is_some_and(|w| w.decision.is_some())
        {
            let data = serde_json::json!({ "decisionId": d.id });
            out.push(Event::new(EventSource::Kodare, "decision.created", data));
        }
        if closed(d.status) && was.is_some_and(|w| !closed(w.status)) {
            let mut data = serde_json::Map::new();
            data.insert("decisionId".into(), d.id.clone().into());
            let superseded = d.status == Status::Superseded;
            let status = if superseded {
                "superseded"
            } else {
                "withdrawn"
            };
            data.insert("status".into(), status.into());
            if let Some(by) = d
                .superseded_by
                .iter()
                .find(|b| superseded && is_decision_id(b))
            {
                data.insert("supersededBy".into(), by.clone().into());
            }
            out.push(Event::new(
                EventSource::Kodare,
                "decision.closed",
                data.into(),
            ));
        }
    }
    out
}
