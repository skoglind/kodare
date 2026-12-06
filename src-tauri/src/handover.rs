//! A second start against a Kodare that does not respond (STAB-22, TASK-000012).
//!
//! The single-instance plugin hands a second start's command line to the running Kodare over D-Bus and exits — with
//! no time limit: on dbus-broker (Fedora) an unanswered call waits for ever, and before this the running Kodare
//! answered from its D-Bus thread even when its main thread hung, so a second start ended and nothing appeared.
//!
//! Now (a) the running Kodare answers the hand-over only after its main thread has run it ([`crate::cli`]'s callback
//! waits), and (b) before Tauri starts, a second start makes the same call itself on a thread and waits at most
//! [`ANSWER_WITHIN`]. Answered: it exits as the plugin would. Not answered: a native dialog says Kodare is running but
//! does not respond — **Wait** (the call keeps waiting another round) or **End it** (SIGTERM to the process owning the
//! D-Bus name, SIGKILL after [`END_GRACE`], then this start goes on as the first). No D-Bus, nobody owning the name, or
//! a refused call: Tauri starts as before and the plugin decides.
//!
//! The D-Bus calls and the native dialogs are in [`crate::platform::instance`] and [`crate::platform::dialog`]
//! (T-INV-84); the flow, its time limits and the instance lock are here.

use std::sync::mpsc;
use std::time::Duration;

/// How long a second start waits for the running Kodare's answer before it asks the user.
pub const ANSWER_WITHIN: Duration = Duration::from_secs(8);
/// How long an ended Kodare gets after SIGTERM before SIGKILL.
pub const END_GRACE: Duration = Duration::from_secs(5);

/// The plugin's D-Bus name and object path for `dbus_id` (as `tauri-plugin-single-instance` 2.5 builds them, without
/// its `semver` feature).
pub fn names(dbus_id: &str) -> (String, String) {
    let name = format!("{dbus_id}.SingleInstance");
    let mut path = name.replace('.', "/").replace('-', "_");
    if !path.starts_with('/') {
        path = format!("/{path}");
    }
    (name, path)
}

/// The argument a hand-over puts right after the program name to carry the second start's activation token
/// (TASK-000056; [`crate::platform::activation`]). The plugin's D-Bus call takes only a command line and a folder, so
/// the token travels in the command line; a running Kodare of an older version ignores it like any option.
pub const TOKEN_ARG: &str = "--activation-token=";

/// Whether `token` can be an activation token: not empty, at most 1024 bytes, no control characters (the protocols
/// leave the format to the compositor or launcher: `kwin-108`, a UUID, `…_TIME12345`).
pub fn valid_token(token: &str) -> bool {
    !token.is_empty() && token.len() <= 1024 && !token.chars().any(char::is_control)
}

/// The token a process was started with: `XDG_ACTIVATION_TOKEN` (Wayland), else `DESKTOP_STARTUP_ID` (X11 startup
/// notification, which GLib's launchers also set on Wayland); an invalid one counts as none.
pub fn launch_token(xdg: Option<String>, desktop: Option<String>) -> Option<String> {
    xdg.filter(|t| valid_token(t))
        .or_else(|| desktop.filter(|t| valid_token(t)))
}

/// A second start's command line with its activation token added for the hand-over (right after the program name, so
/// before any `--`); unchanged without a valid token.
pub fn with_token(mut args: Vec<String>, token: Option<&str>) -> Vec<String> {
    if let Some(token) = token.filter(|t| valid_token(t)) {
        args.insert(args.len().min(1), format!("{TOKEN_ARG}{token}"));
    }
    args
}

/// Takes the activation token [`with_token`] added out of a handed-over command line, which is then as the second
/// start was given it. Only the place `with_token` uses counts: a user's own argument elsewhere is left alone.
pub fn take_token(argv: &mut Vec<String>) -> Option<String> {
    let token = argv.get(1)?.strip_prefix(TOKEN_ARG)?.to_owned();
    argv.remove(1);
    valid_token(&token).then_some(token)
}

/// What the user chose in the dialog.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Choice {
    Wait,
    End,
}

/// The outcome of [`hand_over`].
#[derive(Debug, PartialEq, Eq)]
pub enum Outcome {
    /// The running Kodare took the command line: this process exits 0.
    HandedOver,
    /// Start normally (nobody runs, no D-Bus, the call failed, or the unresponsive one was ended).
    Start,
}

