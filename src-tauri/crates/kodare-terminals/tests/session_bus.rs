//! A program on the session bus that never answers, such as a file manager that hangs.
#![cfg(target_os = "linux")]

use std::sync::mpsc;
use std::time::{Duration, Instant};

use kodare_terminals::platform::session_bus;
use kodare_terminals::platform::terminal_scope::{Group, Limits};
use kodare_testkit::bus::session_bus as own_bus;
use zbus::{OwnedObjectPath, OwnedVariant};

struct Hangs;

#[zbus::interface(name = "app.kodare.test.Hangs")]
impl Hangs {
    async fn show(&self) {
        std::future::pending().await
    }
}

#[test]
fn a_call_ends_when_its_time_is_out() {
    let Some(_bus) = own_bus() else { return };
    let program = zbus::connection::Builder::session()
        .name("app.kodare.test")
        .serve_at("/", Hangs);
    let _program = zbus::block_on(program.build()).unwrap();
    let limit = Duration::from_millis(200);
    let bus = zbus::block_on(session_bus::within(limit).build()).unwrap();
    let asked = Instant::now();
    let answer = zbus::block_on(bus.call_method(
        Some("app.kodare.test"),
        "/",
        Some("app.kodare.test.Hangs"),
        "Show",
        &(),
    ));
    assert!(answer.is_err());
    assert!((limit..Duration::from_secs(5)).contains(&asked.elapsed()));
}

/// A systemd before 253, which refuses a property it does not know.
struct Manager(mpsc::Sender<bool>);

type Properties = Vec<(String, OwnedVariant)>;

#[zbus::interface(name = "org.freedesktop.systemd1.Manager")]
impl Manager {
    fn set_unit_properties(&self, _unit: String, _runtime: bool, _properties: Properties) {}

    fn start_transient_unit(
        &self,
        _unit: String,
        _mode: String,
        properties: Properties,
        _auxiliary: Vec<(String, Properties)>,
    ) -> zbus::fdo::Result<OwnedObjectPath> {
        let oom = properties.iter().any(|(name, _)| name == "OOMPolicy");
        self.0.send(oom).unwrap();
        if oom {
            let why = "Cannot set property OOMPolicy, or unknown property.";
            return Err(zbus::fdo::Error::PropertyReadOnly(why.into()));
        }
        Ok(OwnedObjectPath::try_from("/job/1").unwrap())
    }
}

#[test]
fn an_older_systemd_is_asked_again_without_what_it_does_not_know() {
    let Some(_bus) = own_bus() else { return };
    let (told, asked) = mpsc::channel();
    let manager = zbus::connection::Builder::session()
        .name("org.freedesktop.systemd1")
        .serve_at("/org/freedesktop/systemd1", Manager(told));
    let _manager = zbus::block_on(manager.build()).unwrap();
    let group = Group::new("t.slice", "t", None, Limits::DEFAULT, Vec::new());
    // This process stays where it is: the manager only says yes.
    assert!(group.enclose("1", std::process::id() as i32).is_none());
    assert_eq!(asked.try_iter().collect::<Vec<_>>(), [true, false]);
}
