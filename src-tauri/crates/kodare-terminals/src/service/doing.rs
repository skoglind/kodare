//! What the terminals are doing, in words and as the one thing that counts most: for `kodare --service status` and the icon
//! beside the clock.

use super::messages::Listed;
use crate::agent::{hears, state_by, AgentId, StateBy};
use crate::claude_hooks::ClaudeState;
use crate::pty::followers::waits::{waiting, Waiting};
use crate::pty::manager::Foreground;

/// The later, the more it matters.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Default)]
pub enum Doing {
    #[default]
    Rests,
    Runs,
    Waits,
    Works,
    Asks,
}

impl Doing {
    fn said(self, agent: AgentId) -> String {
        let agent = agent.name();
        match self {
            Doing::Asks => format!("{agent} asks you something"),
            Doing::Works => format!("{agent} works"),
            Doing::Waits => format!("{agent} waits for you"),
            Doing::Runs => "a program runs".into(),
            Doing::Rests => "nothing runs".into(),
        }
    }
}

pub fn doing(t: &Listed) -> Doing {
    match (t.foreground, &t.claude) {
        (Foreground::Other, _) => Doing::Runs,
        // It may be at work: nobody knows.
        (Foreground::Claude, Some(s))
            if s.unhooked && state_by(t.agent) == Some(StateBy::Connection) =>
        {
            Doing::Runs
        }
        // What the usage rules hold is started again by a window: the service does not know of it.
        (Foreground::Claude, Some(s)) => match waiting(s, false) {
            Some(Waiting::Asking) => Doing::Asks,
            Some(Waiting::Waiting) => Doing::Waits,
            None if s.state == ClaudeState::Busy => Doing::Works,
            None => Doing::Rests,
        },
        _ => Doing::Rests,
    }
}

/// What runs there is asked to save the worklog before it is ended.
pub fn saves(t: &Listed) -> bool {
    t.foreground == Foreground::Claude && hears(t.agent, t.claude.as_ref())
}

/// A terminal, in words.
pub fn text(t: &Listed) -> String {
    match doing(t) {
        Doing::Rests if t.foreground == Foreground::Claude => format!("{} is open", t.agent.name()),
        Doing::Rests => "a shell at its prompt".into(),
        busy => busy.said(t.agent),
    }
}

/// A project and its terminals, in the order of the list.
pub struct Of<'a> {
    /// Without control characters: a folder can have any name.
    pub folder: String,
    pub terminals: Vec<&'a Listed>,
}

impl Of<'_> {
    pub fn doing(&self) -> Doing {
        let all = self.terminals.iter().map(|t| doing(t));
        all.max().unwrap_or_default()
    }

    /// [`Self::doing`] in words.
    pub fn said(&self) -> String {
        let most = self.terminals.iter().max_by_key(|t| doing(t));
        most.map_or_else(String::new, |t| doing(t).said(t.agent))
    }
}

pub fn by_project(all: &[Listed]) -> Vec<Of<'_>> {
    let mut found: Vec<Of> = Vec::new();
    for t in all {
        let same = |of: &&mut Of| of.terminals[0].project == t.project;
        match found.iter_mut().find(same) {
            Some(of) => of.terminals.push(t),
            None => found.push(Of {
                folder: folder(t),
                terminals: vec![t],
            }),
        }
    }
    found
}

fn folder(t: &Listed) -> String {
    let root = t.project.root().unwrap_or_default();
    let shown = root.to_string_lossy();
    kodare_core::text::visible(&shown).replace(['\n', '\t'], "\u{fffd}")
}

/// A folder's own name.
pub fn name(folder: &str) -> &str {
    let last = folder.rsplit('/').find(|part| !part.is_empty());
    last.unwrap_or(folder)
}

pub fn count(terminals: usize) -> String {
    match terminals {
        1 => "1 terminal".into(),
        n => format!("{n} terminals"),
    }
}

/// `build`, `pid`: the service's.
pub fn status(build: &str, pid: u32, all: &[Listed]) -> String {
    let mut said = format!(
        "The terminals' service of Kodare {build} runs (process {pid}) with {}.\n",
        count(all.len())
    );
    for of in by_project(all) {
        said += &format!("\n{}\n", of.folder);
        for t in of.terminals {
            said += &format!("  {}\n", text(t));
        }
    }
    said
}

#[cfg(test)]
pub(crate) mod tests {
    use serde_json::json;

    use super::*;

    pub(crate) fn listed(root: &str, foreground: &str, state: Option<(&str, &str)>) -> Listed {
        let claude = state.map(|(state, event)| {
            json!({ "state": state, "event": event, "scheduled": false, "prompts": 0, "unhooked": false })
        });
        serde_json::from_value(json!({
            "session": "s", "role": "claude", "pid": 1, "foreground": foreground, "claude": claude,
            "project": { "uuid": "00000000-0000-0000-0000-000000000001", "root": root },
        }))
        .unwrap()
    }

    #[test]
    fn the_status_names_every_terminal_and_nothing_of_a_folder_reaches_the_users_terminal() {
        let all = [
            listed("/a\u{1b}[2J", "other", None),
            listed("/b", "shell", None),
        ];
        assert_eq!(
            status("26.4.1", 7, &all),
            "The terminals' service of Kodare 26.4.1 runs (process 7) with 2 terminals.\n\
             \n/a\u{fffd}[2J\n  a program runs\n\
             \n/b\n  a shell at its prompt\n"
        );
        assert_eq!(count(1), "1 terminal");
    }
}
