//! What is kept of a Claude Code session to go on in it later. No hook runs when it is killed, so the hooks write it
//! before ([`crate::agent::claude::keep`]), in `<state>/kodare/sessions/<terminal>.json` (0600), which outlives Kodare and a
//! restart of the computer. The app makes the file when it starts Claude Code, names it to the hook in `<id>.owner.json`,
//! marks it when Kodare closes the terminal, and goes on from it (`crate::pty::interrupted`).

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::claude_hooks::is_word;
use crate::private_file::{locked, read_private, write_json, Wait};
use kodare_core::agent::AgentId;

const VERSION: u32 = 1;
pub(crate) const MAX_FILE: u64 = 64 * 1024;
/// The longest a hook, or the app, waits for the file's lock.
pub(crate) const LOCK_WAIT: Wait = Wait::AtMost(Duration::from_millis(200));

/// An agent that ran.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Agent {
    pub kind: String,
    /// Its description, known from the end of the turn that started it.
    pub what: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Kept {
    pub version: u32,
    /// The project's id and root, and the folder below it that Claude Code was started in.
    pub project: String,
    pub root: PathBuf,
    pub dir: String,
    /// Whose session it is.
    pub agent: AgentId,
    /// The Kodare the terminal belongs to, and the Claude Code in it.
    pub owner: u32,
    pub claude: Option<u32>,
    /// The session, when there is something to go on with, and its transcript.
    pub session: Option<String>,
    pub transcript: PathBuf,
    /// A turn ran, or agents did.
    pub working: bool,
    pub branch: Option<String>,
    pub agents: BTreeMap<String, Agent>,
    /// What else ran in the background when the last turn ended.
    pub tasks: Vec<String>,
    /// Kodare closed the terminal, not the user the session.
    pub closed: bool,
    /// When Kodare last heard the session begin to work (ms since the epoch), where the agent's own record of it can tell of
    /// others since. Left out when not known.
    #[serde(skip_serializing_if = "is_zero")]
    pub seen: i64,
    /// Gone on in, with no prompt yet. Claude Code forgets what it is told at the start when no prompt follows, so what
    /// ran stays here for the next start.
    pub resumed: bool,
}

fn is_zero(n: &i64) -> bool {
    *n == 0
}

impl Kept {
    /// Nothing of a session yet.
    pub fn new(project: &str, root: &Path, dir: &str) -> Self {
        Kept {
            version: VERSION,
            project: project.to_owned(),
            root: root.to_owned(),
            dir: dir.to_owned(),
            owner: std::process::id(),
            ..Kept::default()
        }
    }

    /// The same session, about to be gone on in from this Kodare, in folder `dir`.
    pub fn go_on(&self, dir: &str) -> Self {
        Kept {
            dir: dir.to_owned(),
            owner: std::process::id(),
            claude: None,
            closed: false,
            resumed: true,
            ..self.clone()
        }
    }
}

/// A session id as the agents make them: nothing else becomes an argument of one.
pub(crate) fn is_session(id: &str) -> bool {
    id.len() == 36 && uuid::Uuid::parse_str(id).is_ok()
}

pub(crate) fn is_transcript(agent: AgentId, path: &Path, session: &str) -> bool {
    path.is_absolute() && crate::agent::is_transcript(agent, path, session)
}

/// Reads a kept file (private, not through a link, of this version); None otherwise.
pub fn read(path: &Path) -> Option<Kept> {
    let mut kept: Kept = serde_json::from_slice(&read_private(path, MAX_FILE)?).ok()?;
    if kept.version != VERSION {
        return None;
    }
    let (agent, transcript) = (kept.agent, &kept.transcript);
    kept.session = kept
        .session
        .filter(|s| crate::agent::is_session(agent, s, transcript));
    kept.agents.retain(|id, _| is_word(id, 100));
    Some(kept)
}

pub fn write(path: &Path, kept: &Kept) -> std::io::Result<()> {
    write_json(path, kept)
}

/// Kodare closes the terminal of the file `path`, whose hooks may still write to it; `owner` is its `<id>.owner.json`.
pub fn mark_closed(owner: &Path, path: &Path) -> std::io::Result<()> {
    locked(owner, LOCK_WAIT, || match read(path) {
        Some(kept) => write(
            path,
            &Kept {
                closed: true,
                ..kept
            },
        ),
        None => Ok(()),
    })
}

/// The turn of the session kept in `path` is over; its agents may go on, unless the user `stopped` it. `owner` as for
/// [`mark_closed`].
pub fn rests(owner: &Path, path: &Path, stopped: bool) -> std::io::Result<()> {
    locked(owner, LOCK_WAIT, || match read(path) {
        Some(kept) if kept.working && (stopped || kept.agents.is_empty()) => write(
            path,
            &Kept {
                working: false,
                ..kept
            },
        ),
        _ => Ok(()),
    })
}

/// `<id>.owner.json`: the Kodare that owns the terminal's files, and the file kept for it.
pub fn write_owner(owner: &Path, kept: Option<&Path>) -> std::io::Result<()> {
    let value = json!({ "pid": std::process::id(), "kept": kept });
    write_json(owner, &value)
}
