//! Where each answer version came from, as far as this machine can tell (T-INV-49, SEC-12, DEC-000013
//! `cli_provenance`; D-159): "answered in Kodare" when this machine's authenticated `decision.answered` record matches
//! the answer file's bytes, otherwise "external — no Kodare record on this machine". The same lookup as the decision
//! UI's ([`kodare_core::activity::answer_records`]), so an answer file shipped with a repository, written by hand or
//! by an agent no longer looks like the user's own in the CLI.
//!
//! Display only, and read-only: the key is read with [`Key::load`] (never created or made private), the records in
//! `<root>/.kodare/` are read without following a link, nothing is written and no answer is refused. It is not a
//! barrier against a process running as the user — such a process can read the key too (D-086) — but against content
//! that arrives with a repository.

use std::collections::HashMap;
use std::path::Path;

use kodare_core::activity::{self, AnsweredRecord, Key, Provenance};
use kodare_core::decisions::status::{AnswerState, DecisionState, VersionStatus};

/// How a version answered in Kodare on this machine is shown.
pub const KODARE: &str = "answered in Kodare";
/// How a version without a record here is shown (the decision UI's "External — no Kodare record on this machine").
pub const EXTERNAL: &str = "external — no Kodare record on this machine";
/// What an external answer may be (the decision UI's explanation), with what Claude does about it.
pub const EXTERNAL_WHY: &str = "written by hand or by an agent, or answered in Kodare on another machine or in \
     another copy of the project; ask the user to confirm it before acting on it (decisions/README.md)";

/// This machine's verified answer records for one project.
pub struct Records {
    records: HashMap<String, AnsweredRecord>,
    /// Why no record could be read (no project for the folder, no key): every answer then reads external.
    pub note: Option<String>,
}

impl Records {
    /// The records of the project at `project` (its root, canonical), checked with the key in `config_dir`.
    /// `no_project`: why there is no project, when there is none.
    pub fn load(
        project: Option<&Path>,
        no_project: Option<&str>,
        config_dir: Option<&Path>,
    ) -> Self {
        let none = |note: String| Records {
            records: HashMap::new(),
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
                note: None,
            },
            Ok(None) => none("Kodare has no activity key on this machine".into()),
            Err(e) => none(format!("Kodare's activity key cannot be used: {e}")),
        }
    }

    /// The provenance of one answer version (an unreadable file is external).
    pub fn of(&self, a: &AnswerState) -> Provenance {
        match &a.sha256 {
            Some(sha) => activity::provenance(&self.records, sha),
            None => Provenance::External,
        }
    }

    /// The provenance of a decision's active answer version, when it has one.
    pub fn active(&self, d: &DecisionState) -> Option<Provenance> {
        d.answers
            .iter()
            .find(|a| a.state == VersionStatus::Active)
            .map(|a| self.of(a))
    }

    /// `provenance: not checked (why); …` when the records could not be read.
    pub fn line(&self) -> Option<String> {
        self.note
            .as_ref()
            .map(|n| format!("provenance: not checked ({n}); every answer reads external"))
    }

    /// Adds `provenance` (`kodare` | `external`) to each answer version of decision `d` serialised as `value`, and the
    /// active version's to the decision (`null` without one).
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

/// The JSON word.
pub fn word(p: Provenance) -> &'static str {
    match p {
        Provenance::Kodare => "kodare",
        Provenance::External => "external",
    }
}

/// The text.
pub fn text(p: Provenance) -> &'static str {
    match p {
        Provenance::Kodare => KODARE,
        Provenance::External => EXTERNAL,
    }
}
