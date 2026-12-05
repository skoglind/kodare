//! Bringing Kodare's window to the front on macOS (TASK-000023, PLAT-13). macOS has no launcher tokens
//! (`XDG_ACTIVATION_TOKEN`, `DESKTOP_STARTUP_ID`): an application may activate itself, which `set_focus` does (tao
//! activates the application and makes the window key). The functions keep the Linux module's shape so the callers do
//! not change; a token never exists here.

/// Removes a stray `XDG_ACTIVATION_TOKEN` (inherited from a Linux-style environment) so terminals never see it.
pub fn capture_env() {
    std::env::remove_var("XDG_ACTIVATION_TOKEN");
}

/// No launch token on macOS.
pub fn launch_token() -> Option<String> {
    None
}

/// No launch token on macOS.
pub fn take_launch_token() -> Option<String> {
    None
}

/// Nothing to hand to the window system: the raise itself (`set_focus`) activates the application. The window type is
/// uninhabited (there is no GTK window on macOS); callers pass `None`.
pub fn raise_with(_token: &str, _window: Option<std::convert::Infallible>) {}

/// Focuses `window` (tao activates the application).
pub fn present<R: tauri::Runtime>(
    window: &tauri::WebviewWindow<R>,
    _token: &str,
) -> tauri::Result<()> {
    window.set_focus()
}
