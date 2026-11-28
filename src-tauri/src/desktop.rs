//! Opening a URI with the desktop's default handler (F-M3-Q-12, F-M3-A-07): GIO launches on the GTK main thread, the
//! caller waits on the blocking pool (never on an async worker), at most `timeout`. Used by `open_url` and by
//! "Reveal in file manager"'s fallback; Kodare spawns no process itself.

use std::time::Duration;

/// Launches `uri`; the error text names what went wrong.
pub async fn launch_uri(uri: String, timeout: Duration) -> Result<(), String> {
    let (tx, rx) = std::sync::mpsc::channel();
    gtk::glib::MainContext::default().invoke(move || {
        use gtk::gio;
        let result = gio::AppInfo::launch_default_for_uri(&uri, None::<&gio::AppLaunchContext>)
            .map_err(|e| e.to_string());
        let _ = tx.send(result);
    });
    tauri::async_runtime::spawn_blocking(move || {
        rx.recv_timeout(timeout)
            .unwrap_or_else(|_| Err("it did not answer in time".into()))
    })
    .await
    .map_err(|e| e.to_string())?
}
