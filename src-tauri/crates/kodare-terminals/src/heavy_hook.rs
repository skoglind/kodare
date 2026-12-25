//! A heavy command waits in a hook until the computer has memory for it (`kodare_core::heavy`). The app writes `heavy.json`
//! beside the usage snapshot; the hooks of every terminal ([`crate::agent::claude::room`]) share the queue in
//! `heavy-queue.json`. Without the first, or when a file cannot be used, the command starts.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::time::Duration;

use kodare_core::heavy::{Heavy, Queue, HEAVY_VERSION};

use crate::private_file::{locked, read_private, write_json, Wait};
use crate::statusline::SNAPSHOT_DIR;

const FIGURES: &str = "heavy.json";
pub(crate) const QUEUE: &str = "heavy-queue.json";
const MAX_FILE: u64 = 256 * 1024;
const LOCK_WAIT: Wait = Wait::AtMost(Duration::from_secs(1));

pub(crate) fn path(runtime_dir: Option<&Path>, name: &str) -> Option<PathBuf> {
    runtime_dir
        .filter(|d| d.is_absolute())
        .map(|d| d.join(SNAPSHOT_DIR).join(name))
}

pub(crate) fn figures(runtime_dir: Option<&Path>) -> Option<Heavy> {
    serde_json::from_slice::<Heavy>(&read_private(&path(runtime_dir, FIGURES)?, MAX_FILE)?)
        .ok()
        .filter(|h| h.version == HEAVY_VERSION)
}

/// The app's side. None: no command waits.
pub fn publish(runtime_dir: Option<&Path>, heavy: Option<&Heavy>) {
    let Some(path) = path(runtime_dir, FIGURES) else {
        return;
    };
    match heavy {
        Some(heavy) => {
            let _ = write_json(&path, heavy);
        }
        None => {
            let _ = std::fs::remove_file(path);
        }
    }
}

fn read_queue(path: &Path) -> Queue {
    read_private(path, MAX_FILE)
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

/// The terminals where a command waits.
pub fn waiting(runtime_dir: Option<&Path>, now: i64) -> BTreeSet<String> {
    path(runtime_dir, QUEUE)
        .map(|p| read_queue(&p).waits_in(now).map(str::to_owned).collect())
        .unwrap_or_default()
}

pub(crate) fn with_queue<T>(path: &Path, f: impl FnOnce(&mut Queue) -> T) -> std::io::Result<T> {
    locked(path, LOCK_WAIT, || {
        let mut queue = read_queue(path);
        let out = f(&mut queue);
        write_json(path, &queue)?;
        Ok(out)
    })
}
