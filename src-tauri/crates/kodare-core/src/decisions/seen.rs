//! `.kodare/decisions-seen.json`: the hash of each decision file when this Kodare first saw it, so
//! a pending decision edited afterwards is flagged. Advisory: deleting it loses only that flag.
//! Written by the app alone; the CLI creates no `.kodare/`.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use serde::{Deserialize, Serialize};

use super::model::is_decision_id;
use super::status::Inbox;
use crate::error::AppResult;
use crate::persist::{self, Loaded, Source, Versioned};
use crate::project::registry::KODARE_DIR;
use crate::time::rfc3339_utc;

/// In `<root>/.kodare/`.
pub const FILE: &str = "decisions-seen.json";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeenCache {
    pub version: u32,
    pub seen: BTreeMap<String, Seen>,
}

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
    pub fn get(&self, id: &str) -> Option<&Seen> {
        self.seen.get(id)
    }

    /// Only decisions with a valid file, which keep their first hash and time. True when anything
    /// was added; then [`save`] it.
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

    /// Only well-formed entries: a decision ID and a 64-digit lowercase hash.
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

pub fn path(root: &Path) -> PathBuf {
    root.join(KODARE_DIR).join(FILE)
}

/// Empty when it cannot be used. Never moves or changes the file.
pub fn load(root: &Path) -> SeenCache {
    persist::read_json_file(&path(root), Source::Project)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<SeenCache>(&bytes).ok())
        .filter(|c| c.version == SeenCache::VERSION)
        .map(SeenCache::sanitised)
        .unwrap_or_default()
}

/// For recording and [`save`]: `writable` is false when the file there must not be replaced
/// (unreadable, or newer); a damaged one is moved aside first. `notice` says which.
pub fn open(root: &Path) -> Loaded<SeenCache> {
    // Nothing is moved through a linked `.kodare`, nor in a folder the user has not trusted.
    if root.join(KODARE_DIR).is_symlink() || crate::project::held::is_held(root) {
        return Loaded {
            value: load(root),
            notice: None,
            writable: false,
            salvage: None,
        };
    }
    let mut loaded = persist::load_app_state::<SeenCache>(&path(root), Source::Project);
    loaded.value = std::mem::take(&mut loaded.value).sanitised();
    loaded
}

/// Atomic; `.kodare/` is created as a real folder, and a link there is refused.
pub fn save(root: &Path, cache: &SeenCache) -> AppResult<()> {
    crate::project::layout::prepare(root)?;
    persist::save_versioned(&path(root), cache)
}
