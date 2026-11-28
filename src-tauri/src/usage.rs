//! `usage_read` (T-M13-03): the statusbar's read of the usage snapshot `kodare statusline` writes.

use std::path::PathBuf;

use crate::statusline::{read_snapshot, snapshot_path, UsageSnapshot};

/// The latest usage snapshot (`usage_read`); null without one.
#[tauri::command(async)]
pub fn usage_read() -> Option<UsageSnapshot> {
    let runtime = std::env::var_os("XDG_RUNTIME_DIR").map(PathBuf::from);
    snapshot_path(runtime.as_deref()).and_then(|p| read_snapshot(&p))
}
