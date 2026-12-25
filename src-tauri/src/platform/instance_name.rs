//! The name on the session bus that later starts hand over to. Linux only: the other systems have a socket or a pipe.
//! Name, path and method are those of `tauri-plugin-single-instance`, which older versions used: an old and a new Kodare
//! reach each other.

use std::sync::{Arc, Mutex};

use kodare_core::sync::lock;
use kodare_terminals::platform::session_bus;
use zbus::Connection;

use super::handover::names;

pub const INTERFACE: &str = "org.SingleInstance.DBus";

/// The running Kodare's, until [`release`].
static HELD: Mutex<Option<Connection>> = Mutex::new(None);

struct Instance<F>(Arc<F>);

#[zbus::interface(name = "org.SingleInstance.DBus")]
impl<F: Fn(Vec<String>, String) + Send + Sync + 'static> Instance<F> {
    /// Answered when it has been taken. On a thread of its own: it waits for the main thread, which may be waiting for
    /// this connection.
    async fn execute_callback(&self, argv: Vec<String>, cwd: String) {
        let (done, taken) = tokio::sync::oneshot::channel();
        let take = self.0.clone();
        std::thread::spawn(move || {
            take(argv, cwd);
            let _ = done.send(());
        });
        let _ = taken.await;
    }
}

/// Takes later starts for as long as the connection lives. `NameTaken`: another Kodare of this build does.
pub fn serve(
    dbus_id: &str,
    take: impl Fn(Vec<String>, String) + Send + Sync + 'static,
) -> zbus::Result<Connection> {
    let (name, path) = names(dbus_id);
    let bus = session_bus::within(session_bus::ANSWER_WITHIN)
        .name(name)
        .replace_existing_names(false)
        .allow_name_replacements(false)
        .serve_at(path, Instance(Arc::new(take)));
    zbus::block_on(bus.build())
}

pub fn hold(bus: Connection) {
    *lock(&HELD) = Some(bus);
}

/// Kodare ends: a start from now on does not hand over to it.
pub fn release() {
    let held = lock(&HELD).take();
    if let Some(bus) = held {
        let _ = zbus::block_on(bus.close());
    }
}
