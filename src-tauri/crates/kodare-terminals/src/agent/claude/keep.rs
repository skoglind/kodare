//! Keeps the session of a terminal's Claude Code to go on in it later ([`crate::session_keep`]), as its events come.
//!
//! - The file is there until the user ends the session: `SessionEnd` removes it, except for the reasons in
//!   [`super::words::Words::goes_on`]. A file that is gone is not made again. Where all ends are alike only the session is
//!   taken out, for the next one, and nothing once Kodare closes the terminal.
//! - A session is named from the first prompt that asks for work, or when the user resumes or branches it.
//! - Written only when something in it changed. Never prompts, commands or tool input.

use std::path::{Path, PathBuf};

use serde_json::Value;

use super::hook_event::{Field, HookEvent, Name};
use crate::claude_hooks::{
    derive, is_word, live_file, read_state, word, ClaudeState, AGENTS, OWNER, STATE,
};
use crate::private_file::{change, read_private};
use crate::session_keep::{
    is_session, is_transcript, read, write, Agent, Kept, LOCK_WAIT, MAX_FILE,
};
use kodare_core::agent::AgentId;
use kodare_core::files::{self, Links};
use kodare_core::line::line_title;

/// The most agents, and the most other background tasks, kept.
const MAX_LISTED: usize = 50;

fn kept_path(owner: &Path) -> Option<PathBuf> {
    let owner: Value = serde_json::from_slice(&read_private(owner, MAX_FILE)?).ok()?;
    let kept = PathBuf::from(owner.get("kept")?.as_str()?);
    kept.is_absolute().then_some(kept)
}

/// Whether a Claude Code has `session` open, by its own list of what runs, `<config>/sessions/<pid>.json`. That is not
/// documented: what does not look as expected says nothing.
pub fn has_open(session: &str, transcript: &Path) -> bool {
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Running {
        pid: u32,
        session_id: String,
    }
    // `<config>/projects/<folder>/<session>.jsonl`
    let config = transcript.ancestors().nth(3);
    let Some(Ok(entries)) = config.map(|c| std::fs::read_dir(c.join("sessions"))) else {
        return false;
    };
    entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|e| e == "json"))
        .filter_map(|p| files::read(&p, Links::Refuse, 64 * 1024).ok())
        .filter_map(|bytes| serde_json::from_slice::<Running>(&bytes).ok())
        .any(|r| r.session_id == session && crate::agent::is_alive(AgentId::Claude, r.pid))
}

/// The terminal's files in the runtime folder that are read here.
pub struct Files<'a> {
    pub owner: &'a Path,
    pub state: &'a Path,
    pub agents: &'a Path,
}

/// Brings the kept file up to date with an event of terminal `id`, after the hook wrote its other files.
pub fn note(event: &HookEvent, runtime_dir: Option<&Path>, id: &str) {
    let file = |kind| live_file(runtime_dir, id, kind);
    let (Some(owner), Some(state), Some(agents)) = (file(OWNER), file(STATE), file(AGENTS)) else {
        return;
    };
    if event.garbles(&[
        Field::SessionId,
        Field::TranscriptPath,
        Field::Cwd,
        Field::Source,
        Field::Reason,
        Field::AgentId,
        Field::AgentType,
        Field::BackgroundTasks,
    ]) {
        return;
    }
    update(
        &Files {
            owner: &owner,
            state: &state,
            agents: &agents,
        },
        event,
    );
}

fn update(files: &Files, event: &HookEvent) {
    let Some(path) = kept_path(files.owner) else {
        return;
    };
    if event.name == Name::SessionEnd && !event.words.ends_alike {
        let goes_on = |reason: &str| event.words.goes_on.contains(&reason);
        if !event.reason.as_deref().is_some_and(goes_on) {
            let _ = std::fs::remove_file(path);
        }
        return;
    }
    // What is written is read again under the lock, after this hook's own files were written, so the last hook to write
    // has seen the last event.
    let _ = change(
        files.owner,
        LOCK_WAIT,
        || read(&path),
        |kept| {
            if let Some(old) = kept {
                *old = step(old, files, event);
            }
        },
        |kept| kept.as_ref().map_or(Ok(()), |kept| write(&path, kept)),
    );
}

/// Nothing of a session yet, in the terminal of `old`.
fn blank(old: &Kept) -> Kept {
    Kept {
        agent: old.agent,
        owner: old.owner,
        ..Kept::new(&old.project, &old.root, &old.dir)
    }
}

/// `old` after `event`.
fn step(old: &Kept, files: &Files, event: &HookEvent) -> Kept {
    if event.name == Name::SessionEnd {
        let goes_on = old.closed || old.session != event.session_id;
        return if goes_on { old.clone() } else { blank(old) };
    }
    let mut new = old.clone();
    let counted = crate::usage_rules_hook::read_agents(files.agents);
    if let Some(id) = event.session_id.as_ref().filter(|s| is_session(s)) {
        if old.session.as_ref() != Some(id) {
            new = blank(old);
            let asked = counted.prompts > 0 && counted.session.as_ref() == Some(id);
            // `/resume` and `/branch`: not an empty one.
            let begun = matches!(event.source.as_deref(), Some("resume" | "fork"));
            new.session = (asked || begun).then(|| id.clone());
        }
    }
    let Some(session) = &new.session else {
        return new;
    };
    if let Some(path) = &event.transcript_path {
        if is_transcript(new.agent, path, session) {
            new.transcript.clone_from(path);
        }
    }
    let state = read_state(files.state);
    if let Some(pid) = state.as_ref().and_then(|s| s.claude_pid) {
        new.claude = Some(pid);
    }
    if new.resumed {
        if event.name != Name::UserPromptSubmit {
            return new;
        }
        new.resumed = false;
        new.tasks.clear();
    }
    match (&event.agent_id, &event.background_tasks) {
        (Some(id), _) if is_word(id, 100) => {
            if let Some(kind) = event.agent_type.as_ref().filter(|k| !k.is_empty()) {
                new.agents.entry(id.clone()).or_default().kind = line_title(kind);
            }
        }
        // The end of a turn: the only event that describes what goes on.
        (None, Some(tasks)) => {
            new.tasks.clear();
            for task in tasks {
                let text = |t: &Option<String>| line_title(t.as_deref().unwrap_or_default());
                let what = text(&task.description);
                let agent = word(task.id.as_deref(), 100)
                    .filter(|_| task.kind.as_deref() == Some("subagent"));
                if let Some(id) = agent {
                    let kind = text(&task.agent_type);
                    new.agents.insert(id, Agent { kind, what });
                } else if new.tasks.len() < MAX_LISTED {
                    new.tasks.push(what);
                }
            }
        }
        _ => {}
    }
    new.agents.retain(|id, _| counted.running.contains_key(id));
    while new.agents.len() > MAX_LISTED {
        new.agents.pop_last();
    }
    match derive(state.as_ref()) {
        ClaudeState::Busy | ClaudeState::Asking => new.working = true,
        ClaudeState::Idle => new.working = !new.agents.is_empty(),
        ClaudeState::Unknown => new.working = false,
        ClaudeState::Ended => {}
    }
    // An agent's folder may be a worktree of its own.
    if let (None, Some(cwd)) = (&event.agent_id, &event.cwd) {
        new.branch = kodare_core::gitdir::branch(cwd).map(|b| line_title(&b));
    }
    new
}
