//! The single-instance hand-over over D-Bus (STAB-22, TASK-000012; moved here in T-INV-84): before Tauri starts, a
//! second start calls the running Kodare's `ExecuteCallback` itself with a time limit ([`crate::handover`] holds the
//! flow), and can end an unresponsive Kodare found by its D-Bus name. `tauri-plugin-single-instance` uses a Unix
//! socket on macOS instead, so a port replaces this module.

use std::time::{Duration, Instant};

use crate::handover::{hand_over_with, names, Choice, Outcome, ANSWER_WITHIN, END_GRACE};

/// [`hand_over_with`] for this process: the session bus, `ask` (the real dialog) and the real end. No session bus,
/// nobody owning the plugin's name or a refused call: [`Outcome::Start`].
pub fn hand_over(dbus_id: &str, ask: impl FnMut() -> Choice) -> Outcome {
    let (name, path) = names(dbus_id);
    let Ok(connection) = zbus::blocking::Connection::session() else {
        return Outcome::Start;
    };
    let Ok(dbus) = zbus::blocking::fdo::DBusProxy::new(&connection) else {
        return Outcome::Start;
    };
    let Ok(bus_name) = zbus::names::BusName::try_from(name.as_str()) else {
        return Outcome::Start;
    };
    if !dbus.name_has_owner(bus_name.clone()).unwrap_or(false) {
        return Outcome::Start;
    }
    // With this start's activation token, so the running Kodare can come to the front (TASK-000056).
    let args = crate::handover::with_token(
        std::env::args_os()
            .map(|a| a.to_string_lossy().into_owned())
            .collect(),
        crate::platform::activation::launch_token().as_deref(),
    );
    let cwd = std::env::current_dir()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();
    let call_connection = connection.clone();
    let call_name = name.clone();
    let call = move || {
        call_connection
            .call_method(
                Some(call_name.as_str()),
                path.as_str(),
                Some("org.SingleInstance.DBus"),
                "ExecuteCallback",
                &(args, cwd.as_str()),
            )
            .map(|_| ())
            .map_err(|e| e.to_string())
    };
    let pid = dbus.get_connection_unix_process_id(bus_name).ok();
    hand_over_with(call, ANSWER_WITHIN, ask, || match pid {
        Some(pid) => end_process(pid, &connection, &name),
        None => false,
    })
}

/// Whether a Kodare owns the single-instance name of `dbus_id` on the session bus (TASK-000043: one of the old
/// identity). No session bus: false.
pub fn running(dbus_id: &str) -> bool {
    let (name, _) = names(dbus_id);
    let Ok(connection) = zbus::blocking::Connection::session() else {
        return false;
    };
    let Ok(bus_name) = zbus::names::BusName::try_from(name.as_str()) else {
        return false;
    };
    let Ok(dbus) = zbus::blocking::fdo::DBusProxy::new(&connection) else {
        return false;
    };
    dbus.name_has_owner(bus_name).unwrap_or(false)
}

/// SIGTERM to `pid` (the D-Bus name's owner, our own user only), then SIGKILL after [`END_GRACE`]; true once the name
/// is free, so this start can take it.
fn end_process(pid: u32, connection: &zbus::blocking::Connection, name: &str) -> bool {
    let Ok(pid) = libc::pid_t::try_from(pid) else {
        return false;
    };
    // SAFETY: getpid has no preconditions; never end ourselves.
    if pid <= 1 || pid == unsafe { libc::getpid() } {
        return false;
    }
    crate::diag_warn!(
        "handover",
        "kodare: ending the unresponsive Kodare (pid {pid}) at the user's request"
    );
    // SAFETY: kill with a valid signal; the kernel refuses another user's process.
    if unsafe { libc::kill(pid, libc::SIGTERM) } != 0 {
        return false;
    }
    let free = || {
        zbus::blocking::fdo::DBusProxy::new(connection)
            .ok()
            .and_then(|d| {
                let n = zbus::names::BusName::try_from(name).ok()?;
                d.name_has_owner(n).ok()
            })
            .map(|owned| !owned)
            .unwrap_or(false)
    };
    let start = Instant::now();
    while start.elapsed() < END_GRACE {
        if free() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    // SAFETY: as above.
    unsafe { libc::kill(pid, libc::SIGKILL) };
    let start = Instant::now();
    while start.elapsed() < END_GRACE {
        if free() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    false
}
