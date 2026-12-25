//! Opening a URI with its default program and showing an entry in the file manager. GIO launches on
//! the GTK main thread; the caller waits, never on an async worker. Kodare starts no process
//! itself.

use std::time::Duration;

use kodare_terminals::platform::session_bus;

/// `ShowItems(uris: as, startup_id: s)`: the one entry, no startup id.
pub fn show_items_body(uri: &str) -> (Vec<&str>, &str) {
    (vec![uri], "")
}

/// Through `org.freedesktop.FileManager1` (Dolphin and Nautilus have it). `uri` is a `file://` URI.
/// Blocking, at most [`session_bus::ANSWER_WITHIN`].
pub fn show_items(uri: &str) -> Result<(), String> {
    let shown = zbus::block_on(async {
        let bus = session_bus::within(session_bus::ANSWER_WITHIN)
            .build()
            .await?;
        bus.call_method(
            Some("org.freedesktop.FileManager1"),
            "/org/freedesktop/FileManager1",
            Some("org.freedesktop.FileManager1"),
            "ShowItems",
            &show_items_body(uri),
        )
        .await
    });
    shown.map(|_| ()).map_err(|e| e.to_string())
}

/// The error names what went wrong.
pub async fn launch_uri(uri: String, timeout: Duration) -> Result<(), String> {
    let (tx, rx) = std::sync::mpsc::channel();
    gtk::glib::MainContext::default().invoke(move || {
        use gtk::gio;
        use gtk::gio::prelude::AppLaunchContextExt;
        // Without the AppImage's additions. A D-Bus-activated program gets the session bus's
        // environment instead.
        let context = gio::AppLaunchContext::new();
        for (key, value) in crate::child_env::current() {
            match value {
                Some(v) => context.setenv(key, v),
                None => context.unsetenv(key),
            }
        }
        let result =
            gio::AppInfo::launch_default_for_uri(&uri, Some(&context)).map_err(|e| e.to_string());
        let _ = tx.send(result);
    });
    tauri::async_runtime::spawn_blocking(move || {
        rx.recv_timeout(timeout)
            .unwrap_or_else(|_| Err("it did not answer in time".into()))
    })
    .await
    .map_err(|e| e.to_string())?
}
