//! Hooks on WebKitGTK's view through GTK's signals: drags that start in Kodare's own page, and the
//! web process's crash and hang.

use tauri::WebviewWindow;

/// `dragging(true)` when a drag begins in `window`'s web view, `dragging(false)` when it ends or
/// fails. The error: the view cannot be reached.
pub fn watch_drags(
    window: &WebviewWindow,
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

/// On the main thread. `terminated` gets WebKit's reason (`crashed`, `exceeded-memory-limit`, …;
/// `unknown`), `responsive` each change. A WebKitGTK too old for the signal calls `unwatchable`
/// instead. The error: the view cannot be reached.
pub fn watch_web_process(
    window: &WebviewWindow,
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
