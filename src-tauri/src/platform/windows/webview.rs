//! Hooks on the web view on Windows (TASK-000132): WebView2 has neither of the GTK signals the Linux module uses.
//!
//! - The web process's end and hang ([`watch_web_process`]): WebView2's `ProcessFailed` event on the view
//!   (`ICoreWebView2::add_ProcessFailed`). The page's renderer process ending (`RENDER_PROCESS_EXITED`) and the whole
//!   WebView2 browser process ending (`BROWSER_PROCESS_EXITED`) are reported as `terminated`, with WebView2's reason in
//!   WebKit's words where there is one (`crashed`, `exceeded-memory-limit`, `terminated-by-api`; else the kind); an
//!   unresponsive renderer (`RENDER_PROCESS_UNRESPONSIVE`) as `responsive(false)`. WebView2 has no event for a
//!   renderer that responds again, so `responsive(true)` never comes. The other processes' failures (a subframe's
//!   renderer, the GPU, utility and sandbox helper processes) are not reported: WebView2 restarts those itself and the
//!   page goes on.
//! - Drags that start in Kodare's own page ([`watch_drags`]): **not on Windows**. Tauri's file drop handler is an OLE
//!   drop target on the view's window, and WebView2 offers a windowed view no event for a drag that starts in its page
//!   (only a composition-hosted view has `DragStarting`), so a drag from the page cannot be told from one from
//!   Explorer. The error makes the caller turn dropping files off (F-T-M3-03-01: a dragged `<a href="file:///…">` must
//!   never count as a file from outside).

use tauri::{Runtime, WebviewWindow};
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

/// Not on Windows: a drag from the page cannot be told from one from outside (see the module). The error says so;
/// the caller turns dropping files off.
pub fn watch_drags<R: Runtime>(
    _window: &WebviewWindow<R>,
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

/// The [`Failure`] of a `ProcessFailed` event with `kind` and, where WebView2 gives one, `reason`.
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

/// Watches `window`'s web view on the main thread: `terminated` gets the reason each time the page's process (or
/// WebView2's browser process) ends, `responsive(false)` each time the page's process hangs (see the module). When the
/// event cannot be subscribed, `unwatchable` is called instead. The error: the view cannot be reached.
pub fn watch_web_process<R: Runtime>(
    window: &WebviewWindow<R>,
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

#[cfg(test)]
mod tests {
    use super::*;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_REASON_UNEXPECTED,
    };

    #[test]
    fn the_pages_process_ending_and_hanging_are_reported() {
        assert_eq!(
            failure(
                COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
                Some(COREWEBVIEW2_PROCESS_FAILED_REASON_CRASHED)
            ),
            Failure::Terminated("crashed".into())
        );
        assert_eq!(
            failure(
                COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED,
                Some(COREWEBVIEW2_PROCESS_FAILED_REASON_UNEXPECTED)
            ),
            Failure::Terminated("browser-process-exited".into())
        );
        assert_eq!(
            failure(
                COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE,
                None
            ),
            Failure::Unresponsive
        );
        assert_eq!(
            failure(COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED, None),
            Failure::Other
        );
    }
}
