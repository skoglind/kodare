//! The desktop's own handlers (T-INV-84, PLAT-01): opening a URI with the default handler (F-M3-Q-12, F-M3-A-07) and
//! showing an entry in the file manager. GIO launches on the GTK main thread, the caller waits on the blocking pool
//! (never on an async worker), at most `timeout`. Used by `open_url`, "Open in browser" and by "Reveal in file
//! manager" (and its fallback); Kodare spawns no process itself. The launch context carries [`crate::child_env`]'s
//! changes (T-INV-12).

use std::time::Duration;

/// The body of `ShowItems(uris: as, startup_id: s)`: the one entry, no startup id.
pub fn show_items_body(uri: &str) -> (Vec<&str>, &str) {
    (vec![uri], "")
}

/// Asks the desktop's file manager to show the entry at `uri` (a `file://` URI), through
/// `org.freedesktop.FileManager1.ShowItems` on the session bus (Dolphin and Nautilus implement it; AC-M3-37, D-039).
/// Blocking: call it on the blocking pool.
pub fn show_items(uri: &str) -> Result<(), String> {
    let bus = zbus::blocking::Connection::session().map_err(|e| e.to_string())?;
    bus.call_method(
        Some("org.freedesktop.FileManager1"),
        "/org/freedesktop/FileManager1",
        Some("org.freedesktop.FileManager1"),
        "ShowItems",
        &show_items_body(uri),
    )
    .map(|_| ())
    .map_err(|e| e.to_string())
}

/// Launches `uri`; the error text names what went wrong.
pub async fn launch_uri(uri: String, timeout: Duration) -> Result<(), String> {
    let (tx, rx) = std::sync::mpsc::channel();
    gtk::glib::MainContext::default().invoke(move || {
        use gtk::gio;
        use gtk::gio::prelude::AppLaunchContextExt;
        // The handler starts without the AppImage's additions (T-INV-12, PLAT-03). A D-Bus-activated handler gets
        // the session bus's environment instead.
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
