//! The app's side of Claude Code's hooks (T-HOOK-02, `crate::claude_hooks`): the runtime settings file of one Claude
//! terminal, its removal when the terminal ends, the Esc / Ctrl+C the user sent, and the state the status poller
//! reports.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicI64, Ordering};

use serde::Serialize;

use crate::claude_hooks::{self, ClaudeState, SETTINGS, STATE, USAGE};
use crate::platform::process::started_at_ms;
use crate::statusline::{private_dir, read_snapshot, write_private, UsageSnapshot};

/// One Claude terminal's hook state for the frontend (`pty_status`'s `claude`).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeStatus {
    pub state: ClaudeState,
    /// The last hook event (`Stop`, `PermissionRequest`, …); null before the first.
    pub event: Option<String>,
    /// The event's detail: the notification type, the start source, the end reason, or `background` for a turn
    /// that ended with background tasks still running.
    pub detail: Option<String>,
    /// The Claude Code session the last event came from.
    pub session_id: Option<String>,
    /// The background tasks (subagents, background shells) Claude Code reported running when its last turn ended;
    /// null when the last event was not the end of a turn (T-CHG-19).
    pub background_tasks: Option<u32>,
    /// When the last event came (ms since the epoch).
    pub at: Option<i64>,
    /// This terminal's own statusline snapshot (model, effort, context; no account limits) when the user's statusline
    /// is Kodare's (H7).
    pub usage: Option<UsageSnapshot>,
    /// The Claude Code in the terminal's foreground is not the one the hooks came from: a `claude` started by hand
    /// (after Kodare's ended or crashed) gets no hooks (DEC-000013 `hand_claude`: not wrapped). The state is then
    /// `unknown` and the event fields are null (T-INV-31).
    pub unhooked: bool,
    /// When the Claude Code in the terminal's foreground started (ms since the epoch, to the second; its process's
    /// start in `/proc`); null when none runs there. With no event since, its hooks may not work (T-INV-31b).
    pub started_at: Option<i64>,
}

/// The files of one Claude terminal's hooks. Dropped with the terminal's entry (killed, replaced, project closed,
/// application exit): the files are removed then.
#[derive(Debug)]
pub struct HookFiles {
    settings: PathBuf,
    state: PathBuf,
    usage: PathBuf,
    /// The last Esc / Ctrl+C the user sent (ms since the epoch, 0: none).
    interrupted_at: AtomicI64,
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

/// The shell words that run the hook: the small `kodare-statusline hook` next to Kodare's binary when it is there
/// (D-090), else `<kodare> hook`. The binary inside an AppImage's mount is fine: the hook runs only while Kodare does.
/// From the Flatpak the helper runs in the app's sandbox (`flatpak run --command=kodare-statusline <app id> hook`,
/// T-PUB-07d): Claude Code runs on the host.
pub fn hook_command(exe: &Path) -> String {
    hook_command_for(exe, crate::statusline_install::flatpak_app().as_deref())
}

/// [`hook_command`] for the Flatpak `app_id` (None: not in a Flatpak).
pub fn hook_command_for(exe: &Path, app_id: Option<&str>) -> String {
    if let Some(app_id) = app_id {
        return format!("{} hook", crate::statusline_install::flatpak_helper(app_id));
    }
    let exe = crate::statusline_install::live_path(exe);
    let small = exe.with_file_name(crate::statusline_install::hook_binary_file());
    let quoted = crate::statusline_install::quoted;
    if small.is_file() {
        format!("{} hook", quoted(&small))
    } else {
        format!("{} hook", quoted(&exe))
    }
}

impl HookFiles {
    /// Writes terminal `pty_id`'s runtime settings file (0600 in `$XDG_RUNTIME_DIR/kodare/pty`, 0700) registering
    /// the hooks with `command`. None when there is no usable runtime folder or the write fails: Claude Code then
    /// starts without Kodare's hooks, as before.
    pub fn prepare(runtime_dir: Option<&Path>, pty_id: &str, command: &str) -> Option<HookFiles> {
        let settings = claude_hooks::file(runtime_dir, pty_id, SETTINGS)?;
        let state = claude_hooks::file(runtime_dir, pty_id, STATE)?;
        let usage = claude_hooks::file(runtime_dir, pty_id, USAGE)?;
        let dir = settings.parent()?;
        private_dir(dir.parent()?).ok()?;
        private_dir(dir).ok()?;
        let bytes = serde_json::to_vec_pretty(&claude_hooks::settings_value(command)).ok()?;
        write_private(&settings, &bytes).ok()?;
        // A file left by an earlier terminal of the same id cannot exist (ids are new UUIDs); cleared anyway.
        let _ = std::fs::remove_file(&state);
        let _ = std::fs::remove_file(&usage);
        Some(HookFiles {
            settings,
            state,
            usage,
            interrupted_at: AtomicI64::new(0),
        })
    }

