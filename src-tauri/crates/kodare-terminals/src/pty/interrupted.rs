//! Going on in a Claude Code session that Kodare closed or that was killed (`crate::session_keep` keeps what is needed):
//! which one a project has, and what the session is told.

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

use kodare_core::agent::AgentId;
use kodare_core::files;
use kodare_core::line::line_title;
use serde::{Deserialize, Serialize};

use super::session::KILL_GRACE;
use crate::session_keep::{mark_closed, read, Kept};
use kodare_core::tasks::InProgress;

/// The folder of the kept files, in Kodare's state folder.
pub const SESSIONS_DIR: &str = "sessions";
/// Claude Code removes its transcripts after 30 days by default.
const KEPT_FOR: Duration = Duration::from_secs(30 * 24 * 3600);
/// The longest a project's start waits for the Claude Code that was closed just before to end.
const ENDS_WITHIN: Duration = KILL_GRACE.saturating_mul(2);
/// The most agents and commands named to the session.
const MAX_TOLD: usize = 10;

/// The first prompt of a session that goes on with its work. What it is to know comes with `SessionStart`.
pub const GO_ON: &str = "Kodare: go on with the work that was interrupted.";

/// A session of the project was killed; the pane offers to go on in it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Interrupted {
    /// It worked, or its agents did; else it waited for the user.
    pub working: bool,
}

/// The user's answer to that.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Choice {
    GoOn,
    Fresh,
}

/// The kept files' folder, made when missing.
pub fn folder(state_dir: Option<&Path>) -> Option<PathBuf> {
    let state = state_dir.filter(|d| d.is_absolute())?;
    let dir = state.join(SESSIONS_DIR);
    files::create_private_dir(state).ok()?;
    files::require_private_dir(&dir).ok()?;
    Some(dir)
}

/// Whether its Claude Code is gone: two in one session would write over each other.
fn is_over(kept: &Kept) -> bool {
    match kept.claude {
        Some(pid) => !crate::agent::is_alive(kept.agent, pid),
        // Closed before its first hook.
        None if kept.closed => true,
        None => !crate::platform::process_tree::same_program_running(kept.owner),
    }
}

fn is_open(kept: &Kept) -> bool {
    let session = kept.session.as_deref();
    session.is_some_and(|s| crate::agent::has_open(kept.agent, s, &kept.transcript))
}

/// Whether the session can be gone on with: it is over, and Claude Code still has it, for the folder it began in.
fn can_go_on(kept: &Kept) -> bool {
    kept.session.is_some()
        && is_over(kept)
        && kept.root.join(&kept.dir).is_dir()
        && (!crate::agent::has_transcript(kept.agent)
            || std::fs::symlink_metadata(&kept.transcript).is_ok_and(|m| m.is_file()))
        && !is_open(kept)
}

/// What the pane is told of the kept file `path`; None: nothing to go on with (now).
pub fn offered(path: &Path) -> Option<Interrupted> {
    let kept = read(path).filter(can_go_on)?;
    Some(Interrupted {
        working: kept.working,
    })
}

