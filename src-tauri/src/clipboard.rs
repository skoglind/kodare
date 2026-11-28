//! System clipboard and the Linux primary selection for the terminals (REQ-TERM-05, REQ-TERM-06; D-021).
//!
//! GTK's clipboard API is used directly (GTK is already part of the Tauri stack), because the clipboard plugin does
//! not offer the primary selection. GTK must be called on its main thread: each command posts its work there and
//! waits for the result with a timeout, so a stuck clipboard owner cannot hang the command.

use std::sync::mpsc;
use std::time::Duration;

use serde::Deserialize;
use tauri::{AppHandle, Runtime};

use crate::error::{AppError, AppResult};

/// How long a clipboard read may take (the owning application has to answer).
const READ_TIMEOUT: Duration = Duration::from_secs(2);
/// Larger texts are refused when written (a pasted log file is fine; a runaway selection is not).
pub const MAX_TEXT_BYTES: usize = 16 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Selection {
    /// Ctrl+Shift+C / Ctrl+Shift+V.
    Clipboard,
    /// Select to copy, middle-click to paste.
    Primary,
}

fn gtk_clipboard(which: Selection) -> gtk::Clipboard {
    gtk::Clipboard::get(&match which {
        Selection::Clipboard => gtk::gdk::SELECTION_CLIPBOARD,
        Selection::Primary => gtk::gdk::SELECTION_PRIMARY,
    })
}

fn on_main<R: Runtime, T: Send + 'static>(
    app: &AppHandle<R>,
    timeout: Duration,
    f: impl FnOnce() -> T + Send + 'static,
) -> AppResult<T> {
    let (tx, rx) = mpsc::channel();
    app.run_on_main_thread(move || {
        let _ = tx.send(f());
    })
    .map_err(|e| AppError::Unavailable(format!("the clipboard is unavailable: {e}")))?;
    rx.recv_timeout(timeout)
        .map_err(|_| AppError::Unavailable("the clipboard did not answer in time".into()))
}

/// The text in the clipboard or primary selection, or `None` when it holds no text.
#[tauri::command(async)]
pub fn clipboard_read<R: Runtime>(
    app: AppHandle<R>,
    which: Selection,
) -> AppResult<Option<String>> {
    let (tx, rx) = mpsc::channel();
    app.run_on_main_thread(move || {
        gtk_clipboard(which).request_text(move |_, text| {
            let _ = tx.send(text.map(str::to_string));
        });
    })
    .map_err(|e| AppError::Unavailable(format!("the clipboard is unavailable: {e}")))?;
    let text = rx
        .recv_timeout(READ_TIMEOUT)
        .map_err(|_| AppError::Unavailable("the clipboard did not answer in time".into()))?;
    // The same limit as for writing (F-T-M2-08-06): a runaway clipboard is not pasted into a terminal.
    if text.as_ref().is_some_and(|t| t.len() > MAX_TEXT_BYTES) {
        return Err(AppError::Invalid(format!(
            "the clipboard text is larger than {} MiB",
            MAX_TEXT_BYTES / (1024 * 1024)
        )));
    }
    Ok(text)
}

/// Puts `text` into the clipboard or primary selection.
#[tauri::command(async)]
pub fn clipboard_write<R: Runtime>(
    app: AppHandle<R>,
    which: Selection,
    text: String,
) -> AppResult<()> {
    if text.len() > MAX_TEXT_BYTES {
        return Err(AppError::Invalid(format!(
            "the selection is larger than {} MiB",
            MAX_TEXT_BYTES / (1024 * 1024)
        )));
    }
    // `set_text` only claims ownership (no round trip). Not calling `store()` here: it runs a nested main loop on
    // every copy; clipboard managers keep the text after Kodare exits anyway (F-T-M2-05-02).
    on_main(&app, READ_TIMEOUT, move || {
        gtk_clipboard(which).set_text(&text)
    })
}
