//! The clipboard and the Linux primary selection for the terminals. Each command posts its work to
//! the main thread and waits with a time limit, so a stuck clipboard owner cannot hang it.

use std::sync::mpsc;
use std::time::Duration;

use tauri::AppHandle;

use crate::error::{AppError, AppResult};
use crate::platform::{self, Selection};

/// The owning application has to answer.
const READ_TIMEOUT: Duration = Duration::from_secs(2);
/// The owning application may have to make a PNG of a large screen first.
const PICTURE_TIMEOUT: Duration = Duration::from_secs(10);
/// Of a text read or written: a pasted log file is fine, a runaway selection is not.
pub const MAX_TEXT_BYTES: usize = 16 * 1024 * 1024;

fn on_main<T: Send + 'static>(
    app: &AppHandle,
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

fn request<T: Send + 'static>(
    app: &AppHandle,
    timeout: Duration,
    ask: impl FnOnce(Box<dyn FnOnce(T)>) + Send + 'static,
) -> AppResult<T> {
    let (tx, rx) = mpsc::channel();
    app.run_on_main_thread(move || {
        ask(Box::new(move |found| {
            let _ = tx.send(found);
        }));
    })
    .map_err(|e| AppError::Unavailable(format!("the clipboard is unavailable: {e}")))?;
    rx.recv_timeout(timeout)
        .map_err(|_| AppError::Unavailable("the clipboard did not answer in time".into()))
}

/// The clipboard's picture as PNG. Not on the main thread.
pub fn picture(app: &AppHandle) -> AppResult<Option<Vec<u8>>> {
    request(app, PICTURE_TIMEOUT, platform::clipboard::request_picture)
}

/// None when it holds no text.
#[tauri::command(async)]
pub fn clipboard_read(app: AppHandle, which: Selection) -> AppResult<Option<String>> {
    let text: Option<String> = request(&app, READ_TIMEOUT, move |done| {
        platform::clipboard::request_text(which, done)
    })?;
    if text.as_ref().is_some_and(|t| t.len() > MAX_TEXT_BYTES) {
        return Err(AppError::Invalid(format!(
            "the clipboard text is larger than {} MiB",
            MAX_TEXT_BYTES / (1024 * 1024)
        )));
    }
    Ok(text)
}

#[tauri::command(async)]
pub fn clipboard_write(app: AppHandle, which: Selection, text: String) -> AppResult<()> {
    if text.len() > MAX_TEXT_BYTES {
        return Err(AppError::Invalid(format!(
            "the selection is larger than {} MiB",
            MAX_TEXT_BYTES / (1024 * 1024)
        )));
    }
    on_main(&app, READ_TIMEOUT, move || {
        platform::clipboard::set_text(which, &text)
    })
}
