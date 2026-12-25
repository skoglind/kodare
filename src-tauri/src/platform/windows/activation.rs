//! Windows has no launcher tokens. Only the process the user is working in may give the focus away,
//! so a second start lets the running Kodare take the foreground (`AllowSetForegroundWindow`, in
//! `platform::instance`), and its `set_focus` then works.

/// Removes a stray one from a Linux-style environment (WSL), so terminals never see it.
pub fn capture_env() {
    std::env::remove_var("XDG_ACTIVATION_TOKEN");
}

pub fn launch_token() -> Option<String> {
    None
}

pub fn take_launch_token() -> Option<String> {
    None
}

/// The second start already allowed this process the foreground; `set_focus` takes it.
pub fn raise_with(_token: &str) {}

pub fn present(window: &tauri::WebviewWindow, _token: &str) -> tauri::Result<()> {
    window.set_focus()
}
