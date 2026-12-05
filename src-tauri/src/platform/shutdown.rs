//! The session-end inhibitor (S-B5, T-P10-02, D-141; moved here in T-INV-84; the portal in TASK-000046, T-PUB-07f).
//! The signal side is portable and stays in `session_end.rs`; a macOS port would use the application's terminate
//! event instead.
//!
//! - **Native** (RPM, .deb, AppImage): a logind delay inhibitor (`Inhibit("shutdown", …, "delay")` on the system bus)
//!   holds the shutdown until `PrepareForShutdown(true)` has run Kodare's close, at most logind's
//!   `InhibitDelayMaxSec` (5 s by default).
//! - **In a Flatpak** ([`crate::xdg::flatpak`]) the system bus is out of reach, so the XDG desktop portal's
//!   `org.freedesktop.portal.Inhibit` on the session bus is used instead: `CreateMonitor` reports the session's state
//!   (`StateChanged`: 1 running, 2 query end, 3 ending). At "query end" Kodare takes a logout inhibitor (flag 1), runs
//!   the same close and acknowledges with `QueryEndResponse`; the inhibitor goes when the process exits after the
//!   close, so the session manager waits for the save instead of asking the user. A logout that is cancelled ("running"
//!   again) releases it (`Request.Close`). No inhibitor is held while the session runs: a standing logout inhibitor
//!   makes GNOME list Kodare as "preventing logout" at every logout. A shutdown started outside the session (for
//!   example `systemctl poweroff`) reaches Kodare as SIGTERM (`session_end.rs`).

use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, Ordering};

use zbus::zvariant::{ObjectPath, OwnedObjectPath, OwnedValue, Value};

/// The arguments of logind's `Inhibit`: only shutdown, only delayed (never blocked).
pub fn inhibit_args() -> (&'static str, &'static str, &'static str, &'static str) {
    (
        "shutdown",
        "Kodare",
        "Saving the open projects' state",
        "delay",
    )
}

/// The portal's service, object and the interfaces used.
pub const PORTAL_SERVICE: &str = "org.freedesktop.portal.Desktop";
pub const PORTAL_PATH: &str = "/org/freedesktop/portal/desktop";
pub const PORTAL_INHIBIT: &str = "org.freedesktop.portal.Inhibit";
pub const PORTAL_REQUEST: &str = "org.freedesktop.portal.Request";
/// The portal's inhibit flag for logging out (2 user switch, 4 suspend, 8 idle are never asked for).
pub const INHIBIT_LOGOUT: u32 = 1;
/// The reason the portal shows for the inhibitor.
pub const INHIBIT_REASON: &str = "Saving the open projects' state";

/// The session's state in the portal's `StateChanged` (`session-state`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionState {
    Running,
    QueryEnd,
    Ending,
}

impl SessionState {
    /// The state for the portal's number; None for one this version does not know.
    pub fn from_portal(n: u32) -> Option<Self> {
        match n {
            1 => Some(SessionState::Running),
            2 => Some(SessionState::QueryEnd),
            3 => Some(SessionState::Ending),
            _ => None,
        }
    }
}

/// What to do on a state change of the monitored session (the portal's side of the decision, kept apart for tests).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Step {
    /// Take the logout inhibitor before the close.
    pub inhibit: bool,
    /// Run the close.
    pub close: bool,
    /// Acknowledge the "query end" (`QueryEndResponse`).
    pub respond: bool,
    /// Release the inhibitor (the logout was cancelled).
    pub release: bool,
}

/// The portal monitor's memory between state changes: whether the close ran for this end of the session, and whether
/// an inhibitor is held.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Monitor {
    pub closed: bool,
    pub inhibited: bool,
}

impl Monitor {
    /// The step for `state`, and the memory after it. The close runs once per end of the session (at "query end", or
    /// at "ending" when the portal skipped the query); "running" again starts over.
    pub fn on_state(&mut self, state: SessionState) -> Step {
        match state {
            SessionState::QueryEnd => {
                let first = !self.closed;
                let step = Step {
                    inhibit: first && !self.inhibited,
                    close: first,
                    respond: true,
                    release: false,
                };
                self.closed = true;
                self.inhibited |= step.inhibit;
                step
            }
            SessionState::Ending => {
                let step = Step {
                    close: !self.closed,
                    ..Step::default()
                };
                self.closed = true;
                step
            }
            SessionState::Running => {
                let step = Step {
                    release: self.inhibited,
                    ..Step::default()
                };
                *self = Monitor::default();
                step
            }
        }
    }
}

