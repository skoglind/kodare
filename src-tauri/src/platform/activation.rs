//! The desktop's activation token: a launcher gives it to the program it starts, and the window
//! that comes up hands it back when it asks for the focus. Without one GNOME only marks a window as
//! wanting attention instead of raising it. GTK uses it when a window is presented, so a second
//! start hands its token over with its command line. GTK calls: on the main thread only.

use kodare_core::sync::lock;
use std::sync::Mutex;

use gtk::glib::translate::ToGlibPtr;
use gtk::prelude::*;

/// Taken by the first [`take_launch_token`].
static LAUNCH: Mutex<Option<String>> = Mutex::new(None);

/// Removed from the environment, so terminals and tools never inherit a spent token (GTK 3 removes
/// `DESKTOP_STARTUP_ID` itself). Call before any thread or child process starts.
pub fn capture_env() {
    let xdg = std::env::var("XDG_ACTIVATION_TOKEN").ok();
    std::env::remove_var("XDG_ACTIVATION_TOKEN");
    let desktop = std::env::var("DESKTOP_STARTUP_ID").ok();
    *lock(&LAUNCH) = super::handover::launch_token(xdg, desktop);
}

/// Without taking it: a second start passes it on.
pub fn launch_token() -> Option<String> {
    lock(&LAUNCH).clone()
}

/// For this process's first window.
pub fn take_launch_token() -> Option<String> {
    lock(&LAUNCH).take()
}

/// For the next window raised on this display. Main thread only.
pub fn raise_with(token: &str) {
    raise(token, None);
}

/// Presents `window`, when given, after the window requests already queued on the main loop; then
/// takes the token back and completes the launch's startup notification. A raise queued after this
/// call (`set_focus`) also runs before that, so it uses the token too.
fn raise(token: &str, window: Option<gtk::Window>) {
    let Some(display) = gtk::gdk::Display::default() else {
        return;
    };
    set_startup_id(&display, Some(token));
    let token = token.to_owned();
    // An idle source runs only once no source of a higher priority (Tao's window requests among
    // them) is ready.
    gtk::glib::idle_add_local_once(move || {
        if let Some(window) = window {
            window.present();
        }
        set_startup_id(&display, None);
        display.notify_startup_complete(&token);
    });
}

/// After a `show` queued just before. Main thread only.
pub fn present(window: &tauri::WebviewWindow, token: &str) -> tauri::Result<()> {
    raise(token, Some(window.gtk_window()?.upcast()));
    Ok(())
}

/// X11's startup notification id or Wayland's activation token, which GTK uses when a window is
/// presented; None clears it. Other backends: nothing.
fn set_startup_id(display: &gtk::gdk::Display, token: Option<&str>) {
    let token = token.and_then(|t| std::ffi::CString::new(t).ok());
    let raw: *mut gtk::gdk::ffi::GdkDisplay = display.to_glib_none().0;
    let ptr = token.as_ref().map_or(std::ptr::null(), |t| t.as_ptr());
    match display.type_().name() {
        // SAFETY: a live display of the matching backend; GTK copies the string (NULL clears it).
        "GdkWaylandDisplay" => unsafe {
            gdk_wayland_sys::gdk_wayland_display_set_startup_notification_id(raw.cast(), ptr)
        },
        // SAFETY: as above.
        "GdkX11Display" => unsafe {
            gdk_x11_sys::gdk_x11_display_set_startup_notification_id(raw.cast(), ptr)
        },
        _ => {}
    }
}