/// `agent`'s session (None: any agent's) of `project` at `root` that can be gone on with: the last one. Waits for one that was closed just now.
pub fn find(
    folder: &Path,
    project: &str,
    root: &Path,
    agent: Option<AgentId>,
) -> Option<(PathBuf, Kept)> {
    let until = Instant::now() + ENDS_WITHIN;
    loop {
        let (last, ending) = look(folder, project, root, agent);
        if !ending || Instant::now() >= until {
            return last;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// [`find`] now, and whether one that was closed still runs. Removes what is of no use: files nobody came back to, and
/// those of the project whose session never began or is gone.
fn look(
    folder: &Path,
    project: &str,
    root: &Path,
    agent: Option<AgentId>,
) -> (Option<(PathBuf, Kept)>, bool) {
    let mut last: Option<(SystemTime, PathBuf, Kept)> = None;
    let mut ending = false;
    for entry in std::fs::read_dir(folder).into_iter().flatten().flatten() {
        let path = entry.path();
        let Ok(changed) = entry.metadata().and_then(|m| m.modified()) else {
            continue;
        };
        if changed.elapsed().is_ok_and(|age| age > KEPT_FOR) {
            let _ = std::fs::remove_file(&path);
            continue;
        }
        let its = |k: &Kept| agent.is_none_or(|agent| k.agent == agent);
        let Some(kept) = read(&path).filter(|k| k.project == project && k.root == root && its(k))
        else {
            continue;
        };
        if can_go_on(&kept) {
            if last.as_ref().is_none_or(|(at, ..)| changed > *at) {
                last = Some((changed, path, kept));
            }
        } else if is_over(&kept) && !is_open(&kept) {
            let _ = std::fs::remove_file(&path);
        } else {
            ending |= kept.closed;
        }
    }
    (last.map(|(_, path, kept)| (path, kept)), ending)
}

/// Takes the kept file, so that nobody else goes on in the session; false when somebody did.
pub fn take(path: &Path) -> bool {
    std::fs::remove_file(path).is_ok()
}

/// Forgets `agent`'s earlier sessions of `project` at `root`: another one has begun.
pub fn forget(folder: &Path, project: &str, root: &Path, agent: AgentId) {
    while let (Some((path, _)), _) = look(folder, project, root, Some(agent)) {
        if std::fs::remove_file(path).is_err() {
            return;
        }
    }
}

/// Kodare closes the terminal of the kept file, with the project or itself: the next start goes on in the session. One
/// that was killed before stays as it is, for the user to choose, but not when the desktop session ends (`asked` is
/// false): that may have ended Claude Code first.
pub fn closed(owner: &Path, path: &Path, asked: bool) {
    match read(path) {
        Some(kept) if kept.session.is_some() => {
            if asked && is_over(&kept) {
                return;
            }
            if let Err(e) = mark_closed(owner, path) {
                crate::diag_warn!("claude", "kodare: the closed session is not marked: {e}");
            }
        }
        _ => drop(std::fs::remove_file(path)),
    }
}

/// The user starts the terminal again: its session is not gone on in, unless it was killed before.
pub fn ended(path: &Path) {
    if read(path).is_none_or(|kept| !is_over(&kept)) {
        let _ = std::fs::remove_file(path);
    }
}

/// `items`, at most [`MAX_TOLD`] of them.
fn list(items: Vec<String>) -> String {
    let more = items.len().saturating_sub(MAX_TOLD);
    let mut text = items[..items.len() - more].join(", ");
    if more > 0 {
        text.push_str(&format!(" and {more} more"));
    }
    text
}

/// Whether the session has something to be told: one that was closed at rest goes on as if nothing had happened.
pub fn has_news(kept: &Kept) -> bool {
    !kept.closed || kept.working || !kept.agents.is_empty() || !kept.tasks.is_empty()
}

/// What the session is told when it goes on. `task`: the agent's task in progress now.
pub fn state_line(kept: &Kept, task: Option<&InProgress>) -> String {
    let when = if kept.working {
        "in the middle of its work"
    } else {
        "while it waited for the user"
    };
    let how = if kept.closed { "closed" } else { "killed" };
    let name = kept.agent.name();
    let mut text = format!("Kodare: this session's {name} was {how} {when}, and is now resumed.");
    let titled = |what: &str| match line_title(what) {
        t if t.is_empty() => t,
        t => format!(" \"{t}\""),
    };
    if !kept.agents.is_empty() {
        let agents = kept
            .agents
            .iter()
            .map(|(id, a)| format!("{}{} (id {id})", line_title(&a.kind), titled(&a.what)))
            .collect();
        text.push_str(&format!(
            " These agents ran and do not any more: {}.{}",
            list(agents),
            crate::agent::agents_go_on(kept.agent)
        ));
    }
    if !kept.tasks.is_empty() {
        let tasks = kept.tasks.iter().map(|t| titled(t).trim().to_owned());
        text.push_str(&format!(
            " In the background when the last turn ended: {}.",
            list(tasks.filter(|t| !t.is_empty()).collect())
        ));
    }
    text.push_str(
        " No command reports to this session any more: one that ran may have stopped half way or still be running.",
    );
    if let Some(branch) = &kept.branch {
        text.push_str(&format!(" The branch was {}.", line_title(branch)));
    }
    if let Some(task) = task {
        text.push_str(&format!(
            " The task in progress is {}{}.",
            task.id,
            titled(&task.title)
        ));
    }
    text.push_str(" Check what is done against `git status` and the files before going on.");
    text
}
