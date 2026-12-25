//! The macOS start: Kodare's own menu bar, the quit through the close handshake, and later starts
//! through Kodare's own socket. WKWebView reports the web content process's end only to its
//! navigation delegate, which Tauri passes on.

use tauri::{AppHandle, Builder, Wry};

use super::Callbacks;

/// Before any other plugin.
pub fn configure(builder: Builder<Wry>, _app: &Callbacks) -> Builder<Wry> {
    builder
        .menu(super::application::menu)
        .on_web_content_process_terminate(|webview| {
            super::webview::web_process_terminated(webview.label())
        })
}

/// Once `setup` has built the windows, on the main thread.
pub fn after_setup(app: &AppHandle, callbacks: &Callbacks) {
    if let Err(e) = super::application::watch_quit(app, callbacks) {
        crate::diag_warn!(
            "startup",
            "kodare: Quit (Cmd+Q) will not ask before closing: {e}"
        );
    }
    if let Err(e) = super::instance::listen(app, &callbacks.dbus_id, callbacks.second_instance) {
        crate::diag_warn!(
            "startup",
            "kodare: a second start cannot hand over to this Kodare: {e}"
        );
    }
}
