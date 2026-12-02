//! The first-seen cache (T-M6-02, ADR-0009, AC-M6-11): `<root>/.kodare/decisions-seen.json`,
//! `{"version": 1, "seen": {"DEC-NNNNNN": {"sha256": …, "firstSeen": …}}}` — the hash of each decision file when this
//! Kodare first derived it as a valid decision, so a pending decision edited afterwards is flagged
//! ([`super::status::DecisionState::edited_after_seen`]).
//!
//! Advisory and rebuildable: a missing, unreadable or malformed cache is an empty one (and is overwritten by the
//! next [`save`]; one of a newer version is read as empty and never overwritten: T-INV-21, D-199); deleting it
//! changes nothing but that flag's history. Written only by the app — atomically
//! ([`crate::persist`]), in the project's own `.kodare/` (a real folder, never through a link) — never by the
//! `kodare-decision` CLI, which creates no `.kodare/` (AC-M6-09) and derives with the cache read-only or without it.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use serde::{Deserialize, Serialize};

use super::model::is_decision_id;
use super::status::{rfc3339_utc, Inbox};
use crate::error::AppResult;
use crate::persist::{self, Source, Versioned};
use crate::project::registry::{prepare_project_kodare_dir, KODARE_DIR};

/// The cache's file name in `<root>/.kodare/`.
pub const FILE: &str = "decisions-seen.json";

/// The cache.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeenCache {
    pub version: u32,
    pub seen: BTreeMap<String, Seen>,
}

/// One decision as first seen.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Seen {
    pub sha256: String,
    /// RFC 3339, UTC.
    pub first_seen: String,
}

impl Default for SeenCache {
    fn default() -> Self {
        SeenCache {
            version: Self::VERSION,
            seen: BTreeMap::new(),
        }
    }
}

impl Versioned for SeenCache {
    const VERSION: u32 = 1;
    fn version(&self) -> u32 {
        self.version
    }
}

impl SeenCache {
    /// The first-seen record of `id`.
    pub fn get(&self, id: &str) -> Option<&Seen> {
        self.seen.get(id)
    }

    /// Records every decision of `inbox` with a valid decision file not seen before, at `now`; true when anything
    /// was added (then [`save`] it). A decision already recorded keeps its first hash and time.
    pub fn record(&mut self, inbox: &Inbox, now: SystemTime) -> bool {
        let mut changed = false;
        for d in inbox.decisions() {
            let (Some(sha), Some(_)) = (&d.sha256, &d.decision) else {
                continue;
            };
            if !self.seen.contains_key(&d.id) {
                self.seen.insert(
                    d.id.clone(),
                    Seen {
                        sha256: sha.clone(),
                        first_seen: rfc3339_utc(now),
                    },
                );
                changed = true;
            }
        }
        changed
    }

    /// Only well-formed entries (a decision ID, a 64-digit lowercase hash); the rest is dropped.
    fn sanitised(mut self) -> Self {
        self.seen.retain(|id, s| {
            is_decision_id(id)
                && s.sha256.len() == 64
                && s.sha256
                    .bytes()
                    .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
        });
        self
    }
}

/// `<root>/.kodare/decisions-seen.json` of the project at `root`.
pub fn path(root: &Path) -> PathBuf {
    root.join(KODARE_DIR).join(FILE)
}

/// The cache of the project at `root`; empty when it is missing, unreadable (a link, not a regular file, over
/// 4 MiB), not JSON or of another version. Never moves or changes the file.
pub fn load(root: &Path) -> SeenCache {
    persist::read_json_file(&path(root), Source::Project)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<SeenCache>(&bytes).ok())
        .filter(|c| c.version == SeenCache::VERSION)
        .map(SeenCache::sanitised)
        .unwrap_or_default()
}

/// Writes the cache of the project at `root` atomically, into `.kodare/` (created as a real folder if missing; a
/// link there is refused). The app's only; the CLI never calls it.
pub fn save(root: &Path, cache: &SeenCache) -> AppResult<()> {
    prepare_project_kodare_dir(root)?;
    persist::save_versioned(&path(root), cache)
}
