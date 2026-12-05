//! The web-process sandbox on macOS (TASK-000023, PLAT-13). WKWebView's web content runs in a separate process the
//! system always sandboxes (`com.apple.WebKit.WebContent`, an XPC service); there is no switch for an application to
//! set or probe, so Kodare sets nothing. The Linux module (`platform/web_sandbox.rs`) turns WebKitGTK's bubblewrap
//! sandbox on; here only its interface remains, for `child_env` and "Copy diagnostics".

use std::sync::OnceLock;

/// WebKitGTK's sandbox switch: never set by Kodare on macOS (`child_env` removes it only when Kodare set it).
pub use super::webkit_vars::FORCE_SANDBOX as FORCE;

/// What Kodare found: on macOS, always the system's own sandbox.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum State {
    /// WKWebView's web content process, sandboxed by macOS.
    System,
}

impl State {
    /// One line for "Copy diagnostics".
    pub fn describe(&self) -> String {
        match self {
            State::System => "on (macOS sandboxes WKWebView's web content process itself)".into(),
        }
    }
}

static STATE: OnceLock<State> = OnceLock::new();

/// Records the state; nothing is set in the environment on macOS.
pub fn enable() -> &'static State {
    STATE.get_or_init(|| State::System)
}

/// The state [`enable`] reached (`None` before it ran).
pub fn state() -> Option<&'static State> {
    STATE.get()
}

/// Never: Kodare sets no WebKit sandbox variable on macOS.
pub fn set_by_kodare() -> bool {
    false
}
