//! A second start hands its command line to the running Kodare before Tauri starts, with a time
//! limit: on dbus-broker an unanswered call waits for ever.
//! The running Kodare answers only after its main thread has run it, so one that hangs is noticed;
//! the user may then wait or end it. Without D-Bus, or on a refused call, Kodare
//! starts, unless the instance lock is held.

use std::sync::mpsc;
use std::time::{Duration, Instant};

/// The message on macOS and Windows: the folder, two NULs, the arguments joined by NULs.
pub fn message(cwd: &str, args: &[String]) -> Vec<u8> {
    let mut out = cwd.as_bytes().to_vec();
    out.extend_from_slice(b"\0\0");
    out.extend_from_slice(args.join("\0").as_bytes());
    out
}

/// [`message`] read back.
pub fn parse(bytes: &[u8]) -> (String, Vec<String>) {
    let text = String::from_utf8_lossy(bytes);
    let (cwd, args) = text.split_once("\0\0").unwrap_or((&text, ""));
    let args = if args.is_empty() {
        Vec::new()
    } else {
        args.split('\0').map(String::from).collect()
    };
    (cwd.to_owned(), args)
}

/// Before the user is asked.
pub const ANSWER_WITHIN: Duration = Duration::from_secs(8);
/// Between SIGTERM and SIGKILL.
pub const END_GRACE: Duration = Duration::from_secs(5);

/// For the instance lock of a Kodare that is ending.
const LOCK_WITHIN: Duration = Duration::from_secs(3);
const LOCK_POLL: Duration = Duration::from_millis(50);

/// The D-Bus name and object path.
pub fn names(dbus_id: &str) -> (String, String) {
    let name = format!("{dbus_id}.SingleInstance");
    let mut path = name.replace('.', "/").replace('-', "_");
    if !path.starts_with('/') {
        path = format!("/{path}");
    }
    (name, path)
}

/// Carries the second start's activation token, right after the program name: the D-Bus
/// call takes only a command line and a folder. An older running Kodare ignores it like any option.
pub const TOKEN_ARG: &str = "--activation-token=";

/// The format is the compositor's or launcher's own (`kwin-108`, a UUID, `…_TIME12345`): not empty,
/// at most 1024 bytes, no control characters.
pub fn valid_token(token: &str) -> bool {
    !token.is_empty() && token.len() <= 1024 && !token.chars().any(char::is_control)
}

/// Wayland's, else X11's, which GLib's launchers also set on Wayland; an invalid one counts as
/// none.
pub fn launch_token(xdg: Option<String>, desktop: Option<String>) -> Option<String> {
    xdg.filter(|t| valid_token(t))
        .or_else(|| desktop.filter(|t| valid_token(t)))
}

/// Right after the program name, so before any `--`; unchanged without a valid token.
pub fn with_token(mut args: Vec<String>, token: Option<&str>) -> Vec<String> {
    if let Some(token) = token.filter(|t| valid_token(t)) {
        args.insert(args.len().min(1), format!("{TOKEN_ARG}{token}"));
    }
    args
}

/// Takes out what [`with_token`] added. Only its place counts: a user's own argument elsewhere is
/// left alone.
pub fn take_token(argv: &mut Vec<String>) -> Option<String> {
    let token = argv.get(1)?.strip_prefix(TOKEN_ARG)?.to_owned();
    argv.remove(1);
    valid_token(&token).then_some(token)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Choice {
    Wait,
    End,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Outcome {
    /// The running Kodare took the command line: this process exits 0.
    HandedOver,
    /// Start normally: nobody runs, no D-Bus, the call failed, or the one that hung was ended.
    Start,
    /// The user chose to end the one that hangs, and it could not be ended.
    NotEnded,
}

/// `ask` shows the dialog; `end` ends the process owning the name, by pid.
pub fn hand_over_with(
    call: impl FnOnce() -> Result<(), String> + Send + 'static,
    within: Duration,
    mut ask: impl FnMut() -> Choice,
    end: impl FnOnce() -> bool,
) -> Outcome {
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let _ = tx.send(call());
    });
    loop {
        match rx.recv_timeout(within) {
            Ok(Ok(())) => return Outcome::HandedOver,
            // The instance lock decides.
            Ok(Err(_)) | Err(mpsc::RecvTimeoutError::Disconnected) => return Outcome::Start,
            Err(mpsc::RecvTimeoutError::Timeout) => match ask() {
                Choice::Wait => continue,
                Choice::End => {
                    return if end() {
                        Outcome::Start
                    } else {
                        Outcome::NotEnded
                    };
                }
            },
        }
    }
}

