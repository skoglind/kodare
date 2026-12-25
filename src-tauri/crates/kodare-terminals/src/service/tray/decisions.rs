//! How many decisions wait for the user in a project of the service.

use std::collections::HashMap;
use std::path::PathBuf;
use std::time::{Duration, Instant, SystemTime};

use kodare_core::aiws;
use kodare_core::decisions::{gate::DECISIONS_DIR, status};

use crate::service::messages::Listed;

/// Of a folder that has not changed: a file that was being written then is read now.
const AGAIN: Duration = Duration::from_secs(60);

struct Counted {
    changed: Option<SystemTime>,
    at: Instant,
    waiting: usize,
}

#[derive(Default)]
pub struct Decisions(HashMap<PathBuf, Counted>);

impl Decisions {
    pub fn waiting(&mut self, t: &Listed) -> usize {
        let Some(root) = t.project.root() else {
            return 0;
        };
        let Some(base) = aiws::context(&root, &t.project.uuid).base else {
            return 0;
        };
        let rel = base.rel.join(DECISIONS_DIR);
        let dir = base.root.join(&rel);
        let changed = std::fs::metadata(&dir).and_then(|m| m.modified()).ok();
        if let Some(known) = self.0.get(&dir) {
            if known.changed == changed && known.at.elapsed() < AGAIN {
                return known.waiting;
            }
        }
        let waiting = status::derive(&base.root, &rel, SystemTime::now(), None)
            .map_or(0, |inbox| inbox.pending.len());
        let at = Instant::now();
        self.0.insert(
            dir,
            Counted {
                changed,
                at,
                waiting,
            },
        );
        waiting
    }
}
