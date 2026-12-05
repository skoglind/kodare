//! The session end on macOS (TASK-000023, TASK-000122, PLAT-13): there is no logind and no delay inhibitor. A logout,
//! restart or shutdown asks every application to quit (an Apple Event that ends in `NSApp terminate:`) and sends
//! SIGTERM to what is left; the SIGTERM side is portable and stays in `session_end.rs`. The quit itself goes through
//! Kodare's close: `platform::application` answers `applicationShouldTerminate:` with the session-end close for a
//! quit whose reason is a logout, restart or shutdown (and with the user's close for Cmd+Q), so nothing is needed
//! here.

/// No inhibitor on macOS: says why (logged once at start).
pub fn inhibit_shutdown(_on_shutdown: impl Fn()) -> Result<(), String> {
    Err(
        "not on macOS: a logout or shutdown reaches Kodare as a quit (answered with the session-end close) and SIGTERM, \
         with no delay inhibitor"
            .into(),
    )
}
