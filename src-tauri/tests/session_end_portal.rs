//! TASK-000046 (T-PUB-07f) — the session end in a Flatpak through the Inhibit portal, against a fake portal on a
//! private bus (a `dbus-daemon` of the test's own; skipped with a note where none is installed — CI installs it).

// The XDG portal and a private D-Bus: Linux only (macOS has neither; TASK-000023).
#![cfg(target_os = "linux")]

use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::process::{Child, Command, Stdio};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

use kodare_lib::platform::shutdown::{
    request_path, watch_portal, INHIBIT_LOGOUT, INHIBIT_REASON, PORTAL_INHIBIT, PORTAL_PATH,
    PORTAL_SERVICE,
};
use zbus::zvariant::{ObjectPath, OwnedObjectPath, OwnedValue, Value};

#[derive(Debug, Clone, PartialEq)]
enum Call {
    CreateMonitor {
        session: String,
    },
    Inhibit {
        flags: u32,
        reason: String,
        handle: String,
    },
    QueryEndResponse {
        session: String,
    },
    Close {
        path: String,
    },
}

type Calls = Arc<Mutex<Vec<Call>>>;

fn text(options: &HashMap<String, OwnedValue>, key: &str) -> String {
    options
        .get(key)
        .and_then(|v| String::try_from(v.try_clone().ok()?).ok())
        .unwrap_or_default()
}

struct FakeInhibit {
    calls: Calls,
    /// The portal's answer to `CreateMonitor` (0 success, 1 cancelled, 2 other).
    response: u32,
}

#[zbus::interface(name = "org.freedesktop.portal.Inhibit")]
impl FakeInhibit {
    async fn create_monitor(
        &self,
        #[zbus(header)] header: zbus::message::Header<'_>,
        #[zbus(connection)] conn: &zbus::Connection,
        _window: &str,
        options: HashMap<String, OwnedValue>,
    ) -> zbus::fdo::Result<OwnedObjectPath> {
        let sender = header.sender().map(|s| s.to_string()).unwrap_or_default();
        let token = text(&options, "handle_token");
        let request = request_path(&sender, &token);
        // As xdg-desktop-portal 1.22: no session without the caller's session token (the real one aborts).
        let session_token = text(&options, "session_handle_token");
        if session_token.is_empty() {
            return Err(zbus::fdo::Error::InvalidArgs(
                "CreateMonitor without session_handle_token".into(),
            ));
        }
        let session = format!(
            "{PORTAL_PATH}/session/{}/{session_token}",
            sender.trim_start_matches(':').replace('.', "_")
        );
        self.calls.lock().unwrap().push(Call::CreateMonitor {
            session: session.clone(),
        });
        let mut results: HashMap<&str, Value<'_>> = HashMap::new();
        results.insert("session_handle", Value::from(session.as_str()));
        conn.emit_signal(
            None::<zbus::names::BusName<'_>>,
            request.as_str(),
            "org.freedesktop.portal.Request",
            "Response",
            &(self.response, results),
        )
        .await
        .unwrap();
        Ok(OwnedObjectPath::try_from(request).unwrap())
    }

    async fn inhibit(
        &self,
        #[zbus(header)] header: zbus::message::Header<'_>,
        #[zbus(object_server)] server: &zbus::ObjectServer,
        _window: &str,
        flags: u32,
        options: HashMap<String, OwnedValue>,
    ) -> OwnedObjectPath {
        let sender = header.sender().map(|s| s.to_string()).unwrap_or_default();
        let handle = request_path(&sender, &text(&options, "handle_token"));
        self.calls.lock().unwrap().push(Call::Inhibit {
            flags,
            reason: text(&options, "reason"),
            handle: handle.clone(),
        });
        server
            .at(
                handle.as_str(),
                FakeRequest {
                    calls: self.calls.clone(),
                    path: handle.clone(),
                },
            )
            .await
            .unwrap();
        OwnedObjectPath::try_from(handle).unwrap()
    }

    async fn query_end_response(&self, session: ObjectPath<'_>) {
        self.calls.lock().unwrap().push(Call::QueryEndResponse {
            session: session.to_string(),
        });
    }
}

struct FakeRequest {
    calls: Calls,
    path: String,
}

#[zbus::interface(name = "org.freedesktop.portal.Request")]
impl FakeRequest {
    async fn close(&self) {
        self.calls.lock().unwrap().push(Call::Close {
            path: self.path.clone(),
        });
    }
}

/// A private bus: a `dbus-daemon` with a configuration of its own (no service activation, so no real portal is
/// started), killed when dropped.
struct Bus {
    child: Child,
    address: String,
    _dir: tempfile::TempDir,
}

