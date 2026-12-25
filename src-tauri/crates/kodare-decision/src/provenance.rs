//! Where each answer version came from, as far as this machine can tell, by the same lookup as the
//! decision UI. Display only and read-only. No barrier against a process running as the user, which
//! can read the key too, but against an answer file that arrives with a repository.

use std::collections::{HashMap, HashSet};
use std::path::Path;

use kodare_core::activity::{self, AnsweredRecord, Key, Provenance};
use kodare_core::decisions::status::{AnswerState, DecisionState, VersionStatus};

pub const KODARE: &str = "answered in Kodare";
pub const CHAT: &str = "answered in the chat";
/// As the decision UI words it.
pub const EXTERNAL: &str = "external — no Kodare record on this machine";
/// With what Claude does about it.
pub const EXTERNAL_WHY: &str = "written by hand or by an agent, or answered in Kodare on another machine or in \
     another copy of the project; ask the user to confirm it before acting on it (decisions/README.md)";

/// For one project, verified.
pub struct Records {
    records: HashMap<String, AnsweredRecord>,
    /// Written by `kodare-decision answer` on this machine.
    chat: HashSet<String>,
    /// Why no record could be read (no project, no key): an answer given in Kodare then reads
    /// external.
    pub note: Option<String>,
}

impl Records {
    /// `project`: the canonical root, or why there is none. `config_dir` holds the key.
    pub fn load(
        project: Option<&Path>,
        no_project: Option<&str>,
        config_dir: Option<&Path>,
    ) -> Self {
        let chat = config_dir.map(activity::chat_answers).unwrap_or_default();
        let none = |note: String| Records {
            records: HashMap::new(),
            chat: chat.clone(),
            note: Some(note),
        };
        let Some(root) = project else {
            return none(
                no_project
                    .unwrap_or("no Kodare project for this folder")
                    .to_owned(),
            );
        };
        let Some(config) = config_dir else {
            return none("Kodare's config folder is not known (no HOME or XDG_CONFIG_HOME)".into());
        };
        match Key::load(config) {
            Ok(Some(key)) => Records {
                records: activity::answer_records(root, &key),
                chat,
                note: None,
            },
            Ok(None) => none("Kodare has no activity key on this machine".into()),
            Err(e) => none(format!("Kodare's activity key cannot be used: {e}")),
        }
    }

    /// An unreadable file is external.
    pub fn of(&self, a: &AnswerState) -> Provenance {
        match &a.sha256 {
            Some(sha) => activity::provenance(&self.records, sha).or_chat(&self.chat, sha),
            None => Provenance::External,
        }
    }

    /// None without an active version.
    pub fn active(&self, d: &DecisionState) -> Option<Provenance> {
        d.answers
            .iter()
            .find(|a| a.state == VersionStatus::Active)
            .map(|a| self.of(a))
    }

    /// `provenance: not checked (why); …` when the records could not be read.
    pub fn line(&self) -> Option<String> {
        self.note.as_ref().map(|n| {
            format!("provenance: not checked ({n}); an answer given in Kodare reads external")
        })
    }

    /// To each answer version in `value`, and the active version's to the decision (`null` without
    /// one).
    pub fn annotate(&self, value: &mut serde_json::Value, d: &DecisionState) {
        let Some(map) = value.as_object_mut() else {
            return;
        };
        map.insert(
            "provenance".into(),
            self.active(d)
                .map_or(serde_json::Value::Null, |p| word(p).into()),
        );
        if let Some(versions) = map.get_mut("answers").and_then(|a| a.as_array_mut()) {
            for (v, a) in versions.iter_mut().zip(&d.answers) {
                if let Some(m) = v.as_object_mut() {
                    m.insert("provenance".into(), word(self.of(a)).into());
                }
            }
        }
    }
}

pub fn word(p: Provenance) -> &'static str {
    match p {
        Provenance::Kodare => "kodare",
        Provenance::Chat => "chat",
        Provenance::External => "external",
    }
}

pub fn text(p: Provenance) -> &'static str {
    match p {
        Provenance::Kodare => KODARE,
        Provenance::Chat => CHAT,
        Provenance::External => EXTERNAL,
    }
}
