//! WebView2 sandboxes its renderer processes itself: there is no switch to set or probe.

use std::sync::OnceLock;

/// Always WebView2's own sandbox.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum State {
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

/// Sets nothing in the environment.
pub fn enable() -> &'static State {
    STATE.get_or_init(|| State::System)
}

/// `None` before [`enable`] ran.
pub fn state() -> Option<&'static State> {
    STATE.get()
}
