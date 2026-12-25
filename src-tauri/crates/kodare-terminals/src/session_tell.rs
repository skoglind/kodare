//! What Kodare tells the agent of one terminal through its hooks: the messages the app has waiting.
//!
//! - The app puts a message in `<id>.messages.json` ([`Messages`]); the hook gives it and moves it to `given`
//!   ([`crate::agent::claude::tell`]), both under the file's lock: so it is given once, or taken back.
//! - A hook that waits to wake an idle session holds the lock of `<id>.waiter.json`. Without it the app types the line.
//! - The file is in Kodare's private runtime folder, never in a project; what does not look like a message of Kodare's
//!   ([`tellable`]) is not given.

use std::path::Path;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::claude_hooks::is_word;
use crate::private_file::{locked, read_private, write_json, Wait};

const MAX_FILE: u64 = 256 * 1024;
/// The most characters of one message, and the most ids remembered as given.
const MAX_TEXT: usize = 4000;
const MAX_GIVEN: usize = 50;
/// The longest the app waits for the file's lock.
const LOCK_WAIT: Wait = Wait::AtMost(Duration::from_millis(200));
/// How long an idle session without a waiting hook may still get one (its `Stop` was just now), and how long a woken
/// one may take to begin its turn (it does not while a menu is open).
const STARTS_MS: i64 = 5_000;
const WAKES_MS: i64 = 30_000;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Message {
    pub id: String,
    pub text: String,
    /// It asks for work of its own: only for a session at rest, never beside the user's prompt or in a running turn.
    pub idle: bool,
    /// It is given as a resumed session starts, and only then.
    pub start: bool,
}

/// `<id>.messages.json`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Messages {
    pub waiting: Vec<Message>,
    /// The ids of the last ones Claude Code was given.
    pub given: Vec<String>,
    /// When a waiting hook last woke the session (ms since the epoch).
    pub woke: i64,
}

impl Messages {
    pub(crate) fn give(&mut self, ids: impl IntoIterator<Item = String>) {
        self.given.extend(ids);
        let old = self.given.len().saturating_sub(MAX_GIVEN);
        self.given.drain(..old);
    }
}

/// How a message stands for the app.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Told {
    Given,
    Waiting,
    /// The hooks cannot give it now; it does not wait any more.
    No,
}

/// One line of Kodare's: named as such, no control characters.
pub fn tellable(text: &str) -> bool {
    text.strip_prefix("Kodare").is_some_and(|rest| {
        (rest.starts_with(": ") || rest.starts_with(" is about to close: "))
            && rest.chars().count() <= MAX_TEXT
            && !rest.chars().any(char::is_control)
    })
}

pub fn read_messages(path: &Path) -> Messages {
    let mut all: Messages = read_private(path, MAX_FILE)
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    all.waiting
        .retain(|m| is_word(&m.id, 64) && tellable(&m.text));
    all
}

/// The app's side: has a session that is about to be resumed told `text` as it starts.
pub fn tell_at_start(messages: &Path, text: String) -> std::io::Result<()> {
    let message = Message {
        id: "start".into(),
        text,
        start: true,
        ..Message::default()
    };
    let waiting = vec![message];
    write_json(
        messages,
        &Messages {
            waiting,
            ..Messages::default()
        },
    )
}

/// The app's side: puts `message` in line unless it is there, and says how it stands. `idle_since`: when the session
/// became idle, or was interrupted; None while a turn runs, whose next tool result or whose end gives it.
pub fn tell(
    messages: &Path,
    waiter: &Path,
    message: Message,
    idle_since: Option<i64>,
    now: i64,
) -> std::io::Result<Told> {
    if !is_word(&message.id, 64) || !tellable(&message.text) {
        return Err(std::io::Error::other("not a message of Kodare's"));
    }
    locked(messages, LOCK_WAIT, || {
        let mut all = read_messages(messages);
        if all.given.contains(&message.id) {
            return Ok(Told::Given);
        }
        let before = all.clone();
        // The same text under another id: from a page that was loaded again.
        all.waiting
            .retain(|m| m.id == message.id || m.text != message.text);
        let reached = idle_since.is_none_or(|since| {
            // A time to come: the clock was set back.
            let lately = |at: i64, within: i64| (now - at).abs() < within;
            lately(since, STARTS_MS) || lately(all.woke, WAKES_MS) || waits(waiter)
        });
        if !reached {
            all.waiting.retain(|m| m.id != message.id);
        } else if !all.waiting.iter().any(|m| m.id == message.id) {
            all.waiting.push(message);
        }
        if all != before {
            write_json(messages, &all)?;
        }
        Ok(if reached { Told::Waiting } else { Told::No })
    })
}

/// The app's side for an agent that `wake` gives a line at once ([`crate::agent::wake`]). It counts as given before that, so
/// that no hook gives it too; when it fails it was not.
pub fn hand(
    messages: &Path,
    message: Message,
    wake: impl FnOnce(&str) -> std::io::Result<()>,
) -> std::io::Result<Told> {
    if !is_word(&message.id, 64) || !tellable(&message.text) {
        return Err(std::io::Error::other("not a message of Kodare's"));
    }
    let Message { id, text, .. } = message;
    let given = locked(messages, LOCK_WAIT, || {
        let mut all = read_messages(messages);
        if all.given.contains(&id) {
            return Ok(true);
        }
        all.waiting.retain(|m| m.id != id && m.text != text);
        all.give([id.clone()]);
        write_json(messages, &all)?;
        Ok(false)
    })?;
    if given {
        return Ok(Told::Given);
    }
    let Err(e) = wake(&text) else {
        return Ok(Told::Given);
    };
    crate::diag_warn!("claude", "kodare: a message was not taken: {e}");
    locked(messages, LOCK_WAIT, || {
        let mut all = read_messages(messages);
        all.given.retain(|given| *given != id);
        write_json(messages, &all)
    })?;
    Ok(Told::No)
}

/// Takes the message back; true when Claude Code was given it already.
pub fn untell(messages: &Path, id: &str) -> std::io::Result<bool> {
    locked(messages, LOCK_WAIT, || {
        let mut all = read_messages(messages);
        if all.waiting.iter().any(|m| m.id == id) {
            all.waiting.retain(|m| m.id != id);
            write_json(messages, &all)?;
        }
        Ok(all.given.iter().any(|g| g == id))
    })
}

/// Whether a hook waits to wake the session.
fn waits(waiter: &Path) -> bool {
    locked(waiter, Wait::AtMost(Duration::ZERO), || Ok(()))
        .is_err_and(|e| e.kind() == std::io::ErrorKind::TimedOut)
}