impl Bus {
    fn start() -> Option<Bus> {
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("bus.conf");
        std::fs::write(
            &config,
            format!(
                r#"<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN"
 "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig>
  <type>session</type>
  <listen>unix:path={}</listen>
  <auth>EXTERNAL</auth>
  <policy context="default">
    <allow send_destination="*" eavesdrop="true"/>
    <allow eavesdrop="true"/>
    <allow own="*"/>
  </policy>
</busconfig>
"#,
                dir.path().join("bus").display()
            ),
        )
        .unwrap();
        let mut child = match Command::new("dbus-daemon")
            .arg(format!("--config-file={}", config.display()))
            .args(["--nofork", "--print-address=1"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
        {
            Ok(c) => c,
            Err(e) => {
                eprintln!("skipped: no dbus-daemon to run a private bus ({e})");
                return None;
            }
        };
        let mut line = String::new();
        BufReader::new(child.stdout.take().unwrap())
            .read_line(&mut line)
            .unwrap();
        Some(Bus {
            child,
            address: line.trim().to_owned(),
            _dir: dir,
        })
    }

    fn connect(&self) -> zbus::blocking::connection::Builder<'static> {
        zbus::blocking::connection::Builder::address(self.address.as_str()).unwrap()
    }
}

impl Drop for Bus {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn portal(bus: &Bus, response: u32) -> (zbus::blocking::Connection, Calls) {
    let calls: Calls = Arc::default();
    let conn = bus
        .connect()
        .name(PORTAL_SERVICE)
        .unwrap()
        .serve_at(
            PORTAL_PATH,
            FakeInhibit {
                calls: calls.clone(),
                response,
            },
        )
        .unwrap()
        .build()
        .unwrap();
    (conn, calls)
}

fn wait_for(calls: &Calls, what: impl Fn(&[Call]) -> bool) -> Vec<Call> {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let now = calls.lock().unwrap().clone();
        if what(&now) {
            return now;
        }
        assert!(
            Instant::now() < deadline,
            "timed out; calls so far: {now:?}"
        );
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn state_changed(conn: &zbus::blocking::Connection, session: &str, state: u32) {
    let mut values: HashMap<&str, Value<'_>> = HashMap::new();
    values.insert("session-state", Value::from(state));
    values.insert("screensaver-active", Value::from(false));
    conn.emit_signal(
        None::<zbus::names::BusName<'_>>,
        PORTAL_PATH,
        PORTAL_INHIBIT,
        "StateChanged",
        &(ObjectPath::try_from(session).unwrap(), values),
    )
    .unwrap();
}

#[test]
fn the_session_end_runs_the_close_under_a_logout_inhibitor_and_answers_the_portal() {
    let Some(bus) = Bus::start() else { return };
    let (portal, calls) = portal(&bus, 0);
    let client = bus.connect().build().unwrap();
    let (tx, ended) = mpsc::channel();
    std::thread::spawn(move || {
        let _ = watch_portal(&client, move || {
            let _ = tx.send(());
        });
    });

    let session = match &wait_for(&calls, |c| !c.is_empty())[0] {
        Call::CreateMonitor { session } => session.clone(),
        other => panic!("first call: {other:?}"),
    };
    // Another monitor's session and the running state: nothing happens.
    state_changed(
        &portal,
        "/org/freedesktop/portal/desktop/session/1_99/other",
        2,
    );
    state_changed(&portal, &session, 1);

    // Query end: inhibit (logout), close, answer — in that order.
    state_changed(&portal, &session, 2);
    ended.recv_timeout(Duration::from_secs(10)).unwrap();
    let after = wait_for(&calls, |c| {
        c.iter().any(|x| matches!(x, Call::QueryEndResponse { .. }))
    });
    let handle = match &after[1] {
        Call::Inhibit {
            flags,
            reason,
            handle,
        } => {
            assert_eq!(*flags, INHIBIT_LOGOUT);
            assert_eq!(reason, INHIBIT_REASON);
            handle.clone()
        }
        other => panic!("second call: {other:?}"),
    };
    assert_eq!(
        after[2],
        Call::QueryEndResponse {
            session: session.clone()
        }
    );
    assert_eq!(after.len(), 3, "{after:?}");
    assert!(
        ended.try_recv().is_err(),
        "the close ran once (not for the other session)"
    );

    // Cancelled: the inhibitor is released.
    state_changed(&portal, &session, 1);
    let after = wait_for(&calls, |c| c.len() >= 4);
    assert_eq!(after[3], Call::Close { path: handle });

    // Ending without a query: the close runs again, without an inhibitor or an answer.
    state_changed(&portal, &session, 3);
    ended.recv_timeout(Duration::from_secs(10)).unwrap();
    std::thread::sleep(Duration::from_millis(100));
    assert_eq!(calls.lock().unwrap().len(), 4);
}

#[test]
fn a_refused_monitor_or_no_portal_is_an_error() {
    let Some(bus) = Bus::start() else { return };
    let (_portal, _calls) = portal(&bus, 2);
    let client = bus.connect().build().unwrap();
    let e = watch_portal(&client, || panic!("no close")).unwrap_err();
    assert!(e.to_string().contains("refused"), "{e}");

    let Some(empty) = Bus::start() else { return };
    let client = empty.connect().build().unwrap();
    assert!(watch_portal(&client, || panic!("no close")).is_err());
}