/// Holds Kodare's session-end inhibitor and calls `on_shutdown` when the session ends: logind's shutdown inhibitor
/// natively, the Inhibit portal's session monitor in a Flatpak. Runs until the bus goes away; the error says why there
/// is no inhibitor.
pub fn inhibit_shutdown(on_shutdown: impl Fn()) -> Result<(), String> {
    if crate::xdg::flatpak() {
        let bus = zbus::blocking::Connection::session().map_err(|e| format!("portal: {e}"))?;
        return watch_portal(&bus, on_shutdown).map_err(|e| format!("portal: {e}"));
    }
    inhibit(on_shutdown).map_err(|e| format!("logind: {e}"))
}

fn inhibit(on_shutdown: impl Fn()) -> zbus::Result<()> {
    let bus = zbus::blocking::Connection::system()?;
    let manager = zbus::blocking::Proxy::new(
        &bus,
        "org.freedesktop.login1",
        "/org/freedesktop/login1",
        "org.freedesktop.login1.Manager",
    )?;
    // Subscribed before the inhibitor is taken, so no PrepareForShutdown is missed.
    let signals = manager.receive_signal("PrepareForShutdown")?;
    let take = || {
        manager
            .call::<_, _, zbus::zvariant::OwnedFd>("Inhibit", &inhibit_args())
            .map_err(|e| {
                crate::diag_warn!(
                    "session-end",
                    "kodare: logind refused the shutdown inhibitor: {e}"
                )
            })
            .ok()
    };
    let mut lock = take();
    for message in signals {
        match message.body().deserialize::<bool>() {
            // The inhibitor is kept until the process exits: that releases it, after the close.
            Ok(true) => on_shutdown(),
            Ok(false) if lock.is_none() => lock = take(),
            _ => {}
        }
    }
    drop(lock);
    Ok(())
}

/// The portal's request object path for `token` asked by the connection `unique_name` (`:1.42` →
/// `/org/freedesktop/portal/desktop/request/1_42/<token>`), known before the call so its `Response` is not missed.
pub fn request_path(unique_name: &str, token: &str) -> String {
    let sender = unique_name.trim_start_matches(':').replace('.', "_");
    format!("{PORTAL_PATH}/request/{sender}/{token}")
}

