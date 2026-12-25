//! Records `decision.answered` events: an answer given in Kodare's window is appended, signed with
//! this install's key, to `<root>/.kodare/activity.jsonl` and to the never-rotated `answers.jsonl`.
//! That is how Kodare and `kodare-decision` tell the user's own answer from an answer file that
//! came with a repository. The format, the key and the file access are in
//! [`kodare_core::activity`].

use kodare_core::sync::lock;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

pub use kodare_core::activity::{
    answer_records, provenance, sha256_hex, AnsweredData, AnsweredRecord, Event, EventSource, Key,
    Provenance, ANSWERS_FILE, DECISION_ANSWERED,
};
use kodare_core::activity::{append, append_line, chat_answers, ANSWERS_MAX_BYTES};
pub use kodare_core::time::now_ms;

/// Clones share it; it serialises the appends. `Default` uses a key for this run only (tests).
#[derive(Clone)]
pub struct Activity {
    inner: Arc<Inner>,
}

struct Inner {
    key: Key,
    /// Where the answers given in the chat are recorded.
    config_dir: Option<PathBuf>,
    lock: Mutex<()>,
}

impl Default for Activity {
    fn default() -> Self {
        Self::with_key(Key::random())
    }
}

impl Activity {
    pub fn with_key(key: Key) -> Self {
        Self::with(key, None)
    }

    fn with(key: Key, config_dir: Option<&Path>) -> Self {
        Self {
            inner: Arc::new(Inner {
                key,
                config_dir: config_dir.map(Path::to_owned),
                lock: Mutex::new(()),
            }),
        }
    }

    /// Without a config folder: a key for this run (its events are not shown after a restart) and a
    /// note on stderr.
    pub fn load(config_dir: Option<&Path>) -> Self {
        match config_dir.map(Key::load_or_create) {
            Some(Ok(key)) => Self::with(key, config_dir),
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

    /// Call only after the answer file's exclusive create succeeded. Never fails the answer: after
    /// a failed append it shows as external. Malformed data is not recorded.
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
        let _guard = lock(&self.inner.lock);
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

    /// With this install's key.
    pub fn answer_records(&self, root: &Path) -> HashMap<String, AnsweredRecord> {
        answer_records(root, &self.inner.key)
    }

    /// Of this install.
    pub fn chat_answers(&self) -> HashSet<String> {
        let dir = self.inner.config_dir.as_deref();
        dir.map(chat_answers).unwrap_or_default()
    }
}
