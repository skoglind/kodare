//! The platform seam: every call into the system, its desktop and the web view sits here, behind
//! functions that say what Kodare needs. A module that calls into Linux has a twin of the same name
//! in `macos/` and `windows/`, chosen by a `cfg_attr` on its declaration, with the same functions
//! and meaning; what a system lacks is said as an error or in the module, never a silent no-op.
//! Another target stops at a `compile_error!`.

#[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
compile_error!(
    "Kodare builds for Linux, macOS and Windows only: the platform layer (src-tauri/src/platform/) has no \
     implementation for this target"
);

#[cfg_attr(target_os = "macos", path = "macos/activation.rs")]
#[cfg_attr(windows, path = "windows/activation.rs")]
pub mod activation;
#[cfg_attr(target_os = "macos", path = "macos/app_id.rs")]
#[cfg_attr(windows, path = "windows/app_id.rs")]
pub mod app_id;
#[cfg(target_os = "macos")]
#[path = "macos/application.rs"]
pub mod application;
#[cfg_attr(target_os = "macos", path = "macos/clipboard.rs")]
#[cfg_attr(windows, path = "windows/clipboard.rs")]
pub mod clipboard;
#[cfg_attr(target_os = "macos", path = "macos/desktop.rs")]
#[cfg_attr(windows, path = "windows/desktop.rs")]
pub mod desktop;
pub mod dialog;
#[cfg_attr(target_os = "macos", path = "macos/filesystem.rs")]
#[cfg_attr(windows, path = "windows/filesystem.rs")]
pub mod filesystem;
pub mod handover;
#[cfg_attr(target_os = "macos", path = "macos/instance.rs")]
#[cfg_attr(windows, path = "windows/instance.rs")]
pub mod instance;
#[cfg(target_os = "linux")]
pub mod instance_name;
pub mod keyring;
#[cfg_attr(target_os = "macos", path = "macos/lifecycle.rs")]
#[cfg_attr(windows, path = "windows/lifecycle.rs")]
pub mod lifecycle;
#[cfg(target_os = "macos")]
#[path = "macos/login_env.rs"]
pub mod login_env;
#[cfg_attr(target_os = "macos", path = "macos/notify.rs")]
#[cfg_attr(windows, path = "windows/notify.rs")]
pub mod notify;
pub mod origins;
#[cfg_attr(target_os = "macos", path = "macos/portal.rs")]
#[cfg_attr(windows, path = "windows/portal.rs")]
pub mod portal;
pub mod rendering;
#[cfg(target_os = "linux")]
pub mod screenshot;
#[cfg(not(target_os = "linux"))]
pub mod screenshot {
    pub fn take(_within: std::time::Duration) -> Result<Option<std::path::PathBuf>, String> {
        Err("Kodare takes them on Linux only".into())
    }
}
#[cfg_attr(target_os = "macos", path = "macos/shutdown.rs")]
#[cfg_attr(windows, path = "windows/shutdown.rs")]
pub mod shutdown;
#[cfg_attr(target_os = "macos", path = "macos/system.rs")]
#[cfg_attr(windows, path = "windows/system.rs")]
pub mod system;
#[cfg_attr(target_os = "macos", path = "macos/trash.rs")]
#[cfg_attr(windows, path = "windows/trash.rs")]
pub mod trash;
pub(crate) mod trash_errors;
#[cfg_attr(target_os = "macos", path = "macos/web_sandbox.rs")]
#[cfg_attr(windows, path = "windows/web_sandbox.rs")]
pub mod web_sandbox;
#[cfg_attr(target_os = "macos", path = "macos/webview.rs")]
#[cfg_attr(windows, path = "windows/webview.rs")]
pub mod webview;
#[cfg(windows)]
#[path = "windows/win.rs"]
mod win;

/// What the terminals and the command line tools use too.
pub use kodare_core::platform::{pipe, process, process_tree, runtime_dir};
pub use kodare_terminals::platform::terminal_scope;

/// Which clipboard [`clipboard`] reads or writes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Selection {
    /// Ctrl+Shift+C / Ctrl+Shift+V.
    Clipboard,
    /// Select to copy, middle-click to paste.
    Primary,
}

/// Takes a later start's command line and folder; returns once the main thread has run it.
pub type SecondInstance = fn(&tauri::AppHandle, Vec<String>, String);

/// What the OS calls back into the app for: given by `lib.rs`, so that this layer uses nothing
/// above it.
#[derive(Clone)]
pub struct Callbacks {
    /// The build's single-instance name.
    pub dbus_id: String,
    pub second_instance: SecondInstance,
    /// macOS: the app is asked to quit; true when the session ends.
    pub quit_requested: fn(&tauri::AppHandle, bool) -> QuitReply,
    /// macOS: whether the close has finished.
    pub close_finished: fn(&tauri::AppHandle) -> bool,
}

/// The answer to a request to quit the app as a whole, as AppKit's `NSApplicationTerminateReply`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QuitReply {
    /// The close has run, or there is no window to close.
    Now,
    /// The main window's close was requested instead: the close handshake runs, questions included,
    /// and its end quits the app.
    Cancel,
    /// The session ends: its close runs, and the app answers when that is done.
    Later,
}
