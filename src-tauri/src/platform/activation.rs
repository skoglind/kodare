//! The desktop's activation token (TASK-000056): what lets Kodare's window come to the front when the user started
//! Kodare from a launcher, a file manager or another program that holds the focus.
//!
//! A launcher gives the program it starts a one-time token: `XDG_ACTIVATION_TOKEN` (Wayland's `xdg_activation_v1`)
//! and/or `DESKTOP_STARTUP_ID` (X11 startup notification; GLib sets both). The window that comes up passes the token
//! back when it asks for the focus, and the compositor grants it. Without one, GNOME (mutter) only marks an existing
//! window as wanting attention ("Kodare is ready") instead of raising it — seen on GNOME Shell 50: a second
//! `kodare <dir>` left the running Kodare behind the focused window.
//!
//! - [`capture_env`] (first in `run()`): keeps the token this process was started with and removes
//!   `XDG_ACTIVATION_TOKEN` from the environment, so Kodare's terminals and tools never inherit a spent token (GTK 3
//!   reads and removes `DESKTOP_STARTUP_ID` itself when it starts, and never reads `XDG_ACTIVATION_TOKEN`).
//! - A second start hands its token over with its command line ([`crate::handover::with_token`]); the running Kodare
//!   gives it to GTK before it raises its window ([`raise_with`]), as `GtkApplication` does with an activation's
//!   platform data.
//! - The first start gives its own token to GTK when its window is first shown, so the launcher's request is
//!   completed (GTK 3 on Wayland uses a token only when a window is presented).
//!
//! GTK calls: on the main thread only.

use std::sync::Mutex;

use gtk::glib::translate::ToGlibPtr;
use gtk::prelude::*;

/// The token this process was started with; taken by the first [`take_launch_token`].
static LAUNCH: Mutex<Option<String>> = Mutex::new(None);

/// Keeps this process's activation token and removes `XDG_ACTIVATION_TOKEN` from the environment. Call before any
/// thread or child process starts.
pub fn capture_env() {
    let xdg = std::env::var("XDG_ACTIVATION_TOKEN").ok();
    std::env::remove_var("XDG_ACTIVATION_TOKEN");
    let desktop = std::env::var("DESKTOP_STARTUP_ID").ok();
    *LAUNCH
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner) =
        crate::handover::launch_token(xdg, desktop);
}

/// The token this process was started with (a second start passes it on), without taking it.
pub fn launch_token() -> Option<String> {
    LAUNCH
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone()
}

/// Takes the token this process was started with (for its first window).
pub fn take_launch_token() -> Option<String> {
    LAUNCH
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .take()
}

/// Gives `token` to GTK for the next window raised on this display, now; presents `window` (when given) after the
/// window requests already queued on the main loop (a `show` queued just before is done first); then takes the token
/// back and completes the launch's startup notification. A raise queued after this call (`set_focus`) also runs before
/// that, so it uses the token too. Main thread only.
pub fn raise_with(token: &str, window: Option<gtk::Window>) {
    let Some(display) = gtk::gdk::Display::default() else {
        return;
    };
    set_startup_id(&display, Some(token));
    let token = token.to_owned();
    // An idle source runs only once no source of a higher priority (Tao's window requests among them) is ready.
    gtk::glib::idle_add_local_once(move || {
        if let Some(window) = window {
            window.present();
        }
        set_startup_id(&display, None);
        display.notify_startup_complete(&token);
    });
}

/// [`raise_with`] presenting `window` (after a `show` queued just before). Main thread only.
pub fn present<R: tauri::Runtime>(
    window: &tauri::WebviewWindow<R>,
    token: &str,
) -> tauri::Result<()> {
    raise_with(token, Some(window.gtk_window()?.upcast()));
    Ok(())
}

/// The display's startup notification id (X11) or activation token (Wayland), which GTK uses when a window is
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
