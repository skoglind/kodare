//! The web-process sandbox on Windows (TASK-000132). WebView2 (Microsoft Edge's engine) runs the page in renderer
//! processes that it sandboxes itself (Chromium's sandbox: a restricted token, a low-integrity or AppContainer
//! process, a job object); there is no switch for an application to set or probe, so Kodare sets nothing. The Linux
//! module (`platform/web_sandbox.rs`) turns WebKitGTK's bubblewrap sandbox on; here only its interface remains, for
//! `child_env` and "Copy diagnostics".

use std::sync::OnceLock;

/// WebKitGTK's sandbox switch: never set by Kodare on Windows (`child_env` removes it only when Kodare set it).
pub use super::webkit_vars::FORCE_SANDBOX as FORCE;

/// What Kodare found: on Windows, always WebView2's own sandbox.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum State {
    /// WebView2's renderer processes, sandboxed by WebView2.
    System,
}

impl State {
    /// One line for "Copy diagnostics".
    pub fn describe(&self) -> String {
        match self {
            State::System => "on (WebView2 sandboxes its renderer processes itself)".into(),
        }
    }
}

static STATE: OnceLock<State> = OnceLock::new();

/// Records the state; nothing is set in the environment on Windows.
pub fn enable() -> &'static State {
    STATE.get_or_init(|| State::System)
}

/// The state [`enable`] reached (`None` before it ran).
pub fn state() -> Option<&'static State> {
    STATE.get()
}

/// Never: Kodare sets no WebKit sandbox variable on Windows.
pub fn set_by_kodare() -> bool {
    false
}