/// A handle token unique in this process (`kodare_<pid>_<n>`).
fn token() -> String {
    static NEXT: AtomicU32 = AtomicU32::new(0);
    format!(
        "kodare_{}_{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    )
}

/// The session handle in `CreateMonitor`'s results: a string by the specification, an object path in some versions.
fn session_handle(results: &HashMap<String, OwnedValue>) -> Option<String> {
    match results.get("session_handle").map(|v| &**v) {
        Some(Value::Str(s)) => Some(s.to_string()),
        Some(Value::ObjectPath(p)) => Some(p.to_string()),
        _ => None,
    }
}

/// Follows the session through the Inhibit portal on `bus` (the session bus; another one in tests) and calls `on_end`
/// once when the session ends (see the module's text). Blocking: run it on a thread of its own. Returns when the bus
/// goes away; an error when the portal has no session monitor.
pub fn watch_portal(bus: &zbus::blocking::Connection, on_end: impl Fn()) -> zbus::Result<()> {
    let portal = zbus::blocking::proxy::Builder::<zbus::blocking::Proxy<'_>>::new(bus)
        .destination(PORTAL_SERVICE)?
        .path(PORTAL_PATH)?
        .interface(PORTAL_INHIBIT)?
        .cache_properties(zbus::proxy::CacheProperties::No)
        .build()?;
    let unique = bus
        .unique_name()
        .map(|n| n.to_string())
        .ok_or_else(|| zbus::Error::Failure("no unique name on the bus".into()))?;
    let request = |path: &str| {
        zbus::blocking::proxy::Builder::<zbus::blocking::Proxy<'_>>::new(bus)
            .destination(PORTAL_SERVICE)?
            .path(path.to_owned())?
            .interface(PORTAL_REQUEST)?
            .cache_properties(zbus::proxy::CacheProperties::No)
            .build()
    };

    // Both subscriptions before the call: the state changes (the first comes right after the monitor is made) and the
    // request's answer.
    let changes = portal.receive_signal("StateChanged")?;
    let monitor_token = token();
    let expected = request_path(&unique, &monitor_token);
    let answer = request(&expected)?;
    let mut answers = answer.receive_signal("Response")?;
    // The session's token too: xdg-desktop-portal 1.22 (Fedora 45) aborts on a CreateMonitor without
    // `session_handle_token` (an assertion in xdp_session_initable_init), and every portal request of the desktop
    // in flight dies with it.
    let session_token = token();
    let mut options: HashMap<&str, Value<'_>> = HashMap::new();
    options.insert("handle_token", Value::from(monitor_token.as_str()));
    options.insert("session_handle_token", Value::from(session_token.as_str()));
    let handle: OwnedObjectPath = portal.call("CreateMonitor", &("", options))?;
    if handle.as_str() != expected {
        // An older portal that ignores the token: its answer may already be gone; wait on the path it gave.
        answers = request(handle.as_str())?.receive_signal("Response")?;
    }
    let (code, results) = answers
        .next()
        .ok_or_else(|| zbus::Error::Failure("the portal ended before it answered".into()))?
        .body()
        .deserialize::<(u32, HashMap<String, OwnedValue>)>()?;
    if code != 0 {
        return Err(zbus::Error::Failure(format!(
            "the portal refused the session monitor (response {code})"
        )));
    }
    let session = session_handle(&results)
        .ok_or_else(|| zbus::Error::Failure("the portal named no monitor session".into()))?;
    let session_path = ObjectPath::try_from(session.as_str())?;

    let mut monitor = Monitor::default();
    let mut lock: Option<OwnedObjectPath> = None;
    for message in changes {
        let Ok((path, state)) = message
            .body()
            .deserialize::<(OwnedObjectPath, HashMap<String, OwnedValue>)>()
        else {
            continue;
        };
        if path.as_str() != session {
            continue;
        }
        let Some(state) = state
            .get("session-state")
            .and_then(|v| u32::try_from(&**v).ok())
            .and_then(SessionState::from_portal)
        else {
            continue;
        };
        let step = monitor.on_state(state);
        if step.inhibit {
            let mut options: HashMap<&str, Value<'_>> = HashMap::new();
            let token = token();
            options.insert("handle_token", Value::from(token.as_str()));
            options.insert("reason", Value::from(INHIBIT_REASON));
            match portal.call::<_, _, OwnedObjectPath>("Inhibit", &("", INHIBIT_LOGOUT, options)) {
                Ok(handle) => lock = Some(handle),
                Err(e) => crate::diag_warn!(
                    "session-end",
                    "kodare: the portal refused the logout inhibitor: {e}"
                ),
            }
        }
        if step.close {
            on_end();
        }
        if step.respond {
            if let Err(e) = portal.call::<_, _, ()>("QueryEndResponse", &(&session_path,)) {
                crate::diag_warn!(
                    "session-end",
                    "kodare: the portal did not take the end-of-session answer: {e}"
                );
            }
        }
        if step.release {
            if let Some(handle) = lock.take() {
                let _ = request(handle.as_str()).and_then(|r| r.call::<_, _, ()>("Close", &()));
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_request_path_is_built_from_the_unique_name_and_the_token() {
        assert_eq!(
            request_path(":1.42", "kodare_7_0"),
            "/org/freedesktop/portal/desktop/request/1_42/kodare_7_0"
        );
    }

    #[test]
    fn query_end_inhibits_closes_and_answers_once_and_running_releases() {
        let mut m = Monitor::default();
        let all = Step {
            inhibit: true,
            close: true,
            respond: true,
            release: false,
        };
        assert_eq!(m.on_state(SessionState::QueryEnd), all);
        // A second query of the same end: answered, nothing else.
        assert_eq!(
            m.on_state(SessionState::QueryEnd),
            Step {
                respond: true,
                ..Step::default()
            }
        );
        assert_eq!(m.on_state(SessionState::Ending), Step::default());
        // Cancelled: the inhibitor goes, and the next end closes again.
        assert_eq!(
            m.on_state(SessionState::Running),
            Step {
                release: true,
                ..Step::default()
            }
        );
        assert_eq!(m.on_state(SessionState::Running), Step::default());
        assert_eq!(m.on_state(SessionState::QueryEnd), all);
    }

    #[test]
    fn ending_without_a_query_closes_once() {
        let mut m = Monitor::default();
        let close = Step {
            close: true,
            ..Step::default()
        };
        assert_eq!(m.on_state(SessionState::Ending), close);
        assert_eq!(m.on_state(SessionState::Ending), Step::default());
        // Nothing was inhibited: nothing to release.
        assert_eq!(m.on_state(SessionState::Running), Step::default());
    }

    #[test]
    fn the_portal_states_are_known_by_number() {
        assert_eq!(SessionState::from_portal(1), Some(SessionState::Running));
        assert_eq!(SessionState::from_portal(2), Some(SessionState::QueryEnd));
        assert_eq!(SessionState::from_portal(3), Some(SessionState::Ending));
        assert_eq!(SessionState::from_portal(0), None);
        assert_eq!(SessionState::from_portal(4), None);
    }
}
