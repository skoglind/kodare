//! `usage_read` (T-M13-03): the statusbar's read of the usage snapshot `kodare statusline` writes.

use crate::statusline::{read_snapshot, snapshot_path, UsageSnapshot};

/// The latest usage snapshot (`usage_read`); null without one.
#[tauri::command(async)]
pub fn usage_read() -> Option<UsageSnapshot> {
    let runtime = crate::platform::runtime_dir();
    snapshot_path(runtime.as_deref()).and_then(|p| read_snapshot(&p))
}
