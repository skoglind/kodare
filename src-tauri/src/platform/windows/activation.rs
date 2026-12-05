//! Bringing Kodare's window to the front on Windows (TASK-000132). Windows has no launcher tokens
//! (`XDG_ACTIVATION_TOKEN`, `DESKTOP_STARTUP_ID`); its rule is the foreground lock: only the process the user is
//! working in may give the focus away. A second start is that process, so before it hands its command line over it
//! lets the running Kodare take the foreground (`AllowSetForegroundWindow` with the running Kodare's pid, in
//! `platform::instance`), and the running Kodare's raise (`set_focus`) then works. The functions keep the Linux
//! module's shape so the callers do not change; a token never exists here.

/// Removes a stray `XDG_ACTIVATION_TOKEN` (inherited from a Linux-style environment, e.g. WSL) so terminals never see
/// it.
pub fn capture_env() {
    std::env::remove_var("XDG_ACTIVATION_TOKEN");
}

/// No launch token on Windows.
pub fn launch_token() -> Option<String> {
    None
}

/// No launch token on Windows.
pub fn take_launch_token() -> Option<String> {
    None
}

/// Nothing to hand to the window system: the second start already allowed this process the foreground (see the
/// module), and the raise itself (`set_focus`) takes it. The window type is uninhabited (there is no GTK window on
/// Windows); callers pass `None`.
pub fn raise_with(_token: &str, _window: Option<std::convert::Infallible>) {}

/// Focuses `window` (tao brings it to the foreground).
pub fn present<R: tauri::Runtime>(
    window: &tauri::WebviewWindow<R>,
    _token: &str,
) -> tauri::Result<()> {
    window.set_focus()
}
