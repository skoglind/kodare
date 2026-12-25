//! The channels of the pages that listen for one kind of update.

use std::collections::HashMap;
use std::sync::Mutex;

use kodare_core::sync::lock;
use tauri::ipc::{Channel, IpcResponse};
use tauri::AppHandle;

/// What ends with a page, by the label of its window. A send to a page that is gone would still succeed.
pub struct PageGone(pub &'static [fn(&AppHandle, &str)]);

impl PageGone {
    /// The page is loaded again, its web process ended or its window closed.
    pub fn tell(&self, app: &AppHandle, label: &str) {
        self.0.iter().for_each(|end| end(app, label));
    }
}

/// One per webview, by its label: each window gets every update, and a page that reloads clears
/// only its own channel, so it never silences another window.
pub struct Listeners<T: IpcResponse + Clone> {
    channels: Mutex<HashMap<String, Channel<T>>>,
}

impl<T: IpcResponse + Clone> Default for Listeners<T> {
    fn default() -> Self {
        Self {
            channels: Mutex::new(HashMap::new()),
        }
    }
}

impl<T: IpcResponse + Clone> Listeners<T> {
    /// Replaces the page's earlier channel.
    pub fn listen(&self, label: &str, channel: Channel<T>) {
        lock(&self.channels).insert(label.to_owned(), channel);
    }

    /// The page is reloading or gone: its channel reaches no listener, though a send would still
    /// succeed.
    pub fn page_loading(&self, label: &str) {
        lock(&self.channels).remove(label);
    }

    /// A channel that fails is dropped.
    pub fn send(&self, message: &T) {
        lock(&self.channels).retain(|_, channel| channel.send(message.clone()).is_ok());
    }

    /// Sorted.
    pub fn labels(&self) -> Vec<String> {
        let mut labels: Vec<String> = lock(&self.channels).keys().cloned().collect();
        labels.sort();
        labels
    }
}
