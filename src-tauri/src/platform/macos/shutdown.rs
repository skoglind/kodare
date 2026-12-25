//! macOS has no delay inhibitor: a logout asks every application to quit, which
//! `platform::application` answers with the session-end close, and sends SIGTERM to what is left
//! (`session_end.rs`).

/// The error says why there is no inhibitor; logged once at start.
pub fn inhibit_shutdown(_on_shutdown: impl Fn()) -> Result<(), String> {
    Err(
        "not on macOS: a logout or shutdown reaches Kodare as a quit (answered with the session-end close) and SIGTERM, \
         with no delay inhibitor"
            .into(),
    )
}