/// Call first in `run()`.
pub fn hand_over(dbus_id: &str) -> Outcome {
    crate::platform::instance::hand_over(dbus_id, ask_user)
}

/// This runs before Tauri and its dialog plugin.
fn ask_user() -> Choice {
    crate::diag_warn!(
        "handover",
        "kodare: the running Kodare did not take this start's folders within {} s",
        ANSWER_WITHIN.as_secs()
    );
    let end = crate::platform::dialog::ask(
        "Kodare is not responding",
        "Kodare is already running but does not respond, so it cannot open this window or folder.\n\n\
         Wait for it, or end it and start Kodare again? Ending it loses what it has not saved.",
        "End it",
        "Wait",
    );
    if end {
        Choice::End
    } else {
        Choice::Wait
    }
}

/// The usual cause.
const UNREACHED: &str = if cfg!(target_os = "linux") {
    " (no D-Bus session bus?)"
} else {
    " (it may still be starting)"
};
pub const NOT_ENDED: &str =
    "The running Kodare does not answer, and it could not be ended. End it in the system's own \
                             list of programs, or log out and in, then start Kodare again.";

/// The second guard: a lock held for the process's life. Without a session bus nobody is
/// found, and two Kodare processes of one build would write the same state. Keyed by the D-Bus
/// name, so a development build and the installed Kodare run side by side.
pub fn hold_instance_lock(config_dir: &std::path::Path, dbus_id: &str) -> Result<(), String> {
    static HELD: std::sync::OnceLock<std::fs::File> = std::sync::OnceLock::new();
    if HELD.get().is_some() {
        return Ok(());
    }
    if let Some(file) = take_instance_lock(config_dir, dbus_id, LOCK_WITHIN)? {
        let _ = HELD.set(file);
    }
    Ok(())
}

/// Held as long as the file is open; None where there is nothing to lock. Tried for `within`: a
/// Kodare being closed has left the bus but holds its lock until it has ended.
pub fn take_instance_lock(
    config_dir: &std::path::Path,
    dbus_id: &str,
    within: Duration,
) -> Result<Option<std::fs::File>, String> {
    use kodare_core::platform::os::{self, OpenOptionsExt};
    use kodare_core::platform::sys;
    if kodare_core::files::create_private_dir(config_dir).is_err() {
        return Ok(None); // no config folder: nothing of ours to protect there
    }
    let Ok(file) = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .custom_flags(sys::O_NOFOLLOW | sys::O_CLOEXEC)
        .open(lock_path(config_dir, dbus_id))
    else {
        return Ok(None);
    };
    let start = Instant::now();
    loop {
        match os::try_lock(&file, true) {
            Ok(true) => return Ok(Some(file)),
            Ok(false) if start.elapsed() < within => {
                std::thread::sleep(LOCK_POLL)
            }
            Ok(false) => {
                return Err(format!("Kodare is already running for this user, and this start could not reach it{UNREACHED}. Use the running Kodare, or end it first."))
            }
            Err(_) => return Ok(None), // a file system without locks: the D-Bus guard is all there is
        }
    }
}

/// As a part of a file or pipe name.
pub(crate) fn safe_name(name: &str) -> String {
    name.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') {
                c
            } else {
                '_'
            }
        })
        .collect()
}

/// `<config>/instance.<D-Bus name>.lock`.
fn lock_path(config_dir: &std::path::Path, dbus_id: &str) -> std::path::PathBuf {
    let safe = safe_name(dbus_id);
    config_dir.join(format!("instance.{safe}.lock"))
}

/// On stderr and in a dialog: from a desktop launcher stderr is unseen.
pub fn tell_already_running(why: &str) {
    crate::diag_warn!("handover", "kodare: {why}");
    crate::platform::dialog::inform("Kodare is already running", why);
}

#[cfg(test)]
mod tests {
    #[test]
    fn safe_name_keeps_only_what_a_file_name_takes() {
        assert_eq!(
            super::safe_name("se.a-b_9/../x y\u{e5}"),
            "se.a-b_9_.._x_y_"
        );
    }
}
