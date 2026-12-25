//! Hooks on WebView2.
//! - `ProcessFailed` tells of a renderer or browser process that ended, and of a renderer that
//!   hangs, but not of one that responds again. Other processes' failures are not reported:
//!   WebView2 restarts those itself.
//! - No drags: WebView2 has no event for a drag that starts in the page of a windowed view, so one
//!   cannot be told from a drag from Explorer.

use tauri::WebviewWindow;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2ProcessFailedEventArgs2, COREWEBVIEW2_PROCESS_FAILED_KIND,
    COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
    COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
    COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE,
    COREWEBVIEW2_PROCESS_FAILED_REASON, COREWEBVIEW2_PROCESS_FAILED_REASON_CRASHED,
    COREWEBVIEW2_PROCESS_FAILED_REASON_OUT_OF_MEMORY,
    COREWEBVIEW2_PROCESS_FAILED_REASON_TERMINATED,
};
use webview2_com::ProcessFailedEventHandler;
use windows_core::Interface;

/// Always an error, on which the caller turns dropping files off: a dragged `<a href="file:///…">`
/// must never count as a file from outside.
pub fn watch_drags(
    _window: &WebviewWindow,
    _dragging: impl Fn(bool) + Clone + Send + 'static,
) -> tauri::Result<()> {
    Err(tauri::Error::Io(std::io::Error::new(
        std::io::ErrorKind::Unsupported,
        "not on Windows: WebView2 does not report drags that start in the page, so they cannot be told from files \
         dragged in from outside",
    )))
}

/// What a `ProcessFailed` event means for the callers.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Failure {
    /// The page's process ended, for this reason.
    Terminated(String),
    /// The page's process does not respond.
    Unresponsive,
    /// A helper process WebView2 restarts itself.
    Other,
}

/// In WebKit's words where there is one, else the kind.
pub fn failure(
    kind: COREWEBVIEW2_PROCESS_FAILED_KIND,
    reason: Option<COREWEBVIEW2_PROCESS_FAILED_REASON>,
) -> Failure {
    let ended = match kind {
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE => {
            return Failure::Unresponsive
        }
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED => "render-process-exited",
        COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED => "browser-process-exited",
        _ => return Failure::Other,
    };
    Failure::Terminated(
        match reason {
            Some(COREWEBVIEW2_PROCESS_FAILED_REASON_CRASHED) => "crashed",
            Some(COREWEBVIEW2_PROCESS_FAILED_REASON_OUT_OF_MEMORY) => "exceeded-memory-limit",
            Some(COREWEBVIEW2_PROCESS_FAILED_REASON_TERMINATED) => "terminated-by-api",
            _ => ended,
        }
        .to_owned(),
    )
}

/// On the main thread. `terminated` gets the reason; `responsive(false)` comes each time the page's
/// process hangs, `responsive(true)` never. `unwatchable`: the event cannot be subscribed. The
/// error: the view cannot be reached.
pub fn watch_web_process(
    window: &WebviewWindow,
    terminated: impl Fn(&str) + Send + 'static,
    responsive: impl Fn(bool) + Send + 'static,
    unwatchable: impl FnOnce() + Send + 'static,
) -> tauri::Result<()> {
    window.with_webview(move |platform| {
        let controller = platform.controller();
        // SAFETY: a live controller of this window, on the main thread (where `with_webview` runs).
        let Ok(view) = (unsafe { controller.CoreWebView2() }) else {
            unwatchable();
            return;
        };
        let handler = ProcessFailedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else {
                return Ok(());
            };
            let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
            // SAFETY: the event's own arguments; a writable out value.
            unsafe { args.ProcessFailedKind(&mut kind) }?;
            let reason = args
                .cast::<ICoreWebView2ProcessFailedEventArgs2>()
                .ok()
                .and_then(|a| {
                    let mut reason = COREWEBVIEW2_PROCESS_FAILED_REASON::default();
                    // SAFETY: as above.
                    unsafe { a.Reason(&mut reason) }.ok().map(|()| reason)
                });
            match failure(kind, reason) {
                Failure::Terminated(why) => terminated(&why),
                Failure::Unresponsive => responsive(false),
                Failure::Other => {}
            }
            Ok(())
        }));
        let mut token = 0i64;
        // SAFETY: a live view and a handler that lives as long as the subscription (the view keeps a reference).
        if unsafe { view.add_ProcessFailed(&handler, &mut token) }.is_err() {
            unwatchable();
        }
    })
}
