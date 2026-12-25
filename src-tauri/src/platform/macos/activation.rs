//! macOS has no launcher tokens: an application may activate itself, which `set_focus` does.

/// Removes a stray one from a Linux-style environment, so terminals never see it.
pub fn capture_env() {
    std::env::remove_var("XDG_ACTIVATION_TOKEN");
}

pub fn launch_token() -> Option<String> {
    None
}

pub fn take_launch_token() -> Option<String> {
    None
}

/// The raise itself (`set_focus`) activates the application.
pub fn raise_with(_token: &str) {}

pub fn present(window: &tauri::WebviewWindow, _token: &str) -> tauri::Result<()> {
    window.set_focus()
}