/// Hands the command line over with a time limit; `ask` shows the dialog (tests pass their own), `end` ends the
/// process owning the name (by pid).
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
            // Refused or failed: the plugin tries again as Tauri starts and reports it as before.
            Ok(Err(_)) | Err(mpsc::RecvTimeoutError::Disconnected) => return Outcome::Start,
            Err(mpsc::RecvTimeoutError::Timeout) => match ask() {
                Choice::Wait => continue,
                Choice::End => {
                    return if end() {
                        Outcome::Start
                    } else {
                        // Could not end it: nothing more to do here.
                        std::process::exit(1)
                    };
                }
            },
        }
    }
}

/// [`hand_over_with`] for this process: the session bus, the real dialog and the real end
/// ([`crate::platform::instance::hand_over`]). Call first in `run()`.
pub fn hand_over(dbus_id: &str) -> Outcome {
    crate::platform::instance::hand_over(dbus_id, ask_user)
}

/// The native dialog ([`crate::platform::dialog`]: this runs before Tauri and its dialog plugin).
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

/// The second guard (STAB-13): an advisory `flock` on `<config>/instance.<D-Bus name>.lock`, held for the process's
/// life. Without a session bus the plugin "launches normally", so two Kodare processes of one build would write the
/// same `app.json` and project state; this lock refuses the second one. Keyed by the D-Bus name like the hand-over, so
/// a development build and the installed Kodare still run side by side.
pub fn hold_instance_lock(config_dir: &std::path::Path, dbus_id: &str) -> Result<(), String> {
    use kodare_core::platform::os::OpenOptionsExt;
    use kodare_core::platform::sys;
    static HELD: std::sync::OnceLock<std::fs::File> = std::sync::OnceLock::new();
    if HELD.get().is_some() {
        return Ok(());
    }
    if crate::paths::create_private_dir(config_dir).is_err() {
        return Ok(()); // no config folder: nothing of ours to protect there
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
        return Ok(());
    };
    match lock_now(&file) {
        Some(true) => {}
        Some(false) => {
            return Err("Kodare is already running for this user, and this start could not reach it (no D-Bus session \
                        bus?). Use the running Kodare, or end it first."
                .into());
        }
        None => return Ok(()), // a file system without locks: the D-Bus guard is all there is
    }
    let _ = HELD.set(file);
    Ok(())
}

/// Takes the exclusive lock on `file` without waiting: Some(false) when another process holds it, None when the file
/// system has no locks. Unix: `flock(LOCK_EX | LOCK_NB)`; Windows: `LockFileEx` ([`kodare_core::platform::os::try_lock`]),
/// released when the process ends.
fn lock_now(file: &std::fs::File) -> Option<bool> {
    #[cfg(unix)]
    {
        use std::os::unix::io::AsRawFd;
        // SAFETY: flock on a descriptor we own; LOCK_NB returns at once.
        if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } == 0 {
            return Some(true);
        }
        let err = std::io::Error::last_os_error();
        (err.raw_os_error() == Some(libc::EWOULDBLOCK)).then_some(false)
    }
    #[cfg(windows)]
    kodare_core::platform::os::try_lock(file, true).ok()
}

/// `<config>/instance.<D-Bus name>.lock` (characters other than letters, digits, `.`, `_` and `-` as `_`).
fn lock_path(config_dir: &std::path::Path, dbus_id: &str) -> std::path::PathBuf {
    let safe: String = dbus_id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') {
                c
            } else {
                '_'
            }
        })
        .collect();
    config_dir.join(format!("instance.{safe}.lock"))
}

/// Whether another process holds the instance lock of `dbus_id` (TASK-000043: a Kodare of the old identity, which
/// [`hold_instance_lock`] does not see under the new name). A missing file or a file system without locks: false.
/// The probe takes the lock for a moment when it is free and lets it go at once.
pub fn instance_lock_held(config_dir: &std::path::Path, dbus_id: &str) -> bool {
    use kodare_core::platform::os::OpenOptionsExt;
    use kodare_core::platform::sys;
    let Ok(file) = std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(sys::O_NOFOLLOW | sys::O_CLOEXEC)
        .open(lock_path(config_dir, dbus_id))
    else {
        return false;
    };
    // Closing the file (drop) releases a lock the probe took (Windows: released at once here).
    let held = lock_now(&file) == Some(false);
    #[cfg(windows)]
    kodare_core::platform::os::unlock(&file);
    held
}

/// Says why this start ends (STAB-13): stderr and, before Tauri, a native dialog (from a desktop launcher stderr is
/// unseen).
pub fn tell_already_running(why: &str) {
    crate::diag_warn!("handover", "kodare: {why}");
    crate::platform::dialog::inform("Kodare is already running", why);
}
