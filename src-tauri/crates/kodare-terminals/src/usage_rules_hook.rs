//! The files between the usage rules and a terminal's hook ([`crate::agent::claude::usage_rules`]): the app decides what is in
//! force ([`Limits`]), and without its file nothing is refused or said; the hook counts the agents ([`Agents`]). A hook that
//! cannot read or write its files allows. Only ids, counts, times and a mark of a prompt are kept, never a command or a prompt.

use std::collections::BTreeMap;
use std::path::Path;

use kodare_core::heavy::simple_commands;
use kodare_core::usage_rules::{waits_for_computer, Limits, LIMITS_VERSION};
use serde::{Deserialize, Serialize};

use crate::private_file::{change, read_private, write_json, Wait};

const MAX_FILE: u64 = 256 * 1024;
/// The key of the main session in [`Agents::told`].
pub(crate) const MAIN: &str = "main";

/// `<id>.agents.json`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Agents {
    /// Id → when first seen (ms since the epoch).
    pub running: BTreeMap<String, i64>,
    /// Ended in this turn: id → when. A late tool event of theirs does not count them again.
    pub stopped: BTreeMap<String, i64>,
    /// Allowed `Agent` calls whose agent has not started yet: tool call id → when.
    pub reserved: BTreeMap<String, i64>,
    /// Who was told which [`Limits::revision`]: `main` or an agent's id.
    pub told: BTreeMap<String, String>,
    /// Without [`NO_WORK`]'s; an answer to `AskUserQuestion`, which brings no prompt, counts as one.
    pub prompts: u32,
    /// The last prompt was one of [`NO_WORK`]'s, and no turn ran when it came: nothing goes on that could go on
    /// later.
    pub resting: bool,
    /// When the last prompt came.
    pub prompted: i64,
    /// The session all this is about.
    pub session: Option<String>,
    /// An agent was refused since the last prompt because the computer is short of something.
    pub held_back: bool,
    /// When a tool that is no mere look was last used, by the session or an agent; to the minute. Like `user` not in the
    /// first recorded version of the service's messages, so not sent while there is nothing to tell.
    #[serde(skip_serializing_if = "is_never")]
    pub acted: i64,
    /// The user's last prompt, or answer to `AskUserQuestion`.
    #[serde(skip_serializing_if = "is_never")]
    pub user: i64,
    /// Which prompt was the last, for an agent whose own wake looks as one ([`prompt_mark`]).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub asked: Option<String>,
    /// The last turn ended by itself (`Stop` said which agents run), and no prompt came since.
    pub ended: bool,
}

fn is_never(at: &i64) -> bool {
    *at == 0
}

impl Agents {
    pub fn count(&self) -> usize {
        self.running.len() + self.reserved.len()
    }

    pub(crate) fn worked(&mut self) {
        self.prompts = self.prompts.saturating_add(1);
        self.resting = false;
    }

    pub fn waits_for_computer(&self) -> bool {
        self.told.get(MAIN).is_some_and(|r| waits_for_computer(r))
    }

    pub fn main_told(&self, revision: &str) -> bool {
        self.told.get(MAIN).is_some_and(|r| r == revision)
    }
}

/// Tells a prompt from another of the same session, and nothing of what it says.
pub(crate) fn prompt_mark(session: &str, prompt: &str) -> String {
    let mut mark = kodare_core::hex::sha256_hex(format!("{session}\n{prompt}").as_bytes());
    mark.truncate(16);
    mark
}

pub(crate) fn change_agents<R>(
    path: &Path,
    wait: Wait,
    step: impl Fn(&mut Agents) -> R,
) -> std::io::Result<R> {
    let write = |agents: &Agents| write_json(path, agents);
    change(path, wait, || read_agents(path), step, write)
}

pub fn read_agents(path: &Path) -> Agents {
    read_private(path, MAX_FILE)
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

pub fn read_limits(path: &Path) -> Option<Limits> {
    serde_json::from_slice::<Limits>(&read_private(path, MAX_FILE)?)
        .ok()
        .filter(|l| l.version == LIMITS_VERSION)
}

/// Whether one of the simple commands is `kodare-task start` (with or without a folder, variables set before it).
/// Text that only mentions it is not.
pub fn starts_task(command: &str) -> bool {
    simple_commands(command).iter().any(|words| {
        let mut words = words.iter().map(String::as_str).skip_while(|w| {
            w.split_once('=').is_some_and(|(name, _)| {
                !name.is_empty() && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
            })
        });
        let program = words.next().unwrap_or_default();
        let name = program.rsplit(['/', '\\']).next().unwrap_or_default();
        if name != "kodare-task" && name != "kodare-task.exe" {
            return false;
        }
        loop {
            match words.next() {
                Some("--dir" | "--agent" | "--as") => {
                    words.next();
                }
                Some(w)
                    if ["--dir=", "--agent=", "--as="]
                        .iter()
                        .any(|o| w.starts_with(o)) => {}
                other => return other == Some("start"),
            }
        }
    })
}
