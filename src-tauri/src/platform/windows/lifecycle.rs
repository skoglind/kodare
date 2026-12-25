//! The Windows start: later starts come through Kodare's own pipe.
//! The runtime folder is not emptied at logout or reboot, so each start removes old backups there.

use tauri::{AppHandle, Builder, Wry};

use super::Callbacks;

/// Before any other plugin. Nothing on Windows.
pub fn configure(builder: Builder<Wry>, _app: &Callbacks) -> Builder<Wry> {
    builder
}

/// Once `setup` has built the windows, on the main thread.
pub fn after_setup(app: &AppHandle, callbacks: &Callbacks) {
    // In the background: it only reads and removes files.
    std::thread::spawn(|| {
        let removed = crate::fs::backup::Store::system()
            .prune_older_than(crate::fs::backup::MAX_AGE, std::time::SystemTime::now());
        if let (true, Some(log)) = (removed > 0, crate::diagnostics::log()) {
            let _ = log.append(
                "startup",
                &format!("removed {removed} backups older than two weeks"),
            );
        }
    });
    if let Err(e) = super::instance::listen(app, &callbacks.dbus_id, callbacks.second_instance) {
        crate::diag_warn!(
            "startup",
            "kodare: a second start cannot hand over to this Kodare: {e}"
        );
    }
}
