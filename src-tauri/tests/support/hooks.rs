//! What Claude Code sends to the hooks of a terminal of Kodare's, handed to them without either.

use std::path::{Path, PathBuf};

use kodare_lib::agent::claude::hooks::hook_run_from;
use kodare_lib::claude_hooks::{file, SETTINGS};
use kodare_lib::private_file::write_private;
use serde_json::{json, Value};

pub const ID: &str = "0b7f3c1e-terminal";

/// The user's runtime folder, with the one for Kodare's terminals.
pub fn runtime() -> (tempfile::TempDir, PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let runtime = tmp.path().join("rt");
    for dir in ["", "kodare", "kodare/pty"] {
        let dir = runtime.join(dir);
        std::fs::create_dir(&dir).unwrap();
        kodare_core::platform::os::set_mode(&dir, 0o700).unwrap();
    }
    (tmp, runtime)
}

/// The terminal runs: the hooks do nothing for one that does not.
pub fn open(runtime: &Path, id: &str) {
    write_private(&file(Some(runtime), id, SETTINGS).unwrap(), b"{}").unwrap();
}

/// `more`: the event's own fields.
pub fn message(event: &str, more: &Value) -> Value {
    let mut message = json!({ "hook_event_name": event, "session_id": "s" });
    let more = more.as_object().unwrap().clone();
    message.as_object_mut().unwrap().extend(more);
    message
}

/// What Claude Code is answered. A hook never fails: that would stop its tools.
pub fn hook(runtime: &Path, id: &str, message: &Value, at: i64) -> Option<Value> {
    let (input, mut out) = (message.to_string(), Vec::new());
    let ends = hook_run_from(
        input.as_bytes(),
        Some(runtime),
        Some(id),
        None,
        at,
        &mut out,
    );
    assert_eq!(ends, 0);
    (!out.is_empty()).then(|| serde_json::from_slice(&out).unwrap())
}