    /// The runtime settings file (`--settings`).
    pub fn settings_path(&self) -> &Path {
        &self.settings
    }

    /// The user's input on its way to the terminal: Esc or Ctrl+C is remembered (see [`claude_hooks::derive`]).
    pub fn input(&self, bytes: &[u8]) {
        if claude_hooks::is_interrupt(bytes) {
            self.interrupted_at.store(now_ms(), Ordering::Relaxed);
        }
    }

    /// The state now, from the state file, the last interrupt and this terminal's usage file.
    pub fn status(&self) -> ClaudeStatus {
        self.status_for(None)
    }

    /// [`HookFiles::status`] while Claude Code runs as the terminal's foreground process group `claude_group`: when
    /// the Claude Code the last hook came from (its recorded `CLAUDE_PID`) is not in that group, the one running is
    /// another — started by hand, without hooks — and its state is unknown (`unhooked`). A record without a pid (a
    /// hook binary from before T-INV-31) is taken as it is. The group leader is that Claude Code: its start is
    /// `started_at` (T-INV-31b).
    pub fn status_for(&self, claude_group: Option<i32>) -> ClaudeStatus {
        let record = claude_hooks::read_state(&self.state);
        let started_at = claude_group
            .and_then(|g| u32::try_from(g).ok())
            .and_then(started_at_ms);
        let other = match (claude_group, record.as_ref().and_then(|r| r.claude_pid)) {
            (Some(group), Some(pid)) => !in_foreground(pid, group),
            _ => false,
        };
        if other {
            return ClaudeStatus {
                state: ClaudeState::Unknown,
                event: None,
                detail: None,
                session_id: None,
                background_tasks: None,
                at: None,
                usage: read_snapshot(&self.usage),
                unhooked: true,
                started_at,
            };
        }
        let state =
            claude_hooks::derive(record.as_ref(), self.interrupted_at.load(Ordering::Relaxed));
        ClaudeStatus {
            unhooked: false,
            state,
            event: record.as_ref().map(|r| r.event.clone()),
            detail: record.as_ref().and_then(|r| r.detail.clone()),
            session_id: record.as_ref().and_then(|r| r.session_id.clone()),
            background_tasks: record.as_ref().and_then(|r| r.background_tasks),
            at: record.as_ref().map(|r| r.at),
            usage: read_snapshot(&self.usage),
            started_at,
        }
    }
}

/// Whether the process `pid` (the Claude Code a hook came from) is the terminal's foreground program `group`: in that
/// process group (Unix); that process or one below it (Windows, where the foreground is a program's pid and a
/// `claude.cmd` runs Claude Code in a child; TASK-000132).
fn in_foreground(pid: u32, group: i32) -> bool {
    #[cfg(unix)]
    return crate::platform::process::process_group(pid) == Some(group);
    #[cfg(windows)]
    return i32::try_from(pid).is_ok_and(|pid| {
        crate::pty::session::descendants(&crate::platform::process::table(), group).contains(&pid)
    });
}

impl Drop for HookFiles {
    fn drop(&mut self) {
        for path in [&self.settings, &self.state, &self.usage] {
            let _ = std::fs::remove_file(path);
        }
        // The hook processes' lock (BUG-03).
        if let Some(lock) = claude_hooks::lock_file(&self.state) {
            let _ = std::fs::remove_file(lock);
        }
    }
}
