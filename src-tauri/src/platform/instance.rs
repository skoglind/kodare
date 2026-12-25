//! The hand-over's D-Bus side ([`super::handover`] has the flow): a second start calls the running Kodare
//! ([`super::instance_name`]) with a time limit, and ends one that hangs, found by its name.

use std::time::{Duration, Instant};

use tauri::AppHandle;
use zbus::fdo::DBusProxy;
use zbus::names::BusName;
use zbus::Connection;

use super::handover::{self, hand_over_with, names, Choice, Outcome, ANSWER_WITHIN, END_GRACE};
use super::instance_name::{self, INTERFACE};
use super::SecondInstance;

/// Between two looks at whether the ended Kodare's name is free.
const END_POLL: Duration = Duration::from_millis(100);

/// The error says why a second start will not reach this Kodare. Ends the process when another Kodare took the name
/// after [`hand_over`] had looked.
pub fn listen(
    app: &AppHandle,
    dbus_id: &str,
    second_instance: SecondInstance,
) -> Result<(), String> {
    let handle = app.clone();
    match instance_name::serve(dbus_id, move |argv, cwd| {
        second_instance(&handle, argv, cwd)
    }) {
        Ok(bus) => {
            instance_name::hold(bus);
            Ok(())
        }
        Err(zbus::Error::NameTaken) => match handover::hand_over(dbus_id) {
            Outcome::HandedOver => std::process::exit(0),
            _ => Err("another Kodare has its name on the session bus".into()),
        },
        Err(e) => Err(e.to_string()),
    }
}

/// [`Outcome::Start`] without a session bus, when nobody owns the name, or on a refused call.
pub fn hand_over(dbus_id: &str, ask: impl FnMut() -> Choice) -> Outcome {
    let (name, path) = names(dbus_id);
    let Ok(connection) = zbus::block_on(Connection::session()) else {
        return Outcome::Start;
    };
    if !is_owned(&connection, &name).unwrap_or(false) {
        return Outcome::Start;
    }
    // With this start's activation token, so the running Kodare can come to the front.
    let args = handover::with_token(
        std::env::args_os()
            .map(|a| a.to_string_lossy().into_owned())
            .collect(),
        crate::platform::activation::launch_token().as_deref(),
    );
    let cwd = std::env::current_dir()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();
    let pid = zbus::block_on(async {
        let bus = DBusProxy::new(&connection).await?;
        let owner = BusName::try_from(name.as_str())?;
        zbus::Result::Ok(bus.get_connection_unix_process_id(owner).await?)
    })
    .ok();
    let call_connection = connection.clone();
    let call_name = name.clone();
    let call = move || {
        zbus::block_on(call_connection.call_method(
            Some(call_name.as_str()),
            path.as_str(),
            Some(INTERFACE),
            "ExecuteCallback",
            &(args, cwd.as_str()),
        ))
        .map(|_| ())
        .map_err(|e| e.to_string())
    };
    hand_over_with(call, ANSWER_WITHIN, ask, || match pid {
        Some(pid) => end_process(pid, &connection, &name),
        None => false,
    })
}

fn is_owned(connection: &Connection, name: &str) -> zbus::Result<bool> {
    zbus::block_on(async {
        let bus = DBusProxy::new(connection).await?;
        Ok(bus.name_has_owner(BusName::try_from(name)?).await?)
    })
}

/// `pid` owns the D-Bus name, so it is our own user's. True once the name is free.
fn end_process(pid: u32, connection: &Connection, name: &str) -> bool {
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
    let is_free_soon = || {
        let start = Instant::now();
        while start.elapsed() < END_GRACE {
            if is_owned(connection, name).is_ok_and(|owned| !owned) {
                return true;
            }
            std::thread::sleep(END_POLL);
        }
        false
    };
    if is_free_soon() {
        return true;
    }
    // SAFETY: as above.
    unsafe { libc::kill(pid, libc::SIGKILL) };
    is_free_soon()
}
