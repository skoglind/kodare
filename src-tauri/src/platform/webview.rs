//! Hooks on WebKitGTK's view (T-INV-84, PLAT-01): drags that start in Kodare's own page (F-T-M3-03-01) and the web
//! process's crash and responsiveness (T-INV-16, STAB-03). Both reach the `WebKitWebView` through GTK's object
//! system. A macOS port (WKWebView) needs its own hooks; the callers already cope with none (drops are then turned
//! off, crashes not reloaded).

use tauri::{Runtime, WebviewWindow};

/// Calls `dragging(true)` when a drag begins in `window`'s web view and `dragging(false)` when it ends or fails
/// (GTK `drag-begin` / `drag-end` / `drag-failed` on the WebKitWebView). The error: the view cannot be reached.
pub fn watch_drags<R: Runtime>(
    window: &WebviewWindow<R>,
    dragging: impl Fn(bool) + Clone + Send + 'static,
) -> tauri::Result<()> {
    window.with_webview(move |platform| {
        use gtk::prelude::*;
        let webview = platform.inner();
        let begin = dragging.clone();
        webview.connect_drag_begin(move |_, _| begin(true));
        let end = dragging.clone();
        webview.connect_drag_end(move |_, _| end(false));
        webview.connect_drag_failed(move |_, _, _| {
            dragging(false);
            gtk::glib::Propagation::Proceed
        });
    })
}

/// Watches `window`'s web process on the main thread: `terminated` gets WebKit's reason (`crashed`,
/// `exceeded-memory-limit`, …; `unknown`) each time the process ends (`web-process-terminated`), `responsive` each
/// change of `is-web-process-responsive`. A WebKitGTK too old for the signal calls `unwatchable` instead (and for the
/// property, nothing). The error: the view cannot be reached.
pub fn watch_web_process<R: Runtime>(
    window: &WebviewWindow<R>,
    terminated: impl Fn(&str) + Send + 'static,
    responsive: impl Fn(bool) + Send + 'static,
    unwatchable: impl FnOnce() + Send + 'static,
) -> tauri::Result<()> {
    window.with_webview(move |platform| {
        use gtk::glib::{self, prelude::*};
        let view = platform.inner();
        match glib::subclass::signal::SignalId::lookup("web-process-terminated", view.type_()) {
            Some(id) => {
                view.connect_local_id(id, None, false, move |values| {
                    let reason = values
                        .get(1)
                        .and_then(glib::EnumValue::from_value)
                        .map_or_else(|| "unknown".to_owned(), |(_, v)| v.nick().to_owned());
                    terminated(&reason);
                    None
                });
            }
            None => unwatchable(),
        }
        const RESPONSIVE: &str = "is-web-process-responsive";
        if view.find_property(RESPONSIVE).is_some() {
            view.connect_notify_local(Some(RESPONSIVE), move |view, _| {
                responsive(view.property::<bool>(RESPONSIVE));
            });
        }
    })
}
